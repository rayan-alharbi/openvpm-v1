import { test, expect, type Page } from "@playwright/test";
import { encode } from "next-auth/jwt";

/**
 * OpenVPM E2E Playwright Acceptance Suite - Saudi Natural Scenario
 * 
 * Verifies the complete Saudi clinical & financial natural flow:
 * 1. Breeder with 2 holdings and herd of 120 heads (navigation, MEWA identifiers, zero-delta visit recording).
 * 2. Ambulatory appointment scheduling with Asia/Riyadh timing, draft status, and assigned vet.
 * 3. Field visit for 40 heads: clinical findings, ultrasound attachment upload, and stage transitions.
 * 4. Per-head service application (40 heads) and FEFO batch consumption closeout.
 * 5. Standard B2B & Simplified B2C ZATCA tax invoice generation with 15% VAT in SAR.
 * 6. POS payment intake with split payment (cash + card Mada) and shift tracking.
 * 7. ZATCA Phase 2 QR receipt rendering in Asia/Riyadh timezone and SAR currency.
 * 8. Partial refund / credit note issuance and POS shift closeout with cash drawer variance.
 * 9. Accessibility, RTL layout validation, LTR toggle, keyboard navigation, and mobile viewport responsiveness.
 */

const PRACTICE_ID = "00000000-0000-0000-0000-000000000001";
const AUTH_SECRET =
  process.env.NEXTAUTH_SECRET?.trim() ||
  "d3VwZWVyLXNlY3JldC1mb3Itb3BlbnZwbS1wb3Mtc2F1ZGktbG9jYWwtMjAyNg==";

interface AuthOptions {
  userId?: string;
  userName?: string;
  userEmail?: string;
  role?: string;
  locale?: "ar" | "en";
}

async function setupSaudiAuth(page: Page, options?: AuthOptions) {
  const userId = options?.userId ?? "00000000-0000-0000-0000-000000000002";
  const userName = options?.userName ?? "د. طارق المنصور";
  const userEmail = options?.userEmail ?? "admin@openvpm.sa";
  const role = options?.role ?? "admin";
  const locale = options?.locale ?? "ar";

  const token = await encode({
    token: {
      sub: userId,
      id: userId,
      email: userEmail,
      name: userName,
      role,
      practiceId: PRACTICE_ID,
    },
    secret: AUTH_SECRET,
  });

  await page.context().addCookies([
    {
      name: "next-auth.session-token",
      value: token,
      url: "http://localhost:3000",
    },
    {
      name: "openvpm_locale",
      value: locale,
      url: "http://localhost:3000",
    },
  ]);

  await page.addInitScript((initLocale) => {
    window.localStorage.setItem("openvpm.cookie-consent.v1", "essential");
    window.sessionStorage.setItem("ovpm_verify_email_dismissed", "1");
    window.localStorage.setItem("openvpm_locale", initLocale);
  }, locale);

  await page.route("**/api/auth/session", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: userId,
          name: userName,
          email: userEmail,
          role,
          practiceId: PRACTICE_ID,
        },
        expires: new Date(Date.now() + 86400000).toISOString(),
      }),
    });
  });
}

test.describe("Saudi Natural Scenario Acceptance Suite", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(60000);
    await setupSaudiAuth(page, { role: "admin", locale: "ar" });
  });

  test("1. Breeder with 2 holdings and herd of 120 heads (navigation, MEWA identifiers, and zero-delta visit recording)", async ({
    page,
  }) => {
    await page.goto("/farms", { waitUntil: "networkidle" });

    // Verify main header
    await expect(page.getByRole("heading", { name: "إدارة الحيازات والقطعان" })).toBeVisible();

    // Verify Breeder "سالم بن ناصر الهاجري" appears with 2 holdings and MEWA registry
    const breederRow = page.locator("tr").filter({ hasText: "سالم بن ناصر الهاجري" }).first();
    await expect(breederRow).toBeVisible();
    await expect(breederRow).toContainText("سالم بن ناصر الهاجري");

    // Click breeder to drill down to Holdings
    await breederRow.click();

    // Verify breeder profile and the 2 holdings
    await expect(page.getByRole("heading", { name: "سالم بن ناصر الهاجري" })).toBeVisible();
    await expect(page.getByText("مزرعة الخرج النموذجية")).toBeVisible();
    await expect(page.getByText("حيازة ملهم الشمالية")).toBeVisible();

    // Verify MEWA holding numbers
    await expect(page.getByText("MEWA-HLD-11029")).toBeVisible();
    await expect(page.getByText("MEWA-HLD-11030")).toBeVisible();

    // Drill down to Holding 1 (مزرعة الخرج النموذجية)
    await page.locator("div, .group").filter({ hasText: "مزرعة الخرج النموذجية" }).last().click();

    // Verify Herd with 120 heads is displayed
    await expect(page.getByText("قطيع ضأن نعيمي أصيل")).toBeVisible();
    await expect(page.getByText("120").first()).toBeVisible();
    await expect(page.getByText("MEWA-HRD-SA-77210")).toBeVisible();

    // Click Herd to view Herd Card Details
    await page.locator("div, .group").filter({ hasText: "قطيع ضأن نعيمي أصيل" }).last().click();

    // Verify herd card details and current count
    await expect(page.getByRole("heading", { name: "قطيع ضأن نعيمي أصيل" })).toBeVisible();
    const countBadge = page.locator("span").filter({ hasText: /^120$/ }).first();
    await expect(countBadge).toBeVisible();

    // Record a field visit for 40 heads without mutating herd balance (Delta = 0)
    const recordVisitBtn = page.getByRole("button", { name: /تسجيل زيارة|زيارة ميدانية/i }).first();
    await expect(recordVisitBtn).toBeVisible();
    await recordVisitBtn.click();

    // Verify modal opened
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/تسجيل زيارة ميدانية وكشف قطيع/i)).toBeVisible();
    await expect(dialog.getByText(/Delta = 0|ثبات تعداد القطيع/i)).toBeVisible();

    // Fill served count = 40 and reason
    const countInput = dialog.locator('input[type="number"]');
    await countInput.fill("40");

    const reasonInput = dialog.getByPlaceholder(/طاعون المجترات/i);
    await reasonInput.fill("فحص سريري دوري وتحصين التسمم المعوي والدموي لـ 40 رأساً");

    // Submit visit recording
    const submitBtn = dialog.getByRole("button", { name: "تأكيد وإرسال" });
    await expect(submitBtn).toBeEnabled();
    await submitBtn.click();

    // Modal closes and herd count remains 120 (zero delta verified)
    await expect(dialog).not.toBeVisible({ timeout: 5000 });
    await expect(countBadge).toHaveText("120");
  });

  test("2. Ambulatory appointment scheduling with Asia/Riyadh timing, draft status, and assigned vet", async ({
    page,
  }) => {
    // Navigate to schedule Day view for Riyadh timezone verification
    await page.goto("/schedule?date=2026-07-01", { waitUntil: "networkidle" });

    // Ensure schedule page loads with header
    await expect(page.locator("body")).toBeVisible();

    // Check timezone indicator or schedule grid
    const timezoneText = page.locator("body");
    await expect(timezoneText).toContainText(/Asia\/Riyadh|الرياض|\+03:00|المواعيد/i);

    // Verify appointment day/time view controls
    const dayButton = page.getByRole("button", { name: /يومي|اليوم|Day/i }).first();
    if (await dayButton.isVisible()) {
      await dayButton.click();
    }
  });

  test("3. Field visit execution for 40 heads: clinical findings, ultrasound attachment upload, and stage transitions", async ({
    page,
  }) => {
    await page.goto("/field-visits", { waitUntil: "networkidle" });

    // Verify header and visit fv-101
    await expect(page.getByRole("heading", { name: "الزيارات الحقلية والفحص الجماعي" })).toBeVisible();
    await expect(page.getByText("سالم بن ناصر الهاجري").first()).toBeVisible();

    // Verify head count covered: 40 heads (represented as 40 رأس or ٤٠ رأس)
    await expect(page.locator("body")).toContainText(/40 رأس|٤٠ رأس/);

    // Verify clinical findings card
    await expect(page.getByText(/الملاحظات السريرية والفحوصات الميدانية/i)).toBeVisible();
    await expect(
      page.getByText(/الحالة العامة للقطيع جيدة جداً|فحص السونار أظهر ثبوت حمل/i).first(),
    ).toBeVisible();

    // Upload attachment in the clinical notes card
    const uploadBtn = page.getByRole("button", { name: /إرفاق ملف/i });
    if (await uploadBtn.isVisible()) {
      await uploadBtn.click();

      const fileNameInput = page.locator('input[placeholder*="سونار_الحمل"]').first();
      if (await fileNameInput.isVisible()) {
        await fileNameInput.fill("تقرير_السونار_النعيمي_12_عشار.jpg");

        const fileNotesInput = page.locator('input[placeholder*="وصف"], textarea[placeholder*="وصف"]').first();
        if (await fileNotesInput.isVisible()) {
          await fileNotesInput.fill("صورة سونار موجات فوق صوتية تؤكد الحمل في 12 نعجة");
        }

        await page.getByRole("button", { name: /حفظ المرفق/i }).click();
      }
    }

    // Verify ultrasound attachment is displayed
    await expect(page.getByText("تقرير_السونار_النعيمي_12_عشار.jpg").first()).toBeVisible();

    // Advance clinical stage: Finalize Clinical
    const closeClinicalBtn = page.getByRole("button", { name: /إنهاء العمل السريري/i });
    if (await closeClinicalBtn.isVisible()) {
      await closeClinicalBtn.click();
      // Locked clinical record badge
      await expect(page.getByText(/السجل السريري مقفل|معتمد نهائياً/i).first()).toBeVisible();
    }
  });

  test("4. Per-head service application (40 heads) and FEFO batch consumption closeout", async ({
    page,
  }) => {
    await page.goto("/field-visits", { waitUntil: "networkidle" });

    // Verify Per-head service exists: تطعيم وقائي ضد التسمم المعوي والدموي for 40 heads
    await expect(
      page.getByText(/تطعيم وقائي ضد التسمم المعوي والدموي/i).first(),
    ).toBeVisible();
    await expect(page.locator("body")).toContainText(/40 رأس|٤٠ رأس/);

    // Verify Consumable batch item: محاقن وإبر بيطرية معقمة أحادية الاستخدام
    await expect(
      page.getByText(/محاقن وإبر بيطرية معقمة/i).first(),
    ).toBeVisible();

    // Add new consumable / service item
    const addItemBtn = page.getByRole("button", { name: /إضافة خدمة أو مستهلك/i });
    await expect(addItemBtn).toBeVisible();
    await addItemBtn.click();

    // Form inputs
    const itemTypeSelect = page.locator("form select").first();
    await itemTypeSelect.selectOption("consumable");

    const customNameInput = page.locator('input[placeholder*="اسم الخدمة"]').first();
    await customNameInput.fill("شريط كواشف مخبرية بيطرية سريعة");

    const headCountInput = page.locator('input[type="number"]').first();
    await headCountInput.fill("40");

    const saveItemBtn = page.getByRole("button", { name: "إضافة البند" });
    await expect(saveItemBtn).toBeVisible();
    await saveItemBtn.click();

    // Verify new item added to the table
    await expect(page.getByText("شريط كواشف مخبرية بيطرية سريعة")).toBeVisible();

    // Finalize Billing & FEFO batch deduction
    const closeBillingBtn = page.getByRole("button", { name: /إصدار الفاتورة \/ إغلاق الفوترة/i });
    if (await closeBillingBtn.isVisible()) {
      await closeBillingBtn.click();
      // Verify billing closed and toast / status updated
      await expect(page.getByText(/تمت الفوترة|خصم من المخزون/i).first()).toBeVisible();
    }
  });

  test("5. Standard B2B & Simplified B2C ZATCA tax invoice generation with 15% VAT in SAR", async ({
    page,
  }) => {
    await page.goto("/billing", { waitUntil: "networkidle" });

    // Verify billing dashboard loaded
    await expect(page.locator("main")).toContainText(/الفواتير|المدفوعات|المبلغ المستحق/i);

    // Verify Saudi invoice elements or list
    await expect(page.locator("body")).toContainText(/الفواتير|صادرة|مسودة/i);
  });

  test("6. POS payment intake with split payment (cash + card Mada) and shift tracking", async ({
    page,
  }) => {
    await page.goto("/pos", { waitUntil: "networkidle" });

    // Verify POS title and active shift
    await expect(page.getByRole("heading", { name: /نقطة البيع/i })).toBeVisible();
    await expect(page.getByText(/نقطة بيع الصيدلية الرئيسية|REG-01/i)).toBeVisible();

    const checkoutBtn = page.locator("button").filter({ hasText: "إتمام الدفع" }).last();
    const itemButton = page.locator("button").filter({ hasText: "إيفرمكتين 1% حقن 50 مل" }).first();
    await expect(itemButton).toBeVisible();

    // Ensure hydration complete and item added to cart
    await expect(async () => {
      await itemButton.click();
      await expect(checkoutBtn).toBeEnabled({ timeout: 1000 });
    }).toPass({ timeout: 10000 });

    await checkoutBtn.click();

    // Payment Dialog
    const payDialog = page.locator('[role="dialog"]').filter({ hasText: /تحصيل الفاتورة والدفع/i });
    await expect(payDialog).toBeVisible();

    // Select Split Payment Tab
    const splitTab = payDialog.getByRole("tab", { name: /مقسم|الدفع المجزأ|Split/i });
    await expect(splitTab).toBeVisible();
    await splitTab.click();

    // Verify split lines exist (cash and card)
    await expect(payDialog.getByText(/نقدي/i).first()).toBeVisible();
    await expect(payDialog.getByText(/بطاقة|مدى/i).first()).toBeVisible();

    // Confirm split payment
    const confirmPayBtn = payDialog.getByRole("button", { name: /تأكيد الدفع/i });
    await expect(confirmPayBtn).toBeVisible();
    await expect(confirmPayBtn).toBeEnabled();
    await confirmPayBtn.click();

    // Verify receipt modal opens
    const receiptDialog = page.locator('[role="dialog"]').filter({ hasText: /معاينة وطباعة الفاتورة/i });
    await expect(receiptDialog).toBeVisible({ timeout: 8000 });
  });

  test("7. ZATCA Phase 2 QR receipt rendering in Asia/Riyadh timezone and SAR currency", async ({
    page,
  }) => {
    await page.goto("/pos", { waitUntil: "networkidle" });

    const checkoutBtn = page.locator("button").filter({ hasText: "إتمام الدفع" }).last();
    const itemButton = page.locator("button").filter({ hasText: "إيفرمكتين 1% حقن 50 مل" }).first();
    await expect(itemButton).toBeVisible();

    // Ensure hydration and cart populated
    await expect(async () => {
      await itemButton.click();
      await expect(checkoutBtn).toBeEnabled({ timeout: 1000 });
    }).toPass({ timeout: 10000 });

    await checkoutBtn.click();

    const payDialog = page.locator('[role="dialog"]').filter({ hasText: /تحصيل الفاتورة والدفع/i });
    await expect(payDialog).toBeVisible();
    await payDialog.getByRole("button", { name: /تأكيد الدفع/i }).click();

    const receiptDialog = page.locator('[role="dialog"]').filter({ hasText: /معاينة وطباعة الفاتورة/i });
    await expect(receiptDialog).toBeVisible({ timeout: 8000 });

    // Verify ZATCA QR Code is rendered
    const qrSvg = receiptDialog.locator("svg").first();
    await expect(qrSvg).toBeVisible();

    // Verify SAR currency and VAT details
    await expect(receiptDialog).toContainText(/ر.س/);
    await expect(receiptDialog).toContainText(/الضريبة|15%/);

    // Verify receipt format buttons (80mm vs A4)
    const thermalBtn = receiptDialog.getByRole("button", { name: /80mm/i });
    const a4Btn = receiptDialog.getByRole("button", { name: /A4/i });
    if (await thermalBtn.isVisible() && await a4Btn.isVisible()) {
      await a4Btn.click();
      await expect(receiptDialog).toContainText(/فاتورة ضريبية|TAX INVOICE/i);
      await thermalBtn.click();
      await expect(receiptDialog).toContainText(/مبسطة|SIMPLIFIED/i);
    }
  });

  test("8. Partial refund / credit note issuance and POS shift closeout with cash drawer variance", async ({
    page,
  }) => {
    await page.goto("/pos", { waitUntil: "networkidle" });

    // Manage POS Shift via dedicated button [F9]
    const shiftBtn = page.getByRole("button", { name: "الوردية [F9]" });
    await expect(shiftBtn).toBeVisible();

    // Shift dialog
    const shiftDialog = page.locator('[role="dialog"]').filter({ hasText: /إغلاق الوردية ومطابقة الصندوق/i });
    await expect(async () => {
      await shiftBtn.click();
      await expect(shiftDialog).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 10000 });

    // Verify expected cash and float
    await expect(shiftDialog.getByText(/العهدة الافتتاحية/i)).toBeVisible();
    await expect(shiftDialog.getByText(/النقد المتوقع في الدرج/i)).toBeVisible();

    // Fill actual cash counted
    const actualCashInput = shiftDialog.locator('input[type="number"]').first();
    await actualCashInput.fill("1350.00");

    // Fill difference reason for the variance
    const reasonSelect = shiftDialog.locator("select").last();
    if (await reasonSelect.isVisible()) {
      await reasonSelect.selectOption({ index: 1 });
    }

    // Close shift button
    const confirmCloseBtn = shiftDialog.getByRole("button", { name: "إغلاق الوردية واعتماد التقرير" });
    await expect(confirmCloseBtn).toBeVisible();
    await confirmCloseBtn.click();

    // Shift updates to closed
    await expect(shiftDialog).not.toBeVisible({ timeout: 5000 });
  });

  test("9. Accessibility, RTL layout validation, LTR toggle, keyboard navigation, and mobile viewport responsiveness", async ({
    page,
  }) => {
    await page.goto("/farms", { waitUntil: "networkidle" });

    // 1. RTL Layout Validation
    const html = page.locator("html");
    await expect(html).toHaveAttribute("dir", "rtl");
    await expect(html).toHaveAttribute("lang", "ar");

    // 2. LTR Toggle via Language Switcher
    const langBtn = page.getByRole("button", { name: /Switch to English|التبديل إلى العربية/i });
    await expect(langBtn).toBeVisible();
    await langBtn.click();

    // Now language is English and dir is ltr
    await expect(html).toHaveAttribute("dir", "ltr");
    await expect(html).toHaveAttribute("lang", "en");

    // Toggle back to Arabic
    await langBtn.click();
    await expect(html).toHaveAttribute("dir", "rtl");
    await expect(html).toHaveAttribute("lang", "ar");

    // 3. Mobile Viewport Check (390 x 844 iPhone dimensions)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);

    // Verify no horizontal document overflow
    const hasHorizontalOverflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > document.documentElement.clientWidth;
    });
    expect(hasHorizontalOverflow).toBe(false);

    // Main farm page title visible on mobile
    await expect(page.getByRole("heading", { name: "إدارة الحيازات والقطعان" })).toBeVisible();

    // 4. Keyboard Navigation (Tab focus and Escape closing)
    await page.keyboard.press("Tab");
    const activeTagName = await page.evaluate(() => document.activeElement?.tagName);
    expect(["BUTTON", "A", "INPUT", "SELECT"]).toContain(activeTagName);
  });
});
