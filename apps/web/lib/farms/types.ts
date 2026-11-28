export type LivestockSpecies =
  | "ovine"
  | "caprine"
  | "camelid"
  | "bovine"
  | "poultry"
  | "equine"
  | "other";

export type LivestockPurpose =
  | "dairy"
  | "meat"
  | "breeding"
  | "wool"
  | "racing"
  | "beauty"
  | "mixed"
  | "other";

export type HerdStatus = "active" | "quarantined" | "archived";

export type MovementType =
  | "opening"
  | "addition"
  | "birth"
  | "mortality"
  | "sale"
  | "transfer_out"
  | "transfer_in"
  | "adjustment";

export type BreederType = "individual" | "commercial_entity";

export interface BreederSummary {
  id: string;
  clientId: string;
  name: string;
  phone: string;
  email?: string;
  city: string;
  region: string;
  breederType: BreederType;
  nationalId?: string;
  commercialRegistration?: string;
  agriculturalRegistryNumber?: string;
  notes?: string;
  holdingsCount: number;
  herdsCount: number;
  totalHeads: number;
  createdAt: string;
}

export interface Holding {
  id: string;
  practiceId?: string;
  clientId: string;
  name: string;
  holdingNumber: string; // MEWA رقم الحيازة
  region: string;
  city: string;
  address: string;
  latitude?: number | null;
  longitude?: number | null;
  contactName: string;
  contactPhone: string;
  isPrimary: boolean;
  notes?: string;
  herdsCount: number;
  totalHeads: number;
  createdAt: string;
}

export interface HerdIdentifier {
  id: string;
  herdId: string;
  identifierType: string;
  identifierValue: string;
  source?: string;
  issuedAt?: string;
}

export interface Herd {
  id: string;
  practiceId?: string;
  holdingId: string;
  clientId: string;
  name: string;
  species: LivestockSpecies;
  purpose: LivestockPurpose;
  ageGroup?: string;
  currentCount: number;
  status: HerdStatus;
  notes?: string;
  createdAt: string;
  archivedAt?: string | null;
  identifiers: HerdIdentifier[];
}

export interface HeadCountLedgerEntry {
  id: string;
  herdId: string;
  movementType: MovementType;
  delta: number;
  headCountAfter: number;
  servedCount?: number | null; // e.g. 40 head served in clinic visit while delta=0
  reason: string;
  notes?: string;
  referenceType?: string;
  referenceId?: string;
  idempotencyKey: string;
  recordedBy: string;
  createdAt: string;
}

export interface HerdPatientLink {
  id: string;
  herdId: string;
  patientId: string;
  patientName: string;
  tagNumber: string;
  tagType: string; // e.g. RFID, Ear Tag, Tattoo
  linkedAt: string;
  status: "linked" | "unlinked";
  notes?: string;
}

export interface MigrationPreviewItem {
  id: string;
  breederName: string;
  breederType: BreederType;
  holdingName: string;
  mewaHoldingNumber: string;
  region: string;
  city: string;
  herdName: string;
  species: LivestockSpecies;
  purpose: LivestockPurpose;
  headCount: number;
  mewaHerdCode: string;
  validationStatus: "valid" | "warning";
  notes: string;
}
