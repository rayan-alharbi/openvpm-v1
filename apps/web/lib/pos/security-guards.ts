/**
 * POS Security & Data Integrity Guards
 *
 * Implements rigorous enterprise security and fraud-prevention protections for
 * point-of-sale checkout, shift closing, and cash drawer management:
 *
 * 1. Supervisor PIN & Discount Authority Verification:
 *    - Salted scrypt PIN hashes compared with timing-safe equality (`crypto.timingSafeEqual`).
 *    - Strict enforcement when cashier discounts exceed threshold (default > 15%).
 *    - Prevents unauthorized price tampering and unauthorized margin erosion.
 *
 * 2. State Machine Protections:
 *    - Double-close prevention: strictly prevents closing an already-closed shift.
 *    - Prevents opening shifts on inactive registers or registers with active open shifts.
 *    - Prevents running transactions or cash movements on closed shifts.
 *
 * 3. Cash Drawer Security:
 *    - Strictly rejects payouts or cash drops exceeding current drawer balance.
 *    - Prevents negative cash drawer amounts across all operations (payouts, drops, refunds).
 *    - Validates positive integer amounts in halalas.
 *
 * 4. Tamper-Evident Cash Drawer Audit Log:
 *    - Computes cryptographic hash chaining (`prev_entry_hash`, `entry_hash`) on POS drawer logs.
 *    - SHA-256 hash chaining guarantees that any retroactive row insertion, modification,
 *      or deletion breaks the cryptographic audit chain.
 *    - Full chain verification utility to audit shift journals.
 *
 * 5. Barcode Sanitization & Validation:
 *    - EAN-13 check digit validation (Modulo-10).
 *    - EAN-8 & UPC-A check digit validation.
 *    - GS1-128 Application Identifier (AI) parsing and prefix validation.
 *    - Internal SKU pattern enforcement.
 *    - Injection prevention: rejects SQL injection, XSS/HTML, shell metacharacters, and control bytes.
 */

import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";

// ============================================================================
// CONSTANTS & DEFAULTS
// ============================================================================

export const DEFAULT_MAX_CASHIER_DISCOUNT_PERCENT = 15; // 15%
export const DEFAULT_PIN_SALT = "openvpm_pos_supervisor_pin_salt_2026";
export const GENESIS_AUDIT_HASH =
  "0000000000000000000000000000000000000000000000000000000000000000";

// ============================================================================
// ERROR CLASSES
// ============================================================================

export type PosSecurityErrorCode =
  | "SUPERVISOR_OVERRIDE_REQUIRED"
  | "INVALID_SUPERVISOR_PIN"
  | "UNAUTHORIZED_SUPERVISOR_ROLE"
  | "INVALID_SHIFT_STATE_TRANSITION"
  | "REGISTER_INACTIVE"
  | "REGISTER_ALREADY_OPEN"
  | "SHIFT_ALREADY_CLOSED"
  | "SHIFT_NOT_OPEN"
  | "INSUFFICIENT_DRAWER_FUNDS"
  | "NEGATIVE_DRAWER_BALANCE"
  | "INVALID_DRAWER_AMOUNT"
  | "AUDIT_CHAIN_INTEGRITY_VIOLATION"
  | "INVALID_BARCODE"
  | "UNSAFE_BARCODE_INJECTION";

export class PosSecurityError extends Error {
  constructor(
    message: string,
    public readonly code: PosSecurityErrorCode,
    public readonly statusCode: number = 400,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "PosSecurityError";
  }
}

export class SupervisorOverrideRequiredError extends PosSecurityError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, "SUPERVISOR_OVERRIDE_REQUIRED", 403, details);
    this.name = "SupervisorOverrideRequiredError";
  }
}

export class InvalidSupervisorPinError extends PosSecurityError {
  constructor(
    message = "Invalid supervisor PIN. Manager authorization rejected.",
    details?: Record<string, unknown>
  ) {
    super(message, "INVALID_SUPERVISOR_PIN", 403, details);
    this.name = "InvalidSupervisorPinError";
  }
}

export class UnauthorizedSupervisorRoleError extends PosSecurityError {
  constructor(
    message = "User does not hold the required supervisor or admin role for discount overrides.",
    details?: Record<string, unknown>
  ) {
    super(message, "UNAUTHORIZED_SUPERVISOR_ROLE", 403, details);
    this.name = "UnauthorizedSupervisorRoleError";
  }
}

export class ShiftStateMachineError extends PosSecurityError {
  constructor(
    message: string,
    code: PosSecurityErrorCode = "INVALID_SHIFT_STATE_TRANSITION",
    statusCode = 400,
    details?: Record<string, unknown>
  ) {
    super(message, code, statusCode, details);
    this.name = "ShiftStateMachineError";
  }
}

export class CashDrawerSecurityError extends PosSecurityError {
  constructor(
    message: string,
    code: PosSecurityErrorCode = "INSUFFICIENT_DRAWER_FUNDS",
    details?: Record<string, unknown>
  ) {
    super(message, code, 400, details);
    this.name = "CashDrawerSecurityError";
  }
}

export class BarcodeValidationError extends PosSecurityError {
  constructor(
    message: string,
    code: PosSecurityErrorCode = "INVALID_BARCODE",
    details?: Record<string, unknown>
  ) {
    super(message, code, 400, details);
    this.name = "BarcodeValidationError";
  }
}

// ============================================================================
// 1. SUPERVISOR PIN & DISCOUNT AUTHORITY
// ============================================================================

/**
 * scrypt cost for supervisor PIN hashes. PINs are only 4–8 digits, so the
 * hash has to be slow and salted per PIN to resist offline guessing. 2^14
 * keeps one verify around 100 ms on modest hardware; the cost is stored in
 * each hash, so it can be raised later without breaking existing PINs.
 */
export const SUPERVISOR_PIN_SCRYPT_N = 2 ** 14;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 32;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_MIN_LOG_N = 10;
const SCRYPT_MAX_LOG_N = 20;
const SCRYPT_PREFIX = "scrypt";

function scryptAsync(
  pin: string,
  salt: Buffer,
  N: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      pin,
      salt,
      SCRYPT_KEY_LENGTH,
      // maxmem must exceed 128 * N * r; leave headroom for the largest N we accept.
      { N, r: SCRYPT_R, p: SCRYPT_P, maxmem: 256 * N * SCRYPT_R + 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

/**
 * Hashes a supervisor PIN as `scrypt$<N>$<saltBase64>$<hashBase64>` with a
 * fresh random salt, so equal PINs never share a hash.
 */
export async function hashSupervisorPin(
  pin: string,
  N: number = SUPERVISOR_PIN_SCRYPT_N,
): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const key = await scryptAsync(pin.trim(), salt, N);
  return [
    SCRYPT_PREFIX,
    String(N),
    salt.toString("base64"),
    key.toString("base64"),
  ].join("$");
}

/**
 * The previous format: HMAC-SHA256 hex under one shared salt. Kept only so
 * PINs enrolled before the scrypt format still verify (and get upgraded).
 */
export function legacyHashSupervisorPin(
  pin: string,
  salt: string = DEFAULT_PIN_SALT,
): string {
  return createHmac("sha256", salt).update(pin.trim(), "utf8").digest("hex");
}

/** True when a stored hash is in the old HMAC format and should be upgraded. */
export function isLegacySupervisorPinHash(storedHash: string): boolean {
  return /^[0-9a-f]{64}$/i.test(storedHash);
}

function parseScryptHash(
  storedHash: string,
): { N: number; salt: Buffer; key: Buffer } | null {
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== SCRYPT_PREFIX) return null;
  const N = Number(parts[1]);
  const logN = Math.log2(N);
  if (
    !Number.isInteger(logN) ||
    logN < SCRYPT_MIN_LOG_N ||
    logN > SCRYPT_MAX_LOG_N
  ) {
    return null;
  }
  const salt = Buffer.from(parts[2], "base64");
  const key = Buffer.from(parts[3], "base64");
  if (salt.length < 8 || key.length !== SCRYPT_KEY_LENGTH) return null;
  return { N, salt, key };
}

/**
 * Constant-time verification of a supervisor PIN against a stored hash in
 * either the scrypt format or the legacy HMAC format.
 */
export async function verifySupervisorPin(
  providedPin: string,
  storedHash: string,
  legacySalt: string = DEFAULT_PIN_SALT,
): Promise<boolean> {
  if (!providedPin || !storedHash) return false;
  try {
    const parsed = parseScryptHash(storedHash);
    if (parsed) {
      const computed = await scryptAsync(
        providedPin.trim(),
        parsed.salt,
        parsed.N,
      );
      return timingSafeEqual(computed, parsed.key);
    }
    if (!isLegacySupervisorPinHash(storedHash)) return false;
    const bufA = Buffer.from(legacyHashSupervisorPin(providedPin, legacySalt), "hex");
    const bufB = Buffer.from(storedHash, "hex");
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

/** Practice settings with supervisor PIN hashes removed, for API responses. */
export function withoutSupervisorPins<T>(settings: T): T {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return settings;
  }
  if (!("supervisorPins" in (settings as Record<string, unknown>))) return settings;
  const { supervisorPins: _hidden, ...rest } = settings as Record<string, unknown>;
  return rest as T;
}

export interface SupervisorOverrideCredentials {
  supervisorId: string;
  supervisorPin?: string;
  supervisorPinHash?: string;
  supervisorRole?: string;
  reason?: string;
}

export interface DiscountAuthorityItem {
  productName?: string;
  quantity: number;
  unitPriceHalalas?: number;
  unitPriceSar?: string | number;
  lineDiscountHalalas?: number;
  lineDiscountSar?: string | number;
}

export interface DiscountAuthorityCheckInput {
  items: DiscountAuthorityItem[];
  invoiceDiscountHalalas?: number;
  invoiceDiscountSar?: string | number;
  supervisorOverride?: SupervisorOverrideCredentials | null;
  maxCashierDiscountPercent?: number; // Defaults to 15%
  storedSupervisorPins?: Map<string, string> | Record<string, string>; // supervisorId -> pinHash
  pinSalt?: string;
  verifyPinFn?: (
    supervisorId: string,
    providedPin: string
  ) => Promise<boolean> | boolean;
  allowedSupervisorRoles?: string[]; // e.g. ['admin', 'veterinarian']
}

export interface DiscountAuthorityEvaluation {
  requiresOverride: boolean;
  isAuthorized: boolean;
  maxDiscountPercentDetected: number;
  exceededLines: Array<{
    description: string;
    grossHalalas: number;
    discountHalalas: number;
    discountPercent: number;
  }>;
  invoiceDiscountPercent: number;
  reason?: string;
}

/**
 * Evaluates whether checkout discounts exceed cashier authority threshold (> 15%)
 * and validates supervisor credentials if an override is required.
 */
export async function assertDiscountAuthority(
  input: DiscountAuthorityCheckInput
): Promise<DiscountAuthorityEvaluation> {
  const threshold =
    input.maxCashierDiscountPercent ?? DEFAULT_MAX_CASHIER_DISCOUNT_PERCENT;
  const exceededLines: DiscountAuthorityEvaluation["exceededLines"] = [];
  let maxDiscountPercentDetected = 0;
  let totalGrossHalalas = 0;

  // 1. Check each line item discount
  for (let i = 0; i < input.items.length; i++) {
    const item = input.items[i];
    const qty = Math.max(1, item.quantity);
    let unitHalalas = item.unitPriceHalalas;
    if (unitHalalas == null && item.unitPriceSar != null) {
      unitHalalas = Math.round(Number(item.unitPriceSar) * 100);
    }
    unitHalalas = unitHalalas ?? 0;
    const grossHalalas = qty * unitHalalas;
    totalGrossHalalas += grossHalalas;

    let discountHalalas = item.lineDiscountHalalas;
    if (discountHalalas == null && item.lineDiscountSar != null) {
      discountHalalas = Math.round(Number(item.lineDiscountSar) * 100);
    }
    discountHalalas = discountHalalas ?? 0;

    if (grossHalalas > 0 && discountHalalas > 0) {
      const discountPercent = (discountHalalas / grossHalalas) * 100;
      if (discountPercent > maxDiscountPercentDetected) {
        maxDiscountPercentDetected = discountPercent;
      }

      if (discountPercent > threshold) {
        exceededLines.push({
          description: item.productName || `Item #${i + 1}`,
          grossHalalas,
          discountHalalas,
          discountPercent: Number(discountPercent.toFixed(2)),
        });
      }
    }
  }

  // 2. Check invoice-level discount
  let invoiceDiscountHalalas = input.invoiceDiscountHalalas;
  if (invoiceDiscountHalalas == null && input.invoiceDiscountSar != null) {
    invoiceDiscountHalalas = Math.round(
      Number(input.invoiceDiscountSar) * 100
    );
  }
  invoiceDiscountHalalas = invoiceDiscountHalalas ?? 0;

  let invoiceDiscountPercent = 0;
  if (totalGrossHalalas > 0 && invoiceDiscountHalalas > 0) {
    invoiceDiscountPercent = (invoiceDiscountHalalas / totalGrossHalalas) * 100;
    if (invoiceDiscountPercent > maxDiscountPercentDetected) {
      maxDiscountPercentDetected = invoiceDiscountPercent;
    }
  }

  const invoiceDiscountExceeded = invoiceDiscountPercent > threshold;
  const requiresOverride =
    exceededLines.length > 0 || invoiceDiscountExceeded;

  // If within normal cashier authority, approval is automatic
  if (!requiresOverride) {
    return {
      requiresOverride: false,
      isAuthorized: true,
      maxDiscountPercentDetected: Number(
        maxDiscountPercentDetected.toFixed(2)
      ),
      exceededLines,
      invoiceDiscountPercent: Number(invoiceDiscountPercent.toFixed(2)),
    };
  }

  // 3. Supervisor Override is REQUIRED: strictly verify credentials
  const override = input.supervisorOverride;
  if (!override || !override.supervisorId) {
    const lineDetails = exceededLines
      .map((l) => `"${l.description}" (${l.discountPercent}%)`)
      .join(", ");
    const invoiceMsg = invoiceDiscountExceeded
      ? `Invoice discount (${invoiceDiscountPercent.toFixed(1)}%)`
      : "";
    const summary = [lineDetails, invoiceMsg].filter(Boolean).join(" and ");

    throw new SupervisorOverrideRequiredError(
      `Discount exceeds cashier authority threshold of ${threshold}%. Supervisor PIN override is required for: ${summary}.`,
      {
        threshold,
        maxDiscountPercentDetected: Number(
          maxDiscountPercentDetected.toFixed(2)
        ),
        exceededLines,
        invoiceDiscountPercent: Number(invoiceDiscountPercent.toFixed(2)),
      }
    );
  }

  // 4. Role Authorization Check (if role provided)
  const allowedRoles = input.allowedSupervisorRoles ?? ["admin", "veterinarian"];
  if (override.supervisorRole && !allowedRoles.includes(override.supervisorRole)) {
    throw new UnauthorizedSupervisorRoleError(
      `User role "${override.supervisorRole}" is not authorized for supervisor discount overrides. Allowed roles: ${allowedRoles.join(", ")}.`,
      { supervisorRole: override.supervisorRole, allowedRoles }
    );
  }

  // 5. Supervisor PIN Verification
  let pinValid = false;

  if (input.verifyPinFn && override.supervisorPin) {
    pinValid = await input.verifyPinFn(
      override.supervisorId,
      override.supervisorPin
    );
  } else if (override.supervisorPin) {
    // Only a server-held hash may verify a PIN. A hash supplied by the caller
    // is never trusted, or anyone could pair a PIN with its own hash.
    let storedHash: string | undefined;
    if (input.storedSupervisorPins) {
      if (input.storedSupervisorPins instanceof Map) {
        storedHash = input.storedSupervisorPins.get(override.supervisorId);
      } else {
        storedHash = input.storedSupervisorPins[override.supervisorId];
      }
    }

    if (storedHash) {
      pinValid = await verifySupervisorPin(
        override.supervisorPin,
        storedHash,
        input.pinSalt || DEFAULT_PIN_SALT
      );
    }
  }

  if (!pinValid) {
    throw new InvalidSupervisorPinError(
      `Invalid supervisor PIN for supervisor "${override.supervisorId}". Manager discount override rejected.`,
      { supervisorId: override.supervisorId }
    );
  }

  return {
    requiresOverride: true,
    isAuthorized: true,
    maxDiscountPercentDetected: Number(maxDiscountPercentDetected.toFixed(2)),
    exceededLines,
    invoiceDiscountPercent: Number(invoiceDiscountPercent.toFixed(2)),
    reason: override.reason,
  };
}

// ============================================================================
// 2. STATE MACHINE PROTECTIONS
// ============================================================================

export interface RegisterStateSnapshot {
  id: string;
  name?: string;
  code?: string;
  isActive: boolean;
  deletedAt?: Date | string | null;
}

export interface ShiftStateSnapshot {
  id: string;
  status: "open" | "closed" | string;
  registerId: string;
  openedAt?: Date | string;
  closedAt?: Date | string | null;
}

/**
 * Enforces state machine rules before opening a shift:
 * - Register must exist and be active.
 * - Register cannot already have an open shift.
 */
export function assertCanOpenShift(
  register: RegisterStateSnapshot,
  existingActiveShift?: ShiftStateSnapshot | null
): void {
  if (register.deletedAt) {
    throw new ShiftStateMachineError(
      `Register "${register.name || register.id}" has been deleted.`,
      "REGISTER_INACTIVE",
      404
    );
  }

  if (!register.isActive) {
    throw new ShiftStateMachineError(
      `Register "${register.name || register.code}" (${register.code || register.id}) is marked inactive and cannot open shifts.`,
      "REGISTER_INACTIVE",
      400
    );
  }

  if (existingActiveShift && existingActiveShift.status === "open") {
    throw new ShiftStateMachineError(
      `Register "${register.name || register.code}" already has an active open shift (Shift ID: ${existingActiveShift.id}). Close it before opening a new one.`,
      "REGISTER_ALREADY_OPEN",
      409
    );
  }
}

/**
 * Enforces state machine rules before closing a shift:
 * - Double-close protection: strictly rejects closing an already-closed shift.
 */
export function assertCanCloseShift(shift: ShiftStateSnapshot): void {
  if (shift.status !== "open" || shift.closedAt != null) {
    throw new ShiftStateMachineError(
      `Shift "${shift.id}" is already closed (closedAt: ${shift.closedAt || "recorded"}). Double-close rejected.`,
      "SHIFT_ALREADY_CLOSED",
      400,
      { shiftId: shift.id, status: shift.status }
    );
  }
}

/**
 * Enforces that a shift is active and open before allowing checkout, refunds, or drawer movements.
 */
export function assertShiftOpenForOperation(
  shift: ShiftStateSnapshot,
  operation = "Operation"
): void {
  if (shift.status !== "open" || shift.closedAt != null) {
    throw new ShiftStateMachineError(
      `Cannot perform ${operation}: Shift "${shift.id}" is closed (status: ${shift.status}). An active open shift is required.`,
      "SHIFT_NOT_OPEN",
      400,
      { shiftId: shift.id, status: shift.status }
    );
  }
}

// ============================================================================
// 3. CASH DRAWER SECURITY
// ============================================================================

export interface DrawerMovementValidationInput {
  entryType: "pay_in" | "payout" | "drop" | "cash_sale" | "cash_refund" | "opening_float" | "difference_adjustment" | string;
  amountHalalas: number;
  currentBalanceHalalas: number;
  allowNegativeAdjustment?: boolean; // Only for variance adjustments during close
}

export interface DrawerMovementValidationResult {
  deltaHalalas: number;
  balanceAfterHalalas: number;
}

/**
 * Strictly validates cash drawer movements:
 * - Amount must be a positive integer in halalas (1 SAR = 100 Halalas).
 * - Payouts and cash drops cannot exceed current cash drawer balance.
 * - Negative cash drawer balances are strictly rejected.
 */
export function assertCashDrawerMovementValid(
  input: DrawerMovementValidationInput
): DrawerMovementValidationResult {
  const { entryType, currentBalanceHalalas } = input;
  let amount = input.amountHalalas;

  if (entryType === "difference_adjustment") {
    if (!Number.isInteger(amount)) {
      throw new CashDrawerSecurityError(
        "Variance adjustment amount must be an integer in halalas.",
        "INVALID_DRAWER_AMOUNT"
      );
    }
    const balanceAfter = currentBalanceHalalas + amount;
    if (balanceAfter < 0 && !input.allowNegativeAdjustment) {
      throw new CashDrawerSecurityError(
        `Adjustment would produce negative drawer balance (${balanceAfter} halalas).`,
        "NEGATIVE_DRAWER_BALANCE"
      );
    }
    return { deltaHalalas: amount, balanceAfterHalalas: balanceAfter };
  }

  // All standard operations require amount > 0
  if (amount <= 0 || !Number.isInteger(amount) || isNaN(amount)) {
    throw new CashDrawerSecurityError(
      `Cash drawer movement amount must be a positive integer in halalas. Received: ${amount}.`,
      "INVALID_DRAWER_AMOUNT",
      { amount, entryType }
    );
  }

  let deltaHalalas = 0;

  if (entryType === "pay_in" || entryType === "cash_sale" || entryType === "opening_float") {
    deltaHalalas = amount;
  } else if (entryType === "payout" || entryType === "drop" || entryType === "cash_refund") {
    deltaHalalas = -amount;

    if (currentBalanceHalalas < amount) {
      const currentSar = (currentBalanceHalalas / 100).toFixed(2);
      const reqSar = (amount / 100).toFixed(2);
      throw new CashDrawerSecurityError(
        `Insufficient funds in cash drawer for ${entryType}. Current balance: ${currentSar} SAR (${currentBalanceHalalas} halalas), requested: ${reqSar} SAR (${amount} halalas). Payout/drop rejected.`,
        "INSUFFICIENT_DRAWER_FUNDS",
        {
          entryType,
          currentBalanceHalalas,
          requestedAmountHalalas: amount,
          deficitHalalas: amount - currentBalanceHalalas,
        }
      );
    }
  } else {
    throw new CashDrawerSecurityError(
      `Unrecognized cash drawer entry type: "${entryType}".`,
      "INVALID_DRAWER_AMOUNT"
    );
  }

  const balanceAfterHalalas = currentBalanceHalalas + deltaHalalas;

  if (balanceAfterHalalas < 0) {
    throw new CashDrawerSecurityError(
      `Cash drawer operation would result in negative balance (${balanceAfterHalalas} halalas). Operation rejected.`,
      "NEGATIVE_DRAWER_BALANCE",
      { balanceAfterHalalas, entryType }
    );
  }

  return { deltaHalalas, balanceAfterHalalas };
}

// ============================================================================
// 4. TAMPER-EVIDENT CASH DRAWER AUDIT LOG
// ============================================================================

export interface DrawerAuditLogHashInput {
  prevEntryHash: string;
  practiceId: string;
  shiftId: string;
  registerId: string;
  entryType: string;
  amountHalalas: number;
  balanceAfterHalalas: number;
  referenceType?: string | null;
  referenceId?: string | null;
  performedBy?: string | null;
  performedAt: Date | string;
  sequence?: number;
}

/**
 * Computes canonical cryptographic SHA-256 hash chaining for a cash drawer entry.
 */
export function calculateDrawerEntryHash(
  input: DrawerAuditLogHashInput
): string {
  const timestampStr =
    input.performedAt instanceof Date
      ? input.performedAt.toISOString()
      : new Date(input.performedAt).toISOString();

  const canonicalPayload = [
    input.prevEntryHash,
    input.practiceId,
    input.shiftId,
    input.registerId,
    input.entryType,
    input.amountHalalas,
    input.balanceAfterHalalas,
    input.referenceType || "",
    input.referenceId || "",
    input.performedBy || "",
    timestampStr,
    input.sequence ?? 0,
  ].join("|");

  return createHash("sha256").update(canonicalPayload, "utf8").digest("hex");
}

export interface ChainedDrawerLogMetadata {
  auditChain: {
    prev_entry_hash: string;
    entry_hash: string;
    sequence: number;
    version: "1.0";
    algorithm: "SHA-256";
  };
  prev_entry_hash: string;
  entry_hash: string;
  [key: string]: unknown;
}

/**
 * Creates tamper-evident metadata for a new cash drawer log row.
 */
export function createChainedAuditLogMetadata(
  input: DrawerAuditLogHashInput,
  extraMetadata: Record<string, unknown> = {}
): ChainedDrawerLogMetadata {
  const entryHash = calculateDrawerEntryHash(input);

  return {
    ...extraMetadata,
    auditChain: {
      prev_entry_hash: input.prevEntryHash,
      entry_hash: entryHash,
      sequence: input.sequence ?? 0,
      version: "1.0",
      algorithm: "SHA-256",
    },
    prev_entry_hash: input.prevEntryHash,
    entry_hash: entryHash,
  };
}

export interface AuditLogRecordLike {
  id?: string;
  practiceId: string;
  shiftId: string;
  registerId: string;
  entryType: string;
  amountHalalas: number;
  balanceAfterHalalas: number;
  referenceType?: string | null;
  referenceId?: string | null;
  performedBy?: string | null;
  performedAt: Date | string;
  metadata?: any;
}

export interface AuditChainVerificationResult {
  isValid: boolean;
  totalVerified: number;
  brokenIndex?: number;
  brokenAtLogId?: string;
  reason?: string;
  expectedHash?: string;
  actualHash?: string;
}

/**
 * Verifies the complete cryptographic hash chain of cash drawer logs for a shift.
 * If any row was modified, inserted, reordered, or deleted, verification fails immediately.
 */
export function verifyCashDrawerAuditChain(
  logs: AuditLogRecordLike[]
): AuditChainVerificationResult {
  if (!logs || logs.length === 0) {
    return { isValid: true, totalVerified: 0 };
  }

  let expectedPrevHash = GENESIS_AUDIT_HASH;

  for (let i = 0; i < logs.length; i++) {
    const log = logs[i];
    const meta = log.metadata || {};
    const recordedPrevHash: string | undefined =
      meta.prev_entry_hash || meta.auditChain?.prev_entry_hash;
    const recordedEntryHash: string | undefined =
      meta.entry_hash || meta.auditChain?.entry_hash;
    const sequence: number = meta.auditChain?.sequence ?? i;

    // 1. Check prev_entry_hash continuity
    if (i === 0) {
      if (recordedPrevHash && recordedPrevHash !== GENESIS_AUDIT_HASH) {
        return {
          isValid: false,
          totalVerified: i,
          brokenIndex: i,
          brokenAtLogId: log.id,
          reason: `Genesis log #0 has invalid prev_entry_hash. Expected "${GENESIS_AUDIT_HASH}", got "${recordedPrevHash}".`,
          expectedHash: GENESIS_AUDIT_HASH,
          actualHash: recordedPrevHash,
        };
      }
    } else {
      if (recordedPrevHash !== expectedPrevHash) {
        return {
          isValid: false,
          totalVerified: i,
          brokenIndex: i,
          brokenAtLogId: log.id,
          reason: `Audit chain linkage broken at entry #${i} (ID: ${log.id}). Previous hash mismatch: expected "${expectedPrevHash}", but found "${recordedPrevHash}".`,
          expectedHash: expectedPrevHash,
          actualHash: recordedPrevHash,
        };
      }
    }

    // 2. Recompute current entry hash
    const computedHash = calculateDrawerEntryHash({
      prevEntryHash: recordedPrevHash || expectedPrevHash,
      practiceId: log.practiceId,
      shiftId: log.shiftId,
      registerId: log.registerId,
      entryType: log.entryType,
      amountHalalas: log.amountHalalas,
      balanceAfterHalalas: log.balanceAfterHalalas,
      referenceType: log.referenceType,
      referenceId: log.referenceId,
      performedBy: log.performedBy,
      performedAt: log.performedAt,
      sequence,
    });

    if (recordedEntryHash && computedHash !== recordedEntryHash) {
      return {
        isValid: false,
        totalVerified: i,
        brokenIndex: i,
        brokenAtLogId: log.id,
        reason: `Cryptographic tamper detected at entry #${i} (ID: ${log.id}). Computed entry hash "${computedHash}" does not match recorded hash "${recordedEntryHash}".`,
        expectedHash: computedHash,
        actualHash: recordedEntryHash,
      };
    }

    expectedPrevHash = recordedEntryHash || computedHash;
  }

  return {
    isValid: true,
    totalVerified: logs.length,
  };
}

// ============================================================================
// 5. BARCODE SANITIZATION & VALIDATION
// ============================================================================

export type BarcodeType =
  | "ean13"
  | "ean8"
  | "upca"
  | "gs1_128"
  | "internal_sku";

export interface Gs1128ParsedData {
  gtin?: string;
  batch?: string;
  expiry?: string;
  serial?: string;
  sscc?: string;
  count?: string;
  [ai: string]: string | undefined;
}

export interface BarcodeValidationResult {
  isValid: boolean;
  sanitized: string;
  type?: BarcodeType;
  gs1Data?: Gs1128ParsedData;
  error?: string;
}

/**
 * Validates standard Modulo-10 check digit for EAN-13 barcodes.
 */
export function validateEan13CheckDigit(barcode: string): boolean {
  if (!/^\d{13}$/.test(barcode)) return false;
  const digits = barcode.split("").map(Number);
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += digits[i] * (i % 2 === 0 ? 1 : 3);
  }
  const checkDigit = (10 - (sum % 10)) % 10;
  return checkDigit === digits[12];
}

/**
 * Validates standard Modulo-10 check digit for EAN-8 barcodes.
 */
export function validateEan8CheckDigit(barcode: string): boolean {
  if (!/^\d{8}$/.test(barcode)) return false;
  const digits = barcode.split("").map(Number);
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    sum += digits[i] * (i % 2 === 0 ? 3 : 1);
  }
  const checkDigit = (10 - (sum % 10)) % 10;
  return checkDigit === digits[7];
}

/**
 * Validates standard Modulo-10 check digit for 12-digit UPC-A barcodes.
 */
export function validateUpcaCheckDigit(barcode: string): boolean {
  if (!/^\d{12}$/.test(barcode)) return false;
  const digits = barcode.split("").map(Number);
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    sum += digits[i] * (i % 2 === 0 ? 3 : 1);
  }
  const checkDigit = (10 - (sum % 10)) % 10;
  return checkDigit === digits[11];
}

/**
 * Parses and validates GS1-128 Application Identifiers.
 * Supports parenthesized format, e.g. `(01)06281000000019(17)261231(10)LOT456`
 * or plain format with standard AI prefixes.
 */
export function parseGs1128(raw: string): Gs1128ParsedData | null {
  const data: Gs1128ParsedData = {};

  // Clean GS1 prefix if symbology identifiers like ]C1 or [FNC1] are present
  const cleaned = raw.replace(/^(\]C1|\[FNC1\])/i, "").trim();

  // Pattern with parentheses: (01)...(17)...
  if (/\(\d{2,4}\)/.test(cleaned)) {
    const regex = /\((\d{2,4})\)([^()]+)/g;
    let match: RegExpExecArray | null;
    let found = false;

    while ((match = regex.exec(cleaned)) !== null) {
      found = true;
      const ai = match[1];
      const val = match[2].trim();

      if (ai === "01") data.gtin = val;
      else if (ai === "10") data.batch = val;
      else if (ai === "17") data.expiry = val;
      else if (ai === "21") data.serial = val;
      else if (ai === "00") data.sscc = val;
      else if (ai === "30") data.count = val;
      else data[ai] = val;
    }

    return found ? data : null;
  }

  // Plain AI sequence: starting with 01 (GTIN-14)
  if (cleaned.startsWith("01") && cleaned.length >= 16) {
    data.gtin = cleaned.slice(2, 16);
    let rest = cleaned.slice(16);

    // AI 17 (Expiry YYMMDD)
    if (rest.startsWith("17") && rest.length >= 8) {
      data.expiry = rest.slice(2, 8);
      rest = rest.slice(8);
    }

    // AI 10 (Batch/Lot up to 20 chars)
    if (rest.startsWith("10") && rest.length > 2) {
      data.batch = rest.slice(2);
    } else if (rest.startsWith("21") && rest.length > 2) {
      data.serial = rest.slice(2);
    }

    return data;
  }

  return null;
}

/**
 * Sanitizes input string and detects injection attacks:
 * - Strips ASCII control characters (0x00-0x1F, 0x7F).
 * - Detects SQL injection constructs.
 * - Detects script / HTML injection tags.
 * - Detects shell metacharacters.
 */
export function sanitizeBarcode(rawInput: string): string {
  if (typeof rawInput !== "string") return "";

  // Reject null bytes or ASCII control codes
  if (/[\x00-\x1F\x7F]/.test(rawInput)) {
    throw new BarcodeValidationError(
      "Barcode contains illegal control characters or null bytes.",
      "UNSAFE_BARCODE_INJECTION"
    );
  }

  const trimmed = rawInput.trim();

  // Detect SQL injection attempts
  const sqlInjectionPattern =
    /('|"|;|--|\/\*|\*\/|\b(UNION|SELECT|DROP|INSERT|DELETE|UPDATE|EXEC|XP_)\b)/i;
  if (sqlInjectionPattern.test(trimmed)) {
    throw new BarcodeValidationError(
      "Unsafe barcode pattern detected (SQL injection sequence rejected).",
      "UNSAFE_BARCODE_INJECTION"
    );
  }

  // Detect script / HTML tags
  if (/<[^>]*>|javascript:|data:/i.test(trimmed)) {
    throw new BarcodeValidationError(
      "Unsafe barcode pattern detected (script/HTML injection rejected).",
      "UNSAFE_BARCODE_INJECTION"
    );
  }

  // Detect shell metacharacters
  if (/[|&;`$><]/.test(trimmed)) {
    throw new BarcodeValidationError(
      "Unsafe barcode pattern detected (shell metacharacters rejected).",
      "UNSAFE_BARCODE_INJECTION"
    );
  }

  return trimmed;
}

/**
 * Validates barcode format against EAN-13, EAN-8, UPC-A, GS1-128, or internal clinic SKU patterns.
 */
export function validateBarcodeOrSku(rawInput: string): BarcodeValidationResult {
  let sanitized: string;
  try {
    sanitized = sanitizeBarcode(rawInput);
  } catch (err: any) {
    return {
      isValid: false,
      sanitized: String(rawInput || ""),
      error: err.message,
    };
  }

  if (!sanitized || sanitized.length === 0) {
    return {
      isValid: false,
      sanitized,
      error: "Barcode or SKU cannot be empty.",
    };
  }

  if (sanitized.length > 80) {
    return {
      isValid: false,
      sanitized,
      error: "Barcode or SKU exceeds maximum allowable length of 80 characters.",
    };
  }

  // 1. Check EAN-13 (13 digits)
  if (/^\d{13}$/.test(sanitized)) {
    const isValidEan13 = validateEan13CheckDigit(sanitized);
    if (isValidEan13) {
      return { isValid: true, sanitized, type: "ean13" };
    }
    return {
      isValid: false,
      sanitized,
      type: "ean13",
      error: `Invalid EAN-13 check digit for barcode "${sanitized}".`,
    };
  }

  // 2. Check UPC-A (12 digits)
  if (/^\d{12}$/.test(sanitized)) {
    const isValidUpca = validateUpcaCheckDigit(sanitized);
    if (isValidUpca) {
      return { isValid: true, sanitized, type: "upca" };
    }
    return {
      isValid: false,
      sanitized,
      type: "upca",
      error: `Invalid UPC-A check digit for barcode "${sanitized}".`,
    };
  }

  // 3. Check EAN-8 (8 digits)
  if (/^\d{8}$/.test(sanitized)) {
    const isValidEan8 = validateEan8CheckDigit(sanitized);
    if (isValidEan8) {
      return { isValid: true, sanitized, type: "ean8" };
    }
    return {
      isValid: false,
      sanitized,
      type: "ean8",
      error: `Invalid EAN-8 check digit for barcode "${sanitized}".`,
    };
  }

  // 4. Check GS1-128
  const gs1Data = parseGs1128(sanitized);
  if (gs1Data && (gs1Data.gtin || gs1Data.batch || gs1Data.expiry)) {
    // If GTIN is present in GS1, validate GTIN-14 check digit (if 14 digits)
    if (gs1Data.gtin && /^\d{14}$/.test(gs1Data.gtin)) {
      const gDigits = gs1Data.gtin.split("").map(Number);
      let sum = 0;
      for (let i = 0; i < 13; i++) {
        sum += gDigits[i] * (i % 2 === 0 ? 3 : 1);
      }
      const check = (10 - (sum % 10)) % 10;
      if (check !== gDigits[13]) {
        return {
          isValid: false,
          sanitized,
          type: "gs1_128",
          error: `Invalid GTIN-14 check digit inside GS1-128 barcode: "${gs1Data.gtin}".`,
        };
      }
    }
    return {
      isValid: true,
      sanitized,
      type: "gs1_128",
      gs1Data,
    };
  }

  // 5. Check Internal Clinic SKU Pattern
  // Clinic SKUs: 2 to 32 alphanumeric chars, allows hyphens, dots, underscores, forward slashes
  // e.g. "MED-10023", "VACC.RAB-01", "AMOX-250", "DIET/CAT/5KG"
  const internalSkuPattern = /^[A-Za-z0-9][A-Za-z0-9_./-]{1,31}$/;
  if (internalSkuPattern.test(sanitized)) {
    return {
      isValid: true,
      sanitized,
      type: "internal_sku",
    };
  }

  return {
    isValid: false,
    sanitized,
    error: `Barcode or SKU "${sanitized}" does not match recognized formats (EAN-13, EAN-8, UPC-A, GS1-128, or internal SKU).`,
  };
}

/**
 * Asserts barcode/SKU validity; throws BarcodeValidationError if invalid or unsafe.
 */
export function assertValidBarcodeOrSku(
  rawInput: string
): BarcodeValidationResult {
  const result = validateBarcodeOrSku(rawInput);
  if (!result.isValid) {
    throw new BarcodeValidationError(
      result.error || `Invalid barcode or SKU: "${rawInput}".`,
      "INVALID_BARCODE",
      { rawInput, sanitized: result.sanitized }
    );
  }
  return result;
}
