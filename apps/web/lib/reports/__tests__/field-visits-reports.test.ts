import { describe, expect, it } from "vitest";
import {
  calculateFieldVisitsReport,
  generateFieldVisitsReport,
  fieldVisitsReportInputSchema,
  DEFAULT_REPORT_TIMEZONE,
  type FieldVisitsRawDataset,
  type RawFieldVisitRecord,
  type RawFieldVisitItemRecord,
  type RawLabOrderRecord,
  type RawAppointmentRecord,
} from "../field-visits-reports";
import { resolveReportDateRange } from "@/lib/reports/date-range";

describe("Field Visits, Herd Services, Examinations & Lab Orders Reports", () => {
  const practiceId = "prac-saudi-livestock-001";
  const branchRiyadh = "loc-riyadh-central-001";
  const branchKharj = "loc-al-kharj-field-002";
  const vetDrAhmad = "user-vet-ahmad-001";
  const vetDrSarah = "user-vet-sarah-002";
  const holdingReem = "hold-reem-farms-001";
  const holdingWadi = "hold-wadi-dawasir-002";

  const resolvedRange = resolveReportDateRange(
    { startDate: "2026-11-01", endDate: "2026-11-20" },
    new Date("2026-11-20T12:00:00Z"),
    DEFAULT_REPORT_TIMEZONE,
  );

  // Sample Visits Data
  const sampleVisits: RawFieldVisitRecord[] = [
    // 1. Group Herd Examination: 200 Camels in Al-Kharj
    {
      id: "visit-camel-001",
      practiceId,
      locationId: branchKharj,
      locationName: "Al-Kharj Field Branch",
      doctorId: vetDrAhmad,
      doctorName: "Dr. Ahmad Al-Otaibi",
      clientId: "client-reem-001",
      clientName: "Al-Reem Camel Breeding Co.",
      patientId: null,
      herdId: "herd-camels-001",
      herdName: "Majaheem Camel Breeding Herd",
      holdingId: holdingReem,
      holdingName: "Al-Reem Holding",
      holdingNumber: "MEWA-HOLD-98231",
      holdingRegion: "Riyadh Province",
      species: "camelid",
      appointmentId: "app-camel-visit-001", // Linked to an appointment
      scheduledStartTime: "2026-11-05T06:00:00Z",
      actualStartTime: "2026-11-05T06:15:00Z",
      createdAt: "2026-11-04T12:00:00Z",
      stageStatus: "completed",
      clinicalStatus: "finalized",
      billingStatus: "invoiced",
      headCountCovered: 200, // 200 camels examined
      herdSnapshotCount: 250,
      notes: "Routine seasonal inspection and brucellosis screening",
    },
    // 2. Group Herd Examination: 450 Sheep (Ovine) in Wadi Dawasir
    {
      id: "visit-sheep-002",
      practiceId,
      locationId: branchKharj,
      locationName: "Al-Kharj Field Branch",
      doctorId: vetDrAhmad,
      doctorName: "Dr. Ahmad Al-Otaibi",
      clientId: "client-wadi-002",
      clientName: "Wadi Livestock Farms",
      patientId: null,
      herdId: "herd-sheep-002",
      herdName: "Najdi Sheep Flock A",
      holdingId: holdingWadi,
      holdingName: "Wadi Dawasir Livestock Station",
      holdingNumber: "MEWA-HOLD-11044",
      holdingRegion: "Riyadh Province",
      species: "ovine",
      appointmentId: null, // Standalone field visit
      scheduledStartTime: "2026-11-10T05:00:00Z",
      actualStartTime: "2026-11-10T05:30:00Z",
      createdAt: "2026-11-09T08:00:00Z",
      stageStatus: "completed",
      clinicalStatus: "finalized",
      billingStatus: "paid",
      headCountCovered: 450, // 450 sheep vaccinated and checked
      herdSnapshotCount: 500,
      notes: "Clostridial vaccination and deworming",
    },
    // 3. Single Patient Clinical Visit: 1 Arabian Mare (Equine) at Riyadh Central
    {
      id: "visit-mare-003",
      practiceId,
      locationId: branchRiyadh,
      locationName: "Riyadh Central Hospital",
      doctorId: vetDrSarah,
      doctorName: "Dr. Sarah Al-Ghamdi",
      clientId: "client-arabian-003",
      clientName: "Al-Khalediah Stud",
      patientId: "patient-mare-001",
      patientName: "Najmat Al-Sahra",
      herdId: null,
      holdingId: null,
      species: "equine",
      appointmentId: "app-mare-003",
      scheduledStartTime: "2026-11-12T10:00:00Z",
      actualStartTime: "2026-11-12T10:05:00Z",
      createdAt: "2026-11-12T09:30:00Z",
      stageStatus: "completed",
      clinicalStatus: "finalized",
      billingStatus: "invoiced",
      headCountCovered: 1, // Single individual horse
      herdSnapshotCount: null,
      notes: "Lameness evaluation and ultrasound",
    },
    // 4. Holding Facility Inspection with 0 Heads (Quarantine empty check)
    {
      id: "visit-quarantine-004",
      practiceId,
      locationId: branchKharj,
      locationName: "Al-Kharj Field Branch",
      doctorId: vetDrSarah,
      doctorName: "Dr. Sarah Al-Ghamdi",
      clientId: "client-reem-001",
      clientName: "Al-Reem Camel Breeding Co.",
      patientId: null,
      herdId: null,
      holdingId: holdingReem,
      holdingName: "Al-Reem Holding",
      species: "other",
      appointmentId: null,
      scheduledStartTime: "2026-11-15T08:00:00Z",
      actualStartTime: "2026-11-15T08:15:00Z",
      createdAt: "2026-11-14T15:00:00Z",
      stageStatus: "completed",
      clinicalStatus: "finalized",
      billingStatus: "exempt",
      headCountCovered: 0, // Explicitly 0 animals present in empty pen
      herdSnapshotCount: 0,
      notes: "Pre-intake sanitary biosecurity inspection, empty paddock",
    },
    // 5. In-Progress Herd Visit with Head Count Unrecorded (null)
    {
      id: "visit-goat-005",
      practiceId,
      locationId: branchKharj,
      locationName: "Al-Kharj Field Branch",
      doctorId: vetDrAhmad,
      doctorName: "Dr. Ahmad Al-Otaibi",
      clientId: "client-wadi-002",
      clientName: "Wadi Livestock Farms",
      patientId: null,
      herdId: "herd-goat-003",
      herdName: "Aradi Goats Herd",
      holdingId: holdingWadi,
      holdingName: "Wadi Dawasir Livestock Station",
      species: "caprine",
      appointmentId: null,
      scheduledStartTime: "2026-11-18T07:00:00Z",
      actualStartTime: "2026-11-18T07:20:00Z",
      createdAt: "2026-11-17T11:00:00Z",
      stageStatus: "in_progress",
      clinicalStatus: "draft",
      billingStatus: "pending",
      headCountCovered: null, // Unspecified / in draft
      herdSnapshotCount: 180,
      notes: "Goat herd mastitis investigation",
    },
    // 6. Cancelled Visit
    {
      id: "visit-cancelled-006",
      practiceId,
      locationId: branchRiyadh,
      locationName: "Riyadh Central Hospital",
      doctorId: vetDrSarah,
      doctorName: "Dr. Sarah Al-Ghamdi",
      clientId: "client-reem-001",
      clientName: "Al-Reem Camel Breeding Co.",
      patientId: null,
      herdId: "herd-camels-001",
      holdingId: holdingReem,
      species: "camelid",
      appointmentId: null,
      scheduledStartTime: "2026-11-19T14:00:00Z",
      actualStartTime: null,
      createdAt: "2026-11-18T10:00:00Z",
      stageStatus: "cancelled",
      clinicalStatus: "draft",
      billingStatus: "pending",
      headCountCovered: null,
      herdSnapshotCount: 250,
      notes: "Cancelled due to severe sandstorm",
    },
  ];

  // Sample Visit Items: Testing Non-Inflating Multi-Line Same-Group Procedures
  const sampleItems: RawFieldVisitItemRecord[] = [
    // On Visit 1 (200 Camels): 3 Procedures administered to the SAME herd!
    {
      id: "item-001",
      fieldVisitId: "visit-camel-001",
      itemType: "service",
      serviceId: "svc-camel-vaccine",
      catalogItemId: null,
      productId: null,
      name: "Camel Pox Vaccination",
      headCountCovered: 200,
      quantity: 200,
      unitPriceCents: 1500, // 15.00 SAR
      totalPriceCents: 300000, // 3,000.00 SAR (300,000 halalas)
      status: "executed",
    },
    {
      id: "item-002",
      fieldVisitId: "visit-camel-001",
      itemType: "test",
      serviceId: "svc-brucella-screen",
      catalogItemId: null,
      productId: null,
      name: "Herd Brucellosis Rapid Card Test",
      headCountCovered: 50, // Subgroup sampled
      quantity: 50,
      unitPriceCents: 2000, // 20.00 SAR
      totalPriceCents: 100000, // 1,000.00 SAR
      status: "executed",
    },
    {
      id: "item-003",
      fieldVisitId: "visit-camel-001",
      itemType: "service",
      serviceId: "svc-parasite-drench",
      catalogItemId: null,
      productId: null,
      name: "Ivermectin Pour-On Anti-Parasitic",
      headCountCovered: 200,
      quantity: 200,
      unitPriceCents: 1000, // 10.00 SAR
      totalPriceCents: 200000, // 2,000.00 SAR
      status: "executed",
    },
    // On Visit 2 (450 Sheep): 2 Procedures
    {
      id: "item-004",
      fieldVisitId: "visit-sheep-002",
      itemType: "service",
      serviceId: "svc-clostridial-vaccine",
      catalogItemId: null,
      productId: null,
      name: "Enterotoxemia 10-Way Vaccine",
      headCountCovered: 450,
      quantity: 450,
      unitPriceCents: 800, // 8.00 SAR
      totalPriceCents: 360000, // 3,600.00 SAR
      status: "executed",
    },
    {
      id: "item-005",
      fieldVisitId: "visit-sheep-002",
      itemType: "examination",
      serviceId: "svc-herd-health-audit",
      catalogItemId: null,
      productId: null,
      name: "Comprehensive Flock Health Evaluation",
      headCountCovered: 450,
      quantity: 1,
      unitPriceCents: 50000, // 500.00 SAR
      totalPriceCents: 50000, // 500.00 SAR
      status: "executed",
    },
    // On Visit 3 (1 Mare):
    {
      id: "item-006",
      fieldVisitId: "visit-mare-003",
      itemType: "examination",
      serviceId: "svc-equine-lameness",
      catalogItemId: null,
      productId: null,
      name: "Equine Lameness & Flexion Exam",
      headCountCovered: 1,
      quantity: 1,
      unitPriceCents: 75000, // 750.00 SAR
      totalPriceCents: 75000, // 750.00 SAR
      status: "executed",
    },
  ];

  // Sample Lab Orders
  const sampleLabOrders: RawLabOrderRecord[] = [
    // Lab order linked to Visit 1 (Camels)
    {
      id: "lab-001",
      orderNumber: "LAB-2026-00101",
      fieldVisitId: "visit-camel-001",
      appointmentId: null,
      patientId: null,
      herdId: "herd-camels-001",
      holdingId: holdingReem,
      orderedBy: vetDrAhmad,
      orderedByName: "Dr. Ahmad Al-Otaibi",
      orderedAt: "2026-11-05T07:00:00Z",
      status: "released",
      priority: "routine",
      labSource: "internal",
      billed: true,
      species: "camelid",
      items: [
        {
          id: "lab-item-001",
          labOrderId: "lab-001",
          testName: "Rose Bengal Serum Brucellosis",
          testCode: "BRU-RB",
          quantity: 50,
          unitPriceHalalas: 1500, // 15.00 SAR
          totalPriceHalalas: 75000, // 750.00 SAR
          status: "released",
          billed: true,
        },
      ],
      specimens: [
        {
          id: "spec-001",
          labOrderId: "lab-001",
          specimenType: "Serum / Whole Blood",
          sampleCount: 50,
          status: "processed",
        },
      ],
    },
    // Standalone lab order (not tied to field visit)
    {
      id: "lab-002",
      orderNumber: "LAB-2026-00102",
      fieldVisitId: null,
      appointmentId: null,
      patientId: null,
      herdId: "herd-sheep-002",
      holdingId: holdingWadi,
      orderedBy: vetDrSarah,
      orderedByName: "Dr. Sarah Al-Ghamdi",
      orderedAt: "2026-11-11T09:00:00Z",
      status: "reviewed",
      priority: "urgent",
      labSource: "external_lab",
      billed: false,
      species: "ovine",
      items: [
        {
          id: "lab-item-002",
          labOrderId: "lab-002",
          testName: "Fecal Egg Count (McMaster)",
          testCode: "FEC-MC",
          quantity: 20,
          unitPriceHalalas: 2500, // 25.00 SAR
          totalPriceHalalas: 50000, // 500.00 SAR
          status: "reviewed",
          billed: false,
        },
      ],
      specimens: [
        {
          id: "spec-002",
          labOrderId: "lab-002",
          specimenType: "Fecal Sample",
          sampleCount: 20,
          status: "processed",
        },
      ],
    },
  ];

  // Sample Appointments from Scheduling
  const sampleAppointments: RawAppointmentRecord[] = [
    // Appointment corresponding to Visit 1
    {
      id: "app-camel-visit-001",
      locationId: branchKharj,
      locationName: "Al-Kharj Field Branch",
      doctorId: vetDrAhmad,
      doctorName: "Dr. Ahmad Al-Otaibi",
      patientId: null,
      clientId: "client-reem-001",
      startTime: "2026-11-05T06:00:00Z",
      endTime: "2026-11-05T10:00:00Z",
      status: "checked_out",
      origin: "field",
    },
    // Appointment corresponding to Visit 3
    {
      id: "app-mare-003",
      locationId: branchRiyadh,
      locationName: "Riyadh Central Hospital",
      doctorId: vetDrSarah,
      doctorName: "Dr. Sarah Al-Ghamdi",
      patientId: "patient-mare-001",
      clientId: "client-arabian-003",
      startTime: "2026-11-12T10:00:00Z",
      endTime: "2026-11-12T11:00:00Z",
      status: "checked_out",
      origin: "scheduled",
    },
    // Standalone clinic appointment (in-clinic surgery)
    {
      id: "app-standalone-clinic-004",
      locationId: branchRiyadh,
      locationName: "Riyadh Central Hospital",
      doctorId: vetDrSarah,
      doctorName: "Dr. Sarah Al-Ghamdi",
      patientId: "patient-canine-002",
      clientId: "client-small-animal-004",
      startTime: "2026-11-14T14:00:00Z",
      endTime: "2026-11-14T15:00:00Z",
      status: "checked_out",
      origin: "scheduled",
    },
  ];

  const rawDataset: FieldVisitsRawDataset = {
    practiceId,
    visits: sampleVisits,
    items: sampleItems,
    labOrders: sampleLabOrders,
    labOrderItems: sampleLabOrders.flatMap((lo) => lo.items || []),
    labOrderSpecimens: sampleLabOrders.flatMap((lo) => lo.specimens || []),
    appointments: sampleAppointments,
  };

  it("strictly separates Distinct Visit Count from Head Count Covered", () => {
    const report = calculateFieldVisitsReport(rawDataset, resolvedRange);

    // Total distinct field visits in period
    expect(report.summary.visitCount).toBe(6);
    expect(report.summary.completedVisits).toBe(4);
    expect(report.summary.inProgressVisits).toBe(1);
    expect(report.summary.cancelledVisits).toBe(1);

    // Crucial requirement: Head count covered must be the sum of distinct animals seen,
    // NOT the sum of visits, and NOT multiplied by the number of line items!
    // Distinct heads: Visit 1 (200) + Visit 2 (450) + Visit 3 (1) + Visit 4 (0) + Visit 5 (null) + Visit 6 (null)
    // = 651 distinct heads!
    expect(report.headCount.totalHeadCountCovered).toBe(651);

    // Clearly separated into Group Examinations vs Single Visits:
    // Group heads = 200 (camels) + 450 (sheep) = 650
    // Single heads = 1 (mare)
    expect(report.headCount.groupExaminationHeadCount).toBe(650);
    expect(report.headCount.singleVisitHeadCount).toBe(1);
    expect(report.headCount.groupExaminationVisitCount).toBe(3); // Visit 1, Visit 2, Visit 5 (herd in draft)
    expect(report.headCount.singleVisitCount).toBe(2); // Visit 3 (mare) + Visit 4 (paddock inspection with 0)
  });

  it("prevents duplicate head count inflation across multiple line items on the same group", () => {
    const report = calculateFieldVisitsReport(rawDataset, resolvedRange);

    // On Visit 1: 200 Camels received 3 distinct services:
    // - Pox vaccine: 200 heads
    // - Brucella card test: 50 heads
    // - Ivermectin drench: 200 heads
    // Arithmetic sum of line item heads = 200 + 50 + 200 = 450 treatments on Visit 1!
    // On Visit 2: 450 sheep received 2 services (450 + 450 = 900 treatments)
    // On Visit 3: 1 mare received 1 service (1 treatment)
    // Total procedure head treatments = 450 + 900 + 1 = 1,351 treatments.
    // BUT totalHeadCountCovered remains 651 distinct animals!
    expect(report.headCount.totalHeadCountCovered).toBe(651);
    expect(report.headCount.totalProcedureHeadTreatments).toBe(1351);

    // Peak heads in single visit
    expect(report.headCount.maxHeadsInSingleVisit).toBe(450);
  });

  it("strictly distinguishes explicit 0 head count from uncounted null values", () => {
    const report = calculateFieldVisitsReport(rawDataset, resolvedRange);

    // Visit 4 has headCountCovered: 0 (empty paddock quarantine check)
    expect(report.headCount.zeroHeadVisitCount).toBe(1);

    // Visit 5 has headCountCovered: null (active in-progress goat mastitis)
    // Visit 6 is cancelled, so it is reported in cancelledVisits, not active uncounted exams
    expect(report.headCount.uncountedVisitCount).toBe(1);
  });

  it("calculates exact halala amounts for services without floating-point drift", () => {
    const report = calculateFieldVisitsReport(rawDataset, resolvedRange);

    // Expected Halala breakdown:
    // Visit 1 items: 300,000 + 100,000 + 200,000 = 600,000 halalas (6,000.00 SAR)
    // Visit 2 items: 360,000 + 50,000 = 410,000 halalas (4,100.00 SAR)
    // Visit 3 items: 75,000 halalas (750.00 SAR)
    // Total services billed = 600,000 + 410,000 + 75,000 = 1,085,000 halalas (10,850.00 SAR)
    expect(report.services.totalCount).toBe(6);
    expect(report.services.executedCount).toBe(6);
    expect(report.services.totalBilledHalalas).toBe(1085000);
    expect(report.services.totalBilledSar).toBe("10850.00");

    // Breakdown by item type
    expect(report.services.byItemType.service.count).toBe(3);
    expect(report.services.byItemType.service.totalBilledHalalas).toBe(860000); // 300k + 200k + 360k
    expect(report.services.byItemType.service.totalBilledSar).toBe("8600.00");

    expect(report.services.byItemType.examination.count).toBe(2);
    expect(report.services.byItemType.examination.totalBilledHalalas).toBe(125000); // 50k + 75k
    expect(report.services.byItemType.examination.totalBilledSar).toBe("1250.00");

    expect(report.services.byItemType.test.count).toBe(1);
    expect(report.services.byItemType.test.totalBilledHalalas).toBe(100000);
    expect(report.services.byItemType.test.totalBilledSar).toBe("1000.00");

    // Top services verification
    const topSvc = report.services.topServices[0];
    expect(topSvc).toBeDefined();
    expect(topSvc?.serviceName).toBe("Enterotoxemia 10-Way Vaccine");
    expect(topSvc?.totalBilledHalalas).toBe(360000);
    expect(topSvc?.totalBilledSar).toBe("3600.00");
  });

  it("reports lab orders and diagnostic tests breakdown with specimen counts", () => {
    const report = calculateFieldVisitsReport(rawDataset, resolvedRange);

    expect(report.labOrders.totalOrders).toBe(2);
    expect(report.labOrders.linkedToFieldVisitsCount).toBe(1); // Linked to visit-camel-001
    expect(report.labOrders.standaloneCount).toBe(1); // Standalone lab order
    expect(report.labOrders.billedOrdersCount).toBe(1);
    expect(report.labOrders.unbilledOrdersCount).toBe(1);

    // Total tests & billed halalas
    // Lab 1: 50 tests @ 15.00 SAR = 75,000 halalas
    // Lab 2: 20 tests @ 25.00 SAR = 50,000 halalas
    expect(report.labOrders.totalTestsCount).toBe(2); // 2 test lines
    expect(report.labOrders.totalBilledHalalas).toBe(125000);
    expect(report.labOrders.totalBilledSar).toBe("1250.00");

    // Specimens
    expect(report.labOrders.specimens.length).toBe(2);
    const serumSpec = report.labOrders.specimens.find((s) =>
      s.specimenType.includes("Serum"),
    );
    expect(serumSpec?.sampleCount).toBe(50);
    const fecalSpec = report.labOrders.specimens.find((s) =>
      s.specimenType.includes("Fecal"),
    );
    expect(fecalSpec?.sampleCount).toBe(20);
  });

  it("groups and breaks down by Species with English and Arabic labels", () => {
    const report = calculateFieldVisitsReport(rawDataset, resolvedRange);

    expect(report.bySpecies.length).toBeGreaterThanOrEqual(4);

    // Ovine (Sheep): 450 heads (69.1% of total)
    const ovine = report.bySpecies.find((s) => s.species === "ovine");
    expect(ovine).toBeDefined();
    expect(ovine?.speciesLabelEn).toBe("Ovine (Sheep)");
    expect(ovine?.speciesLabelAr).toBe("ضأن");
    expect(ovine?.headCountCovered).toBe(450);
    expect(ovine?.visitCount).toBe(1);
    expect(ovine?.groupExamCount).toBe(1);
    expect(ovine?.percentageOfTotalHeads).toBe(69.1);

    // Camelid (Camels): 200 heads (30.7% of total)
    const camelid = report.bySpecies.find((s) => s.species === "camelid");
    expect(camelid).toBeDefined();
    expect(camelid?.speciesLabelEn).toBe("Camelid (Camels)");
    expect(camelid?.speciesLabelAr).toBe("إبل");
    expect(camelid?.headCountCovered).toBe(200);
    expect(camelid?.visitCount).toBe(2); // 1 completed, 1 cancelled

    // Equine: 1 head
    const equine = report.bySpecies.find((s) => s.species === "equine");
    expect(equine).toBeDefined();
    expect(equine?.headCountCovered).toBe(1);
    expect(equine?.singleVisitCount).toBe(1);
  });

  it("groups by Branch / Location and Doctor", () => {
    const report = calculateFieldVisitsReport(rawDataset, resolvedRange);

    // Location breakdown
    expect(report.byLocation.length).toBe(2);
    const kharj = report.byLocation.find((l) => l.locationId === branchKharj);
    expect(kharj).toBeDefined();
    expect(kharj?.locationName).toBe("Al-Kharj Field Branch");
    expect(kharj?.visitCount).toBe(4);
    expect(kharj?.headCountCovered).toBe(650);

    const riyadh = report.byLocation.find((l) => l.locationId === branchRiyadh);
    expect(riyadh).toBeDefined();
    expect(riyadh?.visitCount).toBe(2);

    // Doctor breakdown
    expect(report.byDoctor.length).toBe(2);
    const drAhmad = report.byDoctor.find((d) => d.doctorId === vetDrAhmad);
    expect(drAhmad).toBeDefined();
    expect(drAhmad?.doctorName).toBe("Dr. Ahmad Al-Otaibi");
    expect(drAhmad?.visitCount).toBe(3);
    expect(drAhmad?.headCountCovered).toBe(650);
  });

  it("deduplicates scheduling appointments linked to field visits", () => {
    const report = calculateFieldVisitsReport(rawDataset, resolvedRange);

    // Visits: 6 total
    // Appointments in period: 3 total
    // App 1 is linked to visit 1
    // App 2 is linked to visit 3
    // App 4 is standalone in-clinic surgery
    // Linked appointments count = 2
    // Standalone visits count = 4
    // Standalone appointments = 1
    // totalCombinedVisits = 6 field visits + 1 standalone appointment = 7!
    expect(report.summary.visitCount).toBe(6);
    expect(report.summary.appointmentVisitsCount).toBe(3);
    expect(report.summary.linkedAppointmentCount).toBe(2);
    expect(report.summary.totalCombinedVisits).toBe(7);
  });

  it("generates continuous zero-filled daily timeline in Asia/Riyadh", () => {
    const report = calculateFieldVisitsReport(rawDataset, resolvedRange);

    // 20 days range: Nov 1 to Nov 20
    expect(report.dailyTrend.length).toBe(20);
    expect(report.dailyTrend[0]?.date).toBe("2026-11-01");
    expect(report.dailyTrend[19]?.date).toBe("2026-11-20");

    // Days with zero visits must have 0 count and valid formatted strings
    const day1 = report.dailyTrend[0];
    expect(day1?.visitCount).toBe(0);
    expect(day1?.headCountCovered).toBe(0);
    expect(day1?.billedSar).toBe("0.00");

    // Nov 5 (Visit 1): 1 visit, 200 heads
    const day5 = report.dailyTrend.find((d) => d.date === "2026-11-05");
    expect(day5?.visitCount).toBe(1);
    expect(day5?.headCountCovered).toBe(200);
    expect(day5?.serviceCount).toBe(3);
  });

  it("populates comprehensive metadata, filter meanings and field definitions", () => {
    const report = calculateFieldVisitsReport(rawDataset, resolvedRange, {
      locationId: branchKharj,
      doctorId: vetDrAhmad,
      species: "camelid",
    });

    expect(report.metadata.timeZone).toBe("Asia/Riyadh");
    expect(report.metadata.range.startDate).toBe("2026-11-01");
    expect(report.metadata.range.endDate).toBe("2026-11-20");

    // Filter descriptions
    expect(report.metadata.filterDescriptions.location).toContain(
      "Al-Kharj Field Branch",
    );
    expect(report.metadata.filterDescriptions.doctor).toContain(
      "Dr. Ahmad Al-Otaibi",
    );
    expect(report.metadata.filterDescriptions.species).toContain(
      "Camelid (Camels)",
    );

    // Definitions
    expect(report.metadata.metricDefinitions.headCountCovered).toBeDefined();
    expect(
      report.metadata.metricDefinitions.totalProcedureHeadTreatments,
    ).toBeDefined();
    expect(report.metadata.headCountDistinctionGuide.explanation).toBeDefined();
  });

  it("validates Zod input schema correctly", () => {
    const parsed = fieldVisitsReportInputSchema?.safeParse({
      startDate: "2026-11-01",
      endDate: "2026-11-20",
      locationId: "loc-riyadh-001",
      species: "camelid",
      stageStatus: "completed",
    });
    expect(parsed?.success).toBe(true);

    const invalid = fieldVisitsReportInputSchema?.safeParse({
      species: "invalid-species",
    });
    expect(invalid?.success).toBe(false);
  });

  it("executes generateFieldVisitsReport against database queries", async () => {
    const createQueryMock = (data: any[]) => {
      const query: any = {
        then: (resolve: any) => Promise.resolve(data).then(resolve),
        orderBy: () => Promise.resolve(data),
        where: () => createQueryMock(data),
        leftJoin: () => createQueryMock(data),
        from: () => createQueryMock(data),
      };
      return query;
    };

    let callCount = 0;
    const mockDb: any = {
      select: () => {
        callCount++;
        // 1: fieldVisits
        // 2: fieldVisitItems
        // 3: labOrders
        // 4: labOrderItems
        // 5: labOrderSpecimens
        // 6: appointments
        if (callCount === 1) return createQueryMock(sampleVisits);
        if (callCount === 2) return createQueryMock(sampleItems);
        if (callCount === 3) return createQueryMock(sampleLabOrders);
        if (callCount === 4)
          return createQueryMock(sampleLabOrders[0]?.items || []);
        if (callCount === 5)
          return createQueryMock(sampleLabOrders[0]?.specimens || []);
        return createQueryMock(sampleAppointments);
      },
    };

    const result = await generateFieldVisitsReport(mockDb, {
      practiceId,
      startDate: "2026-11-01",
      endDate: "2026-11-20",
    });

    expect(result).toBeDefined();
    expect(result.summary.visitCount).toBe(6);
    expect(result.headCount.totalHeadCountCovered).toBe(651);
    expect(result.services.totalBilledHalalas).toBe(1085000);
  });

  it("strictly attributes visits across Asia/Riyadh UTC+3 midnight day boundaries", () => {
    // 2026-11-05 20:59:59Z is 23:59:59 AST on Nov 5
    // 2026-11-05 21:00:00Z is 00:00:00 AST on Nov 6
    const boundaryVisits: RawFieldVisitRecord[] = [
      {
        id: "visit-boundary-night",
        practiceId,
        locationId: branchRiyadh,
        locationName: "Riyadh Central Hospital",
        doctorId: vetDrSarah,
        doctorName: "Dr. Sarah Al-Ghamdi",
        clientId: "client-001",
        patientId: "patient-001",
        herdId: null,
        holdingId: null,
        species: "canine",
        appointmentId: null,
        scheduledStartTime: "2026-11-05T20:59:59Z",
        actualStartTime: "2026-11-05T20:59:59Z",
        createdAt: "2026-11-05T20:00:00Z",
        stageStatus: "completed",
        clinicalStatus: "finalized",
        billingStatus: "invoiced",
        headCountCovered: 1,
        herdSnapshotCount: null,
      },
      {
        id: "visit-boundary-nextday",
        practiceId,
        locationId: branchRiyadh,
        locationName: "Riyadh Central Hospital",
        doctorId: vetDrSarah,
        doctorName: "Dr. Sarah Al-Ghamdi",
        clientId: "client-002",
        patientId: "patient-002",
        herdId: null,
        holdingId: null,
        species: "feline",
        appointmentId: null,
        scheduledStartTime: "2026-11-05T21:00:00Z",
        actualStartTime: "2026-11-05T21:00:00Z",
        createdAt: "2026-11-05T20:30:00Z",
        stageStatus: "completed",
        clinicalStatus: "finalized",
        billingStatus: "invoiced",
        headCountCovered: 1,
        herdSnapshotCount: null,
      },
    ];

    const boundaryDataset: FieldVisitsRawDataset = {
      practiceId,
      visits: boundaryVisits,
      items: [],
      labOrders: [],
      labOrderItems: [],
      labOrderSpecimens: [],
      appointments: [],
    };

    const report = calculateFieldVisitsReport(boundaryDataset, resolvedRange);

    const nov5Day = report.dailyTrend.find((d) => d.date === "2026-11-05");
    const nov6Day = report.dailyTrend.find((d) => d.date === "2026-11-06");

    expect(nov5Day?.visitCount).toBe(1);
    expect(nov5Day?.headCountCovered).toBe(1);

    expect(nov6Day?.visitCount).toBe(1);
    expect(nov6Day?.headCountCovered).toBe(1);
  });

  it("handles cancelled and planned item statuses without inflating billed amounts", () => {
    const statusItems: RawFieldVisitItemRecord[] = [
      {
        id: "item-exec",
        fieldVisitId: "visit-mare-003",
        itemType: "service",
        serviceId: null,
        catalogItemId: null,
        productId: null,
        name: "Executed Ultrasound",
        headCountCovered: 1,
        quantity: 1,
        unitPriceCents: 50000,
        totalPriceCents: 50000,
        status: "executed",
      },
      {
        id: "item-canc",
        fieldVisitId: "visit-mare-003",
        itemType: "service",
        serviceId: null,
        catalogItemId: null,
        productId: null,
        name: "Cancelled X-Ray",
        headCountCovered: 1,
        quantity: 1,
        unitPriceCents: 30000,
        totalPriceCents: 30000,
        status: "cancelled", // Cancelled line item
      },
    ];

    const datasetWithStatusItems: FieldVisitsRawDataset = {
      practiceId,
      visits: [sampleVisits[2]!], // visit-mare-003
      items: statusItems,
      labOrders: [],
      labOrderItems: [],
      labOrderSpecimens: [],
      appointments: [],
    };

    const report = calculateFieldVisitsReport(
      datasetWithStatusItems,
      resolvedRange,
    );

    expect(report.services.totalCount).toBe(2);
    expect(report.services.executedCount).toBe(1);
    expect(report.services.cancelledCount).toBe(1);
    // Billed amount must NOT include the cancelled line item (only the 50,000 halalas)
    expect(report.services.totalBilledHalalas).toBe(50000);
    expect(report.services.totalBilledSar).toBe("500.00");
  });
});
