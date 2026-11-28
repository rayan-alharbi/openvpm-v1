import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL || "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims");

async function main() {
  const prods = await sql`SELECT id, name, sku, stock_quantity FROM products`;
  console.log("Products in DB:", prods.length);
  for (const p of prods) {
    console.log(`Product: ${p.id} | ${p.name} | SKU: ${p.sku} | stock: ${p.stock_quantity}`);
  }

  const batches = await sql`SELECT id, product_id, batch_number, stock_quantity, status, expiration_date FROM inventory_batches`;
  console.log("\nBatches in DB:", batches.length);
  for (const b of batches) {
    console.log(`Batch: ${b.id} | Prod: ${b.product_id} | Num: ${b.batch_number} | Qty: ${b.stock_quantity} | Status: ${b.status} | Exp: ${b.expiration_date}`);
  }
  await sql.end();
}

main().catch(console.error);
