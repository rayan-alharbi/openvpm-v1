/**
 * Unified POS Checkout Engine
 *
 * Implements atomic point-of-sale checkout for Saudi veterinary clinics:
 * 1. Validates shift is open (status === 'open').
 * 2. Validates cart items, prices, and stock quantities.
 * 3. Enforces concurrency control & FEFO inventory batch deduction:
 *    - Row-level locking (FOR UPDATE) or atomic serialization prevents race conditions
 *      for the last unit of stock in a batch.
 *    - Guarantees stock is never negative; throws InsufficientStockError when depleted.
 *    - Records append-only inventory_movements with movement_type 'dispense' and reference 'sale_line'.
 * 4. Exact Halala Saudi VAT calculation:
 *    - Uses calculateSaudiInvoiceTotals from saudi-tax.ts.
 *    - Produces deterministic halalas and formatted SAR.
 * 5. Saudi Payment Ledger:
 *    - Records all payments in saudiPaymentLedger in exact halalas with payment method.
 *    - Supports split payments and cash change calculation (الباقي النقدي).
 *    - Tenders must add up to exactly the total due; cash change comes only
 *      from tenderedHalalas, never from an inflated amount.
 * 6. Decoupled Mada Provider Integration:
 *    - Network authorization is performed outside database transactions.
 *    - Rejects financial confirmation without recorded authorization proof (RRN & Approval Code).
 * 7. Offline Policy Validation:
 *    - Rejects integrated external provider transactions when offline; allows Cash and External Terminal.
 * 8. Shift & Cash Drawer Reconciliation:
 *    - Updates expected cash and sales totals on pos_shifts, and upserts the
 *      per-method row in pos_shift_summaries (keyed on the POS method).
 *    - Records cash drawer entries in pos_cash_drawer_logs.
 * 9. ZATCA E-Invoicing TLV QR Code & Receipt Snapshot:
 *    - Encodes ZATCA Phase 1 QR TLV (Seller, VAT #, Timestamp, Total with VAT, VAT Total).
 *    - Generates complete receipt snapshot for 80mm thermal printers and A4 invoices.
 * 10. Idempotency Manager:
 *    - Handles double-clicks, rejects modified payloads with HTTP 409 Conflict, and returns
 *      identical results for replay.
 */

import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  calculateSaudiInvoiceTotals,
  type SaudiLineItemInput,
  type SaudiInvoiceTotals,
  type SaudiTaxCategory,
} from "../billing/saudi-tax";
import { encodeZatcaTlv, isValidSaudiVatNumber, type ZatcaTlvInput } from "../billing/zatca-qr";
import {
  allocateFEFO,
  CandidateBatch,
  InsufficientStockError,
  NegativeStockError,
  ExpiredBatchError,
  QuarantinedBatchError,
  getCurrentRiyadhDateString,
} from "../inventory/fefo";
import { roundQuantity, roundCurrency } from "../inventory/unit-conversion";
import {
  idempotencyManager,
  IdempotencyManager,
  IdempotencyConflictError,
  IdempotencyInProgressError,
  IdempotencyStore,
} from "./idempotency";
import {
  MadaTerminalProvider,
  defaultMadaProvider,
  MadaUnverifiedPaymentError,
  MadaAuthorizationProof,
} from "./mada-provider";
import {
  assertPaymentAllowedOffline,
  OfflinePaymentMethodNotAllowedError,
  PosPaymentMethod,
} from "./offline-policy";
import {
  assertValidBarcodeOrSku,
  assertDiscountAuthority,
  assertShiftOpenForOperation,
  createChainedAuditLogMetadata,
  GENESIS_AUDIT_HASH,
  SupervisorOverrideRequiredError,
  InvalidSupervisorPinError,
  UnauthorizedSupervisorRoleError,
  BarcodeValidationError,
  type SupervisorOverrideCredentials,
} from "./security-guards";

// Re-export security guard errors for POS checkout consumers
export {
  SupervisorOverrideRequiredError,
  InvalidSupervisorPinError,
  UnauthorizedSupervisorRoleError,
  BarcodeValidationError,
};

// --- Domain Errors ---

export class PosCheckoutError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(message: string, code = "POS_CHECKOUT_ERROR", statusCode = 400) {
    super(message);
    this.name = "PosCheckoutError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class ShiftNotOpenError extends PosCheckoutError {
  readonly shiftId: string;
  readonly status: string;

  constructor(params: { shiftId: string; status?: string; message?: string }) {
    const msg =
      params.message ??
      `Shift "${params.shiftId}" is not open (status: ${params.status ?? "unknown"}). Checkouts require an active open shift.`;
    super(msg, "SHIFT_NOT_OPEN", 400);
    this.name = "ShiftNotOpenError";
    this.shiftId = params.shiftId;
    this.status = params.status ?? "unknown";
  }
}

export class InvalidPaymentError extends PosCheckoutError {
  constructor(message: string) {
    super(message, "INVALID_PAYMENT", 400);
    this.name = "InvalidPaymentError";
  }
}

// Re-export inventory errors so checkout consumers can catch them cleanly
export { InsufficientStockError, NegativeStockError, ExpiredBatchError, QuarantinedBatchError };

// --- Input & Output Types ---

export interface CartItemInput {
  productId: string;
  productName: string;
  quantity: number;
  unitPriceSar?: string | number;
  unitPriceHalalas?: number;
  taxCategory?: SaudiTaxCategory;
  isTaxInclusive?: boolean;
  lineDiscountHalalas?: number;
  lineDiscountSar?: string | number;
  inventoryTracked?: boolean;
  batchId?: string | null;
  sku?: string;
  barcode?: string;
}

export interface PaymentTenderInput {
  method: PosPaymentMethod | string;
  amountHalalas: number;
  amountSar?: string | number;
  tenderedHalalas?: number; // For cash: amount tendered by customer (e.g. 200 SAR)
  transactionRef?: string;
  madaProof?: MadaAuthorizationProof;
  notes?: string;
}

export interface CheckoutInput {
  idempotencyKey: string;
  practiceId: string;
  registerId: string;
  shiftId: string;
  cashierId: string;
  clientId?: string | null;
  patientId?: string | null;
  items: CartItemInput[];
  payments: PaymentTenderInput[];
  invoiceDiscountHalalas?: number;
  supervisorOverride?: SupervisorOverrideCredentials | null;
  isOnline?: boolean;
  notes?: string;
  metadata?: Record<string, any>;
}

export interface InventoryDeductionRecord {
  productId: string;
  batchId: string;
  batchNumber?: string | null;
  quantity: number;
  unitCost: number;
  totalCost: number;
  balanceAfter: number;
  movementId: string;
}

export interface PaymentRecord {
  id: string;
  invoiceId: string;
  practiceId: string;
  amountHalalas: number;
  amountSar: string;
  currency: "SAR";
  method: string;
  status: "succeeded";
  transactionRef?: string;
  idempotencyKey: string;
  madaProof?: MadaAuthorizationProof;
}

export interface ReceiptSnapshot {
  invoiceId: string;
  invoiceNumber: string;
  practiceId: string;
  registerId: string;
  shiftId: string;
  cashierId: string;
  issueDate: string;
  documentType: "simplified_tax_invoice";
  documentTitleAr: string;
  documentTitleEn: string;
  totals: SaudiInvoiceTotals;
  lines: Array<{
    productId: string;
    description: string;
    quantity: number;
    unitPriceSar: string;
    totalSar: string;
    taxCategory: string;
  }>;
  payments: Array<{
    method: string;
    amountSar: string;
    amountHalalas: number;
    transactionRef?: string;
  }>;
  cashTenderedSar?: string;
  cashChangeDueSar?: string;
  cashChangeDueHalalas: number;
  zatcaQrPayload: string;
  isReprint: boolean;
}

export interface CheckoutResult {
  invoiceId: string;
  invoiceNumber: string;
  status: "paid" | "partially_paid";
  totals: SaudiInvoiceTotals;
  payments: PaymentRecord[];
  changeDueHalalas: number;
  changeDueSar: string;
  inventoryDeductions: InventoryDeductionRecord[];
  shiftUpdate: {
    shiftId: string;
    cashDrawerLogId?: string;
    expectedCashHalalasAfter: number;
    totalSalesHalalasAfter: number;
  };
  receipt: ReceiptSnapshot;
  isReplay: boolean;
}

// --- Concurrency Mutex for Stock Batches ---

class BatchLockManager {
  private activeLocks = new Map<string, Promise<void>>();

  async acquire(keys: string[]): Promise<() => void> {
    const sortedKeys = [...new Set(keys)].sort();
    const releases: Array<() => void> = [];

    for (const key of sortedKeys) {
      while (this.activeLocks.has(key)) {
        await this.activeLocks.get(key);
      }
      let release!: () => void;
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      this.activeLocks.set(key, promise);
      releases.push(() => {
        this.activeLocks.delete(key);
        release();
      });
    }

    return () => {
      releases.reverse().forEach((r) => r());
    };
  }
}

export const globalBatchLock = new BatchLockManager();

// --- In-Memory State for Pure Unit Testing ---

export interface InMemoryShiftState {
  id: string;
  practiceId: string;
  registerId: string;
  status: "open" | "closed";
  expectedCashHalalas: number;
  totalSalesHalalas: number;
  totalNetHalalas: number;
}

export interface InMemoryCheckoutStore {
  shifts: Map<string, InMemoryShiftState>;
  batches: Map<string, CandidateBatch>;
  products: Map<string, { id: string; stockQuantity: number; name?: string; inventoryTracked?: boolean }>;
  invoices: Map<string, any>;
  paymentLedger: Map<string, any>;
  movements: any[];
  cashDrawerLogs: any[];
}

export function createInMemoryCheckoutStore(): InMemoryCheckoutStore {
  return {
    shifts: new Map(),
    batches: new Map(),
    products: new Map(),
    invoices: new Map(),
    paymentLedger: new Map(),
    movements: [],
    cashDrawerLogs: [],
  };
}

export const defaultInMemoryStore = createInMemoryCheckoutStore();

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** YYYYMM in Riyadh (UTC+3, no DST); servers run in UTC. */
function riyadhYearMonth(date: Date): string {
  return new Date(date.getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 7).replace("-", "");
}

// --- Checkout Execution Engine ---

export interface CheckoutEngineOptions {
  db?: any;
  inMemoryStore?: InMemoryCheckoutStore;
  madaProvider?: MadaTerminalProvider;
  idempotencyStore?: IdempotencyStore;
  practiceName?: string;
  practiceVatNumber?: string;
  maxCashierDiscountPercent?: number;
  storedSupervisorPins?: Map<string, string> | Record<string, string>;
  /** Roles allowed to approve over-limit discounts. Guard default if unset. */
  allowedSupervisorRoles?: string[];
  verifyPinFn?: (
    supervisorId: string,
    providedPin: string
  ) => Promise<boolean> | boolean;
  now?: Date;
}

export async function executePosCheckout(
  input: CheckoutInput,
  options: CheckoutEngineOptions = {}
): Promise<CheckoutResult> {
  const madaProvider = options.madaProvider ?? defaultMadaProvider;
  const isOnline = input.isOnline ?? true;
  const now = options.now ?? new Date();

  // --------------------------------------------------------------------------
  // STEP 1: Offline Policy Check
  // --------------------------------------------------------------------------
  for (const p of input.payments) {
    assertPaymentAllowedOffline(p.method, isOnline);
  }

  // --------------------------------------------------------------------------
  // STEP 2: Decoupled Mada Provider Authorization (OUTSIDE any DB Transaction)
  // --------------------------------------------------------------------------
  // Integrated Mada terminals must authorize with the bank host BEFORE opening
  // any database transaction to avoid holding DB connections or locks for 5-60s.
  const resolvedPayments: PaymentTenderInput[] = [];
  const newlyAuthorizedMadaPayments: {
    transactionRef: string;
    idempotencyKey: string;
    terminalId?: string;
  }[] = [];

  for (let i = 0; i < input.payments.length; i++) {
    const payment = input.payments[i];

    if (payment.method === "mada_provider") {
      if (payment.madaProof) {
        // Caller provided pre-authorized proof from terminal
        if (
          !payment.madaProof.approvalCode ||
          !payment.madaProof.rrn ||
          payment.madaProof.responseCode !== "00"
        ) {
          throw new MadaUnverifiedPaymentError(
            `Mada payment #${i + 1} has invalid authorization proof (RRN: ${payment.madaProof.rrn || "missing"}, Approval: ${payment.madaProof.approvalCode || "missing"}).`
          );
        }
        resolvedPayments.push({
          ...payment,
          transactionRef: payment.transactionRef || payment.madaProof.rrn,
        });
      } else {
        // Call provider to authorize on terminal
        const authKey = `${input.idempotencyKey}-mada-${i}`;
        const authRes = await madaProvider.authorize({
          idempotencyKey: authKey,
          practiceId: input.practiceId,
          registerId: input.registerId,
          shiftId: input.shiftId,
          amountHalalas: payment.amountHalalas,
          currency: "SAR",
        });

        if (authRes.status !== "approved" || !authRes.proof) {
          throw new MadaUnverifiedPaymentError(
            `Mada payment authorization failed with status "${authRes.status}". Cannot confirm checkout without approval.`
          );
        }

        newlyAuthorizedMadaPayments.push({
          transactionRef: authRes.proof.rrn,
          idempotencyKey: authKey,
          terminalId: authRes.proof.terminalId,
        });

        resolvedPayments.push({
          ...payment,
          transactionRef: authRes.proof.rrn,
          madaProof: authRes.proof,
        });
      }
    } else {
      resolvedPayments.push(payment);
    }
  }

  // --------------------------------------------------------------------------
  // STEP 3: Atomic Idempotent Transaction Execution
  // --------------------------------------------------------------------------
  const executeParams = {
    ...input,
    payments: resolvedPayments,
  };

  const idempMgr = new IdempotencyManager(options.idempotencyStore);

  try {
    const idempResult = await idempMgr.execute<CheckoutResult>(
      input.idempotencyKey,
      executeParams,
      async () => {
        return runAtomicCheckout(executeParams, options, now);
      },
      { practiceId: input.practiceId }
    );

    return {
      ...idempResult.data,
      isReplay: idempResult.isReplay,
    };
  } catch (error) {
    // Compensatory rollback: reverse newly authorized physical terminal payments on subsequent checkout failure
    for (const madaTx of newlyAuthorizedMadaPayments) {
      try {
        await madaProvider.cancel({
          transactionRef: madaTx.transactionRef,
          idempotencyKey: `${madaTx.idempotencyKey}-cancel`,
          terminalId: madaTx.terminalId,
        });
      } catch (cancelErr) {
        console.error(
          "Compensatory Mada cancellation failed for transaction",
          madaTx.transactionRef,
          cancelErr
        );
      }
    }
    throw error;
  }
}

/**
 * Internal atomic checkout implementation: executes DB or in-memory updates
 * with concurrency lock and strict FEFO deduction.
 */
async function runAtomicCheckout(
  input: CheckoutInput,
  options: CheckoutEngineOptions,
  now: Date
): Promise<CheckoutResult> {
  // Lock products/batches to ensure atomic serialization
  const lockKeys = input.items.map((it) => `prod:${it.productId}`);
  const releaseLock = await globalBatchLock.acquire(lockKeys);

  try {
    const db = options.db;
    const store = options.inMemoryStore ?? defaultInMemoryStore;

    // ------------------------------------------------------------------------
    // 1. Validate Shift is Open
    // ------------------------------------------------------------------------
    let shiftState: InMemoryShiftState;

    if (db) {
      // Query PostgreSQL pos_shifts with FOR UPDATE
      const shiftRows = await db.execute(sql`
        SELECT id, practice_id, register_id, status, expected_cash_halalas, total_sales_halalas, total_net_halalas
        FROM pos_shifts
        WHERE id = ${input.shiftId} AND practice_id = ${input.practiceId}
        FOR UPDATE
      `);
      const row = shiftRows.rows ? shiftRows.rows[0] : shiftRows[0];
      if (!row) {
        throw new ShiftNotOpenError({
          shiftId: input.shiftId,
          message: `Shift ${input.shiftId} does not exist in practice ${input.practiceId}`,
        });
      }
      if (row.status !== "open") {
        throw new ShiftNotOpenError({
          shiftId: input.shiftId,
          status: row.status,
        });
      }
      shiftState = {
        id: row.id,
        practiceId: row.practice_id,
        registerId: row.register_id,
        status: row.status,
        expectedCashHalalas: Number(row.expected_cash_halalas || 0),
        totalSalesHalalas: Number(row.total_sales_halalas || 0),
        totalNetHalalas: Number(row.total_net_halalas || 0),
      };
    } else {
      // In-memory shift check
      const shift = store.shifts.get(input.shiftId);
      if (!shift) {
        throw new ShiftNotOpenError({
          shiftId: input.shiftId,
          message: `Shift ${input.shiftId} not found. An open shift is required.`,
        });
      }
      if (shift.status !== "open") {
        throw new ShiftNotOpenError({
          shiftId: input.shiftId,
          status: shift.status,
        });
      }
      shiftState = shift;
    }

    // ------------------------------------------------------------------------
    // 2. Validate Cart Items & Calculate Exact Saudi VAT Totals
    // ------------------------------------------------------------------------
    if (!input.items || input.items.length === 0) {
      throw new PosCheckoutError("Cart is empty", "EMPTY_CART", 400);
    }

    // 2a. Barcode & SKU Sanitization & Validation (Injection Prevention)
    for (const it of input.items) {
      if (it.barcode) {
        assertValidBarcodeOrSku(it.barcode);
      }
      if (it.sku) {
        assertValidBarcodeOrSku(it.sku);
      }
    }

    // 2b. Supervisor PIN & Discount Authority Enforcement (> 15% threshold)
    await assertDiscountAuthority({
      items: input.items.map((it) => ({
        productName: it.productName,
        quantity: it.quantity,
        unitPriceHalalas: it.unitPriceHalalas,
        unitPriceSar: it.unitPriceSar,
        lineDiscountHalalas: it.lineDiscountHalalas,
        lineDiscountSar: it.lineDiscountSar,
      })),
      invoiceDiscountHalalas: input.invoiceDiscountHalalas,
      supervisorOverride: input.supervisorOverride,
      maxCashierDiscountPercent: options.maxCashierDiscountPercent,
      storedSupervisorPins: options.storedSupervisorPins,
      allowedSupervisorRoles: options.allowedSupervisorRoles,
      verifyPinFn: options.verifyPinFn,
    });

    const saudiLines: SaudiLineItemInput[] = input.items.map((it) => {
      if (it.quantity <= 0) {
        throw new PosCheckoutError(
          `Item "${it.productName}" has invalid quantity ${it.quantity}`,
          "INVALID_QUANTITY",
          400
        );
      }

      let discount: any = undefined;
      if (it.lineDiscountHalalas != null) {
        discount = { type: "fixed", amountHalalas: it.lineDiscountHalalas };
      } else if (it.lineDiscountSar != null) {
        discount = { type: "fixed", amountSar: it.lineDiscountSar };
      }

      return {
        description: it.productName,
        quantity: it.quantity,
        unitPriceSar: it.unitPriceSar,
        unitPriceHalalas: it.unitPriceHalalas,
        taxCategory: it.taxCategory ?? "standard_15",
        isTaxInclusive: it.isTaxInclusive ?? false,
        discount,
      };
    });

    const invoiceTotals = calculateSaudiInvoiceTotals(saudiLines, {
      invoiceDiscount: input.invoiceDiscountHalalas != null
        ? { type: "fixed", amountHalalas: input.invoiceDiscountHalalas }
        : undefined,
    });

    // ------------------------------------------------------------------------
    // 3. Validate Payments and Compute Cash Change
    // ------------------------------------------------------------------------
    if (!input.payments || input.payments.length === 0) {
      throw new InvalidPaymentError("At least one payment tender is required");
    }

    let totalPaidHalalas = 0;
    let totalCashPaidHalalas = 0;
    let totalCashTenderedHalalas = 0;

    // Tender amounts must add up to exactly what is due. Every amount is
    // recorded as received money (ledger, drawer, shift report), so an
    // overpayment would be booked as revenue. Cash overpayment is expressed
    // only through tenderedHalalas, which produces change.
    for (const p of input.payments) {
      if (p.amountHalalas <= 0) {
        throw new InvalidPaymentError("Payment amount must be greater than zero halalas");
      }
      totalPaidHalalas += p.amountHalalas;

      if (p.method === "cash") {
        if (p.tenderedHalalas != null && p.tenderedHalalas < p.amountHalalas) {
          throw new InvalidPaymentError(
            `Cash tendered (${p.tenderedHalalas} halalas) is less than the cash amount (${p.amountHalalas} halalas)`
          );
        }
        totalCashPaidHalalas += p.amountHalalas;
        totalCashTenderedHalalas += p.tenderedHalalas ?? p.amountHalalas;
      } else if (p.tenderedHalalas != null) {
        throw new InvalidPaymentError(
          `A tendered amount applies to cash only, not to "${p.method}"`
        );
      }
    }

    if (totalPaidHalalas < invoiceTotals.totalHalalas) {
      throw new InvalidPaymentError(
        `Insufficient payment: total due is ${invoiceTotals.totalHalalas} halalas (${invoiceTotals.totalSar} SAR), but total paid is ${totalPaidHalalas} halalas`
      );
    }

    if (totalPaidHalalas > invoiceTotals.totalHalalas) {
      throw new InvalidPaymentError(
        `Overpayment: total due is ${invoiceTotals.totalHalalas} halalas (${invoiceTotals.totalSar} SAR), but the tenders add up to ${totalPaidHalalas} halalas. Enter the cash received as the tendered amount to give change.`
      );
    }

    const cashChangeDueHalalas = Math.max(0, totalCashTenderedHalalas - totalCashPaidHalalas);
    const cashChangeDueSar = (cashChangeDueHalalas / 100).toFixed(2);
    const changeDueSar = cashChangeDueSar;

    // ------------------------------------------------------------------------
    // 4. FEFO Inventory Batch Allocation & Deduction
    // ------------------------------------------------------------------------
    const inventoryDeductions: InventoryDeductionRecord[] = [];

    for (const [itemIndex, item] of input.items.entries()) {
      const isTracked = item.inventoryTracked !== false;
      if (!isTracked) continue;

      let candidateBatches: CandidateBatch[] = [];

      if (db) {
        // Query batches from PostgreSQL with row locking FOR UPDATE
        const batchQuery = sql`
          SELECT id, product_id, location_id, batch_number, expiration_date, cost_price, status, stock_quantity, created_at
          FROM inventory_batches
          WHERE product_id = ${item.productId}
            AND practice_id = ${input.practiceId}
            AND status = 'active'
            AND (expiration_date IS NULL OR expiration_date > (now() AT TIME ZONE 'Asia/Riyadh')::date)
          ORDER BY expiration_date ASC NULLS LAST, created_at ASC
          FOR UPDATE
        `;
        const res = await db.execute(batchQuery);
        const rows = res.rows || res;
        candidateBatches = rows.map((r: any) => ({
          id: r.id,
          productId: r.product_id,
          locationId: r.location_id,
          batchNumber: r.batch_number,
          expirationDate: r.expiration_date,
          costPrice: r.cost_price,
          status: r.status,
          quantity: Number(r.stock_quantity),
          availableQuantity: Number(r.stock_quantity),
          createdAt: r.created_at,
        }));
      } else {
        // In-memory batch store
        const allBatches = Array.from(store.batches.values()).filter(
          (b) => b.productId === item.productId
        );
        candidateBatches = allBatches;
      }

      // Execute FEFO allocation
      const fefoResult = allocateFEFO(item.productId, candidateBatches, item.quantity);

      // Perform deduction for each allocated batch
      for (const alloc of fefoResult.allocations) {
        const movementId = randomUUID();
        const saleLineId = randomUUID();
        // The same product can be on two cart lines, drawn from the same batch.
        const dispenseKey =
          `pos-dispense-${input.idempotencyKey}-${alloc.batchId}` +
          (itemIndex > 0 ? `-${itemIndex}` : "");

        if (db) {
          // Update inventory_batches in PostgreSQL
          await db.execute(sql`
            UPDATE inventory_batches
            SET stock_quantity = ${alloc.remainingBatchStock},
                status = CASE WHEN ${alloc.remainingBatchStock}::numeric <= 0 THEN 'depleted'::inventory_batch_status ELSE status END,
                updated_at = now()
            WHERE id = ${alloc.batchId} AND practice_id = ${input.practiceId}
          `);

          // Insert append-only dispense movement
          await db.execute(sql`
            INSERT INTO inventory_movements (
              id, practice_id, product_id, batch_id, movement_type,
              quantity, unit_cost, total_cost, balance_after,
              reference_type, reference_id, idempotency_key, created_by, created_at
            ) VALUES (
              ${movementId}, ${input.practiceId}, ${item.productId}, ${alloc.batchId}, 'dispense',
              ${-alloc.quantity}, ${alloc.unitCost}, ${-alloc.totalCost}, ${alloc.remainingBatchStock},
              'sale_line', ${saleLineId}, ${dispenseKey}, ${input.cashierId}, now()
            )
          `);

          // Update product total stock
          await db.execute(sql`
            UPDATE products
            SET stock_quantity = stock_quantity - ${alloc.quantity},
                updated_at = now()
            WHERE id = ${item.productId} AND practice_id = ${input.practiceId}
          `);
        } else {
          // Update in-memory batch & product
          const b = store.batches.get(alloc.batchId);
          if (b) {
            b.quantity = alloc.remainingBatchStock;
            b.availableQuantity = alloc.remainingBatchStock;
            if (alloc.remainingBatchStock <= 0) {
              b.status = "depleted";
            }
          }
          const p = store.products.get(item.productId);
          if (p) {
            p.stockQuantity = roundQuantity(p.stockQuantity - alloc.quantity);
          }
          store.movements.push({
            id: movementId,
            practiceId: input.practiceId,
            productId: item.productId,
            batchId: alloc.batchId,
            movementType: "dispense",
            quantity: -alloc.quantity,
            unitCost: alloc.unitCost,
            totalCost: -alloc.totalCost,
            balanceAfter: alloc.remainingBatchStock,
            referenceType: "sale_line",
            referenceId: saleLineId,
            idempotencyKey: `pos-dispense-${input.idempotencyKey}-${alloc.batchId}`,
            createdBy: input.cashierId,
            createdAt: now,
          });
        }

        inventoryDeductions.push({
          productId: item.productId,
          batchId: alloc.batchId,
          batchNumber: alloc.batchNumber,
          quantity: alloc.quantity,
          unitCost: alloc.unitCost,
          totalCost: alloc.totalCost,
          balanceAfter: alloc.remainingBatchStock,
          movementId,
        });
      }
    }

    // ------------------------------------------------------------------------
    // 5. Create Invoice and Invoice Items
    // ------------------------------------------------------------------------
    const invoiceId = randomUUID();
    const invoiceNumber = `INV-POS-${riyadhYearMonth(now)}-${randomUUID().slice(0, 8).toUpperCase()}`;

    if (db) {
      await db.execute(sql`
        INSERT INTO invoices (
          id, practice_id, client_id, patient_id, invoice_number,
          status, subtotal, tax, total, paid_amount, issue_date, tax_category, created_at, updated_at
        ) VALUES (
          ${invoiceId}, ${input.practiceId}, ${input.clientId || null}, ${input.patientId || null}, ${invoiceNumber},
          'draft', ${invoiceTotals.taxExclusiveAmountSar}, ${invoiceTotals.taxAmountSar}, ${invoiceTotals.totalSar}, ${invoiceTotals.totalSar}, now(), 'standard_15', now(), now()
        )
      `);

      // Lines go in while the invoice is a draft: the database refuses line
      // changes once it is paid. Same transaction, so no draft is ever visible.
      for (let i = 0; i < invoiceTotals.lines.length; i++) {
        const line = invoiceTotals.lines[i]!;
        const item = input.items[i]!;
        // now() is fixed per transaction; offset it to keep the cart's order.
        await db.execute(sql`
          INSERT INTO invoice_items (
            id, invoice_id, description, quantity, unit_price, total, taxable, item_type, item_id,
            tax_category, discount, is_tax_inclusive, tax_rate, tax_amount, gross_amount, created_at, updated_at
          ) VALUES (
            ${randomUUID()}, ${invoiceId}, ${line.description.slice(0, 500)}, ${line.quantity}, ${line.unitPriceSar}, ${line.lineTotalSar},
            ${line.rateBasisPoints > 0}, ${item.inventoryTracked === false ? "service" : "product"}, ${UUID_PATTERN.test(item.productId) ? item.productId : null},
            ${line.taxCategory}, ${line.totalDiscountSar}, ${line.isTaxInclusive}, ${(line.rateBasisPoints / 10000).toFixed(4)},
            ${line.taxSar}, ${line.grossLineAmountSar}, now() + ${i} * interval '1 millisecond', now()
          )
        `);
      }

      await db.execute(sql`
        UPDATE invoices
        SET status = 'paid', locked_at = now(), is_tax_inclusive = ${invoiceTotals.isTaxInclusive}, updated_at = now()
        WHERE id = ${invoiceId} AND practice_id = ${input.practiceId}
      `);
    } else {
      store.invoices.set(invoiceId, {
        id: invoiceId,
        practiceId: input.practiceId,
        clientId: input.clientId,
        invoiceNumber,
        status: "paid",
        totals: invoiceTotals,
        createdAt: now,
      });
    }

    // ------------------------------------------------------------------------
    // 6. Record Payments in saudiPaymentLedger
    // ------------------------------------------------------------------------
    const paymentRecords: PaymentRecord[] = [];

    for (let i = 0; i < input.payments.length; i++) {
      const p = input.payments[i];
      const paymentId = randomUUID();
      const pIdempKey = `${input.idempotencyKey}-pay-${i}`;
      const amountSar = (p.amountHalalas / 100).toFixed(2);

      let methodEnumVal = p.method;
      if (p.method === "card_manual" || p.method === "external_terminal" || p.method === "mada_provider") {
        methodEnumVal = "debit_card";
      }

      if (db) {
        await db.execute(sql`
          INSERT INTO saudi_payment_ledger (
            id, practice_id, invoice_id, idempotency_key, amount_halalas, amount,
            currency, method, status, transaction_ref, received_by, received_at, created_at, updated_at
          ) VALUES (
            ${paymentId}, ${input.practiceId}, ${invoiceId}, ${pIdempKey}, ${p.amountHalalas}, ${amountSar},
            'SAR', ${methodEnumVal}, 'succeeded', ${p.transactionRef || null}, ${input.cashierId}, now(), now(), now()
          )
        `);
      } else {
        store.paymentLedger.set(paymentId, {
          id: paymentId,
          practiceId: input.practiceId,
          invoiceId,
          idempotencyKey: pIdempKey,
          amountHalalas: p.amountHalalas,
          amountSar,
          currency: "SAR",
          method: p.method,
          status: "succeeded",
          transactionRef: p.transactionRef || p.madaProof?.rrn,
          receivedBy: input.cashierId,
          receivedAt: now,
          madaProof: p.madaProof,
        });
      }

      paymentRecords.push({
        id: paymentId,
        invoiceId,
        practiceId: input.practiceId,
        amountHalalas: p.amountHalalas,
        amountSar,
        currency: "SAR",
        method: p.method,
        status: "succeeded",
        transactionRef: p.transactionRef || p.madaProof?.rrn,
        idempotencyKey: pIdempKey,
        madaProof: p.madaProof,
      });
    }

    // ------------------------------------------------------------------------
    // 6b. Per-method shift summary (feeds the shift-close Z report)
    // ------------------------------------------------------------------------
    // Keyed on the POS method the cashier chose (the ledger above folds card
    // types into debit_card). A sale counts once per method it used, so a
    // card + cash split adds one transaction to each of the two rows. Runs on
    // the same db handle as the rest of checkout, inside its transaction.
    if (db && input.shiftId) {
      const byMethod = new Map<string, number>();
      for (const p of input.payments) {
        byMethod.set(String(p.method), (byMethod.get(String(p.method)) ?? 0) + p.amountHalalas);
      }
      for (const [method, amountHalalas] of byMethod) {
        await db.execute(sql`
          INSERT INTO pos_shift_summaries (
            id, practice_id, shift_id, payment_method,
            gross_sales_halalas, net_totals_halalas, transaction_count, created_at, updated_at
          ) VALUES (
            gen_random_uuid(), ${input.practiceId}, ${input.shiftId}, ${method},
            ${amountHalalas}, ${amountHalalas}, 1, now(), now()
          )
          ON CONFLICT (practice_id, shift_id, payment_method) DO UPDATE SET
            gross_sales_halalas = pos_shift_summaries.gross_sales_halalas + EXCLUDED.gross_sales_halalas,
            net_totals_halalas = pos_shift_summaries.net_totals_halalas + EXCLUDED.net_totals_halalas,
            transaction_count = pos_shift_summaries.transaction_count + 1,
            updated_at = now()
        `);
      }
    }

    // ------------------------------------------------------------------------
    // 7. Update Shift Totals & Record Cash Drawer Entry
    // ------------------------------------------------------------------------
    let cashDrawerLogId: string | undefined;
    const newExpectedCash = shiftState.expectedCashHalalas + totalCashPaidHalalas;
    const newTotalSales = shiftState.totalSalesHalalas + invoiceTotals.totalHalalas;
    const newTotalNet = shiftState.totalNetHalalas + invoiceTotals.totalHalalas;

    if (totalCashPaidHalalas > 0) {
      cashDrawerLogId = randomUUID();

      if (db) {
        // Query preceding log to link cryptographic hash chain
        const lastRows = await db.execute(sql`
          SELECT metadata FROM pos_cash_drawer_logs
          WHERE shift_id = ${input.shiftId} AND practice_id = ${input.practiceId}
          ORDER BY performed_at DESC
          LIMIT 1
        `);
        const lastRow = lastRows.rows ? lastRows.rows[0] : lastRows[0];
        const lastMeta = lastRow?.metadata || {};
        const prevEntryHash = lastMeta.entry_hash || GENESIS_AUDIT_HASH;
        const sequence = (lastMeta.auditChain?.sequence ?? -1) + 1;

        const chainedMeta = createChainedAuditLogMetadata({
          prevEntryHash,
          practiceId: input.practiceId,
          shiftId: input.shiftId,
          registerId: input.registerId,
          entryType: "cash_sale",
          amountHalalas: totalCashPaidHalalas,
          balanceAfterHalalas: newExpectedCash,
          referenceType: "invoice",
          referenceId: invoiceId,
          performedBy: input.cashierId,
          performedAt: now,
          sequence,
        });
        const metaJson = JSON.stringify(chainedMeta);

        await db.execute(sql`
          INSERT INTO pos_cash_drawer_logs (
            id, practice_id, register_id, shift_id, entry_type,
            amount_halalas, balance_after_halalas, currency, reference_type, reference_id,
            performed_by, performed_at, metadata, created_at, updated_at
          ) VALUES (
            ${cashDrawerLogId}, ${input.practiceId}, ${input.registerId}, ${input.shiftId}, 'cash_sale',
            ${totalCashPaidHalalas}, ${newExpectedCash}, 'SAR', 'invoice', ${invoiceId},
            ${input.cashierId}, now(), ${metaJson}::jsonb, now(), now()
          )
        `);
      } else {
        const shiftLogs = store.cashDrawerLogs.filter((l) => l.shiftId === input.shiftId);
        const lastLog = shiftLogs[shiftLogs.length - 1];
        const prevEntryHash = lastLog?.metadata?.entry_hash || GENESIS_AUDIT_HASH;
        const sequence = shiftLogs.length;

        const chainedMeta = createChainedAuditLogMetadata({
          prevEntryHash,
          practiceId: input.practiceId,
          shiftId: input.shiftId,
          registerId: input.registerId,
          entryType: "cash_sale",
          amountHalalas: totalCashPaidHalalas,
          balanceAfterHalalas: newExpectedCash,
          referenceType: "invoice",
          referenceId: invoiceId,
          performedBy: input.cashierId,
          performedAt: now,
          sequence,
        });

        store.cashDrawerLogs.push({
          id: cashDrawerLogId,
          practiceId: input.practiceId,
          registerId: input.registerId,
          shiftId: input.shiftId,
          entryType: "cash_sale",
          amountHalalas: totalCashPaidHalalas,
          balanceAfterHalalas: newExpectedCash,
          referenceType: "invoice",
          referenceId: invoiceId,
          performedBy: input.cashierId,
          performedAt: now,
          metadata: chainedMeta,
        });
      }
    }

    // Update shift totals
    if (db) {
      await db.execute(sql`
        UPDATE pos_shifts
        SET expected_cash_halalas = ${newExpectedCash},
            total_sales_halalas = ${newTotalSales},
            total_net_halalas = ${newTotalNet},
            updated_at = now()
        WHERE id = ${input.shiftId} AND practice_id = ${input.practiceId}
      `);
    } else {
      shiftState.expectedCashHalalas = newExpectedCash;
      shiftState.totalSalesHalalas = newTotalSales;
      shiftState.totalNetHalalas = newTotalNet;
    }

    // ------------------------------------------------------------------------
    // 8. Generate ZATCA Phase 1 QR TLV & Receipt Snapshot
    // ------------------------------------------------------------------------
    const sellerName = options.practiceName || "OpenVPM Veterinary Clinic";
    // A ZATCA QR must carry the clinic's own VAT number. When none is
    // configured (or it is malformed) the QR is omitted rather than issued
    // with a placeholder VAT number that belongs to nobody.
    const rawVat = (options.practiceVatNumber || "").trim();
    const vatNumber = isValidSaudiVatNumber(rawVat) ? rawVat : null;

    let zatcaQrPayload = "";
    if (vatNumber) {
      const tlvInput: ZatcaTlvInput = {
        sellerName,
        vatNumber,
        timestamp: now.toISOString(),
        total: invoiceTotals.totalSar,
        vatTotal: invoiceTotals.taxAmountSar,
        isTaxRegistered: true,
      };
      zatcaQrPayload = encodeZatcaTlv(tlvInput) || "";
    }

    const receipt: ReceiptSnapshot = {
      invoiceId,
      invoiceNumber,
      practiceId: input.practiceId,
      registerId: input.registerId,
      shiftId: input.shiftId,
      cashierId: input.cashierId,
      issueDate: now.toISOString(),
      documentType: "simplified_tax_invoice",
      documentTitleAr: "فاتورة ضريبية مبسطة",
      documentTitleEn: "Simplified Tax Invoice",
      totals: invoiceTotals,
      lines: input.items.map((it) => ({
        productId: it.productId,
        description: it.productName,
        quantity: it.quantity,
        unitPriceSar: it.unitPriceSar ? String(it.unitPriceSar) : (it.unitPriceHalalas! / 100).toFixed(2),
        totalSar: (
          (it.quantity *
            (it.unitPriceSar ? Number(it.unitPriceSar) : it.unitPriceHalalas! / 100))
        ).toFixed(2),
        taxCategory: it.taxCategory ?? "standard_15",
      })),
      payments: input.payments.map((p) => ({
        method: p.method,
        amountSar: (p.amountHalalas / 100).toFixed(2),
        amountHalalas: p.amountHalalas,
        transactionRef: p.transactionRef,
      })),
      cashTenderedSar: totalCashTenderedHalalas > 0 ? (totalCashTenderedHalalas / 100).toFixed(2) : undefined,
      cashChangeDueSar: cashChangeDueHalalas > 0 ? cashChangeDueSar : "0.00",
      cashChangeDueHalalas,
      zatcaQrPayload,
      isReprint: false,
    };

    return {
      invoiceId,
      invoiceNumber,
      status: "paid",
      totals: invoiceTotals,
      payments: paymentRecords,
      changeDueHalalas: cashChangeDueHalalas,
      changeDueSar,
      inventoryDeductions,
      shiftUpdate: {
        shiftId: input.shiftId,
        cashDrawerLogId,
        expectedCashHalalasAfter: newExpectedCash,
        totalSalesHalalasAfter: newTotalSales,
      },
      receipt,
      isReplay: false,
    };
  } finally {
    releaseLock();
  }
}
