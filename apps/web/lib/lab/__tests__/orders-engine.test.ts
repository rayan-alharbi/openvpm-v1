import { describe, it, expect } from "vitest";
import {
  getRiyadhDatePrefix,
  formatOrderNumber,
  formatAccessionNumber,
  generateOrderNumber,
  generateAccessionNumber,
  generateSpecimenBarcode,
  validateOrderTarget,
  validateCreateLabOrderInput,
  getDefaultTurnaroundHours,
  computeOverdueAt,
  isOrderOverdue,
  getOverdueStatus,
  formatRiyadhDateTime,
  isValidOrderStatusTransition,
  assertValidOrderStatusTransition,
  prepareSpecimensForOrder,
  transitionSpecimenStatus,
  LabOrderEngineError,
  type LabOrderStatus,
  type LabOrderPriority,
} from "../orders-engine";

describe("orders-engine: Sequence Generator & Numbering", () => {
  it("formats orderNumber as LAB-YYYYMMDD-XXXX", () => {
    const formatted = formatOrderNumber("20261120", 42);
    expect(formatted).toBe("LAB-20261120-0042");
  });

  it("formats accessionNumber as ACC-YYYYMMDD-XXXXX", () => {
    const formatted = formatAccessionNumber("20261120", 7);
    expect(formatted).toBe("ACC-20261120-00007");
  });

  it("generates specimen barcodes linked to accession number", () => {
    const barcode1 = generateSpecimenBarcode("ACC-20261120-00007", 1);
    const barcode2 = generateSpecimenBarcode("ACC-20261120-00007", 2);
    expect(barcode1).toBe("ACC-20261120-00007-S01");
    expect(barcode2).toBe("ACC-20261120-00007-S02");
  });

  it("generates pure order number and accession number matching patterns", () => {
    const orderNum = generateOrderNumber(new Date(), 105);
    const accNum = generateAccessionNumber(new Date(), 89);
    expect(orderNum).toMatch(/^LAB-\d{8}-0105$/);
    expect(accNum).toMatch(/^ACC-\d{8}-00089$/);
  });

  it("extracts Riyadh date prefix matching Asia/Riyadh local date", () => {
    // 2026-11-20T22:30:00Z is 2026-11-21T01:30:00+03:00 in Asia/Riyadh
    const dateUtc = new Date("2026-11-20T22:30:00Z");
    const prefix = getRiyadhDatePrefix(dateUtc);
    expect(prefix).toBe("20261121");
  });
});

describe("orders-engine: Target Validation (Patient vs Herd Linkage)", () => {
  it("allows order linked exclusively to a patientId", () => {
    expect(() =>
      validateOrderTarget({
        patientId: "patient-123",
        appointmentId: "appt-456",
      })
    ).not.toThrow();
  });

  it("allows order linked exclusively to a herdId (herd/flock support)", () => {
    expect(() =>
      validateOrderTarget({
        herdId: "herd-789",
        holdingId: "holding-001",
        fieldVisitId: "visit-101",
      })
    ).not.toThrow();
  });

  it("rejects order when neither patientId nor herdId is provided", () => {
    expect(() =>
      validateOrderTarget({
        appointmentId: "appt-123",
      })
    ).toThrowError(LabOrderEngineError);

    try {
      validateOrderTarget({});
    } catch (err: any) {
      expect(err.code).toBe("BAD_REQUEST");
      expect(err.message).toContain("either an individual patient (patientId) or a herd/flock (herdId)");
    }
  });

  it("rejects order when both patientId and herdId are provided simultaneously", () => {
    expect(() =>
      validateOrderTarget({
        patientId: "patient-123",
        herdId: "herd-456",
      })
    ).toThrowError(LabOrderEngineError);

    try {
      validateOrderTarget({
        patientId: "patient-123",
        herdId: "herd-456",
      });
    } catch (err: any) {
      expect(err.code).toBe("BAD_REQUEST");
      expect(err.message).toContain("cannot be linked to both an individual patient and a herd/flock simultaneously");
    }
  });

  it("validates complete CreateLabOrderInput", () => {
    expect(() =>
      validateCreateLabOrderInput({
        practiceId: "prac-1",
        orderedBy: "user-1",
        patientId: "pat-1",
        priority: "urgent",
        labSource: "internal",
        specimens: [
          { specimenType: "blood", sampleCount: 2 },
          { specimenType: "swab", sampleCount: 1 },
        ],
      })
    ).not.toThrow();

    // Missing practiceId
    expect(() =>
      validateCreateLabOrderInput({
        practiceId: "",
        orderedBy: "user-1",
        patientId: "pat-1",
      })
    ).toThrowError("practiceId is required");
  });
});

describe("orders-engine: Specimen Management", () => {
  it("prepares multiple specimens with barcodes and sample counts", () => {
    const prepared = prepareSpecimensForOrder("ACC-20261120-00001", [
      { specimenType: "blood", sampleCount: 2, storageCondition: "refrigerated" },
      { specimenType: "milk", sampleCount: 4, storageCondition: "refrigerated" },
      { specimenType: "swab", sampleCount: 1, storageCondition: "ambient" },
    ]);

    expect(prepared).toHaveLength(3);
    expect(prepared[0].specimenNumber).toBe("SPEC-01");
    expect(prepared[0].barcode).toBe("ACC-20261120-00001-S01");
    expect(prepared[0].specimenType).toBe("blood");
    expect(prepared[0].sampleCount).toBe(2);
    expect(prepared[0].status).toBe("pending_collection");

    expect(prepared[1].specimenNumber).toBe("SPEC-02");
    expect(prepared[1].barcode).toBe("ACC-20261120-00001-S02");
    expect(prepared[1].specimenType).toBe("milk");
    expect(prepared[1].sampleCount).toBe(4);

    expect(prepared[2].specimenNumber).toBe("SPEC-03");
    expect(prepared[2].barcode).toBe("ACC-20261120-00001-S03");
    expect(prepared[2].specimenType).toBe("swab");
  });

  it("defaults to a single blood specimen when none specified", () => {
    const prepared = prepareSpecimensForOrder("ACC-20261120-00002", []);
    expect(prepared).toHaveLength(1);
    expect(prepared[0].specimenType).toBe("blood");
    expect(prepared[0].sampleCount).toBe(1);
  });

  it("handles specimen status transitions", () => {
    const collected = transitionSpecimenStatus("pending_collection", "collected");
    expect(collected.status).toBe("collected");
    expect(collected.collectedAt).toBeInstanceOf(Date);

    // Rejection requires reason
    expect(() =>
      transitionSpecimenStatus("collected", "rejected", { rejectionReason: "" })
    ).toThrowError("Rejection reason is required");

    const rejected = transitionSpecimenStatus("collected", "rejected", {
      rejectionReason: "Hemolyzed blood sample unsuitable for testing",
    });
    expect(rejected.status).toBe("rejected");
    expect(rejected.rejectionReason).toBe("Hemolyzed blood sample unsuitable for testing");
  });
});

describe("orders-engine: Lifecycle State Transitions", () => {
  it("allows standard forward transitions", () => {
    // ordered -> sample_collected -> received -> preliminary -> reviewed -> released -> corrected
    expect(isValidOrderStatusTransition("ordered", "sample_collected")).toBe(true);
    expect(isValidOrderStatusTransition("sample_collected", "received")).toBe(true);
    expect(isValidOrderStatusTransition("received", "preliminary")).toBe(true);
    expect(isValidOrderStatusTransition("preliminary", "reviewed")).toBe(true);
    expect(isValidOrderStatusTransition("reviewed", "released")).toBe(true);
    expect(isValidOrderStatusTransition("released", "corrected")).toBe(true);
    expect(isValidOrderStatusTransition("corrected", "corrected")).toBe(true);
  });

  it("allows direct received transition from ordered", () => {
    expect(isValidOrderStatusTransition("ordered", "received")).toBe(true);
  });

  it("rejects backwards or invalid transitions", () => {
    expect(isValidOrderStatusTransition("released", "ordered")).toBe(false);
    expect(isValidOrderStatusTransition("released", "preliminary")).toBe(false);
    expect(isValidOrderStatusTransition("cancelled", "ordered")).toBe(false);

    expect(() =>
      assertValidOrderStatusTransition("released", "ordered")
    ).toThrowError(LabOrderEngineError);

    expect(() =>
      assertValidOrderStatusTransition("cancelled", "received")
    ).toThrowError(/Cannot transition cancelled lab order/);
  });
});

describe("orders-engine: Turnaround & Overdue Calculation", () => {
  it("provides priority-based default turnaround hours", () => {
    expect(getDefaultTurnaroundHours("stat", "internal")).toBe(4);
    expect(getDefaultTurnaroundHours("urgent", "internal")).toBe(12);
    expect(getDefaultTurnaroundHours("routine", "internal")).toBe(24);

    expect(getDefaultTurnaroundHours("stat", "external_lab")).toBe(8);
    expect(getDefaultTurnaroundHours("urgent", "external_lab")).toBe(24);
    expect(getDefaultTurnaroundHours("routine", "external_lab")).toBe(48);
  });

  it("computes overdueAt correctly from orderedAt and turnaround hours", () => {
    const orderedAt = new Date("2026-11-20T10:00:00Z");
    const overdueAt = computeOverdueAt(orderedAt, 24);
    expect(overdueAt.toISOString()).toBe("2026-11-21T10:00:00.000Z");
  });

  it("identifies overdue orders vs non-overdue orders", () => {
    const orderedAt = new Date("2026-11-20T10:00:00Z");
    const overdueAt = new Date("2026-11-21T10:00:00Z");

    const beforeOverdue = new Date("2026-11-21T09:00:00Z");
    const afterOverdue = new Date("2026-11-21T12:00:00Z");

    const order = {
      status: "received" as LabOrderStatus,
      orderedAt,
      overdueAt,
      expectedTurnaroundHours: 24,
    };

    expect(isOrderOverdue(order, beforeOverdue)).toBe(false);
    expect(isOrderOverdue(order, afterOverdue)).toBe(true);

    // Released and corrected orders are NOT overdue
    expect(isOrderOverdue({ ...order, status: "released" }, afterOverdue)).toBe(false);
    expect(isOrderOverdue({ ...order, status: "corrected" }, afterOverdue)).toBe(false);
    expect(isOrderOverdue({ ...order, status: "cancelled" }, afterOverdue)).toBe(false);
  });

  it("computes getOverdueStatus with Riyadh local time strings", () => {
    const orderedAt = new Date("2026-11-20T07:00:00Z"); // 10:00 Riyadh
    const overdueAt = new Date("2026-11-20T11:00:00Z"); // 14:00 Riyadh
    const asOf = new Date("2026-11-20T13:30:00Z"); // 16:30 Riyadh (2.5 hours overdue)

    const status = getOverdueStatus(
      {
        status: "received",
        orderedAt,
        overdueAt,
        expectedTurnaroundHours: 4,
      },
      asOf
    );

    expect(status.isOverdue).toBe(true);
    expect(status.hoursOverdue).toBe(2.5);
    expect(status.remainingHours).toBe(0);
    expect(status.overdueAtRiyadh).toContain("20/11/2026");
    expect(status.asOfRiyadh).toContain("20/11/2026");
  });
});
