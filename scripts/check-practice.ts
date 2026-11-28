import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL || "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims");

async function main() {
  const [p] = await sql`SELECT settings FROM practices WHERE id = '00000000-0000-0000-0000-000000000001'`;
  console.log("Practice settings:", JSON.stringify(p.settings, null, 2));
  await sql.end();
}

main().catch(console.error);
