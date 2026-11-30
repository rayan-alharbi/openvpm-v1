import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { eq, and, gte, lte, lt, isNull, sql, ne, desc } from "drizzle-orm";
import {
  createRouter,
  protectedProcedure,
  requireFeature,
  requireRole,
} from "../trpc";
import {
  invoices,
  payments,
  invoiceItems,
  products,
  appointments,
  users,
  practices,
  locations,
  auditLog,
} from "@openpims/db";
import type { Database } from "@openpims/db/client";
import {
  resolveReportDateRange,
  validateReportDateRangeInput,
  zeroFillDailySeries,
  type ResolvedReportDateRange,
} from "@/lib/reports/date-range";
import { addDaysYmd } from "@/lib/inventory/alerts";
import {
  dateInputDayUtcRange,
  formatDateInputForTimeZone,
} from "@/lib/date-input";
import { isValidClinicalDateInput } from "@/lib/records/date-input";

const REFUND_AUDIT_TIME_ZONE = "Asia/Riyadh";
import { getComprehensiveInventoryReport } from "@/lib/reports/inventory-reports";
import {
  generateFinancialReport,
  financialReportInputSchema,
} from "@/lib/billing/saudi-financial-reports";
import {
  generatePosShiftReportFromDb,
  posShiftReportFilterSchema,
} from "@/lib/reports/shift-pos-reports";
import {
  generateFieldVisitsReport,
  fieldVisitsReportInputSchema,
} from "@/lib/reports/field-visits-reports";

// Advanced reporting is a Cloud feature on hosted; unrestricted on self-host.
const reportProcedure = protectedProcedure
  .use(requireRole("admin", "veterinarian"))
  .use(requireFeature("advancedReporting"));

const reportDateRangeInput = z
  .object({
    startDate: z.string().optional(),
    endDate: z.string().optional(),
  })
  .optional();

type ReportsContext = {
  db: Database;
  practiceId: string;
};

function activePracticePredicate(practiceId: string) {
  return sql`exists (
    select 1
    from ${practices}
    where ${practices.id} = ${practiceId}
      and ${practices.deletedAt} is null
  )`;
}

async function practiceTimeZone(ctx: ReportsContext): Promise<string | null> {
  const [practice] = await ctx.db
    .select({ timezone: practices.timezone })
    .from(practices)
    .where(and(eq(practices.id, ctx.practiceId), isNull(practices.deletedAt)))
    .limit(1);
  if (!practice) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Practice not found",
    });
  }
  return practice.timezone ?? null;
}

async function getReportDateRange(
  ctx: ReportsContext,
  input: z.infer<typeof reportDateRangeInput>
): Promise<ResolvedReportDateRange> {
  try {
    validateReportDateRangeInput(input);
    return resolveReportDateRange(
      input,
      new Date(),
      await practiceTimeZone(ctx)
    );
  } catch (error) {
    if (error instanceof TRPCError) {
      throw error;
    }
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        error instanceof Error ? error.message : "Invalid report date range",
    });
  }
}

// Inlined (not bound) so GROUP BY can repeat the exact SELECT expression.
// Only IANA timezone-shaped values are accepted, so nothing else can ever
// reach the raw SQL.
const TIMEZONE_LITERAL = /^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/;
function sqlStringLiteral(value: string) {
  if (!TIMEZONE_LITERAL.test(value)) {
    throw new Error("Invalid timezone for report query");
  }
  return sql.raw(`'${value}'`);
}

/** YYYY-MM-DD (a Riyadh calendar day) or a full ISO timestamp. */
const refundAuditDateInput = z
  .string()
  .trim()
  .max(40)
  .refine(
    (value) =>
      /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? isValidClinicalDateInput(value)
        : value.includes("T") && !Number.isNaN(Date.parse(value)),
    { message: "Date must be YYYY-MM-DD or an ISO timestamp." }
  );

export const refundAuditTrailInputSchema = z
  .object({
    startDate: refundAuditDateInput.optional(),
    endDate: refundAuditDateInput.optional(),
    invoiceId: z.string().guid().optional(),
    userId: z.string().guid().optional(),
    limit: z.number().min(1).max(1000).default(100).optional(),
    offset: z.number().min(0).default(0).optional(),
  })
  .optional();

async function handleRefundAuditTrailQuery(
  ctx: ReportsContext,
  input?: z.infer<typeof refundAuditTrailInputSchema>
) {
  const limit = input?.limit ?? 100;
  const offset = input?.offset ?? 0;

  const formatRiyadhString = (date: Date | string | null | undefined): string => {
    if (!date) return "";
    const d = typeof date === "string" ? new Date(date) : date;
    if (Number.isNaN(d.getTime())) return "";
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Riyadh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(d);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
  };

  const conds = [
    eq(auditLog.practiceId, ctx.practiceId),
    activePracticePredicate(ctx.practiceId),
    isNull(auditLog.deletedAt),
    sql`(${auditLog.action} ilike '%refund%' or ${auditLog.action} in ('payment_refunded', 'refund', 'refundPayment'))`,
  ];

  // The report is presented in Riyadh time, so a date-only bound is a whole
  // Riyadh calendar day (previously UTC midnight, which dropped refunds made
  // 00:00-03:00 Riyadh time and included the next day's early refunds).
  if (input?.startDate) {
    conds.push(
      gte(
        auditLog.createdAt,
        input.startDate.includes("T")
          ? new Date(input.startDate)
          : dateInputDayUtcRange(input.startDate, REFUND_AUDIT_TIME_ZONE).start
      )
    );
  }
  if (input?.endDate) {
    conds.push(
      input.endDate.includes("T")
        ? lte(auditLog.createdAt, new Date(input.endDate))
        : lt(
            auditLog.createdAt,
            dateInputDayUtcRange(input.endDate, REFUND_AUDIT_TIME_ZONE).end
          )
    );
  }
  if (input?.invoiceId) {
    conds.push(eq(auditLog.entityId, input.invoiceId));
  }
  if (input?.userId) {
    conds.push(eq(auditLog.userId, input.userId));
  }

  const rows = await ctx.db
    .select({
      id: auditLog.id,
      action: auditLog.action,
      entityType: auditLog.entityType,
      entityId: auditLog.entityId,
      changes: auditLog.changes,
      ipAddress: auditLog.ipAddress,
      createdAt: auditLog.createdAt,
      userId: auditLog.userId,
      userName: users.name,
      userEmail: users.email,
      userRole: users.role,
    })
    .from(auditLog)
    .leftJoin(
      users,
      and(
        eq(auditLog.userId, users.id),
        eq(users.practiceId, ctx.practiceId),
        activePracticePredicate(ctx.practiceId)
      )
    )
    .where(and(...conds))
    .orderBy(desc(auditLog.createdAt))
    .limit(limit)
    .offset(offset);

  const items = rows.map((row) => {
    const changes =
      row.changes && typeof row.changes === "object"
        ? (row.changes as Record<string, unknown>)
        : {};
    const actorObj =
      changes.actor && typeof changes.actor === "object"
        ? (changes.actor as Record<string, unknown>)
        : {};

    const actorId = String(actorObj.userId ?? row.userId ?? "");
    const actorName = String(actorObj.name ?? row.userName ?? "System");
    const actorEmail =
      (actorObj.email as string | null) ?? row.userEmail ?? null;
    const actorRole =
      (actorObj.role as string | null) ?? row.userRole ?? null;
    const actorIp =
      (actorObj.ip as string | null) ?? row.ipAddress ?? null;

    const reason = String(
      changes.reason ??
        changes.refundReason ??
        changes.voidReason ??
        "No reason specified"
    );

    const originalInvoiceId = String(
      row.entityId ??
        changes.invoiceId ??
        changes.originalInvoiceId ??
        ""
    );

    const rawAmount = changes.amount ?? changes.refundAmount ?? 0;
    const refundAmountNum =
      typeof rawAmount === "number"
        ? rawAmount
        : parseFloat(String(rawAmount)) || 0;

    const previousStatus =
      (changes.priorStatus as string | null) ??
      (changes.previousStatus as string | null) ??
      ((changes.previousState as Record<string, unknown> | undefined)
        ?.status as string | null) ??
      null;

    const nextStatus =
      (changes.nextStatus as string | null) ??
      ((changes.newState as Record<string, unknown> | undefined)
        ?.status as string | null) ??
      null;

    const d = row.createdAt ? new Date(row.createdAt) : new Date();
    const timestampRiyadh = formatRiyadhString(d);

    return {
      id: row.id,
      actor: {
        id: actorId,
        userId: actorId,
        name: actorName,
        email: actorEmail,
        role: actorRole,
        ip: actorIp,
      },
      actorId,
      actorName,
      actorEmail,
      actorRole,
      actorIp,
      reason,
      originalInvoiceId,
      invoiceId: originalInvoiceId,
      refundAmount: refundAmountNum,
      amount: refundAmountNum,
      currency: "SAR",
      refundAmountSar: `${refundAmountNum.toFixed(2)} SAR`,
      previousStatus,
      priorStatus: previousStatus,
      nextStatus,
      timestamp: timestampRiyadh,
      timestampRiyadh,
      createdAt: d.toISOString(),
      timeZone: "Asia/Riyadh",
      timezone: "Asia/Riyadh",
      rawChanges: changes,
    };
  });

  const totalRefundAmount = items.reduce(
    (sum, item) => sum + item.refundAmount,
    0
  );

  return {
    timezone: "Asia/Riyadh",
    timeZone: "Asia/Riyadh",
    totalCount: items.length,
    totalRefundAmount,
    currency: "SAR",
    items,
    refunds: items,
  };
}

export const reportsRouter = createRouter({
  settings: reportProcedure.query(async ({ ctx }) => ({
    timezone: await practiceTimeZone(ctx),
  })),

  revenue: reportProcedure
    .input(reportDateRangeInput)
    .query(async ({ ctx, input }) => {
      const range = await getReportDateRange(ctx, input);
      const reportTimeZone = sqlStringLiteral(range.timeZone ?? "UTC");
      const reportDay = sql`
        date_trunc('day', timezone(${reportTimeZone}, ${payments.receivedAt}))
      `;
      const baseConds = [
        eq(invoices.practiceId, ctx.practiceId),
        activePracticePredicate(ctx.practiceId),
        isNull(invoices.deletedAt),
        isNull(payments.deletedAt),
        eq(invoices.isEstimate, false),
      ];

      const [rangeResult, previousResult, dailyRows] = await Promise.all([
        ctx.db
          .select({
            total: sql<string>`coalesce(sum(${payments.amount}::numeric), 0)`,
          })
          .from(payments)
          .innerJoin(invoices, eq(payments.invoiceId, invoices.id))
          .where(
            and(
              ...baseConds,
              gte(payments.receivedAt, range.start),
              lt(payments.receivedAt, range.endExclusive)
            )
          ),

        ctx.db
          .select({
            total: sql<string>`coalesce(sum(${payments.amount}::numeric), 0)`,
          })
          .from(payments)
          .innerJoin(invoices, eq(payments.invoiceId, invoices.id))
          .where(
            and(
              ...baseConds,
              gte(payments.receivedAt, range.previousStart),
              lt(payments.receivedAt, range.previousEndExclusive)
            )
          ),

        ctx.db
          .select({
            date: sql<string>`to_char(${reportDay}, 'YYYY-MM-DD')`,
            amount: sql<string>`coalesce(sum(${payments.amount}::numeric), 0)`,
          })
          .from(payments)
          .innerJoin(invoices, eq(payments.invoiceId, invoices.id))
          .where(
            and(
              ...baseConds,
              gte(payments.receivedAt, range.start),
              lt(payments.receivedAt, range.endExclusive)
            )
          )
          .groupBy(reportDay)
          .orderBy(sql`min(${payments.receivedAt})`),
      ]);

      const total = parseFloat(String(rangeResult[0]?.total ?? "0"));
      const previousTotal = parseFloat(String(previousResult[0]?.total ?? "0"));

      return {
        range,
        total,
        previousTotal,
        thisMonth: total,
        lastMonth: previousTotal,
        // One point per day so the chart draws a continuous line instead of
        // floating dots on sparse revenue.
        daily: zeroFillDailySeries(
          dailyRows.map((r) => ({
            date: r.date,
            amount: parseFloat(String(r.amount)),
          })),
          range.startDate,
          range.endDate
        ),
      };
    }),

  appointments: reportProcedure
    .input(reportDateRangeInput)
    .query(async ({ ctx, input }) => {
      const range = await getReportDateRange(ctx, input);
      const baseConds = [
        eq(appointments.practiceId, ctx.practiceId),
        activePracticePredicate(ctx.practiceId),
        isNull(appointments.deletedAt),
        gte(appointments.startTime, range.start),
        lt(appointments.startTime, range.endExclusive),
      ];

      const [
        totalResult,
        completedResult,
        noShowResult,
        cancelledResult,
        byDoctor,
      ] = await Promise.all([
        ctx.db
          .select({ count: sql<number>`count(*)::int` })
          .from(appointments)
          .where(and(...baseConds)),

        ctx.db
          .select({ count: sql<number>`count(*)::int` })
          .from(appointments)
          .where(and(...baseConds, eq(appointments.status, "checked_out"))),

        ctx.db
          .select({ count: sql<number>`count(*)::int` })
          .from(appointments)
          .where(and(...baseConds, eq(appointments.status, "no_show"))),

        ctx.db
          .select({ count: sql<number>`count(*)::int` })
          .from(appointments)
          .where(and(...baseConds, eq(appointments.status, "cancelled"))),

        // By doctor breakdown
        ctx.db
          .select({
            doctorName: users.name,
            total: sql<number>`count(*)::int`,
            completed: sql<number>`count(*) filter (where ${appointments.status} = 'checked_out')::int`,
          })
          .from(appointments)
          .leftJoin(
            users,
            and(
              eq(appointments.doctorId, users.id),
              eq(users.practiceId, ctx.practiceId),
              activePracticePredicate(ctx.practiceId)
            )
          )
          .where(and(...baseConds))
          .groupBy(users.name)
          .orderBy(sql`count(*) desc`),
      ]);

      const total = Number(totalResult[0]?.count ?? 0);
      const completed = Number(completedResult[0]?.count ?? 0);
      const noShows = Number(noShowResult[0]?.count ?? 0);
      const cancelled = Number(cancelledResult[0]?.count ?? 0);
      const fillRate = total > 0 ? Math.round((completed / total) * 100) : 0;

      return {
        range,
        total,
        completed,
        noShows,
        cancelled,
        fillRate,
        byDoctor: byDoctor.map((d) => ({
          doctorName: d.doctorName ?? "Unassigned",
          total: Number(d.total),
          completed: Number(d.completed),
        })),
      };
    }),

  topServices: reportProcedure
    .input(reportDateRangeInput)
    .query(async ({ ctx, input }) => {
      const range = await getReportDateRange(ctx, input);
      const rows = await ctx.db
        .select({
          name: invoiceItems.description,
          count: sql<number>`count(*)::int`,
          revenue: sql<string>`coalesce(sum(${invoiceItems.total}::numeric), 0)`,
        })
        .from(invoiceItems)
        .innerJoin(
          invoices,
          and(
            eq(invoiceItems.invoiceId, invoices.id),
            eq(invoices.practiceId, ctx.practiceId),
            activePracticePredicate(ctx.practiceId),
            isNull(invoices.deletedAt)
          )
        )
        .where(
          and(
            eq(invoices.practiceId, ctx.practiceId),
            activePracticePredicate(ctx.practiceId),
            isNull(invoices.deletedAt),
            isNull(invoiceItems.deletedAt),
            eq(invoices.isEstimate, false),
            ne(invoices.status, "void"),
            eq(invoiceItems.itemType, "service"),
            gte(invoices.createdAt, range.start),
            lt(invoices.createdAt, range.endExclusive)
          )
        )
        .groupBy(invoiceItems.description)
        .orderBy(sql`count(*) desc`)
        .limit(10);

      return {
        range,
        items: rows.map((r) => ({
          name: r.name,
          count: Number(r.count),
          revenue: parseFloat(String(r.revenue)),
        })),
      };
    }),

  inventoryAlerts: reportProcedure.query(async ({ ctx }) => {
    const timezone = await practiceTimeZone(ctx);
    const todayYmd = formatDateInputForTimeZone(new Date(), timezone);
    const soonYmd = addDaysYmd(todayYmd, 90);

    const baseConds = [
      eq(products.practiceId, ctx.practiceId),
      eq(products.inventoryTracked, true),
      activePracticePredicate(ctx.practiceId),
      isNull(products.deletedAt),
    ];

    const [lowStock, expired, expiringSoon] = await Promise.all([
      ctx.db
        .select({
          name: products.name,
          sku: products.sku,
          stockQuantity: products.stockQuantity,
          reorderPoint: products.reorderPoint,
        })
        .from(products)
        .where(
          and(
            ...baseConds,
            sql`${products.stockQuantity} <= coalesce(${products.reorderPoint}, 10)`
          )
        )
        .orderBy(products.stockQuantity),

      ctx.db
        .select({
          name: products.name,
          sku: products.sku,
          expirationDate: products.expirationDate,
          stockQuantity: products.stockQuantity,
        })
        .from(products)
        .where(
          and(
            ...baseConds,
            sql`${products.expirationDate} is not null`,
            lt(products.expirationDate, todayYmd)
          )
        )
        .orderBy(products.expirationDate),

      ctx.db
        .select({
          name: products.name,
          sku: products.sku,
          expirationDate: products.expirationDate,
          stockQuantity: products.stockQuantity,
        })
        .from(products)
        .where(
          and(
            ...baseConds,
            sql`${products.expirationDate} is not null`,
            gte(products.expirationDate, todayYmd),
            lte(products.expirationDate, soonYmd)
          )
        )
        .orderBy(products.expirationDate),
    ]);

    return { lowStock, expired, expiringSoon };
  }),

  inventoryReport: reportProcedure
    .input(
      z
        .object({
          startDate: z.string().optional(),
          endDate: z.string().optional(),
          locationId: z.string().guid().optional().nullable(),
          category: z.string().optional().nullable(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const timezone = await practiceTimeZone(ctx);
      return getComprehensiveInventoryReport(ctx.db, {
        practiceId: ctx.practiceId,
        locationId: input?.locationId,
        category: input?.category,
        startDate: input?.startDate,
        endDate: input?.endDate,
        timeZone: timezone,
      });
    }),

  inventoryValuation: reportProcedure
    .input(
      z
        .object({
          startDate: z.string().optional(),
          endDate: z.string().optional(),
          locationId: z.string().guid().optional().nullable(),
          category: z.string().optional().nullable(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const timezone = await practiceTimeZone(ctx);
      return getComprehensiveInventoryReport(ctx.db, {
        practiceId: ctx.practiceId,
        locationId: input?.locationId,
        category: input?.category,
        startDate: input?.startDate,
        endDate: input?.endDate,
        timeZone: timezone,
      });
    }),

  financial: reportProcedure
    .input(financialReportInputSchema)
    .query(async ({ ctx, input }) => {
      return generateFinancialReport(ctx.db, {
        practiceId: ctx.practiceId,
        ...input,
        rejectMixedCurrency: input?.rejectMixedCurrency ?? false,
      });
    }),

  financialReconciliation: reportProcedure
    .input(financialReportInputSchema)
    .query(async ({ ctx, input }) => {
      return generateFinancialReport(ctx.db, {
        practiceId: ctx.practiceId,
        ...input,
        rejectMixedCurrency: input?.rejectMixedCurrency ?? false,
      });
    }),

  branches: reportProcedure.query(async ({ ctx }) => {
    return ctx.db
      .select({
        id: locations.id,
        name: locations.name,
        isPrimary: locations.isPrimary,
      })
      .from(locations)
      .where(
        and(
          eq(locations.practiceId, ctx.practiceId),
          activePracticePredicate(ctx.practiceId),
          isNull(locations.deletedAt)
        )
      )
      .orderBy(sql`${locations.isPrimary} desc`, locations.name);
  }),

  locations: reportProcedure.query(async ({ ctx }) => {
    return ctx.db
      .select({
        id: locations.id,
        name: locations.name,
        isPrimary: locations.isPrimary,
      })
      .from(locations)
      .where(
        and(
          eq(locations.practiceId, ctx.practiceId),
          activePracticePredicate(ctx.practiceId),
          isNull(locations.deletedAt)
        )
      )
      .orderBy(sql`${locations.isPrimary} desc`, locations.name);
  }),

  posShifts: reportProcedure
    .input(posShiftReportFilterSchema.omit({ practiceId: true }).optional())
    .query(async ({ ctx, input }) => {
      const timezone = (await practiceTimeZone(ctx)) ?? "Asia/Riyadh";
      return generatePosShiftReportFromDb(ctx.db, {
        practiceId: ctx.practiceId,
        timeZone: timezone,
        status: input?.status ?? "all",
        reviewStatus: input?.reviewStatus ?? "all",
        ...input,
      });
    }),

  fieldVisits: reportProcedure
    .input(fieldVisitsReportInputSchema)
    .query(async ({ ctx, input }) => {
      const timezone = (await practiceTimeZone(ctx)) ?? "Asia/Riyadh";
      return generateFieldVisitsReport(ctx.db, {
        practiceId: ctx.practiceId,
        timeZone: timezone,
        ...input,
      });
    }),

  /**
   * Refund Audit Trail Report (تقرير تدقيق المرتجع)
   * Captures actor identity, reason, original invoice ID, refund amount in SAR,
   * previous status, and timestamps localized to Asia/Riyadh timezone.
   */
  getRefundAuditTrail: reportProcedure
    .input(refundAuditTrailInputSchema)
    .query(async ({ ctx, input }) => handleRefundAuditTrailQuery(ctx, input)),

  refundAuditTrail: reportProcedure
    .input(refundAuditTrailInputSchema)
    .query(async ({ ctx, input }) => handleRefundAuditTrailQuery(ctx, input)),
});
