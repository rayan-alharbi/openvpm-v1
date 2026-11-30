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
  herds,
  holdings,
  locations,
  practices,
  users,
} from "@openpims/db";
import { herdsRouter } from "../routers/herds";
import { dataRouter } from "../routers/data";

vi.mock("@/lib/webhook-dispatcher", () => ({
  dispatchWebhookEvent: vi.fn(async () => undefined),
}));

vi.mock("@/lib/audit", () => ({
  recordAuditLog: vi.fn(async () => undefined),
}));

const connectionUrl =
  process.env.DATABASE_URL?.trim() ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

describe("Saudi Livestock CSV Import Test Suite", () => {
  let pgSql: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  // Practice A (Primary Test Clinic)
  const practiceAId = randomUUID();
  const userAId = randomUUID();
  let locationAId: string;

  // Practice B (Cross-Tenant Boundary Clinic)
  const practiceBId = randomUUID();
  const userBId = randomUUID();
  let locationBId: string;

  function createHerdsCaller(
    practiceId: string,
    userId: string,
    role = "admin",
  ) {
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

  function createDataCaller(
    practiceId: string,
    userId: string,
    role = "admin",
  ) {
    const session = {
      user: {
        id: userId,
        email: `${role}-${practiceId.slice(0, 8)}@example.test`,
        name: "Test Admin",
        role,
        practiceId,
      },
    };
    return dataRouter.createCaller({
      db,
      session,
      user: session.user,
      practiceId,
    } as any);
  }

  beforeAll(async () => {
    pgSql = postgres(connectionUrl, { max: 10 });
    db = drizzle(pgSql, { schema });

    // Initialize Practice A & B
    await db.insert(practices).values([
      {
        id: practiceAId,
        name: "Al-Rehab Livestock Center",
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

    // Insert locations
    const [locA] = await db
      .insert(locations)
      .values({
        practiceId: practiceAId,
        name: "Al-Kharj Main Branch",
        isPrimary: true,
      })
      .returning();
    locationAId = locA!.id;

    const [locB] = await db
      .insert(locations)
      .values({
        practiceId: practiceBId,
        name: "Riyadh North Branch",
        isPrimary: true,
      })
      .returning();
    locationBId = locB!.id;
  });

  afterAll(async () => {
    await pgSql.end({ timeout: 5 });
  });

  // =========================================================================
  // 1. BREEDERS CSV IMPORT (مربين)
  // =========================================================================
  describe("Breeders Import", () => {
    const caller = () => createDataCaller(practiceAId, userAId);

    const breedersCsv = [
      "first_name,last_name,phone,national_id,breeder_type,agricultural_registry_number,city",
      "فهد,العتيبي,+966501112233,1083928172,individual,AGRI-2024-8831,الرياض",
      "شركة الأنعام,للتجارة,+966555112233,2010382910,commercial_entity,AGRI-2024-9912,الخرج",
    ].join("\n");

    it("rejects herd-router bulk imports and the sample migration for non-admin staff", async () => {
      const tech = createHerdsCaller(practiceAId, userAId, "technician");
      await expect(
        tech.importBreedersCsv({ csv: breedersCsv, dryRun: true }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        tech.importLivestockCsv({ csv: breedersCsv, dryRun: true }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(tech.executeMigration(undefined)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });

    it("previews breeders import in dryRun without writing to database", async () => {
      const res = await caller().importBreedersCsv({
        csv: breedersCsv,
        dryRun: true,
      });

      expect(Boolean(res.dryRun)).toBe(true);
      if ("previewToken" in res) {
        expect(res.previewToken).toBeDefined();
        expect(res.total).toBe(2);
        expect(res.willInsert).toBe(2);
        expect(res.duplicates).toBe(0);
        expect(res.batches.length).toBeGreaterThanOrEqual(1);
      }

      // Verify no records inserted yet
      const [client] = await db
        .select()
        .from(clients)
        .where(
          and(
            eq(clients.practiceId, practiceAId),
            eq(clients.phone, "+966501112233"),
          ),
        );
      expect(client).toBeUndefined();
    });

    it("commits breeders and creates client + breederProfile records", async () => {
      const res = await caller().importBreedersCsv({
        csv: breedersCsv,
        dryRun: false,
      });

      if ("imported" in res) {
        expect(res.imported).toBe(2);
        expect(res.duplicates).toBe(0);
      }

      const [client] = await db
        .select()
        .from(clients)
        .where(
          and(
            eq(clients.practiceId, practiceAId),
            eq(clients.phone, "+966501112233"),
          ),
        );
      expect(client).toBeDefined();
      expect(client!.firstName).toBe("فهد");

      const [profile] = await db
        .select()
        .from(breederProfiles)
        .where(
          and(
            eq(breederProfiles.practiceId, practiceAId),
            eq(breederProfiles.clientId, client!.id),
          ),
        );
      expect(profile).toBeDefined();
      expect(profile!.nationalId).toBe("1083928172");
      expect(profile!.breederType).toBe("individual");
      expect(profile!.agriculturalRegistryNumber).toBe("AGRI-2024-8831");
    });

    it("idempotently skips duplicates on re-running the same breeders CSV", async () => {
      const res = await caller().importBreedersCsv({
        csv: breedersCsv,
        dryRun: false,
      });

      if ("imported" in res) {
        expect(res.imported).toBe(0);
        expect(res.duplicates).toBe(2);
      }

      // Check count didn't double
      const clientCount = await db
        .select({ count: sql<number>`count(*)` })
        .from(clients)
        .where(
          and(
            eq(clients.practiceId, practiceAId),
            eq(clients.phone, "+966501112233"),
          ),
        );
      expect(Number(clientCount[0]!.count)).toBe(1);
    });

    it("rejects invalid Saudi national ID", async () => {
      const invalidCsv = [
        "first_name,last_name,phone,national_id",
        "صالح,الغامدي,+966509998877,3999999999", // Invalid: must start with 1 or 2
      ].join("\n");

      const res = await caller().importBreedersCsv({
        csv: invalidCsv,
        dryRun: true,
      });

      expect(res.errors.length).toBeGreaterThan(0);
      expect(res.errors[0]).toContain("Invalid Saudi National ID");
    });

    it("supports Arabic headers and Arabic-Indic digits", async () => {
      const arabicCsv = [
        "الاسم الأول,اسم العائلة,الجوال,رقم الهوية,نوع المربي",
        "تركي,العتيبي,+966502233445,١٠٩٨٧٦٥٤٣٢,فرد",
      ].join("\n");

      const res = await caller().importBreedersCsv({
        csv: arabicCsv,
        dryRun: false,
      });

      if ("imported" in res) {
        expect(res.imported).toBe(1);
      }

      const [profile] = await db
        .select()
        .from(breederProfiles)
        .where(
          and(
            eq(breederProfiles.practiceId, practiceAId),
            eq(breederProfiles.nationalId, "1098765432"),
          ),
        );
      expect(profile).toBeDefined();
      expect(profile!.breederType).toBe("individual");
    });
  });

  // =========================================================================
  // 2. HOLDINGS CSV IMPORT (حيازات)
  // =========================================================================
  describe("Holdings Import", () => {
    const caller = () => createDataCaller(practiceAId, userAId);

    const holdingsCsv = [
      "name,holding_number,region,city,national_id",
      "حيازة الخالدية للأغنام,HW-99281,الرياض,الخرج,1083928172",
      "حيازة الصمان للإبل,HW-44102,الرياض,رماح,1083928172",
    ].join("\n");

    it("previews holdings linking to breeder client by nationalId in dryRun", async () => {
      const res = await caller().importHoldingsCsv({
        csv: holdingsCsv,
        dryRun: true,
      });

      expect(Boolean(res.dryRun)).toBe(true);
      if ("willInsert" in res) {
        expect(res.willInsert).toBe(2);
        expect(res.duplicates).toBe(0);
      }
    });

    it("commits holdings linking correctly to client and practice", async () => {
      const res = await caller().importHoldingsCsv({
        csv: holdingsCsv,
        dryRun: false,
      });

      if ("imported" in res) {
        expect(res.imported).toBe(2);
      }

      const [holding] = await db
        .select()
        .from(holdings)
        .where(
          and(
            eq(holdings.practiceId, practiceAId),
            eq(holdings.holdingNumber, "HW-99281"),
          ),
        );
      expect(holding).toBeDefined();
      expect(holding!.city).toBe("الخرج");
      expect(holding!.name).toBe("حيازة الخالدية للأغنام");
    });

    it("idempotently handles re-submitting holdings CSV without duplication", async () => {
      const res = await caller().importHoldingsCsv({
        csv: holdingsCsv,
        dryRun: false,
      });

      if ("imported" in res) {
        expect(res.imported).toBe(0);
        expect(res.duplicates).toBe(2);
      }

      const holdingCount = await db
        .select({ count: sql<number>`count(*)` })
        .from(holdings)
        .where(
          and(
            eq(holdings.practiceId, practiceAId),
            eq(holdings.holdingNumber, "HW-99281"),
          ),
        );
      expect(Number(holdingCount[0]!.count)).toBe(1);
    });

    it("reports error when client reference does not exist", async () => {
      const unlinkedHoldingCsv = [
        "name,holding_number,national_id",
        "حيازة مجهولة,HW-99999,1999999999",
      ].join("\n");

      const res = await caller().importHoldingsCsv({
        csv: unlinkedHoldingCsv,
        dryRun: true,
      });

      expect(res.errors.length).toBeGreaterThan(0);
      expect(res.errors[0]).toContain("No registered breeder or client found");
    });
  });

  // =========================================================================
  // 3. HERDS CSV IMPORT (قطعان)
  // =========================================================================
  describe("Herds Import", () => {
    const caller = () => createHerdsCaller(practiceAId, userAId);

    const herdsCsv = [
      "name,species,purpose,holding_number,count,mewa_number",
      "قطيع النعيم الأصيل,ovine,breeding,HW-99281,120,MEWA-HERD-7712",
      "قطيع الإبل المجاهيم,camelid,beauty,HW-44102,45,MEWA-CAMEL-0091",
    ].join("\n");

    it("previews herds linked to holdings in dryRun", async () => {
      const res = await caller().importHerdsCsv({
        csv: herdsCsv,
        dryRun: true,
      });

      expect(Boolean(res.dryRun)).toBe(true);
      if ("willInsert" in res) {
        expect(res.willInsert).toBe(2);
      }
    });

    it("commits herds and records opening ledger movement", async () => {
      const res = await caller().importHerdsCsv({
        csv: herdsCsv,
        dryRun: false,
      });

      if ("imported" in res) {
        expect(res.imported).toBe(2);
      }

      const [herd] = await db
        .select()
        .from(herds)
        .where(
          and(
            eq(herds.practiceId, practiceAId),
            eq(herds.name, "قطيع النعيم الأصيل"),
          ),
        );
      expect(herd).toBeDefined();
      expect(herd!.species).toBe("ovine");
      expect(herd!.currentCount).toBe(120);

      // Verify MEWA Identifier
      const [ident] = await db
        .select()
        .from(herdIdentifiers)
        .where(
          and(
            eq(herdIdentifiers.practiceId, practiceAId),
            eq(herdIdentifiers.herdId, herd!.id),
          ),
        );
      expect(ident).toBeDefined();
      expect(ident!.identifierValue).toBe("MEWA-HERD-7712");

      // Verify Opening Movement in Ledger
      const [ledger] = await db
        .select()
        .from(herdHeadCountLedger)
        .where(
          and(
            eq(herdHeadCountLedger.practiceId, practiceAId),
            eq(herdHeadCountLedger.herdId, herd!.id),
            eq(herdHeadCountLedger.movementType, "opening"),
          ),
        );
      expect(ledger).toBeDefined();
      expect(ledger!.headCountAfter).toBe(120);
      expect(ledger!.delta).toBe(120);
    });

    it("idempotently handles re-submitting herds CSV without duplicating herds or movements", async () => {
      const res = await caller().importHerdsCsv({
        csv: herdsCsv,
        dryRun: false,
      });

      if ("imported" in res) {
        expect(res.imported).toBe(0);
        expect(res.duplicates).toBe(2);
      }

      // Verify herd count has NOT inflated (must still be 120, not 240!)
      const [herd] = await db
        .select()
        .from(herds)
        .where(
          and(
            eq(herds.practiceId, practiceAId),
            eq(herds.name, "قطيع النعيم الأصيل"),
          ),
        );
      expect(herd!.currentCount).toBe(120);

      // Verify only 1 opening ledger entry exists
      const ledgerCount = await db
        .select({ count: sql<number>`count(*)` })
        .from(herdHeadCountLedger)
        .where(
          and(
            eq(herdHeadCountLedger.practiceId, practiceAId),
            eq(herdHeadCountLedger.herdId, herd!.id),
            eq(herdHeadCountLedger.movementType, "opening"),
          ),
        );
      expect(Number(ledgerCount[0]!.count)).toBe(1);
    });
  });

  // =========================================================================
  // 4. OPENING COUNTS CSV IMPORT (العدد الافتتاحي)
  // =========================================================================
  describe("Opening Counts Import & Idempotency", () => {
    const caller = () => createHerdsCaller(practiceAId, userAId);

    it("previews opening count reconciliation in dryRun", async () => {
      const countsCsv = [
        "herd_identifier,head_count,reason",
        "MEWA-HERD-7712,120,تأكيد الرصيد الافتتاحي",
      ].join("\n");

      const res = await caller().importOpeningCountsCsv({
        csv: countsCsv,
        dryRun: true,
      });

      expect(Boolean(res.dryRun)).toBe(true);
      if ("duplicates" in res) {
        // Because herd already has opening count 120, this is recognized as exact duplicate
        expect(res.duplicates).toBe(1);
      }
    });

    it("detects exact duplicate opening count without creating ledger records or inflating head count", async () => {
      const countsCsv = [
        "herd_identifier,head_count,reason",
        "MEWA-HERD-7712,120,إعادة إرسال الرصيد",
      ].join("\n");

      const res = await caller().importOpeningCountsCsv({
        csv: countsCsv,
        dryRun: false,
      });

      if ("imported" in res) {
        expect(res.imported).toBe(0);
        expect(res.duplicates).toBe(1);
      }

      const [herd] = await db
        .select()
        .from(herds)
        .where(
          and(
            eq(herds.practiceId, practiceAId),
            eq(herds.name, "قطيع النعيم الأصيل"),
          ),
        );
      expect(herd!.currentCount).toBe(120); // No inflation!
    });

    it("reconciles opening count to new number without double-adding", async () => {
      // Suppose opening count is corrected to 135 (e.g. 15 were missing from initial survey)
      const correctedCsv = [
        "herd_identifier,head_count,reason",
        "MEWA-HERD-7712,135,تصحيح الرصيد الافتتاحي بعد الجرد الفعلي",
      ].join("\n");

      const res = await caller().importOpeningCountsCsv({
        csv: correctedCsv,
        dryRun: false,
      });

      if ("reconciled" in res) {
        expect(res.reconciled).toBe(1);
        expect(res.imported).toBe(0);
      }

      // Check that currentCount was updated to 135 (NOT 120 + 135 = 255!)
      const [herd] = await db
        .select()
        .from(herds)
        .where(
          and(
            eq(herds.practiceId, practiceAId),
            eq(herds.name, "قطيع النعيم الأصيل"),
          ),
        );
      expect(herd!.currentCount).toBe(135);

      // Verify still only 1 opening ledger record exists
      const ledgerCount = await db
        .select({ count: sql<number>`count(*)` })
        .from(herdHeadCountLedger)
        .where(
          and(
            eq(herdHeadCountLedger.practiceId, practiceAId),
            eq(herdHeadCountLedger.herdId, herd!.id),
            eq(herdHeadCountLedger.movementType, "opening"),
          ),
        );
      expect(Number(ledgerCount[0]!.count)).toBe(1);
    });
  });

  // =========================================================================
  // 5. MULTI-TENANT SECURITY & BRANCH PERMISSIONS
  // =========================================================================
  describe("Multi-tenant Security & Branch Permissions", () => {
    it("rejects import with foreign branch locationId belonging to another practice", async () => {
      const callerA = createDataCaller(practiceAId, userAId);

      const csv = [
        "first_name,last_name,phone,national_id",
        "سلطان,الدوسري,+966504445566,1044455667",
      ].join("\n");

      // Attempting to import into Practice A with locationBId (which belongs to Practice B)
      await expect(
        callerA.importBreedersCsv({
          csv,
          locationId: locationBId,
          dryRun: false,
        }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });

    it("rejects access when referencing foreign client belonging to Practice B", async () => {
      // Create a client in Practice B
      const [clientB] = await db
        .insert(clients)
        .values({
          practiceId: practiceBId,
          firstName: "بدر",
          lastName: "المطيري",
          phone: "+966509911223",
          city: "الرياض",
        })
        .returning();

      const callerA = createDataCaller(practiceAId, userAId);
      const csv = [
        "name,holding_number,client_id",
        `حيازة غير شرعية,HW-00000,${clientB!.id}`,
      ].join("\n");

      await expect(
        callerA.importHoldingsCsv({
          csv,
          dryRun: false,
        }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });

    it("rejects access when referencing foreign holding belonging to Practice B", async () => {
      // Create holding in Practice B
      const [clientB] = await db
        .select()
        .from(clients)
        .where(eq(clients.practiceId, practiceBId))
        .limit(1);

      const [holdingB] = await db
        .insert(holdings)
        .values({
          practiceId: practiceBId,
          clientId: clientB!.id,
          name: "مزرعة نجد ب",
          holdingNumber: "HW-B-001",
        })
        .returning();

      const callerA = createHerdsCaller(practiceAId, userAId);
      const csv = [
        "name,species,holding_id",
        `قطيع غير مصرح,ovine,${holdingB!.id}`,
      ].join("\n");

      await expect(
        callerA.importHerdsCsv({
          csv,
          dryRun: false,
        }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });

    it("rejects access when referencing foreign herd belonging to Practice B", async () => {
      const [holdingB] = await db
        .select()
        .from(holdings)
        .where(eq(holdings.practiceId, practiceBId))
        .limit(1);

      const [herdB] = await db
        .insert(herds)
        .values({
          practiceId: practiceBId,
          holdingId: holdingB!.id,
          clientId: holdingB!.clientId,
          name: "قطيع تجريبي ب",
          species: "caprine",
        })
        .returning();

      const callerA = createHerdsCaller(practiceAId, userAId);
      const csv = [
        "herd_id,head_count",
        `${herdB!.id},50`,
      ].join("\n");

      await expect(
        callerA.importOpeningCountsCsv({
          csv,
          dryRun: false,
        }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });
  });

  // =========================================================================
  // 6. BATCH PROCESSING & CHUNKING
  // =========================================================================
  describe("Batch Processing & Limits", () => {
    const caller = () => createDataCaller(practiceAId, userAId);

    it("processes rows in batches and returns detailed per-batch summaries", async () => {
      const fiveRowsCsv = [
        "first_name,last_name,phone,national_id",
        "مربي 1,الشهري,+966507000001,1070000001",
        "مربي 2,الشهري,+966507000002,1070000002",
        "مربي 3,الشهري,+966507000003,1070000003",
        "مربي 4,الشهري,+966507000004,1070000004",
        "مربي 5,الشهري,+966507000005,1070000005",
      ].join("\n");

      const res = await caller().importBreedersCsv({
        csv: fiveRowsCsv,
        batchSize: 2, // 5 rows chunked into sizes of 2 -> 3 batches (2, 2, 1)
        dryRun: false,
      });

      if ("batches" in res) {
        expect(res.batches.length).toBe(3);
        expect(res.batches[0]!.batchIndex).toBe(0);
        expect(res.batches[0]!.insertedCount).toBe(2);
        expect(res.batches[1]!.batchIndex).toBe(1);
        expect(res.batches[1]!.insertedCount).toBe(2);
        expect(res.batches[2]!.batchIndex).toBe(2);
        expect(res.batches[2]!.insertedCount).toBe(1);
      }
      if ("imported" in res) {
        expect(res.imported).toBe(5);
      }
    });
  });

  // =========================================================================
  // 7. UNIFIED LIVESTOCK CSV IMPORT (Full Dependency Order)
  // =========================================================================
  describe("Unified Livestock Import (importLivestockCsv)", () => {
    const caller = () => createHerdsCaller(practiceAId, userAId);

    it("handles unified import workflow cleanly in dependency order", async () => {
      // Flat multi-domain CSV
      const unifiedCsv = [
        "first_name,last_name,phone,national_id,holding_name,holding_number,herd_name,species,count",
        "منصور,الحربي,+966509988111,1099881112,حيازة القصيم النموذجية,HW-QAS-11,قطيع النجدي الفاخر,ovine,80",
      ].join("\n");

      // DryRun
      const dryRes = await caller().importLivestockCsv({
        csv: unifiedCsv,
        dryRun: true,
      });
      expect(Boolean(dryRes.dryRun)).toBe(true);

      // Commit
      const commitRes = await caller().importLivestockCsv({
        csv: unifiedCsv,
        dryRun: false,
      });
      if ("imported" in commitRes) {
        expect(commitRes.imported).toBeGreaterThanOrEqual(1);
      }

      // Re-run for idempotency check
      const retryRes = await caller().importLivestockCsv({
        csv: unifiedCsv,
        dryRun: false,
      });
      if ("imported" in retryRes) {
        expect(retryRes.imported).toBe(0);
        expect(retryRes.duplicates).toBeGreaterThanOrEqual(1);
      }
    });
  });
});
