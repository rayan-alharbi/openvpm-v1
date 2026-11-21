import "./env";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import * as schema from "./schema/index";
import {
  holdings,
  breederProfiles,
  herds,
  herdIdentifiers,
  herdHeadCountLedger,
  herdPatientLinks,
} from "./schema/herds";
import { practices } from "./schema/practices";
import { users } from "./schema/users";
import { clients } from "./schema/clients";
import { patients } from "./schema/patients";

const connectionUrl =
  process.env.DATABASE_URL?.trim() ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

const sql = postgres(connectionUrl, { max: 5 });
const db = drizzle(sql, { schema });

async function expectConstraintViolation(
  name: string,
  operation: () => Promise<unknown>,
  expectedErrorSubstring?: string,
): Promise<void> {
  try {
    await operation();
  } catch (err: any) {
    const rawError = [
      err?.message,
      err?.cause?.message,
      err?.cause?.constraint_name,
      err?.cause?.detail,
      err?.detail,
      err?.constraint,
    ]
      .filter(Boolean)
      .join(" ");

    if (
      expectedErrorSubstring &&
      !rawError.toLowerCase().includes(expectedErrorSubstring.toLowerCase())
    ) {
      throw new Error(
        `Expected ${name} to fail with substring "${expectedErrorSubstring}", but got: ${rawError}`,
      );
    }
    console.log(`  ✓ Successfully caught expected constraint violation: ${name}`);
    return;
  }
  throw new Error(`Expected constraint violation for ${name}, but operation succeeded`);
}

async function runTests() {
  console.log("=== Running Herd & Livestock Schema Verification Suite ===");
  console.log(`Target: ${connectionUrl.replace(/:[^:@]+@/, ":***@")}`);

  // Test Fixture IDs
  const practiceA = randomUUID();
  const practiceB = randomUUID();
  const userA = randomUUID();
  const clientA = randomUUID();
  const clientB = randomUUID(); // Belongs to Practice B for tenant boundary test
  const patientA = randomUUID();
  const holdingA1 = randomUUID();
  const holdingA2 = randomUUID();
  const herdA1 = randomUUID();
  const herdA2 = randomUUID();

  try {
    // 0. Setup Fixture Practices & Users
    console.log("\n[1/8] Setting up tenant test fixtures...");
    await db.insert(practices).values([
      { id: practiceA, name: "Saudi Livestock Practice A" },
      { id: practiceB, name: "Saudi Livestock Practice B" },
    ]);

    await db.insert(users).values({
      id: userA,
      email: `vet-${practiceA}@example.test`,
      passwordHash: "x",
      name: "Dr. Veterinarian",
      practiceId: practiceA,
      role: "veterinarian",
    });

    await db.insert(clients).values([
      {
        id: clientA,
        practiceId: practiceA,
        firstName: "Fahad",
        lastName: "Al-Otaibi",
        phone: "+966500000001",
      },
      {
        id: clientB,
        practiceId: practiceB,
        firstName: "Khalid",
        lastName: "Al-Harbi",
        phone: "+966500000002",
      },
    ]);

    await db.insert(patients).values({
      id: patientA,
      practiceId: practiceA,
      clientId: clientA,
      name: "Najdi Ram Alpha",
      species: "ovine",
    });

    console.log("  ✓ Fixtures initialized.");

    // 1. Verify Holdings
    console.log("\n[2/8] Verifying holdings (المزارع والحيازات)...");
    const [insertedHolding] = await db
      .insert(holdings)
      .values({
        id: holdingA1,
        practiceId: practiceA,
        clientId: clientA,
        name: "مزرعة الهدى للأغنام",
        holdingNumber: "MEWA-HOLD-12345",
        region: "Riyadh",
        city: "Al-Kharj",
        address: " طريق حرض، الخرج",
        latitude: "24.1500000",
        longitude: "47.3000000",
        contactName: "Fahad Al-Otaibi",
        contactPhone: "+966500000001",
        isPrimary: true,
        notes: "حيازة نموذجية مرخصة من وزارة البيئة والمياه والزراعة",
      })
      .returning();

    if (!insertedHolding || insertedHolding.holdingNumber !== "MEWA-HOLD-12345") {
      throw new Error("Failed to insert or retrieve holding");
    }
    console.log("  ✓ Inserted valid holding with MEWA number and coordinates.");

    // Cross-tenant test: Holding for Practice A referencing Client from Practice B
    await expectConstraintViolation(
      "holding cross-tenant client reference",
      async () => {
        await db.insert(holdings).values({
          practiceId: practiceA,
          clientId: clientB, // Practice B client!
          name: "Invalid Cross-Tenant Holding",
        });
      },
      "holdings_client_tenant_fk",
    );

    // Insert second holding for breeder
    await db.insert(holdings).values({
      id: holdingA2,
      practiceId: practiceA,
      clientId: clientA,
      name: "حيازة الوادي",
      holdingNumber: "MEWA-HOLD-99999",
      region: "Riyadh",
      city: "Diriyah",
      isPrimary: false,
    });
    console.log("  ✓ Inserted second holding for breeder.");

    // 2. Verify Breeder Profiles
    console.log("\n[3/8] Verifying breeder_profiles (الملفات التعريفية للمربين)...");
    const [insertedProfile] = await db
      .insert(breederProfiles)
      .values({
        practiceId: practiceA,
        clientId: clientA,
        breederType: "individual",
        nationalId: "1088776655",
        agriculturalRegistryNumber: "AGRI-998877",
        notes: "مربي أفراد معتمد",
      })
      .returning();

    if (
      !insertedProfile ||
      insertedProfile.nationalId !== "1088776655" ||
      insertedProfile.breederType !== "individual"
    ) {
      throw new Error("Failed to insert or verify breeder profile");
    }
    console.log("  ✓ Inserted breeder profile for individual.");

    // Unique constraint test: Duplicate breeder profile for same client
    await expectConstraintViolation(
      "duplicate breeder profile for same client in practice",
      async () => {
        await db.insert(breederProfiles).values({
          practiceId: practiceA,
          clientId: clientA,
          breederType: "commercial_entity",
          commercialRegistration: "1010101010",
        });
      },
      "breeder_profiles_practice_client_uq",
    );

    // Cross-tenant test: Breeder profile for Practice A referencing Client from Practice B
    await expectConstraintViolation(
      "breeder profile cross-tenant client reference",
      async () => {
        await db.insert(breederProfiles).values({
          practiceId: practiceA,
          clientId: clientB,
          breederType: "individual",
        });
      },
      "breeder_profiles_client_tenant_fk",
    );

    // 3. Verify Herds & Constraints
    console.log("\n[4/8] Verifying herds (القطعان والمجموعات)...");
    const [insertedHerd] = await db
      .insert(herds)
      .values({
        id: herdA1,
        practiceId: practiceA,
        holdingId: holdingA1,
        clientId: clientA,
        name: "قطيع النعيمي الرئيسي",
        species: "ovine",
        purpose: "meat",
        ageGroup: "adults",
        currentCount: 120,
        status: "active",
        notes: "120 رأس نعيمي أصيل",
      })
      .returning();

    if (
      !insertedHerd ||
      insertedHerd.currentCount !== 120 ||
      insertedHerd.species !== "ovine"
    ) {
      throw new Error("Failed to insert valid herd");
    }
    console.log("  ✓ Inserted herd of 120 head.");

    // Non-negative constraint test on currentCount: check >= 0
    await expectConstraintViolation(
      "herd negative currentCount",
      async () => {
        await db.insert(herds).values({
          practiceId: practiceA,
          holdingId: holdingA1,
          clientId: clientA,
          name: "Invalid Negative Herd",
          species: "caprine",
          currentCount: -5,
        });
      },
      "herds_current_count_check",
    );

    // Nullable currentCount test
    const [unknownCountHerd] = await db
      .insert(herds)
      .values({
        practiceId: practiceA,
        holdingId: holdingA1,
        clientId: clientA,
        name: "قطيع مجهول العدد مؤقتاً",
        species: "camelid",
        purpose: "dairy",
        currentCount: null, // Nullable
      })
      .returning();

    if (!unknownCountHerd || unknownCountHerd.currentCount !== null) {
      throw new Error("Failed to insert herd with null currentCount");
    }
    console.log("  ✓ Inserted herd with null currentCount (supported).");

    // Cross-tenant test: Herd referencing holding from another practice
    await expectConstraintViolation(
      "herd cross-tenant holding reference",
      async () => {
        await db.insert(herds).values({
          practiceId: practiceB,
          holdingId: holdingA1, // Practice A holding!
          clientId: clientB,
          name: "Invalid Cross-Tenant Holding Herd",
          species: "bovine",
        });
      },
      "herds_holding_tenant_fk",
    );

    // Cross-tenant test: Herd referencing client from another practice
    await expectConstraintViolation(
      "herd cross-tenant client reference",
      async () => {
        await db.insert(herds).values({
          practiceId: practiceA,
          holdingId: holdingA1,
          clientId: clientB, // Practice B client!
          name: "Invalid Cross-Tenant Client Herd",
          species: "bovine",
        });
      },
      "herds_client_tenant_fk",
    );

    // Insert second herd for transfer test
    await db.insert(herds).values({
      id: herdA2,
      practiceId: practiceA,
      holdingId: holdingA2,
      clientId: clientA,
      name: "قطيع حيازة الوادي",
      species: "ovine",
      purpose: "meat",
      currentCount: 0,
      status: "active",
    });

    // 4. Verify Herd Identifiers (معرفات MEWA وغيرها)
    console.log("\n[5/8] Verifying herd_identifiers (معرفات MEWA)...");
    const [insertedIdentifier] = await db
      .insert(herdIdentifiers)
      .values({
        practiceId: practiceA,
        herdId: herdA1,
        identifierType: "mewa_herd_code",
        identifierValue: "MEWA-HRD-2026-001",
        source: "MEWA",
        notes: "الرمز المعتمد من الوزارة للقطيع",
      })
      .returning();

    if (!insertedIdentifier || insertedIdentifier.identifierValue !== "MEWA-HRD-2026-001") {
      throw new Error("Failed to insert herd identifier");
    }
    console.log("  ✓ Inserted MEWA herd code identifier.");

    // Unique index test: duplicate registration of the same identifierType + identifierValue in practice
    await expectConstraintViolation(
      "duplicate MEWA identifier within practice",
      async () => {
        await db.insert(herdIdentifiers).values({
          practiceId: practiceA,
          herdId: herdA2, // Different herd in same practice
          identifierType: "mewa_herd_code",
          identifierValue: "MEWA-HRD-2026-001", // Same identifier value!
        });
      },
      "herd_identifiers_practice_type_val_uq",
    );

    // Practice scoped check: same identifier in Practice B succeeds
    const [herdB] = await db
      .insert(herds)
      .values({
        practiceId: practiceB,
        clientId: clientB,
        name: "Practice B Herd",
        species: "caprine",
        currentCount: 10,
      })
      .returning();

    await db.insert(herdIdentifiers).values({
      practiceId: practiceB,
      herdId: herdB.id,
      identifierType: "mewa_herd_code",
      identifierValue: "MEWA-HRD-2026-001", // Same value across different practice
    });
    console.log("  ✓ Same identifier in different practice succeeded (practice-scoped).");

    // Cross-tenant test: Identifier for Practice A linked to Herd from Practice B
    await expectConstraintViolation(
      "herd identifier cross-tenant herd reference",
      async () => {
        await db.insert(herdIdentifiers).values({
          practiceId: practiceA,
          herdId: herdB.id, // Practice B herd!
          identifierType: "ring_number",
          identifierValue: "RING-001",
        });
      },
      "herd_identifiers_herd_tenant_fk",
    );

    // 5. Verify Head Count Ledger (دفتر حركات عدد الرؤوس)
    console.log("\n[6/8] Verifying herd_head_count_ledger (دفتر الحركات)...");
    const [openingEntry] = await db
      .insert(herdHeadCountLedger)
      .values({
        practiceId: practiceA,
        herdId: herdA1,
        movementType: "opening",
        delta: 120,
        headCountAfter: 120,
        reason: "رصيد افتتاحي للقطيع",
        idempotencyKey: "ledger-init-herdA1",
        recordedBy: userA,
      })
      .returning();

    if (!openingEntry || openingEntry.headCountAfter !== 120) {
      throw new Error("Failed to record opening balance in ledger");
    }
    console.log("  ✓ Recorded opening balance of 120 head in ledger.");

    // Check constraint test: headCountAfter >= 0
    await expectConstraintViolation(
      "negative headCountAfter in ledger",
      async () => {
        await db.insert(herdHeadCountLedger).values({
          practiceId: practiceA,
          herdId: herdA1,
          movementType: "sale",
          delta: -150,
          headCountAfter: -30, // Negative!
          reason: "Excessive sale",
        });
      },
      "herd_head_count_after_check",
    );

    // Clinical visit test: servedCount = 40, delta = 0, headCountAfter remains 120
    const [visitEntry] = await db
      .insert(herdHeadCountLedger)
      .values({
        practiceId: practiceA,
        herdId: herdA1,
        movementType: "adjustment",
        delta: 0, // No change in overall count
        headCountAfter: 120,
        servedCount: 40, // 40 head vaccinated/examined
        reason: "زيارة فحص وتطعيم دورية لـ 40 رأس",
        referenceType: "clinical_visit",
        referenceId: randomUUID(),
        recordedBy: userA,
      })
      .returning();

    if (
      !visitEntry ||
      visitEntry.servedCount !== 40 ||
      visitEntry.delta !== 0 ||
      visitEntry.headCountAfter !== 120
    ) {
      throw new Error("Failed to record clinical visit with servedCount");
    }
    console.log("  ✓ Recorded clinical visit for 40 head while total herd count remained 120.");

    // IdempotencyKey uniqueness test within practice
    await expectConstraintViolation(
      "duplicate idempotencyKey in ledger",
      async () => {
        await db.insert(herdHeadCountLedger).values({
          practiceId: practiceA,
          herdId: herdA1,
          movementType: "birth",
          delta: 5,
          headCountAfter: 125,
          idempotencyKey: "ledger-init-herdA1", // Duplicate key!
        });
      },
      "herd_ledger_idempotency_uq",
    );

    // Cross-practice duplicate idempotencyKey should succeed
    await db.insert(herdHeadCountLedger).values({
      practiceId: practiceB,
      herdId: herdB.id,
      movementType: "opening",
      delta: 10,
      headCountAfter: 10,
      idempotencyKey: "ledger-init-herdA1", // Same key in Practice B
    });
    console.log("  ✓ Idempotency key uniqueness is strictly tenant-scoped.");

    // 6. Verify Patient Links (ربط الحيوانات الموسومة بالقطيع)
    console.log("\n[7/8] Verifying herd_patient_links (ربط الحيوانات الموسومة)...");
    const [patientLink] = await db
      .insert(herdPatientLinks)
      .values({
        practiceId: practiceA,
        herdId: herdA1,
        patientId: patientA,
        tagNumber: "TAG-SA-887766",
        tagType: "ear_tag_rfid",
        status: "active",
        notes: "كبش طلوقة موسوم برقم أذن إلكتروني",
      })
      .returning();

    if (!patientLink || patientLink.tagNumber !== "TAG-SA-887766") {
      throw new Error("Failed to link tagged patient to herd");
    }
    console.log("  ✓ Linked individual tagged patient to herd.");

    // Unique active link constraint: cannot link same patient actively to same herd twice
    await expectConstraintViolation(
      "duplicate active link for same patient to herd",
      async () => {
        await db.insert(herdPatientLinks).values({
          practiceId: practiceA,
          herdId: herdA1,
          patientId: patientA,
          status: "active",
        });
      },
      "herd_patient_links_active_uq",
    );

    // Cross-tenant patient link test: Link Patient from Practice A to Herd in Practice B
    await expectConstraintViolation(
      "cross-tenant patient link",
      async () => {
        await db.insert(herdPatientLinks).values({
          practiceId: practiceB,
          herdId: herdB.id,
          patientId: patientA, // Practice A patient!
          status: "active",
        });
      },
      "herd_patient_links_patient_tenant_fk",
    );

    // Unlinking patient
    await db
      .update(herdPatientLinks)
      .set({
        status: "unlinked",
        unlinkedAt: new Date(),
      })
      .where(eq(herdPatientLinks.id, patientLink.id));
    console.log("  ✓ Patient successfully unlinked.");

    // Relinking after unlinking succeeds because partial unique index is on status = 'active'
    await db.insert(herdPatientLinks).values({
      practiceId: practiceA,
      herdId: herdA1,
      patientId: patientA,
      status: "active",
      tagNumber: "TAG-SA-887766",
    });
    console.log("  ✓ Relinking patient after unlinking succeeded.");

    // 7. Verify Relational Queries
    console.log("\n[8/8] Verifying Drizzle relational queries...");
    const herdWithRelations = await db.query.herds.findFirst({
      where: eq(herds.id, herdA1),
      with: {
        holding: true,
        client: true,
        identifiers: true,
        ledgerEntries: true,
        patientLinks: true,
      },
    });

    if (!herdWithRelations) throw new Error("Herd not found via relational query");
    if (!herdWithRelations.holding || herdWithRelations.holding.name !== "مزرعة الهدى للأغنام") {
      throw new Error("Relational query missing holding");
    }
    if (herdWithRelations.identifiers.length === 0) {
      throw new Error("Relational query missing identifiers");
    }
    if (herdWithRelations.ledgerEntries.length < 2) {
      throw new Error("Relational query missing ledger entries");
    }
    if (herdWithRelations.patientLinks.length === 0) {
      throw new Error("Relational query missing patient links");
    }
    console.log("  ✓ Relational query loaded herd with holding, client, identifiers, ledger, and patient links.");

    console.log("\n=======================================================");
    console.log("✅ ALL HERD & LIVESTOCK SCHEMA CHECKS PASSED PERFECTLY!");
    console.log("=======================================================");
  } finally {
    // Teardown fixture data cleanly
    console.log("\nCleaning up test fixture data...");
    await db.delete(herdPatientLinks).where(eq(herdPatientLinks.practiceId, practiceA));
    await db.delete(herdPatientLinks).where(eq(herdPatientLinks.practiceId, practiceB));
    await db.delete(herdHeadCountLedger).where(eq(herdHeadCountLedger.practiceId, practiceA));
    await db.delete(herdHeadCountLedger).where(eq(herdHeadCountLedger.practiceId, practiceB));
    await db.delete(herdIdentifiers).where(eq(herdIdentifiers.practiceId, practiceA));
    await db.delete(herdIdentifiers).where(eq(herdIdentifiers.practiceId, practiceB));
    await db.delete(herds).where(eq(herds.practiceId, practiceA));
    await db.delete(herds).where(eq(herds.practiceId, practiceB));
    await db.delete(breederProfiles).where(eq(breederProfiles.practiceId, practiceA));
    await db.delete(holdings).where(eq(holdings.practiceId, practiceA));
    await db.delete(patients).where(eq(patients.id, patientA));
    await db.delete(users).where(eq(users.id, userA));
    await db.delete(clients).where(eq(clients.id, clientA));
    await db.delete(clients).where(eq(clients.id, clientB));
    await db.delete(practices).where(eq(practices.id, practiceA));
    await db.delete(practices).where(eq(practices.id, practiceB));
    await sql.end();
    console.log("Cleanup completed.");
  }
}

runTests().catch((err) => {
  console.error("❌ Herd schema test failed:", err);
  process.exit(1);
});
