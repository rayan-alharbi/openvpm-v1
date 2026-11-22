import { test, expect, type Page } from "@playwright/test";
import { encode } from "next-auth/jwt";

/**
 * OpenVPM E2E Playwright RBAC Smoke Suite - Saudi Clinic Roles
 *
 * Verifies role-based access control (RBAC), segregation of duties,
 * and accessibility across Saudi clinical personas:
 * 1. Lab Technician (technician): Access to /lab-results & /lab-orders granted;
 *    segregation from /controlled-substances and billing management verified.
 * 2. Front Desk / Receptionist (front_desk): Access to /schedule, /farms,
 *    /field-visits, and /billing granted; segregation from /controlled-substances verified.
 * 3. Cashier / Staff: Access to /pos and ZATCA payment intake granted;
 *    segregation from admin practice configuration /settings verified.
 * 4. Accessibility, RTL layout, and responsive mobile smoke across role views.
 */

const PRACTICE_ID = "00000000-0000-0000-0000-000000000001";
const AUTH_SECRET =
  process.env.NEXTAUTH_SECRET?.trim() ||
  "d3VwZWVyLXNlY3JldC1mb3Itb3BlbnZwbS1wb3Mtc2F1ZGktbG9jYWwtMjAyNg==";

interface AuthOptions {
  userId?: string;
  userName?: string;
  userEmail?: string;
  role: "admin" | "veterinarian" | "technician" | "front_desk" | "viewer";
  locale?: "ar" | "en";
}

async function setupRbacAuth(page: Page, options: AuthOptions) {
  const userId =
    options.userId ??
    (options.role === "technician"
      ? "00000000-0000-0000-0000-000000000004"
      : options.role === "front_desk"
        ? "00000000-0000-0000-0000-000000000003"
        : options.role === "veterinarian"
          ? "00000000-0000-0000-0000-000000000005"
          : "00000000-0000-0000-0000-000000000002");
  const userName =
    options.userName ??
    (options.role === "technician"
      ? "أحمد الفني (مختبر)"
      : options.role === "front_desk"
        ? "سارة العتيبي (استقبال)"
        : options.role === "veterinarian"
          ? "د. فهد الدوسري (بيطري)"
          : "د. طارق المنصور");
  const userEmail = options.userEmail ?? `${options.role}@openvpm.sa`;
  const role = options.role;
  const locale = options.locale ?? "ar";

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

test.describe("Saudi RBAC Smoke Suite", () => {
  test.beforeEach(() => {
    test.setTimeout(60000);
  });

  test("1. Lab Technician (technician) - Access to /lab-results granted; /controlled-substances denied; billing restricted", async ({
    page,
  }) => {
    await setupRbacAuth(page, {
      role: "technician",
      userName: "أحمد الفني (مختبر)",
    });

    // 1. Can access /lab-results
    await page.goto("/lab-results", { waitUntil: "domcontentloaded" });
    await expect(page.locator("body")).toContainText(/نتائج المختبر|Lab Inbox|المختبر/i);

    // Sidebar should display Lab Inbox link
    const labLink = page.getByRole("link", { name: /نتائج المختبر|Lab Inbox/i }).first();
    await expect(labLink).toBeVisible();

    // Sidebar should NOT display /controlled-substances link for technician
    const controlledLink = page.getByRole("link", { name: /الأدوية المراقبة|Controlled Substances/i });
    await expect(controlledLink).not.toBeVisible();

    // 2. Direct navigation to /controlled-substances renders restriction
    await page.goto("/controlled-substances", { waitUntil: "domcontentloaded" });
    await expect(page.getByText(/Controlled substance log is restricted|سجل الأدوية المراقبة مقيد/i)).toBeVisible({ timeout: 15000 });

    // 3. Navigation to /billing: Technician cannot manage billing (no New Invoice creation)
    await page.goto("/billing", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: /الفواتير والمدفوعات|Billing/i }).first()).toBeVisible();
    const createInvoiceBtn = page.getByRole("button", { name: /إصدار فاتورة جديدة|Create Invoice/i });
    await expect(createInvoiceBtn).not.toBeVisible();
  });

  test("2. Front Desk / Receptionist (front_desk) - Access to /schedule, /farms & /billing granted; /controlled-substances denied", async ({
    page,
  }) => {
    await setupRbacAuth(page, {
      role: "front_desk",
      userName: "سارة العتيبي (استقبال)",
    });

    // 1. Can access /schedule
    await page.goto("/schedule", { waitUntil: "domcontentloaded" });
    await expect(page.locator("body")).toContainText(/الجدول والمواعيد|Schedule/i);

    // 2. Can access /farms (Holdings & Herds)
    await page.goto("/farms", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: /إدارة الحيازات والقطعان|Holdings & Herds/i })).toBeVisible();

    // 3. Can access /billing with billing management permissions
    await page.goto("/billing", { waitUntil: "domcontentloaded" });
    await expect(page.locator("main")).toContainText(/الفواتير والمدفوعات|Billing/i);

    // 4. Direct navigation to /controlled-substances renders restriction
    await page.goto("/controlled-substances", { waitUntil: "domcontentloaded" });
    await expect(page.getByText(/Controlled substance log is restricted|سجل الأدوية المراقبة مقيد/i)).toBeVisible({ timeout: 15000 });

    // 5. Direct navigation to /settings shows access denied
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: /Access Denied/i })).toBeVisible({ timeout: 15000 });
  });

  test("3. Cashier / Staff - Access to /pos and ZATCA payment intake granted; /settings denied", async ({
    page,
  }) => {
    page.on("console", (msg) => console.log("PAGE LOG:", msg.text()));
    page.on("response", async (res) => {
      if (res.url().includes("trpc") || res.status() >= 400) {
        console.log(`RESPONSE [${res.status()}] ${res.url()}`);
        if (res.status() >= 400 || res.url().includes("openShift")) {
          try {
            console.log("BODY:", await res.text());
          } catch {}
        }
      }
    });

    await setupRbacAuth(page, {
      role: "front_desk", // Front desk acts as cashier in clinic POS
      userName: "كاشير الصيدلية المناوب",
    });

    await page.goto("/pos", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: /نقطة البيع \(POS\)/i })).toBeVisible();

    // Cart and payment buttons visible
    const checkoutBtn = page.locator("button").filter({ hasText: "إتمام الدفع" }).last();
    const itemButton = page.locator("button").filter({ hasText: "إيفرمكتين 1% حقن 50 مل" }).first();
    await expect(itemButton).toBeVisible();

    // Ensure item added to cart
    await expect(async () => {
      await itemButton.click();
      await expect(checkoutBtn).toBeEnabled({ timeout: 1000 });
    }).toPass({ timeout: 10000 });

    // If shift is closed, cashier opens the shift first
    const openShiftBtn = page.getByRole("button", { name: /لا توجد وردية مفتوحة|افتح وردية/i });
    if (await openShiftBtn.isVisible()) {
      await openShiftBtn.click();
      const openShiftDialog = page.locator('[role="dialog"]').filter({ hasText: /فتح وردية بيع جديدة/i });
      await expect(openShiftDialog).toBeVisible();
      await openShiftDialog.getByRole("button", { name: /تأكيد وفتح الوردية/i }).click();
      await expect(openShiftDialog).not.toBeVisible({ timeout: 15000 });
    }

    await checkoutBtn.click();

    const openShiftDialog = page.locator('[role="dialog"]').filter({ hasText: /فتح وردية بيع جديدة/i });
    if (await openShiftDialog.isVisible()) {
      await openShiftDialog.getByRole("button", { name: /تأكيد وفتح الوردية/i }).click();
      await expect(openShiftDialog).not.toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
    }

    // Payment Dialog appears
    const payDialog = page.locator('[role="dialog"]').filter({ hasText: /تحصيل الفاتورة والدفع/i });
    await expect(payDialog).toBeVisible({ timeout: 15000 });

    // Confirm payment and check receipt preview with ZATCA QR
    await payDialog.getByRole("button", { name: /تأكيد الدفع/i }).click();
    const receiptDialog = page.locator('[role="dialog"]').filter({ hasText: /معاينة وطباعة الفاتورة/i });
    await expect(receiptDialog).toBeVisible({ timeout: 15000 });
    await expect(receiptDialog.locator("svg").first()).toBeVisible();

    // Direct navigation to admin settings is blocked
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: /Access Denied/i })).toBeVisible();
  });

  test("4. Accessibility, RTL layout, and responsive mobile smoke across role views", async ({
    page,
  }) => {
    await setupRbacAuth(page, {
      role: "technician",
      locale: "ar",
    });

    await page.goto("/lab-results", { waitUntil: "domcontentloaded" });

    // RTL verification
    const html = page.locator("html");
    await expect(html).toHaveAttribute("dir", "rtl");
    await expect(html).toHaveAttribute("lang", "ar");

    // Responsive mobile viewport (iPhone 390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);

    const hasHorizontalOverflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > document.documentElement.clientWidth;
    });
    expect(hasHorizontalOverflow).toBe(false);

    // Keyboard navigation focus check
    await page.keyboard.press("Tab");
    const activeTagName = await page.evaluate(() => document.activeElement?.tagName);
    expect(["BUTTON", "A", "INPUT", "SELECT"]).toContain(activeTagName);
  });
});
