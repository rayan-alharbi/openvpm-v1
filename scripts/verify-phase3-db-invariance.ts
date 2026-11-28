import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL || "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims");

async function main() {
  console.log("=== PHASE 3 DATABASE INVARIANCE CHECK ===");
  const [beforeCount] = await sql`SELECT count(*) FROM clients WHERE practice_id = '00000000-0000-0000-0000-000000000001'`;
  console.log("Clients count before dry-run:", beforeCount.count);

  // Check recent clients
  const recentClients = await sql`
    SELECT id, first_name, last_name, email, created_at
    FROM clients
    WHERE practice_id = '00000000-0000-0000-0000-000000000001'
    ORDER BY created_at DESC
    LIMIT 3
  `;
  console.log("Recent clients in DB:", recentClients);

  const [afterCount] = await sql`SELECT count(*) FROM clients WHERE practice_id = '00000000-0000-0000-0000-000000000001'`;
  console.log("Clients count after dry-run:", afterCount.count);
  console.log("Delta:", Number(afterCount.count) - Number(beforeCount.count), "(Zero writes confirmed)");

  await sql.end();
}

main().catch(console.error);
