import { envFlagEnabled } from "@/lib/env-bool";

// Env-only half of the RLS role check. It must not import the database client:
// instrumentation.ts loads it, and Next.js also compiles instrumentation for
// the Edge runtime, where Node built-ins (and so the DB client) cannot resolve.
// The role query itself lives in lib/rls-assertion.ts.

// Row-Level Security only protects clinics from each other when the app
// connects as a role that is not a superuser, has no BYPASSRLS, and does not
// own the tenant tables. Self-hosted and on-prem installs need that as much as
// the hosted service, so every production start checks it.
export function shouldAssertRlsRole(): boolean {
  if (envFlagEnabled("SKIP_RLS_BOOT_ASSERTION")) return false;
  return (
    process.env.NODE_ENV === "production" ||
    envFlagEnabled("ENFORCE_RLS_BOOT_ASSERTION")
  );
}

export const RLS_ROLE_CHECK_SKIPPED_MESSAGE =
  "[openvpm] RLS role check skipped: tenant isolation relies on application filters only (SKIP_RLS_BOOT_ASSERTION=true).";

/** One clear startup line when a production server opts out of the check. */
export function logRlsRoleCheckSkippedAtStartup(): void {
  if (process.env.NODE_ENV !== "production") return;
  if (!envFlagEnabled("SKIP_RLS_BOOT_ASSERTION")) return;
  console.warn(RLS_ROLE_CHECK_SKIPPED_MESSAGE);
}
