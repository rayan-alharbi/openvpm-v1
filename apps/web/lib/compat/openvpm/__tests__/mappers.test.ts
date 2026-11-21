import { describe, it, expect } from "vitest";
import type { patients } from "@openpims/db";
import {
  toApiClient,
  fromApiClientCreate,
  toApiPatient,
  toApiAppointment,
  fromApiAppointmentCreate,
  toApiHolding,
  fromApiHoldingCreate,
  toApiHerd,
  fromApiHerdCreate,
  fromApiHerdUpdate,
  toApiHerdCountMovement,
  fromApiHerdCountMovementCreate,
  toApiFieldVisit,
  fromApiFieldVisitCreate,
  toApiCatalogItem,
  fromApiCatalogItemCreate,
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

describe("toApiClient", () => {
  it("maps fields to snake_case and ISO timestamps", () => {
    const result = toApiClient(clientRow());
    expect(result).toMatchObject({
      id: "11111111-1111-1111-1111-111111111111",
      first_name: "Jane",
      last_name: "Doe",
      email: "jane@example.com",
      preferred_contact_method: "email",
      created_at: "2026-01-02T03:04:05.000Z",
      updated_at: "2026-02-03T04:05:06.000Z",
    });
  });

  it("maps breeder profile fields when provided", () => {
    const result = toApiClient(clientRow(), breederProfileRow());
    expect(result.national_id).toBe("1098765432");
    expect(result.commercial_registration).toBe("1010892741");
    expect(result.breeder_type).toBe("individual");
    expect(result.agricultural_registry_number).toBe("AGRI-998877");
  });

  it("preserves nulls for optional fields", () => {
    const result = toApiClient(
      clientRow({
        email: null,
        phone: null,
        notes: null,
        preferredContactMethod: null,
      })
    );
    expect(result.email).toBeNull();
    expect(result.phone).toBeNull();
    expect(result.notes).toBeNull();
    expect(result.preferred_contact_method).toBeNull();
    expect(result.national_id).toBeNull();
    expect(result.commercial_registration).toBeNull();
    expect(result.breeder_type).toBeNull();
    expect(result.agricultural_registry_number).toBeNull();
  });

  it("CRITICAL: never leaks internal database columns or tokens", () => {
    const rawRow = clientRow({
      accessToken: "secret-token-hash",
      portalAccessTokenExpiresAt: new Date(),
      portalAccessTokenUsedAt: new Date(),
      importFingerprint: "fingerprint-hash",
      deletedAt: new Date(),
      practiceId: "practice-uuid",
    });
    const result = toApiClient(rawRow, breederProfileRow());

    expect((result as Record<string, unknown>).access_token).toBeUndefined();
    expect((result as Record<string, unknown>).accessToken).toBeUndefined();
    expect((result as Record<string, unknown>).portalAccessTokenExpiresAt).toBeUndefined();
    expect((result as Record<string, unknown>).portalAccessTokenUsedAt).toBeUndefined();
    expect((result as Record<string, unknown>).importFingerprint).toBeUndefined();
    expect((result as Record<string, unknown>).import_fingerprint).toBeUndefined();
    expect((result as Record<string, unknown>).deletedAt).toBeUndefined();
    expect((result as Record<string, unknown>).deleted_at).toBeUndefined();
    expect((result as Record<string, unknown>).practiceId).toBeUndefined();
    expect((result as Record<string, unknown>).practice_id).toBeUndefined();
  });
});

describe("fromApiClientCreate", () => {
  it("translates Arabic names and Saudi contact details into internal insert shapes", () => {
    const { client, profile } = fromApiClientCreate({
      first_name: "محمد",
      last_name: "العتيبي",
      phone: "+966501234567",
      email: "mohammed@example.sa",
      city: "الرياض",
      national_id: "1098765432",
      commercial_registration: "1010892741",
      breeder_type: "individual",
      agricultural_registry_number: "AGRI-554433",
      notes: "Breeder client",
    });

    expect(client).toMatchObject({
      firstName: "محمد",
      lastName: "العتيبي",
      phone: "+966501234567",
      email: "mohammed@example.sa",
      city: "الرياض",
      notes: "Breeder client",
    });
    expect((client as Record<string, unknown>).practiceId).toBeUndefined();

    expect(profile).toMatchObject({
      breederType: "individual",
      nationalId: "1098765432",
      commercialRegistration: "1010892741",
      agriculturalRegistryNumber: "AGRI-554433",
    });
    expect((profile as Record<string, unknown>).practiceId).toBeUndefined();
    expect((profile as Record<string, unknown>).clientId).toBeUndefined();
  });

  it("omits profile when no breeder profile fields are provided", () => {
    const { client, profile } = fromApiClientCreate({
      first_name: "Jane",
      last_name: "Doe",
    });
    expect(client.firstName).toBe("Jane");
    expect(profile).toBeUndefined();
  });
});

describe("toApiPatient species crosswalk", () => {
  const cases: Array<[PatientRow["species"], string]> = [
    ["canine", "dog"],
    ["feline", "cat"],
    ["avian", "bird"],
    ["rabbit", "rabbit"],
    ["reptile", "reptile"],
    ["equine", "horse"],
    ["other", "other"],
  ];
  it.each(cases)("maps internal %s -> api %s", (internal, api) => {
    expect(toApiPatient(patientRow({ species: internal })).species).toBe(api);
  });
});

describe("toApiPatient sex crosswalk", () => {
  it("splits collapsed sex enum into sex + neutered", () => {
    expect(toApiPatient(patientRow({ sex: "male" }))).toMatchObject({
      sex: "male",
      neutered: false,
    });
    expect(toApiPatient(patientRow({ sex: "female" }))).toMatchObject({
      sex: "female",
      neutered: false,
    });
    expect(toApiPatient(patientRow({ sex: "male_neutered" }))).toMatchObject({
      sex: "male",
      neutered: true,
    });
    expect(toApiPatient(patientRow({ sex: "female_spayed" }))).toMatchObject({
      sex: "female",
      neutered: true,
    });
  });

  it("maps null sex to unknown with null neutered", () => {
    expect(toApiPatient(patientRow({ sex: null }))).toMatchObject({
      sex: "unknown",
      neutered: null,
    });
  });
});

describe("toApiPatient dob passthrough", () => {
  it("passes the date string through unchanged", () => {
    expect(toApiPatient(patientRow({ dob: "2020-05-15" })).date_of_birth).toBe(
      "2020-05-15"
    );
  });
  it("preserves null dob", () => {
    expect(toApiPatient(patientRow({ dob: null })).date_of_birth).toBeNull();
  });
});

describe("toApiAppointment", () => {
  it("serializes timestamps to ISO-8601", () => {
    const result = toApiAppointment(appointmentRow());
    expect(result.start_time).toBe("2026-03-01T09:00:00.000Z");
    expect(result.end_time).toBe("2026-03-01T09:30:00.000Z");
    expect(result.status).toBe("scheduled");
    expect(result.patient_id).toBe("22222222-2222-2222-2222-222222222222");
  });
});

describe("fromApiAppointmentCreate", () => {
  it("parses ISO strings into Date objects and defaults optionals to null", () => {
    const result = fromApiAppointmentCreate({
      start_time: "2026-03-01T09:00:00.000Z",
      end_time: "2026-03-01T09:30:00.000Z",
    });
    expect(result.startTime).toBeInstanceOf(Date);
    expect((result.startTime as Date).toISOString()).toBe(
      "2026-03-01T09:00:00.000Z"
    );
    expect(result.clientId).toBeNull();
    expect(result.patientId).toBeNull();
    expect(result.doctorId).toBeNull();
    expect(result.notes).toBeNull();
  });

  it("maps provided optional ids through", () => {
    const result = fromApiAppointmentCreate({
      start_time: "2026-03-01T09:00:00.000Z",
      end_time: "2026-03-01T09:30:00.000Z",
      client_id: "11111111-1111-1111-1111-111111111111",
      patient_id: "22222222-2222-2222-2222-222222222222",
      notes: "follow-up",
    });
    expect(result.clientId).toBe("11111111-1111-1111-1111-111111111111");
    expect(result.patientId).toBe("22222222-2222-2222-2222-222222222222");
    expect(result.notes).toBe("follow-up");
  });
});

describe("toApiHolding & fromApiHoldingCreate", () => {
  it("toApiHolding translates holding row to public shape", () => {
    const result = toApiHolding(holdingRow());
    expect(result).toMatchObject({
      id: "55555555-5555-5555-5555-555555555555",
      holding_number: "MEWA-HOLD-12345",
      region: "Riyadh",
      city: "Al-Kharj",
      latitude: 24.15,
      longitude: 47.3,
      is_primary: true,
    });
  });

  it("fromApiHoldingCreate translates API body to internal insert shape", () => {
    const result = fromApiHoldingCreate({
      client_id: "11111111-1111-1111-1111-111111111111",
      name: "Farm 1",
      holding_number: "MEWA-1234",
      latitude: 24.5,
      longitude: 46.7,
      is_primary: true,
    });
    expect(result.clientId).toBe("11111111-1111-1111-1111-111111111111");
    expect(result.latitude).toBe("24.5");
    expect(result.longitude).toBe("46.7");
    expect(result.isPrimary).toBe(true);
    expect((result as Record<string, unknown>).practiceId).toBeUndefined();
  });
});

describe("toApiHerd, fromApiHerdCreate, & fromApiHerdUpdate", () => {
  it("toApiHerd translates herd row to public shape", () => {
    const result = toApiHerd(herdRow());
    expect(result).toMatchObject({
      id: "66666666-6666-6666-6666-666666666666",
      name: "Majaheem Breeding Herd",
      species: "camelid",
      purpose: "beauty",
      current_count: 45,
      status: "active",
    });
  });

  it("fromApiHerdCreate sets defaults and omits practiceId", () => {
    const result = fromApiHerdCreate({
      client_id: "11111111-1111-1111-1111-111111111111",
      name: "Camel Herd",
      species: "camelid",
      initial_count: 30,
    });
    expect(result.species).toBe("camelid");
    expect(result.purpose).toBe("mixed");
    expect(result.currentCount).toBe(30);
    expect(result.status).toBe("active");
    expect((result as Record<string, unknown>).practiceId).toBeUndefined();
  });

  it("fromApiHerdUpdate maps partial updates", () => {
    const result = fromApiHerdUpdate({
      current_count: 52,
      status: "quarantined",
    });
    expect(result.currentCount).toBe(52);
    expect(result.status).toBe("quarantined");
    expect(result.name).toBeUndefined();
  });
});

describe("toApiHerdCountMovement & fromApiHerdCountMovementCreate", () => {
  it("toApiHerdCountMovement maps internal movement types to public contract", () => {
    const birthResult = toApiHerdCountMovement(
      herdHeadCountLedgerRow({ movementType: "birth", delta: 5, headCountAfter: 50 })
    );
    expect(birthResult.movement_type).toBe("birth");
    expect(birthResult.movementType).toBe("birth");
    expect(birthResult.delta).toBe(5);
    expect(birthResult.head_count_after).toBe(50);

    const slaughterResult = toApiHerdCountMovement(
      herdHeadCountLedgerRow({
        movementType: "mortality",
        reason: "Slaughtered for meat",
        delta: -2,
        headCountAfter: 48,
      })
    );
    expect(slaughterResult.movement_type).toBe("slaughter");
  });

  it("fromApiHerdCountMovementCreate translates public movement to internal ledger values", () => {
    const result = fromApiHerdCountMovementCreate(
      {
        herd_id: "66666666-6666-6666-6666-666666666666",
        movement_type: "purchase",
        delta: 10,
        reason: "Purchased at livestock market",
      },
      60,
      "user-uuid"
    );
    expect(result.movementType).toBe("addition");
    expect(result.delta).toBe(10);
    expect(result.headCountAfter).toBe(60);
    expect(result.recordedBy).toBe("user-uuid");
    expect((result as Record<string, unknown>).practiceId).toBeUndefined();
  });
});

describe("toApiFieldVisit & fromApiFieldVisitCreate", () => {
  it("toApiFieldVisit maps field visit row to public shape", () => {
    const result = toApiFieldVisit(fieldVisitRow());
    expect(result).toMatchObject({
      id: "88888888-8888-8888-8888-888888888888",
      stage_status: "completed",
      clinical_status: "finalized",
      billing_status: "invoiced",
      head_count_covered: 45,
    });
    expect(result.scheduled_start_time).toBe("2026-03-01T08:00:00.000Z");
  });

  it("fromApiFieldVisitCreate parses dates and sets initial status", () => {
    const result = fromApiFieldVisitCreate({
      client_id: "11111111-1111-1111-1111-111111111111",
      scheduled_start_time: "2026-03-01T08:00:00.000Z",
      scheduled_end_time: "2026-03-01T12:00:00.000Z",
      head_count_covered: 40,
    });
    expect(result.scheduledStartTime).toBeInstanceOf(Date);
    expect(result.scheduledEndTime).toBeInstanceOf(Date);
    expect(result.stageStatus).toBe("scheduled");
    expect(result.clinicalStatus).toBe("draft");
    expect(result.billingStatus).toBe("pending");
    expect((result as Record<string, unknown>).practiceId).toBeUndefined();
  });
});

describe("toApiCatalogItem & fromApiCatalogItemCreate", () => {
  it("toApiCatalogItem maps prices and 15% VAT rate", () => {
    const result = toApiCatalogItem(catalogItemRow());
    expect(result).toMatchObject({
      id: "cccccccc-cccc-cccc-cccc-cccccccccccc",
      item_type: "product",
      name: "Ivermectin 1% Injectable",
      name_ar: "ايفرمكتين 1% حقن",
      sale_price: 150,
      cost_price: 90,
      currency: "SAR",
      tax_category: "standard_15",
      tax_rate: 0.15,
      inventory_tracked: true,
      stock_quantity: 120,
    });
  });

  it("fromApiCatalogItemCreate converts prices to string and maps procedure to service", () => {
    const result = fromApiCatalogItemCreate({
      item_type: "procedure",
      name: "Surgical Insemination",
      name_ar: "تلقيح جراحي",
      sale_price: 500,
      cost_price: 200,
      tax_category: "standard_15",
    });
    expect(result.itemType).toBe("service");
    expect(result.salePrice).toBe("500");
    expect(result.costPrice).toBe("200");
    expect((result as Record<string, unknown>).practiceId).toBeUndefined();
  });
});

describe("toApiBranchInventoryAvailability", () => {
  it("structures inventory availability by branch and batches array", () => {
    const result = toApiBranchInventoryAvailability({
      branchId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      locationName: "Riyadh Branch",
      productId: "cccccccc-cccc-cccc-cccc-cccccccccccc",
      sku: "MED-IVM-100",
      name: "Ivermectin 1%",
      nameAr: "ايفرمكتين 1%",
      availableQuantity: 150,
      reorderPoint: 25,
      batches: [
        {
          id: "batch-1",
          batchNumber: "BN-001",
          expirationDate: "2027-06-30",
          quantity: 100,
          costPrice: 85,
        },
        {
          id: "batch-2",
          batchNumber: "BN-002",
          expirationDate: "2027-12-31",
          quantity: 50,
          costPrice: 90,
        },
      ],
    });

    expect(result.branch_id).toBe("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    expect(result.available_quantity).toBe(150);
    expect(result.batches).toHaveLength(2);
    expect(result.batches[0].batch_number).toBe("BN-001");
    expect(result.batches[0].quantity).toBe(100);
  });
});

describe("toApiInvoiceSummary & toApiReceiptSummary", () => {
  it("toApiInvoiceSummary computes SAR totals, remaining balance, and ZATCA compliance status", () => {
    const result = toApiInvoiceSummary(
      invoiceRow({ subtotal: "1000.00", tax: "150.00", total: "1150.00", paidAmount: "800.00" }),
      zatcaInvoiceRow(),
      "https://openpims.sa/receipts/inv-001"
    );

    expect(result.currency).toBe("SAR");
    expect(result.subtotal).toBe(1000);
    expect(result.tax).toBe(150);
    expect(result.total).toBe(1150);
    expect(result.paid_amount).toBe(800);
    expect(result.remaining_balance).toBe(350);
    expect(result.zatca_status).toBe("cleared");
    expect(result.receipt_url).toBe("https://openpims.sa/receipts/inv-001");
  });

  it("toApiReceiptSummary formats POS payment receipt with SAR currency and receipt URL", () => {
    const result = toApiReceiptSummary(
      paymentLedgerRow({ amount: "1150.00" }),
      invoiceRow({ total: "1150.00", tax: "150.00" }),
      zatcaInvoiceRow()
    );

    expect(result.currency).toBe("SAR");
    expect(result.amount).toBe(1150);
    expect(result.tax).toBe(150);
    expect(result.payment_method).toBe("debit_card");
    expect(result.zatca_status).toBe("cleared");
    expect(result.receipt_url).toContain("/api/v1/receipts/");
  });
});

describe("toApiReportResponse", () => {
  it("formats financial summary, inventory valuation, and field visits for Asia/Riyadh", () => {
    const result = toApiReportResponse({
      startDate: "2026-03-01T00:00:00.000Z",
      endDate: "2026-03-31T23:59:59.000Z",
      financial: {
        totalRevenue: 150000,
        totalInvoiced: 175000,
        totalCollected: 150000,
        totalTax: 22500,
        totalOutstanding: 25000,
        invoiceCount: 45,
      },
      inventory: {
        totalValuation: 320000,
        totalItemsCount: 140,
        totalBatchesCount: 210,
        lowStockItemsCount: 8,
        expiredItemsCount: 0,
      },
      fieldVisits: {
        totalVisits: 32,
        completedVisits: 28,
        cancelledVisits: 2,
        scheduledVisits: 2,
        totalHeadsCovered: 4200,
        averageHeadsPerVisit: 150,
      },
    });

    expect(result.date_range.timezone).toBe("Asia/Riyadh");
    expect(result.financial_summary.currency).toBe("SAR");
    expect(result.financial_summary.total_revenue).toBe(150000);
    expect(result.inventory_valuation.total_valuation).toBe(320000);
    expect(result.field_visits_aggregates.total_heads_covered).toBe(4200);
  });
});
