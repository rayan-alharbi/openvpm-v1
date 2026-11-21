import { describe, it, expect, vi } from "vitest";
import {
  closeFieldVisitClinical,
  closeFieldVisitBilling,
  deductConsumablesForFieldVisit,
  executeFieldVisitItem,
  calculateFieldVisitBillingSummary,
  getFieldVisitCloseoutStatus,
  canCloseClinicalStage,
  canCloseBillingStage,
  FieldVisitBillingError,
} from "../billing-inventory";
import type { FieldVisit, FieldVisitItem } from "@openpims/db";
import { invoices, fieldVisits, fieldVisitItems } from "@openpims/db";

describe("Field Visits Billing & Inventory - Independent Decoupling", () => {
  it("decouples clinical and billing closeout status", () => {
    // 1. Initial draft visit
    const draftVisit = {
      clinicalStatus: "draft" as const,
      billingStatus: "pending" as const,
      stageStatus: "in_progress" as const,
      clinicalFinalizedAt: null,
      billingClosedAt: null,
      invoiceId: null,
    };

    const status1 = getFieldVisitCloseoutStatus(draftVisit);
    expect(status1.clinicalFinalized).toBe(false);
    expect(status1.billingClosed).toBe(false);
    expect(status1.fullyClosed).toBe(false);
    expect(status1.canCloseClinical).toBe(true);
    expect(status1.canCloseBilling).toBe(true);

    // 2. Clinically finalized, but billing still pending
    const clinicalOnlyVisit = {
      clinicalStatus: "finalized" as const,
      billingStatus: "pending" as const,
      stageStatus: "in_progress" as const,
      clinicalFinalizedAt: new Date(),
      billingClosedAt: null,
      invoiceId: null,
    };

    const status2 = getFieldVisitCloseoutStatus(clinicalOnlyVisit);
    expect(status2.clinicalFinalized).toBe(true);
    expect(status2.billingClosed).toBe(false);
    expect(status2.fullyClosed).toBe(false);
    expect(status2.canCloseClinical).toBe(false);
    expect(status2.canCloseBilling).toBe(true);

    // 3. Billing invoiced, but clinical still draft
    const billingOnlyVisit = {
      clinicalStatus: "draft" as const,
      billingStatus: "invoiced" as const,
      stageStatus: "in_progress" as const,
      clinicalFinalizedAt: null,
      billingClosedAt: new Date(),
      invoiceId: "inv-123",
    };

    const status3 = getFieldVisitCloseoutStatus(billingOnlyVisit);
    expect(status3.clinicalFinalized).toBe(false);
    expect(status3.billingClosed).toBe(true);
    expect(status3.fullyClosed).toBe(false);
    expect(status3.canCloseClinical).toBe(true);
    expect(status3.canCloseBilling).toBe(false);

    // 4. Both clinical and billing completed
    const fullyClosedVisit = {
      clinicalStatus: "finalized" as const,
      billingStatus: "invoiced" as const,
      stageStatus: "completed" as const,
      clinicalFinalizedAt: new Date(),
      billingClosedAt: new Date(),
      invoiceId: "inv-123",
    };

    const status4 = getFieldVisitCloseoutStatus(fullyClosedVisit);
    expect(status4.clinicalFinalized).toBe(true);
    expect(status4.billingClosed).toBe(true);
    expect(status4.fullyClosed).toBe(true);
    expect(status4.canCloseClinical).toBe(false);
    expect(status4.canCloseBilling).toBe(false);
  });

  it("prevents closeout on cancelled visits", () => {
    const cancelledVisit = {
      id: "fv-cancelled",
      practiceId: "prac-1",
      clientId: "cli-1",
      holdingId: "hold-1",
      herdId: "herd-1",
      patientId: null,
      doctorId: null,
      appointmentId: null,
      locationId: null,
      locationName: null,
      scheduledStartTime: null,
      scheduledEndTime: null,
      actualStartTime: null,
      actualEndTime: null,
      stageStatus: "cancelled" as const,
      clinicalStatus: "draft" as const,
      clinicalFinalizedAt: null,
      clinicalFinalizedBy: null,
      billingStatus: "pending" as const,
      billingClosedAt: null,
      billingClosedBy: null,
      invoiceId: null,
      headCountCovered: 40,
      herdSnapshotCount: 50,
      notes: null,
      findings: null,
      individualAnimalIds: null,
      version: 1,
      revision: 1,
      offlineBatchId: null,
      clientDraftId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    };

    const clinicalCheck = canCloseClinicalStage(cancelledVisit as FieldVisit);
    expect(clinicalCheck.canClose).toBe(false);

    const billingCheck = canCloseBillingStage(cancelledVisit as FieldVisit);
    expect(billingCheck.canClose).toBe(false);
  });
});

describe("calculateFieldVisitBillingSummary", () => {
  it("calculates subtotal, 15% VAT, and total in SAR halalas and formatted strings", () => {
    const visit = { id: "visit-1" };
    const items: FieldVisitItem[] = [
      {
        id: "item-1",
        practiceId: "prac-1",
        fieldVisitId: "visit-1",
        itemType: "service",
        serviceId: "srv-1",
        catalogItemId: null,
        productId: null,
        name: "Herd Health Inspection (فحص قطيع)",
        headCountCovered: 40,
        quantity: 1,
        unitPriceCents: 50000, // 500.00 SAR
        totalPriceCents: 50000,
        status: "executed",
        notes: null,
        inventoryDeducted: false,
        invoiceItemId: null,
        executionProvenance: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      },
      {
        id: "item-2",
        practiceId: "prac-1",
        fieldVisitId: "visit-1",
        itemType: "consumable",
        serviceId: null,
        catalogItemId: null,
        productId: "prod-1",
        name: "Ivermectin 1% (إيفرمكتين)",
        headCountCovered: 40,
        quantity: 2,
        unitPriceCents: 7500, // 75.00 SAR each
        totalPriceCents: 15000, // 150.00 SAR
        status: "executed",
        notes: null,
        inventoryDeducted: false,
        invoiceItemId: null,
        executionProvenance: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      },
      {
        id: "item-3",
        practiceId: "prac-1",
        fieldVisitId: "visit-1",
        itemType: "test",
        serviceId: null,
        catalogItemId: null,
        productId: null,
        name: "Cancelled Blood Sample",
        headCountCovered: 5,
        quantity: 5,
        unitPriceCents: 4000,
        totalPriceCents: 20000,
        status: "cancelled", // should be excluded
        notes: null,
        inventoryDeducted: false,
        invoiceItemId: null,
        executionProvenance: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      },
    ];

    const summary = calculateFieldVisitBillingSummary(visit, items, "15.00");

    // Subtotal: 50000 + 15000 = 65000 cents (650.00 SAR)
    expect(summary.subtotalCents).toBe(65000);
    // 15% VAT on 65000 = 9750 cents (97.50 SAR)
    expect(summary.taxCents).toBe(9750);
    // Total: 65000 + 9750 = 74750 cents (747.50 SAR)
    expect(summary.totalCents).toBe(74750);
    expect(summary.currency).toBe("SAR");
    expect(summary.itemCount).toBe(2); // cancelled item excluded
  });
});

describe("closeFieldVisitClinical (Mocked DB Execution)", () => {
  it("finalizes clinical stage independently and enforces optimistic locking", async () => {
    const mockVisit: FieldVisit = {
      id: "visit-101",
      practiceId: "prac-1",
      clientId: "cli-1",
      holdingId: "hold-1",
      herdId: "herd-1",
      patientId: null,
      doctorId: "doc-1",
      appointmentId: null,
      locationId: null,
      locationName: null,
      scheduledStartTime: new Date(),
      scheduledEndTime: new Date(),
      actualStartTime: new Date(),
      actualEndTime: null,
      stageStatus: "in_progress",
      clinicalStatus: "draft",
      clinicalFinalizedAt: null,
      clinicalFinalizedBy: null,
      billingStatus: "pending",
      billingClosedAt: null,
      billingClosedBy: null,
      invoiceId: null,
      headCountCovered: 40,
      herdSnapshotCount: 50,
      notes: "Routine vaccination",
      findings: null,
      individualAnimalIds: null,
      version: 1,
      revision: 1,
      offlineBatchId: null,
      clientDraftId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    };

    const mockDb = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([mockVisit]),
          }),
        }),
      }),
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([
              {
                ...mockVisit,
                clinicalStatus: "finalized",
                clinicalFinalizedAt: new Date(),
                clinicalFinalizedBy: "doc-1",
                revision: 2,
              },
            ]),
          }),
        }),
      }),
    };

    const result = await closeFieldVisitClinical(mockDb, {
      practiceId: "prac-1",
      fieldVisitId: "visit-101",
      userId: "doc-1",
      expectedRevision: 1,
    });

    expect(result.success).toBe(true);
    expect(result.alreadyFinalized).toBe(false);
    expect(result.fieldVisit.clinicalStatus).toBe("finalized");

    // Throws CONFLICT on mismatched revision
    await expect(
      closeFieldVisitClinical(mockDb, {
        practiceId: "prac-1",
        fieldVisitId: "visit-101",
        userId: "doc-1",
        expectedRevision: 999, // Mismatched!
      }),
    ).rejects.toThrow(FieldVisitBillingError);
  });
});

describe("closeFieldVisitBilling (Idempotency & Decoupling)", () => {
  it("returns existing invoice cleanly without duplicating items if already invoiced", async () => {
    const existingInvoice = {
      id: "inv-existing-1",
      practiceId: "prac-1",
      clientId: "cli-1",
      patientId: null,
      appointmentId: null,
      status: "draft" as const,
      subtotal: "650.00",
      tax: "97.50",
      total: "747.50",
      paidAmount: "0.00",
      dueDate: null,
      isEstimate: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    };

    const invoicedVisit: FieldVisit = {
      id: "visit-101",
      practiceId: "prac-1",
      clientId: "cli-1",
      holdingId: "hold-1",
      herdId: "herd-1",
      patientId: null,
      doctorId: "doc-1",
      appointmentId: null,
      locationId: null,
      locationName: null,
      scheduledStartTime: new Date(),
      scheduledEndTime: new Date(),
      actualStartTime: new Date(),
      actualEndTime: null,
      stageStatus: "completed",
      clinicalStatus: "finalized",
      clinicalFinalizedAt: new Date(),
      clinicalFinalizedBy: "doc-1",
      billingStatus: "invoiced", // Already invoiced!
      billingClosedAt: new Date(),
      billingClosedBy: "doc-1",
      invoiceId: existingInvoice.id,
      headCountCovered: 40,
      herdSnapshotCount: 50,
      notes: null,
      findings: null,
      individualAnimalIds: null,
      version: 2,
      revision: 2,
      offlineBatchId: null,
      clientDraftId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    };

    const mockDb = {
      select: vi.fn().mockImplementation(() => ({
        from: vi.fn().mockImplementation((table: any) => ({
          where: vi.fn().mockImplementation(() => ({
            limit: vi.fn().mockImplementation(() => {
              if (table === invoices) {
                return Promise.resolve([existingInvoice]);
              }
              return Promise.resolve([invoicedVisit]);
            }),
            orderBy: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([]),
            }),
          })),
        })),
      })),
      insert: vi.fn(), // Should NEVER be called during idempotent re-close!
      update: vi.fn(),
    };

    // Spy to verify insert is not called
    const insertSpy = vi.spyOn(mockDb, "insert");

    const result = await closeFieldVisitBilling(mockDb, {
      practiceId: "prac-1",
      fieldVisitId: "visit-101",
      userId: "doc-1",
    });

    expect(result.success).toBe(true);
    expect(result.alreadyInvoiced).toBe(true);
    expect(result.invoice.id).toBe(existingInvoice.id);
    expect(insertSpy).not.toHaveBeenCalled();
  });
});

describe("deductConsumablesForFieldVisit (Consumable Stock Movement)", () => {
  it("deducts executed consumables and skips already deducted items", async () => {
    const consumableItem: FieldVisitItem = {
      id: "item-cons-1",
      practiceId: "prac-1",
      fieldVisitId: "visit-101",
      itemType: "consumable",
      serviceId: null,
      catalogItemId: null,
      productId: "prod-vaccine-1",
      name: "Enterotoxemia Vaccine",
      headCountCovered: 40,
      quantity: 40,
      unitPriceCents: 500,
      totalPriceCents: 20000,
      status: "executed",
      notes: null,
      inventoryDeducted: false, // Not yet deducted!
      invoiceItemId: null,
      executionProvenance: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    };

    const insertedMovements: any[] = [];
    const updatedItems: any[] = [];

    const mockDb = {
      select: vi.fn().mockImplementation(() => ({
        from: vi.fn().mockImplementation(() => ({
          where: vi.fn().mockImplementation(() => ({
            limit: vi.fn().mockResolvedValue([]),
            orderBy: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([{ id: "loc-pharm-1" }]),
            }),
            // Return undeducted items on first call
            then: (resolve: any) => resolve([consumableItem]),
          })),
        })),
      })),
      insert: vi.fn().mockImplementation(() => ({
        values: vi.fn().mockImplementation((val: any) => {
          insertedMovements.push(val);
          return {
            returning: vi.fn().mockResolvedValue([{ id: "mov-1" }]),
          };
        }),
      })),
      update: vi.fn().mockImplementation(() => ({
        set: vi.fn().mockImplementation((val: any) => {
          updatedItems.push(val);
          return {
            where: vi.fn().mockResolvedValue([]),
          };
        }),
      })),
    };

    const result = await deductConsumablesForFieldVisit(mockDb, {
      practiceId: "prac-1",
      fieldVisitId: "visit-101",
      userId: "vet-1",
    });

    expect(result.success).toBe(true);
    expect(result.deductedItemsCount).toBe(1);
    expect(insertedMovements.length).toBe(1);
    expect(insertedMovements[0].movementType).toBe("dispense");
    expect(insertedMovements[0].quantity).toBe(-40);
    expect(insertedMovements[0].referenceType).toBe("visit_procedure");
    expect(insertedMovements[0].referenceId).toBe(consumableItem.id);

    // Second call with empty items (or already deducted): 0 movements
    const emptyMockDb = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([]), // No undeducted items!
        }),
      }),
      insert: vi.fn(),
      update: vi.fn(),
    };

    const emptyInsertSpy = vi.spyOn(emptyMockDb, "insert");
    const secondResult = await deductConsumablesForFieldVisit(emptyMockDb, {
      practiceId: "prac-1",
      fieldVisitId: "visit-101",
      userId: "vet-1",
    });

    expect(secondResult.success).toBe(true);
    expect(secondResult.deductedItemsCount).toBe(0);
    expect(emptyInsertSpy).not.toHaveBeenCalled();
  });
});
