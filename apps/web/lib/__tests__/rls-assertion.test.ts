import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hostedRlsRoleViolations,
  logRlsRoleCheckSkippedAtStartup,
  shouldAssertRlsRole,
} from "../rls-assertion";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("hostedRlsRoleViolations", () => {
  it("flags superuser, bypassrls, and tenant table ownership", () => {
    expect(
      hostedRlsRoleViolations({
        currentUser: "postgres",
        rolBypassRls: true,
        rolSuper: true,
        ownsTenantTables: true,
      })
    ).toEqual([
      "role is superuser",
      "role has BYPASSRLS",
      "role owns tenant tables",
    ]);
  });

  it("allows a least-privilege app role", () => {
    expect(
      hostedRlsRoleViolations({
        currentUser: "openpims_app",
        rolBypassRls: false,
        rolSuper: false,
        ownsTenantTables: false,
      })
    ).toEqual([]);
  });
});

describe("shouldAssertRlsRole", () => {
  it("checks the role on every production start, hosted or self-hosted", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("HOSTED_BILLING_ENABLED", "");

    expect(shouldAssertRlsRole()).toBe(true);
  });

  it("enables forced RLS assertions with padded env flag values", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("ENFORCE_RLS_BOOT_ASSERTION", " true ");

    expect(shouldAssertRlsRole()).toBe(true);
  });

  it("treats padded skip values as an explicit RLS assertion skip", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ENFORCE_RLS_BOOT_ASSERTION", "true");
    vi.stubEnv("SKIP_RLS_BOOT_ASSERTION", " true ");

    expect(shouldAssertRlsRole()).toBe(false);
  });

  it("stays off in development unless forced", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("ENFORCE_RLS_BOOT_ASSERTION", "TRUE");

    expect(shouldAssertRlsRole()).toBe(false);
  });
});

describe("logRlsRoleCheckSkippedAtStartup", () => {
  it("warns once when production skips the role check", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SKIP_RLS_BOOT_ASSERTION", "true");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    logRlsRoleCheckSkippedAtStartup();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain(
      "RLS role check skipped: tenant isolation relies on application filters only"
    );
  });

  it("stays quiet when the check runs or outside production", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    vi.stubEnv("NODE_ENV", "production");
    logRlsRoleCheckSkippedAtStartup();
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("SKIP_RLS_BOOT_ASSERTION", "true");
    logRlsRoleCheckSkippedAtStartup();

    expect(warn).not.toHaveBeenCalled();
  });
});

describe("instrumentation import boundary", () => {
  // Next.js compiles instrumentation.ts for the Edge runtime too. Webpack
  // resolves every import() it can see, even behind a NEXT_RUNTIME check, so
  // a module that reaches the database client (dotenv, node:fs, postgres)
  // breaks `next build`. The startup log must come from an env-only module.
  const webRoot = path.resolve(__dirname, "..", "..");

  it("loads the startup skip warning from a module without database imports", () => {
    const instrumentation = readFileSync(path.join(webRoot, "instrumentation.ts"), "utf8");
    expect(instrumentation).not.toMatch(/["']@\/lib\/rls-assertion["']/);
    expect(instrumentation).toMatch(/["']@\/lib\/rls-boot-flags["']/);

    const flags = readFileSync(path.join(webRoot, "lib", "rls-boot-flags.ts"), "utf8");
    const imports = [...flags.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    expect(imports).toEqual(["@/lib/env-bool"]);
  });
});
