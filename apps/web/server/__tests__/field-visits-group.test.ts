import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import * as schema from "@openpims/db";
import {
  practices,
  users,
  clients,
  patients,
  locations,
  holdings,
  herds,
  services,
  products,
  inventoryLocations,
  inventoryMovements,
  appointments,
  invoices,
  invoiceItems,
  fieldVisits,
  fieldVisitItems,
  fieldVisitCorrections,
} from "@openpims/db";
import { fieldVisitsRouter } from "../routers/field-visits";

const connectionUrl =
  process.env.DATABASE_URL?.trim() ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

describe("Field Visits and Group Examination Acceptance Suite", () => {
  let pgSql: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  // Fixtures
  const practiceId = randomUUID();
  const adminUserId = randomUUID();
  const vetUserId = randomUUID();
  const techUserId = randomUUID();
  const frontDeskUserId = randomUUID();

  const clientId = randomUUID();
  const holdingId = randomUUID();
  const herdId = randomUUID();
  const legacyPatientId = randomUUID();

  const serviceId = randomUUID();
  const productId = randomUUID();
  const inventoryLocationId = randomUUID();
  const clinicLocationId = randomUUID();

  function createCaller(
    role: "admin" | "veterinarian" | "technician" | "front_desk" = "veterinarian",
  ) {
    const userId =
      role === "admin"
        ? adminUserId
        : role === "veterinarian"
          ? vetUserId
          : role === "technician"
            ? techUserId
            : frontDeskUserId;

    const session = {
      user: {
        id: userId,
        email: `${role}-${practiceId.slice(0, 8)}@example.test`,
        name: `Dr. ${role}`,
        role,
        practiceId,
        isVeterinarian: role === "veterinarian",
      },
    };

    return fieldVisitsRouter.createCaller({
      db,
      session,
      user: session.user,
      practiceId,
    } as any);
  }

  beforeAll(async () => {
    pgSql = postgres(connectionUrl, { max: 10 });
    db = drizzle(pgSql, { schema });

    // 1. Practice & Primary Location
    await db.insert(practices).values({
      id: practiceId,
      name: "Saudi Ambulatory Veterinary Care Practice",
      timezone: "Asia/Riyadh",
      currency: "SAR",
      taxRatePercent: "15.00",
    });

    await db.insert(locations).values({
      id: clinicLocationId,
      practiceId,
      name: "الفرع الرئيسي للعيادة المتنقلة",
      isPrimary: true,
    });

    // 2. Users
    await db.insert(users).values([
      {
        id: adminUserId,
        practiceId,
        email: `admin-${practiceId.slice(0, 8)}@example.test`,
        name: "Admin User",
        role: "admin",
        passwordHash: "x",
      },
      {
        id: vetUserId,
        practiceId,
        email: `vet-${practiceId.slice(0, 8)}@example.test`,
        name: "Dr. Veterinarian",
        role: "veterinarian",
        passwordHash: "x",
      },
      {
        id: techUserId,
        practiceId,
        email: `tech-${practiceId.slice(0, 8)}@example.test`,
        name: "Field Technician",
        role: "technician",
        passwordHash: "x",
      },
      {
        id: frontDeskUserId,
        practiceId,
        email: `frontdesk-${practiceId.slice(0, 8)}@example.test`,
        name: "Front Desk Staff",
        role: "front_desk",
        passwordHash: "x",
      },
    ]);

    // 3. Client & Legacy Patient
    await db.insert(clients).values({
      id: clientId,
      practiceId,
      firstName: "سلطان",
      lastName: "العتيبي",
      phone: "+966501234567",
    });

    await db.insert(patients).values({
      id: legacyPatientId,
      practiceId,
      clientId,
      name: "الفحل شاهين",
      species: "camelid",
    });

    // 4. Holding & Herd (40+ heads)
    await db.insert(holdings).values({
      id: holdingId,
      practiceId,
      clientId,
      name: "مزرعة الصياهد النموذجية",
      holdingNumber: "HW-KSA-777",
      region: "Riyadh",
      city: "Rumah",
    });

    await db.insert(herds).values({
      id: herdId,
      practiceId,
      clientId,
      holdingId,
      name: "قطيع مجاهيم الصياهد",
      species: "camelid",
      currentCount: 120,
    });

    // 5. Billing catalog & inventory location & products
    await db.insert(inventoryLocations).values({
      id: inventoryLocationId,
      practiceId,
      name: "مستودع العيادة البيطرية الميدانية",
      isDefault: true,
    });

    await db.insert(services).values({
      id: serviceId,
      practiceId,
      name: "فحص جماعي ظاهري سريري",
      code: "SRV-GRP-01",
      category: "Ambulatory",
      defaultPrice: "500.00",
      taxable: true,
    });

    await db.insert(products).values({
      id: productId,
      practiceId,
      name: "أوكسي تتراسيكلين 20% طويل المفعول",
      sku: "PRD-OTC-20",
      category: "Antibiotics",
      unitPrice: "40.00",
      taxable: true,
      stockQuantity: 100,
      inventoryTracked: true,
    });
  });

  afterAll(async () => {
    try {
      await db.delete(fieldVisitCorrections).where(eq(fieldVisitCorrections.practiceId, practiceId));
      await db.delete(fieldVisitItems).where(eq(fieldVisitItems.practiceId, practiceId));
      await db.delete(fieldVisits).where(eq(fieldVisits.practiceId, practiceId));
      await db.delete(invoiceItems).where(
        eq(
          invoiceItems.invoiceId,
          db.select({ id: invoices.id }).from(invoices).where(eq(invoices.practiceId, practiceId)) as any,
        ),
      );
      await db.delete(invoices).where(eq(invoices.practiceId, practiceId));
      await db.delete(inventoryMovements).where(eq(inventoryMovements.practiceId, practiceId));
      await db.delete(appointments).where(eq(appointments.practiceId, practiceId));
      await db.delete(products).where(eq(products.practiceId, practiceId));
      await db.delete(services).where(eq(services.practiceId, practiceId));
      await db.delete(inventoryLocations).where(eq(inventoryLocations.practiceId, practiceId));
      await db.delete(locations).where(eq(locations.practiceId, practiceId));
      await db.delete(herds).where(eq(herds.practiceId, practiceId));
      await db.delete(holdings).where(eq(holdings.practiceId, practiceId));
      await db.delete(patients).where(eq(patients.practiceId, practiceId));
      await db.delete(clients).where(eq(clients.practiceId, practiceId));
      await db.delete(users).where(eq(users.practiceId, practiceId));
      await db.delete(practices).where(eq(practices.id, practiceId));
    } catch {
      // Best-effort cleanup
    } finally {
      await pgSql.end();
    }
  });

  // =========================================================================
  // Criterion 1: Appointment -> 40 heads visit -> services & examination ->
  // inventory ledger deduction & invoice creation WITHOUT creating 40 individual patient records!
  // =========================================================================
  it("Criterion 1: appointment -> 40 heads visit -> examination & services -> invoice & inventory ledger deduction WITHOUT creating 40 individual patient records", async () => {
    const vetCaller = createCaller("veterinarian");

    // 1. Initial patient count before field visit
    const initialPatients = await db
      .select({ id: patients.id })
      .from(patients)
      .where(and(eq(patients.practiceId, practiceId), eq(patients.clientId, clientId)));
    const initialPatientCount = initialPatients.length;

    // 2. Create appointment for 40 heads
    const appointmentId = randomUUID();
    const scheduledStart = new Date("2026-11-21T08:00:00+03:00");
    const scheduledEnd = new Date("2026-11-21T10:00:00+03:00");

    await db.insert(appointments).values({
      id: appointmentId,
      practiceId,
      locationId: clinicLocationId,
      clientId,
      doctorId: vetUserId,
      startTime: scheduledStart,
      endTime: scheduledEnd,
      status: "confirmed",
      notes: "موعد زيارة ميدانية لفحص قطيع إبل 40 رأس",
    });

    // 3. Start field visit from appointment
    const visit = await vetCaller.start({
      appointmentId,
      holdingId,
      herdId,
      headCountCovered: 40,
      herdSnapshotCount: 120,
      notes: "زيارة ميدانية لفحص 40 ناقة وعلاج أعراض تنفسية",
      findings: {
        respiratorySymptoms: "سعال خفيف في بعض الرؤوس",
        bodyConditionAverage: 3.5,
      },
    });

    expect(visit.id).toBeDefined();
    expect(visit.appointmentId).toBe(appointmentId);
    expect(visit.holdingId).toBe(holdingId);
    expect(visit.herdId).toBe(herdId);
    expect(visit.patientId).toBeNull(); // Must remain null for herd visits!
    expect(visit.headCountCovered).toBe(40);
    expect(visit.stageStatus).toBe("in_progress");
    expect(visit.clinicalStatus).toBe("draft");
    expect(visit.billingStatus).toBe("pending");

    // 4. Add examination item for 40 heads (500.00 SAR)
    const examItem = await vetCaller.addItem({
      fieldVisitId: visit.id,
      itemType: "examination",
      serviceId,
      name: "فحص سريري ظاهري لقطيع إبل 40 رأس",
      headCountCovered: 40,
      quantity: 1,
      unitPriceCents: 50000,
      totalPriceCents: 50000,
      status: "executed",
    });
    expect(examItem.id).toBeDefined();
    expect(examItem.status).toBe("executed");

    // 5. Measure stock before consumable item execution
    const initialProduct = await db
      .select({ stockQuantity: products.stockQuantity })
      .from(products)
      .where(eq(products.id, productId))
      .limit(1);
    const initialStock = Number(initialProduct[0]?.stockQuantity ?? 100);

    // Add consumable item (antibiotic: 5 bottles @ 40.00 SAR = 200.00 SAR)
    const consumableItem = await vetCaller.addItem({
      fieldVisitId: visit.id,
      itemType: "consumable",
      productId,
      name: "أوكسي تتراسيكلين 20% طويل المفعول 100 مل",
      headCountCovered: 40,
      quantity: 5,
      unitPriceCents: 4000,
      totalPriceCents: 20000,
      status: "executed",
      locationId: inventoryLocationId,
    });
    expect(consumableItem.id).toBeDefined();

    // 6. Finalize clinical closeout
    const clinicalRes = await vetCaller.closeClinical({
      fieldVisitId: visit.id,
      notes: "تم استكمال الفحص السريري وتقديم الإرشادات الصحية للمربي",
    });
    expect(clinicalRes.fieldVisit.clinicalStatus).toBe("finalized");
    expect(clinicalRes.fieldVisit.clinicalFinalizedAt).toBeDefined();

    // 7. Close billing stage & generate invoice in SAR
    const billingRes = await vetCaller.closeBilling({
      fieldVisitId: visit.id,
      inventoryLocationId,
    });

    expect(billingRes.success).toBe(true);
    expect(billingRes.fieldVisit.billingStatus).toBe("invoiced");
    expect(billingRes.fieldVisit.stageStatus).toBe("completed"); // Both clinical & billing done
    expect(billingRes.invoice).toBeDefined();

    const invoice = billingRes.invoice;
    expect(invoice.clientId).toBe(clientId);
    expect(invoice.patientId).toBeNull(); // No single patient record created
    expect(invoice.subtotal).toBe("700.00"); // 500 + 200 SAR
    expect(invoice.tax).toBe("105.00"); // 15% of 700 = 105 SAR
    expect(invoice.total).toBe("805.00"); // 700 + 105 = 805 SAR

    // Verify invoice items linked
    expect(billingRes.invoiceItems.length).toBe(2);

    // Verify inventory deduction recorded in ledger
    const [updatedProduct] = await db
      .select({ stockQuantity: products.stockQuantity })
      .from(products)
      .where(eq(products.id, productId));
    expect(Number(updatedProduct.stockQuantity)).toBe(initialStock - 5);

    const movements = await db
      .select()
      .from(inventoryMovements)
      .where(
        and(
          eq(inventoryMovements.practiceId, practiceId),
          eq(inventoryMovements.productId, productId),
          eq(inventoryMovements.referenceType, "visit_procedure"),
        ),
      );
    expect(movements.length).toBeGreaterThanOrEqual(1);
    expect(Number(movements[0].quantity)).toBe(-5);

    // 8. CRITICAL VERIFICATION: Ensure NO 40 individual patient records were created!
    const finalPatients = await db
      .select({ id: patients.id })
      .from(patients)
      .where(and(eq(patients.practiceId, practiceId), eq(patients.clientId, clientId)));
    expect(finalPatients.length).toBe(initialPatientCount);
  });

  // =========================================================================
  // Criterion 2: Changing head count after draft
  // =========================================================================
  it("Criterion 2: supports modifying head count during draft / in_progress stage", async () => {
    const vetCaller = createCaller("veterinarian");

    // Start visit with initial count of 35
    const visit = await vetCaller.start({
      clientId,
      holdingId,
      herdId,
      headCountCovered: 35,
      herdSnapshotCount: 120,
      notes: "فحص أولي لـ 35 رأس",
    });
    expect(visit.headCountCovered).toBe(35);
    const initialVersion = visit.version;

    // Update head count to 48 after physical tally in the pen
    const updated = await vetCaller.update({
      id: visit.id,
      headCountCovered: 48,
      notes: "تم تعديل العدد إلى 48 بعد الحصر الفعلي داخل الشبك",
    });

    expect(updated.headCountCovered).toBe(48);
    expect(updated.version).toBe(initialVersion + 1);
    expect(updated.notes).toContain("48");

    // Fetch via getById to verify calculation summary reflects updated head count
    const fetched = await vetCaller.getById({ id: visit.id });
    expect(fetched.headCountCovered).toBe(48);
    expect(fetched.headCountSummary.visitHeadCountCovered).toBe(48);
  });

  // =========================================================================
  // Criterion 3: null vs 0 for headCountCovered (handling and semantics)
  // =========================================================================
  it("Criterion 3: strictly distinguishes null (uncounted) vs 0 (zero heads) and rejects negative counts", async () => {
    const vetCaller = createCaller("veterinarian");

    // A: null represents uncounted / unspecified / unknown
    const uncountedVisit = await vetCaller.start({
      clientId,
      holdingId,
      herdId,
      headCountCovered: null,
      notes: "زيارة استطلاعية بدون حصر عدد الرؤوس",
    });
    expect(uncountedVisit.headCountCovered).toBeNull();

    const fetchedUncounted = await vetCaller.getById({ id: uncountedVisit.id });
    expect(fetchedUncounted.headCountCovered).toBeNull();
    expect(fetchedUncounted.headCountSummary.visitHeadCountCovered).toBeNull();

    // B: 0 represents explicitly zero heads (e.g. empty holding / quarantine pen check)
    const zeroHeadsVisit = await vetCaller.start({
      clientId,
      holdingId,
      herdId,
      headCountCovered: 0,
      notes: "فحص حظيرة العزل - خالية من الحيوانات",
    });
    expect(zeroHeadsVisit.headCountCovered).toBe(0);

    const fetchedZero = await vetCaller.getById({ id: zeroHeadsVisit.id });
    expect(fetchedZero.headCountCovered).toBe(0);
    expect(fetchedZero.headCountCovered).not.toBeNull();
    expect(fetchedZero.headCountSummary.visitHeadCountCovered).toBe(0);

    // C: Updating from null to 0 and vice versa preserves exact semantics
    const updatedToZero = await vetCaller.update({
      id: uncountedVisit.id,
      headCountCovered: 0,
    });
    expect(updatedToZero.headCountCovered).toBe(0);

    const updatedToNull = await vetCaller.update({
      id: zeroHeadsVisit.id,
      headCountCovered: null,
    });
    expect(updatedToNull.headCountCovered).toBeNull();

    // D: Negative head counts are rejected with validation error
    await expect(
      vetCaller.start({
        clientId,
        headCountCovered: -10,
      }),
    ).rejects.toThrow();

    await expect(
      vetCaller.update({
        id: uncountedVisit.id,
        headCountCovered: -1,
      }),
    ).rejects.toThrow();
  });

  // =========================================================================
  // Criterion 4: Concurrent modification conflict (optimistic lock throws CONFLICT)
  // =========================================================================
  it("Criterion 4: throws CONFLICT when optimistic lock expectedVersion does not match current DB version", async () => {
    const vetCaller = createCaller("veterinarian");

    const visit = await vetCaller.start({
      clientId,
      holdingId,
      herdId,
      headCountCovered: 20,
    });

    const currentVersion = visit.version;

    // Simulate User B concurrently updating the visit
    await vetCaller.update({
      id: visit.id,
      notes: "تعديل متزامن بواسطة الطبيب الثاني",
    });

    // Verify DB version has advanced to currentVersion + 1
    const [latest] = await db
      .select({ version: fieldVisits.version })
      .from(fieldVisits)
      .where(eq(fieldVisits.id, visit.id));
    expect(latest.version).toBe(currentVersion + 1);

    // User A now attempts to update sending stale expectedVersion
    await expect(
      vetCaller.update({
        id: visit.id,
        expectedVersion: currentVersion, // Stale version!
        notes: "محاولة تعديل بنسخة قديمة",
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  // =========================================================================
  // Criterion 5: Reopening with authorized permission (admin/vet) and mandatory reason
  // =========================================================================
  it("Criterion 5: allows admin/vet to reopen with mandatory reason; rejects unauthorized roles or missing reason", async () => {
    const vetCaller = createCaller("veterinarian");
    const adminCaller = createCaller("admin");
    const techCaller = createCaller("technician");
    const frontDeskCaller = createCaller("front_desk");

    // 1. Create and complete a visit
    const visit = await vetCaller.start({
      clientId,
      holdingId,
      herdId,
      headCountCovered: 15,
      stageStatus: "in_progress",
    });

    // Close clinical stage
    await vetCaller.closeClinical({ fieldVisitId: visit.id });

    // Transition stage to completed
    await vetCaller.update({
      id: visit.id,
      stageStatus: "completed",
    });

    // Verify visit is completed
    const [closedVisit] = await db
      .select()
      .from(fieldVisits)
      .where(eq(fieldVisits.id, visit.id));
    expect(closedVisit.stageStatus).toBe("completed");

    // 2. Rejection: front_desk role cannot reopen
    await expect(
      frontDeskCaller.reopen({
        fieldVisitId: visit.id,
        reason: "محاولة إعادة فتح من موظف الاستقبال",
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    // 3. Rejection: technician role cannot reopen
    await expect(
      techCaller.reopen({
        fieldVisitId: visit.id,
        reason: "محاولة إعادة فتح من الفني",
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    // 4. Rejection: veterinarian with empty or whitespace or < 3 chars reason
    await expect(
      vetCaller.reopen({
        fieldVisitId: visit.id,
        reason: "  ",
      }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });

    await expect(
      vetCaller.reopen({
        fieldVisitId: visit.id,
        reason: "ab",
      }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });

    // 5. Success: veterinarian reopens with valid reason
    const reopenRes = await vetCaller.reopen({
      fieldVisitId: visit.id,
      reason: "إعادة فتح الزيارة لظهور أعراض مرضية جديدة بعد إتمام الفحص الأولي",
    });

    expect(reopenRes.visit.stageStatus).toBe("in_progress");
    expect(reopenRes.visit.revision).toBe(closedVisit.revision + 1);
    expect(reopenRes.correction).toBeDefined();
    expect(reopenRes.correction.reason).toBe(
      "إعادة فتح الزيارة لظهور أعراض مرضية جديدة بعد إتمام الفحص الأولي",
    );

    // Verify correction audit entry in DB
    const corrections = await db
      .select()
      .from(fieldVisitCorrections)
      .where(
        and(
          eq(fieldVisitCorrections.practiceId, practiceId),
          eq(fieldVisitCorrections.fieldVisitId, visit.id),
        ),
      );
    expect(corrections.length).toBeGreaterThanOrEqual(1);
    expect(corrections[0].correctedBy).toBe(vetUserId);

    // 6. Success: admin can also reopen a completed/cancelled visit
    await vetCaller.update({ id: visit.id, stageStatus: "completed" });
    const adminReopenRes = await adminCaller.reopen({
      fieldVisitId: visit.id,
      reason: "إعادة فتح إدارية بواسطة مدير العيادة للتدقيق",
    });
    expect(adminReopenRes.visit.stageStatus).toBe("in_progress");
  });

  // =========================================================================
  // Criterion 6: Duplicate closeout idempotency
  // =========================================================================
  it("Criterion 6: calling billing closeout twice is strictly idempotent and does not duplicate invoices, line items, or stock deductions", async () => {
    const vetCaller = createCaller("veterinarian");

    const visit = await vetCaller.start({
      clientId,
      holdingId,
      herdId,
      headCountCovered: 25,
    });

    // Add examination and consumable items
    await vetCaller.addItem({
      fieldVisitId: visit.id,
      itemType: "examination",
      serviceId,
      name: "فحص دوري لـ 25 رأس",
      unitPriceCents: 30000,
      totalPriceCents: 30000,
      status: "executed",
    });

    await vetCaller.addItem({
      fieldVisitId: visit.id,
      itemType: "consumable",
      productId,
      name: "أوكسي تتراسيكلين 100 مل",
      quantity: 2,
      unitPriceCents: 4000,
      totalPriceCents: 8000,
      status: "executed",
      locationId: inventoryLocationId,
    });

    // First billing closeout
    const firstCloseout = await vetCaller.closeBilling({
      fieldVisitId: visit.id,
      inventoryLocationId,
    });

    expect(firstCloseout.success).toBe(true);
    expect(firstCloseout.alreadyInvoiced).toBe(false);
    const invoiceId = firstCloseout.invoice.id;

    // Check count of invoices for this visit
    const invoicesCount1 = await db
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(eq(invoices.practiceId, practiceId), eq(invoices.id, invoiceId)));
    expect(invoicesCount1.length).toBe(1);

    // Check invoice line items count
    const itemsCount1 = await db
      .select({ id: invoiceItems.id })
      .from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, invoiceId));
    expect(itemsCount1.length).toBe(2);

    // Product stock right after first closeout
    const [stockAfterFirst] = await db
      .select({ stockQuantity: products.stockQuantity })
      .from(products)
      .where(eq(products.id, productId));

    // SECOND billing closeout on the same visit
    const secondCloseout = await vetCaller.closeBilling({
      fieldVisitId: visit.id,
      inventoryLocationId,
    });

    expect(secondCloseout.success).toBe(true);
    expect(secondCloseout.alreadyInvoiced).toBe(true);
    expect(secondCloseout.invoice.id).toBe(invoiceId);

    // Invoices count must still be exactly 1
    const invoicesCount2 = await db
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(eq(invoices.practiceId, practiceId), eq(invoices.id, invoiceId)));
    expect(invoicesCount2.length).toBe(1);

    // Invoice line items must NOT be duplicated
    const itemsCount2 = await db
      .select({ id: invoiceItems.id })
      .from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, invoiceId));
    expect(itemsCount2.length).toBe(2);

    // Product stock must NOT be decremented again
    const [stockAfterSecond] = await db
      .select({ stockQuantity: products.stockQuantity })
      .from(products)
      .where(eq(products.id, productId));
    expect(Number(stockAfterSecond.stockQuantity)).toBe(Number(stockAfterFirst.stockQuantity));
  });

  // =========================================================================
  // Criterion 7: Legacy individual animal visit (patientId reference)
  // =========================================================================
  it("Criterion 7: supports legacy individual animal visit preserving patientId reference and propagating to invoice", async () => {
    const vetCaller = createCaller("veterinarian");

    // Start visit referencing an individual animal patientId
    const individualVisit = await vetCaller.start({
      clientId,
      patientId: legacyPatientId,
      herdId: null,
      holdingId: null,
      headCountCovered: 1,
      notes: "زيارة ميدانية لعلاج الفحل شاهين بشكل فردي",
    });

    expect(individualVisit.patientId).toBe(legacyPatientId);
    expect(individualVisit.herdId).toBeNull();
    expect(individualVisit.holdingId).toBeNull();
    expect(individualVisit.headCountCovered).toBe(1);

    // Add service item
    await vetCaller.addItem({
      fieldVisitId: individualVisit.id,
      itemType: "service",
      serviceId,
      name: "فحص فردي للفحل شاهين",
      unitPriceCents: 25000,
      totalPriceCents: 25000,
      status: "executed",
    });

    // Close clinical & billing
    await vetCaller.closeClinical({ fieldVisitId: individualVisit.id });
    const billingRes = await vetCaller.closeBilling({ fieldVisitId: individualVisit.id });

    expect(billingRes.success).toBe(true);
    expect(billingRes.invoice.patientId).toBe(legacyPatientId);
    expect(billingRes.invoice.clientId).toBe(clientId);

    // Verify getById target classification reflects individual patient visit
    const fetched = await vetCaller.getById({ id: individualVisit.id });
    expect(fetched.patientId).toBe(legacyPatientId);
    expect(fetched.headCountCovered).toBe(1);
  });

  // =========================================================================
  // Criterion 8: Rejection of unauthorized role
  // =========================================================================
  it("Criterion 8: strictly rejects unauthorized roles (front_desk / technician) from executing forbidden operations", async () => {
    const frontDeskCaller = createCaller("front_desk");
    const techCaller = createCaller("technician");
    const vetCaller = createCaller("veterinarian");

    // 1. Front Desk cannot start a field visit
    await expect(
      frontDeskCaller.start({
        clientId,
        headCountCovered: 10,
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    // 2. Create a visit with vet caller
    const visit = await vetCaller.start({
      clientId,
      holdingId,
      herdId,
      headCountCovered: 10,
    });

    // 3. Front Desk cannot update a field visit
    await expect(
      frontDeskCaller.update({
        id: visit.id,
        notes: "محاولة تعديل من موظف الاستقبال",
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    // 4. Front Desk cannot add items
    await expect(
      frontDeskCaller.addItem({
        fieldVisitId: visit.id,
        itemType: "service",
        name: "خدمة غير مصرح بها",
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    // 5. Technician can start/update, but CANNOT perform clinical closeout
    await expect(
      techCaller.closeClinical({
        fieldVisitId: visit.id,
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    // 6. Technician CANNOT perform billing closeout
    await expect(
      techCaller.closeBilling({
        fieldVisitId: visit.id,
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});
