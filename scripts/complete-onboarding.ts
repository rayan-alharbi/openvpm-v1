import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL || "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims");

async function main() {
  const [p] = await sql`SELECT settings FROM practices WHERE id = '00000000-0000-0000-0000-000000000001'`;
  const settings = p?.settings || {};
  settings.onboardingCompletedAt = "2026-01-01T00:00:00.000Z";
  await sql`
    UPDATE practices
    SET settings = ${sql.json(settings)}
    WHERE id = '00000000-0000-0000-0000-000000000001'
  `;
  console.log("Updated practice settings with onboardingCompletedAt!");
  await sql.end();
}

main().catch(console.error);
