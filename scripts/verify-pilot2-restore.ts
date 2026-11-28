import postgres from "postgres";

const sql = postgres("postgresql://openpims_admin:openpims_admin@127.0.0.1:5434/openpims");

async function main() {
  console.log("=== VERIFYING PILOT 2 RESTORED DATABASE (PORT 5434) ===");

  const practices = await sql`SELECT id, name FROM practices`;
  console.log("Practices:", practices);

  const clients = await sql`SELECT id, first_name, last_name, phone FROM clients`;
  console.log("Clients:", clients);

  const holdings = await sql`SELECT id, name, holding_number FROM holdings`;
  console.log("Holdings:", holdings);

  const herds = await sql`SELECT id, name, species, current_count FROM herds`;
  console.log("Herds:", herds);

  const visits = await sql`SELECT id, head_count_covered, stage_status, notes FROM field_visits`;
  console.log("Field Visits:", visits);

  const invoices = await sql`SELECT id, invoice_number, subtotal, tax, total, paid_amount, status FROM invoices`;
  console.log("Invoices:", invoices);

  const payments = await sql`SELECT id, amount, method FROM payments`;
  console.log("Payments:", payments);

  const shifts = await sql`SELECT id, status, opening_float_halalas, expected_cash_halalas, actual_cash_halalas FROM pos_shifts`;
  console.log("POS Shifts:", shifts);

  const files = await sql`SELECT id, file_key, checksum_sha256 FROM files`;
  console.log("Files:", files);

  await sql.end();
}

main().catch(console.error);
