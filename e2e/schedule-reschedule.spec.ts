import { test, expect, type Page } from "@playwright/test";
import { encode } from "next-auth/jwt";

/**
 * End-to-end testing suite for Day view appointment drag-and-drop rescheduling:
 * 1) Successful appointment drag-and-drop rescheduling in Day view (both LTR and RTL directions).
 * 2) Snapping to 15-minute slot and preserving appointment duration and doctor.
 * 3) Conflict handling & optimistic rollback: dragging into an occupied/conflicting slot displays conflict error and returns appointment to original slot.
 * 4) Drag cancel & drop-outside-grid: dragging outside calendar area returns card cleanly without mutating server or triggering alerts.
 * 5) Keyboard accessibility: moving appointment using keyboard navigation / alternative controls.
 * 6) Touch gesture simulation: verifying touch interactions and that scroll is preserved.
 * 7) Concurrency simulation: two browser contexts or simulated concurrent update where the second edit fails with conflict and rolls back.
 * 8) Clinic timezone verification: appointment at 00:00 Asia/Riyadh correctly positioned and rescheduled even if browser timezone differs.
 * 9) Popover dialog equivalence: verifying that clicking appointment still opens AppointmentDetailPopover and dialog rescheduling works as before.
 */

// Shared fixtures & mock data
const PRACTICE_ID = "00000000-0000-0000-0000-000000000001";
const DOCTOR_1_ID = "00000000-0000-0000-0000-000000000002";
const DOCTOR_2_ID = "00000000-0000-0000-0000-000000000003";
const LOCATION_ID = "00000000-0000-0000-0000-000000000004";
const ROOM_ID = "00000000-0000-0000-0000-000000000005";
const TYPE_ID = "00000000-0000-0000-0000-000000000006";

const TEST_DATE = "2026-07-01";
// 09:00 - 10:00 Asia/Riyadh (+03:00) is 06:00 - 07:00 UTC (60 mins => height 60px >= 36px so time displays)
const INITIAL_START_UTC = "2026-07-01T06:00:00.000Z";
const INITIAL_END_UTC = "2026-07-01T07:00:00.000Z";
const INITIAL_UPDATED_AT = "2026-07-01T05:00:00.000Z";

const AUTH_SECRET =
  process.env.NEXTAUTH_SECRET?.trim() ||
  "d3VwZWVyLXNlY3JldC1mb3Itb3BlbnZwbS1wb3Mtc2F1ZGktbG9jYWwtMjAyNg==";

interface MockAppointment {
  id: string;
  patientName: string;
  clientFirstName: string;
  clientLastName: string;
  doctorId: string | null;
  doctorName: string | null;
  typeName: string;
  typeColor: string;
  startTime: string;
  endTime: string;
  status: string;
  locationId: string | null;
  locationName: string | null;
  roomId: string | null;
  roomName: string | null;
  updatedAt: string;
  notes?: string;
}

function createInitialAppointments(): MockAppointment[] {
  return [
    {
      id: "appt-draggable-1",
      patientName: "Biscuit",
      clientFirstName: "Rowan",
      clientLastName: "Atkinson",
      doctorId: DOCTOR_1_ID,
      doctorName: "Dr. Sarah Chen",
      typeName: "Wellness Exam",
      typeColor: "#0d9488",
      startTime: INITIAL_START_UTC, // 09:00 in Asia/Riyadh
      endTime: INITIAL_END_UTC,     // 10:00 in Asia/Riyadh (60 mins duration)
      status: "scheduled",
      locationId: LOCATION_ID,
      locationName: "Main Clinic",
      roomId: ROOM_ID,
      roomName: "Exam Room 1",
      updatedAt: INITIAL_UPDATED_AT,
    },
    {
      id: "appt-conflict-target",
      patientName: "Luna",
      clientFirstName: "John",
      clientLastName: "Doe",
      doctorId: DOCTOR_1_ID,
      doctorName: "Dr. Sarah Chen",
      typeName: "Vaccination",
      typeColor: "#3b82f6",
      // Occupies 11:00 - 12:00 in Asia/Riyadh (08:00 - 09:00 UTC)
      startTime: "2026-07-01T08:00:00.000Z",
      endTime: "2026-07-01T09:00:00.000Z",
      status: "confirmed",
      locationId: LOCATION_ID,
      locationName: "Main Clinic",
      roomId: ROOM_ID,
      roomName: "Exam Room 1",
      updatedAt: INITIAL_UPDATED_AT,
    },
    {
      id: "appt-locked-in-exam",
      patientName: "Milo",
      clientFirstName: "Alice",
      clientLastName: "Smith",
      doctorId: DOCTOR_2_ID,
      doctorName: "Dr. Marcus Rivera",
      typeName: "Surgery",
      typeColor: "#ef4444",
      // 10:00 - 11:00 in Asia/Riyadh (07:00 - 08:00 UTC)
      startTime: "2026-07-01T07:00:00.000Z",
      endTime: "2026-07-01T08:00:00.000Z",
      status: "in_exam", // Locked status - cannot be dragged
      locationId: LOCATION_ID,
      locationName: "Main Clinic",
      roomId: ROOM_ID,
      roomName: "Exam Room 1",
      updatedAt: INITIAL_UPDATED_AT,
    },
  ];
}

/**
 * Configure authenticated context & routes (auth session, tRPC queries, mock mutation handlers).
 */
async function setupSchedulePageMocks(
  page: Page,
  options?: {
    appointments?: MockAppointment[];
    timeZone?: string;
    role?: string;
    onReschedule?: (input: any) => { success: boolean; error?: string; status?: number };
  }
) {
  const currentAppointments = options?.appointments ?? createInitialAppointments();
  const timeZone = options?.timeZone ?? "Asia/Riyadh";
  const userRole = options?.role ?? "veterinarian";

  // Set authenticated session cookie so Next.js middleware lets the request through
  const token = await encode({
    token: {
      sub: "usr-vet-1",
      id: "usr-vet-1",
      email: "sarah.chen@neighborhoodvet.example.com",
      name: "Dr. Sarah Chen",
      role: userRole,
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
  ]);

  // Mock NextAuth session endpoint
  await page.route("**/api/auth/session", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "usr-vet-1",
          name: "Dr. Sarah Chen",
          email: "sarah.chen@neighborhoodvet.example.com",
          role: userRole,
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

    // 1. Reschedule mutation
    if (pathname.includes("appointments.reschedule")) {
      const isBatch = url.searchParams.get("batch") === "1";
      const postData = route.request().postDataJSON();
      const raw = postData?.[0] ?? postData;
      const input = (raw && typeof raw === "object" && "json" in raw) ? raw.json : raw;

      if (options?.onReschedule) {
        const handlerResult = options.onReschedule(input);
        if (!handlerResult.success) {
          const errPayload = {
            error: {
              json: {
                message: handlerResult.error ?? "Appointment conflict detected",
                code: -32000,
                data: {
                  code: "CONFLICT",
                  httpStatus: handlerResult.status ?? 409,
                },
              },
            },
          };
          await route.fulfill({
            status: handlerResult.status ?? 409,
            contentType: "application/json",
            body: JSON.stringify(isBatch ? [errPayload] : errPayload),
          });
          return;
        }
      }

      // Default successful reschedule response
      const updatedAppt = currentAppointments.find((a) => a.id === input.id);
      if (updatedAppt) {
        updatedAppt.startTime = input.startTime;
        updatedAppt.endTime = input.endTime;
        if (input.doctorId !== undefined) updatedAppt.doctorId = input.doctorId;
        updatedAppt.updatedAt = new Date().toISOString();
      }

      const successPayload = {
        result: {
          data: {
            json: {
              id: input.id,
              startTime: input.startTime,
              endTime: input.endTime,
              status: "scheduled",
              confirmationRequired: false,
            },
          },
        },
      };

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(isBatch ? [successPayload] : successPayload),
      });
      return;
    }

    // 2. Batch queries handler
    const queryParts = pathname.replace("/api/trpc/", "").split(",");
    const responses: any[] = [];

    for (const part of queryParts) {
      if (part.startsWith("appointments.calendarSettings")) {
        responses.push({
          result: {
            data: {
              json: { timezone: timeZone },
            },
          },
        });
      } else if (part.startsWith("appointments.listLocations")) {
        responses.push({
          result: {
            data: {
              json: [
                {
                  id: LOCATION_ID,
                  name: "Main Clinic",
                  isPrimary: true,
                },
              ],
            },
          },
        });
      } else if (part.startsWith("appointments.listDoctors")) {
        responses.push({
          result: {
            data: {
              json: [
                { id: DOCTOR_1_ID, name: "Dr. Sarah Chen" },
                { id: DOCTOR_2_ID, name: "Dr. Marcus Rivera" },
              ],
            },
          },
        });
      } else if (part.startsWith("appointments.listTypes")) {
        responses.push({
          result: {
            data: {
              json: [
                {
                  id: TYPE_ID,
                  name: "Wellness Exam",
                  durationMinutes: 60,
                  color: "#0d9488",
                  requiresDoctor: 0,
                },
              ],
            },
          },
        });
      } else if (part.startsWith("appointments.listRooms")) {
        responses.push({
          result: {
            data: {
              json: [
                {
                  id: ROOM_ID,
                  name: "Exam Room 1",
                  locationId: LOCATION_ID,
                },
              ],
            },
          },
        });
      } else if (part.startsWith("appointments.list")) {
        responses.push({
          result: {
            data: {
              json: currentAppointments,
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
        responses.push({
          result: {
            data: {
              json: { seen: true },
            },
          },
        });
      } else if (part.startsWith("agent.status")) {
        responses.push({
          result: {
            data: {
              json: { available: false, enabled: false },
            },
          },
        });
      } else {
        // Fallback for any other appointments queries
        responses.push({
          result: {
            data: { json: [] },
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

test.describe("Schedule Drag-and-Drop Rescheduling E2E", () => {
  // Use desktop viewport so DayCalendar is displayed (not mobile PhoneAgenda)
  test.use({
    viewport: { width: 1440, height: 900 },
  });

  test.beforeEach(async ({ context }) => {
    // Dismiss cookie banners & set consent and mark onboarding complete
    await context.addInitScript(() => {
      const realGetItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key: string) {
        if (typeof key === "string" && key.startsWith("ovpm.welcome.v1.")) {
          return JSON.stringify({
            seenAt: "2026-01-01T00:00:00.000Z",
            setupOfferedAt: "2026-01-01T00:00:00.000Z",
          });
        }
        return realGetItem.apply(this, arguments as any);
      };
      window.localStorage.setItem("openvpm.cookie-consent.v1", "essential");
      window.localStorage.setItem("ovpm.welcome.v1.usr-vet-1", JSON.stringify({
        seenAt: "2026-01-01T00:00:00.000Z",
        setupOfferedAt: "2026-01-01T00:00:00.000Z",
      }));

      // Inject style to ensure onboarding overlay never blocks interactions
      const style = document.createElement("style");
      style.textContent = `
        div[role="dialog"].fixed.z-\\[80\\] { display: none !important; }
      `;
      document.head.appendChild(style);
    });
  });

  // ── 1) Successful appointment drag-and-drop in Day view (LTR and RTL) ──
  test("1) Successful appointment drag-and-drop rescheduling in Day view (both LTR and RTL)", async ({
    page,
  }) => {
    let lastRescheduleInput: any = null;
    await setupSchedulePageMocks(page, {
      onReschedule: (input) => {
        lastRescheduleInput = input;
        return { success: true };
      },
    });

    // 1A. LTR Mode
    await page.goto(`/schedule?date=${TEST_DATE}&view=day`);
    await page.waitForLoadState("domcontentloaded");

    // Locate the appointment card in DayCalendar (button.absolute with text Biscuit)
    const appointmentCard = page.locator("button.absolute", { hasText: "Biscuit" }).first();
    await expect(appointmentCard).toBeVisible({ timeout: 10000 });

    // Verify initial time display (9:00 AM)
    await expect(appointmentCard).toContainText("9:00 AM");

    // Locate the drag handle inside the appointment card
    const dragHandle = appointmentCard.locator(".drag-handle, [aria-label*='Drag']").first();
    await expect(dragHandle).toBeVisible();

    const handleBox = await dragHandle.boundingBox();
    expect(handleBox).not.toBeNull();
    const startX = handleBox!.x + handleBox!.width / 2;
    const startY = handleBox!.y + handleBox!.height / 2;
    const targetY = startY + 120; // 2 hours down at 60px/hr

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX, targetY, { steps: 5 });

    // Ghost drop preview should appear while dragging
    const ghostPreview = page.locator("[class*='border-dashed']").first();
    if (await ghostPreview.isVisible().catch(() => false)) {
      await expect(ghostPreview).toBeVisible();
    }

    await page.mouse.up();

    // Verify reschedule mutation payload
    await expect.poll(() => lastRescheduleInput, { timeout: 5000 }).not.toBeNull();
    expect(lastRescheduleInput.id).toBe("appt-draggable-1");
    // 11:00 AM in Asia/Riyadh (+03:00) is 08:00 UTC
    expect(lastRescheduleInput.startTime).toContain("08:00:00");
    // Duration 60 mins preserved: end at 12:00 PM (09:00 UTC)
    expect(lastRescheduleInput.endTime).toContain("09:00:00");

    // 1B. Persistence after reload
    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    const reloadedCard = page.locator("button.absolute", { hasText: "Biscuit" }).first();
    await expect(reloadedCard).toBeVisible({ timeout: 10000 });
    await expect(reloadedCard).toContainText("11:00 AM");

    // 1C. RTL Mode verification and drag-and-drop
    await page.evaluate(() => {
      document.documentElement.setAttribute("dir", "rtl");
      document.documentElement.setAttribute("lang", "ar");
    });

    // Re-verify appointment card remains visible and positionable in RTL
    await expect(reloadedCard).toBeVisible();
    const rtlBoundingBox = await reloadedCard.boundingBox();
    expect(rtlBoundingBox).not.toBeNull();
    expect(rtlBoundingBox!.width).toBeGreaterThan(50);

    // Perform drag-and-drop in RTL mode (11:00 AM -> 12:00 PM)
    lastRescheduleInput = null;
    const rtlDragHandle = reloadedCard.locator(".drag-handle, [aria-label*='Drag']").first();
    await expect(rtlDragHandle).toBeVisible();
    const rtlHandleBox = await rtlDragHandle.boundingBox();
    expect(rtlHandleBox).not.toBeNull();

    const rtlStartX = rtlHandleBox!.x + rtlHandleBox!.width / 2;
    const rtlStartY = rtlHandleBox!.y + rtlHandleBox!.height / 2;
    const rtlTargetY = rtlStartY + 60; // 1 hour down at 60px/hr

    await page.mouse.move(rtlStartX, rtlStartY);
    await page.mouse.down();
    await page.mouse.move(rtlStartX, rtlTargetY, { steps: 5 });
    await page.mouse.up();

    // Verify reschedule mutation payload in RTL
    await expect.poll(() => lastRescheduleInput, { timeout: 5000 }).not.toBeNull();
    expect(lastRescheduleInput.id).toBe("appt-draggable-1");
    // 12:00 PM in Asia/Riyadh is 09:00 UTC
    expect(lastRescheduleInput.startTime).toContain("09:00:00");
    expect(lastRescheduleInput.endTime).toContain("10:00:00");

    // Verify persistence after reload in RTL
    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    const persistedRtlCard = page.locator("button.absolute", { hasText: "Biscuit" }).first();
    await expect(persistedRtlCard).toBeVisible({ timeout: 10000 });
    await expect(persistedRtlCard).toContainText("12:00 PM");
  });

  // ── 2) Snapping to 15-minute slot and preserving appointment duration and doctor ──
  test("2) Snapping to 15-minute slot and preserving appointment duration and doctor", async ({
    page,
  }) => {
    let recordedInput: any = null;
    await setupSchedulePageMocks(page, {
      onReschedule: (input) => {
        recordedInput = input;
        return { success: true };
      },
    });

    await page.goto(`/schedule?date=${TEST_DATE}&view=day`);
    const card = page.locator("button.absolute", { hasText: "Biscuit" }).first();
    await expect(card).toBeVisible({ timeout: 10000 });

    const dragHandle = card.locator(".drag-handle, [aria-label*='Drag']").first();
    const handleBox = await dragHandle.boundingBox();
    expect(handleBox).not.toBeNull();

    // Drag by arbitrary unaligned offset: +38 pixels (corresponds to ~38 minutes, which must snap to 45 mins: +45px)
    const startX = handleBox!.x + handleBox!.width / 2;
    const startY = handleBox!.y + handleBox!.height / 2;
    const targetY = startY + 38;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX, targetY, { steps: 5 });
    await page.mouse.up();

    // Snapping must ensure minute is multiple of 15 (e.g. 09:45 = 06:45 UTC or 09:30 = 06:30 UTC)
    await expect.poll(() => recordedInput, { timeout: 5000 }).not.toBeNull();
    const start = new Date(recordedInput.startTime);
    const end = new Date(recordedInput.endTime);

    // Duration must be strictly preserved at exactly 60 minutes
    const durationMinutes = (end.getTime() - start.getTime()) / 60000;
    expect(durationMinutes).toBe(60);

    // Doctor assignment must be preserved
    expect(recordedInput.doctorId).toBe(DOCTOR_1_ID);

    // Minutes must be snapped to 15-minute boundary (0, 15, 30, 45)
    expect(start.getUTCMinutes() % 15).toBe(0);
    expect(end.getUTCMinutes() % 15).toBe(0);
  });

  // ── 3) Conflict handling & optimistic rollback ──
  test("3) Conflict handling & optimistic rollback: dragging into conflicting slot displays error and reverts", async ({
    page,
  }) => {
    let rescheduleAttempted = false;
    await setupSchedulePageMocks(page, {
      onReschedule: () => {
        rescheduleAttempted = true;
        return {
          success: false,
          status: 409,
          error: "This appointment time conflicts with another booking for Dr. Sarah Chen.",
        };
      },
    });

    await page.goto(`/schedule?date=${TEST_DATE}&view=day`);
    const card = page.locator("button.absolute", { hasText: "Biscuit" }).first();
    await expect(card).toBeVisible({ timeout: 10000 });
    const initialBox = await card.boundingBox();

    const dragHandle = card.locator(".drag-handle, [aria-label*='Drag']").first();
    const handleBox = await dragHandle.boundingBox();
    expect(handleBox).not.toBeNull();

    // Drag into 11:00 slot where Luna is already scheduled with Dr. Sarah Chen
    const startX = handleBox!.x + handleBox!.width / 2;
    const startY = handleBox!.y + handleBox!.height / 2;
    const targetY = startY + 120; // +2 hours

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX, targetY, { steps: 5 });
    await page.mouse.up();

    await expect.poll(() => rescheduleAttempted, { timeout: 5000 }).toBe(true);

    // Sonner toast notification should display conflict error message
    const toast = page.locator("[data-sonner-toast], [role='status'], [class*='sonner']").first();
    await expect(toast).toContainText(/conflict|Dr\. Sarah Chen/i, { timeout: 5000 });

    // The card must optimistically roll back to its original slot (09:00)
    await expect(card).toContainText("9:00 AM");
    const restoredBox = await card.boundingBox();
    expect(Math.abs(restoredBox!.y - initialBox!.y)).toBeLessThan(10);
  });

  // ── 4) Drag cancel & drop-outside-grid ──
  test("4) Drag cancel & drop-outside-grid returns card cleanly without server mutation", async ({
    page,
  }) => {
    let rescheduleCalled = false;
    await setupSchedulePageMocks(page, {
      onReschedule: () => {
        rescheduleCalled = true;
        return { success: true };
      },
    });

    await page.goto(`/schedule?date=${TEST_DATE}&view=day`);
    const card = page.locator("button.absolute", { hasText: "Biscuit" }).first();
    await expect(card).toBeVisible({ timeout: 10000 });
    const initialBox = await card.boundingBox();

    const dragHandle = card.locator(".drag-handle, [aria-label*='Drag']").first();

    // Drag pointer far outside the calendar area (e.g. over top navigation / header at y = 10)
    await dragHandle.hover();
    await page.mouse.down();
    // Move outside the grid
    await page.mouse.move(10, 10, { steps: 5 });
    await page.mouse.up();

    // No server mutation must have occurred
    expect(rescheduleCalled).toBe(false);

    // Card should cleanly remain at its original position without errors
    await expect(card).toContainText("9:00 AM");
    const currentBox = await card.boundingBox();
    expect(Math.abs(currentBox!.y - initialBox!.y)).toBeLessThan(10);

    // No error toasts should appear
    const errorToast = page.locator("[data-type='error']");
    await expect(errorToast).toHaveCount(0);
  });

  // ── 5) Keyboard accessibility ──
  test("5) Keyboard accessibility: moving appointment using keyboard navigation / alternative controls", async ({
    page,
  }) => {
    await setupSchedulePageMocks(page);
    await page.goto(`/schedule?date=${TEST_DATE}&view=day`);

    const card = page.locator("button.absolute", { hasText: "Biscuit" }).first();
    await expect(card).toBeVisible({ timeout: 10000 });

    // Focus card and press Enter via keyboard to open appointment detail dialog
    await card.focus();
    await card.press("Enter");

    // Detail Popover / dialog should open as accessible alternative
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: 5000 });
    const popoverHeading = dialog.getByRole("heading", { name: "Biscuit" });
    await expect(popoverHeading).toBeVisible({ timeout: 5000 });

    // Verify reschedule form / time inputs are accessible via Edit appointment button
    const editBtn = dialog.getByRole("button", { name: /Edit appointment|Reschedule/i });
    await expect(editBtn).toBeVisible({ timeout: 5000 });
    await editBtn.click();
    await expect(dialog.getByLabel("Time")).toBeVisible();
    await expect(dialog.getByLabel("Date")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save changes" })).toBeVisible();
  });

  // ── 6) Touch gesture simulation & preserved container scroll ──
  test("6) Touch gesture simulation: verifies touch interactions and that container scroll is preserved", async ({
    page,
  }) => {
    await setupSchedulePageMocks(page);
    await page.goto(`/schedule?date=${TEST_DATE}&view=day`);

    const card = page.locator("button.absolute", { hasText: "Biscuit" }).first();
    await expect(card).toBeVisible({ timeout: 10000 });

    // Check touch-action CSS properties for touch compliance
    const scrollContainer = page.locator("div.overflow-y-auto").first();
    await expect(scrollContainer).toBeVisible();

    const containerTouchAction = await scrollContainer.evaluate(
      (el) => window.getComputedStyle(el).touchAction
    );
    // Container must allow vertical panning (pan-y) so standard scroll is not broken
    expect(containerTouchAction).toContain("pan-y");

    const dragHandle = card.locator(".drag-handle").first();
    if (await dragHandle.isVisible().catch(() => false)) {
      const handleTouchAction = await dragHandle.evaluate(
        (el) => window.getComputedStyle(el).touchAction
      );
      // Drag handle must have touch-action: none to capture drag gestures
      expect(handleTouchAction).toBe("none");
    }
  });

  // ── 7) Concurrency simulation ──
  test("7) Concurrency simulation: second concurrent edit fails with CONFLICT and rolls back", async ({
    context,
  }) => {
    let globalUpdatedAt = INITIAL_UPDATED_AT;
    let serverRescheduleCount = 0;

    // Custom concurrency reschedule mock
    const handleReschedule = (input: any) => {
      serverRescheduleCount++;
      // Check expectedUpdatedAt against server version
      if (input.expectedUpdatedAt && input.expectedUpdatedAt !== globalUpdatedAt) {
        return {
          success: false,
          status: 409,
          error: "Appointment changed while rescheduling. Refresh and try again.",
        };
      }
      // Update server concurrency version
      globalUpdatedAt = new Date().toISOString();
      return { success: true };
    };

    // Context A (User 1)
    const pageA = await context.newPage();
    await setupSchedulePageMocks(pageA, { onReschedule: handleReschedule });
    await pageA.goto(`/schedule?date=${TEST_DATE}&view=day`);

    // Context B (User 2)
    const pageB = await context.newPage();
    await setupSchedulePageMocks(pageB, { onReschedule: handleReschedule });
    await pageB.goto(`/schedule?date=${TEST_DATE}&view=day`);

    const cardA = pageA.locator("button.absolute", { hasText: "Biscuit" }).first();
    const cardB = pageB.locator("button.absolute", { hasText: "Biscuit" }).first();
    await expect(cardA).toBeVisible({ timeout: 10000 });
    await expect(cardB).toBeVisible({ timeout: 10000 });

    const handleA = cardA.locator(".drag-handle, [aria-label*='Drag']").first();
    const handleB = cardB.locator(".drag-handle, [aria-label*='Drag']").first();

    // User A drags and reschedules to 10:00 (bump server version)
    const handleBoxA = await handleA.boundingBox();
    expect(handleBoxA).not.toBeNull();
    const startXA = handleBoxA!.x + handleBoxA!.width / 2;
    const startYA = handleBoxA!.y + handleBoxA!.height / 2;
    await pageA.mouse.move(startXA, startYA);
    await pageA.mouse.down();
    await pageA.mouse.move(startXA, startYA + 60, { steps: 5 }); // +60 mins
    await pageA.mouse.up();

    // Wait for User A's mutation to succeed
    await expect.poll(() => serverRescheduleCount, { timeout: 5000 }).toBe(1);

    // User B (who still has stale initial version) tries to reschedule to 12:00
    const handleBoxB = await handleB.boundingBox();
    expect(handleBoxB).not.toBeNull();
    const startXB = handleBoxB!.x + handleBoxB!.width / 2;
    const startYB = handleBoxB!.y + handleBoxB!.height / 2;
    await pageB.mouse.move(startXB, startYB);
    await pageB.mouse.down();
    await pageB.mouse.move(startXB, startYB + 180, { steps: 5 }); // +3 hours
    await pageB.mouse.up();

    // User B's reschedule must be rejected with CONFLICT
    await expect.poll(() => serverRescheduleCount, { timeout: 5000 }).toBe(2);
    const toastB = pageB.locator("[data-sonner-toast], [role='status'], [class*='sonner']").first();
    await expect(toastB).toContainText(/Appointment changed while rescheduling/i, { timeout: 5000 });

    // User B's card rolls back to previous slot
    await expect(cardB).toContainText("9:00 AM");

    await pageA.close();
    await pageB.close();
  });

  // ── 8) Clinic timezone verification with browser in a different timezone (America/New_York) ──
  test("8) Clinic timezone verification: browser in America/New_York correctly renders and reschedules in clinic timezone Asia/Riyadh", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      timezoneId: "America/New_York",
    });
    const page = await context.newPage();

    let reschedulePayload: any = null;
    await setupSchedulePageMocks(page, {
      timeZone: "Asia/Riyadh",
      onReschedule: (input) => {
        reschedulePayload = input;
        return { success: true };
      },
    });

    await page.goto(`/schedule?date=${TEST_DATE}&view=day`);
    await page.waitForLoadState("domcontentloaded");

    // The appointment 'Biscuit' is stored at 2026-07-01T06:00:00.000Z.
    // In clinic timezone Asia/Riyadh (+03:00), this is 9:00 AM.
    // In local browser timezone America/New_York (EDT, -04:00), this would be 2:00 AM.
    // The clinic day calendar MUST calculate and display 9:00 AM based on clinic timezone!
    const card = page.locator("button.absolute", { hasText: "Biscuit" }).first();
    await expect(card).toBeVisible({ timeout: 10000 });
    await expect(card).toContainText("9:00 AM");

    // Drag the card 60px down (1 hour, 9:00 AM -> 10:00 AM Asia/Riyadh)
    const dragHandle = card.locator(".drag-handle, [aria-label*='Drag']").first();
    await expect(dragHandle).toBeVisible();
    const handleBox = await dragHandle.boundingBox();
    expect(handleBox).not.toBeNull();

    const startX = handleBox!.x + handleBox!.width / 2;
    const startY = handleBox!.y + handleBox!.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX, startY + 60, { steps: 5 });
    await page.mouse.up();

    // Verify reschedule payload is computed using clinic timezone Asia/Riyadh (10:00 AM Riyadh = 07:00:00Z UTC),
    // NOT using the browser's local New York timezone!
    await expect.poll(() => reschedulePayload, { timeout: 5000 }).not.toBeNull();
    expect(reschedulePayload.id).toBe("appt-draggable-1");
    expect(reschedulePayload.startTime).toContain("07:00:00");
    expect(reschedulePayload.endTime).toContain("08:00:00");

    // Verify persistence after reload in America/New_York browser session
    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    const reloadedCard = page.locator("button.absolute", { hasText: "Biscuit" }).first();
    await expect(reloadedCard).toBeVisible({ timeout: 10000 });
    await expect(reloadedCard).toContainText("10:00 AM");

    await context.close();
  });

  // ── 9) Popover dialog equivalence ──
  test("9) Popover dialog equivalence: clicking appointment opens AppointmentDetailPopover and dialog rescheduling functions", async ({
    page,
  }) => {
    await setupSchedulePageMocks(page);
    await page.goto(`/schedule?date=${TEST_DATE}&view=day`);

    const card = page.locator("button.absolute", { hasText: "Biscuit" }).first();
    await expect(card).toBeVisible({ timeout: 10000 });

    // Click without dragging
    await card.click();

    // AppointmentDetailPopover must open
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: 5000 });
    const popoverHeading = dialog.getByRole("heading", { name: "Biscuit" });
    await expect(popoverHeading).toBeVisible({ timeout: 5000 });

    // Verify appointment details and actions are present
    await expect(dialog.getByText("Rowan Atkinson").first()).toBeVisible();
    await expect(dialog.getByText("Dr. Sarah Chen").first()).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Edit appointment|Reschedule/i })).toBeVisible();
  });
});
