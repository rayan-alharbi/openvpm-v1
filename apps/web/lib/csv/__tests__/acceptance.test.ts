import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, sql } from "drizzle-orm";
import * as schema from "@openpims/db";
import {
  breederProfiles,
  clients,
  herdHeadCountLedger,
  herds,
  holdings,
  locations,
  practices,
  users,
} from "@openpims/db";
import {
  parseCsv,
  normalizeKey,
  normalizeRow,
  convertArabicIndicDigits,
  normalizeNumericString,
  parseNormalizedInt,
  parseNormalizedFloat,
} from "../parse";
import {
  neutralizeCsvFormula,
  unescapeCsvFormulaPrefix,
  csvCell,
  rowsToCsv,
  recordsToCsv,
  withUtf8Bom,
  UTF8_BOM,
} from "../serialize";
import {
  csvToClientRecords,
  csvToPatientRecords,
  csvToVaccinationRecords,
  summarizeRowIssues,
  rowIssuesCsv,
  remapRowIssues,
  chunkRecords,
  chunkCsvText,
} from "../import";
import {
  csvToBreederRecords,
  csvToHoldingRecords,
  csvToHerdRecords,
  csvToOpeningCountRecords,
  normalizeBreederType,
  normalizeHerdSpecies,
  normalizeHerdPurpose,
  normalizeSaudiIdentifier,
  normalizeMewaNumber,
} from "../livestock-import";
import { getCsvTemplate, CSV_TEMPLATE_MAP } from "../templates";
import { herdsRouter } from "@/server/routers/herds";
import { dataRouter } from "@/server/routers/data";

vi.mock("@/lib/webhook-dispatcher", () => ({
  dispatchWebhookEvent: vi.fn(async () => undefined),
}));

vi.mock("@/lib/audit", () => ({
  recordAuditLog: vi.fn(async () => undefined),
}));

const connectionUrl =
  process.env.DATABASE_URL?.trim() ||
  "postgresql://openpims_admin:openpims_admin@localhost:5439/openpims";

describe("OpenVPM Acceptance Criteria Verification Suite (Saudi Arabia / Asia/Riyadh / SAR)", () => {
  let pgSql: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  const practiceAId = randomUUID();
  const userAId = randomUUID();
  let locationAId: string;

  const practiceBId = randomUUID();
  const userBId = randomUUID();
  let locationBId: string;

  function createHerdsCaller(
    practiceId: string,
    userId: string,
    role = "admin",
  ) {
    const session = {
      user: {
        id: userId,
        email: `${role}-${practiceId.slice(0, 8)}@example.test`,
        name: "Test Clinician",
        role,
        practiceId,
      },
    };
    return herdsRouter.createCaller({
      db,
      session,
      user: session.user,
      practiceId,
    } as any);
  }

  function createDataCaller(
    practiceId: string,
    userId: string,
    role = "admin",
  ) {
    const session = {
      user: {
        id: userId,
        email: `${role}-${practiceId.slice(0, 8)}@example.test`,
        name: "Test Admin",
        role,
        practiceId,
      },
    };
    return dataRouter.createCaller({
      db,
      session,
      user: session.user,
      practiceId,
    } as any);
  }

  beforeAll(async () => {
    pgSql = postgres(connectionUrl, { max: 10 });
    db = drizzle(pgSql, { schema });

    await db.insert(practices).values([
      {
        id: practiceAId,
        name: "مركز الرياض للثروة الحيوانية - الفرع الرئيسي",
        timezone: "Asia/Riyadh",
      },
      {
        id: practiceBId,
        name: "عيادة الخرج البيطرية - الفرع المنعزل",
        timezone: "Asia/Riyadh",
      },
    ]);

    await db.insert(users).values([
      {
        id: userAId,
        email: `admin-a-${practiceAId.slice(0, 8)}@openvpm.sa`,
        passwordHash: "secure_admin_hash",
        name: "د. عبد الله القحطاني",
        practiceId: practiceAId,
        role: "admin",
      },
      {
        id: userBId,
        email: `admin-b-${practiceBId.slice(0, 8)}@openvpm.sa`,
        passwordHash: "secure_admin_hash",
        name: "د. منصور الدوسري",
        practiceId: practiceBId,
        role: "admin",
      },
    ]);

    const [locA] = await db
      .insert(locations)
      .values({
        practiceId: practiceAId,
        name: "فرع الرياض الشمالي",
        isPrimary: true,
      })
      .returning();
    locationAId = locA!.id;

    const [locB] = await db
      .insert(locations)
      .values({
        practiceId: practiceBId,
        name: "فرع الخرج البيطري",
        isPrimary: true,
      })
      .returning();
    locationBId = locB!.id;
  });

  afterAll(async () => {
    await pgSql.end({ timeout: 5 });
  });

  // =========================================================================
  // CRITERION 1: Files with corrupted, valid, and duplicate rows
  // =========================================================================
  describe("1. Files with corrupted, valid, and duplicate rows", () => {
    it("parses valid rows while accurately isolating and reporting corrupted and duplicate rows", () => {
      // 4-row CSV (header + 4 data rows):
      // Row 1: Valid breeder
      // Row 2: Corrupted row (missing required first name)
      // Row 3: Duplicate breeder of row 1 (same national ID & phone)
      // Row 4: Valid breeder
      const csv = [
        "First Name,Last Name,Phone,National ID,Breeder Type,City",
        "سعود,العتيبي,+966501112233,1083928172,individual,الرياض",
        ",العتيبي,+966509990000,1083928172,individual,جدة",
        "سعود,العتيبي,+966501112233,1083928172,individual,الرياض",
        "سلطان,الشمري,+966504443322,1099281723,individual,حائل",
      ].join("\n");

      const result = csvToBreederRecords(csv);

      // Records that passed syntax/field validation: rows 1, 3, 4
      expect(result.records).toHaveLength(3);
      expect(result.sourceRows).toEqual([1, 3, 4]);

      // Row 2 is flagged as corrupted
      expect(result.errors.length).toBeGreaterThanOrEqual(1);
      const row2Error = result.errors.find((err) => err.startsWith("Row 2:"));
      expect(row2Error).toBeDefined();
      expect(row2Error).toContain("firstName is required");

      // Valid records are preserved cleanly
      expect(result.records[0]!.firstName).toBe("سعود");
      expect(result.records[0]!.lastName).toBe("العتيبي");
      expect(result.records[0]!.nationalId).toBe("1083928172");

      expect(result.records[2]!.firstName).toBe("سلطان");
      expect(result.records[2]!.lastName).toBe("الشمري");
      expect(result.records[2]!.nationalId).toBe("1099281723");
    });

    it("handles syntactically malformed CSV files (unterminated quotes, ragged columns) safely", () => {
      // Unterminated quote
      const malformedQuote = 'First Name,Last Name\n"محمد,الغامدي';
      const quoteRes = parseCsv(malformedQuote);
      expect(quoteRes.errors).toContain("CSV has an unterminated quoted field.");
      expect(quoteRes.rows).toHaveLength(0);

      // Ragged line with extra unquoted comma
      const extraColumn = "First Name,Last Name,City\nمحمد,أحمد,الرياض,حي الصحافة";
      const raggedRes = parseCsv(extraColumn);
      expect(raggedRes.errors.length).toBe(1);
      expect(raggedRes.errors[0]).toContain("Row 1 has 4 columns; expected at most 3");
    });
  });

  // =========================================================================
  // CRITERION 2: Commas within Arabic names, quotes, and multiline cells
  // =========================================================================
  describe("2. Commas within Arabic names, quotes, and multiline cells", () => {
    it("preserves embedded Arabic commas (،) and Latin commas within quoted Arabic cells", () => {
      const csv = [
        "First Name,Last Name,Address,Notes",
        '"محمد، أحمد","العتيبي, فهد","طريق الملك فهد، حي الصحافة","ملاحظة: مربي، مسجل"',
        '"سارة “نوف”","آل الشيخ","شارع المعذر\nالرياض","حيازة «الخالدية» النموذجية"',
      ].join("\r\n");

      const parsed = parseCsv(csv);
      expect(parsed.errors).toEqual([]);
      expect(parsed.rows).toHaveLength(2);

      // Row 1: Embedded Arabic comma (،) and Latin comma (,)
      expect(parsed.rows[0]!["First Name"]).toBe("محمد، أحمد");
      expect(parsed.rows[0]!["Last Name"]).toBe("العتيبي, فهد");
      expect(parsed.rows[0]!["Address"]).toBe("طريق الملك فهد، حي الصحافة");
      expect(parsed.rows[0]!["Notes"]).toBe("ملاحظة: مربي، مسجل");

      // Row 2: Quotes and multiline cell
      expect(parsed.rows[1]!["First Name"]).toBe("سارة “نوف”");
      expect(parsed.rows[1]!["Address"]).toBe("شارع المعذر\nالرياض");
      expect(parsed.rows[1]!["Notes"]).toBe("حيازة «الخالدية» النموذجية");
    });

    it("normalizes Arabic headers with Unicode letters/digits without stripping them to empty strings", () => {
      expect(normalizeKey("الاسم الأول")).toBe("الاسمالاول");
      expect(normalizeKey("رقم الهوية الوطنية")).toBe("رقمالهويةالوطنية");
      expect(normalizeKey("الحيازة")).toBe("الحيازة");
      expect(normalizeKey("القطيع")).toBe("القطيع");
      expect(normalizeKey("العدد الافتتاحي")).toBe("العددالافتتاحي");

      // Test parsing full CSV with Arabic headers
      const arabicCsv = [
        "الاسم الأول,اسم العائلة,رقم الجوال,رقم الهوية",
        "عبد العزيز,المقرن,0501234567,1012345678",
      ].join("\n");

      const parsed = parseCsv(arabicCsv);
      expect(parsed.errors).toEqual([]);
      expect(parsed.rows).toHaveLength(1);
      expect(parsed.rows[0]!["الاسم الأول"]).toBe("عبد العزيز");
      expect(parsed.rows[0]!["اسم العائلة"]).toBe("المقرن");
    });

    it("round-trips complex Arabic text with quotes, commas, and newlines through serialize and parse", () => {
      const records = [
        {
          breederName: 'مؤسسة "المربي الأول"، للتجارة',
          address: "حي الملقا\nطريق أنس بن مالك\nالرياض",
          description: "قطيع إبل «مجاهيم»، عدد 50 رأس",
        },
      ];

      const serialized = recordsToCsv(records, { bom: true });
      expect(serialized.charCodeAt(0)).toBe(0xfeff); // Starts with UTF-8 BOM
      expect(serialized).toContain('"مؤسسة ""المربي الأول""، للتجارة"');

      const parsed = parseCsv(serialized);
      expect(parsed.errors).toEqual([]);
      expect(parsed.rows).toHaveLength(1);
      expect(parsed.rows[0]!).toEqual(records[0]);
    });
  });

  // =========================================================================
  // CRITERION 3: Sensitive formula cell prefixes neutralized on export and handled on import
  // =========================================================================
  describe("3. Sensitive formula cell prefixes (=, +, -, @, \\t, \\r, \\n)", () => {
    const maliciousTriggers = [
      "=cmd|' /C calc'!A0",
      "+cmd|' /C calc'!A0",
      "-2+3+cmd|' /C calc'!A0",
      "@SUM(A1:B10)*cmd|' /C calc'!A0",
      "\t=cmd",
      "\r=cmd",
      "\n=cmd",
      "=HYPERLINK(\"http://phishing.site\",\"Click Here\")",
    ];

    it("neutralizes formula triggers on export with leading single quote", () => {
      for (const payload of maliciousTriggers) {
        const neutralized = neutralizeCsvFormula(payload);
        expect(neutralized.startsWith("'")).toBe(true);

        const cell = csvCell(payload);
        // Cell should be safe and contain the single quote escape
        expect(cell).toMatch(/^["']?'/);
      }
    });

    it("leaves plain numbers, negatives, and decimals unescaped on export so spreadsheets can calculate", () => {
      expect(neutralizeCsvFormula("150")).toBe("150");
      expect(neutralizeCsvFormula("-12.50")).toBe("-12.50");
      expect(neutralizeCsvFormula("+30")).toBe("+30");
      expect(neutralizeCsvFormula("0.05")).toBe("0.05");

      expect(csvCell(150)).toBe("150");
      expect(csvCell(-12.5)).toBe("-12.5");
      expect(csvCell("+30")).toBe("+30");
    });

    it("safely unescapes formula prefix on import without leaving stray quotes in clinic data", () => {
      for (const payload of maliciousTriggers) {
        const neutralized = neutralizeCsvFormula(payload);
        const restored = unescapeCsvFormulaPrefix(neutralized);
        expect(restored).toBe(payload);
      }
    });

    it("round-trips CSV with neutralized formula payloads cleanly back to original values", () => {
      const records = [
        {
          code: "=DDE_TEST",
          priceAdjustment: "-15.00",
          notes: "@mention in clinic history",
        },
      ];

      const serialized = recordsToCsv(records);
      expect(serialized).toContain("'=DDE_TEST"); // Escaped
      expect(serialized).toContain("-15.00"); // Plain number preserved
      expect(serialized).toContain("'@mention in clinic history");

      const { rows, errors } = parseCsv(serialized);
      expect(errors).toEqual([]);
      expect(rows).toHaveLength(1);
      // parseCsv unescapes formula prefix back to original string
      expect(rows[0]!["code"]).toBe("=DDE_TEST");
      expect(rows[0]!["priceAdjustment"]).toBe("-15.00");
      expect(rows[0]!["notes"]).toBe("@mention in clinic history");
    });
  });

  // =========================================================================
  // CRITERION 4: Numbers in various formats (Arabic-Indic digits, commas as decimals, standard digits)
  // =========================================================================
  describe("4. Numbers in various formats (Arabic-Indic digits, commas as decimals, standard digits)", () => {
    it("converts Arabic-Indic digits (٠-٩) to standard ASCII numbers", () => {
      expect(convertArabicIndicDigits("١٢٣٤٥٦٧٨٩٠")).toBe("1234567890");
      expect(convertArabicIndicDigits("العدد: ١٢٠ رأس")).toBe("العدد: 120 رأس");
      expect(normalizeNumericString("١٢٣")).toBe("123");
      expect(parseNormalizedInt("١٢٣")).toBe(123);
      expect(parseNormalizedInt("٥٠")).toBe(50);
    });

    it("handles Arabic decimal separator (٫) and thousand separator (٬) correctly", () => {
      expect(normalizeNumericString("١٢٫٥٠")).toBe("12.50");
      expect(normalizeNumericString("12٫50")).toBe("12.50");
      expect(parseNormalizedFloat("١٢٫٥٠")).toBe(12.5);
      expect(parseNormalizedFloat("150٫75")).toBe(150.75);

      // Thousand separators (٬ / ,)
      expect(normalizeNumericString("١٬٢٥٠")).toBe("1250");
      expect(normalizeNumericString("1,250.50")).toBe("1250.50");
      expect(parseNormalizedFloat("١٬٢٥٠٫٥٠")).toBe(1250.5);
    });

    it("parses livestock opening counts with Arabic-Indic numerals and Arabic headers", () => {
      const csv = [
        "معرف القطيع,العدد الافتتاحي,ملاحظات",
        "MEWA-HERD-991,١٢٠,حصر أولي للموسم",
        "MEWA-HERD-992,٥٠,مواليد جديدة",
      ].join("\n");

      const result = csvToOpeningCountRecords(csv);
      expect(result.errors).toEqual([]);
      expect(result.records).toHaveLength(2);
      expect(result.records[0]!.headCount).toBe(120);
      expect(result.records[0]!.movementType).toBe("opening");
      expect(result.records[0]!.herdIdentifier).toBe("MEWA-HERD-991");

      expect(result.records[1]!.headCount).toBe(50);
      expect(result.records[1]!.movementType).toBe("opening");
      expect(result.records[1]!.herdIdentifier).toBe("MEWA-HERD-992");
    });

    it("normalizes Saudi National IDs and MEWA codes with mixed numeral formats", () => {
      expect(normalizeSaudiIdentifier("١٠٨٣٩٢٨١٧٢")).toBe("1083928172");
      expect(normalizeMewaNumber("HW-٩٩٢٨١")).toBe("HW-99281");
      expect(normalizeMewaNumber("MEWA-HERD-٠٠٧")).toBe("MEWA-HERD-007");
    });
  });

  // =========================================================================
  // CRITERION 5: Idempotent Retry (0 duplicate records, 0 duplicate opening count movements)
  // =========================================================================
  describe("5. Idempotent Retry", () => {
    const caller = () => createDataCaller(practiceAId, userAId);
    const herdsCaller = () => createHerdsCaller(practiceAId, userAId);

    const nationalId = "1098172635";
    const holdingNumber = "HW-TEST-5501";
    const herdName = "قطيع النعيم الإدماني";

    it("commits breeders, holdings, herds, and opening counts idempotently without duplicating records or inflating counts", async () => {
      // 1. Initial import of Breeder
      const breederCsv = [
        "first_name,last_name,phone,national_id,breeder_type,city",
        `عبد الله,القحطاني,+966509988771,${nationalId},individual,الرياض`,
      ].join("\n");

      const bRes1 = await caller().importBreedersCsv({ csv: breederCsv, dryRun: false });
      expect(bRes1.imported).toBe(1);

      // Re-run breeder CSV: must report 0 imported, 1 duplicate
      const bRes2 = await caller().importBreedersCsv({ csv: breederCsv, dryRun: false });
      expect(bRes2.imported).toBe(0);
      expect(bRes2.duplicates).toBe(1);

      // 2. Import Holding linked to the Breeder
      const holdingCsv = [
        "name,holding_number,national_id,region,city",
        `حيازة الوادي الخضراء,${holdingNumber},${nationalId},الرياض,الخرج`,
      ].join("\n");

      const hRes1 = await caller().importHoldingsCsv({ csv: holdingCsv, dryRun: false });
      expect(hRes1.imported).toBe(1);

      // Re-run holding CSV: must produce 0 duplicates
      const hRes2 = await caller().importHoldingsCsv({ csv: holdingCsv, dryRun: false });
      expect(hRes2.imported).toBe(0);
      expect(hRes2.duplicates).toBe(1);

      // 3. Import Herd linked to the Holding
      const herdCsv = [
        "name,species,purpose,holding_number,national_id",
        `${herdName},ovine,breeding,${holdingNumber},${nationalId}`,
      ].join("\n");

      const herdRes1 = await herdsCaller().importHerdsCsv({ csv: herdCsv, dryRun: false });
      expect(herdRes1.imported).toBe(1);

      // Re-run herd CSV
      const herdRes2 = await herdsCaller().importHerdsCsv({ csv: herdCsv, dryRun: false });
      expect(herdRes2.imported).toBe(0);
      expect(herdRes2.duplicates).toBe(1);

      // 4. Import Opening Head Count of 150 heads
      const [herdRecord] = await db
        .select()
        .from(herds)
        .where(and(eq(herds.practiceId, practiceAId), eq(herds.name, herdName)))
        .limit(1);
      expect(herdRecord).toBeDefined();

      const openingCountCsv = [
        "herd_id,head_count,notes",
        `${herdRecord!.id},150,حصر بداية الدورة`,
      ].join("\n");

      const opRes1 = await herdsCaller().importOpeningCountsCsv({
        csv: openingCountCsv,
        dryRun: false,
      });
      expect(opRes1.imported).toBe(1);

      // Verify initial head count in database
      const [herdAfter1] = await db
        .select()
        .from(herds)
        .where(eq(herds.id, herdRecord!.id));
      expect(herdAfter1!.currentCount).toBe(150);

      const ledgerEntries1 = await db
        .select()
        .from(herdHeadCountLedger)
        .where(
          and(
            eq(herdHeadCountLedger.practiceId, practiceAId),
            eq(herdHeadCountLedger.herdId, herdRecord!.id),
          ),
        );
      expect(ledgerEntries1).toHaveLength(1);
      expect(ledgerEntries1[0]!.delta).toBe(150);
      expect(ledgerEntries1[0]!.headCountAfter).toBe(150);

      // 5. RETRY: Re-run the EXACT same opening count CSV
      const opRes2 = await herdsCaller().importOpeningCountsCsv({
        csv: openingCountCsv,
        dryRun: false,
      });
      expect(opRes2.imported).toBe(0);
      expect(opRes2.duplicates).toBe(1);

      // CRITICAL ACCEPTANCE CHECK: Head count MUST NOT double to 300!
      const [herdAfter2] = await db
        .select()
        .from(herds)
        .where(eq(herds.id, herdRecord!.id));
      expect(herdAfter2!.currentCount).toBe(150); // Kept strictly at 150

      const ledgerEntries2 = await db
        .select()
        .from(herdHeadCountLedger)
        .where(
          and(
            eq(herdHeadCountLedger.practiceId, practiceAId),
            eq(herdHeadCountLedger.herdId, herdRecord!.id),
          ),
        );
      expect(ledgerEntries2).toHaveLength(1); // Exactly 0 duplicate opening movements
    });
  });

  // =========================================================================
  // CRITERION 6: Error-only CSV: downloading error CSV, correcting rows, and importing only error rows succeeds
  // =========================================================================
  describe("6. Error-only CSV: Download, Correct, and Re-import Workflow", () => {
    it("generates an error-only CSV with BOM and formula safety, allowing user repair and successful second-pass import", () => {
      // 3 data rows:
      // Row 1: Valid
      // Row 2: Corrupted (missing required first name)
      // Row 3: Valid
      const initialCsv = [
        "First Name,Last Name,Phone,National ID,Breeder Type,City",
        "طارق,العتيبي,+966503332211,1088776655,individual,الرياض",
        ",السبيعي,+966504445566,1088776699,individual,الخرج", // Row 2 has missing First Name
        "نايف,الحربي,+966505556677,1099887766,individual,بريدة",
      ].join("\n");

      const initialParse = csvToBreederRecords(initialCsv);
      expect(initialParse.records).toHaveLength(2); // Rows 1 & 3 passed
      expect(initialParse.sourceRows).toEqual([1, 3]);
      expect(initialParse.errors.length).toBeGreaterThanOrEqual(1);

      const errorForLine2 = initialParse.errors.find((err) => err.startsWith("Row 2:"));
      expect(errorForLine2).toBeDefined();

      // Step 2: Download Error-Only CSV via rowIssuesCsv
      const errorCsvText = rowIssuesCsv(initialCsv, initialParse.errors);
      expect(errorCsvText).not.toBeNull();

      // Verify Error CSV structure
      const parsedErrorCsv = parseCsv(errorCsvText!);
      expect(parsedErrorCsv.errors).toEqual([]);
      expect(parsedErrorCsv.rows).toHaveLength(1); // ONLY Row 2 is included!

      const errorRow = parsedErrorCsv.rows[0]!;
      expect(errorRow["Last Name"]).toBe("السبيعي");
      expect(errorRow["Phone"]).toBe("+966504445566");
      expect(errorRow["OpenVPM issues"] || errorRow["Error Reason"]).toBeDefined();

      // Step 3: User corrects the error in the error CSV row
      // Supply missing first name
      const correctedCsv = [
        "First Name,Last Name,Phone,National ID,Breeder Type,City",
        "ماجد,السبيعي,+966504445566,1088776699,individual,الخرج",
      ].join("\n");

      // Step 4: Import only the corrected error rows
      const secondPassParse = csvToBreederRecords(correctedCsv);
      expect(secondPassParse.errors).toEqual([]);
      expect(secondPassParse.records).toHaveLength(1);
      expect(secondPassParse.records[0]!.firstName).toBe("ماجد");
      expect(secondPassParse.records[0]!.lastName).toBe("السبيعي");
      expect(secondPassParse.records[0]!.nationalId).toBe("1088776699");
    });
  });

  // =========================================================================
  // CRITERION 7: Multi-tenant security: rejecting branch or holding/herd ID outside the active clinic practice
  // =========================================================================
  describe("7. Multi-tenant Security: Strict Practice Scoping & Rejection", () => {
    const callerA = () => createDataCaller(practiceAId, userAId);
    const herdsCallerA = () => createHerdsCaller(practiceAId, userAId);

    it("rejects import with foreign branch locationId belonging to Practice B", async () => {
      const csv = [
        "first_name,last_name,phone,national_id",
        "فيصل,الدوسري,+966506667788,1066677889",
      ].join("\n");

      await expect(
        callerA().importBreedersCsv({
          csv,
          locationId: locationBId, // Foreign location from Practice B
          dryRun: false,
        }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });

    it("rejects import of holding referencing a client belonging to Practice B", async () => {
      // Create client strictly in Practice B
      const [foreignClient] = await db
        .insert(clients)
        .values({
          practiceId: practiceBId,
          firstName: "سليمان",
          lastName: "الراجحي",
          phone: "+966501199887",
        })
        .returning();

      const csv = [
        "name,holding_number,client_id",
        `حيازة محظورة,HW-FORBIDDEN,${foreignClient!.id}`,
      ].join("\n");

      await expect(
        callerA().importHoldingsCsv({
          csv,
          dryRun: false,
        }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });

    it("rejects import of herd referencing a holding belonging to Practice B", async () => {
      // Create holding in Practice B
      const [clientB] = await db
        .select()
        .from(clients)
        .where(eq(clients.practiceId, practiceBId))
        .limit(1);

      const [foreignHolding] = await db
        .insert(holdings)
        .values({
          practiceId: practiceBId,
          clientId: clientB!.id,
          name: "مزرعة الخرج الخارجية",
          holdingNumber: "HW-B-FOREIGN",
        })
        .returning();

      const csv = [
        "name,species,holding_id",
        `قطيع غير مصرح,ovine,${foreignHolding!.id}`,
      ].join("\n");

      await expect(
        herdsCallerA().importHerdsCsv({
          csv,
          dryRun: false,
        }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });

    it("rejects import of opening counts referencing a herd belonging to Practice B", async () => {
      const [holdingB] = await db
        .select()
        .from(holdings)
        .where(eq(holdings.practiceId, practiceBId))
        .limit(1);

      const [foreignHerd] = await db
        .insert(herds)
        .values({
          practiceId: practiceBId,
          holdingId: holdingB!.id,
          clientId: holdingB!.clientId,
          name: "قطيع إبل أجنبي",
          species: "camelid",
        })
        .returning();

      const csv = [
        "herd_id,head_count",
        `${foreignHerd!.id},80`,
      ].join("\n");

      await expect(
        herdsCallerA().importOpeningCountsCsv({
          csv,
          dryRun: false,
        }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });
  });

  // =========================================================================
  // CRITERION 8: Small concrete test samples with expected row numbers
  // =========================================================================
  describe("8. Small concrete test samples with expected row numbers", () => {
    it("accurately indexes 1-based source data row positions in summaries and error reports", () => {
      // 4-row CSV (header line + 3 data rows):
      // Line 1: Header
      // Line 2 (Data row 1): Valid
      // Line 3 (Data row 2): Corrupted (Missing species)
      // Line 4 (Data row 3): Valid
      const concreteCsv = [
        "Name,Species,Count",
        "قطيع الصمان الأول,ovine,100",
        "قطيع نجد المجهول,,50",
        "قطيع الدهناء الثالث,camelid,30",
      ].join("\n");

      const parsed = csvToHerdRecords(concreteCsv);

      // Verify valid records and source row mapping
      expect(parsed.records).toHaveLength(2);
      expect(parsed.sourceRows).toEqual([1, 3]); // Data row 1 and data row 3

      // Verify error points to exact data row 2
      expect(parsed.errors).toHaveLength(1);
      expect(parsed.errors[0]).toContain("Row 2: species must be one of");

      // Test summarizeRowIssues
      const summary = summarizeRowIssues(parsed.errors);
      expect(summary.affectedRows).toBe(1);
      expect(summary.groups).toHaveLength(1);
      expect(summary.groups[0]!.rows).toEqual([2]);
      expect(summary.groups[0]!.count).toBe(1);
      expect(summary.groups[0]!.message).toContain("species must be one of");

      // Test remapRowIssues preserves data row index
      const remapped = remapRowIssues(["Row 1: Planner check."], parsed.sourceRows);
      expect(remapped).toEqual(["Row 1: Planner check."]);

      // Test chunkCsvText preserves correct row count and batching
      const chunkResult = chunkCsvText(concreteCsv, 2);
      expect(chunkResult.batchCount).toBe(2);
      expect(chunkResult.batches).toHaveLength(2);
      expect(chunkResult.totalRows).toBe(3);

      const parsedBatch1 = parseCsv(chunkResult.batches[0]!);
      expect(parsedBatch1.rows).toHaveLength(2);
      const parsedBatch2 = parseCsv(chunkResult.batches[1]!);
      expect(parsedBatch2.rows).toHaveLength(1);
    });

    it("verifies sample templates in templates.ts parse with 0 errors and have UTF-8 BOM", () => {
      const templateKeys = ["clients", "patients", "breeders", "holdings", "herds", "openingCounts"] as const;

      for (const key of templateKeys) {
        // Arabic Template
        const arTemplate = getCsvTemplate(key, "ar", { bom: true });
        expect(arTemplate.charCodeAt(0)).toBe(0xfeff);
        const parsedAr = parseCsv(arTemplate);
        expect(parsedAr.errors).toEqual([]);
        expect(parsedAr.rows.length).toBeGreaterThanOrEqual(1);

        // English Template
        const enTemplate = getCsvTemplate(key, "en", { bom: true });
        expect(enTemplate.charCodeAt(0)).toBe(0xfeff);
        const parsedEn = parseCsv(enTemplate);
        expect(parsedEn.errors).toEqual([]);
        expect(parsedEn.rows.length).toBeGreaterThanOrEqual(1);
      }
    });
  });
});
