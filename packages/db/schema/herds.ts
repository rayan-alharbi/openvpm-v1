import {
  check,
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  boolean,
  integer,
  numeric,
  timestamp,
  index,
  uniqueIndex,
  foreignKey,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "./common";
import { practices } from "./practices";
import { clients } from "./clients";
import { patients } from "./patients";
import { users } from "./users";

// --- Enums ---

export const breederTypeEnum = pgEnum("breeder_type", [
  "individual",
  "commercial_entity",
]);

export const herdSpeciesEnum = pgEnum("herd_species", [
  "ovine",
  "caprine",
  "camelid",
  "bovine",
  "poultry",
  "equine",
  "other",
]);

export const herdPurposeEnum = pgEnum("herd_purpose", [
  "dairy",
  "meat",
  "breeding",
  "wool",
  "racing",
  "beauty",
  "mixed",
  "other",
]);

export const herdStatusEnum = pgEnum("herd_status", [
  "active",
  "quarantined",
  "archived",
]);

export const herdMovementTypeEnum = pgEnum("herd_movement_type", [
  "opening",
  "addition",
  "birth",
  "mortality",
  "sale",
  "transfer_out",
  "transfer_in",
  "adjustment",
]);

export const herdPatientLinkStatusEnum = pgEnum("herd_patient_link_status", [
  "active",
  "transferred",
  "unlinked",
]);

// --- 1. Holdings (المزارع والحيازات) ---
// Kept distinct from clinic branch locationId.
export const holdings = pgTable(
  "holdings",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id),
    name: varchar("name", { length: 255 }).notNull(),
    holdingNumber: varchar("holding_number", { length: 64 }), // MEWA رقم الحيازة
    region: varchar("region", { length: 64 }),
    city: varchar("city", { length: 128 }),
    address: text("address"),
    latitude: numeric("latitude", { precision: 10, scale: 7 }),
    longitude: numeric("longitude", { precision: 10, scale: 7 }),
    contactName: varchar("contact_name", { length: 128 }),
    contactPhone: varchar("contact_phone", { length: 32 }),
    isPrimary: boolean("is_primary").notNull().default(false),
    notes: text("notes"),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("holdings_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    clientTenantFk: foreignKey({
      columns: [table.practiceId, table.clientId],
      foreignColumns: [clients.practiceId, clients.id],
      name: "holdings_client_tenant_fk",
    }),
    practiceIdx: index("holdings_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    clientIdx: index("holdings_client_idx").on(table.clientId),
    holdingNumberIdx: index("holdings_number_idx").on(
      table.practiceId,
      table.holdingNumber,
    ),
  }),
);

// --- 2. Breeder Profiles (الملفات التعريفية للمربين) ---
export const breederProfiles = pgTable(
  "breeder_profiles",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id),
    breederType: breederTypeEnum("breeder_type")
      .notNull()
      .default("individual"),
    nationalId: varchar("national_id", { length: 32 }),
    commercialRegistration: varchar("commercial_registration", { length: 64 }),
    agriculturalRegistryNumber: varchar("agricultural_registry_number", {
      length: 64,
    }),
    notes: text("notes"),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("breeder_profiles_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    clientTenantFk: foreignKey({
      columns: [table.practiceId, table.clientId],
      foreignColumns: [clients.practiceId, clients.id],
      name: "breeder_profiles_client_tenant_fk",
    }),
    practiceClientUq: uniqueIndex("breeder_profiles_practice_client_uq").on(
      table.practiceId,
      table.clientId,
    ),
    practiceIdx: index("breeder_profiles_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    nationalIdIdx: index("breeder_profiles_national_id_idx").on(
      table.practiceId,
      table.nationalId,
    ),
    crIdx: index("breeder_profiles_cr_idx").on(
      table.practiceId,
      table.commercialRegistration,
    ),
    agriRegIdx: index("breeder_profiles_agri_reg_idx").on(
      table.practiceId,
      table.agriculturalRegistryNumber,
    ),
  }),
);

// --- 3. Herds (القطعان والمجموعات) ---
export const herds = pgTable(
  "herds",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    holdingId: uuid("holding_id").references(() => holdings.id),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id),
    name: varchar("name", { length: 255 }).notNull(),
    species: herdSpeciesEnum("species").notNull(),
    purpose: herdPurposeEnum("purpose").notNull().default("mixed"),
    ageGroup: varchar("age_group", { length: 64 }),
    currentCount: integer("current_count"), // nullable for unknown count, check currentCount >= 0
    status: herdStatusEnum("status").notNull().default("active"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    notes: text("notes"),
  },
  (table) => ({
    currentCountCheck: check(
      "herds_current_count_check",
      sql`${table.currentCount} is null or ${table.currentCount} >= 0`,
    ),
    practiceIdUq: uniqueIndex("herds_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    clientTenantFk: foreignKey({
      columns: [table.practiceId, table.clientId],
      foreignColumns: [clients.practiceId, clients.id],
      name: "herds_client_tenant_fk",
    }),
    holdingTenantFk: foreignKey({
      columns: [table.practiceId, table.holdingId],
      foreignColumns: [holdings.practiceId, holdings.id],
      name: "herds_holding_tenant_fk",
    }),
    practiceIdx: index("herds_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    holdingIdx: index("herds_holding_idx").on(table.holdingId),
    clientIdx: index("herds_client_idx").on(table.clientId),
    statusIdx: index("herds_status_idx").on(table.practiceId, table.status),
    speciesIdx: index("herds_species_idx").on(table.practiceId, table.species),
  }),
);

// --- 4. Herd Identifiers (معرفات MEWA وغيرها) ---
export const herdIdentifiers = pgTable(
  "herd_identifiers",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    herdId: uuid("herd_id")
      .notNull()
      .references(() => herds.id),
    identifierType: varchar("identifier_type", { length: 64 }).notNull(),
    identifierValue: varchar("identifier_value", { length: 128 }).notNull(),
    source: varchar("source", { length: 64 }),
    issuedAt: timestamp("issued_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    notes: text("notes"),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("herd_identifiers_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    herdTenantFk: foreignKey({
      columns: [table.practiceId, table.herdId],
      foreignColumns: [herds.practiceId, herds.id],
      name: "herd_identifiers_herd_tenant_fk",
    }),
    practiceTypeValUq: uniqueIndex("herd_identifiers_practice_type_val_uq").on(
      table.practiceId,
      table.identifierType,
      table.identifierValue,
    ),
    herdIdx: index("herd_identifiers_herd_idx").on(table.herdId),
    practiceIdx: index("herd_identifiers_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
  }),
);

// --- 5. Herd Head Count Ledger (دفتر حركات عدد الرؤوس) ---
export const herdHeadCountLedger = pgTable(
  "herd_head_count_ledger",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    herdId: uuid("herd_id")
      .notNull()
      .references(() => herds.id),
    movementType: herdMovementTypeEnum("movement_type").notNull(),
    delta: integer("delta").notNull(),
    headCountAfter: integer("head_count_after").notNull(),
    servedCount: integer("served_count"), // nullable for clinical visit count
    reason: varchar("reason", { length: 255 }),
    notes: text("notes"),
    referenceType: varchar("reference_type", { length: 64 }),
    referenceId: varchar("reference_id", { length: 128 }),
    idempotencyKey: varchar("idempotency_key", { length: 128 }),
    recordedBy: uuid("recorded_by").references(() => users.id),
  },
  (table) => ({
    headCountAfterCheck: check(
      "herd_head_count_after_check",
      sql`${table.headCountAfter} >= 0`,
    ),
    practiceIdUq: uniqueIndex("herd_ledger_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    herdTenantFk: foreignKey({
      columns: [table.practiceId, table.herdId],
      foreignColumns: [herds.practiceId, herds.id],
      name: "herd_ledger_herd_tenant_fk",
    }),
    idempotencyKeyUq: uniqueIndex("herd_ledger_idempotency_uq")
      .on(table.practiceId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    herdIdx: index("herd_ledger_herd_idx").on(table.herdId, table.createdAt),
    practiceIdx: index("herd_ledger_practice_idx").on(
      table.practiceId,
      table.deletedAt,
    ),
    movementTypeIdx: index("herd_ledger_movement_type_idx").on(
      table.practiceId,
      table.movementType,
    ),
  }),
);

// --- 6. Herd Patient Links (ربط الحيوانات الموسومة بالقطيع) ---
export const herdPatientLinks = pgTable(
  "herd_patient_links",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    herdId: uuid("herd_id")
      .notNull()
      .references(() => herds.id),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    tagNumber: varchar("tag_number", { length: 64 }),
    tagType: varchar("tag_type", { length: 64 }),
    linkedAt: timestamp("linked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    unlinkedAt: timestamp("unlinked_at", { withTimezone: true }),
    status: herdPatientLinkStatusEnum("status").notNull().default("active"),
    notes: text("notes"),
  },
  (table) => ({
    practiceIdUq: uniqueIndex("herd_patient_links_practice_id_uq").on(
      table.practiceId,
      table.id,
    ),
    herdTenantFk: foreignKey({
      columns: [table.practiceId, table.herdId],
      foreignColumns: [herds.practiceId, herds.id],
      name: "herd_patient_links_herd_tenant_fk",
    }),
    patientTenantFk: foreignKey({
      columns: [table.practiceId, table.patientId],
      foreignColumns: [patients.practiceId, patients.id],
      name: "herd_patient_links_patient_tenant_fk",
    }),
    herdPatientActiveUq: uniqueIndex("herd_patient_links_active_uq")
      .on(table.practiceId, table.herdId, table.patientId)
      .where(sql`${table.status} = 'active' and ${table.deletedAt} is null`),
    patientIdx: index("herd_patient_links_patient_idx").on(
      table.patientId,
      table.status,
    ),
    herdIdx: index("herd_patient_links_herd_idx").on(table.herdId),
    practiceTagIdx: index("herd_patient_links_practice_tag_idx").on(
      table.practiceId,
      table.tagNumber,
    ),
  }),
);

// --- Relations ---

export const holdingsRelations = relations(holdings, ({ one, many }) => ({
  practice: one(practices, {
    fields: [holdings.practiceId],
    references: [practices.id],
  }),
  client: one(clients, {
    fields: [holdings.clientId],
    references: [clients.id],
  }),
  herds: many(herds),
}));

export const breederProfilesRelations = relations(breederProfiles, ({ one }) => ({
  practice: one(practices, {
    fields: [breederProfiles.practiceId],
    references: [practices.id],
  }),
  client: one(clients, {
    fields: [breederProfiles.clientId],
    references: [clients.id],
  }),
}));

export const herdsRelations = relations(herds, ({ one, many }) => ({
  practice: one(practices, {
    fields: [herds.practiceId],
    references: [practices.id],
  }),
  holding: one(holdings, {
    fields: [herds.holdingId],
    references: [holdings.id],
  }),
  client: one(clients, {
    fields: [herds.clientId],
    references: [clients.id],
  }),
  identifiers: many(herdIdentifiers),
  ledgerEntries: many(herdHeadCountLedger),
  patientLinks: many(herdPatientLinks),
}));

export const herdIdentifiersRelations = relations(herdIdentifiers, ({ one }) => ({
  practice: one(practices, {
    fields: [herdIdentifiers.practiceId],
    references: [practices.id],
  }),
  herd: one(herds, {
    fields: [herdIdentifiers.herdId],
    references: [herds.id],
  }),
}));

export const herdHeadCountLedgerRelations = relations(
  herdHeadCountLedger,
  ({ one }) => ({
    practice: one(practices, {
      fields: [herdHeadCountLedger.practiceId],
      references: [practices.id],
    }),
    herd: one(herds, {
      fields: [herdHeadCountLedger.herdId],
      references: [herds.id],
    }),
    recordedByUser: one(users, {
      fields: [herdHeadCountLedger.recordedBy],
      references: [users.id],
    }),
  }),
);

export const herdPatientLinksRelations = relations(
  herdPatientLinks,
  ({ one }) => ({
    practice: one(practices, {
      fields: [herdPatientLinks.practiceId],
      references: [practices.id],
    }),
    herd: one(herds, {
      fields: [herdPatientLinks.herdId],
      references: [herds.id],
    }),
    patient: one(patients, {
      fields: [herdPatientLinks.patientId],
      references: [patients.id],
    }),
  }),
);

// --- Inferred Types ---

export type Holding = typeof holdings.$inferSelect;
export type NewHolding = typeof holdings.$inferInsert;
export type BreederProfile = typeof breederProfiles.$inferSelect;
export type NewBreederProfile = typeof breederProfiles.$inferInsert;
export type Herd = typeof herds.$inferSelect;
export type NewHerd = typeof herds.$inferInsert;
export type HerdIdentifier = typeof herdIdentifiers.$inferSelect;
export type NewHerdIdentifier = typeof herdIdentifiers.$inferInsert;
export type HerdHeadCountLedger = typeof herdHeadCountLedger.$inferSelect;
export type NewHerdHeadCountLedger = typeof herdHeadCountLedger.$inferInsert;
export type HerdPatientLink = typeof herdPatientLinks.$inferSelect;
export type NewHerdPatientLink = typeof herdPatientLinks.$inferInsert;
