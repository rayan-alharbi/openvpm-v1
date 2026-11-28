import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { inventoryLocations } from "@openpims/db";
import type { Database } from "@openpims/db/client";

/**
 * Ensures at least one default location exists for the practice and returns its id.
 */
export async function ensureDefaultLocation(
  db: Database,
  practiceId: string,
): Promise<string> {
  const [existing] = await db
    .select({ id: inventoryLocations.id })
    .from(inventoryLocations)
    .where(
      and(
        eq(inventoryLocations.practiceId, practiceId),
        isNull(inventoryLocations.deletedAt),
      ),
    )
    .orderBy(desc(inventoryLocations.isDefault), asc(inventoryLocations.createdAt))
    .limit(1);

  if (existing) return existing.id;

  const [created] = await db
    .insert(inventoryLocations)
    .values({
      practiceId,
      name: "Central Pharmacy (الصيدلية المركزية)",
      code: "PHARM-MAIN",
      isDefault: true,
      address: "Main Clinic Holding Area",
    })
    .returning();

  return created!.id;
}
