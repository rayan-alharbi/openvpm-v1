import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL || "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims");

async function main() {
  console.log("=== PHASE 2 FINANCIAL & HERD RECONCILIATION ===");
  
  // 1. Check herds columns & data
  const [herdSample] = await sql`SELECT * FROM herds LIMIT 1`;
  console.log("Herd columns:", Object.keys(herdSample));
  const herds = await sql`SELECT * FROM herds WHERE practice_id = '00000000-0000-0000-0000-000000000001'`;
  console.log("\n1. Herd Status:");
  for (const h of herds) {
    console.log(`Herd ${h.id} (${h.name}): count=${h.count || h.headCount || h.size || h.current_count || h.total_count || 'N/A'}, species=${h.species}`);
    console.log("Full herd:", h);
  }

  // 2. Invoices & 15% VAT
  const [invSample] = await sql`SELECT * FROM invoices LIMIT 1`;
  console.log("\nInvoice columns:", Object.keys(invSample));
  const invs = await sql`
    SELECT id, invoice_number, subtotal_cents, tax_cents, total_cents, status
    FROM invoices
    WHERE practice_id = '00000000-0000-0000-0000-000000000001'
    ORDER BY created_at DESC
    LIMIT 5
  `.catch(async () => {
    return sql`SELECT * FROM invoices WHERE practice_id = '00000000-0000-0000-0000-000000000001' ORDER BY created_at DESC LIMIT 5`;
  });
  console.log("\nInvoices count:", invs.length);
  for (const inv of invs) {
    console.log(inv);
  }

  // 3. POS Shifts
  const shifts = await sql`
    SELECT id, register_id, cashier_id, status, opening_float_halalas, expected_cash_halalas, actual_cash_halalas, cash_difference_halalas, total_sales_halalas, difference_reason
    FROM pos_shifts
    WHERE practice_id = '00000000-0000-0000-0000-000000000001'
    ORDER BY created_at DESC
    LIMIT 3
  `;
  console.log("\n3. POS Shifts Ledger:");
  for (const s of shifts) {
    console.log(`Shift ${s.id}: Status=${s.status}, Float=${s.opening_float_halalas}h, Sales=${s.total_sales_halalas}h, Expected=${s.expected_cash_halalas}h, Actual=${s.actual_cash_halalas}h, Diff=${s.cash_difference_halalas}h, Reason=${s.difference_reason}`);
  }

  await sql.end();
}

main().catch(console.error);
