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

async function runHerdsRlsTests() {
  console.log("=== Running Herd & Livestock RLS Engine Isolation Suite ===");
  console.log(`Owner Target: ${ownerUrl.replace(/:[^:@]+@/, ":***@")}`);
  console.log(`App Role Target: ${appUrl.replace(/:[^:@]+@/, ":***@")}`);

  // Fixtures IDs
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
  const identifierA = randomUUID();
  const ledgerA = randomUUID();
  const linkA = randomUUID();

  try {
    // 1. Seed base practices, users, clients as DB owner
    console.log("\n[1/6] Seeding base tenant fixtures as DB owner...");
    await owner`insert into practices (id, name) values
      (${practiceA}, 'RLS Farm Practice A'),
      (${practiceB}, 'RLS Farm Practice B')`;

    await owner`insert into users (id, email, password_hash, name, role, practice_id) values
      (${userA}, ${`vet-${practiceA}@example.test`}, 'x', 'Dr. Vet A', 'veterinarian', ${practiceA}),
      (${userB}, ${`vet-${practiceB}@example.test`}, 'x', 'Dr. Vet B', 'veterinarian', ${practiceB})`;

    await owner`insert into clients (id, practice_id, first_name, last_name, phone) values
      (${clientA}, ${practiceA}, 'Saad', 'Al-Subaie', '+966501111111'),
      (${clientB}, ${practiceB}, 'Turki', 'Al-Dosari', '+966502222222')`;

    await owner`insert into patients (id, practice_id, client_id, name, species) values
      (${patientA}, ${practiceA}, ${clientA}, 'Champion Camel A', 'camelid'),
      (${patientB}, ${practiceB}, ${clientB}, 'Champion Camel B', 'camelid')`;

    console.log("  ✓ Base fixtures seeded.");

    // 2. Test Holdings RLS isolation under openpims_app role
    console.log("\n[2/6] Verifying holdings RLS tenant isolation...");

    // Practice A inserts holdingA under practiceA context
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into holdings (
        id, practice_id, client_id, name, holding_number, region, city, address, is_primary
      ) values (
        ${holdingA}, ${practiceA}, ${clientA}, 'مزرعة الصياهد A', 'HW-RLS-A', 'Riyadh', 'Rumah', 'طريق الصياهد', true
      )`;
    });

    // Practice B inserts holdingB under practiceB context
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      await tx`insert into holdings (
        id, practice_id, client_id, name, holding_number, region, city, address, is_primary
      ) values (
        ${holdingB}, ${practiceB}, ${clientB}, 'حيازة الدواسر B', 'HW-RLS-B', 'Eastern', 'Al-Ahsa', 'الهفوف', true
      )`;
    });

    // Practice A SELECT: sees holdingA, NEVER sees holdingB
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      const rows = await tx`select id, name from holdings where id in (${holdingA}, ${holdingB})`;
      if (rows.length !== 1 || rows[0].id !== holdingA) {
        throw new Error(`Practice A unexpectedly saw ${rows.length} holdings instead of only holdingA`);
      }
    });
    console.log("  ✓ Practice A sees only its own holding; holding B is hidden by RLS.");

    // Practice B SELECT: sees holdingB, NEVER sees holdingA
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const rows = await tx`select id, name from holdings where id in (${holdingA}, ${holdingB})`;
      if (rows.length !== 1 || rows[0].id !== holdingB) {
        throw new Error(`Practice B unexpectedly saw ${rows.length} holdings instead of only holdingB`);
      }
    });
    console.log("  ✓ Practice B sees only its own holding; holding A is hidden by RLS.");

    // Practice B UPDATE on holdingA: 0 rows affected
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const updated = await tx`update holdings set name = 'Hacked Name' where id = ${holdingA} returning id`;
      if (updated.length !== 0) {
        throw new Error(`Practice B was able to update holding A!`);
      }
    });
    console.log("  ✓ Practice B cannot update Practice A holding (0 rows affected).");

    // Practice B DELETE on holdingA: 0 rows affected
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const deleted = await tx`delete from holdings where id = ${holdingA} returning id`;
      if (deleted.length !== 0) {
        throw new Error(`Practice B was able to delete holding A!`);
      }
    });
    console.log("  ✓ Practice B cannot delete Practice A holding (0 rows affected).");

    // Practice B INSERT with practice_id = practiceA: BLOCKED by RLS WITH CHECK
    await expectRlsViolation(
      "Practice B inserting holding spoofing practice A",
      async () => {
        await asApp(async (tx) => {
          await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
          await tx`insert into holdings (
            id, practice_id, client_id, name, is_primary
          ) values (
            ${randomUUID()}, ${practiceA}, ${clientB}, 'Spoofed Holding', false
          )`;
        });
      },
    );

    // 3. Test Breeder Profiles RLS
    console.log("\n[3/6] Verifying breeder_profiles RLS tenant isolation...");
    const bpA = randomUUID();
    const bpB = randomUUID();

    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into breeder_profiles (
        id, practice_id, client_id, breeder_type, national_id, agricultural_registry_number
      ) values (
        ${bpA}, ${practiceA}, ${clientA}, 'individual', '1099887766', 'AG-RLS-01'
      )`;
    });

    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      await tx`insert into breeder_profiles (
        id, practice_id, client_id, breeder_type, commercial_registration
      ) values (
        ${bpB}, ${practiceB}, ${clientB}, 'commercial_entity', '1010998877'
      )`;
    });

    // Cross-tenant SELECT: Practice A cannot see bpB
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      const rows = await tx`select id from breeder_profiles where id in (${bpA}, ${bpB})`;
      if (rows.length !== 1 || rows[0].id !== bpA) {
        throw new Error(`Breeder profile leakage between tenants: expected 1 row, got ${rows.length}`);
      }
    });
    console.log("  ✓ Breeder profiles strictly isolated per practice.");

    // Cross-tenant insert attempt blocked by RLS
    await expectRlsViolation(
      "Practice A inserting breeder profile spoofing practice B",
      async () => {
        await asApp(async (tx) => {
          await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
          await tx`insert into breeder_profiles (
            id, practice_id, client_id, breeder_type
          ) values (
            ${randomUUID()}, ${practiceB}, ${clientA}, 'individual'
          )`;
        });
      },
    );

    // 4. Test Herds RLS isolation
    console.log("\n[4/6] Verifying herds RLS tenant isolation...");

    // Practice A inserts herd A (120 head)
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into herds (
        id, practice_id, holding_id, client_id, name, species, purpose, current_count, status
      ) values (
        ${herdA}, ${practiceA}, ${holdingA}, ${clientA}, 'قطيع الصفر A', 'camelid', 'beauty', 120, 'active'
      )`;
    });

    // Practice B inserts herd B (50 head)
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      await tx`insert into herds (
        id, practice_id, holding_id, client_id, name, species, purpose, current_count, status
      ) values (
        ${herdB}, ${practiceB}, ${holdingB}, ${clientB}, 'قطيع المجاهيم B', 'camelid', 'dairy', 50, 'active'
      )`;
    });

    // Practice A SELECT on herds: sees only herdA
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      const rows = await tx`select id, current_count from herds where id in (${herdA}, ${herdB})`;
      if (rows.length !== 1 || rows[0].id !== herdA) {
        throw new Error(`Herd leakage: Practice A saw ${rows.length} herds`);
      }
    });
    console.log("  ✓ Practice A sees only herd A; herd B is completely isolated.");

    // Practice B UPDATE on herdA: 0 rows
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const res = await tx`update herds set current_count = 0 where id = ${herdA} returning id`;
      if (res.length !== 0) {
        throw new Error(`Practice B successfully mutated herd A count!`);
      }
    });
    console.log("  ✓ Practice B cannot mutate Practice A herd count.");

    // Practice B INSERT with practice_id = practiceA: BLOCKED by RLS
    await expectRlsViolation(
      "Practice B inserting herd for practice A",
      async () => {
        await asApp(async (tx) => {
          await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
          await tx`insert into herds (
            id, practice_id, holding_id, client_id, name, species, current_count
          ) values (
            ${randomUUID()}, ${practiceA}, ${holdingB}, ${clientB}, 'Intruder Herd', 'ovine', 10
          )`;
        });
      },
    );

    // 5. Test Herd Head Count Ledger RLS isolation
    console.log("\n[5/6] Verifying herd_head_count_ledger RLS tenant isolation...");

    // Practice A records opening balance (120) and clinical visit (servedCount = 40, delta = 0)
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into herd_head_count_ledger (
        id, practice_id, herd_id, movement_type, delta, head_count_after, reason, idempotency_key, recorded_by
      ) values (
        ${ledgerA}, ${practiceA}, ${herdA}, 'opening', 120, 120, 'Opening balance', 'rls-idem-A1', ${userA}
      )`;

      await tx`insert into herd_head_count_ledger (
        id, practice_id, herd_id, movement_type, delta, head_count_after, served_count, reason, idempotency_key, recorded_by
      ) values (
        ${randomUUID()}, ${practiceA}, ${herdA}, 'adjustment', 0, 120, 40, 'Clinical visit 40 head', 'rls-idem-A2', ${userA}
      )`;
    });

    // Practice B queries ledger: 0 entries from herdA visible
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const entries = await tx`select id from herd_head_count_ledger where herd_id = ${herdA}`;
      if (entries.length !== 0) {
        throw new Error(`Practice B saw Practice A ledger movements!`);
      }
    });
    console.log("  ✓ Herd ledger movements are invisible to other practices.");

    // Practice B cannot insert ledger entry into Practice A herd
    await expectRlsViolation(
      "Practice B inserting ledger movement into practice A herd",
      async () => {
        await asApp(async (tx) => {
          await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
          await tx`insert into herd_head_count_ledger (
            id, practice_id, herd_id, movement_type, delta, head_count_after, idempotency_key
          ) values (
            ${randomUUID()}, ${practiceA}, ${herdA}, 'sale', -10, 110, 'fraudulent-sale'
          )`;
        });
      },
    );

    // 6. Test Herd Identifiers & Patient Links RLS isolation
    console.log("\n[6/6] Verifying herd_identifiers & herd_patient_links RLS...");

    // Insert identifier under Practice A
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into herd_identifiers (
        id, practice_id, herd_id, identifier_type, identifier_value, source
      ) values (
        ${identifierA}, ${practiceA}, ${herdA}, 'mewa_herd_code', 'MEWA-RLS-888', 'MEWA'
      )`;

      await tx`insert into herd_patient_links (
        id, practice_id, herd_id, patient_id, tag_number, tag_type, status
      ) values (
        ${linkA}, ${practiceA}, ${herdA}, ${patientA}, 'RFID-RLS-001', 'rfid_bolus', 'active'
      )`;
    });

    // Practice B query: 0 rows returned for both
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const idRows = await tx`select id from herd_identifiers where id = ${identifierA}`;
      const linkRows = await tx`select id from herd_patient_links where id = ${linkA}`;
      if (idRows.length !== 0 || linkRows.length !== 0) {
        throw new Error(`Practice B saw Practice A identifiers or patient links!`);
      }
    });
    console.log("  ✓ Herd identifiers and tagged patient links are strictly isolated by RLS.");

    console.log("\n=======================================================");
    console.log("✅ ALL HERD RLS TENANT ISOLATION CHECKS PASSED (openpims_app role)!");
    console.log("=======================================================");
  } finally {
    console.log("\nCleaning up RLS test fixtures as DB owner...");
    await owner`delete from herd_patient_links where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from herd_head_count_ledger where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from herd_identifiers where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from herds where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from breeder_profiles where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from holdings where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from patients where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from clients where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from users where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from practices where id in (${practiceA}, ${practiceB})`;
    await app.end();
    await owner.end();
    console.log("Cleanup completed.");
  }
}

runHerdsRlsTests().catch((err) => {
  console.error("❌ Herd RLS test failed:", err);
  process.exit(1);
});
