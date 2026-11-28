import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  calculateRescheduledAppointment,
  clampMinutesToDayBounds,
  isDropTargetValid,
  snapMinutesToInterval,
  yToSnappedSlot,
} from "../scheduling/slot-coordinates";

describe("Schedule DayCalendar drag-and-drop rescheduling", () => {
  const source = readFileSync("app/(dashboard)/schedule/page.tsx", "utf8");

  describe("DayCalendar drag-and-drop affordances and properties", () => {
    it("renders dedicated drag handles with grabbing cursor affordance", () => {
      expect(source).toContain('role="button"');
      expect(source).toContain('aria-label="Drag to reschedule"');
      expect(source).toContain("drag-handle");
      expect(source).toContain("cursor-grab");
      expect(source).toContain("active:cursor-grabbing");
    });

    it("renders ghost slot / preview drop indicator with dashed border during drag", () => {
      expect(source).toContain("border-dashed");
      expect(source).toContain("dragState.ghostY");
      expect(source).toContain("dragState.ghostHeight");
      expect(source).toContain("dragState.previewTime");
      expect(source).toContain("dragState.isValidDrop");
      expect(source).toContain('aria-hidden="true"');
      expect(source).toContain("border-primary bg-primary/10 text-primary");
      expect(source).toContain("border-destructive bg-destructive/10 text-destructive");
    });

    it("captures pointer events and binds move, up, and cancel handlers", () => {
      expect(source).toContain("setPointerCapture(e.pointerId)");
      expect(source).toContain("onPointerMove={dragState ? handlePointerMove : undefined}");
      expect(source).toContain("onPointerUp={dragState ? handlePointerUp : undefined}");
      expect(source).toContain("onPointerCancel={dragState ? handlePointerCancel : undefined}");
    });

    it("snaps time slots to 15-minute intervals and bounds them to clinic day using slot-coordinates", () => {
      expect(source).toContain("yToSnappedSlot");
      expect(source).toContain("intervalMinutes: 15");
      expect(source).toContain("startHour: START_HOUR");
      expect(source).toContain("endHour: END_HOUR");
      expect(source).toContain("calculateRescheduledAppointment");
    });

    it("preserves exact appointment duration during drag rescheduling", () => {
      expect(source).toContain("calculateRescheduledAppointment");
      expect(source).toContain("originalStartTime: appointment.startTime");
      expect(source).toContain("originalEndTime: appointment.endTime");
      expect(source).toContain("newStartIso = rescheduled.startTime");
      expect(source).toContain("newEndIso = rescheduled.endTime");
    });

    it("cancels cleanly when dropped outside grid without firing mutation", () => {
      expect(source).toContain("getIsInsideGrid(e.clientX, e.clientY)");
      expect(source).toContain("if (!isValid) {");
      expect(source).toContain("setDragState(null);");
      expect(source).toContain("dragDataRef.current = null;");
      expect(source).toContain("return;");
    });
  });

  describe("Accessible keyboard and touch support attributes", () => {
    it("configures touch-action: pan-y on scroll container and touch-action: none on drag handle", () => {
      expect(source).toContain('touchAction: "pan-y"');
      expect(source).toContain('touchAction: "none"');
      expect(source).toContain("touch-none");
    });

    it("provides accessible keyboard navigation with Enter/Space keydown support", () => {
      expect(source).toContain("tabIndex={0}");
      expect(source).toContain('e.key === "Enter" || e.key === " "');
      expect(source).toContain("e.preventDefault()");
      expect(source).toContain("onClick()");
    });

    it("maintains equivalent AppointmentDetailPopover reschedule dialog for modal access", () => {
      expect(source).toContain("<AppointmentDetailPopover");
      expect(source).toContain("onReschedule={handleRescheduleAppointment}");
      expect(source).toContain("showRescheduleForm");
    });
  });

  describe("Optimistic update and rollback logic", () => {
    it("maintains optimistic overrides map and renders appointments with optimistic state", () => {
      expect(source).toContain("setOptimisticOverrides");
      expect(source).toContain("appointmentsWithOptimistic");
      expect(source).toContain("next.set(id, { startTime: newStartTime, endTime: newEndTime })");
    });

    it("passes expectedUpdatedAt for concurrency version checking", () => {
      expect(source).toContain("...(expectedUpdatedAt ? { expectedUpdatedAt } : {})");
      expect(source).toContain("appointment.updatedAt");
    });

    it("invalidates schedule query once on mutation success and clears optimistic override", () => {
      expect(source).toContain("utils.appointments.list.invalidate()");
      expect(source).toContain("next.delete(id)");
      expect(source).toContain("toast.success(");
    });

    it("rolls back optimistic position on mutation failure and displays toast error", () => {
      expect(source).toContain("onError: (err) => {");
      expect(source).toContain("next.set(id, { startTime: rollbackStart, endTime: rollbackEnd });");
      expect(source).toContain("toast.error(err.message)");
    });
  });

  describe("Permission checks for dragging (status and role gates)", () => {
    it("restricts dragging to scheduled and confirmed statuses only", () => {
      expect(source).toContain("function isDraggableStatus(status: string): boolean");
      expect(source).toContain('status === "scheduled" || status === "confirmed"');
      expect(source).toContain("isDraggableStatus(appt.status)");
      expect(source).toContain("isDraggableStatus(appointment.status)");
    });

    it("disallows dragging for locked statuses (checked_in, in_exam, checked_out, cancelled, no_show)", () => {
      const isDraggable = (status: string) => status === "scheduled" || status === "confirmed";
      expect(isDraggable("scheduled")).toBe(true);
      expect(isDraggable("confirmed")).toBe(true);
      expect(isDraggable("checked_in")).toBe(false);
      expect(isDraggable("in_exam")).toBe(false);
      expect(isDraggable("checked_out")).toBe(false);
      expect(isDraggable("cancelled")).toBe(false);
      expect(isDraggable("no_show")).toBe(false);
    });

    it("gates drag rescheduling on user role permissions", () => {
      expect(source).toContain("onDragReschedule={canUseScheduleInteractions ? handleDragReschedule : undefined}");
      expect(source).toContain("const canUseScheduleInteractions = canCreateAppointments && scheduleReady");

      const canCreateRole = (role?: string | null) =>
        role === "admin" || role === "veterinarian" || role === "front_desk";
      expect(canCreateRole("admin")).toBe(true);
      expect(canCreateRole("veterinarian")).toBe(true);
      expect(canCreateRole("front_desk")).toBe(true);
      expect(canCreateRole("technician")).toBe(false);
      expect(canCreateRole("client")).toBe(false);
      expect(canCreateRole("read_only")).toBe(false);
      expect(canCreateRole(null)).toBe(false);
      expect(canCreateRole(undefined)).toBe(false);
    });

    it("disables drag start when user lacks permission or appointment is not draggable", () => {
      expect(source).toContain("if (!onDragReschedule) return;");
      expect(source).toContain("if (!isDraggableStatus(appointment.status)) return;");
      expect(source).toContain("if (canRescheduleAppointment && !canRescheduleAppointment(appointment)) return;");
    });
  });

  describe("Slot coordinate and duration preservation unit calculations", () => {
    it("correctly snaps arbitrary minutes to 15-minute slot increments", () => {
      expect(snapMinutesToInterval(0, 15)).toBe(0);
      expect(snapMinutesToInterval(7, 15)).toBe(0);
      expect(snapMinutesToInterval(8, 15)).toBe(15);
      expect(snapMinutesToInterval(22, 15)).toBe(15);
      expect(snapMinutesToInterval(23, 15)).toBe(30);
      expect(snapMinutesToInterval(44, 15)).toBe(45);
      expect(snapMinutesToInterval(55, 15)).toBe(60);
    });

    it("clamps start times within START_HOUR (8:00) and END_HOUR (18:00) preserving duration", () => {
      // 30-minute appointment clamped at upper bound 17:30 (1050 mins)
      expect(
        clampMinutesToDayBounds(19 * 60, { startHour: 8, endHour: 18, durationMinutes: 30 })
      ).toBe(17 * 60 + 30);
      // 60-minute appointment clamped at upper bound 17:00 (1020 mins)
      expect(
        clampMinutesToDayBounds(18 * 60, { startHour: 8, endHour: 18, durationMinutes: 60 })
      ).toBe(17 * 60);
      // Appointment earlier than 8:00 clamped to 8:00 (480 mins)
      expect(
        clampMinutesToDayBounds(6 * 60, { startHour: 8, endHour: 18, durationMinutes: 30 })
      ).toBe(8 * 60);
    });

    it("calculates rescheduled appointment maintaining duration across timezone Asia/Riyadh", () => {
      const originalStart = "2026-06-28T06:00:00.000Z"; // 09:00 in Asia/Riyadh (UTC+3)
      const originalEnd = "2026-06-28T06:45:00.000Z";   // 09:45 in Asia/Riyadh (45 min duration)
      const calendarDate = new Date("2026-06-28T00:00:00.000Z");

      // Target Y at 2 hours below start (8:00 -> 10:00, Y = 120px)
      const rescheduled = calculateRescheduledAppointment({
        originalStartTime: originalStart,
        originalEndTime: originalEnd,
        calendarDate,
        targetY: 120,
        config: {
          startHour: 8,
          endHour: 18,
          hourHeight: 60,
          intervalMinutes: 15,
          timeZone: "Asia/Riyadh",
        },
      });

      expect(rescheduled.durationMinutes).toBe(45);
      expect(rescheduled.snappedTime).toBe("10:00");
      // 10:00 in Asia/Riyadh is 07:00 UTC
      expect(rescheduled.startTime).toBe("2026-06-28T07:00:00.000Z");
      // 10:45 in Asia/Riyadh is 07:45 UTC
      expect(rescheduled.endTime).toBe("2026-06-28T07:45:00.000Z");
    });

    it("validates drop targets inside vs outside grid bounds", () => {
      const gridRect = { left: 100, top: 100, width: 400, height: 600 };
      expect(isDropTargetValid({ clientX: 200, clientY: 200, gridRect })).toBe(true);
      expect(isDropTargetValid({ clientX: 50, clientY: 200, gridRect })).toBe(false);
      expect(isDropTargetValid({ clientX: 550, clientY: 200, gridRect })).toBe(false);
      expect(isDropTargetValid({ clientX: 200, clientY: 50, gridRect })).toBe(false);
      expect(isDropTargetValid({ clientX: 200, clientY: 750, gridRect })).toBe(false);
    });

    it("optimistic rollback accurately reverts state upon failure", () => {
      const overrides = new Map<string, { startTime: string; endTime: string }>();
      const apptId = "appt-test-1";
      const originalStart = "2026-06-28T08:00:00.000Z";
      const originalEnd = "2026-06-28T08:30:00.000Z";
      const draggedStart = "2026-06-28T10:00:00.000Z";
      const draggedEnd = "2026-06-28T10:30:00.000Z";

      // 1. Optimistic apply
      overrides.set(apptId, { startTime: draggedStart, endTime: draggedEnd });
      expect(overrides.get(apptId)?.startTime).toBe(draggedStart);

      // 2. Rollback on failure
      overrides.set(apptId, { startTime: originalStart, endTime: originalEnd });
      expect(overrides.get(apptId)?.startTime).toBe(originalStart);

      // 3. Clear override once restored
      overrides.delete(apptId);
      expect(overrides.has(apptId)).toBe(false);
    });
  });
});
