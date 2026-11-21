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
} from "@openpims/db";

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

export const CREATED = new Date("2026-01-02T03:04:05.000Z");
export const UPDATED = new Date("2026-02-03T04:05:06.000Z");

export function clientRow(overrides: Partial<ClientRow> = {}): ClientRow {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    createdAt: CREATED,
    updatedAt: UPDATED,
    deletedAt: null,
    practiceId: "99999999-9999-9999-9999-999999999999",
    firstName: "Jane",
    lastName: "Doe",
    email: "jane@example.com",
    phone: "555-0100",
    address: "1 Main St",
    city: "Tampa",
    state: "FL",
    zip: "33601",
    emergencyContact: "John Doe",
    emergencyPhone: "555-0101",
    preferredContactMethod: "email",
    notes: "VIP",
    accessToken: "super-secret-token-digest-1234567890abcdef",
    portalAccessTokenExpiresAt: new Date("2026-12-31T23:59:59.000Z"),
    portalAccessTokenUsedAt: null,
    importFingerprint: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    ...overrides,
  } as ClientRow;
}

export function breederProfileRow(
  overrides: Partial<BreederProfileRow> = {},
): BreederProfileRow {
  return {
    id: "12121212-1212-1212-1212-121212121212",
    createdAt: CREATED,
    updatedAt: UPDATED,
    deletedAt: null,
    practiceId: "99999999-9999-9999-9999-999999999999",
    clientId: "11111111-1111-1111-1111-111111111111",
    breederType: "individual",
    nationalId: "1098765432",
    commercialRegistration: "1010892741",
    agriculturalRegistryNumber: "AGRI-998877",
    notes: "Breeder profile note",
    ...overrides,
  } as BreederProfileRow;
}

export function patientRow(overrides: Partial<PatientRow> = {}): PatientRow {
  return {
    id: "22222222-2222-2222-2222-222222222222",
    createdAt: CREATED,
    updatedAt: UPDATED,
    deletedAt: null,
    practiceId: "99999999-9999-9999-9999-999999999999",
    clientId: "11111111-1111-1111-1111-111111111111",
    name: "Rex",
    species: "canine",
    breed: "Labrador",
    sex: "male_neutered",
    dob: "2020-05-15",
    color: "black",
    microchipNumber: "985112345678900",
    photoUrl: null,
    status: "active",
    ...overrides,
  } as PatientRow;
}

export function appointmentRow(
  overrides: Partial<AppointmentRow> = {},
): AppointmentRow {
  return {
    id: "33333333-3333-3333-3333-333333333333",
    createdAt: CREATED,
    updatedAt: UPDATED,
    deletedAt: null,
    practiceId: "99999999-9999-9999-9999-999999999999",
    startTime: new Date("2026-03-01T09:00:00.000Z"),
    endTime: new Date("2026-03-01T09:30:00.000Z"),
    typeId: null,
    patientId: "22222222-2222-2222-2222-222222222222",
    clientId: "11111111-1111-1111-1111-111111111111",
    doctorId: null,
    roomId: null,
    locationId: null,
    status: "scheduled",
    notes: null,
    recurringSeriesId: null,
    ...overrides,
  } as AppointmentRow;
}

export function soapNoteRow(overrides: Partial<SoapNoteRow> = {}): SoapNoteRow {
  return {
    id: "44444444-4444-4444-4444-444444444444",
    createdAt: CREATED,
    updatedAt: UPDATED,
    deletedAt: null,
    practiceId: "99999999-9999-9999-9999-999999999999",
    patientId: "22222222-2222-2222-2222-222222222222",
    appointmentId: "33333333-3333-3333-3333-333333333333",
    authorId: "55555555-5555-5555-5555-555555555555",
    subjective: "Owner reports mild coughing.",
    objective: "BAR, eupneic in room.",
    assessment: "Mild tracheobronchitis.",
    plan: "Rest and monitor appetite.",
    ...overrides,
  } as SoapNoteRow;
}

export function holdingRow(overrides: Partial<HoldingRow> = {}): HoldingRow {
  return {
    id: "55555555-5555-5555-5555-555555555555",
    createdAt: CREATED,
    updatedAt: UPDATED,
    deletedAt: null,
    practiceId: "99999999-9999-9999-9999-999999999999",
    clientId: "11111111-1111-1111-1111-111111111111",
    name: "Al-Kharj Camel Ranch",
    holdingNumber: "MEWA-HOLD-12345",
    region: "Riyadh",
    city: "Al-Kharj",
    address: "Route 10, Farm Zone 4",
    latitude: "24.1500000",
    longitude: "47.3000000",
    contactName: "Fahad Al-Subaie",
    contactPhone: "+966501111111",
    isPrimary: true,
    notes: "Main camel holding facility",
    ...overrides,
  } as HoldingRow;
}

export function herdRow(overrides: Partial<HerdRow> = {}): HerdRow {
  return {
    id: "66666666-6666-6666-6666-666666666666",
    createdAt: CREATED,
    updatedAt: UPDATED,
    deletedAt: null,
    practiceId: "99999999-9999-9999-9999-999999999999",
    holdingId: "55555555-5555-5555-5555-555555555555",
    clientId: "11111111-1111-1111-1111-111111111111",
    name: "Majaheem Breeding Herd",
    species: "camelid",
    purpose: "beauty",
    ageGroup: "adult",
    currentCount: 45,
    status: "active",
    archivedAt: null,
    notes: "Premium prize stock",
    ...overrides,
  } as HerdRow;
}

export function herdHeadCountLedgerRow(
  overrides: Partial<HerdHeadCountLedgerRow> = {},
): HerdHeadCountLedgerRow {
  return {
    id: "77777777-7777-7777-7777-777777777777",
    createdAt: CREATED,
    updatedAt: UPDATED,
    deletedAt: null,
    practiceId: "99999999-9999-9999-9999-999999999999",
    herdId: "66666666-6666-6666-6666-666666666666",
    movementType: "birth",
    delta: 5,
    headCountAfter: 50,
    servedCount: null,
    reason: "Spring calving season",
    notes: "Healthy calves delivered",
    referenceType: "field_visit",
    referenceId: "88888888-8888-8888-8888-888888888888",
    idempotencyKey: "ledger-key-001",
    recordedBy: "55555555-5555-5555-5555-555555555555",
    ...overrides,
  } as HerdHeadCountLedgerRow;
}

export function fieldVisitRow(
  overrides: Partial<FieldVisitRow> = {},
): FieldVisitRow {
  return {
    id: "88888888-8888-8888-8888-888888888888",
    createdAt: CREATED,
    updatedAt: UPDATED,
    deletedAt: null,
    practiceId: "99999999-9999-9999-9999-999999999999",
    holdingId: "55555555-5555-5555-5555-555555555555",
    herdId: "66666666-6666-6666-6666-666666666666",
    patientId: null,
    clientId: "11111111-1111-1111-1111-111111111111",
    doctorId: "55555555-5555-5555-5555-555555555555",
    appointmentId: "33333333-3333-3333-3333-333333333333",
    locationId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    locationName: "Riyadh Mobile Field Unit 1",
    scheduledStartTime: new Date("2026-03-01T08:00:00.000Z"),
    scheduledEndTime: new Date("2026-03-01T12:00:00.000Z"),
    actualStartTime: new Date("2026-03-01T08:15:00.000Z"),
    actualEndTime: new Date("2026-03-01T11:45:00.000Z"),
    stageStatus: "completed",
    clinicalStatus: "finalized",
    clinicalFinalizedAt: new Date("2026-03-01T12:00:00.000Z"),
    clinicalFinalizedBy: "55555555-5555-5555-5555-555555555555",
    billingStatus: "invoiced",
    billingClosedAt: new Date("2026-03-01T12:15:00.000Z"),
    billingClosedBy: "55555555-5555-5555-5555-555555555555",
    invoiceId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    headCountCovered: 45,
    herdSnapshotCount: 45,
    notes: "Herd health assessment and vaccination round",
    findings: { generalHealth: "good", vaccinated: 45 },
    individualAnimalIds: null,
    version: 1,
    revision: 1,
    offlineBatchId: null,
    clientDraftId: null,
    ...overrides,
  } as FieldVisitRow;
}

export function catalogItemRow(
  overrides: Partial<CatalogItemRow> = {},
): CatalogItemRow {
  return {
    id: "cccccccc-cccc-cccc-cccc-cccccccccccc",
    createdAt: CREATED,
    updatedAt: UPDATED,
    deletedAt: null,
    practiceId: "99999999-9999-9999-9999-999999999999",
    locationId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    itemType: "product",
    name: "Ivermectin 1% Injectable",
    nameAr: "ايفرمكتين 1% حقن",
    description: "Broad-spectrum antiparasitic for livestock",
    descriptionAr: "مضاد طفيليات واسع الطيف للماشية",
    sku: "MED-IVM-100",
    barcode: "6281001234567",
    category: "Veterinary Pharmaceuticals",
    salePrice: "150.00",
    costPrice: "90.00",
    taxable: true,
    taxCategory: "standard_15",
    status: "active",
    isTaxInclusive: false,
    inventoryTracked: true,
    stockQuantity: 120,
    reorderPoint: 20,
    saleUnit: "vial",
    purchaseUnit: "carton",
    conversionFactor: 12,
    billingType: "visit",
    minFee: "0.00",
    transportFee: "0.00",
    ...overrides,
  } as CatalogItemRow;
}

export function invoiceRow(overrides: Partial<InvoiceRow> = {}): InvoiceRow {
  return {
    id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    createdAt: CREATED,
    updatedAt: UPDATED,
    deletedAt: null,
    practiceId: "99999999-9999-9999-9999-999999999999",
    clientId: "11111111-1111-1111-1111-111111111111",
    patientId: null,
    appointmentId: "33333333-3333-3333-3333-333333333333",
    status: "paid",
    subtotal: "1000.00",
    tax: "150.00",
    total: "1150.00",
    paidAmount: "1150.00",
    dueDate: "2026-03-15",
    isEstimate: false,
    invoiceNumber: "INV-2026-0001",
    issueDate: new Date("2026-03-01T10:00:00.000Z"),
    taxCategory: "standard_15",
    exchangeRate: "1.000000",
    currency: "SAR",
    taxInCurrency: "150.00",
    totalInCurrency: "1150.00",
    isTaxInclusive: false,
    billingType: "clinic_customer",
    lockedAt: new Date("2026-03-01T10:05:00.000Z"),
    version: 1,
    ...overrides,
  } as InvoiceRow;
}

export function paymentLedgerRow(
  overrides: Partial<PaymentLedgerRow> = {},
): PaymentLedgerRow {
  return {
    id: "dddddddd-dddd-dddd-dddd-dddddddddddd",
    createdAt: CREATED,
    updatedAt: UPDATED,
    deletedAt: null,
    practiceId: "99999999-9999-9999-9999-999999999999",
    invoiceId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    creditNoteId: null,
    idempotencyKey: "pay-idem-001",
    amountHalalas: 115000,
    amount: "1150.00",
    currency: "SAR",
    method: "debit_card",
    status: "succeeded",
    transactionRef: "MADA-987654321",
    receivedBy: "55555555-5555-5555-5555-555555555555",
    receivedAt: new Date("2026-03-01T10:02:00.000Z"),
    notes: "Paid via POS terminal MADA",
    isRefund: false,
    refundReason: null,
    refundedPaymentId: null,
    ...overrides,
  } as PaymentLedgerRow;
}

export function zatcaInvoiceRow(
  overrides: Partial<ZatcaInvoiceRow> = {},
): ZatcaInvoiceRow {
  return {
    id: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
    createdAt: CREATED,
    updatedAt: UPDATED,
    deletedAt: null,
    invoiceId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    practiceId: "99999999-9999-9999-9999-999999999999",
    egsUnitId: "ffffffff-ffff-ffff-ffff-ffffffffffff",
    documentType: "simplified",
    subtype: "0200000",
    uuid: "12345678-1234-1234-1234-123456789012",
    icv: 42,
    previousInvoiceHash: "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjAzZTk4Yzg4NTc5NjVmMg==",
    invoiceHash: "hash-value-12345",
    signedXml: "<Invoice>signed</Invoice>",
    originalXml: "<Invoice>original</Invoice>",
    qrCode: "data:image/png;base64,mockQrCode",
    zatcaStatus: "cleared",
    zatcaResponse: "Invoice reported and cleared successfully",
    clearanceTimestamp: new Date("2026-03-01T10:01:00.000Z"),
    reportingDeadline: new Date("2026-03-02T10:01:00.000Z"),
    reportingTimestamp: new Date("2026-03-01T10:01:00.000Z"),
    ...overrides,
  } as ZatcaInvoiceRow;
}
