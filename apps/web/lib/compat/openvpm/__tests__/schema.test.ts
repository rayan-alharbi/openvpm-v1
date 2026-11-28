import { describe, it, expect } from "vitest";
import type { patients } from "@openpims/db";
import {
  ApiClientSchema,
  ClientCreateSchema,
  ApiPatientSchema,
  ApiAppointmentSchema,
  AppointmentCreateSchema,
  ApiSoapNoteSchema,
  SoapNoteCreateSchema,
  ApiHoldingSchema,
  HoldingCreateSchema,
  ApiHerdSchema,
  HerdCreateSchema,
  HerdUpdateSchema,
  ApiHerdCountMovementSchema,
  HerdCountMovementCreateSchema,
  ApiFieldVisitSchema,
  FieldVisitCreateSchema,
  ApiCatalogItemSchema,
  CatalogItemCreateSchema,
  ApiBranchInventoryAvailabilitySchema,
  ApiInvoiceSummarySchema,
  ApiReceiptSummarySchema,
  ApiReportResponseSchema,
  APPOINTMENT_NOTES_MAX_LENGTH,
  TIMEZONE_QUALIFIED_TIMESTAMP_MESSAGE,
} from "../schema";
import {
  toApiClient,
  toApiPatient,
  toApiAppointment,
  toApiSoapNote,
  toApiHolding,
  toApiHerd,
  toApiHerdCountMovement,
  toApiFieldVisit,
  toApiCatalogItem,
  toApiBranchInventoryAvailability,
  toApiInvoiceSummary,
  toApiReceiptSummary,
  toApiReportResponse,
} from "../mappers";
import {
  clientRow,
  breederProfileRow,
  patientRow,
  appointmentRow,
  soapNoteRow,
  holdingRow,
  herdRow,
  herdHeadCountLedgerRow,
  fieldVisitRow,
  catalogItemRow,
  invoiceRow,
  paymentLedgerRow,
  zatcaInvoiceRow,
} from "./fixtures";

type PatientRow = typeof patients.$inferSelect;

/**
 * Contract guardrail: mapper output MUST satisfy the public schema. If an
 * internal change makes a mapper produce a shape the contract forbids, these
 * fail loudly before the change can break an integrator.
 */
describe("mapper output satisfies the public contract", () => {
  it("toApiClient -> ApiClientSchema", () => {
    expect(() => ApiClientSchema.parse(toApiClient(clientRow()))).not.toThrow();
  });

  it("toApiClient with breeder profile -> ApiClientSchema", () => {
    const client = toApiClient(clientRow(), breederProfileRow());
    expect(() => ApiClientSchema.parse(client)).not.toThrow();
    expect(client.national_id).toBe("1098765432");
    expect(client.commercial_registration).toBe("1010892741");
    expect(client.breeder_type).toBe("individual");
    expect(client.agricultural_registry_number).toBe("AGRI-998877");
  });

  it("toApiClient with nulls -> ApiClientSchema", () => {
    const row = clientRow({
      email: null,
      phone: null,
      notes: null,
      preferredContactMethod: null,
    });
    expect(() => ApiClientSchema.parse(toApiClient(row))).not.toThrow();
  });

  const speciesValues: PatientRow["species"][] = [
    "canine",
    "feline",
    "avian",
    "rabbit",
    "reptile",
    "equine",
    "other",
  ];
  it.each(speciesValues)("toApiPatient (%s) -> ApiPatientSchema", (species) => {
    expect(() =>
      ApiPatientSchema.parse(toApiPatient(patientRow({ species })))
    ).not.toThrow();
  });

  const sexValues: PatientRow["sex"][] = [
    "male",
    "female",
    "male_neutered",
    "female_spayed",
    null,
  ];
  it.each(sexValues.map((s) => [String(s), s] as const))(
    "toApiPatient (sex=%s) -> ApiPatientSchema",
    (_label, sex) => {
      expect(() =>
        ApiPatientSchema.parse(toApiPatient(patientRow({ sex })))
      ).not.toThrow();
    }
  );

  it("toApiAppointment -> ApiAppointmentSchema", () => {
    expect(() =>
      ApiAppointmentSchema.parse(toApiAppointment(appointmentRow()))
    ).not.toThrow();
  });

  it("toApiSoapNote -> ApiSoapNoteSchema", () => {
    expect(() =>
      ApiSoapNoteSchema.parse(toApiSoapNote(soapNoteRow(), "scribenote"))
    ).not.toThrow();
  });

  it("toApiHolding -> ApiHoldingSchema", () => {
    expect(() =>
      ApiHoldingSchema.parse(toApiHolding(holdingRow()))
    ).not.toThrow();
  });

  it("toApiHerd -> ApiHerdSchema", () => {
    expect(() => ApiHerdSchema.parse(toApiHerd(herdRow()))).not.toThrow();
  });

  it("toApiHerdCountMovement -> ApiHerdCountMovementSchema", () => {
    expect(() =>
      ApiHerdCountMovementSchema.parse(
        toApiHerdCountMovement(herdHeadCountLedgerRow())
      )
    ).not.toThrow();
  });

  it("toApiFieldVisit -> ApiFieldVisitSchema", () => {
    expect(() =>
      ApiFieldVisitSchema.parse(toApiFieldVisit(fieldVisitRow()))
    ).not.toThrow();
  });

  it("toApiCatalogItem -> ApiCatalogItemSchema", () => {
    expect(() =>
      ApiCatalogItemSchema.parse(toApiCatalogItem(catalogItemRow()))
    ).not.toThrow();
  });

  it("toApiBranchInventoryAvailability -> ApiBranchInventoryAvailabilitySchema", () => {
    const availability = toApiBranchInventoryAvailability({
      branchId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      locationName: "Riyadh Central Branch",
      productId: "cccccccc-cccc-cccc-cccc-cccccccccccc",
      sku: "MED-IVM-100",
      name: "Ivermectin 1%",
      nameAr: "ايفرمكتين 1%",
      availableQuantity: 120,
      reorderPoint: 20,
      batches: [
        {
          id: "13131313-1313-1313-1313-131313131313",
          batchNumber: "BATCH-2026-001",
          expirationDate: "2027-12-31",
          quantity: 120,
          status: "active",
          costPrice: 90,
        },
      ],
    });
    expect(() =>
      ApiBranchInventoryAvailabilitySchema.parse(availability)
    ).not.toThrow();
  });

  it("toApiInvoiceSummary -> ApiInvoiceSummarySchema", () => {
    expect(() =>
      ApiInvoiceSummarySchema.parse(
        toApiInvoiceSummary(
          invoiceRow(),
          zatcaInvoiceRow(),
          "https://openpims.sa/receipts/inv-001",
          "Fahad Al-Subaie"
        )
      )
    ).not.toThrow();
  });

  it("toApiReceiptSummary -> ApiReceiptSummarySchema", () => {
    expect(() =>
      ApiReceiptSummarySchema.parse(
        toApiReceiptSummary(paymentLedgerRow(), invoiceRow(), zatcaInvoiceRow())
      )
    ).not.toThrow();
  });

  it("toApiReportResponse -> ApiReportResponseSchema", () => {
    const report = toApiReportResponse({
      startDate: "2026-03-01T00:00:00.000Z",
      endDate: "2026-03-31T23:59:59.000Z",
      financial: {
        totalRevenue: 50000,
        totalInvoiced: 60000,
        totalCollected: 50000,
        totalTax: 7500,
        totalOutstanding: 10000,
        invoiceCount: 25,
      },
      inventory: {
        totalValuation: 125000,
        totalItemsCount: 80,
        totalBatchesCount: 110,
        lowStockItemsCount: 4,
        expiredItemsCount: 1,
      },
      fieldVisits: {
        totalVisits: 14,
        completedVisits: 12,
        cancelledVisits: 1,
        scheduledVisits: 1,
        totalHeadsCovered: 1850,
        averageHeadsPerVisit: 154.17,
      },
    });
    expect(() => ApiReportResponseSchema.parse(report)).not.toThrow();
  });
});

describe("ClientCreateSchema validation", () => {
  it("accepts Arabic names in UTF-8", () => {
    const r = ClientCreateSchema.safeParse({
      first_name: "سلطان",
      last_name: "الدوسري",
      city: "الرياض",
      phone: "+966501234567",
      national_id: "1098765432",
    });
    expect(r.success).toBe(true);
  });

  it("accepts Saudi phone formats (+9665, 05, 9665, 009665)", () => {
    const validPhones = [
      "+966501234567",
      "0501234567",
      "00966512345678",
      "966598765432",
      "+14155552671", // standard E.164
    ];
    for (const phone of validPhones) {
      const r = ClientCreateSchema.safeParse({
        first_name: "Saad",
        last_name: "Al-Otaibi",
        phone,
      });
      expect(r.success).toBe(true);
    }
  });

  it("rejects invalid phone numbers", () => {
    const r = ClientCreateSchema.safeParse({
      first_name: "Saad",
      last_name: "Al-Otaibi",
      phone: "not-a-phone-123",
    });
    expect(r.success).toBe(false);
  });

  it("accepts 10-digit Saudi national ID / Iqama and commercial registration", () => {
    const r = ClientCreateSchema.safeParse({
      first_name: "Bandar",
      last_name: "Al-Ghamdi",
      national_id: "1088776655",
      commercial_registration: "1010101010",
      breeder_type: "commercial_entity",
      agricultural_registry_number: "AGRI-12345",
    });
    expect(r.success).toBe(true);
  });

  it("rejects invalid national ID with fewer than 10 digits", () => {
    const r = ClientCreateSchema.safeParse({
      first_name: "Bandar",
      last_name: "Al-Ghamdi",
      national_id: "12345",
    });
    expect(r.success).toBe(false);
  });

  it("requires first_name and last_name", () => {
    const r = ClientCreateSchema.safeParse({
      first_name: "",
      last_name: "",
    });
    expect(r.success).toBe(false);
  });
});

describe("HoldingCreateSchema validation", () => {
  it("accepts valid holding with MEWA number, Saudi region/city, and GPS coordinates", () => {
    const r = HoldingCreateSchema.safeParse({
      client_id: "11111111-1111-1111-1111-111111111111",
      name: "مزرعة الهدى للماشية",
      holding_number: "MEWA-HOLD-998877",
      region: "المنطقة الشرقية",
      city: "الأحساء",
      address: "طريق الهفوف",
      latitude: 25.3833,
      longitude: 49.5833,
      contact_name: "علي الحساوي",
      contact_phone: "+966555112233",
      is_primary: true,
    });
    expect(r.success).toBe(true);
  });

  it("requires client_id and name", () => {
    const r = HoldingCreateSchema.safeParse({
      holding_number: "MEWA-123",
    });
    expect(r.success).toBe(false);
  });
});

describe("HerdCreateSchema & HerdUpdateSchema validation", () => {
  it("accepts valid herd creation", () => {
    const r = HerdCreateSchema.safeParse({
      client_id: "11111111-1111-1111-1111-111111111111",
      holding_id: "55555555-5555-5555-5555-555555555555",
      name: "قطيع النعيمي الرئيسي",
      species: "ovine",
      purpose: "meat",
      initial_count: 250,
      current_count: 250,
    });
    expect(r.success).toBe(true);
  });

  it("accepts valid herd update", () => {
    const r = HerdUpdateSchema.safeParse({
      current_count: 265,
      status: "quarantined",
      notes: "Quarantined for routine surveillance",
    });
    expect(r.success).toBe(true);
  });
});

describe("HerdCountMovementCreateSchema validation", () => {
  const movementTypes = [
    "birth",
    "death",
    "slaughter",
    "sale",
    "purchase",
    "transfer",
    "correction",
    "opening",
  ] as const;

  it.each(movementTypes)("accepts movement type %s", (movement_type) => {
    const r = HerdCountMovementCreateSchema.safeParse({
      herd_id: "66666666-6666-6666-6666-666666666666",
      movement_type,
      delta: movement_type === "death" || movement_type === "slaughter" ? -3 : 3,
      reason: `Recorded ${movement_type}`,
    });
    expect(r.success).toBe(true);
  });

  it("rejects unknown movement type", () => {
    const r = HerdCountMovementCreateSchema.safeParse({
      herd_id: "66666666-6666-6666-6666-666666666666",
      movement_type: "teleportation",
      delta: 1,
    });
    expect(r.success).toBe(false);
  });
});

describe("AppointmentCreateSchema validation", () => {
  it("accepts a valid body", () => {
    const r = AppointmentCreateSchema.safeParse({
      start_time: "2026-03-01T09:00:00.000Z",
      end_time: "2026-03-01T09:30:00.000Z",
    });
    expect(r.success).toBe(true);
  });

  it("rejects end_time before start_time", () => {
    const r = AppointmentCreateSchema.safeParse({
      start_time: "2026-03-01T10:00:00.000Z",
      end_time: "2026-03-01T09:30:00.000Z",
    });
    expect(r.success).toBe(false);
  });

  it("rejects non-ISO timestamps", () => {
    const r = AppointmentCreateSchema.safeParse({
      start_time: "March 1 2026",
      end_time: "2026-03-01T09:30:00.000Z",
    });
    expect(r.success).toBe(false);
  });

  it("rejects appointment timestamps without timezone offsets", () => {
    const r = AppointmentCreateSchema.safeParse({
      start_time: "2026-03-01T09:00:00",
      end_time: "2026-03-01T09:30:00",
    });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.flatten().fieldErrors).toMatchObject({
        start_time: [TIMEZONE_QUALIFIED_TIMESTAMP_MESSAGE],
        end_time: [TIMEZONE_QUALIFIED_TIMESTAMP_MESSAGE],
      });
    }
  });

  it("rejects a non-uuid client_id", () => {
    const r = AppointmentCreateSchema.safeParse({
      start_time: "2026-03-01T09:00:00.000Z",
      end_time: "2026-03-01T09:30:00.000Z",
      client_id: "not-a-uuid",
    });
    expect(r.success).toBe(false);
  });

  it("rejects oversized notes", () => {
    const r = AppointmentCreateSchema.safeParse({
      start_time: "2026-03-01T09:00:00.000Z",
      end_time: "2026-03-01T09:30:00.000Z",
      notes: "x".repeat(APPOINTMENT_NOTES_MAX_LENGTH + 1),
    });
    expect(r.success).toBe(false);
  });
});

describe("FieldVisitCreateSchema validation", () => {
  it("accepts a valid field visit creation body with timezone offsets", () => {
    const r = FieldVisitCreateSchema.safeParse({
      client_id: "11111111-1111-1111-1111-111111111111",
      holding_id: "55555555-5555-5555-5555-555555555555",
      herd_id: "66666666-6666-6666-6666-666666666666",
      scheduled_start_time: "2026-03-01T08:00:00+03:00",
      scheduled_end_time: "2026-03-01T12:00:00+03:00",
      head_count_covered: 50,
      notes: "Field vaccination and general clinical survey",
    });
    expect(r.success).toBe(true);
  });

  it("rejects scheduled_end_time before scheduled_start_time", () => {
    const r = FieldVisitCreateSchema.safeParse({
      client_id: "11111111-1111-1111-1111-111111111111",
      scheduled_start_time: "2026-03-01T12:00:00+03:00",
      scheduled_end_time: "2026-03-01T08:00:00+03:00",
    });
    expect(r.success).toBe(false);
  });
});

describe("CatalogItemCreateSchema validation", () => {
  it("accepts service, product, and procedure with SAR currency & VAT categories", () => {
    const items = [
      {
        item_type: "service" as const,
        name: "Field Health Inspection",
        name_ar: "فحص ميداني شامل",
        sale_price: 300,
        currency: "SAR",
        tax_category: "standard_15" as const,
      },
      {
        item_type: "product" as const,
        name: "Broad-Spectrum Antibiotic",
        name_ar: "مضاد حيوي واسع المدى",
        sale_price: 85,
        currency: "SAR",
        tax_category: "standard_15" as const,
        inventory_tracked: true,
        stock_quantity: 50,
      },
      {
        item_type: "procedure" as const,
        name: "Ultrasound Pregnancy Diagnosis",
        name_ar: "تشخيص الحمل بالسونار",
        sale_price: 450,
        currency: "SAR",
        tax_category: "exempt" as const,
      },
    ];

    for (const item of items) {
      const r = CatalogItemCreateSchema.safeParse(item);
      expect(r.success).toBe(true);
    }
  });

  it("rejects negative sale price", () => {
    const r = CatalogItemCreateSchema.safeParse({
      item_type: "service",
      name: "Invalid Service",
      name_ar: "خدمة غير صالحة",
      sale_price: -50,
    });
    expect(r.success).toBe(false);
  });
});

describe("SoapNoteCreateSchema validation", () => {
  it("accepts a valid AI scribe body", () => {
    const r = SoapNoteCreateSchema.safeParse({
      patient_id: "22222222-2222-2222-2222-222222222222",
      appointment_id: "33333333-3333-3333-3333-333333333333",
      subjective: "Eating well",
      source: "scribenote",
    });
    expect(r.success).toBe(true);
  });

  it("rejects non-uuid clinical references", () => {
    const r = SoapNoteCreateSchema.safeParse({
      patient_id: "not-a-uuid",
      author_id: "55555555-5555-5555-5555-555555555555",
      subjective: "Eating well",
      source: "scribenote",
    });
    expect(r.success).toBe(false);
  });
});
