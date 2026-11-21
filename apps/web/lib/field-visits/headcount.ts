/**
 * Head count & reference logic for Field Visits and Group Examination.
 *
 * Key principles:
 * 1. Distinguishes `headCountCovered` (distinct group of animals examined in this visit)
 *    from `herdSnapshotCount` or current herd size.
 * 2. Strict semantics for `null` vs `0`:
 *    - `null` (or undefined) means uncounted / unspecified / unknown.
 *    - `0` means explicitly 0 heads (e.g. empty paddock, quarantine check with 0 animals).
 *    - Negative numbers or non-integers are strictly rejected.
 * 3. Supports modifying head count during draft / in-progress stages, and enforces formal
 *    attestation / amendment when modifying closed/finalized visits.
 * 4. Supports multiple line items for the same group of heads without inflating or misleading
 *    totals (e.g. 40 sheep getting vaccination + 40 deworming does not equal 80 sheep).
 * 5. Supports individual animal identifier tags (ear tags, microchips, RFID) without forcing
 *    the creation of separate patient records for each head in a herd visit.
 * 6. Supports legacy individual patient visits (`patientId`) as well as herd/holding visits.
 */

export class FieldVisitHeadCountError extends Error {
  constructor(
    readonly code: "BAD_REQUEST" | "VALIDATION_ERROR" | "PRECONDITION_FAILED",
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "FieldVisitHeadCountError";
  }
}

export type VisitTargetType = "herd" | "holding" | "patient" | "mixed";

export interface HeadCountComparison {
  headCountCovered: number | null;
  herdSnapshotCount: number | null;
  isFullHerd: boolean;
  isPartialHerd: boolean;
  isExceedingHerd: boolean;
  coveragePercent: number | null;
  note: string;
}

export interface LineItemHeadCountInput {
  id?: string;
  name: string;
  itemType?: string;
  headCountCovered?: number | null;
  quantity?: number | string | null;
}

export interface VisitHeadCountSummary {
  /** The primary distinct count of heads covered by this visit. */
  visitHeadCountCovered: number | null;
  /** Effective count: visitHeadCount if not null, otherwise derived max item count. */
  effectiveHeadCount: number | null;
  /** Maximum head count covered by any individual line item. */
  maxItemHeadCount: number;
  /**
   * Arithmetic sum of all line item counts.
   * NOTE: This is NOT the number of unique animals! It is the count of item-head procedures.
   */
  rawProcedureSum: number;
  /** True if multiple line items apply to the same group of animals without double-counting. */
  isMultiLineSameGroup: boolean;
  /** True if any line item claims more heads than the overall visit head count. */
  hasItemExceedingVisit: boolean;
  items: Array<{
    id?: string;
    name: string;
    itemType: string;
    headCountCovered: number | null;
    quantity: number;
  }>;
}

export interface TagValidationResult {
  valid: boolean;
  tagCount: number;
  tags: string[];
  headCountCovered: number | null;
  mismatch: boolean;
  message?: string;
}

export interface VisitTargetClassification {
  targetType: VisitTargetType;
  isHerdVisit: boolean;
  isHoldingVisit: boolean;
  isIndividualPatientVisit: boolean;
  isMixedVisit: boolean;
  targetDescription: string;
}

/**
 * Normalizes and strictly validates a head count value.
 * - `null` or `undefined` returns `null` (representing uncounted / unspecified).
 * - `0` returns `0` (explicitly zero heads).
 * - Integers > 0 return the integer.
 * - Negative numbers or non-integers throw `FieldVisitHeadCountError`.
 */
export function normalizeHeadCount(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "" || trimmed.toLowerCase() === "null" || trimmed.toLowerCase() === "unspecified") {
      return null;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      throw new FieldVisitHeadCountError(
        "BAD_REQUEST",
        `Invalid head count string "${value}". Must be a valid non-negative integer or null.`,
        { value },
      );
    }
    return normalizeHeadCount(parsed);
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      throw new FieldVisitHeadCountError(
        "BAD_REQUEST",
        `Head count must be an integer, received: ${value}`,
        { value },
      );
    }
    if (value < 0) {
      throw new FieldVisitHeadCountError(
        "BAD_REQUEST",
        `Head count cannot be negative, received: ${value}`,
        { value },
      );
    }
    return value;
  }

  throw new FieldVisitHeadCountError(
    "BAD_REQUEST",
    `Invalid head count value type "${typeof value}". Must be integer or null.`,
    { value },
  );
}

/**
 * Distinguishes whether a head count is explicitly counted/specified.
 * Returns `true` for 0 and any positive integer.
 * Returns `false` for `null` or `undefined`.
 */
export function isHeadCountExplicit(count: number | null | undefined): boolean {
  return count !== null && count !== undefined && count >= 0;
}

/**
 * Compares the field visit's `headCountCovered` against the current or snapshot herd size.
 */
export function compareHeadCountWithHerd(
  headCountCovered: number | null,
  herdSnapshotCount: number | null,
): HeadCountComparison {
  const normVisit = normalizeHeadCount(headCountCovered);
  const normHerd = normalizeHeadCount(herdSnapshotCount);

  if (normVisit === null || normHerd === null) {
    return {
      headCountCovered: normVisit,
      herdSnapshotCount: normHerd,
      isFullHerd: false,
      isPartialHerd: false,
      isExceedingHerd: false,
      coveragePercent: null,
      note: normVisit === null ? "Head count unspecified for visit" : "Herd size unrecorded",
    };
  }

  if (normHerd === 0) {
    return {
      headCountCovered: normVisit,
      herdSnapshotCount: 0,
      isFullHerd: normVisit === 0,
      isPartialHerd: false,
      isExceedingHerd: normVisit > 0,
      coveragePercent: normVisit === 0 ? 100 : null,
      note: normVisit === 0 ? "Empty herd and 0 heads covered" : "Visit heads exceed 0 herd count",
    };
  }

  const coveragePercent = Math.round((normVisit / normHerd) * 1000) / 10;
  const isFullHerd = normVisit === normHerd;
  const isPartialHerd = normVisit < normHerd;
  const isExceedingHerd = normVisit > normHerd;

  let note = "";
  if (isFullHerd) {
    note = `Full herd coverage (${normVisit} / ${normHerd} heads, 100%)`;
  } else if (isPartialHerd) {
    note = `Partial herd examination (${normVisit} of ${normHerd} heads, ${coveragePercent}%)`;
  } else {
    note = `Head count covered (${normVisit}) exceeds recorded herd count (${normHerd})`;
  }

  return {
    headCountCovered: normVisit,
    herdSnapshotCount: normHerd,
    isFullHerd,
    isPartialHerd,
    isExceedingHerd,
    coveragePercent,
    note,
  };
}

/**
 * Asserts whether a head count update is allowed based on visit lifecycle state.
 * Direct modification is allowed while in draft/in_progress.
 * After closeout/finalization, modification is only allowed via amendment (`isAmending = true`).
 */
export function assertCanModifyHeadCount(
  visit: { stageStatus: string; clinicalStatus: string },
  isAmending = false,
): void {
  const isClosed =
    visit.stageStatus === "completed" ||
    visit.stageStatus === "cancelled" ||
    visit.clinicalStatus === "finalized";

  if (isClosed && !isAmending) {
    throw new FieldVisitHeadCountError(
      "PRECONDITION_FAILED",
      `Cannot directly modify head count on a ${visit.stageStatus} / ${visit.clinicalStatus} visit. A formal post-closeout amendment with reason is required.`,
      { stageStatus: visit.stageStatus, clinicalStatus: visit.clinicalStatus },
    );
  }
}

/**
 * Calculates a non-inflating head count summary across multiple line items.
 *
 * Example: A visit covers 40 sheep with 3 line items:
 * 1) Herd vaccination (40 head)
 * 2) Fecal parasite test (40 head)
 * 3) Individual ultrasound (5 head)
 *
 * Result:
 * - `visitHeadCountCovered`: 40 (distinct animals)
 * - `rawProcedureSum`: 85 (total procedure instances)
 * - `isMultiLineSameGroup`: true
 * The summary prevents misleadingly reporting 85 total animals when only 40 were seen.
 */
export function calculateVisitHeadCountSummary(input: {
  visitHeadCount: number | null;
  items: LineItemHeadCountInput[];
}): VisitHeadCountSummary {
  const visitHeadCount = normalizeHeadCount(input.visitHeadCount);
  let maxItemHeadCount = 0;
  let rawProcedureSum = 0;
  let hasItemExceedingVisit = false;

  const sanitizedItems = (input.items || []).map((item) => {
    const itemCount = normalizeHeadCount(item.headCountCovered);
    const quantity =
      typeof item.quantity === "number"
        ? Math.max(0, item.quantity)
        : typeof item.quantity === "string"
        ? Math.max(0, parseFloat(item.quantity) || 0)
        : 1;

    if (itemCount !== null) {
      if (itemCount > maxItemHeadCount) {
        maxItemHeadCount = itemCount;
      }
      rawProcedureSum += itemCount;
      if (visitHeadCount !== null && itemCount > visitHeadCount) {
        hasItemExceedingVisit = true;
      }
    }

    return {
      id: item.id,
      name: item.name || "Item",
      itemType: item.itemType || "service",
      headCountCovered: itemCount,
      quantity,
    };
  });

  const effectiveHeadCount =
    visitHeadCount !== null
      ? visitHeadCount
      : maxItemHeadCount > 0
      ? maxItemHeadCount
      : null;

  // Multi-line same group exists if more than one item has a head count, or procedure sum > effective count
  const isMultiLineSameGroup =
    sanitizedItems.filter((i) => i.headCountCovered !== null).length > 1 &&
    effectiveHeadCount !== null &&
    rawProcedureSum > effectiveHeadCount;

  return {
    visitHeadCountCovered: visitHeadCount,
    effectiveHeadCount,
    maxItemHeadCount,
    rawProcedureSum,
    isMultiLineSameGroup,
    hasItemExceedingVisit,
    items: sanitizedItems,
  };
}

/**
 * Normalizes an array of individual animal identifiers (e.g. ear tags, microchips, RFID).
 * Trims whitespace, removes empties, and performs case-insensitive deduplication.
 */
export function normalizeIndividualAnimalIds(tags: unknown): string[] | null {
  if (!tags) return null;
  if (!Array.isArray(tags)) {
    if (typeof tags === "string") {
      const parts = tags
        .split(/[,\n;]/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      return normalizeIndividualAnimalIds(parts);
    }
    return null;
  }

  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const raw of tags) {
    if (typeof raw !== "string" && typeof raw !== "number") continue;
    const str = String(raw).trim();
    if (!str) continue;
    const key = str.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(str);
    }
  }

  return normalized.length > 0 ? normalized : null;
}

/**
 * Validates individual identifier tags against the visit's head count.
 */
export function validateIndividualIdentifiers(
  tags: unknown,
  headCountCovered: number | null,
): TagValidationResult {
  const normalizedTags = normalizeIndividualAnimalIds(tags) || [];
  const normCount = normalizeHeadCount(headCountCovered);
  const tagCount = normalizedTags.length;

  if (normCount !== null && normCount > 0 && tagCount > normCount) {
    return {
      valid: false,
      tagCount,
      tags: normalizedTags,
      headCountCovered: normCount,
      mismatch: true,
      message: `Number of individual identifier tags (${tagCount}) exceeds head count covered (${normCount}).`,
    };
  }

  return {
    valid: true,
    tagCount,
    tags: normalizedTags,
    headCountCovered: normCount,
    mismatch: false,
    message:
      tagCount > 0
        ? `${tagCount} individual tags registered for visit.`
        : undefined,
  };
}

/**
 * Classifies the target reference of a field visit.
 * Distinguishes:
 * - `herd`: references a herd (and optionally a holding)
 * - `holding`: references a holding/facility without a specific herd
 * - `patient`: legacy individual animal patient visit (references patientId)
 * - `mixed`: references both an individual patient and a holding/herd
 */
export function classifyVisitTarget(visit: {
  herdId?: string | null;
  holdingId?: string | null;
  patientId?: string | null;
}): VisitTargetClassification {
  const hasHerd = Boolean(visit.herdId);
  const hasHolding = Boolean(visit.holdingId);
  const hasPatient = Boolean(visit.patientId);

  let targetType: VisitTargetType = "holding";
  let targetDescription = "Holding / Farm Facility Inspection";

  if (hasPatient && (hasHerd || hasHolding)) {
    targetType = "mixed";
    targetDescription = "Individual Patient on Holding/Herd";
  } else if (hasPatient) {
    targetType = "patient";
    targetDescription = "Legacy Individual Patient Visit";
  } else if (hasHerd) {
    targetType = "herd";
    targetDescription = "Herd / Group Examination";
  } else if (hasHolding) {
    targetType = "holding";
    targetDescription = "Holding Facility Visit";
  }

  return {
    targetType,
    isHerdVisit: targetType === "herd",
    isHoldingVisit: targetType === "holding",
    isIndividualPatientVisit: targetType === "patient",
    isMixedVisit: targetType === "mixed",
    targetDescription,
  };
}

/**
 * Returns true if the visit is a group/herd visit.
 */
export function isHerdVisit(visit: {
  herdId?: string | null;
  holdingId?: string | null;
  patientId?: string | null;
}): boolean {
  return (Boolean(visit.herdId) || Boolean(visit.holdingId)) && !visit.patientId;
}

/**
 * Returns true if the visit is an individual patient visit.
 */
export function isIndividualVisit(visit: {
  herdId?: string | null;
  holdingId?: string | null;
  patientId?: string | null;
}): boolean {
  return Boolean(visit.patientId);
}
