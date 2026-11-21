import fs from "node:fs";
import path from "node:path";
import { toYaml } from "./yaml-serializer";
import {
  ApiClientSchema,
  ApiHoldingSchema,
  ApiHerdSchema,
  ApiHerdCountMovementSchema,
  ApiFieldVisitSchema,
  ApiCatalogItemSchema,
  ApiBranchInventoryAvailabilitySchema,
  ApiInvoiceSummarySchema,
  ApiReceiptSummarySchema,
  ApiReportResponseSchema,
  ApiAppointmentSchema,
  ApiPatientSchema,
  ApiSoapNoteSchema,
} from "../apps/web/lib/compat/openvpm/schema";

// --- Saudi Market Mock Fixtures (validated against Zod schemas) ---------------

export const MOCK_CLIENT = {
  id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
  first_name: "فهد",
  last_name: "الدوسري",
  email: "fahad.aldosari@example.sa",
  phone: "+966501234567",
  address: "طريق الخرج، المخطط 44",
  city: "الخرج",
  state: "منطقة الرياض",
  zip: "11942",
  preferred_contact_method: "phone",
  national_id: "1089234567",
  commercial_registration: null,
  breeder_type: "individual" as const,
  agricultural_registry_number: "MEWA-AGRI-998811",
  notes: "مربي إبل متميز - قطيع المجاهيم الأصيلة",
  created_at: "2026-01-15T08:30:00.000Z",
  updated_at: "2026-03-01T10:00:00.000Z",
};

export const MOCK_HOLDING = {
  id: "b2c3d4e5-f6a1-4b2c-9d3e-4f5a6b7c8d9e",
  client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
  name: "حيازة الخرج النموذجية للإبل",
  holding_number: "MEWA-HOLD-104928",
  region: "منطقة الرياض",
  city: "الخرج",
  address: "طريق حرض، المخطط الزراعي 44",
  latitude: 24.15,
  longitude: 47.3167,
  contact_name: "الشيخ فهد الدوسري",
  contact_phone: "+966501234567",
  is_primary: true,
  notes: "حيازة زراعية مرخصة من وزارة البيئة والمياه والزراعة لتربية سلالات المجاهيم",
  created_at: "2026-01-20T09:00:00.000Z",
  updated_at: "2026-03-01T10:00:00.000Z",
};

export const MOCK_HERD = {
  id: "c3d4e5f6-a1b2-4c3d-ae4f-5a6b7c8d9e0f",
  holding_id: "b2c3d4e5-f6a1-4b2c-9d3e-4f5a6b7c8d9e",
  client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
  name: "قطيع إبل المجاهيم الأصيل",
  species: "camelid" as const,
  purpose: "beauty" as const,
  age_group: "بالغ ومنتج",
  current_count: 85,
  status: "active" as const,
  archived_at: null,
  notes: "قطيع مخصص لمزاين الإبل ومهرجان الملك عبدالعزيز",
  created_at: "2026-01-25T11:00:00.000Z",
  updated_at: "2026-03-01T10:00:00.000Z",
};

export const MOCK_HERD_MOVEMENT = {
  id: "d4e5f6a1-b2c3-4d4e-bf5a-6b7c8d9e0f1a",
  herd_id: "c3d4e5f6-a1b2-4c3d-ae4f-5a6b7c8d9e0f",
  movement_type: "birth" as const,
  delta: 4,
  head_count_after: 85,
  reason: "ولادة موسمية (حيران جديدة في حيازة الخرج)",
  date: "2026-03-01T10:00:00.000Z",
  notes: "4 حيران بصحة ممتازة تحت إشراف الطبيب الميداني",
  created_at: "2026-03-01T10:00:00.000Z",
};

export const MOCK_APPOINTMENT = {
  id: "66666666-7777-8888-9999-000000000000",
  start_time: "2026-03-01T09:00:00+03:00",
  end_time: "2026-03-01T09:30:00+03:00",
  status: "scheduled" as const,
  client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
  patient_id: "77777777-8888-9999-0000-111111111111",
  doctor_id: "99999999-8888-7777-6666-555555555555",
  type_id: null,
  room_id: null,
  location_id: "11111111-2222-3333-4444-555555555555",
  notes: "فحص بيطري عام في العيادة",
  created_at: "2026-02-28T14:00:00.000Z",
  updated_at: "2026-02-28T14:00:00.000Z",
};

export const MOCK_FIELD_VISIT = {
  id: "e5f6a1b2-c3d4-4e5f-c01b-7c8d9e0f1a2b",
  client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
  holding_id: "b2c3d4e5-f6a1-4b2c-9d3e-4f5a6b7c8d9e",
  herd_id: "c3d4e5f6-a1b2-4c3d-ae4f-5a6b7c8d9e0f",
  patient_id: null,
  doctor_id: "99999999-8888-7777-6666-555555555555",
  appointment_id: null,
  location_id: "11111111-2222-3333-4444-555555555555",
  location_name: "فرع الرياض وعيادة الخرج الميدانية",
  scheduled_start_time: "2026-03-05T09:00:00+03:00",
  scheduled_end_time: "2026-03-05T12:00:00+03:00",
  actual_start_time: null,
  actual_end_time: null,
  stage_status: "scheduled" as const,
  clinical_status: "draft" as const,
  billing_status: "pending" as const,
  invoice_id: null,
  head_count_covered: 85,
  herd_snapshot_count: 85,
  notes: "فحص دوري وتطعيم لقطيع المجاهيم في حيازة الخرج",
  findings: "القطيع بحالة ممتازة وخالٍ من أعراض التسمم المعوي",
  individual_animal_ids: ["SA-CAMEL-009281"],
  created_at: "2026-03-01T08:00:00.000Z",
  updated_at: "2026-03-01T08:00:00.000Z",
};

export const MOCK_CATALOG_ITEM = {
  id: "f6a1b2c3-d4e5-4f6a-d12c-8d9e0f1a2b3c",
  item_type: "service" as const,
  name: "Field Livestock Preventive Examination",
  name_ar: "فحص وقائي ميداني لقطيع الإبل والماشية",
  description: "Comprehensive on-site herd health evaluation and preventive inspection",
  description_ar: "تقييم سريري شامل لحالة القطيع الصحية في الحيازة",
  sku: "SRV-FIELD-CAMEL-01",
  barcode: null,
  category: "خدمات بيطرية ميدانية",
  sale_price: 350,
  cost_price: 100,
  currency: "SAR" as const,
  taxable: true,
  tax_category: "standard_15" as const,
  tax_rate: 0.15,
  is_tax_inclusive: false,
  status: "active" as const,
  inventory_tracked: false,
  stock_quantity: 0,
  reorder_point: null,
  sale_unit: "herd",
  location_id: "11111111-2222-3333-4444-555555555555",
  created_at: "2026-02-01T08:00:00.000Z",
  updated_at: "2026-02-01T08:00:00.000Z",
};

export const MOCK_INVENTORY_AVAILABILITY = {
  branch_id: "11111111-2222-3333-4444-555555555555",
  location_name: "فرع الرياض الرئيسي وعيادة الخرج الميدانية",
  product_id: "22222222-3333-4444-5555-666666666666",
  sku: "VET-MED-OXY-20",
  name: "Oxytetracycline 20% Long Acting 100ml",
  name_ar: "أوكسي تتراسيكلين 20% طويل المفعول 100 مل",
  available_quantity: 140,
  reorder_point: 30,
  batches: [
    {
      id: "33333333-4444-5555-6666-777777777777",
      batch_id: "33333333-4444-5555-6666-777777777777",
      batch_number: "B-OXY-2026-01",
      expiration_date: "2027-06-30",
      quantity: 90,
      stock_quantity: 90,
      status: "active",
      cost_price: 45,
    },
  ],
};

export const MOCK_INVOICE_SUMMARY = {
  id: "44444444-5555-6666-7777-888888888888",
  invoice_number: "INV-2026-0042",
  client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
  client_name: "الشيخ فهد الدوسري",
  status: "paid" as const,
  issue_date: "2026-03-01T11:30:00+03:00",
  due_date: "2026-03-01T11:30:00+03:00",
  currency: "SAR" as const,
  subtotal: 500,
  tax: 75,
  tax_rate: 0.15,
  total: 575,
  paid_amount: 575,
  remaining_balance: 0,
  zatca_status: "reported" as const,
  zatca_compliance_status: "reported",
  receipt_url: "https://api.openvpm.com/api/v1/billing/invoices/44444444-5555-6666-7777-888888888888/receipt",
  created_at: "2026-03-01T11:30:00.000Z",
  updated_at: "2026-03-01T11:35:00.000Z",
};

export const MOCK_RECEIPT = {
  id: "55555555-6666-7777-8888-999999999999",
  receipt_number: "REC-2026-0042",
  invoice_id: "44444444-5555-6666-7777-888888888888",
  invoice_number: "INV-2026-0042",
  client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
  payment_method: "debit_card" as const,
  amount: 575,
  currency: "SAR" as const,
  tax: 75,
  zatca_status: "reported" as const,
  receipt_url: "https://api.openvpm.com/api/v1/billing/invoices/44444444-5555-6666-7777-888888888888/receipt",
  receipt_url_expires_at: "2026-04-01T00:00:00.000Z",
  transaction_ref: "MADA-TX-99881122",
  received_at: "2026-03-01T11:32:00+03:00",
  created_at: "2026-03-01T11:32:00.000Z",
};

export const MOCK_REPORT = {
  date_range: {
    start_date: "2026-03-01",
    end_date: "2026-03-31",
    timezone: "Asia/Riyadh" as const,
  },
  financial_summary: {
    currency: "SAR" as const,
    total_revenue: 143750,
    total_invoiced: 155000,
    total_collected: 143750,
    total_tax: 18750,
    total_outstanding: 11250,
    invoice_count: 168,
  },
  inventory_valuation: {
    currency: "SAR" as const,
    total_valuation: 485200,
    total_items_count: 320,
    total_batches_count: 540,
    low_stock_items_count: 14,
    expired_items_count: 0,
  },
  field_visits_aggregates: {
    total_visits: 42,
    completed_visits: 38,
    cancelled_visits: 1,
    scheduled_visits: 3,
    total_heads_covered: 3570,
    average_heads_per_visit: 93.9,
  },
  generated_at: "2026-03-31T23:59:59.000Z",
};

export const MOCK_PATIENT = {
  id: "77777777-8888-9999-0000-111111111111",
  client_id: "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
  name: "ظبيان",
  species: "horse" as const,
  breed: "خيل عربي أصيل",
  sex: "male" as const,
  neutered: false,
  date_of_birth: "2022-04-10",
  color: "أشقر",
  microchip_number: "982000192837465",
  status: "active" as const,
  created_at: "2026-01-10T12:00:00.000Z",
  updated_at: "2026-01-10T12:00:00.000Z",
};

export const MOCK_SOAP_NOTE = {
  id: "88888888-9999-0000-1111-222222222222",
  patient_id: "77777777-8888-9999-0000-111111111111",
  appointment_id: "66666666-7777-8888-9999-000000000000",
  author_id: "99999999-8888-7777-6666-555555555555",
  subjective: "فحص دوري للخيل ظبيان، المربي يطلب فحص حوافر وتأكيد موعد التطعيم",
  objective: "درجة الحرارة: 38.0 مئوية، النبض: 36، التنفس: 12، لا توجد عرج أو التهابات",
  assessment: "الحالة العامة ممتازة، جاهز للمشاركة في فعاليات القدرة والتحمل",
  plan: "إعطاء تطعيم الإنفلونزا والتيتانوس، وإعادة الفحص بعد 6 أشهر",
  source: "scribenote",
  created_at: "2026-03-01T09:25:00.000Z",
  updated_at: "2026-03-01T09:25:00.000Z",
};

// Verify all mocks
ApiClientSchema.parse(MOCK_CLIENT);
ApiHoldingSchema.parse(MOCK_HOLDING);
ApiHerdSchema.parse(MOCK_HERD);
ApiHerdCountMovementSchema.parse(MOCK_HERD_MOVEMENT);
ApiAppointmentSchema.parse(MOCK_APPOINTMENT);
ApiFieldVisitSchema.parse(MOCK_FIELD_VISIT);
ApiCatalogItemSchema.parse(MOCK_CATALOG_ITEM);
ApiBranchInventoryAvailabilitySchema.parse(MOCK_INVENTORY_AVAILABILITY);
ApiInvoiceSummarySchema.parse(MOCK_INVOICE_SUMMARY);
ApiReceiptSummarySchema.parse(MOCK_RECEIPT);
ApiReportResponseSchema.parse(MOCK_REPORT);
ApiPatientSchema.parse(MOCK_PATIENT);
ApiSoapNoteSchema.parse(MOCK_SOAP_NOTE);

console.log("Verified all Zod mock examples successfully!");
