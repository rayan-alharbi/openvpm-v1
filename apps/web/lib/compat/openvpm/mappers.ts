import type {
  clients,
  breederProfiles,
  patients,
  appointments,
  soapNotes,
  holdings,
  herds,
  herdHeadCountLedger,
  fieldVisits,
  catalogItems,
  invoices,
  saudiPaymentLedger,
  zatcaInvoices,
  Holding,
  Herd,
} from "@openpims/db";
import type {
  ApiClient,
  ClientCreate,
  ApiPatient,
  ApiAppointment,
  AppointmentCreate,
  ApiSoapNote,
  ApiHolding,
  HoldingCreate,
  ApiHerd,
  HerdCreate,
  HerdUpdate,
  ApiHerdCountMovement,
  HerdCountMovementCreate,
  ApiHerdCountMovementType,
  ApiFieldVisit,
  FieldVisitCreate,
  ApiCatalogItem,
  CatalogItemCreate,
  ApiCatalogItemType,
  ApiTaxCategory,
  ApiBatch,
  ApiBranchInventoryAvailability,
  ApiInvoiceSummary,
  ApiReceiptSummary,
  ApiZatcaComplianceStatus,
  ApiReportResponse,
} from "./schema";

type ClientRow = typeof clients.$inferSelect;
type BreederProfileRow = typeof breederProfiles.$inferSelect;
type PatientRow = typeof patients.$inferSelect;
type AppointmentRow = typeof appointments.$inferSelect;
type SoapNoteRow = typeof soapNotes.$inferSelect;
type HoldingRow = typeof holdings.$inferSelect;
type HerdRow = typeof herds.$inferSelect;
type HerdHeadCountLedgerRow = typeof herdHeadCountLedger.$inferSelect;
type FieldVisitRow = typeof fieldVisits.$inferSelect;
type CatalogItemRow = typeof catalogItems.$inferSelect;
type InvoiceRow = typeof invoices.$inferSelect;
type PaymentLedgerRow = typeof saudiPaymentLedger.$inferSelect;
type ZatcaInvoiceRow = typeof zatcaInvoices.$inferSelect;

/**
 * Pure translation between internal Drizzle rows and the public v1 API shapes.
 * No I/O, no db — trivially unit-testable. This is the only place that knows
 * about the enum/field crosswalk between internal and external vocabularies.
 * Ensures NO internal columns (like unhashed tokens or internal flags) leak out.
 */

// --- Enum crosswalks ---------------------------------------------------------

const SPECIES_TO_API: Record<PatientRow["species"], ApiPatient["species"]> = {
  canine: "dog",
  feline: "cat",
  avian: "bird",
  rabbit: "rabbit",
  reptile: "reptile",
  equine: "horse",
  bovine: "other",
  ovine: "other",
  caprine: "other",
  porcine: "other",
  poultry: "bird",
  camelid: "other",
  other: "other",
};

/** Internal sex enum collapses sex + neuter status; the API splits them. */
function sexToApi(sex: PatientRow["sex"]): {
  sex: ApiPatient["sex"];
  neutered: boolean | null;
} {
  switch (sex) {
    case "male":
      return { sex: "male", neutered: false };
    case "female":
      return { sex: "female", neutered: false };
    case "male_neutered":
      return { sex: "male", neutered: true };
    case "female_spayed":
      return { sex: "female", neutered: true };
    default:
      return { sex: "unknown", neutered: null };
  }
}

const HERD_MOVEMENT_TO_API: Record<string, ApiHerdCountMovementType> = {
  opening: "opening",
  addition: "purchase",
  birth: "birth",
  mortality: "death",
  sale: "sale",
  transfer_out: "transfer",
  transfer_in: "transfer",
  adjustment: "correction",
};

const API_TO_HERD_MOVEMENT: Record<
  ApiHerdCountMovementType,
  "opening" | "addition" | "birth" | "mortality" | "sale" | "transfer_out" | "transfer_in" | "adjustment"
> = {
  opening: "opening",
  birth: "birth",
  death: "mortality",
  slaughter: "mortality",
  sale: "sale",
  purchase: "addition",
  transfer: "transfer_out",
  correction: "adjustment",
};

function iso(d: Date): string {
  return d.toISOString();
}

// --- Outbound (internal row -> API shape) ------------------------------------

export type ClientRowInput = Pick<
  ClientRow,
  "id" | "firstName" | "lastName" | "createdAt" | "updatedAt"
> &
  Partial<Omit<ClientRow, "id" | "firstName" | "lastName" | "createdAt" | "updatedAt">>;

/**
 * Maps internal client row and optional breeder profile to public ApiClient.
 * Decouples internal database columns: accessToken, importFingerprint, deletedAt,
 * portalAccessTokenExpiresAt, portalAccessTokenUsedAt, and practiceId are never leaked.
 */
export function toApiClient(
  row: ClientRowInput,
  profileOrIndex?: BreederProfileRow | null | number,
  _array?: unknown[],
): ApiClient {
  const profile =
    profileOrIndex && typeof profileOrIndex === "object"
      ? profileOrIndex
      : null;
  return {
    id: row.id,
    first_name: row.firstName,
    last_name: row.lastName,
    email: row.email ?? null,
    phone: row.phone ?? null,
    address: row.address ?? null,
    city: row.city ?? null,
    state: row.state ?? null,
    zip: row.zip ?? null,
    preferred_contact_method: row.preferredContactMethod ?? null,
    national_id: profile?.nationalId ?? null,
    commercial_registration: profile?.commercialRegistration ?? null,
    breeder_type: profile?.breederType ?? null,
    agricultural_registry_number: profile?.agriculturalRegistryNumber ?? null,
    notes: row.notes ?? null,
    created_at: iso(row.createdAt),
    updated_at: iso(row.updatedAt),
  };
}

export function toApiPatient(row: PatientRow): ApiPatient {
  const { sex, neutered } = sexToApi(row.sex);
  return {
    id: row.id,
    client_id: row.clientId,
    name: row.name,
    species: SPECIES_TO_API[row.species],
    breed: row.breed,
    sex,
    neutered,
    date_of_birth: row.dob,
    color: row.color,
    microchip_number: row.microchipNumber,
    status: row.status,
    created_at: iso(row.createdAt),
    updated_at: iso(row.updatedAt),
  };
}

export function toApiAppointment(row: AppointmentRow): ApiAppointment {
  return {
    id: row.id,
    start_time: iso(row.startTime),
    end_time: iso(row.endTime),
    status: row.status,
    client_id: row.clientId,
    patient_id: row.patientId,
    doctor_id: row.doctorId,
    type_id: row.typeId,
    room_id: row.roomId,
    location_id: row.locationId,
    notes: row.notes,
    created_at: iso(row.createdAt),
    updated_at: iso(row.updatedAt),
  };
}

export function toApiSoapNote(row: SoapNoteRow, source: string): ApiSoapNote {
  return {
    id: row.id,
    patient_id: row.patientId,
    appointment_id: row.appointmentId,
    author_id: row.authorId,
    subjective: row.subjective,
    objective: row.objective,
    assessment: row.assessment,
    plan: row.plan,
    source,
    created_at: iso(row.createdAt),
    updated_at: iso(row.updatedAt),
  };
}

export function toApiHolding(row: Holding | HoldingRow): ApiHolding {
  return {
    id: row.id,
    client_id: row.clientId,
    name: row.name,
    holding_number: row.holdingNumber,
    region: row.region,
    city: row.city,
    address: row.address,
    latitude: row.latitude ? Number(row.latitude) : null,
    longitude: row.longitude ? Number(row.longitude) : null,
    contact_name: row.contactName,
    contact_phone: row.contactPhone,
    is_primary: row.isPrimary,
    notes: row.notes,
    created_at: iso(row.createdAt),
    updated_at: iso(row.updatedAt),
  };
}

export function toApiHerd(row: Herd | HerdRow): ApiHerd {
  return {
    id: row.id,
    holding_id: row.holdingId,
    client_id: row.clientId,
    name: row.name,
    species: row.species,
    purpose: row.purpose,
    age_group: row.ageGroup,
    current_count: row.currentCount,
    status: row.status,
    archived_at: row.archivedAt ? iso(row.archivedAt) : null,
    notes: row.notes,
    created_at: iso(row.createdAt),
    updated_at: iso(row.updatedAt),
  };
}

export function toApiHerdCountMovement(
  row: HerdHeadCountLedgerRow,
): ApiHerdCountMovement {
  let movementType: ApiHerdCountMovementType =
    HERD_MOVEMENT_TO_API[row.movementType] ?? "correction";
  if (
    row.movementType === "mortality" &&
    row.reason?.toLowerCase().includes("slaughter")
  ) {
    movementType = "slaughter";
  }
  return {
    id: row.id,
    herd_id: row.herdId,
    movement_type: movementType,
    movementType,
    delta: row.delta,
    head_count_after: row.headCountAfter,
    headCountAfter: row.headCountAfter,
    reason: row.reason,
    date: iso(row.createdAt),
    notes: row.notes,
    created_at: iso(row.createdAt),
  };
}

export function toApiFieldVisit(row: FieldVisitRow): ApiFieldVisit {
  return {
    id: row.id,
    client_id: row.clientId,
    holding_id: row.holdingId,
    herd_id: row.herdId,
    patient_id: row.patientId,
    doctor_id: row.doctorId,
    appointment_id: row.appointmentId,
    location_id: row.locationId,
    location_name: row.locationName,
    scheduled_start_time: row.scheduledStartTime
      ? iso(row.scheduledStartTime)
      : iso(row.createdAt),
    scheduled_end_time: row.scheduledEndTime
      ? iso(row.scheduledEndTime)
      : iso(row.createdAt),
    actual_start_time: row.actualStartTime ? iso(row.actualStartTime) : null,
    actual_end_time: row.actualEndTime ? iso(row.actualEndTime) : null,
    stage_status: row.stageStatus,
    clinical_status: row.clinicalStatus,
    billing_status: row.billingStatus,
    invoice_id: row.invoiceId,
    head_count_covered: row.headCountCovered,
    herd_snapshot_count: row.herdSnapshotCount,
    notes: row.notes,
    findings: row.findings as Record<string, unknown> | string | null,
    individual_animal_ids: row.individualAnimalIds,
    created_at: iso(row.createdAt),
    updated_at: iso(row.updatedAt),
  };
}

export function toApiCatalogItem(row: CatalogItemRow): ApiCatalogItem {
  const salePrice = Number(row.salePrice);
  const costPrice = row.costPrice != null ? Number(row.costPrice) : null;
  const taxRate = row.taxCategory === "standard_15" ? 0.15 : 0;
  return {
    id: row.id,
    item_type: row.itemType as ApiCatalogItemType,
    itemType: row.itemType as ApiCatalogItemType,
    name: row.name,
    name_ar: row.nameAr,
    nameAr: row.nameAr,
    description: row.description,
    description_ar: row.descriptionAr,
    sku: row.sku,
    barcode: row.barcode,
    category: row.category,
    sale_price: salePrice,
    salePrice: salePrice,
    cost_price: costPrice,
    currency: "SAR",
    taxable: row.taxable,
    tax_category: row.taxCategory as ApiTaxCategory,
    taxCategory: row.taxCategory as ApiTaxCategory,
    tax_rate: taxRate,
    is_tax_inclusive: row.isTaxInclusive,
    status: row.status,
    inventory_tracked: row.inventoryTracked,
    stock_quantity: Number(row.stockQuantity),
    reorder_point: row.reorderPoint,
    sale_unit: row.saleUnit,
    location_id: row.locationId,
    created_at: iso(row.createdAt),
    updated_at: iso(row.updatedAt),
  };
}

export interface BranchInventoryInput {
  branchId: string;
  locationName: string;
  productId: string;
  sku: string | null;
  name: string;
  nameAr: string;
  availableQuantity: number;
  reorderPoint: number | null;
  batches: Array<{
    id?: string;
    batchNumber: string;
    expirationDate: Date | string;
    quantity: number;
    status?: string;
    costPrice?: number | string | null;
  }>;
}

export function toApiBranchInventoryAvailability(
  input: BranchInventoryInput,
): ApiBranchInventoryAvailability {
  const batches: ApiBatch[] = input.batches.map((b) => ({
    id: b.id,
    batch_id: b.id,
    batchId: b.id,
    batch_number: b.batchNumber,
    batchNumber: b.batchNumber,
    expiration_date:
      typeof b.expirationDate === "string"
        ? b.expirationDate
        : b.expirationDate.toISOString().slice(0, 10),
    expirationDate:
      typeof b.expirationDate === "string"
        ? b.expirationDate
        : b.expirationDate.toISOString().slice(0, 10),
    quantity: Number(b.quantity),
    stock_quantity: Number(b.quantity),
    status: b.status ?? "active",
    cost_price: b.costPrice != null ? Number(b.costPrice) : null,
  }));

  return {
    branch_id: input.branchId,
    branchId: input.branchId,
    location_id: input.branchId,
    locationId: input.branchId,
    location_name: input.locationName,
    locationName: input.locationName,
    product_id: input.productId,
    productId: input.productId,
    sku: input.sku,
    name: input.name,
    name_ar: input.nameAr,
    nameAr: input.nameAr,
    available_quantity: input.availableQuantity,
    availableQuantity: input.availableQuantity,
    reorder_point: input.reorderPoint,
    reorderPoint: input.reorderPoint,
    batches,
  };
}

export function toApiInvoiceSummary(
  row: InvoiceRow,
  zatcaRow?: ZatcaInvoiceRow | null,
  receiptUrl?: string | null,
  clientName?: string | null,
): ApiInvoiceSummary {
  const subtotal = Number(row.subtotal);
  const tax = Number(row.tax);
  const total = Number(row.total);
  const paidAmount = Number(row.paidAmount);
  const remainingBalance = Math.max(0, total - paidAmount);
  const zatcaStatus = (zatcaRow?.zatcaStatus ?? "not_applicable") as ApiZatcaComplianceStatus;

  return {
    id: row.id,
    invoice_number: row.invoiceNumber ?? row.id.slice(0, 8),
    invoiceNumber: row.invoiceNumber ?? row.id.slice(0, 8),
    client_id: row.clientId,
    clientId: row.clientId,
    client_name: clientName ?? null,
    status: row.status,
    issue_date: row.issueDate ? iso(row.issueDate) : iso(row.createdAt),
    due_date: row.dueDate ? String(row.dueDate) : null,
    currency: "SAR",
    subtotal,
    tax,
    tax_rate: row.taxCategory === "standard_15" ? 0.15 : 0,
    total,
    paid_amount: paidAmount,
    paidAmount,
    remaining_balance: remainingBalance,
    remainingBalance,
    zatca_status: zatcaStatus,
    zatcaStatus,
    zatca_compliance_status: zatcaStatus,
    receipt_url: receiptUrl ?? null,
    receiptUrl: receiptUrl ?? null,
    created_at: iso(row.createdAt),
    updated_at: iso(row.updatedAt),
  };
}

export function toApiReceiptSummary(
  paymentRow: PaymentLedgerRow,
  invoiceRow?: InvoiceRow | null,
  zatcaRow?: ZatcaInvoiceRow | null,
  receiptUrl: string = `/api/v1/receipts/${paymentRow.id}`,
): ApiReceiptSummary {
  const amount = Number(paymentRow.amount);
  const invoiceTotal = invoiceRow ? Number(invoiceRow.total) : amount;
  const invoiceTax = invoiceRow ? Number(invoiceRow.tax) : (amount * 0.15) / 1.15;
  const tax = invoiceTotal > 0 ? Number(((amount / invoiceTotal) * invoiceTax).toFixed(2)) : 0;
  const zatcaStatus = (zatcaRow?.zatcaStatus ?? "not_applicable") as ApiZatcaComplianceStatus;

  return {
    id: paymentRow.id,
    receipt_number: paymentRow.transactionRef ?? `REC-${paymentRow.id.slice(0, 8)}`,
    receiptNumber: paymentRow.transactionRef ?? `REC-${paymentRow.id.slice(0, 8)}`,
    invoice_id: paymentRow.invoiceId,
    invoiceId: paymentRow.invoiceId,
    invoice_number: invoiceRow?.invoiceNumber ?? null,
    client_id: invoiceRow?.clientId,
    payment_method: paymentRow.method,
    paymentMethod: paymentRow.method,
    amount,
    currency: "SAR",
    tax,
    zatca_status: zatcaStatus,
    zatcaStatus,
    zatca_compliance_status: zatcaStatus,
    receipt_url: receiptUrl,
    receiptUrl,
    transaction_ref: paymentRow.transactionRef,
    received_at: iso(paymentRow.receivedAt),
    created_at: iso(paymentRow.createdAt),
  };
}

export interface ReportInput {
  startDate: string;
  endDate: string;
  financial: {
    totalRevenue: number;
    totalInvoiced: number;
    totalCollected: number;
    totalTax: number;
    totalOutstanding: number;
    invoiceCount: number;
  };
  inventory: {
    totalValuation: number;
    totalItemsCount: number;
    totalBatchesCount: number;
    lowStockItemsCount: number;
    expiredItemsCount: number;
  };
  fieldVisits: {
    totalVisits: number;
    completedVisits: number;
    cancelledVisits: number;
    scheduledVisits: number;
    totalHeadsCovered: number;
    averageHeadsPerVisit: number;
  };
  generatedAt?: Date | string;
}

export function toApiReportResponse(input: ReportInput): ApiReportResponse {
  const generatedAt = input.generatedAt
    ? typeof input.generatedAt === "string"
      ? input.generatedAt
      : iso(input.generatedAt)
    : new Date().toISOString();

  return {
    date_range: {
      start_date: input.startDate,
      end_date: input.endDate,
      timezone: "Asia/Riyadh",
    },
    dateRange: {
      startDate: input.startDate,
      endDate: input.endDate,
      timezone: "Asia/Riyadh",
    },
    financial_summary: {
      currency: "SAR",
      total_revenue: input.financial.totalRevenue,
      total_invoiced: input.financial.totalInvoiced,
      total_collected: input.financial.totalCollected,
      total_tax: input.financial.totalTax,
      total_outstanding: input.financial.totalOutstanding,
      invoice_count: input.financial.invoiceCount,
    },
    financialSummary: {
      currency: "SAR",
      totalRevenue: input.financial.totalRevenue,
      totalInvoiced: input.financial.totalInvoiced,
      totalCollected: input.financial.totalCollected,
      totalTax: input.financial.totalTax,
      totalOutstanding: input.financial.totalOutstanding,
      invoiceCount: input.financial.invoiceCount,
    },
    inventory_valuation: {
      currency: "SAR",
      total_valuation: input.inventory.totalValuation,
      total_items_count: input.inventory.totalItemsCount,
      total_batches_count: input.inventory.totalBatchesCount,
      low_stock_items_count: input.inventory.lowStockItemsCount,
      expired_items_count: input.inventory.expiredItemsCount,
    },
    inventoryValuation: {
      currency: "SAR",
      totalValuation: input.inventory.totalValuation,
      totalItemsCount: input.inventory.totalItemsCount,
      totalBatchesCount: input.inventory.totalBatchesCount,
      lowStockItemsCount: input.inventory.lowStockItemsCount,
      expiredItemsCount: input.inventory.expiredItemsCount,
    },
    field_visits_aggregates: {
      total_visits: input.fieldVisits.totalVisits,
      completed_visits: input.fieldVisits.completedVisits,
      cancelled_visits: input.fieldVisits.cancelledVisits,
      scheduled_visits: input.fieldVisits.scheduledVisits,
      total_heads_covered: input.fieldVisits.totalHeadsCovered,
      average_heads_per_visit: input.fieldVisits.averageHeadsPerVisit,
    },
    fieldVisitsAggregates: {
      totalVisits: input.fieldVisits.totalVisits,
      completedVisits: input.fieldVisits.completedVisits,
      cancelledVisits: input.fieldVisits.cancelledVisits,
      scheduledVisits: input.fieldVisits.scheduledVisits,
      totalHeadsCovered: input.fieldVisits.totalHeadsCovered,
      averageHeadsPerVisit: input.fieldVisits.averageHeadsPerVisit,
    },
    generated_at: generatedAt,
    generatedAt,
  };
}

// --- Inbound (API body -> internal insert) -----------------------------------

export function fromApiClientCreate(body: ClientCreate): {
  client: Omit<typeof clients.$inferInsert, "practiceId">;
  profile?: Omit<typeof breederProfiles.$inferInsert, "practiceId" | "clientId">;
} {
  return {
    client: {
      firstName: body.first_name,
      lastName: body.last_name,
      email: body.email ?? null,
      phone: body.phone ?? null,
      address: body.address ?? null,
      city: body.city ?? null,
      state: body.state ?? null,
      zip: body.zip ?? null,
      preferredContactMethod: body.preferred_contact_method ?? "phone",
      notes: body.notes ?? null,
    },
    profile:
      body.national_id ||
      body.commercial_registration ||
      body.breeder_type ||
      body.agricultural_registry_number
        ? {
            breederType: body.breeder_type ?? "individual",
            nationalId: body.national_id ?? null,
            commercialRegistration: body.commercial_registration ?? null,
            agriculturalRegistryNumber: body.agricultural_registry_number ?? null,
            notes: null,
          }
        : undefined,
  };
}

/**
 * Translate a validated create-appointment body into internal insert values.
 * `practiceId` is added by the handler from the authenticated key, never the body.
 */
export function fromApiAppointmentCreate(
  body: AppointmentCreate,
): Omit<typeof appointments.$inferInsert, "practiceId"> {
  return {
    startTime: new Date(body.start_time),
    endTime: new Date(body.end_time),
    clientId: body.client_id ?? null,
    patientId: body.patient_id ?? null,
    doctorId: body.doctor_id ?? null,
    typeId: body.type_id ?? null,
    roomId: body.room_id ?? null,
    locationId: body.location_id ?? null,
    notes: body.notes ?? null,
  };
}

export function fromApiHoldingCreate(
  body: HoldingCreate,
): Omit<typeof holdings.$inferInsert, "practiceId"> {
  return {
    clientId: body.client_id,
    name: body.name,
    holdingNumber: body.holding_number ?? null,
    region: body.region ?? null,
    city: body.city ?? null,
    address: body.address ?? null,
    latitude: body.latitude != null ? String(body.latitude) : null,
    longitude: body.longitude != null ? String(body.longitude) : null,
    contactName: body.contact_name ?? null,
    contactPhone: body.contact_phone ?? null,
    isPrimary: body.is_primary ?? false,
    notes: body.notes ?? null,
  };
}

export function fromApiHerdCreate(
  body: HerdCreate,
): Omit<typeof herds.$inferInsert, "practiceId"> {
  return {
    clientId: body.client_id,
    holdingId: body.holding_id ?? null,
    name: body.name,
    species: body.species,
    purpose: body.purpose ?? "mixed",
    ageGroup: body.age_group ?? null,
    currentCount: body.current_count ?? body.initial_count ?? null,
    status: "active",
    notes: body.notes ?? null,
  };
}

export function fromApiHerdUpdate(
  body: HerdUpdate,
): Partial<Omit<typeof herds.$inferInsert, "practiceId">> {
  const result: Partial<Omit<typeof herds.$inferInsert, "practiceId">> = {};
  if (body.holding_id !== undefined) result.holdingId = body.holding_id;
  if (body.name !== undefined) result.name = body.name;
  if (body.species !== undefined) result.species = body.species;
  if (body.purpose !== undefined) result.purpose = body.purpose;
  if (body.age_group !== undefined) result.ageGroup = body.age_group;
  if (body.current_count !== undefined) result.currentCount = body.current_count;
  if (body.status !== undefined) result.status = body.status;
  if (body.notes !== undefined) result.notes = body.notes;
  return result;
}

export function fromApiHerdCountMovementCreate(
  body: HerdCountMovementCreate,
  headCountAfter: number,
  recordedBy?: string | null,
): Omit<typeof herdHeadCountLedger.$inferInsert, "practiceId"> {
  const movementType = API_TO_HERD_MOVEMENT[body.movement_type] ?? "adjustment";
  const reason =
    body.movement_type === "slaughter" && !body.reason
      ? "slaughter"
      : body.reason ?? null;
  return {
    herdId: body.herd_id,
    movementType,
    delta: body.delta,
    headCountAfter,
    reason,
    notes: body.notes ?? null,
    recordedBy: recordedBy ?? null,
  };
}

export function fromApiFieldVisitCreate(
  body: FieldVisitCreate,
): Omit<typeof fieldVisits.$inferInsert, "practiceId"> {
  return {
    clientId: body.client_id,
    holdingId: body.holding_id ?? null,
    herdId: body.herd_id ?? null,
    patientId: body.patient_id ?? null,
    doctorId: body.doctor_id ?? null,
    appointmentId: body.appointment_id ?? null,
    locationId: body.location_id ?? null,
    locationName: body.location_name ?? null,
    scheduledStartTime: new Date(body.scheduled_start_time),
    scheduledEndTime: new Date(body.scheduled_end_time),
    stageStatus: body.stage_status ?? "scheduled",
    clinicalStatus: "draft",
    billingStatus: "pending",
    headCountCovered: body.head_count_covered ?? null,
    notes: body.notes ?? null,
    findings: body.findings ?? null,
    individualAnimalIds: body.individual_animal_ids ?? null,
  };
}

export function fromApiCatalogItemCreate(
  body: CatalogItemCreate,
): Omit<typeof catalogItems.$inferInsert, "practiceId"> {
  const itemType = body.item_type === "procedure" ? "service" : body.item_type;
  return {
    itemType,
    name: body.name,
    nameAr: body.name_ar,
    description: body.description ?? null,
    descriptionAr: body.description_ar ?? null,
    sku: body.sku ?? null,
    barcode: body.barcode ?? null,
    category: body.category ?? null,
    salePrice: String(body.sale_price),
    costPrice: body.cost_price != null ? String(body.cost_price) : null,
    taxable: body.taxable ?? true,
    taxCategory:
      (body.tax_category === "out_of_scope" ? "exempt" : body.tax_category) ??
      "standard_15",
    isTaxInclusive: body.is_tax_inclusive ?? false,
    status: body.status ?? "active",
    inventoryTracked: body.inventory_tracked ?? false,
    stockQuantity: body.stock_quantity ?? 0,
    reorderPoint: body.reorder_point ?? null,
    saleUnit: body.sale_unit ?? "unit",
    locationId: body.location_id ?? null,
  };
}
