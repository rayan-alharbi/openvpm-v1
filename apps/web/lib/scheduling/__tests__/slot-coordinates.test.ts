import { describe, expect, it } from "vitest";
import {
  DEFAULT_CLINIC_TIMEZONE,
  DEFAULT_END_HOUR,
  DEFAULT_HOUR_HEIGHT,
  DEFAULT_INTERVAL_MINUTES,
  DEFAULT_START_HOUR,
  appointmentToSlotLayout,
  calculateLaneBounds,
  calculateRescheduledAppointment,
  clampMinutesToDayBounds,
  deltaYToY,
  formatTimeString,
  getAppointmentDuration,
  getLaneBoundsByIndex,
  getLaneIndexFromX,
  getZonedHourMinute,
  isDropTargetValid,
  minutesToY,
  parseTimeString,
  pointerPositionToY,
  preserveAppointmentDuration,
  snapMinutesToInterval,
  validateDropTarget,
  yToMinutes,
  yToSnappedSlot,
} from "../slot-coordinates";

describe("slot-coordinates", () => {
  describe("time string formatting and parsing", () => {
    it("formats hours and minutes with leading zeros", () => {
      expect(formatTimeString(8, 0)).toBe("08:00");
      expect(formatTimeString(8, 5)).toBe("08:05");
      expect(formatTimeString(0, 0)).toBe("00:00");
      expect(formatTimeString(23, 59)).toBe("23:59");
      expect(formatTimeString(14, 30)).toBe("14:30");
    });

    it("clamps invalid out-of-range hours and minutes", () => {
      expect(formatTimeString(-1, -5)).toBe("00:00");
      expect(formatTimeString(25, 75)).toBe("23:59");
    });

    it("parses time strings to numeric components and total minutes", () => {
      expect(parseTimeString("08:30")).toEqual({
        hour: 8,
        minute: 30,
        totalMinutes: 510,
      });
      expect(parseTimeString("00:00")).toEqual({
        hour: 0,
        minute: 0,
        totalMinutes: 0,
      });
      expect(parseTimeString("18:15")).toEqual({
        hour: 18,
        minute: 15,
        totalMinutes: 1095,
      });
    });
  });

  describe("snapMinutesToInterval", () => {
    it("snaps to standard 15-minute intervals", () => {
      expect(snapMinutesToInterval(480, 15)).toBe(480); // 08:00
      expect(snapMinutesToInterval(487, 15)).toBe(480); // rounds down (< 7.5 min)
      expect(snapMinutesToInterval(488, 15)).toBe(495); // rounds up (>= 7.5 min) -> 08:15
      expect(snapMinutesToInterval(495, 15)).toBe(495); // 08:15
      expect(snapMinutesToInterval(502, 15)).toBe(495); // rounds down
      expect(snapMinutesToInterval(503, 15)).toBe(510); // rounds up -> 08:30
    });

    it("supports custom intervals (5, 30, 60 minutes)", () => {
      expect(snapMinutesToInterval(482, 5)).toBe(480);
      expect(snapMinutesToInterval(483, 5)).toBe(485);
      expect(snapMinutesToInterval(494, 30)).toBe(480);
      expect(snapMinutesToInterval(495, 30)).toBe(510);
      expect(snapMinutesToInterval(509, 60)).toBe(480);
      expect(snapMinutesToInterval(510, 60)).toBe(540);
    });

    it("handles 0 and negative intervals gracefully", () => {
      expect(snapMinutesToInterval(482.4, 0)).toBe(482);
    });
  });

  describe("clampMinutesToDayBounds", () => {
    it("preserves minutes within working hours (8:00 to 18:00)", () => {
      expect(clampMinutesToDayBounds(600)).toBe(600); // 10:00
      expect(clampMinutesToDayBounds(480)).toBe(480); // 08:00
      expect(clampMinutesToDayBounds(1080)).toBe(1080); // 18:00
    });

    it("clamps values earlier than startHour to startHour", () => {
      expect(clampMinutesToDayBounds(400)).toBe(480); // 06:40 -> 08:00
      expect(clampMinutesToDayBounds(0)).toBe(480); // 00:00 -> 08:00
      expect(clampMinutesToDayBounds(-50)).toBe(480); // negative -> 08:00
    });

    it("clamps values with appointment duration so end does not exceed endHour", () => {
      // 30 min duration: latest start is 18:00 - 30min = 17:30 (1050 mins)
      expect(clampMinutesToDayBounds(1060, { durationMinutes: 30 })).toBe(1050);
      expect(clampMinutesToDayBounds(1080, { durationMinutes: 30 })).toBe(1050);
      expect(clampMinutesToDayBounds(1000, { durationMinutes: 30 })).toBe(1000);

      // 60 min duration: latest start is 18:00 - 60min = 17:00 (1020 mins)
      expect(clampMinutesToDayBounds(1050, { durationMinutes: 60 })).toBe(1020);
    });

    it("handles 00:00 midnight edge case cleanly", () => {
      // Clinic starting at 00:00 midnight
      const midnightConfig = { startHour: 0, endHour: 24 };
      expect(clampMinutesToDayBounds(0, midnightConfig)).toBe(0);
      expect(clampMinutesToDayBounds(-30, midnightConfig)).toBe(0);
      expect(clampMinutesToDayBounds(60, midnightConfig)).toBe(60);

      // 45 min duration at end of 24h day: 1440 - 45 = 1395 (23:15)
      expect(
        clampMinutesToDayBounds(1420, { ...midnightConfig, durationMinutes: 45 })
      ).toBe(1395);
    });

    it("handles duration longer than the working day without crashing", () => {
      // 12-hour duration on 10-hour day: clamps to startHour
      expect(clampMinutesToDayBounds(800, { durationMinutes: 720 })).toBe(480);
    });
  });

  describe("yToMinutes and minutesToY conversions", () => {
    it("converts Y pixels to minutes and back accurately", () => {
      const config = { startHour: 8, hourHeight: 60 };
      expect(yToMinutes(0, config)).toBe(480); // 08:00
      expect(yToMinutes(60, config)).toBe(540); // 09:00
      expect(yToMinutes(15, config)).toBe(495); // 08:15
      expect(yToMinutes(600, config)).toBe(1080); // 18:00

      expect(minutesToY(480, config)).toBe(0);
      expect(minutesToY(540, config)).toBe(60);
      expect(minutesToY(495, config)).toBe(15);
      expect(minutesToY(1080, config)).toBe(600);
    });

    it("handles custom startHour = 0 (midnight) and custom hourHeight", () => {
      const config = { startHour: 0, hourHeight: 120 };
      expect(yToMinutes(0, config)).toBe(0); // 00:00
      expect(yToMinutes(60, config)).toBe(30); // 00:30
      expect(yToMinutes(120, config)).toBe(60); // 01:00

      expect(minutesToY(0, config)).toBe(0);
      expect(minutesToY(30, config)).toBe(60);
      expect(minutesToY(60, config)).toBe(120);
    });
  });

  describe("yToSnappedSlot", () => {
    it("snaps Y position to nearest 15-minute slot and formats time", () => {
      const slot0 = yToSnappedSlot(0);
      expect(slot0.timeString).toBe("08:00");
      expect(slot0.hour).toBe(8);
      expect(slot0.minute).toBe(0);
      expect(slot0.snappedY).toBe(0);

      const slot1 = yToSnappedSlot(18); // 18px = 18 min -> snaps to 15 min (08:15)
      expect(slot1.timeString).toBe("08:15");
      expect(slot1.snappedY).toBe(15);

      const slot2 = yToSnappedSlot(24); // 24px = 24 min -> snaps to 30 min (08:30)
      expect(slot2.timeString).toBe("08:30");
      expect(slot2.snappedY).toBe(30);
    });

    it("clamps Y position to day start when dragged above top", () => {
      const slot = yToSnappedSlot(-100);
      expect(slot.timeString).toBe("08:00");
      expect(slot.snappedY).toBe(0);
    });

    it("clamps Y position when dragged near bottom with appointment duration", () => {
      // 30-min duration, calendar ends at 18:00 (y = 600)
      // Latest start is 17:30 (y = 570)
      const slot = yToSnappedSlot(590, { durationMinutes: 30 });
      expect(slot.timeString).toBe("17:30");
      expect(slot.snappedY).toBe(570);
    });

    it("correctly handles midnight startHour = 0", () => {
      const slot = yToSnappedSlot(0, { startHour: 0, endHour: 24 });
      expect(slot.timeString).toBe("00:00");
      expect(slot.hour).toBe(0);
      expect(slot.minute).toBe(0);
      expect(slot.snappedY).toBe(0);
    });
  });

  describe("pointerPositionToY and deltaYToY", () => {
    it("computes calendar Y from client position, container top, and scroll", () => {
      const y = pointerPositionToY({
        clientY: 300,
        containerTop: 100,
        scrollTop: 50,
        pointerOffsetY: 20,
      });
      // 300 - 100 + 50 - 20 = 230
      expect(y).toBe(230);
    });

    it("computes calendar Y with default zero offsets", () => {
      const y = pointerPositionToY({
        clientY: 200,
        containerTop: 100,
      });
      expect(y).toBe(100);
    });

    it("computes new Y from drag delta and scroll change", () => {
      expect(deltaYToY(100, 45, 10)).toBe(155);
      expect(deltaYToY(100, -30)).toBe(70);
    });
  });

  describe("duration preservation", () => {
    it("calculates exact duration in ms and minutes", () => {
      const start = "2026-06-28T08:00:00.000Z";
      const end = "2026-06-28T08:45:00.000Z";
      const duration = getAppointmentDuration(start, end);
      expect(duration.durationMs).toBe(45 * 60 * 1000);
      expect(duration.durationMinutes).toBe(45);
    });

    it("preserves exact duration down to the millisecond when moving start time", () => {
      const originalStart = "2026-06-28T06:00:00.000Z";
      const originalEnd = "2026-06-28T06:45:00.000Z";
      const { durationMs } = getAppointmentDuration(originalStart, originalEnd);

      const newStart = "2026-06-28T09:15:00.000Z";
      const preserved = preserveAppointmentDuration(newStart, durationMs, "ms");

      expect(preserved.startTime).toBe("2026-06-28T09:15:00.000Z");
      expect(preserved.endTime).toBe("2026-06-28T10:00:00.000Z");
      expect(preserved.durationMs).toBe(durationMs);
      expect(preserved.durationMinutes).toBe(45);
      expect(
        new Date(preserved.endTime).getTime() -
          new Date(preserved.startTime).getTime()
      ).toBe(durationMs);
    });
  });

  describe("timezone math & calculateRescheduledAppointment (Asia/Riyadh)", () => {
    it("extracts zoned hour and minute in Asia/Riyadh (UTC+3)", () => {
      // 05:00 UTC = 08:00 in Asia/Riyadh
      const d1 = new Date("2026-06-28T05:00:00.000Z");
      expect(getZonedHourMinute(d1, "Asia/Riyadh")).toEqual({
        hour: 8,
        minute: 0,
      });

      // 09:30 UTC = 12:30 in Asia/Riyadh
      const d2 = new Date("2026-06-28T09:30:00.000Z");
      expect(getZonedHourMinute(d2, "Asia/Riyadh")).toEqual({
        hour: 12,
        minute: 30,
      });
    });

    it("reschedules appointment to 08:00 Riyadh time (05:00 UTC) when dropped at top", () => {
      const res = calculateRescheduledAppointment({
        originalStartTime: "2026-06-28T07:00:00.000Z",
        originalEndTime: "2026-06-28T07:30:00.000Z", // 30 mins
        calendarDate: "2026-06-28",
        targetY: 0, // top of 08:00-18:00 grid
        config: { timeZone: "Asia/Riyadh" },
      });

      expect(res.snappedTime).toBe("08:00");
      expect(res.startTime).toBe("2026-06-28T05:00:00.000Z"); // 08:00 Riyadh = 05:00 UTC
      expect(res.endTime).toBe("2026-06-28T05:30:00.000Z"); // 08:30 Riyadh = 05:30 UTC
      expect(res.durationMinutes).toBe(30);
      expect(res.durationMs).toBe(30 * 60 * 1000);
      expect(res.snappedY).toBe(0);
    });

    it("reschedules appointment preserving duration across midday", () => {
      const res = calculateRescheduledAppointment({
        originalStartTime: "2026-06-28T05:00:00.000Z",
        originalEndTime: "2026-06-28T05:45:00.000Z", // 45 mins
        calendarDate: "2026-06-28",
        targetY: 120, // 2 hours from 08:00 -> 10:00
        config: { timeZone: "Asia/Riyadh" },
      });

      expect(res.snappedTime).toBe("10:00");
      // 10:00 Riyadh = 07:00 UTC
      expect(res.startTime).toBe("2026-06-28T07:00:00.000Z");
      expect(res.endTime).toBe("2026-06-28T07:45:00.000Z");
      expect(res.durationMinutes).toBe(45);
      expect(res.durationMs).toBe(45 * 60 * 1000);
    });

    it("handles 00:00 midnight edge case in clinic timezone Asia/Riyadh across UTC date boundary", () => {
      // 00:00 Riyadh time on 2026-06-28 is 2026-06-27T21:00:00.000Z (previous calendar day in UTC!)
      const res = calculateRescheduledAppointment({
        originalStartTime: "2026-06-28T05:00:00.000Z",
        originalEndTime: "2026-06-28T05:30:00.000Z", // 30 mins
        calendarDate: "2026-06-28",
        targetY: 0,
        config: {
          startHour: 0,
          endHour: 24,
          timeZone: "Asia/Riyadh",
        },
      });

      expect(res.snappedTime).toBe("00:00");
      expect(res.startTime).toBe("2026-06-27T21:00:00.000Z");
      expect(res.endTime).toBe("2026-06-27T21:30:00.000Z");
      expect(res.durationMinutes).toBe(30);
      expect(res.durationMs).toBe(30 * 60 * 1000);
      expect(res.snappedY).toBe(0);

      // Verify that getZonedHourMinute returns 00:00 in Asia/Riyadh for start and 00:30 for end
      expect(getZonedHourMinute(new Date(res.startTime), "Asia/Riyadh")).toEqual(
        { hour: 0, minute: 0 }
      );
      expect(getZonedHourMinute(new Date(res.endTime), "Asia/Riyadh")).toEqual({
        hour: 0,
        minute: 30,
      });
    });

    it("clamps start time at end of day to prevent appointment from exceeding endHour", () => {
      // 45 min duration, endHour = 18. Latest start is 17:15.
      // Dropping at y = 600 (18:00) must clamp start to 17:15 so end is 18:00.
      const res = calculateRescheduledAppointment({
        originalStartTime: "2026-06-28T05:00:00.000Z",
        originalEndTime: "2026-06-28T05:45:00.000Z",
        calendarDate: "2026-06-28",
        targetY: 600,
        config: { timeZone: "Asia/Riyadh", endHour: 18 },
      });

      expect(res.snappedTime).toBe("17:15");
      // 17:15 Riyadh = 14:15 UTC
      expect(res.startTime).toBe("2026-06-28T14:15:00.000Z");
      // 18:00 Riyadh = 15:00 UTC
      expect(res.endTime).toBe("2026-06-28T15:00:00.000Z");
      expect(res.durationMinutes).toBe(45);
      expect(res.snappedY).toBe((17.25 - 8) * 60); // 555px
    });

    it("accepts drag delta coordinates", () => {
      const res = calculateRescheduledAppointment({
        originalStartTime: "2026-06-28T05:00:00.000Z",
        originalEndTime: "2026-06-28T05:30:00.000Z",
        calendarDate: "2026-06-28",
        deltaY: {
          initialTop: 60, // was 09:00
          deltaY: 60, // dragged down 1 hour -> 10:00
        },
        config: { timeZone: "Asia/Riyadh" },
      });

      expect(res.snappedTime).toBe("10:00");
      expect(res.startTime).toBe("2026-06-28T07:00:00.000Z");
    });
  });

  describe("appointmentToSlotLayout", () => {
    it("converts UTC ISO times to top and height pixels", () => {
      const layout = appointmentToSlotLayout({
        startTime: "2026-06-28T05:00:00.000Z", // 08:00 Riyadh
        endTime: "2026-06-28T05:45:00.000Z", // 08:45 Riyadh (45 mins)
        config: { timeZone: "Asia/Riyadh" },
      });

      expect(layout.top).toBe(0);
      expect(layout.height).toBe(45);
      expect(layout.durationMinutes).toBe(45);
      expect(layout.startHour).toBe(8);
      expect(layout.startMinute).toBe(0);
    });

    it("handles midnight layout positioning", () => {
      const layout = appointmentToSlotLayout({
        startTime: "2026-06-27T21:00:00.000Z", // 00:00 Riyadh
        endTime: "2026-06-27T22:00:00.000Z", // 01:00 Riyadh (60 mins)
        config: { startHour: 0, endHour: 24, timeZone: "Asia/Riyadh" },
      });

      expect(layout.top).toBe(0);
      expect(layout.height).toBe(60);
      expect(layout.startHour).toBe(0);
    });
  });

  describe("horizontal lane / column bounds (LTR & RTL)", () => {
    describe("LTR layout", () => {
      const options = {
        containerWidth: 300,
        numLanes: 3,
        direction: "ltr" as const,
      };

      it("calculates sequential left-to-right lane bounds", () => {
        const bounds = calculateLaneBounds(options);
        expect(bounds).toHaveLength(3);

        expect(bounds[0]).toEqual({ index: 0, left: 0, right: 100, width: 100 });
        expect(bounds[1]).toEqual({ index: 1, left: 100, right: 200, width: 100 });
        expect(bounds[2]).toEqual({ index: 2, left: 200, right: 300, width: 100 });
      });

      it("maps X coordinate to correct lane index in LTR", () => {
        expect(getLaneIndexFromX(10, options)).toBe(0);
        expect(getLaneIndexFromX(99, options)).toBe(0);
        expect(getLaneIndexFromX(100, options)).toBe(1);
        expect(getLaneIndexFromX(150, options)).toBe(1);
        expect(getLaneIndexFromX(250, options)).toBe(2);
      });

      it("supports time gutter offset on the left in LTR", () => {
        const withGutter = {
          containerWidth: 360,
          numLanes: 3,
          direction: "ltr" as const,
          timeGutterWidth: 60,
        };
        const bounds = calculateLaneBounds(withGutter);

        expect(bounds[0]).toEqual({ index: 0, left: 60, right: 160, width: 100 });
        expect(bounds[1]).toEqual({ index: 1, left: 160, right: 260, width: 100 });
        expect(bounds[2]).toEqual({ index: 2, left: 260, right: 360, width: 100 });

        expect(getLaneIndexFromX(100, withGutter)).toBe(0);
        expect(getLaneIndexFromX(200, withGutter)).toBe(1);
        expect(getLaneIndexFromX(300, withGutter)).toBe(2);
      });
    });

    describe("RTL layout", () => {
      const options = {
        containerWidth: 300,
        numLanes: 3,
        direction: "rtl" as const,
      };

      it("calculates right-to-left lane bounds (Lane 0 at the far right)", () => {
        const bounds = calculateLaneBounds(options);
        expect(bounds).toHaveLength(3);

        // Lane 0 is on the right [200, 300]
        expect(bounds[0]).toEqual({ index: 0, left: 200, right: 300, width: 100 });
        // Lane 1 is in the middle [100, 200]
        expect(bounds[1]).toEqual({ index: 1, left: 100, right: 200, width: 100 });
        // Lane 2 is on the left [0, 100]
        expect(bounds[2]).toEqual({ index: 2, left: 0, right: 100, width: 100 });
      });

      it("maps X coordinate to correct lane index in RTL (Lane 0 at right, Lane 2 at left)", () => {
        // Near right edge (x = 290) is Lane 0
        expect(getLaneIndexFromX(290, options)).toBe(0);
        expect(getLaneIndexFromX(210, options)).toBe(0);

        // Middle (x = 150) is Lane 1
        expect(getLaneIndexFromX(150, options)).toBe(1);

        // Near left edge (x = 10) is Lane 2
        expect(getLaneIndexFromX(10, options)).toBe(2);
        expect(getLaneIndexFromX(80, options)).toBe(2);
      });

      it("supports time gutter offset on the right in RTL", () => {
        const withGutter = {
          containerWidth: 360,
          numLanes: 3,
          direction: "rtl" as const,
          timeGutterWidth: 60,
        };
        const bounds = calculateLaneBounds(withGutter);

        // Grid area is [0, 300], gutter is [300, 360]
        expect(bounds[0]).toEqual({ index: 0, left: 200, right: 300, width: 100 });
        expect(bounds[1]).toEqual({ index: 1, left: 100, right: 200, width: 100 });
        expect(bounds[2]).toEqual({ index: 2, left: 0, right: 100, width: 100 });

        expect(getLaneIndexFromX(250, withGutter)).toBe(0);
        expect(getLaneIndexFromX(150, withGutter)).toBe(1);
        expect(getLaneIndexFromX(50, withGutter)).toBe(2);
      });
    });

    it("gets individual lane bounds by index safely", () => {
      const options = { containerWidth: 200, numLanes: 2 };
      expect(getLaneBoundsByIndex(0, options)).toEqual({
        index: 0,
        left: 0,
        right: 100,
        width: 100,
      });
      expect(getLaneBoundsByIndex(5, options)).toBeNull();
    });
  });

  describe("drop target validation", () => {
    const gridRect = {
      left: 100,
      top: 100,
      right: 500,
      bottom: 700,
      width: 400,
      height: 600,
    };

    it("validates pointer positions inside the grid rectangle", () => {
      const result = validateDropTarget({
        clientX: 200,
        clientY: 300,
        gridRect,
      });
      expect(result.isValid).toBe(true);
      expect(isDropTargetValid({ clientX: 200, clientY: 300, gridRect })).toBe(
        true
      );
    });

    it("rejects pointer positions outside horizontal bounds", () => {
      const leftResult = validateDropTarget({
        clientX: 50, // too far left
        clientY: 300,
        gridRect,
      });
      expect(leftResult.isValid).toBe(false);
      expect(leftResult.reason).toBe("outside_horizontal");

      const rightResult = validateDropTarget({
        clientX: 550, // too far right
        clientY: 300,
        gridRect,
      });
      expect(rightResult.isValid).toBe(false);
      expect(rightResult.reason).toBe("outside_horizontal");
    });

    it("rejects pointer positions outside vertical bounds", () => {
      const topResult = validateDropTarget({
        clientX: 200,
        clientY: 50, // too high
        gridRect,
      });
      expect(topResult.isValid).toBe(false);
      expect(topResult.reason).toBe("outside_vertical");

      const bottomResult = validateDropTarget({
        clientX: 200,
        clientY: 750, // too low
        gridRect,
      });
      expect(bottomResult.isValid).toBe(false);
      expect(bottomResult.reason).toBe("outside_vertical");
    });

    it("reports outside_grid when outside both horizontally and vertically", () => {
      const result = validateDropTarget({
        clientX: 50,
        clientY: 50,
        gridRect,
      });
      expect(result.isValid).toBe(false);
      expect(result.reason).toBe("outside_grid");
    });

    it("respects tolerance margin around grid bounds", () => {
      // 5px outside right edge (505) with 10px tolerance -> valid
      const result = validateDropTarget({
        clientX: 505,
        clientY: 300,
        gridRect,
        tolerancePx: 10,
      });
      expect(result.isValid).toBe(true);
    });

    it("identifies target lane index when laneOptions provided", () => {
      const laneOptions = {
        containerWidth: 400,
        numLanes: 4,
      };

      // Pointer at clientX = 150 (relativeX = 50 in 100px lane 0)
      const res0 = validateDropTarget({
        clientX: 150,
        clientY: 300,
        gridRect,
        laneOptions,
      });
      expect(res0.isValid).toBe(true);
      expect(res0.laneIndex).toBe(0);

      // Pointer at clientX = 350 (relativeX = 250 in 100px lane 2)
      const res2 = validateDropTarget({
        clientX: 350,
        clientY: 300,
        gridRect,
        laneOptions,
      });
      expect(res2.isValid).toBe(true);
      expect(res2.laneIndex).toBe(2);
    });

    it("rejects drops inside non-droppable time gutter", () => {
      const laneOptions = {
        containerWidth: 400,
        numLanes: 3,
        timeGutterWidth: 60,
      };

      // Pointer at clientX = 120 (relativeX = 20, within 60px time gutter)
      const gutterDrop = validateDropTarget({
        clientX: 120,
        clientY: 300,
        gridRect,
        laneOptions,
      });
      expect(gutterDrop.isValid).toBe(false);
      expect(gutterDrop.reason).toBe("invalid_lane");
    });
  });
});
