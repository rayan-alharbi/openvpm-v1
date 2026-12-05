import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, ilike, isNull, sql } from "drizzle-orm";
import {
  clients,
  invoiceItems,
  invoices,
  patients,
  practices,
  saudiCreditNotes,
  saudiPaymentLedger,
} from "@openpims/db";
import {
  calculateSaudiInvoiceTotals,
  halalasToSar,
  sarToHalalas,
  type SaudiDiscountInput,
  type SaudiLineItemInput,
  type SaudiTaxCategory,
} from "@/lib/billing/saudi-tax";
import { adjustedHalalasForInvoice } from "@/lib/billing/saudi-payments";
import { findStoredZatcaQrCode } from "@/lib/billing/zatca-stored-qr";
import {
  createSaudiInvoiceSnapshot,
  decodeZatcaTlv,
  isValidSaudiVatNumber,
  type SaudiInvoiceSnapshot,
  type SaudiSnapshotLineItemInput,
} from "@/lib/billing/saudi-invoice-snapshot";

/**
 * Normalize line-level discount input into SaudiDiscountInput.
 */
export function parseLineDiscountInput(
  discount: any,
  discountType?: string,
): SaudiDiscountInput | undefined {
  if (discount === undefined || discount === null || discount === "") {
    return undefined;
  }
  const num = Number(discount);
  if (isNaN(num) || num <= 0) return undefined;
  if (discountType === "percentage") {
    return { type: "percentage", percent: num };
  }
  return { type: "fixed", amountSar: String(discount) };
}

/**
 * Calendar year in Saudi Arabia (Asia/Riyadh, UTC+3, no DST). Servers run in
 * UTC, so documents issued between 00:00 and 03:00 Riyadh on 1 January used
 * to be numbered with the previous year.
 */
export function riyadhYear(date: Date): number {
  return new Date(date.getTime() + 3 * 60 * 60 * 1000).getUTCFullYear();
}

/**
 * Generate sequential invoice number: INV-YYYY-XXXXX
 */
export async function generateSequentialInvoiceNumber(
  db: any,
  practiceId: string,
  date: Date = new Date(),
): Promise<string> {
  const year = riyadhYear(date);
  const prefix = `INV-${year}-`;

  try {
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('inv-seq-' || ${practiceId} || '-' || ${year}))`,
    );
  } catch {
    // Advisory lock fallback if outside transaction or unsupported
  }

  const [highest] = await db
    .select({ invoiceNumber: invoices.invoiceNumber })
    .from(invoices)
    .where(
      and(
        eq(invoices.practiceId, practiceId),
        ilike(invoices.invoiceNumber, `${prefix}%`),
      ),
    )
    .orderBy(
      desc(sql<number>`length(${invoices.invoiceNumber})`),
      desc(invoices.invoiceNumber),
    )
    .limit(1);

  let nextSeq = 1;
  if (highest?.invoiceNumber) {
    const parts = highest.invoiceNumber.split("-");
    const num = parseInt(parts[parts.length - 1], 10);
    if (!isNaN(num)) {
      nextSeq = num + 1;
    }
  }

  return `${prefix}${String(nextSeq).padStart(5, "0")}`;
}

/**
 * Generate sequential credit note number: CN-YYYY-XXXXX
 */
export async function generateSequentialCreditNoteNumber(
  db: any,
  practiceId: string,
  date: Date = new Date(),
): Promise<string> {
  const year = riyadhYear(date);
  const prefix = `CN-${year}-`;

  try {
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('cn-seq-' || ${practiceId} || '-' || ${year}))`,
    );
  } catch {
    // Advisory lock fallback if outside transaction or unsupported
  }

  const [highest] = await db
    .select({ creditNoteNumber: saudiCreditNotes.creditNoteNumber })
    .from(saudiCreditNotes)
    .where(
      and(
        eq(saudiCreditNotes.practiceId, practiceId),
        ilike(saudiCreditNotes.creditNoteNumber, `${prefix}%`),
      ),
    )
    .orderBy(
      desc(sql<number>`length(${saudiCreditNotes.creditNoteNumber})`),
      desc(saudiCreditNotes.creditNoteNumber),
    )
    .limit(1);

  let nextSeq = 1;
  if (highest?.creditNoteNumber) {
    const parts = highest.creditNoteNumber.split("-");
    const num = parseInt(parts[parts.length - 1], 10);
    if (!isNaN(num)) {
      nextSeq = num + 1;
    }
  }

  return `${prefix}${String(nextSeq).padStart(5, "0")}`;
}

/**
 * Fetch invoice with full details (lines, payments, credit notes, calculated totals, snapshot, ZATCA QR).
 */
export async function loadFullSaudiInvoice(
  invoiceId: string,
  practiceId: string,
  db: any,
) {
  const [invoice] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.practiceId, practiceId)))
    .limit(1);

  if (!invoice) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Invoice not found.",
    });
  }

  // Fetch practice (seller)
  let practice: any = null;
  try {
    const pRows = await db
      .select()
      .from(practices)
      .where(eq(practices.id, practiceId))
      .limit(1);
    practice = pRows[0] || null;
  } catch {
    practice = null;
  }

  // Fetch client (buyer)
  let client: any = null;
  if (invoice.clientId) {
    try {
      const cRows = await db
        .select()
        .from(clients)
        .where(
          and(
            eq(clients.id, invoice.clientId),
            eq(clients.practiceId, practiceId),
          ),
        )
        .limit(1);
      client = cRows[0] || null;
    } catch {
      client = null;
    }
  }

  // Fetch patient (if linked)
  let patient: any = null;
  if (invoice.patientId) {
    try {
      const patRows = await db
        .select()
        .from(patients)
        .where(
          and(
            eq(patients.id, invoice.patientId),
            eq(patients.practiceId, practiceId),
          ),
        )
        .limit(1);
      patient = patRows[0] || null;
    } catch {
      patient = null;
    }
  }

  const lines = await db
    .select()
    .from(invoiceItems)
    .where(
      and(
        eq(invoiceItems.invoiceId, invoiceId),
        isNull(invoiceItems.deletedAt),
      ),
    )
    .orderBy(asc(invoiceItems.createdAt));

  const payments = await db
    .select()
    .from(saudiPaymentLedger)
    .where(
      and(
        eq(saudiPaymentLedger.invoiceId, invoiceId),
        eq(saudiPaymentLedger.practiceId, practiceId),
        isNull(saudiPaymentLedger.deletedAt),
      ),
    )
    .orderBy(asc(saudiPaymentLedger.receivedAt));

  const creditNotes = await db
    .select()
    .from(saudiCreditNotes)
    .where(
      and(
        eq(saudiCreditNotes.originalInvoiceId, invoiceId),
        eq(saudiCreditNotes.practiceId, practiceId),
        isNull(saudiCreditNotes.deletedAt),
      ),
    )
    .orderBy(asc(saudiCreditNotes.createdAt));

  // Compute live tax totals
  let taxTotals = null;
  if (lines.length > 0) {
    try {
      const lineInputs: SaudiLineItemInput[] = lines.map((l: any) => ({
        id: l.id,
        description: l.description,
        quantity: Number(l.quantity),
        unitPriceSar: l.unitPrice,
        taxCategory: (l.taxCategory as SaudiTaxCategory) || "standard_15",
        discount: parseLineDiscountInput(l.discount, l.discountType),
        isTaxInclusive: l.isTaxInclusive ?? invoice.isTaxInclusive,
      }));
      taxTotals = calculateSaudiInvoiceTotals(lineInputs, {
        isTaxInclusive: invoice.isTaxInclusive,
      });
    } catch (e) {
      console.warn("Could not calculate live tax totals for invoice:", e);
    }
  }

  // Remaining balance in halalas. The stored paid amount covers payments from
  // both ledgers. Adjustments include standalone credit notes; credit notes
  // issued with a POS refund do not change what is owed.
  const totalHalalas = sarToHalalas(invoice.total);
  let ledgerPaidHalalas = 0;
  for (const p of payments) {
    if (p.status === "succeeded") {
      ledgerPaidHalalas += p.isRefund ? -p.amountHalalas : p.amountHalalas;
    }
  }
  const paidHalalas = Math.max(
    ledgerPaidHalalas,
    sarToHalalas(invoice.paidAmount ?? "0"),
  );

  let creditedHalalas = 0;
  for (const cn of creditNotes) {
    if (cn.status === "issued") {
      creditedHalalas += cn.totalHalalas;
    }
  }

  const remainingBalanceHalalas = Math.max(
    0,
    totalHalalas - paidHalalas - (await adjustedHalalasForInvoice(db, invoiceId)),
  );

  // Generate immutable snapshot and ZATCA QR
  let snapshot: SaudiInvoiceSnapshot | null = null;
  let zatcaQrPayload: string | null = null;
  let tlvData: any = null;

  try {
    snapshot = buildSaudiInvoiceSnapshot({ invoice, practice, client, lines });
    if (snapshot && invoice.status !== "draft" && snapshot.zatcaQrPayload) {
      // Once the invoice has a ZATCA Phase 2 document, show the QR stored
      // with it: the one in the signed XML reported to ZATCA. Otherwise the
      // snapshot's Phase 1 QR.
      let storedQr: string | null = null;
      try {
        storedQr = await findStoredZatcaQrCode(db, { practiceId, invoiceId: invoice.id });
      } catch (e) {
        console.warn("Could not read the invoice's ZATCA document QR:", e);
      }
      zatcaQrPayload = storedQr ?? snapshot.zatcaQrPayload;
      tlvData = decodeZatcaTlv(zatcaQrPayload);
    }
  } catch (e) {
    console.warn("Could not generate snapshot for invoice:", e);
  }

  return {
    ...invoice,
    practice,
    client,
    patient,
    lines,
    payments,
    creditNotes,
    taxTotals,
    totalHalalas,
    paidHalalas,
    creditedHalalas,
    remainingBalanceHalalas,
    remainingBalanceSar: halalasToSar(remainingBalanceHalalas),
    snapshot,
    zatcaQrPayload,
    tlvData,
  };
}

/**
 * The immutable snapshot of a stored invoice: its seller, buyer, lines and
 * totals as the clinic issued them. Shared by the invoice view and by the
 * ZATCA document builder, so both describe the same sale. Returns null for an
 * invoice without lines; throws when the stored data cannot form a valid
 * snapshot (for example a B2B buyer without an address).
 */
export function buildSaudiInvoiceSnapshot(params: {
  invoice: any;
  practice: any;
  client: any;
  lines: any[];
}): SaudiInvoiceSnapshot | null {
  const { invoice, practice, client, lines } = params;
  const practiceSettings = practice?.settings || {};
  const rawVatNumber = practice?.vatNumber || practiceSettings?.vatNumber;
  const isExplicitlyUnregistered =
    practiceSettings?.taxRegistrationStatus === "unregistered";
  const hasValidVat = isValidSaudiVatNumber(rawVatNumber);
  const isTaxRegistered = !isExplicitlyUnregistered && hasValidVat;
  const taxRegStatus = isTaxRegistered ? "registered" : "unregistered";

  if (lines.length > 0) {
    const snapshotLines: SaudiSnapshotLineItemInput[] = lines.map((l: any) => ({
      id: l.id,
      itemCode: l.itemId || l.itemCode,
      description: l.description,
      arabicDescription: l.arabicDescription || null,
      itemType: l.itemType || "service",
      quantity: Number(l.quantity) || 1,
      unitPriceSar: String(l.unitPrice),
      isTaxInclusive: l.isTaxInclusive ?? invoice.isTaxInclusive,
      taxCategory: (l.taxCategory as SaudiTaxCategory) || "standard_15",
      discount:
        l.discount && Number(l.discount) > 0
          ? { type: "fixed" as const, amountSar: String(l.discount) }
          : undefined,
      productBarcode:
        l.productBarcode ||
        (l.barcode ? { code: l.barcode, type: "code128" as const } : undefined),
    }));

    let docType: "simplified_tax_invoice" | "tax_invoice" | "credit_note" =
      "simplified_tax_invoice";
    if (String(invoice.total).startsWith("-") || invoice.status === "credited") {
      docType = "credit_note";
    } else if (client?.vatNumber && isValidSaudiVatNumber(client.vatNumber)) {
      docType = "tax_invoice";
    }

    return createSaudiInvoiceSnapshot({
      snapshotId: invoice.id,
      documentType: docType,
      invoiceNumber: invoice.invoiceNumber || "DRAFT",
      status:
        invoice.status === "issued" ||
        invoice.status === "partially_paid" ||
        invoice.status === "paid" ||
        invoice.status === "credited"
          ? invoice.status
          : "issued",
      currency: invoice.currency || "SAR",
      issuedAt: invoice.issueDate || invoice.createdAt || new Date(),
      dueDate: invoice.dueDate || undefined,
      seller: {
        nameEn: practice?.name || "Clinic",
        nameAr:
          practiceSettings?.arabicName ||
          practiceSettings?.nameAr ||
          practice?.name ||
          "عيادة بيطرية",
        vatNumber: isTaxRegistered ? rawVatNumber : undefined,
        crNumber: practiceSettings?.crNumber || undefined,
        taxRegistrationStatus: taxRegStatus,
        eInvoicePhase:
          practiceSettings?.eInvoicePhase ||
          (isTaxRegistered ? "phase_1" : "not_registered"),
        branchName: practiceSettings?.branchName || undefined,
        address: {
          formattedAddress: practice?.address || undefined,
          countryCode: practice?.country || "SA",
        },
        phone: practice?.phone || undefined,
        email: practice?.email || undefined,
      },
      buyer: client
        ? {
            name: client.name,
            arabicName: client.arabicName || undefined,
            vatNumber: client.vatNumber || undefined,
            crNumber: client.crNumber || undefined,
            buyerType: client.vatNumber ? "business" : "individual",
            address: {
              formattedAddress: client.address || undefined,
            },
            phone: client.phone || undefined,
            email: client.email || undefined,
          }
        : undefined,
      lines: snapshotLines,
      isTaxInclusive: invoice.isTaxInclusive,
    });
  }
  return null;
}
