import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  sanitizeLabOrderWebhookPayload,
  validateLabOrderWebhookPayload,
  emitLabOrderStatusWebhook,
} from "../webhook-events";
import {
  recordPreliminaryResult,
  correctLabResult,
  interpretAndReleaseLabOrder,
  getLabResultCorrectionsAuditTrail,
  LabResultError,
  isAuthorizedForRelease,
} from "../results-corrections";
import {
  billLabOrder,
  getOrderBillingStatus,
  isOrderBilled,
  LabBillingError,
} from "../billing-linkage";

const mockDispatch = vi.fn().mockResolvedValue(undefined);

vi.mock("@/lib/webhook-dispatcher", () => ({
  dispatchWebhookEvent: (...args: any[]) => mockDispatch(...args),
}));

describe("Saudi Lab Orders: Webhook Events Privacy & Integrity", () => {
  beforeEach(() => {
    mockDispatch.mockClear();
  });

  it("strictly enforces webhook payload to contain ONLY identifiers and status", () => {
    const rawInput = {
      event: "lab_order.preliminary",
      orderId: "ord-123",
      accessionNumber: "ACC-20261120-0001",
      status: "preliminary",
      timestamp: new Date("2026-11-20T20:00:00Z"),
      // Sensitive clinical & PII fields that MUST be stripped:
      patientName: "Buraq",
      clientPhone: "+966501234567",
      testValue: "145.2 mg/dL",
      clinicalNotes: "Suspected Foot and Mouth Disease",
      microchipId: "982000123456789",
    };

    const sanitized = sanitizeLabOrderWebhookPayload(rawInput);

    expect(sanitized).toEqual({
      event: "lab_order.preliminary",
      orderId: "ord-123",
      accessionNumber: "ACC-20261120-0001",
      status: "preliminary",
      timestamp: "2026-11-20T20:00:00.000Z",
    });

    const validation = validateLabOrderWebhookPayload(sanitized as any);
    expect(validation.valid).toBe(true);
    expect(validation.disallowedKeys).toHaveLength(0);

    // Verify raw input fails validation due to extraneous sensitive keys
    const rawValidation = validateLabOrderWebhookPayload(rawInput);
    expect(rawValidation.valid).toBe(false);
    expect(rawValidation.disallowedKeys).toContain("patientName");
    expect(rawValidation.disallowedKeys).toContain("clientPhone");
    expect(rawValidation.disallowedKeys).toContain("testValue");
  });

  it("emits default webhook with sanitized payload", async () => {
    const payload = await emitLabOrderStatusWebhook({
      practiceId: "prac-1",
      orderId: "ord-999",
      accessionNumber: "ACC-999",
      status: "sample_collected",
    });

    expect(payload.event).toBe("lab_order.sample_collected");
    expect(payload.orderId).toBe("ord-999");
    expect(payload.accessionNumber).toBe("ACC-999");
    expect(payload.status).toBe("sample_collected");
    expect(payload.timestamp).toBeDefined();
    expect((payload as any).patientName).toBeUndefined();

    expect(mockDispatch).toHaveBeenCalledWith(
      "prac-1",
      "lab_order.sample_collected",
      expect.objectContaining({
        orderId: "ord-999",
        status: "sample_collected",
      }),
    );
  });
});

describe("Saudi Lab Orders: Results, Attributed Corrections & Role Separation", () => {
  it("enforces role separation: restricts interpretation and release to veterinarian or admin", () => {
    expect(isAuthorizedForRelease("veterinarian")).toBe(true);
    expect(isAuthorizedForRelease("admin")).toBe(true);
    expect(isAuthorizedForRelease("Veterinarian")).toBe(true);
    expect(isAuthorizedForRelease("technician")).toBe(false);
    expect(isAuthorizedForRelease("nurse")).toBe(false);
    expect(isAuthorizedForRelease("receptionist")).toBe(false);
    expect(isAuthorizedForRelease("staff")).toBe(false);
  });

  it("rejects non-veterinarian / non-admin users attempting release sign-off", async () => {
    const fakeTx = {};

    await expect(
      interpretAndReleaseLabOrder(
        {
          practiceId: "prac-1",
          labOrderId: "ord-1",
          actorId: "tech-1",
          actorRole: "technician",
        },
        fakeTx,
      ),
    ).rejects.toThrow(LabResultError);

    await expect(
      interpretAndReleaseLabOrder(
        {
          practiceId: "prac-1",
          labOrderId: "ord-1",
          actorId: "nurse-1",
          actorRole: "nurse",
        },
        fakeTx,
      ),
    ).rejects.toThrow(/restricted to licensed veterinarian or admin/);
  });

  it("records preliminary results and advances order status to preliminary", async () => {
    const mockOrder = {
      id: "ord-1",
      practiceId: "prac-1",
      orderNumber: "LAB-20261120-001",
      accessionNumber: "ACC-001",
      status: "received",
      deletedAt: null,
    };

    let insertedResult: any = null;
    let updatedOrder: any = null;

    const fakeTx = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: vi.fn().mockResolvedValue([mockOrder]),
          }),
        }),
      }),
      insert: () => ({
        values: (val: any) => ({
          returning: vi.fn().mockImplementation(() => {
            insertedResult = val;
            return [val];
          }),
        }),
      }),
      update: () => ({
        set: (vals: any) => ({
          where: vi.fn().mockImplementation(() => {
            updatedOrder = { ...mockOrder, ...vals };
            return [updatedOrder];
          }),
        }),
      }),
    };

    const res = await recordPreliminaryResult(
      {
        practiceId: "prac-1",
        labOrderId: "ord-1",
        testName: "Brucella Antibody Titre",
        resultValue: "1:80 Positive",
        unit: "Titre",
        resultFlag: "abnormal",
        source: "internal",
        recordedBy: "user-tech-1",
      },
      fakeTx,
    );

    expect(res).toBeDefined();
    expect(res.testName).toBe("Brucella Antibody Titre");
    expect(res.resultValue).toBe("1:80 Positive");
    expect(res.status).toBe("preliminary");
    expect(res.source).toBe("internal");
    expect(updatedOrder.status).toBe("preliminary");
  });

  it("records attributed corrections preserving previous_value, previous_flag, new_value, new_flag, reason, actor, and timestamp", async () => {
    const mockOrder = {
      id: "ord-1",
      practiceId: "prac-1",
      accessionNumber: "ACC-001",
      status: "preliminary",
      deletedAt: null,
    };

    const mockExistingResult = {
      id: "res-1",
      labOrderId: "ord-1",
      practiceId: "prac-1",
      testName: "Blood Glucose",
      resultValue: "110",
      resultFlag: "normal",
      status: "preliminary",
      deletedAt: null,
    };

    let insertedCorrection: any = null;
    let updatedResult: any = null;

    const fakeTx = {
      select: () => ({
        from: (table: any) => ({
          where: () => ({
            limit: vi.fn().mockImplementation(() => {
              // Return either order or result based on call sequence
              if (!fakeTx._calledFirst) {
                fakeTx._calledFirst = true;
                return [mockOrder];
              }
              return [mockExistingResult];
            }),
          }),
        }),
      }),
      _calledFirst: false,
      insert: () => ({
        values: (val: any) => ({
          returning: vi.fn().mockImplementation(() => {
            insertedCorrection = val;
            return [val];
          }),
        }),
      }),
      update: (table: any) => ({
        set: (vals: any) => ({
          where: () => ({
            returning: vi.fn().mockImplementation(() => {
              updatedResult = { ...mockExistingResult, ...vals };
              return [updatedResult];
            }),
          }),
        }),
      }),
    };

    const outcome = await correctLabResult(
      {
        practiceId: "prac-1",
        labOrderId: "ord-1",
        labResultId: "res-1",
        newValue: "145",
        newFlag: "high",
        correctionReason: "Recalibrated glucometer re-test",
        actorId: "vet-dr-ahmed",
        actorName: "Dr. Ahmed Al-Ghamdi",
      },
      fakeTx,
    );

    expect(outcome.result.resultValue).toBe("145");
    expect(outcome.result.resultFlag).toBe("high");
    expect(outcome.result.status).toBe("corrected");

    // Check complete chronological audit attribution:
    expect(outcome.correction.previous_value).toBe("110");
    expect(outcome.correction.previous_flag).toBe("normal");
    expect(outcome.correction.new_value).toBe("145");
    expect(outcome.correction.new_flag).toBe("high");
    expect(outcome.correction.reason).toBe("Recalibrated glucometer re-test");
    expect(outcome.correction.actor).toBe("vet-dr-ahmed");
    expect(outcome.correction.correctedByName).toBe("Dr. Ahmed Al-Ghamdi");
    expect(outcome.correction.timestamp).toBeDefined();
    expect(outcome.correction.operationPayloadHash).toBeDefined();
  });

  it("allows licensed veterinarian to review, interpret and release lab order", async () => {
    const mockOrder = {
      id: "ord-1",
      practiceId: "prac-1",
      accessionNumber: "ACC-001",
      status: "preliminary",
      deletedAt: null,
    };

    const mockResults = [
      {
        id: "res-1",
        labOrderId: "ord-1",
        practiceId: "prac-1",
        testName: "CBC",
        status: "preliminary",
        deletedAt: null,
      },
    ];

    let releasedOrder: any = null;

    const fakeTx = {
      select: () => ({
        from: (table: any) => ({
          where: () => ({
            limit: vi.fn().mockResolvedValue([mockOrder]),
            then: (resolve: any) => resolve(mockResults),
          }),
        }),
      }),
      update: (table: any) => ({
        set: (vals: any) => ({
          where: () => ({
            returning: vi.fn().mockImplementation(() => {
              releasedOrder = { ...mockOrder, ...vals };
              return [releasedOrder];
            }),
          }),
        }),
      }),
    };

    const releaseOutcome = await interpretAndReleaseLabOrder(
      {
        practiceId: "prac-1",
        labOrderId: "ord-1",
        interpretation: "CBC indicates acute bacterial infection. Recommend antibiotics.",
        actorId: "vet-1",
        actorRole: "veterinarian",
      },
      fakeTx,
    );

    expect(releaseOutcome.success).toBe(true);
    expect(releaseOutcome.order.status).toBe("released");
    expect(releaseOutcome.releasedResultsCount).toBe(1);
  });
});

describe("Saudi Lab Orders: Idempotent Billing Linkage", () => {
  it("correctly identifies order billed status", () => {
    expect(isOrderBilled({ billed: true, billedAt: new Date() } as any)).toBe(true);
    expect(isOrderBilled({ billed: false, billedAt: null } as any)).toBe(false);
    expect(isOrderBilled({ billed: true, billedAt: null } as any)).toBe(false);
  });

  it("re-running billing for an already billed order returns existing details without double charging (Idempotency)", async () => {
    const billedDate = new Date("2026-11-20T12:00:00Z");
    const mockBilledOrder = {
      id: "ord-billed-1",
      practiceId: "prac-1",
      orderNumber: "LAB-20261120-001",
      billed: true,
      billedAt: billedDate,
      invoiceItemId: "inv-item-1",
      deletedAt: null,
    };

    const mockBilledItems = [
      {
        id: "lab-item-1",
        labOrderId: "ord-billed-1",
        practiceId: "prac-1",
        testName: "Camel Liver Panel",
        quantity: 1,
        unitPrice: "250.00",
        billed: true,
      },
    ];

    const mockInvoiceLine = {
      id: "inv-item-1",
      invoiceId: "inv-1",
    };

    const mockInvoice = {
      id: "inv-1",
      subtotal: "250.00",
      tax: "37.50",
      total: "287.50",
    };

    let queryCount = 0;
    const fakeTx = {
      execute: vi.fn().mockResolvedValue(undefined), // advisory lock
      select: () => ({
        from: (table: any) => ({
          where: () => ({
            limit: vi.fn().mockImplementation(() => {
              queryCount++;
              if (queryCount === 1) return [mockBilledOrder];
              if (queryCount === 2) return [mockInvoiceLine];
              return [mockInvoice];
            }),
            then: (resolve: any) => resolve(mockBilledItems),
          }),
        }),
      }),
      insert: vi.fn(),
      update: vi.fn(),
    };

    const res = await billLabOrder(
      {
        practiceId: "prac-1",
        labOrderId: "ord-billed-1",
        userId: "admin-1",
      },
      fakeTx,
    );

    // Advisory lock acquired
    expect(fakeTx.execute).toHaveBeenCalled();
    // Confirmed idempotent return
    expect(res.success).toBe(true);
    expect(res.alreadyBilled).toBe(true);
    expect(res.billedAt).toEqual(billedDate);
    expect(res.invoiceId).toBe("inv-1");
    expect(res.invoiceItemId).toBe("inv-item-1");
    expect(res.invoiceItemsBilled).toHaveLength(1);
    expect(res.invoiceItemsBilled[0].testName).toBe("Camel Liver Panel");
    // NO insert into invoices or invoiceItems occurred!
    expect(fakeTx.insert).not.toHaveBeenCalled();
  });

  it("bills unbilled approved items exactly once (single billing event) and calculates KSA 15% VAT", async () => {
    const mockUnbilledOrder = {
      id: "ord-new-1",
      practiceId: "prac-1",
      orderNumber: "LAB-20261120-002",
      billed: false,
      billedAt: null,
      patientId: "patient-1",
      appointmentId: "appt-1",
      deletedAt: null,
    };

    const mockApprovedItems = [
      {
        id: "item-1",
        labOrderId: "ord-new-1",
        practiceId: "prac-1",
        testName: "Mastitis Culture & PCR",
        testCode: "MAST-PCR",
        quantity: 2,
        unitPrice: "100.00",
        approvedForBilling: true,
        billed: false,
        deletedAt: null,
      },
    ];

    const mockPatient = {
      clientId: "client-1",
    };

    const insertedInvoices: any[] = [];
    const insertedInvoiceItems: any[] = [];
    let orderUpdatedToBilled: any = null;

    let queryCount = 0;
    const fakeTx = {
      execute: vi.fn().mockResolvedValue(undefined), // advisory lock
      select: () => ({
        from: (table: any) => ({
          where: () => ({
            limit: vi.fn().mockImplementation(() => {
              queryCount++;
              if (queryCount === 1) return [mockUnbilledOrder];
              return [mockPatient];
            }),
            then: (resolve: any) => resolve(mockApprovedItems),
          }),
        }),
      }),
      insert: (table: any) => ({
        values: (val: any) => {
          if (val.clientId) insertedInvoices.push(val);
          if (val.invoiceId) insertedInvoiceItems.push(val);
          return Promise.resolve([val]);
        },
      }),
      update: (table: any) => ({
        set: (vals: any) => ({
          where: vi.fn().mockImplementation(() => {
            if (vals.billed !== undefined) {
              orderUpdatedToBilled = vals;
            }
            return [vals];
          }),
        }),
      }),
    };

    const billingResult = await billLabOrder(
      {
        practiceId: "prac-1",
        labOrderId: "ord-new-1",
        userId: "admin-1",
      },
      fakeTx,
    );

    expect(billingResult.success).toBe(true);
    expect(billingResult.alreadyBilled).toBe(false);
    expect(billingResult.invoiceItemsBilled).toHaveLength(1);
    expect(billingResult.invoiceItemsBilled[0].quantity).toBe(2);
    expect(billingResult.invoiceItemsBilled[0].unitPrice).toBe("100.00");
    // Line total: 2 * 100 = 200.00 SAR
    expect(billingResult.subtotal).toBe("200.00");
    // 15% KSA VAT: 200 * 0.15 = 30.00 SAR
    expect(billingResult.tax).toBe("30.00");
    // Total: 230.00 SAR
    expect(billingResult.total).toBe("230.00");

    // Order marked as billed
    expect(orderUpdatedToBilled.billed).toBe(true);
    expect(orderUpdatedToBilled.billedAt).toBeDefined();
  });
});
