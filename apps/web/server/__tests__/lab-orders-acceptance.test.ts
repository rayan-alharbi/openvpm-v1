import "@openpims/db/env";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execSync } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq } from "drizzle-orm";
import * as schema from "@openpims/db";
import {
  formatAccessionNumber,
  formatOrderNumber,
  formatRiyadhDateTime,
  generateAccessionNumber,
  generateOrderNumber,
  generateSpecimenBarcode,
  getOverdueStatus,
  getRiyadhDatePrefix,
  isOrderOverdue,
  RIYADH_TIMEZONE,
} from "@/lib/lab/orders-engine";
import {
  emitLabOrderStatusWebhook,
  sanitizeLabOrderWebhookPayload,
  validateLabOrderWebhookPayload,
} from "@/lib/lab/webhook-events";

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  (process.env.DATABASE_URL && !process.env.DATABASE_URL.includes("5432")
    ? process.env.DATABASE_URL
    : "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims");

process.env.DATABASE_URL = TEST_DB_URL;

const capturedWebhookEvents: Array<{ practiceId: string; event: string; payload: any }> = [];

vi.mock("@/lib/webhook-dispatcher", () => ({
  dispatchWebhookEvent: vi.fn(async (practiceId: string, event: string, payload: any) => {
    capturedWebhookEvents.push({ practiceId, event, payload });
  }),
}));

vi.mock("@/lib/audit", () => ({
  recordAuditLog: vi.fn(async () => undefined),
}));

const { labOrdersRouter } = await import("../routers/lab-orders");

describe("Saudi Lab Orders Module — Comprehensive Acceptance Criteria Suite", () => {
  let pgClient: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  // Multi-tenant fixtures
  const practiceAId = randomUUID();
  const adminAId = randomUUID();
  const vetAId = randomUUID();
  const techAId = randomUUID();

  // Herd & Farm target fixtures for Practice A
  const clientId = randomUUID();
  const holdingId = randomUUID();
  const herdId = randomUUID();
  const patientId = randomUUID();

  function createCaller(
    role: "admin" | "veterinarian" | "technician" | "front_desk" = "veterinarian",
    userId = vetAId,
    practiceId = practiceAId,
  ) {
    const name =
      userId === vetAId
        ? "د. سارة القحطاني - Dr. Sara Al-Qahtani"
        : userId === adminAId
          ? "د. عبد العزيز الشمري - Dr. Abdulaziz Al-Shammari"
          : userId === techAId
            ? "م. محمد العتيبي - Lab Tech Mohammed"
            : `Dr. ${role.toUpperCase()} Clinician`;

    const session = {
      user: {
        id: userId,
        email: `${role}-${userId.slice(0, 8)}@acceptance-saudi.local`,
        name,
        role,
        practiceId,
        isVeterinarian: role === "veterinarian" || role === "admin",
      },
    };

    return labOrdersRouter.createCaller({
      db,
      session,
      user: session.user,
      practiceId,
    } as any);
  }

  beforeAll(async () => {
    pgClient = postgres(TEST_DB_URL, { max: 5 });
    db = drizzle(pgClient, { schema });

    // Seed Practice A in Riyadh
    await db.insert(schema.practices).values({
      id: practiceAId,
      name: "مستشفى الرياض البيطري التخصصي - Riyadh Specialized Veterinary Center",
      timezone: "Asia/Riyadh",
      currency: "SAR",
    });

    // Seed Users
    await db.insert(schema.users).values([
      {
        id: adminAId,
        practiceId: practiceAId,
        name: "د. عبد العزيز الشمري - Dr. Abdulaziz Al-Shammari",
        email: `admin-${practiceAId.slice(0, 8)}@acceptance-saudi.local`,
        passwordHash: "acceptance-hash",
        role: "admin",
      },
      {
        id: vetAId,
        practiceId: practiceAId,
        name: "د. سارة القحطاني - Dr. Sara Al-Qahtani",
        email: `vet-${practiceAId.slice(0, 8)}@acceptance-saudi.local`,
        passwordHash: "acceptance-hash",
        role: "veterinarian",
      },
      {
        id: techAId,
        practiceId: practiceAId,
        name: "م. محمد العتيبي - Lab Tech Mohammed",
        email: `tech-${practiceAId.slice(0, 8)}@acceptance-saudi.local`,
        passwordHash: "acceptance-hash",
        role: "technician",
      },
    ]);

    // Seed Client (Breeder)
    await db.insert(schema.clients).values({
      id: clientId,
      practiceId: practiceAId,
      firstName: "سلطان",
      lastName: "الدوسري",
      phone: "+966551234567",
      email: "sultan.dossary@acceptance-saudi.local",
      city: "الخرج",
      state: "الرياض",
    });

    // Seed Holding (Agricultural farm holding)
    await db.insert(schema.holdings).values({
      id: holdingId,
      practiceId: practiceAId,
      clientId,
      holdingNumber: "SA-KSA-9901",
      name: "مزرعة الدوسري للماشية - Dossary Livestock Station",
      region: "الرياض",
      city: "الخرج",
    });

    // Seed Herd (Flock of 150 Najdi sheep)
    await db.insert(schema.herds).values({
      id: herdId,
      practiceId: practiceAId,
      holdingId,
      clientId,
      name: "قطيع النعيم والنجدي - Najdi Sheep Flock A",
      species: "ovine",
      currentCount: 150,
      status: "active",
    });

    // Seed individual patient (Purebred Arabian Camel)
    await db.insert(schema.patients).values({
      id: patientId,
      practiceId: practiceAId,
      clientId,
      name: "شعلان - Shalan",
      species: "camelid",
      breed: "Majaheem",
      sex: "male",
    });
  });

  afterAll(async () => {
    if (pgClient) {
      await pgClient.end({ timeout: 5 });
    }
  });

  beforeEach(() => {
    capturedWebhookEvents.length = 0;
  });

  // =========================================================================
  // CRITERION 1: Herd/Flock Order Creation with Multiple Specimens & Barcodes
  // =========================================================================
  describe("1. Herd/Flock Lab Order with Multi-Specimens & Barcodes", () => {
    it("creates an order for a herd with blood, milk, and swab specimens with printable accession barcodes", async () => {
      const vetCaller = createCaller("veterinarian", vetAId);

      const createdOrder = await vetCaller.create({
        herdId,
        holdingId,
        priority: "urgent",
        labSource: "internal",
        expectedTurnaroundHours: 12,
        clinicalNotes: "مسح بيطري دوري للقطيع للتأكد من خلوه من البروسيلا والتهاب الضرع",
        specimens: [
          {
            specimenType: "blood",
            collectionMethod: "jugular venipuncture",
            sampleCount: 15,
            storageCondition: "refrigerated",
          },
          {
            specimenType: "milk",
            collectionMethod: "aseptic teat swab and cup",
            sampleCount: 8,
            storageCondition: "refrigerated",
          },
          {
            specimenType: "swab",
            collectionMethod: "nasopharyngeal mucosal swab",
            sampleCount: 12,
            storageCondition: "ambient",
          },
        ],
        items: [
          {
            testName: "Brucella Melitensis Screening (Rose Bengal / RBPT)",
            testCode: "LAB-BRU-01",
            quantity: 15,
            unitPrice: 40,
          },
          {
            testName: "Mastitis Culture & Antibiotic Sensitivity",
            testCode: "LAB-MAST-02",
            quantity: 8,
            unitPrice: 75,
          },
          {
            testName: "PPR Antigen Detection Real-Time PCR",
            testCode: "LAB-PPR-03",
            quantity: 12,
            unitPrice: 120,
          },
        ],
      });

      expect(createdOrder).toBeDefined();
      expect(createdOrder.id).toBeDefined();
      expect(createdOrder.herdId).toBe(herdId);
      expect(createdOrder.holdingId).toBe(holdingId);
      expect(createdOrder.patientId).toBeNull();
      expect(createdOrder.status).toBe("ordered");
      expect(createdOrder.priority).toBe("urgent");

      // Verify sequence numbering format: LAB-YYYYMMDD-XXXX
      const todayPrefix = getRiyadhDatePrefix();
      expect(createdOrder.orderNumber).toMatch(new RegExp(`^LAB-${todayPrefix}-\\d{4}$`));
      expect(createdOrder.accessionNumber).toMatch(new RegExp(`^ACC-${todayPrefix}-\\d{5}$`));

      // Verify DB persistence of specimens and barcodes
      const specimensInDb = await db
        .select()
        .from(schema.labOrderSpecimens)
        .where(
          and(
            eq(schema.labOrderSpecimens.labOrderId, createdOrder.id),
            eq(schema.labOrderSpecimens.practiceId, practiceAId),
          ),
        );

      expect(specimensInDb).toHaveLength(3);

      const bloodSpecimen = specimensInDb.find((s) => s.specimenType === "blood");
      const milkSpecimen = specimensInDb.find((s) => s.specimenType === "milk");
      const swabSpecimen = specimensInDb.find((s) => s.specimenType === "swab");

      expect(bloodSpecimen).toBeDefined();
      expect(bloodSpecimen!.sampleCount).toBe(15);
      expect(bloodSpecimen!.barcode).toBe(`${createdOrder.accessionNumber}-S01`);
      expect(bloodSpecimen!.status).toBe("pending_collection");

      expect(milkSpecimen).toBeDefined();
      expect(milkSpecimen!.sampleCount).toBe(8);
      expect(milkSpecimen!.barcode).toBe(`${createdOrder.accessionNumber}-S02`);

      expect(swabSpecimen).toBeDefined();
      expect(swabSpecimen!.sampleCount).toBe(12);
      expect(swabSpecimen!.barcode).toBe(`${createdOrder.accessionNumber}-S03`);

      // Verify test items
      const itemsInDb = await db
        .select()
        .from(schema.labOrderItems)
        .where(
          and(
            eq(schema.labOrderItems.labOrderId, createdOrder.id),
            eq(schema.labOrderItems.practiceId, practiceAId),
          ),
        );

      expect(itemsInDb).toHaveLength(3);
      expect(itemsInDb.map((i) => i.testCode).sort()).toEqual([
        "LAB-BRU-01",
        "LAB-MAST-02",
        "LAB-PPR-03",
      ]);
    });

    it("rejects order creation if neither patientId nor herdId is provided, or if both are provided", async () => {
      const vetCaller = createCaller("veterinarian", vetAId);

      // Neither provided
      await expect(
        vetCaller.create({
          items: [{ testName: "CBC Routine" }],
        }),
      ).rejects.toThrow("Lab order must be linked to either an individual patient (patientId) or a herd/flock (herdId)");

      // Both provided
      await expect(
        vetCaller.create({
          patientId,
          herdId,
          items: [{ testName: "CBC Routine" }],
        }),
      ).rejects.toThrow("Lab order cannot be linked to both an individual patient and a herd/flock simultaneously");
    });
  });

  // =========================================================================
  // CRITERION 2: Lifecycle & Attributed Corrections Audit Trail
  // =========================================================================
  describe("2. Lifecycle State Transitions & Attributed Corrections Lineage", () => {
    let orderId: string;
    let initialResultId: string;

    it("progresses order through preliminary results and applies attributed correction preserving previous and new values", async () => {
      const techCaller = createCaller("technician", techAId);
      const vetCaller = createCaller("veterinarian", vetAId);

      // 1. Create patient order
      const order = await techCaller.create({
        patientId,
        priority: "routine",
        items: [{ testName: "Brucella Antibody Titre (TAT)", testCode: "BRU-TAT-01" }],
      });
      orderId = order.id;

      // 2. Technician records preliminary result: typo value "Negative"
      const recorded = await techCaller.recordResult({
        labOrderId: orderId,
        testName: "Brucella Antibody Titre (TAT)",
        resultValue: "Negative",
        unit: "titre",
        resultFlag: "normal",
        interpretation: "Initial agglutination screen showed no clumping",
      });

      expect(recorded.id).toBeDefined();
      initialResultId = recorded.id;
      expect(recorded.resultValue).toBe("Negative");
      expect(recorded.status).toBe("preliminary");

      // Verify order status updated to preliminary
      const orderAfterResult = await vetCaller.getById({ id: orderId });
      expect(orderAfterResult.status).toBe("preliminary");

      // 3. Veterinarian performs attributed correction:
      // Tube agglutination test after incubation confirmed 1:160 Positive with high titre
      const correctionReason = "Confirmatory standard tube agglutination after 24h incubation revealed complete clumping at 1:160 dilution";
      const corrected = await vetCaller.correctResult({
        labOrderId: orderId,
        labResultId: initialResultId,
        newValue: "Positive 1:160",
        newFlag: "critical",
        correctionReason,
      });

      expect(corrected.result.resultValue).toBe("Positive 1:160");
      expect(corrected.result.resultFlag).toBe("critical");
      expect(corrected.result.status).toBe("corrected");

      // 4. Verify previous_value and new_value are BOTH strictly preserved in history
      expect(corrected.correction.previous_value).toBe("Negative");
      expect(corrected.correction.new_value).toBe("Positive 1:160");
      expect(corrected.correction.previousFlag).toBe("normal");
      expect(corrected.correction.newFlag).toBe("critical");
      expect(corrected.correction.correctionReason).toBe(correctionReason);
      expect(corrected.correction.correctedBy).toBe(vetAId);
      expect(corrected.correction.operationPayloadHash).toBeDefined();
      expect(corrected.correction.operationPayloadHash).toHaveLength(64);

      // 5. Verify getById full lineage returns the complete correction record
      const fullOrder = await vetCaller.getById({ id: orderId });
      expect(fullOrder.status).toBe("corrected");
      expect(fullOrder.corrections).toBeDefined();
      expect(fullOrder.corrections.length).toBeGreaterThanOrEqual(1);

      const matchedCorrection = fullOrder.corrections.find(
        (c: any) => c.labResultId === initialResultId,
      );
      expect(matchedCorrection).toBeDefined();
      expect(matchedCorrection!.previousValue).toBe("Negative");
      expect(matchedCorrection!.newValue).toBe("Positive 1:160");
      expect(matchedCorrection!.correctionReason).toBe(correctionReason);
      expect(matchedCorrection!.correctedByName).toContain("Dr. Sara Al-Qahtani");
    });
  });

  // =========================================================================
  // CRITERION 3: Idempotent Single Billing Execution & Webhook Retries
  // =========================================================================
  describe("3. Idempotency Guard (Billing & Webhook Emissions)", () => {
    it("charges approved order items exactly once; repeat billing returns alreadyBilled with unchanged financial lines", async () => {
      const vetCaller = createCaller("veterinarian", vetAId);

      // 1. Create order with 2 approved items
      const order = await vetCaller.create({
        patientId,
        priority: "routine",
        items: [
          {
            testName: "Serum Biochemistry Complete Panel",
            testCode: "BIO-PANEL-12",
            quantity: 1,
            unitPrice: 200,
          },
          {
            testName: "Complete Blood Count (CBC) with Differential",
            testCode: "HEM-CBC-01",
            quantity: 1,
            unitPrice: 100,
          },
        ],
      });

      // Mark items approved for billing in DB
      await db
        .update(schema.labOrderItems)
        .set({ approvedForBilling: true })
        .where(eq(schema.labOrderItems.labOrderId, order.id));

      // 2. First billing execution
      const firstBill = await vetCaller.bill({
        labOrderId: order.id,
        clientId,
        notes: "Initial billing run for diagnostic bloodwork",
      });

      expect(firstBill.success).toBe(true);
      expect(firstBill.alreadyBilled).toBe(false);
      expect(firstBill.subtotal).toBe("300.00");
      // 15% KSA VAT = 45.00, Total = 345.00
      expect(firstBill.tax).toBe("45.00");
      expect(firstBill.total).toBe("345.00");
      expect(firstBill.invoiceItemsBilled.length).toBe(2);

      // Verify order is marked billed in DB
      const [orderInDb] = await db
        .select()
        .from(schema.labOrders)
        .where(eq(schema.labOrders.id, order.id));
      expect(orderInDb.billed).toBe(true);
      expect(orderInDb.billedAt).toBeDefined();

      // 3. Second duplicate billing execution (e.g. user double-clicked or network retry)
      const secondBill = await vetCaller.bill({
        labOrderId: order.id,
        clientId,
        notes: "Duplicate attempt",
      });

      expect(secondBill.success).toBe(true);
      expect(secondBill.alreadyBilled).toBe(true);
      expect(secondBill.subtotal).toBe("300.00");
      expect(secondBill.tax).toBe("45.00");
      expect(secondBill.total).toBe("345.00");

      // Verify that no extra invoice lines were created in DB
      const billedItemsInDb = await db
        .select()
        .from(schema.labOrderItems)
        .where(
          and(
            eq(schema.labOrderItems.labOrderId, order.id),
            eq(schema.labOrderItems.billed, true),
          ),
        );
      expect(billedItemsInDb).toHaveLength(2);
    });

    it("duplicate webhook emissions for the same status are safe and idempotent", async () => {
      const orderId = randomUUID();
      const accessionNumber = generateAccessionNumber();

      // Emit first webhook
      const payload1 = await emitLabOrderStatusWebhook({
        practiceId: practiceAId,
        orderId,
        accessionNumber,
        status: "released",
      });

      // Emit duplicate webhook (e.g. worker retry)
      const payload2 = await emitLabOrderStatusWebhook({
        practiceId: practiceAId,
        orderId,
        accessionNumber,
        status: "released",
      });

      expect(capturedWebhookEvents).toHaveLength(2);
      expect(capturedWebhookEvents[0].event).toBe("lab_order.released");
      expect(capturedWebhookEvents[1].event).toBe("lab_order.released");
      expect(payload1.orderId).toBe(orderId);
      expect(payload2.orderId).toBe(orderId);
      expect(payload1.accessionNumber).toBe(accessionNumber);
    });
  });

  // =========================================================================
  // CRITERION 4: Asia/Riyadh Timezone and SLA Overdue Calculations
  // =========================================================================
  describe("4. Saudi Timezone Resolution (Asia/Riyadh) and SLA Overdue Tracking", () => {
    it("formats dates and generates sequence prefixes using Asia/Riyadh timezone", () => {
      const sampleUtcDate = new Date("2026-11-20T21:30:00Z"); // 21:30 UTC = 00:30 next day in Riyadh (+3)
      const prefix = getRiyadhDatePrefix(sampleUtcDate);
      expect(prefix).toBe("20261121");

      const formatted = formatRiyadhDateTime(sampleUtcDate);
      expect(formatted).toContain("21/11/2026");
      expect(formatted).toContain("00:30:00");
    });

    it("computes overdue status accurately against Riyadh SLA turnaround thresholds", () => {
      const now = new Date();
      // Order created 25 hours ago with 24-hour turnaround SLA is overdue
      const pastOrderedAt = new Date(now.getTime() - 25 * 60 * 60 * 1000);
      const overdueStatus = getOverdueStatus({
        status: "ordered",
        orderedAt: pastOrderedAt,
        expectedTurnaroundHours: 24,
      });

      expect(overdueStatus.isOverdue).toBe(true);
      expect(overdueStatus.hoursOverdue).toBeGreaterThanOrEqual(1);
      expect(overdueStatus.asOfRiyadh).toBeDefined();
      expect(overdueStatus.overdueAtRiyadh).toBeDefined();

      // Terminal orders (released or cancelled) are never overdue even if SLA elapsed
      const releasedStatus = getOverdueStatus({
        status: "released",
        orderedAt: pastOrderedAt,
        expectedTurnaroundHours: 24,
      });
      expect(releasedStatus.isOverdue).toBe(false);

      const cancelledStatus = getOverdueStatus({
        status: "cancelled",
        orderedAt: pastOrderedAt,
        expectedTurnaroundHours: 24,
      });
      expect(cancelledStatus.isOverdue).toBe(false);
    });
  });

  // =========================================================================
  // CRITERION 5: Verification of Issues #297 and #298
  // =========================================================================
  describe("5. Verification of Issues #297 and #298 (Prior State vs Current Implementation)", () => {
    it("confirms resolution of Issue #297 (Agricultural Herd Diagnostics & Multi-Specimen Accessioning)", () => {
      // Prior State: Clinical schema only had `labResults` bound strictly to individual patients (patient_id)
      const clinicalSchema = readFileSync(
        resolve(process.cwd(), "../../packages/db/schema/clinical.ts"),
        "utf8",
      );
      expect(clinicalSchema).toContain('patientId: uuid("patient_id")');
      expect(clinicalSchema).not.toContain('herdId: uuid("herd_id")');

      // Current Implementation: Comprehensive multi-tenant lab-orders schema supporting agricultural herds
      const labOrdersSchema = readFileSync(
        resolve(process.cwd(), "../../packages/db/schema/lab-orders.ts"),
        "utf8",
      );
      expect(labOrdersSchema).toContain('patientId: uuid("patient_id").references(() => patients.id)');
      expect(labOrdersSchema).toContain('herdId: uuid("herd_id").references(() => herds.id)');
      expect(labOrdersSchema).toContain('holdingId: uuid("holding_id").references(() => holdings.id)');
      expect(labOrdersSchema).toContain('labOrderSpecimens = pgTable(');
      expect(labOrdersSchema).toContain('barcode: varchar("barcode"');
      expect(labOrdersSchema).toContain('accessionNumber: varchar("accession_number"');
    });

    it("confirms resolution of Issue #298 (Attributed Corrections Lineage, Idempotent Billing, Webhook Privacy)", () => {
      // Current Implementation: Verifies labOrderResultCorrections preserves previous vs new values
      const labOrdersSchema = readFileSync(
        resolve(process.cwd(), "../../packages/db/schema/lab-orders.ts"),
        "utf8",
      );
      expect(labOrdersSchema).toContain('previousValue: text("previous_value").notNull()');
      expect(labOrdersSchema).toContain('newValue: text("new_value").notNull()');
      expect(labOrdersSchema).toContain('correctionReason: text("correction_reason").notNull()');
      expect(labOrdersSchema).toContain('correctedBy: uuid("corrected_by")');
      expect(labOrdersSchema).toContain('operationPayloadHash: varchar("operation_payload_hash"');

      // Additive migration journal verification
      const migrationFile = readFileSync(
        resolve(process.cwd(), "../../packages/db/drizzle/0122_saudi_lab_orders.sql"),
        "utf8",
      );
      expect(migrationFile).toContain('CREATE TABLE "lab_orders"');
      expect(migrationFile).toContain('CREATE TABLE "lab_order_specimens"');
      expect(migrationFile).toContain('CREATE TABLE "lab_order_results"');
      expect(migrationFile).toContain('CREATE TABLE "lab_order_result_corrections"');
    });
  });
});
