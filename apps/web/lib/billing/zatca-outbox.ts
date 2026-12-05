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
import { and, asc, desc, eq, isNull, lte, or, sql } from "drizzle-orm";
import { db as defaultDb } from "@openpims/db/client";
import {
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
  type GenerateZatcaUblInput,
} from "./zatca-ubl";
import {
  computeInvoiceHash,
  signZatcaInvoiceXml,
  generateZatcaPhase2QrCode,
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
  ZatcaRejectionError,
  ZatcaDeadlineExceededError,
  type ZatcaClearanceResponse,
  type ZatcaReportingResponse,
} from "./zatca-client";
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

export interface IssueZatcaInvoiceInput {
  practiceId: string;
  egsUnitId: string;
  invoiceId: string;
  documentType: "standard" | "simplified" | "credit_note" | "debit_note";
  subtype?: string;
  uuid?: string;
  issueDate?: Date | string;
  invoiceNumber?: string;
  ublInput?: Partial<GenerateZatcaUblInput>;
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
  maxRetries?: number;
  db?: any;
  zatcaClient?: ZatcaClient;
  practiceId?: string;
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
  /** Required: an invoice is only ever looked up inside its own clinic. */
  practiceId: string;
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

/** A document that can reach ZATCA carries only real data, never samples. */
function assertCompleteZatcaInput(params: IssueZatcaInvoiceInput, egsUnit: ZatcaEgsUnit) {
  const ubl = params.ublInput as any;
  // Ready-made XML would carry whatever seller, counter and hash it likes.
  if (params.rawXml) {
    throw new Error("Raw XML can only be issued in the local environment.");
  }
  const missing: string[] = [];
  const totals = ubl?.totals;
  if ((ubl?.totalAmount ?? totals?.taxInclusiveAmount) == null) missing.push("total");
  if ((ubl?.taxTotalAmount ?? totals?.taxAmount) == null) missing.push("VAT total");
  if (!(ubl?.supplier?.name || egsUnit.branchName)) missing.push("seller name");
  if (!(egsUnit.productionCsid || egsUnit.complianceCsid)) missing.push("device certificate");
  if (!params.rawXml) {
    const credit = params.documentType === "credit_note" || params.documentType === "debit_note";
    const lines = ubl?.lines ?? ubl?.lineItems;
    if (!Array.isArray(lines) || lines.length === 0) missing.push("line items");
    if (!ubl?.supplier?.address) missing.push("seller address");
    if (!ubl?.supplier?.crn) missing.push("seller registration number");
    if (!(params.invoiceNumber || ubl?.invoiceNumber)) missing.push("invoice number");
    if (params.documentType !== "simplified" && !ubl?.buyer) missing.push("buyer");
    if (credit && !ubl?.billingReference) missing.push("original invoice reference");
  }
  if (missing.length > 0) {
    throw new Error(`Cannot issue this ZATCA document. Missing: ${missing.join(", ")}.`);
  }
}

/** The signed amounts must be the invoice's own, not whatever the caller sent. */
function assertMatchesInvoice(
  params: IssueZatcaInvoiceInput,
  invoice: { status: string; total: string | null; tax: string | null }
) {
  if (invoice.status === "draft" || invoice.status === "void") {
    throw new Error(`A ${invoice.status} invoice cannot be issued to ZATCA.`);
  }
  const ubl = params.ublInput as any;
  const halalas = (value: unknown) => Math.round(Number(value) * 100);
  const total = halalas(ubl?.totalAmount ?? ubl?.totals?.taxInclusiveAmount);
  const tax = halalas(ubl?.taxTotalAmount ?? ubl?.totals?.taxAmount);
  const invoiceTotal = halalas(invoice.total);
  const invoiceTax = halalas(invoice.tax);
  // A credit or debit note covers part of its invoice, so it only has a ceiling.
  const partial = params.documentType === "credit_note" || params.documentType === "debit_note";
  const matches = partial
    ? total > 0 && total <= invoiceTotal && tax >= 0 && tax <= invoiceTax
    : total === invoiceTotal && tax === invoiceTax;
  if (!matches) {
    throw new Error("The ZATCA document's total and VAT do not match the invoice.");
  }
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
        total: invoices.total,
        tax: invoices.tax,
      })
      .from(invoices)
      .where(and(eq(invoices.id, params.invoiceId), eq(invoices.practiceId, params.practiceId)))
      .limit(1);
    if (!ownInvoice) {
      throw new Error(`Invoice not found: ${params.invoiceId}`);
    }
    if (egsUnit.environment !== "local") {
      assertCompleteZatcaInput(params, egsUnit);
      assertMatchesInvoice(params, ownInvoice);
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

    // 2. Compute next sequential ICV and retrieve previous invoice hash
    const nextIcv = (counter.currentIcv ?? 0) + 1;
    const previousInvoiceHash = counter.lastInvoiceHash || ZATCA_INITIAL_PREVIOUS_HASH;

    const uuid = params.uuid || randomUUID();
    const issueDate = params.issueDate ? new Date(params.issueDate) : new Date();
    const subtype =
      params.subtype ||
      (params.documentType === "standard" || params.documentType === "credit_note"
        ? "0100000"
        : "0200000");

    // 4. Generate or prepare UBL 2.1 XML
    let originalXml: string;
    if (params.rawXml) {
      originalXml = params.rawXml;
    } else {
      const isStandardDoc =
        params.documentType === "standard" ||
        params.documentType === "credit_note" ||
        params.documentType === "debit_note";

      // Defaults below are sample data for the offline "local" environment.
      const defaultBuyer = isStandardDoc
        ? {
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
          }
        : {
            name: "Retail Client",
          };

      const defaultLines = [
        {
          id: 1,
          name: "Veterinary Consultation & Examination",
          quantity: 1,
          unitPrice: 100,
          taxCategory: "standard_15" as const,
        },
      ];

      const supplier: any = {
        name: egsUnit.branchName || "OpenVPM Veterinary Clinic",
        crn: "1010000000",
        address: {
          streetName: "King Fahd Road",
          buildingNumber: "1234",
          citySubdivisionName: "Al-Olaya",
          cityName: egsUnit.branchCity || "Riyadh",
          postalZone: "12211",
          countryCode: "SA",
        },
        ...(params.ublInput?.supplier || {}),
        vatNumber: egsUnit.vatNumber,
      };

      const ublInput: GenerateZatcaUblInput = {
        buyer: params.ublInput?.buyer || defaultBuyer,
        lines: (params.ublInput as any)?.lines || (params.ublInput as any)?.lineItems || defaultLines,
        billingReference:
          params.ublInput?.billingReference ||
          (params.documentType === "credit_note" || params.documentType === "debit_note"
            ? {
                originalInvoiceNumber: "INV-000001",
                originalInvoiceUuid: randomUUID(),
                originalInvoiceDate: "2026-11-20",
                reason: "Service correction or return",
              }
            : undefined),
        ...(params.ublInput || {}),
        // Never taken from the caller: these tie the document to this device's
        // sequence, hash chain and tax identity.
        invoiceType:
          params.documentType === "credit_note"
            ? "standard_credit_note"
            : params.documentType === "debit_note"
            ? "standard_debit_note"
            : (params.documentType as any),
        invoiceNumber: params.invoiceNumber || params.ublInput?.invoiceNumber || `INV-${nextIcv.toString().padStart(6, "0")}`,
        supplier,
        uuid,
        icv: nextIcv,
        pih: previousInvoiceHash,
        issueDateTime: issueDate,
      };

      originalXml = generateZatcaUblXml(ublInput);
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

    // 6. Generate Phase 2 QR code and embed into XML
    const qrCode = generateZatcaPhase2QrCode({
      sellerName: params.ublInput?.supplier?.name || egsUnit.branchName || "OpenVPM Veterinary Clinic",
      vatNumber: egsUnit.vatNumber,
      timestamp: issueDate,
      total: (params.ublInput as any)?.totalAmount ?? params.ublInput?.totals?.taxInclusiveAmount ?? "115.00",
      vatTotal: (params.ublInput as any)?.taxTotalAmount ?? params.ublInput?.totals?.taxAmount ?? "15.00",
      invoiceHash,
      signature: signResult.signatureBase64,
      publicKey: egsUnit.publicKey,
    });

    const finalSignedXml = embedQrCodeIntoXml(signResult.signedXml, qrCode);

    // 7. Calculate 24-hour statutory reporting deadline for simplified invoices
    const reportingDeadline =
      params.documentType === "simplified"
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
      endpoint:
        params.documentType === "standard"
          ? "/invoices/clearance/single"
          : "/invoices/reporting/single",
      documentType: params.documentType,
      issueDate: issueDate.toISOString(),
    };

    const outboxRecordData = {
      id: randomUUID(),
      practiceId: params.practiceId,
      egsUnitId: params.egsUnitId,
      invoiceId: params.invoiceId,
      documentType: params.documentType,
      payload: JSON.stringify(outboxPayload),
      status: "pending" as ZatcaOutboxStatus,
      attemptCount: 0,
      maxAttempts: 5,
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

// ============================================================================
// 2. Outbox Engine & Resilience Worker
// ============================================================================

/**
 * Processes pending or retryable outbox jobs with exponential backoff,
 * jitter, clearance/reporting handling, and dead-letter queue containment.
 */
export async function processZatcaOutboxJobs(
  options: ProcessOutboxOptions = {}
): Promise<ProcessOutboxResult> {
  const targetDb = options.db || defaultDb;
  const batchSize = options.batchSize || 20;
  const maxRetries = options.maxRetries || 5;
  const now = new Date();

  // 1. Fetch pending or retryable jobs whose nextRetryAt <= now
  const conditions = [
    or(
      eq(zatcaOutbox.status, "pending"),
      and(
        eq(zatcaOutbox.status, "failed"),
        sql`${zatcaOutbox.attemptCount} < ${maxRetries}`,
        or(isNull(zatcaOutbox.nextRetryAt), lte(zatcaOutbox.nextRetryAt, now))
      )
    ),
  ];

  if (options.practiceId) {
    conditions.push(eq(zatcaOutbox.practiceId, options.practiceId));
  }

  const pendingJobs = await targetDb
    .select()
    .from(zatcaOutbox)
    .where(and(...conditions))
    .orderBy(asc(zatcaOutbox.createdAt))
    .limit(batchSize);

  const results: ProcessOutboxJobResult[] = [];
  let succeeded = 0;
  let failed = 0;
  let deadLetter = 0;

  for (const job of pendingJobs) {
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
            updatedAt: new Date(),
          })
          .where(eq(zatcaOutbox.id, job.id));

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

      // 1. Worker replay idempotency: check if invoice was already confirmed/cleared/reported
      const [existingInvoice] = await targetDb
        .select({
          zatcaStatus: zatcaInvoices.zatcaStatus,
          clearanceTimestamp: zatcaInvoices.clearanceTimestamp,
          reportingTimestamp: zatcaInvoices.reportingTimestamp,
        })
        .from(zatcaInvoices)
        .where(eq(zatcaInvoices.invoiceId, job.invoiceId))
        .limit(1);

      if (
        existingInvoice &&
        (existingInvoice.zatcaStatus === "cleared" ||
          existingInvoice.zatcaStatus === "reported")
      ) {
        await targetDb
          .update(zatcaOutbox)
          .set({
            status: "succeeded",
            lastError: null,
            updatedAt: new Date(),
          })
          .where(eq(zatcaOutbox.id, job.id));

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

      // Transition to processing state
      await targetDb
        .update(zatcaOutbox)
        .set({ status: "processing", updatedAt: new Date() })
        .where(eq(zatcaOutbox.id, job.id));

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

      // Parse outbox payload
      const payload: ZatcaOutboxPayload = JSON.parse(job.payload);
      const invoiceBase64 = Buffer.from(payload.signedXml, "utf8").toString("base64");

      const isStandard =
        job.documentType === "standard" ||
        job.documentType === "credit_note" ||
        job.documentType === "standard_credit_note" ||
        job.documentType === "standard_debit_note";

      if (isStandard) {
        // Standard Invoice -> Clearance API
        const clearanceRes = await client.clearInvoice({
          invoiceHash: payload.invoiceHash,
          uuid: payload.uuid,
          invoiceBase64,
        });

        if (clearanceRes.clearanceStatus === "CLEARED") {
          // Update zatca_invoices with clearance status and stamped XML if available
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
            .where(eq(zatcaInvoices.invoiceId, job.invoiceId));

          // Mark outbox succeeded
          await targetDb
            .update(zatcaOutbox)
            .set({
              status: "succeeded",
              lastError: null,
              updatedAt: new Date(),
            })
            .where(eq(zatcaOutbox.id, job.id));

          succeeded++;
          results.push({
            jobId: job.id,
            invoiceId: job.invoiceId,
            status: "succeeded",
            clearanceStatus: "CLEARED",
            attemptCount: job.attemptCount,
          });
        } else {
          // Rejected by ZATCA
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
            .where(eq(zatcaInvoices.invoiceId, job.invoiceId));

          // Fatal schema/rule rejection -> move directly to dead_letter
          await targetDb
            .update(zatcaOutbox)
            .set({
              status: "dead_letter",
              lastError: failureReason,
              attemptCount: job.attemptCount + 1,
              updatedAt: new Date(),
            })
            .where(eq(zatcaOutbox.id, job.id));

          deadLetter++;
          results.push({
            jobId: job.id,
            invoiceId: job.invoiceId,
            status: "dead_letter",
            clearanceStatus: "NOT_CLEARED",
            error: failureReason,
            attemptCount: job.attemptCount + 1,
          });
        }
      } else {
        // Simplified Invoice -> Reporting API (within 24 hours)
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
            .where(eq(zatcaInvoices.invoiceId, job.invoiceId));

          await targetDb
            .update(zatcaOutbox)
            .set({
              status: "succeeded",
              lastError: null,
              updatedAt: new Date(),
            })
            .where(eq(zatcaOutbox.id, job.id));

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
            .where(eq(zatcaInvoices.invoiceId, job.invoiceId));

          await targetDb
            .update(zatcaOutbox)
            .set({
              status: "dead_letter",
              lastError: failureReason,
              attemptCount: job.attemptCount + 1,
              updatedAt: new Date(),
            })
            .where(eq(zatcaOutbox.id, job.id));

          deadLetter++;
          results.push({
            jobId: job.id,
            invoiceId: job.invoiceId,
            status: "dead_letter",
            reportingStatus: "NOT_REPORTED",
            error: failureReason,
            attemptCount: job.attemptCount + 1,
          });
        }
      }
    } catch (err: any) {
      const isTransient = isTransientZatcaError(err);
      const nextAttempt = (job.attemptCount ?? 0) + 1;

      if (isTransient && nextAttempt < maxRetries) {
        // Safe to retry: schedule next attempt with exponential backoff and jitter
        const nextRetryAt = calculateNextRetryTime(nextAttempt);

        await targetDb
          .update(zatcaOutbox)
          .set({
            status: "failed",
            attemptCount: nextAttempt,
            nextRetryAt,
            lastError: err.message,
            updatedAt: new Date(),
          })
          .where(eq(zatcaOutbox.id, job.id));

        failed++;
        results.push({
          jobId: job.id,
          invoiceId: job.invoiceId,
          status: "failed",
          error: err.message,
          attemptCount: nextAttempt,
          nextRetryAt,
        });
      } else {
        // Exceeded retries OR fatal error -> move to dead_letter
        // CRITICAL: Document UUID and hash chain are NEVER modified or broken!
        await targetDb
          .update(zatcaOutbox)
          .set({
            status: "dead_letter",
            attemptCount: nextAttempt,
            lastError: err.message,
            updatedAt: new Date(),
          })
          .where(eq(zatcaOutbox.id, job.id));

        if (err instanceof ZatcaRejectionError) {
          await targetDb
            .update(zatcaInvoices)
            .set({
              zatcaStatus: "rejected",
              failureReason: err.message,
              updatedAt: new Date(),
            })
            .where(eq(zatcaInvoices.invoiceId, job.invoiceId));
        }

        deadLetter++;
        results.push({
          jobId: job.id,
          invoiceId: job.invoiceId,
          status: "dead_letter",
          error: err.message,
          attemptCount: nextAttempt,
        });
      }
    }
  }

  return {
    processed: pendingJobs.length,
    succeeded,
    failed,
    deadLetter,
    results,
  };
}

// ============================================================================
// 3. Operational Reconciliation
// ============================================================================

/**
 * Reconciles a stuck or failed invoice by checking current ZATCA status or
 * resubmitting idempotently using the identical UUID and invoice hash.
 */
export async function reconcileZatcaInvoice(
  params: ReconcileInvoiceParams
): Promise<ReconcileInvoiceResult> {
  const targetDb = params.db || defaultDb;

  const [invoice] = await targetDb
    .select()
    .from(zatcaInvoices)
    .where(
      and(
        eq(zatcaInvoices.invoiceId, params.invoiceId),
        eq(zatcaInvoices.practiceId, params.practiceId)
      )
    );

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

  // Find associated outbox entry
  const [outboxItem] = await targetDb
    .select()
    .from(zatcaOutbox)
    .where(eq(zatcaOutbox.invoiceId, params.invoiceId))
    .orderBy(desc(zatcaOutbox.createdAt))
    .limit(1);

  if (!outboxItem) {
    throw new Error(`Outbox entry not found for invoiceId: ${params.invoiceId}`);
  }

  // Reset outbox entry to pending for immediate re-attempt with identical UUID & hash
  await targetDb
    .update(zatcaOutbox)
    .set({
      status: "pending",
      nextRetryAt: new Date(),
      lastError: null,
      updatedAt: new Date(),
    })
    .where(eq(zatcaOutbox.id, outboxItem.id));

  // Trigger processing immediately
  const processRes = await processZatcaOutboxJobs({
    batchSize: 1,
    db: targetDb,
    zatcaClient: params.zatcaClient,
    practiceId: params.practiceId,
  });

  const jobResult = processRes.results.find((r) => r.jobId === outboxItem.id);

  const [updatedInvoice] = await targetDb
    .select()
    .from(zatcaInvoices)
    .where(eq(zatcaInvoices.invoiceId, params.invoiceId));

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
  /** Required: an invoice is only ever looked up inside its own clinic. */
  practiceId: string;
  db?: any;
}) {
  const targetDb = params.db || defaultDb;

  const conditions = [
    eq(zatcaInvoices.invoiceId, params.invoiceId),
    eq(zatcaInvoices.practiceId, params.practiceId),
  ];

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
