import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL || "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims");

async function main() {
  await sql`
    UPDATE pos_shifts
    SET status = 'open', closed_at = null, actual_cash_halalas = null, cash_difference_halalas = null, difference_reason = null, review_status = 'pending'
    WHERE id = '271188a6-2cb1-4568-8fef-3fdab8b55001'
  `;
  console.log("Reopened shift 271188a6-2cb1-4568-8fef-3fdab8b55001!");
  await sql.end();
}

main().catch(console.error);
