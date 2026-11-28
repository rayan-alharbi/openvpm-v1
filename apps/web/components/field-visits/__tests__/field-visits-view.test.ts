import { describe, it, expect } from "vitest";
import {
  formatHeadCount,
  formatRiyadhDate,
  formatRiyadhDateTime,
  formatRiyadhTime,
  formatSAR,
  getBillingStatusBadge,
  getClinicalStatusBadge,
  getItemStatusBadge,
  getItemTypeLabel,
  getStageStatusBadge,
} from "../utils";
import {
  FieldVisit,
  FieldVisitCorrection,
  FieldVisitItem,
} from "../types";
import {
  INITIAL_FIELD_VISITS,
  MOCK_BREEDERS,
  MOCK_HERDS,
  MOCK_HOLDINGS,
  MOCK_PATIENTS,
} from "../mock-data";

describe("Field Visits UI Utilities & Helpers", () => {
  describe("formatSAR", () => {
    it("formats cents into localized Saudi Riyal representation", () => {
      const res = formatSAR(1500);
      expect(res).toContain("ر.س");
      expect(res).toMatch(/(15|١٥)/);
      expect(formatSAR(60000)).toMatch(/(600|٦٠٠)/);
    });
  });

  describe("formatHeadCount", () => {
    it("handles null as uncounted / unspecified", () => {
      const res = formatHeadCount(null);
      expect(res).toBe("غير محدد (لم يُعد بعد)");
    });

    it("handles undefined as uncounted", () => {
      const res = formatHeadCount(undefined);
      expect(res).toBe("غير محدد (لم يُعد بعد)");
    });

    it("handles explicit 0 as zero heads verified", () => {
      const res = formatHeadCount(0);
      expect(res).toBe("0 رأس (تم التحقق)");
    });

    it("formats positive head count properly", () => {
      const res = formatHeadCount(40);
      expect(res).toMatch(/(40|٤٠)/);
      expect(res).toContain("رأس");
    });
  });

  describe("formatRiyadhDateTime and formatRiyadhDate", () => {
    it("returns dash for null or undefined dates", () => {
      expect(formatRiyadhDateTime(null)).toBe("—");
      expect(formatRiyadhDate(null)).toBe("—");
      expect(formatRiyadhTime(null)).toBe("—");
    });

    it("formats valid ISO timestamp into Asia/Riyadh date string", () => {
      const iso = "2026-11-20T08:00:00Z";
      const formatted = formatRiyadhDateTime(iso);
      expect(formatted).not.toBe("—");
      expect(typeof formatted).toBe("string");
    });
  });

  describe("Status Badges Mapping", () => {
    it("maps stage statuses correctly", () => {
      expect(getStageStatusBadge("scheduled").label).toBe("مجدولة");
      expect(getStageStatusBadge("in_progress").label).toBe("قيد التنفيذ");
      expect(getStageStatusBadge("completed").label).toBe("مكتملة");
      expect(getStageStatusBadge("cancelled").label).toBe("ملغاة");
    });

    it("maps clinical statuses correctly", () => {
      expect(getClinicalStatusBadge("draft").label).toBe("مسودة سريرية");
      expect(getClinicalStatusBadge("finalized").label).toBe("سريري معتمد");
      expect(getClinicalStatusBadge("amended").label).toBe("معدل بعد الاعتماد");
    });

    it("maps billing statuses correctly", () => {
      expect(getBillingStatusBadge("pending").label).toBe("بانتظار الفوترة");
      expect(getBillingStatusBadge("invoiced").label).toBe("تم إصدار الفاتورة");
      expect(getBillingStatusBadge("paid").label).toBe("مدفوعة");
      expect(getBillingStatusBadge("exempt").label).toBe("معفى من الرسوم");
    });

    it("maps item types and item statuses correctly", () => {
      expect(getItemTypeLabel("service")).toBe("خدمة بيطرية");
      expect(getItemTypeLabel("consumable")).toBe("مستهلكات ومستلزمات");
      expect(getItemStatusBadge("planned").label).toBe("مخطط");
      expect(getItemStatusBadge("executed").label).toBe("تم التنفيذ");
      expect(getItemStatusBadge("cancelled").label).toBe("ملغي");
    });
  });
});

describe("Field Visits UI Workflow & Decoupled State Logic", () => {
  it("verifies initial mock visits contain both Herd/Holding and Individual Animal references", () => {
    const herdVisit = INITIAL_FIELD_VISITS.find((v) => v.referenceMode === "herd");
    const individualVisit = INITIAL_FIELD_VISITS.find(
      (v) => v.referenceMode === "individual"
    );

    expect(herdVisit).toBeDefined();
    expect(herdVisit?.holdingId).toBeDefined();
    expect(herdVisit?.herdId).toBeDefined();

    expect(individualVisit).toBeDefined();
    expect(individualVisit?.patientId).toBeDefined();
    expect(individualVisit?.individualAnimalIds?.length).toBeGreaterThan(0);
  });

  it("distinguishes headCountCovered from current herd size and supports null vs 0 vs positive integer", () => {
    const visitWithNull = INITIAL_FIELD_VISITS.find(
      (v) => v.headCountCovered === null
    );
    expect(visitWithNull).toBeDefined();
    expect(visitWithNull?.herdSnapshotCount).toBe(570); // Total size 570, but covered is null (uncounted)

    const visitWithCount = INITIAL_FIELD_VISITS.find(
      (v) => v.headCountCovered === 40
    );
    expect(visitWithCount).toBeDefined();
    expect(visitWithCount?.herdSnapshotCount).toBe(193); // 40 covered out of 193
  });

  it("supports line-item-specific head count distinct from the visit head count", () => {
    const visit = INITIAL_FIELD_VISITS.find((v) => v.id === "fv-101");
    expect(visit).toBeDefined();
    expect(visit?.headCountCovered).toBe(40);

    // Line 1: vaccination for 40 heads
    const item1 = visit?.items.find((i) => i.id === "fvi-1");
    expect(item1?.headCountCovered).toBe(40);

    // Line 2: ultrasound for 15 heads
    const item2 = visit?.items.find((i) => i.id === "fvi-2");
    expect(item2?.headCountCovered).toBe(15);
  });

  it("demonstrates decoupled closeout: clinical finalization does not force immediate billing", () => {
    const initialVisit = INITIAL_FIELD_VISITS.find((v) => v.id === "fv-101")!;
    expect(initialVisit.clinicalStatus).toBe("draft");
    expect(initialVisit.billingStatus).toBe("pending");

    // Perform clinical closeout only
    const clinicallyClosed: FieldVisit = {
      ...initialVisit,
      clinicalStatus: "finalized",
      clinicalFinalizedAt: new Date().toISOString(),
      clinicalFinalizedBy: "doc-1",
      clinicalFinalizedByName: "د. طارق المنصور",
      version: initialVisit.version + 1,
    };

    expect(clinicallyClosed.clinicalStatus).toBe("finalized");
    expect(clinicallyClosed.billingStatus).toBe("pending"); // Billing remains decoupled and pending
    expect(clinicallyClosed.version).toBe(initialVisit.version + 1);
  });

  it("demonstrates billing closeout: marks consumables as inventoryDeducted without duplicating line items", () => {
    const initialVisit = INITIAL_FIELD_VISITS.find((v) => v.id === "fv-101")!;
    const executedConsumables = initialVisit.items.filter(
      (i) => i.itemType === "consumable" && i.status === "executed"
    );
    expect(executedConsumables.every((i) => !i.inventoryDeducted)).toBe(true);

    // Perform billing closeout
    const billedVisit: FieldVisit = {
      ...initialVisit,
      billingStatus: "invoiced",
      billingClosedAt: new Date().toISOString(),
      billingClosedBy: "doc-1",
      invoiceId: "inv-new-123",
      invoiceNumber: "INV-2026-9012",
      items: initialVisit.items.map((i) =>
        i.itemType === "consumable" && i.status === "executed"
          ? { ...i, inventoryDeducted: true }
          : i
      ),
      version: initialVisit.version + 1,
    };

    expect(billedVisit.billingStatus).toBe("invoiced");
    expect(billedVisit.invoiceNumber).toBe("INV-2026-9012");
    const updatedConsumables = billedVisit.items.filter(
      (i) => i.itemType === "consumable" && i.status === "executed"
    );
    expect(updatedConsumables.every((i) => i.inventoryDeducted)).toBe(true);
  });

  it("demonstrates reopen workflow: increments version and appends correction audit entry with mandatory reason", () => {
    const completedVisit = INITIAL_FIELD_VISITS.find(
      (v) => v.stageStatus === "completed" && v.id === "fv-103"
    )!;
    expect(completedVisit.stageStatus).toBe("completed");

    const reason = "إعادة الفتح بناءً على ظهور أعراض متأخرة على قطيع العزل";
    const correction: FieldVisitCorrection = {
      id: "corr-test-1",
      fieldVisitId: completedVisit.id,
      correctedBy: "doc-1",
      correctedByName: "د. طارق المنصور",
      reason,
      previousState: { stageStatus: completedVisit.stageStatus },
      newState: { stageStatus: "in_progress" },
      createdAt: new Date().toISOString(),
    };

    const reopenedVisit: FieldVisit = {
      ...completedVisit,
      stageStatus: "in_progress",
      clinicalStatus: "draft",
      version: completedVisit.version + 1,
      corrections: [...(completedVisit.corrections || []), correction],
    };

    expect(reopenedVisit.stageStatus).toBe("in_progress");
    expect(reopenedVisit.clinicalStatus).toBe("draft");
    expect(reopenedVisit.version).toBe(completedVisit.version + 1);
    expect(reopenedVisit.corrections?.length).toBe(1);
    expect(reopenedVisit.corrections?.[0].reason).toBe(reason);
  });

  it("demonstrates amendment workflow: records delta and flags clinicalStatus as amended", () => {
    const visit = INITIAL_FIELD_VISITS.find((v) => v.id === "fv-105")!;
    expect(visit.clinicalStatus).toBe("amended");
    expect(visit.corrections?.length).toBeGreaterThan(0);
    expect(visit.corrections?.[0].reason).toContain("تعديل");
  });
});
