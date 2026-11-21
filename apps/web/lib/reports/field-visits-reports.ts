/**
 * Clinical Visits, Field Visits, Herd Services, Examinations & Lab Orders Report Engine
 *
 * Implements:
 * 1. Multi-dimensional querying and aggregation across:
 *    - fieldVisits & fieldVisitItems (packages/db/schema/field-visits.ts)
 *    - herds & holdings (packages/db/schema/herds.ts)
 *    - labOrders, labOrderItems & labOrderSpecimens (packages/db/schema/lab-orders.ts)
 *    - appointments (packages/db/schema/scheduling.ts)
 * 2. Grouping and Filtering by:
 *    - Branch / Location (locationId)
 *    - Attending Veterinarian / Doctor (doctorId / users.id)
 *    - Date range (Asia/Riyadh day boundaries: [start_of_day, start_of_next_day))
 *    - Herd / Species (ovine, caprine, camelid, bovine, equine, poultry, etc., holdingId)
 * 3. Crucial Domain Separation:
 *    - Distinct Visit Count (total visits, completed, in-progress, cancelled, appointment encounters)
 *    - Head Count Covered (distinct animal heads examined, strictly separating group examinations from single visits)
 *    - Explicit 0 vs uncounted null head count distinction
 *    - Non-inflating multi-line service handling (40 sheep receiving 2 procedures = 40 animals, not 80)
 *    - Services and Lab Exams breakdown (item counts, quantities, halala integers, SAR formatted)
 * 4. Transparent Filter Meanings & Domain Metric Definitions in Payload Metadata
 */

import { z } from "zod";
import {
  eq,
  and,
  gte,
  lt,
  isNull,
  sql,
  inArray,
  desc,
  type SQL,
} from "drizzle-orm";
import type { Database } from "@openpims/db/client";
import {
  fieldVisits,
  fieldVisitItems,
  herds,
  holdings,
  labOrders,
  labOrderItems,
  labOrderSpecimens,
  appointments,
  users,
  locations,
  clients,
  patients,
  herdSpeciesEnum,
  appointmentStatusEnum,
  type FieldVisitStageStatus,
  type FieldVisitClinicalStatus,
  type FieldVisitBillingStatus,
  type FieldVisitItemType,
  type FieldVisitItemStatus,
  type LabOrderStatus,
  type LabOrderPriority,
  type LabSource,
  type LabSpecimenStatus,
} from "@openpims/db";

export type HerdSpecies = (typeof herdSpeciesEnum.enumValues)[number];
export type AppointmentStatus =
  (typeof appointmentStatusEnum.enumValues)[number];
import {
  resolveReportDateRange,
  validateReportDateRangeInput,
  type ResolvedReportDateRange,
  type ReportDateRangeInput,
} from "@/lib/reports/date-range";
import { formatDateInputForTimeZone } from "@/lib/date-input";
import { halalasToSar, formatSar } from "@/lib/billing/saudi-tax";
import { normalizeHeadCount } from "@/lib/field-visits/headcount";

// ============================================================================
// Constants & Labels
// ============================================================================

export const DEFAULT_REPORT_TIMEZONE = "Asia/Riyadh";

export const SPECIES_LABELS: Record<string, { en: string; ar: string }> = {
  camelid: { en: "Camelid (Camels)", ar: "إبل" },
  ovine: { en: "Ovine (Sheep)", ar: "ضأن" },
  caprine: { en: "Caprine (Goats)", ar: "ماعز" },
  bovine: { en: "Bovine (Cattle)", ar: "أبقار" },
  equine: { en: "Equine (Horses)", ar: "خيل" },
  poultry: { en: "Poultry", ar: "دواجن" },
  canine: { en: "Canine (Dogs)", ar: "كلاب" },
  feline: { en: "Feline (Cats)", ar: "قطط" },
  avian: { en: "Avian (Birds)", ar: "طيور" },
  rabbit: { en: "Rabbit", ar: "أرانب" },
  reptile: { en: "Reptile", ar: "زواحف" },
  other: { en: "Other Species", ar: "فصائل أخرى" },
  unspecified: { en: "Unspecified", ar: "غير محدد" },
};

export const ITEM_TYPE_LABELS: Record<
  FieldVisitItemType,
  { en: string; ar: string }
> = {
  service: { en: "Clinical / Field Service", ar: "خدمة علاجية / ميدانية" },
  examination: { en: "Physical / Herd Examination", ar: "فحص سريري / قطيع" },
  test: { en: "Diagnostic / Field Test", ar: "اختبار تشخيصي / ميداني" },
  consumable: { en: "Medication / Consumable", ar: "أدوية ومستهلكات" },
};

export const STAGE_STATUS_LABELS: Record<
  FieldVisitStageStatus,
  { en: string; ar: string }
> = {
  scheduled: { en: "Scheduled", ar: "مجدولة" },
  in_progress: { en: "In Progress", ar: "قيد التنفيذ" },
  completed: { en: "Completed", ar: "مكتملة" },
  cancelled: { en: "Cancelled", ar: "ملغاة" },
};

// ============================================================================
// Input Validation Schemas
// ============================================================================

export const fieldVisitsReportInputSchema = z
  .object({
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    locationId: z.string().nullable().optional(),
    doctorId: z.string().nullable().optional(),
    species: z
      .enum([
        "ovine",
        "caprine",
        "camelid",
        "bovine",
        "poultry",
        "equine",
        "other",
      ])
      .nullable()
      .optional(),
    holdingId: z.string().nullable().optional(),
    herdId: z.string().nullable().optional(),
    stageStatus: z
      .enum(["scheduled", "in_progress", "completed", "cancelled"])
      .nullable()
      .optional(),
    clinicalStatus: z
      .enum(["draft", "finalized", "amended"])
      .nullable()
      .optional(),
    billingStatus: z
      .enum(["pending", "invoiced", "paid", "exempt"])
      .nullable()
      .optional(),
    timeZone: z.string().optional(),
  })
  .optional();

export type FieldVisitsReportFilter = z.infer<
  typeof fieldVisitsReportInputSchema
>;

export type FieldVisitsReportInput = NonNullable<FieldVisitsReportFilter> & {
  practiceId: string;
};

// ============================================================================
// Raw Record Types (for Pure Engine & Testability)
// ============================================================================

export interface RawFieldVisitRecord {
  id: string;
  practiceId: string;
  locationId: string | null;
  locationName: string | null;
  doctorId: string | null;
  doctorName: string | null;
  clientId: string;
  clientName?: string | null;
  patientId: string | null;
  patientName?: string | null;
  herdId: string | null;
  herdName?: string | null;
  holdingId: string | null;
  holdingName?: string | null;
  holdingNumber?: string | null;
  holdingRegion?: string | null;
  species: string | null;
  appointmentId: string | null;
  scheduledStartTime: Date | string | null;
  scheduledEndTime?: Date | string | null;
  actualStartTime: Date | string | null;
  actualEndTime?: Date | string | null;
  createdAt: Date | string;
  stageStatus: FieldVisitStageStatus;
  clinicalStatus: FieldVisitClinicalStatus;
  billingStatus: FieldVisitBillingStatus;
  headCountCovered: number | null;
  herdSnapshotCount: number | null;
  notes?: string | null;
  items?: RawFieldVisitItemRecord[];
  labOrders?: RawLabOrderRecord[];
}

export interface RawFieldVisitItemRecord {
  id: string;
  fieldVisitId: string;
  itemType: FieldVisitItemType;
  serviceId: string | null;
  catalogItemId: string | null;
  productId: string | null;
  name: string;
  headCountCovered: number | null;
  quantity: number;
  unitPriceCents: number;
  totalPriceCents: number;
  status: FieldVisitItemStatus;
  inventoryDeducted?: boolean;
}

export interface RawLabOrderRecord {
  id: string;
  orderNumber: string;
  fieldVisitId: string | null;
  appointmentId: string | null;
  patientId: string | null;
  herdId: string | null;
  holdingId: string | null;
  locationId?: string | null;
  orderedBy: string;
  orderedByName?: string | null;
  orderedAt: Date | string;
  status: LabOrderStatus;
  priority: LabOrderPriority;
  labSource: LabSource;
  billed: boolean;
  species?: string | null;
  items?: RawLabOrderItemRecord[];
  specimens?: RawLabOrderSpecimenRecord[];
}

export interface RawLabOrderItemRecord {
  id: string;
  labOrderId: string;
  testName: string;
  testCode: string | null;
  quantity: number;
  unitPriceHalalas: number;
  totalPriceHalalas: number;
  status: LabOrderStatus;
  billed: boolean;
}

export interface RawLabOrderSpecimenRecord {
  id: string;
  labOrderId: string;
  specimenType: string;
  sampleCount: number;
  status: LabSpecimenStatus;
}

export interface RawAppointmentRecord {
  id: string;
  locationId: string | null;
  locationName?: string | null;
  doctorId: string | null;
  doctorName?: string | null;
  patientId: string | null;
  clientId: string | null;
  startTime: Date | string;
  endTime: Date | string;
  status: AppointmentStatus;
  origin?: string;
}

export interface FieldVisitsRawDataset {
  practiceId: string;
  visits: RawFieldVisitRecord[];
  items: RawFieldVisitItemRecord[];
  labOrders: RawLabOrderRecord[];
  labOrderItems: RawLabOrderItemRecord[];
  labOrderSpecimens: RawLabOrderSpecimenRecord[];
  appointments: RawAppointmentRecord[];
}

// ============================================================================
// Output Payload Interfaces
// ============================================================================

export interface FieldVisitsReportPayload {
  summary: {
    visitCount: number;
    completedVisits: number;
    inProgressVisits: number;
    scheduledVisits: number;
    cancelledVisits: number;
    clinicalFinalizedVisits: number;
    clinicalDraftVisits: number;
    clinicalAmendedVisits: number;
    billingInvoicedVisits: number;
    billingPaidVisits: number;
    billingPendingVisits: number;
    billingExemptVisits: number;
    linkedAppointmentCount: number;
    standaloneVisitCount: number;
    appointmentVisitsCount: number;
    totalCombinedVisits: number;
  };

  headCount: {
    totalHeadCountCovered: number;
    groupExaminationHeadCount: number;
    singleVisitHeadCount: number;
    groupExaminationVisitCount: number;
    singleVisitCount: number;
    uncountedVisitCount: number;
    zeroHeadVisitCount: number;
    averageHeadsPerVisit: number;
    averageHeadsPerGroupVisit: number;
    maxHeadsInSingleVisit: number;
    totalProcedureHeadTreatments: number;
  };

  services: {
    totalCount: number;
    executedCount: number;
    cancelledCount: number;
    totalBilledHalalas: number;
    totalBilledSar: string;
    byItemType: Record<
      FieldVisitItemType,
      {
        itemType: FieldVisitItemType;
        labelEn: string;
        labelAr: string;
        count: number;
        executedCount: number;
        cancelledCount: number;
        totalQuantity: number;
        totalHeadCountCovered: number;
        totalBilledHalalas: number;
        totalBilledSar: string;
      }
    >;
    topServices: Array<{
      serviceName: string;
      itemType: FieldVisitItemType;
      executionCount: number;
      distinctVisitCount: number;
      totalHeadCountCovered: number;
      totalQuantity: number;
      totalBilledHalalas: number;
      totalBilledSar: string;
    }>;
  };

  labOrders: {
    totalOrders: number;
    linkedToFieldVisitsCount: number;
    linkedToAppointmentsCount: number;
    standaloneCount: number;
    billedOrdersCount: number;
    unbilledOrdersCount: number;
    overdueCount: number;
    totalTestsCount: number;
    totalBilledHalalas: number;
    totalBilledSar: string;
    byStatus: Record<string, number>;
    byPriority: Record<string, number>;
    bySource: Record<string, number>;
    topTests: Array<{
      testName: string;
      testCode: string | null;
      orderCount: number;
      billedCount: number;
      totalQuantity: number;
      totalBilledHalalas: number;
      totalBilledSar: string;
    }>;
    specimens: Array<{
      specimenType: string;
      sampleCount: number;
    }>;
  };

  bySpecies: Array<{
    species: string;
    speciesLabelEn: string;
    speciesLabelAr: string;
    visitCount: number;
    headCountCovered: number;
    groupExamCount: number;
    singleVisitCount: number;
    serviceExecutionCount: number;
    labOrderCount: number;
    totalBilledHalalas: number;
    totalBilledSar: string;
    percentageOfTotalHeads: number;
  }>;

  byLocation: Array<{
    locationId: string;
    locationName: string;
    visitCount: number;
    completedVisits: number;
    headCountCovered: number;
    groupExamCount: number;
    singleVisitCount: number;
    serviceCount: number;
    labOrderCount: number;
    totalBilledHalalas: number;
    totalBilledSar: string;
  }>;

  byDoctor: Array<{
    doctorId: string;
    doctorName: string;
    visitCount: number;
    completedVisits: number;
    headCountCovered: number;
    groupExamCount: number;
    singleVisitCount: number;
    serviceCount: number;
    labOrderCount: number;
    totalBilledHalalas: number;
    totalBilledSar: string;
  }>;

  byHolding: Array<{
    holdingId: string;
    holdingName: string;
    holdingNumber: string | null;
    region: string | null;
    visitCount: number;
    headCountCovered: number;
    speciesList: string[];
    totalBilledHalalas: number;
    totalBilledSar: string;
  }>;

  dailyTrend: Array<{
    date: string;
    visitCount: number;
    headCountCovered: number;
    serviceCount: number;
    labOrderCount: number;
    billedHalalas: number;
    billedSar: string;
  }>;

  metadata: {
    generatedAt: string;
    timeZone: string;
    range: {
      startDate: string;
      endDate: string;
      days: number;
      startUtc: string;
      endUtcExclusive: string;
    };
    appliedFilters: {
      locationId: string | null;
      doctorId: string | null;
      species: string | null;
      holdingId: string | null;
      herdId: string | null;
      stageStatus: string | null;
      clinicalStatus: string | null;
      billingStatus: string | null;
    };
    filterDescriptions: Record<string, string>;
    metricDefinitions: Record<string, string>;
    headCountDistinctionGuide: {
      explanation: string;
      visitCountVsHeadCount: string;
      groupVsSingle: string;
      multiItemSameGroupHandling: string;
    };
  };
}

// ============================================================================
// Pure Calculation Engine (Deterministic & Fully Unit Testable)
// ============================================================================

export function calculateFieldVisitsReport(
  rawData: FieldVisitsRawDataset,
  range: ResolvedReportDateRange,
  appliedFilters: FieldVisitsReportFilter = {},
): FieldVisitsReportPayload {
  const timeZone = range.timeZone ?? DEFAULT_REPORT_TIMEZONE;

  // 1. Map items by fieldVisitId
  const itemsByVisit = new Map<string, RawFieldVisitItemRecord[]>();
  for (const item of rawData.items) {
    const list = itemsByVisit.get(item.fieldVisitId) || [];
    list.push(item);
    itemsByVisit.set(item.fieldVisitId, list);
  }

  // 2. Map lab items & specimens by labOrderId
  const labItemsByOrder = new Map<string, RawLabOrderItemRecord[]>();
  for (const li of rawData.labOrderItems) {
    const list = labItemsByOrder.get(li.labOrderId) || [];
    list.push(li);
    labItemsByOrder.set(li.labOrderId, list);
  }

  const specimensByOrder = new Map<string, RawLabOrderSpecimenRecord[]>();
  for (const spec of rawData.labOrderSpecimens) {
    const list = specimensByOrder.get(spec.labOrderId) || [];
    list.push(spec);
    specimensByOrder.set(spec.labOrderId, list);
  }

  // Attach items to visits and lab orders if not attached
  const visits = rawData.visits.map((v) => ({
    ...v,
    items: v.items ?? itemsByVisit.get(v.id) ?? [],
  }));

  const labOrdersList = rawData.labOrders.map((lo) => ({
    ...lo,
    items: lo.items ?? labItemsByOrder.get(lo.id) ?? [],
    specimens: lo.specimens ?? specimensByOrder.get(lo.id) ?? [],
  }));

  // 3. Summary metrics initialization
  let completedVisits = 0;
  let inProgressVisits = 0;
  let scheduledVisits = 0;
  let cancelledVisits = 0;

  let clinicalFinalizedVisits = 0;
  let clinicalDraftVisits = 0;
  let clinicalAmendedVisits = 0;

  let billingInvoicedVisits = 0;
  let billingPaidVisits = 0;
  let billingPendingVisits = 0;
  let billingExemptVisits = 0;

  let linkedAppointmentCount = 0;
  let standaloneVisitCount = 0;

  // 4. Head count metrics
  let totalHeadCountCovered = 0;
  let groupExaminationHeadCount = 0;
  let singleVisitHeadCount = 0;
  let groupExaminationVisitCount = 0;
  let singleVisitCount = 0;
  let uncountedVisitCount = 0;
  let zeroHeadVisitCount = 0;
  let maxHeadsInSingleVisit = 0;
  let totalProcedureHeadTreatments = 0;

  // 5. Breakdowns accumulators
  const speciesMap = new Map<
    string,
    {
      visitCount: number;
      headCountCovered: number;
      groupExamCount: number;
      singleVisitCount: number;
      serviceExecutionCount: number;
      labOrderCount: number;
      totalBilledHalalas: number;
    }
  >();

  const locationMap = new Map<
    string,
    {
      locationName: string;
      visitCount: number;
      completedVisits: number;
      headCountCovered: number;
      groupExamCount: number;
      singleVisitCount: number;
      serviceCount: number;
      labOrderCount: number;
      totalBilledHalalas: number;
    }
  >();

  const doctorMap = new Map<
    string,
    {
      doctorName: string;
      visitCount: number;
      completedVisits: number;
      headCountCovered: number;
      groupExamCount: number;
      singleVisitCount: number;
      serviceCount: number;
      labOrderCount: number;
      totalBilledHalalas: number;
    }
  >();

  const holdingMap = new Map<
    string,
    {
      holdingName: string;
      holdingNumber: string | null;
      region: string | null;
      visitCount: number;
      headCountCovered: number;
      speciesSet: Set<string>;
      totalBilledHalalas: number;
    }
  >();

  // Daily map: date string (YYYY-MM-DD) -> counts
  const dailyMap = new Map<
    string,
    {
      visitCount: number;
      headCountCovered: number;
      serviceCount: number;
      labOrderCount: number;
      billedHalalas: number;
    }
  >();

  // Service item metrics
  let totalServicesCount = 0;
  let executedServicesCount = 0;
  let cancelledServicesCount = 0;
  let totalServiceBilledHalalas = 0;

  const itemTypeMap: Record<
    FieldVisitItemType,
    {
      count: number;
      executedCount: number;
      cancelledCount: number;
      totalQuantity: number;
      totalHeadCountCovered: number;
      totalBilledHalalas: number;
    }
  > = {
    service: {
      count: 0,
      executedCount: 0,
      cancelledCount: 0,
      totalQuantity: 0,
      totalHeadCountCovered: 0,
      totalBilledHalalas: 0,
    },
    examination: {
      count: 0,
      executedCount: 0,
      cancelledCount: 0,
      totalQuantity: 0,
      totalHeadCountCovered: 0,
      totalBilledHalalas: 0,
    },
    test: {
      count: 0,
      executedCount: 0,
      cancelledCount: 0,
      totalQuantity: 0,
      totalHeadCountCovered: 0,
      totalBilledHalalas: 0,
    },
    consumable: {
      count: 0,
      executedCount: 0,
      cancelledCount: 0,
      totalQuantity: 0,
      totalHeadCountCovered: 0,
      totalBilledHalalas: 0,
    },
  };

  const topServicesMap = new Map<
    string,
    {
      serviceName: string;
      itemType: FieldVisitItemType;
      executionCount: number;
      distinctVisits: Set<string>;
      totalHeadCountCovered: number;
      totalQuantity: number;
      totalBilledHalalas: number;
    }
  >();

  // Process visits
  for (const visit of visits) {
    // Stage status
    if (visit.stageStatus === "completed") completedVisits++;
    else if (visit.stageStatus === "in_progress") inProgressVisits++;
    else if (visit.stageStatus === "scheduled") scheduledVisits++;
    else if (visit.stageStatus === "cancelled") cancelledVisits++;

    // Clinical status
    if (visit.clinicalStatus === "finalized") clinicalFinalizedVisits++;
    else if (visit.clinicalStatus === "draft") clinicalDraftVisits++;
    else if (visit.clinicalStatus === "amended") clinicalAmendedVisits++;

    // Billing status
    if (visit.billingStatus === "invoiced") billingInvoicedVisits++;
    else if (visit.billingStatus === "paid") billingPaidVisits++;
    else if (visit.billingStatus === "pending") billingPendingVisits++;
    else if (visit.billingStatus === "exempt") billingExemptVisits++;

    // Appointment linkage
    if (visit.appointmentId) {
      linkedAppointmentCount++;
    } else {
      standaloneVisitCount++;
    }

    // Cancelled visits are tracked in summary, but no clinical examination took place
    if (visit.stageStatus === "cancelled") {
      const speciesKey = (visit.species || "unspecified").toLowerCase();
      const speciesAcc = speciesMap.get(speciesKey) || {
        visitCount: 0,
        headCountCovered: 0,
        groupExamCount: 0,
        singleVisitCount: 0,
        serviceExecutionCount: 0,
        labOrderCount: 0,
        totalBilledHalalas: 0,
      };
      speciesAcc.visitCount++;
      speciesMap.set(speciesKey, speciesAcc);

      const locId = visit.locationId || "unassigned-location";
      const locAcc = locationMap.get(locId) || {
        locationName: visit.locationName || "Main Clinic / Unassigned",
        visitCount: 0,
        completedVisits: 0,
        headCountCovered: 0,
        groupExamCount: 0,
        singleVisitCount: 0,
        serviceCount: 0,
        labOrderCount: 0,
        totalBilledHalalas: 0,
      };
      locAcc.visitCount++;
      locationMap.set(locId, locAcc);

      const docId = visit.doctorId || "unassigned-doctor";
      const docAcc = doctorMap.get(docId) || {
        doctorName: visit.doctorName || "Unassigned Veterinarian",
        visitCount: 0,
        completedVisits: 0,
        headCountCovered: 0,
        groupExamCount: 0,
        singleVisitCount: 0,
        serviceCount: 0,
        labOrderCount: 0,
        totalBilledHalalas: 0,
      };
      docAcc.visitCount++;
      doctorMap.set(docId, docAcc);

      if (visit.holdingId) {
        const holdAcc = holdingMap.get(visit.holdingId) || {
          holdingName: visit.holdingName || "Holding Facility",
          holdingNumber: visit.holdingNumber ?? null,
          region: visit.holdingRegion ?? null,
          visitCount: 0,
          headCountCovered: 0,
          speciesSet: new Set<string>(),
          totalBilledHalalas: 0,
        };
        holdAcc.visitCount++;
        holdingMap.set(visit.holdingId, holdAcc);
      }
      continue;
    }

    // Classification: Group Examination vs Single Visit
    const hasHerd = Boolean(visit.herdId);
    const rawHead = normalizeHeadCount(visit.headCountCovered);
    const hasMultipleHeads = rawHead !== null && rawHead > 1;

    const isGroupExam = hasHerd || hasMultipleHeads;
    const isSingle = !isGroupExam;

    let visitEffectiveHeads = 0;
    if (rawHead === null) {
      uncountedVisitCount++;
      if (isSingle) {
        // Single patient encounter defaults to 1 head covered
        visitEffectiveHeads = 1;
        singleVisitHeadCount += 1;
        totalHeadCountCovered += 1;
        singleVisitCount++;
      } else if (isGroupExam) {
        groupExaminationVisitCount++;
      }
    } else if (rawHead === 0) {
      zeroHeadVisitCount++;
      if (isGroupExam) groupExaminationVisitCount++;
      else singleVisitCount++;
    } else {
      // rawHead > 0
      visitEffectiveHeads = rawHead;
      totalHeadCountCovered += rawHead;
      if (rawHead > maxHeadsInSingleVisit) {
        maxHeadsInSingleVisit = rawHead;
      }

      if (isGroupExam) {
        groupExaminationHeadCount += rawHead;
        groupExaminationVisitCount++;
      } else {
        singleVisitHeadCount += rawHead;
        singleVisitCount++;
      }
    }

    // Species resolution
    const speciesKey = (visit.species || "unspecified").toLowerCase();
    const speciesAcc = speciesMap.get(speciesKey) || {
      visitCount: 0,
      headCountCovered: 0,
      groupExamCount: 0,
      singleVisitCount: 0,
      serviceExecutionCount: 0,
      labOrderCount: 0,
      totalBilledHalalas: 0,
    };
    speciesAcc.visitCount++;
    speciesAcc.headCountCovered += visitEffectiveHeads;
    if (isGroupExam) speciesAcc.groupExamCount++;
    if (isSingle) speciesAcc.singleVisitCount++;
    speciesMap.set(speciesKey, speciesAcc);

    // Location resolution
    const locId = visit.locationId || "unassigned-location";
    const locName = visit.locationName || "Main Clinic / Unassigned";
    const locAcc = locationMap.get(locId) || {
      locationName: locName,
      visitCount: 0,
      completedVisits: 0,
      headCountCovered: 0,
      groupExamCount: 0,
      singleVisitCount: 0,
      serviceCount: 0,
      labOrderCount: 0,
      totalBilledHalalas: 0,
    };
    locAcc.visitCount++;
    if (visit.stageStatus === "completed") locAcc.completedVisits++;
    locAcc.headCountCovered += visitEffectiveHeads;
    if (isGroupExam) locAcc.groupExamCount++;
    if (isSingle) locAcc.singleVisitCount++;
    locationMap.set(locId, locAcc);

    // Doctor resolution
    const docId = visit.doctorId || "unassigned-doctor";
    const docName = visit.doctorName || "Unassigned Veterinarian";
    const docAcc = doctorMap.get(docId) || {
      doctorName: docName,
      visitCount: 0,
      completedVisits: 0,
      headCountCovered: 0,
      groupExamCount: 0,
      singleVisitCount: 0,
      serviceCount: 0,
      labOrderCount: 0,
      totalBilledHalalas: 0,
    };
    docAcc.visitCount++;
    if (visit.stageStatus === "completed") docAcc.completedVisits++;
    docAcc.headCountCovered += visitEffectiveHeads;
    if (isGroupExam) docAcc.groupExamCount++;
    if (isSingle) docAcc.singleVisitCount++;
    doctorMap.set(docId, docAcc);

    // Holding resolution
    if (visit.holdingId) {
      const holdId = visit.holdingId;
      const holdName = visit.holdingName || "Holding Facility";
      const holdAcc = holdingMap.get(holdId) || {
        holdingName: holdName,
        holdingNumber: visit.holdingNumber ?? null,
        region: visit.holdingRegion ?? null,
        visitCount: 0,
        headCountCovered: 0,
        speciesSet: new Set<string>(),
        totalBilledHalalas: 0,
      };
      holdAcc.visitCount++;
      holdAcc.headCountCovered += visitEffectiveHeads;
      if (speciesKey !== "unspecified") {
        holdAcc.speciesSet.add(speciesKey);
      }
      holdingMap.set(holdId, holdAcc);
    }

    // Riyadh day resolution for daily trend
    const effectiveDate =
      visit.actualStartTime || visit.scheduledStartTime || visit.createdAt;
    const dayKey = effectiveDate
      ? formatDateInputForTimeZone(new Date(effectiveDate), timeZone)
      : null;

    let visitBilledHalalas = 0;
    let visitServiceCount = 0;

    // Process line items
    for (const item of visit.items || []) {
      totalServicesCount++;
      if (item.status === "executed") executedServicesCount++;
      if (item.status === "cancelled") cancelledServicesCount++;

      const isBillable =
        item.status !== "cancelled" &&
        visit.billingStatus !== "exempt" &&
        (item.status === "executed" ||
          visit.billingStatus === "invoiced" ||
          visit.billingStatus === "paid");
      const itemBilled = isBillable ? item.totalPriceCents : 0;

      totalServiceBilledHalalas += itemBilled;
      visitBilledHalalas += itemBilled;
      visitServiceCount++;

      const itemHead = normalizeHeadCount(item.headCountCovered) ?? 0;
      totalProcedureHeadTreatments += itemHead;

      // Type accumulator
      const typeAcc = itemTypeMap[item.itemType] || itemTypeMap.service;
      typeAcc.count++;
      if (item.status === "executed") typeAcc.executedCount++;
      if (item.status === "cancelled") typeAcc.cancelledCount++;
      typeAcc.totalQuantity += Number(item.quantity || 1);
      typeAcc.totalHeadCountCovered += itemHead;
      typeAcc.totalBilledHalalas += itemBilled;

      // Top service accumulator
      const svcKey = `${item.itemType}:${item.name.trim()}`;
      const topSvc = topServicesMap.get(svcKey) || {
        serviceName: item.name.trim(),
        itemType: item.itemType,
        executionCount: 0,
        distinctVisits: new Set<string>(),
        totalHeadCountCovered: 0,
        totalQuantity: 0,
        totalBilledHalalas: 0,
      };
      if (item.status === "executed") topSvc.executionCount++;
      topSvc.distinctVisits.add(visit.id);
      topSvc.totalHeadCountCovered += itemHead;
      topSvc.totalQuantity += Number(item.quantity || 1);
      topSvc.totalBilledHalalas += itemBilled;
      topServicesMap.set(svcKey, topSvc);
    }

    // Add service counts to species, location, doctor, holding
    speciesAcc.serviceExecutionCount += visitServiceCount;
    speciesAcc.totalBilledHalalas += visitBilledHalalas;

    locAcc.serviceCount += visitServiceCount;
    locAcc.totalBilledHalalas += visitBilledHalalas;

    docAcc.serviceCount += visitServiceCount;
    docAcc.totalBilledHalalas += visitBilledHalalas;

    if (visit.holdingId) {
      const holdAcc = holdingMap.get(visit.holdingId);
      if (holdAcc) holdAcc.totalBilledHalalas += visitBilledHalalas;
    }

    // Daily trend accumulation
    if (dayKey) {
      const daily = dailyMap.get(dayKey) || {
        visitCount: 0,
        headCountCovered: 0,
        serviceCount: 0,
        labOrderCount: 0,
        billedHalalas: 0,
      };
      daily.visitCount++;
      daily.headCountCovered += visitEffectiveHeads;
      daily.serviceCount += visitServiceCount;
      daily.billedHalalas += visitBilledHalalas;
      dailyMap.set(dayKey, daily);
    }
  }

  // 6. Process Lab Orders
  let linkedLabToFieldVisitsCount = 0;
  let linkedLabToAppointmentsCount = 0;
  let standaloneLabCount = 0;
  let billedLabOrdersCount = 0;
  let unbilledLabOrdersCount = 0;
  let overdueLabCount = 0;
  let totalLabTestsCount = 0;
  let totalLabBilledHalalas = 0;

  const labStatusCounts: Record<string, number> = {};
  const labPriorityCounts: Record<string, number> = {};
  const labSourceCounts: Record<string, number> = {};
  const labSpecimensMap = new Map<string, number>();

  const topLabTestsMap = new Map<
    string,
    {
      testName: string;
      testCode: string | null;
      orderCount: number;
      billedCount: number;
      totalQuantity: number;
      totalBilledHalalas: number;
    }
  >();

  for (const lo of labOrdersList) {
    labStatusCounts[lo.status] = (labStatusCounts[lo.status] || 0) + 1;
    labPriorityCounts[lo.priority] = (labPriorityCounts[lo.priority] || 0) + 1;
    labSourceCounts[lo.labSource] = (labSourceCounts[lo.labSource] || 0) + 1;

    if (lo.billed) billedLabOrdersCount++;
    else unbilledLabOrdersCount++;

    if (lo.fieldVisitId) linkedLabToFieldVisitsCount++;
    else if (lo.appointmentId) linkedLabToAppointmentsCount++;
    else standaloneLabCount++;

    // Species link for lab order
    if (lo.species) {
      const labSpeciesKey = lo.species.toLowerCase();
      const sAcc = speciesMap.get(labSpeciesKey);
      if (sAcc) sAcc.labOrderCount++;
    }

    // Daily trend for lab orders
    const labDayKey = lo.orderedAt
      ? formatDateInputForTimeZone(new Date(lo.orderedAt), timeZone)
      : null;

    let orderBilledHalalas = 0;
    for (const item of lo.items || []) {
      totalLabTestsCount++;
      const itemBilled = item.totalPriceHalalas || 0;
      totalLabBilledHalalas += itemBilled;
      orderBilledHalalas += itemBilled;

      const tKey = item.testCode ? item.testCode : item.testName;
      const topTest = topLabTestsMap.get(tKey) || {
        testName: item.testName,
        testCode: item.testCode,
        orderCount: 0,
        billedCount: 0,
        totalQuantity: 0,
        totalBilledHalalas: 0,
      };
      topTest.orderCount++;
      if (item.billed) topTest.billedCount++;
      topTest.totalQuantity += Number(item.quantity || 1);
      topTest.totalBilledHalalas += itemBilled;
      topLabTestsMap.set(tKey, topTest);
    }

    // Specimens
    for (const spec of lo.specimens || []) {
      const specType = spec.specimenType.trim();
      const current = labSpecimensMap.get(specType) || 0;
      labSpecimensMap.set(specType, current + Number(spec.sampleCount || 1));
    }

    if (labDayKey) {
      const daily = dailyMap.get(labDayKey) || {
        visitCount: 0,
        headCountCovered: 0,
        serviceCount: 0,
        labOrderCount: 0,
        billedHalalas: 0,
      };
      daily.labOrderCount++;
      daily.billedHalalas += orderBilledHalalas;
      dailyMap.set(labDayKey, daily);
    }
  }

  // 7. Combined Visits & Scheduling Appointments
  const totalFieldVisits = visits.length;
  const appointmentVisitsCount = rawData.appointments.length;
  // Deduplicate appointments that are already represented as field visits
  const fieldVisitAppointmentIdSet = new Set(
    visits.map((v) => v.appointmentId).filter(Boolean) as string[],
  );
  let unlinkedAppointmentsCount = 0;
  for (const app of rawData.appointments) {
    if (!fieldVisitAppointmentIdSet.has(app.id)) {
      unlinkedAppointmentsCount++;
    }
  }
  const totalCombinedVisits = totalFieldVisits + unlinkedAppointmentsCount;

  // 8. Prepare Daily Trend with Zero-Fill
  const dailyTrend: FieldVisitsReportPayload["dailyTrend"] = [];
  const startDay = new Date(`${range.startDate}T00:00:00Z`);
  const endDay = new Date(`${range.endDate}T00:00:00Z`);

  for (
    let cur = new Date(startDay);
    cur <= endDay;
    cur.setUTCDate(cur.getUTCDate() + 1)
  ) {
    const dayStr = cur.toISOString().slice(0, 10);
    const item = dailyMap.get(dayStr) || {
      visitCount: 0,
      headCountCovered: 0,
      serviceCount: 0,
      labOrderCount: 0,
      billedHalalas: 0,
    };
    dailyTrend.push({
      date: dayStr,
      visitCount: item.visitCount,
      headCountCovered: item.headCountCovered,
      serviceCount: item.serviceCount,
      labOrderCount: item.labOrderCount,
      billedHalalas: item.billedHalalas,
      billedSar: halalasToSar(item.billedHalalas),
    });
  }

  // 9. Format species breakdown
  const bySpecies: FieldVisitsReportPayload["bySpecies"] = Array.from(
    speciesMap.entries(),
  )
    .map(([spKey, acc]) => {
      const labels = SPECIES_LABELS[spKey] || {
        en: spKey.toUpperCase(),
        ar: spKey,
      };
      const pct =
        totalHeadCountCovered > 0
          ? Math.round((acc.headCountCovered / totalHeadCountCovered) * 1000) / 10
          : 0;
      return {
        species: spKey,
        speciesLabelEn: labels.en,
        speciesLabelAr: labels.ar,
        visitCount: acc.visitCount,
        headCountCovered: acc.headCountCovered,
        groupExamCount: acc.groupExamCount,
        singleVisitCount: acc.singleVisitCount,
        serviceExecutionCount: acc.serviceExecutionCount,
        labOrderCount: acc.labOrderCount,
        totalBilledHalalas: acc.totalBilledHalalas,
        totalBilledSar: halalasToSar(acc.totalBilledHalalas),
        percentageOfTotalHeads: pct,
      };
    })
    .sort((a, b) => b.headCountCovered - a.headCountCovered);

  // 10. Format location breakdown
  const byLocation: FieldVisitsReportPayload["byLocation"] = Array.from(
    locationMap.entries(),
  )
    .map(([locId, acc]) => ({
      locationId: locId,
      locationName: acc.locationName,
      visitCount: acc.visitCount,
      completedVisits: acc.completedVisits,
      headCountCovered: acc.headCountCovered,
      groupExamCount: acc.groupExamCount,
      singleVisitCount: acc.singleVisitCount,
      serviceCount: acc.serviceCount,
      labOrderCount: acc.labOrderCount,
      totalBilledHalalas: acc.totalBilledHalalas,
      totalBilledSar: halalasToSar(acc.totalBilledHalalas),
    }))
    .sort((a, b) => b.visitCount - a.visitCount);

  // 11. Format doctor breakdown
  const byDoctor: FieldVisitsReportPayload["byDoctor"] = Array.from(
    doctorMap.entries(),
  )
    .map(([docId, acc]) => ({
      doctorId: docId,
      doctorName: acc.doctorName,
      visitCount: acc.visitCount,
      completedVisits: acc.completedVisits,
      headCountCovered: acc.headCountCovered,
      groupExamCount: acc.groupExamCount,
      singleVisitCount: acc.singleVisitCount,
      serviceCount: acc.serviceCount,
      labOrderCount: acc.labOrderCount,
      totalBilledHalalas: acc.totalBilledHalalas,
      totalBilledSar: halalasToSar(acc.totalBilledHalalas),
    }))
    .sort((a, b) => b.visitCount - a.visitCount);

  // 12. Format holding breakdown
  const byHolding: FieldVisitsReportPayload["byHolding"] = Array.from(
    holdingMap.entries(),
  )
    .map(([holdId, acc]) => ({
      holdingId: holdId,
      holdingName: acc.holdingName,
      holdingNumber: acc.holdingNumber,
      region: acc.region,
      visitCount: acc.visitCount,
      headCountCovered: acc.headCountCovered,
      speciesList: Array.from(acc.speciesSet),
      totalBilledHalalas: acc.totalBilledHalalas,
      totalBilledSar: halalasToSar(acc.totalBilledHalalas),
    }))
    .sort((a, b) => b.headCountCovered - a.headCountCovered);

  // 13. Top services list
  const topServices = Array.from(topServicesMap.values())
    .map((s) => ({
      serviceName: s.serviceName,
      itemType: s.itemType,
      executionCount: s.executionCount,
      distinctVisitCount: s.distinctVisits.size,
      totalHeadCountCovered: s.totalHeadCountCovered,
      totalQuantity: Math.round(s.totalQuantity * 100) / 100,
      totalBilledHalalas: s.totalBilledHalalas,
      totalBilledSar: halalasToSar(s.totalBilledHalalas),
    }))
    .sort((a, b) => b.totalBilledHalalas - a.totalBilledHalalas)
    .slice(0, 15);

  // 14. Top lab tests list
  const topLabTests = Array.from(topLabTestsMap.values())
    .map((t) => ({
      testName: t.testName,
      testCode: t.testCode,
      orderCount: t.orderCount,
      billedCount: t.billedCount,
      totalQuantity: Math.round(t.totalQuantity * 100) / 100,
      totalBilledHalalas: t.totalBilledHalalas,
      totalBilledSar: halalasToSar(t.totalBilledHalalas),
    }))
    .sort((a, b) => b.totalBilledHalalas - a.totalBilledHalalas)
    .slice(0, 15);

  // 15. Specimens list
  const specimensList = Array.from(labSpecimensMap.entries())
    .map(([specimenType, sampleCount]) => ({
      specimenType,
      sampleCount,
    }))
    .sort((a, b) => b.sampleCount - a.sampleCount);

  // Average calculations
  const countedVisits = groupExaminationVisitCount + singleVisitCount;
  const averageHeadsPerVisit =
    countedVisits > 0
      ? Math.round((totalHeadCountCovered / countedVisits) * 10) / 10
      : 0;

  const averageHeadsPerGroupVisit =
    groupExaminationVisitCount > 0
      ? Math.round(
          (groupExaminationHeadCount / groupExaminationVisitCount) * 10,
        ) / 10
      : 0;

  // 16. Services by item type with labels
  const formattedByItemType: FieldVisitsReportPayload["services"]["byItemType"] =
    {
      service: {
        itemType: "service",
        labelEn: ITEM_TYPE_LABELS.service.en,
        labelAr: ITEM_TYPE_LABELS.service.ar,
        count: itemTypeMap.service.count,
        executedCount: itemTypeMap.service.executedCount,
        cancelledCount: itemTypeMap.service.cancelledCount,
        totalQuantity: itemTypeMap.service.totalQuantity,
        totalHeadCountCovered: itemTypeMap.service.totalHeadCountCovered,
        totalBilledHalalas: itemTypeMap.service.totalBilledHalalas,
        totalBilledSar: halalasToSar(itemTypeMap.service.totalBilledHalalas),
      },
      examination: {
        itemType: "examination",
        labelEn: ITEM_TYPE_LABELS.examination.en,
        labelAr: ITEM_TYPE_LABELS.examination.ar,
        count: itemTypeMap.examination.count,
        executedCount: itemTypeMap.examination.executedCount,
        cancelledCount: itemTypeMap.examination.cancelledCount,
        totalQuantity: itemTypeMap.examination.totalQuantity,
        totalHeadCountCovered: itemTypeMap.examination.totalHeadCountCovered,
        totalBilledHalalas: itemTypeMap.examination.totalBilledHalalas,
        totalBilledSar: halalasToSar(itemTypeMap.examination.totalBilledHalalas),
      },
      test: {
        itemType: "test",
        labelEn: ITEM_TYPE_LABELS.test.en,
        labelAr: ITEM_TYPE_LABELS.test.ar,
        count: itemTypeMap.test.count,
        executedCount: itemTypeMap.test.executedCount,
        cancelledCount: itemTypeMap.test.cancelledCount,
        totalQuantity: itemTypeMap.test.totalQuantity,
        totalHeadCountCovered: itemTypeMap.test.totalHeadCountCovered,
        totalBilledHalalas: itemTypeMap.test.totalBilledHalalas,
        totalBilledSar: halalasToSar(itemTypeMap.test.totalBilledHalalas),
      },
      consumable: {
        itemType: "consumable",
        labelEn: ITEM_TYPE_LABELS.consumable.en,
        labelAr: ITEM_TYPE_LABELS.consumable.ar,
        count: itemTypeMap.consumable.count,
        executedCount: itemTypeMap.consumable.executedCount,
        cancelledCount: itemTypeMap.consumable.cancelledCount,
        totalQuantity: itemTypeMap.consumable.totalQuantity,
        totalHeadCountCovered: itemTypeMap.consumable.totalHeadCountCovered,
        totalBilledHalalas: itemTypeMap.consumable.totalBilledHalalas,
        totalBilledSar: halalasToSar(itemTypeMap.consumable.totalBilledHalalas),
      },
    };

  // 17. Human-readable filter descriptions
  const filterDescriptions: Record<string, string> = {
    dateRange: `Report period from ${range.startDate} to ${range.endDate} (${range.days} days, timezone: ${timeZone}).`,
  };
  if (appliedFilters.locationId) {
    const loc = locationMap.get(appliedFilters.locationId);
    filterDescriptions.location = `Filtered to Branch / Location: ${loc?.locationName || appliedFilters.locationId}.`;
  } else {
    filterDescriptions.location =
      "All clinic branches and field locations included.";
  }
  if (appliedFilters.doctorId) {
    const doc = doctorMap.get(appliedFilters.doctorId);
    filterDescriptions.doctor = `Filtered to Attending Veterinarian: ${doc?.doctorName || appliedFilters.doctorId}.`;
  } else {
    filterDescriptions.doctor = "All attending veterinarians included.";
  }
  if (appliedFilters.species && (appliedFilters.species as string) !== "all") {
    const spLabels = SPECIES_LABELS[appliedFilters.species] || {
      en: appliedFilters.species,
      ar: appliedFilters.species,
    };
    filterDescriptions.species = `Filtered to Species: ${spLabels.en} (${spLabels.ar}).`;
  } else {
    filterDescriptions.species = "All livestock and animal species included.";
  }
  if (appliedFilters.holdingId) {
    const hold = holdingMap.get(appliedFilters.holdingId);
    filterDescriptions.holding = `Filtered to Holding / Farm: ${hold?.holdingName || appliedFilters.holdingId}.`;
  }
  if (appliedFilters.stageStatus && (appliedFilters.stageStatus as string) !== "all") {
    const stLabel =
      STAGE_STATUS_LABELS[appliedFilters.stageStatus]?.en ||
      appliedFilters.stageStatus;
    filterDescriptions.stageStatus = `Filtered to Visit Stage: ${stLabel}.`;
  }

  // 18. Metric Definitions Dictionary
  const metricDefinitions: Record<string, string> = {
    visitCount:
      "Total distinct field visit encounters conducted or scheduled in the selected date range.",
    completedVisits:
      "Field visits where stage status has been successfully marked as completed.",
    headCountCovered:
      "Total unique living animal heads examined or served across visits. Excludes duplicate procedure-line inflation.",
    groupExaminationHeadCount:
      "Sum of animal heads examined during herd, flock, or group examinations (>1 head or herd/holding target).",
    singleVisitHeadCount:
      "Sum of animal heads examined during individual single-patient clinical visits (1 head per encounter).",
    zeroHeadVisitCount:
      "Visits where head count was explicitly 0 (e.g. empty paddock, quarantine check with no animals).",
    uncountedVisitCount:
      "Visits where head count was left unrecorded (null / unspecified).",
    totalProcedureHeadTreatments:
      "Arithmetic sum of head counts across all line items (e.g. 50 sheep vaccinated + 50 sheep drenched = 100 procedure treatments).",
    serviceExecutionCount:
      "Total clinical services, herd procedures, examinations, and consumable lines delivered.",
    serviceBilledSar:
      "Total billed monetary amount for services and consumables in Saudi Riyals (calculated with exact integer halalas).",
    labOrdersCount:
      "Total laboratory diagnostic orders submitted internally or sent to partner laboratories.",
    totalCombinedVisits:
      "Comprehensive total of all clinic appointments and field visits, deduplicating visits linked to scheduling.",
  };

  const headCountDistinctionGuide = {
    explanation:
      "Veterinary livestock operations distinguish between the number of visits, the number of distinct living animals examined, and the number of individual medical procedures executed.",
    visitCountVsHeadCount:
      "A visit count of 1 can examine a herd of 500 sheep. Thus, visitCount (1) and headCountCovered (500) are separate metrics and must never be combined.",
    groupVsSingle:
      "Group examinations evaluate herds, paddocks, or holding facilities (headCountCovered > 1 or herdId present). Single visits evaluate individual identified patients (headCount = 1).",
    multiItemSameGroupHandling:
      "When a single group examination visit administers both vaccination (e.g. 100 heads) and ear-tagging (e.g. 100 heads), the visit headCountCovered remains 100 distinct heads, while totalProcedureHeadTreatments equals 200.",
  };

  return {
    summary: {
      visitCount: totalFieldVisits,
      completedVisits,
      inProgressVisits,
      scheduledVisits,
      cancelledVisits,
      clinicalFinalizedVisits,
      clinicalDraftVisits,
      clinicalAmendedVisits,
      billingInvoicedVisits,
      billingPaidVisits,
      billingPendingVisits,
      billingExemptVisits,
      linkedAppointmentCount,
      standaloneVisitCount,
      appointmentVisitsCount,
      totalCombinedVisits,
    },
    headCount: {
      totalHeadCountCovered,
      groupExaminationHeadCount,
      singleVisitHeadCount,
      groupExaminationVisitCount,
      singleVisitCount,
      uncountedVisitCount,
      zeroHeadVisitCount,
      averageHeadsPerVisit,
      averageHeadsPerGroupVisit,
      maxHeadsInSingleVisit,
      totalProcedureHeadTreatments,
    },
    services: {
      totalCount: totalServicesCount,
      executedCount: executedServicesCount,
      cancelledCount: cancelledServicesCount,
      totalBilledHalalas: totalServiceBilledHalalas,
      totalBilledSar: halalasToSar(totalServiceBilledHalalas),
      byItemType: formattedByItemType,
      topServices,
    },
    labOrders: {
      totalOrders: labOrdersList.length,
      linkedToFieldVisitsCount: linkedLabToFieldVisitsCount,
      linkedToAppointmentsCount: linkedLabToAppointmentsCount,
      standaloneCount: standaloneLabCount,
      billedOrdersCount: billedLabOrdersCount,
      unbilledOrdersCount: unbilledLabOrdersCount,
      overdueCount: overdueLabCount,
      totalTestsCount: totalLabTestsCount,
      totalBilledHalalas: totalLabBilledHalalas,
      totalBilledSar: halalasToSar(totalLabBilledHalalas),
      byStatus: labStatusCounts,
      byPriority: labPriorityCounts,
      bySource: labSourceCounts,
      topTests: topLabTests,
      specimens: specimensList,
    },
    bySpecies,
    byLocation,
    byDoctor,
    byHolding,
    dailyTrend,
    metadata: {
      generatedAt: new Date().toISOString(),
      timeZone,
      range: {
        startDate: range.startDate,
        endDate: range.endDate,
        days: range.days,
        startUtc: range.start.toISOString(),
        endUtcExclusive: range.endExclusive.toISOString(),
      },
      appliedFilters: {
        locationId: appliedFilters.locationId ?? null,
        doctorId: appliedFilters.doctorId ?? null,
        species: appliedFilters.species ?? null,
        holdingId: appliedFilters.holdingId ?? null,
        herdId: appliedFilters.herdId ?? null,
        stageStatus: appliedFilters.stageStatus ?? null,
        clinicalStatus: appliedFilters.clinicalStatus ?? null,
        billingStatus: appliedFilters.billingStatus ?? null,
      },
      filterDescriptions,
      metricDefinitions,
      headCountDistinctionGuide,
    },
  };
}

// ============================================================================
// Database Query Engine
// ============================================================================

export async function generateFieldVisitsReport(
  db: Database,
  input: FieldVisitsReportInput,
): Promise<FieldVisitsReportPayload> {
  const timeZone = input.timeZone ?? DEFAULT_REPORT_TIMEZONE;
  validateReportDateRangeInput({
    startDate: input.startDate,
    endDate: input.endDate,
  });

  const range = resolveReportDateRange(
    { startDate: input.startDate, endDate: input.endDate },
    new Date(),
    timeZone,
  );

  // 1. Build Field Visits Conditions
  const visitConditions: SQL[] = [
    eq(fieldVisits.practiceId, input.practiceId),
    isNull(fieldVisits.deletedAt),
  ];

  // Effective visit date in Asia/Riyadh day boundaries
  const visitEffectiveDate = sql`coalesce(${fieldVisits.actualStartTime}, ${fieldVisits.scheduledStartTime}, ${fieldVisits.createdAt})`;
  visitConditions.push(sql`${visitEffectiveDate} >= ${range.start.toISOString()}::timestamptz`);
  visitConditions.push(sql`${visitEffectiveDate} < ${range.endExclusive.toISOString()}::timestamptz`);

  if (input.locationId) {
    visitConditions.push(eq(fieldVisits.locationId, input.locationId));
  }
  if (input.doctorId) {
    visitConditions.push(eq(fieldVisits.doctorId, input.doctorId));
  }
  if (input.holdingId) {
    visitConditions.push(eq(fieldVisits.holdingId, input.holdingId));
  }
  if (input.herdId) {
    visitConditions.push(eq(fieldVisits.herdId, input.herdId));
  }
  if (input.stageStatus && (input.stageStatus as string) !== "all") {
    visitConditions.push(eq(fieldVisits.stageStatus, input.stageStatus));
  }
  if (input.clinicalStatus && (input.clinicalStatus as string) !== "all") {
    visitConditions.push(eq(fieldVisits.clinicalStatus, input.clinicalStatus));
  }
  if (input.billingStatus && (input.billingStatus as string) !== "all") {
    visitConditions.push(eq(fieldVisits.billingStatus, input.billingStatus));
  }
  if (input.species && (input.species as string) !== "all") {
    visitConditions.push(
      sql`(
        (${herds.species}::text = ${input.species}) OR
        (${fieldVisits.herdId} is null and ${patients.species}::text = ${input.species})
      )`,
    );
  }

  // Execute field visits query
  const visitRows = await db
    .select({
      id: fieldVisits.id,
      practiceId: fieldVisits.practiceId,
      locationId: fieldVisits.locationId,
      locationName: locations.name,
      doctorId: fieldVisits.doctorId,
      doctorName: users.name,
      clientId: fieldVisits.clientId,
      clientName: sql<string>`concat(${clients.firstName}, ' ', ${clients.lastName})`,
      patientId: fieldVisits.patientId,
      patientName: patients.name,
      herdId: fieldVisits.herdId,
      herdName: herds.name,
      holdingId: fieldVisits.holdingId,
      holdingName: holdings.name,
      holdingNumber: holdings.holdingNumber,
      holdingRegion: holdings.region,
      species: sql<string | null>`coalesce(${herds.species}::text, ${patients.species}::text)`,
      appointmentId: fieldVisits.appointmentId,
      scheduledStartTime: fieldVisits.scheduledStartTime,
      scheduledEndTime: fieldVisits.scheduledEndTime,
      actualStartTime: fieldVisits.actualStartTime,
      actualEndTime: fieldVisits.actualEndTime,
      stageStatus: fieldVisits.stageStatus,
      clinicalStatus: fieldVisits.clinicalStatus,
      billingStatus: fieldVisits.billingStatus,
      headCountCovered: fieldVisits.headCountCovered,
      herdSnapshotCount: fieldVisits.herdSnapshotCount,
      notes: fieldVisits.notes,
      createdAt: fieldVisits.createdAt,
    })
    .from(fieldVisits)
    .leftJoin(
      locations,
      and(
        eq(fieldVisits.locationId, locations.id),
        eq(locations.practiceId, input.practiceId),
      ),
    )
    .leftJoin(
      users,
      and(
        eq(fieldVisits.doctorId, users.id),
        eq(users.practiceId, input.practiceId),
      ),
    )
    .leftJoin(
      herds,
      and(
        eq(fieldVisits.herdId, herds.id),
        eq(herds.practiceId, input.practiceId),
      ),
    )
    .leftJoin(
      holdings,
      and(
        eq(fieldVisits.holdingId, holdings.id),
        eq(holdings.practiceId, input.practiceId),
      ),
    )
    .leftJoin(
      patients,
      and(
        eq(fieldVisits.patientId, patients.id),
        eq(patients.practiceId, input.practiceId),
      ),
    )
    .leftJoin(
      clients,
      and(
        eq(fieldVisits.clientId, clients.id),
        eq(clients.practiceId, input.practiceId),
      ),
    )
    .where(and(...visitConditions))
    .orderBy(desc(visitEffectiveDate));

  // 2. Fetch Field Visit Items in chunks if visits exist
  const visitIds = visitRows.map((v) => v.id);
  const items: RawFieldVisitItemRecord[] = [];

  if (visitIds.length > 0) {
    const CHUNK_SIZE = 250;
    for (let i = 0; i < visitIds.length; i += CHUNK_SIZE) {
      const chunk = visitIds.slice(i, i + CHUNK_SIZE);
      const chunkItems = await db
        .select({
          id: fieldVisitItems.id,
          fieldVisitId: fieldVisitItems.fieldVisitId,
          itemType: fieldVisitItems.itemType,
          serviceId: fieldVisitItems.serviceId,
          catalogItemId: fieldVisitItems.catalogItemId,
          productId: fieldVisitItems.productId,
          name: fieldVisitItems.name,
          headCountCovered: fieldVisitItems.headCountCovered,
          quantity: fieldVisitItems.quantity,
          unitPriceCents: fieldVisitItems.unitPriceCents,
          totalPriceCents: fieldVisitItems.totalPriceCents,
          status: fieldVisitItems.status,
          inventoryDeducted: fieldVisitItems.inventoryDeducted,
        })
        .from(fieldVisitItems)
        .where(
          and(
            eq(fieldVisitItems.practiceId, input.practiceId),
            isNull(fieldVisitItems.deletedAt),
            inArray(fieldVisitItems.fieldVisitId, chunk),
          ),
        );
      items.push(...chunkItems);
    }
  }

  // 3. Query Lab Orders within Date Range
  const labConditions: SQL[] = [
    eq(labOrders.practiceId, input.practiceId),
    isNull(labOrders.deletedAt),
    gte(labOrders.orderedAt, range.start),
    lt(labOrders.orderedAt, range.endExclusive),
  ];
  if (input.doctorId) {
    labConditions.push(eq(labOrders.orderedBy, input.doctorId));
  }
  if (input.holdingId) {
    labConditions.push(eq(labOrders.holdingId, input.holdingId));
  }
  if (input.herdId) {
    labConditions.push(eq(labOrders.herdId, input.herdId));
  }
  if (input.species && (input.species as string) !== "all") {
    labConditions.push(
      sql`(${herds.species}::text = ${input.species} OR ${patients.species}::text = ${input.species})`,
    );
  }

  const labRows = await db
    .select({
      id: labOrders.id,
      orderNumber: labOrders.orderNumber,
      fieldVisitId: labOrders.fieldVisitId,
      appointmentId: labOrders.appointmentId,
      patientId: labOrders.patientId,
      herdId: labOrders.herdId,
      holdingId: labOrders.holdingId,
      orderedBy: labOrders.orderedBy,
      orderedByName: users.name,
      orderedAt: labOrders.orderedAt,
      status: labOrders.status,
      priority: labOrders.priority,
      labSource: labOrders.labSource,
      billed: labOrders.billed,
      species: sql<string | null>`coalesce(${herds.species}::text, ${patients.species}::text)`,
    })
    .from(labOrders)
    .leftJoin(
      users,
      and(
        eq(labOrders.orderedBy, users.id),
        eq(users.practiceId, input.practiceId),
      ),
    )
    .leftJoin(
      herds,
      and(
        eq(labOrders.herdId, herds.id),
        eq(herds.practiceId, input.practiceId),
      ),
    )
    .leftJoin(
      patients,
      and(
        eq(labOrders.patientId, patients.id),
        eq(patients.practiceId, input.practiceId),
      ),
    )
    .where(and(...labConditions));

  const labOrderIds = labRows.map((lo) => lo.id);
  const labOrderItemsList: RawLabOrderItemRecord[] = [];
  const labOrderSpecimensList: RawLabOrderSpecimenRecord[] = [];

  if (labOrderIds.length > 0) {
    const CHUNK_SIZE = 250;
    for (let i = 0; i < labOrderIds.length; i += CHUNK_SIZE) {
      const chunk = labOrderIds.slice(i, i + CHUNK_SIZE);
      const [chunkItems, chunkSpecimens] = await Promise.all([
        db
          .select({
            id: labOrderItems.id,
            labOrderId: labOrderItems.labOrderId,
            testName: labOrderItems.testName,
            testCode: labOrderItems.testCode,
            quantity: labOrderItems.quantity,
            unitPrice: labOrderItems.unitPrice,
            status: labOrderItems.status,
            billed: labOrderItems.billed,
          })
          .from(labOrderItems)
          .where(
            and(
              eq(labOrderItems.practiceId, input.practiceId),
              isNull(labOrderItems.deletedAt),
              inArray(labOrderItems.labOrderId, chunk),
            ),
          ),
        db
          .select({
            id: labOrderSpecimens.id,
            labOrderId: labOrderSpecimens.labOrderId,
            specimenType: labOrderSpecimens.specimenType,
            sampleCount: labOrderSpecimens.sampleCount,
            status: labOrderSpecimens.status,
          })
          .from(labOrderSpecimens)
          .where(
            and(
              eq(labOrderSpecimens.practiceId, input.practiceId),
              isNull(labOrderSpecimens.deletedAt),
              inArray(labOrderSpecimens.labOrderId, chunk),
            ),
          ),
      ]);

      for (const item of chunkItems) {
        const unitHalalas = Math.round(Number(item.unitPrice || 0) * 100);
        const qty = Number(item.quantity || 1);
        labOrderItemsList.push({
          id: item.id,
          labOrderId: item.labOrderId,
          testName: item.testName,
          testCode: item.testCode,
          quantity: qty,
          unitPriceHalalas: unitHalalas,
          totalPriceHalalas: Math.round(unitHalalas * qty),
          status: item.status,
          billed: item.billed,
        });
      }

      for (const spec of chunkSpecimens) {
        labOrderSpecimensList.push({
          id: spec.id,
          labOrderId: spec.labOrderId,
          specimenType: spec.specimenType,
          sampleCount: spec.sampleCount,
          status: spec.status,
        });
      }
    }
  }

  // 4. Query Scheduling Appointments
  const appConditions: SQL[] = [
    eq(appointments.practiceId, input.practiceId),
    isNull(appointments.deletedAt),
    gte(appointments.startTime, range.start),
    lt(appointments.startTime, range.endExclusive),
  ];
  if (input.locationId) {
    appConditions.push(eq(appointments.locationId, input.locationId));
  }
  if (input.doctorId) {
    appConditions.push(eq(appointments.doctorId, input.doctorId));
  }

  const appRows = await db
    .select({
      id: appointments.id,
      locationId: appointments.locationId,
      locationName: locations.name,
      doctorId: appointments.doctorId,
      doctorName: users.name,
      patientId: appointments.patientId,
      clientId: appointments.clientId,
      startTime: appointments.startTime,
      endTime: appointments.endTime,
      status: appointments.status,
      origin: appointments.origin,
    })
    .from(appointments)
    .leftJoin(
      locations,
      and(
        eq(appointments.locationId, locations.id),
        eq(locations.practiceId, input.practiceId),
      ),
    )
    .leftJoin(
      users,
      and(
        eq(appointments.doctorId, users.id),
        eq(users.practiceId, input.practiceId),
      ),
    )
    .where(and(...appConditions));

  const rawData: FieldVisitsRawDataset = {
    practiceId: input.practiceId,
    visits: visitRows,
    items,
    labOrders: labRows,
    labOrderItems: labOrderItemsList,
    labOrderSpecimens: labOrderSpecimensList,
    appointments: appRows,
  };

  return calculateFieldVisitsReport(rawData, range, input);
}
