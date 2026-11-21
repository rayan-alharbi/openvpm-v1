"use client";

import React, { useState, useMemo, useTransition } from "react";
import Link from "next/link";
import {
  FlaskConical,
  Search,
  Filter,
  Plus,
  Clock,
  CheckCircle2,
  AlertTriangle,
  FileText,
  Printer,
  ChevronRight,
  Eye,
  Check,
  Building2,
  DollarSign,
  Pipette,
  History,
  ShieldCheck,
  UserCheck,
  FileCheck,
  Download,
  Calendar,
  Layers,
  ArrowUpDown,
  Tag,
  Copy,
  CheckCheck,
  Sparkles,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatCurrency, formatRiyadhDate, formatRiyadhDateTime } from "@/lib/locale/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LabNavigation } from "@/components/labs/lab-navigation";
import {
  LabOrderStatusBadge,
  LabOrderPriorityBadge,
  LabSourceBadge,
  LabOrderBillingBadge,
  type LabOrderStatus,
  type LabOrderPriority,
  type LabSource,
} from "@/components/labs/lab-order-status-badge";
import {
  OverdueAlertBanner,
  type OverdueOrderSummary,
} from "@/components/labs/overdue-alert-banner";
import {
  PrintableRequisition,
  type PrintableRequisitionData,
} from "@/components/labs/printable-requisition";

export interface LabResultItem {
  id: string;
  testName: string;
  specimenNumber: string;
  resultValue: string;
  unit: string;
  referenceRange: string;
  resultFlag: "normal" | "abnormal" | "critical" | "unknown";
  status: "preliminary" | "reviewed" | "released" | "corrected";
  recordedBy: string;
  recordedAt: string;
  correction?: {
    previousValue: string;
    previousFlag: "normal" | "abnormal" | "critical" | "unknown";
    newValue: string;
    newFlag: "normal" | "abnormal" | "critical" | "unknown";
    correctionReason: string;
    correctedBy: string;
    correctedAt: string;
  } | null;
}

export interface LabOrderItem {
  id: string;
  orderNumber: string;
  accessionNumber: string;
  orderedAt: string;
  status: LabOrderStatus;
  priority: LabOrderPriority;
  labSource: LabSource;
  externalLabName?: string | null;
  externalLabReferenceNumber?: string | null;
  expectedTurnaroundHours: number;
  overdueAt: string;
  orderedByName: string;
  specialInstructions?: string | null;
  clinicalNotes?: string | null;
  billed: boolean;
  billedAt?: string | null;

  // Target: Patient or Herd
  targetType: "patient" | "herd";
  patient?: {
    id: string;
    name: string;
    species: string;
    breed?: string | null;
    sex?: string | null;
    ageOrDob?: string | null;
    microchipId?: string | null;
    ownerName: string;
    ownerPhone?: string | null;
  } | null;
  herd?: {
    id: string;
    name: string;
    holdingCode?: string | null;
    species: string;
    headCountCovered?: number | null;
    breederName: string;
    breederPhone?: string | null;
  } | null;

  // Specimens
  specimens: Array<{
    id: string;
    specimenNumber: string;
    barcode: string;
    specimenType: string;
    collectionMethod?: string | null;
    sampleCount: number;
    storageCondition: string;
    status: "pending_collection" | "collected" | "received_at_lab" | "rejected" | "processed";
    collectedAt?: string | null;
    collectedBy?: string | null;
  }>;

  // Catalog tests
  items: Array<{
    id: string;
    testName: string;
    testCode?: string | null;
    quantity: number;
    unitPrice: number;
  }>;

  // Results
  results: LabResultItem[];

  // Attachments
  attachments: Array<{
    id: string;
    fileName: string;
    fileSize: string;
    category: string;
    uploadedAt: string;
    approvedBy?: string | null;
    approvedAt?: string | null;
  }>;
}

// Initial realistic orders covering Saudi equine, avian/falcon, bovine, and ovine herds
const INITIAL_ORDERS: LabOrderItem[] = [
  {
    id: "ord-101",
    orderNumber: "LAB-20261120-0001",
    accessionNumber: "ACC-20261120-00042",
    orderedAt: "2026-11-20T08:30:00Z",
    status: "overdue",
    priority: "stat",
    labSource: "internal",
    expectedTurnaroundHours: 4,
    overdueAt: "2026-11-20T12:30:00Z",
    orderedByName: "Dr. Tariq Al-Mansoor, DVM",
    specialInstructions: "Suspected acute septicemia in dairy heifers. Immediate Gram stain & PCR required.",
    clinicalNotes: "Acute drop in milk yield, pyrexia 41.2°C across multiple heifers in Barn 3.",
    billed: true,
    billedAt: "2026-11-20T08:35:00Z",
    targetType: "herd",
    herd: {
      id: "herd-alkharj-12",
      name: "Al-Kharj Dairy Herd A-12 (قطيع الخرج أ-١٢)",
      holdingCode: "HOLD-SA-84920",
      species: "Bovine / Dairy Cattle (أبقار)",
      headCountCovered: 150,
      breederName: "Al-Watania Agriculture Co.",
      breederPhone: "+966 50 234 5678",
    },
    specimens: [
      {
        id: "spec-01",
        specimenNumber: "SPEC-001",
        barcode: "BAR-90812-BLD",
        specimenType: "Whole Blood (EDTA)",
        collectionMethod: "Jugular Venipuncture",
        sampleCount: 6,
        storageCondition: "Chilled (2-8°C)",
        status: "received_at_lab",
        collectedAt: "2026-11-20T09:00:00Z",
        collectedBy: "Tech. Ahmad Al-Zahrani",
      },
      {
        id: "spec-02",
        specimenNumber: "SPEC-002",
        barcode: "BAR-90813-MLK",
        specimenType: "Raw Milk (Quarter Samples)",
        collectionMethod: "Aseptic Composite Fore-milk",
        sampleCount: 12,
        storageCondition: "Chilled (2-8°C)",
        status: "received_at_lab",
        collectedAt: "2026-11-20T09:15:00Z",
        collectedBy: "Tech. Ahmad Al-Zahrani",
      },
      {
        id: "spec-03",
        specimenNumber: "SPEC-003",
        barcode: "BAR-90814-SWB",
        specimenType: "Nasal Swab",
        collectionMethod: "Deep Nasopharyngeal",
        sampleCount: 4,
        storageCondition: "Chilled (2-8°C)",
        status: "received_at_lab",
        collectedAt: "2026-11-20T09:25:00Z",
        collectedBy: "Tech. Ahmad Al-Zahrani",
      },
    ],
    items: [
      {
        id: "itm-1",
        testName: "Bovine Blood Panel & Complete Blood Count",
        testCode: "LAB-BOV-CBC",
        quantity: 6,
        unitPrice: 120,
      },
      {
        id: "itm-2",
        testName: "Bulk & Composite Milk Bacterial Culture & PCR",
        testCode: "LAB-MIC-PCR",
        quantity: 1,
        unitPrice: 450,
      },
    ],
    results: [
      {
        id: "res-01",
        testName: "Leukocyte Count (WBC)",
        specimenNumber: "SPEC-001",
        resultValue: "26.4",
        unit: "10^9/L",
        referenceRange: "4.0 - 12.0",
        resultFlag: "critical",
        status: "preliminary",
        recordedBy: "Tech. Sarah Al-Ghamdi",
        recordedAt: "2026-11-20T10:45:00Z",
        correction: null,
      },
      {
        id: "res-02",
        testName: "Band Neutrophils (Left Shift)",
        specimenNumber: "SPEC-001",
        resultValue: "18",
        unit: "%",
        referenceRange: "0 - 2",
        resultFlag: "critical",
        status: "preliminary",
        recordedBy: "Tech. Sarah Al-Ghamdi",
        recordedAt: "2026-11-20T10:45:00Z",
        correction: null,
      },
    ],
    attachments: [],
  },
  {
    id: "ord-102",
    orderNumber: "LAB-20261120-0002",
    accessionNumber: "ACC-20261120-00043",
    orderedAt: "2026-11-20T09:15:00Z",
    status: "corrected",
    priority: "routine",
    labSource: "internal",
    expectedTurnaroundHours: 24,
    overdueAt: "2026-11-21T09:15:00Z",
    orderedByName: "Dr. Sarah Chen, DVM",
    specialInstructions: "Pre-hunting season health clearance for championship falcon.",
    clinicalNotes: "Mild lethargy, crop stasis evaluated.",
    billed: true,
    billedAt: "2026-11-20T09:20:00Z",
    targetType: "patient",
    patient: {
      id: "pat-falcon-01",
      name: "Shaheen (شاهين)",
      species: "Avian / Falcon (صقر)",
      breed: "Saker Falcon (صقر حر)",
      sex: "Male",
      ageOrDob: "3 years",
      microchipId: "985141002341992",
      ownerName: "Saud Al-Otaibi",
      ownerPhone: "+966 55 123 4567",
    },
    specimens: [
      {
        id: "spec-04",
        specimenNumber: "SPEC-001",
        barcode: "BAR-77123-AVN",
        specimenType: "Whole Blood (Heparin microtainer)",
        collectionMethod: "Brachial Venipuncture",
        sampleCount: 2,
        storageCondition: "Ambient (20-24°C)",
        status: "processed",
        collectedAt: "2026-11-20T09:30:00Z",
        collectedBy: "Dr. Sarah Chen, DVM",
      },
    ],
    items: [
      {
        id: "itm-3",
        testName: "Avian CBC & Chemistry Profile (Falcon)",
        testCode: "LAB-AVN-PRO",
        quantity: 1,
        unitPrice: 380,
      },
    ],
    results: [
      {
        id: "res-03",
        testName: "Aspartate Aminotransferase (AST)",
        specimenNumber: "SPEC-001",
        resultValue: "285",
        unit: "U/L",
        referenceRange: "80 - 240",
        resultFlag: "abnormal",
        status: "corrected",
        recordedBy: "Tech. Reem Al-Dosari",
        recordedAt: "2026-11-20T11:00:00Z",
        correction: {
          previousValue: "135",
          previousFlag: "normal",
          newValue: "285",
          newFlag: "abnormal",
          correctionReason:
            "Re-analyzed after recalibration of chemistry disk; initial value diluted due to hemolyzed micro-sample.",
          correctedBy: "Dr. Sarah Chen, DVM (Licensed Veterinarian)",
          correctedAt: "2026-11-20T13:40:00Z",
        },
      },
      {
        id: "res-04",
        testName: "Uric Acid",
        specimenNumber: "SPEC-001",
        resultValue: "6.2",
        unit: "mg/dL",
        referenceRange: "2.0 - 10.0",
        resultFlag: "normal",
        status: "released",
        recordedBy: "Tech. Reem Al-Dosari",
        recordedAt: "2026-11-20T11:00:00Z",
        correction: null,
      },
    ],
    attachments: [
      {
        id: "att-01",
        fileName: "Shaheen_Avian_Biochemistry_Panel.pdf",
        fileSize: "320 KB",
        category: "lab-results",
        uploadedAt: "2026-11-20T14:00:00Z",
        approvedBy: "Dr. Sarah Chen, DVM",
        approvedAt: "2026-11-20T14:10:00Z",
      },
    ],
  },
  {
    id: "ord-103",
    orderNumber: "LAB-20261120-0003",
    accessionNumber: "ACC-20261120-00044",
    orderedAt: "2026-11-19T14:00:00Z",
    status: "released",
    priority: "urgent",
    labSource: "external_lab",
    externalLabName: "Al-Khaldiah Equine Diagnostics",
    externalLabReferenceNumber: "AK-EQ-2026-881",
    expectedTurnaroundHours: 12,
    overdueAt: "2026-11-20T02:00:00Z",
    orderedByName: "Dr. Faisal Al-Harbi, DVM",
    specialInstructions: "High performance endurance stallion - evaluate muscle enzyme markers.",
    clinicalNotes: "Post-exercise stiffness, brown tinted urine (suspected rhabdomyolysis / tying-up).",
    billed: true,
    billedAt: "2026-11-19T14:10:00Z",
    targetType: "patient",
    patient: {
      id: "pat-horse-01",
      name: "Najm (نجم)",
      species: "Equine (خيل)",
      breed: "Purebred Arabian Horse (أصيل)",
      sex: "Stallion",
      ageOrDob: "6 years",
      microchipId: "985141009827611",
      ownerName: "Sheikh Abdulaziz Al-Muqrin",
      ownerPhone: "+966 54 888 9911",
    },
    specimens: [
      {
        id: "spec-05",
        specimenNumber: "SPEC-001",
        barcode: "BAR-EQ-10029",
        specimenType: "Serum Separator (SST)",
        collectionMethod: "Jugular Aseptic",
        sampleCount: 2,
        storageCondition: "Refrigerated (2-8°C)",
        status: "processed",
        collectedAt: "2026-11-19T14:20:00Z",
        collectedBy: "Tech. Khalid Al-Otaibi",
      },
    ],
    items: [
      {
        id: "itm-4",
        testName: "Equine Creatine Kinase (CK) & AST Profile",
        testCode: "LAB-EQ-CK",
        quantity: 1,
        unitPrice: 520,
      },
    ],
    results: [
      {
        id: "res-05",
        testName: "Creatine Kinase (CK)",
        specimenNumber: "SPEC-001",
        resultValue: "8450",
        unit: "U/L",
        referenceRange: "150 - 450",
        resultFlag: "critical",
        status: "released",
        recordedBy: "Ext Lab Ref: AK-EQ-2026-881",
        recordedAt: "2026-11-19T18:30:00Z",
        correction: null,
      },
      {
        id: "res-06",
        testName: "Serum Myoglobin",
        specimenNumber: "SPEC-001",
        resultValue: "Elevated / Positive",
        unit: "ng/mL",
        referenceRange: "Negative (<50)",
        resultFlag: "critical",
        status: "released",
        recordedBy: "Ext Lab Ref: AK-EQ-2026-881",
        recordedAt: "2026-11-19T18:30:00Z",
        correction: null,
      },
    ],
    attachments: [
      {
        id: "att-02",
        fileName: "AlKhaldiah_Ref_AK-EQ-2026-881_FullReport.pdf",
        fileSize: "780 KB",
        category: "lab-results",
        uploadedAt: "2026-11-19T19:00:00Z",
        approvedBy: "Dr. Faisal Al-Harbi, DVM",
        approvedAt: "2026-11-19T19:15:00Z",
      },
    ],
  },
  {
    id: "ord-104",
    orderNumber: "LAB-20261120-0004",
    accessionNumber: "ACC-20261120-00045",
    orderedAt: "2026-11-19T10:00:00Z",
    status: "overdue",
    priority: "urgent",
    labSource: "internal",
    expectedTurnaroundHours: 18,
    overdueAt: "2026-11-20T04:00:00Z",
    orderedByName: "Dr. Tariq Al-Mansoor, DVM",
    specialInstructions: "Brucellosis screening for pastoral sheep export.",
    clinicalNotes: "Export quarantine clearance requirement.",
    billed: false,
    targetType: "herd",
    herd: {
      id: "herd-najd-99",
      name: "Najd Sheep Farm (مزرعة أغنام نجد)",
      holdingCode: "HOLD-SA-12944",
      species: "Ovine / Awassi Sheep (ضأن نعيمي)",
      headCountCovered: 320,
      breederName: "Ibrahim Al-Najdi",
      breederPhone: "+966 56 333 7744",
    },
    specimens: [
      {
        id: "spec-06",
        specimenNumber: "SPEC-001",
        barcode: "BAR-SHP-88121",
        specimenType: "Serum (Plain Tube)",
        collectionMethod: "Jugular Venipuncture",
        sampleCount: 20,
        storageCondition: "Refrigerated (2-8°C)",
        status: "received_at_lab",
        collectedAt: "2026-11-19T11:00:00Z",
        collectedBy: "Tech. Ahmad Al-Zahrani",
      },
    ],
    items: [
      {
        id: "itm-5",
        testName: "Brucellosis Rose Bengal Antigen Test (20 Samples Pool)",
        testCode: "LAB-BRUC-RB",
        quantity: 20,
        unitPrice: 45,
      },
    ],
    results: [],
    attachments: [],
  },
  {
    id: "ord-105",
    orderNumber: "LAB-20261120-0005",
    accessionNumber: "ACC-20261120-00046",
    orderedAt: "2026-11-20T11:00:00Z",
    status: "sample_collected",
    priority: "routine",
    labSource: "internal",
    expectedTurnaroundHours: 24,
    overdueAt: "2026-11-21T11:00:00Z",
    orderedByName: "Dr. Sarah Chen, DVM",
    specialInstructions: "Camel mineral panel & trace elements.",
    clinicalNotes: "Evaluate copper and selenium deficiency in racing dromedary.",
    billed: false,
    targetType: "patient",
    patient: {
      id: "pat-camel-02",
      name: "Maha (مها)",
      species: "Camelus dromedarius (إبل)",
      breed: "Majaheem (مجاهيم)",
      sex: "Female",
      ageOrDob: "4 years",
      microchipId: "985141005541003",
      ownerName: "Nasser Al-Hajri",
      ownerPhone: "+966 50 777 2233",
    },
    specimens: [
      {
        id: "spec-07",
        specimenNumber: "SPEC-001",
        barcode: "BAR-CML-44012",
        specimenType: "Serum & Whole Blood",
        collectionMethod: "Jugular Venipuncture",
        sampleCount: 3,
        storageCondition: "Chilled (2-8°C)",
        status: "collected",
        collectedAt: "2026-11-20T11:30:00Z",
        collectedBy: "Tech. Ahmad Al-Zahrani",
      },
    ],
    items: [
      {
        id: "itm-6",
        testName: "Dromedary Comprehensive Mineral & Trace Elements",
        testCode: "LAB-CML-MIN",
        quantity: 1,
        unitPrice: 420,
      },
    ],
    results: [],
    attachments: [],
  },
  {
    id: "ord-106",
    orderNumber: "LAB-20261120-0006",
    accessionNumber: "ACC-20261120-00047",
    orderedAt: "2026-11-20T12:00:00Z",
    status: "ordered",
    priority: "routine",
    labSource: "internal",
    expectedTurnaroundHours: 24,
    overdueAt: "2026-11-21T12:00:00Z",
    orderedByName: "Dr. Faisal Al-Harbi, DVM",
    specialInstructions: "Pre-anesthetic wellness panel for domestic cat dental procedure.",
    clinicalNotes: "Healthy routine screening.",
    billed: false,
    targetType: "patient",
    patient: {
      id: "pat-cat-03",
      name: "Luna",
      species: "Feline (قطط)",
      breed: "Domestic Shorthair",
      sex: "Female / Spayed",
      ageOrDob: "2 years",
      microchipId: "985141008819022",
      ownerName: "Mona Al-Saleh",
      ownerPhone: "+966 53 444 8899",
    },
    specimens: [
      {
        id: "spec-08",
        specimenNumber: "SPEC-001",
        barcode: "BAR-FEL-10041",
        specimenType: "Whole Blood (EDTA)",
        collectionMethod: "Cephalic Venipuncture",
        sampleCount: 1,
        storageCondition: "Ambient (20-24°C)",
        status: "pending_collection",
        collectedAt: null,
        collectedBy: null,
      },
    ],
    items: [
      {
        id: "itm-7",
        testName: "Pre-Anesthetic Chemistry Profile & CBC",
        testCode: "LAB-FEL-PRE",
        quantity: 1,
        unitPrice: 260,
      },
    ],
    results: [],
    attachments: [],
  },
];

type FilterType = "all" | "preliminary" | "needs_review" | "overdue" | "herds" | "patients";

export default function LabOrdersPage() {
  const [orders, setOrders] = useState<LabOrderItem[]>(INITIAL_ORDERS);
  const [activeFilter, setActiveFilter] = useState<FilterType>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [priorityFilter, setPriorityFilter] = useState<string>("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");

  // Selection for Detail Modal & Printable Requisition
  const [selectedOrder, setSelectedOrder] = useState<LabOrderItem | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [printableOrder, setPrintableOrder] = useState<LabOrderItem | null>(null);
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  // New Order Form State
  const [newOrderForm, setNewOrderForm] = useState({
    targetType: "patient" as "patient" | "herd",
    name: "",
    species: "Bovine / Dairy Cattle",
    holdingOrMicrochip: "",
    ownerOrBreeder: "",
    phone: "",
    priority: "routine" as LabOrderPriority,
    labSource: "internal" as LabSource,
    externalLabName: "",
    testName: "Complete Diagnostic Panel",
    testPrice: 350,
    specimenType: "Whole Blood (EDTA)",
    sampleCount: 2,
    storageCondition: "Chilled (2-8°C)",
    notes: "",
  });

  // Calculate Overdue Orders
  const overdueOrdersSummary: OverdueOrderSummary[] = useMemo(() => {
    return orders
      .filter((o) => o.status === "overdue")
      .map((o) => {
        const target =
          o.targetType === "herd" && o.herd ? o.herd.name : o.patient?.name || "Unknown";
        // Calculate rough hours overdue from current mock time
        const hoursOverdue = Math.max(
          Math.round((Date.now() - new Date(o.overdueAt).getTime()) / (1000 * 60 * 60)),
          2
        );
        return {
          id: o.id,
          orderNumber: o.orderNumber,
          accessionNumber: o.accessionNumber,
          targetName: target,
          priority: o.priority,
          hoursOverdue,
          expectedTurnaroundHours: o.expectedTurnaroundHours,
        };
      });
  }, [orders]);

  // Filtered orders list
  const filteredOrders = useMemo(() => {
    return orders.filter((order) => {
      // Filter tab
      if (activeFilter === "preliminary" && order.status !== "preliminary") return false;
      if (
        activeFilter === "needs_review" &&
        order.status !== "preliminary" &&
        order.status !== "reviewed"
      )
        return false;
      if (activeFilter === "overdue" && order.status !== "overdue") return false;
      if (activeFilter === "herds" && order.targetType !== "herd") return false;
      if (activeFilter === "patients" && order.targetType !== "patient") return false;

      // Priority filter
      if (priorityFilter !== "all" && order.priority !== priorityFilter) return false;

      // Lab Source filter
      if (sourceFilter !== "all" && order.labSource !== sourceFilter) return false;

      // Search Query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesAccession = order.accessionNumber.toLowerCase().includes(q);
        const matchesOrderNum = order.orderNumber.toLowerCase().includes(q);
        const matchesVet = order.orderedByName.toLowerCase().includes(q);
        const targetName =
          order.targetType === "herd"
            ? `${order.herd?.name || ""} ${order.herd?.holdingCode || ""} ${order.herd?.breederName || ""}`
            : `${order.patient?.name || ""} ${order.patient?.microchipId || ""} ${order.patient?.ownerName || ""}`;
        const matchesTarget = targetName.toLowerCase().includes(q);
        const matchesBarcode = order.specimens.some((s) => s.barcode.toLowerCase().includes(q));

        if (!matchesAccession && !matchesOrderNum && !matchesVet && !matchesTarget && !matchesBarcode) {
          return false;
        }
      }

      return true;
    });
  }, [orders, activeFilter, priorityFilter, sourceFilter, searchQuery]);

  // Handle Review & Sign-Off
  const handleReviewAndRelease = (orderId: string) => {
    setOrders((prev) =>
      prev.map((o) => {
        if (o.id === orderId) {
          return {
            ...o,
            status: "released",
            results: o.results.map((r) => ({ ...r, status: "released" })),
          };
        }
        return o;
      })
    );

    if (selectedOrder?.id === orderId) {
      setSelectedOrder((prev) =>
        prev
          ? {
              ...prev,
              status: "released",
              results: prev.results.map((r) => ({ ...r, status: "released" })),
            }
          : null
      );
    }

    toast.success("Order signed off & released · تم اعتماد وإصدار نتائج التحليل بنجاح", {
      description: "Signed off by Dr. Sarah Chen, DVM. Diagnostic report is now available.",
    });
  };

  // Handle Idempotent Billing
  const handleBillOrder = (orderId: string) => {
    setOrders((prev) =>
      prev.map((o) => {
        if (o.id === orderId) {
          return {
            ...o,
            billed: true,
            billedAt: new Date().toISOString(),
          };
        }
        return o;
      })
    );

    if (selectedOrder?.id === orderId) {
      setSelectedOrder((prev) =>
        prev
          ? {
              ...prev,
              billed: true,
              billedAt: new Date().toISOString(),
            }
          : null
      );
    }

    toast.success("Order successfully billed · تمت فوترة الطلب بنجاح", {
      description: "Charges linked idempotently to client ledger.",
    });
  };

  // Handle Create Order
  const handleCreateOrder = (e: React.FormEvent) => {
    e.preventDefault();
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    const newOrderNumber = `LAB-${dateStr}-${randomSuffix}`;
    const newAccessionNumber = `ACC-${dateStr}-00${Math.floor(10 + Math.random() * 89)}`;

    const newOrder: LabOrderItem = {
      id: `ord-${Date.now()}`,
      orderNumber: newOrderNumber,
      accessionNumber: newAccessionNumber,
      orderedAt: new Date().toISOString(),
      status: "ordered",
      priority: newOrderForm.priority,
      labSource: newOrderForm.labSource,
      externalLabName:
        newOrderForm.labSource === "external_lab" ? newOrderForm.externalLabName : null,
      expectedTurnaroundHours:
        newOrderForm.priority === "stat" ? 4 : newOrderForm.priority === "urgent" ? 12 : 24,
      overdueAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
      orderedByName: "Dr. Sarah Chen, DVM",
      specialInstructions: newOrderForm.notes,
      clinicalNotes: newOrderForm.notes,
      billed: false,
      targetType: newOrderForm.targetType,
      patient:
        newOrderForm.targetType === "patient"
          ? {
              id: `pat-${Date.now()}`,
              name: newOrderForm.name || "Unnamed Patient",
              species: newOrderForm.species,
              microchipId: newOrderForm.holdingOrMicrochip,
              ownerName: newOrderForm.ownerOrBreeder || "Individual Owner",
              ownerPhone: newOrderForm.phone,
            }
          : null,
      herd:
        newOrderForm.targetType === "herd"
          ? {
              id: `herd-${Date.now()}`,
              name: newOrderForm.name || "Livestock Herd",
              holdingCode: newOrderForm.holdingOrMicrochip || "HOLD-SA-0000",
              species: newOrderForm.species,
              headCountCovered: 50,
              breederName: newOrderForm.ownerOrBreeder || "Livestock Breeder",
              breederPhone: newOrderForm.phone,
            }
          : null,
      specimens: [
        {
          id: `spec-${Date.now()}`,
          specimenNumber: "SPEC-001",
          barcode: `BAR-${Math.floor(10000 + Math.random() * 90000)}`,
          specimenType: newOrderForm.specimenType,
          sampleCount: newOrderForm.sampleCount,
          storageCondition: newOrderForm.storageCondition,
          status: "pending_collection",
          collectedAt: null,
          collectedBy: null,
        },
      ],
      items: [
        {
          id: `itm-${Date.now()}`,
          testName: newOrderForm.testName,
          testCode: "LAB-REQ-01",
          quantity: 1,
          unitPrice: Number(newOrderForm.testPrice) || 250,
        },
      ],
      results: [],
      attachments: [],
    };

    setOrders((prev) => [newOrder, ...prev]);
    setIsCreateOpen(false);
    toast.success("Lab Order Created · تم إنشاء طلب التحليل بنجاح", {
      description: `Accession number ${newAccessionNumber} issued. Ready for specimen intake.`,
    });
  };

  const copyAccession = (accession: string) => {
    navigator.clipboard.writeText(accession);
    toast.info(`Copied accession ${accession} to clipboard`);
  };

  return (
    <div className="space-y-6 p-4 sm:p-6 max-w-7xl mx-auto">
      {/* Top Workspace Navigation */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <LabNavigation active="orders" />

        {/* Action Button */}
        <div className="flex items-center gap-2">
          <Button
            onClick={() => setIsCreateOpen(true)}
            className="gap-2 bg-slate-900 text-white hover:bg-slate-800 shadow-sm"
          >
            <Plus className="h-4 w-4" />
            <span>New Lab Order · طلب فحص جديد</span>
          </Button>
        </div>
      </div>

      {/* Page Title & Operational Metrics */}
      <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 border-b pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2.5">
            <FlaskConical className="h-6 w-6 text-primary" />
            <span>Saudi Lab Orders &amp; Diagnostics</span>
            <span className="text-base font-normal text-muted-foreground font-arabic">
              إدارة طلبات الفحوصات المخبرية
            </span>
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Tracking accession barcodes, multi-specimen herds &amp; patients, attributed result corrections, and Riyadh SLA turnaround.
          </p>
        </div>

        <div className="flex items-center gap-4 text-xs font-medium text-muted-foreground">
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            <span>Riyadh Time (AST UTC+3)</span>
          </div>
          <div className="flex items-center gap-1.5 tabular-nums">
            <Layers className="h-3.5 w-3.5" />
            <span>{orders.length} Active Orders</span>
          </div>
        </div>
      </div>

      {/* Operational Overdue Alert Banner */}
      {overdueOrdersSummary.length > 0 && (
        <OverdueAlertBanner
          overdueOrders={overdueOrdersSummary}
          isFilterActive={activeFilter === "overdue"}
          onFilterOverdue={() =>
            setActiveFilter((prev) => (prev === "overdue" ? "all" : "overdue"))
          }
        />
      )}

      {/* Controls Bar: Search & Operational Filter Tabs */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={activeFilter === "all" ? "default" : "outline"}
            size="sm"
            onClick={() => setActiveFilter("all")}
            className="text-xs h-8"
          >
            All Orders ({orders.length})
          </Button>
          <Button
            variant={activeFilter === "preliminary" ? "default" : "outline"}
            size="sm"
            onClick={() => setActiveFilter("preliminary")}
            className="text-xs h-8 gap-1.5"
          >
            <FlaskConical className="h-3 w-3 text-amber-500" />
            Preliminary · نتائج أولية
            <span className="tabular-nums ms-1 opacity-75">
              ({orders.filter((o) => o.status === "preliminary").length})
            </span>
          </Button>
          <Button
            variant={activeFilter === "needs_review" ? "default" : "outline"}
            size="sm"
            onClick={() => setActiveFilter("needs_review")}
            className="text-xs h-8 gap-1.5"
          >
            <ShieldCheck className="h-3 w-3 text-indigo-500" />
            Needs Review · بانتظار الاعتماد
            <span className="tabular-nums ms-1 opacity-75">
              ({orders.filter((o) => o.status === "preliminary" || o.status === "reviewed").length})
            </span>
          </Button>
          <Button
            variant={activeFilter === "overdue" ? "default" : "outline"}
            size="sm"
            onClick={() => setActiveFilter("overdue")}
            className={cn(
              "text-xs h-8 gap-1.5",
              overdueOrdersSummary.length > 0 && activeFilter !== "overdue" && "border-rose-400 text-rose-700"
            )}
          >
            <AlertTriangle className="h-3 w-3 text-rose-500" />
            Overdue · متأخرة
            <span className="tabular-nums ms-1 font-bold">
              ({overdueOrdersSummary.length})
            </span>
          </Button>
          <Button
            variant={activeFilter === "herds" ? "default" : "outline"}
            size="sm"
            onClick={() => setActiveFilter("herds")}
            className="text-xs h-8"
          >
            Herds &amp; Flocks · القطعان
            <span className="tabular-nums ms-1 opacity-75">
              ({orders.filter((o) => o.targetType === "herd").length})
            </span>
          </Button>
          <Button
            variant={activeFilter === "patients" ? "default" : "outline"}
            size="sm"
            onClick={() => setActiveFilter("patients")}
            className="text-xs h-8"
          >
            Patients · المرضى
            <span className="tabular-nums ms-1 opacity-75">
              ({orders.filter((o) => o.targetType === "patient").length})
            </span>
          </Button>
        </div>

        {/* Search & Auxiliary Selects */}
        <div className="flex flex-col sm:flex-row items-center gap-3">
          <div className="relative flex-1 w-full">
            <Search className="absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search by Accession #, Order #, Patient, Herd, Barcode, or Veterinarian..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="ps-9 h-9 text-xs sm:text-sm bg-background"
            />
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            {/* Priority Filter */}
            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value)}
              className="h-9 rounded-md border border-input bg-background px-3 py-1 text-xs text-foreground shadow-sm focus:outline-none focus:ring-1 focus:ring-ring"
              aria-label="Filter by priority"
            >
              <option value="all">All Priorities</option>
              <option value="stat">STAT only (فوري)</option>
              <option value="urgent">Urgent (عاجل)</option>
              <option value="routine">Routine (عادي)</option>
            </select>

            {/* Source Filter */}
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="h-9 rounded-md border border-input bg-background px-3 py-1 text-xs text-foreground shadow-sm focus:outline-none focus:ring-1 focus:ring-ring"
              aria-label="Filter by source"
            >
              <option value="all">All Lab Sources</option>
              <option value="internal">Internal Lab (داخلي)</option>
              <option value="external_lab">External Lab (خارجي)</option>
            </select>
          </div>
        </div>
      </div>

      {/* Main Lab Orders Table */}
      <div className="rounded-xl border bg-card text-card-foreground shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-start text-xs border-collapse">
            <thead>
              <tr className="border-b bg-muted/40 text-muted-foreground text-[11px] font-semibold uppercase tracking-wider">
                <th className="px-4 py-3 text-start">Accession / Priority</th>
                <th className="px-4 py-3 text-start">Target (Patient vs Herd)</th>
                <th className="px-4 py-3 text-start">Order Date (Riyadh AST)</th>
                <th className="px-4 py-3 text-start">Status</th>
                <th className="px-4 py-3 text-start">Lab Source</th>
                <th className="px-4 py-3 text-start">Specimens</th>
                <th className="px-4 py-3 text-start">Billing</th>
                <th className="px-4 py-3 text-end">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredOrders.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-muted-foreground">
                    <FlaskConical className="h-8 w-8 mx-auto mb-2 opacity-40" />
                    <p className="font-medium text-sm">No lab orders match the selected filters.</p>
                    <p className="text-xs text-muted-foreground/80 mt-1">
                      Try clearing filters or search terms.
                    </p>
                  </td>
                </tr>
              ) : (
                filteredOrders.map((order) => {
                  const isHerd = order.targetType === "herd";
                  const targetName = isHerd
                    ? order.herd?.name || "Herd"
                    : order.patient?.name || "Patient";
                  const targetSub = isHerd
                    ? `${order.herd?.species} · ${order.herd?.holdingCode || "Holding"} · ${order.herd?.headCountCovered || ""} head`
                    : `${order.patient?.species} ${order.patient?.breed ? `· ${order.patient?.breed}` : ""} · Owner: ${order.patient?.ownerName}`;

                  return (
                    <tr
                      key={order.id}
                      className={cn(
                        "hover:bg-muted/30 transition-colors group",
                        order.status === "overdue" && "bg-rose-50/30 dark:bg-rose-950/10"
                      )}
                    >
                      {/* Accession & Priority */}
                      <td className="px-4 py-3.5 align-middle">
                        <div className="space-y-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-bold text-foreground text-xs select-all">
                              {order.accessionNumber}
                            </span>
                            <button
                              onClick={() => copyAccession(order.accessionNumber)}
                              className="text-muted-foreground hover:text-foreground p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                              title="Copy Accession Number"
                            >
                              <Copy className="h-3 w-3" />
                            </button>
                          </div>
                          <div className="flex items-center gap-2">
                            <LabOrderPriorityBadge
                              priority={order.priority}
                              showIcon={true}
                              bilingual={false}
                            />
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {order.orderNumber}
                            </span>
                          </div>
                        </div>
                      </td>

                      {/* Target: Patient vs Herd */}
                      <td className="px-4 py-3.5 align-middle">
                        <div className="space-y-0.5 max-w-xs">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-foreground text-sm leading-tight">
                              {targetName}
                            </span>
                            <Badge
                              variant="outline"
                              className={cn(
                                "text-[10px] px-1.5 py-0 font-normal",
                                isHerd
                                  ? "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300"
                                  : "bg-blue-50 text-blue-800 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300"
                              )}
                            >
                              {isHerd ? "Herd · قطيع" : "Patient · فردي"}
                            </Badge>
                          </div>
                          <p className="text-[11px] text-muted-foreground truncate">{targetSub}</p>
                        </div>
                      </td>

                      {/* Order Date (Asia/Riyadh) */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <div className="space-y-0.5 tabular-nums">
                          <span className="font-medium text-foreground block">
                            {formatRiyadhDate(order.orderedAt, "en-US")}
                          </span>
                          <span className="text-[11px] text-muted-foreground block">
                            {formatRiyadhDateTime(order.orderedAt, "en-US").split(",")[1]?.trim() || "AST"}
                          </span>
                        </div>
                      </td>

                      {/* Status Badge */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <LabOrderStatusBadge status={order.status} bilingual={true} />
                      </td>

                      {/* Lab Source */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <LabSourceBadge
                          source={order.labSource}
                          externalLabName={order.externalLabName}
                          bilingual={false}
                        />
                      </td>

                      {/* Specimens */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <div className="space-y-0.5">
                          <span className="font-medium text-foreground block">
                            {order.specimens.length} Specimen{order.specimens.length > 1 ? "s" : ""}
                          </span>
                          <span className="text-[11px] text-muted-foreground block truncate max-w-[140px]">
                            {order.specimens.map((s) => s.specimenType.split(" ")[0]).join(", ")}
                          </span>
                        </div>
                      </td>

                      {/* Billing Status */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <LabOrderBillingBadge billed={order.billed} billedAt={order.billedAt} />
                      </td>

                      {/* Actions */}
                      <td className="px-4 py-3.5 align-middle text-end whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setSelectedOrder(order);
                              setIsDetailOpen(true);
                            }}
                            className="h-8 gap-1 text-xs"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>Details</span>
                          </Button>

                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setPrintableOrder(order)}
                            className="h-8 gap-1 text-xs"
                            title="Print Requisition & Chain of Custody"
                          >
                            <Printer className="h-3.5 w-3.5" />
                            <span className="sr-only sm:not-sr-only">Print</span>
                          </Button>

                          {(order.status === "preliminary" || order.status === "reviewed") && (
                            <Button
                              variant="default"
                              size="sm"
                              onClick={() => handleReviewAndRelease(order.id)}
                              className="h-8 gap-1 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                              title="Sign off and release results"
                            >
                              <ShieldCheck className="h-3.5 w-3.5" />
                              <span>Release</span>
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Order Detail Modal / Drawer */}
      {selectedOrder && (
        <Dialog open={isDetailOpen} onOpenChange={setIsDetailOpen}>
          <DialogContent className="max-w-4xl max-h-[92vh] overflow-y-auto p-6">
            <DialogHeader className="border-b pb-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <DialogTitle className="text-lg font-bold">
                      Order {selectedOrder.orderNumber}
                    </DialogTitle>
                    <span className="font-mono text-xs bg-muted px-2 py-0.5 rounded font-semibold select-all">
                      {selectedOrder.accessionNumber}
                    </span>
                  </div>
                  <DialogDescription className="text-xs">
                    Ordered by {selectedOrder.orderedByName} on{" "}
                    {formatRiyadhDateTime(selectedOrder.orderedAt, "en-US")} (Asia/Riyadh AST)
                  </DialogDescription>
                </div>

                <div className="flex items-center gap-2">
                  <LabOrderStatusBadge status={selectedOrder.status} bilingual={true} />
                  <LabOrderPriorityBadge priority={selectedOrder.priority} bilingual={false} />
                  <LabSourceBadge
                    source={selectedOrder.labSource}
                    externalLabName={selectedOrder.externalLabName}
                    bilingual={false}
                  />
                </div>
              </div>
            </DialogHeader>

            <div className="space-y-6 pt-2 text-xs">
              {/* Target / Subject Info Card */}
              <div className="rounded-lg border bg-muted/20 p-4 space-y-3">
                <div className="flex justify-between items-center border-b pb-2">
                  <h3 className="font-bold uppercase tracking-wider text-muted-foreground text-[11px]">
                    Target Information ·{" "}
                    {selectedOrder.targetType === "herd"
                      ? "Livestock Herd (قطيع)"
                      : "Individual Patient (فردي)"}
                  </h3>
                  <Badge variant="outline" className="text-[10px]">
                    {selectedOrder.targetType === "herd" ? "Herd Mode" : "Patient Mode"}
                  </Badge>
                </div>

                {selectedOrder.targetType === "herd" && selectedOrder.herd ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <span className="text-muted-foreground block text-[11px]">Herd / Flock Name</span>
                      <span className="font-bold text-foreground">{selectedOrder.herd.name}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[11px]">Holding / Farm Code</span>
                      <span className="font-mono font-semibold text-foreground">
                        {selectedOrder.herd.holdingCode || "N/A"}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[11px]">Species &amp; Head Count</span>
                      <span className="font-medium text-foreground">
                        {selectedOrder.herd.species} · {selectedOrder.herd.headCountCovered} head
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[11px]">Breeder / Contact</span>
                      <span className="font-medium text-foreground">
                        {selectedOrder.herd.breederName} ({selectedOrder.herd.breederPhone || "—"})
                      </span>
                    </div>
                  </div>
                ) : selectedOrder.patient ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <span className="text-muted-foreground block text-[11px]">Patient Name</span>
                      <span className="font-bold text-foreground">{selectedOrder.patient.name}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[11px]">Species / Breed</span>
                      <span className="font-medium text-foreground">
                        {selectedOrder.patient.species} {selectedOrder.patient.breed ? `· ${selectedOrder.patient.breed}` : ""}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[11px]">Microchip ID</span>
                      <span className="font-mono font-semibold text-foreground">
                        {selectedOrder.patient.microchipId || "None"}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[11px]">Owner / Contact</span>
                      <span className="font-medium text-foreground">
                        {selectedOrder.patient.ownerName} ({selectedOrder.patient.ownerPhone || "—"})
                      </span>
                    </div>
                  </div>
                ) : null}

                {(selectedOrder.clinicalNotes || selectedOrder.specialInstructions) && (
                  <div className="border-t pt-2 grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                    {selectedOrder.clinicalNotes && (
                      <div>
                        <span className="font-semibold text-muted-foreground">Clinical Notes: </span>
                        <span>{selectedOrder.clinicalNotes}</span>
                      </div>
                    )}
                    {selectedOrder.specialInstructions && (
                      <div>
                        <span className="font-semibold text-muted-foreground">Special Instructions: </span>
                        <span>{selectedOrder.specialInstructions}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Specimens Section */}
              <div className="space-y-2">
                <div className="flex justify-between items-center">
                  <h3 className="font-bold uppercase tracking-wider text-muted-foreground text-[11px]">
                    Specimens ({selectedOrder.specimens.length})
                  </h3>
                </div>

                <div className="rounded-lg border overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                    <thead className="bg-muted/40 border-b text-muted-foreground text-[11px]">
                      <tr>
                        <th className="px-3 py-2 text-start font-semibold">Specimen #</th>
                        <th className="px-3 py-2 text-start font-semibold">Barcode</th>
                        <th className="px-3 py-2 text-start font-semibold">Type</th>
                        <th className="px-3 py-2 text-start font-semibold">Count</th>
                        <th className="px-3 py-2 text-start font-semibold">Storage</th>
                        <th className="px-3 py-2 text-start font-semibold">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {selectedOrder.specimens.map((spec) => (
                        <tr key={spec.id} className="hover:bg-muted/20">
                          <td className="px-3 py-2 font-mono font-bold">{spec.specimenNumber}</td>
                          <td className="px-3 py-2 font-mono text-muted-foreground">{spec.barcode}</td>
                          <td className="px-3 py-2 font-medium">{spec.specimenType}</td>
                          <td className="px-3 py-2 tabular-nums">{spec.sampleCount}</td>
                          <td className="px-3 py-2">{spec.storageCondition}</td>
                          <td className="px-3 py-2">
                            <Badge variant="outline" className="text-[10px] capitalize">
                              {spec.status.replace(/_/g, " ")}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                </div>
              </div>

              {/* Results Table (with attributed corrections highlighted!) */}
              <div className="space-y-2">
                <div className="flex justify-between items-center">
                  <h3 className="font-bold uppercase tracking-wider text-muted-foreground text-[11px]">
                    Diagnostic Results &amp; Attributed Corrections Audit
                  </h3>
                  <span className="text-[10px] text-muted-foreground">
                    Chronological audit trail preserved
                  </span>
                </div>

                {selectedOrder.results.length === 0 ? (
                  <div className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">
                    <Pipette className="h-6 w-6 mx-auto mb-1 opacity-50" />
                    <p className="font-medium">No results entered yet.</p>
                    <p className="text-[11px] text-muted-foreground/80">
                      Results will appear once lab analyzers report initial values.
                    </p>
                  </div>
                ) : (
                  <div className="rounded-lg border overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                      <thead className="bg-muted/40 border-b text-muted-foreground text-[11px]">
                        <tr>
                          <th className="px-3 py-2 text-start font-semibold">Test Name</th>
                          <th className="px-3 py-2 text-start font-semibold">Result Value &amp; Lineage</th>
                          <th className="px-3 py-2 text-start font-semibold">Unit</th>
                          <th className="px-3 py-2 text-start font-semibold">Reference Range</th>
                          <th className="px-3 py-2 text-start font-semibold">Flag</th>
                          <th className="px-3 py-2 text-start font-semibold">Recorded By</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {selectedOrder.results.map((res) => {
                          const isCorrected = Boolean(res.correction);

                          return (
                            <React.Fragment key={res.id}>
                              <tr
                                className={cn(
                                  "hover:bg-muted/20",
                                  isCorrected && "bg-amber-50/30 dark:bg-amber-950/20"
                                )}
                              >
                                <td className="px-3 py-2.5 font-semibold text-foreground">
                                  {res.testName}
                                  <span className="block font-mono text-[10px] text-muted-foreground font-normal">
                                    {res.specimenNumber}
                                  </span>
                                </td>

                                {/* Result Value & lineage */}
                                <td className="px-3 py-2.5">
                                  {isCorrected && res.correction ? (
                                    <div className="space-y-1">
                                      {/* Corrected new value */}
                                      <div className="flex items-center gap-1.5">
                                        <span className="font-bold text-sm text-foreground">
                                          {res.resultValue}
                                        </span>
                                        <Badge
                                          variant="outline"
                                          className="text-[9px] bg-teal-50 text-teal-800 border-teal-300 dark:bg-teal-950/40 dark:text-teal-300"
                                        >
                                          Corrected · مصحح
                                        </Badge>
                                      </div>

                                      {/* Previous value struck through */}
                                      <div className="text-[10px] text-muted-foreground flex items-center gap-1">
                                        <span className="line-through opacity-70">
                                          Was: {res.correction.previousValue}
                                        </span>
                                        <span className="opacity-70">({res.correction.previousFlag})</span>
                                      </div>
                                    </div>
                                  ) : (
                                    <span className="font-bold text-foreground text-sm">
                                      {res.resultValue}
                                    </span>
                                  )}
                                </td>

                                <td className="px-3 py-2.5 text-muted-foreground">{res.unit}</td>
                                <td className="px-3 py-2.5 font-mono text-muted-foreground">
                                  {res.referenceRange}
                                </td>

                                <td className="px-3 py-2.5">
                                  <Badge
                                    variant={
                                      res.resultFlag === "critical"
                                        ? "destructive"
                                        : res.resultFlag === "abnormal"
                                        ? "warning"
                                        : "success"
                                    }
                                    className="text-[10px] capitalize"
                                  >
                                    {res.resultFlag}
                                  </Badge>
                                </td>

                                <td className="px-3 py-2.5 text-muted-foreground text-[11px]">
                                  {res.recordedBy}
                                  <span className="block text-[10px] tabular-nums">
                                    {formatRiyadhDateTime(res.recordedAt, "en-US")}
                                  </span>
                                </td>
                              </tr>

                              {/* Attributed Correction Highlight Row */}
                              {isCorrected && res.correction && (
                                <tr className="bg-amber-100/40 dark:bg-amber-950/30 text-amber-950 dark:text-amber-200 text-[11px]">
                                  <td colSpan={6} className="px-4 py-2 border-b">
                                    <div className="flex items-start gap-2">
                                      <History className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
                                      <div className="space-y-0.5">
                                        <div>
                                          <span className="font-semibold text-amber-900 dark:text-amber-100">
                                            Correction Attribution:{" "}
                                          </span>
                                          <span>{res.correction.correctionReason}</span>
                                        </div>
                                        <div className="text-[10px] opacity-80">
                                          Authorized by:{" "}
                                          <span className="font-semibold">{res.correction.correctedBy}</span> on{" "}
                                          {formatRiyadhDateTime(res.correction.correctedAt, "en-US")} (Asia/Riyadh AST)
                                        </div>
                                      </div>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                    </div>
                  </div>
                )}
              </div>

              {/* Attachments Section */}
              <div className="space-y-2">
                <div className="flex justify-between items-center">
                  <h3 className="font-bold uppercase tracking-wider text-muted-foreground text-[11px]">
                    PDF Attachments ({selectedOrder.attachments.length})
                  </h3>
                </div>

                {selectedOrder.attachments.length === 0 ? (
                  <div className="rounded-lg border border-dashed p-4 text-center text-muted-foreground text-[11px]">
                    No PDF report attachments imported.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {selectedOrder.attachments.map((att) => (
                      <div
                        key={att.id}
                        className="flex items-center justify-between p-2.5 rounded-lg border bg-muted/20 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <FileText className="h-4 w-4 text-red-500" />
                          <div>
                            <span className="font-semibold text-foreground">{att.fileName}</span>
                            <span className="block text-[10px] text-muted-foreground">
                              {att.fileSize} · Uploaded {formatRiyadhDateTime(att.uploadedAt, "en-US")}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {att.approvedBy ? (
                            <Badge
                              variant="outline"
                              className="text-[10px] bg-emerald-50 text-emerald-800 border-emerald-300"
                            >
                              Approved by {att.approvedBy.split(",")[0]}
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[10px] text-amber-700">
                              Pending Vet Approval
                            </Badge>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 text-xs gap-1"
                            onClick={() =>
                              toast.info(`Viewing file: ${att.fileName}`, {
                                description: "Secure PDF viewer opened with role verification.",
                              })
                            }
                          >
                            <Download className="h-3 w-3" />
                            <span>Download PDF</span>
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <DialogFooter className="border-t pt-4 flex flex-col sm:flex-row justify-between gap-2">
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setPrintableOrder(selectedOrder);
                    setIsDetailOpen(false);
                  }}
                  className="gap-1.5 text-xs"
                >
                  <Printer className="h-3.5 w-3.5" />
                  <span>Print Requisition Form</span>
                </Button>

                {!selectedOrder.billed && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleBillOrder(selectedOrder.id)}
                    className="gap-1.5 text-xs border-amber-300 text-amber-900 hover:bg-amber-50"
                  >
                    <DollarSign className="h-3.5 w-3.5" />
                    <span>Bill Order · فوترة الطلب</span>
                  </Button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {(selectedOrder.status === "preliminary" ||
                  selectedOrder.status === "reviewed" ||
                  selectedOrder.status === "corrected") && (
                  <Button
                    size="sm"
                    onClick={() => handleReviewAndRelease(selectedOrder.id)}
                    className="gap-1.5 text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Sign-off &amp; Release · اعتماد وإصدار النتائج</span>
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsDetailOpen(false)}
                  className="text-xs"
                >
                  Close
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Printable Requisition Dialog */}
      {printableOrder && (
        <Dialog
          open={Boolean(printableOrder)}
          onOpenChange={(open) => !open && setPrintableOrder(null)}
        >
          <DialogContent className="max-w-5xl max-h-[95vh] overflow-y-auto p-4 sm:p-6 print:p-0 print:border-none print:shadow-none">
            <PrintableRequisition
              data={printableOrder}
              onClose={() => setPrintableOrder(null)}
            />
          </DialogContent>
        </Dialog>
      )}

      {/* Create New Order Modal */}
      <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto p-6">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">
              New Diagnostic Lab Order · طلب فحص مخبري جديد
            </DialogTitle>
            <DialogDescription className="text-xs">
              Create an order with sequence numbering, printable accession barcode, and multi-specimen tracking.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateOrder} className="space-y-4 text-xs pt-2">
            {/* Target mode selector */}
            <div className="space-y-1.5">
              <label className="font-semibold text-foreground">Order Target</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setNewOrderForm((f) => ({ ...f, targetType: "patient" }))}
                  className={cn(
                    "p-3 rounded-lg border text-start transition-all",
                    newOrderForm.targetType === "patient"
                      ? "border-primary bg-primary/5 ring-1 ring-primary"
                      : "border-input hover:bg-muted/40"
                  )}
                >
                  <span className="font-bold text-sm block">Individual Patient</span>
                  <span className="text-muted-foreground text-[11px]">
                    Falcon, Arabian Horse, Camel, Canine, Feline
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setNewOrderForm((f) => ({ ...f, targetType: "herd" }))}
                  className={cn(
                    "p-3 rounded-lg border text-start transition-all",
                    newOrderForm.targetType === "herd"
                      ? "border-primary bg-primary/5 ring-1 ring-primary"
                      : "border-input hover:bg-muted/40"
                  )}
                >
                  <span className="font-bold text-sm block">Herd / Livestock Holding</span>
                  <span className="text-muted-foreground text-[11px]">
                    Dairy Cattle, Sheep Flocks, Breeding Holding Code
                  </span>
                </button>
              </div>
            </div>

            {/* Target Details */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="font-medium text-muted-foreground block mb-1">
                  {newOrderForm.targetType === "herd" ? "Herd / Farm Name" : "Patient Name"}
                </label>
                <Input
                  required
                  placeholder={
                    newOrderForm.targetType === "herd"
                      ? "e.g. Al-Kharj Dairy Herd B"
                      : "e.g. Shaheen / Najm"
                  }
                  value={newOrderForm.name}
                  onChange={(e) => setNewOrderForm((f) => ({ ...f, name: e.target.value }))}
                  className="h-8 text-xs"
                />
              </div>

              <div>
                <label className="font-medium text-muted-foreground block mb-1">
                  Species / Animal Category
                </label>
                <Input
                  required
                  placeholder="e.g. Camelus dromedarius / Equine / Bovine"
                  value={newOrderForm.species}
                  onChange={(e) => setNewOrderForm((f) => ({ ...f, species: e.target.value }))}
                  className="h-8 text-xs"
                />
              </div>

              <div>
                <label className="font-medium text-muted-foreground block mb-1">
                  {newOrderForm.targetType === "herd"
                    ? "National Holding Code"
                    : "Microchip ID / Tag"}
                </label>
                <Input
                  placeholder={
                    newOrderForm.targetType === "herd" ? "e.g. HOLD-SA-84920" : "e.g. 985141002341992"
                  }
                  value={newOrderForm.holdingOrMicrochip}
                  onChange={(e) =>
                    setNewOrderForm((f) => ({ ...f, holdingOrMicrochip: e.target.value }))
                  }
                  className="h-8 text-xs font-mono"
                />
              </div>

              <div>
                <label className="font-medium text-muted-foreground block mb-1">
                  {newOrderForm.targetType === "herd" ? "Breeder / Owner Name" : "Client / Owner Name"}
                </label>
                <Input
                  placeholder="e.g. Saud Al-Otaibi"
                  value={newOrderForm.ownerOrBreeder}
                  onChange={(e) =>
                    setNewOrderForm((f) => ({ ...f, ownerOrBreeder: e.target.value }))
                  }
                  className="h-8 text-xs"
                />
              </div>
            </div>

            {/* Priority & Lab Source */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t">
              <div>
                <label className="font-medium text-muted-foreground block mb-1">Order Priority</label>
                <select
                  value={newOrderForm.priority}
                  onChange={(e) =>
                    setNewOrderForm((f) => ({ ...f, priority: e.target.value as LabOrderPriority }))
                  }
                  className="w-full h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground shadow-sm"
                >
                  <option value="routine">Routine (عادي) · 24h SLA</option>
                  <option value="urgent">Urgent (عاجل) · 12h SLA</option>
                  <option value="stat">STAT (طارئ فوري) · 4h SLA</option>
                </select>
              </div>

              <div>
                <label className="font-medium text-muted-foreground block mb-1">Lab Source</label>
                <select
                  value={newOrderForm.labSource}
                  onChange={(e) =>
                    setNewOrderForm((f) => ({ ...f, labSource: e.target.value as LabSource }))
                  }
                  className="w-full h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground shadow-sm"
                >
                  <option value="internal">Internal Practice Laboratory</option>
                  <option value="external_lab">External Reference Laboratory</option>
                </select>
              </div>
            </div>

            {newOrderForm.labSource === "external_lab" && (
              <div>
                <label className="font-medium text-muted-foreground block mb-1">
                  External Laboratory Name
                </label>
                <Input
                  placeholder="e.g. Al-Khaldiah Diagnostics / Riyadh Reference Lab"
                  value={newOrderForm.externalLabName}
                  onChange={(e) =>
                    setNewOrderForm((f) => ({ ...f, externalLabName: e.target.value }))
                  }
                  className="h-8 text-xs"
                />
              </div>
            )}

            {/* Specimen Setup */}
            <div className="space-y-2 pt-1 border-t">
              <label className="font-semibold text-foreground block">Specimen Details</label>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-[11px] text-muted-foreground block mb-0.5">Specimen Type</label>
                  <select
                    value={newOrderForm.specimenType}
                    onChange={(e) =>
                      setNewOrderForm((f) => ({ ...f, specimenType: e.target.value }))
                    }
                    className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="Whole Blood (EDTA)">Whole Blood (EDTA)</option>
                    <option value="Serum Separator (SST)">Serum (SST)</option>
                    <option value="Raw Milk (Quarter Samples)">Raw Milk (Quarter)</option>
                    <option value="Nasal / Tracheal Swab">Nasal / Swab</option>
                    <option value="Tissue Biopsy">Tissue Biopsy</option>
                    <option value="Feces / Coprology">Feces / Coprology</option>
                  </select>
                </div>

                <div>
                  <label className="text-[11px] text-muted-foreground block mb-0.5">Sample Count</label>
                  <Input
                    type="number"
                    min={1}
                    max={100}
                    value={newOrderForm.sampleCount}
                    onChange={(e) =>
                      setNewOrderForm((f) => ({ ...f, sampleCount: Number(e.target.value) || 1 }))
                    }
                    className="h-8 text-xs"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-muted-foreground block mb-0.5">Storage Condition</label>
                  <select
                    value={newOrderForm.storageCondition}
                    onChange={(e) =>
                      setNewOrderForm((f) => ({ ...f, storageCondition: e.target.value }))
                    }
                    className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="Chilled (2-8°C)">Chilled (2-8°C)</option>
                    <option value="Ambient (20-24°C)">Ambient (20-24°C)</option>
                    <option value="Frozen (-20°C)">Frozen (-20°C)</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Test & Price */}
            <div className="grid grid-cols-2 gap-2 pt-1 border-t">
              <div>
                <label className="font-medium text-muted-foreground block mb-1">Requested Test</label>
                <Input
                  value={newOrderForm.testName}
                  onChange={(e) => setNewOrderForm((f) => ({ ...f, testName: e.target.value }))}
                  className="h-8 text-xs"
                />
              </div>

              <div>
                <label className="font-medium text-muted-foreground block mb-1">
                  Estimated Price (SAR)
                </label>
                <Input
                  type="number"
                  value={newOrderForm.testPrice}
                  onChange={(e) =>
                    setNewOrderForm((f) => ({ ...f, testPrice: Number(e.target.value) || 0 }))
                  }
                  className="h-8 text-xs"
                />
              </div>
            </div>

            {/* Special notes */}
            <div>
              <label className="font-medium text-muted-foreground block mb-1">
                Special Instructions &amp; Clinical Notes
              </label>
              <textarea
                rows={2}
                placeholder="Include relevant clinical signs, suspected pathogens, or rush instructions..."
                value={newOrderForm.notes}
                onChange={(e) => setNewOrderForm((f) => ({ ...f, notes: e.target.value }))}
                className="w-full rounded-md border border-input bg-background p-2 text-xs text-foreground shadow-sm focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setIsCreateOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                className="bg-slate-900 text-white hover:bg-slate-800"
              >
                Create Lab Order · إنشاء الطلب
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
