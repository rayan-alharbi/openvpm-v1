import { describe, expect, it } from "vitest";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveRepoEnvPath, loadDbEnv } from "../../../../packages/db/env";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "../../../..");

describe("Issue #327: Environment variable resolution across monorepo root and subdirectories", () => {
  it("resolves the repository root .env when called from repo root", () => {
    const originalCwd = process.cwd();
    try {
      process.chdir(repoRoot);
      const envPath = resolveRepoEnvPath();
      expect(envPath).toBe(resolve(repoRoot, ".env"));
      expect(envPath).not.toContain(resolve(repoRoot, "..", ".env"));
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("resolves the repository root .env when called from packages/db subdirectory", () => {
    const originalCwd = process.cwd();
    const dbDir = resolve(repoRoot, "packages/db");
    try {
      process.chdir(dbDir);
      const envPath = resolveRepoEnvPath();
      expect(envPath).toBe(resolve(repoRoot, ".env"));
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("resolves the repository root .env when called from apps/web subdirectory", () => {
    const originalCwd = process.cwd();
    const webDir = resolve(repoRoot, "apps/web");
    try {
      process.chdir(webDir);
      const envPath = resolveRepoEnvPath();
      expect(envPath).toBe(resolve(repoRoot, ".env"));
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("does not throw and loads environment deterministically", () => {
    expect(() => loadDbEnv()).not.toThrow();
  });
});
