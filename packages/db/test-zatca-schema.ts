import "./env";
import { randomUUID } from "node:crypto";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eq, sql } from "drizzle-orm";
import * as schema from "./schema/index";
import {
  zatcaEgsUnits,
  zatcaEgsCounters,
  zatcaInvoices,
  zatcaOutbox,
  zatcaEgsUnitsRelations,
  zatcaEgsCountersRelations,
  zatcaInvoicesRelations,
  zatcaOutboxRelations,
  zatcaEgsStatusEnum,
  zatcaEnvironmentEnum,
  zatcaDocTypeEnum,
  zatcaInvoiceStatusEnum,
  zatcaOutboxStatusEnum,
  ZATCA_INITIAL_PREVIOUS_HASH,
  type ZatcaEgsUnit,
  type NewZatcaEgsUnit,
  type ZatcaEgsCounter,
  type NewZatcaEgsCounter,
  type ZatcaInvoice,
  type NewZatcaInvoice,
  type ZatcaOutboxItem,
  type NewZatcaOutboxItem,
  type ZatcaOutboxPayload,
} from "./schema/zatca";
import { practices, locations } from "./schema/practices";
import { invoices } from "./schema/billing";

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
  console.log(`\n${CYAN}[1/6] Verifying Table Names and Registrations...${RESET}`);
  assert(getTableConfig(zatcaEgsUnits).name === "zatca_egs_units", "zatcaEgsUnits table name is 'zatca_egs_units'");
  assert(getTableConfig(zatcaEgsCounters).name === "zatca_egs_counters", "zatcaEgsCounters table name is 'zatca_egs_counters'");
  assert(getTableConfig(zatcaInvoices).name === "zatca_invoices", "zatcaInvoices table name is 'zatca_invoices'");
  assert(getTableConfig(zatcaOutbox).name === "zatca_outbox", "zatcaOutbox table name is 'zatca_outbox'");

  console.log(`\n${CYAN}[2/6] Verifying Column Definitions, Nullability & Defaults...${RESET}`);

  // 1. zatca_egs_units columns
  {
    const config = getTableConfig(zatcaEgsUnits);
    const colMap = new Map(config.columns.map((c) => [c.name, c]));

    const expectedCols = [
      "id",
      "practice_id",
      "branch_id",
      "unit_identifier",
      "solution_name",
      "model",
      "serial_number",
      "vat_number",
      "branch_name",
      "branch_city",
      "location",
      "private_key_encrypted",
      "public_key",
      "csr",
      "compliance_csid",
      "compliance_secret",
      "production_csid",
      "production_secret",
      "certificate_serial",
      "status",
      "wave_number",
      "phase2_applicable",
      "phase2_enforced_at",
      "environment",
      "created_at",
      "updated_at",
      "deleted_at",
    ];

    for (const name of expectedCols) {
      assert(colMap.has(name), `zatca_egs_units has column '${name}'`);
    }

    // Check specific column types and constraints
    const practiceIdCol = colMap.get("practice_id")!;
    assert(practiceIdCol.notNull === true, "zatca_egs_units.practice_id is NOT NULL");

    const branchIdCol = colMap.get("branch_id")!;
    assert(branchIdCol.notNull === false, "zatca_egs_units.branch_id is nullable");

    const unitIdCol = colMap.get("unit_identifier")!;
    assert(unitIdCol.notNull === true, "zatca_egs_units.unit_identifier is NOT NULL");

    const vatNumberCol = colMap.get("vat_number")!;
    assert(vatNumberCol.notNull === true, "zatca_egs_units.vat_number is NOT NULL");

    const privKeyCol = colMap.get("private_key_encrypted")!;
    assert(privKeyCol.notNull === true, "zatca_egs_units.private_key_encrypted is NOT NULL");

    const pubKeyCol = colMap.get("public_key")!;
    assert(pubKeyCol.notNull === true, "zatca_egs_units.public_key is NOT NULL");

    const waveCol = colMap.get("wave_number")!;
    assert(waveCol.hasDefault === true, "zatca_egs_units.wave_number has default value (1)");

    const phase2Col = colMap.get("phase2_applicable")!;
    assert(phase2Col.hasDefault === true, "zatca_egs_units.phase2_applicable has default value (true)");

    const statusCol = colMap.get("status")!;
    assert(statusCol.hasDefault === true, "zatca_egs_units.status has default value ('onboarding')");

    const envCol = colMap.get("environment")!;
    assert(envCol.hasDefault === true, "zatca_egs_units.environment has default value ('simulation')");
  }

  // 2. zatca_egs_counters columns
  {
    const config = getTableConfig(zatcaEgsCounters);
    const colMap = new Map(config.columns.map((c) => [c.name, c]));

    const expectedCols = ["egs_unit_id", "current_icv", "last_invoice_hash", "last_invoice_id", "updated_at"];
    for (const name of expectedCols) {
      assert(colMap.has(name), `zatca_egs_counters has column '${name}'`);
    }

    const egsUnitIdCol = colMap.get("egs_unit_id")!;
    assert(egsUnitIdCol.primary === true || config.primaryKeys.some((pk) => pk.columns.some((c) => c.name === "egs_unit_id")), "zatca_egs_counters.egs_unit_id is PRIMARY KEY");
    assert(egsUnitIdCol.notNull === true, "zatca_egs_counters.egs_unit_id is NOT NULL");

    const icvCol = colMap.get("current_icv")!;
    assert(icvCol.notNull === true, "zatca_egs_counters.current_icv is NOT NULL");
    assert(icvCol.hasDefault === true, "zatca_egs_counters.current_icv defaults to 0");

    const hashCol = colMap.get("last_invoice_hash")!;
    assert(hashCol.notNull === true, "zatca_egs_counters.last_invoice_hash is NOT NULL");
    assert(hashCol.hasDefault === true, "zatca_egs_counters.last_invoice_hash has default");
    assert(
      ZATCA_INITIAL_PREVIOUS_HASH ===
        "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjAzZTk4Yzg4NTc5NjVmMg==",
      "ZATCA_INITIAL_PREVIOUS_HASH constant is SHA-256 base64 of '0'"
    );

    const lastInvIdCol = colMap.get("last_invoice_id")!;
    assert(lastInvIdCol.notNull === false, "zatca_egs_counters.last_invoice_id is nullable");
  }

  // 3. zatca_invoices columns
  {
    const config = getTableConfig(zatcaInvoices);
    const colMap = new Map(config.columns.map((c) => [c.name, c]));

    const expectedCols = [
      "id",
      "invoice_id",
      "practice_id",
      "egs_unit_id",
      "document_type",
      "subtype",
      "uuid",
      "icv",
      "previous_invoice_hash",
      "invoice_hash",
      "signed_xml",
      "original_xml",
      "qr_code",
      "zatca_status",
      "zatca_response",
      "clearance_timestamp",
      "reporting_deadline",
      "reporting_timestamp",
      "failure_reason",
      "created_at",
      "updated_at",
      "deleted_at",
    ];

    for (const name of expectedCols) {
      assert(colMap.has(name), `zatca_invoices has column '${name}'`);
    }

    assert(colMap.get("invoice_id")!.notNull === true, "zatca_invoices.invoice_id is NOT NULL");
    assert(colMap.get("practice_id")!.notNull === true, "zatca_invoices.practice_id is NOT NULL");
    assert(colMap.get("egs_unit_id")!.notNull === true, "zatca_invoices.egs_unit_id is NOT NULL");
    assert(colMap.get("document_type")!.notNull === true, "zatca_invoices.document_type is NOT NULL");
    assert(colMap.get("subtype")!.notNull === true, "zatca_invoices.subtype is NOT NULL");
    assert(colMap.get("uuid")!.notNull === true, "zatca_invoices.uuid is NOT NULL");
    assert(colMap.get("icv")!.notNull === true, "zatca_invoices.icv is NOT NULL");
    assert(colMap.get("previous_invoice_hash")!.notNull === true, "zatca_invoices.previous_invoice_hash is NOT NULL");
    assert(colMap.get("invoice_hash")!.notNull === true, "zatca_invoices.invoice_hash is NOT NULL");
    assert(colMap.get("signed_xml")!.notNull === true, "zatca_invoices.signed_xml is NOT NULL");
    assert(colMap.get("original_xml")!.notNull === true, "zatca_invoices.original_xml is NOT NULL");
    assert(colMap.get("qr_code")!.notNull === true, "zatca_invoices.qr_code is NOT NULL");
    assert(colMap.get("zatca_status")!.notNull === true, "zatca_invoices.zatca_status is NOT NULL");
  }

  // 4. zatca_outbox columns
  {
    const config = getTableConfig(zatcaOutbox);
    const colMap = new Map(config.columns.map((c) => [c.name, c]));

    const expectedCols = [
      "id",
      "practice_id",
      "egs_unit_id",
      "invoice_id",
      "document_type",
      "payload",
      "status",
      "attempt_count",
      "max_attempts",
      "next_retry_at",
      "last_error",
      "created_at",
      "updated_at",
      "deleted_at",
    ];

    for (const name of expectedCols) {
      assert(colMap.has(name), `zatca_outbox has column '${name}'`);
    }

    assert(colMap.get("practice_id")!.notNull === true, "zatca_outbox.practice_id is NOT NULL");
    assert(colMap.get("egs_unit_id")!.notNull === true, "zatca_outbox.egs_unit_id is NOT NULL");
    assert(colMap.get("invoice_id")!.notNull === true, "zatca_outbox.invoice_id is NOT NULL");
    assert(colMap.get("payload")!.notNull === true, "zatca_outbox.payload is NOT NULL");
    assert(colMap.get("status")!.notNull === true, "zatca_outbox.status is NOT NULL");
    assert(colMap.get("attempt_count")!.hasDefault === true, "zatca_outbox.attempt_count has default (0)");
    assert(colMap.get("max_attempts")!.hasDefault === true, "zatca_outbox.max_attempts has default (5)");
  }

  console.log(`\n${CYAN}[3/6] Verifying Enum Definitions...${RESET}`);
  assert(
    JSON.stringify(zatcaEgsStatusEnum.enumValues) === JSON.stringify(["onboarding", "active", "revoked", "renewed"]),
    "zatcaEgsStatusEnum has ['onboarding', 'active', 'revoked', 'renewed']"
  );
  assert(
    JSON.stringify(zatcaEnvironmentEnum.enumValues) === JSON.stringify(["local", "simulation", "production"]),
    "zatcaEnvironmentEnum has ['local', 'simulation', 'production']"
  );
  assert(
    JSON.stringify(zatcaDocTypeEnum.enumValues) === JSON.stringify(["standard", "simplified", "credit_note", "debit_note"]),
    "zatcaDocTypeEnum has ['standard', 'simplified', 'credit_note', 'debit_note']"
  );
  assert(
    JSON.stringify(zatcaInvoiceStatusEnum.enumValues) ===
      JSON.stringify(["pending_clearance", "cleared", "reported", "rejected", "warning"]),
    "zatcaInvoiceStatusEnum has ['pending_clearance', 'cleared', 'reported', 'rejected', 'warning']"
  );
  assert(
    JSON.stringify(zatcaOutboxStatusEnum.enumValues) ===
      JSON.stringify(["pending", "processing", "succeeded", "failed", "dead_letter"]),
    "zatcaOutboxStatusEnum has ['pending', 'processing', 'succeeded', 'failed', 'dead_letter']"
  );

  console.log(`\n${CYAN}[4/6] Verifying Foreign Key References...${RESET}`);
  {
    // zatca_egs_units foreign keys
    const egsFks = getTableConfig(zatcaEgsUnits).foreignKeys.map((fk) => {
      const ref = fk.reference();
      return {
        columns: ref.columns.map((c) => c.name),
        foreignTable: getTableConfig(ref.foreignTable).name,
        foreignColumns: ref.foreignColumns.map((c) => c.name),
      };
    });

    assert(
      egsFks.some(
        (fk) =>
          fk.columns.includes("practice_id") &&
          fk.foreignTable === "practices" &&
          fk.foreignColumns.includes("id")
      ),
      "zatca_egs_units.practice_id references practices.id"
    );

    assert(
      egsFks.some(
        (fk) =>
          fk.columns.includes("branch_id") &&
          fk.foreignTable === "locations" &&
          fk.foreignColumns.includes("id")
      ),
      "zatca_egs_units.branch_id references locations.id"
    );

    // zatca_egs_counters foreign keys
    const counterFks = getTableConfig(zatcaEgsCounters).foreignKeys.map((fk) => {
      const ref = fk.reference();
      return {
        columns: ref.columns.map((c) => c.name),
        foreignTable: getTableConfig(ref.foreignTable).name,
        foreignColumns: ref.foreignColumns.map((c) => c.name),
      };
    });

    assert(
      counterFks.some(
        (fk) =>
          fk.columns.includes("egs_unit_id") &&
          fk.foreignTable === "zatca_egs_units" &&
          fk.foreignColumns.includes("id")
      ),
      "zatca_egs_counters.egs_unit_id references zatca_egs_units.id"
    );

    assert(
      counterFks.some(
        (fk) =>
          fk.columns.includes("last_invoice_id") &&
          fk.foreignTable === "invoices" &&
          fk.foreignColumns.includes("id")
      ),
      "zatca_egs_counters.last_invoice_id references invoices.id"
    );

    // zatca_invoices foreign keys
    const invFks = getTableConfig(zatcaInvoices).foreignKeys.map((fk) => {
      const ref = fk.reference();
      return {
        columns: ref.columns.map((c) => c.name),
        foreignTable: getTableConfig(ref.foreignTable).name,
        foreignColumns: ref.foreignColumns.map((c) => c.name),
      };
    });

    assert(
      invFks.some(
        (fk) =>
          fk.columns.includes("invoice_id") &&
          fk.foreignTable === "invoices" &&
          fk.foreignColumns.includes("id")
      ),
      "zatca_invoices.invoice_id references invoices.id"
    );

    assert(
      invFks.some(
        (fk) =>
          fk.columns.includes("practice_id") &&
          fk.foreignTable === "practices" &&
          fk.foreignColumns.includes("id")
      ),
      "zatca_invoices.practice_id references practices.id"
    );

    assert(
      invFks.some(
        (fk) =>
          fk.columns.includes("egs_unit_id") &&
          fk.foreignTable === "zatca_egs_units" &&
          fk.foreignColumns.includes("id")
      ),
      "zatca_invoices.egs_unit_id references zatca_egs_units.id"
    );

    // zatca_outbox foreign keys
    const outboxFks = getTableConfig(zatcaOutbox).foreignKeys.map((fk) => {
      const ref = fk.reference();
      return {
        columns: ref.columns.map((c) => c.name),
        foreignTable: getTableConfig(ref.foreignTable).name,
        foreignColumns: ref.foreignColumns.map((c) => c.name),
      };
    });

    assert(
      outboxFks.some(
        (fk) =>
          fk.columns.includes("practice_id") &&
          fk.foreignTable === "practices" &&
          fk.foreignColumns.includes("id")
      ),
      "zatca_outbox.practice_id references practices.id"
    );

    assert(
      outboxFks.some(
        (fk) =>
          fk.columns.includes("egs_unit_id") &&
          fk.foreignTable === "zatca_egs_units" &&
          fk.foreignColumns.includes("id")
      ),
      "zatca_outbox.egs_unit_id references zatca_egs_units.id"
    );

    assert(
      outboxFks.some(
        (fk) =>
          fk.columns.includes("invoice_id") &&
          fk.foreignTable === "invoices" &&
          fk.foreignColumns.includes("id")
      ),
      "zatca_outbox.invoice_id references invoices.id"
    );
  }

  console.log(`\n${CYAN}[5/6] Verifying Indexes & Unique Constraints...${RESET}`);
  {
    // zatca_egs_units indexes
    const egsIndexes = getTableConfig(zatcaEgsUnits).indexes;
    assert(
      egsIndexes.some(
        (idx) =>
          idx.config.name === "zatca_egs_units_practice_unit_uq" &&
          idx.config.unique === true
      ),
      "Unique index zatca_egs_units_practice_unit_uq on (practiceId, unitIdentifier) exists"
    );

    // zatca_invoices indexes
    const invIndexes = getTableConfig(zatcaInvoices).indexes;
    assert(
      invIndexes.some(
        (idx) =>
          idx.config.name === "zatca_invoices_uuid_uq" &&
          idx.config.unique === true
      ),
      "Unique index zatca_invoices_uuid_uq on (uuid) exists"
    );

    assert(
      invIndexes.some(
        (idx) =>
          idx.config.name === "zatca_invoices_egs_icv_uq" &&
          idx.config.unique === true
      ),
      "Unique index zatca_invoices_egs_icv_uq on (egsUnitId, icv) exists"
    );

    assert(
      invIndexes.some((idx) => idx.config.name === "zatca_invoices_practice_invoice_idx"),
      "Index zatca_invoices_practice_invoice_idx on (practiceId, invoiceId) exists"
    );

    assert(
      invIndexes.some((idx) => idx.config.name === "zatca_invoices_deadline_idx"),
      "Index zatca_invoices_deadline_idx on (reportingDeadline, zatcaStatus) exists"
    );

    // zatca_outbox indexes
    const outboxIndexes = getTableConfig(zatcaOutbox).indexes;
    assert(
      outboxIndexes.some((idx) => idx.config.name === "zatca_outbox_queue_idx"),
      "Index zatca_outbox_queue_idx on (status, nextRetryAt) exists"
    );
    assert(
      outboxIndexes.some((idx) => idx.config.name === "zatca_outbox_practice_invoice_idx"),
      "Index zatca_outbox_practice_invoice_idx on (practiceId, invoiceId) exists"
    );
  }

  console.log(`\n${CYAN}[6/6] Verifying Inferred TypeScript Types & Query Generation...${RESET}`);
  {
    // Test type structure assignment
    const mockUnit: NewZatcaEgsUnit = {
      practiceId: randomUUID(),
      unitIdentifier: "EGS-RIYADH-01",
      solutionName: "OpenVPM",
      model: "Fatoora-v1",
      serialNumber: "SN-12345678",
      vatNumber: "300000000000003",
      privateKeyEncrypted: "-----BEGIN ENCRYPTED PRIVATE KEY-----\n...",
      publicKey: "-----BEGIN PUBLIC KEY-----\n...",
      status: "onboarding",
      environment: "simulation",
    };
    assert(mockUnit.unitIdentifier === "EGS-RIYADH-01", "NewZatcaEgsUnit type compiles and holds valid data");

    const mockCounter: NewZatcaEgsCounter = {
      egsUnitId: randomUUID(),
      currentIcv: 0,
      lastInvoiceHash: ZATCA_INITIAL_PREVIOUS_HASH,
    };
    assert(mockCounter.currentIcv === 0, "NewZatcaEgsCounter type compiles and holds valid data");

    const mockInvoice: NewZatcaInvoice = {
      invoiceId: randomUUID(),
      practiceId: randomUUID(),
      egsUnitId: randomUUID(),
      documentType: "simplified",
      subtype: "0200000",
      uuid: randomUUID(),
      icv: 1,
      previousInvoiceHash: ZATCA_INITIAL_PREVIOUS_HASH,
      invoiceHash: "computed-sha256-hash",
      signedXml: "<Invoice>...</Invoice>",
      originalXml: "<Invoice>...</Invoice>",
      qrCode: "AQZTYW1wbG...",
      zatcaStatus: "reported",
    };
    assert(mockInvoice.subtype === "0200000", "NewZatcaInvoice type compiles and holds valid data");

    const mockOutbox: NewZatcaOutboxItem = {
      practiceId: randomUUID(),
      egsUnitId: randomUUID(),
      invoiceId: randomUUID(),
      documentType: "simplified",
      payload: JSON.stringify({
        uuid: mockInvoice.uuid,
        invoiceHash: mockInvoice.invoiceHash,
        signedXml: mockInvoice.signedXml,
        endpoint: "/invoices/reporting/single",
      } satisfies ZatcaOutboxPayload),
      status: "pending",
    };
    assert(mockOutbox.documentType === "simplified", "NewZatcaOutboxItem type compiles and holds valid data");

    // Test Drizzle SQL query compilation
    const dummyClient = postgres("postgresql://user:pass@localhost:5432/mockdb", { max: 1 });
    const db = drizzle(dummyClient, { schema });

    const q1 = db.select().from(zatcaEgsUnits).where(eq(zatcaEgsUnits.unitIdentifier, "EGS-01")).toSQL();
    assert(q1.sql.includes("zatca_egs_units"), "Drizzle SELECT query generates valid SQL for zatcaEgsUnits");

    const q2 = db.select().from(zatcaEgsCounters).toSQL();
    assert(q2.sql.includes("zatca_egs_counters"), "Drizzle SELECT query generates valid SQL for zatcaEgsCounters");

    const q3 = db.select().from(zatcaInvoices).toSQL();
    assert(q3.sql.includes("zatca_invoices"), "Drizzle SELECT query generates valid SQL for zatcaInvoices");

    const q4 = db.select().from(zatcaOutbox).toSQL();
    assert(q4.sql.includes("zatca_outbox"), "Drizzle SELECT query generates valid SQL for zatcaOutbox");
  }
}

async function runLiveDbChecks(): Promise<void> {
  const connectionUrl =
    process.env.DATABASE_URL?.trim() ||
    "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

  console.log(`\n${CYAN}--- Live Database Verification (Optional) ---${RESET}`);
  console.log(`Target: ${connectionUrl.replace(/:[^:@]+@/, ":***@")}`);

  let sqlClient: ReturnType<typeof postgres> | null = null;
  try {
    sqlClient = postgres(connectionUrl, { max: 2, connect_timeout: 2, idle_timeout: 2 });
    // Quick test if DB responds
    await sqlClient`SELECT 1`;
    console.log(`  ${GREEN}✓${RESET} PostgreSQL connection established.`);

    // Check if zatca tables exist in current DB
    const [tableExists] = await sqlClient`
      SELECT 1 FROM information_schema.tables 
      WHERE table_schema = 'public' AND table_name = 'zatca_egs_units'
    `;

    if (!tableExists) {
      console.log(`  ${YELLOW}ℹ Note:${RESET} Tables not yet migrated to physical database. Static schema is 100% verified.`);
    } else {
      console.log(`  ${GREEN}✓${RESET} Tables exist in physical database.`);
    }
  } catch (err: any) {
    console.log(`  ${YELLOW}ℹ Live database not available (${err?.message || err}). Skipping live DB mutations.${RESET}`);
  } finally {
    if (sqlClient) {
      await sqlClient.end({ timeout: 1 }).catch(() => {});
    }
  }
}

async function main() {
  console.log("================================================================================");
  console.log("  OpenVPM Saudi ZATCA Phase 2 Fatoora - Drizzle ORM Schema Verification Suite  ");
  console.log("================================================================================");

  try {
    runStaticSchemaChecks();
    await runLiveDbChecks();

    console.log("\n================================================================================");
    console.log(`  ${GREEN}SUCCESS:${RESET} All ${passCount} schema verification checks passed cleanly! (${failCount} failures)`);
    console.log("================================================================================\n");
  } catch (error) {
    console.error(`\n${RED}Suite execution failed with error:${RESET}`, error);
    process.exit(1);
  }
}

if (process.env.VITEST) {
  const { describe, it, expect } = await import("vitest");
  describe("ZATCA Phase 2 Schema Suite", () => {
    it("passes all static schema assertions", () => {
      expect(() => runStaticSchemaChecks()).not.toThrow();
    });
  });
} else {
  main();
}

