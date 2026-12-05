import "./env";

import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import postgres from "postgres";
import { assertRlsDeploymentCapability } from "./rls-preflight";

function nonBlankEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

const url = nonBlankEnv("DATABASE_URL");
if (!url) {
  console.error("DATABASE_URL not set");
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const sqlText = readFileSync(join(here, "rls", "enable-rls.sql"), "utf8");

const sql = postgres(url, { max: 1 });
try {
  // Fail before role/password, grant, function, policy, or table mutations when
  // the deployment credential cannot manage every object touched below.
  await assertRlsDeploymentCapability(sql);

  // 1) Optional openpims_admin role. Nothing in the app connects as it, so it
  // is only created when the operator supplies a password: a role with a
  // published default password would let anyone who reads this repo in. It is
  // not a superuser (superusers bypass RLS and can read every clinic) unless
  // the operator opts in explicitly.
  const [admin] = await sql<
    Array<{ rolsuper: boolean; isCurrentUser: boolean }>
  >`select rolsuper, rolname = current_user as "isCurrentUser"
      from pg_roles where rolname = 'openpims_admin'`;
  const adminPw = nonBlankEnv("OPENPIMS_ADMIN_DB_PASSWORD");
  const adminSuperuser =
    process.env.OPENPIMS_ADMIN_DB_SUPERUSER?.trim() === "true";
  if (!admin) {
    if (!adminPw) {
      console.log(
        "• openpims_admin role not created: set OPENPIMS_ADMIN_DB_PASSWORD " +
          "to a strong password if you want this optional administrative role.",
      );
    } else {
      const q = adminPw.replace(/'/g, "''");
      const attributes = adminSuperuser
        ? "LOGIN SUPERUSER CREATEROLE CREATEDB"
        : "LOGIN CREATEROLE CREATEDB";
      await sql.unsafe(`CREATE ROLE openpims_admin ${attributes} PASSWORD '${q}'`);
      console.log(
        adminSuperuser
          ? "✓ created openpims_admin role (SUPERUSER, opted in via OPENPIMS_ADMIN_DB_SUPERUSER)"
          : "✓ created openpims_admin role",
      );
    }
  } else {
    if (adminPw) {
      const q = adminPw.replace(/'/g, "''");
      await sql.unsafe(`ALTER ROLE openpims_admin PASSWORD '${q}'`);
      console.log("✓ rotated openpims_admin password");
    }
    // Existing installs may carry a superuser openpims_admin created by older
    // versions of this script. Changing role attributes is an operator
    // decision, so only warn. When it is the connecting owner role (as in the
    // Docker Compose stack), it is the cluster bootstrap user and expected.
    if (admin.rolsuper && !admin.isCurrentUser && !adminSuperuser) {
      console.warn(
        "! openpims_admin is a SUPERUSER and bypasses Row-Level Security. " +
          "If it was created by an older `pnpm db:rls` with the default " +
          "password, rotate its password now and consider " +
          "`ALTER ROLE openpims_admin NOSUPERUSER`.",
      );
    }
  }

  // 2) Ensure the least-privilege app role exists BEFORE the grants run. No
  // credential is committed: the password comes from OPENPIMS_APP_DB_PASSWORD.
  const [exists] =
    await sql`select 1 from pg_roles where rolname = 'openpims_app'`;
  const appPw = nonBlankEnv("OPENPIMS_APP_DB_PASSWORD");
  if (!exists) {
    if (!appPw) {
      console.error(
        "openpims_app role does not exist. Create it with a strong password, " +
          "or set OPENPIMS_APP_DB_PASSWORD and re-run `pnpm db:rls`.",
      );
      process.exit(1);
    }
    const q = appPw.replace(/'/g, "''"); // escape single quotes
    await sql.unsafe(`CREATE ROLE openpims_app LOGIN PASSWORD '${q}'`);
    console.log("✓ created openpims_app role");
  } else if (appPw) {
    const q = appPw.replace(/'/g, "''");
    await sql.unsafe(`ALTER ROLE openpims_app PASSWORD '${q}'`);
    console.log("✓ rotated openpims_app password");
  }

  // 3) openpims_anon is kept only as an inert NOLOGIN role so older installs
  // that reference it keep working. Nothing in the app connects as it, and
  // enable-rls.sql revokes every privilege it used to hold.
  if (nonBlankEnv("OPENPIMS_ANON_DB_PASSWORD")) {
    console.warn(
      "! OPENPIMS_ANON_DB_PASSWORD is deprecated and ignored: openpims_anon " +
        "is always NOLOGIN. Remove the variable.",
    );
  }
  const [anon] = await sql<Array<{ rolcanlogin: boolean }>>`
    select rolcanlogin from pg_roles where rolname = 'openpims_anon'`;
  if (!anon) {
    await sql.unsafe(`CREATE ROLE openpims_anon NOLOGIN`);
    console.log("✓ created openpims_anon role (NOLOGIN)");
  } else if (anon.rolcanlogin) {
    await sql.unsafe(`ALTER ROLE openpims_anon NOLOGIN PASSWORD NULL`);
    console.log("✓ disabled login for openpims_anon");
  }

  // Simple protocol so the multi-statement / DO-block migration runs as one.
  await sql.unsafe(sqlText).simple();
  console.log("✓ RLS policies applied (run as the DB owner).");
} catch (err) {
  console.error(
    "✗ Failed to apply RLS policies:",
    err instanceof Error ? err.message : err,
  );
  process.exitCode = 1;
} finally {
  await sql.end();
}
