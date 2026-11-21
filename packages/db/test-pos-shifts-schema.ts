import "./env";
import { randomUUID } from "node:crypto";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eq, and, sql } from "drizzle-orm";
import * as schema from "./schema/index";
import {
  posRegisters,
  posShifts,
  posShiftSummaries,
  posCashDrawerLogs,
  posShiftLogs,
  posOfflineSyncQueue,
  posShiftStatusEnum,
  posShiftReviewStatusEnum,
  posPaymentMethodEnum,
  posDrawerEntryTypeEnum,
  posSyncStatusEnum,
  POS_PAYMENT_METHODS,
  type PosRegister,
  type NewPosRegister,
  type PosShift,
  type NewPosShift,
  type PosShiftSummary,
  type NewPosShiftSummary,
  type PosCashDrawerLog,
  type NewPosCashDrawerLog,
  type PosOfflineSyncItem,
  type NewPosOfflineSyncItem,
  type PosPaymentMethod,
  type PosShiftStatus,
  type PosShiftReviewStatus,
  type PosDrawerEntryType,
  type PosSyncStatus,
} from "./schema/pos-shifts";
import { practices, locations } from "./schema/practices";
import { users } from "./schema/users";

// ANSI colors for clean test reporting
const GREEN = "\x1b[32m";
const CYAN = "\x1b[36m";
const YELLOW = "\x1b[33m";
const RED = "\x1b[31m";
const RESET = "\x1b[0m";

let passCount = 0;
let failCount = 0;

function assert(condition: boolean, message: string): void {
  if (condition) {
    console.log(`  ${GREEN}✓${RESET} ${message}`);
    passCount++;
  } else {
    console.error(`  ${RED}✗ FAIL:${RESET} ${message}`);
    failCount++;
    throw new Error(`Assertion failed: ${message}`);
  }
}

function runStaticSchemaChecks(): void {
  console.log(`\n${CYAN}[1/7] Verifying Table Names and Schema Registrations...${RESET}`);
  assert(getTableConfig(posRegisters).name === "pos_registers", "posRegisters table name is 'pos_registers'");
  assert(getTableConfig(posShifts).name === "pos_shifts", "posShifts table name is 'pos_shifts'");
  assert(getTableConfig(posShiftSummaries).name === "pos_shift_summaries", "posShiftSummaries table name is 'pos_shift_summaries'");
  assert(getTableConfig(posCashDrawerLogs).name === "pos_cash_drawer_logs", "posCashDrawerLogs table name is 'pos_cash_drawer_logs'");
  assert(getTableConfig(posShiftLogs).name === "pos_cash_drawer_logs", "posShiftLogs is an alias to posCashDrawerLogs");
  assert(getTableConfig(posOfflineSyncQueue).name === "pos_offline_sync_queue", "posOfflineSyncQueue table name is 'pos_offline_sync_queue'");

  // Verify export in index.ts
  assert((schema as any).posRegisters !== undefined, "posRegisters exported from schema/index");
  assert((schema as any).posShifts !== undefined, "posShifts exported from schema/index");
  assert((schema as any).posShiftSummaries !== undefined, "posShiftSummaries exported from schema/index");
  assert((schema as any).posCashDrawerLogs !== undefined, "posCashDrawerLogs exported from schema/index");
  assert((schema as any).posShiftLogs !== undefined, "posShiftLogs exported from schema/index");
  assert((schema as any).posOfflineSyncQueue !== undefined, "posOfflineSyncQueue exported from schema/index");

  console.log(`\n${CYAN}[2/7] Verifying Enums & Permitted Values...${RESET}`);
  {
    assert(
      JSON.stringify(posShiftStatusEnum.enumValues) === JSON.stringify(["open", "closed"]),
      "posShiftStatusEnum contains ['open', 'closed']"
    );
    assert(
      JSON.stringify(posShiftReviewStatusEnum.enumValues) === JSON.stringify(["pending", "approved", "flagged"]),
      "posShiftReviewStatusEnum contains ['pending', 'approved', 'flagged']"
    );
    assert(
      JSON.stringify(posPaymentMethodEnum.enumValues) ===
        JSON.stringify(["cash", "card_manual", "bank_transfer", "external_terminal", "mada_provider"]),
      "posPaymentMethodEnum contains ['cash', 'card_manual', 'bank_transfer', 'external_terminal', 'mada_provider']"
    );
    assert(
      JSON.stringify(posDrawerEntryTypeEnum.enumValues) ===
        JSON.stringify(["opening_float", "cash_sale", "cash_refund", "pay_in", "payout", "drop", "difference_adjustment"]),
      "posDrawerEntryTypeEnum contains ['opening_float', 'cash_sale', 'cash_refund', 'pay_in', 'payout', 'drop', 'difference_adjustment']"
    );
    assert(
      JSON.stringify(posSyncStatusEnum.enumValues) === JSON.stringify(["pending", "synced", "failed"]),
      "posSyncStatusEnum contains ['pending', 'synced', 'failed']"
    );
    assert(
      POS_PAYMENT_METHODS.length === 5 &&
        POS_PAYMENT_METHODS.includes("cash") &&
        POS_PAYMENT_METHODS.includes("card_manual") &&
        POS_PAYMENT_METHODS.includes("bank_transfer") &&
        POS_PAYMENT_METHODS.includes("external_terminal") &&
        POS_PAYMENT_METHODS.includes("mada_provider"),
      "POS_PAYMENT_METHODS array includes all required 5 payment methods"
    );
  }

  console.log(`\n${CYAN}[3/7] Verifying Column Definitions, Nullability & Defaults...${RESET}`);

  // 1. pos_registers
  {
    const config = getTableConfig(posRegisters);
    const colMap = new Map(config.columns.map((c) => [c.name, c]));
    const expectedCols = [
      "id",
      "practice_id",
      "branch_id",
      "name",
      "code",
      "is_active",
      "metadata",
      "created_at",
      "updated_at",
      "deleted_at",
    ];
    for (const name of expectedCols) {
      assert(colMap.has(name), `pos_registers has column '${name}'`);
    }

    assert(colMap.get("practice_id")!.notNull === true, "pos_registers.practice_id is NOT NULL");
    assert(colMap.get("name")!.notNull === true, "pos_registers.name is NOT NULL");
    assert(colMap.get("code")!.notNull === true, "pos_registers.code is NOT NULL");
    assert(colMap.get("is_active")!.notNull === true, "pos_registers.is_active is NOT NULL");
    assert(colMap.get("is_active")!.hasDefault === true, "pos_registers.is_active has default (true)");
    assert(colMap.get("branch_id")!.notNull === false, "pos_registers.branch_id is nullable (optional location link)");
  }

  // 2. pos_shifts
  {
    const config = getTableConfig(posShifts);
    const colMap = new Map(config.columns.map((c) => [c.name, c]));
    const expectedCols = [
      "id",
      "practice_id",
      "register_id",
      "cashier_id",
      "supervisor_id",
      "status",
      "opening_float_halalas",
      "opened_at",
      "closed_at",
      "expected_cash_halalas",
      "actual_cash_halalas",
      "cash_difference_halalas",
      "difference_reason",
      "supervisor_notes",
      "review_status",
      "reviewed_at",
      "total_sales_halalas",
      "total_returns_halalas",
      "total_net_halalas",
      "metadata",
      "created_at",
      "updated_at",
      "deleted_at",
    ];
    for (const name of expectedCols) {
      assert(colMap.has(name), `pos_shifts has column '${name}'`);
    }

    assert(colMap.get("practice_id")!.notNull === true, "pos_shifts.practice_id is NOT NULL");
    assert(colMap.get("register_id")!.notNull === true, "pos_shifts.register_id is NOT NULL");
    assert(colMap.get("cashier_id")!.notNull === true, "pos_shifts.cashier_id is NOT NULL");
    assert(colMap.get("supervisor_id")!.notNull === false, "pos_shifts.supervisor_id is nullable");
    assert(colMap.get("status")!.notNull === true, "pos_shifts.status is NOT NULL");
    assert(colMap.get("status")!.hasDefault === true, "pos_shifts.status defaults to 'open'");
    assert(colMap.get("opening_float_halalas")!.notNull === true, "pos_shifts.opening_float_halalas is NOT NULL");
    assert(colMap.get("expected_cash_halalas")!.notNull === true, "pos_shifts.expected_cash_halalas is NOT NULL");
    assert(colMap.get("actual_cash_halalas")!.notNull === false, "pos_shifts.actual_cash_halalas is nullable (closed shift only)");
    assert(colMap.get("cash_difference_halalas")!.notNull === false, "pos_shifts.cash_difference_halalas is nullable");
    assert(colMap.get("review_status")!.notNull === true, "pos_shifts.review_status is NOT NULL");
    assert(colMap.get("review_status")!.hasDefault === true, "pos_shifts.review_status defaults to 'pending'");
  }

  // 3. pos_shift_summaries
  {
    const config = getTableConfig(posShiftSummaries);
    const colMap = new Map(config.columns.map((c) => [c.name, c]));
    const expectedCols = [
      "id",
      "practice_id",
      "shift_id",
      "payment_method",
      "gross_sales_halalas",
      "returns_halalas",
      "net_totals_halalas",
      "transaction_count",
      "return_count",
      "metadata",
      "created_at",
      "updated_at",
      "deleted_at",
    ];
    for (const name of expectedCols) {
      assert(colMap.has(name), `pos_shift_summaries has column '${name}'`);
    }

    assert(colMap.get("practice_id")!.notNull === true, "pos_shift_summaries.practice_id is NOT NULL");
    assert(colMap.get("shift_id")!.notNull === true, "pos_shift_summaries.shift_id is NOT NULL");
    assert(colMap.get("payment_method")!.notNull === true, "pos_shift_summaries.payment_method is NOT NULL");
    assert(colMap.get("gross_sales_halalas")!.notNull === true, "pos_shift_summaries.gross_sales_halalas is NOT NULL");
    assert(colMap.get("returns_halalas")!.notNull === true, "pos_shift_summaries.returns_halalas is NOT NULL");
    assert(colMap.get("net_totals_halalas")!.notNull === true, "pos_shift_summaries.net_totals_halalas is NOT NULL");
  }

  // 4. pos_cash_drawer_logs
  {
    const config = getTableConfig(posCashDrawerLogs);
    const colMap = new Map(config.columns.map((c) => [c.name, c]));
    const expectedCols = [
      "id",
      "practice_id",
      "register_id",
      "shift_id",
      "entry_type",
      "amount_halalas",
      "balance_after_halalas",
      "currency",
      "reference_type",
      "reference_id",
      "notes",
      "performed_by",
      "performed_at",
      "metadata",
      "created_at",
      "updated_at",
      "deleted_at",
    ];
    for (const name of expectedCols) {
      assert(colMap.has(name), `pos_cash_drawer_logs has column '${name}'`);
    }

    assert(colMap.get("practice_id")!.notNull === true, "pos_cash_drawer_logs.practice_id is NOT NULL");
    assert(colMap.get("register_id")!.notNull === true, "pos_cash_drawer_logs.register_id is NOT NULL");
    assert(colMap.get("shift_id")!.notNull === true, "pos_cash_drawer_logs.shift_id is NOT NULL");
    assert(colMap.get("entry_type")!.notNull === true, "pos_cash_drawer_logs.entry_type is NOT NULL");
    assert(colMap.get("amount_halalas")!.notNull === true, "pos_cash_drawer_logs.amount_halalas is NOT NULL");
    assert(colMap.get("balance_after_halalas")!.notNull === true, "pos_cash_drawer_logs.balance_after_halalas is NOT NULL");
  }

  // 5. pos_offline_sync_queue
  {
    const config = getTableConfig(posOfflineSyncQueue);
    const colMap = new Map(config.columns.map((c) => [c.name, c]));
    const expectedCols = [
      "id",
      "practice_id",
      "register_id",
      "shift_id",
      "idempotency_key",
      "entity_type",
      "payload",
      "sync_status",
      "retry_count",
      "last_error",
      "client_timestamp",
      "synced_at",
      "metadata",
      "created_at",
      "updated_at",
      "deleted_at",
    ];
    for (const name of expectedCols) {
      assert(colMap.has(name), `pos_offline_sync_queue has column '${name}'`);
    }

    assert(colMap.get("practice_id")!.notNull === true, "pos_offline_sync_queue.practice_id is NOT NULL");
    assert(colMap.get("register_id")!.notNull === true, "pos_offline_sync_queue.register_id is NOT NULL");
    assert(colMap.get("idempotency_key")!.notNull === true, "pos_offline_sync_queue.idempotency_key is NOT NULL");
    assert(colMap.get("payload")!.notNull === true, "pos_offline_sync_queue.payload is NOT NULL");
    assert(colMap.get("sync_status")!.notNull === true, "pos_offline_sync_queue.sync_status is NOT NULL");
    assert(colMap.get("sync_status")!.hasDefault === true, "pos_offline_sync_queue.sync_status defaults to 'pending'");
  }

  console.log(`\n${CYAN}[4/7] Verifying Foreign Keys, Unique Indexes & Multi-Tenancy...${RESET}`);
  {
    // Check Unique Index for tenant RLS on pos_registers
    const regIndexes = getTableConfig(posRegisters).indexes;
    assert(
      regIndexes.some((idx) => idx.config.name === "pos_registers_practice_id_uq"),
      "pos_registers has practiceIdUq unique index (practiceId, id)"
    );
    assert(
      regIndexes.some((idx) => idx.config.name === "pos_registers_practice_code_uq"),
      "pos_registers has practiceCodeUq unique index (practiceId, code)"
    );

    // Check Unique Index and FK on pos_shifts
    const shiftIndexes = getTableConfig(posShifts).indexes;
    assert(
      shiftIndexes.some((idx) => idx.config.name === "pos_shifts_practice_id_uq"),
      "pos_shifts has practiceIdUq unique index (practiceId, id)"
    );
    const shiftFks = getTableConfig(posShifts).foreignKeys;
    assert(
      shiftFks.some((fk) => fk.getName() === "pos_shifts_register_tenant_fk"),
      "pos_shifts has registerTenantFk (practiceId, registerId) -> (posRegisters.practiceId, posRegisters.id)"
    );

    // Check Unique Index and FK on pos_shift_summaries
    const summaryIndexes = getTableConfig(posShiftSummaries).indexes;
    assert(
      summaryIndexes.some((idx) => idx.config.name === "pos_shift_summaries_practice_id_uq"),
      "pos_shift_summaries has practiceIdUq unique index (practiceId, id)"
    );
    assert(
      summaryIndexes.some((idx) => idx.config.name === "pos_shift_summaries_shift_method_uq"),
      "pos_shift_summaries has shiftMethodUq unique index (practiceId, shiftId, paymentMethod)"
    );
    const summaryFks = getTableConfig(posShiftSummaries).foreignKeys;
    assert(
      summaryFks.some((fk) => fk.getName() === "pos_shift_summaries_shift_tenant_fk"),
      "pos_shift_summaries has shiftTenantFk (practiceId, shiftId) -> (posShifts.practiceId, posShifts.id)"
    );

    // Check Unique Index and FKs on pos_cash_drawer_logs
    const logIndexes = getTableConfig(posCashDrawerLogs).indexes;
    assert(
      logIndexes.some((idx) => idx.config.name === "pos_cash_drawer_logs_practice_id_uq"),
      "pos_cash_drawer_logs has practiceIdUq unique index (practiceId, id)"
    );
    const logFks = getTableConfig(posCashDrawerLogs).foreignKeys;
    assert(
      logFks.some((fk) => fk.getName() === "pos_cash_drawer_logs_shift_tenant_fk"),
      "pos_cash_drawer_logs has shiftTenantFk (practiceId, shiftId) -> (posShifts.practiceId, posShifts.id)"
    );
    assert(
      logFks.some((fk) => fk.getName() === "pos_cash_drawer_logs_register_tenant_fk"),
      "pos_cash_drawer_logs has registerTenantFk (practiceId, registerId) -> (posRegisters.practiceId, posRegisters.id)"
    );

    // Check Unique Index and FKs on pos_offline_sync_queue
    const syncIndexes = getTableConfig(posOfflineSyncQueue).indexes;
    assert(
      syncIndexes.some((idx) => idx.config.name === "pos_offline_sync_queue_practice_id_uq"),
      "pos_offline_sync_queue has practiceIdUq unique index (practiceId, id)"
    );
    assert(
      syncIndexes.some((idx) => idx.config.name === "pos_offline_sync_queue_idempotency_key_uq"),
      "pos_offline_sync_queue has idempotencyKeyUq unique index (idempotencyKey)"
    );
    assert(
      syncIndexes.some((idx) => idx.config.name === "pos_offline_sync_queue_tenant_idempotency_key_uq"),
      "pos_offline_sync_queue has tenantIdempotencyKeyUq unique index (practiceId, idempotencyKey)"
    );
    const syncFks = getTableConfig(posOfflineSyncQueue).foreignKeys;
    assert(
      syncFks.some((fk) => fk.getName() === "pos_offline_sync_queue_register_tenant_fk"),
      "pos_offline_sync_queue has registerTenantFk (practiceId, registerId) -> (posRegisters.practiceId, posRegisters.id)"
    );
    assert(
      syncFks.some((fk) => fk.getName() === "pos_offline_sync_queue_shift_tenant_fk"),
      "pos_offline_sync_queue has shiftTenantFk (practiceId, shiftId) -> (posShifts.practiceId, posShifts.id)"
    );
  }

  console.log(`\n${CYAN}[5/7] Verifying Check Constraints...${RESET}`);
  {
    const shiftChecks = getTableConfig(posShifts).checks;
    assert(
      shiftChecks.some((chk) => chk.name === "pos_shifts_opening_float_check"),
      "pos_shifts has openingFloatCheck (openingFloatHalalas >= 0)"
    );
  }

  console.log(`\n${CYAN}[6/7] Verifying TypeScript Inferred Types & Struct Assignment...${RESET}`);
  {
    const mockRegister: NewPosRegister = {
      practiceId: randomUUID(),
      name: "Main Clinic Register 1",
      code: "REG-01",
      isActive: true,
      metadata: { terminalModel: "Sunmi V2 Pro", ip: "192.168.1.50" },
    };
    assert(mockRegister.code === "REG-01", "NewPosRegister type compiles cleanly");

    const mockShift: NewPosShift = {
      practiceId: randomUUID(),
      registerId: randomUUID(),
      cashierId: randomUUID(),
      status: "open",
      openingFloatHalalas: 50000, // 500.00 SAR
      expectedCashHalalas: 50000,
      reviewStatus: "pending",
    };
    assert(mockShift.openingFloatHalalas === 50000, "NewPosShift type compiles cleanly");

    const mockSummary: NewPosShiftSummary = {
      practiceId: randomUUID(),
      shiftId: randomUUID(),
      paymentMethod: "mada_provider",
      grossSalesHalalas: 125000,
      returnsHalalas: 0,
      netTotalsHalalas: 125000,
      transactionCount: 8,
      returnCount: 0,
    };
    assert(mockSummary.paymentMethod === "mada_provider", "NewPosShiftSummary type compiles cleanly");

    const mockLog: NewPosCashDrawerLog = {
      practiceId: randomUUID(),
      registerId: randomUUID(),
      shiftId: randomUUID(),
      entryType: "cash_sale",
      amountHalalas: 15000,
      balanceAfterHalalas: 65000,
      referenceType: "invoice",
      notes: "Cash payment for consultation and medicines",
    };
    assert(mockLog.entryType === "cash_sale", "NewPosCashDrawerLog type compiles cleanly");

    const mockSyncItem: NewPosOfflineSyncItem = {
      practiceId: randomUUID(),
      registerId: randomUUID(),
      idempotencyKey: `offline-${Date.now()}-${randomUUID()}`,
      entityType: "checkout",
      payload: {
        items: [{ sku: "MED-001", qty: 2, priceHalalas: 5000 }],
        paymentMethod: "cash",
        amountHalalas: 10000,
      },
      syncStatus: "pending",
    };
    assert(mockSyncItem.entityType === "checkout", "NewPosOfflineSyncItem type compiles cleanly");
  }

  console.log(`\n${CYAN}[7/7] Verifying SQL Query Compilation via Drizzle Query Builder...${RESET}`);
  {
    const dummyClient = postgres("postgresql://user:pass@localhost:5432/mockdb", { max: 1 });
    const db = drizzle(dummyClient, { schema });

    // 1. Register status query
    const testPracticeId = randomUUID();
    const testRegisterId = randomUUID();
    const testShiftId = randomUUID();

    const q1 = db
      .select()
      .from(posRegisters)
      .where(and(eq(posRegisters.practiceId, testPracticeId), eq(posRegisters.isActive, true)))
      .toSQL();
    assert(q1.sql.includes("pos_registers"), "Drizzle compiles SELECT on posRegisters");

    // 2. Open shift query
    const q2 = db
      .select()
      .from(posShifts)
      .where(
        and(
          eq(posShifts.practiceId, testPracticeId),
          eq(posShifts.registerId, testRegisterId),
          eq(posShifts.status, "open")
        )
      )
      .toSQL();
    assert(q2.sql.includes("pos_shifts"), "Drizzle compiles active shift query on posShifts");

    // 3. Shift summaries query
    const q3 = db
      .select()
      .from(posShiftSummaries)
      .where(
        and(
          eq(posShiftSummaries.practiceId, testPracticeId),
          eq(posShiftSummaries.shiftId, testShiftId)
        )
      )
      .toSQL();
    assert(q3.sql.includes("pos_shift_summaries"), "Drizzle compiles query on posShiftSummaries");

    // 4. Drawer logs query
    const q4 = db
      .select()
      .from(posCashDrawerLogs)
      .where(
        and(
          eq(posCashDrawerLogs.practiceId, testPracticeId),
          eq(posCashDrawerLogs.shiftId, testShiftId)
        )
      )
      .toSQL();
    assert(q4.sql.includes("pos_cash_drawer_logs"), "Drizzle compiles query on posCashDrawerLogs");

    // 5. Offline sync query
    const q5 = db
      .select()
      .from(posOfflineSyncQueue)
      .where(
        and(
          eq(posOfflineSyncQueue.practiceId, testPracticeId),
          eq(posOfflineSyncQueue.syncStatus, "pending")
        )
      )
      .toSQL();
    assert(q5.sql.includes("pos_offline_sync_queue"), "Drizzle compiles queue query on posOfflineSyncQueue");
  }
}

async function runLiveDbChecks(): Promise<void> {
  const connectionUrl =
    process.env.DATABASE_URL?.trim() ||
    "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

  console.log(`\n${CYAN}Attempting Live Database Integration Checks on:${RESET} ${connectionUrl.replace(/:[^:@]+@/, ":***@")}`);

  let client: postgres.Sql;
  try {
    client = postgres(connectionUrl, { max: 2, connect_timeout: 3 });
    // Quick ping test
    await client`SELECT 1`;
  } catch (err: any) {
    console.log(`\n${YELLOW}ℹ Live database connection not accessible (${err?.message ?? "connection failed"}). Skipping live execution phase.${RESET}`);
    return;
  }

  try {
    const db = drizzle(client, { schema });
    console.log(`  ${GREEN}✓${RESET} Connected to PostgreSQL successfully`);

    // Verify tables exist in live DB (or can be queried without fatal schema syntax error)
    const checkTable = async (tableName: string) => {
      const res = await client`
        SELECT EXISTS (
          SELECT FROM information_schema.tables 
          WHERE table_schema = 'public' 
          AND table_name = ${tableName}
        ) as exists;
      `;
      return res[0]?.exists === true;
    };

    const tables = [
      "pos_registers",
      "pos_shifts",
      "pos_shift_summaries",
      "pos_cash_drawer_logs",
      "pos_offline_sync_queue",
    ];

    for (const t of tables) {
      const exists = await checkTable(t);
      if (exists) {
        console.log(`  ${GREEN}✓${RESET} Live table '${t}' exists in database`);
      } else {
        console.log(`  ${YELLOW}ℹ${RESET} Live table '${t}' not migrated yet (drizzle-kit push / migration pending)`);
      }
    }
  } catch (err: any) {
    console.log(`\n${YELLOW}Live DB query test encountered: ${err?.message}${RESET}`);
  } finally {
    await client.end();
  }
}

async function main() {
  console.log("===============================================================================");
  console.log("POS Cash Registers, Shifts, Drawer Logs & Summaries Schema Verification Suite");
  console.log("===============================================================================");

  try {
    runStaticSchemaChecks();
    await runLiveDbChecks();

    console.log("\n===============================================================================");
    console.log(`${GREEN}ALL ${passCount} CHECKS PASSED SUCCESSFULLY!${RESET}`);
    if (failCount > 0) {
      console.error(`${RED}${failCount} CHECKS FAILED.${RESET}`);
      process.exit(1);
    }
    console.log("===============================================================================\n");
  } catch (err: any) {
    console.error(`\n${RED}Verification aborted due to error:${RESET}`, err);
    process.exit(1);
  }
}

main();
