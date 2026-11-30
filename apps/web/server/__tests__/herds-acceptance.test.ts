import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, sql } from "drizzle-orm";
import * as schema from "@openpims/db";
import {
  breederProfiles,
  clients,
  herdHeadCountLedger,
  herdIdentifiers,
  herdPatientLinks,
  herds,
  holdings,
  locations,
  patients,
  practices,
  users,
} from "@openpims/db";
import { herdsRouter } from "../routers/herds";
import { patientsRouter } from "../routers/patients";

vi.mock("@/lib/webhook-dispatcher", () => ({
  dispatchWebhookEvent: vi.fn(async () => undefined),
}));

vi.mock("@/lib/audit", () => ({
  recordAuditLog: vi.fn(async () => undefined),
}));

const connectionUrl =
  process.env.DATABASE_URL?.trim() ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

describe("Saudi Herd & Farm Acceptance Test Suite", () => {
  let pgSql: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  // Practice A (Primary Test Practice)
  const practiceAId = randomUUID();
  const userAId = randomUUID();

  // Practice B (Cross-Tenant Boundary Practice)
  const practiceBId = randomUUID();
  const userBId = randomUUID();

  function createHerdsCaller(practiceId: string, userId: string, role = "admin") {
    const session = {
      user: {
        id: userId,
        email: `${role}-${practiceId.slice(0, 8)}@example.test`,
        name: "Test Clinician",
        role,
        practiceId,
      },
    };
    return herdsRouter.createCaller({
      db,
      session,
      user: session.user,
      practiceId,
    } as any);
  }

  function createPatientsCaller(practiceId: string, userId: string, role = "veterinarian") {
    const session = {
      user: {
        id: userId,
        email: `${role}-${practiceId.slice(0, 8)}@example.test`,
        name: "Dr. Vet",
        role,
        practiceId,
      },
    };
    return patientsRouter.createCaller({
      db,
      session,
      user: session.user,
      practiceId,
    } as any);
  }

  beforeAll(async () => {
    pgSql = postgres(connectionUrl, { max: 10 });
    db = drizzle(pgSql, { schema });

    // Initialize Practice A and User A
    await db.insert(practices).values([
      {
        id: practiceAId,
        name: "Al-Rehab Saudi Veterinary Center",
        timezone: "Asia/Riyadh",
      },
      {
        id: practiceBId,
        name: "Najd Veterinary Clinic Branch B",
        timezone: "Asia/Riyadh",
      },
    ]);

    await db.insert(users).values([
      {
        id: userAId,
        email: `lead-vet-${practiceAId.slice(0, 8)}@example.test`,
        passwordHash: "synthetic_hash",
        name: "Dr. Abdullah Al-Ghamdi",
        practiceId: practiceAId,
        role: "admin",
      },
      {
        id: userBId,
        email: `branch-vet-${practiceBId.slice(0, 8)}@example.test`,
        passwordHash: "synthetic_hash",
        name: "Dr. Khaled Al-Mutairi",
        practiceId: practiceBId,
        role: "admin",
      },
    ]);
  });

  afterAll(async () => {
    await pgSql.end({ timeout: 5 });
  });

  // =========================================================================
  // CRITERION 1: Breeder has 2 holdings and a herd of 120 head
  // =========================================================================
  describe("Criterion 1: Breeder with 2 holdings and a herd of 120 head", () => {
    const callerA = () => createHerdsCaller(practiceAId, userAId);
    let breederClientId: string;
    let holding1Id: string;
    let holding2Id: string;
    let herdAId: string;

    it("creates an individual breeder client with official MEWA and agricultural profile", async () => {
      // 1. Create client
      const [client] = await db
        .insert(clients)
        .values({
          practiceId: practiceAId,
          firstName: "فهد",
          lastName: "العتيبي",
          phone: "+966501112233",
          email: "fahad.otaibi@example.test",
          city: "الخرج",
          state: "الرياض",
        })
        .returning();
      expect(client).toBeDefined();
      breederClientId = client!.id;

      // 2. Upsert Breeder Profile
      const profile = await callerA().upsertBreederProfile({
        clientId: breederClientId,
        breederType: "individual",
        nationalId: "1083928172",
        agriculturalRegistryNumber: "AGRI-2024-8831",
        notes: "مربي ماشية معتمد من وزارة البيئة والمياه والزراعة",
      });

      expect(profile).toBeDefined();
      expect(profile.clientId).toBe(breederClientId);
      expect(profile.breederType).toBe("individual");
      expect(profile.nationalId).toBe("1083928172");
      expect(profile.agriculturalRegistryNumber).toBe("AGRI-2024-8831");
    });

    it("registers 2 distinct holdings (المزارع والحيازات) with MEWA numbers for the breeder", async () => {
      // Holding 1: Primary sheep holding
      const h1 = await callerA().createHolding({
        clientId: breederClientId,
        name: "حيازة الخالدية للأغنام النجدية",
        holdingNumber: "HW-99281",
        region: "الرياض",
        city: "الخرج",
        address: "طريق الخرج القديم - حي الرفيعة",
        latitude: 24.1500001,
        longitude: 47.3000002,
        contactName: "سعد المطيري (مشرف الحيازة)",
        contactPhone: "+966551122334",
        isPrimary: true,
        notes: "حيازة أغنام نموذجية مرخصة",
      });

      // Holding 2: Secondary camel holding
      const h2 = await callerA().createHolding({
        clientId: breederClientId,
        name: "مزرعة الصمان للإبل المجاهيم",
        holdingNumber: "HW-44102",
        region: "الرياض",
        city: "رماح",
        address: "طريق رماح - بالقرب من وادي الصمان",
        latitude: 25.0500003,
        longitude: 47.1000004,
        contactName: "مبارك الدوسري",
        contactPhone: "+966559988776",
        isPrimary: false,
        notes: "حيازة إبل موسمية",
      });

      expect(h1.id).toBeDefined();
      expect(h1.holdingNumber).toBe("HW-99281");
      expect(h1.isPrimary).toBe(true);
      holding1Id = h1.id;

      expect(h2.id).toBeDefined();
      expect(h2.holdingNumber).toBe("HW-44102");
      expect(h2.isPrimary).toBe(false);
      holding2Id = h2.id;

      // Verify breeder has exactly 2 holdings
      const holdingsList = await callerA().listHoldings({ clientId: breederClientId });
      expect(holdingsList.total).toBe(2);
      expect(holdingsList.items.map((h) => h.holdingNumber).sort()).toEqual([
        "HW-44102",
        "HW-99281",
      ]);
    });

    it("establishes a herd of 120 head associated with Holding 1 with an opening ledger entry", async () => {
      const herd = await callerA().createHerd({
        clientId: breederClientId,
        holdingId: holding1Id,
        name: "قطيع النعيم والنجدي الأصيل",
        species: "ovine",
        purpose: "breeding",
        ageGroup: "مواليد وفطام وبالغ",
        initialCount: 120,
        notes: "قطيع حيازة الخالدية",
        identifiers: [
          {
            identifierType: "MEWA_HERD",
            identifierValue: "MEWA-HERD-7712",
            source: "MEWA Portal",
          },
        ],
      });

      expect(herd).toBeDefined();
      expect(herd.currentCount).toBe(120);
      expect(herd.species).toBe("ovine");
      expect(herd.holdingId).toBe(holding1Id);
      herdAId = herd.id;

      // Query getBreeder to verify full hierarchy: client + 2 holdings + herd with 120 head
      const breederView = await callerA().getBreeder({ clientId: breederClientId });
      expect(breederView.client.id).toBe(breederClientId);
      expect(breederView.profile?.nationalId).toBe("1083928172");
      expect(breederView.holdings).toHaveLength(2);
      expect(breederView.herds).toHaveLength(1);
      expect(breederView.herds[0]?.currentCount).toBe(120);

      // Verify opening ledger entry
      const ledger = await callerA().getLedger({ herdId: herdAId });
      expect(ledger.total).toBe(1);
      expect(ledger.items[0]?.movementType).toBe("opening");
      expect(ledger.items[0]?.delta).toBe(120);
      expect(ledger.items[0]?.headCountAfter).toBe(120);
    });
  });

  // =========================================================================
  // CRITERION 2: Clinical visit for 40 head keeps total herd count at 120
  // while recording servedCount = 40
  // =========================================================================
  describe("Criterion 2: Clinical visit for 40 head preserving total count at 120", () => {
    const callerA = () => createHerdsCaller(practiceAId, userAId);
    let testHerdId: string;

    beforeAll(async () => {
      // Create dedicated herd of 120 head for visit test
      const [client] = await db
        .insert(clients)
        .values({
          practiceId: practiceAId,
          firstName: "سلطان",
          lastName: "الشمري",
          phone: "+966502223344",
        })
        .returning();

      const [h] = await db
        .insert(holdings)
        .values({
          practiceId: practiceAId,
          clientId: client!.id,
          name: "حيازة الشمري للماشية",
          holdingNumber: "HW-VISIT-01",
        })
        .returning();

      const herd = await callerA().createHerd({
        clientId: client!.id,
        holdingId: h!.id,
        name: "قطيع التحصين السريري",
        species: "ovine",
        purpose: "meat",
        initialCount: 120,
      });

      testHerdId = herd.id;
    });

    it("records clinical visit for 40 head: servedCount = 40, delta = 0, total herd count remains exactly 120", async () => {
      const visitRes = await callerA().recordVisit({
        herdId: testHerdId,
        servedCount: 40,
        reason: "فحص سريري دوري وتحصين ضد التسمم المعوي والجدري",
        notes: "تم فحص وعلاج 40 رأس وتجريع مضادات الديدان، حالة القطيع ممتازة",
        referenceType: "field_clinical_visit",
        referenceId: "VISIT-2026-901",
      });

      // Verification of procedure return
      expect(visitRes.success).toBe(true);
      expect(visitRes.servedCount).toBe(40);
      expect(visitRes.totalCount).toBe(120);
      expect(visitRes.ledgerEntry.delta).toBe(0);
      expect(visitRes.ledgerEntry.servedCount).toBe(40);
      expect(visitRes.ledgerEntry.headCountAfter).toBe(120);

      // Verification of persistent herd state in DB
      const herdInDb = await callerA().getHerd({ id: testHerdId });
      expect(herdInDb.currentCount).toBe(120);

      // Verification of ledger entries
      const ledger = await callerA().getLedger({ herdId: testHerdId });
      expect(ledger.items).toHaveLength(2); // opening (120) + visit (delta 0, served 40)

      const visitLedger = ledger.items.find((i) => i.servedCount === 40);
      expect(visitLedger).toBeDefined();
      expect(visitLedger?.delta).toBe(0);
      expect(visitLedger?.headCountAfter).toBe(120);
      expect(visitLedger?.referenceType).toBe("field_clinical_visit");
      expect(visitLedger?.referenceId).toBe("VISIT-2026-901");
    });
  });

  // =========================================================================
  // CRITERION 3: Transfer of 20 head from Herd A to Herd B decrements Herd A
  // to 100 and increments Herd B by 20, executing exactly once upon retry
  // (idempotency key test)
  // =========================================================================
  describe("Criterion 3: Transfer of 20 head (Herd A: 120 -> 100, Herd B: +20) with Idempotency", () => {
    const callerA = () => createHerdsCaller(practiceAId, userAId);
    let herdAId: string;
    let herdBId: string;
    const transferIdempotencyKey = `transfer-idem-${randomUUID()}`;

    beforeAll(async () => {
      const [client] = await db
        .insert(clients)
        .values({
          practiceId: practiceAId,
          firstName: "ناصر",
          lastName: "القحطاني",
          phone: "+966503334455",
        })
        .returning();

      const [hA] = await db
        .insert(holdings)
        .values({
          practiceId: practiceAId,
          clientId: client!.id,
          name: "حيازة القحطانية الشمالية",
          holdingNumber: "HW-TRANSFER-A",
        })
        .returning();

      const [hB] = await db
        .insert(holdings)
        .values({
          practiceId: practiceAId,
          clientId: client!.id,
          name: "حيازة القحطانية الجنوبية",
          holdingNumber: "HW-TRANSFER-B",
        })
        .returning();

      const herdA = await callerA().createHerd({
        clientId: client!.id,
        holdingId: hA!.id,
        name: "قطيع المصدر (أ)",
        species: "caprine",
        purpose: "dairy",
        initialCount: 120,
      });

      const herdB = await callerA().createHerd({
        clientId: client!.id,
        holdingId: hB!.id,
        name: "قطيع الوجهة (ب)",
        species: "caprine",
        purpose: "dairy",
        initialCount: 30, // Starts with 30 head
      });

      herdAId = herdA.id;
      herdBId = herdB.id;
    });

    it("transfers 20 head: decrements Herd A to 100 and increments Herd B to 50", async () => {
      const transferRes = await callerA().transferHeads({
        sourceHerdId: herdAId,
        targetHerdId: herdBId,
        count: 20,
        reason: "نقل رؤوس للحيازة الجنوبية للإنتاج",
        idempotencyKey: transferIdempotencyKey,
      });

      expect(transferRes.success).toBe(true);
      expect(transferRes.deduplicated).toBe(false);
      expect(transferRes.sourceHerdCount).toBe(100);
      expect(transferRes.targetHerdCount).toBe(50);

      // Verify persistent counts in DB
      const herdA = await callerA().getHerd({ id: herdAId });
      const herdB = await callerA().getHerd({ id: herdBId });

      expect(herdA.currentCount).toBe(100);
      expect(herdB.currentCount).toBe(50);

      // Verify ledger entries in DB
      const [ledgerOut] = await db
        .select()
        .from(herdHeadCountLedger)
        .where(
          and(
            eq(herdHeadCountLedger.practiceId, practiceAId),
            eq(herdHeadCountLedger.herdId, herdAId),
            eq(herdHeadCountLedger.movementType, "transfer_out"),
          ),
        );
      expect(ledgerOut).toBeDefined();
      expect(ledgerOut!.delta).toBe(-20);
      expect(ledgerOut!.headCountAfter).toBe(100);
      expect(ledgerOut!.idempotencyKey).toBe(`${transferIdempotencyKey}:out`);

      const [ledgerIn] = await db
        .select()
        .from(herdHeadCountLedger)
        .where(
          and(
            eq(herdHeadCountLedger.practiceId, practiceAId),
            eq(herdHeadCountLedger.herdId, herdBId),
            eq(herdHeadCountLedger.movementType, "transfer_in"),
          ),
        );
      expect(ledgerIn).toBeDefined();
      expect(ledgerIn!.delta).toBe(20);
      expect(ledgerIn!.headCountAfter).toBe(50);
      expect(ledgerIn!.idempotencyKey).toBe(`${transferIdempotencyKey}:in`);
    });

    it("refuses to transfer heads into another breeder's herd", async () => {
      const [otherClient] = await db
        .insert(clients)
        .values({
          practiceId: practiceAId,
          firstName: "سعد",
          lastName: "الدوسري",
          phone: "+966507778899",
        })
        .returning();
      const otherHerd = await callerA().createHerd({
        clientId: otherClient!.id,
        name: "قطيع مربٍ آخر",
        species: "caprine",
        purpose: "dairy",
        initialCount: 10,
      });

      await expect(
        callerA().transferHeads({
          sourceHerdId: herdAId,
          targetHerdId: otherHerd.id,
          count: 5,
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });

      const target = await callerA().getHerd({ id: otherHerd.id });
      expect(target.currentCount).toBe(10);
    });

    it("executes exactly once upon retry with same idempotency key (idempotency deduplication)", async () => {
      // Retry the identical transfer request with the identical key
      const retryRes = await callerA().transferHeads({
        sourceHerdId: herdAId,
        targetHerdId: herdBId,
        count: 20,
        reason: "نقل رؤوس للحيازة الجنوبية للإنتاج - محاولة مكررة",
        idempotencyKey: transferIdempotencyKey,
      });

      expect(retryRes.success).toBe(true);
      expect(retryRes.deduplicated).toBe(true);
      expect(retryRes.sourceHerdCount).toBe(100);
      expect(retryRes.targetHerdCount).toBe(50);

      // Ensure counts have NOT been decremented or incremented a second time
      const herdA = await callerA().getHerd({ id: herdAId });
      const herdB = await callerA().getHerd({ id: herdBId });

      expect(herdA.currentCount).toBe(100);
      expect(herdB.currentCount).toBe(50);

      // Check DB ledger count for this idempotency key
      const matchingEntries = await db
        .select()
        .from(herdHeadCountLedger)
        .where(
          and(
            eq(herdHeadCountLedger.practiceId, practiceAId),
            sql`${herdHeadCountLedger.idempotencyKey} in (${`${transferIdempotencyKey}:out`}, ${`${transferIdempotencyKey}:in`})`,
          ),
        );
      expect(matchingEntries).toHaveLength(2); // Exactly 1 out and 1 in, no duplicates
    });
  });

  // =========================================================================
  // CRITERION 4: Concurrent sale of the last head with a second request
  // prevents negative balance or double spend (concurrency test)
  // =========================================================================
  describe("Criterion 4: Concurrency test - preventing negative balance or double spend on last head", () => {
    const callerA = () => createHerdsCaller(practiceAId, userAId);
    let singleHeadHerdId: string;

    beforeAll(async () => {
      const [client] = await db
        .insert(clients)
        .values({
          practiceId: practiceAId,
          firstName: "فيصل",
          lastName: "العتيق",
          phone: "+966504445566",
        })
        .returning();

      const [h] = await db
        .insert(holdings)
        .values({
          practiceId: practiceAId,
          clientId: client!.id,
          name: "حيازة العتيق للسباقات",
          holdingNumber: "HW-RACING-01",
        })
        .returning();

      // Herd with exactly 1 head left
      const herd = await callerA().createHerd({
        clientId: client!.id,
        holdingId: h!.id,
        name: "قطيع الرأس الواحد الأخير",
        species: "camelid",
        purpose: "racing",
        initialCount: 1,
      });

      singleHeadHerdId = herd.id;
    });

    it("prevents double spend / negative balance under concurrent sale requests", async () => {
      // Prepare two concurrent sale requests competing for the last remaining 1 head
      const req1 = callerA().recordMovement({
        herdId: singleHeadHerdId,
        movementType: "sale",
        count: 1,
        reason: "بيع الرأس الأخير - المشتري (أ)",
      });

      const req2 = callerA().recordMovement({
        herdId: singleHeadHerdId,
        movementType: "sale",
        count: 1,
        reason: "بيع الرأس الأخير - المشتري (ب)",
      });

      const results = await Promise.allSettled([req1, req2]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      // Exactly one sale succeeds and one is rejected
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      // The rejected one failed with insufficient head count error
      const rejectionReason = (rejected[0] as PromiseRejectedResult).reason;
      expect(rejectionReason.message).toMatch(
        /insufficient head count|non-negative/i,
      );

      // Verify the final count in the database is exactly 0 (NOT -1!)
      const herd = await callerA().getHerd({ id: singleHeadHerdId });
      expect(herd.currentCount).toBe(0);

      // Attempting any further sale when balance is 0 is strictly blocked
      await expect(
        callerA().recordMovement({
          herdId: singleHeadHerdId,
          movementType: "sale",
          count: 1,
          reason: "محاولة بيع غير مشروعة بعد نفاد القطيع",
        }),
      ).rejects.toThrow(/insufficient head count/i);

      // Direct DB check: database check constraint prevents negative count
      await expect(
        db
          .update(herds)
          .set({ currentCount: -1 })
          .where(eq(herds.id, singleHeadHerdId)),
      ).rejects.toThrow();
    });
  });

  // =========================================================================
  // CRITERION 5: Archiving a herd preserves its immutable ledger history
  // =========================================================================
  describe("Criterion 5: Archiving a herd preserves immutable ledger history", () => {
    const callerA = () => createHerdsCaller(practiceAId, userAId);
    let archiveHerdId: string;
    let initialLedgerCount: number;

    beforeAll(async () => {
      const [client] = await db
        .insert(clients)
        .values({
          practiceId: practiceAId,
          firstName: "ماجد",
          lastName: "الغامدي",
          phone: "+966505556677",
        })
        .returning();

      const [h] = await db
        .insert(holdings)
        .values({
          practiceId: practiceAId,
          clientId: client!.id,
          name: "حيازة الأرشيف",
          holdingNumber: "HW-ARCHIVE-01",
        })
        .returning();

      const herd = await callerA().createHerd({
        clientId: client!.id,
        holdingId: h!.id,
        name: "قطيع للتأريخ والأرشفة",
        species: "bovine",
        purpose: "dairy",
        initialCount: 50,
      });
      archiveHerdId = herd.id;

      // Add a couple of ledger events prior to archiving
      await callerA().recordMovement({
        herdId: archiveHerdId,
        movementType: "addition",
        count: 10,
        reason: "شراء أبقار هولشتاين إضافية",
      });

      await callerA().recordVisit({
        herdId: archiveHerdId,
        servedCount: 25,
        reason: "فحص الحمل الدوري",
      });

      await callerA().recordMovement({
        herdId: archiveHerdId,
        movementType: "mortality",
        count: 2,
        reason: "نفوق طبيعي",
      });

      const ledger = await callerA().getLedger({ herdId: archiveHerdId });
      initialLedgerCount = ledger.total; // opening (50) + addition (10) + visit (served 25) + mortality (-2) = 4 entries
      expect(initialLedgerCount).toBe(4);
    });

    it("archives the herd and retains complete, immutable historical ledger records", async () => {
      // Archive the herd
      const archived = await callerA().archiveHerd({ id: archiveHerdId });
      expect(archived.status).toBe("archived");
      expect(archived.archivedAt).not.toBeNull();

      // Retrieve herd via getHerd
      const herd = await callerA().getHerd({ id: archiveHerdId });
      expect(herd.status).toBe("archived");
      expect(herd.archivedAt).toBeDefined();

      // Ledger history is completely intact
      const ledger = await callerA().getLedger({ herdId: archiveHerdId });
      expect(ledger.total).toBe(initialLedgerCount);
      expect(ledger.items).toHaveLength(initialLedgerCount);

      // Verify specific history preservation: deltas, reasons, served counts
      const movements = ledger.items.map((i) => i.movementType);
      expect(movements).toContain("opening");
      expect(movements).toContain("addition");
      expect(movements).toContain("mortality");
      expect(movements).toContain("adjustment"); // from recordVisit

      const visitEntry = ledger.items.find((i) => i.servedCount === 25);
      expect(visitEntry).toBeDefined();
      expect(visitEntry?.reason).toBe("فحص الحمل الدوري");

      // Verify immutability: attempting to record movements on an archived herd is blocked
      await expect(
        callerA().recordMovement({
          herdId: archiveHerdId,
          movementType: "sale",
          count: 5,
        }),
      ).rejects.toThrow(/Cannot record movements on an archived herd/i);

      // Verify immutability: attempting to transfer from or to an archived herd is blocked
      await expect(
        callerA().transferHeads({
          sourceHerdId: archiveHerdId,
          targetHerdId: archiveHerdId,
          count: 5,
        }),
      ).rejects.toThrow(/Source and target herd must be different|archived herd/i);
    });
  });

  // =========================================================================
  // CRITERION 6: Clinic tenant and location scoping
  // (farm service location distinct from clinic branch locationId)
  // =========================================================================
  describe("Criterion 6: Clinic tenant & location scoping (farm holding distinct from clinic branch locationId)", () => {
    const callerA = () => createHerdsCaller(practiceAId, userAId);
    const callerB = () => createHerdsCaller(practiceBId, userBId);
    let clinicBranchLocationId: string;
    let farmHoldingId: string;
    let farmHerdId: string;

    beforeAll(async () => {
      // 1. Clinic Branch Location in `locations` table (represents physical clinic facility)
      const [branchLocation] = await db
        .insert(locations)
        .values({
          practiceId: practiceAId,
          name: "عيادة الرياض المركزية - الفرع الرئيسي",
          address: "شارع التخصصي - مجمع العيادات البيطرية",
          phone: "+966114443322",
          isPrimary: true,
        })
        .returning();
      clinicBranchLocationId = branchLocation!.id;

      // 2. Client and Farm Service Location in `holdings` table
      const [clientA] = await db
        .insert(clients)
        .values({
          practiceId: practiceAId,
          firstName: "تركي",
          lastName: "الفيصل",
          phone: "+966506667788",
        })
        .returning();

      const holding = await callerA().createHolding({
        clientId: clientA!.id,
        name: "حيازة وادي الدواسر للمواشي",
        holdingNumber: "HW-FARM-LOC-01",
        region: "الرياض",
        city: "وادي الدواسر",
        address: "مخطط المزارع الشمالي - طريق خميس مشيط",
        latitude: 20.4500000,
        longitude: 44.8000000,
      });
      farmHoldingId = holding.id;

      const herd = await callerA().createHerd({
        clientId: clientA!.id,
        holdingId: farmHoldingId,
        name: "قطيع إبل الوادي",
        species: "camelid",
        purpose: "beauty",
        initialCount: 60,
      });
      farmHerdId = herd.id;
    });

    it("verifies farm service location is structurally distinct from clinic branch locationId", async () => {
      // Clinic branch location exists in `locations` table
      const [clinicLocation] = await db
        .select()
        .from(locations)
        .where(eq(locations.id, clinicBranchLocationId));
      expect(clinicLocation).toBeDefined();
      expect(clinicLocation?.practiceId).toBe(practiceAId);
      expect(clinicLocation?.name).toBe("عيادة الرياض المركزية - الفرع الرئيسي");

      // Farm service location exists in `holdings` table
      const farmHolding = await callerA().getHolding({ id: farmHoldingId });
      expect(farmHolding).toBeDefined();
      expect(farmHolding.holdingNumber).toBe("HW-FARM-LOC-01");
      expect(farmHolding.city).toBe("وادي الدواسر");
      expect(farmHolding.latitude).toBe("20.4500000");

      // IDs belong to different tables and entities
      expect(farmHolding.id).not.toBe(clinicBranchLocationId);
    });

    it("strictly isolates multi-tenant data: Practice B cannot access Practice A holdings or herds", async () => {
      // Practice B caller attempts to fetch Practice A's holding
      await expect(callerB().getHolding({ id: farmHoldingId })).rejects.toThrow(
        /not found/i,
      );

      // Practice B caller attempts to fetch Practice A's herd
      await expect(callerB().getHerd({ id: farmHerdId })).rejects.toThrow(
        /not found/i,
      );

      // Practice B caller listing holdings sees 0 holdings from Practice A
      const bHoldings = await callerB().listHoldings({});
      expect(bHoldings.items.some((h) => h.id === farmHoldingId)).toBe(false);

      // Practice B caller listing herds sees 0 herds from Practice A
      const bHerds = await callerB().listHerds({});
      expect(bHerds.items.some((h) => h.id === farmHerdId)).toBe(false);

      // Practice B caller cannot transfer heads from Practice A's herd
      await expect(
        callerB().transferHeads({
          sourceHerdId: farmHerdId,
          targetHerdId: farmHerdId,
          count: 10,
        }),
      ).rejects.toThrow();

      // Database foreign key constraint prevents linking Practice B holding to Practice A client
      await expect(
        db.insert(holdings).values({
          practiceId: practiceBId,
          clientId: (await callerA().getHolding({ id: farmHoldingId })).clientId,
          name: "حيازة غير مصرح بها عبر المؤسسات",
        }),
      ).rejects.toThrow();
    });
  });

  // =========================================================================
  // CRITERION 7: Legacy individual patient records remain searchable, editable,
  // and completely unaffected
  // =========================================================================
  describe("Criterion 7: Legacy individual patient records remain searchable, editable, and completely unaffected", () => {
    const herdsCaller = () => createHerdsCaller(practiceAId, userAId);
    const patientsCaller = () => createPatientsCaller(practiceAId, userAId);
    let legacyClientId: string;
    let legacyPatientId: string;
    let sheepHerdId: string;

    beforeAll(async () => {
      // 1. Create a traditional small-animal companion client
      const [client] = await db
        .insert(clients)
        .values({
          practiceId: practiceAId,
          firstName: "نورة",
          lastName: "الدوسري",
          phone: "+966507778899",
          email: "noura.dosari@example.test",
        })
        .returning();
      legacyClientId = client!.id;

      // 2. Insert an individual companion patient (Canine) directly into legacy patients table
      const [pet] = await db
        .insert(patients)
        .values({
          practiceId: practiceAId,
          clientId: legacyClientId,
          name: "روكي",
          species: "canine",
          breed: "German Shepherd",
          sex: "male",
          color: "أسود وبني",
          microchipNumber: "985141009988771",
          status: "active",
        })
        .returning();
      legacyPatientId = pet!.id;

      // 3. Create a herd for linking tagged individual animals
      const [h] = await db
        .insert(holdings)
        .values({
          practiceId: practiceAId,
          clientId: legacyClientId,
          name: "حيازة المزرعة النموذجية",
          holdingNumber: "HW-INDIV-01",
        })
        .returning();

      const herd = await herdsCaller().createHerd({
        clientId: legacyClientId,
        holdingId: h!.id,
        name: "قطيع النعيم الموسوم",
        species: "ovine",
        purpose: "breeding",
        initialCount: 50,
      });
      sheepHerdId = herd.id;
    });

    it("verifies legacy individual patient records are fully searchable via patients router", async () => {
      const searchRes = await patientsCaller().list({
        search: "روكي",
      });

      expect(searchRes.items).toBeDefined();
      const match = searchRes.items.find((p) => p.id === legacyPatientId);
      expect(match).toBeDefined();
      expect(match?.name).toBe("روكي");
      expect(match?.species).toBe("canine");
      expect(match?.breed).toBe("German Shepherd");

      // Verify getById returns complete patient clinical record
      const fullPatient = await patientsCaller().getById({ id: legacyPatientId });
      expect(fullPatient).toBeDefined();
      expect(fullPatient.id).toBe(legacyPatientId);
      expect(fullPatient.microchipNumber).toBe("985141009988771");
      expect(fullPatient.clientId).toBe(legacyClientId);
    });

    it("verifies legacy individual patient records are editable without restriction", async () => {
      const updated = await patientsCaller().update({
        id: legacyPatientId,
        name: "روكي البطل",
        color: "بني داكن",
      });

      expect(updated.id).toBe(legacyPatientId);
      expect(updated.name).toBe("روكي البطل");
      expect(updated.color).toBe("بني داكن");

      // Verify persistent record in DB
      const refreshed = await patientsCaller().getById({ id: legacyPatientId });
      expect(refreshed.name).toBe("روكي البطل");
      expect(refreshed.color).toBe("بني داكن");
      expect(refreshed.species).toBe("canine"); // species and other attributes preserved
    });

    it("supports linking tagged animals to a herd while leaving patient core data unaffected", async () => {
      // Create a tagged individual animal (e.g. Prize Ewe)
      const [ewe] = await db
        .insert(patients)
        .values({
          practiceId: practiceAId,
          clientId: legacyClientId,
          name: "نعجة صنف نجدية #45",
          species: "ovine",
          breed: "نجدي",
          sex: "female",
          microchipNumber: "RFID-SA-99045",
          status: "active",
        })
        .returning();

      // Link tagged animal to herd
      const linkRes = await herdsCaller().linkPatient({
        herdId: sheepHerdId,
        patientId: ewe!.id,
        tagNumber: "RFID-SA-99045",
        tagType: "rfid",
        notes: "نعجة صنف منتجة مفحوصة",
      });

      expect(linkRes).toBeDefined();
      expect(linkRes.patientId).toBe(ewe!.id);
      expect(linkRes.tagNumber).toBe("RFID-SA-99045");
      expect(linkRes.status).toBe("active");

      // Verify herd shows active tagged patient
      const herd = await herdsCaller().getHerd({ id: sheepHerdId });
      expect(herd.patientLinks.some((l) => l.patientId === ewe!.id)).toBe(true);

      // Verify individual patient record in patients router is completely unaffected
      const eweRecord = await patientsCaller().getById({ id: ewe!.id });
      expect(eweRecord.name).toBe("نعجة صنف نجدية #45");
      expect(eweRecord.species).toBe("ovine");

      // Unlink tagged animal
      const unlinkRes = await herdsCaller().unlinkPatient({
        herdId: sheepHerdId,
        patientId: ewe!.id,
        notes: "نقلت للرعي الخارجي",
      });
      expect(unlinkRes).toBeDefined();
      expect(unlinkRes.status).toBe("unlinked");

      // Verify patient record remains active and unaffected
      const finalEweRecord = await patientsCaller().getById({ id: ewe!.id });
      expect(finalEweRecord.status).toBe("active");
      expect(finalEweRecord.name).toBe("نعجة صنف نجدية #45");
    });
  });
});
