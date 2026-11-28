import { config } from "dotenv";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Resolves the monorepo root `.env` path deterministically, whether invoked from
 * the repository root, package directories (packages/db, apps/web), or nested subdirectories.
 */
export function resolveRepoEnvPath(fromDir?: string): string {
  // packages/db is at <repoRoot>/packages/db, so repoRoot is 2 levels up from here
  const baseDir = fromDir ?? dirname(fileURLToPath(import.meta.url));
  const candidateFromModule = resolve(baseDir, "../../.env");
  if (existsSync(candidateFromModule)) {
    return candidateFromModule;
  }

  // Check current working directory
  const candidateFromCwd = resolve(process.cwd(), ".env");
  if (existsSync(candidateFromCwd)) {
    return candidateFromCwd;
  }

  // Check two levels up from cwd (if run from packages/db)
  const candidateFromCwdParent = resolve(process.cwd(), "../../.env");
  if (existsSync(candidateFromCwdParent)) {
    return candidateFromCwdParent;
  }

  // Walk up from cwd to find .env within repository boundaries
  let curr = process.cwd();
  while (curr && curr !== dirname(curr)) {
    const candidate = resolve(curr, ".env");
    if (existsSync(candidate)) {
      return candidate;
    }
    // Don't traverse higher than the module's repo root
    if (curr === resolve(baseDir, "../..")) {
      break;
    }
    curr = dirname(curr);
  }

  // Return the canonical repoRoot .env path even if the file is not yet created
  return candidateFromModule;
}

export function loadDbEnv(fromDir?: string): ReturnType<typeof config> {
  const envPath = resolveRepoEnvPath(fromDir);
  return config({ path: envPath });
}

// Auto-load once when module is loaded if DATABASE_URL is not yet present
if (!process.env.DATABASE_URL) {
  loadDbEnv();
}
