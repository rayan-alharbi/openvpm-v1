import { describe, it, expect } from "vitest";
import {
  hashSupervisorPin,
  legacyHashSupervisorPin,
  isLegacySupervisorPinHash,
  verifySupervisorPin,
  withoutSupervisorPins,
  assertDiscountAuthority,
  assertCanOpenShift,
  assertCanCloseShift,
  assertShiftOpenForOperation,
  assertCashDrawerMovementValid,
  calculateDrawerEntryHash,
  createChainedAuditLogMetadata,
  verifyCashDrawerAuditChain,
  validateEan13CheckDigit,
  validateEan8CheckDigit,
  validateUpcaCheckDigit,
  parseGs1128,
  sanitizeBarcode,
  validateBarcodeOrSku,
  assertValidBarcodeOrSku,
  GENESIS_AUDIT_HASH,
  DEFAULT_MAX_CASHIER_DISCOUNT_PERCENT,
  SupervisorOverrideRequiredError,
  InvalidSupervisorPinError,
  UnauthorizedSupervisorRoleError,
  CashDrawerSecurityError,
  ShiftStateMachineError,
  BarcodeValidationError,
} from "../security-guards";
import { executePosCheckout, createInMemoryCheckoutStore } from "../checkout-engine";

describe("POS Security Guards & Data Integrity Engine", () => {
  // ==========================================================================
  // 1. SUPERVISOR PIN & DISCOUNT AUTHORITY
  // ==========================================================================
  describe("Supervisor PIN & Discount Authority Verification", () => {
    const salt = "test_salt_openvpm_123";
    const managerPin = "1234";
    const managerHash = legacyHashSupervisorPin(managerPin, salt);

    it("hashes PINs with salted scrypt so equal PINs never share a hash", async () => {
      const hash1 = await hashSupervisorPin("5678");
      const hash2 = await hashSupervisorPin("5678");
      expect(hash1).not.toBe(hash2);
      expect(hash1).toMatch(/^scrypt\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
      expect(hash1).not.toContain("5678");
      expect(isLegacySupervisorPinHash(hash1)).toBe(false);
    });

    it("verifies the scrypt format with timing-safe comparison", async () => {
      const stored = await hashSupervisorPin("4826");
      expect(await verifySupervisorPin("4826", stored)).toBe(true);
      expect(await verifySupervisorPin(" 4826 ", stored)).toBe(true);
      expect(await verifySupervisorPin("4827", stored)).toBe(false);
      expect(await verifySupervisorPin("", stored)).toBe(false);
    });

    it("rejects malformed or out-of-range scrypt hashes instead of trusting them", async () => {
      const stored = await hashSupervisorPin("4826");
      const [, , saltB64, keyB64] = stored.split("$");
      expect(await verifySupervisorPin("4826", ["scrypt", String(2 ** 30), saltB64, keyB64].join("$"))).toBe(false);
      expect(await verifySupervisorPin("4826", ["scrypt", "1000", saltB64, keyB64].join("$"))).toBe(false);
      expect(await verifySupervisorPin("4826", ["scrypt", "16384", saltB64].join("$"))).toBe(false);
      expect(await verifySupervisorPin("4826", "not-a-hash")).toBe(false);
    });

    it("still verifies legacy HMAC hashes so enrolled PINs keep working", async () => {
      expect(isLegacySupervisorPinHash(managerHash)).toBe(true);
      expect(await verifySupervisorPin("1234", managerHash, salt)).toBe(true);
      expect(await verifySupervisorPin("0000", managerHash, salt)).toBe(false);
      expect(await verifySupervisorPin("12345", managerHash, salt)).toBe(false);
      expect(await verifySupervisorPin("", managerHash, salt)).toBe(false);
      expect(await verifySupervisorPin("4826", legacyHashSupervisorPin("4826"))).toBe(true);
    });

    it("removes supervisor PIN hashes from practice settings", () => {
      expect(
        withoutSupervisorPins({ brandColor: "#123456", supervisorPins: { a: "x" } }),
      ).toEqual({ brandColor: "#123456" });
      expect(withoutSupervisorPins(null)).toBeNull();
    });

    it("allows cashier discounts within threshold (<= 15%) without supervisor override", async () => {
      const evaluation = await assertDiscountAuthority({
        items: [
          {
            productName: "Rabies Vaccine",
            quantity: 2,
            unitPriceHalalas: 10000, // 100 SAR each = 200 SAR gross
            lineDiscountHalalas: 2000, // 20 SAR = 10% discount
          },
          {
            productName: "Deworming Tablet",
            quantity: 1,
            unitPriceHalalas: 5000, // 50 SAR gross
            lineDiscountHalalas: 750, // 7.5 SAR = 15% discount
          },
        ],
        invoiceDiscountHalalas: 0,
        maxCashierDiscountPercent: 15,
      });

      expect(evaluation.requiresOverride).toBe(false);
      expect(evaluation.isAuthorized).toBe(true);
      expect(evaluation.maxDiscountPercentDetected).toBe(15);
      expect(evaluation.exceededLines).toHaveLength(0);
    });

    it("strictly rejects cashier line discount exceeding 15% when supervisor override is absent", async () => {
      await expect(
        assertDiscountAuthority({
          items: [
            {
              productName: "Flea & Tick Prevention",
              quantity: 1,
              unitPriceHalalas: 20000, // 200 SAR
              lineDiscountHalalas: 4000, // 40 SAR = 20% discount (> 15%)
            },
          ],
          maxCashierDiscountPercent: 15,
        })
      ).rejects.toThrow(SupervisorOverrideRequiredError);
    });

    it("strictly rejects cashier invoice-level discount exceeding 15% when supervisor override is absent", async () => {
      await expect(
        assertDiscountAuthority({
          items: [
            {
              productName: "Veterinary Consultation",
              quantity: 1,
              unitPriceHalalas: 10000, // 100 SAR
              lineDiscountHalalas: 0,
            },
          ],
          invoiceDiscountHalalas: 2500, // 25 SAR = 25% (> 15%)
          maxCashierDiscountPercent: 15,
        })
      ).rejects.toThrow(SupervisorOverrideRequiredError);
    });

    it("rejects supervisor override when supervisor PIN is incorrect", async () => {
      await expect(
        assertDiscountAuthority({
          items: [
            {
              productName: "Antibiotics 250mg",
              quantity: 1,
              unitPriceHalalas: 10000,
              lineDiscountHalalas: 3000, // 30% discount
            },
          ],
          supervisorOverride: {
            supervisorId: "sup-001",
            supervisorPin: "9999", // wrong PIN
            supervisorPinHash: managerHash,
          },
        })
      ).rejects.toThrow(InvalidSupervisorPinError);
    });

    it("rejects supervisor override when supervisor role is unauthorized (e.g. front_desk)", async () => {
      await expect(
        assertDiscountAuthority({
          items: [
            {
              productName: "Dental Scaling",
              quantity: 1,
              unitPriceHalalas: 30000,
              lineDiscountHalalas: 10000, // 33% discount
            },
          ],
          supervisorOverride: {
            supervisorId: "sup-002",
            supervisorPin: "1234",
            supervisorPinHash: managerHash,
            supervisorRole: "front_desk", // cashier role cannot override
          },
          allowedSupervisorRoles: ["admin", "veterinarian"],
        })
      ).rejects.toThrow(UnauthorizedSupervisorRoleError);
    });

    it("never trusts a PIN hash supplied by the caller", async () => {
      await expect(
        assertDiscountAuthority({
          items: [
            {
              productName: "Orthopedic Surgery",
              quantity: 1,
              unitPriceHalalas: 200000,
              lineDiscountHalalas: 50000,
            },
          ],
          supervisorOverride: {
            supervisorId: "sup-001",
            supervisorPin: "1234",
            supervisorPinHash: managerHash,
            supervisorRole: "admin",
          },
          pinSalt: salt,
          maxCashierDiscountPercent: 15,
        })
      ).rejects.toThrow(InvalidSupervisorPinError);
    });

    it("authorizes large discounts (> 15%) when valid supervisor PIN and credentials are supplied", async () => {
      const evaluation = await assertDiscountAuthority({
        items: [
          {
            productName: "Orthopedic Surgery",
            quantity: 1,
            unitPriceHalalas: 200000, // 2000 SAR
            lineDiscountHalalas: 50000, // 500 SAR = 25% discount
          },
        ],
        supervisorOverride: {
          supervisorId: "sup-001",
          supervisorPin: "1234",
          supervisorRole: "admin",
          reason: "VIP Clinic Member & Rescue Partner",
        },
        storedSupervisorPins: { "sup-001": managerHash },
        pinSalt: salt,
        maxCashierDiscountPercent: 15,
      });

      expect(evaluation.requiresOverride).toBe(true);
      expect(evaluation.isAuthorized).toBe(true);
      expect(evaluation.maxDiscountPercentDetected).toBe(25);
      expect(evaluation.exceededLines).toHaveLength(1);
      expect(evaluation.exceededLines[0].discountPercent).toBe(25);
    });
  });

  // ==========================================================================
  // 2. STATE MACHINE PROTECTIONS
  // ==========================================================================
  describe("POS State Machine Protections", () => {
    it("strictly prevents opening a shift on an inactive register", () => {
      expect(() => {
        assertCanOpenShift({
          id: "reg-01",
          name: "Register 1",
          code: "POS-01",
          isActive: false,
        });
      }).toThrowError(ShiftStateMachineError);
    });

    it("strictly prevents opening a shift on a register that already has an active open shift", () => {
      expect(() => {
        assertCanOpenShift(
          {
            id: "reg-01",
            name: "Register 1",
            code: "POS-01",
            isActive: true,
          },
          {
            id: "shift-open-01",
            status: "open",
            registerId: "reg-01",
          }
        );
      }).toThrowError(ShiftStateMachineError);
    });

    it("allows opening a shift when register is active and has no open shifts", () => {
      expect(() => {
        assertCanOpenShift(
          {
            id: "reg-01",
            name: "Register 1",
            code: "POS-01",
            isActive: true,
          },
          null
        );
      }).not.toThrow();
    });

    it("enforces double-close protection: rejects closing an already-closed shift", () => {
      expect(() => {
        assertCanCloseShift({
          id: "shift-closed-01",
          status: "closed",
          registerId: "reg-01",
          closedAt: new Date(),
        });
      }).toThrowError(ShiftStateMachineError);
    });

    it("allows closing an active open shift", () => {
      expect(() => {
        assertCanCloseShift({
          id: "shift-open-01",
          status: "open",
          registerId: "reg-01",
          closedAt: null,
        });
      }).not.toThrow();
    });

    it("prevents transactions on a closed shift", () => {
      expect(() => {
        assertShiftOpenForOperation(
          {
            id: "shift-closed-01",
            status: "closed",
            registerId: "reg-01",
          },
          "checkout"
        );
      }).toThrowError(ShiftStateMachineError);
    });
  });

  // ==========================================================================
  // 3. CASH DRAWER SECURITY
  // ==========================================================================
  describe("Cash Drawer Security & Negative Balance Prevention", () => {
    it("strictly rejects payouts exceeding the current cash drawer balance", () => {
      expect(() => {
        assertCashDrawerMovementValid({
          entryType: "payout",
          amountHalalas: 60000, // 600 SAR
          currentBalanceHalalas: 50000, // 500 SAR available
        });
      }).toThrowError(CashDrawerSecurityError);
    });

    it("strictly rejects cash drops to vault exceeding the current cash drawer balance", () => {
      expect(() => {
        assertCashDrawerMovementValid({
          entryType: "drop",
          amountHalalas: 100000, // 1000 SAR
          currentBalanceHalalas: 80000, // 800 SAR available
        });
      }).toThrowError(CashDrawerSecurityError);
    });

    it("strictly rejects negative or non-integer cash amounts", () => {
      expect(() => {
        assertCashDrawerMovementValid({
          entryType: "pay_in",
          amountHalalas: -5000,
          currentBalanceHalalas: 10000,
        });
      }).toThrowError(CashDrawerSecurityError);

      expect(() => {
        assertCashDrawerMovementValid({
          entryType: "pay_in",
          amountHalalas: 12.5,
          currentBalanceHalalas: 10000,
        });
      }).toThrowError(CashDrawerSecurityError);
    });

    it("allows payouts and drops when drawer has sufficient funds and updates balance accurately", () => {
      const payoutResult = assertCashDrawerMovementValid({
        entryType: "payout",
        amountHalalas: 15000, // 150 SAR
        currentBalanceHalalas: 50000, // 500 SAR
      });
      expect(payoutResult.deltaHalalas).toBe(-15000);
      expect(payoutResult.balanceAfterHalalas).toBe(35000);

      const dropResult = assertCashDrawerMovementValid({
        entryType: "drop",
        amountHalalas: 30000, // 300 SAR
        currentBalanceHalalas: 35000,
      });
      expect(dropResult.deltaHalalas).toBe(-30000);
      expect(dropResult.balanceAfterHalalas).toBe(5000);
    });

    it("allows pay-in and adds to balance accurately", () => {
      const payInResult = assertCashDrawerMovementValid({
        entryType: "pay_in",
        amountHalalas: 25000, // 250 SAR
        currentBalanceHalalas: 5000,
      });
      expect(payInResult.deltaHalalas).toBe(25000);
      expect(payInResult.balanceAfterHalalas).toBe(30000);
    });
  });

  // ==========================================================================
  // 4. TAMPER-EVIDENT CASH DRAWER AUDIT LOG
  // ==========================================================================
  describe("Tamper-Evident Cash Drawer Audit Log Chaining", () => {
    const practiceId = "11111111-1111-1111-1111-111111111111";
    const registerId = "22222222-2222-2222-2222-222222222222";
    const shiftId = "33333333-3333-3333-3333-333333333333";
    const cashierId = "44444444-4444-4444-4444-444444444444";

    it("chains cryptographic SHA-256 hashes sequentially across drawer movements", () => {
      const now = new Date("2026-11-21T08:00:00Z");

      // Log 0: Genesis Opening Float
      const log0Meta = createChainedAuditLogMetadata({
        prevEntryHash: GENESIS_AUDIT_HASH,
        practiceId,
        shiftId,
        registerId,
        entryType: "opening_float",
        amountHalalas: 50000, // 500 SAR
        balanceAfterHalalas: 50000,
        referenceType: "shift_open",
        referenceId: shiftId,
        performedBy: cashierId,
        performedAt: now,
        sequence: 0,
      });

      expect(log0Meta.prev_entry_hash).toBe(GENESIS_AUDIT_HASH);
      expect(log0Meta.entry_hash).toHaveLength(64);

      // Log 1: Cash Sale
      const log1Meta = createChainedAuditLogMetadata({
        prevEntryHash: log0Meta.entry_hash,
        practiceId,
        shiftId,
        registerId,
        entryType: "cash_sale",
        amountHalalas: 20000, // 200 SAR
        balanceAfterHalalas: 70000,
        referenceType: "invoice",
        referenceId: "inv-001",
        performedBy: cashierId,
        performedAt: new Date("2026-11-21T08:30:00Z"),
        sequence: 1,
      });

      expect(log1Meta.prev_entry_hash).toBe(log0Meta.entry_hash);

      // Log 2: Petty cash payout
      const log2Meta = createChainedAuditLogMetadata({
        prevEntryHash: log1Meta.entry_hash,
        practiceId,
        shiftId,
        registerId,
        entryType: "payout",
        amountHalalas: 5000, // 50 SAR
        balanceAfterHalalas: 65000,
        referenceType: "manual",
        performedBy: cashierId,
        performedAt: new Date("2026-11-21T09:00:00Z"),
        sequence: 2,
      });

      expect(log2Meta.prev_entry_hash).toBe(log1Meta.entry_hash);

      // Verify entire chain intact
      const logs = [
        {
          id: "log-0",
          practiceId,
          shiftId,
          registerId,
          entryType: "opening_float",
          amountHalalas: 50000,
          balanceAfterHalalas: 50000,
          referenceType: "shift_open",
          referenceId: shiftId,
          performedBy: cashierId,
          performedAt: now,
          metadata: log0Meta,
        },
        {
          id: "log-1",
          practiceId,
          shiftId,
          registerId,
          entryType: "cash_sale",
          amountHalalas: 20000,
          balanceAfterHalalas: 70000,
          referenceType: "invoice",
          referenceId: "inv-001",
          performedBy: cashierId,
          performedAt: new Date("2026-11-21T08:30:00Z"),
          metadata: log1Meta,
        },
        {
          id: "log-2",
          practiceId,
          shiftId,
          registerId,
          entryType: "payout",
          amountHalalas: 5000,
          balanceAfterHalalas: 65000,
          referenceType: "manual",
          referenceId: null,
          performedBy: cashierId,
          performedAt: new Date("2026-11-21T09:00:00Z"),
          metadata: log2Meta,
        },
      ];

      const verifyResult = verifyCashDrawerAuditChain(logs);
      expect(verifyResult.isValid).toBe(true);
      expect(verifyResult.totalVerified).toBe(3);
    });

    it("detects retroactive modification of an entry (tamper detection)", () => {
      const now = new Date("2026-11-21T08:00:00Z");

      const log0Meta = createChainedAuditLogMetadata({
        prevEntryHash: GENESIS_AUDIT_HASH,
        practiceId,
        shiftId,
        registerId,
        entryType: "opening_float",
        amountHalalas: 50000,
        balanceAfterHalalas: 50000,
        referenceType: "shift_open",
        referenceId: shiftId,
        performedBy: cashierId,
        performedAt: now,
        sequence: 0,
      });

      const log1Meta = createChainedAuditLogMetadata({
        prevEntryHash: log0Meta.entry_hash,
        practiceId,
        shiftId,
        registerId,
        entryType: "cash_sale",
        amountHalalas: 20000,
        balanceAfterHalalas: 70000,
        referenceType: "invoice",
        referenceId: "inv-001",
        performedBy: cashierId,
        performedAt: new Date("2026-11-21T08:30:00Z"),
        sequence: 1,
      });

      // Attacker retroactively changes amountHalalas from 20000 to 10000 to pocket 100 SAR cash
      const tamperedLogs = [
        {
          id: "log-0",
          practiceId,
          shiftId,
          registerId,
          entryType: "opening_float",
          amountHalalas: 50000,
          balanceAfterHalalas: 50000,
          referenceType: "shift_open",
          referenceId: shiftId,
          performedBy: cashierId,
          performedAt: now,
          metadata: log0Meta,
        },
        {
          id: "log-1",
          practiceId,
          shiftId,
          registerId,
          entryType: "cash_sale",
          amountHalalas: 10000, // TAMPERED!
          balanceAfterHalalas: 60000,
          referenceType: "invoice",
          referenceId: "inv-001",
          performedBy: cashierId,
          performedAt: new Date("2026-11-21T08:30:00Z"),
          metadata: log1Meta,
        },
      ];

      const verifyResult = verifyCashDrawerAuditChain(tamperedLogs);
      expect(verifyResult.isValid).toBe(false);
      expect(verifyResult.brokenIndex).toBe(1);
      expect(verifyResult.brokenAtLogId).toBe("log-1");
      expect(verifyResult.reason).toContain("Cryptographic tamper detected");
    });

    it("detects retroactive deletion of a row in the audit chain", () => {
      const now = new Date("2026-11-21T08:00:00Z");

      const log0Meta = createChainedAuditLogMetadata({
        prevEntryHash: GENESIS_AUDIT_HASH,
        practiceId,
        shiftId,
        registerId,
        entryType: "opening_float",
        amountHalalas: 50000,
        balanceAfterHalalas: 50000,
        performedBy: cashierId,
        performedAt: now,
        sequence: 0,
      });

      const log1Meta = createChainedAuditLogMetadata({
        prevEntryHash: log0Meta.entry_hash,
        practiceId,
        shiftId,
        registerId,
        entryType: "cash_sale",
        amountHalalas: 20000,
        balanceAfterHalalas: 70000,
        performedBy: cashierId,
        performedAt: new Date("2026-11-21T08:30:00Z"),
        sequence: 1,
      });

      const log2Meta = createChainedAuditLogMetadata({
        prevEntryHash: log1Meta.entry_hash,
        practiceId,
        shiftId,
        registerId,
        entryType: "payout",
        amountHalalas: 5000,
        balanceAfterHalalas: 65000,
        performedBy: cashierId,
        performedAt: new Date("2026-11-21T09:00:00Z"),
        sequence: 2,
      });

      // Attacker deletes log-1 (the cash sale)
      const logsWithDeletedEntry = [
        {
          id: "log-0",
          practiceId,
          shiftId,
          registerId,
          entryType: "opening_float",
          amountHalalas: 50000,
          balanceAfterHalalas: 50000,
          performedBy: cashierId,
          performedAt: now,
          metadata: log0Meta,
        },
        {
          id: "log-2",
          practiceId,
          shiftId,
          registerId,
          entryType: "payout",
          amountHalalas: 5000,
          balanceAfterHalalas: 65000,
          performedBy: cashierId,
          performedAt: new Date("2026-11-21T09:00:00Z"),
          metadata: log2Meta,
        },
      ];

      const verifyResult = verifyCashDrawerAuditChain(logsWithDeletedEntry);
      expect(verifyResult.isValid).toBe(false);
      expect(verifyResult.brokenIndex).toBe(1);
      expect(verifyResult.reason).toContain("Audit chain linkage broken");
    });
  });

  // ==========================================================================
  // 5. BARCODE SANITIZATION & VALIDATION
  // ==========================================================================
  describe("Barcode Sanitization & Injection Prevention", () => {
    it("validates valid EAN-13 barcodes with correct Modulo-10 check digit", () => {
      // 6281000000014 -> check digit 4
      expect(validateEan13CheckDigit("6281000000014")).toBe(true);
      // 4006381333931 -> valid EAN-13
      expect(validateEan13CheckDigit("4006381333931")).toBe(true);
      // Invalid check digit
      expect(validateEan13CheckDigit("6281000000018")).toBe(false);
      // Invalid length
      expect(validateEan13CheckDigit("628100000001")).toBe(false);
    });

    it("validates valid EAN-8 and UPC-A barcodes", () => {
      // Valid EAN-8: 96385074
      expect(validateEan8CheckDigit("96385074")).toBe(true);
      expect(validateEan8CheckDigit("96385070")).toBe(false);

      // Valid UPC-A: 036000291452
      expect(validateUpcaCheckDigit("036000291452")).toBe(true);
      expect(validateUpcaCheckDigit("036000291459")).toBe(false);
    });

    it("parses GS1-128 Application Identifiers (GTIN, Batch, Expiry)", () => {
      const gs1Barcode = "(01)06281000000014(17)261231(10)BATCH99A";
      const parsed = parseGs1128(gs1Barcode);

      expect(parsed).not.toBeNull();
      expect(parsed?.gtin).toBe("06281000000014");
      expect(parsed?.expiry).toBe("261231");
      expect(parsed?.batch).toBe("BATCH99A");

      const valRes = validateBarcodeOrSku(gs1Barcode);
      expect(valRes.isValid).toBe(true);
      expect(valRes.type).toBe("gs1_128");
    });

    it("validates clinic internal SKU patterns", () => {
      const skus = ["MED-10023", "VACC_RAB_01", "AMOX.250", "DIET-CAT-5KG"];
      for (const sku of skus) {
        const res = validateBarcodeOrSku(sku);
        expect(res.isValid).toBe(true);
        expect(res.type).toBe("internal_sku");
      }
    });

    it("strictly detects and rejects SQL injection sequences in barcode input", () => {
      const sqlInjections = [
        "' OR '1'='1",
        "SKU-1001; DROP TABLE products;--",
        "123' UNION SELECT * FROM users--",
        "6281000000019' OR 1=1--",
      ];

      for (const injection of sqlInjections) {
        expect(() => sanitizeBarcode(injection)).toThrow(BarcodeValidationError);
        const res = validateBarcodeOrSku(injection);
        expect(res.isValid).toBe(false);
        expect(res.error).toContain("Unsafe barcode pattern");
      }
    });

    it("strictly detects and rejects script / HTML tags in barcode input", () => {
      const xssInjections = [
        "<script>alert('pwned')</script>",
        "<img src=x onerror=alert(1)>",
        "javascript:alert(1)",
      ];

      for (const injection of xssInjections) {
        expect(() => sanitizeBarcode(injection)).toThrow(BarcodeValidationError);
      }
    });

    it("strictly rejects control characters and null bytes in barcode input", () => {
      const nullByte = "SKU-MED\x00123";
      expect(() => sanitizeBarcode(nullByte)).toThrow(BarcodeValidationError);
    });
  });

  // ==========================================================================
  // 6. POS CHECKOUT INTEGRATION & SECURITY ENFORCEMENT
  // ==========================================================================
  describe("Checkout Engine Security Integration", () => {
    it("rejects checkout when item has an injection barcode", async () => {
      const store = createInMemoryCheckoutStore();
      store.shifts.set("shift-sec-1", {
        id: "shift-sec-1",
        practiceId: "prac-sec-1",
        registerId: "reg-sec-1",
        status: "open",
        expectedCashHalalas: 50000,
        totalSalesHalalas: 0,
        totalNetHalalas: 0,
      });

      await expect(
        executePosCheckout(
          {
            idempotencyKey: "test-sec-inj-1",
            practiceId: "prac-sec-1",
            registerId: "reg-sec-1",
            shiftId: "shift-sec-1",
            cashierId: "cashier-1",
            items: [
              {
                productId: "prod-inj-1",
                productName: "Test Item",
                quantity: 1,
                unitPriceHalalas: 10000,
                barcode: "6281000000019' OR 1=1--", // SQL Injection
                inventoryTracked: false,
              },
            ],
            payments: [
              {
                method: "cash",
                amountHalalas: 11500,
              },
            ],
          },
          { inMemoryStore: store }
        )
      ).rejects.toThrow(BarcodeValidationError);
    });

    it("rejects checkout when line discount exceeds 15% without supervisor PIN", async () => {
      const store = createInMemoryCheckoutStore();
      store.shifts.set("shift-sec-2", {
        id: "shift-sec-2",
        practiceId: "prac-sec-1",
        registerId: "reg-sec-1",
        status: "open",
        expectedCashHalalas: 50000,
        totalSalesHalalas: 0,
        totalNetHalalas: 0,
      });

      await expect(
        executePosCheckout(
          {
            idempotencyKey: "test-sec-disc-1",
            practiceId: "prac-sec-1",
            registerId: "reg-sec-1",
            shiftId: "shift-sec-2",
            cashierId: "cashier-1",
            items: [
              {
                productId: "prod-1",
                productName: "Vaccine",
                quantity: 1,
                unitPriceHalalas: 10000, // 100 SAR
                lineDiscountHalalas: 2500, // 25 SAR = 25% (> 15%)
                inventoryTracked: false,
              },
            ],
            payments: [
              {
                method: "cash",
                amountHalalas: 8625, // 75 SAR + 15% VAT
              },
            ],
          },
          { inMemoryStore: store }
        )
      ).rejects.toThrow(SupervisorOverrideRequiredError);
    });

    it("successfully completes checkout when large discount has verified supervisor PIN", async () => {
      const store = createInMemoryCheckoutStore();
      store.shifts.set("shift-sec-3", {
        id: "shift-sec-3",
        practiceId: "prac-sec-1",
        registerId: "reg-sec-1",
        status: "open",
        expectedCashHalalas: 50000,
        totalSalesHalalas: 0,
        totalNetHalalas: 0,
      });

      const pinHash = await hashSupervisorPin("8888");

      const result = await executePosCheckout(
        {
          idempotencyKey: "test-sec-disc-approved-1",
          practiceId: "prac-sec-1",
          registerId: "reg-sec-1",
          shiftId: "shift-sec-3",
          cashierId: "cashier-1",
          items: [
            {
              productId: "prod-1",
              productName: "Vaccine",
              quantity: 1,
              unitPriceHalalas: 10000, // 100 SAR
              lineDiscountHalalas: 3000, // 30% discount
              barcode: "6281000000014", // Valid EAN-13
              inventoryTracked: false,
            },
          ],
          supervisorOverride: {
            supervisorId: "manager-1",
            supervisorPin: "8888",
            supervisorRole: "admin",
          },
          payments: [
            {
              method: "cash",
              amountHalalas: 8050, // 70 SAR + 15% VAT = 80.50 SAR
            },
          ],
        },
        { inMemoryStore: store, storedSupervisorPins: { "manager-1": pinHash } }
      );

      expect(result.status).toBe("paid");
      expect(result.totals.totalHalalas).toBe(8050);

      // Verify cash drawer log has cryptographic hash chaining metadata
      expect(store.cashDrawerLogs).toHaveLength(1);
      const drawerLog = store.cashDrawerLogs[0];
      expect(drawerLog.metadata?.entry_hash).toBeDefined();
      expect(drawerLog.metadata?.prev_entry_hash).toBe(GENESIS_AUDIT_HASH);
      expect(drawerLog.metadata?.auditChain?.algorithm).toBe("SHA-256");
    });
  });
});
