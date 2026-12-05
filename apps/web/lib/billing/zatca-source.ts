/**
 * The source of a ZATCA document: what the clinic actually stored for the sale
 * or credit note. Documents are built only from this, never from data sent by
 * the caller, so the signed XML always describes the real invoice.
 */

import { and, asc, eq, isNull } from "drizzle-orm";
import {
  clients,
  invoiceItems,
  invoices,
  practices,
  saudiCreditNoteLines,
  saudiCreditNotes,
  zatcaInvoices,
} from "@openpims/db";
import { buildSaudiInvoiceSnapshot } from "./saudi-invoice-helpers";
import { isValidSaudiVatNumber } from "./zatca-qr";
import type {
  ZatcaAddress,
  ZatcaBillingReference,
  ZatcaCustomerParty,
  ZatcaUblLineItem,
} from "./zatca-ubl";
import type { SaudiInvoiceSnapshot } from "./saudi-invoice-snapshot";

export interface ZatcaSourceDocument {
  /** Status of the invoice the document belongs to (the original, for a note). */
  invoiceStatus: string;
  invoiceNumber: string | null;
  issueDate: Date;
  /** Simplified (B2C, reported) rather than standard (B2B, cleared). */
  simplified: boolean;
  seller: {
    name: string | null;
    crn: string | null;
    address: Partial<ZatcaAddress> | null;
  };
  buyer?: ZatcaCustomerParty;
  lines: ZatcaUblLineItem[];
  billingReference?: ZatcaBillingReference;
  /** The amounts the stored record carries, in halalas. */
  expected: {
    totalHalalas: number;
    taxHalalas: number;
    /**
     * Halalas the document may differ by. Tax-inclusive prices are split into
     * net and VAT per line by the billing engine, while the document computes
     * VAT from the net amount, so each such line can round one halala apart.
     */
    roundingAllowanceHalalas: number;
    /** A credit note may not exceed this (the original invoice's total). */
    ceilingHalalas?: number;
  };
}

const sarToHalalas = (value: unknown) => Math.round(Number(value ?? 0) * 100);

/**
 * The clinic's national address, from practice settings. ZATCA requires a
 * structured address (street, building number, city, postal code), which the
 * free-text practice address does not provide.
 */
function sellerAddressFromSettings(settings: any): Partial<ZatcaAddress> | null {
  const a = settings?.nationalAddress;
  if (!a || typeof a !== "object") return null;
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.trim() : undefined;
  return {
    streetName: text(a.streetName),
    buildingNumber: text(a.buildingNumber),
    citySubdivisionName: text(a.district),
    cityName: text(a.city),
    postalZone: text(a.postalCode),
    countryCode: text(a.countryCode) ?? "SA",
  };
}

function sellerFromPractice(practice: any): ZatcaSourceDocument["seller"] {
  const settings = practice?.settings ?? {};
  const name =
    (typeof settings.legalName === "string" && settings.legalName.trim()) ||
    practice?.name ||
    null;
  const crn =
    typeof settings.crNumber === "string" && settings.crNumber.trim()
      ? settings.crNumber.trim()
      : null;
  return { name, crn, address: sellerAddressFromSettings(settings) };
}

function buyerFromClient(client: any): ZatcaCustomerParty | undefined {
  if (!client) return undefined;
  const name =
    client.name ||
    [client.firstName, client.lastName].filter(Boolean).join(" ").trim() ||
    undefined;
  const vatNumber = isValidSaudiVatNumber(client.vatNumber) ? client.vatNumber : undefined;
  if (!name && !vatNumber) return undefined;
  return { name, vatNumber } as ZatcaCustomerParty;
}

/** A buyer with a valid VAT number gets a standard (B2B) invoice. */
export function clientHasVatNumber(client: any): boolean {
  return Boolean(client && isValidSaudiVatNumber(client.vatNumber));
}

/**
 * One document line per stored line, carrying the stored net amount. The
 * engine's own unit price is kept when it reproduces that amount exactly;
 * otherwise (tax-inclusive prices, fractional quantities) the line is written
 * as one unit of its net amount so the document never drifts from the record.
 */
function lineFromAmounts(params: {
  index: number;
  name: string;
  quantity: number;
  netHalalas: number;
  unitPriceHalalas?: number;
  discountHalalas?: number;
  isTaxInclusive: boolean;
  taxCategory: string;
  exemptionReasonCode?: string;
  exemptionReasonText?: string;
}): ZatcaUblLineItem {
  const qty = params.quantity > 0 ? params.quantity : 1;
  let quantity = qty;
  let unitPriceHalalas: number;
  let discountHalalas = 0;
  const discount = params.discountHalalas ?? 0;
  if (
    !params.isTaxInclusive &&
    params.unitPriceHalalas !== undefined &&
    Math.round(params.unitPriceHalalas * qty) - discount === params.netHalalas
  ) {
    unitPriceHalalas = params.unitPriceHalalas;
    discountHalalas = discount;
  } else if (Number.isInteger(qty) && params.netHalalas % qty === 0) {
    unitPriceHalalas = params.netHalalas / qty;
  } else {
    quantity = 1;
    unitPriceHalalas = params.netHalalas;
  }
  return {
    id: params.index + 1,
    name: params.name.trim() || "Item",
    quantity,
    unitPrice: unitPriceHalalas / 100,
    unitPriceHalalas,
    ...(discountHalalas > 0 ? { discount: discountHalalas / 100, discountHalalas } : {}),
    taxCategory: params.taxCategory as ZatcaUblLineItem["taxCategory"],
    exemptionReasonCode: params.exemptionReasonCode,
    exemptionReasonText: params.exemptionReasonText,
  };
}

function linesFromSnapshot(snapshot: SaudiInvoiceSnapshot): ZatcaUblLineItem[] {
  return snapshot.lines.map((line, index) =>
    lineFromAmounts({
      index,
      name: line.description || line.arabicDescription || "Item",
      quantity: line.quantity,
      netHalalas: line.taxableBaseHalalas,
      unitPriceHalalas: line.unitPriceHalalas,
      discountHalalas: line.totalDiscountHalalas,
      isTaxInclusive: line.isTaxInclusive,
      taxCategory: line.taxCategory,
      exemptionReasonCode: line.exemptionReasonCode,
      exemptionReasonText: line.exemptionReasonText,
    })
  );
}

function inclusiveVatLines(
  lines: ReadonlyArray<{ isTaxInclusive?: boolean | null; taxCategory?: string | null }>
) {
  return lines.filter(
    (l) => l.isTaxInclusive && (l.taxCategory ?? "standard_15") === "standard_15"
  ).length;
}

const rowsOf = (value: unknown): any[] => (Array.isArray(value) ? value : []);

async function loadInvoiceParties(tx: any, practiceId: string, invoiceId: string) {
  const [invoice] = rowsOf(
    await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.practiceId, practiceId)))
      .limit(1)
  );
  if (!invoice) return null;
  const [practice] = rowsOf(
    await tx.select().from(practices).where(eq(practices.id, practiceId)).limit(1)
  );
  let client: any = null;
  if (invoice.clientId) {
    [client] = rowsOf(
      await tx
        .select()
        .from(clients)
        .where(and(eq(clients.id, invoice.clientId), eq(clients.practiceId, practiceId)))
        .limit(1)
    );
  }
  return { invoice, practice: practice ?? null, client: client ?? null };
}

/**
 * The stored invoice as a ZATCA source. `simplified` forces a simplified
 * document (a POS sale hands the customer a simplified receipt); otherwise a
 * buyer with a VAT number makes it standard.
 */
export async function loadInvoiceZatcaSource(
  tx: any,
  params: { practiceId: string; invoiceId: string; simplified?: boolean }
): Promise<ZatcaSourceDocument | null> {
  const parties = await loadInvoiceParties(tx, params.practiceId, params.invoiceId);
  if (!parties) return null;
  const { invoice, practice, client } = parties;
  const rows = rowsOf(
    await tx
      .select()
      .from(invoiceItems)
      .where(and(eq(invoiceItems.invoiceId, invoice.id), isNull(invoiceItems.deletedAt)))
      .orderBy(asc(invoiceItems.createdAt))
  );
  const snapshot =
    rows.length > 0 ? buildSaudiInvoiceSnapshot({ invoice, practice, client, lines: rows }) : null;
  return {
    invoiceStatus: invoice.status,
    invoiceNumber: invoice.invoiceNumber ?? null,
    issueDate: new Date(invoice.issueDate ?? invoice.createdAt ?? Date.now()),
    simplified: params.simplified ?? !clientHasVatNumber(client),
    seller: sellerFromPractice(practice),
    buyer: buyerFromClient(client),
    lines: snapshot ? linesFromSnapshot(snapshot) : [],
    expected: {
      totalHalalas: sarToHalalas(invoice.total),
      taxHalalas: sarToHalalas(invoice.tax),
      roundingAllowanceHalalas: snapshot ? inclusiveVatLines(snapshot.lines) : 0,
    },
  };
}

/**
 * A stored credit note as a ZATCA source, referencing its original invoice.
 * It follows the original's document type: a simplified invoice is corrected
 * by a simplified credit note.
 */
export async function loadCreditNoteZatcaSource(
  tx: any,
  params: { practiceId: string; invoiceId: string; creditNoteId: string }
): Promise<ZatcaSourceDocument | null> {
  const [note] = rowsOf(
    await tx
      .select()
      .from(saudiCreditNotes)
      .where(
        and(
          eq(saudiCreditNotes.id, params.creditNoteId),
          eq(saudiCreditNotes.practiceId, params.practiceId)
        )
      )
      .limit(1)
  );
  if (!note || note.originalInvoiceId !== params.invoiceId) return null;
  const parties = await loadInvoiceParties(tx, params.practiceId, params.invoiceId);
  if (!parties) return null;
  const { invoice, practice, client } = parties;

  const rows = rowsOf(
    await tx
      .select()
      .from(saudiCreditNoteLines)
      .where(
        and(
          eq(saudiCreditNoteLines.creditNoteId, note.id),
          eq(saudiCreditNoteLines.practiceId, params.practiceId)
        )
      )
      .orderBy(asc(saudiCreditNoteLines.createdAt))
  );

  // The original's own ZATCA document, if it has one, decides the type and
  // supplies the UUID the note refers to.
  const original = rowsOf(
    await tx
      .select({
        uuid: zatcaInvoices.uuid,
        documentType: zatcaInvoices.documentType,
        zatcaStatus: zatcaInvoices.zatcaStatus,
      })
      .from(zatcaInvoices)
      .where(
        and(
          eq(zatcaInvoices.invoiceId, invoice.id),
          eq(zatcaInvoices.practiceId, params.practiceId)
        )
      )
  ).find(
    (d: any) =>
      (d.documentType === "standard" || d.documentType === "simplified") &&
      d.zatcaStatus !== "rejected"
  );

  // The credit note's header is what the clinic's balance used. Its lines are
  // used when they add up to it; otherwise the note is one line of its net.
  const linesMatchHeader =
    rows.length > 0 &&
    Math.abs(rows.reduce((sum, l) => sum + Number(l.subtotalHalalas), 0) - Number(note.subtotalHalalas)) <=
      rows.length &&
    Math.abs(rows.reduce((sum, l) => sum + Number(l.totalHalalas), 0) - Number(note.totalHalalas)) <=
      rows.length;
  const noteLines = linesMatchHeader
    ? rows.map((line) => ({
        name: line.description || "Credit",
        quantity: Number(line.quantity) || 1,
        netHalalas: Number(line.subtotalHalalas),
        taxCategory: line.taxCategory || "standard_15",
      }))
    : [
        {
          name: `Credit: ${note.reasonCode}${note.reasonText ? ` - ${note.reasonText}` : ""}`.slice(0, 500),
          quantity: 1,
          netHalalas: Number(note.subtotalHalalas),
          taxCategory: note.taxCategory || "standard_15",
        },
      ];

  const originalIssue = new Date(invoice.issueDate ?? invoice.createdAt ?? Date.now());
  return {
    invoiceStatus: invoice.status,
    invoiceNumber: note.creditNoteNumber ?? null,
    issueDate: new Date(note.issueDate ?? note.createdAt ?? Date.now()),
    simplified: original ? original.documentType === "simplified" : !clientHasVatNumber(client),
    seller: sellerFromPractice(practice),
    buyer: buyerFromClient(client),
    lines: noteLines.map((line, index) =>
      // Net amounts are stored; never rebuild them from a unit price.
      lineFromAmounts({ ...line, index, isTaxInclusive: true })
    ),
    billingReference: invoice.invoiceNumber
      ? {
          originalInvoiceNumber: invoice.invoiceNumber,
          originalInvoiceUuid: original?.uuid,
          originalInvoiceDate: originalIssue.toISOString().slice(0, 10),
          reason: String(note.reasonText || note.reasonCode || "").slice(0, 1000),
        }
      : undefined,
    expected: {
      totalHalalas: Number(note.totalHalalas),
      taxHalalas: Number(note.taxHalalas),
      roundingAllowanceHalalas: noteLines.length,
      ceilingHalalas: sarToHalalas(invoice.total),
    },
  };
}
