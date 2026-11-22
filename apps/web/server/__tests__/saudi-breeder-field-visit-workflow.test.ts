import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, asc, eq, isNull } from "drizzle-orm";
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
  herdHeadCountLedger,
  services,
  products,
  inventoryBatches,
  inventoryLocations,
  inventoryMovements,
  appointments,
  invoices,
  invoiceItems,
  fieldVisits,
  fieldVisitItems,
  fieldVisitAttachments,
  fieldVisitCorrections,
} from "@openpims/db";
import { herdsRouter } from "../routers/herds";
import { fieldVisitsRouter } from "../routers/field-visits";
import { appointmentsRouter } from "../routers/appointments";
import { allocateFEFO, InsufficientStockError } from "@/lib/inventory";

const connectionUrl =
  process.env.DATABASE_URL?.trim() ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

describe("Saudi Breeder & Field Visit Complete Clinical Workflow Acceptance Suite", () => {
  let pgSql: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  // Practice & System Constants
  const practiceId = randomUUID();
  const clinicLocationId = randomUUID();
  const inventoryLocationId = randomUUID();

  // Users
  const adminUserId = randomUUID();
  const vetUserId = randomUUID();
  const frontDeskUserId = randomUUID();

  // Breeder & Agricultural Holdings
  let breederClientId: string;
  let holding1Id: string; // North Sayahid Farm
  let holding2Id: string; // South Rumah Farm
  let herd120Id: string; // Herd of 120 camels

  // Catalog items
  const groupExamServiceId = randomUUID();
  const ivermectinProductId = randomUUID();
  const batchEarlyId = randomUUID();
  const batchLateId = randomUUID();

  // Appointment & Field Visit
  let scheduledAppointmentId: string;
  let activeFieldVisitId: string;

  function createHerdsCaller(role = "veterinarian") {
    const userId = role === "admin" ? adminUserId : vetUserId;
    const session = {
      user: {
        id: userId,
        email: `${role}-${practiceId.slice(0, 8)}@example.test`,
        name: "Dr. Tariq Al-Otaibi",
        role,
        practiceId,
        isVeterinarian: role === "veterinarian",
      },
    };
    return herdsRouter.createCaller({
      db,
      session,
      user: session.user,
      practiceId,
    } as any);
  }

  function createFieldVisitsCaller(role = "veterinarian") {
    const userId =
      role === "admin"
        ? adminUserId
        : role === "veterinarian"
          ? vetUserId
          : frontDeskUserId;
    const session = {
      user: {
        id: userId,
        email: `${role}-${practiceId.slice(0, 8)}@example.test`,
        name: role === "veterinarian" ? "Dr. Tariq Al-Otaibi" : "Staff User",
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

  function createAppointmentsCaller(role = "veterinarian") {
    const userId = role === "admin" ? adminUserId : vetUserId;
    const session = {
      user: {
        id: userId,
        email: `${role}-${practiceId.slice(0, 8)}@example.test`,
        name: "Dr. Tariq Al-Otaibi",
        role,
        practiceId,
        isVeterinarian: role === "veterinarian",
      },
    };
    return appointmentsRouter.createCaller({
      db,
      session,
      user: session.user,
      practiceId,
    } as any);
  }

  beforeAll(async () => {
    pgSql = postgres(connectionUrl, { max: 10 });
    db = drizzle(pgSql, { schema });

    // 1. Setup Saudi practice in Asia/Riyadh timezone with SAR currency and 15% VAT
    await db.insert(practices).values({
      id: practiceId,
      name: "مركز الصياهد البيطري المتنقل",
      timezone: "Asia/Riyadh",
      currency: "SAR",
      taxRatePercent: "15.00",
    });

    await db.insert(locations).values({
      id: clinicLocationId,
      practiceId,
      name: "المركز الرئيسي - الصياهد",
      isPrimary: true,
    });

    await db.insert(inventoryLocations).values({
      id: inventoryLocationId,
      practiceId,
      name: "مستودع الأدوية البيطرية الميداني",
      isDefault: true,
    });

    // 2. Insert clinical users
    await db.insert(users).values([
      {
        id: adminUserId,
        practiceId,
        email: `admin-${practiceId.slice(0, 8)}@example.test`,
        name: "مدير العيادة البيطرية",
        role: "admin",
        passwordHash: "synthetic_hash",
      },
      {
        id: vetUserId,
        practiceId,
        email: `vet-${practiceId.slice(0, 8)}@example.test`,
        name: "د. طارق العتيبي",
        role: "veterinarian",
        isVeterinarian: true,
        passwordHash: "synthetic_hash",
      },
      {
        id: frontDeskUserId,
        practiceId,
        email: `frontdesk-${practiceId.slice(0, 8)}@example.test`,
        name: "موظف الاستقبال والمواعيد",
        role: "front_desk",
        isVeterinarian: false,
        passwordHash: "synthetic_hash",
      },
    ]);

    // 3. Insert catalog service: Group Examination (25.00 SAR per head, 15% VAT taxable)
    await db.insert(services).values({
      id: groupExamServiceId,
      practiceId,
      name: "فحص سريري ومسح وبائي لقطيع إبل (لكل رأس)",
      code: "SRV-CAMEL-GRP",
      category: "Ambulatory",
      defaultPrice: "25.00",
      taxable: true,
    });

    // 4. Insert inventory medication product and 2 batches for FEFO verification
    await db.insert(products).values({
      id: ivermectinProductId,
      practiceId,
      name: "إيفوميك سوبر 1% حقن - 50 مل",
      sku: "PRD-IVM-SUPER",
      category: "Antiparasitic",
      unitPrice: "40.00",
      taxable: true,
      stockQuantity: 65,
      inventoryTracked: true,
    });

    // Batch 1 (Early expiry: 2026-12-01, stock: 15 vials)
    await db.insert(inventoryBatches).values({
      id: batchEarlyId,
      practiceId,
      productId: ivermectinProductId,
      locationId: inventoryLocationId,
      batchNumber: "LOT-IVM-2026-EARLY",
      expirationDate: "2026-12-01",
      costPrice: "20.00",
      status: "active",
      unitOfMeasure: "vial",
      unitConversionFactor: 1,
      initialQuantity: 15,
      stockQuantity: 15,
    });

    // Batch 2 (Late expiry: 2027-06-01, stock: 50 vials)
    await db.insert(inventoryBatches).values({
      id: batchLateId,
      practiceId,
      productId: ivermectinProductId,
      locationId: inventoryLocationId,
      batchNumber: "LOT-IVM-2027-LATE",
      expirationDate: "2027-06-01",
      costPrice: "22.00",
      status: "active",
      unitOfMeasure: "vial",
      unitConversionFactor: 1,
      initialQuantity: 50,
      stockQuantity: 50,
    });
  });

  afterAll(async () => {
    try {
      await db.delete(fieldVisitAttachments).where(eq(fieldVisitAttachments.practiceId, practiceId));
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
      await db.delete(inventoryBatches).where(eq(inventoryBatches.practiceId, practiceId));
      await db.delete(products).where(eq(products.practiceId, practiceId));
      await db.delete(services).where(eq(services.practiceId, practiceId));
      await db.delete(appointments).where(eq(appointments.practiceId, practiceId));
      await db.delete(herdHeadCountLedger).where(eq(herdHeadCountLedger.practiceId, practiceId));
      await db.delete(herds).where(eq(herds.practiceId, practiceId));
      await db.delete(holdings).where(eq(holdings.practiceId, practiceId));
      await db.delete(patients).where(eq(patients.practiceId, practiceId));
      await db.delete(clients).where(eq(clients.practiceId, practiceId));
      await db.delete(inventoryLocations).where(eq(inventoryLocations.practiceId, practiceId));
      await db.delete(locations).where(eq(locations.practiceId, practiceId));
      await db.delete(users).where(eq(users.practiceId, practiceId));
      await db.delete(practices).where(eq(practices.id, practiceId));
    } catch {
      // Best-effort teardown
    } finally {
      await pgSql.end();
    }
  });

  // =========================================================================
  // Requirement 1: Breeder with 2 distinct agricultural holdings & 120-head herd
  // =========================================================================
  describe("1. Breeder profile, 2 distinct agricultural holdings, and 120-head herd", () => {
    it("creates Saudi breeder client with MEWA registry", async () => {
      const herdsCaller = createHerdsCaller("admin");

      const [client] = await db
        .insert(clients)
        .values({
          practiceId,
          firstName: "فهد",
          lastName: "الدوسري",
          phone: "+966505551122",
          email: `breeder-${practiceId.slice(0, 8)}@example.test`,
          city: "رماح",
          state: "الرياض",
        })
        .returning();

      expect(client).toBeDefined();
      breederClientId = client!.id;

      const profile = await herdsCaller.upsertBreederProfile({
        clientId: breederClientId,
        breederType: "individual",
        nationalId: "1098877665",
        agriculturalRegistryNumber: "MEWA-AGRI-7788",
        notes: "مربي إبل معتمد في منطقة الرياض - رماح",
      });

      expect(profile.clientId).toBe(breederClientId);
      expect(profile.nationalId).toBe("1098877665");
      expect(profile.agriculturalRegistryNumber).toBe("MEWA-AGRI-7788");
    });

    it("registers 2 distinct agricultural holdings (حيازات زراعية) for the breeder", async () => {
      const herdsCaller = createHerdsCaller("admin");

      // Holding 1: Primary farm in Al-Sayahid
      const h1 = await herdsCaller.createHolding({
        clientId: breederClientId,
        name: "حيازة الصياهد النموذجية للإبل",
        holdingNumber: "HW-RYD-1029",
        region: "الرياض",
        city: "الصياهد",
        latitude: 25.1234,
        longitude: 47.5678,
        contactName: "محمد الدوسري (مدير العزبة)",
        contactPhone: "+966501119988",
        isPrimary: true,
      });

      // Holding 2: Secondary farm in Rumah
      const h2 = await herdsCaller.createHolding({
        clientId: breederClientId,
        name: "حيازة وادي رماح الرعوية",
        holdingNumber: "HW-RYD-4482",
        region: "الرياض",
        city: "رماح",
        latitude: 25.4321,
        longitude: 47.8765,
        contactName: "عبد الله الدوسري",
        contactPhone: "+966502228877",
        isPrimary: false,
      });

      expect(h1.id).toBeDefined();
      expect(h1.holdingNumber).toBe("HW-RYD-1029");
      expect(h1.isPrimary).toBe(true);
      holding1Id = h1.id;

      expect(h2.id).toBeDefined();
      expect(h2.holdingNumber).toBe("HW-RYD-4482");
      expect(h2.isPrimary).toBe(false);
      holding2Id = h2.id;

      const breederData = await herdsCaller.getBreeder({ clientId: breederClientId });
      expect(breederData.holdings).toHaveLength(2);
      expect(breederData.holdings.map((h) => h.holdingNumber).sort()).toEqual([
        "HW-RYD-1029",
        "HW-RYD-4482",
      ]);
    });

    it("establishes a camel herd of exactly 120 heads linked to Holding 1 with opening ledger entry", async () => {
      const herdsCaller = createHerdsCaller("veterinarian");

      const herd = await herdsCaller.createHerd({
        clientId: breederClientId,
        holdingId: holding1Id,
        name: "قطيع مجاهيم الصياهد الأصيل",
        species: "camelid",
        purpose: "breeding",
        ageGroup: "خلفات وبكار وحيران",
        initialCount: 120,
        notes: "قطيع إبل مجاهيم مرخص من وزارة البيئة والمياه والزراعة",
        identifiers: [
          {
            identifierType: "MEWA_HERD",
            identifierValue: "MEWA-CAMEL-120-001",
            source: "MEWA Portal",
          },
        ],
      });

      expect(herd.id).toBeDefined();
      expect(herd.currentCount).toBe(120);
      expect(herd.species).toBe("camelid");
      expect(herd.holdingId).toBe(holding1Id);
      herd120Id = herd.id;

      // Verify opening balance ledger movement
      const ledger = await herdsCaller.getLedger({ herdId: herd120Id });
      expect(ledger.total).toBe(1);
      expect(ledger.items[0]?.movementType).toBe("opening");
      expect(ledger.items[0]?.delta).toBe(120);
      expect(ledger.items[0]?.headCountAfter).toBe(120);
    });
  });

  // =========================================================================
  // Requirement 2: Ambulatory appointment scheduling (dragging/drafting status, assigned vet, Asia/Riyadh timing)
  // =========================================================================
  describe("2. Ambulatory appointment scheduling & drag-rescheduling in Asia/Riyadh timing", () => {
    it("schedules an ambulatory appointment for assigned vet in Asia/Riyadh morning slot", async () => {
      scheduledAppointmentId = randomUUID();
      const scheduledStart = new Date("2026-11-25T09:00:00+03:00");
      const scheduledEnd = new Date("2026-11-25T11:00:00+03:00");

      await db.insert(appointments).values({
        id: scheduledAppointmentId,
        practiceId,
        locationId: clinicLocationId,
        clientId: breederClientId,
        doctorId: vetUserId,
        startTime: scheduledStart,
        endTime: scheduledEnd,
        status: "confirmed", // Draggable status
        notes: "موعد زيارة ميدانية لفحص 40 رأس من قطيع المجاهيم في حيازة الصياهد",
      });

      const [appt] = await db
        .select()
        .from(appointments)
        .where(eq(appointments.id, scheduledAppointmentId));

      expect(appt).toBeDefined();
      expect(appt.doctorId).toBe(vetUserId);
      expect(appt.status).toBe("confirmed");
      expect(appt.startTime.toISOString()).toBe(scheduledStart.toISOString());
      expect(appt.endTime.toISOString()).toBe(scheduledEnd.toISOString());
    });

    it("reschedules appointment via calendar drag interaction preserving duration in Asia/Riyadh timezone", async () => {
      const apptsCaller = createAppointmentsCaller("veterinarian");

      // Verify current appointment timestamp for concurrency guard
      const [current] = await db
        .select({ updatedAt: appointments.updatedAt })
        .from(appointments)
        .where(eq(appointments.id, scheduledAppointmentId));

      // Dragged down 1 hour in calendar (from 09:00 -> 10:00 to 11:00 -> 12:00 Asia/Riyadh)
      const newStartIso = "2026-11-25T10:00:00+03:00";
      const newEndIso = "2026-11-25T12:00:00+03:00";

      const rescheduled = await apptsCaller.reschedule({
        id: scheduledAppointmentId,
        startTime: newStartIso,
        endTime: newEndIso,
        expectedUpdatedAt: current!.updatedAt.toISOString(),
      });

      expect(rescheduled).toBeDefined();
      expect(new Date(rescheduled.startTime).toISOString()).toBe(
        new Date(newStartIso).toISOString(),
      );
      expect(new Date(rescheduled.endTime).toISOString()).toBe(
        new Date(newEndIso).toISOString(),
      );

      // Duration must remain exactly 120 minutes
      const durationMs =
        new Date(rescheduled.endTime).getTime() -
        new Date(rescheduled.startTime).getTime();
      expect(durationMs).toBe(120 * 60 * 1000);
    });
  });

  // =========================================================================
  // Requirement 3: Field visit execution for 40 heads: examinations, diagnoses, vitals, attachment
  // =========================================================================
  describe("3. Field visit execution for 40 heads: clinical examinations, diagnoses, vitals, and lab attachment", () => {
    it("starts field visit from appointment recording arrival time and initial draft state", async () => {
      const fieldVisitsCaller = createFieldVisitsCaller("veterinarian");

      const visit = await fieldVisitsCaller.start({
        appointmentId: scheduledAppointmentId,
        holdingId: holding1Id,
        herdId: herd120Id,
        headCountCovered: 40,
        herdSnapshotCount: 120,
        stageStatus: "in_progress",
        notes: "زيارة ميدانية لفحص 40 رأس من قطيع المجاهيم وتقديم الرعاية الوقائية",
      });

      expect(visit.id).toBeDefined();
      expect(visit.holdingId).toBe(holding1Id);
      expect(visit.herdId).toBe(herd120Id);
      expect(visit.headCountCovered).toBe(40);
      expect(visit.herdSnapshotCount).toBe(120);
      expect(visit.stageStatus).toBe("in_progress");
      expect(visit.clinicalStatus).toBe("draft");
      expect(visit.patientId).toBeNull(); // ZERO patient records created for herd visits!

      activeFieldVisitId = visit.id;
    });

    it("records arrival on site and documents clinical examinations, diagnoses, and vital signs for 40 heads", async () => {
      const fieldVisitsCaller = createFieldVisitsCaller("veterinarian");

      const actualArrival = new Date("2026-11-25T10:15:00+03:00");
      const clinicalFindings = {
        examinationScope: "فحص سريري ظاهري شامل لـ 40 رأس من الإبل المجاهيم",
        vitalSigns: {
          averageTemperatureCelsius: 38.6,
          averageHeartRateBpm: 46,
          respiratoryRateBpm: 14,
          mucousMembranes: "وردية ورطبة - طبيعية",
          rumenMotility: "طبيعية - 3 حركات في دقيقتين",
        },
        diagnoses: [
          {
            condition: "أعراض تنفسية طفيفة",
            headCountAffected: 6,
            severity: "mild",
            action: "إعطاء مضاد وموسع شعبي وتوصية بعزل الحالات",
          },
          {
            condition: "وقاية من الطفيليات الداخلية والخارجية",
            headCountAffected: 40,
            severity: "prophylactic",
            action: "حقن إيفوميك لجميع الرؤوس المفحوصة (40 رأس)",
          },
        ],
      };

      const updated = await fieldVisitsCaller.update({
        id: activeFieldVisitId,
        actualStartTime: actualArrival.toISOString(),
        findings: clinicalFindings,
        notes: "تم إتمام فحص 40 رأس وتسجيل العلامات الحيوية والتشخيص السريري بنجاح",
      });

      expect(updated.actualStartTime).toBeDefined();
      expect(updated.headCountCovered).toBe(40);
      expect((updated.findings as any).vitalSigns.averageTemperatureCelsius).toBe(38.6);
      expect((updated.findings as any).diagnoses).toHaveLength(2);
    });

    it("uploads certified laboratory findings report attachment to the field visit", async () => {
      const fieldVisitsCaller = createFieldVisitsCaller("veterinarian");

      const attachment = await fieldVisitsCaller.addAttachment({
        fieldVisitId: activeFieldVisitId,
        fileName: "lab_report_blood_nasal_swab_40camels.pdf",
        fileUrl: "https://storage.openpims.test/saudi-labs/lab_report_blood_nasal_swab_40camels.pdf",
        fileType: "application/pdf",
        notes: "نتائج الفحص المخبري لمسحات الأنف والدم الصادرة من المختبر البيطري المعتمد لـ 40 رأس",
      });

      expect(attachment.id).toBeDefined();
      expect(attachment.fieldVisitId).toBe(activeFieldVisitId);
      expect(attachment.fileName).toBe("lab_report_blood_nasal_swab_40camels.pdf");
      expect(attachment.fileType).toBe("application/pdf");

      // Verify attachment is returned when reading full visit details
      const visitDetails = await fieldVisitsCaller.getById({ id: activeFieldVisitId });
      expect(visitDetails.attachments).toHaveLength(1);
      expect(visitDetails.attachments[0].fileName).toBe(
        "lab_report_blood_nasal_swab_40camels.pdf",
      );
    });
  });

  // =========================================================================
  // Requirement 4: Per-head service application and FEFO inventory batch consumption
  // =========================================================================
  describe("4. Per-head service application and FEFO batch consumption with batch tracking", () => {
    it("adds 40-head clinical examination service line item (40 x 25.00 SAR = 1000.00 SAR)", async () => {
      const fieldVisitsCaller = createFieldVisitsCaller("veterinarian");

      const item = await fieldVisitsCaller.addItem({
        fieldVisitId: activeFieldVisitId,
        itemType: "examination",
        serviceId: groupExamServiceId,
        name: "فحص سريري ومسح وبائي لـ 40 رأس إبل",
        headCountCovered: 40,
        quantity: 40,
        unitPriceCents: 2500, // 25.00 SAR per head
        totalPriceCents: 100000, // 1,000.00 SAR total
        status: "executed",
        notes: "تم تنفيذ الفحص السريري لـ 40 رأس بموجب تسعيرة الفحص المعتمدة",
      });

      expect(item.id).toBeDefined();
      expect(item.headCountCovered).toBe(40);
      expect(item.quantity).toBe(40);
      expect(item.totalPriceCents).toBe(100000);
      expect(item.status).toBe("executed");
    });

    it("consumes antiparasitic medication under FEFO: consumes early-expiry batch first and remainder from late batch", async () => {
      // Treating 40 camels requires 20 vials of Ivermectin (0.5 vial per camel)
      // Stock available:
      // - Batch 1 (LOT-IVM-2026-EARLY): 15 vials, exp 2026-12-01
      // - Batch 2 (LOT-IVM-2027-LATE): 50 vials, exp 2027-06-01
      // Under FEFO:
      // - 15 vials allocated from Batch 1 (leaves 0 -> depleted)
      // - 5 vials allocated from Batch 2 (leaves 45 -> active)

      // Query raw batches ordered by expiration date (FEFO)
      const rawBatches = await db
        .select()
        .from(inventoryBatches)
        .where(
          and(
            eq(inventoryBatches.practiceId, practiceId),
            eq(inventoryBatches.productId, ivermectinProductId),
            isNull(inventoryBatches.deletedAt),
          ),
        )
        .orderBy(asc(inventoryBatches.expirationDate), asc(inventoryBatches.createdAt));

      expect(rawBatches).toHaveLength(2);
      expect(rawBatches[0].id).toBe(batchEarlyId);
      expect(rawBatches[1].id).toBe(batchLateId);

      const candidateBatches = rawBatches.map((b) => ({
        id: b.id,
        productId: b.productId,
        locationId: b.locationId,
        batchNumber: b.batchNumber,
        expirationDate: b.expirationDate,
        costPrice: Number(b.costPrice),
        status: b.status,
        quantity: Number(b.stockQuantity),
        availableQuantity: Number(b.stockQuantity),
        createdAt: b.createdAt,
      }));

      const allocation = allocateFEFO(
        ivermectinProductId,
        candidateBatches,
        20,
        {
          currentDate: "2026-11-25",
          timeZone: "Asia/Riyadh",
        },
      );

      expect(allocation.allocatedQuantity).toBe(20);
      expect(allocation.allocations).toHaveLength(2);

      // 1st allocation: 15 vials from Batch Early
      expect(allocation.allocations[0].batchId).toBe(batchEarlyId);
      expect(allocation.allocations[0].quantity).toBe(15);
      expect(allocation.allocations[0].remainingBatchStock).toBe(0);

      // 2nd allocation: 5 vials from Batch Late
      expect(allocation.allocations[1].batchId).toBe(batchLateId);
      expect(allocation.allocations[1].quantity).toBe(5);
      expect(allocation.allocations[1].remainingBatchStock).toBe(45);

      // Apply batch deduction in DB
      for (const alloc of allocation.allocations) {
        await db
          .update(inventoryBatches)
          .set({
            stockQuantity: alloc.remainingBatchStock,
            status: alloc.remainingBatchStock <= 0 ? "depleted" : "active",
          })
          .where(eq(inventoryBatches.id, alloc.batchId));

        await db.insert(inventoryMovements).values({
          practiceId,
          locationId: inventoryLocationId,
          productId: ivermectinProductId,
          batchId: alloc.batchId,
          movementType: "dispense",
          quantity: -alloc.quantity,
          unitCost: alloc.unitCost.toFixed(2),
          totalCost: alloc.totalCost.toFixed(2),
          balanceAfter: alloc.remainingBatchStock,
          referenceType: "visit_procedure",
          referenceId: activeFieldVisitId,
          idempotencyKey: `dispense-${activeFieldVisitId}-${alloc.batchId}`,
          notes: `FEFO treatment for 40 camels from batch ${alloc.batchNumber}`,
        });
      }

      await db
        .update(products)
        .set({ stockQuantity: 45 })
        .where(eq(products.id, ivermectinProductId));

      // Verify batch 1 is depleted and batch 2 has 45 remaining
      const [batchEarlyUpdated] = await db
        .select()
        .from(inventoryBatches)
        .where(eq(inventoryBatches.id, batchEarlyId));
      expect(Number(batchEarlyUpdated.stockQuantity)).toBe(0);
      expect(batchEarlyUpdated.status).toBe("depleted");

      const [batchLateUpdated] = await db
        .select()
        .from(inventoryBatches)
        .where(eq(inventoryBatches.id, batchLateId));
      expect(Number(batchLateUpdated.stockQuantity)).toBe(45);
      expect(batchLateUpdated.status).toBe("active");
    });

    it("verifies FEFO concurrency guard rejects overdraft attempts exceeding available stock", () => {
      // Try to allocate 100 units when only 45 units remain in inventory
      const remainingCandidates = [
        {
          id: batchLateId,
          productId: ivermectinProductId,
          batchNumber: "LOT-IVM-2027-LATE",
          expirationDate: "2027-06-01",
          costPrice: 22.0,
          status: "active" as const,
          quantity: 45,
          availableQuantity: 45,
          createdAt: new Date(),
        },
      ];

      expect(() =>
        allocateFEFO(ivermectinProductId, remainingCandidates, 100, {
          currentDate: "2026-11-25",
          timeZone: "Asia/Riyadh",
        }),
      ).toThrowError(InsufficientStockError);
    });

    it("adds consumable item to field visit for the 20 vials of Ivermectin (20 x 40.00 SAR = 800.00 SAR)", async () => {
      const fieldVisitsCaller = createFieldVisitsCaller("veterinarian");

      const item = await fieldVisitsCaller.addItem({
        fieldVisitId: activeFieldVisitId,
        itemType: "consumable",
        productId: ivermectinProductId,
        name: "إيفوميك سوبر 1% حقن - 20 قارورة (استهلاك FEFO)",
        headCountCovered: 40,
        quantity: 20,
        unitPriceCents: 4000, // 40.00 SAR per vial
        totalPriceCents: 80000, // 800.00 SAR total
        status: "executed",
        locationId: inventoryLocationId,
        notes: "تم صرف 20 قارورة بموجب دفعتين تتبع FEFO لعلاج 40 ناقة",
      });

      expect(item.id).toBeDefined();
      expect(item.totalPriceCents).toBe(80000);
      expect(item.headCountCovered).toBe(40);
    });
  });

  // =========================================================================
  // Requirement 5: Clinical closeout, SAR billing, and strict herd count integrity
  // =========================================================================
  describe("5. Clinical closeout, billing finalization in SAR with 15% VAT, and herd integrity", () => {
    it("finalizes clinical stage by Dr. Tariq Al-Otaibi", async () => {
      const fieldVisitsCaller = createFieldVisitsCaller("veterinarian");

      const clinicalClose = await fieldVisitsCaller.closeClinical({
        fieldVisitId: activeFieldVisitId,
        notes: "تم اعتماد الفحص السريري وتقديم التوصيات البيطرية للمربي",
      });

      expect(clinicalClose.fieldVisit.clinicalStatus).toBe("finalized");
      expect(clinicalClose.fieldVisit.clinicalFinalizedAt).toBeDefined();
    });

    it("closes billing stage, creates invoice in SAR with 15% VAT, and transitions stage to completed", async () => {
      const fieldVisitsCaller = createFieldVisitsCaller("veterinarian");

      const billingClose = await fieldVisitsCaller.closeBilling({
        fieldVisitId: activeFieldVisitId,
        inventoryLocationId,
      });

      expect(billingClose.success).toBe(true);
      expect(billingClose.fieldVisit.billingStatus).toBe("invoiced");
      expect(billingClose.fieldVisit.stageStatus).toBe("completed");

      const invoice = billingClose.invoice;
      expect(invoice.clientId).toBe(breederClientId);
      expect(invoice.patientId).toBeNull(); // No individual animal record created

      // Subtotal: 1000.00 SAR (services) + 800.00 SAR (medication) = 1,800.00 SAR
      // Tax: 15% of 1800.00 = 270.00 SAR
      // Total: 1800 + 270 = 2,070.00 SAR
      expect(Number(invoice.subtotal)).toBe(1800.0);
      expect(Number(invoice.tax)).toBe(270.0);
      expect(Number(invoice.total)).toBe(2070.0);
      expect(invoice.currency).toBe("SAR");
    });

    it("CRITICAL HERD INTEGRITY: preserves herd count at exactly 120 heads and avoids creating 40 individual patient records", async () => {
      const herdsCaller = createHerdsCaller("veterinarian");

      // Verify total herd count remains strictly 120 heads
      const herdInDb = await herdsCaller.getHerd({ id: herd120Id });
      expect(herdInDb.currentCount).toBe(120);

      // Verify opening ledger delta remains 120 and headCountAfter is 120
      const ledger = await herdsCaller.getLedger({ herdId: herd120Id });
      expect(ledger.items[0]?.headCountAfter).toBe(120);

      // Verify that NO individual 40 patient records were created for this breeder client
      const breederPatients = await db
        .select({ id: patients.id })
        .from(patients)
        .where(
          and(
            eq(patients.practiceId, practiceId),
            eq(patients.clientId, breederClientId),
            isNull(patients.deletedAt),
          ),
        );

      expect(breederPatients).toHaveLength(0); // 0 individual patients created!
    });
  });
});
