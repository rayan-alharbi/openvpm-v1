import postgres from "postgres";

const sql = postgres("postgresql://openpims_admin:openpims_admin@127.0.0.1:5435/openpims");

async function main() {
  const practices = await sql`SELECT id, name FROM practices`;
  console.log("Pilot 1 practices:", practices);
  const files = await sql`SELECT id, practice_id, file_key, checksum_sha256 FROM files`;
  console.log("Pilot 1 files:", files);
  const visits = await sql`SELECT count(*) FROM field_visits`.catch(() => [{ count: 0 }]);
  console.log("Pilot 1 field visits count:", visits[0].count);
  const invoices = await sql`SELECT count(*) FROM invoices`.catch(() => [{ count: 0 }]);
  console.log("Pilot 1 invoices count:", invoices[0].count);
  await sql.end();
}

main().catch(console.error);
