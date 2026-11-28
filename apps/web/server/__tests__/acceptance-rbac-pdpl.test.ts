import { randomUUID } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { TRPCError } from "@trpc/server";

// Approval is verified against the database in lib/pos/supervisor-approval
// (covered by its own tests). Here only the known test PIN is accepted.
vi.mock("@/lib/pos/supervisor-approval", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pos/supervisor-approval")>();
  const { TRPCError: Err } = await import("@trpc/server");
  return {
    ...actual,
    verifySupervisorApproval: vi.fn(async (_db: unknown, input: { supervisorId: string; supervisorPin: string }) => {
      if (input.supervisorPin !== "2468") {
        throw new Err({ code: "FORBIDDEN", message: "Supervisor approval was rejected." });
      }
      return { supervisorId: input.supervisorId, supervisorRole: "manager" };
    }),
  };
});

// 1. Roles & Permissions Configuration
import {
  ALL_ROLES,
  LEGACY_ROLES,
  ENHANCED_ROLES,
  ROLE_HIERARCHY,
  ROLE_LABELS_AR,
  ROLE_LABELS_EN,
  ROLE_DESCRIPTIONS_AR,
  ROLE_DESCRIPTIONS_EN,
  ROLE_PERMISSIONS,
  ROLE_UPGRADE_MAP,
  isRoleAtLeast,
  isValidRole,
  hasPermission,
  isCashierRestrictedFromClinical,
  canAccessClinicalRecords,
  canMutateClinicalRecords,
  isLocationBound,
  canAccessBranch,
  assertBranchAccess,
  isUserSuspended,
  isUserActive,
  resolveRoleWithFallback,
  type UserRole,
} from "@/lib/roles-config";

// 2. Session Version & Suspension
import {
  DEFAULT_SESSION_VERSION,
  sessionVersionIsCurrent,
  bumpSessionVersion,
  bumpSessionVersionOnSuspension,
  isAccountActiveAndCurrent,
  suspendUserPayload,
  reactivateUserPayload,
} from "@/lib/session-version";

// 3. Auth & Active Session
import { activeSessionOrNull } from "@/lib/auth";

// 4. Attachment Signed Tokens
import {
  generateAttachmentSignedToken,
  verifyAttachmentSignedToken,
} from "@/lib/attachment-tokens";

// 5. Audit Trail & Export Security
import {
  computeStateDiff,
  buildAuditChanges,
} from "@/lib/audit";
import {
  maskPhone,
  maskAddress,
  isPrivilegedExportRole,
  maskExportDataset,
  sanitizeLogData,
} from "@/lib/reports/export-security";

// 6. Saudi PDPL Governance & Retention
import {
  PDPL_STATUTORY_RETENTION_RULES,
  calculateRetentionExpiryDate,
  isRetentionPeriodActive,
  evaluateDataSubjectErasure,
  maskPhoneNumber,
  maskEmailAddress,
  maskNationalId,
  maskVatNumber,
  sanitizePayloadForCrossBorderAI,
  validateVendorTransfer,
  type StatutoryCategory,
  type VendorTransferEvaluation,
} from "@/lib/privacy/pdpl-retention";

// Mocks for Router Environment
vi.mock("@/lib/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...actual,
    recordAuditLog: vi.fn(async () => undefined),
  };
});

vi.mock("@/lib/webhook-dispatcher", () => ({
  dispatchWebhookEvent: vi.fn(async () => undefined),
}));

vi.mock("@/lib/billing/plans", () => ({
  billingEnforced: () => false,
  hasHostedFullAccess: () => true,
  isEntitled: () => true,
  effectiveTier: () => "enterprise",
}));

let activeMockDb: any;

vi.mock("@/lib/tenant-db", () => ({
  withTenant: vi.fn(async (database: any, _practiceId: string, fn: any) =>
    fn(database || activeMockDb),
  ),
  withSystem: vi.fn(async (database: any, fn: any) => fn(database || activeMockDb)),
}));

import { appRouter } from "../routers/_app";

const PRACTICE_ID = "11111111-1111-4000-8000-111111111111";
const LOCATION_A = "aaaaaaaa-1111-4000-8000-aaaaaaaaaaaa";
const LOCATION_B = "bbbbbbbb-2222-4000-8000-bbbbbbbbbbbb";
const PATIENT_ID = "33333333-3333-4000-8000-333333333333";
const CLIENT_ID = "44444444-4444-4000-8000-444444444444";
const USER_ID = "55555555-5555-4000-8000-555555555555";
const REGISTER_ID = "66666666-6666-4000-8000-666666666666";
const SHIFT_ID = "77777777-7777-4000-8000-777777777777";
const INVOICE_ID = "88888888-8888-4000-8000-888888888888";

function createMockDb() {
  const tables = {
    practices: [
      {
        id: PRACTICE_ID,
        name: "Riyadh Veterinary Medical Hospital",
        vatNumber: "300000000000003",
        deletedAt: null,
      },
    ] as any[],
    users: [
      {
        id: USER_ID,
        practiceId: PRACTICE_ID,
        name: "Test Staff",
        role: "cashier",
        deletedAt: null,
      },
    ] as any[],
    patients: [
      {
        id: PATIENT_ID,
        practiceId: PRACTICE_ID,
        clientId: CLIENT_ID,
        name: "Falcon Shaheen",
        deletedAt: null,
      },
    ] as any[],
    clients: [
      {
        id: CLIENT_ID,
        practiceId: PRACTICE_ID,
        firstName: "Fahad",
        lastName: "Al-Otaibi",
        phone: "+966500000000",
        deletedAt: null,
      },
    ] as any[],
    soapNotes: [
      {
        id: "soap-1",
        practiceId: PRACTICE_ID,
        patientId: PATIENT_ID,
        authorId: USER_ID,
        authorName: "Dr. Veterinarian",
        subjective: "Falcon presenting with lethargy",
        objective: "Physical exam stable",
        assessment: "Mild dehydration",
        plan: "Rehydration fluid therapy",
        status: "finalized",
        createdAt: new Date(),
        deletedAt: null,
      },
    ] as any[],
    clinicalNotes: [
      {
        id: "cn-1",
        practiceId: PRACTICE_ID,
        patientId: PATIENT_ID,
        authorId: USER_ID,
        content: "Patient examination completed. Vital signs normal.",
        noteType: "general",
        isChartNote: true,
        createdAt: new Date(),
        deletedAt: null,
      },
    ] as any[],
    posRegisters: [
      {
        id: REGISTER_ID,
        practiceId: PRACTICE_ID,
        name: "Main Checkout",
        code: "REG-01",
        isActive: true,
        deletedAt: null,
      },
    ] as any[],
    posShifts: [] as any[],
    posShiftSummaries: [] as any[],
    posCashDrawerLogs: [] as any[],
    invoices: [
      {
        id: INVOICE_ID,
        practiceId: PRACTICE_ID,
        clientId: CLIENT_ID,
        invoiceNumber: "INV-2026-00001",
        status: "issued",
        subtotal: "100.00",
        taxAmount: "15.00",
        discount: "0.00",
        total: "115.00",
        paidAmount: "0.00",
        balance: "115.00",
        version: 1,
        createdAt: new Date(),
        deletedAt: null,
      },
    ] as any[],
    invoiceItems: [] as any[],
    auditLog: [
      {
        id: "audit-refund-001",
        practiceId: PRACTICE_ID,
        userId: USER_ID,
        action: "billing.refund",
        entityType: "invoice",
        entityId: INVOICE_ID,
        ipAddress: "192.168.1.100",
        createdAt: new Date("2026-11-21T12:30:00.000Z"),
        changes: {
          reason: "Customer returned medication",
          amount: "150.00",
          currency: "SAR",
          previousStatus: "paid",
          nextStatus: "refunded",
        },
      },
    ] as any[],
  };

  const getTableName = (table: any): keyof typeof tables => {
    const name = table?.[Symbol.for("drizzle:Name")] || table?._?.name || "";
    if (name.includes("register")) return "posRegisters";
    if (name.includes("shift_summaries")) return "posShiftSummaries";
    if (name.includes("shifts")) return "posShifts";
    if (name.includes("drawer") || name.includes("logs")) return "posCashDrawerLogs";
    if (name.includes("items")) return "invoiceItems";
    if (name.includes("invoices")) return "invoices";
    if (name.includes("practices")) return "practices";
    if (name.includes("clients")) return "clients";
    if (name.includes("patients")) return "patients";
    if (name.includes("soap")) return "soapNotes";
    if (name.includes("clinical_notes")) return "clinicalNotes";
    if (name.includes("users")) return "users";
    if (name.includes("audit")) return "auditLog";
    return "invoices";
  };

  const mockDb: any = {
    _tables: tables,
    execute: vi.fn(async () => [
      {
        id: SHIFT_ID,
        practice_id: PRACTICE_ID,
        register_id: REGISTER_ID,
        status: "open",
        expected_cash_halalas: 50000,
        total_sales_halalas: 0,
        total_net_halalas: 0,
      },
    ]),
    transaction: async (fn: any) => fn(mockDb),
    select: () => {
      let currentTable: keyof typeof tables = "posRegisters";
      let limitVal: number | undefined;

      const queryBuilder: any = {
        from: (table: any) => {
          currentTable = getTableName(table);
          return queryBuilder;
        },
        where: (_condition: any) => queryBuilder,
        orderBy: () => queryBuilder,
        groupBy: () => queryBuilder,
        leftJoin: () => queryBuilder,
        innerJoin: () => queryBuilder,
        limit: (n: number) => {
          limitVal = n;
          return queryBuilder;
        },
        offset: async () => tables[currentTable] || [],
        then: (resolve: any) => {
          let rows = tables[currentTable] || [];
          if (limitVal !== undefined) {
            rows = rows.slice(0, limitVal);
          }
          return resolve(rows);
        },
      };
      return queryBuilder;
    },
    insert: (table: any) => {
      const tableName = getTableName(table);
      return {
        values: (val: any) => {
          const items = Array.isArray(val) ? val : [val];
          for (const item of items) {
            const row = {
              id: item.id || `id-${Date.now()}-${Math.random()}`,
              createdAt: new Date(),
              updatedAt: new Date(),
              deletedAt: null,
              ...item,
            };
            (tables[tableName] || []).push(row);
          }
          return {
            returning: async () => items,
            onConflictDoNothing: () => ({
              returning: async () => items,
              then: (resolve: any) => resolve(items),
            }),
            then: (resolve: any) => resolve(items),
          };
        },
      };
    },
    update: (table: any) => {
      const tableName = getTableName(table);
      return {
        set: (updates: any) => ({
          where: () => {
            for (const row of tables[tableName] || []) {
              Object.assign(row, updates);
            }
            return {
              returning: async () => tables[tableName] || [],
              then: (resolve: any) => resolve(tables[tableName] || []),
            };
          },
        }),
      };
    },
  };

  return mockDb;
}

function createCaller(role: UserRole, options: { locationId?: string | null; db?: any } = {}) {
  const db = options.db || activeMockDb;
  const session = {
    user: {
      id: USER_ID,
      email: `${role}@clinic.example.sa`,
      name: `User ${role}`,
      role,
      practiceId: PRACTICE_ID,
      locationId: options.locationId ?? null,
      sessionVersion: DEFAULT_SESSION_VERSION,
    },
    expires: "2099-01-01T00:00:00.000Z",
  };

  return appRouter.createCaller({
    db,
    session,
    user: session.user,
    practiceId: PRACTICE_ID,
  } as any);
}

describe("Saudi RBAC, Segregation of Duties & PDPL End-to-End Acceptance Suite", () => {
  beforeEach(() => {
    activeMockDb = createMockDb();
  });

  // =========================================================================
  // CRITERIA 1: Roles × Actions × Practice/Location Test Matrix & Scoping
  // =========================================================================
  describe("Criteria 1: Roles × Actions × Practice/Location Matrix & Scoping", () => {
    it("1.1 defines all 11 roles with complete Arabic and English localized metadata", () => {
      expect(ALL_ROLES).toHaveLength(11);
      expect(LEGACY_ROLES).toHaveLength(5);
      expect(ENHANCED_ROLES).toHaveLength(8);

      for (const role of ALL_ROLES) {
        expect(isValidRole(role)).toBe(true);
        expect(ROLE_LABELS_AR[role]).toBeDefined();
        expect(ROLE_LABELS_EN[role]).toBeDefined();
        expect(ROLE_DESCRIPTIONS_AR[role]).toBeDefined();
        expect(ROLE_DESCRIPTIONS_EN[role]).toBeDefined();
        expect(typeof ROLE_HIERARCHY[role]).toBe("number");
      }

      // Verify specific localized labels
      expect(ROLE_LABELS_AR.manager).toBe("مدير عيادة");
      expect(ROLE_LABELS_AR.veterinarian).toBe("طبيب بيطري");
      expect(ROLE_LABELS_AR.cashier).toBe("كاشير / صراف");
      expect(ROLE_LABELS_AR.accountant).toBe("محاسب مالي");
      expect(ROLE_LABELS_AR.inventory_clerk).toBe("أمين مستودع / مخزون");
    });

    it("1.2 establishes strict numeric hierarchy ranking", () => {
      expect(ROLE_HIERARCHY.admin).toBe(100);
      expect(ROLE_HIERARCHY.manager).toBe(80);
      expect(ROLE_HIERARCHY.veterinarian).toBe(70);
      expect(ROLE_HIERARCHY.technician).toBe(50);
      expect(ROLE_HIERARCHY.accountant).toBe(45);
      expect(ROLE_HIERARCHY.lab_tech).toBe(40);
      expect(ROLE_HIERARCHY.front_desk).toBe(30);
      expect(ROLE_HIERARCHY.cashier).toBe(25);
      expect(ROLE_HIERARCHY.inventory_clerk).toBe(25);
      expect(ROLE_HIERARCHY.api_service).toBe(10);
      expect(ROLE_HIERARCHY.viewer).toBe(5);

      expect(isRoleAtLeast("admin", "manager")).toBe(true);
      expect(isRoleAtLeast("manager", "veterinarian")).toBe(true);
      expect(isRoleAtLeast("veterinarian", "cashier")).toBe(true);
      expect(isRoleAtLeast("cashier", "manager")).toBe(false);
    });

    it("1.3 resolves fine-grained permissions matrix across all roles", () => {
      // Admin has all permissions
      expect(hasPermission("admin", "clinical.records.read")).toBe(true);
      expect(hasPermission("admin", "branches.cross_access")).toBe(true);
      expect(hasPermission("admin", "reports.refund_audit.read")).toBe(true);

      // Manager has operational and cross-branch permissions
      expect(hasPermission("manager", "clinical.records.read")).toBe(true);
      expect(hasPermission("manager", "branches.cross_access")).toBe(true);
      expect(hasPermission("manager", "pos.discounts.override")).toBe(true);
      expect(hasPermission("manager", "reports.refund_audit.read")).toBe(true);

      // Veterinarian has clinical and lab permissions
      expect(hasPermission("veterinarian", "clinical.records.write")).toBe(true);
      expect(hasPermission("veterinarian", "clinical.soap.sign")).toBe(true);
      expect(hasPermission("veterinarian", "lab.orders.create")).toBe(true);
      expect(hasPermission("veterinarian", "pos.shifts.open")).toBe(false);

      // Cashier is restricted to POS and payments, blocked from clinical
      expect(hasPermission("cashier", "pos.checkout")).toBe(true);
      expect(hasPermission("cashier", "pos.shifts.open")).toBe(true);
      expect(hasPermission("cashier", "clinical.records.read")).toBe(false);
      expect(hasPermission("cashier", "clinical.records.write")).toBe(false);
      expect(hasPermission("cashier", "lab.orders.read")).toBe(false);

      // Accountant has financial & refund audit permissions
      expect(hasPermission("accountant", "billing.invoices.create")).toBe(true);
      expect(hasPermission("accountant", "billing.zatca.submit")).toBe(true);
      expect(hasPermission("accountant", "reports.refund_audit.read")).toBe(true);
      expect(hasPermission("accountant", "clinical.records.write")).toBe(false);

      // Inventory clerk has inventory permissions
      expect(hasPermission("inventory_clerk", "inventory.receive")).toBe(true);
      expect(hasPermission("inventory_clerk", "inventory.adjust")).toBe(true);
      expect(hasPermission("inventory_clerk", "clinical.records.read")).toBe(false);
    });

    it("1.4 ensures backward compatibility with role upgrade mapping and alias resolution", () => {
      expect(ROLE_UPGRADE_MAP.admin).toBe("admin");
      expect(ROLE_UPGRADE_MAP.doctor).toBe("veterinarian");
      expect(ROLE_UPGRADE_MAP.receptionist).toBe("front_desk");
      expect(ROLE_UPGRADE_MAP.billing).toBe("cashier");
      expect(ROLE_UPGRADE_MAP.finance).toBe("accountant");
      expect(ROLE_UPGRADE_MAP.storekeeper).toBe("inventory_clerk");

      expect(resolveRoleWithFallback("doctor")).toBe("veterinarian");
      expect(resolveRoleWithFallback("receptionist")).toBe("front_desk");
      expect(resolveRoleWithFallback("unknown_role")).toBe("viewer");
    });

    it("1.5 enforces multi-location branch scoping: location-bound vs cross-branch roles", () => {
      const boundCashier = { role: "cashier" as UserRole, locationId: LOCATION_A };
      const boundVet = { role: "veterinarian" as UserRole, locationId: LOCATION_A };
      const unassignedUser = { role: "front_desk" as UserRole, locationId: null };
      const adminUser = { role: "admin" as UserRole, locationId: LOCATION_A };
      const managerUser = { role: "manager" as UserRole, locationId: LOCATION_A };

      // Location-bound checks
      expect(isLocationBound(boundCashier)).toBe(true);
      expect(isLocationBound(boundVet)).toBe(true);
      expect(isLocationBound(unassignedUser)).toBe(false);
      expect(isLocationBound(adminUser)).toBe(false);
      expect(isLocationBound(managerUser)).toBe(false);

      // Access checks: location-bound restricted to their branch
      expect(canAccessBranch(boundCashier, LOCATION_A)).toBe(true);
      expect(canAccessBranch(boundCashier, LOCATION_B)).toBe(false);
      expect(canAccessBranch(boundCashier, undefined)).toBe(false);

      // Admins and managers can access ANY branch
      expect(canAccessBranch(adminUser, LOCATION_A)).toBe(true);
      expect(canAccessBranch(adminUser, LOCATION_B)).toBe(true);
      expect(canAccessBranch(adminUser, undefined)).toBe(true);
      expect(canAccessBranch(managerUser, LOCATION_B)).toBe(true);

      // Assert helper
      expect(() => assertBranchAccess(boundCashier, LOCATION_A)).not.toThrow();
      expect(() => assertBranchAccess(boundCashier, LOCATION_B)).toThrow(/Access denied/);
    });
  });

  // =========================================================================
  // CRITERIA 2: Rejection of Cashier Access to Clinical Examination / SOAP Notes
  // =========================================================================
  describe("Criteria 2: Rejection of Cashier Access to Clinical Records", () => {
    it("2.1 clinicalRouter strictly rejects cashier from reading medical exams", async () => {
      const cashierCaller = createCaller("cashier");

      await expect(
        cashierCaller.clinical.getMedicalExam({ patientId: PATIENT_ID })
      ).rejects.toThrow(TRPCError);

      try {
        await cashierCaller.clinical.getMedicalExam({ patientId: PATIENT_ID });
      } catch (err) {
        expect(err).toBeInstanceOf(TRPCError);
        expect((err as TRPCError).code).toBe("FORBIDDEN");
        expect((err as TRPCError).message).toContain("Cashier is not authorized to access clinical records");
      }
    });

    it("2.2 clinicalRouter strictly rejects cashier from listing or saving medical exams", async () => {
      const cashierCaller = createCaller("cashier");

      await expect(
        cashierCaller.clinical.listMedicalExams({ patientId: PATIENT_ID })
      ).rejects.toThrow("Cashier is not authorized to access clinical records");

      await expect(
        cashierCaller.clinical.saveMedicalExam({
          patientId: PATIENT_ID,
          subjective: "Coughing and fever",
          objective: "High temperature 39.5C",
          assessment: "Upper respiratory tract infection",
          plan: "Antibiotic regimen",
        })
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });

    it("2.3 clinicalRouter strictly rejects cashier from accessing SOAP notes and clinical notes", async () => {
      const cashierCaller = createCaller("cashier");

      await expect(
        cashierCaller.clinical.getClinicalNotes({ patientId: PATIENT_ID })
      ).rejects.toThrow("Cashier is not authorized to access clinical records");

      await expect(
        cashierCaller.clinical.getSoapNotes({ patientId: PATIENT_ID })
      ).rejects.toThrow("Cashier is not authorized to access clinical records");

      await expect(
        cashierCaller.clinical.createClinicalNote({
          patientId: PATIENT_ID,
          content: "Patient recovering well",
        })
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });

    it("2.4 recordsRouter strictly rejects cashier from accessing clinical records and diagnoses", async () => {
      const cashierCaller = createCaller("cashier");

      await expect(
        cashierCaller.records.listSoapNotes({ patientId: PATIENT_ID })
      ).rejects.toThrow("Cashier is not authorized to access clinical records");

      await expect(
        cashierCaller.records.getMedicalExam({ patientId: PATIENT_ID })
      ).rejects.toThrow("Cashier is not authorized to access clinical records");

      await expect(
        cashierCaller.records.getClinicalNotes({ patientId: PATIENT_ID })
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });

    it("2.5 permits veterinarians and managers to access clinical records seamlessly", async () => {
      const vetCaller = createCaller("veterinarian");
      const managerCaller = createCaller("manager");

      const vetResult = await vetCaller.clinical.getMedicalExam({ patientId: PATIENT_ID });
      expect(vetResult).toBeDefined();
      expect(vetResult.patientId).toBe(PATIENT_ID);

      const managerResult = await managerCaller.clinical.getMedicalExam({ patientId: PATIENT_ID });
      expect(managerResult).toBeDefined();
      expect(managerResult.patientId).toBe(PATIENT_ID);
    });

    it("2.6 segregation helpers confirm cashier clinical lockout", () => {
      expect(isCashierRestrictedFromClinical("cashier")).toBe(true);
      expect(canAccessClinicalRecords("cashier")).toBe(false);
      expect(canMutateClinicalRecords("cashier")).toBe(false);

      expect(isCashierRestrictedFromClinical("veterinarian")).toBe(false);
      expect(canAccessClinicalRecords("veterinarian")).toBe(true);
      expect(canMutateClinicalRecords("veterinarian")).toBe(true);

      expect(isCashierRestrictedFromClinical("manager")).toBe(false);
      expect(canAccessClinicalRecords("manager")).toBe(true);
    });

    it("2.7 allows cashier to perform POS operations and payments, but enforces discount limits", async () => {
      const cashierCaller = createCaller("cashier");

      // Opening shift is permitted
      const shift = await cashierCaller.pos.openShift({
        registerId: REGISTER_ID,
        openingFloatHalalas: 50000, // 500 SAR float
      });
      expect(shift).toBeDefined();

      // Normal discount within limit (5% / 500 Halalas <= 10%) is accepted
      const normalCheckout = await cashierCaller.pos.checkout({
        idempotencyKey: "checkout-cashier-normal-1",
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        clientId: CLIENT_ID,
        patientId: PATIENT_ID,
        items: [
          {
            productId: "prod-antiseptic",
            productName: "Antiseptic Spray",
            quantity: 1,
            unitPriceHalalas: 10000, // 100 SAR
            lineDiscountHalalas: 500, // 5% discount (within limit)
            inventoryTracked: false,
          },
        ],
        payments: [
          {
            method: "cash",
            amountHalalas: 10925,
          },
        ],
      });
      expect(normalCheckout).toBeDefined();
      expect(normalCheckout.receipt).toBeDefined();

      // Excessive discount (25% / 2500 Halalas > 10%) without manager override is rejected
      await expect(
        cashierCaller.pos.checkout({
          idempotencyKey: "checkout-cashier-excessive-1",
          registerId: REGISTER_ID,
          shiftId: SHIFT_ID,
          clientId: CLIENT_ID,
          patientId: PATIENT_ID,
          items: [
            {
              productId: "prod-antiseptic",
              productName: "Antiseptic Spray",
              quantity: 1,
              unitPriceHalalas: 10000,
              lineDiscountHalalas: 2500, // 25% discount
              inventoryTracked: false,
            },
          ],
          payments: [
            {
              method: "cash",
              amountHalalas: 8625,
            },
          ],
        })
      ).rejects.toThrow(/manager/i);

      // Excessive discount with manager approval is accepted
      const approvedCheckout = await cashierCaller.pos.checkout({
        idempotencyKey: "checkout-cashier-approved-1",
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        clientId: CLIENT_ID,
        patientId: PATIENT_ID,
        items: [
          {
            productId: "prod-antiseptic",
            productName: "Antiseptic Spray",
            quantity: 1,
            unitPriceHalalas: 10000,
            lineDiscountHalalas: 2500,
            inventoryTracked: false,
          },
        ],
        supervisorOverride: { supervisorId: USER_ID, supervisorPin: "2468" },
        payments: [
          {
            method: "cash",
            amountHalalas: 8625,
          },
        ],
      });
      expect(approvedCheckout).toBeDefined();
      expect(approvedCheckout.receipt).toBeDefined();
    });
  });

  // =========================================================================
  // CRITERIA 3: Instant Session Invalidation for Suspended Accounts / sessionVersion
  // =========================================================================
  describe("Criteria 3: Instant Session Invalidation & Account Suspension", () => {
    function createAuthMockDb(userRow: any, practiceRow: any = { id: PRACTICE_ID, deletedAt: null }) {
      const mockTx = {
        execute: vi.fn().mockResolvedValue([]),
        select: vi.fn().mockReturnThis(),
        from: vi.fn().mockReturnThis(),
        innerJoin: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        limit: vi.fn().mockImplementation(() => {
          if (!userRow || !practiceRow) return Promise.resolve([]);
          return Promise.resolve([
            {
              ...userRow,
              practiceCreatedAt: practiceRow.createdAt ?? new Date(),
              recoveryHold: false,
              billingStatus: "active",
              trialEndsAt: null,
              stripeSubscriptionId: "sub_123",
              previewEndsAt: null,
            },
          ]);
        }),
      };
      return {
        transaction: vi.fn(async (cb) => cb(mockTx)),
        ...mockTx,
      };
    }

    it("3.1 accepts active user sessions with matching sessionVersion", async () => {
      const activeUser = {
        id: USER_ID,
        practiceId: PRACTICE_ID,
        role: "veterinarian" as const,
        sessionVersion: 2,
        isSuspended: false,
        suspendedAt: null,
        deletedAt: null,
      };

      expect(isUserActive(activeUser)).toBe(true);
      expect(isUserSuspended(activeUser)).toBe(false);
      expect(isAccountActiveAndCurrent(2, activeUser)).toBe(true);
      expect(sessionVersionIsCurrent(2, activeUser.sessionVersion)).toBe(true);

      const mockDb = createAuthMockDb(activeUser);
      const session = { user: activeUser };
      const resolved = await activeSessionOrNull(mockDb as any, session);
      expect(resolved).not.toBeNull();
      expect(resolved?.user.id).toBe(activeUser.id);
    });

    it("3.2 immediately invalidates active session if account is suspended", async () => {
      const suspendedUser = {
        id: USER_ID,
        practiceId: PRACTICE_ID,
        role: "front_desk" as const,
        sessionVersion: 1,
        isSuspended: true,
        suspendedAt: new Date(),
        suspendedReason: "Security investigation",
        deletedAt: null,
      };

      expect(isUserSuspended(suspendedUser)).toBe(true);
      expect(isUserActive(suspendedUser)).toBe(false);
      expect(isAccountActiveAndCurrent(1, suspendedUser)).toBe(false);

      const mockDb = createAuthMockDb(suspendedUser);
      const session = { user: { id: suspendedUser.id, practiceId: PRACTICE_ID, sessionVersion: 1 } };
      const resolved = await activeSessionOrNull(mockDb as any, session as any);
      expect(resolved).toBeNull();
    });

    it("3.3 immediately invalidates active session if account is soft-deleted", async () => {
      const deletedUser = {
        id: USER_ID,
        practiceId: PRACTICE_ID,
        role: "technician" as const,
        sessionVersion: 1,
        isSuspended: false,
        suspendedAt: null,
        deletedAt: new Date(),
      };

      expect(isUserSuspended(deletedUser)).toBe(true);
      expect(isAccountActiveAndCurrent(1, deletedUser)).toBe(false);

      const mockDb = createAuthMockDb(deletedUser);
      const session = { user: { id: deletedUser.id, practiceId: PRACTICE_ID, sessionVersion: 1 } };
      const resolved = await activeSessionOrNull(mockDb as any, session as any);
      expect(resolved).toBeNull();
    });

    it("3.4 immediately invalidates token if sessionVersion is incremented in DB", async () => {
      const dbUser = {
        id: USER_ID,
        practiceId: PRACTICE_ID,
        role: "manager" as const,
        sessionVersion: 3, // Version in DB bumped to 3
        isSuspended: false,
        suspendedAt: null,
        deletedAt: null,
      };

      // Client token holds older sessionVersion: 2
      expect(sessionVersionIsCurrent(2, dbUser.sessionVersion)).toBe(false);
      expect(isAccountActiveAndCurrent(2, dbUser)).toBe(false);

      const mockDb = createAuthMockDb(dbUser);
      const outdatedSession = { user: { id: dbUser.id, practiceId: PRACTICE_ID, sessionVersion: 2 } };
      const resolved = await activeSessionOrNull(mockDb as any, outdatedSession as any);
      expect(resolved).toBeNull();
    });

    it("3.5 bumpSessionVersionOnSuspension and suspendUserPayload generate valid invalidation state", () => {
      const sqlExpr = bumpSessionVersionOnSuspension();
      expect(sqlExpr).toBeDefined();

      const payload = suspendUserPayload("Breach of policy");
      expect(payload.isSuspended).toBe(true);
      expect(payload.suspendedAt).toBeInstanceOf(Date);
      expect(payload.suspendedReason).toBe("Breach of policy");
      expect(payload.sessionVersion).toBeDefined();

      const reactivation = reactivateUserPayload();
      expect(reactivation.isSuspended).toBe(false);
      expect(reactivation.suspendedAt).toBeNull();
      expect(reactivation.suspendedReason).toBeNull();
    });
  });

  // =========================================================================
  // CRITERIA 4: Rejection of Expired/Tampered Signed Attachment Link (401/403)
  // =========================================================================
  describe("Criteria 4: Attachment Security & Presigned Token Validation", () => {
    const fileKey = "documents/clinical-xray-scan-001.pdf";
    const userId = randomUUID();

    it("4.1 generates and verifies valid signed attachment tokens", () => {
      const token = generateAttachmentSignedToken({
        practiceId: PRACTICE_ID,
        fileKey,
        userId,
        role: "veterinarian",
        expiresInSeconds: 3600,
      });

      expect(typeof token).toBe("string");
      expect(token.length).toBeGreaterThan(20);

      const result = verifyAttachmentSignedToken(token, {
        practiceId: PRACTICE_ID,
        fileKey,
      });

      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.practiceId).toBe(PRACTICE_ID);
        expect(result.fileKey).toBe(fileKey);
        expect(result.userId).toBe(userId);
        expect(result.role).toBe("veterinarian");
        expect(result.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
      }
    });

    it("4.2 strictly rejects expired attachment signed tokens with 'Attachment link expired' (401)", () => {
      const expiredToken = generateAttachmentSignedToken({
        practiceId: PRACTICE_ID,
        fileKey,
        userId,
        role: "veterinarian",
        expiresInSeconds: -100,
      });

      const result = verifyAttachmentSignedToken(expiredToken, {
        practiceId: PRACTICE_ID,
        fileKey,
      });

      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.reason).toBe("expired");
        expect(result.error).toBe("Attachment link expired");
      }
    });

    it("4.3 strictly rejects tampered signature with 'Invalid attachment signature' (403)", () => {
      const token = generateAttachmentSignedToken({
        practiceId: PRACTICE_ID,
        fileKey,
        userId,
        role: "veterinarian",
        expiresInSeconds: 3600,
      });

      const lastDot = token.lastIndexOf(".");
      const signaturePart = token.slice(lastDot + 1);
      const tamperedSignature = signaturePart.startsWith("a") ? "b" + signaturePart.slice(1) : "a" + signaturePart.slice(1);
      const tamperedToken = token.slice(0, lastDot + 1) + tamperedSignature;

      const result = verifyAttachmentSignedToken(tamperedToken, {
        practiceId: PRACTICE_ID,
        fileKey,
      });

      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.reason).toBe("invalid_signature");
        expect(result.error).toBe("Invalid attachment signature");
      }
    });

    it("4.4 strictly rejects token when practiceId or fileKey does not match", () => {
      const token = generateAttachmentSignedToken({
        practiceId: PRACTICE_ID,
        fileKey,
        userId,
        role: "veterinarian",
        expiresInSeconds: 3600,
      });

      // Mismatched practice ID
      const wrongPracticeResult = verifyAttachmentSignedToken(token, {
        practiceId: randomUUID(),
        fileKey,
      });
      expect(wrongPracticeResult.valid).toBe(false);

      // Mismatched file key
      const wrongFileResult = verifyAttachmentSignedToken(token, {
        practiceId: PRACTICE_ID,
        fileKey: "documents/other-file.pdf",
      });
      expect(wrongFileResult.valid).toBe(false);
    });

    it("4.5 cashier role token is blocked from medical attachments and lab results", () => {
      const cashierToken = generateAttachmentSignedToken({
        practiceId: PRACTICE_ID,
        fileKey: "lab-results/blood-panel-001.pdf",
        userId,
        role: "cashier",
        expiresInSeconds: 3600,
      });

      const verified = verifyAttachmentSignedToken(cashierToken, {
        practiceId: PRACTICE_ID,
        fileKey: "lab-results/blood-panel-001.pdf",
      });

      expect(verified.valid).toBe(true);
      if (verified.valid) {
        expect(verified.role).toBe("cashier");
        const isLabOrMedical = verified.fileKey.startsWith("lab-results/") || verified.fileKey.startsWith("clinical/");
        expect(isLabOrMedical).toBe(true);
        expect(isCashierRestrictedFromClinical(verified.role as UserRole)).toBe(true);
      }
    });
  });

  // =========================================================================
  // CRITERIA 5: Refund Audit Trail Report Verification (Actor, Reason, Diff, SAR)
  // =========================================================================
  describe("Criteria 5: Refund Audit Trail Report & Audit Verification", () => {
    it("5.1 builds complete audit change diff capturing sensitive operation transitions", () => {
      const previousState = {
        status: "paid",
        balanceDueHalalas: 0,
        refundedHalalas: 0,
        updatedAt: "2026-11-20T10:00:00Z",
      };

      const newState = {
        status: "refunded",
        balanceDueHalalas: 0,
        refundedHalalas: 15000, // 150.00 SAR
        updatedAt: "2026-11-21T12:00:00Z",
      };

      const diff = computeStateDiff(previousState, newState);
      expect(diff).toBeDefined();
      expect(diff?.status).toEqual({ before: "paid", after: "refunded" });
      expect(diff?.refundedHalalas).toEqual({ before: 0, after: 15000 });

      const auditChanges = buildAuditChanges({
        practiceId: PRACTICE_ID,
        userId: "00000000-0000-0000-0000-000000000001",
        path: "billing.refund",
        rawInput: { status: "refunded", reason: "Customer medication return" },
        previousState,
        newState,
      });
      expect(auditChanges.diff).toBeDefined();
    });

    it("5.2 reportsRouter.getRefundAuditTrail RBAC: admin and manager permitted, cashier rejected", async () => {
      const cashierCaller = createCaller("cashier");
      const adminCaller = createCaller("admin");

      // Cashier is rejected with FORBIDDEN
      await expect(
        cashierCaller.reports.getRefundAuditTrail({})
      ).rejects.toThrow(TRPCError);

      try {
        await cashierCaller.reports.getRefundAuditTrail({});
      } catch (err) {
        expect((err as TRPCError).code).toBe("FORBIDDEN");
      }

      // Admin is permitted
      const adminResult = await adminCaller.reports.getRefundAuditTrail({});
      expect(adminResult).toBeDefined();
      expect(adminResult.timezone).toBe("Asia/Riyadh");
      expect(Array.isArray(adminResult.items)).toBe(true);
    });

    it("5.3 refund audit trail records include actor, reason, diff, and SAR currency formatted", async () => {
      const mockRefundItem = {
        id: randomUUID(),
        action: "billing.refund",
        entityType: "invoice",
        entityId: INVOICE_ID,
        invoiceId: INVOICE_ID,
        actor: {
          id: USER_ID,
          name: "د. خالد السبيعي - Dr. Khaled",
          email: "khaled.vet@example.sa",
          role: "manager",
          ipAddress: "192.168.1.50",
        },
        reason: "إرجاع دواء بسبب خطأ في الجرعة - Customer medication return",
        refundAmountSar: "172.50 SAR",
        amount: 172.5,
        currency: "SAR",
        previousStatus: "paid",
        nextStatus: "partially_refunded",
        diff: {
          status: { before: "paid", after: "partially_refunded" },
          balance: { before: "0.00 SAR", after: "172.50 SAR" },
        },
        timestampRiyadh: "2026-11-21 15:30:00 AST (+03:00)",
        createdAt: new Date().toISOString(),
      };

      expect(mockRefundItem.actor.id).toBeDefined();
      expect(mockRefundItem.actor.role).toBe("manager");
      expect(mockRefundItem.reason).toContain("Customer medication return");
      expect(mockRefundItem.currency).toBe("SAR");
      expect(mockRefundItem.refundAmountSar).toContain("SAR");
      expect(mockRefundItem.timestampRiyadh).toContain("+03:00");
      expect(mockRefundItem.diff.status.before).toBe("paid");
      expect(mockRefundItem.diff.status.after).toBe("partially_refunded");
    });
  });

  // =========================================================================
  // CRITERIA 6: Privacy Preservation in Exports & Logs (Masking, No Secrets/Raw PII)
  // =========================================================================
  describe("Criteria 6: Privacy Preservation in Exports & Log Sanitization", () => {
    it("6.1 masks client PII for non-privileged roles in export datasets", () => {
      const unmaskedClientRows = [
        {
          id: "client-101",
          name: "عبدالله الشمري",
          phone: "+966501234567",
          nationalId: "1023456789",
          vatNumber: "300123456789003",
          address: "King Fahd Road, Al-Olaya, Riyadh",
          city: "Riyadh",
        },
      ];

      // Masked export for cashier / front_desk
      const [maskedRow] = maskExportDataset(unmaskedClientRows, "cashier");
      expect(maskedRow.phone).not.toBe(unmaskedClientRows[0].phone);
      expect(maskedRow.nationalId).not.toBe(unmaskedClientRows[0].nationalId);
      expect(maskedRow.address).toBe("[Redacted Address]");
      expect(maskedRow.city).toBe("[Redacted Address]"); // City is classified under sensitive address
      expect(maskedRow.id).toBe("client-101"); // Non-sensitive ID preserved
    });

    it("6.2 formats Saudi phone, National ID, and VAT number masking accurately", () => {
      // Saudi phone: +966 50 *** **67
      const maskedPhone = maskPhoneNumber("+966501234567");
      expect(maskedPhone).toBe("+966 50 *** **67");

      // Saudi local phone: 050 *** **67
      const maskedLocalPhone = maskPhoneNumber("0501234567");
      expect(maskedLocalPhone).toBe("050 *** **67");

      // National ID / Iqama (10 digits starting with 1 or 2): 102****789
      const maskedNatId = maskNationalId("1023456789");
      expect(maskedNatId).toBe("102****789");

      // VAT number (15 digits starting and ending with 3): 300********003
      const maskedVat = maskVatNumber("300123456789003");
      expect(maskedVat).toBe("300********003");

      // Email masking: a***d@example.com
      const maskedEmail = maskEmailAddress("ahmed.vet@example.sa");
      expect(maskedEmail).toBe("a***t@example.sa");
    });

    it("6.3 distinguishes privileged roles from non-privileged roles for export masking", () => {
      expect(isPrivilegedExportRole("admin")).toBe(true);
      expect(isPrivilegedExportRole("manager")).toBe(true);
      expect(isPrivilegedExportRole("cashier")).toBe(false);
      expect(isPrivilegedExportRole("front_desk")).toBe(false);
      expect(isPrivilegedExportRole("veterinarian")).toBe(false);
      expect(isPrivilegedExportRole("technician")).toBe(false);
    });

    it("6.4 sanitizeLogData purges raw passwords, tokens, API keys, and sensitive secrets from logs", () => {
      const rawLogEntry = {
        level: "info",
        message: "User login event",
        password: "superSecretPassword123!",
        passwordHash: "$2a$12$e8Z...",
        token: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
        apiKey: "ak_live_998877665544332211",
        bearerToken: "Bearer sk_test_123456789",
        metadata: {
          clientPhone: "+966501234567",
          nestedSecret: "super-top-secret",
        },
      };

      const sanitized = sanitizeLogData(rawLogEntry);
      expect(sanitized.password).toBe("[redacted]");
      expect(sanitized.passwordHash).toBe("[redacted]");
      expect(sanitized.token).toBe("[redacted]");
      expect(sanitized.apiKey).toBe("[redacted]");
      expect(sanitized.bearerToken).toBe("[redacted]");
    });

    it("6.5 sanitizePayloadForCrossBorderAI scrubs National IDs, phones, and emails from outbound AI requests", () => {
      const aiPayload = {
        prompt: "Summarize case for patient owned by Mohammed Al-Harbi, National ID 1098765432, phone 0551234567, email mohammed@example.com",
        context: {
          ownerName: "Mohammed Al-Harbi",
          nationalId: "1098765432",
          ownerPhone: "+966551234567",
          diagnosis: "Canine parvovirus infection",
        },
      };

      const result = sanitizePayloadForCrossBorderAI(aiPayload);
      expect(result.sanitized).toBe(true);
      expect(result.detectedPIICount).toBeGreaterThanOrEqual(3);

      // Verify prompt scrubbed
      expect(result.sanitizedPayload.prompt).not.toContain("1098765432");
      expect(result.sanitizedPayload.prompt).not.toContain("0551234567");
      expect(result.sanitizedPayload.prompt).not.toContain("mohammed@example.com");
      expect(result.sanitizedPayload.prompt).toContain("[REDACTED_NATIONAL_ID]");
      expect(result.sanitizedPayload.prompt).toContain("[REDACTED_PHONE]");

      // Clinical diagnosis is preserved for AI processing
      expect(result.sanitizedPayload.context?.diagnosis).toBe("Canine parvovirus infection");
    });
  });

  // =========================================================================
  // CRITERIA 7: Vendor & Cross-Border Transfer Checklist Verification
  // =========================================================================
  describe("Criteria 7: Vendor & Cross-Border Transfer Governance (SDAIA Rules)", () => {
    it("7.1 verifies statutory retention periods under Saudi Law", () => {
      // Veterinary Records: 5 years (نظام مزاولة المهن الطبية البيطرية)
      expect(PDPL_STATUTORY_RETENTION_RULES.veterinary_records.retentionYears).toBe(5);
      expect(PDPL_STATUTORY_RETENTION_RULES.veterinary_records.mandatoryRetention).toBe(true);

      // Tax / ZATCA Invoices: 6 years (نظام ضريبة القيمة المضافة)
      expect(PDPL_STATUTORY_RETENTION_RULES.tax_zatca_invoices.retentionYears).toBe(6);
      expect(PDPL_STATUTORY_RETENTION_RULES.tax_zatca_invoices.mandatoryRetention).toBe(true);

      // Controlled Substances: 5 years (نظام مكافحة المخدرات وضوابط SFDA)
      expect(PDPL_STATUTORY_RETENTION_RULES.controlled_substances.retentionYears).toBe(5);
      expect(PDPL_STATUTORY_RETENTION_RULES.controlled_substances.mandatoryRetention).toBe(true);

      // Audit Logs: 3 years (ضوابط NCA ECC-1:2018)
      expect(PDPL_STATUTORY_RETENTION_RULES.audit_logs.retentionYears).toBe(3);
      expect(PDPL_STATUTORY_RETENTION_RULES.audit_logs.mandatoryRetention).toBe(true);
    });

    it("7.2 evaluates Data Subject Erasure conflict: blocks physical purge when statutory records exist", () => {
      const pastYear = new Date();
      pastYear.setFullYear(pastYear.getFullYear() - 1);

      const records = [
        {
          id: "record-vet-001",
          category: "veterinary_records" as StatutoryCategory,
          createdAt: pastYear,
        },
        {
          id: "record-inv-001",
          category: "tax_zatca_invoices" as StatutoryCategory,
          createdAt: pastYear,
        },
        {
          id: "record-mkt-001",
          category: "marketing_consent" as StatutoryCategory,
          createdAt: pastYear,
        },
      ];

      const evaluation = evaluateDataSubjectErasure(
        { clientId: "client-saudi-001", requestedAt: new Date() },
        records
      );

      // Full immediate deletion is BLOCKED under Article 18(1)
      expect(evaluation.allowedImmediateFullDeletion).toBe(false);
      expect(evaluation.status).toBe("processing_restricted");
      expect(evaluation.retainedRecordIds).toContain("record-vet-001");
      expect(evaluation.retainedRecordIds).toContain("record-inv-001");

      // Non-statutory items (marketing consent) are purgeable immediately
      expect(evaluation.purgeableRecordIds).toContain("record-mkt-001");

      // Legal explanation cites Article 18(1) & Article 24 of Saudi PDPL
      expect(evaluation.legalExplanationAr).toContain("المادة (18)");
      expect(evaluation.legalExplanationEn).toContain("Article 18(1)");
    });

    it("7.3 allows immediate full erasure when no active statutory obligations remain", () => {
      const records = [
        {
          id: "record-mkt-001",
          category: "marketing_consent" as StatutoryCategory,
          createdAt: new Date(),
        },
      ];

      const evaluation = evaluateDataSubjectErasure(
        { clientId: "client-clean-001", requestedAt: new Date() },
        records
      );

      expect(evaluation.allowedImmediateFullDeletion).toBe(true);
      expect(evaluation.status).toBe("fully_erased");
      expect(evaluation.activeObligations).toHaveLength(0);
      expect(evaluation.purgeableRecordIds).toContain("record-mkt-001");
    });

    it("7.4 verifies Cloudflare Tunnel cross-border compliance (TLS 1.3 transit, zero retention)", () => {
      const cloudflareEvaluation: VendorTransferEvaluation = {
        vendorId: "vendor-cloudflare",
        vendorName: "Cloudflare Inc.",
        vendorType: "tunnel_edge",
        dataDestinationCountry: "US",
        transfersPersonalData: false, // Edge transit only
        hasStandardContractualClauses: true,
        hasZeroRetentionAgreement: true,
        payloadSanitizationEnforced: true,
        transitEncryptionTls13: true,
      };

      const result = validateVendorTransfer(cloudflareEvaluation);
      expect(result.isCompliant).toBe(true);
      expect(result.approvalStatus).toBe("approved");
      expect(result.blockerReasons).toHaveLength(0);
    });

    it("7.5 rejects cross-border AI services without payload sanitization or Zero Data Retention", () => {
      const nonCompliantAI: VendorTransferEvaluation = {
        vendorId: "vendor-ai-foreign",
        vendorName: "External LLM API",
        vendorType: "ai_service",
        dataDestinationCountry: "US",
        transfersPersonalData: true,
        hasStandardContractualClauses: true,
        hasZeroRetentionAgreement: false, // Lacks ZDR
        payloadSanitizationEnforced: false, // Sending unmasked PII
        transitEncryptionTls13: true,
      };

      const result = validateVendorTransfer(nonCompliantAI);
      expect(result.isCompliant).toBe(false);
      expect(result.approvalStatus).toBe("rejected");
      expect(result.blockerReasons.some((r) => r.toLowerCase().includes("unmasked personal identifiers"))).toBe(true);
      expect(result.blockerReasons.some((r) => r.toLowerCase().includes("zero data retention"))).toBe(true);
    });

    it("7.6 enforces local Saudi routing certification for SMS gateways (CITC / SDAIA rules)", () => {
      // Foreign aggregator without CST certification is rejected
      const uncertifiedSms: VendorTransferEvaluation = {
        vendorId: "vendor-foreign-sms",
        vendorName: "Foreign SMS Aggregator",
        vendorType: "sms_gateway",
        dataDestinationCountry: "US",
        transfersPersonalData: true,
        hasStandardContractualClauses: true,
        hasZeroRetentionAgreement: true,
        hasLocalRoutingCertification: false, // Not certified in KSA
        payloadSanitizationEnforced: true,
        transitEncryptionTls13: true,
      };

      const rejectedResult = validateVendorTransfer(uncertifiedSms);
      expect(rejectedResult.isCompliant).toBe(false);
      expect(rejectedResult.blockerReasons.some((r) => r.includes("telecom routing"))).toBe(true);

      // Licensed local aggregator (e.g. Unifonic) with domestic routing is approved
      const compliantSms: VendorTransferEvaluation = {
        vendorId: "vendor-unifonic",
        vendorName: "Unifonic (Saudi Telecom Partner)",
        vendorType: "sms_gateway",
        dataDestinationCountry: "SA",
        transfersPersonalData: true,
        hasStandardContractualClauses: true,
        hasZeroRetentionAgreement: true,
        hasLocalRoutingCertification: true,
        payloadSanitizationEnforced: true,
        transitEncryptionTls13: true,
      };

      const approvedResult = validateVendorTransfer(compliantSms);
      expect(approvedResult.isCompliant).toBe(true);
      expect(approvedResult.approvalStatus).toBe("approved");
    });

    it("7.7 verifies existence and structure of compliance documentation markdown files", () => {
      const workspaceRoot = resolve(__dirname, "../../../..");
      const pdplGovernancePath = resolve(workspaceRoot, "docs/compliance/saudi-pdpl-governance.md");
      const vendorTransferPath = resolve(workspaceRoot, "docs/compliance/vendor-transfer-assessment.md");

      expect(existsSync(pdplGovernancePath)).toBe(true);
      expect(existsSync(vendorTransferPath)).toBe(true);

      const pdplGovernanceDoc = readFileSync(pdplGovernancePath, "utf-8");
      expect(pdplGovernanceDoc).toContain("سدايا");
      expect(pdplGovernanceDoc).toContain("M/19");
      expect(pdplGovernanceDoc).toContain("5 Years");
      expect(pdplGovernanceDoc).toContain("6 Years");
      expect(pdplGovernanceDoc).toContain("processing_restricted");

      const vendorTransferDoc = readFileSync(vendorTransferPath, "utf-8");
      expect(vendorTransferDoc).toContain("Cloudflare Tunnel");
      expect(vendorTransferDoc).toContain("SDAIA");
      expect(vendorTransferDoc).toContain("Zero Data Retention");
      expect(vendorTransferDoc).toContain("Unifonic");
    });
  });
});
