import { z } from "zod";
import { eq, and, isNull, sql, desc } from "drizzle-orm";
import { randomUUID } from "crypto";
import { TRPCError } from "@trpc/server";
import { createRouter, protectedProcedure, requireRole } from "../trpc";
import {
  practices,
  webhooks,
  webhookDeliveries,
  webhookOutbox,
} from "@openpims/db";
import type { Database } from "@openpims/db/client";
import { WEBHOOK_EVENTS, WEBHOOK_EVENT_DEFINITIONS } from "@/lib/webhook-events";
import {
  WEBHOOK_URL_MAX_LENGTH,
  isWebhookDeliveryUrl,
} from "@/lib/webhook-urls";

type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

const adminProcedure = protectedProcedure.use(requireRole("admin"));
export const WEBHOOK_EVENT_MAX_COUNT = WEBHOOK_EVENTS.length;

const webhookUrlInput = z
  .string()
  .trim()
  .min(1, "Webhook URL is required.")
  .max(
    WEBHOOK_URL_MAX_LENGTH,
    `Webhook URL must be at most ${WEBHOOK_URL_MAX_LENGTH} characters.`
  )
  .url("Webhook URL must be a valid URL.")
  .refine(
    isWebhookDeliveryUrl,
    "Webhook URL must use the HTTP or HTTPS scheme."
  );

function hasUniqueItems<T>(items: T[]): boolean {
  return new Set(items).size === items.length;
}

function activePracticeWhere(practiceId: string) {
  return and(eq(practices.id, practiceId), isNull(practices.deletedAt));
}

function activePracticePredicate(practiceId: string) {
  return sql`exists (
    select 1
    from ${practices}
    where ${practices.id} = ${practiceId}
      and ${practices.deletedAt} is null
  )`;
}

function practiceNotFound(): TRPCError {
  return new TRPCError({ code: "NOT_FOUND", message: "Practice not found" });
}

async function assertActivePractice(db: Database, practiceId: string) {
  const [practice] = await db
    .select({ id: practices.id })
    .from(practices)
    .where(activePracticeWhere(practiceId))
    .limit(1);

  if (!practice) {
    throw practiceNotFound();
  }
}

async function triggerReplay(practiceId: string, eventId: string) {
  try {
    const dispatcher = await import("@/lib/webhook-dispatcher");
    if (typeof (dispatcher as any).replayWebhookEvent === "function") {
      return await (dispatcher as any).replayWebhookEvent(practiceId, eventId);
    }
  } catch {
    // Fall back to direct outbox reset
  }
  return null;
}

export const webhooksRouter = createRouter({
  list: adminProcedure.query(async ({ ctx }) => {
    await assertActivePractice(ctx.db, ctx.practiceId);
    return ctx.db
      .select({
        id: webhooks.id,
        url: webhooks.url,
        events: webhooks.events,
        active: webhooks.active,
        createdAt: webhooks.createdAt,
        secretRotatedAt: webhooks.secretRotatedAt,
        hasPreviousSecret: sql<boolean>`${webhooks.previousSecret} is not null`,
      })
      .from(webhooks)
      .where(
        and(
          eq(webhooks.practiceId, ctx.practiceId),
          activePracticePredicate(ctx.practiceId),
          isNull(webhooks.deletedAt)
        )
      );
  }),

  create: adminProcedure
    .input(
      z.object({
        url: webhookUrlInput,
        events: z
          .array(z.enum(WEBHOOK_EVENTS))
          .min(1)
          .max(
            WEBHOOK_EVENT_MAX_COUNT,
            `Webhooks can subscribe to at most ${WEBHOOK_EVENT_MAX_COUNT} events.`
          )
          .refine(hasUniqueItems, "Webhook events must be unique."),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx.db, ctx.practiceId);
      const secret = randomUUID();

      const [webhook] = await ctx.db
        .insert(webhooks)
        .values({
          practiceId: ctx.practiceId,
          url: input.url,
          events: input.events,
          secret,
          active: true,
        })
        .returning({
          id: webhooks.id,
          url: webhooks.url,
          events: webhooks.events,
          active: webhooks.active,
          createdAt: webhooks.createdAt,
        });

      if (!webhook) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Webhook was not created",
        });
      }

      return {
        id: webhook.id,
        url: webhook.url,
        events: webhook.events,
        active: webhook.active,
        createdAt: webhook.createdAt,
        secret, // Shown once at creation time
      };
    }),

  toggle: adminProcedure
    .input(z.object({ id: z.string().guid() }))
    .mutation(async ({ ctx, input }) => {
      // Get current state
      const [existing] = await ctx.db
        .select({ active: webhooks.active })
        .from(webhooks)
        .where(
          and(
            eq(webhooks.id, input.id),
            eq(webhooks.practiceId, ctx.practiceId),
            activePracticePredicate(ctx.practiceId),
            isNull(webhooks.deletedAt)
          )
        );

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Webhook not found" });
      }

      const [updated] = await ctx.db
        .update(webhooks)
        .set({ active: !existing.active })
        .where(
          and(
            eq(webhooks.id, input.id),
            eq(webhooks.practiceId, ctx.practiceId),
            activePracticePredicate(ctx.practiceId),
            isNull(webhooks.deletedAt)
          )
        )
        .returning();

      if (!updated) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Webhook not found" });
      }

      return {
        id: updated.id,
        url: updated.url,
        events: updated.events,
        active: updated.active,
        createdAt: updated.createdAt,
      };
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string().guid() }))
    .mutation(async ({ ctx, input }) => {
      const [deleted] = await ctx.db
        .update(webhooks)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(webhooks.id, input.id),
            eq(webhooks.practiceId, ctx.practiceId),
            activePracticePredicate(ctx.practiceId),
            isNull(webhooks.deletedAt)
          )
        )
        .returning();

      if (!deleted) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Webhook not found" });
      }

      return { success: true as const };
    }),

  events: adminProcedure.query(() => {
    return WEBHOOK_EVENTS.map((event) => {
      const def = WEBHOOK_EVENT_DEFINITIONS.find((d) => d.event === event);
      return {
        event,
        description: def?.description,
      };
    });
  }),

  deliveries: adminProcedure
    .input(
      z
        .object({
          webhookId: z.string().guid().optional(),
          limit: z.number().int().min(1).max(100).default(50),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      await assertActivePractice(ctx.db, ctx.practiceId);
      const limit = input?.limit ?? 50;

      const rows = await ctx.db
        .select({
          id: webhookDeliveries.id,
          webhookId: webhookDeliveries.webhookId,
          eventId: webhookDeliveries.eventId,
          statusCode: webhookDeliveries.statusCode,
          responseTimeMs: webhookDeliveries.responseTimeMs,
          success: webhookDeliveries.success,
          errorMessage: webhookDeliveries.errorMessage,
          attempt: webhookDeliveries.attempt,
          createdAt: webhookDeliveries.createdAt,
          event: webhookOutbox.event,
          outboxStatus: webhookOutbox.status,
        })
        .from(webhookDeliveries)
        .innerJoin(webhooks, eq(webhookDeliveries.webhookId, webhooks.id))
        .leftJoin(
          webhookOutbox,
          eq(webhookDeliveries.outboxId, webhookOutbox.id)
        )
        .where(
          and(
            eq(webhooks.practiceId, ctx.practiceId),
            isNull(webhooks.deletedAt),
            input?.webhookId
              ? eq(webhookDeliveries.webhookId, input.webhookId)
              : undefined
          )
        )
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(limit);

      return rows.map((r) => ({
        id: r.id,
        webhookId: r.webhookId,
        eventId: r.eventId,
        event: r.event ?? "unknown",
        status: r.success
          ? "delivered"
          : (r.outboxStatus ?? (r.statusCode ? "failed" : "pending")),
        statusCode: r.statusCode,
        responseTimeMs: r.responseTimeMs,
        attempt: r.attempt,
        createdAt: r.createdAt,
        error: r.errorMessage,
      }));
    }),

  replayDelivery: adminProcedure
    .input(
      z.object({
        eventId: z.string().min(1, "Event ID is required"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx.db, ctx.practiceId);

      const [outboxItem] = await ctx.db
        .select({
          id: webhookOutbox.id,
          eventId: webhookOutbox.eventId,
          event: webhookOutbox.event,
          status: webhookOutbox.status,
        })
        .from(webhookOutbox)
        .where(
          and(
            eq(webhookOutbox.practiceId, ctx.practiceId),
            eq(webhookOutbox.eventId, input.eventId),
            isNull(webhookOutbox.deletedAt)
          )
        );

      if (!outboxItem) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Webhook event '${input.eventId}' not found for practice`,
        });
      }

      const replayResult = await triggerReplay(ctx.practiceId, input.eventId);
      if (replayResult) {
        return replayResult;
      }

      const [reset] = await ctx.db
        .update(webhookOutbox)
        .set({
          status: "pending",
          scheduledAt: new Date(),
          attempts: 0,
          lastError: null,
          lockedAt: null,
          leaseExpiresAt: null,
        })
        .where(
          and(
            eq(webhookOutbox.practiceId, ctx.practiceId),
            eq(webhookOutbox.eventId, input.eventId)
          )
        )
        .returning();

      return {
        success: true,
        eventId: input.eventId,
        status: reset?.status ?? "pending",
      };
    }),

  rotateSecret: adminProcedure
    .input(z.object({ id: z.string().guid() }))
    .mutation(async ({ ctx, input }) => {
      await assertActivePractice(ctx.db, ctx.practiceId);

      const [existing] = await ctx.db
        .select({
          id: webhooks.id,
          secret: webhooks.secret,
          url: webhooks.url,
        })
        .from(webhooks)
        .where(
          and(
            eq(webhooks.id, input.id),
            eq(webhooks.practiceId, ctx.practiceId),
            activePracticePredicate(ctx.practiceId),
            isNull(webhooks.deletedAt)
          )
        );

      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Webhook not found",
        });
      }

      const newSecret = randomUUID();
      const rotatedAt = new Date();

      const [updated] = await ctx.db
        .update(webhooks)
        .set({
          secret: newSecret,
          previousSecret: existing.secret,
          secretRotatedAt: rotatedAt,
        })
        .where(
          and(
            eq(webhooks.id, input.id),
            eq(webhooks.practiceId, ctx.practiceId),
            activePracticePredicate(ctx.practiceId),
            isNull(webhooks.deletedAt)
          )
        )
        .returning({
          id: webhooks.id,
          url: webhooks.url,
          events: webhooks.events,
          active: webhooks.active,
          createdAt: webhooks.createdAt,
          secretRotatedAt: webhooks.secretRotatedAt,
        });

      if (!updated) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Webhook not found",
        });
      }

      return {
        id: updated.id,
        url: updated.url,
        secret: newSecret,
        previousSecret: existing.secret,
        secretRotatedAt: rotatedAt,
      };
    }),

  getSecret: adminProcedure
    .input(z.object({ id: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      await assertActivePractice(ctx.db, ctx.practiceId);

      const [existing] = await ctx.db
        .select({
          id: webhooks.id,
          secret: webhooks.secret,
          previousSecret: webhooks.previousSecret,
          secretRotatedAt: webhooks.secretRotatedAt,
        })
        .from(webhooks)
        .where(
          and(
            eq(webhooks.id, input.id),
            eq(webhooks.practiceId, ctx.practiceId),
            activePracticePredicate(ctx.practiceId),
            isNull(webhooks.deletedAt)
          )
        );

      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Webhook not found",
        });
      }

      return {
        id: existing.id,
        secret: existing.secret,
        previousSecret: existing.previousSecret,
        secretRotatedAt: existing.secretRotatedAt,
      };
    }),
});
