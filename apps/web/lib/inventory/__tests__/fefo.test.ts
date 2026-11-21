import { describe, expect, it } from "vitest";
import {
  allocateFEFO,
  CandidateBatch,
  ExpiredBatchError,
  filterEligibleBatches,
  getEffectiveBatchStock,
  InsufficientStockError,
  isBatchExpired,
  NegativeStockError,
  QuarantinedBatchError,
  sortBatchesFEFO,
  validateBatchForDispense,
} from "../fefo";
import {
  calculateStockFromMovements,
  prepareTransferMovementPair,
  reconcileProductStock,
  validateBalanceTransition,
} from "../ledger-engine";

describe("FEFO (First-Expired, First-Out) Algorithm", () => {
  const PRODUCT_ID = "prod-001";
  const TODAY = "2026-11-20";

  it("allocates entirely from a single batch when it has sufficient stock", () => {
    const batches: CandidateBatch[] = [
      {
        id: "batch-1",
        productId: PRODUCT_ID,
        batchNumber: "LOT-100",
        expirationDate: "2026-12-01",
        costPrice: "15.00",
        status: "active",
        quantity: 10,
        createdAt: "2026-11-01T10:00:00Z",
      },
    ];

    const result = allocateFEFO(PRODUCT_ID, batches, 4, {
      currentDate: TODAY,
    });

    expect(result.requestedQuantity).toBe(4);
    expect(result.allocatedQuantity).toBe(4);
    expect(result.totalCost).toBe(60.0);
    expect(result.allocations).toHaveLength(1);
    expect(result.allocations[0]).toMatchObject({
      batchId: "batch-1",
      quantity: 4,
      unitCost: 15.0,
      totalCost: 60.0,
      remainingBatchStock: 6,
    });
  });

  it("splits dispense across multiple batches strictly in expiration date order (FEFO)", () => {
    // Batch A expires earlier than Batch B
    const batches: CandidateBatch[] = [
      {
        id: "batch-b",
        productId: PRODUCT_ID,
        batchNumber: "LOT-B",
        expirationDate: "2026-11-30",
        costPrice: "12.00",
        status: "active",
        quantity: 5,
        createdAt: "2026-11-01T10:00:00Z",
      },
      {
        id: "batch-a",
        productId: PRODUCT_ID,
        batchNumber: "LOT-A",
        expirationDate: "2026-11-25",
        costPrice: "10.00",
        status: "active",
        quantity: 2,
        createdAt: "2026-11-02T10:00:00Z",
      },
    ];

    // Dispense 3 units: should deplete Batch A (2 units) and take 1 unit from Batch B
    const result = allocateFEFO(PRODUCT_ID, batches, 3, {
      currentDate: TODAY,
    });

    expect(result.allocatedQuantity).toBe(3);
    expect(result.allocations).toHaveLength(2);

    expect(result.allocations[0]).toMatchObject({
      batchId: "batch-a",
      quantity: 2,
      unitCost: 10.0,
      totalCost: 20.0,
      remainingBatchStock: 0,
    });

    expect(result.allocations[1]).toMatchObject({
      batchId: "batch-b",
      quantity: 1,
      unitCost: 12.0,
      totalCost: 12.0,
      remainingBatchStock: 4,
    });

    // 2 * 10 + 1 * 12 = 32
    expect(result.totalCost).toBe(32.0);
  });

  it("breaks expiration date ties using created_at ASC (FIFO tie-breaker)", () => {
    const batches: CandidateBatch[] = [
      {
        id: "batch-newer",
        productId: PRODUCT_ID,
        batchNumber: "LOT-NEW",
        expirationDate: "2026-12-15",
        costPrice: "20.00",
        status: "active",
        quantity: 10,
        createdAt: "2026-11-05T12:00:00Z",
      },
      {
        id: "batch-older",
        productId: PRODUCT_ID,
        batchNumber: "LOT-OLD",
        expirationDate: "2026-12-15",
        costPrice: "18.00",
        status: "active",
        quantity: 5,
        createdAt: "2026-11-01T08:00:00Z",
      },
    ];

    const result = allocateFEFO(PRODUCT_ID, batches, 6, {
      currentDate: TODAY,
    });

    expect(result.allocations).toHaveLength(2);
    // Older batch comes first
    expect(result.allocations[0].batchId).toBe("batch-older");
    expect(result.allocations[0].quantity).toBe(5);
    expect(result.allocations[1].batchId).toBe("batch-newer");
    expect(result.allocations[1].quantity).toBe(1);
  });

  it("prioritizes batches with expiration dates over batches without expiration dates", () => {
    const batches: CandidateBatch[] = [
      {
        id: "batch-undated",
        productId: PRODUCT_ID,
        expirationDate: null,
        status: "active",
        quantity: 10,
        createdAt: "2026-10-01T00:00:00Z",
      },
      {
        id: "batch-dated",
        productId: PRODUCT_ID,
        expirationDate: "2026-12-01",
        status: "active",
        quantity: 5,
        createdAt: "2026-11-01T00:00:00Z",
      },
    ];

    const sorted = sortBatchesFEFO(batches);
    expect(sorted[0].id).toBe("batch-dated");
    expect(sorted[1].id).toBe("batch-undated");
  });

  it("excludes expired batches from FEFO candidates (expiration_date > current_date in Asia/Riyadh)", () => {
    // Current date is 2026-11-20
    expect(isBatchExpired("2026-11-19", TODAY)).toBe(true);
    expect(isBatchExpired("2026-11-20", TODAY)).toBe(true); // Expiring today is expired per requirement (> current_date)
    expect(isBatchExpired("2026-11-21", TODAY)).toBe(false); // Expiring tomorrow is valid

    const batches: CandidateBatch[] = [
      {
        id: "batch-expired-yesterday",
        productId: PRODUCT_ID,
        expirationDate: "2026-11-19",
        status: "active",
        quantity: 10,
      },
      {
        id: "batch-expired-today",
        productId: PRODUCT_ID,
        expirationDate: "2026-11-20",
        status: "active",
        quantity: 10,
      },
      {
        id: "batch-valid",
        productId: PRODUCT_ID,
        expirationDate: "2026-11-21",
        status: "active",
        quantity: 5,
      },
    ];

    const eligible = filterEligibleBatches(batches, { currentDate: TODAY });
    expect(eligible).toHaveLength(1);
    expect(eligible[0].id).toBe("batch-valid");
  });

  it("excludes quarantined and depleted batches from FEFO candidates", () => {
    const batches: CandidateBatch[] = [
      {
        id: "batch-quarantined",
        productId: PRODUCT_ID,
        expirationDate: "2026-12-31",
        status: "quarantined",
        quantity: 10,
      },
      {
        id: "batch-depleted-status",
        productId: PRODUCT_ID,
        expirationDate: "2026-12-31",
        status: "depleted",
        quantity: 0,
      },
      {
        id: "batch-zero-stock",
        productId: PRODUCT_ID,
        expirationDate: "2026-12-31",
        status: "active",
        quantity: 0,
      },
      {
        id: "batch-active",
        productId: PRODUCT_ID,
        expirationDate: "2026-12-31",
        status: "active",
        quantity: 8,
      },
    ];

    const eligible = filterEligibleBatches(batches, { currentDate: TODAY });
    expect(eligible).toHaveLength(1);
    expect(eligible[0].id).toBe("batch-active");
  });

  it("throws InsufficientStockError when total available stock is less than required", () => {
    const batches: CandidateBatch[] = [
      {
        id: "batch-1",
        productId: PRODUCT_ID,
        expirationDate: "2026-12-01",
        status: "active",
        quantity: 3,
      },
      {
        id: "batch-2",
        productId: PRODUCT_ID,
        expirationDate: "2026-12-05",
        status: "active",
        quantity: 2,
      },
    ];

    expect(() =>
      allocateFEFO(PRODUCT_ID, batches, 10, { currentDate: TODAY })
    ).toThrow(InsufficientStockError);

    try {
      allocateFEFO(PRODUCT_ID, batches, 10, { currentDate: TODAY });
    } catch (err) {
      const error = err as InsufficientStockError;
      expect(error.code).toBe("INSUFFICIENT_STOCK");
      expect(error.productId).toBe(PRODUCT_ID);
      expect(error.requestedQuantity).toBe(10);
      expect(error.availableQuantity).toBe(5);
    }
  });

  it("validates a specific batch and rejects quarantined or expired batches", () => {
    const quarantinedBatch: CandidateBatch[] = [
      {
        id: "b-quar",
        productId: PRODUCT_ID,
        expirationDate: "2026-12-01",
        status: "quarantined",
        quantity: 10,
      },
    ];
    expect(() =>
      validateBatchForDispense(quarantinedBatch[0], 2, { currentDate: TODAY })
    ).toThrow(QuarantinedBatchError);

    const expiredBatch: CandidateBatch[] = [
      {
        id: "b-exp",
        productId: PRODUCT_ID,
        expirationDate: "2026-11-15",
        status: "active",
        quantity: 10,
      },
    ];
    expect(() =>
      validateBatchForDispense(expiredBatch[0], 2, { currentDate: TODAY })
    ).toThrow(ExpiredBatchError);
  });
});

describe("Ledger Balance & Reconciliation Engine", () => {
  const PRODUCT_ID = "prod-001";

  it("computes onHand from non-reservation movements and netAvailable subtracting reservations", () => {
    const movements = [
      { movementType: "receipt" as const, quantity: 50 },
      { movementType: "dispense" as const, quantity: -15 },
      { movementType: "reservation" as const, quantity: -10 },
      { movementType: "return_restock" as const, quantity: 5 },
    ];

    const balance = calculateStockFromMovements(movements);
    // On hand = 50 - 15 + 5 = 40
    expect(balance.onHand).toBe(40);
    // Reserved = 10
    expect(balance.reserved).toBe(10);
    // Net available = 40 - 10 = 30
    expect(balance.netAvailable).toBe(30);
  });

  it("prohibits negative balance with NegativeStockError with detailed diagnostics", () => {
    // Current stock is 5, attempting to deduct 8
    expect(() =>
      validateBalanceTransition({
        productId: PRODUCT_ID,
        batchId: "batch-1",
        locationId: "loc-main",
        currentBalance: 5,
        delta: -8,
      })
    ).toThrow(NegativeStockError);

    try {
      validateBalanceTransition({
        productId: PRODUCT_ID,
        batchId: "batch-1",
        locationId: "loc-main",
        currentBalance: 5,
        delta: -8,
      });
    } catch (err) {
      const error = err as NegativeStockError;
      expect(error.code).toBe("NEGATIVE_STOCK");
      expect(error.productId).toBe(PRODUCT_ID);
      expect(error.batchId).toBe("batch-1");
      expect(error.locationId).toBe("loc-main");
      expect(error.currentBalance).toBe(5);
      expect(error.attemptedDeduction).toBe(8);
      expect(error.resultingBalance).toBe(-3);
    }
  });

  it("reconciles cached stockQuantity against ledger movements and detects discrepancies", () => {
    const movements = [
      {
        locationId: "loc-1",
        productId: PRODUCT_ID,
        batchId: "b-1",
        movementType: "receipt" as const,
        quantity: 20,
      },
      {
        locationId: "loc-1",
        productId: PRODUCT_ID,
        batchId: "b-1",
        movementType: "dispense" as const,
        quantity: -5,
      },
    ];

    // Case 1: Reconciled (ledger sum 15 == cached 15)
    const reportClean = reconcileProductStock({
      productId: PRODUCT_ID,
      productStockQuantity: 15,
      movements,
      batches: [{ id: "b-1", quantity: 15 }],
    });
    expect(reportClean.isReconciled).toBe(true);
    expect(reportClean.discrepancy).toBe(0);

    // Case 2: Discrepancy (cached 20 != ledger 15)
    const reportDiscrepant = reconcileProductStock({
      productId: PRODUCT_ID,
      productStockQuantity: 20,
      movements,
      batches: [{ id: "b-1", quantity: 20 }],
    });
    expect(reportDiscrepant.isReconciled).toBe(false);
    expect(reportDiscrepant.discrepancy).toBe(5);
    expect(reportDiscrepant.batchBreakdown[0].isReconciled).toBe(false);
  });

  it("prepares intra-clinic atomic transfer pair conserving practice inventory", () => {
    const transfer = prepareTransferMovementPair({
      practiceId: "practice-1",
      fromLocationId: "loc-pharmacy",
      toLocationId: "loc-er",
      productId: PRODUCT_ID,
      batchId: "batch-x",
      quantity: 5,
      unitCost: 10.0,
      fromLocationCurrentBalance: 12,
      toLocationCurrentBalance: 3,
      transferId: "tx-123",
      idempotencyKey: "idem-transfer-1",
    });

    expect(transfer.newFromBalance).toBe(7);
    expect(transfer.newToBalance).toBe(8);

    expect(transfer.outMovement).toMatchObject({
      movementType: "transfer_out",
      quantity: -5,
      balanceAfter: 7,
      locationId: "loc-pharmacy",
    });

    expect(transfer.inMovement).toMatchObject({
      movementType: "transfer_in",
      quantity: 5,
      balanceAfter: 8,
      locationId: "loc-er",
    });

    // Total practice change is net 0
    expect(transfer.outMovement.quantity + transfer.inMovement.quantity).toBe(0);
  });
});
