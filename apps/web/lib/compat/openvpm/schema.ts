import { z } from "zod";
import { AI_SOURCE_MAX_LENGTH } from "@/lib/ai/soap";
import { SOAP_SECTION_MAX_LENGTH } from "@/lib/records/soap-content";

/**
 * The PUBLIC, frozen contract for the OpenVPM v1 REST API. These shapes are
 * owned by this file and are deliberately decoupled from the internal Drizzle
 * schema — internal columns may change without breaking integrators, as long as
 * the mappers (mappers.ts) keep producing these shapes.
 */

// --- General Constants & Enums -----------------------------------------------

export const APPOINTMENT_NOTES_MAX_LENGTH = 2000;
export const TIMEZONE_QUALIFIED_TIMESTAMP_MESSAGE =
  "must be a timezone-qualified ISO timestamp";

/** Saudi mobile phone format (+9665..., 05..., 009665..., 9665...) or E.164 */
export const SAUDI_PHONE_REGEX = /^(?:\+966|00966|966|0)?5[0-9]{8}$/;
export const E164_PHONE_REGEX = /^\+?[1-9]\d{6,14}$/;

/** 10-digit Saudi National ID (starts with 1) or Iqama (starts with 2) */
export const SAUDI_NATIONAL_ID_REGEX = /^[12]\d{9}$/;

/** 10-digit Saudi Commercial Registration (CR) number */
export const SAUDI_COMMERCIAL_REGISTRATION_REGEX = /^\d{10}$/;

export const ApiSpeciesSchema = z.enum([
  "dog",
  "cat",
  "bird",
  "rabbit",
  "reptile",
  "horse",
  "other",
]);

export const ApiSexSchema = z.enum(["male", "female", "unknown"]);

const ApiSoapSectionInputSchema = z
  .string()
  .trim()
  .max(
    SOAP_SECTION_MAX_LENGTH,
    `SOAP section must be at most ${SOAP_SECTION_MAX_LENGTH} characters.`
  )
  .optional();

// --- 1. Breeders / Clients ---------------------------------------------------

export const ApiBreederTypeSchema = z.enum(["individual", "commercial_entity"]);

export const ApiClientSchema = z.object({
  id: z.string().guid(),
  first_name: z.string(),
  last_name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  address: z.string().nullable(),
  city: z.string().nullable(),
  state: z.string().nullable(),
  zip: z.string().nullable(),
  preferred_contact_method: z.string().nullable(),
  national_id: z.string().nullable().optional(),
  commercial_registration: z.string().nullable().optional(),
  breeder_type: ApiBreederTypeSchema.nullable().optional(),
  agricultural_registry_number: z.string().nullable().optional(),
  notes: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const ClientCreateSchema = z.object({
  first_name: z.string().trim().min(1, "First name is required").max(128),
  last_name: z.string().trim().min(1, "Last name is required").max(128),
  email: z.string().trim().email("Invalid email format").max(255).optional().nullable(),
  phone: z
    .string()
    .trim()
    .refine(
      (val) => !val || SAUDI_PHONE_REGEX.test(val) || E164_PHONE_REGEX.test(val),
      { message: "Must be a valid Saudi phone (+966 5... / 05...) or E.164 format" }
    )
    .optional()
    .nullable(),
  address: z.string().trim().optional().nullable(),
  city: z.string().trim().max(128).optional().nullable(),
  state: z.string().trim().max(64).optional().nullable(),
  zip: z.string().trim().max(16).optional().nullable(),
  preferred_contact_method: z
    .enum(["phone", "email", "sms", "portal"])
    .optional()
    .nullable(),
  national_id: z
    .string()
    .trim()
    .refine(
      (val) => !val || SAUDI_NATIONAL_ID_REGEX.test(val) || /^\d{10}$/.test(val),
      { message: "National ID must be a 10-digit Saudi national ID or Iqama" }
    )
    .optional()
    .nullable(),
  commercial_registration: z
    .string()
    .trim()
    .refine(
      (val) => !val || SAUDI_COMMERCIAL_REGISTRATION_REGEX.test(val) || val.length <= 64,
      { message: "Commercial registration must be a valid CR number" }
    )
    .optional()
    .nullable(),
  breeder_type: ApiBreederTypeSchema.optional().nullable(),
  agricultural_registry_number: z.string().trim().max(64).optional().nullable(),
  notes: z.string().trim().optional().nullable(),
});

// --- 2. Patients & Clinical SOAP ---------------------------------------------

export const ApiPatientSchema = z.object({
  id: z.string().guid(),
  client_id: z.string().guid(),
  name: z.string(),
  species: ApiSpeciesSchema,
  breed: z.string().nullable(),
  sex: ApiSexSchema,
  neutered: z.boolean().nullable(),
  date_of_birth: z.string().nullable(),
  color: z.string().nullable(),
  microchip_number: z.string().nullable(),
  status: z.enum(["active", "inactive", "deceased"]),
  created_at: z.string(),
  updated_at: z.string(),
});

export const ApiSoapNoteSchema = z.object({
  id: z.string().guid(),
  patient_id: z.string().guid(),
  appointment_id: z.string().guid().nullable(),
  author_id: z.string().guid(),
  subjective: z.string().nullable(),
  objective: z.string().nullable(),
  assessment: z.string().nullable(),
  plan: z.string().nullable(),
  source: z.string().min(1).max(AI_SOURCE_MAX_LENGTH),
  created_at: z.string(),
  updated_at: z.string(),
});

export const SoapNoteCreateSchema = z.object({
  patient_id: z.string().guid(),
  appointment_id: z.string().guid(),
  author_id: z.string().guid().optional(),
  subjective: ApiSoapSectionInputSchema,
  objective: ApiSoapSectionInputSchema,
  assessment: ApiSoapSectionInputSchema,
  plan: ApiSoapSectionInputSchema,
  source: z.string().trim().min(1).max(AI_SOURCE_MAX_LENGTH),
});

// --- 3. Holdings (المزارع والحيازات) -------------------------------------------

export const ApiHoldingSchema = z.object({
  id: z.string().guid(),
  client_id: z.string().guid(),
  name: z.string(),
  holding_number: z.string().nullable(), // MEWA رقم الحيازة
  region: z.string().nullable(),
  city: z.string().nullable(),
  address: z.string().nullable(),
  latitude: z.union([z.number(), z.string()]).nullable(),
  longitude: z.union([z.number(), z.string()]).nullable(),
  contact_name: z.string().nullable(),
  contact_phone: z.string().nullable(),
  is_primary: z.boolean(),
  notes: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const HoldingCreateSchema = z.object({
  client_id: z.string().guid(),
  name: z.string().trim().min(1).max(255),
  holding_number: z.string().trim().max(64).optional().nullable(),
  region: z.string().trim().max(64).optional().nullable(),
  city: z.string().trim().max(128).optional().nullable(),
  address: z.string().trim().optional().nullable(),
  latitude: z.union([z.number(), z.string()]).optional().nullable(),
  longitude: z.union([z.number(), z.string()]).optional().nullable(),
  contact_name: z.string().trim().max(128).optional().nullable(),
  contact_phone: z.string().trim().max(32).optional().nullable(),
  is_primary: z.boolean().optional().default(false),
  notes: z.string().trim().optional().nullable(),
});

// --- 4. Herds & Identifiers (القطعان ومعرفاتها) --------------------------------

export const ApiHerdSpeciesSchema = z.enum([
  "ovine",
  "caprine",
  "camelid",
  "bovine",
  "poultry",
  "equine",
  "other",
]);

export const ApiHerdPurposeSchema = z.enum([
  "dairy",
  "meat",
  "breeding",
  "wool",
  "racing",
  "beauty",
  "mixed",
  "other",
]);

export const ApiHerdStatusSchema = z.enum([
  "active",
  "quarantined",
  "archived",
]);

export const ApiHerdSchema = z.object({
  id: z.string().guid(),
  holding_id: z.string().guid().nullable(),
  client_id: z.string().guid(),
  name: z.string(),
  species: ApiHerdSpeciesSchema,
  purpose: ApiHerdPurposeSchema,
  age_group: z.string().nullable(),
  current_count: z.number().nullable(),
  status: ApiHerdStatusSchema,
  archived_at: z.string().nullable(),
  notes: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const HerdCreateSchema = z.object({
  client_id: z.string().guid(),
  holding_id: z.string().guid().optional().nullable(),
  name: z.string().trim().min(1).max(255),
  species: ApiHerdSpeciesSchema,
  purpose: ApiHerdPurposeSchema.optional().nullable(),
  age_group: z.string().trim().max(64).optional().nullable(),
  initial_count: z.number().int().min(0).optional().nullable(),
  current_count: z.number().int().min(0).optional().nullable(),
  notes: z.string().trim().optional().nullable(),
  identifiers: z
    .array(
      z.object({
        identifier_type: z.string().trim().min(1).max(64),
        identifier_value: z.string().trim().min(1).max(128),
        source: z.string().trim().max(64).optional().nullable(),
      }),
    )
    .optional(),
});

export const HerdUpdateSchema = z.object({
  holding_id: z.string().guid().optional().nullable(),
  name: z.string().trim().min(1).max(255).optional(),
  species: ApiHerdSpeciesSchema.optional(),
  purpose: ApiHerdPurposeSchema.optional(),
  age_group: z.string().trim().max(64).optional().nullable(),
  current_count: z.number().int().min(0).optional().nullable(),
  status: ApiHerdStatusSchema.optional(),
  notes: z.string().trim().optional().nullable(),
});

// --- 5. Herd Count Movement History -------------------------------------------

export const ApiHerdCountMovementTypeSchema = z.enum([
  "birth",
  "death",
  "slaughter",
  "sale",
  "purchase",
  "transfer",
  "correction",
  "opening",
]);

export const ApiHerdCountMovementSchema = z.object({
  id: z.string().guid(),
  herd_id: z.string().guid(),
  movement_type: ApiHerdCountMovementTypeSchema,
  movementType: ApiHerdCountMovementTypeSchema.optional(),
  delta: z.number().int(),
  head_count_after: z.number().int().min(0),
  headCountAfter: z.number().int().min(0).optional(),
  reason: z.string().nullable(),
  date: z.string(),
  notes: z.string().nullable().optional(),
  created_at: z.string().optional(),
});

export const HerdCountMovementCreateSchema = z.object({
  herd_id: z.string().guid(),
  movement_type: ApiHerdCountMovementTypeSchema,
  delta: z.number().int(),
  reason: z.string().trim().max(255).optional().nullable(),
  notes: z.string().trim().optional().nullable(),
  date: z.string().optional(),
});

// --- 6. Visits & Appointments (المواعيد والزيارات الميدانية) --------------------

export const ApiAppointmentSchema = z.object({
  id: z.string().guid(),
  start_time: z.string(),
  end_time: z.string(),
  status: z.enum([
    "scheduled",
    "confirmed",
    "checked_in",
    "in_exam",
    "checked_out",
    "no_show",
    "cancelled",
  ]),
  client_id: z.string().guid().nullable(),
  patient_id: z.string().guid().nullable(),
  doctor_id: z.string().guid().nullable(),
  type_id: z.string().guid().nullable(),
  room_id: z.string().guid().nullable(),
  location_id: z.string().guid().nullable(),
  notes: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const AppointmentCreateSchema = z
  .object({
    start_time: z
      .string()
      .datetime({ offset: true, message: TIMEZONE_QUALIFIED_TIMESTAMP_MESSAGE }),
    end_time: z
      .string()
      .datetime({ offset: true, message: TIMEZONE_QUALIFIED_TIMESTAMP_MESSAGE }),
    client_id: z.string().guid().optional(),
    patient_id: z.string().guid().optional(),
    doctor_id: z.string().guid().optional(),
    type_id: z.string().guid().optional(),
    room_id: z.string().guid().optional(),
    location_id: z.string().guid().optional(),
    notes: z.string().max(APPOINTMENT_NOTES_MAX_LENGTH).optional(),
  })
  .refine((b) => new Date(b.end_time) > new Date(b.start_time), {
    message: "end_time must be after start_time",
    path: ["end_time"],
  });

export const ApiFieldVisitStageStatusSchema = z.enum([
  "scheduled",
  "in_progress",
  "completed",
  "cancelled",
]);

export const ApiFieldVisitClinicalStatusSchema = z.enum([
  "draft",
  "finalized",
  "amended",
]);

export const ApiFieldVisitBillingStatusSchema = z.enum([
  "pending",
  "invoiced",
  "paid",
  "exempt",
]);

export const ApiFieldVisitSchema = z.object({
  id: z.string().guid(),
  client_id: z.string().guid(),
  holding_id: z.string().guid().nullable(),
  herd_id: z.string().guid().nullable(),
  patient_id: z.string().guid().nullable(),
  doctor_id: z.string().guid().nullable(),
  appointment_id: z.string().guid().nullable(),
  location_id: z.string().guid().nullable(),
  location_name: z.string().nullable().optional(),
  scheduled_start_time: z.string(),
  scheduled_end_time: z.string(),
  actual_start_time: z.string().nullable().optional(),
  actual_end_time: z.string().nullable().optional(),
  stage_status: ApiFieldVisitStageStatusSchema,
  clinical_status: ApiFieldVisitClinicalStatusSchema,
  billing_status: ApiFieldVisitBillingStatusSchema,
  invoice_id: z.string().guid().nullable().optional(),
  head_count_covered: z.number().int().nullable().optional(),
  herd_snapshot_count: z.number().int().nullable().optional(),
  notes: z.string().nullable(),
  findings: z.union([z.record(z.string(), z.unknown()), z.string()]).nullable().optional(),
  individual_animal_ids: z.array(z.string()).nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const FieldVisitCreateSchema = z
  .object({
    client_id: z.string().guid(),
    holding_id: z.string().guid().optional().nullable(),
    herd_id: z.string().guid().optional().nullable(),
    patient_id: z.string().guid().optional().nullable(),
    doctor_id: z.string().guid().optional().nullable(),
    appointment_id: z.string().guid().optional().nullable(),
    location_id: z.string().guid().optional().nullable(),
    location_name: z.string().trim().max(255).optional().nullable(),
    scheduled_start_time: z
      .string()
      .datetime({ offset: true, message: TIMEZONE_QUALIFIED_TIMESTAMP_MESSAGE }),
    scheduled_end_time: z
      .string()
      .datetime({ offset: true, message: TIMEZONE_QUALIFIED_TIMESTAMP_MESSAGE }),
    stage_status: ApiFieldVisitStageStatusSchema.optional().nullable(),
    head_count_covered: z.number().int().min(0).optional().nullable(),
    notes: z.string().trim().optional().nullable(),
    findings: z.union([z.record(z.string(), z.unknown()), z.string()]).optional().nullable(),
    individual_animal_ids: z.array(z.string()).optional().nullable(),
  })
  .refine((b) => new Date(b.scheduled_end_time) > new Date(b.scheduled_start_time), {
    message: "scheduled_end_time must be after scheduled_start_time",
    path: ["scheduled_end_time"],
  });

// --- 7. Catalog & Services (الكتالوج والخدمات والمنتجات) ------------------------

export const ApiCatalogItemTypeSchema = z.enum([
  "service",
  "product",
  "procedure",
  "package",
]);

export const ApiTaxCategorySchema = z.enum([
  "standard_15",
  "zero_rated",
  "exempt",
  "out_of_scope",
]);

export const ApiCatalogItemSchema = z.object({
  id: z.string().guid(),
  item_type: ApiCatalogItemTypeSchema,
  itemType: ApiCatalogItemTypeSchema.optional(),
  name: z.string(),
  name_ar: z.string(),
  nameAr: z.string().optional(),
  description: z.string().nullable(),
  description_ar: z.string().nullable(),
  sku: z.string().nullable(),
  barcode: z.string().nullable(),
  category: z.string().nullable(),
  sale_price: z.number().min(0),
  salePrice: z.number().min(0).optional(),
  cost_price: z.number().nullable(),
  currency: z.literal("SAR").default("SAR"),
  taxable: z.boolean(),
  tax_category: ApiTaxCategorySchema,
  taxCategory: ApiTaxCategorySchema.optional(),
  tax_rate: z.number().min(0),
  is_tax_inclusive: z.boolean(),
  status: z.enum(["active", "inactive", "archived"]),
  inventory_tracked: z.boolean(),
  stock_quantity: z.number(),
  reorder_point: z.number().nullable(),
  sale_unit: z.string().nullable().optional(),
  location_id: z.string().guid().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const CatalogItemCreateSchema = z.object({
  item_type: ApiCatalogItemTypeSchema,
  name: z.string().trim().min(1, "Name is required").max(255),
  name_ar: z.string().trim().min(1, "Arabic name is required").max(255),
  description: z.string().trim().optional().nullable(),
  description_ar: z.string().trim().optional().nullable(),
  sku: z.string().trim().max(64).optional().nullable(),
  barcode: z.string().trim().max(64).optional().nullable(),
  category: z.string().trim().max(128).optional().nullable(),
  sale_price: z.number().min(0, "Sale price cannot be negative"),
  cost_price: z.number().min(0).optional().nullable(),
  currency: z.string().optional().nullable(),
  taxable: z.boolean().optional().nullable(),
  tax_category: ApiTaxCategorySchema.optional().nullable(),
  is_tax_inclusive: z.boolean().optional().nullable(),
  status: z.enum(["active", "inactive", "archived"]).optional().nullable(),
  inventory_tracked: z.boolean().optional().nullable(),
  stock_quantity: z.number().optional().nullable(),
  reorder_point: z.number().int().optional().nullable(),
  sale_unit: z.string().trim().max(64).optional().nullable(),
  location_id: z.string().guid().optional().nullable(),
});

// --- 8. Branch Inventory Availability (المخزون المتوفر حسب الفروع) -------------

export const ApiBatchSchema = z.object({
  id: z.string().guid().optional(),
  batch_id: z.string().guid().optional(),
  batchId: z.string().guid().optional(),
  batch_number: z.string(),
  batchNumber: z.string().optional(),
  expiration_date: z.string(),
  expirationDate: z.string().optional(),
  quantity: z.number(),
  stock_quantity: z.number().optional(),
  status: z.string().optional().default("active"),
  cost_price: z.number().nullable().optional(),
});

export const ApiBranchInventoryAvailabilitySchema = z.object({
  branch_id: z.string().guid(),
  branchId: z.string().guid().optional(),
  location_id: z.string().guid().optional(),
  locationId: z.string().guid().optional(),
  location_name: z.string(),
  locationName: z.string().optional(),
  product_id: z.string().guid(),
  productId: z.string().guid().optional(),
  sku: z.string().nullable(),
  name: z.string(),
  name_ar: z.string(),
  nameAr: z.string().optional(),
  available_quantity: z.number(),
  availableQuantity: z.number().optional(),
  reorder_point: z.number().nullable(),
  reorderPoint: z.number().nullable().optional(),
  batches: z.array(ApiBatchSchema),
});

// --- 9. Invoice Summary & Receipt (الفواتير والإيصالات المتوافقة مع زاتكا) ------

export const ApiZatcaComplianceStatusSchema = z.enum([
  "cleared",
  "reported",
  "pending_clearance",
  "rejected",
  "warning",
  "not_applicable",
  "exempt",
]);

export const ApiInvoiceSummarySchema = z.object({
  id: z.string().guid(),
  invoice_number: z.string(),
  invoiceNumber: z.string().optional(),
  client_id: z.string().guid(),
  clientId: z.string().guid().optional(),
  client_name: z.string().nullable().optional(),
  status: z.enum([
    "draft",
    "issued",
    "partially_paid",
    "paid",
    "overdue",
    "void",
    "credited",
    "sent",
  ]),
  issue_date: z.string(),
  due_date: z.string().nullable(),
  currency: z.literal("SAR").default("SAR"),
  subtotal: z.number(),
  tax: z.number(),
  tax_rate: z.number().optional(),
  total: z.number(),
  paid_amount: z.number(),
  paidAmount: z.number().optional(),
  remaining_balance: z.number(),
  remainingBalance: z.number().optional(),
  zatca_status: ApiZatcaComplianceStatusSchema,
  zatcaStatus: ApiZatcaComplianceStatusSchema.optional(),
  zatca_compliance_status: z.string().optional(),
  receipt_url: z.string().nullable().optional(),
  receiptUrl: z.string().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const ApiReceiptSummarySchema = z.object({
  id: z.string().guid(),
  receipt_number: z.string(),
  receiptNumber: z.string().optional(),
  invoice_id: z.string().guid(),
  invoiceId: z.string().guid().optional(),
  invoice_number: z.string().nullable().optional(),
  client_id: z.string().guid().optional(),
  payment_method: z.enum([
    "cash",
    "credit_card",
    "debit_card",
    "bank_transfer",
    "electronic_provider",
    "other",
  ]),
  paymentMethod: z.string().optional(),
  amount: z.number(),
  currency: z.literal("SAR").default("SAR"),
  tax: z.number(),
  zatca_status: ApiZatcaComplianceStatusSchema.optional(),
  zatcaStatus: ApiZatcaComplianceStatusSchema.optional(),
  zatca_compliance_status: z.string().optional(),
  receipt_url: z.string(),
  receiptUrl: z.string().optional(),
  receipt_url_expires_at: z.string().nullable().optional(),
  transaction_ref: z.string().nullable().optional(),
  received_at: z.string(),
  created_at: z.string(),
});

// --- 10. Reports (التقارير المالية والمخزنية والميدانية) --------------------------

export const ApiReportDateRangeSchema = z.object({
  start_date: z.string(),
  end_date: z.string(),
  timezone: z.literal("Asia/Riyadh").default("Asia/Riyadh"),
});

export const ApiFinancialReportSummarySchema = z.object({
  currency: z.literal("SAR").default("SAR"),
  total_revenue: z.number(),
  total_invoiced: z.number(),
  total_collected: z.number(),
  total_tax: z.number(),
  total_outstanding: z.number(),
  invoice_count: z.number().int(),
});

export const ApiInventoryValuationReportSchema = z.object({
  currency: z.literal("SAR").default("SAR"),
  total_valuation: z.number(),
  total_items_count: z.number().int(),
  total_batches_count: z.number().int(),
  low_stock_items_count: z.number().int(),
  expired_items_count: z.number().int(),
});

export const ApiFieldVisitsAggregatesReportSchema = z.object({
  total_visits: z.number().int(),
  completed_visits: z.number().int(),
  cancelled_visits: z.number().int(),
  scheduled_visits: z.number().int(),
  total_heads_covered: z.number().int(),
  average_heads_per_visit: z.number(),
});

export const ApiReportResponseSchema = z.object({
  date_range: ApiReportDateRangeSchema,
  dateRange: z
    .object({
      startDate: z.string(),
      endDate: z.string(),
      timezone: z.string(),
    })
    .optional(),
  financial_summary: ApiFinancialReportSummarySchema,
  financialSummary: z.record(z.string(), z.unknown()).optional(),
  inventory_valuation: ApiInventoryValuationReportSchema,
  inventoryValuation: z.record(z.string(), z.unknown()).optional(),
  field_visits_aggregates: ApiFieldVisitsAggregatesReportSchema,
  fieldVisitsAggregates: z.record(z.string(), z.unknown()).optional(),
  generated_at: z.string(),
  generatedAt: z.string().optional(),
});

// --- Type Exports -------------------------------------------------------------

export type ApiSpecies = z.infer<typeof ApiSpeciesSchema>;
export type ApiSex = z.infer<typeof ApiSexSchema>;
export type ApiBreederType = z.infer<typeof ApiBreederTypeSchema>;
export type ApiClient = z.infer<typeof ApiClientSchema>;
export type ClientCreate = z.infer<typeof ClientCreateSchema>;

export type ApiPatient = z.infer<typeof ApiPatientSchema>;
export type ApiSoapNote = z.infer<typeof ApiSoapNoteSchema>;
export type SoapNoteCreate = z.infer<typeof SoapNoteCreateSchema>;

export type ApiHolding = z.infer<typeof ApiHoldingSchema>;
export type HoldingCreate = z.infer<typeof HoldingCreateSchema>;

export type ApiHerdSpecies = z.infer<typeof ApiHerdSpeciesSchema>;
export type ApiHerdPurpose = z.infer<typeof ApiHerdPurposeSchema>;
export type ApiHerdStatus = z.infer<typeof ApiHerdStatusSchema>;
export type ApiHerd = z.infer<typeof ApiHerdSchema>;
export type HerdCreate = z.infer<typeof HerdCreateSchema>;
export type HerdUpdate = z.infer<typeof HerdUpdateSchema>;

export type ApiHerdCountMovementType = z.infer<typeof ApiHerdCountMovementTypeSchema>;
export type ApiHerdCountMovement = z.infer<typeof ApiHerdCountMovementSchema>;
export type HerdCountMovementCreate = z.infer<typeof HerdCountMovementCreateSchema>;

export type ApiAppointment = z.infer<typeof ApiAppointmentSchema>;
export type AppointmentCreate = z.infer<typeof AppointmentCreateSchema>;

export type ApiFieldVisitStageStatus = z.infer<typeof ApiFieldVisitStageStatusSchema>;
export type ApiFieldVisitClinicalStatus = z.infer<typeof ApiFieldVisitClinicalStatusSchema>;
export type ApiFieldVisitBillingStatus = z.infer<typeof ApiFieldVisitBillingStatusSchema>;
export type ApiFieldVisit = z.infer<typeof ApiFieldVisitSchema>;
export type FieldVisitCreate = z.infer<typeof FieldVisitCreateSchema>;

export type ApiCatalogItemType = z.infer<typeof ApiCatalogItemTypeSchema>;
export type ApiTaxCategory = z.infer<typeof ApiTaxCategorySchema>;
export type ApiCatalogItem = z.infer<typeof ApiCatalogItemSchema>;
export type CatalogItemCreate = z.infer<typeof CatalogItemCreateSchema>;

export type ApiBatch = z.infer<typeof ApiBatchSchema>;
export type ApiBranchInventoryAvailability = z.infer<typeof ApiBranchInventoryAvailabilitySchema>;

export type ApiZatcaComplianceStatus = z.infer<typeof ApiZatcaComplianceStatusSchema>;
export type ApiInvoiceSummary = z.infer<typeof ApiInvoiceSummarySchema>;
export type ApiReceiptSummary = z.infer<typeof ApiReceiptSummarySchema>;

export type ApiReportResponse = z.infer<typeof ApiReportResponseSchema>;
