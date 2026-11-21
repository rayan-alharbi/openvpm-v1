/**
 * Pure mathematical and timezone conversion functions for calendar slot coordinates.
 * Handles drag-and-drop rescheduling in Day and Week calendar views:
 * 1) Y coordinate & pointer position to snapped time slot within day bounds.
 * 2) Clamping within clinic working hours and day boundaries (including 00:00 midnight in Asia/Riyadh).
 * 3) Preserving fixed appointment duration (startTime + durationMs = endTime).
 * 4) Calculating horizontal lane/column bounds in LTR and RTL orientations.
 * 5) Converting between client Y/deltaY, scroll offset, calendar height, and UTC ISO strings.
 * 6) Validating drop target bounds (inside vs outside grid/lanes).
 */

import {
  dateInputTimeUtcInstant,
  formatDateInputForTimeZone,
} from "@/lib/date-input";

// --- Constants ---

export const DEFAULT_START_HOUR = 8;
export const DEFAULT_END_HOUR = 18;
export const DEFAULT_HOUR_HEIGHT = 60; // px per hour
export const DEFAULT_INTERVAL_MINUTES = 15; // 15-minute slot intervals
export const DEFAULT_CLINIC_TIMEZONE = "Asia/Riyadh";

// --- Types & Interfaces ---

export interface CalendarGridConfig {
  /** Start hour of the clinic calendar day (default: 8, can be 0 for midnight) */
  startHour?: number;
  /** End hour of the clinic calendar day (default: 18, up to 24) */
  endHour?: number;
  /** Height in pixels of 1 hour (default: 60) */
  hourHeight?: number;
  /** Snapping interval in minutes (default: 15) */
  intervalMinutes?: number;
  /** Timezone for clinic scheduling (default: "Asia/Riyadh") */
  timeZone?: string | null;
}

export interface DragPositionOptions extends CalendarGridConfig {
  /** Pointer client Y coordinate from pointer/mouse/touch event */
  clientY: number;
  /** Top coordinate of the calendar container (from getBoundingClientRect().top) */
  containerTop: number;
  /** Current scrollTop of the scrollable calendar container (default: 0) */
  scrollTop?: number;
  /** Grab offset within the appointment card being dragged (default: 0) */
  pointerOffsetY?: number;
}

export interface SnappedSlot {
  /** Total minutes from midnight 00:00 (e.g. 08:15 = 495) */
  minutesFromMidnight: number;
  /** Snapped hour component (0-23) */
  hour: number;
  /** Snapped minute component (0-59) */
  minute: number;
  /** Formatted time string "HH:mm" (e.g. "08:15", "00:00") */
  timeString: string;
  /** Pixel offset from the top of the calendar grid */
  snappedY: number;
}

export interface RescheduledAppointmentTimes {
  /** New appointment start time as UTC ISO string */
  startTime: string;
  /** New appointment end time as UTC ISO string (preserving duration) */
  endTime: string;
  /** Appointment duration in minutes */
  durationMinutes: number;
  /** Appointment duration in milliseconds */
  durationMs: number;
  /** Formatted local start time "HH:mm" in clinic timezone */
  snappedTime: string;
  /** Y pixel position within calendar grid */
  snappedY: number;
}

export interface LaneLayoutOptions {
  /** Total width of container in pixels */
  containerWidth: number;
  /** Total number of lanes/columns (minimum 1) */
  numLanes: number;
  /** Layout direction: "ltr" or "rtl" (default: "ltr") */
  direction?: "ltr" | "rtl";
  /** Convenience flag for RTL layout */
  isRtl?: boolean;
  /** Optional width of time gutter/labels column if included in containerWidth (default: 0) */
  timeGutterWidth?: number;
}

export interface LaneBounds {
  /** 0-based lane index */
  index: number;
  /** Left boundary in pixels relative to container */
  left: number;
  /** Right boundary in pixels relative to container */
  right: number;
  /** Width in pixels */
  width: number;
}

export interface DropTargetValidationOptions {
  /** Pointer client X coordinate */
  clientX: number;
  /** Pointer client Y coordinate */
  clientY: number;
  /** Bounding box of the droppable calendar grid */
  gridRect: {
    left: number;
    top: number;
    right?: number;
    bottom?: number;
    width?: number;
    height?: number;
  };
  /** Optional lane layout options to validate lane bounds */
  laneOptions?: LaneLayoutOptions;
  /** Tolerance margin in pixels around the grid boundary (default: 0) */
  tolerancePx?: number;
}

export interface DropTargetValidationResult {
  /** Whether the pointer is inside the valid droppable area */
  isValid: boolean;
  /** Specific reason if invalid */
  reason?: "outside_horizontal" | "outside_vertical" | "outside_grid" | "invalid_lane";
  /** Detected lane index if valid and laneOptions provided */
  laneIndex?: number;
}

// --- Time Formatting & Parsing ---

/**
 * Format hour (0-23) and minute (0-59) into "HH:mm" string.
 */
export function formatTimeString(hour: number, minute: number): string {
  const clampedHour = Math.max(0, Math.min(23, Math.floor(hour)));
  const clampedMinute = Math.max(0, Math.min(59, Math.floor(minute)));
  return `${String(clampedHour).padStart(2, "0")}:${String(clampedMinute).padStart(2, "0")}`;
}

/**
 * Parse a "HH:mm" time string into numeric hour, minute, and minutes from midnight.
 */
export function parseTimeString(timeStr: string): {
  hour: number;
  minute: number;
  totalMinutes: number;
} {
  const [hStr, mStr] = timeStr.split(":");
  const hour = Number(hStr) || 0;
  const minute = Number(mStr) || 0;
  return {
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
  };
}

/**
 * Extract zoned hour and minute from a Date in the given timezone (default: Asia/Riyadh).
 */
export function getZonedHourMinute(
  date: Date,
  timeZone?: string | null
): { hour: number; minute: number } {
  const zone = timeZone?.trim() || DEFAULT_CLINIC_TIMEZONE;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(date);
    const hour = Number(parts.find((p) => p.type === "hour")?.value);
    const minute = Number(parts.find((p) => p.type === "minute")?.value);
    if (Number.isFinite(hour) && Number.isFinite(minute)) {
      return { hour, minute };
    }
  } catch {
    // Fall back to Date local values if timezone is invalid
  }
  return { hour: date.getHours(), minute: date.getMinutes() };
}

// --- Snapping & Clamping ---

/**
 * Snap a minute count to the nearest interval (e.g. 15-minute intervals).
 */
export function snapMinutesToInterval(
  minutes: number,
  intervalMinutes: number = DEFAULT_INTERVAL_MINUTES
): number {
  if (intervalMinutes <= 0) return Math.round(minutes);
  return Math.round(minutes / intervalMinutes) * intervalMinutes;
}

/**
 * Clamp a minute value within working hours, taking appointment duration into account
 * so the appointment does not overflow beyond the end of the day.
 * Safely handles startHour = 0 (midnight edge case).
 */
export function clampMinutesToDayBounds(
  minutes: number,
  options?: {
    startHour?: number;
    endHour?: number;
    durationMinutes?: number;
  }
): number {
  const startHour = options?.startHour ?? DEFAULT_START_HOUR;
  const endHour = options?.endHour ?? DEFAULT_END_HOUR;
  const minMinutes = startHour * 60;
  const duration = options?.durationMinutes ?? 0;

  // The latest start time must allow the full appointment duration to finish before endHour
  const maxPossibleStart = endHour * 60 - Math.max(0, duration);
  const maxMinutes = Math.max(minMinutes, maxPossibleStart);

  if (minutes < minMinutes) return minMinutes;
  if (minutes > maxMinutes) return maxMinutes;
  return minutes;
}

// --- Coordinate to Minute Conversions ---

/**
 * Convert pixel Y offset relative to calendar top into raw minutes from midnight.
 */
export function yToMinutes(y: number, config?: CalendarGridConfig): number {
  const startHour = config?.startHour ?? DEFAULT_START_HOUR;
  const hourHeight = config?.hourHeight ?? DEFAULT_HOUR_HEIGHT;
  const hoursFromTop = y / hourHeight;
  return startHour * 60 + hoursFromTop * 60;
}

/**
 * Convert minutes from midnight into pixel Y offset relative to calendar top.
 */
export function minutesToY(
  minutes: number,
  config?: CalendarGridConfig
): number {
  const startHour = config?.startHour ?? DEFAULT_START_HOUR;
  const hourHeight = config?.hourHeight ?? DEFAULT_HOUR_HEIGHT;
  return ((minutes - startHour * 60) / 60) * hourHeight;
}

/**
 * Convert a Y pixel coordinate to a snapped, clamped time slot within day bounds.
 */
export function yToSnappedSlot(
  y: number,
  config?: CalendarGridConfig & {
    durationMinutes?: number;
    clamp?: boolean;
  }
): SnappedSlot {
  const rawMinutes = yToMinutes(y, config);
  const interval = config?.intervalMinutes ?? DEFAULT_INTERVAL_MINUTES;
  const snappedMinutes = snapMinutesToInterval(rawMinutes, interval);

  const shouldClamp = config?.clamp !== false;
  const finalMinutes = shouldClamp
    ? clampMinutesToDayBounds(snappedMinutes, {
        startHour: config?.startHour,
        endHour: config?.endHour,
        durationMinutes: config?.durationMinutes,
      })
    : snappedMinutes;

  const normalizedMinutes = Math.max(0, finalMinutes);
  const hour = Math.floor(normalizedMinutes / 60);
  const minute = normalizedMinutes % 60;
  const timeString = formatTimeString(hour, minute);
  const snappedY = minutesToY(finalMinutes, config);

  return {
    minutesFromMidnight: finalMinutes,
    hour,
    minute,
    timeString,
    snappedY,
  };
}

// --- Pointer & Delta Coordinate Helpers ---

/**
 * Convert viewport pointer position (clientY) and scroll offset to local calendar Y coordinate.
 */
export function pointerPositionToY(options: DragPositionOptions): number {
  const pointerOffsetY = options.pointerOffsetY ?? 0;
  const scrollTop = options.scrollTop ?? 0;
  return options.clientY - options.containerTop + scrollTop - pointerOffsetY;
}

/**
 * Calculate target Y from an initial Y plus drag delta and scroll change.
 */
export function deltaYToY(
  initialY: number,
  deltaY: number,
  scrollDelta: number = 0
): number {
  return initialY + deltaY + scrollDelta;
}

// --- Duration Preservation ---

/**
 * Calculate duration in milliseconds and minutes from start and end times.
 */
export function getAppointmentDuration(
  startTime: Date | string,
  endTime: Date | string
): { durationMs: number; durationMinutes: number } {
  const startMs = new Date(startTime).getTime();
  const endMs = new Date(endTime).getTime();
  const durationMs = Math.max(0, endMs - startMs);
  const durationMinutes = Math.round(durationMs / 60000);
  return { durationMs, durationMinutes };
}

/**
 * Preserves exact fixed appointment duration (startTime + durationMs = endTime).
 */
export function preserveAppointmentDuration(
  newStartTime: Date | string,
  durationMsOrMinutes: number,
  unit: "ms" | "minutes" = "ms"
): {
  startTime: string;
  endTime: string;
  durationMs: number;
  durationMinutes: number;
} {
  const startDate =
    newStartTime instanceof Date ? newStartTime : new Date(newStartTime);
  const durationMs =
    unit === "minutes"
      ? Math.round(durationMsOrMinutes * 60 * 1000)
      : durationMsOrMinutes;
  const durationMinutes = Math.round(durationMs / 60000);
  const endDate = new Date(startDate.getTime() + durationMs);

  return {
    startTime: startDate.toISOString(),
    endTime: endDate.toISOString(),
    durationMs,
    durationMinutes,
  };
}

// --- Reschedule Calculation & Timezone Math ---

/**
 * Convert drag Y position (or client coordinates / delta) into new appointment start/end
 * ISO strings in clinic timezone (default Asia/Riyadh), strictly preserving duration.
 */
export function calculateRescheduledAppointment(params: {
  originalStartTime: Date | string;
  originalEndTime: Date | string;
  calendarDate: Date | string;
  targetY?: number;
  clientPosition?: DragPositionOptions;
  deltaY?: { initialTop: number; deltaY: number; scrollDelta?: number };
  config?: CalendarGridConfig;
}): RescheduledAppointmentTimes {
  const { durationMs, durationMinutes } = getAppointmentDuration(
    params.originalStartTime,
    params.originalEndTime
  );

  let rawY = 0;
  if (params.targetY !== undefined) {
    rawY = params.targetY;
  } else if (params.clientPosition) {
    rawY = pointerPositionToY(params.clientPosition);
  } else if (params.deltaY) {
    rawY = deltaYToY(
      params.deltaY.initialTop,
      params.deltaY.deltaY,
      params.deltaY.scrollDelta
    );
  }

  const timeZone = params.config?.timeZone ?? DEFAULT_CLINIC_TIMEZONE;
  const gridConfig: CalendarGridConfig = {
    ...params.config,
    timeZone,
  };

  const slot = yToSnappedSlot(rawY, {
    ...gridConfig,
    durationMinutes,
    clamp: true,
  });

  const dateStr =
    params.calendarDate instanceof Date
      ? formatDateInputForTimeZone(params.calendarDate, timeZone)
      : params.calendarDate;

  // Convert local date + local slot time into UTC instant
  const startInstant = dateInputTimeUtcInstant(
    dateStr,
    { hour: slot.hour, minute: slot.minute },
    timeZone
  );

  // Preserve exact duration
  const endInstant = new Date(startInstant.getTime() + durationMs);

  return {
    startTime: startInstant.toISOString(),
    endTime: endInstant.toISOString(),
    durationMinutes,
    durationMs,
    snappedTime: slot.timeString,
    snappedY: slot.snappedY,
  };
}

/**
 * Convert UTC ISO appointment start & end times into top & height pixels
 * for calendar layout positioning.
 */
export function appointmentToSlotLayout(params: {
  startTime: Date | string;
  endTime: Date | string;
  config?: CalendarGridConfig;
}): {
  top: number;
  height: number;
  durationMinutes: number;
  durationMs: number;
  startHour: number;
  startMinute: number;
} {
  const start =
    params.startTime instanceof Date
      ? params.startTime
      : new Date(params.startTime);
  const end =
    params.endTime instanceof Date ? params.endTime : new Date(params.endTime);
  const zone = params.config?.timeZone ?? DEFAULT_CLINIC_TIMEZONE;
  const hourHeight = params.config?.hourHeight ?? DEFAULT_HOUR_HEIGHT;

  const { hour, minute } = getZonedHourMinute(start, zone);
  const minutesFromMidnight = hour * 60 + minute;
  const top = minutesToY(minutesFromMidnight, params.config);

  const durationMs = Math.max(0, end.getTime() - start.getTime());
  const durationMinutes = Math.round(durationMs / 60000);
  const height = (durationMinutes / 60) * hourHeight;

  return {
    top,
    height,
    durationMinutes,
    durationMs,
    startHour: hour,
    startMinute: minute,
  };
}

// --- Horizontal Lane / Column Bounds (LTR & RTL) ---

/**
 * Calculate horizontal lane bounds for multi-provider or week columns in LTR and RTL orientations.
 */
export function calculateLaneBounds(options: LaneLayoutOptions): LaneBounds[] {
  const numLanes = Math.max(1, Math.floor(options.numLanes));
  const timeGutter = Math.max(0, options.timeGutterWidth ?? 0);
  const availableWidth = Math.max(0, options.containerWidth - timeGutter);
  const laneWidth = availableWidth / numLanes;
  const isRtl = Boolean(options.isRtl ?? options.direction === "rtl");

  const bounds: LaneBounds[] = [];

  for (let i = 0; i < numLanes; i++) {
    if (isRtl) {
      // In RTL, Lane 0 starts at the right of the available grid area
      // Grid area is [0, availableWidth]; time gutter is on the right: [availableWidth, containerWidth]
      const right = availableWidth - i * laneWidth;
      const left = right - laneWidth;
      bounds.push({
        index: i,
        left: Math.round(left * 100) / 100,
        right: Math.round(right * 100) / 100,
        width: Math.round(laneWidth * 100) / 100,
      });
    } else {
      // In LTR, time gutter is on the left: [0, timeGutter]
      // Lane 0 starts at timeGutter
      const left = timeGutter + i * laneWidth;
      const right = left + laneWidth;
      bounds.push({
        index: i,
        left: Math.round(left * 100) / 100,
        right: Math.round(right * 100) / 100,
        width: Math.round(laneWidth * 100) / 100,
      });
    }
  }

  return bounds;
}

/**
 * Determine which lane index a horizontal X coordinate falls into, considering LTR or RTL.
 * Returns clamped index [0, numLanes - 1].
 */
export function getLaneIndexFromX(
  x: number,
  options: LaneLayoutOptions
): number {
  const numLanes = Math.max(1, Math.floor(options.numLanes));
  const timeGutter = Math.max(0, options.timeGutterWidth ?? 0);
  const availableWidth = Math.max(0, options.containerWidth - timeGutter);
  if (availableWidth <= 0) return 0;

  const laneWidth = availableWidth / numLanes;
  const isRtl = Boolean(options.isRtl ?? options.direction === "rtl");

  let relativeX: number;
  if (isRtl) {
    // In RTL, grid area is [0, availableWidth]
    relativeX = availableWidth - x;
  } else {
    // In LTR, grid area is [timeGutter, containerWidth]
    relativeX = x - timeGutter;
  }

  const rawIndex = Math.floor(relativeX / laneWidth);
  return Math.max(0, Math.min(numLanes - 1, rawIndex));
}

/**
 * Get the bounding rect of a specific lane by index in LTR or RTL.
 */
export function getLaneBoundsByIndex(
  index: number,
  options: LaneLayoutOptions
): LaneBounds | null {
  const bounds = calculateLaneBounds(options);
  return bounds[index] ?? null;
}

// --- Drop Target Validation ---

/**
 * Validate whether pointer drop position is inside the valid calendar grid or lane area.
 */
export function validateDropTarget(
  options: DropTargetValidationOptions
): DropTargetValidationResult {
  const { clientX, clientY, gridRect, laneOptions, tolerancePx = 0 } = options;

  const left = gridRect.left - tolerancePx;
  const top = gridRect.top - tolerancePx;
  const right =
    (gridRect.right ?? gridRect.left + (gridRect.width ?? 0)) + tolerancePx;
  const bottom =
    (gridRect.bottom ?? gridRect.top + (gridRect.height ?? 0)) + tolerancePx;

  const isInsideHorizontal = clientX >= left && clientX <= right;
  const isInsideVertical = clientY >= top && clientY <= bottom;

  if (!isInsideHorizontal && !isInsideVertical) {
    return { isValid: false, reason: "outside_grid" };
  }
  if (!isInsideHorizontal) {
    return { isValid: false, reason: "outside_horizontal" };
  }
  if (!isInsideVertical) {
    return { isValid: false, reason: "outside_vertical" };
  }

  // Inside grid rectangle. Now check lane bounds if lane options provided.
  if (laneOptions) {
    const relativeX = clientX - gridRect.left;
    const timeGutter = laneOptions.timeGutterWidth ?? 0;
    const isRtl = Boolean(laneOptions.isRtl ?? laneOptions.direction === "rtl");

    // Check if pointer is dropped within the non-droppable time gutter
    if (!isRtl && relativeX < timeGutter) {
      return { isValid: false, reason: "invalid_lane" };
    }
    if (isRtl && relativeX > laneOptions.containerWidth - timeGutter) {
      return { isValid: false, reason: "invalid_lane" };
    }

    const laneIndex = getLaneIndexFromX(relativeX, laneOptions);
    if (laneIndex < 0 || laneIndex >= laneOptions.numLanes) {
      return { isValid: false, reason: "invalid_lane" };
    }
    return { isValid: true, laneIndex };
  }

  return { isValid: true };
}

/**
 * Boolean helper for drop target validation.
 */
export function isDropTargetValid(
  options: DropTargetValidationOptions
): boolean {
  return validateDropTarget(options).isValid;
}
