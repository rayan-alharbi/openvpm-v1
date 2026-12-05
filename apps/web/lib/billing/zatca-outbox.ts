/**
 * Saudi Arabia (ZATCA) Phase 2 Fatoora Outbox & Concurrency Engine
 *
 * Implements:
 * 1. Strict Concurrency & Sequence Allocation:
 *    - Monotonically increasing ICV (1, 2, 3...) per EGS unit.
 *    - Cryptographic Previous Invoice Hash (PIH) chaining.
 *    - Row-level transactional locking on zatca_egs_counters to guarantee zero sequence collisions.
 *    - Atomically writes zatca_invoices and zatca_outbox in the same transaction.
 *    - Lock is immediately released on commit; NEVER holds lock during external HTTP calls.
 * 2. Transactional Outbox Engine:
 *    - Asynchronous clearance (standard B2B) and reporting (simplified B2C) worker.
 *    - Exponential backoff with jitter on transient network/timeout/server errors.
 *    - Dead-letter queue transition without mutating document UUID or breaking hash chains.
 * 3. Operational Reconciliation:
 *    - Idempotent re-submission for dropped/stuck submissions.
 * 4. EGS Unit Onboarding & Management helpers.
 */

import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { db as defaultDb } from "@openpims/db/client";
import {
  clients,
  invoices,
  practices,
  zatcaEgsUnits,
  zatcaEgsCounters,
  zatcaInvoices,
  zatcaOutbox,
  ZATCA_INITIAL_PREVIOUS_HASH,
  type ZatcaEgsUnit,
  type ZatcaEgsCounter,
  type ZatcaInvoice,
  type ZatcaOutboxItem,
  type ZatcaOutboxPayload,
  type ZatcaDocType,
  type ZatcaInvoiceStatus,
  type ZatcaOutboxStatus,
  type ZatcaEnvironment,
} from "@openpims/db";
import {
  generateZatcaUblXml,
  parseZatcaUblXml,
  type GenerateZatcaUblInput,
  type ZatcaAddress,
  type ZatcaDocumentType,
} from "./zatca-ubl";
import {
  clientHasVatNumber,
  loadCreditNoteZatcaSource,
  loadInvoiceZatcaSource,
  type ZatcaSourceDocument,
} from "./zatca-source";
import {
  computeInvoiceHash,
  signZatcaInvoiceXml,
  buildZatcaPhase2QrFromDocument,
  embedQrCodeIntoXml,
  generateZatcaKeyPair,
  generateZatcaCsr,
  generateTestZatcaCertificate,
  extractPublicKeyFromPrivateKey,
} from "./zatca-crypto";
import {
  ZatcaClient,
  isTransientZatcaError,
  verifyReportingDeadline,
  ZatcaAuthError,
  ZatcaRejectionError,
  ZatcaDeadlineExceededError,
  type ZatcaClearanceResponse,
  type ZatcaReportingResponse,
} from "./zatca-client";
import { alertOps } from "@/lib/alerts";
import { rowsFromExecute } from "@/lib/db/execute-rows";
import { isValidSaudiVatNumber } from "./zatca-qr";
import {
  REDACTED_ZATCA_KEY,
  decryptZatcaSecret,
  encryptZatcaSecret,
  isEncryptedZatcaSecret,
  zatcaEncryptionConfigured,
} from "./zatca-secrets";

// ============================================================================
// Types & Interfaces
// ============================================================================

/**
 * What to issue. The document itself is always built on the server from the
 * stored invoice (or credit note): its lines, amounts, seller and buyer are
 * never taken from the caller.
 */
export interface IssueZatcaInvoiceInput {
  practiceId: string;
  egsUnitId: string;
  invoiceId: string;
  documentType: "standard" | "simplified" | "credit_note" | "debit_note";
  /** The stored credit note a `credit_note` document is built from. */
  creditNoteId?: string;
  /** Document UUID; random when omitted. Set by the server, never by clients. */
  uuid?: string;
  /** Used only when the stored invoice has no number of its own. */
  invoiceNumber?: string;
  /** Ready-made XML. Accepted only for devices in the local environment. */
  rawXml?: string;
}

export interface IssueZatcaInvoiceResult {
  invoice: ZatcaInvoice;
  outbox: ZatcaOutboxItem;
  icv: number;
  previousInvoiceHash: string;
  invoiceHash: string;
  uuid: string;
  qrCode: string;
  signedXml: string;
}

export interface ProcessOutboxOptions {
  batchSize?: number;
  /**
   * @deprecated Ignored. A job is retried until {@link ZATCA_MAX_ATTEMPTS}
   * attempts or {@link ZATCA_GIVE_UP_AFTER_MS} after it was enqueued, so a
   * short ZATCA outage cannot strand a document.
   */
  maxRetries?: number;
  db?: any;
  zatcaClient?: ZatcaClient;
  practiceId?: string;
  /** Only claim these jobs (used by reconciliation to retry one document). */
  jobIds?: string[];
}

export interface ProcessOutboxJobResult {
  jobId: string;
  invoiceId: string;
  status: "succeeded" | "failed" | "dead_letter";
  clearanceStatus?: string;
  reportingStatus?: string;
  error?: string;
  attemptCount: number;
  nextRetryAt?: Date | null;
}

export interface ProcessOutboxResult {
  processed: number;
  succeeded: number;
  failed: number;
  deadLetter: number;
  results: ProcessOutboxJobResult[];
}

export interface ReconcileInvoiceParams {
  invoiceId: string;
  practiceId?: string;
  db?: any;
  zatcaClient?: ZatcaClient;
}

export interface ReconcileInvoiceResult {
  reconciled: boolean;
  invoiceId: string;
  currentStatus: string;
  message: string;
  outboxStatus?: string;
  lastError?: string | null;
}

export interface OnboardEgsParams {
  practiceId: string;
  unitIdentifier: string;
  branchId?: string;
  vatNumber?: string;
  otp: string;
  environment?: ZatcaEnvironment;
  solutionName?: string;
  model?: string;
  serialNumber?: string;
  branchName?: string;
  branchCity?: string;
  db?: any;
  zatcaClient?: ZatcaClient;
}

// ============================================================================
// Retry & Exponential Backoff Engine
// ============================================================================

/**
 * Standard retry intervals: 1m, 5m, 15m, 1h, 4h
 * Adds deterministic 10% to 25% jitter to prevent thundering herd.
 */
export const RETRY_DELAYS_MS = [
  60 * 1000,         // 1 minute
  5 * 60 * 1000,     // 5 minutes
  15 * 60 * 1000,    // 15 minutes
  60 * 60 * 1000,    // 1 hour
  4 * 60 * 60 * 1000 // 4 hours
];

export function calculateNextRetryTime(
  attemptCount: number,
  baseDelays: number[] = RETRY_DELAYS_MS
): Date {
  const index = Math.min(Math.max(0, attemptCount - 1), baseDelays.length - 1);
  const baseDelay = baseDelays[index];
  // Jitter factor between 1.05 and 1.25
  const jitter = 1 + (Math.random() * 0.2 + 0.05);
  const delayMs = Math.round(baseDelay * jitter);
  return new Date(Date.now() + delayMs);
}

/**
 * A document is retried until this many attempts or until it is this old,
 * whichever comes first. With the delays above (the last one repeating), 12
 * attempts span well past the 24-hour reporting window for simplified invoices.
 */
export const ZATCA_MAX_ATTEMPTS = 12;
export const ZATCA_GIVE_UP_AFTER_MS = 48 * 60 * 60 * 1000;
/** How long a claimed job is held before another worker may take it over. */
export const ZATCA_LEASE_MS = 5 * 60 * 1000;
/** A rejected device certificate is retried hourly while the clinic renews it. */
export const ZATCA_AUTH_RETRY_MS = 60 * 60 * 1000;
export const ZATCA_AUTH_FAILURE_MESSAGE =
  "Device certificate rejected — renew the device CSID";

export type ZatcaEndpoint = "clearance" | "reporting";

const CLEARANCE_DOCUMENT_TYPES = new Set([
  "standard",
  "credit_note",
  "debit_note",
  "standard_credit_note",
  "standard_debit_note",
]);
const REPORTING_DOCUMENT_TYPES = new Set([
  "simplified",
  "simplified_credit_note",
  "simplified_debit_note",
]);

/**
 * Where ZATCA expects a document: standard (B2B) invoices and their notes are
 * cleared before they are shared; simplified (B2C) ones are reported afterwards.
 */
export function zatcaRouting(documentType: string): {
  endpoint: ZatcaEndpoint;
  path: string;
} {
  if (CLEARANCE_DOCUMENT_TYPES.has(documentType)) {
    return { endpoint: "clearance", path: "/invoices/clearance/single" };
  }
  if (REPORTING_DOCUMENT_TYPES.has(documentType)) {
    return { endpoint: "reporting", path: "/invoices/reporting/single" };
  }
  throw new Error(`Unknown ZATCA document type: ${documentType}`);
}

/** Outbox columns returned by the raw claim statement, in Drizzle's shape. */
function outboxRowFromSql(row: Record<string, any>): ZatcaOutboxItem {
  const date = (value: unknown) =>
    value == null ? null : value instanceof Date ? value : new Date(value as string);
  return {
    id: row.id,
    practiceId: row.practice_id,
    egsUnitId: row.egs_unit_id,
    invoiceId: row.invoice_id,
    zatcaInvoiceId: row.zatca_invoice_id ?? null,
    documentType: row.document_type,
    payload: row.payload,
    status: row.status,
    attemptCount: Number(row.attempt_count ?? 0),
    maxAttempts: Number(row.max_attempts ?? ZATCA_MAX_ATTEMPTS),
    nextRetryAt: date(row.next_retry_at),
    lastError: row.last_error ?? null,
    lockedUntil: date(row.locked_until),
    lockedBy: row.locked_by ?? null,
    createdAt: date(row.created_at) ?? new Date(),
    updatedAt: date(row.updated_at) ?? new Date(),
    deletedAt: date(row.deleted_at),
  } as ZatcaOutboxItem;
}

/**
 * Atomically claim up to `batchSize` due jobs for one worker run.
 *
 * `FOR UPDATE SKIP LOCKED` lets concurrent workers (a cron run and a manual
 * "process outbox", or two reconciles) each take different rows. A job left in
 * `processing` by a crashed or timed-out worker is taken over once its lease
 * lapses. `lockedBy` is this run's token: every later write checks it, so a
 * worker that lost its lease can never overwrite the new owner's result.
 */
async function claimOutboxJobs(
  targetDb: any,
  params: { lockedBy: string; batchSize: number; practiceId?: string; jobIds?: string[] }
): Promise<ZatcaOutboxItem[]> {
  const leaseSeconds = Math.round(ZATCA_LEASE_MS / 1000);
  const practiceFilter = params.practiceId
    ? sql`AND practice_id = ${params.practiceId}`
    : sql``;
  const jobFilter =
    params.jobIds && params.jobIds.length > 0
      ? sql`AND id IN (${sql.join(
          params.jobIds.map((id) => sql`${id}`),
          sql`, `
        )})`
      : sql``;
  const result = await targetDb.execute(sql`
    UPDATE zatca_outbox
    SET status = 'processing',
        locked_by = ${params.lockedBy},
        locked_until = now() + make_interval(secs => ${leaseSeconds}),
        updated_at = now()
    WHERE id IN (
      SELECT id FROM zatca_outbox
      WHERE deleted_at IS NULL
        AND (
          status = 'pending'
          OR (status = 'failed' AND (next_retry_at IS NULL OR next_retry_at <= now()))
          OR (status = 'processing' AND (locked_until IS NULL OR locked_until < now()))
        )
        ${practiceFilter}
        ${jobFilter}
      ORDER BY egs_unit_id, created_at
      LIMIT ${params.batchSize}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING *
  `);
  return rowsFromExecute<Record<string, any>>(result)
    .map(outboxRowFromSql)
    .sort(
      (a, b) =>
        a.egsUnitId.localeCompare(b.egsUnitId) ||
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );
}

const isCompleteAddress = (a: Partial<ZatcaAddress> | null | undefined): a is ZatcaAddress =>
  Boolean(a?.streetName && a.buildingNumber && a.cityName && a.postalZone);

/** A document that can reach ZATCA carries only real data, never samples. */
function assertCompleteZatcaSource(
  params: IssueZatcaInvoiceInput,
  egsUnit: ZatcaEgsUnit,
  source: ZatcaSourceDocument | null,
  simplified: boolean
) {
  // Ready-made XML would carry whatever seller, counter and hash it likes.
  if (params.rawXml) {
    throw new Error("Raw XML can only be issued in the local environment.");
  }
  const missing: string[] = [];
  if (!(egsUnit.productionCsid || egsUnit.complianceCsid)) missing.push("device certificate");
  if (!source) {
    if (params.documentType === "credit_note") missing.push("stored credit note");
    else if (params.documentType === "debit_note") missing.push("stored debit note");
    else missing.push("stored invoice");
  } else {
    if (source.lines.length === 0) missing.push("line items");
    if (!source.seller.name) missing.push("seller name");
    if (!isCompleteAddress(source.seller.address)) missing.push("seller address");
    if (!source.seller.crn) missing.push("seller registration number");
    if (!(source.invoiceNumber || params.invoiceNumber)) missing.push("invoice number");
    if (!simplified && !source.buyer?.vatNumber) missing.push("buyer");
    if (params.documentType === "credit_note" && !source.billingReference) {
      missing.push("original invoice reference");
    }
  }
  if (missing.length > 0) {
    throw new Error(`Cannot issue this ZATCA document. Missing: ${missing.join(", ")}.`);
  }
}

function assertIssuableInvoice(invoice: { status: string }) {
  if (invoice.status === "draft" || invoice.status === "void") {
    throw new Error(`A ${invoice.status} invoice cannot be issued to ZATCA.`);
  }
}

/** The signed amounts must be the stored record's own. */
function assertMatchesSource(
  xml: string,
  expected: ZatcaSourceDocument["expected"]
): void {
  const parsed = parseZatcaUblXml(xml);
  const total = parsed.legalMonetaryTotal.taxInclusiveAmount;
  const tax = parsed.taxTotal.totalTaxAmount;
  const halalas = (value: string) => Math.round(Number(value) * 100);
  const slack = expected.roundingAllowanceHalalas;
  const matches =
    Math.abs(halalas(total) - expected.totalHalalas) <= slack &&
    Math.abs(halalas(tax) - expected.taxHalalas) <= slack &&
    (expected.ceilingHalalas === undefined || halalas(total) <= expected.ceilingHalalas);
  if (!matches) {
    throw new Error("The ZATCA document's total and VAT do not match the invoice.");
  }
}

// Sample data for the offline "local" environment only.
const LOCAL_SAMPLE_ADDRESS = (city?: string | null): ZatcaAddress => ({
  streetName: "King Fahd Road",
  buildingNumber: "1234",
  citySubdivisionName: "Al-Olaya",
  cityName: city || "Riyadh",
  postalZone: "12211",
  countryCode: "SA",
});
const LOCAL_SAMPLE_BUYER = {
  name: "Saudi Agricultural & Livestock Trading Co",
  vatNumber: "300075588700003",
  address: {
    streetName: "King Fahd Road",
    buildingNumber: "5678",
    citySubdivisionName: "Al-Olaya",
    cityName: "Riyadh",
    postalZone: "12211",
    countryCode: "SA",
  },
};
const LOCAL_SAMPLE_LINES = [
  {
    id: 1,
    name: "Veterinary Consultation & Examination",
    quantity: 1,
    unitPrice: 100,
    taxCategory: "standard_15" as const,
  },
];

function definedOnly<T extends object>(value: T | null | undefined): Partial<T> {
  return Object.fromEntries(
    Object.entries(value ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== "")
  ) as Partial<T>;
}

const rowsOf = (value: unknown): any[] => (Array.isArray(value) ? value : []);

/**
 * The live (not rejected) ZATCA document of an invoice, or of one of its
 * credit notes. An invoice has one document of its own; each credit note has
 * its own, recognised by its UUID or by the credit note id its job carries.
 */
async function findLiveZatcaDocument(
  tx: any,
  params: { practiceId: string; invoiceId: string; creditNoteId?: string; kind: "invoice" | "credit_note" }
): Promise<{ documents: any[]; live: any | undefined }> {
  const documents = rowsOf(
    await tx
      .select()
      .from(zatcaInvoices)
      .where(
        and(
          eq(zatcaInvoices.invoiceId, params.invoiceId),
          eq(zatcaInvoices.practiceId, params.practiceId)
        )
      )
  ).filter((d: any) => d.invoiceId === params.invoiceId && !d.deletedAt);
  let noteDocumentIds = new Set<string>();
  if (params.kind === "credit_note") {
    const jobs = rowsOf(
      await tx
        .select({ zatcaInvoiceId: zatcaOutbox.zatcaInvoiceId, payload: zatcaOutbox.payload })
        .from(zatcaOutbox)
        .where(
          and(
            eq(zatcaOutbox.invoiceId, params.invoiceId),
            eq(zatcaOutbox.practiceId, params.practiceId)
          )
        )
    );
    noteDocumentIds = new Set(
      jobs
        .filter((job: any) => {
          try {
            return JSON.parse(job.payload)?.creditNoteId === params.creditNoteId;
          } catch {
            return false;
          }
        })
        .map((job: any) => job.zatcaInvoiceId)
        .filter(Boolean)
    );
  }
  const isThisDocument = (d: any) =>
    params.kind === "credit_note"
      ? d.documentType === "credit_note" &&
        (d.uuid === params.creditNoteId || noteDocumentIds.has(d.id))
      : d.documentType === "standard" || d.documentType === "simplified";
  return {
    documents,
    live: documents.find((d: any) => isThisDocument(d) && d.zatcaStatus !== "rejected"),
  };
}

/** Encrypt secrets stored before encryption existed, as soon as they are used. */
async function encryptLegacyZatcaSecrets(tx: any, unit: ZatcaEgsUnit) {
  if (!zatcaEncryptionConfigured()) return;
  const sealed: Record<string, string> = {};
  for (const field of ["privateKeyEncrypted", "complianceSecret", "productionSecret"] as const) {
    const value = unit[field];
    if (value && !isEncryptedZatcaSecret(value)) {
      sealed[field] = encryptZatcaSecret(value, unit.practiceId);
    }
  }
  if (Object.keys(sealed).length > 0) {
    await tx
      .update(zatcaEgsUnits)
      .set(sealed)
      .where(and(eq(zatcaEgsUnits.id, unit.id), eq(zatcaEgsUnits.practiceId, unit.practiceId)));
  }
}

// ============================================================================
// 1. Strict Concurrency & Sequence Allocation Engine
// ============================================================================

/**
 * Allocates the next strictly sequential ICV and Previous Invoice Hash (PIH)
 * under a database row-level transaction lock on the EGS counter record.
 * Generates UBL XML, signs it, hashes it, generates Phase 2 QR, and commits
 * zatca_invoices and zatca_outbox in the same transaction.
 *
 * CRITICAL RULE:
 * This method releases the DB lock immediately on transaction commit.
 * It NEVER performs external HTTP calls while holding the lock.
 */
export async function issueAndEnqueueZatcaInvoice(
  params: IssueZatcaInvoiceInput,
  options?: { db?: any }
): Promise<IssueZatcaInvoiceResult> {
  const targetDb = options?.db || defaultDb;

  return await targetDb.transaction(async (tx: any) => {
    // 0. Recovery hold gate: enforce recovery isolation for restored practices
    const [practice] = await tx
      .select({ recoveryHold: practices.recoveryHold })
      .from(practices)
      .where(eq(practices.id, params.practiceId))
      .limit(1);

    if (practice?.recoveryHold) {
      throw new Error(
        "This clinic is in protected recovery mode. External delivery and automated changes remain paused until OpenVPM completes recovery reconciliation."
      );
    }

    // The device must belong to the issuing clinic. Checked before anything is
    // locked or written, so one clinic can neither sign with nor stall another's.
    const [egsUnit] = await tx
      .select()
      .from(zatcaEgsUnits)
      .where(
        and(
          eq(zatcaEgsUnits.id, params.egsUnitId),
          eq(zatcaEgsUnits.practiceId, params.practiceId),
          isNull(zatcaEgsUnits.deletedAt)
        )
      );

    if (!egsUnit || egsUnit.practiceId !== params.practiceId) {
      throw new Error(`EGS Unit not found: ${params.egsUnitId}`);
    }
    const [ownInvoice] = await tx
      .select({
        id: invoices.id,
        status: invoices.status,
      })
      .from(invoices)
      .where(and(eq(invoices.id, params.invoiceId), eq(invoices.practiceId, params.practiceId)))
      .limit(1);
    if (!ownInvoice) {
      throw new Error(`Invoice not found: ${params.invoiceId}`);
    }
    const isLocal = egsUnit.environment === "local";
    const isNote =
      params.documentType === "credit_note" || params.documentType === "debit_note";

    // The stored record the document describes.
    let source: ZatcaSourceDocument | null = null;
    if (!params.rawXml) {
      if (params.documentType === "credit_note" && params.creditNoteId) {
        source = await loadCreditNoteZatcaSource(tx, {
          practiceId: params.practiceId,
          invoiceId: params.invoiceId,
          creditNoteId: params.creditNoteId,
        });
        if (!source) throw new Error(`Credit note not found: ${params.creditNoteId}`);
      } else if (!isNote) {
        source = await loadInvoiceZatcaSource(tx, {
          practiceId: params.practiceId,
          invoiceId: params.invoiceId,
          simplified: params.documentType === "simplified",
        });
      }
    }
    // Standard (B2B) documents are cleared; simplified ones are reported. A
    // credit note follows its original invoice.
    const simplified =
      params.documentType === "simplified" ||
      (params.documentType === "credit_note" && source?.simplified === true);

    if (!isLocal) {
      assertCompleteZatcaSource(params, egsUnit, source, simplified);
      assertIssuableInvoice(ownInvoice);
    }

    // 1. Acquire row lock on EGS counter record using SELECT ... FOR UPDATE
    let [counter] = await tx
      .select()
      .from(zatcaEgsCounters)
      .where(eq(zatcaEgsCounters.egsUnitId, params.egsUnitId))
      .for("update");

    // If counter record does not exist yet, initialize it
    if (!counter) {
      await tx
        .insert(zatcaEgsCounters)
        .values({
          egsUnitId: params.egsUnitId,
          currentIcv: 0,
          lastInvoiceHash: ZATCA_INITIAL_PREVIOUS_HASH,
          updatedAt: new Date(),
        })
        .onConflictDoNothing();

      [counter] = await tx
        .select()
        .from(zatcaEgsCounters)
        .where(eq(zatcaEgsCounters.egsUnitId, params.egsUnitId))
        .for("update");

      if (!counter) {
        counter = {
          egsUnitId: params.egsUnitId,
          currentIcv: 0,
          lastInvoiceHash: ZATCA_INITIAL_PREVIOUS_HASH,
        };
      }
    }

    // One live document per invoice and per credit note, checked under the
    // counter lock. A rejected one may be issued again; anything else is
    // resent with reconcile instead.
    if (!params.rawXml && (!isNote || params.creditNoteId)) {
      const { live } = await findLiveZatcaDocument(tx, {
        practiceId: params.practiceId,
        invoiceId: params.invoiceId,
        creditNoteId: params.creditNoteId,
        kind: isNote ? "credit_note" : "invoice",
      });
      if (live) {
        throw new Error(
          "This record already has a ZATCA document. Use reconcile to resend it."
        );
      }
    }

    // 2. Compute next sequential ICV and retrieve previous invoice hash
    const nextIcv = (counter.currentIcv ?? 0) + 1;
    const previousInvoiceHash = counter.lastInvoiceHash || ZATCA_INITIAL_PREVIOUS_HASH;

    const uuid = params.uuid || randomUUID();
    const issueDate = source?.issueDate ?? new Date();
    const subtype = simplified ? "0200000" : "0100000";
    const ublType: ZatcaDocumentType =
      params.documentType === "credit_note"
        ? simplified
          ? "simplified_credit_note"
          : "standard_credit_note"
        : params.documentType === "debit_note"
        ? "standard_debit_note"
        : simplified
        ? "simplified"
        : "standard";
    // The outbox routes on this: simplified notes are reported, not cleared.
    const routedType = isNote && simplified ? ublType : params.documentType;

    // 4. Build the UBL 2.1 XML from the stored record
    let originalXml: string;
    const sellerName = source?.seller.name || egsUnit.branchName || "OpenVPM Veterinary Clinic";
    if (params.rawXml) {
      originalXml = params.rawXml;
    } else {
      const hasLines = Boolean(source && source.lines.length > 0);
      // Outside the local environment the source was checked complete above;
      // locally, gaps are filled with sample data so development works offline.
      const supplier = {
        name: sellerName,
        crn: source?.seller.crn || (isLocal ? "1010000000" : undefined),
        address: isCompleteAddress(source?.seller.address)
          ? (source!.seller.address as ZatcaAddress)
          : { ...LOCAL_SAMPLE_ADDRESS(egsUnit.branchCity), ...definedOnly(source?.seller.address) },
        vatNumber: egsUnit.vatNumber,
      };
      const buyer = simplified
        ? source?.buyer
        : source?.buyer?.vatNumber || !isLocal
        ? source?.buyer
        : LOCAL_SAMPLE_BUYER;
      const billingReference =
        source?.billingReference ??
        (isNote && isLocal
          ? {
              originalInvoiceNumber: "INV-000001",
              originalInvoiceUuid: randomUUID(),
              originalInvoiceDate: "2026-11-20",
              reason: "Service correction or return",
            }
          : undefined);

      const ublInput: GenerateZatcaUblInput = {
        invoiceType: ublType,
        invoiceNumber:
          source?.invoiceNumber || params.invoiceNumber || `INV-${nextIcv.toString().padStart(6, "0")}`,
        supplier,
        buyer,
        billingReference,
        lines: hasLines ? source!.lines : LOCAL_SAMPLE_LINES,
        // These tie the document to this device's sequence and hash chain.
        uuid,
        icv: nextIcv,
        pih: previousInvoiceHash,
        issueDateTime: issueDate,
      };

      originalXml = generateZatcaUblXml(ublInput);
      if (hasLines) assertMatchesSource(originalXml, source!.expected);
    }

    // 5. Cryptographic hashing & signing (secp256k1)
    const hashResult = computeInvoiceHash(originalXml);
    const invoiceHash = hashResult.hashBase64;

    if (egsUnit.privateKeyEncrypted === REDACTED_ZATCA_KEY) {
      throw new Error(
        "This ZATCA device was restored from a backup, which does not hold its key. Register a new device."
      );
    }
    const privateKey = decryptZatcaSecret(egsUnit.privateKeyEncrypted, params.practiceId);
    await encryptLegacyZatcaSecrets(tx, egsUnit);
    let certificate = egsUnit.productionCsid || egsUnit.complianceCsid;
    if (!certificate) {
      const pubInfo = extractPublicKeyFromPrivateKey(privateKey);
      certificate = generateTestZatcaCertificate(
        {
          privateKeyPem: privateKey,
          publicKeyPem: pubInfo.publicKeyPem,
          publicKeyRaw: pubInfo.publicKeyRaw,
          publicKeyBase64: pubInfo.publicKeyRaw.toString("base64"),
        },
        {
          vatNumber: egsUnit.vatNumber,
          commonName: egsUnit.unitIdentifier,
        }
      ).certificatePem;
    }

    const signResult = signZatcaInvoiceXml(originalXml, privateKey, certificate);

    // 6. The Phase 2 QR, read from the signed document itself: seller, VAT
    //    number, IssueDate/IssueTime, totals, hash, signature, the signing
    //    certificate's key and (simplified only) its CA signature. A document
    //    missing any of these fails here; nothing is filled in with placeholders.
    const qrCode = buildZatcaPhase2QrFromDocument({
      xml: signResult.signedXml,
      invoiceHash,
      signature: signResult.signatureBase64,
      certificate,
    });

    const finalSignedXml = embedQrCodeIntoXml(signResult.signedXml, qrCode);

    // 7. Calculate 24-hour statutory reporting deadline for simplified invoices
    const reportingDeadline = simplified
      ? new Date(issueDate.getTime() + 24 * 60 * 60 * 1000)
      : null;

    // 8. Save zatca_invoices record
    const invoiceRecordData = {
      id: randomUUID(),
      invoiceId: params.invoiceId,
      practiceId: params.practiceId,
      egsUnitId: params.egsUnitId,
      documentType: params.documentType as ZatcaDocType,
      subtype,
      uuid,
      icv: nextIcv,
      previousInvoiceHash,
      invoiceHash,
      signedXml: finalSignedXml,
      originalXml,
      qrCode,
      zatcaStatus: "pending_clearance" as ZatcaInvoiceStatus,
      reportingDeadline,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const [savedInvoice] = await tx
      .insert(zatcaInvoices)
      .values(invoiceRecordData)
      .returning();

    // 9. Insert pending task into zatca_outbox in SAME transaction
    const outboxPayload: ZatcaOutboxPayload = {
      uuid,
      invoiceHash,
      signedXml: finalSignedXml,
      endpoint: zatcaRouting(routedType).path,
      documentType: routedType,
      issueDate: issueDate.toISOString(),
      ...(params.creditNoteId ? { creditNoteId: params.creditNoteId } : {}),
    };

    const outboxRecordData = {
      id: randomUUID(),
      practiceId: params.practiceId,
      egsUnitId: params.egsUnitId,
      invoiceId: params.invoiceId,
      // The document row above, inserted first in this same transaction.
      zatcaInvoiceId: savedInvoice?.id ?? invoiceRecordData.id,
      documentType: routedType,
      payload: JSON.stringify(outboxPayload),
      status: "pending" as ZatcaOutboxStatus,
      attemptCount: 0,
      maxAttempts: ZATCA_MAX_ATTEMPTS,
      nextRetryAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const [savedOutbox] = await tx
      .insert(zatcaOutbox)
      .values(outboxRecordData)
      .returning();

    // 10. Advance EGS counter with next ICV and new hash
    await tx
      .update(zatcaEgsCounters)
      .set({
        currentIcv: nextIcv,
        lastInvoiceHash: invoiceHash,
        lastInvoiceId: params.invoiceId,
        updatedAt: new Date(),
      })
      .where(eq(zatcaEgsCounters.egsUnitId, params.egsUnitId));

    // Return committed result immediately releasing the DB row lock!
    return {
      invoice: savedInvoice || (invoiceRecordData as any),
      outbox: savedOutbox || (outboxRecordData as any),
      icv: nextIcv,
      previousInvoiceHash,
      invoiceHash,
      uuid,
      qrCode,
      signedXml: finalSignedXml,
    };
  });
}

export type ZatcaEnqueueKind = "invoice" | "credit_note";

export interface EnqueueZatcaParams {
  practiceId: string;
  invoiceId: string;
  kind: ZatcaEnqueueKind;
  /** Required for `credit_note`: the stored credit note to report. */
  creditNoteId?: string;
  /**
   * Force a simplified document. A POS sale hands the customer a simplified
   * receipt, so its ZATCA document is simplified whoever the buyer is.
   */
  simplified?: boolean;
}

export type EnqueueZatcaResult =
  | { status: "skipped"; reason: "no_active_device" | "recovery_hold" | "no_database" }
  // qrCode: the document's stored Phase 2 QR, for the receipt of the sale.
  | { status: "existing"; zatcaInvoiceId: string; uuid: string; qrCode: string | null }
  | {
      status: "enqueued";
      zatcaInvoiceId: string;
      uuid: string;
      outboxId: string;
      icv: number;
      qrCode: string;
    }
  | { status: "failed"; error: string };

/**
 * Creates the ZATCA document for an invoice or credit note that has just
 * become final, and queues it for clearance or reporting.
 *
 * - No active device (the clinic has not onboarded Phase 2): skipped.
 * - Already has a live (not rejected) document: returns it, so calling this
 *   twice never creates a second document.
 * - Otherwise the document is created inside `db` (the sale's own
 *   transaction), so it exists exactly when the sale does.
 *
 * Never throws: a sale must not fail because its ZATCA document could not be
 * signed. A failure is recorded as a dead-letter outbox row for operators and
 * the invoice can be issued again from the ZATCA screen once fixed.
 */
export async function enqueueZatcaForInvoice(
  db: any,
  params: EnqueueZatcaParams
): Promise<EnqueueZatcaResult> {
  if (!db || typeof db.transaction !== "function" || typeof db.select !== "function") {
    return { status: "skipped", reason: "no_database" };
  }
  let deviceId: string | undefined;
  let documentType: IssueZatcaInvoiceInput["documentType"] =
    params.kind === "credit_note" ? "credit_note" : "simplified";
  try {
    // A savepoint: whatever fails in here leaves the sale's transaction usable.
    return await db.transaction(async (tx: any): Promise<EnqueueZatcaResult> => {
      const [practice] = rowsOf(
        await tx
          .select({ recoveryHold: practices.recoveryHold })
          .from(practices)
          .where(eq(practices.id, params.practiceId))
          .limit(1)
      );
      if (practice?.recoveryHold) return { status: "skipped", reason: "recovery_hold" };

      const [device] = rowsOf(
        await tx
          .select()
          .from(zatcaEgsUnits)
          .where(
            and(
              eq(zatcaEgsUnits.practiceId, params.practiceId),
              eq(zatcaEgsUnits.status, "active"),
              isNull(zatcaEgsUnits.deletedAt)
            )
          )
          .orderBy(asc(zatcaEgsUnits.createdAt))
      ).filter(
        (u: any) => u.practiceId === params.practiceId && u.status === "active" && !u.deletedAt
      );
      if (!device) return { status: "skipped", reason: "no_active_device" };
      deviceId = device.id;

      if (params.kind === "credit_note" && !params.creditNoteId) {
        throw new Error("A credit note document needs the stored credit note.");
      }

      // Idempotency: one live document per invoice, and per credit note.
      const sourceId = params.kind === "credit_note" ? params.creditNoteId! : params.invoiceId;
      const { documents, live } = await findLiveZatcaDocument(tx, params);
      if (live) {
        return {
          status: "existing",
          zatcaInvoiceId: live.id,
          uuid: live.uuid,
          qrCode: live.qrCode ?? null,
        };
      }

      if (params.kind === "invoice") {
        let simplified = params.simplified;
        if (simplified === undefined) {
          const [invoice] = rowsOf(
            await tx
              .select({ clientId: invoices.clientId })
              .from(invoices)
              .where(
                and(eq(invoices.id, params.invoiceId), eq(invoices.practiceId, params.practiceId))
              )
              .limit(1)
          );
          const [client] = invoice?.clientId
            ? rowsOf(
                await tx
                  .select()
                  .from(clients)
                  .where(
                    and(eq(clients.id, invoice.clientId), eq(clients.practiceId, params.practiceId))
                  )
                  .limit(1)
              )
            : [];
          simplified = !clientHasVatNumber(client);
        }
        documentType = simplified ? "simplified" : "standard";
      }

      // The first document for a record takes the record's own id as its
      // UUID: a concurrent duplicate then fails on the unique UUID instead of
      // creating a second document. A re-issue after a rejection gets a new one.
      const uuidTaken = documents.some((d: any) => d.uuid === sourceId);
      const issued = await issueAndEnqueueZatcaInvoice(
        {
          practiceId: params.practiceId,
          egsUnitId: device.id,
          invoiceId: params.invoiceId,
          documentType,
          creditNoteId: params.creditNoteId,
          uuid: uuidTaken ? undefined : sourceId,
        },
        { db: tx }
      );
      return {
        status: "enqueued",
        zatcaInvoiceId: issued.invoice.id,
        uuid: issued.uuid,
        outboxId: issued.outbox.id,
        icv: issued.icv,
        qrCode: issued.qrCode,
      };
    });
  } catch (err: any) {
    const error = String(err?.message ?? err).slice(0, 500);
    // No invoice contents in logs: which clinic and record, and the error type.
    console.error("[zatca] could not create the ZATCA document", {
      practiceId: params.practiceId,
      invoiceId: params.invoiceId,
      kind: params.kind,
      error: err?.name ?? "Error",
    });
    if (deviceId) {
      await recordZatcaIssueFailure(db, params, deviceId, documentType, error);
    }
    return { status: "failed", error };
  }
}

/**
 * Leaves a visible trace of a document that could not be created: a
 * dead-letter outbox row (never sent; there is no document) and an ops alert.
 */
async function recordZatcaIssueFailure(
  db: any,
  params: EnqueueZatcaParams,
  egsUnitId: string,
  documentType: string,
  error: string
) {
  try {
    await db.transaction(async (tx: any) => {
      await tx.insert(zatcaOutbox).values({
        id: randomUUID(),
        practiceId: params.practiceId,
        egsUnitId,
        invoiceId: params.invoiceId,
        zatcaInvoiceId: null,
        documentType,
        payload: JSON.stringify({
          issueFailed: true,
          kind: params.kind,
          ...(params.creditNoteId ? { creditNoteId: params.creditNoteId } : {}),
        }),
        status: "dead_letter" as ZatcaOutboxStatus,
        attemptCount: 0,
        maxAttempts: ZATCA_MAX_ATTEMPTS,
        nextRetryAt: null,
        lastError: `Could not create the ZATCA document: ${error}`,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });
  } catch (recordErr: any) {
    console.error("[zatca] could not record the ZATCA issue failure", {
      practiceId: params.practiceId,
      invoiceId: params.invoiceId,
      error: recordErr?.name ?? "Error",
    });
  }
  void alertOps(
    "ZATCA document could not be created",
    [
      `practice: ${params.practiceId}`,
      `invoice: ${params.invoiceId}`,
      `kind: ${params.kind}`,
      `error: ${error.slice(0, 300)}`,
    ].join("\n")
  ).catch(() => undefined);
}

// ============================================================================
// 2. Outbox Engine & Resilience Worker
// ============================================================================

/**
 * Claims due outbox jobs and delivers each document to ZATCA: clearance for
 * standard documents, reporting for simplified ones.
 *
 * - Claiming is atomic, so two workers never send the same document.
 * - Every write is keyed on the job's own document, never on the invoice id
 *   that an invoice shares with its credit and debit notes.
 * - Outages are retried with backoff until {@link ZATCA_MAX_ATTEMPTS} attempts
 *   or {@link ZATCA_GIVE_UP_AFTER_MS}; only then is a job dead-lettered, and
 *   operators are alerted.
 */
export async function processZatcaOutboxJobs(
  options: ProcessOutboxOptions = {}
): Promise<ProcessOutboxResult> {
  const targetDb = options.db || defaultDb;
  const batchSize = options.batchSize || 20;
  const lockedBy = randomUUID();

  const claimedJobs = await claimOutboxJobs(targetDb, {
    lockedBy,
    batchSize,
    practiceId: options.practiceId,
    jobIds: options.jobIds,
  });

  const results: ProcessOutboxJobResult[] = [];
  let succeeded = 0;
  let failed = 0;
  let deadLetter = 0;

  for (const job of claimedJobs) {
    // Writes to the job only land while this run still holds its lease.
    const ownJob = and(
      eq(zatcaOutbox.id, job.id),
      eq(zatcaOutbox.status, "processing"),
      eq(zatcaOutbox.lockedBy, lockedBy)
    );
    const released = { lockedUntil: null, lockedBy: null };
    let documentKey: SQL | undefined;
    let documentUuid: string | undefined;

    const moveToDeadLetter = async (
      reason: string,
      extra: { clearanceStatus?: string; reportingStatus?: string } = {}
    ) => {
      const attemptCount = (job.attemptCount ?? 0) + 1;
      await targetDb
        .update(zatcaOutbox)
        .set({
          status: "dead_letter",
          attemptCount,
          lastError: reason,
          ...released,
          updatedAt: new Date(),
        })
        .where(ownJob);
      // No XML, keys or secrets: just enough for an operator to find the document.
      void alertOps(
        "ZATCA document could not be delivered",
        [
          `practice: ${job.practiceId}`,
          `document uuid: ${documentUuid ?? "unknown"}`,
          `outbox job: ${job.id}`,
          `attempts: ${attemptCount}`,
          `last error: ${reason.slice(0, 500)}`,
        ].join("\n")
      ).catch(() => undefined);
      deadLetter++;
      results.push({
        jobId: job.id,
        invoiceId: job.invoiceId,
        status: "dead_letter",
        error: reason,
        attemptCount,
        ...extra,
      });
    };

    try {
      // 0. Recovery hold gate: ensure background worker never dispatches unconfirmed external events during hold
      const [practice] = await targetDb
        .select({ recoveryHold: practices.recoveryHold })
        .from(practices)
        .where(eq(practices.id, job.practiceId))
        .limit(1);

      if (practice?.recoveryHold) {
        // Recovery hold is active: keep task pending without external dispatch
        await targetDb
          .update(zatcaOutbox)
          .set({
            status: "pending",
            lastError: "Practice is in recovery hold; external ZATCA submissions paused until reconciliation.",
            ...released,
            updatedAt: new Date(),
          })
          .where(ownJob);

        results.push({
          jobId: job.id,
          invoiceId: job.invoiceId,
          status: "failed",
          error: "Practice is in recovery hold; external ZATCA submissions paused.",
          attemptCount: job.attemptCount,
        });
        failed++;
        continue;
      }

      const payload: ZatcaOutboxPayload = JSON.parse(job.payload);
      documentUuid = payload.uuid;
      // The job's own document. Jobs enqueued before zatca_invoice_id existed
      // fall back to the document UUID carried in the payload.
      documentKey = job.zatcaInvoiceId
        ? eq(zatcaInvoices.id, job.zatcaInvoiceId)
        : and(
            eq(zatcaInvoices.uuid, payload.uuid),
            eq(zatcaInvoices.practiceId, job.practiceId)
          );

      // 1. Worker replay idempotency: skip a document ZATCA already accepted.
      const [existingInvoice] = await targetDb
        .select({
          zatcaStatus: zatcaInvoices.zatcaStatus,
          clearanceTimestamp: zatcaInvoices.clearanceTimestamp,
          reportingTimestamp: zatcaInvoices.reportingTimestamp,
        })
        .from(zatcaInvoices)
        .where(documentKey)
        .limit(1);

      if (!existingInvoice) {
        documentKey = undefined;
        await moveToDeadLetter(
          `ZATCA document ${payload.uuid} for outbox job ${job.id} was not found`
        );
        continue;
      }

      if (
        existingInvoice.zatcaStatus === "cleared" ||
        existingInvoice.zatcaStatus === "reported"
      ) {
        await targetDb
          .update(zatcaOutbox)
          .set({
            status: "succeeded",
            lastError: null,
            ...released,
            updatedAt: new Date(),
          })
          .where(ownJob);

        results.push({
          jobId: job.id,
          invoiceId: job.invoiceId,
          status: "succeeded",
          clearanceStatus: existingInvoice.zatcaStatus === "cleared" ? "CLEARED" : undefined,
          reportingStatus: existingInvoice.zatcaStatus === "reported" ? "REPORTED" : undefined,
          attemptCount: job.attemptCount,
        });
        succeeded++;
        continue;
      }

      // Renew the lease right before sending. Jobs late in a batch may have
      // waited behind slow submissions; if another worker took this one over,
      // leave it to them rather than send the document twice.
      const stillOwned = await targetDb
        .update(zatcaOutbox)
        .set({
          lockedUntil: new Date(Date.now() + ZATCA_LEASE_MS),
          updatedAt: new Date(),
        })
        .where(ownJob)
        .returning({ id: zatcaOutbox.id });
      if (!Array.isArray(stillOwned) || stillOwned.length === 0) {
        continue;
      }

      // 2. Fetch EGS Unit to initialize client credentials
      const [egsUnit] = await targetDb
        .select()
        .from(zatcaEgsUnits)
        .where(
          and(
            eq(zatcaEgsUnits.id, job.egsUnitId),
            eq(zatcaEgsUnits.practiceId, job.practiceId)
          )
        );

      if (!egsUnit) {
        throw new Error(`EGS Unit ${job.egsUnitId} not found for outbox job ${job.id}`);
      }

      const client =
        options.zatcaClient ||
        new ZatcaClient({
          environment: egsUnit.environment as ZatcaEnvironment,
          csid: egsUnit.productionCsid || egsUnit.complianceCsid || undefined,
          secret:
            (egsUnit.productionSecret || egsUnit.complianceSecret) &&
            decryptZatcaSecret(
              (egsUnit.productionSecret || egsUnit.complianceSecret)!,
              job.practiceId
            ) || undefined,
          vatNumber: egsUnit.vatNumber,
        });

      const invoiceBase64 = Buffer.from(payload.signedXml, "utf8").toString("base64");

      if (zatcaRouting(job.documentType).endpoint === "clearance") {
        // Standard documents -> Clearance API
        const clearanceRes = await client.clearInvoice({
          invoiceHash: payload.invoiceHash,
          uuid: payload.uuid,
          invoiceBase64,
        });

        if (clearanceRes.clearanceStatus === "CLEARED") {
          // Update this document with clearance status and stamped XML if available
          const updatedSignedXml = clearanceRes.clearedInvoice
            ? Buffer.from(clearanceRes.clearedInvoice, "base64").toString("utf8")
            : undefined;

          await targetDb
            .update(zatcaInvoices)
            .set({
              zatcaStatus: "cleared",
              clearanceTimestamp: new Date(),
              zatcaResponse: JSON.stringify(clearanceRes),
              ...(updatedSignedXml ? { signedXml: updatedSignedXml } : {}),
              updatedAt: new Date(),
            })
            .where(documentKey);

          await targetDb
            .update(zatcaOutbox)
            .set({
              status: "succeeded",
              lastError: null,
              ...released,
              updatedAt: new Date(),
            })
            .where(ownJob);

          succeeded++;
          results.push({
            jobId: job.id,
            invoiceId: job.invoiceId,
            status: "succeeded",
            clearanceStatus: "CLEARED",
            attemptCount: job.attemptCount,
          });
        } else {
          // Rejected by ZATCA: a schema or rule failure, never fixed by retrying.
          const errors = clearanceRes.validationResults?.errorMessages?.map((e) => e.message) || [];
          const failureReason = errors.length > 0 ? errors.join("; ") : "Clearance rejected by ZATCA";

          await targetDb
            .update(zatcaInvoices)
            .set({
              zatcaStatus: "rejected",
              failureReason,
              zatcaResponse: JSON.stringify(clearanceRes),
              updatedAt: new Date(),
            })
            .where(documentKey);

          await moveToDeadLetter(failureReason, { clearanceStatus: "NOT_CLEARED" });
        }
      } else {
        // Simplified documents -> Reporting API (within 24 hours)
        let deadlineWarning = false;
        try {
          if (payload.issueDate) {
            const check = verifyReportingDeadline(payload.issueDate as string);
            if (check.isExpired) {
              deadlineWarning = true;
            }
          }
        } catch {
          // ignore date parse issues for reporting call
        }

        const reportingRes = await client.reportInvoice({
          invoiceHash: payload.invoiceHash,
          uuid: payload.uuid,
          invoiceBase64,
          issueDate: payload.issueDate as string,
        });

        if (reportingRes.reportingStatus === "REPORTED") {
          const finalStatus: ZatcaInvoiceStatus = deadlineWarning ? "warning" : "reported";

          await targetDb
            .update(zatcaInvoices)
            .set({
              zatcaStatus: finalStatus,
              reportingTimestamp: new Date(),
              zatcaResponse: JSON.stringify(reportingRes),
              ...(deadlineWarning
                ? { failureReason: "Invoice reported past 24-hour statutory deadline" }
                : {}),
              updatedAt: new Date(),
            })
            .where(documentKey);

          await targetDb
            .update(zatcaOutbox)
            .set({
              status: "succeeded",
              lastError: null,
              ...released,
              updatedAt: new Date(),
            })
            .where(ownJob);

          succeeded++;
          results.push({
            jobId: job.id,
            invoiceId: job.invoiceId,
            status: "succeeded",
            reportingStatus: "REPORTED",
            attemptCount: job.attemptCount,
          });
        } else {
          const errors = reportingRes.validationResults?.errorMessages?.map((e) => e.message) || [];
          const failureReason = errors.length > 0 ? errors.join("; ") : "Reporting rejected by ZATCA";

          await targetDb
            .update(zatcaInvoices)
            .set({
              zatcaStatus: "rejected",
              failureReason,
              zatcaResponse: JSON.stringify(reportingRes),
              updatedAt: new Date(),
            })
            .where(documentKey);

          await moveToDeadLetter(failureReason, { reportingStatus: "NOT_REPORTED" });
        }
      }
    } catch (err: any) {
      const message: string = err?.message ?? String(err);
      const nextAttempt = (job.attemptCount ?? 0) + 1;
      const ageMs = Date.now() - new Date(job.createdAt).getTime();
      const exhausted =
        nextAttempt >= ZATCA_MAX_ATTEMPTS || ageMs > ZATCA_GIVE_UP_AFTER_MS;
      const isAuthFailure = err instanceof ZatcaAuthError;

      if (!exhausted && (isAuthFailure || isTransientZatcaError(err))) {
        // An outage, a rate limit or a certificate awaiting renewal: the
        // document is still valid, so keep it queued. Its UUID and place in
        // the hash chain never change.
        const nextRetryAt = isAuthFailure
          ? new Date(Date.now() + ZATCA_AUTH_RETRY_MS)
          : calculateNextRetryTime(nextAttempt);
        const lastError = isAuthFailure
          ? `${ZATCA_AUTH_FAILURE_MESSAGE}. ${message}`
          : message;

        await targetDb
          .update(zatcaOutbox)
          .set({
            status: "failed",
            attemptCount: nextAttempt,
            nextRetryAt,
            lastError,
            ...released,
            updatedAt: new Date(),
          })
          .where(ownJob);

        failed++;
        results.push({
          jobId: job.id,
          invoiceId: job.invoiceId,
          status: "failed",
          error: lastError,
          attemptCount: nextAttempt,
          nextRetryAt,
        });
      } else {
        // Out of time or attempts, or a rejection that retrying cannot fix.
        // CRITICAL: Document UUID and hash chain are NEVER modified or broken!
        if (err instanceof ZatcaRejectionError && documentKey) {
          await targetDb
            .update(zatcaInvoices)
            .set({
              zatcaStatus: "rejected",
              failureReason: message,
              updatedAt: new Date(),
            })
            .where(documentKey);
        }
        await moveToDeadLetter(message);
      }
    }
  }

  return {
    processed: claimedJobs.length,
    succeeded,
    failed,
    deadLetter,
    results,
  };
}

/** Simplified documents must be reported within 24 hours of issue. */
export const ZATCA_REPORTING_WARN_AFTER_HOURS = 20;

export interface OverdueZatcaReport {
  /** Simplified documents still unreported this long after issue. */
  overdue: number;
  /** Of those, the ones that crossed the line within the last `windowMinutes`. */
  newlyOverdue: number;
  oldestDeadline: Date | null;
}

/**
 * Simplified documents (invoices and their notes) not yet reported to ZATCA
 * {@link ZATCA_REPORTING_WARN_AFTER_HOURS} hours after issue, across all
 * clinics. Run with system scope.
 */
export async function findOverdueZatcaReports(
  db: any,
  options: { windowMinutes?: number; warnAfterHours?: number } = {}
): Promise<OverdueZatcaReport> {
  const warnAfterHours = options.warnAfterHours ?? ZATCA_REPORTING_WARN_AFTER_HOURS;
  // The deadline is issue + 24h, so "issued warnAfterHours ago" is a deadline
  // within (24 - warnAfterHours) hours from now.
  const leadSeconds = Math.round((24 - warnAfterHours) * 3600);
  const windowSeconds = Math.round((options.windowMinutes ?? 10) * 60);
  const result = await db.execute(sql`
    SELECT
      count(*)::int AS overdue,
      count(*) FILTER (
        WHERE reporting_deadline > now() + make_interval(secs => ${leadSeconds - windowSeconds})
      )::int AS newly_overdue,
      min(reporting_deadline) AS oldest_deadline
    FROM zatca_invoices
    WHERE deleted_at IS NULL
      AND reporting_deadline IS NOT NULL
      AND zatca_status = 'pending_clearance'
      AND reporting_deadline <= now() + make_interval(secs => ${leadSeconds})
  `);
  const [row] = rowsFromExecute<Record<string, any>>(result);
  return {
    overdue: Number(row?.overdue ?? 0),
    newlyOverdue: Number(row?.newly_overdue ?? 0),
    oldestDeadline: row?.oldest_deadline ? new Date(row.oldest_deadline) : null,
  };
}

// ============================================================================
// 3. Operational Reconciliation
// ============================================================================

/**
 * Reconciles a stuck or failed document by resubmitting it idempotently with
 * the identical UUID and invoice hash. Targets the invoice's most recent
 * outbox job and the document that job delivers.
 */
export async function reconcileZatcaInvoice(
  params: ReconcileInvoiceParams
): Promise<ReconcileInvoiceResult> {
  const targetDb = params.db || defaultDb;

  // Find the most recent outbox entry for this invoice
  const [outboxItem] = await targetDb
    .select()
    .from(zatcaOutbox)
    .where(
      and(
        eq(zatcaOutbox.invoiceId, params.invoiceId),
        ...(params.practiceId ? [eq(zatcaOutbox.practiceId, params.practiceId)] : [])
      )
    )
    .orderBy(desc(zatcaOutbox.createdAt))
    .limit(1);

  if (!outboxItem) {
    throw new Error(`Outbox entry not found for invoiceId: ${params.invoiceId}`);
  }

  let documentUuid: string | undefined;
  try {
    documentUuid = JSON.parse(outboxItem.payload)?.uuid;
  } catch {
    documentUuid = undefined;
  }
  const documentKey = outboxItem.zatcaInvoiceId
    ? eq(zatcaInvoices.id, outboxItem.zatcaInvoiceId)
    : documentUuid
    ? and(
        eq(zatcaInvoices.uuid, documentUuid),
        eq(zatcaInvoices.practiceId, outboxItem.practiceId)
      )
    : undefined;

  const [invoice] = documentKey
    ? await targetDb.select().from(zatcaInvoices).where(documentKey)
    : [];

  if (!invoice) {
    throw new Error(`ZATCA invoice not found for invoiceId: ${params.invoiceId}`);
  }

  // If already cleared or reported, no action needed
  if (invoice.zatcaStatus === "cleared" || invoice.zatcaStatus === "reported") {
    return {
      reconciled: true,
      invoiceId: params.invoiceId,
      currentStatus: invoice.zatcaStatus,
      message: `Invoice is already in completed state: ${invoice.zatcaStatus}`,
    };
  }

  // Requeue with identical UUID & hash. A job another worker is sending right
  // now (live lease) is left alone so the document is not sent twice.
  if (outboxItem.status !== "processing") {
    await targetDb
      .update(zatcaOutbox)
      .set({
        status: "pending",
        nextRetryAt: new Date(),
        lastError: null,
        lockedUntil: null,
        lockedBy: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(zatcaOutbox.id, outboxItem.id),
          inArray(zatcaOutbox.status, ["pending", "failed", "dead_letter", "succeeded"])
        )
      );
  }

  // Trigger processing of this job immediately
  const processRes = await processZatcaOutboxJobs({
    batchSize: 1,
    db: targetDb,
    zatcaClient: params.zatcaClient,
    practiceId: params.practiceId,
    jobIds: [outboxItem.id],
  });

  const jobResult = processRes.results.find((r) => r.jobId === outboxItem.id);

  const [updatedInvoice] = await targetDb
    .select()
    .from(zatcaInvoices)
    .where(documentKey);

  return {
    reconciled: jobResult?.status === "succeeded",
    invoiceId: params.invoiceId,
    currentStatus: updatedInvoice?.zatcaStatus || invoice.zatcaStatus,
    outboxStatus: jobResult?.status || "pending",
    lastError: jobResult?.error || null,
    message:
      jobResult?.status === "succeeded"
        ? `Invoice successfully reconciled: ${updatedInvoice?.zatcaStatus}`
        : `Reconciliation re-queued or failed: ${jobResult?.error || "in progress"}`,
  };
}

// ============================================================================
// 4. Query & Management Helpers
// ============================================================================

/**
 * Retrieves the comprehensive ZATCA status, ICV, PIH, UUID, and clearance/reporting details
 * for a specific invoice.
 */
export async function getInvoiceZatcaStatus(params: {
  invoiceId: string;
  practiceId?: string;
  db?: any;
}) {
  const targetDb = params.db || defaultDb;

  const conditions = [eq(zatcaInvoices.invoiceId, params.invoiceId)];
  if (params.practiceId) {
    conditions.push(eq(zatcaInvoices.practiceId, params.practiceId));
  }

  const [invoice] = await targetDb
    .select()
    .from(zatcaInvoices)
    .where(and(...conditions));

  if (!invoice) return null;

  const [outboxItem] = await targetDb
    .select()
    .from(zatcaOutbox)
    .where(eq(zatcaOutbox.invoiceId, params.invoiceId))
    .orderBy(desc(zatcaOutbox.createdAt))
    .limit(1);

  const [egsUnit] = await targetDb
    .select()
    .from(zatcaEgsUnits)
    .where(eq(zatcaEgsUnits.id, invoice.egsUnitId));

  let parsedResponse: any = null;
  if (invoice.zatcaResponse) {
    try {
      parsedResponse = JSON.parse(invoice.zatcaResponse);
    } catch {
      parsedResponse = invoice.zatcaResponse;
    }
  }

  return {
    id: invoice.id,
    invoiceId: invoice.invoiceId,
    practiceId: invoice.practiceId,
    egsUnitId: invoice.egsUnitId,
    documentType: invoice.documentType,
    subtype: invoice.subtype,
    uuid: invoice.uuid,
    icv: invoice.icv,
    previousInvoiceHash: invoice.previousInvoiceHash,
    invoiceHash: invoice.invoiceHash,
    qrCode: invoice.qrCode,
    zatcaStatus: invoice.zatcaStatus,
    clearanceTimestamp: invoice.clearanceTimestamp,
    reportingTimestamp: invoice.reportingTimestamp,
    reportingDeadline: invoice.reportingDeadline,
    failureReason: invoice.failureReason,
    zatcaResponse: parsedResponse,
    egsUnit: egsUnit
      ? {
          id: egsUnit.id,
          unitIdentifier: egsUnit.unitIdentifier,
          solutionName: egsUnit.solutionName,
          model: egsUnit.model,
          vatNumber: egsUnit.vatNumber,
          environment: egsUnit.environment,
          status: egsUnit.status,
        }
      : null,
    outbox: outboxItem
      ? {
          id: outboxItem.id,
          status: outboxItem.status,
          attemptCount: outboxItem.attemptCount,
          maxAttempts: outboxItem.maxAttempts,
          nextRetryAt: outboxItem.nextRetryAt,
          lastError: outboxItem.lastError,
        }
      : null,
  };
}

/**
 * Lists all registered EGS units for a practice with their current sequence counters.
 */
export async function getEgsUnitsList(params: {
  practiceId: string;
  db?: any;
}) {
  const targetDb = params.db || defaultDb;

  const units = await targetDb
    .select()
    .from(zatcaEgsUnits)
    .where(
      and(
        eq(zatcaEgsUnits.practiceId, params.practiceId),
        isNull(zatcaEgsUnits.deletedAt)
      )
    )
    .orderBy(desc(zatcaEgsUnits.createdAt));

  const results = [];
  for (const unit of units) {
    const [counter] = await targetDb
      .select()
      .from(zatcaEgsCounters)
      .where(eq(zatcaEgsCounters.egsUnitId, unit.id));

    results.push({
      ...unit,
      currentIcv: counter?.currentIcv ?? 0,
      lastInvoiceHash: counter?.lastInvoiceHash ?? ZATCA_INITIAL_PREVIOUS_HASH,
    });
  }

  return results;
}

/**
 * Onboards and registers a new EGS device with ZATCA OTP.
 * Generates an ECDSA secp256k1 key pair, CSR, requests CSID, and initializes the counter.
 */
export async function onboardEgsDevice(params: OnboardEgsParams) {
  const targetDb = params.db || defaultDb;

  // The device is bound to the clinic's own tax identity: the number passed
  // in, else the one on the clinic profile, never a placeholder.
  let vatNumber = params.vatNumber?.trim();
  if (!vatNumber) {
    const [practice] = await targetDb
      .select({ vatNumber: practices.vatNumber })
      .from(practices)
      .where(eq(practices.id, params.practiceId))
      .limit(1);
    vatNumber = practice?.vatNumber?.trim();
  }
  if (!vatNumber) {
    throw new Error(
      "A Saudi VAT number is required to register a ZATCA device. Add it to the clinic profile first."
    );
  }
  if (!isValidSaudiVatNumber(vatNumber)) {
    throw new Error(`Invalid Saudi VAT Number: ${vatNumber}. Must be 15 digits starting and ending with 3.`);
  }

  // Refuse before contacting ZATCA: never store a real device key unencrypted.
  const environment = params.environment || "simulation";
  const encrypt = zatcaEncryptionConfigured();
  if (!encrypt && environment !== "local") {
    throw new Error(
      "ZATCA_ENCRYPTION_KEY must be set to a base64-encoded 32-byte key before a ZATCA device can be registered."
    );
  }
  const seal = (value: string) =>
    encrypt ? encryptZatcaSecret(value, params.practiceId) : value;

  // Checked before contacting ZATCA: the one-time code cannot be used again.
  // A restored device is never re-keyed in place. Its counter may be older than
  // documents already sent to ZATCA, so it would reuse numbers and fork the
  // hash chain.
  const [taken] = await targetDb
    .select({ key: zatcaEgsUnits.privateKeyEncrypted })
    .from(zatcaEgsUnits)
    .where(
      and(
        eq(zatcaEgsUnits.practiceId, params.practiceId),
        eq(zatcaEgsUnits.unitIdentifier, params.unitIdentifier)
      )
    )
    .limit(1);
  if (taken) {
    throw new Error(
      taken.key === REDACTED_ZATCA_KEY
        ? `Device "${params.unitIdentifier}" was restored from a backup and cannot be reused. Register it under a new name.`
        : `A ZATCA device named "${params.unitIdentifier}" is already registered.`
    );
  }

  // 1. Generate ECDSA secp256k1 key pair
  const keyPair = generateZatcaKeyPair();

  // 2. Generate CSR
  const serialNumber =
    params.serialNumber ||
    `1-${params.solutionName || "OpenVPM"}|2-${params.model || "POS-01"}|3-${params.unitIdentifier}`;

  const csr = generateZatcaCsr(
    {
      commonName: params.unitIdentifier,
      organizationName: "OpenVPM Veterinary Clinic",
      organizationUnitName: params.branchName || "Main Branch",
      serialNumber,
      vatNumber,
      invoiceType: "1100",
    },
    keyPair.privateKeyPem
  );

  // 3. Issue Compliance CSID using client
  const client =
    params.zatcaClient ||
    new ZatcaClient({
      environment: params.environment || "simulation",
      vatNumber,
    });

  const csidRes = await client.issueComplianceCsid(params.otp, csr);

  // 4. Save EGS Unit record
  const unitId = randomUUID();
  const unitRecord = {
    id: unitId,
    practiceId: params.practiceId,
    branchId: params.branchId || null,
    unitIdentifier: params.unitIdentifier,
    solutionName: params.solutionName || "OpenVPM",
    model: params.model || "POS-01",
    serialNumber,
    vatNumber,
    branchName: params.branchName || "Main Branch",
    branchCity: params.branchCity || "Riyadh",
    privateKeyEncrypted: seal(keyPair.privateKeyPem),
    publicKey: keyPair.publicKeyBase64,
    csr,
    complianceCsid: csidRes.binarySecurityToken,
    complianceSecret: csidRes.secret && seal(csidRes.secret),
    productionCsid: csidRes.binarySecurityToken, // Sandbox/mock reuse
    productionSecret: csidRes.secret && seal(csidRes.secret),
    status: "active" as const,
    waveNumber: 1,
    phase2Applicable: true,
    environment: params.environment || "simulation",
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const [createdUnit] = await targetDb
    .insert(zatcaEgsUnits)
    .values(unitRecord)
    .returning();

  // 5. Initialize EGS counter record with ICV = 0 and standard initial hash
  await targetDb
    .insert(zatcaEgsCounters)
    .values({
      egsUnitId: unitId,
      currentIcv: 0,
      lastInvoiceHash: ZATCA_INITIAL_PREVIOUS_HASH,
      updatedAt: new Date(),
    })
    .onConflictDoNothing();

  return createdUnit || (unitRecord as any);
}
