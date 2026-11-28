import "./env";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import * as schema from "./schema/index";
import { practices } from "./schema/practices";
import { users } from "./schema/users";
import { clients } from "./schema/clients";
import { invoices, invoiceItems, practicePaymentAccounts } from "./schema/billing";
import {
  saudiCreditNotes,
  saudiCreditNoteLines,
  saudiPaymentLedger,
} from "./schema/saudi-billing";

function appRoleUrl(ownerUrl: string): string {
  const url = new URL(ownerUrl);
  url.username = "openpims_app";
  url.password = process.env.OPENPIMS_APP_DB_PASSWORD?.trim() || "openpims_app";
  return url.toString();
}

const connectionUrl =
  process.env.DATABASE_URL?.trim() ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";
const appUrl = appRoleUrl(connectionUrl);

const sql = postgres(connectionUrl, { max: 5 });
const appSql = postgres(appUrl, { max: 2 });
const db = drizzle(sql, { schema });

async function asApp<T>(fn: (tx: typeof appSql) => Promise<T>): Promise<T> {
  return (appSql as any).begin(async (tx: any) => fn(tx)) as Promise<T>;
}

async function expectConstraintViolation(
  name: string,
  operation: () => Promise<unknown>,
  expectedErrorSubstring?: string,
): Promise<void> {
  try {
    await operation();
  } catch (err: any) {
    const rawError = [
      err?.message,
      err?.cause?.message,
      err?.cause?.constraint_name,
      err?.cause?.detail,
      err?.detail,
      err?.constraint,
    ]
      .filter(Boolean)
      .join(" ");

    if (
      expectedErrorSubstring &&
      !rawError.toLowerCase().includes(expectedErrorSubstring.toLowerCase())
    ) {
      throw new Error(
        `Expected ${name} to fail with substring "${expectedErrorSubstring}", but got: ${rawError}`,
      );
    }
    console.log(`  ✓ Successfully caught expected constraint violation: ${name}`);
    return;
  }
  throw new Error(`Expected constraint violation for ${name}, but operation succeeded`);
}

async function runTests() {
  console.log("=== Running Saudi Billing, Payments & Credit Notes Schema Verification Suite ===");
  console.log(`Owner Target: ${connectionUrl.replace(/:[^:@]+@/, ":***@")}`);
  console.log(`App Role Target: ${appUrl.replace(/:[^:@]+@/, ":***@")}`);

  // Test Fixture IDs
  const practiceA = randomUUID();
  const practiceB = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const clientA = randomUUID();
  const clientB = randomUUID();

  const invoiceA1 = randomUUID();
  const invoiceA2 = randomUUID();
  const invoiceB1 = randomUUID();

  const itemA1 = randomUUID();
  const itemA2 = randomUUID();

  const creditNoteA1 = randomUUID();
  const creditNoteLineA1 = randomUUID();

  const paymentA1 = randomUUID();
  const paymentA2 = randomUUID();

  try {
    // 1. Setup Tenant Test Fixtures
    console.log("\n[1/8] Setting up tenant test fixtures...");
    await db.insert(practices).values([
      { id: practiceA, name: "Saudi Veterinary Clinic Riyadh A", timezone: "Asia/Riyadh", currency: "SAR" },
      { id: practiceB, name: "Saudi Veterinary Clinic Jeddah B", timezone: "Asia/Riyadh", currency: "SAR" },
    ]);

    await db.insert(users).values([
      {
        id: userA,
        email: `vet-${practiceA}@example.test`,
        passwordHash: "x",
        name: "Dr. Tariq Al-Ghamdi",
        practiceId: practiceA,
        role: "veterinarian",
      },
      {
        id: userB,
        email: `vet-${practiceB}@example.test`,
        passwordHash: "x",
        name: "Dr. Sultan Al-Harbi",
        practiceId: practiceB,
        role: "veterinarian",
      },
    ]);

    await db.insert(clients).values([
      {
        id: clientA,
        practiceId: practiceA,
        firstName: "Fahad",
        lastName: "Al-Otaibi",
        phone: "+966501111111",
      },
      {
        id: clientB,
        practiceId: practiceB,
        firstName: "Bandar",
        lastName: "Al-Dosari",
        phone: "+966502222222",
      },
    ]);

    console.log("  ✓ Fixtures initialized.");

    // 2. Differentiate Customer Clinic Billing from Platform Subscription
    console.log("\n[2/8] Verifying Customer Clinic Billing vs Platform Subscription Billing separation...");
    // Platform subscription row in practice_payment_accounts (Stripe SaaS subscription)
    await db.insert(practicePaymentAccounts).values({
      practiceId: practiceA,
      provider: "stripe_connect",
      stripeAccountId: `acct_saudi_test_${practiceA.slice(0, 8)}`,
      onboardingStatus: "active",
      chargesEnabled: true,
      payoutsEnabled: true,
    });
    console.log("  ✓ Platform subscription account verified in practice_payment_accounts.");

    // Customer clinic invoice has billing_type = 'clinic_customer'
    await db.insert(invoices).values({
      id: invoiceA1,
      practiceId: practiceA,
      clientId: clientA,
      status: "draft",
      billingType: "clinic_customer",
      currency: "SAR",
      exchangeRate: "1.000000",
      isTaxInclusive: false,
      taxCategory: "standard_15",
      subtotal: "100.00",
      tax: "15.00",
      total: "115.00",
      paidAmount: "0.00",
      issueDate: new Date(),
      invoiceNumber: "INV-2026-00001",
    });
    console.log("  ✓ Customer clinic invoice created with billing_type = 'clinic_customer' and SAR currency.");

    // 3. Invoice Items & Draft Mutation
    console.log("\n[3/8] Verifying draft invoice line item mutations and Saudi fields...");
    await db.insert(invoiceItems).values([
      {
        id: itemA1,
        invoiceId: invoiceA1,
        description: "Camel Vaccination - 15% VAT Standard",
        quantity: 2,
        unitPrice: "50.00",
        total: "100.00",
        taxable: true,
        taxCategory: "standard_15",
        taxRate: "0.1500",
        taxAmount: "15.00",
        discount: "0.00",
        isTaxInclusive: false,
        itemType: "service",
      },
    ]);
    console.log("  ✓ Inserted line item with Saudi tax category standard_15.");

    // While invoice is draft, updating line items succeeds
    await db
      .update(invoiceItems)
      .set({ description: "Camel Vaccination & Examination - 15% VAT" })
      .where(eq(invoiceItems.id, itemA1));
    console.log("  ✓ Draft invoice line item successfully edited while in draft status.");

    // Verify invoice number uniqueness per practice
    await expectConstraintViolation(
      "duplicate invoice_number within same practice",
      async () => {
        await db.insert(invoices).values({
          id: invoiceA2,
          practiceId: practiceA,
          clientId: clientA,
          status: "draft",
          invoiceNumber: "INV-2026-00001", // Duplicate for Practice A
        });
      },
      "invoices_invoice_number_uq",
    );

    // Same invoice number in Practice B succeeds (tenant isolation)
    await db.insert(invoices).values({
      id: invoiceB1,
      practiceId: practiceB,
      clientId: clientB,
      status: "draft",
      invoiceNumber: "INV-2026-00001", // Permitted in Practice B
    });
    console.log("  ✓ Same invoice number in different practice succeeded (tenant-scoped).");

    // 4. Immutability of Issued Invoices (trigger & status enforcement)
    console.log("\n[4/8] Verifying immutability of issued invoices and line snapshots...");
    // Transition invoiceA1 from 'draft' to 'issued' and lock it
    const lockedTime = new Date();
    await db
      .update(invoices)
      .set({
        status: "issued",
        lockedAt: lockedTime,
      })
      .where(eq(invoices.id, invoiceA1));
    console.log("  ✓ Invoice transitioned to 'issued' and locked.");

    // Attempting to UPDATE line item on issued invoice must fail
    await expectConstraintViolation(
      "updating line item on issued invoice",
      async () => {
        await db
          .update(invoiceItems)
          .set({ unitPrice: "75.00" })
          .where(eq(invoiceItems.id, itemA1));
      },
      "Cannot add, modify, or delete line items of an issued or locked invoice",
    );

    // Attempting to DELETE line item on issued invoice must fail
    await expectConstraintViolation(
      "deleting line item on issued invoice",
      async () => {
        await db.delete(invoiceItems).where(eq(invoiceItems.id, itemA1));
      },
      "Cannot add, modify, or delete line items of an issued or locked invoice",
    );

    // Attempting to INSERT new line item on issued invoice must fail
    await expectConstraintViolation(
      "inserting new line item on issued invoice",
      async () => {
        await db.insert(invoiceItems).values({
          id: itemA2,
          invoiceId: invoiceA1,
          description: "Unauthorized Post-Issue Line Item",
          quantity: 1,
          unitPrice: "20.00",
          total: "20.00",
          itemType: "product",
        });
      },
      "Cannot add, modify, or delete line items of an issued or locked invoice",
    );

    // Attempting to modify financial totals or currency on issued invoice must fail
    await expectConstraintViolation(
      "tampering with subtotal/tax on issued invoice",
      async () => {
        await db
          .update(invoices)
          .set({ total: "200.00" })
          .where(eq(invoices.id, invoiceA1));
      },
      "Cannot modify financial snapshot or identity of an issued invoice",
    );

    // Updating payment tracking (paidAmount, status) on issued invoice succeeds
    await db
      .update(invoices)
      .set({
        paidAmount: "50.00",
        status: "partially_paid",
      })
      .where(eq(invoices.id, invoiceA1));
    console.log("  ✓ Updating paid_amount and transitioning status to 'partially_paid' succeeded.");

    await db
      .update(invoices)
      .set({
        paidAmount: "115.00",
        status: "paid",
      })
      .where(eq(invoices.id, invoiceA1));
    console.log("  ✓ Transitioning status to 'paid' succeeded.");

    // 5. Credit & Debit Notes (`saudi_credit_notes`, `saudi_credit_note_lines`)
    console.log("\n[5/8] Verifying Saudi credit notes and independent tax reversal...");
    await db.insert(saudiCreditNotes).values({
      id: creditNoteA1,
      practiceId: practiceA,
      clientId: clientA,
      originalInvoiceId: invoiceA1,
      creditNoteNumber: "CN-2026-00001",
      reasonCode: "return",
      reasonText: "Client returned unopened medical vials",
      status: "issued",
      subtotal: "50.00",
      tax: "7.50",
      total: "57.50",
      subtotalHalalas: 5000,
      taxHalalas: 750,
      totalHalalas: 5750,
      currency: "SAR",
      taxCategory: "standard_15",
      isTaxInclusive: false,
      createdBy: userA,
      lockedAt: new Date(),
    });

    await db.insert(saudiCreditNoteLines).values({
      id: creditNoteLineA1,
      practiceId: practiceA,
      creditNoteId: creditNoteA1,
      originalInvoiceItemId: itemA1,
      description: "Return: Camel Vaccination - 1 unit returned",
      quantity: 1,
      unitPrice: "50.00",
      discount: "0.00",
      subtotal: "50.00",
      taxRate: "0.1500",
      tax: "7.50",
      total: "57.50",
      subtotalHalalas: 5000,
      taxHalalas: 750,
      totalHalalas: 5750,
      taxCategory: "standard_15",
      isTaxInclusive: false,
    });
    console.log("  ✓ Credit note and line item inserted with 750 halalas VAT reversal.");

    // Cross-tenant verification: Credit note in Practice B cannot reference invoice from Practice A
    const crossTenantCnId = randomUUID();
    await expectConstraintViolation(
      "cross-tenant credit note invoice reference",
      async () => {
        await db.insert(saudiCreditNotes).values({
          id: crossTenantCnId,
          practiceId: practiceB,
          clientId: clientB,
          originalInvoiceId: invoiceA1, // Practice A invoice
          creditNoteNumber: "CN-2026-00002",
          reasonCode: "cancellation",
          subtotal: "10.00",
          tax: "1.50",
          total: "11.50",
        });
      },
      "saudi_credit_notes_invoice_tenant_fk",
    );

    // Cross-tenant verification: Credit note client must belong to same practice
    const crossTenantClientCnId = randomUUID();
    await expectConstraintViolation(
      "cross-tenant credit note client reference",
      async () => {
        await db.insert(saudiCreditNotes).values({
          id: crossTenantClientCnId,
          practiceId: practiceA,
          clientId: clientB, // Practice B client
          originalInvoiceId: invoiceA1,
          creditNoteNumber: "CN-2026-00003",
          reasonCode: "error_correction",
          subtotal: "10.00",
          tax: "1.50",
          total: "11.50",
        });
      },
      "saudi_credit_notes_client_tenant_fk",
    );

    // Issued credit note line items cannot be modified or deleted
    await expectConstraintViolation(
      "modifying line items of issued credit note",
      async () => {
        await db
          .update(saudiCreditNoteLines)
          .set({ unitPrice: "60.00" })
          .where(eq(saudiCreditNoteLines.id, creditNoteLineA1));
      },
      "Cannot modify or delete line items of an issued credit note",
    );

    // 6. Immutable Payment Ledger (`saudi_payment_ledger`)
    console.log("\n[6/8] Verifying immutable payment ledger in halalas...");
    const paymentIdempotencyKey1 = `PAY-IDEMP-${randomUUID()}`;
    await db.insert(saudiPaymentLedger).values({
      id: paymentA1,
      practiceId: practiceA,
      invoiceId: invoiceA1,
      idempotencyKey: paymentIdempotencyKey1,
      amountHalalas: 11500, // 115.00 SAR in halalas
      amount: "115.00",
      currency: "SAR",
      method: "debit_card", // Mada card
      status: "succeeded",
      transactionRef: "POS-MADA-AUTH-98765",
      receivedBy: userA,
      receivedAt: new Date(),
      notes: "Mada card POS terminal payment",
    });
    console.log("  ✓ Recorded POS payment of 11500 halalas (115.00 SAR) on payment ledger.");

    // Reject duplicate idempotency key
    await expectConstraintViolation(
      "duplicate payment idempotency key",
      async () => {
        await db.insert(saudiPaymentLedger).values({
          id: randomUUID(),
          practiceId: practiceA,
          invoiceId: invoiceA1,
          idempotencyKey: paymentIdempotencyKey1, // Duplicate key!
          amountHalalas: 11500,
          amount: "115.00",
          method: "cash",
          status: "succeeded",
        });
      },
      "saudi_payment_ledger_idempotency_key_uq",
    );

    // Cross-tenant verification: Practice B cannot record payment on Practice A invoice
    await expectConstraintViolation(
      "cross-tenant payment ledger recording",
      async () => {
        await db.insert(saudiPaymentLedger).values({
          id: randomUUID(),
          practiceId: practiceB,
          invoiceId: invoiceA1, // Practice A invoice
          idempotencyKey: `PAY-CROSS-${randomUUID()}`,
          amountHalalas: 5000,
          amount: "50.00",
          method: "cash",
          status: "succeeded",
        });
      },
      "saudi_payment_ledger_invoice_tenant_fk",
    );

    // Immutability: Deleting payment ledger entries is blocked
    await expectConstraintViolation(
      "deleting payment ledger entry",
      async () => {
        await db.delete(saudiPaymentLedger).where(eq(saudiPaymentLedger.id, paymentA1));
      },
      "Payment ledger entries are immutable and cannot be deleted",
    );

    // Immutability: Mutating financial fields is blocked
    await expectConstraintViolation(
      "mutating payment ledger financial amount",
      async () => {
        await db
          .update(saudiPaymentLedger)
          .set({ amountHalalas: 5000 })
          .where(eq(saudiPaymentLedger.id, paymentA1));
      },
      "Payment ledger financial amounts, references, and keys are immutable",
    );

    // Decoupled payment refund: Record independent refund entry
    const refundIdempotencyKey = `REFUND-IDEMP-${randomUUID()}`;
    await db.insert(saudiPaymentLedger).values({
      id: paymentA2,
      practiceId: practiceA,
      invoiceId: invoiceA1,
      creditNoteId: creditNoteA1, // Decoupled reference
      idempotencyKey: refundIdempotencyKey,
      amountHalalas: -5750, // -57.50 SAR partial refund
      amount: "-57.50",
      currency: "SAR",
      method: "debit_card",
      status: "refunded",
      transactionRef: "POS-MADA-REF-54321",
      receivedBy: userA,
      receivedAt: new Date(),
      isRefund: true,
      refundReason: "Refund for returned medication vials",
      refundedPaymentId: paymentA1,
    });
    console.log("  ✓ Decoupled refund entry recorded independently on payment ledger.");

    // 7. RLS Tenant Isolation Verification (using openpims_app least-privilege role)
    console.log("\n[7/8] Verifying Row-Level Security tenant isolation (openpims_app role)...");

    // Practice A reads its own credit notes
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceA}, true)`;
      const practiceARows = await tx`select id, credit_note_number from saudi_credit_notes`;
      if (practiceARows.length === 0) {
        throw new Error("RLS failed: Practice A should see its own credit notes");
      }
      console.log(`  ✓ Practice A successfully reads its own ${practiceARows.length} credit note(s).`);
    });

    // Practice B cannot see Practice A's credit notes
    await asApp(async (tx) => {
      await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
      const practiceBRows = await tx`select id, credit_note_number from saudi_credit_notes`;
      if (practiceBRows.length !== 0) {
        throw new Error(`RLS failed: Practice B should NOT see Practice A's credit notes (found ${practiceBRows.length})`);
      }
      console.log("  ✓ RLS correctly blocked Practice B from viewing Practice A's credit notes.");

      // Verify payment ledger RLS
      const practiceBPayments = await tx`select id from saudi_payment_ledger`;
      if (practiceBPayments.length !== 0) {
        throw new Error(`RLS failed: Practice B should NOT see Practice A's payments (found ${practiceBPayments.length})`);
      }
      console.log("  ✓ RLS correctly blocked Practice B from viewing Practice A's payment ledger.");
    });

    // Practice B cannot insert credit note spoofing practice A
    await expectConstraintViolation(
      "RLS WITH CHECK blocking Practice B inserting row with practice A",
      async () => {
        await asApp(async (tx) => {
          await tx`select set_config('app.current_practice_id', ${practiceB}, true)`;
          await tx`insert into saudi_credit_notes (
            id, practice_id, client_id, original_invoice_id, credit_note_number, reason_code, subtotal, tax, total
          ) values (
            ${randomUUID()}, ${practiceA}, ${clientA}, ${invoiceA1}, 'CN-SPOOF-001', 'discount', 10, 1.5, 11.5
          )`;
        });
      },
      "violates row-level security policy",
    );

    // 8. Drizzle Relational Queries Verification
    console.log("\n[8/8] Verifying Drizzle ORM relational queries...");
    const loadedCreditNote = await db.query.saudiCreditNotes.findFirst({
      where: eq(saudiCreditNotes.id, creditNoteA1),
      with: {
        originalInvoice: true,
        lines: true,
        client: true,
        practice: true,
      },
    });

    if (!loadedCreditNote) {
      throw new Error("Failed to load credit note via Drizzle relations");
    }
    if (loadedCreditNote.lines.length !== 1) {
      throw new Error(`Expected 1 credit note line, found ${loadedCreditNote.lines.length}`);
    }
    if (loadedCreditNote.originalInvoice.id !== invoiceA1) {
      throw new Error("Credit note relational originalInvoice did not match");
    }
    console.log("  ✓ Credit note loaded with originalInvoice, lines, client, and practice relations.");

    const loadedLedger = await db.query.saudiPaymentLedger.findFirst({
      where: eq(saudiPaymentLedger.id, paymentA1),
      with: {
        invoice: true,
        practice: true,
        receivedByUser: true,
      },
    });
    if (!loadedLedger || loadedLedger.amountHalalas !== 11500) {
      throw new Error("Failed to load payment ledger entry via Drizzle relations");
    }
    console.log("  ✓ Payment ledger loaded with invoice, practice, and user relations.");

    console.log("\n==========================================================================");
    console.log("✅ ALL SAUDI BILLING, PAYMENTS & CREDIT NOTES SCHEMA CHECKS PASSED PERFECTLY!");
    console.log("==========================================================================");
  } finally {
    console.log("\nCleaning up test fixture data...");
    try {
      await sql`select set_config('app.ledger_maintenance', 'on', false)`;
      await sql`select set_config('app.rls_bypass', 'on', false)`;
      await sql`delete from saudi_payment_ledger where practice_id in (${practiceA}, ${practiceB})`;
      await sql`delete from saudi_credit_note_lines where practice_id in (${practiceA}, ${practiceB})`;
      await sql`delete from saudi_credit_notes where practice_id in (${practiceA}, ${practiceB})`;
      await sql`delete from invoice_items where invoice_id in (${invoiceA1}, ${invoiceA2}, ${invoiceB1})`;
      await sql`delete from invoices where practice_id in (${practiceA}, ${practiceB})`;
      await sql`delete from practice_payment_accounts where practice_id in (${practiceA}, ${practiceB})`;
      await sql`delete from clients where practice_id in (${practiceA}, ${practiceB})`;
      await sql`delete from users where practice_id in (${practiceA}, ${practiceB})`;
      await sql`delete from practices where id in (${practiceA}, ${practiceB})`;
    } catch (err: any) {
      console.warn("Cleanup warning:", err.message);
    }
    console.log("Cleanup completed.");
    await appSql.end();
    await sql.end();
  }
}

runTests().catch((err) => {
  console.error("❌ Saudi billing schema verification failed:", err);
  process.exit(1);
});
