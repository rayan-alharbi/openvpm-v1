import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL || "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims");

async function main() {
  const clients = await sql`SELECT id, first_name, last_name, phone FROM clients WHERE practice_id = '00000000-0000-0000-0000-000000000001'`;
  console.log("Clients count:", clients.length);
  for (const c of clients) {
    console.log(c.id, c.first_name, c.last_name, c.phone);
  }

  const patients = await sql`SELECT id, name, species, breed, sex, client_id FROM patients WHERE practice_id = '00000000-0000-0000-0000-000000000001'`;
  console.log("\nPatients count:", patients.length);
  for (const p of patients) {
    console.log(p.id, p.name, p.species, p.breed, p.sex, p.client_id);
  }

  const soap = await sql`SELECT count(*) FROM soap_notes WHERE practice_id = '00000000-0000-0000-0000-000000000001'`;
  console.log("SOAP count:", soap[0].count);

  const vacc = await sql`SELECT count(*) FROM vaccination_records WHERE practice_id = '00000000-0000-0000-0000-000000000001'`;
  console.log("Vaccinations count:", vacc[0].count);

  const pres = await sql`SELECT count(*) FROM prescriptions WHERE practice_id = '00000000-0000-0000-0000-000000000001'`;
  console.log("Prescriptions count:", pres[0].count);

  const prob = await sql`SELECT count(*) FROM problem_list WHERE practice_id = '00000000-0000-0000-0000-000000000001'`;
  console.log("Problems count:", prob[0].count);

  const lab = await sql`SELECT count(*) FROM lab_results WHERE practice_id = '00000000-0000-0000-0000-000000000001'`;
  console.log("Lab results count:", lab[0].count);

  const proc = await sql`SELECT count(*) FROM procedures WHERE practice_id = '00000000-0000-0000-0000-000000000001'`;
  console.log("Procedures count:", proc[0].count);

  await sql.end();
}

main().catch(console.error);
