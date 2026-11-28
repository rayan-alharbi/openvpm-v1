import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL || "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims");

async function main() {
  const users = await sql`SELECT id, name, email, role, practice_id FROM users WHERE practice_id = '00000000-0000-0000-0000-000000000001'`;
  console.log("Users in DB for practice 00000000-0000-0000-0000-000000000001:");
  for (const u of users) {
    console.log(u);
  }
  await sql.end();
}

main().catch(console.error);
