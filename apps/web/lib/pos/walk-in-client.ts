import { createHash } from "node:crypto";
import { and, eq, or } from "drizzle-orm";
import { clients } from "@openpims/db";

/** Legacy static walk-in client UUID previously used in mock seeds. */
export const LEGACY_STATIC_WALK_IN_CLIENT_ID =
  "00000000-0000-0000-0000-000000000010";

/**
 * Derives a deterministic RFC 4122 v4-formatted UUID from a practice ID.
 * Guarantees distinct, non-colliding UUIDs across different practices while ensuring
 * deterministic convergence within the same practice across concurrent workers.
 */
export function derivePracticeWalkInClientId(practiceId: string): string {
  const hash = createHash("sha256")
    .update(`openvpm:pos:walkin:${practiceId}`)
    .digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/**
 * Resolves or safely creates a tenant-scoped walk-in cash customer for the given practice.
 *
 * Rules:
 * 1. Never hijacks arbitrary clinic clients (no `limit(1)` without identity match).
 * 2. Scoped strictly to `practiceId` to satisfy PostgreSQL Row-Level Security (RLS)
 *    and foreign key constraints (`invoices_client_tenant_fk`).
 * 3. Preserves backward-compatibility: If this specific practice already owns the legacy
 *    `00000000-0000-0000-0000-000000000010` record, that client ID is preserved and returned,
 *    keeping all historical invoice linkages intact.
 * 4. Idempotent across repeated initializations and concurrent checkouts.
 */
export async function resolveOrCreateWalkInClient(
  practiceId: string,
  db: any
): Promise<string> {
  // 1. Check if this practice already has a designated walk-in client
  const [existing] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(
      and(
        eq(clients.practiceId, practiceId),
        or(
          and(
            eq(clients.externalSource, "system_pos"),
            eq(clients.externalId, "walk_in")
          ),
          eq(clients.id, LEGACY_STATIC_WALK_IN_CLIENT_ID)
        )
      )
    )
    .limit(1);

  if (existing?.id) {
    return existing.id;
  }

  // 2. Deterministic UUID scoped to this practice
  const deterministicId = derivePracticeWalkInClientId(practiceId);

  // 3. Insert walk-in client for this practice
  try {
    const query = db.insert(clients).values({
      id: deterministicId,
      practiceId,
      firstName: "عميل نقدي",
      lastName: "عابر",
      externalSource: "system_pos",
      externalId: "walk_in",
    });

    if (typeof (query as any)?.onConflictDoNothing === "function") {
      await (query as any).onConflictDoNothing();
    } else {
      await query;
    }
  } catch {
    // Suppress concurrent collision races; subsequent select resolves the winner
  }

  // 4. Return confirmed ID from DB
  const [confirmed] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(
      and(
        eq(clients.practiceId, practiceId),
        or(
          eq(clients.id, deterministicId),
          and(
            eq(clients.externalSource, "system_pos"),
            eq(clients.externalId, "walk_in")
          )
        )
      )
    )
    .limit(1);

  return confirmed?.id || deterministicId;
}
