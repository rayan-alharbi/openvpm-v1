import { z } from "zod";

/**
 * Common constants
 */
export const RIYADH_TIMEZONE = "Asia/Riyadh";
export const DEFAULT_CURRENCY = "SAR";

// ============================================================================
// 1. search_farms Tool Schema
// ============================================================================

export const searchFarmsParamsShape = {
  search: z
    .string()
    .optional()
    .describe("Free-text query to search holdings/farms by name, holding number, city, or region."),
  branchId: z
    .string()
    .min(1, "branchId cannot be empty")
    .optional()
    .describe("Optional branch location filter for clinic holdings."),
  locationId: z
    .string()
    .min(1, "locationId cannot be empty")
    .optional()
    .describe("Alias for branchId filter."),
  clientId: z
    .string()
    .min(1, "clientId cannot be empty")
    .optional()
    .describe("Filter holdings belonging to a specific client/owner ID."),
  page: z
    .number()
    .int()
    .min(1)
    .default(1)
    .optional()
    .describe("Page number for pagination (starts at 1, default 1)."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .optional()
    .describe("Number of items per page (1 to 100, default 20)."),
};

export const SearchFarmsInputSchema = z.object(searchFarmsParamsShape);
export type SearchFarmsInput = z.infer<typeof SearchFarmsInputSchema>;

export const FarmItemSchema = z.object({
  id: z.string().describe("Unique holding/farm UUID."),
  clientId: z.string().describe("Client ID owning this agricultural holding."),
  name: z.string().describe("Holding/farm name."),
  holdingNumber: z.string().nullable().describe("MEWA official holding number (رقم الحيازة)."),
  region: z.string().nullable().describe("Saudi administrative region (e.g. Riyadh, Qassim, Makkah)."),
  city: z.string().nullable().describe("City or municipality."),
  address: z.string().nullable().describe("Holding physical address or landmark."),
  latitude: z.number().nullable().describe("GPS Latitude coordinate."),
  longitude: z.number().nullable().describe("GPS Longitude coordinate."),
  contactName: z.string().nullable().describe("Holding farm manager or contact name."),
  contactPhone: z.string().nullable().describe("Contact phone number."),
  isPrimary: z.boolean().describe("Whether this is the client's primary holding."),
  notes: z
    .string()
    .nullable()
    .describe("Holding notes wrapped in untrusted data container ([UNTRUSTED_NOTE: ...])."),
  herdsCount: z.number().int().nonnegative().optional().describe("Count of livestock herds registered to this holding."),
  totalHeads: z.number().int().nonnegative().optional().describe("Total animal head count in this holding."),
  createdAt: z.string().describe("Holding creation timestamp (ISO 8601)."),
});
export type FarmItem = z.infer<typeof FarmItemSchema>;

export const SearchFarmsOutputSchema = z.object({
  data: z.array(FarmItemSchema).describe("List of matched holdings/farms."),
  pagination: z.object({
    page: z.number().int().positive(),
    limit: z.number().int().positive(),
    total: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
    hasMore: z.boolean(),
  }),
});
export type SearchFarmsOutput = z.infer<typeof SearchFarmsOutputSchema>;

// ============================================================================
// 2. get_herd_summary Tool Schema
// ============================================================================

export const getHerdSummaryParamsShape = {
  farmId: z
    .string()
    .min(1, "farmId cannot be empty")
    .optional()
    .describe("Agricultural holding ID to query herds for."),
  holdingId: z
    .string()
    .min(1, "holdingId cannot be empty")
    .optional()
    .describe("Alias for farmId (agricultural holding ID)."),
  clientId: z
    .string()
    .min(1, "clientId cannot be empty")
    .optional()
    .describe("Client / breeder ID to aggregate herd statistics for."),
  herdId: z
    .string()
    .min(1, "herdId cannot be empty")
    .optional()
    .describe("Optional specific herd ID to query detailed summary for."),
};

export const GetHerdSummaryInputSchema = z
  .object(getHerdSummaryParamsShape)
  .refine(
    (data) => !!(data.farmId || data.holdingId || data.clientId || data.herdId),
    {
      message: "At least one identifier (farmId, holdingId, clientId, or herdId) must be provided.",
    },
  );
export type GetHerdSummaryInput = z.infer<typeof GetHerdSummaryInputSchema>;

export const HerdSpeciesBreakdownSchema = z.object({
  species: z.string().describe("Livestock species: ovine, caprine, camelid, bovine, poultry, equine, other."),
  count: z.number().int().nonnegative().describe("Total individual animals of this species."),
  herdsCount: z.number().int().nonnegative().describe("Number of herds with this species."),
});

export const HerdProductionBreakdownSchema = z.object({
  productionType: z.string().describe("Production purpose: dairy, meat, breeding, wool, racing, beauty, mixed, other."),
  count: z.number().int().nonnegative().describe("Total animal count for this production purpose."),
  herdsCount: z.number().int().nonnegative().describe("Number of herds for this purpose."),
});

export const HerdStatusBreakdownSchema = z.object({
  status: z.string().describe("Herd status: active, quarantined, archived."),
  count: z.number().int().nonnegative().describe("Total animal count in this status."),
  herdsCount: z.number().int().nonnegative().describe("Number of herds in this status."),
});

export const HerdHealthAlertSchema = z.object({
  id: z.string().optional(),
  herdId: z.string().optional(),
  herdName: z.string().optional(),
  type: z.enum([
    "quarantine",
    "mortality_spike",
    "vaccination_due",
    "disease_outbreak",
    "health_warning",
    "head_count_discrepancy",
  ]),
  severity: z.enum(["info", "warning", "critical"]),
  message: z.string().describe("Health alert description."),
  date: z.string().describe("Timestamp or date of alert."),
});
export type HerdHealthAlert = z.infer<typeof HerdHealthAlertSchema>;

export const HerdDetailSchema = z.object({
  id: z.string().describe("Herd UUID."),
  name: z.string().describe("Herd name."),
  holdingId: z.string().nullable().describe("Holding / farm ID."),
  clientId: z.string().describe("Breeder / client ID."),
  species: z.string().describe("Livestock species."),
  purpose: z.string().describe("Production purpose (dairy, meat, breeding, etc.)."),
  ageGroup: z.string().nullable().optional().describe("Age group."),
  currentCount: z.number().int().nonnegative().describe("Current active head count."),
  status: z.string().describe("Herd status (active, quarantined, archived)."),
  notes: z
    .string()
    .nullable()
    .describe("Breeder notes wrapped in untrusted data container ([UNTRUSTED_BREEDER_NOTE: ...])."),
  healthAlerts: z.array(HerdHealthAlertSchema).optional().describe("Active health alerts for this herd."),
});
export type HerdDetail = z.infer<typeof HerdDetailSchema>;

export const GetHerdSummaryOutputSchema = z.object({
  target: z.object({
    farmId: z.string().nullable().optional(),
    clientId: z.string().nullable().optional(),
    herdId: z.string().nullable().optional(),
  }),
  summary: z.object({
    totalHerds: z.number().int().nonnegative().describe("Total number of herds matching criteria."),
    totalHeadCount: z.number().int().nonnegative().describe("Total head count across all herds."),
    speciesBreakdown: z.array(HerdSpeciesBreakdownSchema).describe("Breakdown by animal species."),
    productionTypeBreakdown: z.array(HerdProductionBreakdownSchema).describe("Breakdown by production/purpose type."),
    statusBreakdown: z.array(HerdStatusBreakdownSchema).describe("Breakdown by herd status."),
  }),
  herds: z.array(HerdDetailSchema).describe("Detailed herd list with sanitized breeder notes."),
  activeAlerts: z.array(HerdHealthAlertSchema).describe("Active veterinary and health alerts."),
  activeAlertsCount: z.number().int().nonnegative().describe("Total count of active health alerts."),
  currency: z.literal(DEFAULT_CURRENCY).describe("Official currency (SAR)."),
});
export type GetHerdSummaryOutput = z.infer<typeof GetHerdSummaryOutputSchema>;

// ============================================================================
// 3. list_today_appointments Tool Schema
// ============================================================================

export const listTodayAppointmentsParamsShape = {
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be formatted as YYYY-MM-DD")
    .optional()
    .describe("Target date in YYYY-MM-DD format (defaults to current day in Asia/Riyadh timezone)."),
  timezone: z
    .string()
    .default(RIYADH_TIMEZONE)
    .optional()
    .describe("Timezone for calculating today's bounds (default: 'Asia/Riyadh')."),
  branchId: z
    .string()
    .min(1, "branchId cannot be empty")
    .optional()
    .describe("Filter appointments by clinic branch / location ID."),
  locationId: z
    .string()
    .min(1, "locationId cannot be empty")
    .optional()
    .describe("Alias for branchId filter."),
  status: z
    .enum([
      "scheduled",
      "confirmed",
      "checked_in",
      "in_exam",
      "checked_out",
      "no_show",
      "cancelled",
    ])
    .optional()
    .describe("Filter by appointment status."),
  page: z
    .number()
    .int()
    .min(1)
    .default(1)
    .optional()
    .describe("Pagination page number (default 1)."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .optional()
    .describe("Pagination limit (1 to 100, default 50)."),
};

export const ListTodayAppointmentsInputSchema = z.object(listTodayAppointmentsParamsShape);
export type ListTodayAppointmentsInput = z.infer<typeof ListTodayAppointmentsInputSchema>;

export const MinimizedAppointmentItemSchema = z.object({
  id: z.string().describe("Appointment UUID."),
  startTime: z.string().describe("Start time (ISO 8601 in Asia/Riyadh)."),
  endTime: z.string().describe("End time (ISO 8601 in Asia/Riyadh)."),
  status: z.string().describe("Appointment status (scheduled, confirmed, checked_in, in_exam, etc.)."),
  appointmentType: z.string().nullable().describe("Type/procedure name (e.g. 'Herd Vaccination', 'General Exam')."),
  branchId: z.string().nullable().describe("Clinic branch location ID."),
  locationName: z.string().nullable().describe("Branch location name."),
  roomId: z.string().nullable().describe("Examination room ID if assigned."),
  doctorId: z.string().nullable().describe("Doctor / veterinarian ID."),
  doctorName: z.string().nullable().describe("Attending veterinarian name."),
  patientId: z.string().nullable().describe("Patient / animal ID if individual patient."),
  patientName: z.string().nullable().describe("Animal name or tag identifier."),
  patientSpecies: z.string().nullable().describe("Species of animal."),
  // Field minimization: no national IDs, addresses, or unmasked client PII
  clientMaskedName: z.string().nullable().describe("Masked client initials/name to minimize PII exposure (e.g. 'S*** A***')."),
  notes: z
    .string()
    .nullable()
    .describe("Appointment notes sanitized and wrapped in [UNTRUSTED_NOTE: ...]."),
});
export type MinimizedAppointmentItem = z.infer<typeof MinimizedAppointmentItemSchema>;

export const ListTodayAppointmentsOutputSchema = z.object({
  appointments: z.array(MinimizedAppointmentItemSchema).describe("Minimized appointments for today."),
  metadata: z.object({
    timezone: z.literal(RIYADH_TIMEZONE),
    queryDate: z.string().describe("Date queried (YYYY-MM-DD in Asia/Riyadh)."),
    totalCount: z.number().int().nonnegative().describe("Total appointments found for today matching filter."),
    branchFilter: z.string().nullable().describe("Branch filter applied, if any."),
    fieldMinimizationApplied: z.literal(true).describe("Indicates sensitive PII has been redacted/minimized."),
  }),
});
export type ListTodayAppointmentsOutput = z.infer<typeof ListTodayAppointmentsOutputSchema>;

// ============================================================================
// 4. list_stock_alerts Tool Schema
// ============================================================================

export const listStockAlertsParamsShape = {
  branchId: z
    .string()
    .min(1, "branchId cannot be empty")
    .optional()
    .describe("Filter stock alerts by clinic branch / warehouse location ID."),
  warehouseId: z
    .string()
    .min(1, "warehouseId cannot be empty")
    .optional()
    .describe("Alias for branchId / inventory location filter."),
  locationId: z
    .string()
    .min(1, "locationId cannot be empty")
    .optional()
    .describe("Alias for branchId / inventory location filter."),
  alertType: z
    .enum(["all", "low_stock", "expiring_batches"])
    .default("all")
    .optional()
    .describe("Type of stock alerts to return: 'low_stock', 'expiring_batches', or 'all' (default)."),
  expiringWithinDays: z
    .number()
    .int()
    .min(1)
    .max(365)
    .default(90)
    .optional()
    .describe("FEFO threshold: return batches expiring within this number of days (default 90)."),
  page: z
    .number()
    .int()
    .min(1)
    .default(1)
    .optional()
    .describe("Pagination page number (default 1)."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .optional()
    .describe("Pagination limit (default 50)."),
};

export const ListStockAlertsInputSchema = z.object(listStockAlertsParamsShape);
export type ListStockAlertsInput = z.infer<typeof ListStockAlertsInputSchema>;

export const LowStockItemSchema = z.object({
  productId: z.string().describe("Catalog product UUID."),
  sku: z.string().nullable().describe("Product SKU / item code."),
  name: z.string().describe("Product name (English/Primary)."),
  nameAr: z.string().nullable().describe("Product Arabic name."),
  currentStock: z.number().describe("Current aggregated available stock quantity."),
  reorderPoint: z.number().describe("Configured minimum stock reorder point threshold."),
  unit: z.string().describe("Unit of measurement (e.g. 'vial', 'box', 'tablet', 'dose')."),
  deficit: z.number().describe("Deficit quantity below reorder threshold (reorderPoint - currentStock)."),
  unitCostSar: z.number().nullable().describe("Unit cost price in SAR."),
  branchId: z.string().nullable().optional().describe("Branch/location ID."),
  branchName: z.string().nullable().optional().describe("Branch/warehouse name."),
});
export type LowStockItem = z.infer<typeof LowStockItemSchema>;

export const FefoBatchItemSchema = z.object({
  batchId: z.string().describe("Inventory batch UUID."),
  batchNumber: z.string().describe("Manufacturer or internal lot/batch number."),
  productId: z.string().describe("Product UUID."),
  productName: z.string().describe("Product commercial name."),
  locationId: z.string().nullable().describe("Inventory warehouse or clinic location ID."),
  locationName: z.string().nullable().describe("Location name."),
  expirationDate: z.string().describe("Expiration date in YYYY-MM-DD format."),
  daysUntilExpiration: z.number().int().describe("Days remaining until expiration (negative if already expired)."),
  quantity: z.number().describe("Remaining stock quantity in this specific batch."),
  unit: z.string().describe("Unit of measurement."),
  unitCostSar: z.number().nullable().describe("Unit cost in SAR."),
  totalValueSar: z.number().nullable().describe("Total financial value of batch in SAR (quantity * cost)."),
  status: z.enum(["active", "quarantined", "depleted", "expired"]).describe("Batch operational status."),
});
export type FefoBatchItem = z.infer<typeof FefoBatchItemSchema>;

export const ListStockAlertsOutputSchema = z.object({
  currency: z.literal(DEFAULT_CURRENCY).describe("Currency for all cost and value fields (SAR)."),
  branchId: z.string().nullable().describe("Branch or warehouse filter applied."),
  summary: z.object({
    totalLowStockItems: z.number().int().nonnegative().describe("Count of distinct products below reorder point."),
    totalExpiringBatches: z.number().int().nonnegative().describe("Count of batches expiring within threshold."),
    expiringWithinDays: z.number().int().describe("Expiration threshold applied in days."),
    currency: z.literal(DEFAULT_CURRENCY),
  }),
  lowStockAlerts: z.array(LowStockItemSchema).describe("List of products requiring reorder."),
  fefoExpiringBatches: z.array(FefoBatchItemSchema).describe("Batches sorted by FEFO (First Expired, First Out)."),
});
export type ListStockAlertsOutput = z.infer<typeof ListStockAlertsOutputSchema>;

// ============================================================================
// 5. get_invoice_status Tool Schema
// ============================================================================

export const getInvoiceStatusParamsShape = {
  invoiceId: z
    .string()
    .min(1, "invoiceId cannot be empty")
    .optional()
    .describe("Specific invoice UUID to query."),
  invoiceNumber: z
    .string()
    .min(1, "invoiceNumber cannot be empty")
    .optional()
    .describe("Invoice number (e.g. 'INV-2026-0012') to query."),
  clientId: z
    .string()
    .min(1, "clientId cannot be empty")
    .optional()
    .describe("Client ID to query latest invoice balance for."),
};

export const GetInvoiceStatusInputSchema = z
  .object(getInvoiceStatusParamsShape)
  .refine(
    (data) => !!(data.invoiceId || data.invoiceNumber || data.clientId),
    {
      message: "At least one parameter (invoiceId, invoiceNumber, or clientId) must be provided.",
    },
  );
export type GetInvoiceStatusInput = z.infer<typeof GetInvoiceStatusInputSchema>;

export const ZatcaComplianceDetailsSchema = z.object({
  complianceStatus: z
    .enum([
      "pending_clearance",
      "cleared",
      "reported",
      "rejected",
      "warning",
      "not_applicable",
    ])
    .describe("ZATCA electronic invoicing compliance state."),
  documentType: z
    .enum(["standard", "simplified", "credit_note", "debit_note"])
    .nullable()
    .describe("ZATCA document classification (Tax Invoice vs Simplified Tax Invoice)."),
  icv: z.number().int().nullable().describe("Invoice Counter Value (monotonic ICV sequence number)."),
  hasQrCode: z.boolean().describe("Whether cryptographic ZATCA Phase 2 QR payload is generated."),
  clearedAt: z.string().nullable().describe("ZATCA clearance timestamp (for Standard B2B invoices)."),
  reportingDeadline: z.string().nullable().describe("24-hour ZATCA reporting deadline for Simplified invoices."),
  reportedAt: z.string().nullable().describe("ZATCA reporting timestamp."),
  errors: z.array(z.string()).optional().describe("ZATCA validation warnings or errors if rejected."),
});

export const GetInvoiceStatusOutputSchema = z.object({
  invoiceId: z.string().describe("Invoice UUID."),
  invoiceNumber: z.string().describe("Invoice reference number."),
  currency: z.literal(DEFAULT_CURRENCY).describe("Invoice currency (SAR)."),
  issueDate: z.string().nullable().describe("Invoice issue date/time (ISO 8601)."),
  dueDate: z.string().nullable().describe("Payment due date (YYYY-MM-DD)."),
  subtotalSar: z.number().describe("Subtotal before VAT in SAR."),
  taxSar: z.number().describe("VAT amount (standard 15% in Saudi Arabia) in SAR."),
  totalSar: z.number().describe("Total invoice amount including tax in SAR."),
  paidAmountSar: z.number().describe("Total verified payments credited against invoice in SAR."),
  balanceDueSar: z.number().describe("Remaining outstanding unpaid balance in SAR (total - paid)."),
  paymentStatus: z
    .enum([
      "draft",
      "issued",
      "partially_paid",
      "paid",
      "overdue",
      "void",
      "credited",
      "sent",
    ])
    .describe("Overall invoice payment lifecycle status."),
  zatca: ZatcaComplianceDetailsSchema.describe("ZATCA e-invoicing compliance and clearance state."),
  isReadOnly: z.literal(true).describe("Enforces that this is a read-only tool; invoice generation via MCP is forbidden."),
  notes: z
    .string()
    .nullable()
    .describe("Invoice remarks sanitized and wrapped in [UNTRUSTED_NOTE: ...]."),
});
export type GetInvoiceStatusOutput = z.infer<typeof GetInvoiceStatusOutputSchema>;
