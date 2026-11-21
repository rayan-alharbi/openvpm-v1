import {
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  boolean,
  integer,
  jsonb,
  timestamp,
  index,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { baseColumns } from "./common";
import { practices } from "./practices";
import { webhooks } from "./communications";

export const webhookOutboxStatusEnum = pgEnum("webhook_outbox_status", [
  "pending",
  "processing",
  "delivered",
  "failed",
  "dead_letter",
]);

/**
 * Webhook Outbox.
 * Transactional outbox pattern for durable, rollback-safe webhook delivery.
 */
export const webhookOutbox = pgTable(
  "webhook_outbox",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    eventId: varchar("event_id", { length: 64 }).notNull(),
    event: varchar("event", { length: 128 }).notNull(),
    payload: jsonb("payload").notNull(),
    status: webhookOutboxStatusEnum("status").notNull().default("pending"),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    lastError: text("last_error"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  },
  (table) => ({
    queueIdx: index("webhook_outbox_queue_idx").on(
      table.status,
      table.scheduledAt,
    ),
    practiceEventIdx: index("webhook_outbox_practice_event_idx").on(
      table.practiceId,
      table.eventId,
    ),
    leaseIdx: index("webhook_outbox_lease_idx").on(
      table.status,
      table.leaseExpiresAt,
    ),
    practiceIdx: index("webhook_outbox_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
  }),
);

/**
 * Webhook Deliveries.
 * Minimal delivery telemetry for external subscriptions (privacy-conscious, no patient bodies retained).
 */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    webhookId: uuid("webhook_id")
      .notNull()
      .references(() => webhooks.id),
    outboxId: uuid("outbox_id").references(() => webhookOutbox.id),
    eventId: varchar("event_id", { length: 64 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    statusCode: integer("status_code"),
    responseTimeMs: integer("response_time_ms"),
    success: boolean("success").notNull(),
    errorMessage: text("error_message"),
    attempt: integer("attempt").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    webhookCreatedIdx: index("webhook_deliveries_webhook_created_idx").on(
      table.webhookId,
      table.createdAt,
    ),
    eventIdIdx: index("webhook_deliveries_event_id_idx").on(table.eventId),
    outboxIdIdx: index("webhook_deliveries_outbox_id_idx").on(table.outboxId),
    idempotencyKeyIdx: index("webhook_deliveries_idempotency_key_idx").on(
      table.idempotencyKey,
    ),
  }),
);

// Relations
export const webhookOutboxRelations = relations(
  webhookOutbox,
  ({ one, many }) => ({
    practice: one(practices, {
      fields: [webhookOutbox.practiceId],
      references: [practices.id],
    }),
    deliveries: many(webhookDeliveries),
  }),
);

export const webhookDeliveriesRelations = relations(
  webhookDeliveries,
  ({ one }) => ({
    webhook: one(webhooks, {
      fields: [webhookDeliveries.webhookId],
      references: [webhooks.id],
    }),
    outbox: one(webhookOutbox, {
      fields: [webhookDeliveries.outboxId],
      references: [webhookOutbox.id],
    }),
  }),
);

// Types
export type WebhookOutboxItem = typeof webhookOutbox.$inferSelect;
export type NewWebhookOutboxItem = typeof webhookOutbox.$inferInsert;
export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;
export type NewWebhookDelivery = typeof webhookDeliveries.$inferInsert;
export type WebhookOutboxStatus =
  (typeof webhookOutboxStatusEnum.enumValues)[number];
