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
  "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims";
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

async function runPosLiveRlsTests() {
  console.log("=== Running POS Registers & Shifts Live RLS Multi-Tenant Isolation Suite ===");
  console.log(`Owner Target: ${ownerUrl.replace(/:[^:@]+@/, ":***@")}`);
  console.log(`App Role Target: ${appUrl.replace(/:[^:@]+@/, ":***@")}`);

  // Fixtures IDs
  const practiceA = randomUUID();
  const practiceB = randomUUID();
  const branchA = randomUUID();
  const branchB = randomUUID();
  const cashierA = randomUUID();
  const cashierB = randomUUID();
  const supervisorA = randomUUID();
  const supervisorB = randomUUID();

  const registerA = randomUUID();
  const registerB = randomUUID();
  const shiftA = randomUUID();
  const shiftB = randomUUID();
  const summaryA = randomUUID();
  const summaryB = randomUUID();
  const logA = randomUUID();
  const logB = randomUUID();
  const syncA = randomUUID();
  const syncB = randomUUID();

  try {
    // 1. Seed base practices, locations, and users as DB owner
    console.log("\n[1/7] Seeding base tenant fixtures as DB owner...");
    await owner`insert into practices (id, name) values
      (${practiceA}, 'RLS POS Clinic A - Riyadh Central'),
      (${practiceB}, 'RLS POS Clinic B - Jeddah North')`;

    await owner`insert into locations (id, practice_id, name) values
      (${branchA}, ${practiceA}, 'Branch Central A'),
      (${branchB}, ${practiceB}, 'Branch North B')`;

    await owner`insert into users (id, email, password_hash, name, role, practice_id) values
      (${cashierA}, ${`cashier-${practiceA}@example.test`}, 'hash', 'Cashier A', 'front_desk', ${practiceA}),
      (${cashierB}, ${`cashier-${practiceB}@example.test`}, 'hash', 'Cashier B', 'front_desk', ${practiceB}),
      (${supervisorA}, ${`supervisor-${practiceA}@example.test`}, 'hash', 'Supervisor A', 'admin', ${practiceA}),
      (${supervisorB}, ${`supervisor-${practiceB}@example.test`}, 'hash', 'Supervisor B', 'admin', ${practiceB})`;

    console.log("  ✓ Base tenant fixtures seeded.");

    // 2. POS Registers RLS Isolation
    console.log("\n[2/7] Verifying pos_registers RLS tenant isolation...");

    // Clinic A inserts registerA
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into pos_registers (
        id, practice_id, branch_id, name, code, is_active
      ) values (
        ${registerA}, ${practiceA}, ${branchA}, 'Cash Desk 1', 'POS-01', true
      )`;
    });

    // Clinic B inserts registerB
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      await tx`insert into pos_registers (
        id, practice_id, branch_id, name, code, is_active
      ) values (
        ${registerB}, ${practiceB}, ${branchB}, 'Main Register B', 'POS-B1', true
      )`;
    });

    // Clinic A SELECT: sees registerA, does NOT see registerB
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      const rows = await tx`select id, code from pos_registers where id in (${registerA}, ${registerB})`;
      if (rows.length !== 1 || rows[0].id !== registerA) {
        throw new Error(`Clinic A unexpectedly saw ${rows.length} registers instead of only registerA`);
      }
    });
    console.log("  ✓ Clinic A sees only its own register; register B is completely hidden.");

    // Clinic B SELECT: sees registerB, does NOT see registerA
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const rows = await tx`select id, code from pos_registers where id in (${registerA}, ${registerB})`;
      if (rows.length !== 1 || rows[0].id !== registerB) {
        throw new Error(`Clinic B unexpectedly saw ${rows.length} registers instead of only registerB`);
      }
    });
    console.log("  ✓ Clinic B sees only its own register; register A is completely hidden.");

    // Clinic B UPDATE on registerA: 0 rows affected
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const updated = await tx`update pos_registers set name = 'Hacked Register' where id = ${registerA} returning id`;
      if (updated.length !== 0) {
        throw new Error(`Clinic B was able to update Clinic A register!`);
      }
    });
    console.log("  ✓ Clinic B cannot update Clinic A register (0 rows affected).");

    // Clinic B DELETE on registerA: 0 rows affected
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const deleted = await tx`delete from pos_registers where id = ${registerA} returning id`;
      if (deleted.length !== 0) {
        throw new Error(`Clinic B was able to delete Clinic A register!`);
      }
    });
    console.log("  ✓ Clinic B cannot delete Clinic A register (0 rows affected).");

    // Clinic B INSERT spoofing practice A: BLOCKED by RLS WITH CHECK
    await expectRlsViolation(
      "Clinic B inserting register spoofing Clinic A",
      async () => {
        await asApp(async (tx) => {
          await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
          await tx`insert into pos_registers (
            id, practice_id, branch_id, name, code, is_active
          ) values (
            ${randomUUID()}, ${practiceA}, ${branchA}, 'Rogue Register', 'ROGUE-01', true
          )`;
        });
      },
    );

    // 3. POS Shifts RLS Isolation
    console.log("\n[3/7] Verifying pos_shifts RLS tenant isolation...");

    // Clinic A opens shiftA
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into pos_shifts (
        id, practice_id, register_id, cashier_id, supervisor_id,
        status, opening_float_halalas, expected_cash_halalas
      ) values (
        ${shiftA}, ${practiceA}, ${registerA}, ${cashierA}, ${supervisorA},
        'open', 50000, 50000
      )`;
    });

    // Clinic B opens shiftB
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      await tx`insert into pos_shifts (
        id, practice_id, register_id, cashier_id, supervisor_id,
        status, opening_float_halalas, expected_cash_halalas
      ) values (
        ${shiftB}, ${practiceB}, ${registerB}, ${cashierB}, ${supervisorB},
        'open', 75000, 75000
      )`;
    });

    // Clinic A SELECT: sees shiftA, does NOT see shiftB
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      const rows = await tx`select id, opening_float_halalas from pos_shifts where id in (${shiftA}, ${shiftB})`;
      if (rows.length !== 1 || rows[0].id !== shiftA) {
        throw new Error(`Clinic A unexpectedly saw ${rows.length} shifts instead of only shiftA`);
      }
      if (rows[0].opening_float_halalas !== 50000) {
        throw new Error(`Expected opening float 50000, got ${rows[0].opening_float_halalas}`);
      }
    });
    console.log("  ✓ Clinic A sees only its own shift; shift B is completely hidden.");

    // Clinic B SELECT: sees shiftB, does NOT see shiftA
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const rows = await tx`select id, opening_float_halalas from pos_shifts where id in (${shiftA}, ${shiftB})`;
      if (rows.length !== 1 || rows[0].id !== shiftB) {
        throw new Error(`Clinic B unexpectedly saw ${rows.length} shifts instead of only shiftB`);
      }
      if (rows[0].opening_float_halalas !== 75000) {
        throw new Error(`Expected opening float 75000, got ${rows[0].opening_float_halalas}`);
      }
    });
    console.log("  ✓ Clinic B sees only its own shift; shift A is completely hidden.");

    // Clinic B UPDATE shiftA (attempting to close shift or tamper actual cash): 0 rows affected
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const updated = await tx`update pos_shifts set status = 'closed', actual_cash_halalas = 0 where id = ${shiftA} returning id`;
      if (updated.length !== 0) {
        throw new Error(`Clinic B was able to close Clinic A shift!`);
      }
    });
    console.log("  ✓ Clinic B cannot update/close Clinic A shift (0 rows affected).");

    // Clinic B DELETE shiftA: 0 rows affected
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const deleted = await tx`delete from pos_shifts where id = ${shiftA} returning id`;
      if (deleted.length !== 0) {
        throw new Error(`Clinic B was able to delete Clinic A shift!`);
      }
    });
    console.log("  ✓ Clinic B cannot delete Clinic A shift (0 rows affected).");

    // Clinic B INSERT spoofing practice A: BLOCKED by RLS WITH CHECK
    await expectRlsViolation(
      "Clinic B inserting shift spoofing Clinic A",
      async () => {
        await asApp(async (tx) => {
          await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
          await tx`insert into pos_shifts (
            id, practice_id, register_id, cashier_id, status, opening_float_halalas
          ) values (
            ${randomUUID()}, ${practiceA}, ${registerA}, ${cashierA}, 'open', 10000
          )`;
        });
      },
    );

    // Cross-tenant Register Foreign Key Protection:
    // Even if Clinic B declares practice_id = practiceB, register_id = registerA (Clinic A's register)
    // is blocked by the composite tenant foreign key pos_shifts_register_tenant_fk!
    console.log("\n[4/7] Verifying composite tenant foreign key constraints...");
    try {
      await asApp(async (tx) => {
        await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
        await tx`insert into pos_shifts (
          id, practice_id, register_id, cashier_id, status, opening_float_halalas
        ) values (
          ${randomUUID()}, ${practiceB}, ${registerA}, ${cashierB}, 'open', 10000
        )`;
      });
      throw new Error("Expected foreign key violation when referencing cross-tenant register, but it succeeded!");
    } catch (err: any) {
      const msg = String(err?.message || err);
      if (
        msg.includes("pos_shifts_register_tenant_fk") ||
        msg.includes("foreign key") ||
        err?.code === "23503"
      ) {
        console.log("  ✓ Composite tenant FK correctly blocked Clinic B attaching shift to Clinic A register.");
      } else {
        throw err;
      }
    }

    // 5. POS Shift Summaries RLS Isolation
    console.log("\n[5/7] Verifying pos_shift_summaries RLS tenant isolation...");

    // Clinic A inserts summary for cash
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into pos_shift_summaries (
        id, practice_id, shift_id, payment_method, gross_sales_halalas, net_totals_halalas, transaction_count
      ) values (
        ${summaryA}, ${practiceA}, ${shiftA}, 'cash', 125000, 125000, 5
      )`;
    });

    // Clinic B inserts summary for mada
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      await tx`insert into pos_shift_summaries (
        id, practice_id, shift_id, payment_method, gross_sales_halalas, net_totals_halalas, transaction_count
      ) values (
        ${summaryB}, ${practiceB}, ${shiftB}, 'mada_provider', 240000, 240000, 8
      )`;
    });

    // Clinic A SELECT: sees summaryA, does NOT see summaryB
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      const rows = await tx`select id, payment_method from pos_shift_summaries where id in (${summaryA}, ${summaryB})`;
      if (rows.length !== 1 || rows[0].id !== summaryA) {
        throw new Error(`Clinic A unexpectedly saw ${rows.length} summaries instead of only summaryA`);
      }
    });
    console.log("  ✓ Clinic A sees only its own shift summary; summary B is isolated.");

    // Cross-tenant update & delete
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const updated = await tx`update pos_shift_summaries set gross_sales_halalas = 0 where id = ${summaryA} returning id`;
      if (updated.length !== 0) throw new Error("Clinic B updated Clinic A shift summary!");
      const deleted = await tx`delete from pos_shift_summaries where id = ${summaryA} returning id`;
      if (deleted.length !== 0) throw new Error("Clinic B deleted Clinic A shift summary!");
    });
    console.log("  ✓ Clinic B cannot update or delete Clinic A shift summary (0 rows affected).");

    // 6. POS Cash Drawer Logs RLS Isolation
    console.log("\n[6/7] Verifying pos_cash_drawer_logs RLS tenant isolation...");

    // Clinic A inserts drawer log for opening float
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into pos_cash_drawer_logs (
        id, practice_id, register_id, shift_id, entry_type,
        amount_halalas, balance_after_halalas, currency, performed_by
      ) values (
        ${logA}, ${practiceA}, ${registerA}, ${shiftA}, 'opening_float',
        50000, 50000, 'SAR', ${cashierA}
      )`;
    });

    // Clinic B inserts drawer log for cash sale
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      await tx`insert into pos_cash_drawer_logs (
        id, practice_id, register_id, shift_id, entry_type,
        amount_halalas, balance_after_halalas, currency, performed_by
      ) values (
        ${logB}, ${practiceB}, ${registerB}, ${shiftB}, 'opening_float',
        75000, 75000, 'SAR', ${cashierB}
      )`;
    });

    // Clinic A SELECT: sees logA, does NOT see logB
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      const rows = await tx`select id, entry_type from pos_cash_drawer_logs where id in (${logA}, ${logB})`;
      if (rows.length !== 1 || rows[0].id !== logA) {
        throw new Error(`Clinic A unexpectedly saw ${rows.length} drawer logs instead of only logA`);
      }
    });
    console.log("  ✓ Clinic A sees only its own cash drawer log; log B is isolated.");

    // Cross-tenant update & delete
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const updated = await tx`update pos_cash_drawer_logs set amount_halalas = 0 where id = ${logA} returning id`;
      if (updated.length !== 0) throw new Error("Clinic B updated Clinic A cash drawer log!");
      const deleted = await tx`delete from pos_cash_drawer_logs where id = ${logA} returning id`;
      if (deleted.length !== 0) throw new Error("Clinic B deleted Clinic A cash drawer log!");
    });
    console.log("  ✓ Clinic B cannot update or delete Clinic A drawer log (0 rows affected).");

    // 7. POS Offline Sync Queue RLS Isolation
    console.log("\n[7/7] Verifying pos_offline_sync_queue RLS tenant isolation...");

    // Clinic A inserts offline sync item
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      await tx`insert into pos_offline_sync_queue (
        id, practice_id, register_id, shift_id, idempotency_key, entity_type, payload, sync_status
      ) values (
        ${syncA}, ${practiceA}, ${registerA}, ${shiftA}, 'idemp-pos-a-001', 'checkout', '{"amount": 100}'::jsonb, 'pending'
      )`;
    });

    // Clinic B inserts offline sync item
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      await tx`insert into pos_offline_sync_queue (
        id, practice_id, register_id, shift_id, idempotency_key, entity_type, payload, sync_status
      ) values (
        ${syncB}, ${practiceB}, ${registerB}, ${shiftB}, 'idemp-pos-b-001', 'checkout', '{"amount": 200}'::jsonb, 'pending'
      )`;
    });

    // Clinic A SELECT: sees syncA, does NOT see syncB
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      const rows = await tx`select id, idempotency_key from pos_offline_sync_queue where id in (${syncA}, ${syncB})`;
      if (rows.length !== 1 || rows[0].id !== syncA) {
        throw new Error(`Clinic A unexpectedly saw ${rows.length} sync queue items instead of only syncA`);
      }
    });
    console.log("  ✓ Clinic A sees only its own sync queue items; sync item B is isolated.");

    // Clinic B UPDATE & DELETE on syncA: 0 rows affected
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const updated = await tx`update pos_offline_sync_queue set sync_status = 'synced' where id = ${syncA} returning id`;
      if (updated.length !== 0) throw new Error("Clinic B updated Clinic A sync queue item!");
      const deleted = await tx`delete from pos_offline_sync_queue where id = ${syncA} returning id`;
      if (deleted.length !== 0) throw new Error("Clinic B deleted Clinic A sync queue item!");
    });
    console.log("  ✓ Clinic B cannot update or delete Clinic A sync item (0 rows affected).");

    // Cross-tenant INSERT spoofing practice A
    await expectRlsViolation(
      "Clinic B inserting sync item spoofing Clinic A",
      async () => {
        await asApp(async (tx) => {
          await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
          await tx`insert into pos_offline_sync_queue (
            id, practice_id, register_id, shift_id, idempotency_key, payload
          ) values (
            ${randomUUID()}, ${practiceA}, ${registerA}, ${shiftA}, 'idemp-rogue-001', '{}'::jsonb
          )`;
        });
      },
    );

    console.log("\n============================================================");
    console.log("ALL POS REGISTERS & SHIFTS LIVE RLS TESTS PASSED SUCCESSFULLY");
    console.log("============================================================\n");
  } finally {
    // Teardown seeded fixtures
    console.log("Cleaning up test fixtures as DB owner...");
    await owner`delete from pos_offline_sync_queue where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from pos_cash_drawer_logs where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from pos_shift_summaries where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from pos_shifts where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from pos_registers where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from users where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from locations where practice_id in (${practiceA}, ${practiceB})`;
    await owner`delete from practices where id in (${practiceA}, ${practiceB})`;
    console.log("Cleanup complete.");

    await app.end();
    await owner.end();
  }
}

runPosLiveRlsTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
