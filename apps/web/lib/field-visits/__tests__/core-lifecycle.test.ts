import { describe, it, expect, vi } from "vitest";
import {
  FieldVisitLifecycleError,
  assertValidStageTransition,
  assertVisitPermission,
  assertNoTherapeuticDosages,
  assertOptimisticLock,
  computeDelta,
  type VisitActor,
} from "../lifecycle";
import {
  FieldVisitHeadCountError,
  normalizeHeadCount,
  isHeadCountExplicit,
  compareHeadCountWithHerd,
  assertCanModifyHeadCount,
  calculateVisitHeadCountSummary,
  normalizeIndividualAnimalIds,
  validateIndividualIdentifiers,
  classifyVisitTarget,
  isHerdVisit,
  isIndividualVisit,
} from "../headcount";
import {
  detectOfflineConflict,
  type OfflineConflictRecord,
} from "../offline-sync";

describe("Field Visits Core Business Logic", () => {
  describe("1. Stage Queue Lifecycle & Transitions", () => {
    it("allows valid forward transitions", () => {
      expect(() =>
        assertValidStageTransition("scheduled", "in_progress"),
      ).not.toThrow();
      expect(() =>
        assertValidStageTransition("scheduled", "cancelled"),
      ).not.toThrow();
      expect(() =>
        assertValidStageTransition("in_progress", "completed"),
      ).not.toThrow();
      expect(() =>
        assertValidStageTransition("in_progress", "cancelled"),
      ).not.toThrow();
      expect(() =>
        assertValidStageTransition("in_progress", "in_progress"),
      ).not.toThrow();
    });

    it("rejects starting or transitioning already completed or cancelled visits", () => {
      expect(() =>
        assertValidStageTransition("completed", "in_progress"),
      ).toThrowError(FieldVisitLifecycleError);
      expect(() =>
        assertValidStageTransition("completed", "in_progress"),
      ).toThrow(/formal reopening procedure/);

      expect(() =>
        assertValidStageTransition("cancelled", "in_progress"),
      ).toThrowError(FieldVisitLifecycleError);
    });

    it("rejects invalid forward transitions such as scheduled directly to completed", () => {
      expect(() =>
        assertValidStageTransition("scheduled", "completed"),
      ).toThrowError(FieldVisitLifecycleError);
    });
  });

  describe("2. Roles & Permissions", () => {
    const adminActor: VisitActor = {
      id: "user-admin",
      practiceId: "practice-1",
      role: "admin",
    };
    const vetActor: VisitActor = {
      id: "user-vet",
      practiceId: "practice-1",
      role: "veterinarian",
    };
    const vetByFlagActor: VisitActor = {
      id: "user-vet-flag",
      practiceId: "practice-1",
      role: "technician",
      isVeterinarian: true,
    };
    const techActor: VisitActor = {
      id: "user-tech",
      practiceId: "practice-1",
      role: "technician",
    };
    const frontDeskActor: VisitActor = {
      id: "user-frontdesk",
      practiceId: "practice-1",
      role: "front_desk",
    };
    const viewerActor: VisitActor = {
      id: "user-viewer",
      practiceId: "practice-1",
      role: "viewer",
    };

    it("allows veterinarians and administrators to execute all actions", () => {
      const actions = [
        "start",
        "update",
        "closeClinical",
        "reopen",
        "amend",
        "cancel",
        "addItem",
      ] as const;

      for (const action of actions) {
        expect(() => assertVisitPermission(adminActor, action)).not.toThrow();
        expect(() => assertVisitPermission(vetActor, action)).not.toThrow();
        expect(() =>
          assertVisitPermission(vetByFlagActor, action),
        ).not.toThrow();
      }
    });

    it("allows technicians only operational tasks, but denies closeout, reopening and amending", () => {
      expect(() => assertVisitPermission(techActor, "start")).not.toThrow();
      expect(() => assertVisitPermission(techActor, "update")).not.toThrow();
      expect(() => assertVisitPermission(techActor, "addItem")).not.toThrow();

      expect(() =>
        assertVisitPermission(techActor, "reopen"),
      ).toThrowError(FieldVisitLifecycleError);
      expect(() =>
        assertVisitPermission(techActor, "amend"),
      ).toThrowError(FieldVisitLifecycleError);
      expect(() =>
        assertVisitPermission(techActor, "closeClinical"),
      ).toThrowError(FieldVisitLifecycleError);
    });

    it("rejects front desk and viewer roles for all field visit mutations", () => {
      expect(() =>
        assertVisitPermission(frontDeskActor, "start"),
      ).toThrowError(FieldVisitLifecycleError);
      expect(() =>
        assertVisitPermission(frontDeskActor, "update"),
      ).toThrowError(FieldVisitLifecycleError);
      expect(() =>
        assertVisitPermission(frontDeskActor, "reopen"),
      ).toThrowError(FieldVisitLifecycleError);
      expect(() =>
        assertVisitPermission(viewerActor, "start"),
      ).toThrowError(FieldVisitLifecycleError);
    });
  });

  describe("3. Medical Observation Limit Guardrail (Rule 5)", () => {
    it("allows standard examination findings, diagnostic tests, and observations", () => {
      const validFindings = {
        generalExamination: "Healthy flock with normal body condition score (3/5).",
        temperature: "39.1 C",
        observations: [
          "No signs of contagious ecthyma or foot rot.",
          "Adequate water and feeding troughs.",
        ],
        testsPerformed: {
          brucellosisScreening: "10 blood samples taken for RBT.",
          parasiteCheck: "Fecal samples collected.",
        },
      };

      expect(() => assertNoTherapeuticDosages(validFindings)).not.toThrow();
    });

    it("rejects findings containing generated therapeutic drug dosages or prescription orders", () => {
      const invalidFindingsWithDosages = {
        diagnosis: "Suspected bacterial enteritis",
        therapeuticDosage: "Oxytetracycline 20mg/kg IM once daily for 3 days",
      };

      expect(() =>
        assertNoTherapeuticDosages(invalidFindingsWithDosages),
      ).toThrowError(FieldVisitLifecycleError);
      expect(() =>
        assertNoTherapeuticDosages(invalidFindingsWithDosages),
      ).toThrow(/Therapeutic recommendations and drug dosages must not be generated/);

      const invalidNestedPrescriptions = {
        exam: "Fever detected",
        plan: {
          prescriptions: [
            { drug: "Flunixin", dose: "2.2mg/kg" },
          ],
        },
      };

      expect(() =>
        assertNoTherapeuticDosages(invalidNestedPrescriptions),
      ).toThrowError(FieldVisitLifecycleError);
    });
  });

  describe("4. Concurrency Control (Optimistic Locking)", () => {
    it("passes when expected version matches current version", () => {
      expect(() => assertOptimisticLock(3, 3)).not.toThrow();
      expect(() => assertOptimisticLock(5, undefined)).not.toThrow();
    });

    it("throws CONFLICT error when expected version does not match current version", () => {
      expect(() => assertOptimisticLock(4, 3)).toThrowError(
        FieldVisitLifecycleError,
      );
      try {
        assertOptimisticLock(4, 3);
      } catch (err: any) {
        expect(err.code).toBe("CONFLICT");
        expect(err.message).toContain("Concurrent modification conflict");
        expect(err.details).toEqual({ expectedVersion: 3, currentVersion: 4 });
      }
    });
  });

  describe("5. Delta Computation for Amendments & Audit", () => {
    it("correctly computes delta and detects changes", () => {
      const previous = {
        headCountCovered: 40,
        notes: "Initial visit notes",
        stageStatus: "completed",
      };
      const updated = {
        headCountCovered: 45,
        notes: "Updated flock head count after counting pen 2",
        stageStatus: "completed",
      };

      const delta = computeDelta(previous, updated);
      expect(delta.hasChanges).toBe(true);
      expect(delta.changes).toEqual({
        headCountCovered: { from: 40, to: 45 },
        notes: {
          from: "Initial visit notes",
          to: "Updated flock head count after counting pen 2",
        },
      });
    });

    it("reports no changes when values are identical", () => {
      const state = { headCountCovered: 40, notes: "Same" };
      const delta = computeDelta(state, state);
      expect(delta.hasChanges).toBe(false);
      expect(Object.keys(delta.changes).length).toBe(0);
    });
  });

  describe("6. Head Count & Reference Logic (headcount.ts)", () => {
    describe("Semantics of null vs 0", () => {
      it("treats null and undefined as uncounted / unspecified", () => {
        expect(normalizeHeadCount(null)).toBeNull();
        expect(normalizeHeadCount(undefined)).toBeNull();
        expect(normalizeHeadCount("")).toBeNull();
        expect(normalizeHeadCount("null")).toBeNull();
        expect(normalizeHeadCount("unspecified")).toBeNull();

        expect(isHeadCountExplicit(null)).toBe(false);
        expect(isHeadCountExplicit(undefined)).toBe(false);
      });

      it("treats 0 as explicitly zero heads", () => {
        expect(normalizeHeadCount(0)).toBe(0);
        expect(normalizeHeadCount("0")).toBe(0);
        expect(isHeadCountExplicit(0)).toBe(true);
      });

      it("handles positive integers correctly", () => {
        expect(normalizeHeadCount(40)).toBe(40);
        expect(normalizeHeadCount("120")).toBe(120);
        expect(isHeadCountExplicit(40)).toBe(true);
      });

      it("strictly rejects negative numbers or non-integers", () => {
        expect(() => normalizeHeadCount(-1)).toThrowError(
          FieldVisitHeadCountError,
        );
        expect(() => normalizeHeadCount(-5)).toThrow(/cannot be negative/);
        expect(() => normalizeHeadCount(12.5)).toThrowError(
          FieldVisitHeadCountError,
        );
        expect(() => normalizeHeadCount("invalid")).toThrowError(
          FieldVisitHeadCountError,
        );
      });
    });

    describe("Head Count vs Current Herd Size", () => {
      it("distinguishes visit head count from recorded herd snapshot count", () => {
        const full = compareHeadCountWithHerd(100, 100);
        expect(full.isFullHerd).toBe(true);
        expect(full.isPartialHerd).toBe(false);
        expect(full.coveragePercent).toBe(100);

        const partial = compareHeadCountWithHerd(40, 200);
        expect(partial.isPartialHerd).toBe(true);
        expect(partial.coveragePercent).toBe(20);
        expect(partial.isExceedingHerd).toBe(false);

        const exceeding = compareHeadCountWithHerd(250, 200);
        expect(exceeding.isExceedingHerd).toBe(true);

        const unspecified = compareHeadCountWithHerd(null, 200);
        expect(unspecified.coveragePercent).toBeNull();
        expect(unspecified.note).toContain("unspecified");
      });
    });

    describe("Modifying Head Count After Draft", () => {
      it("allows modifying head count during draft / in_progress", () => {
        expect(() =>
          assertCanModifyHeadCount({
            stageStatus: "in_progress",
            clinicalStatus: "draft",
          }),
        ).not.toThrow();
        expect(() =>
          assertCanModifyHeadCount({
            stageStatus: "scheduled",
            clinicalStatus: "draft",
          }),
        ).not.toThrow();
      });

      it("blocks direct head count changes on closed/finalized visits without formal amendment", () => {
        expect(() =>
          assertCanModifyHeadCount({
            stageStatus: "completed",
            clinicalStatus: "finalized",
          }),
        ).toThrowError(FieldVisitHeadCountError);
        expect(() =>
          assertCanModifyHeadCount({
            stageStatus: "completed",
            clinicalStatus: "finalized",
          }),
        ).toThrow(/post-closeout amendment/);

        // Allowed when isAmending = true
        expect(() =>
          assertCanModifyHeadCount(
            { stageStatus: "completed", clinicalStatus: "finalized" },
            true,
          ),
        ).not.toThrow();
      });
    });

    describe("Multiple Line Items for Same Group without Inflating Totals", () => {
      it("accurately calculates distinct group size when multiple services cover the same 40 heads", () => {
        const summary = calculateVisitHeadCountSummary({
          visitHeadCount: 40,
          items: [
            {
              id: "item-1",
              name: "Pox Vaccination",
              itemType: "service",
              headCountCovered: 40,
              quantity: 40,
            },
            {
              id: "item-2",
              name: "Brucellosis Serology Blood Sample",
              itemType: "test",
              headCountCovered: 40,
              quantity: 40,
            },
            {
              id: "item-3",
              name: "Individual Ultrasound Evaluation",
              itemType: "examination",
              headCountCovered: 5,
              quantity: 5,
            },
          ],
        });

        // The visit covered 40 heads, NOT 40 + 40 + 5 = 85 heads!
        expect(summary.visitHeadCountCovered).toBe(40);
        expect(summary.effectiveHeadCount).toBe(40);
        expect(summary.maxItemHeadCount).toBe(40);
        expect(summary.rawProcedureSum).toBe(85);
        expect(summary.isMultiLineSameGroup).toBe(true);
        expect(summary.hasItemExceedingVisit).toBe(false);
      });

      it("flags when a line item head count exceeds the visit head count", () => {
        const summary = calculateVisitHeadCountSummary({
          visitHeadCount: 30,
          items: [
            {
              name: "Deworming Drench",
              headCountCovered: 45,
            },
          ],
        });

        expect(summary.hasItemExceedingVisit).toBe(true);
      });
    });

    describe("Individual Identifier Tags (Ear tags / RFID chips)", () => {
      it("normalizes, trims, and deduplicates animal identifier tags", () => {
        const tags = ["SA-101", "  SA-102  ", "sa-101", "SA-103", "", "   "];
        const normalized = normalizeIndividualAnimalIds(tags);
        expect(normalized).toEqual(["SA-101", "SA-102", "SA-103"]);
      });

      it("validates tag count against headCountCovered", () => {
        const valid = validateIndividualIdentifiers(["TAG-1", "TAG-2"], 10);
        expect(valid.valid).toBe(true);
        expect(valid.mismatch).toBe(false);

        const exceeding = validateIndividualIdentifiers(
          ["TAG-1", "TAG-2", "TAG-3"],
          2,
        );
        expect(exceeding.valid).toBe(false);
        expect(exceeding.mismatch).toBe(true);
        expect(exceeding.message).toContain("exceeds head count covered");
      });
    });

    describe("Target Reference Logic (Herd / Holding vs Legacy Individual Patient)", () => {
      it("classifies herd visits vs legacy individual patient visits", () => {
        const herdVisit = classifyVisitTarget({
          herdId: "herd-1",
          holdingId: "holding-1",
          patientId: null,
        });
        expect(herdVisit.targetType).toBe("herd");
        expect(herdVisit.isHerdVisit).toBe(true);
        expect(herdVisit.isIndividualPatientVisit).toBe(false);
        expect(isHerdVisit({ herdId: "herd-1", patientId: null })).toBe(true);

        const patientVisit = classifyVisitTarget({
          patientId: "patient-1",
          herdId: null,
          holdingId: null,
        });
        expect(patientVisit.targetType).toBe("patient");
        expect(patientVisit.isIndividualPatientVisit).toBe(true);
        expect(patientVisit.isHerdVisit).toBe(false);
        expect(isIndividualVisit({ patientId: "patient-1" })).toBe(true);

        const holdingOnly = classifyVisitTarget({
          holdingId: "holding-1",
          herdId: null,
          patientId: null,
        });
        expect(holdingOnly.targetType).toBe("holding");
      });
    });
  });

  describe("7. Offline Conflict Detection & Resolution (offline-sync.ts)", () => {
    const mockServerVisit: any = {
      id: "visit-1",
      practiceId: "practice-1",
      version: 3,
      revision: 1,
      stageStatus: "in_progress",
      headCountCovered: 40,
      notes: "Server notes recorded at noon",
      findings: { generalStatus: "Normal" },
      individualAnimalIds: ["TAG-1", "TAG-2"],
      updatedAt: new Date("2026-11-20T12:00:00Z"),
    };

    it("detects clean sync when base version matches server version", () => {
      const check = detectOfflineConflict(
        mockServerVisit,
        {
          notes: "Updated offline notes",
          headCountCovered: 42,
        },
        3, // matches server version 3
      );

      expect(check.hasConflict).toBe(false);
      expect(check.conflictedFields).toEqual([]);
    });

    it("detects conflict when base version is stale and fields differ", () => {
      const check = detectOfflineConflict(
        mockServerVisit,
        {
          notes: "Offline modified notes",
          headCountCovered: 48,
          stageStatus: "completed",
        },
        2, // stale: client checked out at version 2, but server is now version 3
      );

      expect(check.hasConflict).toBe(true);
      expect(check.conflictedFields).toContain("notes");
      expect(check.conflictedFields).toContain("headCountCovered");
      expect(check.conflictedFields).toContain("stageStatus");
    });
  });
});
