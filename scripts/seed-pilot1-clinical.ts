import postgres from "postgres";

const sql = postgres("postgresql://openpims_admin:openpims_admin@127.0.0.1:5435/openpims");

async function main() {
  console.log("Seeding full clinical & financial scenario into Pilot 1...");

  const practiceId = "e3820640-b44a-4b01-9b1b-325fa4ea9e85";

  // 0. Ensure cashier user exists
  const cashierId = "00000000-0000-0000-0000-000000000002";
  await sql`
    INSERT INTO users (id, practice_id, name, email, password_hash, role)
    VALUES (${cashierId}, ${practiceId}, 'كاشير الصيدلية المناوب', 'cashier@openvpm.sa', 'dummy_hash', 'front_desk')
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;
  `;

  // 1. Client / Breeder
  const clientId = "c1000000-0000-0000-0000-000000000001";
  await sql`
    INSERT INTO clients (id, practice_id, first_name, last_name, email, phone)
    VALUES (${clientId}, ${practiceId}, 'سالم بن ناصر', 'الهاجري', 'salem.alhajri@example.sa', '0501234567')
    ON CONFLICT (id) DO UPDATE SET first_name = EXCLUDED.first_name;
  `;

  // 2. Holdings (valid hex UUIDs)
  const holding1Id = "0a000000-0000-0000-0000-000000000001";
  const holding2Id = "0a000000-0000-0000-0000-000000000002";
  await sql`
    INSERT INTO holdings (id, practice_id, client_id, name, holding_number)
    VALUES 
      (${holding1Id}, ${practiceId}, ${clientId}, 'مزرعة الخرج النموذجية', 'MEWA-HLD-11029'),
      (${holding2Id}, ${practiceId}, ${clientId}, 'حيازة ملهم الشمالية', 'MEWA-HLD-11030')
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;
  `;

  // 3. Herd (120 heads)
  const herdId = "0d000000-0000-0000-0000-000000000001";
  await sql`
    INSERT INTO herds (id, practice_id, holding_id, client_id, name, species, current_count, status)
    VALUES (${herdId}, ${practiceId}, ${holding1Id}, ${clientId}, 'قطيع ضأن نعيمي أصيل', 'ovine', 120, 'active')
    ON CONFLICT (id) DO UPDATE SET current_count = EXCLUDED.current_count;
  `;

  // 4. Appointments
  const appointmentId = "0b000000-0000-0000-0000-000000000001";
  await sql`
    INSERT INTO appointments (id, practice_id, client_id, notes, status, start_time, end_time)
    VALUES (${appointmentId}, ${practiceId}, ${clientId}, 'زيارة كشف وتحصين دوري', 'checked_out', '2026-11-22T08:00:00Z', '2026-11-22T09:30:00Z')
    ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status;
  `;

  // 5. Invoices (15% VAT in SAR)
  const invoiceId = "0e000000-0000-0000-0000-000000000001";
  await sql`
    INSERT INTO invoices (
      id, practice_id, client_id, appointment_id, invoice_number, status, 
      subtotal, tax, total, paid_amount, currency, tax_category, billing_type
    )
    VALUES (
      ${invoiceId}, ${practiceId}, ${clientId}, ${appointmentId}, 'INV-202611-SA-001', 'paid',
      '800.00', '120.00', '920.00', '920.00', 'SAR', 'standard_15', 'clinic_customer'
    )
    ON CONFLICT (id) DO UPDATE SET total = EXCLUDED.total;
  `;

  // 6. Payments
  const paymentId = "0f000000-0000-0000-0000-000000000001";
  await sql`
    INSERT INTO payments (
      id, invoice_id, amount, method
    )
    VALUES (
      ${paymentId}, ${invoiceId}, '920.00', 'cash'
    )
    ON CONFLICT (id) DO UPDATE SET amount = EXCLUDED.amount;
  `;

  // 7. Field Visit (40 heads examined)
  const visitId = "0c000000-0000-0000-0000-000000000001";
  await sql`
    INSERT INTO field_visits (
      id, practice_id, holding_id, herd_id, client_id, appointment_id,
      stage_status, clinical_status, billing_status, invoice_id,
      head_count_covered, herd_snapshot_count, notes
    )
    VALUES (
      ${visitId}, ${practiceId}, ${holding1Id}, ${herdId}, ${clientId}, ${appointmentId},
      'completed', 'finalized', 'invoiced', ${invoiceId},
      40, 120, 'فحص سريري دوري وتحصين التسمم المعوي والدموي لـ 40 رأساً مع فحص سونار للحمل'
    )
    ON CONFLICT (id) DO UPDATE SET head_count_covered = EXCLUDED.head_count_covered;
  `;

  // 8. POS Register & Shift
  const registerId = "00a00000-0000-0000-0000-000000000001";
  const shiftId = "00b00000-0000-0000-0000-000000000001";
  await sql`
    INSERT INTO pos_registers (id, practice_id, name, code, is_active)
    VALUES (${registerId}, ${practiceId}, 'نقطة بيع الصيدلية الميدانية', 'REG-PILOT-01', true)
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;
  `;

  await sql`
    INSERT INTO pos_shifts (
      id, practice_id, register_id, cashier_id, status,
      opening_float_halalas, expected_cash_halalas, actual_cash_halalas,
      cash_difference_halalas, total_sales_halalas, total_net_halalas
    )
    VALUES (
      ${shiftId}, ${practiceId}, ${registerId}, ${cashierId}, 'closed',
      50000, 142000, 142000, 0, 92000, 92000
    )
    ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status;
  `;

  console.log("Seeding in Pilot 1 completed successfully!");
  await sql.end();
}

main().catch(console.error);
