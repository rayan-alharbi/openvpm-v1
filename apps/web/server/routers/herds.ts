import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import { createRouter, protectedProcedure, requireRole } from "../trpc";
import { containsLikePattern } from "../lib/sql-like";

/**
 * Bulk imports and the sample migration write many breeder, holding and herd
 * rows at once; like the equivalent data-router imports they are admin-only.
 */
const herdImportProcedure = protectedProcedure.use(requireRole("admin"));
import {
  breederProfiles,
  clients,
  herdHeadCountLedger,
  herdIdentifiers,
  herdPatientLinks,
  herds,
  holdings,
  patients,
  users,
} from "@openpims/db";
import { listOffsetInput } from "./pagination";
import {
  processBreedersCsv,
  processHoldingsCsv,
  processHerdsCsv,
  processOpeningCountsCsv,
  processUnifiedLivestockCsv,
} from "../lib/livestock-import";

// --- Input Enums & Schemas ---

const breederTypeInput = z.enum(["individual", "commercial_entity"]);

const herdSpeciesInput = z.enum([
  "ovine",
  "caprine",
  "camelid",
  "bovine",
  "poultry",
  "equine",
  "other",
]);

const herdPurposeInput = z.enum([
  "dairy",
  "meat",
  "breeding",
  "wool",
  "racing",
  "beauty",
  "mixed",
  "other",
]);

const herdStatusInput = z.enum(["active", "quarantined", "archived"]);

const herdMovementTypeInput = z.enum([
  "opening",
  "addition",
  "birth",
  "mortality",
  "sale",
  "transfer_out",
  "transfer_in",
  "adjustment",
]);

const herdPatientLinkStatusInput = z.enum(["active", "transferred", "unlinked"]);

// Standard sample migration dataset for Saudi livestock breeders and holdings
const DEFAULT_MIGRATION_SAMPLE = [
  {
    clientName: "الشيخ فهد بن تركي العتيبي",
    phone: "+966501234567",
    breederType: "individual" as const,
    nationalId: "1083928172",
    agriculturalRegistryNumber: "AGRI-2024-8831",
    holdings: [
      {
        name: "حيازة الخالدية للأغنام النجدية",
        holdingNumber: "HW-99281",
        region: "الرياض",
        city: "الخرج",
        address: "طريق الخرج القديم - حي الرفيعة",
        isPrimary: true,
        herds: [
          {
            name: "قطيع النعيم والنجدي الأصيل",
            species: "ovine" as const,
            purpose: "breeding" as const,
            ageGroup: "مواليد وفطام وبالغ",
            count: 120,
            identifier: "MEWA-HERD-7712",
          },
        ],
      },
      {
        name: "مزرعة الصمان للإبل المجاهيم",
        holdingNumber: "HW-44102",
        region: "الرياض",
        city: "رماح",
        address: "شمال روضة خريم",
        isPrimary: false,
        herds: [
          {
            name: "إبل المجاهيم والوضح",
            species: "camelid" as const,
            purpose: "beauty" as const,
            ageGroup: "بكار وحيران وجذاع",
            count: 45,
            identifier: "MEWA-CAMEL-0091",
          },
        ],
      },
    ],
  },
  {
    clientName: "شركة المراعي الخضراء للإنتاج الحيواني",
    phone: "+966555987654",
    breederType: "commercial_entity" as const,
    commercialRegistration: "1010382910",
    agriculturalRegistryNumber: "AGRI-2023-1029",
    holdings: [
      {
        name: "حيازة القصيم النموذجية للأبقار والماعز",
        holdingNumber: "HW-55201",
        region: "القصيم",
        city: "بريدة",
        address: "طريق عسيلان الزراعي",
        isPrimary: true,
        herds: [
          {
            name: "أبقار هولشتاين حلاب",
            species: "bovine" as const,
            purpose: "dairy" as const,
            ageGroup: "أمهات حلابة",
            count: 250,
            identifier: "MEWA-BOVINE-401",
          },
          {
            name: "ماعز عارضي منقى",
            species: "caprine" as const,
            purpose: "breeding" as const,
            ageGroup: "إناث وذكور تحسين نسل",
            count: 80,
            identifier: "MEWA-GOAT-882",
          },
        ],
      },
    ],
  },
];

export const herdsRouter = createRouter({
  // =========================================================================
  // 1. HOLDINGS (المزارع والحيازات)
  // =========================================================================

  listHoldings: protectedProcedure
    .input(
      z.object({
        clientId: z.string().guid().optional(),
        search: z.string().trim().max(200).optional(),
        limit: z.number().int().min(1).max(100).default(50),
        offset: listOffsetInput,
      }),
    )
    .query(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;
      const conditions = [
        eq(holdings.practiceId, practiceId),
        isNull(holdings.deletedAt),
      ];

      if (input.clientId) {
        conditions.push(eq(holdings.clientId, input.clientId));
      }

      if (input.search) {
        const pattern = containsLikePattern(input.search);
        conditions.push(
          or(
            ilike(holdings.name, pattern),
            ilike(holdings.holdingNumber, pattern),
            ilike(holdings.city, pattern),
            ilike(holdings.region, pattern),
          )!,
        );
      }

      const where = and(...conditions);

      const [items, totalResult] = await Promise.all([
        ctx.db
          .select({
            id: holdings.id,
            clientId: holdings.clientId,
            name: holdings.name,
            holdingNumber: holdings.holdingNumber,
            region: holdings.region,
            city: holdings.city,
            address: holdings.address,
            latitude: holdings.latitude,
            longitude: holdings.longitude,
            contactName: holdings.contactName,
            contactPhone: holdings.contactPhone,
            isPrimary: holdings.isPrimary,
            notes: holdings.notes,
            createdAt: holdings.createdAt,
            updatedAt: holdings.updatedAt,
            clientFirstName: clients.firstName,
            clientLastName: clients.lastName,
            clientPhone: clients.phone,
          })
          .from(holdings)
          .innerJoin(
            clients,
            and(
              eq(clients.id, holdings.clientId),
              eq(clients.practiceId, practiceId),
            ),
          )
          .where(where)
          .orderBy(desc(holdings.isPrimary), desc(holdings.createdAt))
          .limit(input.limit)
          .offset(input.offset),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(holdings)
          .where(where),
      ]);

      const total = Number(totalResult[0]?.count ?? 0);
      return { items, total };
    }),

  getHolding: protectedProcedure
    .input(z.object({ id: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;
      const [holding] = await ctx.db
        .select()
        .from(holdings)
        .where(
          and(
            eq(holdings.id, input.id),
            eq(holdings.practiceId, practiceId),
            isNull(holdings.deletedAt),
          ),
        )
        .limit(1);

      if (!holding) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Holding not found",
        });
      }

      const [client, associatedHerds] = await Promise.all([
        ctx.db
          .select()
          .from(clients)
          .where(
            and(
              eq(clients.id, holding.clientId),
              eq(clients.practiceId, practiceId),
            ),
          )
          .limit(1),
        ctx.db
          .select()
          .from(herds)
          .where(
            and(
              eq(herds.holdingId, holding.id),
              eq(herds.practiceId, practiceId),
              isNull(herds.deletedAt),
            ),
          )
          .orderBy(desc(herds.createdAt)),
      ]);

      return {
        ...holding,
        client: client[0] ?? null,
        herds: associatedHerds,
      };
    }),

  createHolding: protectedProcedure
    .input(
      z.object({
        clientId: z.string().guid(),
        name: z.string().trim().min(1).max(255),
        holdingNumber: z.string().trim().max(64).optional().nullable(),
        region: z.string().trim().max(64).optional().nullable(),
        city: z.string().trim().max(128).optional().nullable(),
        address: z.string().trim().optional().nullable(),
        latitude: z.union([z.number(), z.string()]).optional().nullable(),
        longitude: z.union([z.number(), z.string()]).optional().nullable(),
        contactName: z.string().trim().max(128).optional().nullable(),
        contactPhone: z.string().trim().max(32).optional().nullable(),
        isPrimary: z.boolean().optional().default(false),
        notes: z.string().trim().optional().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      // Verify client exists in practice
      const [client] = await ctx.db
        .select({ id: clients.id })
        .from(clients)
        .where(
          and(
            eq(clients.id, input.clientId),
            eq(clients.practiceId, practiceId),
            isNull(clients.deletedAt),
          ),
        )
        .limit(1);

      if (!client) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Client not found",
        });
      }

      // If marked primary, unset previous primary holdings for this client
      if (input.isPrimary) {
        await ctx.db
          .update(holdings)
          .set({ isPrimary: false })
          .where(
            and(
              eq(holdings.clientId, input.clientId),
              eq(holdings.practiceId, practiceId),
              isNull(holdings.deletedAt),
            ),
          );
      }

      const [row] = await ctx.db
        .insert(holdings)
        .values({
          practiceId: practiceId,
          clientId: input.clientId,
          name: input.name,
          holdingNumber: input.holdingNumber ?? null,
          region: input.region ?? null,
          city: input.city ?? null,
          address: input.address ?? null,
          latitude: input.latitude ? String(input.latitude) : null,
          longitude: input.longitude ? String(input.longitude) : null,
          contactName: input.contactName ?? null,
          contactPhone: input.contactPhone ?? null,
          isPrimary: input.isPrimary ?? false,
          notes: input.notes ?? null,
        })
        .returning();

      return row!;
    }),

  updateHolding: protectedProcedure
    .input(
      z.object({
        id: z.string().guid(),
        name: z.string().trim().min(1).max(255).optional(),
        holdingNumber: z.string().trim().max(64).optional().nullable(),
        region: z.string().trim().max(64).optional().nullable(),
        city: z.string().trim().max(128).optional().nullable(),
        address: z.string().trim().optional().nullable(),
        latitude: z.union([z.number(), z.string()]).optional().nullable(),
        longitude: z.union([z.number(), z.string()]).optional().nullable(),
        contactName: z.string().trim().max(128).optional().nullable(),
        contactPhone: z.string().trim().max(32).optional().nullable(),
        isPrimary: z.boolean().optional(),
        notes: z.string().trim().optional().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const [existing] = await ctx.db
        .select()
        .from(holdings)
        .where(
          and(
            eq(holdings.id, input.id),
            eq(holdings.practiceId, practiceId),
            isNull(holdings.deletedAt),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Holding not found",
        });
      }

      if (input.isPrimary) {
        await ctx.db
          .update(holdings)
          .set({ isPrimary: false })
          .where(
            and(
              eq(holdings.clientId, existing.clientId),
              eq(holdings.practiceId, practiceId),
              isNull(holdings.deletedAt),
            ),
          );
      }

      const updateData: Record<string, unknown> = {};
      if (input.name !== undefined) updateData.name = input.name;
      if (input.holdingNumber !== undefined)
        updateData.holdingNumber = input.holdingNumber;
      if (input.region !== undefined) updateData.region = input.region;
      if (input.city !== undefined) updateData.city = input.city;
      if (input.address !== undefined) updateData.address = input.address;
      if (input.latitude !== undefined)
        updateData.latitude = input.latitude ? String(input.latitude) : null;
      if (input.longitude !== undefined)
        updateData.longitude = input.longitude ? String(input.longitude) : null;
      if (input.contactName !== undefined)
        updateData.contactName = input.contactName;
      if (input.contactPhone !== undefined)
        updateData.contactPhone = input.contactPhone;
      if (input.isPrimary !== undefined) updateData.isPrimary = input.isPrimary;
      if (input.notes !== undefined) updateData.notes = input.notes;

      const [updated] = await ctx.db
        .update(holdings)
        .set(updateData)
        .where(
          and(
            eq(holdings.id, input.id),
            eq(holdings.practiceId, practiceId),
          ),
        )
        .returning();

      return updated!;
    }),

  deleteHolding: protectedProcedure
    .input(z.object({ id: z.string().guid() }))
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const [deleted] = await ctx.db
        .update(holdings)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(holdings.id, input.id),
            eq(holdings.practiceId, practiceId),
            isNull(holdings.deletedAt),
          ),
        )
        .returning();

      if (!deleted) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Holding not found",
        });
      }

      return { success: true };
    }),

  // =========================================================================
  // 2. BREEDERS (الملفات التعريفية للمربين)
  // =========================================================================

  listBreeders: protectedProcedure
    .input(
      z.object({
        search: z.string().trim().max(200).optional(),
        region: z.string().trim().optional(),
        breederType: breederTypeInput.optional(),
        limit: z.number().int().min(1).max(100).default(50),
        offset: listOffsetInput,
      }),
    )
    .query(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const conditions = [
        eq(clients.practiceId, practiceId),
        isNull(clients.deletedAt),
      ];

      if (input.search) {
        const pattern = containsLikePattern(input.search);
        conditions.push(
          or(
            ilike(clients.firstName, pattern),
            ilike(clients.lastName, pattern),
            ilike(clients.phone, pattern),
            ilike(breederProfiles.nationalId, pattern),
            ilike(breederProfiles.commercialRegistration, pattern),
            ilike(breederProfiles.agriculturalRegistryNumber, pattern),
          )!,
        );
      }

      if (input.breederType) {
        conditions.push(eq(breederProfiles.breederType, input.breederType));
      }

      const where = and(...conditions);

      const rows = await ctx.db
        .select({
          clientId: clients.id,
          firstName: clients.firstName,
          lastName: clients.lastName,
          email: clients.email,
          phone: clients.phone,
          city: clients.city,
          state: clients.state,
          createdAt: clients.createdAt,
          breederProfileId: breederProfiles.id,
          breederType: breederProfiles.breederType,
          nationalId: breederProfiles.nationalId,
          commercialRegistration: breederProfiles.commercialRegistration,
          agriculturalRegistryNumber:
            breederProfiles.agriculturalRegistryNumber,
          breederNotes: breederProfiles.notes,
        })
        .from(clients)
        .leftJoin(
          breederProfiles,
          and(
            eq(breederProfiles.clientId, clients.id),
            eq(breederProfiles.practiceId, practiceId),
            isNull(breederProfiles.deletedAt),
          ),
        )
        .where(where)
        .orderBy(desc(clients.createdAt))
        .limit(input.limit)
        .offset(input.offset);

      // Fetch holdings and herds counts for each client
      const clientIds = rows.map((r) => r.clientId);
      let holdingsCounts: Record<string, number> = {};
      let herdsCounts: Record<string, number> = {};
      let totalHeadsCounts: Record<string, number> = {};

      if (clientIds.length > 0) {
        const [holdingStats, herdStats] = await Promise.all([
          ctx.db
            .select({
              clientId: holdings.clientId,
              count: sql<number>`count(*)`,
            })
            .from(holdings)
            .where(
              and(
                eq(holdings.practiceId, practiceId),
                inArray(holdings.clientId, clientIds),
                isNull(holdings.deletedAt),
              ),
            )
            .groupBy(holdings.clientId),
          ctx.db
            .select({
              clientId: herds.clientId,
              count: sql<number>`count(*)`,
              totalHeads: sql<number>`coalesce(sum(${herds.currentCount}), 0)`,
            })
            .from(herds)
            .where(
              and(
                eq(herds.practiceId, practiceId),
                inArray(herds.clientId, clientIds),
                isNull(herds.deletedAt),
              ),
            )
            .groupBy(herds.clientId),
        ]);

        holdingsCounts = Object.fromEntries(
          holdingStats.map((s) => [s.clientId, Number(s.count)]),
        );
        herdsCounts = Object.fromEntries(
          herdStats.map((s) => [s.clientId, Number(s.count)]),
        );
        totalHeadsCounts = Object.fromEntries(
          herdStats.map((s) => [s.clientId, Number(s.totalHeads)]),
        );
      }

      const items = rows.map((r) => ({
        client: {
          id: r.clientId,
          firstName: r.firstName,
          lastName: r.lastName,
          email: r.email,
          phone: r.phone,
          city: r.city,
          state: r.state,
          createdAt: r.createdAt,
        },
        profile: r.breederProfileId
          ? {
              id: r.breederProfileId,
              breederType: r.breederType,
              nationalId: r.nationalId,
              commercialRegistration: r.commercialRegistration,
              agriculturalRegistryNumber: r.agriculturalRegistryNumber,
              notes: r.breederNotes,
            }
          : null,
        holdingsCount: holdingsCounts[r.clientId] ?? 0,
        herdsCount: herdsCounts[r.clientId] ?? 0,
        totalHeads: totalHeadsCounts[r.clientId] ?? 0,
      }));

      return { items };
    }),

  getBreeder: protectedProcedure
    .input(z.object({ clientId: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const [client] = await ctx.db
        .select()
        .from(clients)
        .where(
          and(
            eq(clients.id, input.clientId),
            eq(clients.practiceId, practiceId),
            isNull(clients.deletedAt),
          ),
        )
        .limit(1);

      if (!client) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Client not found",
        });
      }

      const [profile, clientHoldings, clientHerds] = await Promise.all([
        ctx.db
          .select()
          .from(breederProfiles)
          .where(
            and(
              eq(breederProfiles.clientId, input.clientId),
              eq(breederProfiles.practiceId, practiceId),
              isNull(breederProfiles.deletedAt),
            ),
          )
          .limit(1),
        ctx.db
          .select()
          .from(holdings)
          .where(
            and(
              eq(holdings.clientId, input.clientId),
              eq(holdings.practiceId, practiceId),
              isNull(holdings.deletedAt),
            ),
          )
          .orderBy(desc(holdings.isPrimary), desc(holdings.createdAt)),
        ctx.db
          .select()
          .from(herds)
          .where(
            and(
              eq(herds.clientId, input.clientId),
              eq(herds.practiceId, practiceId),
              isNull(herds.deletedAt),
            ),
          )
          .orderBy(desc(herds.createdAt)),
      ]);

      return {
        client,
        profile: profile[0] ?? null,
        holdings: clientHoldings,
        herds: clientHerds,
      };
    }),

  upsertBreederProfile: protectedProcedure
    .input(
      z.object({
        clientId: z.string().guid(),
        breederType: breederTypeInput.optional().default("individual"),
        nationalId: z.string().trim().max(32).optional().nullable(),
        commercialRegistration: z.string().trim().max(64).optional().nullable(),
        agriculturalRegistryNumber: z
          .string()
          .trim()
          .max(64)
          .optional()
          .nullable(),
        notes: z.string().trim().optional().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const [existing] = await ctx.db
        .select()
        .from(breederProfiles)
        .where(
          and(
            eq(breederProfiles.clientId, input.clientId),
            eq(breederProfiles.practiceId, practiceId),
            isNull(breederProfiles.deletedAt),
          ),
        )
        .limit(1);

      if (existing) {
        const [updated] = await ctx.db
          .update(breederProfiles)
          .set({
            breederType: input.breederType,
            nationalId: input.nationalId ?? null,
            commercialRegistration: input.commercialRegistration ?? null,
            agriculturalRegistryNumber:
              input.agriculturalRegistryNumber ?? null,
            notes: input.notes ?? null,
          })
          .where(
            and(
              eq(breederProfiles.id, existing.id),
              eq(breederProfiles.practiceId, practiceId),
            ),
          )
          .returning();
        return updated!;
      }

      const [created] = await ctx.db
        .insert(breederProfiles)
        .values({
          practiceId: practiceId,
          clientId: input.clientId,
          breederType: input.breederType,
          nationalId: input.nationalId ?? null,
          commercialRegistration: input.commercialRegistration ?? null,
          agriculturalRegistryNumber:
            input.agriculturalRegistryNumber ?? null,
          notes: input.notes ?? null,
        })
        .returning();

      return created!;
    }),

  // =========================================================================
  // 3. HERDS (القطعان والمجموعات)
  // =========================================================================

  listHerds: protectedProcedure
    .input(
      z.object({
        holdingId: z.string().guid().optional(),
        clientId: z.string().guid().optional(),
        species: herdSpeciesInput.optional(),
        purpose: herdPurposeInput.optional(),
        status: herdStatusInput.optional(),
        search: z.string().trim().max(200).optional(),
        limit: z.number().int().min(1).max(100).default(50),
        offset: listOffsetInput,
      }),
    )
    .query(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const conditions = [
        eq(herds.practiceId, practiceId),
        isNull(herds.deletedAt),
      ];

      if (input.holdingId) {
        conditions.push(eq(herds.holdingId, input.holdingId));
      }

      if (input.clientId) {
        conditions.push(eq(herds.clientId, input.clientId));
      }

      if (input.species) {
        conditions.push(eq(herds.species, input.species));
      }

      if (input.purpose) {
        conditions.push(eq(herds.purpose, input.purpose));
      }

      if (input.status) {
        conditions.push(eq(herds.status, input.status));
      }

      if (input.search) {
        const pattern = containsLikePattern(input.search);
        conditions.push(ilike(herds.name, pattern));
      }

      const where = and(...conditions);

      const [items, totalResult] = await Promise.all([
        ctx.db
          .select({
            id: herds.id,
            practiceId: herds.practiceId,
            holdingId: herds.holdingId,
            clientId: herds.clientId,
            name: herds.name,
            species: herds.species,
            purpose: herds.purpose,
            ageGroup: herds.ageGroup,
            currentCount: herds.currentCount,
            status: herds.status,
            archivedAt: herds.archivedAt,
            notes: herds.notes,
            createdAt: herds.createdAt,
            updatedAt: herds.updatedAt,
            holdingName: holdings.name,
            holdingNumber: holdings.holdingNumber,
            clientFirstName: clients.firstName,
            clientLastName: clients.lastName,
          })
          .from(herds)
          .leftJoin(
            holdings,
            and(
              eq(holdings.id, herds.holdingId),
              eq(holdings.practiceId, practiceId),
            ),
          )
          .innerJoin(
            clients,
            and(
              eq(clients.id, herds.clientId),
              eq(clients.practiceId, practiceId),
            ),
          )
          .where(where)
          .orderBy(desc(herds.createdAt))
          .limit(input.limit)
          .offset(input.offset),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(herds)
          .where(where),
      ]);

      const total = Number(totalResult[0]?.count ?? 0);
      return { items, total };
    }),

  getHerd: protectedProcedure
    .input(z.object({ id: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const [herd] = await ctx.db
        .select()
        .from(herds)
        .where(
          and(
            eq(herds.id, input.id),
            eq(herds.practiceId, practiceId),
            isNull(herds.deletedAt),
          ),
        )
        .limit(1);

      if (!herd) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Herd not found" });
      }

      const [
        client,
        holding,
        identifiers,
        recentLedger,
        patientLinks,
      ] = await Promise.all([
        ctx.db
          .select()
          .from(clients)
          .where(
            and(
              eq(clients.id, herd.clientId),
              eq(clients.practiceId, practiceId),
            ),
          )
          .limit(1),
        herd.holdingId
          ? ctx.db
              .select()
              .from(holdings)
              .where(
                and(
                  eq(holdings.id, herd.holdingId),
                  eq(holdings.practiceId, practiceId),
                ),
              )
              .limit(1)
          : Promise.resolve([]),
        ctx.db
          .select()
          .from(herdIdentifiers)
          .where(
            and(
              eq(herdIdentifiers.herdId, herd.id),
              eq(herdIdentifiers.practiceId, practiceId),
              isNull(herdIdentifiers.deletedAt),
            ),
          ),
        ctx.db
          .select()
          .from(herdHeadCountLedger)
          .where(
            and(
              eq(herdHeadCountLedger.herdId, herd.id),
              eq(herdHeadCountLedger.practiceId, practiceId),
              isNull(herdHeadCountLedger.deletedAt),
            ),
          )
          .orderBy(desc(herdHeadCountLedger.createdAt))
          .limit(20),
        ctx.db
          .select({
            linkId: herdPatientLinks.id,
            patientId: herdPatientLinks.patientId,
            tagNumber: herdPatientLinks.tagNumber,
            tagType: herdPatientLinks.tagType,
            status: herdPatientLinks.status,
            linkedAt: herdPatientLinks.linkedAt,
            notes: herdPatientLinks.notes,
            patientName: patients.name,
            patientSpecies: patients.species,
            patientBreed: patients.breed,
            patientSex: patients.sex,
          })
          .from(herdPatientLinks)
          .innerJoin(
            patients,
            and(
              eq(patients.id, herdPatientLinks.patientId),
              eq(patients.practiceId, practiceId),
            ),
          )
          .where(
            and(
              eq(herdPatientLinks.herdId, herd.id),
              eq(herdPatientLinks.practiceId, practiceId),
              eq(herdPatientLinks.status, "active"),
              isNull(herdPatientLinks.deletedAt),
            ),
          ),
      ]);

      return {
        ...herd,
        client: client[0] ?? null,
        holding: holding[0] ?? null,
        identifiers,
        recentLedger,
        patientLinks,
      };
    }),

  createHerd: protectedProcedure
    .input(
      z.object({
        clientId: z.string().guid(),
        holdingId: z.string().guid().optional().nullable(),
        name: z.string().trim().min(1).max(255),
        species: herdSpeciesInput,
        purpose: herdPurposeInput.optional().default("mixed"),
        ageGroup: z.string().trim().max(64).optional().nullable(),
        initialCount: z.number().int().min(0).optional().nullable(),
        currentCount: z.number().int().min(0).optional().nullable(),
        notes: z.string().trim().optional().nullable(),
        identifiers: z
          .array(
            z.object({
              identifierType: z.string().trim().min(1).max(64),
              identifierValue: z.string().trim().min(1).max(128),
              source: z.string().trim().max(64).optional().nullable(),
              issuedAt: z.date().optional().nullable(),
              expiresAt: z.date().optional().nullable(),
              notes: z.string().trim().optional().nullable(),
            }),
          )
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      // Verify client
      const [client] = await ctx.db
        .select({ id: clients.id })
        .from(clients)
        .where(
          and(
            eq(clients.id, input.clientId),
            eq(clients.practiceId, practiceId),
            isNull(clients.deletedAt),
          ),
        )
        .limit(1);

      if (!client) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Client not found",
        });
      }

      // If holdingId provided, verify holding
      if (input.holdingId) {
        const [holding] = await ctx.db
          .select({ id: holdings.id })
          .from(holdings)
          .where(
            and(
              eq(holdings.id, input.holdingId),
              eq(holdings.practiceId, practiceId),
              isNull(holdings.deletedAt),
            ),
          )
          .limit(1);

        if (!holding) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Holding not found",
          });
        }
      }

      const initialBalance = input.initialCount ?? input.currentCount ?? null;

      const [newHerd] = await ctx.db
        .insert(herds)
        .values({
          practiceId: practiceId,
          clientId: input.clientId,
          holdingId: input.holdingId ?? null,
          name: input.name,
          species: input.species,
          purpose: input.purpose ?? "mixed",
          ageGroup: input.ageGroup ?? null,
          currentCount: initialBalance,
          status: "active",
          notes: input.notes ?? null,
        })
        .returning();

      // Record opening balance in ledger if initialCount > 0
      if (initialBalance !== null && initialBalance > 0) {
        await ctx.db.insert(herdHeadCountLedger).values({
          practiceId: practiceId,
          herdId: newHerd!.id,
          movementType: "opening",
          delta: initialBalance,
          headCountAfter: initialBalance,
          reason: "رصيد افتتاحي للقطيع",
          recordedBy: user.id,
        });
      }

      // Add identifiers if any
      if (input.identifiers && input.identifiers.length > 0) {
        for (const ident of input.identifiers) {
          await ctx.db.insert(herdIdentifiers).values({
            practiceId: practiceId,
            herdId: newHerd!.id,
            identifierType: ident.identifierType,
            identifierValue: ident.identifierValue,
            source: ident.source ?? null,
            issuedAt: ident.issuedAt ?? null,
            expiresAt: ident.expiresAt ?? null,
            notes: ident.notes ?? null,
          });
        }
      }

      return newHerd!;
    }),

  updateHerd: protectedProcedure
    .input(
      z.object({
        id: z.string().guid(),
        holdingId: z.string().guid().optional().nullable(),
        name: z.string().trim().min(1).max(255).optional(),
        species: herdSpeciesInput.optional(),
        purpose: herdPurposeInput.optional(),
        ageGroup: z.string().trim().max(64).optional().nullable(),
        status: herdStatusInput.optional(),
        notes: z.string().trim().optional().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const [existing] = await ctx.db
        .select()
        .from(herds)
        .where(
          and(
            eq(herds.id, input.id),
            eq(herds.practiceId, practiceId),
            isNull(herds.deletedAt),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Herd not found" });
      }

      const updateData: Record<string, unknown> = {};
      if (input.name !== undefined) updateData.name = input.name;
      if (input.holdingId !== undefined) updateData.holdingId = input.holdingId;
      if (input.species !== undefined) updateData.species = input.species;
      if (input.purpose !== undefined) updateData.purpose = input.purpose;
      if (input.ageGroup !== undefined) updateData.ageGroup = input.ageGroup;
      if (input.status !== undefined) updateData.status = input.status;
      if (input.notes !== undefined) updateData.notes = input.notes;

      const [updated] = await ctx.db
        .update(herds)
        .set(updateData)
        .where(
          and(eq(herds.id, input.id), eq(herds.practiceId, practiceId)),
        )
        .returning();

      return updated!;
    }),

  archiveHerd: protectedProcedure
    .input(z.object({ id: z.string().guid() }))
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const [existing] = await ctx.db
        .select()
        .from(herds)
        .where(
          and(
            eq(herds.id, input.id),
            eq(herds.practiceId, practiceId),
            isNull(herds.deletedAt),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Herd not found" });
      }

      // Archiving a herd marks it archived and sets archivedAt, while preserving immutable ledger history!
      const [archived] = await ctx.db
        .update(herds)
        .set({
          status: "archived",
          archivedAt: new Date(),
        })
        .where(
          and(eq(herds.id, input.id), eq(herds.practiceId, practiceId)),
        )
        .returning();

      return archived!;
    }),

  unarchiveHerd: protectedProcedure
    .input(z.object({ id: z.string().guid() }))
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const [existing] = await ctx.db
        .select()
        .from(herds)
        .where(
          and(
            eq(herds.id, input.id),
            eq(herds.practiceId, practiceId),
            isNull(herds.deletedAt),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Herd not found" });
      }

      const [restored] = await ctx.db
        .update(herds)
        .set({
          status: "active",
          archivedAt: null,
        })
        .where(
          and(eq(herds.id, input.id), eq(herds.practiceId, practiceId)),
        )
        .returning();

      return restored!;
    }),

  // =========================================================================
  // 4. HEAD COUNT LEDGER OPERATIONS (دفتر حركات عدد الرؤوس)
  // =========================================================================

  getLedger: protectedProcedure
    .input(
      z.object({
        herdId: z.string().guid(),
        limit: z.number().int().min(1).max(200).default(50),
        offset: listOffsetInput,
      }),
    )
    .query(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const where = and(
        eq(herdHeadCountLedger.herdId, input.herdId),
        eq(herdHeadCountLedger.practiceId, practiceId),
        isNull(herdHeadCountLedger.deletedAt),
      );

      const [items, totalResult] = await Promise.all([
        ctx.db
          .select({
            id: herdHeadCountLedger.id,
            herdId: herdHeadCountLedger.herdId,
            movementType: herdHeadCountLedger.movementType,
            delta: herdHeadCountLedger.delta,
            headCountAfter: herdHeadCountLedger.headCountAfter,
            servedCount: herdHeadCountLedger.servedCount,
            reason: herdHeadCountLedger.reason,
            notes: herdHeadCountLedger.notes,
            referenceType: herdHeadCountLedger.referenceType,
            referenceId: herdHeadCountLedger.referenceId,
            idempotencyKey: herdHeadCountLedger.idempotencyKey,
            recordedBy: herdHeadCountLedger.recordedBy,
            createdAt: herdHeadCountLedger.createdAt,
            recordedByName: users.name,
          })
          .from(herdHeadCountLedger)
          .leftJoin(users, eq(users.id, herdHeadCountLedger.recordedBy))
          .where(where)
          .orderBy(desc(herdHeadCountLedger.createdAt))
          .limit(input.limit)
          .offset(input.offset),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(herdHeadCountLedger)
          .where(where),
      ]);

      const total = Number(totalResult[0]?.count ?? 0);
      return { items, total };
    }),

  recordMovement: protectedProcedure
    .input(
      z.object({
        herdId: z.string().guid(),
        movementType: herdMovementTypeInput,
        count: z.number().int().min(0).optional(),
        delta: z.number().int().optional(),
        reason: z.string().trim().max(255).optional().nullable(),
        notes: z.string().trim().optional().nullable(),
        referenceType: z.string().trim().max(64).optional().nullable(),
        referenceId: z.string().trim().max(128).optional().nullable(),
        idempotencyKey: z.string().trim().max(128).optional().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      // 1. Idempotency Check
      if (input.idempotencyKey) {
        const [existing] = await ctx.db
          .select()
          .from(herdHeadCountLedger)
          .where(
            and(
              eq(herdHeadCountLedger.practiceId, practiceId),
              eq(herdHeadCountLedger.idempotencyKey, input.idempotencyKey),
            ),
          )
          .limit(1);

        if (existing) {
          const [currentHerd] = await ctx.db
            .select()
            .from(herds)
            .where(
              and(
                eq(herds.id, input.herdId),
                eq(herds.practiceId, practiceId),
              ),
            )
            .limit(1);

          return {
            success: true,
            deduplicated: true,
            ledgerEntry: existing,
            currentCount: currentHerd?.currentCount ?? existing.headCountAfter,
          };
        }
      }

      // 2. Compute delta
      let computedDelta = 0;
      if (input.delta !== undefined) {
        computedDelta = input.delta;
      } else if (input.count !== undefined) {
        const c = Math.abs(input.count);
        if (
          input.movementType === "addition" ||
          input.movementType === "birth" ||
          input.movementType === "opening"
        ) {
          computedDelta = c;
        } else if (
          input.movementType === "mortality" ||
          input.movementType === "sale"
        ) {
          computedDelta = -c;
        } else {
          // adjustment
          computedDelta = input.count;
        }
      } else {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Either count or delta must be provided.",
        });
      }

      // 3. Row locking & non-negative check
      const [herd] = await ctx.db
        .select()
        .from(herds)
        .where(
          and(
            eq(herds.id, input.herdId),
            eq(herds.practiceId, practiceId),
            isNull(herds.deletedAt),
          ),
        )
        .for("update")
        .limit(1);

      if (!herd) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Herd not found" });
      }

      if (herd.status === "archived") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot record movements on an archived herd.",
        });
      }

      const currentCount = herd.currentCount ?? 0;
      const headCountAfter = currentCount + computedDelta;

      if (headCountAfter < 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Insufficient head count in herd (current count: ${currentCount}, requested change: ${computedDelta}).`,
        });
      }

      // 4. Update herd currentCount
      await ctx.db
        .update(herds)
        .set({ currentCount: headCountAfter })
        .where(
          and(eq(herds.id, input.herdId), eq(herds.practiceId, practiceId)),
        );

      // 5. Insert ledger entry
      let ledgerEntry;
      try {
        const [inserted] = await ctx.db
          .insert(herdHeadCountLedger)
          .values({
            practiceId: practiceId,
            herdId: input.herdId,
            movementType: input.movementType,
            delta: computedDelta,
            headCountAfter,
            reason: input.reason ?? null,
            notes: input.notes ?? null,
            referenceType: input.referenceType ?? null,
            referenceId: input.referenceId ?? null,
            idempotencyKey: input.idempotencyKey ?? null,
            recordedBy: user.id,
          })
          .returning();
        ledgerEntry = inserted!;
      } catch (err: unknown) {
        const error = err as { code?: string };
        if (error.code === "23505" && input.idempotencyKey) {
          // Idempotency conflict under concurrent request
          const [existing] = await ctx.db
            .select()
            .from(herdHeadCountLedger)
            .where(
              and(
                eq(herdHeadCountLedger.practiceId, practiceId),
                eq(herdHeadCountLedger.idempotencyKey, input.idempotencyKey),
              ),
            )
            .limit(1);
          return {
            success: true,
            deduplicated: true,
            ledgerEntry: existing!,
            currentCount: headCountAfter,
          };
        }
        if (error.code === "23514") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Operation violates non-negative head count constraint.",
          });
        }
        throw err;
      }

      return {
        success: true,
        deduplicated: false,
        ledgerEntry,
        currentCount: headCountAfter,
      };
    }),

  transferHeads: protectedProcedure
    .input(
      z.object({
        sourceHerdId: z.string().guid(),
        targetHerdId: z.string().guid(),
        count: z.number().int().min(1),
        reason: z.string().trim().max(255).optional().nullable(),
        notes: z.string().trim().optional().nullable(),
        idempotencyKey: z.string().trim().max(128).optional().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      if (input.sourceHerdId === input.targetHerdId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Source and target herd must be different.",
        });
      }

      // 1. Idempotency Check
      if (input.idempotencyKey) {
        const [existing] = await ctx.db
          .select()
          .from(herdHeadCountLedger)
          .where(
            and(
              eq(herdHeadCountLedger.practiceId, practiceId),
              or(
                eq(herdHeadCountLedger.idempotencyKey, input.idempotencyKey),
                eq(
                  herdHeadCountLedger.idempotencyKey,
                  `${input.idempotencyKey}:out`,
                ),
              ),
            ),
          )
          .limit(1);

        if (existing) {
          const [sourceHerd, targetHerd] = await Promise.all([
            ctx.db
              .select({ currentCount: herds.currentCount })
              .from(herds)
              .where(
                and(
                  eq(herds.id, input.sourceHerdId),
                  eq(herds.practiceId, practiceId),
                ),
              )
              .limit(1),
            ctx.db
              .select({ currentCount: herds.currentCount })
              .from(herds)
              .where(
                and(
                  eq(herds.id, input.targetHerdId),
                  eq(herds.practiceId, practiceId),
                ),
              )
              .limit(1),
          ]);

          return {
            success: true,
            deduplicated: true,
            sourceHerdCount: sourceHerd[0]?.currentCount ?? 0,
            targetHerdCount: targetHerd[0]?.currentCount ?? 0,
          };
        }
      }

      // 2. Deadlock-free row locking: order IDs deterministically
      const sortedIds = [input.sourceHerdId, input.targetHerdId].sort();
      for (const id of sortedIds) {
        await ctx.db
          .select({ id: herds.id })
          .from(herds)
          .where(
            and(
              eq(herds.id, id),
              eq(herds.practiceId, practiceId),
              isNull(herds.deletedAt),
            ),
          )
          .for("update");
      }

      // 3. Fetch locked rows
      const [sourceHerd] = await ctx.db
        .select()
        .from(herds)
        .where(
          and(
            eq(herds.id, input.sourceHerdId),
            eq(herds.practiceId, practiceId),
            isNull(herds.deletedAt),
          ),
        )
        .limit(1);

      const [targetHerd] = await ctx.db
        .select()
        .from(herds)
        .where(
          and(
            eq(herds.id, input.targetHerdId),
            eq(herds.practiceId, practiceId),
            isNull(herds.deletedAt),
          ),
        )
        .limit(1);

      if (!sourceHerd || !targetHerd) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Source or target herd not found.",
        });
      }

      if (sourceHerd.status === "archived" || targetHerd.status === "archived") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot transfer heads to or from an archived herd.",
        });
      }

      // Heads belong to a breeder: moving them into another owner's herd
      // would silently change animal ownership.
      if (sourceHerd.clientId !== targetHerd.clientId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Heads can only be transferred between herds of the same breeder.",
        });
      }

      const sourceCount = sourceHerd.currentCount ?? 0;
      if (sourceCount < input.count) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Insufficient head count in source herd (current count: ${sourceCount}, requested transfer: ${input.count}).`,
        });
      }

      const sourceNewCount = sourceCount - input.count;
      const targetNewCount = (targetHerd.currentCount ?? 0) + input.count;

      // 4. Update both herds
      await ctx.db
        .update(herds)
        .set({ currentCount: sourceNewCount })
        .where(
          and(
            eq(herds.id, input.sourceHerdId),
            eq(herds.practiceId, practiceId),
          ),
        );

      await ctx.db
        .update(herds)
        .set({ currentCount: targetNewCount })
        .where(
          and(
            eq(herds.id, input.targetHerdId),
            eq(herds.practiceId, practiceId),
          ),
        );

      // 5. Insert ledger entries with idempotency keys
      const outKey = input.idempotencyKey
        ? `${input.idempotencyKey}:out`
        : null;
      const inKey = input.idempotencyKey ? `${input.idempotencyKey}:in` : null;

      try {
        const [outEntry] = await ctx.db
          .insert(herdHeadCountLedger)
          .values({
            practiceId: practiceId,
            herdId: input.sourceHerdId,
            movementType: "transfer_out",
            delta: -input.count,
            headCountAfter: sourceNewCount,
            reason: input.reason ?? `نقل إلى قطيع: ${targetHerd.name}`,
            notes: input.notes ?? null,
            referenceType: "herd_transfer",
            referenceId: input.targetHerdId,
            idempotencyKey: outKey,
            recordedBy: user.id,
          })
          .returning();

        const [inEntry] = await ctx.db
          .insert(herdHeadCountLedger)
          .values({
            practiceId: practiceId,
            herdId: input.targetHerdId,
            movementType: "transfer_in",
            delta: input.count,
            headCountAfter: targetNewCount,
            reason: input.reason ?? `نقل من قطيع: ${sourceHerd.name}`,
            notes: input.notes ?? null,
            referenceType: "herd_transfer",
            referenceId: input.sourceHerdId,
            idempotencyKey: inKey,
            recordedBy: user.id,
          })
          .returning();

        return {
          success: true,
          deduplicated: false,
          sourceHerdCount: sourceNewCount,
          targetHerdCount: targetNewCount,
          sourceLedgerEntry: outEntry,
          targetLedgerEntry: inEntry,
        };
      } catch (err: unknown) {
        const error = err as { code?: string };
        if (error.code === "23505" && input.idempotencyKey) {
          return {
            success: true,
            deduplicated: true,
            sourceHerdCount: sourceNewCount,
            targetHerdCount: targetNewCount,
          };
        }
        throw err;
      }
    }),

  recordVisit: protectedProcedure
    .input(
      z.object({
        herdId: z.string().guid(),
        servedCount: z.number().int().min(1),
        reason: z.string().trim().max(255).optional().nullable(),
        notes: z.string().trim().optional().nullable(),
        referenceType: z.string().trim().max(64).optional().nullable(),
        referenceId: z.string().trim().max(128).optional().nullable(),
        idempotencyKey: z.string().trim().max(128).optional().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      // 1. Idempotency Check
      if (input.idempotencyKey) {
        const [existing] = await ctx.db
          .select()
          .from(herdHeadCountLedger)
          .where(
            and(
              eq(herdHeadCountLedger.practiceId, practiceId),
              eq(herdHeadCountLedger.idempotencyKey, input.idempotencyKey),
            ),
          )
          .limit(1);

        if (existing) {
          const [herd] = await ctx.db
            .select()
            .from(herds)
            .where(
              and(
                eq(herds.id, input.herdId),
                eq(herds.practiceId, practiceId),
              ),
            )
            .limit(1);

          return {
            success: true,
            deduplicated: true,
            ledgerEntry: existing,
            servedCount: existing.servedCount ?? input.servedCount,
            totalCount: herd?.currentCount ?? existing.headCountAfter,
          };
        }
      }

      // 2. Fetch herd
      const [herd] = await ctx.db
        .select()
        .from(herds)
        .where(
          and(
            eq(herds.id, input.herdId),
            eq(herds.practiceId, practiceId),
            isNull(herds.deletedAt),
          ),
        )
        .limit(1);

      if (!herd) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Herd not found" });
      }

      // 3. Clinical visit records servedCount while delta = 0!
      // Total herd count stays exactly the same.
      const totalCount = herd.currentCount ?? 0;

      const [ledgerEntry] = await ctx.db
        .insert(herdHeadCountLedger)
        .values({
          practiceId: practiceId,
          herdId: input.herdId,
          movementType: "adjustment",
          delta: 0,
          headCountAfter: totalCount,
          servedCount: input.servedCount,
          reason:
            input.reason ??
            `زيارة سريرية ميدانية (تم فحص وعلاج ${input.servedCount} رأس)`,
          notes: input.notes ?? null,
          referenceType: input.referenceType ?? "clinical_visit",
          referenceId: input.referenceId ?? null,
          idempotencyKey: input.idempotencyKey ?? null,
          recordedBy: user.id,
        })
        .returning();

      return {
        success: true,
        deduplicated: false,
        ledgerEntry: ledgerEntry!,
        servedCount: input.servedCount,
        totalCount,
      };
    }),

  // =========================================================================
  // 5. PATIENT TAGGING & LINKING (ربط الحيوانات الموسومة بالقطيع)
  // =========================================================================

  linkPatient: protectedProcedure
    .input(
      z.object({
        herdId: z.string().guid(),
        patientId: z.string().guid(),
        tagNumber: z.string().trim().max(64).optional().nullable(),
        tagType: z.string().trim().max(64).optional().nullable(),
        notes: z.string().trim().optional().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const [herd, patient] = await Promise.all([
        ctx.db
          .select({ id: herds.id })
          .from(herds)
          .where(
            and(
              eq(herds.id, input.herdId),
              eq(herds.practiceId, practiceId),
              isNull(herds.deletedAt),
            ),
          )
          .limit(1),
        ctx.db
          .select({
            id: patients.id,
            microchipNumber: patients.microchipNumber,
          })
          .from(patients)
          .where(
            and(
              eq(patients.id, input.patientId),
              eq(patients.practiceId, practiceId),
              isNull(patients.deletedAt),
            ),
          )
          .limit(1),
      ]);

      if (!herd[0]) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Herd not found" });
      }

      if (!patient[0]) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Patient not found",
        });
      }

      // Check active link
      const [existing] = await ctx.db
        .select()
        .from(herdPatientLinks)
        .where(
          and(
            eq(herdPatientLinks.herdId, input.herdId),
            eq(herdPatientLinks.patientId, input.patientId),
            eq(herdPatientLinks.practiceId, practiceId),
            eq(herdPatientLinks.status, "active"),
            isNull(herdPatientLinks.deletedAt),
          ),
        )
        .limit(1);

      if (existing) {
        return existing;
      }

      const effectiveTag =
        input.tagNumber ?? patient[0].microchipNumber ?? null;
      const effectiveTagType =
        input.tagType ??
        (patient[0].microchipNumber ? "microchip" : "ear_tag");

      const [link] = await ctx.db
        .insert(herdPatientLinks)
        .values({
          practiceId: practiceId,
          herdId: input.herdId,
          patientId: input.patientId,
          tagNumber: effectiveTag,
          tagType: effectiveTagType,
          status: "active",
          notes: input.notes ?? null,
        })
        .returning();

      return link!;
    }),

  unlinkPatient: protectedProcedure
    .input(
      z.object({
        linkId: z.string().guid().optional(),
        herdId: z.string().guid().optional(),
        patientId: z.string().guid().optional(),
        notes: z.string().trim().optional().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const conditions = [
        eq(herdPatientLinks.practiceId, practiceId),
        eq(herdPatientLinks.status, "active"),
        isNull(herdPatientLinks.deletedAt),
      ];

      if (input.linkId) {
        conditions.push(eq(herdPatientLinks.id, input.linkId));
      } else if (input.herdId && input.patientId) {
        conditions.push(
          eq(herdPatientLinks.herdId, input.herdId),
          eq(herdPatientLinks.patientId, input.patientId),
        );
      } else {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Must provide linkId or both herdId and patientId.",
        });
      }

      const [unlinked] = await ctx.db
        .update(herdPatientLinks)
        .set({
          status: "unlinked",
          unlinkedAt: new Date(),
          notes: input.notes ?? undefined,
        })
        .where(and(...conditions))
        .returning();

      if (!unlinked) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Active patient link not found.",
        });
      }

      return unlinked;
    }),

  listHerdPatients: protectedProcedure
    .input(
      z.object({
        herdId: z.string().guid(),
        status: herdPatientLinkStatusInput.optional().default("active"),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;

      const items = await ctx.db
        .select({
          linkId: herdPatientLinks.id,
          patientId: herdPatientLinks.patientId,
          tagNumber: herdPatientLinks.tagNumber,
          tagType: herdPatientLinks.tagType,
          status: herdPatientLinks.status,
          linkedAt: herdPatientLinks.linkedAt,
          unlinkedAt: herdPatientLinks.unlinkedAt,
          notes: herdPatientLinks.notes,
          patientName: patients.name,
          patientSpecies: patients.species,
          patientBreed: patients.breed,
          patientSex: patients.sex,
          dateOfBirth: patients.dob,
          microchipNumber: patients.microchipNumber,
        })
        .from(herdPatientLinks)
        .innerJoin(
          patients,
          and(
            eq(patients.id, herdPatientLinks.patientId),
            eq(patients.practiceId, practiceId),
          ),
        )
        .where(
          and(
            eq(herdPatientLinks.herdId, input.herdId),
            eq(herdPatientLinks.practiceId, practiceId),
            eq(herdPatientLinks.status, input.status),
            isNull(herdPatientLinks.deletedAt),
          ),
        )
        .orderBy(desc(herdPatientLinks.linkedAt));

      return { items };
    }),

  // =========================================================================
  // 6. SEARCH & FILTER (البحث الشامل)
  // =========================================================================

  search: protectedProcedure
    .input(
      z.object({
        query: z.string().trim().min(1).max(100),
        limit: z.number().int().min(1).max(50).default(20),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;
      const pattern = containsLikePattern(input.query);

      const [matchingBreeders, matchingHoldings, matchingHerds] =
        await Promise.all([
          ctx.db
            .select({
              id: clients.id,
              firstName: clients.firstName,
              lastName: clients.lastName,
              phone: clients.phone,
              breederType: breederProfiles.breederType,
              nationalId: breederProfiles.nationalId,
              commercialRegistration: breederProfiles.commercialRegistration,
              agriculturalRegistryNumber:
                breederProfiles.agriculturalRegistryNumber,
            })
            .from(clients)
            .leftJoin(
              breederProfiles,
              and(
                eq(breederProfiles.clientId, clients.id),
                eq(breederProfiles.practiceId, practiceId),
                isNull(breederProfiles.deletedAt),
              ),
            )
            .where(
              and(
                eq(clients.practiceId, practiceId),
                isNull(clients.deletedAt),
                or(
                  ilike(clients.firstName, pattern),
                  ilike(clients.lastName, pattern),
                  ilike(clients.phone, pattern),
                  ilike(breederProfiles.nationalId, pattern),
                  ilike(breederProfiles.commercialRegistration, pattern),
                  ilike(breederProfiles.agriculturalRegistryNumber, pattern),
                ),
              ),
            )
            .limit(input.limit),

          ctx.db
            .select({
              id: holdings.id,
              name: holdings.name,
              holdingNumber: holdings.holdingNumber,
              city: holdings.city,
              region: holdings.region,
              clientId: holdings.clientId,
              clientFirstName: clients.firstName,
              clientLastName: clients.lastName,
            })
            .from(holdings)
            .innerJoin(
              clients,
              and(
                eq(clients.id, holdings.clientId),
                eq(clients.practiceId, practiceId),
              ),
            )
            .where(
              and(
                eq(holdings.practiceId, practiceId),
                isNull(holdings.deletedAt),
                or(
                  ilike(holdings.name, pattern),
                  ilike(holdings.holdingNumber, pattern),
                  ilike(holdings.city, pattern),
                  ilike(holdings.region, pattern),
                ),
              ),
            )
            .limit(input.limit),

          ctx.db
            .select({
              id: herds.id,
              name: herds.name,
              species: herds.species,
              purpose: herds.purpose,
              currentCount: herds.currentCount,
              status: herds.status,
              holdingId: herds.holdingId,
              holdingName: holdings.name,
              clientId: herds.clientId,
              clientFirstName: clients.firstName,
              clientLastName: clients.lastName,
            })
            .from(herds)
            .leftJoin(
              holdings,
              and(
                eq(holdings.id, herds.holdingId),
                eq(holdings.practiceId, practiceId),
              ),
            )
            .innerJoin(
              clients,
              and(
                eq(clients.id, herds.clientId),
                eq(clients.practiceId, practiceId),
              ),
            )
            .where(
              and(
                eq(herds.practiceId, practiceId),
                isNull(herds.deletedAt),
                or(
                  ilike(herds.name, pattern),
                  ilike(holdings.holdingNumber, pattern),
                ),
              ),
            )
            .limit(input.limit),
        ]);

      return {
        breeders: matchingBreeders,
        holdings: matchingHoldings,
        herds: matchingHerds,
      };
    }),

  // =========================================================================
  // 7. MIGRATION & PREVIEW (استيراد وترحيل بيانات المربين والحيازات)
  // =========================================================================

  previewMigration: protectedProcedure
    .input(
      z
        .object({
          sampleData: z.array(z.any()).max(500).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      const data = input?.sampleData ?? DEFAULT_MIGRATION_SAMPLE;

      const summary = {
        totalBreeders: data.length,
        totalHoldings: data.reduce(
          (acc: number, b: any) => acc + (b.holdings?.length ?? 0),
          0,
        ),
        totalHerds: data.reduce(
          (acc: number, b: any) =>
            acc +
            (b.holdings?.reduce(
              (hacc: number, h: any) => hacc + (h.herds?.length ?? 0),
              0,
            ) ?? 0),
          0,
        ),
        totalHeads: data.reduce(
          (acc: number, b: any) =>
            acc +
            (b.holdings?.reduce(
              (hacc: number, h: any) =>
                hacc +
                (h.herds?.reduce(
                  (kacc: number, k: any) => kacc + (k.count ?? 0),
                  0,
                ) ?? 0),
              0,
            ) ?? 0),
          0,
        ),
      };

      return {
        preview: true,
        summary,
        items: data,
      };
    }),

  executeMigration: herdImportProcedure
    .input(
      z
        .object({
          sampleData: z.array(z.any()).optional(),
        })
        .optional(),
    )
    .mutation(async ({ ctx, input }) => {
      const { practiceId, user } = ctx;
      const data = input?.sampleData ?? DEFAULT_MIGRATION_SAMPLE;

      let createdBreeders = 0;
      let createdHoldings = 0;
      let createdHerds = 0;
      let totalHeads = 0;

      for (const item of data) {
        // Split clientName into first and last name
        const nameParts = (item.clientName || "مربي زراعي").split(" ");
        const firstName = nameParts[0] || "مربي";
        const lastName = nameParts.slice(1).join(" ") || "معتمد";

        // Find or create client
        let [client] = await ctx.db
          .select()
          .from(clients)
          .where(
            and(
              eq(clients.practiceId, practiceId),
              eq(clients.phone, item.phone),
              isNull(clients.deletedAt),
            ),
          )
          .limit(1);

        if (!client) {
          const [inserted] = await ctx.db
            .insert(clients)
            .values({
              practiceId: practiceId,
              firstName,
              lastName,
              phone: item.phone,
              city: item.holdings?.[0]?.city ?? "الرياض",
            })
            .returning();
          client = inserted!;
        }

        // Create or update breeder profile
        const [existingProfile] = await ctx.db
          .select()
          .from(breederProfiles)
          .where(
            and(
              eq(breederProfiles.clientId, client.id),
              eq(breederProfiles.practiceId, practiceId),
              isNull(breederProfiles.deletedAt),
            ),
          )
          .limit(1);

        if (!existingProfile) {
          await ctx.db.insert(breederProfiles).values({
            practiceId: practiceId,
            clientId: client.id,
            breederType: item.breederType ?? "individual",
            nationalId: item.nationalId ?? null,
            commercialRegistration: item.commercialRegistration ?? null,
            agriculturalRegistryNumber:
              item.agriculturalRegistryNumber ?? null,
            notes: "تم الترحيل عبر المعالج الآلي",
          });
          createdBreeders++;
        }

        // Process holdings
        if (item.holdings && Array.isArray(item.holdings)) {
          for (const h of item.holdings) {
            let [holding] = await ctx.db
              .select()
              .from(holdings)
              .where(
                and(
                  eq(holdings.clientId, client.id),
                  eq(holdings.name, h.name),
                  eq(holdings.practiceId, practiceId),
                  isNull(holdings.deletedAt),
                ),
              )
              .limit(1);

            if (!holding) {
              const [insertedHolding] = await ctx.db
                .insert(holdings)
                .values({
                  practiceId: practiceId,
                  clientId: client.id,
                  name: h.name,
                  holdingNumber: h.holdingNumber ?? null,
                  region: h.region ?? null,
                  city: h.city ?? null,
                  address: h.address ?? null,
                  isPrimary: h.isPrimary ?? false,
                  notes: "تم إنشاء الحيازة عبر معالج الترحيل",
                })
                .returning();
              holding = insertedHolding!;
              createdHoldings++;
            }

            // Process herds
            if (h.herds && Array.isArray(h.herds)) {
              for (const k of h.herds) {
                const count = k.count ?? 0;
                const [insertedHerd] = await ctx.db
                  .insert(herds)
                  .values({
                    practiceId: practiceId,
                    clientId: client.id,
                    holdingId: holding.id,
                    name: k.name,
                    species: k.species,
                    purpose: k.purpose ?? "mixed",
                    ageGroup: k.ageGroup ?? null,
                    currentCount: count,
                    status: "active",
                    notes: "تم استيراد القطيع عبر معالج الترحيل",
                  })
                  .returning();

                createdHerds++;
                totalHeads += count;

                // Opening ledger balance
                if (count > 0) {
                  await ctx.db.insert(herdHeadCountLedger).values({
                    practiceId: practiceId,
                    herdId: insertedHerd!.id,
                    movementType: "opening",
                    delta: count,
                    headCountAfter: count,
                    reason: "رصيد افتتاحي مستورد من معالج الترحيل",
                    recordedBy: user.id,
                  });
                }

                // Identifier
                if (k.identifier) {
                  await ctx.db.insert(herdIdentifiers).values({
                    practiceId: practiceId,
                    herdId: insertedHerd!.id,
                    identifierType: "MEWA",
                    identifierValue: k.identifier,
                    source: "MEWA_IMPORT",
                  });
                }
              }
            }
          }
        }
      }

      return {
        success: true,
        summary: {
          createdBreeders,
          createdHoldings,
          createdHerds,
          totalHeads,
        },
      };
    }),

  importBreedersCsv: herdImportProcedure
    .input(
      z.object({
        csv: z.string().min(1, "CSV text cannot be empty"),
        dryRun: z.boolean().optional().default(false),
        source: z.string().trim().max(64).optional().default("other"),
        locationId: z.string().guid().optional().nullable(),
        previewToken: z.string().guid().optional(),
        migrationProtocol: z.literal("reviewed-v1").optional(),
        batchSize: z.number().int().min(1).max(1000).optional().default(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return processBreedersCsv(ctx.db, ctx.practiceId, ctx.user.id, input);
    }),

  importHoldingsCsv: herdImportProcedure
    .input(
      z.object({
        csv: z.string().min(1, "CSV text cannot be empty"),
        dryRun: z.boolean().optional().default(false),
        source: z.string().trim().max(64).optional().default("other"),
        locationId: z.string().guid().optional().nullable(),
        previewToken: z.string().guid().optional(),
        migrationProtocol: z.literal("reviewed-v1").optional(),
        batchSize: z.number().int().min(1).max(1000).optional().default(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return processHoldingsCsv(ctx.db, ctx.practiceId, ctx.user.id, input);
    }),

  importHerdsCsv: herdImportProcedure
    .input(
      z.object({
        csv: z.string().min(1, "CSV text cannot be empty"),
        dryRun: z.boolean().optional().default(false),
        source: z.string().trim().max(64).optional().default("other"),
        locationId: z.string().guid().optional().nullable(),
        previewToken: z.string().guid().optional(),
        migrationProtocol: z.literal("reviewed-v1").optional(),
        batchSize: z.number().int().min(1).max(1000).optional().default(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return processHerdsCsv(ctx.db, ctx.practiceId, ctx.user.id, input);
    }),

  importOpeningCountsCsv: herdImportProcedure
    .input(
      z.object({
        csv: z.string().min(1, "CSV text cannot be empty"),
        dryRun: z.boolean().optional().default(false),
        source: z.string().trim().max(64).optional().default("other"),
        locationId: z.string().guid().optional().nullable(),
        previewToken: z.string().guid().optional(),
        migrationProtocol: z.literal("reviewed-v1").optional(),
        batchSize: z.number().int().min(1).max(1000).optional().default(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return processOpeningCountsCsv(ctx.db, ctx.practiceId, ctx.user.id, input);
    }),

  importLivestockCsv: herdImportProcedure
    .input(
      z.object({
        csv: z.string().min(1, "CSV text cannot be empty"),
        dryRun: z.boolean().optional().default(false),
        source: z.string().trim().max(64).optional().default("other"),
        locationId: z.string().guid().optional().nullable(),
        previewToken: z.string().guid().optional(),
        migrationProtocol: z.literal("reviewed-v1").optional(),
        batchSize: z.number().int().min(1).max(1000).optional().default(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return processUnifiedLivestockCsv(ctx.db, ctx.practiceId, ctx.user.id, input);
    }),
});
