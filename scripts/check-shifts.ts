import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL || "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims");

async function main() {
  const shifts = await sql`SELECT * FROM pos_shifts`;
  console.log("Shifts count:", shifts.length);
  for (const s of shifts) {
    console.log(JSON.stringify(s, null, 2));
  }
  const registers = await sql`SELECT * FROM pos_registers`;
  console.log("Registers count:", registers.length);
  for (const r of registers) {
    console.log(JSON.stringify(r, null, 2));
  }
  await sql.end();
}

main().catch(console.error);
