import "./env";
import { randomUUID } from "node:crypto";
import postgres from "postgres";

function nonBlankEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function appRoleUrl(ownerUrl: string): string {
  const url = new URL(ownerUrl);
  url.username = "openpims_app";
  url.password = nonBlankEnv("OPENPIMS_APP_DB_PASSWORD") ?? "openpims_app";
  return url.toString();
}

const ownerUrl =
  nonBlankEnv("DATABASE_URL") ??
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";
const appUrl = appRoleUrl(ownerUrl);

const owner = postgres(ownerUrl, { max: 2 });
const app = postgres(appUrl, { max: 2 });

type SqlClient = typeof app;

async function asApp<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T> {
  return (app as any).begin(async (tx: any) => fn(tx as unknown as SqlClient)) as Promise<T>;
}

async function expectRlsViolation(
  label: string,
  operation: () => Promise<unknown>,
): Promise<void> {
  try {
    await operation();
  } catch (err: any) {
    const msg = String(err?.message || err);
    if (
      msg.toLowerCase().includes("violates row-level security policy") ||
      msg.toLowerCase().includes("row level security") ||
      err?.code === "42501" // insufficient_privilege
    ) {
      console.log(`  ✓ RLS correctly blocked unauthorized operation: ${label}`);
      return;
    }
    throw new Error(`Expected RLS policy violation for ${label}, but got: ${msg}`);
  }
  throw new Error(`Expected RLS policy violation for ${label}, but operation succeeded!`);
}

async function runFieldVisitsRlsTests() {
  console.log("=== Running Field Visits & Group Examination RLS Isolation Suite ===");
  console.log(`Owner Target: ${ownerUrl.replace(/:[^:@]+@/, ":***@")}`);
  console.log(`App Role Target: ${appUrl.replace(/:[^:@]+@/, ":***@")}`);

  // Tenant Fixture IDs
  const practiceA = randomUUID();
  const practiceB = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const clientA = randomUUID();
  const clientB = randomUUID();
  const patientA = randomUUID();
  const patientB = randomUUID();

  const holdingA = randomUUID();
  const holdingB = randomUUID();
  const herdA = randomUUID();
  const herdB = randomUUID();

  const visitA = randomUUID();
  const visitB = randomUUID();
  const itemA = randomUUID();
  const itemB = randomUUID();
  const correctionA = randomUUID();
  const attachmentA = randomUUID();

  try {
    // 1. Seed base fixtures as DB owner
    console.log("\n[1/5] Seeding base tenant fixtures as DB owner...");
    await owner`insert into practices (id, name, timezone, currency) values
      (${practiceA}, 'RLS Field Visit Practice A', 'Asia/Riyadh', 'SAR'),
      (${practiceB}, 'RLS Field Visit Practice B', 'Asia/Riyadh', 'SAR')`;

    await owner`insert into users (id, email, password_hash, name, role, practice_id) values
      (${userA}, ${`vet-${practiceA}@example.test`}, 'x', 'Dr. Vet A', 'veterinarian', ${practiceA}),
      (${userB}, ${`vet-${practiceB}@example.test`}, 'x', 'Dr. Vet B', 'veterinarian', ${practiceB})`;

    await owner`insert into clients (id, practice_id, first_name, last_name, phone) values
      (${clientA}, ${practiceA}, 'Fahad', 'Al-Otaibi', '+966503333333'),
      (${clientB}, ${practiceB}, 'Bandar', 'Al-Ghamdi', '+966504444444')`;

    await owner`insert into patients (id, practice_id, client_id, name, species) values
      (${patientA}, ${practiceA}, ${clientA}, 'Camel Falcon A', 'camelid'),
      (${patientB}, ${practiceB}, ${clientB}, 'Camel Falcon B', 'camelid')`;

    await owner`insert into holdings (id, practice_id, client_id, name, holding_number, region, city) values
      (${holdingA}, ${practiceA}, ${clientA}, 'حيازة الخرج A', 'HW-FV-A', 'Riyadh', 'Al-Kharj'),
      (${holdingB}, ${practiceB}, ${clientB}, 'حيازة القصيم B', 'HW-FV-B', 'Qassim', 'Buraidah')`;

    await owner`insert into herds (id, practice_id, client_id, holding_id, name, species, current_count) values
      (${herdA}, ${practiceA}, ${clientA}, ${holdingA}, 'قطيع مجاهيم A', 'camelid', 50),
      (${herdB}, ${practiceB}, ${clientB}, ${holdingB}, 'قطيع وضح B', 'camelid', 60)`;

    console.log("  ✓ Base fixtures seeded.");

    // 2. Field Visits Table RLS Tenant Isolation
    console.log("\n[2/5] Verifying field_visits RLS tenant isolation...");

    // Practice A inserts visitA under practiceA context
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into field_visits (
        id, practice_id, client_id, holding_id, herd_id, doctor_id, stage_status, clinical_status, billing_status, head_count_covered, version, revision
      ) values (
        ${visitA}, ${practiceA}, ${clientA}, ${holdingA}, ${herdA}, ${userA}, 'in_progress', 'draft', 'pending', 40, 1, 1
      )`;
    });

    // Practice B inserts visitB under practiceB context
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      await tx`insert into field_visits (
        id, practice_id, client_id, holding_id, herd_id, doctor_id, stage_status, clinical_status, billing_status, head_count_covered, version, revision
      ) values (
        ${visitB}, ${practiceB}, ${clientB}, ${holdingB}, ${herdB}, ${userB}, 'scheduled', 'draft', 'pending', 25, 1, 1
      )`;
    });

    // Practice A SELECT: sees visitA, NEVER sees visitB
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      const rows = await tx`select id, head_count_covered from field_visits where id in (${visitA}, ${visitB})`;
      if (rows.length !== 1 || rows[0].id !== visitA) {
        throw new Error(`Practice A unexpectedly saw ${rows.length} visits instead of only visitA`);
      }
      if (rows[0].head_count_covered !== 40) {
        throw new Error(`Expected head_count_covered 40, got ${rows[0].head_count_covered}`);
      }
    });
    console.log("  ✓ Practice A sees only its own field visit; visit B is isolated.");

    // Practice B SELECT: sees visitB, NEVER sees visitA
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const rows = await tx`select id, head_count_covered from field_visits where id in (${visitA}, ${visitB})`;
      if (rows.length !== 1 || rows[0].id !== visitB) {
        throw new Error(`Practice B unexpectedly saw ${rows.length} visits instead of only visitB`);
      }
      if (rows[0].head_count_covered !== 25) {
        throw new Error(`Expected head_count_covered 25, got ${rows[0].head_count_covered}`);
      }
    });
    console.log("  ✓ Practice B sees only its own field visit; visit A is isolated.");

    // Practice B UPDATE on visitA: 0 rows affected
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const updated = await tx`update field_visits set notes = 'Hacked Visit' where id = ${visitA} returning id`;
      if (updated.length !== 0) {
        throw new Error(`Practice B was able to update visit A!`);
      }
    });
    console.log("  ✓ Practice B cannot update Practice A field visit (0 rows affected).");

    // Practice B DELETE on visitA: 0 rows affected
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const deleted = await tx`delete from field_visits where id = ${visitA} returning id`;
      if (deleted.length !== 0) {
        throw new Error(`Practice B was able to delete visit A!`);
      }
    });
    console.log("  ✓ Practice B cannot delete Practice A field visit (0 rows affected).");

    // Practice B INSERT with practice_id = practiceA: BLOCKED by RLS WITH CHECK
    await expectRlsViolation(
      "Practice B inserting field visit spoofing practice A",
      async () => {
        await asApp(async (tx) => {
          await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
          await tx`insert into field_visits (
            id, practice_id, client_id, stage_status, clinical_status, billing_status
          ) values (
            ${randomUUID()}, ${practiceA}, ${clientB}, 'scheduled', 'draft', 'pending'
          )`;
        });
      },
    );

    // 3. Field Visit Items RLS Tenant Isolation
    console.log("\n[3/5] Verifying field_visit_items RLS tenant isolation...");

    // Practice A inserts itemA
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into field_visit_items (
        id, practice_id, field_visit_id, item_type, name, head_count_covered, quantity, unit_price_cents, total_price_cents, status
      ) values (
        ${itemA}, ${practiceA}, ${visitA}, 'examination', 'فحص عام لـ 40 رأس', 40, 1, 50000, 50000, 'executed'
      )`;
    });

    // Practice B inserts itemB
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      await tx`insert into field_visit_items (
        id, practice_id, field_visit_id, item_type, name, head_count_covered, quantity, unit_price_cents, total_price_cents, status
      ) values (
        ${itemB}, ${practiceB}, ${visitB}, 'service', 'تطعيم معوي', 25, 25, 2000, 50000, 'planned'
      )`;
    });

    // Practice A sees itemA, not itemB
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      const rows = await tx`select id, name from field_visit_items where id in (${itemA}, ${itemB})`;
      if (rows.length !== 1 || rows[0].id !== itemA) {
        throw new Error(`Practice A unexpectedly saw ${rows.length} items instead of only itemA`);
      }
    });
    console.log("  ✓ Practice A sees only its own visit items.");

    // Practice B cannot update itemA (0 rows)
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const updated = await tx`update field_visit_items set name = 'Hacked Item' where id = ${itemA} returning id`;
      if (updated.length !== 0) {
        throw new Error(`Practice B was able to update item A!`);
      }
    });
    console.log("  ✓ Practice B cannot update Practice A visit items (0 rows affected).");

    // Practice B spoofing item for Practice A
    await expectRlsViolation(
      "Practice B inserting item spoofing practice A",
      async () => {
        await asApp(async (tx) => {
          await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
          await tx`insert into field_visit_items (
            id, practice_id, field_visit_id, item_type, name
          ) values (
            ${randomUUID()}, ${practiceA}, ${visitA}, 'service', 'Spoofed Item'
          )`;
        });
      },
    );

    // 4. Field Visit Corrections RLS Tenant Isolation
    console.log("\n[4/5] Verifying field_visit_corrections RLS tenant isolation...");

    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into field_visit_corrections (
        id, practice_id, field_visit_id, corrected_by, reason, previous_state, new_state
      ) values (
        ${correctionA}, ${practiceA}, ${visitA}, ${userA}, 'تعديل العدد بعد العد الفعلي',
        '{"headCountCovered": 35}'::jsonb, '{"headCountCovered": 40}'::jsonb
      )`;
    });

    // Practice B cannot see correction A
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const rows = await tx`select id from field_visit_corrections where id = ${correctionA}`;
      if (rows.length !== 0) {
        throw new Error(`Practice B was able to see Practice A correction!`);
      }
    });
    console.log("  ✓ Practice B cannot see Practice A field visit corrections.");

    // Practice B spoofing correction for Practice A
    await expectRlsViolation(
      "Practice B inserting correction spoofing practice A",
      async () => {
        await asApp(async (tx) => {
          await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
          await tx`insert into field_visit_corrections (
            id, practice_id, field_visit_id, corrected_by, reason
          ) values (
            ${randomUUID()}, ${practiceA}, ${visitA}, ${userB}, 'Spoofed correction'
          )`;
        });
      },
    );

    // 5. Field Visit Attachments RLS Tenant Isolation
    console.log("\n[5/5] Verifying field_visit_attachments RLS tenant isolation...");

    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into field_visit_attachments (
        id, practice_id, field_visit_id, file_name, file_url, file_type, uploaded_by
      ) values (
        ${attachmentA}, ${practiceA}, ${visitA}, 'camel_herd_photo.jpg', 'https://s3.local/camel_herd_photo.jpg', 'image/jpeg', ${userA}
      )`;
    });

    // Practice B cannot see attachment A
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const rows = await tx`select id from field_visit_attachments where id = ${attachmentA}`;
      if (rows.length !== 0) {
        throw new Error(`Practice B was able to see Practice A attachment!`);
      }
    });
    console.log("  ✓ Practice B cannot see Practice A field visit attachments.");

    // Practice B spoofing attachment for Practice A
    await expectRlsViolation(
      "Practice B inserting attachment spoofing practice A",
      async () => {
        await asApp(async (tx) => {
          await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
          await tx`insert into field_visit_attachments (
            id, practice_id, field_visit_id, file_name, file_url
          ) values (
            ${randomUUID()}, ${practiceA}, ${visitA}, 'spoofed.jpg', 'https://s3.local/spoofed.jpg'
          )`;
        });
      },
    );

    console.log("\n=======================================================");
    console.log("✅ ALL FIELD VISITS RLS TENANT ISOLATION CHECKS PASSED (openpims_app role)!");
    console.log("=======================================================");
  } finally {
    console.log("\nCleaning up RLS test fixtures as DB owner...");
    try {
      await owner`delete from field_visit_attachments where id = ${attachmentA}`;
      await owner`delete from field_visit_corrections where id = ${correctionA}`;
      await owner`delete from field_visit_items where id in (${itemA}, ${itemB})`;
      await owner`delete from field_visits where id in (${visitA}, ${visitB})`;
      await owner`delete from herds where id in (${herdA}, ${herdB})`;
      await owner`delete from holdings where id in (${holdingA}, ${holdingB})`;
      await owner`delete from patients where id in (${patientA}, ${patientB})`;
      await owner`delete from clients where id in (${clientA}, ${clientB})`;
      await owner`delete from users where id in (${userA}, ${userB})`;
      await owner`delete from practices where id in (${practiceA}, ${practiceB})`;
      console.log("Cleanup completed.");
    } catch (cleanupErr) {
      console.error("Warning: Cleanup error:", cleanupErr);
    } finally {
      await app.end();
      await owner.end();
    }
  }
}

runFieldVisitsRlsTests().catch((err) => {
  console.error("FATAL: Field visits RLS suite failed:", err);
  process.exit(1);
});
