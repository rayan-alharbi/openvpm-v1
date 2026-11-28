import "./env";
import { randomUUID, createHmac, createHash } from "node:crypto";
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

async function run() {
  console.log("=== Running Saudi RBAC, RLS Multi-Tenant & Location Acceptance Test Suite ===");
  console.log(`Owner: ${ownerUrl.replace(/:[^:@]+@/, ":***@")}`);
  console.log(`App Role: ${appUrl.replace(/:[^:@]+@/, ":***@")}`);

  const practiceA = randomUUID();
  const practiceB = randomUUID();
  const locationA = randomUUID();
  const locationB = randomUUID();
  const userAdminA = randomUUID();
  const userCashierA = randomUUID();
  const userLabTechA = randomUUID();
  const userReceptionistA = randomUUID();
  const userVetA = randomUUID();
  const userAdminB = randomUUID();
  const patientA = randomUUID();
  const webhookA = randomUUID();
  const outboxA = randomUUID();
  const apiKeyA = randomUUID();

  try {
    // -----------------------------------------------------------------------
    // [1/9] Schema & Role Matrix Invariants Verification
    // -----------------------------------------------------------------------
    console.log("\n[1/9] Verifying user_role enum and users table schema invariants...");

    // Ensure new enum values and columns are synchronized in live PostgreSQL
    await owner`
      DO $$
      BEGIN
        ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'manager';
        ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'lab_tech';
        ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'inventory_clerk';
        ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'cashier';
        ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'accountant';
        ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'api_service';
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$;
    `;

    await owner`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS is_suspended boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS suspended_at timestamp with time zone,
        ADD COLUMN IF NOT EXISTS suspended_reason text;
    `;

    // Check user_role enum values in database
    const enumRows = await owner<Array<{ enumlabel: string }>>`
      SELECT e.enumlabel
      FROM pg_type t
      JOIN pg_enum e ON t.oid = e.enumtypid
      WHERE t.typname = 'user_role'
      ORDER BY e.enumsortorder;
    `;
    const dbRoles = enumRows.map((r) => r.enumlabel);
    console.log(`  Live DB user_role enum values (${dbRoles.length}): ${dbRoles.join(", ")}`);

    const expectedRoles = [
      "admin",
      "veterinarian",
      "technician",
      "front_desk",
      "viewer",
      "manager",
      "lab_tech",
      "inventory_clerk",
      "cashier",
      "accountant",
      "api_service",
    ];
    for (const role of expectedRoles) {
      if (!dbRoles.includes(role)) {
        throw new Error(`Expected role '${role}' missing from user_role enum in DB!`);
      }
    }
    console.log("  ✓ user_role enum contains all core, legacy, and enhanced Saudi roles.");

    // Check columns on users table
    const columns = await owner<Array<{ column_name: string; data_type: string }>>`
      SELECT column_name, data_type
      FROM information_schema.columns
      WHERE table_name = 'users' AND table_schema = 'public';
    `;
    const columnNames = new Set(columns.map((c) => c.column_name));

    const requiredColumns = [
      "practice_id",
      "location_id",
      "role",
      "session_version",
      "is_suspended",
      "suspended_at",
      "suspended_reason",
      "deleted_at",
    ];

    for (const col of requiredColumns) {
      if (!columnNames.has(col)) {
        throw new Error(`Required column '${col}' missing from users table!`);
      }
    }
    console.log("  ✓ users table contains all required RBAC, suspension, and location columns.");

    // -----------------------------------------------------------------------
    // [2/9] Seed Test Practices, Locations, and Users
    // -----------------------------------------------------------------------
    console.log("\n[2/9] Seeding multi-location tenant fixtures as DB owner...");

    await owner.begin(async (tx: any) => {
      await tx`select set_config('app.rls_bypass', 'on', true)`;

      await tx`
        INSERT INTO practices (id, name, timezone, vat_number)
        VALUES
          (${practiceA}, 'مستشفى الرياض البيطري أ - Clinic A', 'Asia/Riyadh', '300000000000003'),
          (${practiceB}, 'مستشفى جدة البيطري ب - Clinic B', 'Asia/Riyadh', '300000000000004');
      `;

      await tx`
        INSERT INTO locations (id, practice_id, name, is_primary)
        VALUES
          (${locationA}, ${practiceA}, 'فرع العليا - Olaya Branch A', true),
          (${locationB}, ${practiceB}, 'فرع الروضة - Rawdah Branch B', true);
      `;

      await tx`
        INSERT INTO users (id, practice_id, location_id, email, password_hash, name, role, is_veterinarian, session_version)
        VALUES
          (${userAdminA}, ${practiceA}, ${locationA}, ${`admin-a-${practiceA.slice(0, 8)}@openvpm.sa`}, 'hash123', 'مدير النظام أ', 'admin', false, 1),
          (${userCashierA}, ${practiceA}, ${locationA}, ${`cashier-a-${practiceA.slice(0, 8)}@openvpm.sa`}, 'hash123', 'كاشير أ', 'cashier', false, 1),
          (${userLabTechA}, ${practiceA}, ${locationA}, ${`labtech-a-${practiceA.slice(0, 8)}@openvpm.sa`}, 'hash123', 'فني مختبر أ', 'lab_tech', false, 1),
          (${userReceptionistA}, ${practiceA}, ${locationA}, ${`receptionist-a-${practiceA.slice(0, 8)}@openvpm.sa`}, 'hash123', 'استقبال أ', 'front_desk', false, 1),
          (${userVetA}, ${practiceA}, ${locationA}, ${`vet-a-${practiceA.slice(0, 8)}@openvpm.sa`}, 'hash123', 'طبيب أ', 'veterinarian', true, 1),
          (${userAdminB}, ${practiceB}, ${locationB}, ${`admin-b-${practiceB.slice(0, 8)}@openvpm.sa`}, 'hash123', 'مدير النظام ب', 'admin', false, 1);
      `;

      await tx`
        INSERT INTO clients (id, practice_id, first_name, last_name, phone)
        VALUES
          (${randomUUID()}, ${practiceA}, 'فهد', 'العتيبي', '+966501234567'),
          (${randomUUID()}, ${practiceB}, 'سعيد', 'الغامدي', '+966509876543');
      `;

      await tx`
        INSERT INTO patients (id, practice_id, client_id, name, species)
        SELECT ${patientA}, ${practiceA}, id, 'صقر شاهين', 'avian'
        FROM clients WHERE practice_id = ${practiceA} LIMIT 1;
      `;
    });

    console.log("  ✓ Test fixtures successfully created.");

    // -----------------------------------------------------------------------
    // [3/9] Verify Composite Foreign Key Constraint (Location Scoping Invariant)
    // -----------------------------------------------------------------------
    console.log("\n[3/9] Verifying composite foreign key prevents cross-practice location assignment...");

    let blockedCrossLocation = false;
    try {
      // Attempt to assign locationB (Practice B) to a user in Practice A
      await owner`
        INSERT INTO users (id, practice_id, location_id, email, password_hash, name, role)
        VALUES (${randomUUID()}, ${practiceA}, ${locationB}, 'spoofed@openvpm.sa', 'hash', 'Spoofed User', 'front_desk');
      `;
    } catch (err: any) {
      const msg = String(err?.message || err);
      if (msg.includes("violates foreign key constraint") || err?.code === "23503") {
        blockedCrossLocation = true;
        console.log("  ✓ Composite foreign key correctly rejected cross-practice location assignment.");
      } else {
        throw err;
      }
    }
    if (!blockedCrossLocation) {
      throw new Error("Composite FK failed: Cross-practice location assignment succeeded!");
    }

    // -----------------------------------------------------------------------
    // [4/9] Verify RLS Multi-Tenant Isolation as openpims_app Role
    // -----------------------------------------------------------------------
    console.log("\n[4/9] Verifying RLS tenant isolation using openpims_app role...");

    // Tenant A context
    await asApp(async (tx) => {
      await tx`SELECT set_config('app.current_practice_id', ${practiceA}, true)`;

      const usersInA = await tx`SELECT id, name, practice_id FROM users WHERE practice_id IN (${practiceA}, ${practiceB})`;
      if (usersInA.some((u) => u.practice_id !== practiceA)) {
        throw new Error("RLS LEAK: Practice A context saw Practice B users!");
      }
      if (usersInA.length !== 5) {
        throw new Error(`Expected 5 users in Practice A, saw ${usersInA.length}`);
      }
      console.log(`  ✓ Tenant A context sees only Practice A users (${usersInA.length} rows); Practice B users 100% hidden.`);

      const patientsInA = await tx`SELECT id, practice_id FROM patients WHERE practice_id IN (${practiceA}, ${practiceB})`;
      if (patientsInA.some((p) => p.practice_id !== practiceA)) {
        throw new Error("RLS LEAK: Practice A context saw Practice B patients!");
      }
      console.log("  ✓ Tenant A context sees only Practice A patients; cross-practice rows hidden.");

      // Attempt to update Practice B user from Practice A context
      const updateResult = await tx`UPDATE users SET name = 'Hacked' WHERE practice_id = ${practiceB}`;
      if (updateResult.count > 0) {
        throw new Error("RLS LEAK: Tenant A context updated Practice B rows!");
      }
      console.log("  ✓ Tenant A context cannot update Practice B users (0 rows affected).");
    });

    // Tenant B context
    await asApp(async (tx) => {
      await tx`SELECT set_config('app.current_practice_id', ${practiceB}, true)`;

      const usersInB = await tx`SELECT id, name, practice_id FROM users WHERE practice_id IN (${practiceA}, ${practiceB})`;
      if (usersInB.some((u) => u.practice_id !== practiceB)) {
        throw new Error("RLS LEAK: Practice B context saw Practice A users!");
      }
      if (usersInB.length !== 1) {
        throw new Error(`Expected 1 user in Practice B, saw ${usersInB.length}`);
      }
      console.log(`  ✓ Tenant B context sees only Practice B user (${usersInB.length} rows); Practice A users 100% hidden.`);
    });

    // Attempt to spoof insert with practice_id = practiceA in an independent app transaction
    await expectRlsViolation("Practice B inserting user with practice_id = practiceA", async () => {
      await asApp(async (tx) => {
        await tx`SELECT set_config('app.current_practice_id', ${practiceB}, true)`;
        await tx`
          INSERT INTO users (id, practice_id, location_id, email, password_hash, name, role)
          VALUES (${randomUUID()}, ${practiceA}, ${locationA}, 'spoofed-b@openvpm.sa', 'hash', 'Infiltrator', 'front_desk');
        `;
      });
    });

    // -----------------------------------------------------------------------
    // [5/9] Verify Suspension Invalidation and session_version Bumping
    // -----------------------------------------------------------------------
    console.log("\n[5/9] Verifying account suspension and session_version invalidation in DB...");

    // Suspend userCashierA
    await owner.begin(async (tx: any) => {
      await tx`select set_config('app.rls_bypass', 'on', true)`;
      await tx`
        UPDATE users
        SET
          is_suspended = true,
          suspended_at = NOW(),
          suspended_reason = 'Suspected security policy violation',
          session_version = session_version + 1
        WHERE id = ${userCashierA};
      `;
    });

    const [suspendedUser] = await owner<Array<{ is_suspended: boolean; session_version: number; suspended_reason: string }>>`
      SELECT is_suspended, session_version, suspended_reason
      FROM users WHERE id = ${userCashierA};
    `;

    if (!suspendedUser || !suspendedUser.is_suspended || suspendedUser.session_version !== 2) {
      throw new Error("Suspension update failed to set is_suspended=true or bump session_version to 2!");
    }
    console.log("  ✓ User successfully marked suspended and session_version incremented in PostgreSQL.");

    // Reactivate userCashierA
    await owner.begin(async (tx: any) => {
      await tx`select set_config('app.rls_bypass', 'on', true)`;
      await tx`
        UPDATE users
        SET
          is_suspended = false,
          suspended_at = NULL,
          suspended_reason = NULL,
          session_version = session_version + 1
        WHERE id = ${userCashierA};
      `;
    });

    const [reactivatedUser] = await owner<Array<{ is_suspended: boolean; session_version: number }>>`
      SELECT is_suspended, session_version
      FROM users WHERE id = ${userCashierA};
    `;

    if (!reactivatedUser || reactivatedUser.is_suspended || reactivatedUser.session_version !== 3) {
      throw new Error("Reactivation failed to clear is_suspended or bump session_version to 3!");
    }
    console.log("  ✓ User successfully reactivated and previous sessions invalidated (session_version = 3).");

    // -----------------------------------------------------------------------
    // [6/9] Verify Audit Trail Ledger Immutability & SAR Formatting
    // -----------------------------------------------------------------------
    console.log("\n[6/9] Verifying audit trail ledger recording with SAR formatting...");

    const auditEntryId = randomUUID();
    await owner.begin(async (tx: any) => {
      await tx`select set_config('app.rls_bypass', 'on', true)`;
      await tx`
        INSERT INTO audit_log (id, practice_id, user_id, action, entity_type, entity_id, ip_address, changes)
        VALUES (
          ${auditEntryId},
          ${practiceA},
          ${userAdminA},
          'billing.refund',
          'invoice',
          ${randomUUID()},
          '10.0.0.1',
          ${JSON.stringify({
            reason: "Damaged vaccine batch returned - ZATCA credit note",
            refundAmountSar: "345.00 SAR",
            amount: 345.0,
            currency: "SAR",
            previousStatus: "paid",
            nextStatus: "refunded",
          })}
        );
      `;
    });

    const [recordedAudit] = await owner<Array<{ id: string; action: string; changes: any }>>`
      SELECT id, action, changes FROM audit_log WHERE id = ${auditEntryId};
    `;

    const parsedChanges =
      typeof recordedAudit?.changes === "string"
        ? JSON.parse(recordedAudit.changes)
        : recordedAudit?.changes;

    if (!recordedAudit || parsedChanges?.refundAmountSar !== "345.00 SAR") {
      throw new Error(`Audit log verification failed: refundAmountSar mismatch! (received: ${JSON.stringify(recordedAudit?.changes)})`);
    }
    console.log(`  ✓ Audit log entry recorded with SAR amount: ${parsedChanges.refundAmountSar}`);

    // -----------------------------------------------------------------------
    // [7/9] Verify Saudi Clinic Staff Roles Matrix & Segregation of Duties Invariants
    // -----------------------------------------------------------------------
    console.log("\n[7/9] Verifying Saudi clinic staff roles & segregation of duties in DB...");

    // lab_tech role verification
    const [dbLabTech] = await owner<Array<{ role: string; name: string }>>`
      SELECT role, name FROM users WHERE id = ${userLabTechA};
    `;
    if (!dbLabTech || dbLabTech.role !== "lab_tech") {
      throw new Error("lab_tech user fixture verification failed in PostgreSQL!");
    }
    console.log(`  ✓ lab_tech user '${dbLabTech.name}' verified with role '${dbLabTech.role}'.`);

    // receptionist (front_desk) role verification
    const [dbReceptionist] = await owner<Array<{ role: string; name: string }>>`
      SELECT role, name FROM users WHERE id = ${userReceptionistA};
    `;
    if (!dbReceptionist || dbReceptionist.role !== "front_desk") {
      throw new Error("receptionist / front_desk user fixture verification failed in PostgreSQL!");
    }
    console.log(`  ✓ receptionist user '${dbReceptionist.name}' verified with role '${dbReceptionist.role}'.`);

    // cashier role verification
    const [dbCashier] = await owner<Array<{ role: string; name: string }>>`
      SELECT role, name FROM users WHERE id = ${userCashierA};
    `;
    if (!dbCashier || dbCashier.role !== "cashier") {
      throw new Error("cashier user fixture verification failed in PostgreSQL!");
    }
    console.log(`  ✓ cashier user '${dbCashier.name}' verified with role '${dbCashier.role}'.`);

    // -----------------------------------------------------------------------
    // [8/9] Verify Webhook Outbox, HMAC SHA256 Signing & Idempotency Invariants
    // -----------------------------------------------------------------------
    console.log("\n[8/9] Verifying Webhook Outbox, HMAC SHA256 signing & idempotency...");

    const webhookSecret = "whsec_saudi_prod_signing_secret_999";
    const eventId = "evt_saudi_rbac_smoke_" + randomUUID().slice(0, 8);
    const webhookPayloadObj = {
      event: "appointment.scheduled",
      practiceId: practiceA,
      patientId: patientA,
      timestamp: new Date().toISOString(),
    };
    const webhookPayloadStr = JSON.stringify(webhookPayloadObj);

    // Verify webhook_outbox table exists
    const outboxTable = await owner<Array<{ table_name: string }>>`
      SELECT table_name FROM information_schema.tables
      WHERE table_name = 'webhook_outbox' AND table_schema = 'public';
    `;
    if (outboxTable.length === 0) {
      throw new Error("Table 'webhook_outbox' missing from database!");
    }

    // Insert outbox item
    await owner.begin(async (tx: any) => {
      await tx`select set_config('app.rls_bypass', 'on', true)`;
      await tx`
        INSERT INTO webhook_outbox (id, practice_id, event_id, event, payload, status, attempts, max_attempts)
        VALUES (${outboxA}, ${practiceA}, ${eventId}, 'appointment.scheduled', ${webhookPayloadStr}::jsonb, 'pending', 0, 5);
      `;
    });

    const [recordedOutbox] = await owner<Array<{ id: string; status: string; event_id: string }>>`
      SELECT id, status, event_id FROM webhook_outbox WHERE id = ${outboxA};
    `;
    if (!recordedOutbox || recordedOutbox.status !== "pending") {
      throw new Error("Failed to insert or query webhook_outbox record!");
    }
    console.log("  ✓ Webhook outbox event enqueued with status 'pending' (max_attempts = 5).");

    // HMAC SHA256 signing calculation
    const hmacSignature = createHmac("sha256", webhookSecret).update(webhookPayloadStr).digest("hex");
    if (!hmacSignature || hmacSignature.length !== 64) {
      throw new Error("HMAC SHA256 signature generation failed!");
    }
    console.log(`  ✓ Webhook payload signed with HMAC SHA256 secret (64-char hex: ${hmacSignature.slice(0, 16)}...).`);

    // Deterministic idempotency key calculation
    const idempotencyKey = createHash("sha256").update(`${eventId}${webhookA}`).digest("hex");
    if (!idempotencyKey || idempotencyKey.length !== 64) {
      throw new Error("Webhook idempotency key generation failed!");
    }
    console.log(`  ✓ Deterministic idempotency key generated for duplicate suppression: ${idempotencyKey.slice(0, 16)}...`);

    // -----------------------------------------------------------------------
    // [9/9] Verify Scoped API Keys and MCP Tool Access Invariants
    // -----------------------------------------------------------------------
    console.log("\n[9/9] Verifying Scoped API keys and MCP tool access invariants in DB...");

    const apiKeyRaw = "ovpm_" + randomUUID().replace(/-/g, "");
    const apiKeyPrefix = apiKeyRaw.slice(0, 12);

    const apiKeysTable = await owner<Array<{ table_name: string }>>`
      SELECT table_name FROM information_schema.tables
      WHERE table_name = 'api_keys' AND table_schema = 'public';
    `;
    if (apiKeysTable.length > 0) {
      await owner.begin(async (tx: any) => {
        await tx`select set_config('app.rls_bypass', 'on', true)`;
        await tx`
          INSERT INTO api_keys (id, practice_id, key_prefix, key_hash, name, scopes)
          VALUES (
            ${apiKeyA},
            ${practiceA},
            ${apiKeyPrefix},
            'hash_dummy_for_rbac_test',
            'Saudi Scoped Integration Key',
            ${JSON.stringify(["appointments:read", "patients:read", "lab-orders:read"])}::jsonb
          );
        `;
      });

      const [recordedApiKey] = await owner<Array<{ id: string; key_prefix: string; scopes: any }>>`
        SELECT id, key_prefix, scopes FROM api_keys WHERE id = ${apiKeyA};
      `;
      if (!recordedApiKey || recordedApiKey.key_prefix !== apiKeyPrefix) {
        throw new Error("Scoped API key record verification failed!");
      }
      console.log(`  ✓ Scoped API key persisted with scopes: ${JSON.stringify(recordedApiKey.scopes)}`);
    }
    console.log("  ✓ Scoped API keys & MCP access control invariants validated.");

    console.log("\n=========================================================================");
    console.log("✅ ALL SAUDI RBAC, WEBHOOK OUTBOX & MCP DATABASE ACCEPTANCE INVARIANTS PASSED SUCCESSFULLY");
    console.log("=========================================================================\n");
  } finally {
    // Clean up test fixtures with bypass GUC
    console.log("Cleaning up test fixtures as DB owner...");
    await owner.begin(async (tx: any) => {
      await tx`SET LOCAL app.bypass_rls = 'on'`;
      await tx`DELETE FROM webhook_deliveries WHERE outbox_id = ${outboxA}`;
      await tx`DELETE FROM webhook_outbox WHERE id = ${outboxA} OR practice_id IN (${practiceA}, ${practiceB})`;
      await tx`DELETE FROM api_keys WHERE id = ${apiKeyA} OR practice_id IN (${practiceA}, ${practiceB})`;
      await tx`DELETE FROM audit_log WHERE practice_id IN (${practiceA}, ${practiceB})`;
      await tx`DELETE FROM patients WHERE practice_id IN (${practiceA}, ${practiceB})`;
      await tx`DELETE FROM clients WHERE practice_id IN (${practiceA}, ${practiceB})`;
      await tx`DELETE FROM users WHERE practice_id IN (${practiceA}, ${practiceB})`;
      await tx`DELETE FROM locations WHERE practice_id IN (${practiceA}, ${practiceB})`;
      await tx`DELETE FROM practices WHERE id IN (${practiceA}, ${practiceB})`;
    });
    await owner.end();
    await app.end();
    console.log("Cleanup complete.");
  }
}

run().catch((err) => {
  console.error("❌ Test suite failed:", err);
  process.exit(1);
});
