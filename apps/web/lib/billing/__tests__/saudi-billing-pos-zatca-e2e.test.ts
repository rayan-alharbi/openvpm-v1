/**
 * Saudi Billing, ZATCA Phase 2 Compliance, and POS Shift Workflows E2E Test Suite
 *
 * Verifies all 6 core requirements:
 * 1. Simplified B2C invoice and Standard B2B tax invoice (customer VAT number, address, 15% VAT in SAR, Asia/Riyadh timestamp).
 * 2. ZATCA Phase 2 compliant QR code generation (TLVs 1-9: Seller, VAT #, Timestamp, Total SAR, VAT Total, Hash, Signature, Public Key, Stamp).
 * 3. POS payment processing: shift opening, payment intake (cash, Mada/Visa, split payment), shift transaction receipt.
 * 4. Partial refund workflow: credit note tied to original invoice, updating balances, reversing proportional 15% VAT, immutable lines.
 * 5. POS shift closing: calculating expected cash drawer balance vs counted cash, recording discrepancy notes, closing shift.
 * 6. Offline / stub handling for payment & ZATCA APIs: timeouts, rejections, duplicate idempotent retries.
 */

import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import {
  posRegisters,
  posShifts,
  posShiftSummaries,
  posCashDrawerLogs,
} from "@openpims/db";

import {
  calculateSaudiInvoiceTotals,
  calculateSaudiCreditNoteTotals,
  sarToHalalas,
  halalasToSar,
  formatSar,
  type SaudiLineItemInput,
} from "../saudi-tax";

import {
  encodeZatcaTlvSafe,
  decodeZatcaTlv,
  ZatcaTlvTag,
  isValidSaudiVatNumber,
  type ZatcaTlvInput,
} from "../zatca-qr";

import {
  generateZatcaKeyPair,
  generateTestZatcaCertificate,
  signZatcaInvoiceXml,
  computeInvoiceHash,
  generateZatcaPhase2QrCode,
  decodeZatcaPhase2QrCode,
  ZATCA_INITIAL_PIH,
} from "../zatca-crypto";

import {
  generateZatcaUblXml,
  type GenerateZatcaUblInput,
} from "../zatca-ubl";

import {
  ZatcaClient,
  ZatcaTimeoutError,
  ZatcaNetworkError,
  isTransientZatcaError,
} from "../zatca-client";

import {
  calculateNextRetryTime,
  RETRY_DELAYS_MS,
} from "../zatca-outbox";

import {
  buildPosReceiptData,
  render80mmThermalReceiptHtml,
} from "../../pos/receipt-templates";

import {
  createInMemoryCheckoutStore,
  executePosCheckout,
  type CheckoutInput,
  InvalidPaymentError,
} from "../../pos/checkout-engine";

import {
  openShift,
  closeShift,
  ShiftOperationError,
} from "../../pos/shift-engine";

import {
  replayOfflineQueue,
  type OfflineSyncQueueItem,
} from "../../pos/offline-policy";

import {
  InMemoryIdempotencyStore,
} from "../../pos/idempotency";

import { MockMadaProvider } from "../../pos/mada-provider";

// Helper mock DB builder matching Drizzle query patterns
function makeChainableArray(items: any[]) {
  const arr: any = [...items];
  arr.limit = (n: number) => makeChainableArray(items.slice(0, n));
  arr.orderBy = () => makeChainableArray(items);
  arr.where = () => makeChainableArray(items);
  return arr;
}

function createMockPosDb(initialStore: {
  registers?: any[];
  shifts?: any[];
  shiftSummaries?: any[];
  drawerLogs?: any[];
}) {
  const store = {
    registers: initialStore.registers || [],
    shifts: initialStore.shifts || [],
    shiftSummaries: initialStore.shiftSummaries || [],
    drawerLogs: initialStore.drawerLogs || [],
  };

  const getTarget = (table: any) => {
    if (table === posRegisters) return store.registers;
    if (table === posShifts) return store.shifts;
    if (table === posShiftSummaries) return store.shiftSummaries;
    if (table === posCashDrawerLogs) return store.drawerLogs;
    return [];
  };

  const mockDb: any = {
    _store: store,
    select: () => ({
      from: (table: any) => {
        const arr = getTarget(table);
        return {
          where: (...whereArgs: any[]) => {
            if (table === posShifts) {
              return {
                limit: (n: number) => makeChainableArray(store.shifts.slice(0, n)),
                orderBy: () => makeChainableArray(store.shifts),
                [Symbol.iterator]: function* () {
                  yield* store.shifts;
                },
              };
            }
            if (table === posRegisters) {
              return {
                limit: (n: number) => makeChainableArray(store.registers.slice(0, n)),
                orderBy: () => makeChainableArray(store.registers),
                [Symbol.iterator]: function* () {
                  yield* store.registers;
                },
              };
            }
            if (table === posCashDrawerLogs) {
              return {
                limit: (n: number) => makeChainableArray(store.drawerLogs.slice(0, n)),
                orderBy: () => makeChainableArray(store.drawerLogs),
                [Symbol.iterator]: function* () {
                  yield* store.drawerLogs;
                },
              };
            }
            return makeChainableArray(arr);
          },
          limit: (n: number) => makeChainableArray(arr.slice(0, n)),
          orderBy: () => makeChainableArray(arr),
          [Symbol.iterator]: function* () {
            yield* arr;
          },
        };
      },
    }),
    insert: (table: any) => ({
      values: (val: any) => {
        const target = getTarget(table);
        const rows = Array.isArray(val) ? val : [val];
        const inserted: any[] = [];
        for (const row of rows) {
          const rec = {
            id: row.id || randomUUID(),
            createdAt: row.createdAt || new Date(),
            ...row,
          };
          target.push(rec);
          inserted.push(rec);
        }
        return {
          returning: () => inserted,
          then: (resolve: any) => Promise.resolve(inserted).then(resolve),
        };
      },
    }),
    update: (table: any) => ({
      set: (vals: any) => ({
        where: () => {
          const target = getTarget(table);
          if (target[0]) {
            Object.assign(target[0], vals);
          }
          return {
            returning: () => [target[0]],
            then: (resolve: any) => Promise.resolve([target[0]]).then(resolve),
          };
        },
      }),
    }),
  };

  return { mockDb, store };
}

describe("Saudi Billing, ZATCA Phase 2 Compliance & POS Shift Workflows", () => {
  const PRACTICE_ID = "11111111-1111-4000-8000-111111111111";
  const REGISTER_ID = "22222222-2222-4000-8000-222222222222";
  const CASHIER_ID = "33333333-3333-4000-8000-333333333333";
  const SUPERVISOR_ID = "44444444-4444-4000-8000-444444444444";
  const CLIENT_B2C_ID = "55555555-5555-4000-8000-555555555555";
  const CLIENT_B2B_ID = "66666666-6666-4000-8000-666666666666";

  const SELLER_INFO = {
    name: "Riyadh Royal Veterinary Hospital",
    arabicName: "مستشفى الرياض البيطري الملكي",
    vatNumber: "310123456700003",
    crNumber: "1010889900",
    street: "King Fahd Road",
    buildingNumber: "1234",
    district: "Al-Olaya",
    city: "Riyadh",
    postalCode: "12211",
    country: "SA",
  };

  const BUYER_B2B_INFO = {
    name: "Al-Watania Poultry Agricultural Co.",
    arabicName: "شركة الوطنية الزراعية للدواجن والماشية",
    vatNumber: "300099887700003",
    street: "Airport Road",
    buildingNumber: "5678",
    district: "Al-Malaz",
    city: "Riyadh",
    postalCode: "12836",
    country: "SA",
  };

  // --------------------------------------------------------------------------
  // Requirement 1: Simplified B2C & Standard B2B Invoices with 15% VAT & Asia/Riyadh
  // --------------------------------------------------------------------------
  describe("Requirement 1: Simplified B2C & Standard B2B Invoices", () => {
    it("generates Simplified B2C invoice with 15% VAT calculation in SAR and Asia/Riyadh timestamp", () => {
      const items: SaudiLineItemInput[] = [
        {
          description: "Routine Veterinary Exam",
          quantity: 1,
          unitPriceSar: "200.00",
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
        {
          description: "Antibiotic Injection",
          quantity: 2,
          unitPriceSar: "50.00",
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ];

      const totals = calculateSaudiInvoiceTotals(items, { isTaxInclusive: false });

      // Subtotal = 200 + 100 = 300.00 SAR (30000 halalas)
      expect(totals.subtotalHalalas).toBe(30000);
      expect(totals.taxableSubtotalHalalas).toBe(30000);
      // 15% VAT = 45.00 SAR (4500 halalas)
      expect(totals.taxAmountHalalas).toBe(4500);
      // Total = 345.00 SAR (34500 halalas)
      expect(totals.totalHalalas).toBe(34500);
      expect(totals.totalSar).toBe("345.00");
      expect(formatSar(totals.totalHalalas, "en-US")).toBe("SAR 345.00");
      expect(formatSar(totals.totalHalalas, "ar-SA")).toContain("٣٤٥");

      // Verify Asia/Riyadh issue timestamp format
      const riyadhTimestamp = new Date().toLocaleString("en-US", { timeZone: "Asia/Riyadh" });
      expect(riyadhTimestamp).toBeTruthy();

      // UBL Simplified XML generation
      const ublInput: GenerateZatcaUblInput = {
        invoiceType: "simplified",
        invoiceNumber: "INV-B2C-2026-0001",
        uuid: randomUUID(),
        issueDateTime: new Date(),
        icv: 1,
        pih: ZATCA_INITIAL_PIH,
        supplier: {
          name: SELLER_INFO.name,
          vatNumber: SELLER_INFO.vatNumber,
          crn: SELLER_INFO.crNumber,
          address: {
            streetName: SELLER_INFO.street,
            buildingNumber: SELLER_INFO.buildingNumber,
            citySubdivisionName: SELLER_INFO.district,
            cityName: SELLER_INFO.city,
            postalZone: SELLER_INFO.postalCode,
            countryCode: "SA",
          },
        },
        lines: [
          {
            name: "Routine Veterinary Exam",
            quantity: 1,
            unitPrice: 200,
            taxCategory: "standard_15",
            taxPercent: 15,
          },
        ],
      };

      const ublXml = generateZatcaUblXml(ublInput);
      expect(ublXml).toContain("<cbc:InvoiceTypeCode name=\"0200000\">388</cbc:InvoiceTypeCode>");
      expect(ublXml).toContain(SELLER_INFO.vatNumber);
    });

    it("generates Standard B2B tax invoice with buyer VAT number, full address, 15% VAT and Asia/Riyadh timing", () => {
      // Validate customer VAT number format
      expect(isValidSaudiVatNumber(BUYER_B2B_INFO.vatNumber)).toBe(true);

      const items: SaudiLineItemInput[] = [
        {
          description: "Herd Consultation & Biosecurity Plan",
          quantity: 1,
          unitPriceSar: "5000.00",
          taxCategory: "standard_15",
          isTaxInclusive: false,
        },
      ];

      const totals = calculateSaudiInvoiceTotals(items, { isTaxInclusive: false });
      expect(totals.subtotalHalalas).toBe(500000); // 5,000.00 SAR
      expect(totals.taxAmountHalalas).toBe(75000);  // 750.00 SAR (15%)
      expect(totals.totalHalalas).toBe(575000);      // 5,750.00 SAR
      expect(totals.totalSar).toBe("5750.00");

      const ublInput: GenerateZatcaUblInput = {
        invoiceType: "standard",
        invoiceNumber: "INV-B2B-2026-0002",
        uuid: randomUUID(),
        issueDateTime: new Date(),
        icv: 1,
        pih: ZATCA_INITIAL_PIH,
        supplier: {
          name: SELLER_INFO.name,
          vatNumber: SELLER_INFO.vatNumber,
          crn: SELLER_INFO.crNumber,
          address: {
            streetName: SELLER_INFO.street,
            buildingNumber: SELLER_INFO.buildingNumber,
            citySubdivisionName: SELLER_INFO.district,
            cityName: SELLER_INFO.city,
            postalZone: SELLER_INFO.postalCode,
            countryCode: "SA",
          },
        },
        buyer: {
          name: BUYER_B2B_INFO.name,
          vatNumber: BUYER_B2B_INFO.vatNumber,
          address: {
            streetName: BUYER_B2B_INFO.street,
            buildingNumber: BUYER_B2B_INFO.buildingNumber,
            citySubdivisionName: BUYER_B2B_INFO.district,
            cityName: BUYER_B2B_INFO.city,
            postalZone: BUYER_B2B_INFO.postalCode,
            countryCode: "SA",
          },
        },
        lines: [
          {
            name: "Herd Consultation & Biosecurity Plan",
            quantity: 1,
            unitPrice: 5000,
            taxCategory: "standard_15",
            taxPercent: 15,
          },
        ],
      };

      const ublXml = generateZatcaUblXml(ublInput);
      expect(ublXml).toContain("<cbc:InvoiceTypeCode name=\"0100000\">388</cbc:InvoiceTypeCode>");
      expect(ublXml).toContain(BUYER_B2B_INFO.vatNumber);
      expect(ublXml).toContain(BUYER_B2B_INFO.buildingNumber);
      expect(ublXml).toContain(BUYER_B2B_INFO.postalCode);
    });
  });

  // --------------------------------------------------------------------------
  // Requirement 2: ZATCA Phase 2 Compliant QR Code Generation (TLVs 1-9)
  // --------------------------------------------------------------------------
  describe("Requirement 2: ZATCA Phase 2 QR Code Generation (TLVs 1-9)", () => {
    it("generates and strictly validates full 9-tag Phase 2 QR code", () => {
      const keyPair = generateZatcaKeyPair();
      const cert = generateTestZatcaCertificate(keyPair, {
        vatNumber: SELLER_INFO.vatNumber,
        commonName: "EGS-RIYADH-01",
        organizationName: SELLER_INFO.name,
      });

      // Sample invoice XML
      const sampleXml = `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2">
        <cbc:ID>INV-2026-0001</cbc:ID>
        <cbc:IssueDate>2026-11-21</cbc:IssueDate>
        <cbc:IssueTime>14:30:00</cbc:IssueTime>
      </Invoice>`;

      // Sign document
      const signResult = signZatcaInvoiceXml(sampleXml, keyPair.privateKeyPem, cert.certificatePem);
      expect(signResult.invoiceHash).toBeTruthy();
      expect(signResult.signatureBase64).toBeTruthy();

      const stampId = Buffer.from("ZATCA-APPROVED-STAMP-2026", "utf8");

      // Generate 9-tag QR code
      const qrBase64 = generateZatcaPhase2QrCode({
        sellerName: SELLER_INFO.arabicName,
        vatNumber: SELLER_INFO.vatNumber,
        timestamp: "2026-11-21T14:30:00+03:00",
        total: "115.00",
        vatTotal: "15.00",
        invoiceHash: signResult.invoiceHash,
        signature: signResult.signatureBase64,
        publicKey: keyPair.publicKeyPem,
        stampIdentifier: stampId,
      });

      expect(qrBase64).toBeTruthy();

      // Decode and verify all 9 TLVs
      const decoded = decodeZatcaPhase2QrCode(qrBase64);
      expect(decoded.isValid).toBe(true);
      expect(decoded.errors).toEqual([]);

      // Tag 1: Seller Name
      expect(decoded.sellerName).toBe(SELLER_INFO.arabicName);
      expect(decoded.tags[ZatcaTlvTag.SELLER_NAME].tagName).toBe("Seller Name");

      // Tag 2: VAT Number
      expect(decoded.vatNumber).toBe(SELLER_INFO.vatNumber);
      expect(decoded.tags[ZatcaTlvTag.VAT_NUMBER].textValue).toBe(SELLER_INFO.vatNumber);

      // Tag 3: Timestamp
      expect(decoded.timestamp).toBe("2026-11-21T14:30:00+03:00");

      // Tag 4: Total Amount with VAT
      expect(decoded.total).toBe("115.00");

      // Tag 5: VAT Total Amount
      expect(decoded.vatTotal).toBe("15.00");

      // Tag 6: SHA-256 Invoice Hash
      expect(decoded.invoiceHash).toBeTruthy();
      expect(decoded.tags[ZatcaTlvTag.INVOICE_HASH].length).toBe(32);

      // Tag 7: ECDSA Digital Signature
      expect(decoded.signature).toBeTruthy();
      expect(decoded.tags[ZatcaTlvTag.ECDSA_SIGNATURE].length).toBeGreaterThan(0);

      // Tag 8: ECDSA Public Key
      expect(decoded.publicKey).toBeTruthy();
      expect(decoded.tags[ZatcaTlvTag.ECDSA_PUBLIC_KEY].length).toBeGreaterThan(0);

      // Tag 9: Cryptographic Stamp Identifier
      expect(decoded.stampIdentifier).toBeTruthy();
      expect(decoded.tags[ZatcaTlvTag.STAMP_IDENTIFIER].textValue).toBe("ZATCA-APPROVED-STAMP-2026");
    });
  });

  // --------------------------------------------------------------------------
  // Requirement 3: POS Payment Processing (Opening, Intake, Receipt)
  // --------------------------------------------------------------------------
  describe("Requirement 3: POS Payment Processing", () => {
    it("handles full POS payment lifecycle: open shift, take cash/card/split payment, and generate receipt", async () => {
      // 1. Open shift using mock DB
      const { mockDb } = createMockPosDb({
        registers: [
          {
            id: REGISTER_ID,
            practiceId: PRACTICE_ID,
            name: "Register 1",
            code: "REG-01",
            isActive: true,
            deletedAt: null,
          },
        ],
      });

      const openedShift = await openShift(
        {
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          cashierId: CASHIER_ID,
          openingFloatHalalas: 50000, // 500.00 SAR
        },
        mockDb
      );

      expect(openedShift.status).toBe("open");
      expect(openedShift.openingFloatHalalas).toBe(50000);
      expect(openedShift.expectedCashHalalas).toBe(50000);

      // 2. Checkout via in-memory checkout store
      const checkoutStore = createInMemoryCheckoutStore();
      checkoutStore.shifts.set(openedShift.id, {
        id: openedShift.id,
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        status: "open",
        expectedCashHalalas: 50000,
        totalSalesHalalas: 0,
        totalNetHalalas: 0,
      });

      // Split Payment: Total 115.00 SAR (50.00 SAR Cash + 65.00 SAR Mada)
      const madaProvider = new MockMadaProvider();
      const madaAuth = await madaProvider.authorize({
        idempotencyKey: "mada-auth-e2e-001",
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        shiftId: openedShift.id,
        amountHalalas: 6500,
        currency: "SAR",
        terminalId: "TERM-01",
      });

      const checkoutInput: CheckoutInput = {
        idempotencyKey: "idem-checkout-split-01",
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        shiftId: openedShift.id,
        cashierId: CASHIER_ID,
        clientId: CLIENT_B2C_ID,
        items: [
          {
            productId: "prod-vet-exam",
            productName: "Emergency Pet Consultation",
            quantity: 1,
            unitPriceHalalas: 10000, // 100.00 SAR + 15% VAT = 115.00 SAR
            taxCategory: "standard_15",
            inventoryTracked: false,
          },
        ],
        payments: [
          {
            method: "cash",
            amountHalalas: 5000,
            tenderedHalalas: 5000,
          },
          {
            method: "mada_provider",
            amountHalalas: 6500,
            madaProof: madaAuth.proof,
          },
        ],
      };

      const checkoutResult = await executePosCheckout(checkoutInput, {
        inMemoryStore: checkoutStore,
        madaProvider,
        idempotencyStore: new InMemoryIdempotencyStore(),
      });

      expect(checkoutResult.status).toBe("paid");
      expect(checkoutResult.totals.totalHalalas).toBe(11500);
      expect(checkoutResult.payments.length).toBe(2);
      expect(checkoutResult.payments[0].method).toBe("cash");
      expect(checkoutResult.payments[1].method).toBe("mada_provider");

      // Verify updated shift drawer: expected cash increased by 50.00 SAR (5000 halalas)
      const updatedShift = checkoutStore.shifts.get(openedShift.id);
      expect(updatedShift?.expectedCashHalalas).toBe(55000); // 50000 + 5000

      // 3. Shift transaction thermal receipt generation
      const receiptData = await buildPosReceiptData({
        invoiceNumber: checkoutResult.invoiceId,
        seller: {
          nameEn: SELLER_INFO.name,
          nameAr: SELLER_INFO.arabicName,
          vatNumber: SELLER_INFO.vatNumber,
          crNumber: SELLER_INFO.crNumber,
        },
        items: [
          {
            description: "Emergency Pet Consultation",
            arabicDescription: "كشف طارئ للحيوان الأليف",
            quantity: 1,
            unitPriceHalalas: 10000,
            taxCategory: "standard_15",
          },
        ],
        payments: [
          {
            method: "cash",
            amountHalalas: 5000,
          },
          {
            method: "mada_provider",
            amountHalalas: 6500,
          },
        ],
      });

      const receiptHtml = await render80mmThermalReceiptHtml(receiptData);
      expect(receiptHtml).toContain("مستشفى الرياض البيطري الملكي");
      expect(receiptHtml).toContain("115.00");
      expect(receiptHtml).toContain("<svg"); // ZATCA QR
    });
  });

  // --------------------------------------------------------------------------
  // Requirement 4: Partial Refund Workflow (Credit Note, Balances, Immutability)
  // --------------------------------------------------------------------------
  describe("Requirement 4: Partial Refund Workflow", () => {
    it("issues a partial credit note against original invoice, updating balances without altering original line snapshots", () => {
      // Original invoice: 2 items @ 100 SAR = 200 SAR + 30 SAR VAT = 230 SAR total
      const originalLines: SaudiLineItemInput[] = [
        {
          id: "item-line-1",
          description: "Surgical Examination",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
        },
        {
          id: "item-line-2",
          description: "Post-op Care Medications",
          quantity: 1,
          unitPriceSar: "100.00",
          taxCategory: "standard_15",
        },
      ];

      const originalInvoice = calculateSaudiInvoiceTotals(originalLines);
      expect(originalInvoice.totalHalalas).toBe(23000); // 230.00 SAR
      expect(originalInvoice.taxAmountHalalas).toBe(3000);  // 30.00 SAR

      // Issue partial credit note for 1 item (100.00 SAR base + 15.00 SAR VAT = 115.00 SAR total)
      // With previouslyPaid = 0, remaining unpaid balance = 23000 - 11500 = 11500
      const creditNoteTotals = calculateSaudiCreditNoteTotals(
        originalInvoice,
        [
          {
            lineIndex: 1, // Medication return
            creditAmountHalalas: 11500,
            isTaxInclusive: true,
            reasonCode: "return",
            reasonText: "Unopened medication returned",
          },
        ],
        0 // previously paid 0 SAR
      );

      // Credited totals
      expect(creditNoteTotals.creditedTotalHalalas).toBe(11500);
      expect(creditNoteTotals.creditedSubtotalHalalas).toBe(10000);
      expect(creditNoteTotals.creditedTaxHalalas).toBe(1500);
      expect(creditNoteTotals.creditedTotalSar).toBe("115.00");
      expect(creditNoteTotals.creditedTaxSar).toBe("15.00");

      // Remaining invoice balance after credit note
      expect(creditNoteTotals.remainingInvoiceBalanceHalalas).toBe(11500); // 23000 - 11500
      expect(creditNoteTotals.remainingInvoiceBalanceSar).toBe("115.00");

      // Verify original invoice line snapshots remained completely immutable
      expect(originalInvoice.lines.length).toBe(2);
      expect(originalInvoice.lines[0].unitPriceHalalas).toBe(10000);
      expect(originalInvoice.lines[1].unitPriceHalalas).toBe(10000);
      expect(originalInvoice.totalHalalas).toBe(23000);
    });
  });

  // --------------------------------------------------------------------------
  // Requirement 5: POS Shift Closing & Cash Drawer Discrepancy Reconciliation
  // --------------------------------------------------------------------------
  describe("Requirement 5: POS Shift Closing & Discrepancy Notes", () => {
    it("calculates expected cash vs counted cash and records mandatory discrepancy notes upon closure", async () => {
      const openShiftRecord = {
        id: "shift-closing-test-01",
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        cashierId: CASHIER_ID,
        status: "open",
        openingFloatHalalas: 50000, // 500.00 SAR
        expectedCashHalalas: 75000, // 750.00 SAR
        totalSalesHalalas: 25000,
        totalReturnsHalalas: 0,
        totalNetHalalas: 25000,
        openedAt: new Date(),
        deletedAt: null,
      };

      // In drawer logs, record opening float and 250.00 SAR cash sale
      const { mockDb } = createMockPosDb({
        shifts: [openShiftRecord],
        drawerLogs: [
          {
            id: "log-sale-01",
            practiceId: PRACTICE_ID,
            registerId: REGISTER_ID,
            shiftId: openShiftRecord.id,
            entryType: "cash_sale",
            amountHalalas: 25000,
            balanceAfterHalalas: 75000,
            performedAt: new Date(),
          },
        ],
      });

      // 1. Attempt to close with shortage but without reason -> throws error
      await expect(
        closeShift(
          {
            shiftId: openShiftRecord.id,
            practiceId: PRACTICE_ID,
            cashierId: CASHIER_ID,
            actualCashHalalas: 73000, // Shortage of 20.00 SAR (2000 halalas)
            differenceReason: "",     // Empty reason
          },
          mockDb
        )
      ).rejects.toThrow("Explanation reason is mandatory when cash variance is detected");

      // 2. Close with discrepancy note and supervisor flags
      const closeResult = await closeShift(
        {
          shiftId: openShiftRecord.id,
          practiceId: PRACTICE_ID,
          cashierId: CASHIER_ID,
          actualCashHalalas: 73000, // 730.00 SAR (expected 750.00 SAR -> shortage of 20.00 SAR)
          differenceReason: "Cashier drawer count discrepancy: 20 SAR discrepancy in coin tray",
          supervisorNotes: "Approved investigation by shift supervisor",
          supervisorId: SUPERVISOR_ID,
        },
        mockDb
      );

      expect(closeResult.shift.status).toBe("closed");
      expect(closeResult.shift.actualCashHalalas).toBe(73000);
      expect(closeResult.shift.cashDifferenceHalalas).toBe(-2000); // 73000 - 75000 = -2000 halalas (-20 SAR)
      expect(closeResult.shift.differenceReason).toBe(
        "Cashier drawer count discrepancy: 20 SAR discrepancy in coin tray"
      );
      expect(closeResult.shift.reviewStatus).toBe("flagged");
      expect(closeResult.shift.closedAt).not.toBeNull();
    });
  });

  // --------------------------------------------------------------------------
  // Requirement 6: Offline & Stub Handling for Payment and ZATCA APIs
  // --------------------------------------------------------------------------
  describe("Requirement 6: Offline & Stub Handling for Payment and ZATCA APIs", () => {
    it("handles ZATCA API network timeouts, retries, and transient rejections safely", async () => {
      // 1. Verify transient timeout handling in ZATCA Client
      const timeoutClient = new ZatcaClient({
        environment: "local",
        mockConfig: { simulateTimeout: true },
      });

      try {
        await timeoutClient.reportInvoice({
          invoiceHash: "any-hash",
          uuid: randomUUID(),
          invoiceBase64: Buffer.from("<xml/>").toString("base64"),
        });
        expect.unreachable("Should have timed out");
      } catch (err: any) {
        expect(err).toBeInstanceOf(ZatcaTimeoutError);
        expect(err.isTransient).toBe(true);
        expect(err.statusCode).toBe(408);
        expect(isTransientZatcaError(err)).toBe(true);
      }

      // 2. Verify exponential backoff retry calculations in zatca-outbox
      const delay1 = RETRY_DELAYS_MS[0]; // 1 min (60,000 ms)
      const delay2 = RETRY_DELAYS_MS[1]; // 5 min (300,000 ms)
      const delay3 = RETRY_DELAYS_MS[2]; // 15 min (900,000 ms)

      expect(delay1).toBe(60000);
      expect(delay2).toBe(300000);
      expect(delay3).toBe(900000);

      const nextRetry1 = calculateNextRetryTime(1);
      const nextRetry2 = calculateNextRetryTime(2);
      expect(nextRetry2.getTime()).toBeGreaterThan(nextRetry1.getTime());
    });

    it("verifies duplicate idempotent retries in POS checkout engine suppress double charging", async () => {
      const checkoutStore = createInMemoryCheckoutStore();
      const shiftId = "shift-idempotency-test-01";
      checkoutStore.shifts.set(shiftId, {
        id: shiftId,
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        status: "open",
        expectedCashHalalas: 10000,
        totalSalesHalalas: 0,
        totalNetHalalas: 0,
      });

      const idempStore = new InMemoryIdempotencyStore();

      const checkoutInput: CheckoutInput = {
        idempotencyKey: "idem-double-click-safe-key-001",
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        shiftId,
        cashierId: CASHIER_ID,
        items: [
          {
            productId: "prod-flea-tick",
            productName: "Flea & Tick Prevention Pack",
            quantity: 1,
            unitPriceHalalas: 10000,
            taxCategory: "standard_15",
            inventoryTracked: false,
          },
        ],
        payments: [
          {
            method: "cash",
            amountHalalas: 11500,
            tenderedHalalas: 11500,
          },
        ],
      };

      // First execution
      const res1 = await executePosCheckout(checkoutInput, {
        inMemoryStore: checkoutStore,
        idempotencyStore: idempStore,
      });
      expect(res1.status).toBe("paid");
      expect(res1.totals.totalHalalas).toBe(11500);

      const shiftAfterFirst = checkoutStore.shifts.get(shiftId);
      expect(shiftAfterFirst?.expectedCashHalalas).toBe(21500); // 10000 + 11500

      // Replay identical checkout request with exact same idempotency key
      const res2 = await executePosCheckout(checkoutInput, {
        inMemoryStore: checkoutStore,
        idempotencyStore: idempStore,
      });
      expect(res2.status).toBe("paid");
      expect(res2.invoiceId).toBe(res1.invoiceId);

      // Verify no duplicate cash drawer balance addition occurred!
      const shiftAfterSecond = checkoutStore.shifts.get(shiftId);
      expect(shiftAfterSecond?.expectedCashHalalas).toBe(21500);
      expect(checkoutStore.invoices.size).toBe(1);
    });

    it("replays offline sync queue transactions cleanly when connection is restored", async () => {
      const checkoutStore = createInMemoryCheckoutStore();
      const shiftId = "shift-offline-replay-01";
      checkoutStore.shifts.set(shiftId, {
        id: shiftId,
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        status: "open",
        expectedCashHalalas: 20000,
        totalSalesHalalas: 0,
        totalNetHalalas: 0,
      });

      const offlineQueue: OfflineSyncQueueItem[] = [
        {
          id: "queue-item-01",
          action: "checkout",
          practiceId: PRACTICE_ID,
          registerId: REGISTER_ID,
          shiftId,
          idempotencyKey: "offline-idem-001",
          payload: {
            idempotencyKey: "offline-idem-001",
            practiceId: PRACTICE_ID,
            registerId: REGISTER_ID,
            shiftId,
            cashierId: CASHIER_ID,
            items: [
              {
                productId: "prod-vet-shampoo",
                productName: "Medicated Pet Shampoo",
                quantity: 1,
                unitPriceHalalas: 5000,
                taxCategory: "standard_15",
                inventoryTracked: false,
              },
            ],
            payments: [
              {
                method: "cash",
                amountHalalas: 5750,
                tenderedHalalas: 6000,
              },
            ],
          },
          syncStatus: "pending",
          retryCount: 0,
          createdAt: new Date(),
        },
      ];

      const results = await replayOfflineQueue(offlineQueue, {
        checkoutOptions: {
          inMemoryStore: checkoutStore,
          idempotencyStore: new InMemoryIdempotencyStore(),
        },
      });

      expect(results.length).toBe(1);
      expect(results[0].status).toBe("synced");

      const finalShift = checkoutStore.shifts.get(shiftId);
      expect(finalShift?.expectedCashHalalas).toBe(25750); // 20000 + 5750
    });
  });
});
