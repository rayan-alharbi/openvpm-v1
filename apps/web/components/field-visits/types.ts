export type FieldVisitStageStatus =
  | "scheduled"
  | "in_progress"
  | "completed"
  | "cancelled";

export type FieldVisitClinicalStatus = "draft" | "finalized" | "amended";

export type FieldVisitBillingStatus =
  | "pending"
  | "invoiced"
  | "paid"
  | "exempt";

export type FieldVisitItemType =
  | "service"
  | "test"
  | "examination"
  | "consumable";

export type FieldVisitItemStatus = "planned" | "executed" | "cancelled";

export type ReferenceMode = "herd" | "individual";

export interface FieldVisitItem {
  id: string;
  practiceId?: string;
  fieldVisitId: string;
  itemType: FieldVisitItemType;
  serviceId?: string | null;
  catalogItemId?: string | null;
  productId?: string | null;
  name: string;
  headCountCovered?: number | null; // Nullable, allows multiple line items for same group without misleading totals
  quantity: number;
  unitPriceCents: number;
  totalPriceCents: number;
  status: FieldVisitItemStatus;
  notes?: string | null;
  inventoryDeducted: boolean;
  invoiceItemId?: string | null;
  executionProvenance?: string | null;
}

export interface FieldVisitCorrection {
  id: string;
  practiceId?: string;
  fieldVisitId: string;
  correctedBy: string;
  correctedByName?: string;
  reason: string;
  previousState?: Record<string, unknown> | null;
  newState?: Record<string, unknown> | null;
  createdAt: string;
}

export interface FieldVisitAttachment {
  id: string;
  practiceId?: string;
  fieldVisitId: string;
  fileName: string;
  fileUrl: string;
  fileType: string;
  fileSize?: string;
  notes?: string | null;
  uploadedBy?: string;
  createdAt: string;
}

export interface FieldVisit {
  id: string;
  practiceId?: string;
  referenceMode: ReferenceMode;
  // Herd/Holding References
  holdingId?: string | null;
  holdingName?: string | null;
  holdingNumber?: string | null;
  herdId?: string | null;
  herdName?: string | null;
  species?: string | null;
  herdSnapshotCount?: number | null; // Total size of the herd
  // Individual Animal Reference
  patientId?: string | null;
  patientName?: string | null;
  individualAnimalIds?: string[]; // Tag numbers / Microchips
  // Client & Doctor References
  clientId: string;
  clientName: string;
  clientPhone?: string;
  doctorId: string;
  doctorName: string;
  appointmentId?: string | null;
  locationId?: string | null;
  locationName?: string | null;
  // Timestamps
  scheduledStartTime: string;
  scheduledEndTime: string;
  actualStartTime?: string | null;
  actualEndTime?: string | null;
  // Stages & Decoupled Statuses
  stageStatus: FieldVisitStageStatus;
  clinicalStatus: FieldVisitClinicalStatus;
  clinicalFinalizedAt?: string | null;
  clinicalFinalizedBy?: string | null;
  clinicalFinalizedByName?: string | null;
  billingStatus: FieldVisitBillingStatus;
  billingClosedAt?: string | null;
  billingClosedBy?: string | null;
  billingClosedByName?: string | null;
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  // Head Count Covered: null = uncounted / unspecified, 0 = 0 heads
  headCountCovered: number | null;
  // Clinical notes, findings & attachments
  notes?: string | null;
  findings?: string | null;
  // Concurrency & Offline
  version: number;
  revision?: number;
  offlineBatchId?: string | null;
  clientDraftId?: string | null;
  isOfflineDraft?: boolean;
  hasConflict?: boolean;
  // Relations
  items: FieldVisitItem[];
  corrections?: FieldVisitCorrection[];
  attachments?: FieldVisitAttachment[];
  createdAt: string;
  updatedAt?: string;
}

export interface OfflineDraftQueue {
  id: string;
  fieldVisitId: string;
  action: "create" | "update" | "closeClinical" | "closeBilling" | "reopen";
  payload: Partial<FieldVisit>;
  queuedAt: string;
  retryCount: number;
}
