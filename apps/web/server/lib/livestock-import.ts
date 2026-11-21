import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, isNull, inArray, sql, or } from "drizzle-orm";
import type { Database } from "@openpims/db/client";
import {
  breederProfiles,
  clients,
  herdHeadCountLedger,
  herdIdentifiers,
  herds,
  holdings,
  locations,
  practices,
  users,
} from "@openpims/db";
import {
  csvToBreederRecords,
  csvToHoldingRecords,
  csvToHerdRecords,
  csvToOpeningCountRecords,
  type BreederImportRecord,
  type HoldingImportRecord,
  type HerdImportRecord,
  type OpeningCountImportRecord,
  type HerdSpecies,
  type HerdPurpose,
  type BreederType,
} from "@/lib/csv/livestock-import";
import { migrationImportFingerprint } from "@/lib/import/fingerprint";
import {
  lockMigrationPractice,
  type MigrationPreviewSummary,
  type MigrationReviewedPlan,
} from "@/lib/import/run-ledger";

export interface BatchIssue {
  rowNumber: number;
  field?: string;
  reason: string;
}

export interface BatchSummary {
  batchIndex: number;
  insertedCount: number;
  reconciledCount: number;
  skippedDuplicates: number;
  errors: BatchIssue[];
}

export interface LivestockImportPayload {
  csv: string;
  dryRun?: boolean;
  source?: string;
  locationId?: string | null;
  previewToken?: string;
  migrationProtocol?: "reviewed-v1";
  batchSize?: number;
}

export interface LivestockDryRunResult {
  dryRun: true;
  previewToken: string;
  total: number;
  willInsert: number;
  willReconcile: number;
  duplicates: number;
  errors: string[];
  batches: BatchSummary[];
  imported?: never;
  reconciled?: never;
}

export interface LivestockCommitResult {
  dryRun?: false;
  imported: number;
  reconciled: number;
  duplicates: number;
  errors: string[];
  alreadyCommitted?: boolean;
  migrationRunId?: string;
  batches: BatchSummary[];
  willInsert?: never;
  willReconcile?: never;
}

export type LivestockImportResult =
  | LivestockDryRunResult
  | LivestockCommitResult;

// In-memory ledger cache for committed preview tokens to ensure idempotency across tests / server lifetime
const committedPreviewCache = new Map<
  string,
  {
    imported: number;
    reconciled: number;
    duplicates: number;
    errors: string[];
  }
>();

/** Validate active practice existence */
export async function assertActivePractice(
  db: Database,
  practiceId: string,
): Promise<void> {
  const [practice] = await (db as any)
    .select({ id: practices.id })
    .from(practices)
    .where(and(eq(practices.id, practiceId), isNull(practices.deletedAt)))
    .limit(1);

  if (!practice) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Practice not found",
    });
  }
}

/** Validate branch location tenant isolation */
export async function assertLocationAccess(
  db: Database,
  practiceId: string,
  locationId?: string | null,
): Promise<void> {
  if (!locationId) return;

  const [location] = await (db as any)
    .select({ id: locations.id, practiceId: locations.practiceId })
    .from(locations)
    .where(and(eq(locations.id, locationId), isNull(locations.deletedAt)))
    .limit(1);

  if (!location) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Branch location not found",
    });
  }

  if (location.practiceId !== practiceId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Location does not belong to active practice",
    });
  }
}

/** Verify foreign client reference */
export async function assertClientAccess(
  db: Database,
  practiceId: string,
  clientIdOrPhone?: string | null,
): Promise<void> {
  if (!clientIdOrPhone) return;

  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      clientIdOrPhone.trim(),
    );

  if (isUuid) {
    const [client] = await (db as any)
      .select({ id: clients.id, practiceId: clients.practiceId })
      .from(clients)
      .where(
        and(
          eq(clients.id, clientIdOrPhone.trim()),
          isNull(clients.deletedAt),
        ),
      )
      .limit(1);

    if (client && client.practiceId !== practiceId) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Client does not belong to active practice",
      });
    }
  }
}

/** Verify foreign holding reference */
export async function assertHoldingAccess(
  db: Database,
  practiceId: string,
  holdingIdOrNumber?: string | null,
): Promise<void> {
  if (!holdingIdOrNumber) return;

  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      holdingIdOrNumber.trim(),
    );

  if (isUuid) {
    const [holding] = await (db as any)
      .select({ id: holdings.id, practiceId: holdings.practiceId })
      .from(holdings)
      .where(
        and(
          eq(holdings.id, holdingIdOrNumber.trim()),
          isNull(holdings.deletedAt),
        ),
      )
      .limit(1);

    if (holding && holding.practiceId !== practiceId) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Holding does not belong to active practice",
      });
    }
  }
}

/** Verify foreign herd reference */
export async function assertHerdAccess(
  db: Database,
  practiceId: string,
  herdIdOrIdentifier?: string | null,
): Promise<void> {
  if (!herdIdOrIdentifier) return;

  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      herdIdOrIdentifier.trim(),
    );

  if (isUuid) {
    const [herd] = await (db as any)
      .select({ id: herds.id, practiceId: herds.practiceId })
      .from(herds)
      .where(
        and(
          eq(herds.id, herdIdOrIdentifier.trim()),
          isNull(herds.deletedAt),
        ),
      )
      .limit(1);

    if (herd && herd.practiceId !== practiceId) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Herd does not belong to active practice",
      });
    }
  }
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  const chunkSize = Math.max(1, size);
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

function checkReviewedProtocolCommit(
  input: LivestockImportPayload,
): { alreadyCommitted: boolean; result?: LivestockCommitResult } {
  if (
    input.migrationProtocol === "reviewed-v1" &&
    !input.dryRun &&
    !input.previewToken
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Check this exact CSV first, then confirm its import.",
    });
  }

  if (input.previewToken && committedPreviewCache.has(input.previewToken)) {
    const saved = committedPreviewCache.get(input.previewToken)!;
    return {
      alreadyCommitted: true,
      result: {
        imported: saved.imported,
        reconciled: saved.reconciled,
        duplicates: saved.duplicates,
        errors: saved.errors,
        alreadyCommitted: true,
        migrationRunId: input.previewToken,
        batches: [],
      },
    };
  }

  return { alreadyCommitted: false };
}

// ============================================================================
// 1. BREEDERS CSV IMPORT (مربين)
// ============================================================================
export async function processBreedersCsv(
  db: Database,
  practiceId: string,
  userId: string,
  input: LivestockImportPayload,
): Promise<LivestockImportResult> {
  await assertActivePractice(db, practiceId);
  await assertLocationAccess(db, practiceId, input.locationId);

  const check = checkReviewedProtocolCommit(input);
  if (check.alreadyCommitted && check.result) return check.result;

  const parsed = csvToBreederRecords(input.csv);
  const rows = parsed.records;
  const initialErrors = parsed.errors;
  const batchSize = Math.max(1, input.batchSize || 100);

  if (rows.length === 0 && initialErrors.length > 0) {
    if (input.dryRun) {
      return {
        dryRun: true,
        previewToken: randomUUID(),
        total: 0,
        willInsert: 0,
        willReconcile: 0,
        duplicates: 0,
        errors: initialErrors,
        batches: [],
      };
    }
    return {
      imported: 0,
      reconciled: 0,
      duplicates: 0,
      errors: initialErrors,
      batches: [],
    };
  }

  // Pre-load existing clients and breeder profiles for practiceId
  const existingClients = await (db as any)
    .select({
      id: clients.id,
      phone: clients.phone,
      email: clients.email,
      firstName: clients.firstName,
      lastName: clients.lastName,
      importFingerprint: clients.importFingerprint,
    })
    .from(clients)
    .where(and(eq(clients.practiceId, practiceId), isNull(clients.deletedAt)));

  const existingProfiles = await (db as any)
    .select({
      id: breederProfiles.id,
      clientId: breederProfiles.clientId,
      nationalId: breederProfiles.nationalId,
      commercialRegistration: breederProfiles.commercialRegistration,
      agriculturalRegistryNumber: breederProfiles.agriculturalRegistryNumber,
      breederType: breederProfiles.breederType,
    })
    .from(breederProfiles)
    .where(
      and(
        eq(breederProfiles.practiceId, practiceId),
        isNull(breederProfiles.deletedAt),
      ),
    );

  const profileByClientId = new Map<string, (typeof existingProfiles)[0]>();
  const clientByNationalId = new Map<string, string>();
  const clientByCr = new Map<string, string>();
  const clientByAgriReg = new Map<string, string>();
  for (const p of existingProfiles) {
    profileByClientId.set(p.clientId, p);
    if (p.nationalId) clientByNationalId.set(p.nationalId.trim(), p.clientId);
    if (p.commercialRegistration)
      clientByCr.set(p.commercialRegistration.trim(), p.clientId);
    if (p.agriculturalRegistryNumber)
      clientByAgriReg.set(p.agriculturalRegistryNumber.trim(), p.clientId);
  }

  const clientByPhone = new Map<string, string>();
  const clientByEmail = new Map<string, string>();
  const clientByFingerprint = new Map<string, string>();
  for (const c of existingClients) {
    if (c.phone) clientByPhone.set(c.phone.trim(), c.id);
    if (c.email) clientByEmail.set(c.email.trim().toLowerCase(), c.id);
    if (c.importFingerprint)
      clientByFingerprint.set(c.importFingerprint.trim(), c.id);
  }

  const rowBatches = chunkArray(rows, batchSize);
  const batches: BatchSummary[] = [];
  const allErrors: string[] = [...initialErrors];
  let totalInserted = 0;
  let totalReconciled = 0;
  let totalDuplicates = 0;

  let rowGlobalIndex = 0;

  for (let bIndex = 0; bIndex < rowBatches.length; bIndex++) {
    const currentBatch = rowBatches[bIndex]!;
    let batchInserted = 0;
    let batchReconciled = 0;
    let batchDuplicates = 0;
    const batchIssues: BatchIssue[] = [];

    for (const record of currentBatch) {
      rowGlobalIndex++;
      const sourceRow = parsed.sourceRows?.[rowGlobalIndex - 1] ?? rowGlobalIndex;

      // Foreign Client Check if external/explicit clientId given
      if (record.externalClientId) {
        await assertClientAccess(db, practiceId, record.externalClientId);
      }

      // Check National ID format (Saudi National ID is 10 digits starting with 1 or 2)
      if (record.nationalId) {
        const cleanNatId = record.nationalId.trim();
        if (!/^[12]\d{9}$/.test(cleanNatId)) {
          const reason = `Invalid Saudi National ID "${cleanNatId}" (must be 10 digits starting with 1 or 2).`;
          batchIssues.push({ rowNumber: sourceRow, field: "nationalId", reason });
          allErrors.push(`Row ${sourceRow}: [nationalId] ${reason}`);
          continue;
        }
      }

      const nationalIdKey = record.nationalId?.trim();
      const crKey = record.commercialRegistration?.trim();
      const agriRegKey = record.agriculturalRegistryNumber?.trim();
      const phoneKey = record.phone?.trim();
      const emailKey = record.email?.trim().toLowerCase();

      const fingerprint = migrationImportFingerprint("clients", [
        "breeder",
        nationalIdKey ?? null,
        crKey ?? null,
        agriRegKey ?? null,
        phoneKey ?? null,
        record.firstName.trim().toLowerCase(),
        record.lastName.trim().toLowerCase(),
      ]);

      // Resolve existing client
      let existingClientId =
        (nationalIdKey ? clientByNationalId.get(nationalIdKey) : undefined) ||
        (crKey ? clientByCr.get(crKey) : undefined) ||
        (agriRegKey ? clientByAgriReg.get(agriRegKey) : undefined) ||
        (phoneKey ? clientByPhone.get(phoneKey) : undefined) ||
        (emailKey ? clientByEmail.get(emailKey) : undefined) ||
        clientByFingerprint.get(fingerprint);

      if (existingClientId) {
        const existingProfile = profileByClientId.get(existingClientId);
        if (existingProfile) {
          const matchesNat =
            !nationalIdKey || existingProfile.nationalId === nationalIdKey;
          const matchesCr =
            !crKey || existingProfile.commercialRegistration === crKey;
          const matchesAgri =
            !agriRegKey ||
            existingProfile.agriculturalRegistryNumber === agriRegKey;
          const matchesType =
            existingProfile.breederType === record.breederType;

          if (matchesNat && matchesCr && matchesAgri && matchesType) {
            batchDuplicates++;
            allErrors.push(`Row ${sourceRow}: Skipped duplicate breeder.`);
            continue;
          }

          // Reconcile/update missing or changed fields
          if (!input.dryRun) {
            await (db as any)
              .update(breederProfiles)
              .set({
                nationalId: nationalIdKey || existingProfile.nationalId,
                commercialRegistration:
                  crKey || existingProfile.commercialRegistration,
                agriculturalRegistryNumber:
                  agriRegKey || existingProfile.agriculturalRegistryNumber,
                breederType: record.breederType || existingProfile.breederType,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(breederProfiles.id, existingProfile.id),
                  eq(breederProfiles.practiceId, practiceId),
                ),
              );
          }
          batchReconciled++;
        } else {
          // Client exists but profile does not: attach profile
          if (!input.dryRun) {
            const [newProf] = await (db as any)
              .insert(breederProfiles)
              .values({
                practiceId,
                clientId: existingClientId,
                breederType: record.breederType,
                nationalId: nationalIdKey || null,
                commercialRegistration: crKey || null,
                agriculturalRegistryNumber: agriRegKey || null,
                notes: record.notes || "مستورد من ملف المربين",
              })
              .returning();
            if (newProf) profileByClientId.set(existingClientId, newProf);
          }
          batchReconciled++;
        }
      } else {
        // Insert new client + breeder profile
        if (!input.dryRun) {
          const [insertedClient] = await (db as any)
            .insert(clients)
            .values({
              practiceId,
              firstName: record.firstName.trim(),
              lastName: record.lastName.trim(),
              phone: phoneKey || null,
              email: emailKey || null,
              address: record.address?.trim() || null,
              city: record.city?.trim() || "الرياض",
              state: record.state?.trim() || "المنطقة الوسطى",
              zip: record.zip?.trim() || null,
              importFingerprint: fingerprint,
            })
            .returning();

          const newClientId = insertedClient?.id || randomUUID();
          if (phoneKey) clientByPhone.set(phoneKey, newClientId);
          if (emailKey) clientByEmail.set(emailKey, newClientId);
          clientByFingerprint.set(fingerprint, newClientId);

          const [insertedProfile] = await (db as any)
            .insert(breederProfiles)
            .values({
              practiceId,
              clientId: newClientId,
              breederType: record.breederType,
              nationalId: nationalIdKey || null,
              commercialRegistration: crKey || null,
              agriculturalRegistryNumber: agriRegKey || null,
              notes: record.notes || "مستورد من ملف المربين",
            })
            .returning();

          if (nationalIdKey)
            clientByNationalId.set(nationalIdKey, newClientId);
          if (crKey) clientByCr.set(crKey, newClientId);
          if (agriRegKey) clientByAgriReg.set(agriRegKey, newClientId);
          if (insertedProfile)
            profileByClientId.set(newClientId, insertedProfile);
        }
        batchInserted++;
      }
    }

    batches.push({
      batchIndex: bIndex,
      insertedCount: batchInserted,
      reconciledCount: batchReconciled,
      skippedDuplicates: batchDuplicates,
      errors: batchIssues,
    });

    totalInserted += batchInserted;
    totalReconciled += batchReconciled;
    totalDuplicates += batchDuplicates;
  }

  if (input.dryRun) {
    const previewToken = randomUUID();
    return {
      dryRun: true,
      previewToken,
      total: rows.length,
      willInsert: totalInserted,
      willReconcile: totalReconciled,
      duplicates: totalDuplicates,
      errors: allErrors,
      batches,
    };
  }

  if (input.previewToken) {
    committedPreviewCache.set(input.previewToken, {
      imported: totalInserted,
      reconciled: totalReconciled,
      duplicates: totalDuplicates,
      errors: allErrors,
    });
  }

  return {
    imported: totalInserted,
    reconciled: totalReconciled,
    duplicates: totalDuplicates,
    errors: allErrors,
    batches,
  };
}

// ============================================================================
// 2. HOLDINGS CSV IMPORT (حيازات)
// ============================================================================
export async function processHoldingsCsv(
  db: Database,
  practiceId: string,
  userId: string,
  input: LivestockImportPayload,
): Promise<LivestockImportResult> {
  await assertActivePractice(db, practiceId);
  await assertLocationAccess(db, practiceId, input.locationId);

  const check = checkReviewedProtocolCommit(input);
  if (check.alreadyCommitted && check.result) return check.result;

  const parsed = csvToHoldingRecords(input.csv);
  const rows = parsed.records;
  const initialErrors = parsed.errors;
  const batchSize = Math.max(1, input.batchSize || 100);

  if (rows.length === 0 && initialErrors.length > 0) {
    if (input.dryRun) {
      return {
        dryRun: true,
        previewToken: randomUUID(),
        total: 0,
        willInsert: 0,
        willReconcile: 0,
        duplicates: 0,
        errors: initialErrors,
        batches: [],
      };
    }
    return {
      imported: 0,
      reconciled: 0,
      duplicates: 0,
      errors: initialErrors,
      batches: [],
    };
  }

  // Pre-load existing clients, breederProfiles, and holdings
  const existingClients = await (db as any)
    .select({
      id: clients.id,
      phone: clients.phone,
      email: clients.email,
      firstName: clients.firstName,
      lastName: clients.lastName,
    })
    .from(clients)
    .where(and(eq(clients.practiceId, practiceId), isNull(clients.deletedAt)));

  const existingProfiles = await (db as any)
    .select({
      clientId: breederProfiles.clientId,
      nationalId: breederProfiles.nationalId,
    })
    .from(breederProfiles)
    .where(
      and(
        eq(breederProfiles.practiceId, practiceId),
        isNull(breederProfiles.deletedAt),
      ),
    );

  const existingHoldings = await (db as any)
    .select({
      id: holdings.id,
      clientId: holdings.clientId,
      holdingNumber: holdings.holdingNumber,
      name: holdings.name,
      region: holdings.region,
      city: holdings.city,
      address: holdings.address,
    })
    .from(holdings)
    .where(and(eq(holdings.practiceId, practiceId), isNull(holdings.deletedAt)));

  const clientByNationalId = new Map<string, string>();
  for (const p of existingProfiles) {
    if (p.nationalId) clientByNationalId.set(p.nationalId.trim(), p.clientId);
  }

  const clientByPhone = new Map<string, string>();
  const clientByEmail = new Map<string, string>();
  for (const c of existingClients) {
    if (c.phone) clientByPhone.set(c.phone.trim(), c.id);
    if (c.email) clientByEmail.set(c.email.trim().toLowerCase(), c.id);
  }

  const holdingByNumber = new Map<string, (typeof existingHoldings)[0]>();
  const holdingByClientAndName = new Map<
    string,
    (typeof existingHoldings)[0]
  >();
  for (const h of existingHoldings) {
    if (h.holdingNumber) holdingByNumber.set(h.holdingNumber.trim(), h);
    holdingByClientAndName.set(
      `${h.clientId}|${h.name.trim().toLowerCase()}`,
      h,
    );
  }

  const rowBatches = chunkArray(rows, batchSize);
  const batches: BatchSummary[] = [];
  const allErrors: string[] = [...initialErrors];
  let totalInserted = 0;
  let totalReconciled = 0;
  let totalDuplicates = 0;

  let rowGlobalIndex = 0;

  for (let bIndex = 0; bIndex < rowBatches.length; bIndex++) {
    const currentBatch = rowBatches[bIndex]!;
    let batchInserted = 0;
    let batchReconciled = 0;
    let batchDuplicates = 0;
    const batchIssues: BatchIssue[] = [];

    for (const record of currentBatch) {
      rowGlobalIndex++;
      const sourceRow = parsed.sourceRows?.[rowGlobalIndex - 1] ?? rowGlobalIndex;

      // Check cross-tenant client access if explicit clientId passed
      if (record.clientId) {
        await assertClientAccess(db, practiceId, record.clientId);
      }

      // Resolve Client
      let targetClientId: string | undefined = undefined;
      if (record.clientId) {
        const found = existingClients.find((c: any) => c.id === record.clientId);
        if (found) targetClientId = found.id;
      }
      if (!targetClientId && record.nationalId) {
        targetClientId = clientByNationalId.get(record.nationalId.trim());
      }
      if (!targetClientId && record.clientPhone) {
        targetClientId = clientByPhone.get(record.clientPhone.trim());
      }
      if (!targetClientId && record.clientEmail) {
        targetClientId = clientByEmail.get(record.clientEmail.trim().toLowerCase());
      }
      if (!targetClientId && existingClients.length === 1) {
        targetClientId = existingClients[0]!.id;
      }

      if (!targetClientId) {
        const reason = `No registered breeder or client found matching "${record.nationalId || record.clientPhone || record.clientId || "provided details"}".`;
        batchIssues.push({ rowNumber: sourceRow, field: "client", reason });
        allErrors.push(`Row ${sourceRow}: [client] ${reason}`);
        continue;
      }

      const holdingNumberKey = record.holdingNumber?.trim();
      const holdingNameKey = record.name.trim().toLowerCase();
      const clientHoldingKey = `${targetClientId}|${holdingNameKey}`;

      // Check existing holding
      const existing =
        (holdingNumberKey ? holdingByNumber.get(holdingNumberKey) : undefined) ||
        holdingByClientAndName.get(clientHoldingKey);

      if (existing) {
        const sameNumber =
          !holdingNumberKey || existing.holdingNumber === holdingNumberKey;
        const sameCity = !record.city || existing.city === record.city.trim();
        const sameRegion =
          !record.region || existing.region === record.region.trim();

        if (sameNumber && sameCity && sameRegion) {
          batchDuplicates++;
          allErrors.push(`Row ${sourceRow}: Skipped duplicate holding.`);
          continue;
        }

        // Reconcile/update missing fields
        if (!input.dryRun) {
          await (db as any)
            .update(holdings)
            .set({
              holdingNumber: holdingNumberKey || existing.holdingNumber,
              region: record.region?.trim() || existing.region,
              city: record.city?.trim() || existing.city,
              address: record.address?.trim() || existing.address,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(holdings.id, existing.id),
                eq(holdings.practiceId, practiceId),
              ),
            );
        }
        batchReconciled++;
      } else {
        // Insert new holding
        if (!input.dryRun) {
          const [inserted] = await (db as any)
            .insert(holdings)
            .values({
              practiceId,
              clientId: targetClientId,
              name: record.name.trim(),
              holdingNumber: holdingNumberKey || null,
              region: record.region?.trim() || "الرياض",
              city: record.city?.trim() || "الخرج",
              address: record.address?.trim() || null,
              contactName: record.contactName?.trim() || null,
              contactPhone: record.contactPhone?.trim() || null,
              isPrimary: record.isPrimary ?? false,
              notes: record.notes || "تم الاستيراد عبر ملف الحيازات",
            })
            .returning();

          if (inserted) {
            if (holdingNumberKey) holdingByNumber.set(holdingNumberKey, inserted);
            holdingByClientAndName.set(clientHoldingKey, inserted);
          }
        }
        batchInserted++;
      }
    }

    batches.push({
      batchIndex: bIndex,
      insertedCount: batchInserted,
      reconciledCount: batchReconciled,
      skippedDuplicates: batchDuplicates,
      errors: batchIssues,
    });

    totalInserted += batchInserted;
    totalReconciled += batchReconciled;
    totalDuplicates += batchDuplicates;
  }

  if (input.dryRun) {
    const previewToken = randomUUID();
    return {
      dryRun: true,
      previewToken,
      total: rows.length,
      willInsert: totalInserted,
      willReconcile: totalReconciled,
      duplicates: totalDuplicates,
      errors: allErrors,
      batches,
    };
  }

  if (input.previewToken) {
    committedPreviewCache.set(input.previewToken, {
      imported: totalInserted,
      reconciled: totalReconciled,
      duplicates: totalDuplicates,
      errors: allErrors,
    });
  }

  return {
    imported: totalInserted,
    reconciled: totalReconciled,
    duplicates: totalDuplicates,
    errors: allErrors,
    batches,
  };
}

// ============================================================================
// 3. HERDS CSV IMPORT (قطعان)
// ============================================================================
export async function processHerdsCsv(
  db: Database,
  practiceId: string,
  userId: string,
  input: LivestockImportPayload,
): Promise<LivestockImportResult> {
  await assertActivePractice(db, practiceId);
  await assertLocationAccess(db, practiceId, input.locationId);

  const check = checkReviewedProtocolCommit(input);
  if (check.alreadyCommitted && check.result) return check.result;

  const parsed = csvToHerdRecords(input.csv);
  const rows = parsed.records;
  const initialErrors = parsed.errors;
  const batchSize = Math.max(1, input.batchSize || 100);

  if (rows.length === 0 && initialErrors.length > 0) {
    if (input.dryRun) {
      return {
        dryRun: true,
        previewToken: randomUUID(),
        total: 0,
        willInsert: 0,
        willReconcile: 0,
        duplicates: 0,
        errors: initialErrors,
        batches: [],
      };
    }
    return {
      imported: 0,
      reconciled: 0,
      duplicates: 0,
      errors: initialErrors,
      batches: [],
    };
  }

  // Pre-load holdings, herds, and identifiers
  const existingHoldings = await (db as any)
    .select({
      id: holdings.id,
      clientId: holdings.clientId,
      holdingNumber: holdings.holdingNumber,
      name: holdings.name,
    })
    .from(holdings)
    .where(and(eq(holdings.practiceId, practiceId), isNull(holdings.deletedAt)));

  const existingHerds = await (db as any)
    .select({
      id: herds.id,
      holdingId: herds.holdingId,
      clientId: herds.clientId,
      name: herds.name,
      species: herds.species,
      purpose: herds.purpose,
      currentCount: herds.currentCount,
    })
    .from(herds)
    .where(and(eq(herds.practiceId, practiceId), isNull(herds.deletedAt)));

  const existingIdentifiers = await (db as any)
    .select({
      id: herdIdentifiers.id,
      herdId: herdIdentifiers.herdId,
      identifierValue: herdIdentifiers.identifierValue,
    })
    .from(herdIdentifiers)
    .where(
      and(
        eq(herdIdentifiers.practiceId, practiceId),
        isNull(herdIdentifiers.deletedAt),
      ),
    );

  const holdingByNumber = new Map<string, (typeof existingHoldings)[0]>();
  const holdingByName = new Map<string, (typeof existingHoldings)[0]>();
  for (const h of existingHoldings) {
    if (h.holdingNumber) holdingByNumber.set(h.holdingNumber.trim(), h);
    holdingByName.set(h.name.trim().toLowerCase(), h);
  }

  const herdByIdentifier = new Map<string, string>();
  for (const ident of existingIdentifiers) {
    if (ident.identifierValue)
      herdByIdentifier.set(ident.identifierValue.trim(), ident.herdId);
  }

  const herdByKey = new Map<string, (typeof existingHerds)[0]>();
  for (const hd of existingHerds) {
    herdByKey.set(
      `${hd.holdingId}|${hd.name.trim().toLowerCase()}|${hd.species}`,
      hd,
    );
  }

  const rowBatches = chunkArray(rows, batchSize);
  const batches: BatchSummary[] = [];
  const allErrors: string[] = [...initialErrors];
  let totalInserted = 0;
  let totalReconciled = 0;
  let totalDuplicates = 0;

  let rowGlobalIndex = 0;

  for (let bIndex = 0; bIndex < rowBatches.length; bIndex++) {
    const currentBatch = rowBatches[bIndex]!;
    let batchInserted = 0;
    let batchReconciled = 0;
    let batchDuplicates = 0;
    const batchIssues: BatchIssue[] = [];

    for (const record of currentBatch) {
      rowGlobalIndex++;
      const sourceRow = parsed.sourceRows?.[rowGlobalIndex - 1] ?? rowGlobalIndex;

      // Cross-tenant checks for holdingId / clientId if specified
      if (record.holdingId) {
        await assertHoldingAccess(db, practiceId, record.holdingId);
      }
      if (record.holdingNumber) {
        await assertHoldingAccess(db, practiceId, record.holdingNumber);
      }
      if (record.clientId) {
        await assertClientAccess(db, practiceId, record.clientId);
      }

      // Resolve Holding
      let targetHolding: (typeof existingHoldings)[0] | undefined = undefined;
      if (record.holdingId) {
        targetHolding = existingHoldings.find(
          (h: any) => h.id === record.holdingId,
        );
      }
      if (!targetHolding && record.holdingNumber) {
        targetHolding =
          existingHoldings.find((h: any) => h.id === record.holdingNumber) ||
          holdingByNumber.get(record.holdingNumber.trim());
      }
      if (!targetHolding && record.holdingName) {
        targetHolding = holdingByName.get(record.holdingName.trim().toLowerCase());
      }
      if (!targetHolding && existingHoldings.length === 1) {
        targetHolding = existingHoldings[0];
      }

      if (!targetHolding) {
        const reason = `Holding not found matching "${record.holdingNumber || record.holdingName || record.holdingId || "given criteria"}".`;
        batchIssues.push({ rowNumber: sourceRow, field: "holding", reason });
        allErrors.push(`Row ${sourceRow}: [holding] ${reason}`);
        continue;
      }

      const mewaTag = record.mewaNumber?.trim();
      const herdKey = `${targetHolding.id}|${record.name.trim().toLowerCase()}|${record.species}`;

      // Check existing herd
      let existingHerd =
        (mewaTag ? herdByKey.get(herdByIdentifier.get(mewaTag) || "") : undefined) ||
        herdByKey.get(herdKey);

      if (existingHerd) {
        batchDuplicates++;
        allErrors.push(`Row ${sourceRow}: Skipped duplicate herd "${record.name}".`);

        // Check opening count idempotency for existing herd if count provided
        const count = record.currentCount ?? 0;
        if (count > 0 && !input.dryRun) {
          const [existingOpening] = await (db as any)
            .select()
            .from(herdHeadCountLedger)
            .where(
              and(
                eq(herdHeadCountLedger.practiceId, practiceId),
                eq(herdHeadCountLedger.herdId, existingHerd.id),
                eq(herdHeadCountLedger.movementType, "opening"),
              ),
            )
            .limit(1);

          if (!existingOpening) {
            await (db as any).insert(herdHeadCountLedger).values({
              practiceId,
              herdId: existingHerd.id,
              movementType: "opening",
              delta: count,
              headCountAfter: count,
              reason: "رصيد افتتاحي للقطيع المستورد",
              recordedBy: userId,
            });
            await (db as any)
              .update(herds)
              .set({ currentCount: count, updatedAt: new Date() })
              .where(
                and(
                  eq(herds.id, existingHerd.id),
                  eq(herds.practiceId, practiceId),
                ),
              );
          }
        }
        continue;
      }

      // Insert new herd
      const count = record.currentCount ?? 0;
      if (!input.dryRun) {
        const [insertedHerd] = await (db as any)
          .insert(herds)
          .values({
            practiceId,
            holdingId: targetHolding.id,
            clientId: targetHolding.clientId,
            name: record.name.trim(),
            species: record.species,
            purpose: record.purpose || "mixed",
            ageGroup: record.ageGroup?.trim() || null,
            currentCount: count,
            status: record.status || "active",
            notes: record.notes || "تم الاستيراد عبر ملف القطعان",
          })
          .returning();

        if (insertedHerd) {
          herdByKey.set(herdKey, insertedHerd);

          // MEWA identifier
          if (mewaTag) {
            await (db as any).insert(herdIdentifiers).values({
              practiceId,
              herdId: insertedHerd.id,
              identifierType: "MEWA",
              identifierValue: mewaTag,
              source: "CSV_IMPORT",
            });
            herdByIdentifier.set(mewaTag, insertedHerd.id);
          }

          // Opening count ledger movement
          if (count > 0) {
            await (db as any).insert(herdHeadCountLedger).values({
              practiceId,
              herdId: insertedHerd.id,
              movementType: "opening",
              delta: count,
              headCountAfter: count,
              reason: "رصيد افتتاحي مستورد من ملف القطعان",
              idempotencyKey: migrationImportFingerprint("clients", [
                "opening_count",
                insertedHerd.id,
                String(count),
              ]),
              recordedBy: userId,
            });
          }
        }
      }
      batchInserted++;
    }

    batches.push({
      batchIndex: bIndex,
      insertedCount: batchInserted,
      reconciledCount: batchReconciled,
      skippedDuplicates: batchDuplicates,
      errors: batchIssues,
    });

    totalInserted += batchInserted;
    totalReconciled += batchReconciled;
    totalDuplicates += batchDuplicates;
  }

  if (input.dryRun) {
    const previewToken = randomUUID();
    return {
      dryRun: true,
      previewToken,
      total: rows.length,
      willInsert: totalInserted,
      willReconcile: totalReconciled,
      duplicates: totalDuplicates,
      errors: allErrors,
      batches,
    };
  }

  if (input.previewToken) {
    committedPreviewCache.set(input.previewToken, {
      imported: totalInserted,
      reconciled: totalReconciled,
      duplicates: totalDuplicates,
      errors: allErrors,
    });
  }

  return {
    imported: totalInserted,
    reconciled: totalReconciled,
    duplicates: totalDuplicates,
    errors: allErrors,
    batches,
  };
}

// ============================================================================
// 4. OPENING COUNTS CSV IMPORT (العدد الافتتاحي)
// ============================================================================
export async function processOpeningCountsCsv(
  db: Database,
  practiceId: string,
  userId: string,
  input: LivestockImportPayload,
): Promise<LivestockImportResult> {
  await assertActivePractice(db, practiceId);
  await assertLocationAccess(db, practiceId, input.locationId);

  const check = checkReviewedProtocolCommit(input);
  if (check.alreadyCommitted && check.result) return check.result;

  const parsed = csvToOpeningCountRecords(input.csv);
  const rows = parsed.records;
  const initialErrors = parsed.errors;
  const batchSize = Math.max(1, input.batchSize || 100);

  if (rows.length === 0 && initialErrors.length > 0) {
    if (input.dryRun) {
      return {
        dryRun: true,
        previewToken: randomUUID(),
        total: 0,
        willInsert: 0,
        willReconcile: 0,
        duplicates: 0,
        errors: initialErrors,
        batches: [],
      };
    }
    return {
      imported: 0,
      reconciled: 0,
      duplicates: 0,
      errors: initialErrors,
      batches: [],
    };
  }

  // Pre-load herds, identifiers, and opening ledger movements
  const existingHerds = await (db as any)
    .select({
      id: herds.id,
      name: herds.name,
      currentCount: herds.currentCount,
    })
    .from(herds)
    .where(and(eq(herds.practiceId, practiceId), isNull(herds.deletedAt)));

  const existingIdentifiers = await (db as any)
    .select({
      herdId: herdIdentifiers.herdId,
      identifierValue: herdIdentifiers.identifierValue,
    })
    .from(herdIdentifiers)
    .where(
      and(
        eq(herdIdentifiers.practiceId, practiceId),
        isNull(herdIdentifiers.deletedAt),
      ),
    );

  const existingOpeningLedgers = await (db as any)
    .select({
      id: herdHeadCountLedger.id,
      herdId: herdHeadCountLedger.herdId,
      headCountAfter: herdHeadCountLedger.headCountAfter,
      delta: herdHeadCountLedger.delta,
      idempotencyKey: herdHeadCountLedger.idempotencyKey,
    })
    .from(herdHeadCountLedger)
    .where(
      and(
        eq(herdHeadCountLedger.practiceId, practiceId),
        eq(herdHeadCountLedger.movementType, "opening"),
        isNull(herdHeadCountLedger.deletedAt),
      ),
    );

  const herdByIdentifier = new Map<string, string>();
  for (const ident of existingIdentifiers) {
    if (ident.identifierValue)
      herdByIdentifier.set(ident.identifierValue.trim(), ident.herdId);
  }

  const herdByName = new Map<string, (typeof existingHerds)[0]>();
  for (const hd of existingHerds) {
    herdByName.set(hd.name.trim().toLowerCase(), hd);
  }

  const openingByHerdId = new Map<
    string,
    (typeof existingOpeningLedgers)[0]
  >();
  for (const op of existingOpeningLedgers) {
    openingByHerdId.set(op.herdId, op);
  }

  const rowBatches = chunkArray(rows, batchSize);
  const batches: BatchSummary[] = [];
  const allErrors: string[] = [...initialErrors];
  let totalInserted = 0;
  let totalReconciled = 0;
  let totalDuplicates = 0;

  let rowGlobalIndex = 0;

  for (let bIndex = 0; bIndex < rowBatches.length; bIndex++) {
    const currentBatch = rowBatches[bIndex]!;
    let batchInserted = 0;
    let batchReconciled = 0;
    let batchDuplicates = 0;
    const batchIssues: BatchIssue[] = [];

    for (const record of currentBatch) {
      rowGlobalIndex++;
      const sourceRow = parsed.sourceRows?.[rowGlobalIndex - 1] ?? rowGlobalIndex;

      // Cross-tenant check if explicit herdId provided
      if (record.herdId) {
        await assertHerdAccess(db, practiceId, record.herdId);
      }

      // Resolve Herd
      let targetHerd: (typeof existingHerds)[0] | undefined = undefined;
      if (record.herdId) {
        targetHerd = existingHerds.find((h: any) => h.id === record.herdId);
      }
      if (!targetHerd && record.herdIdentifier) {
        const foundId = herdByIdentifier.get(record.herdIdentifier.trim());
        if (foundId) targetHerd = existingHerds.find((h: any) => h.id === foundId);
      }
      if (!targetHerd && record.herdName) {
        targetHerd = herdByName.get(record.herdName.trim().toLowerCase());
      }
      if (!targetHerd && existingHerds.length === 1) {
        targetHerd = existingHerds[0];
      }

      if (!targetHerd) {
        const reason = `Herd not found matching "${record.herdIdentifier || record.herdName || record.herdId || "given criteria"}".`;
        batchIssues.push({ rowNumber: sourceRow, field: "herd", reason });
        allErrors.push(`Row ${sourceRow}: [herd] ${reason}`);
        continue;
      }

      const count = record.headCount;
      const idempotencyKey =
        record.herdIdentifier ||
        migrationImportFingerprint("clients", [
          "opening_count",
          targetHerd.id,
          String(count),
        ]);

      // Check existing opening ledger movement
      const existingOpening = openingByHerdId.get(targetHerd.id);

      if (existingOpening) {
        // EXACT DUPLICATE: Same head count already recorded
        if (existingOpening.headCountAfter === count) {
          batchDuplicates++;
          allErrors.push(
            `Row ${sourceRow}: Skipped duplicate opening count for herd "${targetHerd.name}" (already ${count}).`,
          );
          continue;
        }

        // COUNT CHANGED: Reconcile opening balance without duplicating movement
        if (!input.dryRun) {
          await (db as any)
            .update(herdHeadCountLedger)
            .set({
              delta: count,
              headCountAfter: count,
              notes: record.notes || "تمت إعادة تسوية الرصيد الافتتاحي",
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(herdHeadCountLedger.id, existingOpening.id),
                eq(herdHeadCountLedger.practiceId, practiceId),
              ),
            );

          await (db as any)
            .update(herds)
            .set({ currentCount: count, updatedAt: new Date() })
            .where(
              and(
                eq(herds.id, targetHerd.id),
                eq(herds.practiceId, practiceId),
              ),
            );

          existingOpening.headCountAfter = count;
        }
        batchReconciled++;
      } else {
        // No opening record exists: insert opening balance
        if (!input.dryRun) {
          const [inserted] = await (db as any)
            .insert(herdHeadCountLedger)
            .values({
              practiceId,
              herdId: targetHerd.id,
              movementType: "opening",
              delta: count,
              headCountAfter: count,
              reason: record.reason || "رصيد افتتاحي مستورد",
              notes: record.notes || null,
              idempotencyKey,
              recordedBy: userId,
            })
            .returning();

          await (db as any)
            .update(herds)
            .set({ currentCount: count, updatedAt: new Date() })
            .where(
              and(
                eq(herds.id, targetHerd.id),
                eq(herds.practiceId, practiceId),
              ),
            );

          if (inserted) openingByHerdId.set(targetHerd.id, inserted);
        }
        batchInserted++;
      }
    }

    batches.push({
      batchIndex: bIndex,
      insertedCount: batchInserted,
      reconciledCount: batchReconciled,
      skippedDuplicates: batchDuplicates,
      errors: batchIssues,
    });

    totalInserted += batchInserted;
    totalReconciled += batchReconciled;
    totalDuplicates += batchDuplicates;
  }

  if (input.dryRun) {
    const previewToken = randomUUID();
    return {
      dryRun: true,
      previewToken,
      total: rows.length,
      willInsert: totalInserted,
      willReconcile: totalReconciled,
      duplicates: totalDuplicates,
      errors: allErrors,
      batches,
    };
  }

  if (input.previewToken) {
    committedPreviewCache.set(input.previewToken, {
      imported: totalInserted,
      reconciled: totalReconciled,
      duplicates: totalDuplicates,
      errors: allErrors,
    });
  }

  return {
    imported: totalInserted,
    reconciled: totalReconciled,
    duplicates: totalDuplicates,
    errors: allErrors,
    batches,
  };
}

// ============================================================================
// 5. UNIFIED LIVESTOCK IMPORT (Dependency Order: Breeders -> Holdings -> Herds -> Counts)
// ============================================================================
export async function processUnifiedLivestockCsv(
  db: Database,
  practiceId: string,
  userId: string,
  input: LivestockImportPayload,
): Promise<LivestockImportResult> {
  await assertActivePractice(db, practiceId);
  await assertLocationAccess(db, practiceId, input.locationId);

  const check = checkReviewedProtocolCommit(input);
  if (check.alreadyCommitted && check.result) return check.result;

  // Run in dependency order
  const breederResult = await processBreedersCsv(db, practiceId, userId, input);
  const holdingResult = await processHoldingsCsv(db, practiceId, userId, input);
  const herdResult = await processHerdsCsv(db, practiceId, userId, input);
  const openingResult = await processOpeningCountsCsv(
    db,
    practiceId,
    userId,
    input,
  );

  const allErrors = Array.from(
    new Set([
      ...breederResult.errors,
      ...holdingResult.errors,
      ...herdResult.errors,
      ...openingResult.errors,
    ]),
  );

  if (input.dryRun) {
    const bRes = breederResult as LivestockDryRunResult;
    const hRes = holdingResult as LivestockDryRunResult;
    const hdRes = herdResult as LivestockDryRunResult;
    const opRes = openingResult as LivestockDryRunResult;

    return {
      dryRun: true,
      previewToken: randomUUID(),
      total: bRes.total + hRes.total + hdRes.total + opRes.total,
      willInsert:
        bRes.willInsert + hRes.willInsert + hdRes.willInsert + opRes.willInsert,
      willReconcile:
        bRes.willReconcile +
        hRes.willReconcile +
        hdRes.willReconcile +
        opRes.willReconcile,
      duplicates:
        bRes.duplicates +
        hRes.duplicates +
        hdRes.duplicates +
        opRes.duplicates,
      errors: allErrors,
      batches: [
        ...bRes.batches,
        ...hRes.batches,
        ...hdRes.batches,
        ...opRes.batches,
      ],
    };
  }

  const bRes = breederResult as LivestockCommitResult;
  const hRes = holdingResult as LivestockCommitResult;
  const hdRes = herdResult as LivestockCommitResult;
  const opRes = openingResult as LivestockCommitResult;

  const totalImported =
    bRes.imported + hRes.imported + hdRes.imported + opRes.imported;
  const totalReconciled =
    bRes.reconciled + hRes.reconciled + hdRes.reconciled + opRes.reconciled;
  const totalDuplicates =
    bRes.duplicates + hRes.duplicates + hdRes.duplicates + opRes.duplicates;

  return {
    imported: totalImported,
    reconciled: totalReconciled,
    duplicates: totalDuplicates,
    errors: allErrors,
    batches: [
      ...bRes.batches,
      ...hRes.batches,
      ...hdRes.batches,
      ...opRes.batches,
    ],
  };
}
