import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL || "postgresql://openpims_admin:openpims_admin@127.0.0.1:5433/openpims");

async function main() {
  console.log("Starting comprehensive Saudi demo data seeding...");

  const practiceId = "00000000-0000-0000-0000-000000000001";
  const vetId = "00000000-0000-0000-0000-000000000005"; // Dr. Fahd Al-Dosari
  const adminId = "00000000-0000-0000-0000-000000000002"; // Dr. Tariq Al-Mansour
  const cashierId = "00000000-0000-0000-0000-000000000003"; // Sarah Al-Otaibi
  const techId = "00000000-0000-0000-0000-000000000004"; // Ahmed Lab Tech

  // 1. Ensure Practice Settings
  await sql`
    UPDATE practices
    SET
      name = 'مركز الرعاية البيطرية المتطورة',
      settings = jsonb_build_object(
        'country', 'SA',
        'currency', 'sar',
        'taxRate', 15,
        'taxRatePercent', '15',
        'vatNumber', '300012345600003',
        'timezone', 'Asia/Riyadh',
        'nameAr', 'مركز الرعاية البيطرية المتطورة',
        'crNumber', '1010889922',
        'address', 'الرياض - طريق الملك عبد العزيز، حي الربيع',
        'phone', '+966112233445',
        'email', 'info@openvpm.sa',
        'website', 'https://openvpm.sa'
      )
    WHERE id = ${practiceId};
  `;

  // 2. Additional Clients & Patients
  const client3Id = "c1000000-0000-0000-0000-000000000003";
  const client4Id = "c1000000-0000-0000-0000-000000000004";

  await sql`
    INSERT INTO clients (id, practice_id, first_name, last_name, email, phone, city, notes)
    VALUES
      (${client3Id}, ${practiceId}, 'فهد', 'القحطاني', 'fahad.q@example.sa', '0544112233', 'الخرج', 'مربي مواشي معتمد لدى وزارة البيئة والمياه والزراعة'),
      (${client4Id}, ${practiceId}, 'عبد الله', 'السديري', 'abdullah.s@example.sa', '0566778899', 'الرياض', 'مالك خيل ومرابط سباق')
    ON CONFLICT (id) DO UPDATE SET first_name = EXCLUDED.first_name;
  `;

  const patient4Id = "11111111-0000-0000-0000-000000000004"; // Ovine
  const patient5Id = "11111111-0000-0000-0000-000000000005"; // Canine
  const patient6Id = "11111111-0000-0000-0000-000000000006"; // Feline

  await sql`
    INSERT INTO patients (id, practice_id, client_id, name, species, breed, sex, dob, color, status)
    VALUES
      (${patient4Id}, ${practiceId}, ${client3Id}, 'نعيمة', 'ovine', 'ضأن نعيمي أصيل', 'female', '2024-03-15', 'أبيض رأس بني', 'active'),
      (${patient5Id}, ${practiceId}, ${client4Id}, 'سلهود', 'canine', 'سلوقي عربي أصيل', 'male', '2023-05-10', 'أشعل', 'active'),
      (${patient6Id}, ${practiceId}, ${client3Id}, 'بندق', 'feline', 'قط شيرازي محلي', 'male_neutered', '2024-01-20', 'رمادي وأبيض', 'active')
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;
  `;

  // 3. Appointments
  const appt1 = "22222222-0000-0000-0000-000000000001";
  const appt2 = "22222222-0000-0000-0000-000000000002";
  const appt3 = "22222222-0000-0000-0000-000000000003";

  await sql`
    INSERT INTO appointments (id, practice_id, client_id, patient_id, notes, status, start_time, end_time)
    VALUES
      (${appt1}, ${practiceId}, 'c1000000-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000001', 'كشف سريري عام وفحص حوافر لحصان السباق كحيلان', 'checked_out', NOW() - INTERVAL '2 days', NOW() - INTERVAL '2 days' + INTERVAL '45 minutes'),
      (${appt2}, ${practiceId}, 'c1000000-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 'تحصين وجرعة فيتامينات وفحص دم للجمل شعلان', 'checked_out', NOW() - INTERVAL '1 day', NOW() - INTERVAL '1 day' + INTERVAL '30 minutes'),
      (${appt3}, ${practiceId}, ${client3Id}, ${patient4Id}, 'فحص سونار حمل وتحصين دموي ومعوي للنعجة نعيمة', 'checked_out', NOW() - INTERVAL '4 hours', NOW() - INTERVAL '3 hours')
    ON CONFLICT (id) DO NOTHING;
  `;

  // 4. Clinical SOAP Notes
  await sql`
    INSERT INTO soap_notes (id, practice_id, patient_id, appointment_id, author_id, author_name, status, subjective, objective, assessment, plan, finalized_at, finalized_by, finalizer_name)
    VALUES
      (
        '33333333-0000-0000-0000-000000000001', ${practiceId}, '11111111-0000-0000-0000-000000000001', ${appt1},
        ${vetId}, 'د. فهد الدوسري', 'finalized',
        'يشكو المالك من عرج خفيف في القائمة الأمامية اليمنى بعد تمرين السرعة يوم أمس، مع قلة نشاط.',
        'الحرارة 38.1°م، النبض 36 ن/د، التنفس 12 ن/د. عند الجس يلاحظ دفء طفيف وألم خفيف في وتر العضلة القابضة السطحية للقائمة اليمنى دون تورم ظاهر.',
        'إجهاد وتري حاد خفيف (Mild superficial digital flexor tendon strain).',
        '1. راحة تامة في البايكة لمدة 7 أيام مع كمادات باردة يومياً.\n2. صرف مسكن ومضاد التهاب فينايل بيوتازون فموي.\n3. إعادة التقييم بالأشعة التلفزيونية (سونار الأوتار) بعد أسبوع.',
        NOW() - INTERVAL '2 days', ${vetId}, 'د. فهد الدوسري'
      ),
      (
        '33333333-0000-0000-0000-000000000002', ${practiceId}, '11111111-0000-0000-0000-000000000002', ${appt2},
        ${vetId}, 'د. فهد الدوسري', 'finalized',
        'مراجعة وقائية دورية وفحص جاهزية لموسم المزاين.',
        'الحالة العامة ممتازة، الوزن التقديري 520 كجم، الغشاء المخاطي وردي رطب، حركة الكرش طبيعية (3 حركات كل دقيقتين). خلو تام من الطفيليات الخارجية.',
        'جمل سليم ظاهرياً مع حاجة لدعم الفيتامينات والوقاية الدورية.',
        '1. حقن فيتامين هـ + سيلينيوم 20 مل عضلي.\n2. إعطاء إيفرمكتين وقائي تحت الجلد.\n3. موعد الجرعة التنشيطية بعد 6 أشهر.',
        NOW() - INTERVAL '1 day', ${vetId}, 'د. فهد الدوسري'
      ),
      (
        '33333333-0000-0000-0000-000000000003', ${practiceId}, ${patient4Id}, ${appt3},
        ${vetId}, 'د. فهد الدوسري', 'finalized',
        'طلب فحص حمل لـ 40 رأساً من الضأن النعيمي، وهذه النعجة تمثل عينة الفحص.',
        'فحص السونار عبر البطن أظهر وجود جنين حي نابض بعمر تقديري 65 يوماً. الحرارة 39.2°م.',
        'حمل إيجابي مفرد مؤكد وحالة صحية جيدة جداً.',
        '1. تحصين اللقاح الجامع للتسمم المعوي والدموي 2 مل تحت الجلد.\n2. تعديل العليقة الغذائية لزيادة نسبة البروتين تدريجياً.',
        NOW() - INTERVAL '4 hours', ${vetId}, 'د. فهد الدوسري'
      )
    ON CONFLICT (id) DO NOTHING;
  `;

  // 5. Vaccination Records
  await sql`
    INSERT INTO vaccination_records (
      id, practice_id, patient_id, appointment_id, vaccine_name, product_name,
      lot_number, manufacturer, dose_type, administered_by, administered_at, next_due_date
    )
    VALUES
      (
        '44444444-0000-0000-0000-000000000001', ${practiceId}, '11111111-0000-0000-0000-000000000001', ${appt1},
        'لقاح أنفلونزا وتيتانوس الخيل المشترك', 'Equip FT (Zoetis)',
        'LOT-EQ-2026-A', 'Zoetis France', 'booster', ${vetId}, NOW() - INTERVAL '2 days',
        (CURRENT_DATE + INTERVAL '1 year')::date
      ),
      (
        '44444444-0000-0000-0000-000000000002', ${practiceId}, '11111111-0000-0000-0000-000000000002', ${appt2},
        'لقاح التسمم المعوي والدموي متعدد العترات (كلوستريديا)', 'Covexin 8',
        'LOT-CVX-9941', 'MSD Animal Health', 'booster', ${vetId}, NOW() - INTERVAL '1 day',
        (CURRENT_DATE + INTERVAL '6 months')::date
      ),
      (
        '44444444-0000-0000-0000-000000000003', ${practiceId}, ${patient4Id}, ${appt3},
        'لقاح التسمم المعوي والدموي (أغنام وماعز)', 'Clostrivax 10',
        'LOT-SHP-2026', 'Merial / Boehringer', 'booster', ${vetId}, NOW() - INTERVAL '4 hours',
        (CURRENT_DATE + INTERVAL '6 months')::date
      )
    ON CONFLICT (id) DO NOTHING;
  `;

  // 6. Problem List
  await sql`
    INSERT INTO problem_list (id, practice_id, patient_id, description, status, onset_date)
    VALUES
      ('55555555-0000-0000-0000-000000000001', ${practiceId}, '11111111-0000-0000-0000-000000000001', 'إجهاد وتري خفيف في القائمة الأمامية اليمنى', 'active', CURRENT_DATE - 3),
      ('55555555-0000-0000-0000-000000000002', ${practiceId}, '11111111-0000-0000-0000-000000000002', 'وقاية ومتابعة موسمية للديدان والطفيليات المعوية', 'resolved', CURRENT_DATE - 30),
      ('55555555-0000-0000-0000-000000000003', ${practiceId}, ${patient4Id}, 'متابعة الحمل في الثلث الثاني (فحص السونار)', 'active', CURRENT_DATE - 1)
    ON CONFLICT (id) DO NOTHING;
  `;

  // 7. Prescriptions
  await sql`
    INSERT INTO prescriptions (
      id, practice_id, patient_id, appointment_id, medication_name, dosage, frequency, quantity,
      prescribed_by, start_date, end_date, status, instructions
    )
    VALUES
      (
        '66666666-0000-0000-0000-000000000001', ${practiceId}, '11111111-0000-0000-0000-000000000001', ${appt1},
        'فينايل بيوتازون 20% معجون فموي', '10 مل', 'مرة واحدة يومياً لمدة 5 أيام مع العلف', 1.000,
        ${vetId}, CURRENT_DATE, CURRENT_DATE + 5, 'active', 'يُعطى صباحاً بعد وجبة الشوفان مع توفير مياه شرب وفيرة'
      ),
      (
        '66666666-0000-0000-0000-000000000002', ${practiceId}, '11111111-0000-0000-0000-000000000002', ${appt2},
        'إيفرمكتين 1% حقن تحت الجلد', '1 مل لكل 50 كجم (10 مل)', 'جرعة واحدة وتكرر بعد 14 يوماً إن لزم', 1.000,
        ${vetId}, CURRENT_DATE, CURRENT_DATE + 14, 'active', 'حقن تحت جلد الرقبة مع التدليك الخفيف'
      ),
      (
        '66666666-0000-0000-0000-000000000003', ${practiceId}, ${patient4Id}, ${appt3},
        'بخاخ أوكسي تتراسيكلين الموضعي (الأزرق)', 'رشة خفيفة مرتين يومياً', 'عند اللزوم', 1.000,
        ${vetId}, CURRENT_DATE, CURRENT_DATE + 7, 'active', 'تطهير أي خدوش موضعية بعد الجز والفحص'
      )
    ON CONFLICT (id) DO NOTHING;
  `;

  // 8. Lab Results
  await sql`
    INSERT INTO lab_results (
      id, practice_id, patient_id, appointment_id, test_name, result_value, unit,
      reference_range_low, reference_range_high, status, result_flag, ordered_by, completed_at, reviewed_by, reviewed_at
    )
    VALUES
      (
        '77777777-0000-0000-0000-000000000001', ${practiceId}, '11111111-0000-0000-0000-000000000001', ${appt1},
        'فحص كريات الدم البيضاء (WBC)', '8.2', '10^3/uL',
        5.5, 12.5, 'reviewed', 'normal', ${vetId}, NOW() - INTERVAL '1 day', ${vetId}, NOW() - INTERVAL '1 day'
      ),
      (
        '77777777-0000-0000-0000-000000000002', ${practiceId}, '11111111-0000-0000-0000-000000000001', ${appt1},
        'الهيموغلوبين (Hemoglobin Hb)', '14.5', 'g/dL',
        11.0, 19.0, 'reviewed', 'normal', ${vetId}, NOW() - INTERVAL '1 day', ${vetId}, NOW() - INTERVAL '1 day'
      ),
      (
        '77777777-0000-0000-0000-000000000003', ${practiceId}, '11111111-0000-0000-0000-000000000002', ${appt2},
        'إنزيم كبد الإبل AST (GOT)', '74.0', 'U/L',
        40.0, 110.0, 'reviewed', 'normal', ${vetId}, NOW() - INTERVAL '12 hours', ${vetId}, NOW() - INTERVAL '12 hours'
      ),
      (
        '77777777-0000-0000-0000-000000000004', ${practiceId}, ${patient4Id}, ${appt3},
        'كالسيوم مصل الدم Serum Calcium', '9.8', 'mg/dL',
        8.5, 11.5, 'reviewed', 'normal', ${vetId}, NOW() - INTERVAL '2 hours', ${vetId}, NOW() - INTERVAL '2 hours'
      )
    ON CONFLICT (id) DO NOTHING;
  `;

  // 9. Procedures
  await sql`
    INSERT INTO procedures (
      id, practice_id, patient_id, appointment_id, name, description,
      performed_by, anesthesia_used, duration_minutes, notes
    )
    VALUES
      (
        '88888888-0000-0000-0000-000000000001', ${practiceId}, '11111111-0000-0000-0000-000000000001', ${appt1},
        'فحص أوتار الحافر بالموجات فوق الصوتية (Equine Tendon Ultrasound)',
        'فحص دقيق للوتر القابض السطحي والعميق والرباط المعلق بالطرفين الأماميين',
        ${vetId}, 'بدون تخدير (تثبيت بدني هادئ)', 25,
        'لا يوجد تمزق كامل بالألياف، فقط علامات إجهاد خفيف، يُنصح بالراحة الموجهة'
      ),
      (
        '88888888-0000-0000-0000-000000000002', ${practiceId}, ${patient4Id}, ${appt3},
        'تشخيص الحمل بالموجات فوق الصوتية (Ovine Pregnancy Scanning)',
        'سونار عبر جدار البطن للكشف عن الحيوية وعمر الحمل وعدد الأجنة',
        ${vetId}, 'لا يلزم', 15,
        'جنين واحد سليم ينبض بمعدل طبيعي مع وضوح كيس الحمل والصفائح الرحمية'
      )
    ON CONFLICT (id) DO NOTHING;
  `;

  // 10. Catalog Items & Inventory Products
  const prod1Id = "b0000000-0000-0000-0000-000000000001";
  const prod2Id = "22222222-0000-0000-0000-000000000001";
  const prod3Id = "22222222-0000-0000-0000-000000000002";
  const prod4Id = "22222222-0000-0000-0000-000000000003";

  // Catalog items: Products and Medical Services
  await sql`
    INSERT INTO catalog_items (id, practice_id, name, name_ar, item_type, category, sale_price, cost_price, status, sku, barcode, taxable)
    VALUES
      ('99999999-0000-0000-0000-000000000001', ${practiceId}, 'Ivermectin 1% Injection 50ml', 'إيفرمكتين 1% حقن 50 مل', 'product', 'أدوية ومضادات', '85.00', '55.00', 'active', 'MED-IVM-050', '6281001000013', true),
      ('99999999-0000-0000-0000-000000000002', ${practiceId}, 'Oxytetracycline Blue Spray 200ml', 'بخاخ أوكسي تتراسيكلين (الأزرق)', 'product', 'أدوية ومضادات', '35.00', '22.00', 'active', 'MED-OXY-BLUE', '6281001000020', true),
      ('99999999-0000-0000-0000-000000000003', ${practiceId}, 'Clostridial Vaccine 50 Doses', 'لقاح التسمم المعوي والدموي (50 جرعة)', 'product', 'لقاحات ووقاية', '120.00', '80.00', 'active', 'VAC-CLOSTRIDIA', '6281001000037', true),
      ('99999999-0000-0000-0000-000000000004', ${practiceId}, 'Vitamin E + Selenium 100ml', 'فيتامين هـ + سيلينيوم عضلي (100 مل)', 'product', 'فيتامينات ومكملات', '65.00', '40.00', 'active', 'VIT-E-SELENIUM', '6281001000044', true),
      ('99999999-0000-0000-0000-000000000005', ${practiceId}, 'General Clinical Examination', 'كشف سريري بيطري عام', 'service', 'خدمات واستشارات', '150.00', '0.00', 'active', 'SRV-EXAM-01', '6282001000010', true),
      ('99999999-0000-0000-0000-000000000006', ${practiceId}, 'Ultrasound Pregnancy Check', 'فحص الحمل بالموجات فوق الصوتية (سونار)', 'service', 'خدمات واستشارات', '200.00', '0.00', 'active', 'SRV-US-PREG', '6282001000027', true),
      ('99999999-0000-0000-0000-000000000007', ${practiceId}, 'Tendon Examination & Dressing', 'تضميد وفحص أوتار الخيل', 'service', 'خدمات واستشارات', '250.00', '0.00', 'active', 'SRV-TENDON-01', '6282001000034', true)
    ON CONFLICT (id) DO UPDATE SET name_ar = EXCLUDED.name_ar, sale_price = EXCLUDED.sale_price, barcode = EXCLUDED.barcode;
  `;

  // 11. Ensure active open shift on REG-01
  const regId1 = "a971434d-b80a-42f5-aee3-e4fe4cba74e9";
  const existingOpenShift = await sql`
    SELECT id FROM pos_shifts WHERE register_id = ${regId1} AND status = 'open' LIMIT 1
  `;
  if (existingOpenShift.length === 0) {
    await sql`
      INSERT INTO pos_shifts (
        id, practice_id, register_id, cashier_id, status, opening_float_halalas, opened_at
      )
      VALUES (
        gen_random_uuid(), ${practiceId}, ${regId1}, ${adminId}, 'open', 50000, NOW()
      );
    `;
    console.log("Opened new shift on REG-01 with 500 SAR float.");
  } else {
    console.log("Existing open shift confirmed on REG-01:", existingOpenShift[0].id);
  }

  console.log("Comprehensive demo data successfully seeded!");
  await sql.end();
}

main().catch((err) => {
  console.error("Seeding error:", err);
  process.exit(1);
});
