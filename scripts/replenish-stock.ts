import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL || "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims");

async function main() {
  await sql`
    UPDATE inventory_batches
    SET stock_quantity = 100.000, initial_quantity = 100.000, status = 'active'
    WHERE id = 'c0000000-0000-0000-0000-000000000001';
  `;
  await sql`
    UPDATE products
    SET stock_quantity = 100.000
    WHERE id = 'b0000000-0000-0000-0000-000000000001';
  `;
  console.log("Replenished batch c0000000-0000-0000-0000-000000000001 and product b0000000-0000-0000-0000-000000000001 to 100.000 active units.");
  await sql.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
