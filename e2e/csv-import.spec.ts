import { test, expect, Page } from "@playwright/test";
import { encode } from "next-auth/jwt";
import * as fs from "node:fs";

const PRACTICE_ID = "00000000-0000-0000-0000-000000000001";
const LOCATION_ID = "00000000-0000-0000-0000-000000000002";
const AUTH_SECRET =
  process.env.NEXTAUTH_SECRET?.trim() ||
  "d3VwZWVyLXNlY3JldC1mb3Itb3BlbnZwbS1wb3Mtc2F1ZGktbG9jYWwtMjAyNg==";

async function setupSettingsDataMocks(
  page: Page,
  options?: {
    onImportDryRun?: (input: any) => any;
    onImportCommit?: (input: any) => any;
  }
) {
  const token = await encode({
    token: {
      sub: "usr-admin-1",
      id: "usr-admin-1",
      email: "admin@saudivet.example.com",
      name: "د. طارق المشرف",
      role: "admin",
      practiceId: PRACTICE_ID,
    },
    secret: AUTH_SECRET,
  });

  // Set auth cookies and local storage flags to bypass welcome dialogs
  await page.context().addCookies([
    {
      name: "next-auth.session-token",
      value: token,
      url: "http://localhost:3000",
    },
    {
      name: "openvpm_locale",
      value: "ar",
      url: "http://localhost:3000",
    },
  ]);

  await page.addInitScript(() => {
    window.localStorage.setItem("openvpm.cookie-consent.v1", "essential");
    window.sessionStorage.setItem("ovpm_verify_email_dismissed", "1");
    window.localStorage.setItem("openvpm_locale", "ar");
  });

  // Mock NextAuth session endpoint
  await page.route("**/api/auth/session", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "usr-admin-1",
          name: "د. طارق المشرف",
          email: "admin@saudivet.example.com",
          role: "admin",
          practiceId: PRACTICE_ID,
        },
        expires: new Date(Date.now() + 86400000).toISOString(),
      }),
    });
  });

  // Intercept and handle all tRPC calls
  await page.route("**/api/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;
    const isBatch = url.searchParams.get("batch") === "1";

    // 1. Data import mutations
    if (pathname.includes("data.importClientsCsv") || pathname.includes("data.importBreedersCsv")) {
      const postData = route.request().postDataJSON();
      const raw = postData?.[0] ?? postData;
      const input = raw && typeof raw === "object" && "json" in raw ? raw.json : raw;

      if (input?.dryRun) {
        let dryRunResult = options?.onImportDryRun?.(input);
        if (!dryRunResult) {
          // Default dry run response with >20 errors, formula injections, and multiline row issues
          const errors: string[] = [];
          for (let i = 2; i <= 26; i++) {
            errors.push(`Row ${i}: email is invalid.`);
          }
          errors.push("Row 27: First Name: Potential formula injection detected.");
          errors.push("Row 28: phone must be 10 digits.");
          errors.push("Row 29: First Name: Potential formula injection detected.");

          dryRunResult = {
            dryRun: true,
            previewToken: "mock-preview-token-clients-test",
            total: 30,
            willInsert: 1,
            willReconcile: 0,
            duplicates: 0,
            unmatchedClient: 0,
            errors,
          };
        }

        const payload = {
          result: {
            data: {
              json: dryRunResult,
            },
          },
        };

        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(isBatch ? [payload] : payload),
        });
        return;
      } else {
        // Commit call (dryRun: false) - should NOT happen during preflight/download
        options?.onImportCommit?.(input);
        const payload = {
          result: {
            data: {
              json: {
                imported: 1,
                reconciled: 0,
                errors: [],
              },
            },
          },
        };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(isBatch ? [payload] : payload),
        });
        return;
      }
    }

    // 2. Batch queries handler for Settings Page
    const queryParts = pathname.replace("/api/trpc/", "").split(",");
    const responses: any[] = [];

    for (const part of queryParts) {
      if (part.startsWith("settings.getPractice")) {
        responses.push({
          result: {
            data: {
              json: {
                id: PRACTICE_ID,
                name: "عيادة الرياض البيطرية",
                email: "admin@saudivet.example.com",
                phone: "0501234567",
                country: "SA",
                currency: "SAR",
                timezone: "Asia/Riyadh",
              },
            },
          },
        });
      } else if (part.startsWith("settings.deploymentNotices")) {
        responses.push({ result: { data: { json: [] } } });
      } else if (part.startsWith("settings.getMarketingEmailPreference")) {
        responses.push({ result: { data: { json: { optIn: false } } } });
      } else if (part.startsWith("settings.listLocations")) {
        responses.push({
          result: {
            data: {
              json: [
                {
                  id: LOCATION_ID,
                  name: "العيادة الرئيسية - الرياض",
                  isPrimary: true,
                },
              ],
            },
          },
        });
      } else if (part.startsWith("settings.listUsers")) {
        responses.push({
          result: {
            data: {
              json: [
                {
                  id: "usr-admin-1",
                  name: "د. طارق المشرف",
                  email: "admin@saudivet.example.com",
                  role: "admin",
                },
              ],
            },
          },
        });
      } else if (part.startsWith("settings.staffSignInLocks")) {
        responses.push({ result: { data: { json: [] } } });
      } else if (part.startsWith("settings.listAppointmentTypes")) {
        responses.push({ result: { data: { json: [] } } });
      } else if (part.startsWith("settings.listRooms")) {
        responses.push({ result: { data: { json: [] } } });
      } else if (part.startsWith("subscription.get")) {
        responses.push({
          result: {
            data: {
              json: { plan: "professional", status: "active", cancelAtPeriodEnd: false },
            },
          },
        });
      } else if (part.startsWith("billing.paymentAccountStatus")) {
        responses.push({
          result: {
            data: {
              json: { chargesEnabled: true, payoutsEnabled: true },
            },
          },
        });
      } else if (part.startsWith("settings.onboardingStatus")) {
        responses.push({
          result: {
            data: {
              json: {
                completedAt: "2026-01-01T00:00:00.000Z",
                establishedPractice: true,
                hasActiveSubscription: true,
              },
            },
          },
        });
      } else if (part.startsWith("settings.getOnboardingState")) {
        responses.push({
          result: {
            data: {
              json: {
                completed: true,
                journeyDismissed: true,
                step: 10,
              },
            },
          },
        });
      } else if (part.startsWith("settings.welcomeContext")) {
        responses.push({ result: { data: { json: { seen: true } } } });
      } else if (part.startsWith("settings.getAccountDeletionRequest")) {
        responses.push({ result: { data: { json: null } } });
      } else if (part.startsWith("wellness.listPlans")) {
        responses.push({ result: { data: { json: [] } } });
      } else if (part.startsWith("templates.list")) {
        responses.push({ result: { data: { json: [] } } });
      } else if (part.startsWith("agent.status")) {
        responses.push({ result: { data: { json: { available: false, enabled: false } } } });
      } else if (part.startsWith("data.export")) {
        responses.push({ result: { data: { json: [] } } });
      } else {
        responses.push({
          result: {
            data: {
              json: null,
            },
          },
        });
      }
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(responses),
    });
  });
}

test.describe("CSV Import Error Summary & Export E2E (#355)", () => {
  test.beforeEach(() => {
    test.setTimeout(45000);
  });

  test("Validates Arabic UTF-8 CSV, summarizes grouped errors, previews first 20 rows, downloads sanitized error CSV with UTF-8 BOM, and performs zero DB writes", async ({
    page,
  }) => {
    let dryRunCallCount = 0;
    let commitCallCount = 0;
    let dryRunPayload: any = null;

    await setupSettingsDataMocks(page, {
      onImportDryRun: (input) => {
        dryRunCallCount++;
        dryRunPayload = input;

        // Simulate 28 row issues across multiple groups:
        // 25 rows with invalid email (Rows 2..26)
        // 2 rows with Excel formula injection attempt (Rows 27, 29)
        // 1 row with phone number validation issue (Row 28)
        const errors: string[] = [];
        for (let i = 2; i <= 26; i++) {
          errors.push(`Row ${i}: email must be a valid email address.`);
        }
        errors.push("Row 27: First Name: Potential formula injection detected.");
        errors.push("Row 28: phone must be 10 digits.");
        errors.push("Row 29: First Name: Potential formula injection detected.");

        return {
          dryRun: true,
          previewToken: "mock-preview-token-clients-12345",
          total: 30,
          willInsert: 1, // Row 1 is valid
          willReconcile: 0,
          duplicates: 0,
          unmatchedClient: 0,
          errors,
        };
      },
      onImportCommit: () => {
        commitCallCount++;
      },
    });

    // Navigate to Settings page
    await page.goto("/settings", { waitUntil: "domcontentloaded" });

    // Switch to Data tab
    const dataTabBtn = page.getByRole("button", { name: /Data|البيانات/i });
    await expect(dataTabBtn).toBeVisible({ timeout: 10000 });
    await dataTabBtn.click();

    // Select source system first to enable import mode buttons
    const sourceBtn = page.getByRole("button", { name: /Another system or spreadsheet/i });
    await expect(sourceBtn).toBeVisible({ timeout: 10000 });
    await sourceBtn.click();

    // Select Clients import mode
    const clientsBtn = page.getByRole("button", { name: /Clients \(العملاء\)/i });
    await expect(clientsBtn).toBeVisible({ timeout: 10000 });
    await clientsBtn.click();

    // Build sample Arabic UTF-8 CSV with:
    // - Valid row 1 with multiline quoted notes
    // - 25 rows with email issues (rows 2..26)
    // - Row 27 with formula injection `=cmd|' /C calc'!A0`
    // - Row 28 with invalid phone
    // - Row 29 with formula injection `+966500000000`
    // - Row 30 with multiline notes and formula `@danger`
    let csvContent = "firstName,lastName,email,phone,notes\r\n";
    csvContent += 'سعد,الغامدي,saad@example.com,0501234567,"ملاحظات المربي:\nتحصين دوري للإبل"\r\n'; // Row 1 (valid)

    for (let r = 2; r <= 26; r++) {
      csvContent += `عميل_${r},سعودي,invalid-email-${r},0551112233,ملاحظة عادية\r\n`;
    }
    csvContent += "=cmd|' /C calc'!A0,العتيبي,formula1@example.com,0559998877,حقن معادلة اكسل\r\n"; // Row 27
    csvContent += 'فهد,الشمري,fahad@example.com,123,"ملاحظة المربي:\nتحصين دوري للإبل"\r\n'; // Row 28
    csvContent += "+SUM(A1:A10),القحطاني,formula2@example.com,0553334455,اختبار معادلة الجمع\r\n"; // Row 29
    csvContent += "عميل_30,سعودي,valid@example.com,0554445566,ملاحظة عادية\r\n"; // Row 30

    // Feed file into hidden file input
    const fileInput = page.locator('input[type="file"][accept=".csv"]');
    await fileInput.setInputFiles({
      name: "saudi_clients_utf8_multiline.csv",
      mimeType: "text/csv;charset=utf-8",
      buffer: Buffer.from("\uFEFF" + csvContent, "utf-8"),
    });

    // 1. Verify Dry-run preview displays correctly
    await expect(page.getByText("Dry run complete")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("No data has been saved to the database yet.")).toBeVisible();

    // Verify dry-run mutation was called with dryRun: true
    expect(dryRunCallCount).toBe(1);
    expect(dryRunPayload.dryRun).toBe(true);

    // 2. Verify ImportRowIssues UI error grouping
    const issuesSection = page.locator("section[aria-label='Import issues to review']");
    await expect(issuesSection).toBeVisible();

    // 28 total affected rows to review
    await expect(issuesSection.getByText(/28 data rows to review/i)).toBeVisible();

    // Grouping by field and reason: Email group contains 25 rows
    await expect(issuesSection.getByText("Email (البريد)").first()).toBeVisible();
    await expect(issuesSection.getByText("25 rows")).toBeVisible();

    // Preview shows first 20 row badges
    await expect(issuesSection.getByRole("button", { name: "Row 2", exact: true })).toBeVisible();
    await expect(issuesSection.getByRole("button", { name: "Row 20", exact: true })).toBeVisible();
    await expect(issuesSection.getByRole("button", { name: "Row 21", exact: true })).toBeVisible();

    // Row badge count is capped at 20, showing "and 5 more..."
    await expect(issuesSection.getByText("and 5 more...")).toBeVisible();

    // 3. Test interactive inspection modal on a row badge
    const row2Badge = issuesSection.getByRole("button", { name: "Row 2", exact: true });
    await row2Badge.click();

    const inspectionDialog = page.getByRole("dialog");
    await expect(inspectionDialog).toBeVisible({ timeout: 5000 });
    await expect(inspectionDialog.getByText("CSV Line 3")).toBeVisible(); // Line 3 in source file (Row 2 data)
    await expect(inspectionDialog.getByText("invalid-email-2")).toBeVisible();

    // Close inspection dialog via keyboard Escape
    await page.keyboard.press("Escape");
    await expect(inspectionDialog).not.toBeVisible();

    // 4. Test Error CSV Download
    const downloadBtn = issuesSection.getByRole("button", { name: /Download Errors CSV/i });
    await expect(downloadBtn).toBeVisible();

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      downloadBtn.click(),
    ]);

    expect(download.suggestedFilename()).toBe("openvpm-import-errors.csv");
    const downloadPath = await download.path();
    expect(downloadPath).not.toBeNull();

    const downloadedBytes = fs.readFileSync(downloadPath!);
    const downloadedText = downloadedBytes.toString("utf-8");

    // Check 4A: UTF-8 BOM present at byte 0 (0xEF, 0xBB, 0xBF)
    expect(downloadedBytes[0]).toBe(0xef);
    expect(downloadedBytes[1]).toBe(0xbb);
    expect(downloadedBytes[2]).toBe(0xbf);
    expect(downloadedText.charCodeAt(0)).toBe(0xfeff);

    // Check 4B: Required columns present in header
    expect(downloadedText).toContain("Row Number,Field,Error Reason,firstName,lastName,email,phone,notes");

    // Check 4C: Row numbers match 1:1 between preview and downloaded CSV
    // Row 1 (valid) must NOT be in the error file
    expect(downloadedText).not.toMatch(/^1,/m);
    // Row 2 to 29 must be present
    expect(downloadedText).toMatch(/^2,.*invalid-email-2/m);
    expect(downloadedText).toMatch(/^26,.*invalid-email-26/m);
    expect(downloadedText).toMatch(/^28,.*123/m);

    // Check 4D: Excel CSV formula injection safety
    // Row 27 formula `=cmd|' /C calc'!A0` MUST be sanitized with leading single quote: `'=cmd`
    expect(downloadedText).toContain("'=cmd|' /C calc'!A0");
    // Row 29 formula `+SUM(...)` is sanitized with leading single quote: `'+SUM(...)`
    expect(downloadedText).toContain("'+SUM(A1:A10)");

    // Check 4E: Multiline notes preserved in error rows
    expect(downloadedText).toContain("ملاحظة المربي:\nتحصين دوري للإبل");

    // 5. Check Zero Database Writes:
    // Verify that NO commit mutation was called
    expect(commitCallCount).toBe(0);
  });
});
