import { describe, expect, it, vi, beforeEach } from "vitest";
import { TRPCError } from "@trpc/server";

// Mock audit and webhook dispatcher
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

vi.mock("@/lib/audit", () => ({
  recordAuditLog: vi.fn(async () => undefined),
}));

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
  withTenant: vi.fn(async (_db: any, _practiceId: string, fn: any) =>
    fn(activeMockDb || _db),
  ),
  withSystem: vi.fn(async (_db: any, fn: any) => fn(activeMockDb || _db)),
}));

import { appRouter } from "../routers/_app";
import { clinicalRouter } from "../routers/clinical";
import { recordsRouter } from "../routers/records";
import { posRouter } from "../routers/pos";
import { saudiBillingRouter } from "../routers/saudi-billing";
import { defaultIdempotencyStore } from "@/lib/pos/idempotency";
import { defaultMadaProvider } from "@/lib/pos/mada-provider";

const PRACTICE_ID = "11111111-1111-4000-8000-111111111111";
const OTHER_PRACTICE_ID = "22222222-2222-4000-8000-222222222222";
const PATIENT_ID = "33333333-3333-4000-8000-333333333333";
const CLIENT_ID = "44444444-4444-4000-8000-444444444444";
const APPOINTMENT_ID = "55555555-5555-4000-8000-555555555555";
const USER_ID = "aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa";
const MANAGER_ID = "bbbbbbbb-bbbb-4000-8000-bbbbbbbbbbbb";
const REGISTER_ID = "cccccccc-cccc-4000-8000-cccccccccccc";
const SHIFT_ID = "dddddddd-dddd-4000-8000-dddddddddddd";
const PRODUCT_ID = "eeeeeeee-eeee-4000-8000-eeeeeeeeeeee";
const INVOICE_ID = "ffffffff-ffff-4000-8000-ffffffffffff";

function createMockDb() {
  const tables = {
    practices: [
      {
        id: PRACTICE_ID,
        name: "Riyadh Pet Hospital",
        vatNumber: "300000000000003",
        deletedAt: null,
      },
    ] as any[],
    users: [
      {
        id: USER_ID,
        practiceId: PRACTICE_ID,
        name: "Test User",
        role: "cashier",
        deletedAt: null,
      },
      {
        id: MANAGER_ID,
        practiceId: PRACTICE_ID,
        name: "Clinic Manager",
        role: "manager",
        deletedAt: null,
      },
    ] as any[],
    patients: [
      {
        id: PATIENT_ID,
        practiceId: PRACTICE_ID,
        clientId: CLIENT_ID,
        name: "Rex",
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
        subjective: "Cat presenting with lethargy",
        objective: "Heart rate 120, temperature 38.6C",
        assessment: "Mild dehydration",
        plan: "Subcutaneous fluids and monitor",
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
        content: "Patient examination completed. Vital signs stable.",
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
        name: "Main Register",
        code: "REG-01",
        isActive: true,
        deletedAt: null,
      },
    ] as any[],
    posShifts: [
      {
        id: SHIFT_ID,
        practiceId: PRACTICE_ID,
        registerId: REGISTER_ID,
        cashierId: USER_ID,
        status: "open",
        openingFloatHalalas: 50000,
        expectedCashHalalas: 50000,
        actualCashHalalas: null,
        cashDifferenceHalalas: null,
        totalSalesHalalas: 0,
        createdAt: new Date(),
        closedAt: null,
      },
    ] as any[],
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
    saudiPaymentLedger: [] as any[],
    saudiCreditNotes: [] as any[],
    saudiCreditNoteLines: [] as any[],
    products: [
      {
        id: PRODUCT_ID,
        practiceId: PRACTICE_ID,
        name: "Antiseptic Spray",
        stockQuantity: 100,
        inventoryTracked: false,
        deletedAt: null,
      },
    ] as any[],
    prescriptions: [] as any[],
    problemList: [] as any[],
    labResults: [] as any[],
  };

  const getTableName = (table: any): keyof typeof tables => {
    const name = table?.[Symbol.for("drizzle:Name")] || table?._?.name || "";
    if (name.includes("register")) return "posRegisters";
    if (name.includes("shift_summaries")) return "posShiftSummaries";
    if (name.includes("shifts")) return "posShifts";
    if (name.includes("drawer") || name.includes("logs")) return "posCashDrawerLogs";
    if (name.includes("items")) return "invoiceItems";
    // No core payments in this fixture; unmapped tables would return invoices.
    if (name === "payments" || name === "invoice_adjustments") return name as keyof typeof tables;
    if (name.includes("invoices")) return "invoices";
    if (name.includes("ledger")) return "saudiPaymentLedger";
    if (name.includes("credit_note_lines")) return "saudiCreditNoteLines";
    if (name.includes("credit_notes")) return "saudiCreditNotes";
    if (name.includes("practices")) return "practices";
    if (name.includes("clients")) return "clients";
    if (name.includes("patients")) return "patients";
    if (name.includes("soap")) return "soapNotes";
    if (name.includes("clinical_notes")) return "clinicalNotes";
    if (name.includes("users")) return "users";
    if (name.includes("products")) return "products";
    if (name.includes("prescriptions")) return "prescriptions";
    if (name.includes("problem")) return "problemList";
    if (name.includes("lab")) return "labResults";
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
        leftJoin: () => queryBuilder,
        innerJoin: () => queryBuilder,
        limit: (n: number) => {
          limitVal = n;
          return queryBuilder;
        },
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

function createCaller(role: string, db: any = activeMockDb, userId = USER_ID) {
  const session = {
    user: {
      id: userId,
      email: `${role}@clinic.example.sa`,
      name: `User ${role}`,
      role: role as any,
      practiceId: PRACTICE_ID,
    },
    expires: "2099-01-01T00:00:00.000Z",
  };

  return appRouter.createCaller({
    db,
    session,
  } as any);
}

describe("Segregation of Duties (الفصل بين المهام) & Server-side Enforcement", () => {
  beforeEach(() => {
    activeMockDb = createMockDb();
    defaultIdempotencyStore.clear?.();
    defaultMadaProvider.clear();
  });

  describe("1. Cashier role strictly forbidden from clinical records", () => {
    it("rejects cashier when requesting patient clinical notes (clinical.getClinicalNotes)", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.clinical.getClinicalNotes({
          patientId: PATIENT_ID,
        }),
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });

    it("rejects cashier when requesting medical exam (clinical.getMedicalExam)", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.clinical.getMedicalExam({
          patientId: PATIENT_ID,
        }),
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });

    it("rejects cashier when listing medical exams (clinical.listMedicalExams)", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.clinical.listMedicalExams({
          patientId: PATIENT_ID,
        }),
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });

    it("rejects cashier when requesting SOAP notes (clinical.getSoapNotes)", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.clinical.getSoapNotes({
          patientId: PATIENT_ID,
        }),
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });

    it("rejects cashier when saving medical exam (clinical.saveMedicalExam)", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.clinical.saveMedicalExam({
          patientId: PATIENT_ID,
          subjective: "Hacked notes",
        }),
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });

    it("rejects cashier when attempting to access SOAP notes in records router (records.listSoapNotes)", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.records.listSoapNotes({
          patientId: PATIENT_ID,
        }),
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });

    it("rejects cashier when attempting to search patient history in records router (records.searchPatientHistory)", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.records.searchPatientHistory({
          patientId: PATIENT_ID,
          limit: 10,
        }),
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });

    it("rejects cashier when attempting to access medical exam in records router (records.getMedicalExam)", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.records.getMedicalExam({
          patientId: PATIENT_ID,
        }),
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });

    it("rejects cashier when requesting problems/diagnoses (records.listProblems)", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.records.listProblems({
          patientId: PATIENT_ID,
        }),
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });

    it("rejects cashier when requesting lab findings (records.listLabResults)", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.records.listLabResults({
          patientId: PATIENT_ID,
        }),
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });

    it("rejects cashier when requesting prescriptions (records.listPrescriptions)", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.records.listPrescriptions({
          patientId: PATIENT_ID,
        }),
      ).rejects.toThrow("Cashier is not authorized to access clinical records");
    });
  });

  describe("2. Veterinarian, Technician, and Manager access to medical exam is permitted", () => {
    it("permits veterinarian to access medical exam", async () => {
      const vetCaller = createCaller("veterinarian");
      const result = await vetCaller.clinical.getMedicalExam({
        patientId: PATIENT_ID,
      });
      expect(result).toBeDefined();
      expect(result.patientId).toBe(PATIENT_ID);
      expect(["completed", "finalized"]).toContain(result.status);
    });

    it("permits technician to access medical exam", async () => {
      const techCaller = createCaller("technician");
      const result = await techCaller.clinical.getMedicalExam({
        patientId: PATIENT_ID,
      });
      expect(result).toBeDefined();
      expect(result.patientId).toBe(PATIENT_ID);
      expect(["completed", "finalized"]).toContain(result.status);
    });

    it("permits manager (مدير عيادة) to access medical exam", async () => {
      const managerCaller = createCaller("manager");
      const result = await managerCaller.clinical.getMedicalExam({
        patientId: PATIENT_ID,
      });
      expect(result).toBeDefined();
      expect(result.patientId).toBe(PATIENT_ID);
      expect(["completed", "finalized"]).toContain(result.status);
    });

    it("permits admin to access medical exam", async () => {
      const adminCaller = createCaller("admin");
      const result = await adminCaller.clinical.getMedicalExam({
        patientId: PATIENT_ID,
      });
      expect(result).toBeDefined();
      expect(result.patientId).toBe(PATIENT_ID);
      expect(["completed", "finalized"]).toContain(result.status);
    });

    it("permits veterinarian to access clinical notes", async () => {
      const vetCaller = createCaller("veterinarian");
      const result = await vetCaller.clinical.getClinicalNotes({
        patientId: PATIENT_ID,
      });
      expect(result).toBeDefined();
      expect(result.patientId).toBe(PATIENT_ID);
      expect(result.notes).toBeInstanceOf(Array);
    });

    it("permits manager to access clinical notes", async () => {
      const managerCaller = createCaller("manager");
      const result = await managerCaller.clinical.getClinicalNotes({
        patientId: PATIENT_ID,
      });
      expect(result).toBeDefined();
      expect(result.patientId).toBe(PATIENT_ID);
      expect(result.notes).toBeInstanceOf(Array);
    });
  });

  describe("3. Cashier POS checkout and financial operations with discount limits", () => {
    it("allows cashier to query register status and active shift", async () => {
      const cashierCaller = createCaller("cashier");
      const result = await cashierCaller.pos.getRegisterStatus({
        registerId: REGISTER_ID,
      });
      expect(result).toBeDefined();
      expect(result.register?.id).toBe(REGISTER_ID);
      expect(result.isOpen).toBe(true);
    });

    it("allows cashier to process POS checkout with normal pricing (no discount)", async () => {
      const cashierCaller = createCaller("cashier");
      const result = await cashierCaller.pos.checkout({
        idempotencyKey: "test-cashier-pos-1",
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        clientId: CLIENT_ID,
        patientId: PATIENT_ID,
        items: [
          {
            productId: PRODUCT_ID,
            productName: "Antiseptic Spray",
            quantity: 1,
            unitPriceHalalas: 5000, // 50.00 SAR
            inventoryTracked: false,
          },
        ],
        payments: [
          {
            method: "cash",
            amountHalalas: 5750, // 50 SAR + 15% VAT = 57.50 SAR
            tenderedHalalas: 6000,
          },
        ],
      });
      expect(result).toBeDefined();
      expect(result.receipt).toBeDefined();
      expect(result.status).toBe("paid");
    });

    it("allows cashier to process POS checkout with discount within cashier limit (<= 10%)", async () => {
      const cashierCaller = createCaller("cashier");
      const result = await cashierCaller.pos.checkout({
        idempotencyKey: "test-cashier-pos-2",
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        clientId: CLIENT_ID,
        patientId: PATIENT_ID,
        items: [
          {
            productId: PRODUCT_ID,
            productName: "Antiseptic Spray",
            quantity: 1,
            unitPriceHalalas: 10000, // 100.00 SAR
            lineDiscountHalalas: 500, // 5% discount (within 10% limit)
            inventoryTracked: false,
          },
        ],
        payments: [
          {
            method: "cash",
            amountHalalas: 10925,
            tenderedHalalas: 11000,
          },
        ],
      });
      expect(result).toBeDefined();
      expect(result.receipt).toBeDefined();
    });

    it("rejects cashier POS checkout with discount exceeding limit (> 10%) without manager authorization", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.pos.checkout({
          idempotencyKey: "test-cashier-pos-3",
          registerId: REGISTER_ID,
          shiftId: SHIFT_ID,
          clientId: CLIENT_ID,
          patientId: PATIENT_ID,
          items: [
            {
              productId: PRODUCT_ID,
              productName: "Antiseptic Spray",
              quantity: 1,
              unitPriceHalalas: 10000, // 100 SAR
              lineDiscountHalalas: 2500, // 25% discount (exceeds 10% limit)
              inventoryTracked: false,
            },
          ],
          payments: [
            {
              method: "cash",
              amountHalalas: 8625,
            },
          ],
        }),
      ).rejects.toThrow("Discounts exceeding cashier limit");
    });

    it("allows cashier POS checkout with high discount when manager authorization is provided", async () => {
      const cashierCaller = createCaller("cashier");
      const result = await cashierCaller.pos.checkout({
        idempotencyKey: "test-cashier-pos-4",
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        clientId: CLIENT_ID,
        patientId: PATIENT_ID,
        items: [
          {
            productId: PRODUCT_ID,
            productName: "Antiseptic Spray",
            quantity: 1,
            unitPriceHalalas: 10000,
            lineDiscountHalalas: 2500, // 25% discount
            inventoryTracked: false,
          },
        ],
        supervisorOverride: { supervisorId: MANAGER_ID, supervisorPin: "2468" },
        payments: [
          {
            method: "cash",
            amountHalalas: 8625,
          },
        ],
      });
      expect(result).toBeDefined();
      expect(result.receipt).toBeDefined();
    });

    it("allows manager to apply high discount without needing separate approval", async () => {
      const managerCaller = createCaller("manager");
      const result = await managerCaller.pos.checkout({
        idempotencyKey: "test-mgr-pos-1",
        registerId: REGISTER_ID,
        shiftId: SHIFT_ID,
        clientId: CLIENT_ID,
        patientId: PATIENT_ID,
        items: [
          {
            productId: PRODUCT_ID,
            productName: "Antiseptic Spray",
            quantity: 1,
            unitPriceHalalas: 10000,
            lineDiscountHalalas: 3000, // 30% discount
            inventoryTracked: false,
          },
        ],
        payments: [
          {
            method: "cash",
            amountHalalas: 8050,
          },
        ],
      });
      expect(result).toBeDefined();
      expect(result.receipt).toBeDefined();
    });

    it("allows cashier to record payment in saudiBilling", async () => {
      const cashierCaller = createCaller("cashier");
      const result = await cashierCaller.saudiBilling.recordPayment({
        invoiceId: INVOICE_ID,
        paymentMethod: "cash",
        amount: "50.00",
        idempotencyKey: "test-rec-pay-1",
      });
      expect(result).toBeDefined();
      expect(result.newStatus).toBe("partially_paid");
    });

    it("ignores unverified manager-approval fields instead of treating them as approval", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.saudiBilling.createDraftInvoice({
          clientId: CLIENT_ID,
          discountPercent: 20,
          // Legacy fields that used to approve on presence alone.
          managerApprovedBy: MANAGER_ID,
          managerApprovalToken: "anything",
          lines: [
            {
              description: "Veterinary Grooming Service",
              quantity: 1,
              unitPrice: "200.00",
            },
          ],
        } as never),
      ).rejects.toThrow("Discounts exceeding cashier limit");
      await expect(
        cashierCaller.saudiBilling.createDraftInvoice({
          clientId: CLIENT_ID,
          discountPercent: 20,
          supervisorOverride: { supervisorId: MANAGER_ID, supervisorPin: "1111" },
          lines: [
            {
              description: "Veterinary Grooming Service",
              quantity: 1,
              unitPrice: "200.00",
            },
          ],
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("rejects cashier draft invoice creation with excessive discount without manager approval", async () => {
      const cashierCaller = createCaller("cashier");
      await expect(
        cashierCaller.saudiBilling.createDraftInvoice({
          clientId: CLIENT_ID,
          discountPercent: 20, // 20% discount exceeds 10%
          lines: [
            {
              description: "Veterinary Grooming Service",
              quantity: 1,
              unitPrice: "200.00",
            },
          ],
        }),
      ).rejects.toThrow("Discounts exceeding cashier limit");
    });

    it("allows cashier draft invoice creation with excessive discount when manager approval is provided", async () => {
      const cashierCaller = createCaller("cashier");
      const result = await cashierCaller.saudiBilling.createDraftInvoice({
        clientId: CLIENT_ID,
        discountPercent: 20,
        supervisorOverride: { supervisorId: MANAGER_ID, supervisorPin: "2468" },
        lines: [
          {
            description: "Veterinary Grooming Service",
            quantity: 1,
            unitPrice: "200.00",
          },
        ],
      });
      expect(result).toBeDefined();
      expect(result.id).toBeDefined();
      expect(["draft", "issued"]).toContain(result.status);
    });
  });

  describe("4. Who may issue tax invoices and take payments (saudiBilling)", () => {
    const NOT_BILLING_ROLES = ["technician", "lab_tech", "inventory_clerk", "viewer"];

    it.each(NOT_BILLING_ROLES)("refuses %s recording a payment", async (role) => {
      await expect(
        createCaller(role).saudiBilling.recordPayment({
          invoiceId: INVOICE_ID,
          paymentMethod: "cash",
          amount: "10.00",
          idempotencyKey: `forbidden-${role}`,
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it.each(NOT_BILLING_ROLES)("refuses %s issuing a tax invoice", async (role) => {
      await expect(
        createCaller(role).saudiBilling.issueInvoice({ invoiceId: INVOICE_ID }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it.each(["admin", "manager", "front_desk", "cashier", "accountant", "veterinarian"])(
      "lets %s record a payment",
      async (role) => {
        const result = await createCaller(role).saudiBilling.recordPayment({
          invoiceId: INVOICE_ID,
          paymentMethod: "cash",
          amount: "10.00",
          idempotencyKey: `allowed-${role}`,
        });
        expect(result).toBeDefined();
      },
    );

    it("holds front desk staff to the same discount limit as a cashier", async () => {
      await expect(
        createCaller("front_desk").saudiBilling.createDraftInvoice({
          clientId: CLIENT_ID,
          discountPercent: 20,
          lines: [
            {
              description: "Veterinary Grooming Service",
              quantity: 1,
              unitPrice: "200.00",
            },
          ],
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("holds a veterinarian to the discount limit unless a supervisor approves", async () => {
      const vet = createCaller("veterinarian");
      const draft = {
        clientId: CLIENT_ID,
        discountPercent: 20,
        lines: [
          {
            description: "Veterinary Grooming Service",
            quantity: 1,
            unitPrice: "200.00",
          },
        ],
      };
      await expect(vet.saudiBilling.createDraftInvoice(draft)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      const approved = await vet.saudiBilling.createDraftInvoice({
        ...draft,
        supervisorOverride: { supervisorId: MANAGER_ID, supervisorPin: "2468" },
      });
      expect(approved.id).toBeDefined();
    });

    it("lets a manager apply a large discount without a separate approval", async () => {
      const result = await createCaller("manager").saudiBilling.createDraftInvoice({
        clientId: CLIENT_ID,
        discountPercent: 20,
        lines: [
          {
            description: "Veterinary Grooming Service",
            quantity: 1,
            unitPrice: "200.00",
          },
        ],
      });
      expect(result.id).toBeDefined();
    });
  });
});
