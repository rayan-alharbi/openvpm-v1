import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL || "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims");

async function main() {
  const allHerds = await sql`SELECT id, practice_id, name, species, current_count FROM herds`;
  console.log("All herds count:", allHerds.length);
  for (const h of allHerds) {
    console.log(`Herd: id=${h.id}, practice=${h.practice_id}, name=${h.name}, species=${h.species}, current_count=${h.current_count}`);
  }
  const allHoldings = await sql`SELECT id, practice_id, name, code FROM holdings`;
  console.log("All holdings count:", allHoldings.length);
  for (const hold of allHoldings) {
    console.log(`Holding: id=${hold.id}, practice=${hold.practice_id}, name=${hold.name}, code=${hold.code}`);
  }
  await sql.end();
}

main().catch(console.error);
