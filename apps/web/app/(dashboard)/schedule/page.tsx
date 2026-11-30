"use client";

import { Suspense, useState, useRef, useEffect, useId, useMemo } from "react";
import { useSession } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  ChevronLeft,
  ChevronRight,
  Calendar,
  Clock,
  User,
  Filter,
  X,
  Loader2,
  Plus,
  Mail,
  Repeat2,
  Stethoscope,
  MapPin,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { PrepareFieldVisitLink } from "@/components/patients/prepare-field-visit-link";
import { Button } from "@/components/ui/button";
import { intlLocale, useTranslation } from "@/lib/i18n";
import { Bdi } from "@/lib/i18n/bdi";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/common/empty-state";
import { ActionConfirmationDialog } from "@/components/common/action-confirmation-dialog";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { CalendarSubscribe } from "@/components/schedule/calendar-subscribe";
import { cn } from "@/lib/utils";
import { providerDisplayName } from "@/lib/provider-display-name";
import { dateInputTimeUtcInstant } from "@/lib/date-input";
import {
  addCalendarDays,
  addCalendarMonths,
  buildMonthGrid,
  buildWeekDays,
  groupByCalendarDate,
  startOfCalendarDay,
  toISODate,
  type CalendarDay,
  type CalendarView,
} from "@/lib/scheduling/calendar-views";
import {
  APPOINTMENT_DURATION_MAX_MINUTES,
  APPOINTMENT_DURATION_MIN_MINUTES,
  APPOINTMENT_DURATION_STEP_MINUTES,
  APPOINTMENT_NOTES_MAX_LENGTH,
  APPOINTMENT_PATIENT_SEARCH_MAX_LENGTH,
  APPOINTMENT_RECURRENCE_INTERVAL_MAX,
  APPOINTMENT_RECURRENCE_INTERVAL_MIN,
  APPOINTMENT_RECURRENCE_OCCURRENCES_MAX,
  APPOINTMENT_RECURRENCE_OCCURRENCES_MIN,
  isAppointmentDateInputValid,
  isAppointmentDurationInputValid,
  isAppointmentNotesInputValid,
  isAppointmentPatientSearchInputValid,
  isAppointmentRecurrenceIntervalInputValid,
  isAppointmentRecurrenceOccurrencesInputValid,
} from "@/lib/scheduling/appointment-policy";
import {
  layoutOverlaps,
  type OverlapPosition,
} from "@/lib/scheduling/overlap-layout";
import {
  calculateRescheduledAppointment,
  pointerPositionToY,
  isDropTargetValid,
  yToSnappedSlot,
  getAppointmentDuration,
} from "@/lib/scheduling/slot-coordinates";

// --- Constants ---

const START_HOUR = 8;
const END_HOUR = 18;
const HOUR_HEIGHT = 60; // px per hour
const TOTAL_HOURS = END_HOUR - START_HOUR;
const CALENDAR_HEIGHT = TOTAL_HOURS * HOUR_HEIGHT;
const DEFAULT_APPOINTMENT_COLOR = "#0d9488";
const DIALOG_FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusElementAfterNavigation(elementId: string) {
  const startedAt = performance.now();
  function moveFocus() {
    const target = document.getElementById(elementId);
    if (target) {
      if (!target.hasAttribute("tabindex"))
        target.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: true });
      return;
    }
    if (performance.now() - startedAt < 5_000) {
      window.requestAnimationFrame(moveFocus);
    }
  }
  window.requestAnimationFrame(moveFocus);
}

type AppointmentStatus =
  | "scheduled"
  | "confirmed"
  | "checked_in"
  | "in_exam"
  | "checked_out"
  | "no_show"
  | "cancelled";

type ConfirmationContactMethod = "phone" | "email";

type RecurrenceFrequency = "weekly" | "monthly" | "annual";

const STATUS_COLORS: Record<AppointmentStatus, string> = {
  scheduled: "bg-blue-500",
  confirmed: "bg-blue-500",
  checked_in: "bg-amber-500",
  in_exam: "bg-amber-500",
  checked_out: "bg-green-500",
  no_show: "bg-red-500",
  cancelled: "bg-red-500",
};

const STATUS_LABELS: Record<AppointmentStatus, string> = {
  scheduled: "Scheduled",
  confirmed: "Confirmed",
  checked_in: "Checked In",
  in_exam: "In Exam",
  checked_out: "Checked Out",
  no_show: "No Show",
  cancelled: "Cancelled",
};

const STATUS_LABELS_AR: Record<AppointmentStatus, string> = {
  scheduled: "مجدول",
  confirmed: "مؤكد",
  checked_in: "تم تسجيل الوصول",
  in_exam: "في الفحص",
  checked_out: "تم تسجيل الخروج",
  no_show: "لم يحضر",
  cancelled: "ملغى",
};

function canCreateAppointmentsRole(role?: string | null): boolean {
  return role === "admin" || role === "veterinarian" || role === "front_desk";
}

function canUpdateAppointmentStatusRole(role?: string | null): boolean {
  return (
    role === "admin" ||
    role === "veterinarian" ||
    role === "technician" ||
    role === "front_desk"
  );
}

function canSendAppointmentRemindersRole(role?: string | null): boolean {
  return role === "admin" || role === "veterinarian" || role === "front_desk";
}

// --- Helpers ---

function formatDate(date: Date, locale: string = "en-US"): string {
  // Plain "ar-SA" renders Hijri dates; intlLocale keeps Gregorian + Latin digits.
  const loc = intlLocale(locale);
  return date.toLocaleDateString(loc, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function formatTime(date: Date, timeZone?: string | null, locale?: string): string {
  return date.toLocaleTimeString(intlLocale(locale), {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: timeZone ?? undefined,
  });
}

function getZonedHourMinute(
  date: Date,
  timeZone?: string | null
): { hour: number; minute: number } {
  if (!timeZone) return { hour: date.getHours(), minute: date.getMinutes() };

  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(date);
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    const minute = Number(parts.find((part) => part.type === "minute")?.value);
    if (Number.isFinite(hour) && Number.isFinite(minute)) {
      return { hour, minute };
    }
  } catch {
    // Fall back to browser-local positioning if the saved timezone is invalid.
  }

  return { hour: date.getHours(), minute: date.getMinutes() };
}

function formatTimeInput(date: Date, timeZone?: string | null): string {
  const { hour, minute } = getZonedHourMinute(date, timeZone);
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function appointmentDurationMinutes(start: Date, end: Date): number {
  const minutes = Math.round((end.getTime() - start.getTime()) / 60000);
  return isAppointmentDurationInputValid(minutes) ? minutes : 30;
}

function getTopOffset(time: Date, timeZone?: string | null): number {
  const { hour, minute } = getZonedHourMinute(time, timeZone);
  const hours = hour + minute / 60;
  return (hours - START_HOUR) * HOUR_HEIGHT;
}

function getAppointmentLayout(
  start: Date,
  end: Date,
  timeZone?: string | null
): {
  top: number;
  height: number;
} {
  const rawTop = getTopOffset(start, timeZone);
  const rawBottom = getTopOffset(end, timeZone);
  const top = Math.min(Math.max(rawTop, 0), CALENDAR_HEIGHT - 20);
  const bottom = Math.min(Math.max(rawBottom, top + 20), CALENDAR_HEIGHT);
  return { top, height: bottom - top };
}

function getAppointmentColor(appointment: Appointment): string {
  return appointment.typeColor || DEFAULT_APPOINTMENT_COLOR;
}

function appointmentStatusLabel(appointment: Appointment, isAr = false): string {
  if (
    appointment.status === "scheduled" &&
    (appointment.notes?.startsWith("[Online request]") ||
      appointment.notes?.startsWith("[Portal request]"))
  ) {
    return isAr ? "بانتظار التأكيد" : "Needs confirmation";
  }
  return (
    (isAr ? STATUS_LABELS_AR : STATUS_LABELS)[
      appointment.status as AppointmentStatus
    ] || appointment.status
  );
}

/** "14:30" -> "2:30 PM" / "2:30 م" without any timezone shift. */
function formatClockLabel(value: string, locale?: string): string {
  const [hour = 0, minute = 0] = value.split(":").map(Number);
  return new Date(Date.UTC(2000, 0, 1, hour, minute)).toLocaleTimeString(
    intlLocale(locale),
    { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" }
  );
}

/**
 * Today's calendar day at the clinic, as a browser-local midnight Date so it
 * lines up with the calendar grid. A browser in another timezone (or a laptop
 * left on UTC) would otherwise open "Today" on the wrong day near midnight.
 */
function clinicToday(timeZone?: string | null): Date {
  const [year, month, day] = toISODate(new Date(), timeZone)
    .split("-")
    .map(Number);
  return new Date(year!, (month ?? 1) - 1, day ?? 1);
}

function appointmentCountLabel(count: number, isAr = false): string {
  if (!isAr) return `${count} appointment${count !== 1 ? "s" : ""}`;
  if (count === 0) return "لا توجد مواعيد";
  if (count === 1) return "موعد واحد";
  if (count === 2) return "موعدان";
  if (count <= 10) return `${count} مواعيد`;
  return `${count} موعدًا`;
}

function sortAppointments(appointments: Appointment[]): Appointment[] {
  return [...appointments].sort(
    (a, b) =>
      new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
  );
}

/** Side-by-side columns for concurrent appointments (never stacked). */
function buildOverlapLayout(
  appointments: Appointment[]
): Map<string, OverlapPosition> {
  return layoutOverlaps(
    appointments.map((appt) => ({
      id: appt.id,
      startMs: new Date(appt.startTime).getTime(),
      endMs: new Date(appt.endTime).getTime(),
    }))
  );
}

/**
 * One lane per doctor for the day view, derived from the day's own
 * appointments (works even when the only provider is the practice admin).
 * Unassigned appointments (tech work like nail trims) share a Team lane.
 */
function buildDayLanes(
  appointments: Appointment[],
  isAr = false
): { key: string; label: string; appointments: Appointment[] }[] {
  const byDoctor = new Map<string, { label: string; appointments: Appointment[] }>();
  for (const appt of appointments) {
    const key = appt.doctorId ?? "team";
    const existing = byDoctor.get(key);
    if (existing) {
      existing.appointments.push(appt);
    } else {
      byDoctor.set(key, {
        label: appt.doctorId
          ? appt.doctorName ?? (isAr ? "طبيب" : "Doctor")
          : isAr
            ? "الفريق"
            : "Team",
        appointments: [appt],
      });
    }
  }
  const lanes = [...byDoctor.entries()].map(([key, lane]) => ({
    key,
    label: lane.label,
    appointments: lane.appointments,
  }));
  // Doctors alphabetically, the shared Team lane last.
  lanes.sort((a, b) => {
    if (a.key === "team") return 1;
    if (b.key === "team") return -1;
    return a.label.localeCompare(b.label);
  });
  return lanes;
}

function formatToolbarDate(
  date: Date,
  view: CalendarView,
  locale: string = "en-US"
): string {
  const loc = intlLocale(locale);
  if (view === "month") {
    return date.toLocaleDateString(loc, {
      month: "long",
      year: "numeric",
    });
  }

  if (view === "week") {
    const days = buildWeekDays(date);
    const start = days[0]!;
    const end = days[6]!;
    const sameMonth =
      start.getMonth() === end.getMonth() &&
      start.getFullYear() === end.getFullYear();

    if (sameMonth) {
      // Let Intl order day/month/year: the hand-built "Mar 2-8, 2026"
      // read backwards in Arabic.
      const rangeFormatter = new Intl.DateTimeFormat(loc, {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
      if (typeof rangeFormatter.formatRange === "function") {
        return rangeFormatter.formatRange(start, end);
      }
      return `${start.toLocaleDateString(loc, {
        month: "short",
      })} ${start.getDate()}-${end.getDate()}, ${end.getFullYear()}`;
    }

    return `${start.toLocaleDateString(loc, {
      month: "short",
      day: "numeric",
    })} - ${end.toLocaleDateString(loc, {
      month: "short",
      day: "numeric",
      year: "numeric",
    })}`;
  }

  return formatDate(date, locale);
}

function getSnappedTimeFromY(y: number): string {
  const hoursFromTop = y / HOUR_HEIGHT;
  const totalMinutes = Math.round((START_HOUR + hoursFromTop) * 60);
  const snapped = Math.round(totalMinutes / 30) * 30;
  const clamped = Math.min(
    Math.max(snapped, START_HOUR * 60),
    (END_HOUR - 0.5) * 60
  );
  const hour = Math.floor(clamped / 60);
  const min = clamped % 60;
  return `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

function appointmentInstantFromDateAndTime(
  date: string,
  time: string,
  timeZone?: string | null
): Date {
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  return dateInputTimeUtcInstant(date, { hour, minute }, timeZone);
}

// --- Types for appointment from API ---

type Appointment = {
  id: string;
  startTime: Date | string;
  endTime: Date | string;
  status: string;
  notes: string | null;
  recurringSeriesId: string | null;
  patientName: string | null;
  patientSpecies: string | null;
  patientId: string | null;
  clientFirstName: string | null;
  clientLastName: string | null;
  clientEmail: string | null;
  clientPhone: string | null;
  clientId: string | null;
  doctorName: string | null;
  doctorId: string | null;
  typeName: string | null;
  typeColor: string | null;
  typeDuration: number | null;
  typeRequiresDoctor: number | null;
  roomName: string | null;
  roomId: string | null;
  locationName: string | null;
  locationId: string | null;
  updatedAt?: Date | string | null;
};

// --- Drag-and-Drop Types ---

type DragState = {
  appointmentId: string;
  originalStartTime: string;
  originalEndTime: string;
  /** Pixel offset from pointer to top of appointment card */
  pointerOffsetY: number;
  /** Current ghost Y position (pixels from calendar top) */
  ghostY: number;
  /** Current ghost height (pixels) */
  ghostHeight: number;
  /** Snapped start time string for preview */
  previewTime: string;
  /** Whether the drop position is inside the valid grid */
  isValidDrop: boolean;
};

/** Returns true if an appointment status allows drag-rescheduling. */
function isDraggableStatus(status: string): boolean {
  return status === "scheduled" || status === "confirmed";
}

// --- Components ---

function StatusDot({ status }: { status: string }) {
  const colorClass = STATUS_COLORS[status as AppointmentStatus] || "bg-gray-400";
  return (
    <span
      className={cn("inline-block h-2 w-2 rounded-full shrink-0", colorClass)}
    />
  );
}

function TimeSlots() {
  const { locale } = useTranslation();
  const slots = [];
  for (let hour = START_HOUR; hour <= END_HOUR; hour++) {
    const label = new Date(Date.UTC(2000, 0, 1, hour)).toLocaleTimeString(
      intlLocale(locale),
      { hour: "numeric", hour12: true, timeZone: "UTC" }
    );
    slots.push(
      <div
        key={hour}
        className="relative"
        style={{ height: hour < END_HOUR ? HOUR_HEIGHT : 0 }}
      >
        <span className="absolute -top-3 end-3 text-xs text-muted-foreground select-none">
          {label}
        </span>
      </div>
    );
  }
  return <div className="w-16 shrink-0 pt-0">{slots}</div>;
}

function GridLines() {
  const lines = [];
  for (let hour = START_HOUR; hour < END_HOUR; hour++) {
    lines.push(
      <div
        key={`h-${hour}`}
        className="absolute left-0 right-0 border-t border-border"
        style={{ top: (hour - START_HOUR) * HOUR_HEIGHT }}
      />
    );
    // Half-hour dashed line
    lines.push(
      <div
        key={`hh-${hour}`}
        className="absolute left-0 right-0 border-t border-border/40 border-dashed"
        style={{ top: (hour - START_HOUR) * HOUR_HEIGHT + HOUR_HEIGHT / 2 }}
      />
    );
  }
  // Bottom line
  lines.push(
    <div
      key="bottom"
      className="absolute left-0 right-0 border-t border-border"
      style={{ top: TOTAL_HOURS * HOUR_HEIGHT }}
    />
  );
  return <>{lines}</>;
}

function AppointmentBlock({
  appointment,
  timeZone,
  onClick,
  position,
  canDrag,
  onDragStart,
  isDragging,
}: {
  appointment: Appointment;
  timeZone?: string | null;
  onClick: () => void;
  position?: OverlapPosition;
  canDrag?: boolean;
  onDragStart?: (e: React.PointerEvent, appointment: Appointment, cardTop: number) => void;
  isDragging?: boolean;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const start = new Date(appointment.startTime);
  const end = new Date(appointment.endTime);
  const { top, height } = getAppointmentLayout(start, end, timeZone);
  const bgColor = getAppointmentColor(appointment);
  // Concurrent appointments split the column width; a lone appointment
  // keeps the old full-width look.
  const widthPct = 100 / (position?.columns ?? 1);
  const leftPct = (position?.column ?? 0) * widthPct;

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "absolute rounded-md px-2 py-1 text-start text-xs overflow-hidden cursor-pointer transition-opacity hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-1",
        isDragging && "opacity-40"
      )}
      style={{
        top,
        height,
        insetInlineStart: `calc(${leftPct}% + 3px)`,
        width: `calc(${widthPct}% - 6px)`,
        backgroundColor: `${bgColor}20`,
        borderInlineStart: `3px solid ${bgColor}`,
      }}
    >
      <div className="flex items-center gap-1.5 font-medium text-foreground truncate">
        {canDrag && onDragStart && (
          <span
            role="button"
            aria-label={isAr ? "اسحب لتغيير الموعد" : "Drag to reschedule"}
            className="drag-handle shrink-0 cursor-grab active:cursor-grabbing text-muted-foreground/60 hover:text-muted-foreground touch-none select-none"
            style={{ touchAction: "none" }}
            onPointerDown={(e) => {
              e.stopPropagation();
              onDragStart(e, appointment, top);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                onClick();
              }
            }}
            tabIndex={0}
          >
            ⠿
          </span>
        )}
        <StatusDot status={appointment.status} />
        <span className="truncate">
          {appointment.patientName || (isAr ? "مريض غير معروف" : "Unknown Patient")}
        </span>
      </div>
      {height >= 36 && (
        <div className="text-muted-foreground truncate mt-0.5">
          {appointment.typeName || (isAr ? "موعد" : "Appointment")} &middot;{" "}
          {formatTime(start, timeZone, locale)} - {formatTime(end, timeZone, locale)}
          {appointment.locationName ? ` · ${appointment.locationName}` : ""}
        </div>
      )}
    </button>
  );
}

function DayCalendar({
  appointments,
  timeZone,
  showNowLine,
  nowTop,
  onSlotClick,
  onAppointmentClick,
  onDragReschedule,
  calendarDate,
  canRescheduleAppointment,
}: {
  appointments: Appointment[];
  timeZone?: string | null;
  showNowLine: boolean;
  nowTop: number;
  onSlotClick?: (y: number) => void;
  onAppointmentClick: (appointment: Appointment) => void;
  onDragReschedule?: (
    id: string,
    newStartTime: string,
    newEndTime: string,
    expectedUpdatedAt: string | null
  ) => void;
  calendarDate?: Date;
  canRescheduleAppointment?: (appointment: Appointment) => boolean;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  // A real clinic day: one lane per doctor (plus a Team lane for
  // unassigned/tech work). With one provider or none it stays the single
  // clean column it always was.
  const lanes = buildDayLanes(appointments, isAr);
  const showLanes = lanes.length > 1;

  // Drag state
  const [dragState, setDragState] = useState<DragState | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const dragDataRef = useRef<{
    appointment: Appointment;
    scrollTopAtDragStart: number;
  } | null>(null);

  // Scroll while dragging near edges
  const autoScrollRef = useRef<number | null>(null);

  const stopAutoScroll = () => {
    if (autoScrollRef.current !== null) {
      cancelAnimationFrame(autoScrollRef.current);
      autoScrollRef.current = null;
    }
  };

  const getCalendarY = (clientY: number, pointerOffsetY: number): number => {
    const container = scrollContainerRef.current;
    if (!container) return 0;
    const rect = container.getBoundingClientRect();
    return pointerPositionToY({
      clientY,
      containerTop: rect.top,
      scrollTop: container.scrollTop,
      pointerOffsetY,
    });
  };

  const getSnappedGhostFromY = (
    rawY: number,
    durationMs: number
  ): { ghostY: number; previewTime: string; height: number } => {
    const durationMinutes = Math.round(durationMs / 60000);
    const slot = yToSnappedSlot(rawY, {
      startHour: START_HOUR,
      endHour: END_HOUR,
      hourHeight: HOUR_HEIGHT,
      intervalMinutes: 15,
      durationMinutes,
      timeZone,
    });
    const height = (durationMinutes / 60) * HOUR_HEIGHT;
    return {
      ghostY: slot.snappedY,
      previewTime: slot.timeString,
      height,
    };
  };

  const getIsInsideGrid = (clientX: number, clientY: number): boolean => {
    const container = scrollContainerRef.current;
    if (!container) return false;
    const rect = container.getBoundingClientRect();
    return isDropTargetValid({
      clientX,
      clientY,
      gridRect: rect,
    });
  };

  const handleDragStart = (
    e: React.PointerEvent,
    appointment: Appointment,
    cardTop: number
  ) => {
    if (!onDragReschedule) return;
    if (!isDraggableStatus(appointment.status)) return;
    if (canRescheduleAppointment && !canRescheduleAppointment(appointment)) return;

    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

    const startMs = new Date(appointment.startTime).getTime();
    const endMs = new Date(appointment.endTime).getTime();
    const durationMs = endMs - startMs;

    const container = scrollContainerRef.current;
    const scrollTop = container?.scrollTop ?? 0;
    // Offset within card where user clicked (relative to card top)
    const container2 = container?.getBoundingClientRect();
    const calY = container2
      ? e.clientY - container2.top + scrollTop
      : 0;
    const pointerOffsetY = calY - cardTop;

    const { ghostY, previewTime, height } = getSnappedGhostFromY(
      calY - pointerOffsetY,
      durationMs
    );

    dragDataRef.current = {
      appointment,
      scrollTopAtDragStart: scrollTop,
    };

    setDragState({
      appointmentId: appointment.id,
      originalStartTime: String(appointment.startTime),
      originalEndTime: String(appointment.endTime),
      pointerOffsetY,
      ghostY,
      ghostHeight: height,
      previewTime,
      isValidDrop: true,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragState || !dragDataRef.current) return;
    e.preventDefault();

    const { appointment } = dragDataRef.current;
    const startMs = new Date(appointment.startTime).getTime();
    const endMs = new Date(appointment.endTime).getTime();
    const durationMs = endMs - startMs;

    const rawY = getCalendarY(e.clientY, dragState.pointerOffsetY);
    const isValid = getIsInsideGrid(e.clientX, e.clientY);
    const { ghostY, previewTime, height } = getSnappedGhostFromY(rawY, durationMs);

    setDragState((prev) =>
      prev
        ? {
            ...prev,
            ghostY,
            ghostHeight: height,
            previewTime,
            isValidDrop: isValid,
          }
        : null
    );

    // Auto-scroll when near edges
    const container = scrollContainerRef.current;
    if (container) {
      const rect = container.getBoundingClientRect();
      const edgeThreshold = 60;
      const scrollSpeed = 8;

      stopAutoScroll();

      if (e.clientY < rect.top + edgeThreshold) {
        const scroll = () => {
          container.scrollTop -= scrollSpeed;
          autoScrollRef.current = requestAnimationFrame(scroll);
        };
        autoScrollRef.current = requestAnimationFrame(scroll);
      } else if (e.clientY > rect.bottom - edgeThreshold) {
        const scroll = () => {
          container.scrollTop += scrollSpeed;
          autoScrollRef.current = requestAnimationFrame(scroll);
        };
        autoScrollRef.current = requestAnimationFrame(scroll);
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    stopAutoScroll();
    if (!dragState || !dragDataRef.current || !onDragReschedule || !calendarDate) {
      setDragState(null);
      dragDataRef.current = null;
      return;
    }

    const { appointment } = dragDataRef.current;
    const isValid = dragState.isValidDrop && getIsInsideGrid(e.clientX, e.clientY);

    if (!isValid) {
      // Drop outside grid — cancel cleanly
      setDragState(null);
      dragDataRef.current = null;
      return;
    }

    const rawY = getCalendarY(e.clientY, dragState.pointerOffsetY);
    const rescheduled = calculateRescheduledAppointment({
      originalStartTime: appointment.startTime,
      originalEndTime: appointment.endTime,
      calendarDate,
      targetY: rawY,
      config: {
        startHour: START_HOUR,
        endHour: END_HOUR,
        hourHeight: HOUR_HEIGHT,
        intervalMinutes: 15,
        timeZone,
      },
    });

    const newStartIso = rescheduled.startTime;
    const newEndIso = rescheduled.endTime;

    // Skip if unchanged
    const originalStartIso = new Date(appointment.startTime).toISOString();
    if (newStartIso === originalStartIso) {
      setDragState(null);
      dragDataRef.current = null;
      return;
    }

    const expectedUpdatedAt = appointment.updatedAt
      ? new Date(appointment.updatedAt as string | Date).toISOString()
      : null;

    setDragState(null);
    dragDataRef.current = null;

    onDragReschedule(appointment.id, newStartIso, newEndIso, expectedUpdatedAt);
  };

  const handlePointerCancel = () => {
    stopAutoScroll();
    setDragState(null);
    dragDataRef.current = null;
  };

  const laneColumn = (laneAppointments: Appointment[], key: string) => {
    const layout = buildOverlapLayout(laneAppointments);
    const isDraggingInThisLane = dragState
      ? laneAppointments.some((a) => a.id === dragState.appointmentId)
      : false;

    return (
      <div
        key={key}
        ref={key === "all" || (!showLanes && key) ? columnRef : undefined}
        className={cn(
          "relative flex-1 border-s border-border",
          onSlotClick && !dragState && "cursor-pointer"
        )}
        style={{ height: CALENDAR_HEIGHT, minWidth: showLanes ? 160 : undefined }}
        onClick={(e) => {
          if (dragState) return;
          if (!onSlotClick) return;
          if ((e.target as HTMLElement).closest("button")) return;
          const rect = e.currentTarget.getBoundingClientRect();
          onSlotClick(e.clientY - rect.top);
        }}
      >
        <GridLines />

        {showNowLine && (
          <div
            className="absolute left-0 right-0 z-10 flex items-center"
            style={{ top: nowTop }}
          >
            <div className="h-2.5 w-2.5 rounded-full bg-red-500 -ms-1" />
            <div className="flex-1 border-t-2 border-red-500" />
          </div>
        )}

        {/* Ghost / drop preview indicator */}
        {dragState && isDraggingInThisLane && (
          <div
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute left-1 right-1 rounded-md border-2 border-dashed z-20 flex items-start px-2 py-1 text-xs font-medium",
              dragState.isValidDrop
                ? "border-primary bg-primary/10 text-primary"
                : "border-destructive bg-destructive/10 text-destructive"
            )}
            style={{
              top: dragState.ghostY,
              height: dragState.ghostHeight,
            }}
          >
            {dragState.isValidDrop
              ? formatClockLabel(dragState.previewTime, locale)
              : isAr
                ? "إلغاء"
                : "Cancel"}
          </div>
        )}

        {laneAppointments.map((appt) => {
          const isDragging = dragState?.appointmentId === appt.id;
          const canDrag =
            !!onDragReschedule &&
            isDraggableStatus(appt.status) &&
            (!canRescheduleAppointment || canRescheduleAppointment(appt));
          return (
            <AppointmentBlock
              key={appt.id}
              appointment={appt}
              timeZone={timeZone}
              onClick={() => {
                if (dragState) return;
                onAppointmentClick(appt);
              }}
              position={layout.get(appt.id)}
              canDrag={canDrag}
              onDragStart={canDrag ? handleDragStart : undefined}
              isDragging={isDragging}
            />
          );
        })}
      </div>
    );
  };

  return (
    <div className="mt-4 overflow-hidden rounded-lg border border-border bg-card">
      <div className="overflow-x-auto">
        <div
          style={{
            minWidth: showLanes ? 64 + lanes.length * 160 : undefined,
          }}
        >
          {showLanes && (
            <div className="flex border-b border-border bg-muted/30">
              <div className="w-16 shrink-0" />
              {lanes.map((lane) => (
                <div
                  key={lane.key}
                  className="flex-1 border-s border-border px-3 py-2"
                  style={{ minWidth: 160 }}
                >
                  <p className="truncate text-sm font-medium">{lane.label}</p>
                  <p className="text-xs text-muted-foreground">
                    {appointmentCountLabel(lane.appointments.length, isAr)}
                  </p>
                </div>
              ))}
            </div>
          )}

          <div
            ref={scrollContainerRef}
            className="flex overflow-y-auto"
            style={{
              maxHeight: "calc(100vh - 220px)",
              touchAction: "pan-y",
            }}
            onPointerMove={dragState ? handlePointerMove : undefined}
            onPointerUp={dragState ? handlePointerUp : undefined}
            onPointerCancel={dragState ? handlePointerCancel : undefined}
          >
            <TimeSlots />

            {appointments.length > 0 ? (
              showLanes ? (
                lanes.map((lane) => laneColumn(lane.appointments, lane.key))
              ) : (
                laneColumn(appointments, "all")
              )
            ) : (
              <div
                className={cn(
                  "relative flex-1 border-s border-border",
                  onSlotClick && "cursor-pointer"
                )}
                style={{ height: CALENDAR_HEIGHT }}
                onClick={(e) => {
                  if (!onSlotClick) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  onSlotClick(e.clientY - rect.top);
                }}
              >
                <GridLines />
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="text-center">
                    <Calendar className="mx-auto h-8 w-8 text-muted-foreground/40" />
                    <p className="mt-2 text-sm text-muted-foreground">
                      {isAr ? "لا توجد مواعيد في هذا اليوم" : "No appointments for this day"}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {appointments.length > 0 && (
        <div className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
          {appointmentCountLabel(appointments.length, isAr)}
          {showLanes &&
            (isAr ? ` · ${lanes.length} مسارات` : ` · ${lanes.length} lanes`)}
        </div>
      )}
    </div>
  );
}

function PhoneAgenda({
  appointments,
  timeZone,
  view,
  onAppointmentClick,
}: {
  appointments: Appointment[];
  timeZone?: string | null;
  view: CalendarView;
  onAppointmentClick: (appointment: Appointment) => void;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const appointmentsByDay = new Map<string, Appointment[]>();

  for (const appointment of appointments) {
    const dateKey = toISODate(new Date(appointment.startTime), timeZone);
    const dayAppointments = appointmentsByDay.get(dateKey);
    if (dayAppointments) {
      dayAppointments.push(appointment);
    } else {
      appointmentsByDay.set(dateKey, [appointment]);
    }
  }

  const rangeLabel = isAr
    ? view === "day"
      ? "اليوم"
      : view === "week"
        ? "الأسبوع"
        : "الشهر"
    : view === "day"
      ? "Day"
      : view === "week"
        ? "Week"
        : "Month";
  const agendaTitle = isAr ? `مواعيد ${rangeLabel}` : `${rangeLabel} agenda`;

  return (
    <section
      aria-label={isAr ? agendaTitle : `${rangeLabel} appointment agenda`}
      className="mt-4 max-w-full space-y-4 overflow-hidden sm:hidden"
    >
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-sm font-semibold">{agendaTitle}</h4>
        <span className="text-xs text-muted-foreground">
          {appointmentCountLabel(appointments.length, isAr)}
        </span>
      </div>

      {appointments.length === 0 ? (
        <div className="rounded-lg border border-border bg-card px-4 py-8 text-center">
          <Calendar className="mx-auto h-8 w-8 text-muted-foreground/40" />
          <p className="mt-2 text-sm font-medium">
            {isAr ? "لا توجد مواعيد" : "No appointments"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {isAr ? `لا مواعيد في ${rangeLabel} المحدد.` : `The selected ${view} is clear.`}
          </p>
        </div>
      ) : (
        Array.from(appointmentsByDay.entries()).map(
          ([dateKey, dayAppointments]) => (
            <div key={dateKey} className="min-w-0 space-y-2">
              {view !== "day" && (
                <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {new Date(
                    dayAppointments[0]!.startTime
                  ).toLocaleDateString(intlLocale(locale), {
                    weekday: "long",
                    month: "short",
                    day: "numeric",
                    timeZone: timeZone ?? undefined,
                  })}
                </h5>
              )}
              {dayAppointments.map((appointment) => {
                const start = new Date(appointment.startTime);
                const end = new Date(appointment.endTime);
                const patientName =
                  appointment.patientName ||
                  (isAr ? "مريض غير معروف" : "Unknown Patient");
                const clientName = [
                  appointment.clientFirstName,
                  appointment.clientLastName,
                ]
                  .filter(Boolean)
                  .join(" ");
                const careTeam = providerDisplayName(
                  appointment.doctorName,
                  isAr ? "الفريق" : "Team",
                );
                const place = [
                  appointment.locationName,
                  appointment.roomName,
                ]
                  .filter(Boolean)
                  .join(" · ");

                return (
                  <button
                    key={appointment.id}
                    type="button"
                    onClick={() => onAppointmentClick(appointment)}
                    aria-label={
                      isAr
                        ? `فتح موعد ${patientName} الساعة ${formatTime(start, timeZone, locale)}`
                        : `Open ${patientName} appointment at ${formatTime(start, timeZone, locale)}`
                    }
                    className="min-h-11 w-full overflow-hidden rounded-lg border border-border bg-card p-3 text-start transition-colors hover:bg-muted/30 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    style={{
                      borderInlineStartColor: getAppointmentColor(appointment),
                      borderInlineStartWidth: 3,
                    }}
                  >
                    <span className="flex min-w-0 items-start justify-between gap-3">
                      <span className="min-w-0">
                        <span className="block text-xs font-medium text-muted-foreground">
                          {formatTime(start, timeZone, locale)}–
                          {formatTime(end, timeZone, locale)}
                        </span>
                        <span className="mt-0.5 block truncate text-sm font-semibold text-foreground">
                          {patientName}
                        </span>
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-muted px-2 py-1 text-[11px] font-medium text-muted-foreground">
                        <StatusDot status={appointment.status} />
                        {appointmentStatusLabel(appointment, isAr)}
                      </span>
                    </span>
                    <span className="mt-2 block min-w-0 space-y-1 text-xs text-muted-foreground">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <User className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          {clientName || (isAr ? "لا يوجد عميل مسجّل" : "Client not listed")}
                          {appointment.patientSpecies
                            ? ` · ${appointment.patientSpecies}`
                            : ""}
                        </span>
                      </span>
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Stethoscope className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          {careTeam}
                          {place ? ` · ${place}` : ""}
                        </span>
                      </span>
                      <span className="block truncate font-medium text-foreground">
                        {appointment.typeName || (isAr ? "موعد" : "Appointment")}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )
        )
      )}
    </section>
  );
}

function WeekCalendar({
  days,
  appointmentsByDate,
  timeZone,
  todayKey,
  showNowLine,
  nowTop,
  onSlotClick,
  onAppointmentClick,
}: {
  days: Date[];
  appointmentsByDate: Record<string, Appointment[]>;
  timeZone?: string | null;
  todayKey: string;
  showNowLine: boolean;
  nowTop: number;
  onSlotClick?: (date: Date, y: number) => void;
  onAppointmentClick: (appointment: Appointment) => void;
}) {
  const { locale } = useTranslation();
  return (
    <div className="mt-4 overflow-hidden rounded-lg border border-border bg-card">
      <div className="overflow-auto">
        <div className="min-w-[920px]">
          <div className="flex border-b border-border bg-muted/30">
            <div className="w-16 shrink-0" />
            <div className="grid flex-1 grid-cols-7">
              {days.map((day) => {
                const key = toISODate(day);
                const dayAppointments = appointmentsByDate[key] ?? [];
                const isToday = key === todayKey;

                return (
                  <div
                    key={key}
                    className={cn(
                      "border-s border-border px-3 py-2",
                      isToday && "bg-primary/5"
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-medium uppercase text-muted-foreground">
                          {day.toLocaleDateString(intlLocale(locale), { weekday: "short" })}
                        </p>
                        <p
                          className={cn(
                            "text-lg font-semibold",
                            isToday && "text-primary"
                          )}
                        >
                          {day.getDate()}
                        </p>
                      </div>
                      <span className="rounded-full bg-background px-2 py-0.5 text-xs text-muted-foreground">
                        {dayAppointments.length}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex overflow-auto" style={{ maxHeight: "calc(100vh - 270px)" }}>
            <TimeSlots />
            <div className="grid flex-1 grid-cols-7" style={{ height: CALENDAR_HEIGHT }}>
              {days.map((day) => {
                const key = toISODate(day);
                const isToday = key === todayKey;
                const dayAppointments = sortAppointments(appointmentsByDate[key] ?? []);
                const dayLayout = buildOverlapLayout(dayAppointments);

                return (
                  <div
                    key={key}
                    className={cn(
                      "relative border-s border-border",
                      onSlotClick && "cursor-pointer",
                      isToday && "bg-primary/5"
                    )}
                    onClick={(e) => {
                      if (!onSlotClick) return;
                      if ((e.target as HTMLElement).closest("button")) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      onSlotClick(day, e.clientY - rect.top);
                    }}
                  >
                    <GridLines />
                    {showNowLine && isToday && (
                      <div
                        className="absolute left-0 right-0 z-10 flex items-center"
                        style={{ top: nowTop }}
                      >
                        <div className="h-2.5 w-2.5 rounded-full bg-red-500 -ms-1" />
                        <div className="flex-1 border-t-2 border-red-500" />
                      </div>
                    )}
                    {dayAppointments.map((appt) => (
                      <AppointmentBlock
                        key={appt.id}
                        appointment={appt}
                        timeZone={timeZone}
                        onClick={() => onAppointmentClick(appt)}
                        position={dayLayout.get(appt.id)}
                      />
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function AppointmentChip({
  appointment,
  timeZone,
  onClick,
}: {
  appointment: Appointment;
  timeZone?: string | null;
  onClick: () => void;
}) {
  const { locale } = useTranslation();
  const start = new Date(appointment.startTime);
  const color = getAppointmentColor(appointment);

  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-6 w-full items-center gap-1.5 rounded-md border px-2 py-1 text-start text-[11px] leading-tight transition-opacity hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-1"
      style={{
        backgroundColor: `${color}18`,
        borderColor: `${color}55`,
      }}
    >
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
      <span className="min-w-0 flex-1 truncate">
        {formatTime(start, timeZone, locale)}{" "}
        {appointment.patientName || (locale === "ar" ? "غير معروف" : "Unknown")}
        {appointment.locationName ? ` · ${appointment.locationName}` : ""}
      </span>
    </button>
  );
}

function MonthCalendar({
  days,
  appointmentsByDate,
  currentDate,
  timeZone,
  todayKey,
  canCreateAppointments,
  onCreateClick,
  onDayOpen,
  onAppointmentClick,
}: {
  days: CalendarDay[];
  appointmentsByDate: Record<string, Appointment[]>;
  currentDate: Date;
  timeZone?: string | null;
  todayKey: string;
  canCreateAppointments: boolean;
  onCreateClick: (date: Date) => void;
  onDayOpen: (date: Date) => void;
  onAppointmentClick: (appointment: Appointment) => void;
}) {
  const { locale } = useTranslation();
  const weekLabels = buildWeekDays(currentDate).map((day) =>
    day.toLocaleDateString(intlLocale(locale), { weekday: "short" })
  );

  return (
    <div className="mt-4 overflow-hidden rounded-lg border border-border bg-card">
      <div className="grid grid-cols-7 border-b border-border bg-muted/30">
        {weekLabels.map((label) => (
          <div
            key={label}
            className="border-s border-border px-3 py-2 first:border-s-0"
          >
            <p className="text-xs font-medium uppercase text-muted-foreground">
              {label}
            </p>
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((day) => {
          const appointments = sortAppointments(
            appointmentsByDate[day.dateKey] ?? []
          );
          const isToday = day.dateKey === todayKey;
          const visibleAppointments = appointments.slice(0, 3);
          const hiddenCount = appointments.length - visibleAppointments.length;

          return (
            <div
              key={day.dateKey}
              className={cn(
                "min-h-[8.5rem] border-s border-t border-border p-2 first:border-s-0",
                !day.isCurrentMonth && "bg-muted/20 text-muted-foreground",
                isToday && "bg-primary/5"
              )}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  className={cn(
                    "h-7 min-w-7 rounded-md px-2 text-sm font-medium hover:bg-muted focus:outline-none focus:ring-2 focus:ring-ring",
                    isToday && "bg-primary text-primary-foreground hover:bg-primary/90"
                  )}
                  onClick={() => onDayOpen(day.date)}
                  aria-label={
                    locale === "ar"
                      ? `فتح يوم ${day.date.toLocaleDateString(intlLocale(locale), { weekday: "long", day: "numeric", month: "long" })}`
                      : `Open ${day.date.toLocaleDateString(intlLocale(locale), { weekday: "long", day: "numeric", month: "long" })}`
                  }
                  aria-current={isToday ? "date" : undefined}
                >
                  {day.date.getDate()}
                </button>
                {canCreateAppointments && (
                  <button
                    type="button"
                    className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                    onClick={() => onCreateClick(day.date)}
                    aria-label={
                      locale === "ar"
                        ? `إنشاء موعد في ${day.date.toLocaleDateString(intlLocale(locale))}`
                        : `Create appointment on ${day.date.toLocaleDateString(intlLocale(locale))}`
                    }
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div className="space-y-1">
                {visibleAppointments.map((appt) => (
                  <AppointmentChip
                    key={appt.id}
                    appointment={appt}
                    timeZone={timeZone}
                    onClick={() => onAppointmentClick(appt)}
                  />
                ))}
                {hiddenCount > 0 && (
                  <button
                    type="button"
                    className="w-full rounded-md px-2 py-1 text-start text-[11px] font-medium text-muted-foreground hover:bg-muted focus:outline-none focus:ring-2 focus:ring-ring"
                    onClick={() => onDayOpen(day.date)}
                  >
                    {locale === "ar" ? `+${hiddenCount} أخرى` : `+${hiddenCount} more`}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AppointmentDetailPopover({
  appointment,
  timeZone,
  onClose,
  onStatusChange,
  onReschedule,
  onCancelRecurringSeries,
  onDelete,
  isDeleting,
  canUpdateStatus,
  canManageSchedule,
  canSendReminders,
  isUpdating,
  isRescheduling,
  isCancellingSeries,
}: {
  appointment: Appointment;
  timeZone?: string | null;
  onClose: () => void;
  onStatusChange: (
    id: string,
    status: AppointmentStatus,
    confirmationContactMethod?: ConfirmationContactMethod
  ) => void;
  onReschedule: (input: {
    id: string;
    startTime: string;
    endTime: string;
    locationId: string;
    doctorId: string | null;
    roomId: string | null;
  }) => void;
  onCancelRecurringSeries: (seriesId: string) => void;
  onDelete: (id: string, reason: string) => void;
  isDeleting: boolean;
  canUpdateStatus: boolean;
  canManageSchedule: boolean;
  canSendReminders: boolean;
  isUpdating: boolean;
  isRescheduling: boolean;
  isCancellingSeries: boolean;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [deleteReason, setDeleteReason] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pendingStatus, setPendingStatus] = useState<AppointmentStatus | null>(
    null
  );
  const popoverRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const restoreFocusRef = useRef(true);
  const dialogTitleId = useId();
  const rescheduleDateId = `${dialogTitleId}-date`;
  const rescheduleTimeId = `${dialogTitleId}-time`;
  const rescheduleDurationId = `${dialogTitleId}-duration`;
  const rescheduleLocationFieldId = `${dialogTitleId}-location`;
  const rescheduleDoctorFieldId = `${dialogTitleId}-doctor`;
  const rescheduleRoomFieldId = `${dialogTitleId}-room`;
  const confirmationPhoneFieldId = `${dialogTitleId}-confirmation-phone`;
  const confirmationEmailFieldId = `${dialogTitleId}-confirmation-email`;
  const start = new Date(appointment.startTime);
  const end = new Date(appointment.endTime);
  const [showRescheduleForm, setShowRescheduleForm] = useState(false);
  const [showConfirmationForm, setShowConfirmationForm] = useState(false);
  const [confirmationContactMethod, setConfirmationContactMethod] =
    useState<ConfirmationContactMethod | "">("");
  const [rescheduleDate, setRescheduleDate] = useState(() =>
    toISODate(start, timeZone)
  );
  const [rescheduleTime, setRescheduleTime] = useState(() =>
    formatTimeInput(start, timeZone)
  );
  const [rescheduleDuration, setRescheduleDuration] = useState(() =>
    appointmentDurationMinutes(start, end)
  );
  const [rescheduleLocationId, setRescheduleLocationId] = useState(
    appointment.locationId ?? ""
  );
  const [rescheduleDoctorId, setRescheduleDoctorId] = useState(
    appointment.doctorId ?? ""
  );
  const [rescheduleRoomId, setRescheduleRoomId] = useState(
    appointment.roomId ?? ""
  );
  const doctorsQuery = trpc.appointments.listDoctors.useQuery(undefined, {
    enabled: canManageSchedule && showRescheduleForm,
  });
  const locationsQuery = trpc.appointments.listLocations.useQuery(undefined, {
    enabled: canManageSchedule && showRescheduleForm,
  });
  const roomsQuery = trpc.appointments.listRooms.useQuery(
    { locationId: rescheduleLocationId || undefined },
    {
      enabled:
        canManageSchedule &&
        showRescheduleForm &&
        Boolean(rescheduleLocationId),
    },
  );
  const eligibleRescheduleDoctors = doctorsQuery.data ?? [];

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const previouslyFocusedElement =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const focusFrame = window.requestAnimationFrame(() => {
      popoverRef.current?.focus();
    });

    // A confirmation dialog opened from this popover (cancel, no-show,
    // series cancel) renders outside it; clicks, Escape and Tab there
    // belong to that dialog, not to this popover.
    function isInOtherDialog(target: EventTarget | null): boolean {
      return (
        target instanceof Element &&
        !popoverRef.current?.contains(target) &&
        Boolean(target.closest('[role="dialog"], [role="alertdialog"]'))
      );
    }
    function handleClickOutside(e: MouseEvent) {
      if (isInOtherDialog(e.target)) return;
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onCloseRef.current();
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (isInOtherDialog(document.activeElement)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !popoverRef.current) return;

      const focusableElements = Array.from(
        popoverRef.current.querySelectorAll<HTMLElement>(
          DIALOG_FOCUSABLE_SELECTOR,
        ),
      );
      if (focusableElements.length === 0) {
        e.preventDefault();
        popoverRef.current.focus();
        return;
      }

      const firstElement = focusableElements[0]!;
      const lastElement = focusableElements[focusableElements.length - 1]!;
      const activeElement = document.activeElement;
      if (activeElement === popoverRef.current) {
        e.preventDefault();
        (e.shiftKey ? lastElement : firstElement).focus();
      } else if (
        e.shiftKey &&
        (activeElement === firstElement ||
          !popoverRef.current.contains(activeElement))
      ) {
        e.preventDefault();
        lastElement.focus();
      } else if (
        !e.shiftKey &&
        (activeElement === lastElement ||
          !popoverRef.current.contains(activeElement))
      ) {
        e.preventDefault();
        firstElement.focus();
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
      if (restoreFocusRef.current && previouslyFocusedElement?.isConnected) {
        previouslyFocusedElement.focus();
      }
    };
  }, []);

  useEffect(() => {
    setShowRescheduleForm(false);
    setShowConfirmationForm(false);
    setConfirmationContactMethod("");
    setRescheduleDate(toISODate(start, timeZone));
    setRescheduleTime(formatTimeInput(start, timeZone));
    setRescheduleDuration(appointmentDurationMinutes(start, end));
    setRescheduleLocationId(appointment.locationId ?? "");
    setRescheduleDoctorId(appointment.doctorId ?? "");
    setRescheduleRoomId(appointment.roomId ?? "");
  }, [
    appointment.id,
    appointment.startTime,
    appointment.endTime,
    appointment.locationId,
    appointment.doctorId,
    appointment.roomId,
    timeZone,
  ]);

  const clientName = [appointment.clientFirstName, appointment.clientLastName]
    .filter(Boolean)
    .join(" ") || (isAr ? "عميل غير معروف" : "Unknown Client");

  const statusActions: {
    label: string;
    labelAr?: string;
    status: AppointmentStatus;
    variant: "default" | "outline" | "destructive";
    disabled?: boolean;
    disabledReason?: string;
  }[] = [];
  const current = appointment.status as AppointmentStatus;
  const canMoveAppointment = current === "scheduled" || current === "confirmed";
  const doctorRequiredForAdvance =
    current === "scheduled" &&
    appointment.typeRequiresDoctor === 1 &&
    !appointment.doctorId;
  const resourceOptionsUnavailable =
    !rescheduleLocationId ||
    locationsQuery.isLoading ||
    doctorsQuery.isLoading ||
    roomsQuery.isLoading ||
    Boolean(locationsQuery.error || doctorsQuery.error || roomsQuery.error);

  if (current === "scheduled") {
    statusActions.push({
      label: "Confirm",
      labelAr: "تأكيد",
      status: "confirmed",
      variant: "default",
      disabled: doctorRequiredForAdvance,
      disabledReason: doctorRequiredForAdvance
        ? isAr
          ? "عيّن طبيبًا قبل تأكيد هذا الموعد."
          : "Assign a doctor before confirming this appointment."
        : undefined,
    });
    statusActions.push({
      label: "Check In",
      labelAr: "تسجيل الوصول",
      status: "checked_in",
      variant: "outline",
      disabled: doctorRequiredForAdvance,
      disabledReason: doctorRequiredForAdvance
        ? isAr
          ? "عيّن طبيبًا قبل تسجيل وصول هذا الموعد."
          : "Assign a doctor before checking in this appointment."
        : undefined,
    });
    statusActions.push({ label: "No Show", labelAr: "لم يحضر", status: "no_show", variant: "outline" });
    statusActions.push({ label: "Cancel", labelAr: "إلغاء الموعد", status: "cancelled", variant: "destructive" });
  } else if (current === "confirmed") {
    statusActions.push({ label: "Check In", labelAr: "تسجيل الوصول", status: "checked_in", variant: "default" });
    statusActions.push({ label: "No Show", labelAr: "لم يحضر", status: "no_show", variant: "outline" });
    statusActions.push({ label: "Cancel", labelAr: "إلغاء الموعد", status: "cancelled", variant: "destructive" });
  } else if (current === "checked_in") {
    const missingClinicalTarget =
      !appointment.patientId || !appointment.clientId;
    statusActions.push({
      label: "In Exam",
      labelAr: "بدء الفحص",
      status: "in_exam",
      variant: "default",
      disabled: missingClinicalTarget,
      disabledReason: missingClinicalTarget
        ? isAr
          ? "افتح الزيارة واربط مريضًا قبل بدء الفحص."
          : "Open the visit and attach a patient before starting the exam."
        : undefined,
    });
    statusActions.push({ label: "No Show", labelAr: "لم يحضر", status: "no_show", variant: "outline" });
  } else if (current === "no_show" || current === "cancelled") {
    statusActions.push({ label: "Reopen", status: "scheduled", variant: "outline", labelAr: "إعادة فتح" });
  }
  const visibleStatusActions = canUpdateStatus ? statusActions : [];
  const canSubmitReschedule =
    isAppointmentDateInputValid(rescheduleDate) &&
    isAppointmentDurationInputValid(rescheduleDuration) &&
    !resourceOptionsUnavailable &&
    !isRescheduling;

  const handleReschedule = () => {
    if (!canSubmitReschedule) return;
    const startDt = appointmentInstantFromDateAndTime(
      rescheduleDate,
      rescheduleTime,
      timeZone
    );
    const endDt = new Date(startDt.getTime() + rescheduleDuration * 60 * 1000);
    onReschedule({
      id: appointment.id,
      startTime: startDt.toISOString(),
      endTime: endDt.toISOString(),
      locationId: rescheduleLocationId,
      doctorId: rescheduleDoctorId || null,
      roomId: rescheduleRoomId || null,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-3 sm:p-4">
      <div
        ref={popoverRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={dialogTitleId}
        tabIndex={-1}
        className="max-h-[calc(100dvh-1.5rem)] w-full max-w-sm overflow-y-auto rounded-lg border border-border bg-card shadow-lg sm:max-h-[calc(100dvh-2rem)]"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <StatusDot status={appointment.status} />
            <span className="text-sm font-medium">
              {appointmentStatusLabel(appointment, isAr)}
            </span>
          </div>
          <button
            type="button"
            aria-label={isAr ? "إغلاق تفاصيل الموعد" : "Close appointment details"}
            onClick={onClose}
            className="rounded-md p-1 hover:bg-muted transition-colors"
          >
            <X className="h-4 w-4 text-muted-foreground" />
          </button>
        </div>

        {/* Body */}
        <div className="px-4 py-3 space-y-3">
          <div>
            <h3 id={dialogTitleId} className="font-semibold text-base">
              {appointment.patientName || (isAr ? "مريض غير معروف" : "Unknown Patient")}
            </h3>
            {appointment.patientSpecies && (
              <p className="text-xs text-muted-foreground">{appointment.patientSpecies}</p>
            )}
          </div>

          <div className="space-y-2 text-sm">
            <div className="flex items-center gap-2 text-muted-foreground">
              <User className="h-3.5 w-3.5" />
              <span>
                {isAr ? "العميل:" : "Client:"} {clientName}
              </span>
            </div>
            <div className="flex items-center gap-2 text-muted-foreground">
              <Clock className="h-3.5 w-3.5" />
              <span>
                {formatTime(start, timeZone, locale)} - {formatTime(end, timeZone, locale)}
              </span>
            </div>
            {appointment.doctorName && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <User className="h-3.5 w-3.5" />
                <span>{providerDisplayName(appointment.doctorName)}</span>
              </div>
            )}
            {appointment.locationName && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <MapPin className="h-3.5 w-3.5" />
                <span>{appointment.locationName}</span>
              </div>
            )}
            {appointment.typeName && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Calendar className="h-3.5 w-3.5" />
                <span>{appointment.typeName}</span>
              </div>
            )}
            {appointment.recurringSeriesId && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Repeat2 className="h-3.5 w-3.5" />
                <span>{isAr ? "سلسلة مواعيد متكررة" : "Recurring series"}</span>
              </div>
            )}
            {appointment.roomName && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <span className="ms-0.5 h-3.5 w-3.5 text-center text-xs font-bold">#</span>
                <span>{appointment.roomName}</span>
              </div>
            )}
            {appointment.notes && (
              <p className="text-muted-foreground text-xs mt-1 bg-muted/50 rounded p-2">
                {appointment.notes}
              </p>
            )}
            {doctorRequiredForAdvance && (
              <p className="rounded-md bg-amber-50 px-2.5 py-2 text-xs text-amber-900">
                {isAr
                  ? "عيّن طبيبًا قبل تأكيد طلب الموعد هذا أو تسجيل وصوله."
                  : "Assign a doctor before confirming or checking in this appointment request."}
              </p>
            )}
          </div>
        </div>

        {showRescheduleForm && (
          <div className="border-t border-border px-4 py-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div>
                <label
                  htmlFor={rescheduleDateId}
                  className="text-xs font-medium text-muted-foreground"
                >
                  {isAr ? "التاريخ" : "Date"}
                </label>
                <Input
                  id={rescheduleDateId}
                  type="date"
                  value={rescheduleDate}
                  aria-invalid={!isAppointmentDateInputValid(rescheduleDate)}
                  onChange={(e) => setRescheduleDate(e.target.value)}
                  className="mt-1 h-9 text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor={rescheduleTimeId}
                  className="text-xs font-medium text-muted-foreground"
                >
                  {isAr ? "الوقت" : "Time"}
                </label>
                <select
                  id={rescheduleTimeId}
                  value={rescheduleTime}
                  onChange={(e) => setRescheduleTime(e.target.value)}
                  className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {/* A drag-snapped 09:15 or an after-hours start is not one of
                      the half-hour slots; without its own option the select
                      showed 8:00 AM while saving the real time. */}
                  {timeSlotValuesWith(rescheduleTime).map((value) => (
                    <option key={value} value={value}>
                      {formatClockLabel(value, locale)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor={rescheduleDurationId}
                  className="text-xs font-medium text-muted-foreground"
                >
                  {isAr ? "المدة (دقيقة)" : "Duration (min)"}
                </label>
                <Input
                  id={rescheduleDurationId}
                  type="number"
                  min={APPOINTMENT_DURATION_MIN_MINUTES}
                  max={APPOINTMENT_DURATION_MAX_MINUTES}
                  step={APPOINTMENT_DURATION_STEP_MINUTES}
                  value={rescheduleDuration}
                  aria-invalid={!isAppointmentDurationInputValid(rescheduleDuration)}
                  onChange={(e) => setRescheduleDuration(Number(e.target.value))}
                  className="mt-1 h-9 text-sm"
                />
              </div>
            </div>
            {current === "confirmed" ? (
              <p className="mt-2 rounded-md bg-amber-50 px-2.5 py-2 text-xs text-amber-900">
                {isAr
                  ? "تغيير التاريخ أو الوقت أو المدة أو الفرع يعيد هذا الموعد إلى حالة الطلب. تواصل مع العميل وسجّل التأكيد مجددًا قبل إرسال التذكيرات."
                  : "Changing the date, time, duration, or clinic location returns this appointment to requested status. Contact the client and record confirmation again before reminders can be sent."}
              </p>
            ) : null}
            <div className="mt-3">
              <label
                htmlFor={rescheduleLocationFieldId}
                className="text-xs font-medium text-muted-foreground"
              >
                {isAr ? "فرع العيادة" : "Clinic Location"}
              </label>
              <select
                id={rescheduleLocationFieldId}
                value={rescheduleLocationId}
                onChange={(event) => {
                  setRescheduleLocationId(event.target.value);
                  setRescheduleRoomId("");
                }}
                disabled={locationsQuery.isLoading || Boolean(locationsQuery.error)}
                className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
              >
                <option value="">{isAr ? "اختر الفرع..." : "Select location..."}</option>
                {(locationsQuery.data ?? []).map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label
                  htmlFor={rescheduleDoctorFieldId}
                  className="text-xs font-medium text-muted-foreground"
                >
                  {isAr ? "الطبيب" : "Doctor"}
                </label>
                <select
                  id={rescheduleDoctorFieldId}
                  value={rescheduleDoctorId}
                  onChange={(e) => setRescheduleDoctorId(e.target.value)}
                  disabled={resourceOptionsUnavailable}
                  className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
                >
                  <option value="">{isAr ? "غير محدد" : "Unassigned"}</option>
                  {eligibleRescheduleDoctors.map((doctor) => (
                    <option key={doctor.id} value={doctor.id}>
                      {providerDisplayName(doctor.name)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor={rescheduleRoomFieldId}
                  className="text-xs font-medium text-muted-foreground"
                >
                  {isAr ? "الغرفة" : "Room"}
                </label>
                <select
                  id={rescheduleRoomFieldId}
                  value={rescheduleRoomId}
                  onChange={(e) => setRescheduleRoomId(e.target.value)}
                  disabled={resourceOptionsUnavailable}
                  className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
                >
                  <option value="">{isAr ? "غير محددة" : "Unassigned"}</option>
                  {(roomsQuery.data ?? []).map((room) => (
                    <option key={room.id} value={room.id}>
                      {room.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {(locationsQuery.error || doctorsQuery.error || roomsQuery.error) && (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-md bg-destructive/10 px-2.5 py-2">
                <p className="text-xs text-destructive">
                  {isAr
                    ? "تعذّر تحميل خيارات الفرع أو الطبيب أو الغرفة. أعد المحاولة قبل تعديل هذا الموعد."
                    : "Location, doctor, or room options could not be loaded. Retry before changing this appointment."}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void Promise.all([
                      locationsQuery.refetch(),
                      doctorsQuery.refetch(),
                      roomsQuery.refetch(),
                    ]);
                  }}
                >
                  {isAr ? "إعادة تحميل الخيارات" : "Retry options"}
                </Button>
              </div>
            )}
            <div className="mt-3 flex justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowRescheduleForm(false)}
              >
                {isAr ? "إلغاء" : "Cancel"}
              </Button>
              <Button
                size="sm"
                disabled={!canSubmitReschedule}
                onClick={handleReschedule}
              >
                {isRescheduling && (
                  <Loader2 className="me-1.5 h-3 w-3 animate-spin" />
                )}
                {isAr ? "حفظ التغييرات" : "Save changes"}
              </Button>
            </div>
          </div>
        )}

        {showConfirmationForm && (
          <div className="border-t border-border px-4 py-3">
            <fieldset>
              <legend className="text-sm font-semibold">
                {isAr ? "تسجيل تأكيد العميل" : "Record client confirmation"}
              </legend>
              <p className="mt-1 text-xs text-muted-foreground">
                {isAr
                  ? "تواصل مع العميل أولًا. هذا يسجّل طريقة موافقته على الموعد؛ ولا يرسل أي رسالة."
                  : "Contact the client first. This records how they agreed to the appointment; it does not send a message."}
              </p>
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label
                  htmlFor={confirmationPhoneFieldId}
                  className="flex items-start gap-2 rounded-md border border-border p-2.5 text-sm has-[:checked]:border-teal-500 has-[:checked]:bg-teal-50"
                >
                  <input
                    id={confirmationPhoneFieldId}
                    type="radio"
                    name={`${dialogTitleId}-confirmation-method`}
                    value="phone"
                    checked={confirmationContactMethod === "phone"}
                    disabled={!appointment.clientPhone}
                    onChange={() => setConfirmationContactMethod("phone")}
                    className="mt-0.5 h-4 w-4"
                  />
                  <span>
                    {isAr ? "الهاتف" : "Phone"}
                    {!appointment.clientPhone ? (
                      <span className="block text-xs text-muted-foreground">
                        {isAr ? "لا يوجد رقم هاتف مسجّل" : "No phone on file"}
                      </span>
                    ) : null}
                  </span>
                </label>
                <label
                  htmlFor={confirmationEmailFieldId}
                  className="flex items-start gap-2 rounded-md border border-border p-2.5 text-sm has-[:checked]:border-teal-500 has-[:checked]:bg-teal-50"
                >
                  <input
                    id={confirmationEmailFieldId}
                    type="radio"
                    name={`${dialogTitleId}-confirmation-method`}
                    value="email"
                    checked={confirmationContactMethod === "email"}
                    disabled={!appointment.clientEmail}
                    onChange={() => setConfirmationContactMethod("email")}
                    className="mt-0.5 h-4 w-4"
                  />
                  <span>
                    {isAr ? "البريد الإلكتروني" : "Email"}
                    {!appointment.clientEmail ? (
                      <span className="block text-xs text-muted-foreground">
                        {isAr ? "لا يوجد بريد إلكتروني مسجّل" : "No email on file"}
                      </span>
                    ) : null}
                  </span>
                </label>
              </div>
            </fieldset>
            <div className="mt-3 flex justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setShowConfirmationForm(false);
                  setConfirmationContactMethod("");
                }}
              >
                {isAr ? "إلغاء" : "Cancel"}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!confirmationContactMethod || isUpdating}
                onClick={() => {
                  if (!confirmationContactMethod) return;
                  onStatusChange(
                    appointment.id,
                    "confirmed",
                    confirmationContactMethod
                  );
                }}
              >
                {isUpdating ? (
                  <Loader2 className="me-1.5 h-3 w-3 animate-spin" />
                ) : null}
                {isAr ? "تسجيل التأكيد" : "Record confirmation"}
              </Button>
            </div>
          </div>
        )}

        {/* Actions */}
        {(appointment.id ||
          appointment.patientId ||
          visibleStatusActions.length > 0 ||
          (canManageSchedule && canMoveAppointment) ||
          (canManageSchedule && appointment.recurringSeriesId) ||
          (canSendReminders &&
            (current === "scheduled" || current === "confirmed"))) && (
          <div className="flex flex-wrap gap-2 border-t border-border px-4 py-3">
            <Button size="sm" asChild>
              <Link
                href={
                  current === "in_exam"
                    ? `/encounters/${appointment.id}#visit-closeout`
                    : `/encounters/${appointment.id}`
                }
                onNavigate={() => {
                  restoreFocusRef.current = false;
                  if (current === "in_exam") {
                    focusElementAfterNavigation("visit-closeout");
                  }
                }}
              >
                <Stethoscope className="me-1.5 h-3 w-3" />
                {current === "in_exam"
                  ? isAr
                    ? "مراجعة إغلاق الزيارة"
                    : "Review closeout"
                  : isAr
                    ? "فتح الزيارة"
                    : "Open visit"}
              </Link>
            </Button>
            {appointment.patientId && (
              <Button size="sm" variant="outline" asChild>
                <Link
                  href={`/patients/${appointment.patientId}`}
                  onNavigate={() => {
                    restoreFocusRef.current = false;
                  }}
                >
                  {isAr ? "عرض الملف الطبي" : "View chart"}
                </Link>
              </Button>
            )}
            {canManageSchedule && canMoveAppointment && (
              <Button
                size="sm"
                variant="outline"
                disabled={isRescheduling}
                onClick={() => setShowRescheduleForm((show) => !show)}
              >
                <Clock className="me-1.5 h-3 w-3" />
                {isAr ? "تعديل الموعد" : "Edit appointment"}
              </Button>
            )}
            {canSendReminders && current === "confirmed" && (
              <SendReminderButton appointmentId={appointment.id} />
            )}
            {canManageSchedule && appointment.recurringSeriesId && (
              <Button
                size="sm"
                variant="destructive"
                disabled={isCancellingSeries}
                onClick={() => onCancelRecurringSeries(appointment.recurringSeriesId!)}
              >
                {isCancellingSeries ? (
                  <Loader2 className="me-1.5 h-3 w-3 animate-spin" />
                ) : (
                  <Repeat2 className="me-1.5 h-3 w-3" />
                )}
                {isAr ? "إلغاء المواعيد القادمة في السلسلة" : "Cancel Future Series"}
              </Button>
            )}
            {canManageSchedule && ["scheduled", "confirmed", "cancelled", "no_show"].includes(current) && (
              <div className="w-full space-y-2">
                <Button size="sm" variant="destructive" disabled={isDeleting} onClick={() => setConfirmDelete(true)}>{isAr ? "حذف الموعد" : "Delete appointment"}</Button>
                {confirmDelete && <div className="space-y-2 rounded-md border p-3">
                  <p className="text-sm">{isAr ? "إزالة هذا الموعد من الجدول؟ المواعيد المرتبطة بسجلات طبية أو فواتير يجب تصحيحها من مساحة عمل الزيارة." : "Remove this appointment from the schedule? Appointments with clinical or billing records must be corrected in the visit workspace."}</p>
                  <Input aria-label={isAr ? "سبب حذف الموعد" : "Reason for deleting appointment"} placeholder={isAr ? "سبب الحذف (مطلوب)" : "Reason for deleting (required)"} value={deleteReason} maxLength={500} onChange={(event) => setDeleteReason(event.target.value)} />
                  <Button size="sm" variant="destructive" disabled={isDeleting || deleteReason.trim().length < 3} onClick={() => onDelete(appointment.id, deleteReason.trim())}>{isDeleting ? <Loader2 className="me-1.5 h-3 w-3 animate-spin" /> : null}{isAr ? "تأكيد الحذف" : "Confirm deletion"}</Button>
                  <Button size="sm" variant="outline" onClick={() => { setConfirmDelete(false); setDeleteReason(""); }}>{isAr ? "الإبقاء على الموعد" : "Keep appointment"}</Button>
                </div>}
              </div>
            )}
            {appointment.patientId && ["scheduled", "confirmed", "checked_in"].includes(current) && (
              <PrepareFieldVisitLink patientId={appointment.patientId} appointmentId={appointment.id} doctorId={appointment.doctorId} />
            )}
            {visibleStatusActions.map((action) => (
              <Button
                key={action.status}
                size="sm"
                variant={action.variant}
                disabled={isUpdating || action.disabled}
                title={action.disabledReason}
                onClick={() => {
                  if (action.status === "confirmed") {
                    setShowRescheduleForm(false);
                    setShowConfirmationForm(true);
                    return;
                  }
                  setPendingStatus(action.status);
                  onStatusChange(appointment.id, action.status);
                }}
              >
                {isUpdating && pendingStatus === action.status ? (
                  <Loader2 className="me-1.5 h-3 w-3 animate-spin" />
                ) : null}
                {isAr && action.labelAr ? action.labelAr : action.label}
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function SendReminderButton({ appointmentId }: { appointmentId: string }) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const sendReminder = trpc.notifications.sendAppointmentReminder.useMutation({
    onSuccess: () => {
      toast.success(isAr ? "تم إرسال التذكير" : "Reminder sent");
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  return (
    <Button
      size="sm"
      variant="outline"
      disabled={sendReminder.isPending}
      onClick={() => sendReminder.mutate({ appointmentId })}
    >
      {sendReminder.isPending ? (
        <Loader2 className="me-1.5 h-3 w-3 animate-spin" />
      ) : (
        <Mail className="me-1.5 h-3 w-3" />
      )}
      {isAr ? "إرسال تذكير" : "Send Reminder"}
    </Button>
  );
}

// --- Time slot helpers for booking form ---

function generateTimeSlots(): { label: string; value: string }[] {
  const slots: { label: string; value: string }[] = [];
  for (let hour = 8; hour <= 17; hour++) {
    for (const min of [0, 30]) {
      if (hour === 17 && min > 30) break;
      const h12 = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour;
      const ampm = hour < 12 ? "AM" : "PM";
      const label = `${h12}:${String(min).padStart(2, "0")} ${ampm}`;
      const value = `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
      slots.push({ label, value });
    }
  }
  return slots;
}

const TIME_SLOTS = generateTimeSlots();

/** The half-hour slots plus `current` when it falls between them. */
function timeSlotValuesWith(current: string): string[] {
  const values = TIME_SLOTS.map((slot) => slot.value);
  if (!current || values.includes(current)) return values;
  return [...values, current].sort();
}

function useDebounce(value: string, delay: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function BookingForm({
  onClose,
  defaultDate,
  defaultTime,
  defaultLocationId,
  defaultPatientSearch,
  timeZone,
}: {
  onClose: () => void;
  defaultDate: Date;
  defaultTime?: string;
  defaultLocationId?: string;
  defaultPatientSearch?: string;
  timeZone?: string | null;
}) {
  const modalRef = useRef<HTMLDivElement>(null);
  const utils = trpc.useUtils();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const bookingFormId = useId();
  const fieldId = (name: string) => `${bookingFormId}-${name}`;

  // Form state
  const [patientSearch, setPatientSearch] = useState(defaultPatientSearch ?? "");
  const [selectedPatient, setSelectedPatient] = useState<{
    id: string;
    name: string;
    species: string | null;
    clientFirstName: string | null;
    clientLastName: string | null;
  } | null>(null);
  const [showPatientDropdown, setShowPatientDropdown] = useState(false);
  const [typeId, setTypeId] = useState("");
  const [doctorId, setDoctorId] = useState("");
  const [roomId, setRoomId] = useState("");
  const [locationId, setLocationId] = useState(defaultLocationId ?? "");
  const [date, setDate] = useState(toISODate(defaultDate));
  const [startTime, setStartTime] = useState(defaultTime || "09:00");
  const [duration, setDuration] = useState(30);
  const [notes, setNotes] = useState("");
  const [isRecurring, setIsRecurring] = useState(false);
  const [recurrenceFrequency, setRecurrenceFrequency] =
    useState<RecurrenceFrequency>("weekly");
  const [recurrenceInterval, setRecurrenceInterval] = useState(1);
  const [recurrenceOccurrences, setRecurrenceOccurrences] = useState(4);

  const debouncedSearch = useDebounce(patientSearch, 300);
  const canSearchPatients = isAppointmentPatientSearchInputValid(patientSearch);
  const canRunPatientSearch =
    debouncedSearch.trim().length >= 1 &&
    isAppointmentPatientSearchInputValid(debouncedSearch);
  const hasPatientSearch = patientSearch.trim().length > 0;
  const hasValidDate = isAppointmentDateInputValid(date);
  const hasValidDuration = isAppointmentDurationInputValid(duration);
  const hasValidNotes = isAppointmentNotesInputValid(notes);
  const hasValidRecurrenceInterval =
    isAppointmentRecurrenceIntervalInputValid(recurrenceInterval);
  const hasValidRecurrenceOccurrences =
    isAppointmentRecurrenceOccurrencesInputValid(recurrenceOccurrences);
  const hasRecurringPatient = !isRecurring || Boolean(selectedPatient?.id);

  // Queries
  const {
    data: searchResults,
    isLoading: isSearchingPatients,
    error: patientSearchError,
  } = trpc.patients.search.useQuery(
    { query: debouncedSearch },
    {
      enabled: canRunPatientSearch,
    }
  );
  const patientSearchMissing =
    canRunPatientSearch &&
    !selectedPatient &&
    !isSearchingPatients &&
    !patientSearchError &&
    !searchResults;
  const appointmentTypesQuery = trpc.appointments.listTypes.useQuery();
  const locationsQuery = trpc.appointments.listLocations.useQuery();
  const doctorsQuery = trpc.appointments.listDoctors.useQuery();
  const roomsQuery = trpc.appointments.listRooms.useQuery(
    { locationId: locationId || undefined },
    { enabled: Boolean(locationId) },
  );
  const appointmentTypes = appointmentTypesQuery.data;
  const doctors = doctorsQuery.data;
  const roomsList = roomsQuery.data;
  const locations = locationsQuery.data;
  // A provider's saved location is their home base, not a prohibition on
  // covering another clinic location.
  const eligibleDoctors = doctors;
  const appointmentTypesMissing =
    !appointmentTypesQuery.isLoading &&
    !appointmentTypesQuery.error &&
    !appointmentTypes;
  const doctorsMissing =
    !doctorsQuery.isLoading && !doctorsQuery.error && !doctors;
  const roomsMissing = !roomsQuery.isLoading && !roomsQuery.error && !roomsList;
  const appointmentTypesUnavailable =
    appointmentTypesQuery.isLoading ||
    Boolean(appointmentTypesQuery.error) ||
    appointmentTypesMissing;
  const doctorsUnavailable =
    doctorsQuery.isLoading || Boolean(doctorsQuery.error) || doctorsMissing;
  const roomsUnavailable =
    !locationId ||
    roomsQuery.isLoading ||
    Boolean(roomsQuery.error) ||
    roomsMissing;
  const locationsMissing =
    !locationsQuery.isLoading && !locationsQuery.error && !locations;
  const locationsUnavailable =
    locationsQuery.isLoading ||
    Boolean(locationsQuery.error) ||
    locationsMissing;

  const createAppointment = trpc.appointments.create.useMutation({
    onSuccess: (appointment) => {
      toast.success(isAr ? "تم إنشاء الموعد" : "Appointment created", {
        action: {
          label: isAr ? "فتح الزيارة" : "Open visit",
          onClick: () =>
            window.location.assign(`/encounters/${appointment.id}`),
        },
      });
      void utils.appointments.list.invalidate();
      onClose();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const createRecurringAppointment = trpc.appointments.createRecurring.useMutation({
    onSuccess: (result) => {
      if (isAr) {
        toast.success(
          `تم إنشاء ${result.created} من المواعيد المتكررة${
            result.skipped > 0 ? `؛ وتم تخطي ${result.skipped} بسبب التعارض` : ""
          }`
        );
      } else {
        const skippedMessage =
          result.skipped > 0
            ? `; skipped ${result.skipped} conflict${result.skipped === 1 ? "" : "s"}`
            : "";
        toast.success(
          result.created === 1
            ? `Created 1 recurring appointment${skippedMessage}`
            : `Created ${result.created} recurring appointments${skippedMessage}`
        );
      }
      utils.appointments.list.invalidate();
      onClose();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const canSaveAppointment =
    Boolean(locationId) &&
    hasValidDate &&
    hasValidDuration &&
    hasValidNotes &&
    hasRecurringPatient &&
    (!isRecurring ||
      (hasValidRecurrenceInterval && hasValidRecurrenceOccurrences)) &&
    !createAppointment.isPending &&
    !createRecurringAppointment.isPending;

  useEffect(() => {
    if (!locationId && locations?.length === 1) {
      setLocationId(locations[0]!.id);
    }
  }, [locationId, locations]);

  // When appointment type changes, update duration
  useEffect(() => {
    if (typeId && appointmentTypes) {
      const found = appointmentTypes.find((t) => t.id === typeId);
      if (found?.durationMinutes) {
        setDuration(found.durationMinutes);
      }
    }
  }, [typeId, appointmentTypes]);

  // Close on escape / click outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (modalRef.current && !modalRef.current.contains(e.target as Node)) {
        onClose();
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [onClose]);

  const handleSave = () => {
    if (!canSaveAppointment) return;
    const startDt = appointmentInstantFromDateAndTime(
      date,
      startTime,
      timeZone
    );
    const endDt = new Date(startDt.getTime() + duration * 60 * 1000);

    if (isRecurring) {
      if (!selectedPatient?.id) return;
      createRecurringAppointment.mutate({
        patientId: selectedPatient.id,
        startTime: startDt.toISOString(),
        endTime: endDt.toISOString(),
        frequency: recurrenceFrequency,
        interval: recurrenceInterval,
        occurrences: recurrenceOccurrences,
        locationId,
        typeId: typeId || undefined,
        doctorId: doctorId || undefined,
        roomId: roomId || undefined,
        notes: notes.trim() || undefined,
      });
      return;
    }

    createAppointment.mutate({
      startTime: startDt.toISOString(),
      endTime: endDt.toISOString(),
      patientId: selectedPatient?.id,
      typeId: typeId || undefined,
      doctorId: doctorId || undefined,
      roomId: roomId || undefined,
      locationId,
      notes: notes.trim() || undefined,
    });
  };

  const clientName = selectedPatient
    ? [selectedPatient.clientFirstName, selectedPatient.clientLastName]
        .filter(Boolean)
        .join(" ")
    : "";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-3 sm:p-4">
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={fieldId("title")}
        className="w-full max-w-md rounded-lg border border-border bg-card shadow-lg max-h-[90vh] overflow-y-auto"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h3 id={fieldId("title")} className="text-sm font-semibold">
            {isAr ? "موعد جديد" : "New Appointment"}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={isAr ? "إغلاق نموذج الموعد" : "Close new appointment form"}
            className="rounded-md p-1 hover:bg-muted transition-colors"
          >
            <X className="h-4 w-4 text-muted-foreground" />
          </button>
        </div>

        {/* Body */}
        <div className="px-4 py-3 space-y-4">
          <div>
            <label
              htmlFor="new-appointment-location"
              className="text-xs font-medium text-muted-foreground"
            >
              {isAr ? "فرع العيادة" : "Clinic Location"}
            </label>
            <select
              id="new-appointment-location"
              value={locationId}
              onChange={(event) => {
                setLocationId(event.target.value);
                setDoctorId("");
                setRoomId("");
              }}
              disabled={locationsUnavailable}
              className="mt-1 h-9 w-full appearance-none rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">
                {locationsUnavailable
                  ? isAr
                    ? "الفروع غير متاحة"
                    : "Locations unavailable"
                  : isAr
                    ? "اختر الفرع..."
                    : "Select location..."}
              </option>
              {locations?.map((location) => (
                <option key={location.id} value={location.id}>
                  {location.name}
                </option>
              ))}
            </select>
            {locationsQuery.error || locationsMissing ? (
              <p className="mt-1 text-xs text-destructive">
                {locationsQuery.error?.message ??
                  (isAr
                    ? "تعذّر تحميل فروع العيادة. يرجى إعادة المحاولة."
                    : "Unable to load clinic locations. Please retry.")}
              </p>
            ) : null}
          </div>

          {/* Patient search */}
          <div>
            <label
              htmlFor={fieldId("patient")}
              className="text-xs font-medium text-muted-foreground"
            >
              {isAr ? "المريض" : "Patient"}
            </label>
            {selectedPatient ? (
              <div className="mt-1 flex items-center gap-2 rounded-md border border-input bg-muted/50 px-3 py-2 text-sm">
                <span className="flex-1">
                  {selectedPatient.name}
                  {selectedPatient.species && (
                    <span className="text-muted-foreground"> ({selectedPatient.species})</span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPatient(null);
                    setPatientSearch("");
                  }}
                  aria-label={isAr ? "إزالة المريض المحدد" : "Clear selected patient"}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <div className="relative mt-1">
                <Input
                  id={fieldId("patient")}
                  placeholder={isAr ? "ابحث عن مريض أو مالك..." : "Search patients or owners..."}
                  value={patientSearch}
                  maxLength={APPOINTMENT_PATIENT_SEARCH_MAX_LENGTH}
                  aria-invalid={!canSearchPatients}
                  onChange={(e) => {
                    setPatientSearch(e.target.value);
                    setShowPatientDropdown(true);
                  }}
                  onFocus={() => setShowPatientDropdown(true)}
                  className="h-9 text-sm"
                />
                {showPatientDropdown &&
                  hasPatientSearch &&
                  canSearchPatients &&
                  (isSearchingPatients ||
                    patientSearchError ||
                    patientSearchMissing ||
                    searchResults) && (
                  <div className="absolute z-10 mt-1 w-full rounded-md border border-border bg-popover shadow-md max-h-48 overflow-y-auto">
                    {patientSearchError || patientSearchMissing ? (
                      <div className="px-3 py-2 text-sm text-destructive">
                        {patientSearchError?.message ??
                          (isAr
                            ? "تعذّر البحث عن المرضى. يرجى إعادة المحاولة."
                            : "Unable to search patients. Please retry.")}
                      </div>
                    ) : isSearchingPatients ? (
                      <div className="px-3 py-2 text-sm text-muted-foreground">
                        {isAr ? "جارٍ البحث عن المرضى..." : "Searching patients..."}
                      </div>
                    ) : searchResults && searchResults.length > 0 ? (
                      searchResults.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className="w-full px-3 py-2 text-start text-sm hover:bg-muted transition-colors"
                          onClick={() => {
                            setSelectedPatient(p);
                            setShowPatientDropdown(false);
                            setPatientSearch("");
                          }}
                        >
                          <div className="font-medium">{p.name}</div>
                          <div className="text-xs text-muted-foreground">
                            {p.species}
                            {(p.clientFirstName || p.clientLastName) && (
                              <> &middot; {isAr ? "المالك:" : "Owner:"} {[p.clientFirstName, p.clientLastName].filter(Boolean).join(" ")}</>
                            )}
                          </div>
                        </button>
                      ))
                    ) : (
                      <div className="px-3 py-2 text-sm text-muted-foreground">
                        {isAr ? "لم يتم العثور على مرضى" : "No patients found"}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            {clientName && (
              <p className="mt-1 text-xs text-muted-foreground">
                {isAr ? "العميل:" : "Client:"} {clientName}
              </p>
            )}
          </div>

          {/* Appointment Type */}
          <div>
            <label
              htmlFor={fieldId("type")}
              className="text-xs font-medium text-muted-foreground"
            >
              {isAr ? "نوع الموعد" : "Appointment Type"}
            </label>
            <select
              id={fieldId("type")}
              value={typeId}
              onChange={(e) => setTypeId(e.target.value)}
              disabled={appointmentTypesUnavailable}
              className="mt-1 h-9 w-full appearance-none rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">
                {appointmentTypesUnavailable
                  ? isAr
                    ? "أنواع المواعيد غير متاحة"
                    : "Appointment types unavailable"
                  : isAr
                    ? "اختر النوع..."
                    : "Select type..."}
              </option>
              {appointmentTypes?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.durationMinutes} {isAr ? "دقيقة" : "min"})
                </option>
              ))}
            </select>
            {appointmentTypesQuery.error || appointmentTypesMissing ? (
              <p className="mt-1 text-xs text-destructive">
                {appointmentTypesQuery.error?.message ??
                  (isAr
                    ? "تعذّر تحميل أنواع المواعيد. يرجى إعادة المحاولة."
                    : "Unable to load appointment types. Please retry.")}
              </p>
            ) : appointmentTypesQuery.isLoading ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {isAr ? "جارٍ تحميل أنواع المواعيد..." : "Loading appointment types..."}
              </p>
            ) : null}
          </div>

          {/* Doctor */}
          <div>
            <label
              htmlFor={fieldId("doctor")}
              className="text-xs font-medium text-muted-foreground"
            >
              {isAr ? "الطبيب" : "Doctor"}
            </label>
            <select
              id={fieldId("doctor")}
              value={doctorId}
              onChange={(e) => setDoctorId(e.target.value)}
              disabled={doctorsUnavailable}
              className="mt-1 h-9 w-full appearance-none rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">
                {doctorsUnavailable
                  ? isAr
                    ? "الأطباء غير متاحين"
                    : "Doctors unavailable"
                  : isAr
                    ? "اختر الطبيب..."
                    : "Select doctor..."}
              </option>
              {eligibleDoctors?.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  {providerDisplayName(doc.name)}
                </option>
              ))}
            </select>
            {doctorsQuery.error || doctorsMissing ? (
              <p className="mt-1 text-xs text-destructive">
                {doctorsQuery.error?.message ??
                  (isAr
                    ? "تعذّر تحميل الأطباء. يرجى إعادة المحاولة."
                    : "Unable to load doctors. Please retry.")}
              </p>
            ) : doctorsQuery.isLoading ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {isAr ? "جارٍ تحميل الأطباء..." : "Loading doctors..."}
              </p>
            ) : null}
          </div>

          {/* Room */}
          <div>
            <label
              htmlFor={fieldId("room")}
              className="text-xs font-medium text-muted-foreground"
            >
              {isAr ? "الغرفة" : "Room"}
            </label>
            <select
              id={fieldId("room")}
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              disabled={roomsUnavailable}
              className="mt-1 h-9 w-full appearance-none rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">
                {roomsUnavailable
                  ? isAr
                    ? "الغرف غير متاحة"
                    : "Rooms unavailable"
                  : isAr
                    ? "اختر الغرفة..."
                    : "Select room..."}
              </option>
              {roomsList?.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            {roomsQuery.error || roomsMissing ? (
              <p className="mt-1 text-xs text-destructive">
                {roomsQuery.error?.message ??
                  (isAr
                    ? "تعذّر تحميل الغرف. يرجى إعادة المحاولة."
                    : "Unable to load rooms. Please retry.")}
              </p>
            ) : roomsQuery.isLoading ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {isAr ? "جارٍ تحميل الغرف..." : "Loading rooms..."}
              </p>
            ) : null}
          </div>

          {/* Date */}
          <div>
            <label
              htmlFor={fieldId("date")}
              className="text-xs font-medium text-muted-foreground"
            >
              {isAr ? "التاريخ" : "Date"}
            </label>
            <Input
              id={fieldId("date")}
              type="date"
              value={date}
              aria-invalid={!hasValidDate}
              onChange={(e) => setDate(e.target.value)}
              className="mt-1 h-9 text-sm"
            />
          </div>

          {/* Start Time */}
          <div>
            <label
              htmlFor={fieldId("start")}
              className="text-xs font-medium text-muted-foreground"
            >
              {isAr ? "وقت البدء" : "Start Time"}
            </label>
            <select
              id={fieldId("start")}
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="mt-1 h-9 w-full appearance-none rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              {timeSlotValuesWith(startTime).map((value) => (
                <option key={value} value={value}>
                  {formatClockLabel(value, locale)}
                </option>
              ))}
            </select>
          </div>

          {/* Duration */}
          <div>
            <label
              htmlFor={fieldId("duration")}
              className="text-xs font-medium text-muted-foreground"
            >
              {isAr ? "المدة (بالدقائق)" : "Duration (minutes)"}
            </label>
            <Input
              id={fieldId("duration")}
              type="number"
              min={APPOINTMENT_DURATION_MIN_MINUTES}
              max={APPOINTMENT_DURATION_MAX_MINUTES}
              step={APPOINTMENT_DURATION_STEP_MINUTES}
              value={duration}
              aria-invalid={!hasValidDuration}
              onChange={(e) => setDuration(Number(e.target.value))}
              className="mt-1 h-9 text-sm"
            />
          </div>

          {/* Recurrence */}
          <div className="rounded-md border border-border bg-muted/30 p-3">
            <label className="flex items-center gap-2 text-sm font-medium">
              <Checkbox
                checked={isRecurring}
                onChange={(e) => setIsRecurring(e.target.checked)}
              />
              <Repeat2 className="h-3.5 w-3.5 text-muted-foreground" />
              {isAr ? "تكرار الموعد" : "Repeat appointment"}
            </label>
            {isRecurring && (
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor={fieldId("frequency")}
                    className="text-xs font-medium text-muted-foreground"
                  >
                    {isAr ? "التكرار" : "Frequency"}
                  </label>
                  <select
                    id={fieldId("frequency")}
                    value={recurrenceFrequency}
                    onChange={(e) =>
                      setRecurrenceFrequency(e.target.value as RecurrenceFrequency)
                    }
                    className="mt-1 h-9 w-full appearance-none rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    <option value="weekly">{isAr ? "أسبوعي" : "Weekly"}</option>
                    <option value="monthly">{isAr ? "شهري" : "Monthly"}</option>
                    <option value="annual">{isAr ? "سنوي" : "Annual"}</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor={fieldId("interval")}
                    className="text-xs font-medium text-muted-foreground"
                  >
                    {isAr ? "كل" : "Every"}
                  </label>
                  <Input
                    id={fieldId("interval")}
                    type="number"
                    min={APPOINTMENT_RECURRENCE_INTERVAL_MIN}
                    max={APPOINTMENT_RECURRENCE_INTERVAL_MAX}
                    step={1}
                    value={recurrenceInterval}
                    aria-invalid={!hasValidRecurrenceInterval}
                    onChange={(e) => setRecurrenceInterval(Number(e.target.value))}
                    className="mt-1 h-9 text-sm"
                  />
                </div>
                <div>
                  <label
                    htmlFor={fieldId("occurrences")}
                    className="text-xs font-medium text-muted-foreground"
                  >
                    {isAr ? "عدد المرات" : "Occurrences"}
                  </label>
                  <Input
                    id={fieldId("occurrences")}
                    type="number"
                    min={APPOINTMENT_RECURRENCE_OCCURRENCES_MIN}
                    max={APPOINTMENT_RECURRENCE_OCCURRENCES_MAX}
                    step={1}
                    value={recurrenceOccurrences}
                    aria-invalid={!hasValidRecurrenceOccurrences}
                    onChange={(e) =>
                      setRecurrenceOccurrences(Number(e.target.value))
                    }
                    className="mt-1 h-9 text-sm"
                  />
                </div>
                {!hasRecurringPatient && (
                  <p className="sm:col-span-3 text-xs text-destructive">
                    {isAr
                      ? "اختر مريضًا للمواعيد المتكررة."
                      : "Select a patient for recurring appointments."}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Notes */}
          <div>
            <label
              htmlFor={fieldId("notes")}
              className="text-xs font-medium text-muted-foreground"
            >
              {isAr ? "ملاحظات" : "Notes"}
            </label>
            <textarea
              id={fieldId("notes")}
              value={notes}
              maxLength={APPOINTMENT_NOTES_MAX_LENGTH}
              aria-invalid={!hasValidNotes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-none"
              placeholder={isAr ? "ملاحظات اختيارية..." : "Optional notes..."}
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
          <Button variant="outline" size="sm" onClick={onClose}>
            {isAr ? "إلغاء" : "Cancel"}
          </Button>
          <Button
            size="sm"
            onClick={handleSave}
            disabled={!canSaveAppointment}
          >
            {(createAppointment.isPending ||
              createRecurringAppointment.isPending) && (
              <Loader2 className="me-1.5 h-3 w-3 animate-spin" />
            )}
            {isAr ? "حفظ" : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}

// --- Main Page ---

export default function SchedulePage() {
  const { locale } = useTranslation();
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center gap-2 rounded-lg border border-border bg-card p-8 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {locale === "ar" ? "جارٍ تحميل الجدول..." : "Loading schedule..."}
        </div>
      }
    >
      <SchedulePageContent />
    </Suspense>
  );
}

function SchedulePageContent() {
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const { t, locale, isRtl } = useTranslation();
  const isAr = locale === "ar";
  const confirm = useConfirm();
  const userRole = session?.user?.role;
  const canCreateAppointments = canCreateAppointmentsRole(userRole);
  const canUpdateAppointmentStatus = canUpdateAppointmentStatusRole(userRole);
  const canSendAppointmentReminders =
    canSendAppointmentRemindersRole(userRole);
  const [currentDate, setCurrentDate] = useState(() =>
    startOfCalendarDay(new Date())
  );
  const [view, setView] = useState<CalendarView>("day");
  const [doctorFilter, setDoctorFilter] = useState<string>("all");
  const [locationFilter, setLocationFilter] = useState<string>("all");
  const [selectedAppointment, setSelectedAppointment] = useState<Appointment | null>(null);
  const [showBookingForm, setShowBookingForm] = useState(false);
  const [bookingDefaultDate, setBookingDefaultDate] = useState(() =>
    startOfCalendarDay(new Date())
  );
  const [bookingDefaultTime, setBookingDefaultTime] = useState<string | undefined>(undefined);
  const setupBookingOpened = useRef(false);
  const firstClinicDay = searchParams.get("setup") === "first-visit";
  const requestedPatientSearch = searchParams.get("patient")?.trim() ?? "";
  const setupPatientSearch = isAppointmentPatientSearchInputValid(
    requestedPatientSearch
  )
    ? requestedPatientSearch
    : "";

  const weekDays = useMemo(() => buildWeekDays(currentDate), [currentDate]);
  const monthDays = useMemo(() => buildMonthGrid(currentDate), [currentDate]);
  const calendarSettingsQuery = trpc.appointments.calendarSettings.useQuery();
  const scheduleLocationsQuery = trpc.appointments.listLocations.useQuery();
  const calendarSettings = calendarSettingsQuery.data;
  const calendarSettingsMissing =
    !calendarSettingsQuery.isLoading &&
    !calendarSettingsQuery.error &&
    !calendarSettings;
  const verifiedCalendarSettings =
    calendarSettingsQuery.error || calendarSettingsMissing || !calendarSettings
      ? null
      : calendarSettings;
  const calendarTimeZone = verifiedCalendarSettings
    ? verifiedCalendarSettings.timezone
    : null;

  // The first render only knows the browser's day. Once the clinic timezone
  // loads, move an untouched "today" to the clinic's today so a browser on
  // another timezone does not open on yesterday's or tomorrow's schedule.
  const syncedTodayToClinic = useRef(false);
  useEffect(() => {
    if (syncedTodayToClinic.current || !calendarTimeZone) return;
    syncedTodayToClinic.current = true;
    const browserToday = toISODate(startOfCalendarDay(new Date()));
    const clinicTodayDate = clinicToday(calendarTimeZone);
    setCurrentDate((date) =>
      toISODate(date) === browserToday ? clinicTodayDate : date
    );
  }, [calendarTimeZone]);

  // Re-render every minute so the "now" line keeps moving down the grid.
  const [, setNowTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setNowTick((tick) => tick + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const queryRangeInput = useMemo(() => {
    if (view === "week") {
      return {
        startDate: toISODate(weekDays[0]!),
        endDate: toISODate(weekDays[6]!),
      };
    }

    if (view === "month") {
      return {
        startDate: monthDays[0]!.dateKey,
        endDate: monthDays[monthDays.length - 1]!.dateKey,
      };
    }

    const dateKey = toISODate(currentDate);
    return { startDate: dateKey, endDate: dateKey };
  }, [currentDate, monthDays, view, weekDays]);

  const { data: appointmentsData, isLoading, error, refetch: refetchAppointments } =
    trpc.appointments.list.useQuery(
      {
        startDate: queryRangeInput.startDate,
        endDate: queryRangeInput.endDate,
        doctorId: doctorFilter !== "all" ? doctorFilter : undefined,
        locationId: locationFilter !== "all" ? locationFilter : undefined,
      },
      {
        enabled: verifiedCalendarSettings !== null,
      }
    );
  const scheduleError =
    calendarSettingsQuery.error ?? scheduleLocationsQuery.error ?? error;
  const isScheduleLoading =
    calendarSettingsQuery.isLoading ||
    scheduleLocationsQuery.isLoading ||
    isLoading;
  const appointmentsMissing =
    verifiedCalendarSettings !== null &&
    !isLoading &&
    !error &&
    !appointmentsData;
  const scheduleLocationsMissing =
    !scheduleLocationsQuery.isLoading &&
    !scheduleLocationsQuery.error &&
    !scheduleLocationsQuery.data;
  const scheduleMissing =
    calendarSettingsMissing || appointmentsMissing || scheduleLocationsMissing;
  const verifiedAppointmentsData =
    error || appointmentsMissing || !appointmentsData ? null : appointmentsData;

  const { data: doctors } = trpc.appointments.listDoctors.useQuery();
  const scheduleLocations = scheduleLocationsQuery.data ?? [];
  const appointments = useMemo(
    () => sortAppointments(verifiedAppointmentsData ?? []),
    [verifiedAppointmentsData]
  );

  // Optimistic overrides for drag-and-drop rescheduling (id -> partial appointment)
  const [optimisticOverrides, setOptimisticOverrides] = useState<
    Map<string, { startTime: string; endTime: string }>
  >(new Map());

  // Merge server appointments with any pending optimistic drag overrides
  const appointmentsWithOptimistic = useMemo(() => {
    if (optimisticOverrides.size === 0) return appointments;
    return appointments.map((appt) => {
      const override = optimisticOverrides.get(appt.id);
      if (!override) return appt;
      return { ...appt, ...override };
    });
  }, [appointments, optimisticOverrides]);
  const scheduleReady =
    !scheduleError &&
    !isScheduleLoading &&
    !scheduleMissing &&
    Boolean(verifiedCalendarSettings && verifiedAppointmentsData);
  const canUseScheduleInteractions = canCreateAppointments && scheduleReady;
  const selectedAppointmentFromList = selectedAppointment
    ? appointmentsWithOptimistic.find((appt) => appt.id === selectedAppointment.id) ?? null
    : null;
  const selectedAppointmentStillListed = Boolean(selectedAppointmentFromList);
  const appointmentsByDate = useMemo(
    () =>
      groupByCalendarDate(
        appointments,
        (appt) => appt.startTime,
        calendarTimeZone
      ),
    [appointments, calendarTimeZone]
  );

  const updateStatus = trpc.appointments.updateStatus.useMutation({
    onSuccess: () => {
      toast.success(isAr ? "تم تحديث حالة الموعد" : "Appointment status updated");
      setSelectedAppointment(null);
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const utils = trpc.useUtils();

  const deleteAppointment = trpc.appointments.delete.useMutation({
    onSuccess: () => {
      toast.success(
        isAr ? "تم حذف الموعد من الجدول" : "Appointment deleted from the schedule"
      );
      setSelectedAppointment(null);
      utils.appointments.list.invalidate();
      utils.dashboard.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });

  const rescheduleAppointment = trpc.appointments.reschedule.useMutation({
    onSuccess: (result) => {
      toast.success(
        result.confirmationRequired
          ? isAr
            ? "تم نقل الموعد؛ تواصل مع العميل لتأكيد الوقت الجديد"
            : "Appointment moved; contact the client and confirm the new time"
          : isAr
            ? "تم تحديث الموعد"
            : "Appointment updated"
      );
      setSelectedAppointment(null);
      utils.appointments.list.invalidate();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const cancelRecurringSeries = trpc.appointments.cancelRecurringSeries.useMutation({
    onSuccess: (result) => {
      const message = isAr
        ? result.cancelledCount === 0
          ? "انتهت السلسلة المتكررة؛ لا توجد مواعيد قادمة تحتاج إلى إلغاء"
          : `تم إلغاء ${appointmentCountLabel(result.cancelledCount, true)} قادمة في السلسلة المتكررة`
        : result.cancelledCount === 0
          ? "Recurring series ended; no future appointments needed cancellation"
          : result.cancelledCount === 1
            ? "Cancelled 1 future appointment in the recurring series"
            : `Cancelled ${result.cancelledCount} future appointments in the recurring series`;
      toast.success(message);
      setSelectedAppointment(null);
      utils.appointments.list.invalidate();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const handleStatusChange = async (
    id: string,
    status: AppointmentStatus,
    confirmationContactMethod?: ConfirmationContactMethod
  ) => {
    if (updateStatus.isPending) return;
    // Cancelling or marking a no-show was a single mis-click away and drops
    // the visit off the day; ask first.
    if (status === "cancelled" || status === "no_show") {
      const cancelling = status === "cancelled";
      const ok = await confirm({
        title: cancelling
          ? isAr
            ? "إلغاء هذا الموعد؟"
            : "Cancel this appointment?"
          : isAr
            ? "تسجيل عدم الحضور؟"
            : "Mark as no-show?",
        description: cancelling
          ? isAr
            ? "سيُزال الموعد من مواعيد اليوم النشطة. يمكنك إعادة فتحه لاحقًا عند الحاجة."
            : "The appointment leaves today's active schedule. You can reopen it later if needed."
          : isAr
            ? "سيُسجَّل أن العميل لم يحضر هذا الموعد. يمكنك إعادة فتحه لاحقًا عند الحاجة."
            : "This records that the client did not attend. You can reopen it later if needed.",
        confirmLabel: cancelling
          ? isAr
            ? "إلغاء الموعد"
            : "Cancel appointment"
          : isAr
            ? "تسجيل عدم الحضور"
            : "Mark no-show",
        cancelLabel: isAr ? "تراجع" : "Go back",
        destructive: true,
      });
      if (!ok) return;
    }
    updateStatus.mutate(
      { id, status, confirmationContactMethod },
      {
        onSuccess: () => {
          utils.appointments.list.invalidate();
        },
      }
    );
  };

  const handleRescheduleAppointment = (input: {
    id: string;
    startTime: string;
    endTime: string;
    locationId: string;
    doctorId: string | null;
    roomId: string | null;
  }) => {
    rescheduleAppointment.mutate(input);
  };

  /**
   * Drag-and-drop reschedule: optimistically update local state, then call
   * the server. On conflict or error, roll back to original times and show
   * a toast. On success, invalidate schedule query once.
   */
  const handleDragReschedule = (
    id: string,
    newStartTime: string,
    newEndTime: string,
    expectedUpdatedAt: string | null
  ) => {
    // Find original appointment for rollback
    const original = appointments.find((a) => a.id === id);
    if (!original) return;
    const rollbackStart = String(original.startTime);
    const rollbackEnd = String(original.endTime);

    // Optimistic update
    setOptimisticOverrides((prev) => {
      const next = new Map(prev);
      next.set(id, { startTime: newStartTime, endTime: newEndTime });
      return next;
    });

    rescheduleAppointment.mutate(
      {
        id,
        startTime: newStartTime,
        endTime: newEndTime,
        ...(original.locationId ? { locationId: original.locationId } : {}),
        doctorId: original.doctorId ?? null,
        roomId: original.roomId ?? null,
        ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
      },
      {
        // The mutation's own onSuccess/onError already toast; repeating it
        // here showed every drag result twice.
        onSuccess: () => {
          // Clear optimistic override — refetch will update state
          setOptimisticOverrides((prev) => {
            const next = new Map(prev);
            next.delete(id);
            return next;
          });
          utils.appointments.list.invalidate();
        },
        onError: () => {
          // Roll back optimistic update
          setOptimisticOverrides((prev) => {
            const next = new Map(prev);
            next.delete(id);
            return next;
          });
          // Explicitly restore in case server state hasn't re-fetched
          setOptimisticOverrides((prev) => {
            const next = new Map(prev);
            next.set(id, { startTime: rollbackStart, endTime: rollbackEnd });
            return next;
          });
          // Clear rollback override after a short delay so UI stays at original
          setTimeout(() => {
            setOptimisticOverrides((prev) => {
              const next = new Map(prev);
              next.delete(id);
              return next;
            });
          }, 500);
        },
      }
    );
  };

  const [pendingCancelSeriesId, setPendingCancelSeriesId] = useState<string | null>(null);

  const handleCancelRecurringSeries = (seriesId: string) => {
    setPendingCancelSeriesId(seriesId);
  };

  const openBookingForm = (date: Date, time?: string) => {
    if (!canUseScheduleInteractions) return;
    setBookingDefaultDate(startOfCalendarDay(date));
    setBookingDefaultTime(time);
    setShowBookingForm(true);
  };

  useEffect(() => {
    if (
      !firstClinicDay ||
      setupBookingOpened.current ||
      !canUseScheduleInteractions
    ) {
      return;
    }
    setupBookingOpened.current = true;
    setBookingDefaultDate(clinicToday(calendarTimeZone));
    setBookingDefaultTime(undefined);
    setShowBookingForm(true);
  }, [calendarTimeZone, canUseScheduleInteractions, firstClinicDay]);

  const goToday = () => setCurrentDate(clinicToday(calendarTimeZone));
  const goPrev = () =>
    setCurrentDate((d) =>
      view === "month"
        ? addCalendarMonths(d, -1)
        : addCalendarDays(d, view === "week" ? -7 : -1)
    );
  const goNext = () =>
    setCurrentDate((d) =>
      view === "month"
        ? addCalendarMonths(d, 1)
        : addCalendarDays(d, view === "week" ? 7 : 1)
    );

  useEffect(() => {
    if (scheduleError || scheduleMissing) {
      setSelectedAppointment(null);
      setShowBookingForm(false);
      return;
    }
    if (
      verifiedAppointmentsData &&
      selectedAppointment &&
      !selectedAppointmentStillListed
    ) {
      setSelectedAppointment(null);
    }
  }, [
    scheduleError,
    scheduleMissing,
    selectedAppointment,
    selectedAppointmentStillListed,
    verifiedAppointmentsData,
  ]);

  const viewOptions: { id: CalendarView; label: string }[] = [
    { id: "day", label: locale === "ar" ? "يوم" : "Day" },
    { id: "week", label: locale === "ar" ? "أسبوع" : "Week" },
    { id: "month", label: locale === "ar" ? "شهر" : "Month" },
  ];

  // Current time indicator position
  const now = new Date();
  const todayKey = toISODate(now, calendarTimeZone);
  const currentDateKey = toISODate(currentDate);
  const isToday = currentDateKey === todayKey;
  const nowParts = getZonedHourMinute(now, calendarTimeZone);
  const showNowLine = nowParts.hour >= START_HOUR && nowParts.hour < END_HOUR;
  const showDayNowLine = isToday && showNowLine;
  const nowTop = getTopOffset(now, calendarTimeZone);

  return (
    <div>
      {firstClinicDay ? (
        <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
            {isAr ? "أول يوم في العيادة · الخطوة 3 من 3" : "First clinic day · Step 3 of 3"}
          </p>
          <p className="mt-1 text-sm font-semibold text-foreground">
            {isAr
              ? "احجز أول موعد حقيقي للحيوان."
              : "Book the pet’s first real appointment."}
          </p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {isAr
              ? "اختر الحيوان والوقت والفرع ونوع الزيارة. يمكن أن يبقى نظامك الحالي كما هو بينما يتحقق الفريق من هذه الزيارة من البداية إلى النهاية."
              : "Choose the pet, time, location, and visit type. Your current PIMS can stay in place while the team validates this visit end to end."}
          </p>
        </div>
      ) : null}
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-heading text-xl font-semibold">{t.nav.schedule}</h2>
          <p className="text-sm text-muted-foreground">{t.appointments.title}</p>
        </div>
        <CalendarSubscribe />
      </div>

      {/* Toolbar */}
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        {/* Date navigation */}
        <div className="flex min-w-0 items-center justify-between gap-3 sm:justify-start">
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="outline"
              size="icon"
              onClick={goPrev}
              className="h-11 w-11 sm:h-9 sm:w-9"
              aria-label={isAr ? "الفترة السابقة" : "Previous date range"}
            >
              {isRtl ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
            </Button>
            <Button
              variant={isToday ? "secondary" : "outline"}
              size="sm"
              onClick={goToday}
              className="h-11 sm:h-9"
            >
              {locale === "ar" ? "اليوم" : "Today"}
            </Button>
            <Button
              variant="outline"
              size="icon"
              onClick={goNext}
              className="h-11 w-11 sm:h-9 sm:w-9"
              aria-label={isAr ? "الفترة التالية" : "Next date range"}
            >
              {isRtl ? <ChevronLeft className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            </Button>
          </div>

          <h3
            className="min-w-0 truncate text-start text-sm font-medium"
            aria-live="polite"
          >
            {formatToolbarDate(currentDate, view, locale)}
          </h3>
        </div>

        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:ms-auto sm:w-auto sm:flex-nowrap">
          {/* View toggle */}
          <div className="grid h-11 w-full grid-cols-3 rounded-md border border-border sm:flex sm:h-9 sm:w-auto">
            {viewOptions.map((option, index) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={view === option.id}
                onClick={() => setView(option.id)}
                className={cn(
                  "min-h-11 px-3 py-1.5 text-xs font-medium transition-colors sm:min-h-0",
                  index > 0 && "border-s border-border",
                  index === 0 && "rounded-s-md",
                  index === viewOptions.length - 1 && "rounded-e-md",
                  view === option.id
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-muted"
                )}
              >
                {option.label}
              </button>
            ))}
          </div>

          {/* Doctor filter */}
          {scheduleLocations.length > 1 && (
            <div className="relative min-w-0 flex-1 sm:flex-none">
              <MapPin className="absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground pointer-events-none" />
              <select
                aria-label={isAr ? "تصفية الجدول حسب الفرع" : "Filter schedule by clinic location"}
                value={locationFilter}
                onChange={(event) => {
                  setLocationFilter(event.target.value);
                  setSelectedAppointment(null);
                }}
                className="h-11 w-full min-w-0 appearance-none rounded-md border border-input bg-background ps-8 pe-8 text-xs focus:outline-none focus:ring-2 focus:ring-ring sm:h-9 sm:w-auto"
              >
                <option value="all">{locale === "ar" ? "جميع الفروع" : "All Locations"}</option>
                {scheduleLocations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="relative min-w-0 flex-1 sm:flex-none">
            <Filter className="absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            <select
              aria-label={isAr ? "تصفية الجدول حسب الطبيب" : "Filter schedule by doctor"}
              value={doctorFilter}
              onChange={(e) => {
                setDoctorFilter(e.target.value);
                setSelectedAppointment(null);
              }}
              className="h-11 w-full min-w-0 appearance-none rounded-md border border-input bg-background ps-8 pe-8 text-xs focus:outline-none focus:ring-2 focus:ring-ring sm:h-9 sm:w-auto"
            >
              <option value="all">{locale === "ar" ? "جميع الأطباء" : "All Doctors"}</option>
              {doctors?.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  {providerDisplayName(doc.name)}
                </option>
              ))}
            </select>
          </div>

          {/* New Appointment button */}
          {canCreateAppointments && (
            <Button
              size="sm"
              className="h-11 w-full sm:h-9 sm:w-auto"
              disabled={!canUseScheduleInteractions}
              onClick={() => {
                openBookingForm(currentDate);
              }}
            >
              <Plus className="me-1.5 h-3.5 w-3.5" />
              {t.appointments.newAppointment}
            </Button>
          )}
        </div>
      </div>

      {/* Calendar area (the "your day" guide spotlights this region) */}
      <div data-tour="schedule-calendar">
      {scheduleError || scheduleMissing ? (
        <div className="mt-4 flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive-subtle p-4 text-sm text-destructive-subtle-foreground sm:flex-row sm:items-center sm:justify-between">
          <span>
            {scheduleError?.message ??
              (isAr
                ? "تعذّر تحميل الجدول. يرجى إعادة المحاولة."
                : "Unable to load schedule. Please retry.")}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void Promise.all([
                calendarSettingsQuery.refetch(),
                scheduleLocationsQuery.refetch(),
                refetchAppointments(),
              ]);
            }}
          >
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : isScheduleLoading ? (
        <div
          className="mt-4 space-y-3 animate-pulse"
          role="status"
          aria-label={isAr ? "جارٍ تحميل الجدول" : "Loading schedule"}
        >
          <div className="h-10 rounded-lg border border-border bg-muted/40" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-7">
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} className="h-64 rounded-lg border border-border bg-muted/30" />
            ))}
          </div>
        </div>
      ) : (
        <>
          <PhoneAgenda
            appointments={appointments}
            timeZone={calendarTimeZone}
            view={view}
            onAppointmentClick={setSelectedAppointment}
          />
          <div className="hidden sm:block">
          {view === "week" ? (
        appointments.length > 0 ? (
          <WeekCalendar
            days={weekDays}
            appointmentsByDate={appointmentsByDate}
            timeZone={calendarTimeZone}
            todayKey={todayKey}
            showNowLine={showNowLine}
            nowTop={nowTop}
            onSlotClick={
              canUseScheduleInteractions
                ? (date, y) => openBookingForm(date, getSnappedTimeFromY(y))
                : undefined
            }
            onAppointmentClick={setSelectedAppointment}
          />
        ) : (
          <>
            <EmptyState
              icon={Calendar}
              title={isAr ? "لا توجد مواعيد هذا الأسبوع" : "No appointments this week"}
              description={
                isAr
                  ? "الجدول المحدد خالٍ لهذا الأسبوع."
                  : "The selected schedule is clear for this week."
              }
              className="mt-4"
            />
            <WeekCalendar
              days={weekDays}
              appointmentsByDate={appointmentsByDate}
              timeZone={calendarTimeZone}
              todayKey={todayKey}
              showNowLine={showNowLine}
              nowTop={nowTop}
              onSlotClick={
                canUseScheduleInteractions
                  ? (date, y) => openBookingForm(date, getSnappedTimeFromY(y))
                  : undefined
              }
              onAppointmentClick={setSelectedAppointment}
            />
          </>
        )
      ) : view === "month" ? (
        appointments.length > 0 ? (
          <MonthCalendar
            days={monthDays}
            appointmentsByDate={appointmentsByDate}
            currentDate={currentDate}
            timeZone={calendarTimeZone}
            todayKey={todayKey}
            canCreateAppointments={canUseScheduleInteractions}
            onCreateClick={(date) => openBookingForm(date)}
            onDayOpen={(date) => {
              setCurrentDate(startOfCalendarDay(date));
              setView("day");
            }}
            onAppointmentClick={setSelectedAppointment}
          />
        ) : (
          <>
            <EmptyState
              icon={Calendar}
              title={isAr ? "لا توجد مواعيد في هذا الشهر" : "No appointments in this month"}
              description={
                isAr
                  ? "الجدول المحدد خالٍ لهذا الشهر."
                  : "The selected schedule is clear for this month."
              }
              className="mt-4"
            />
            <MonthCalendar
              days={monthDays}
              appointmentsByDate={appointmentsByDate}
              currentDate={currentDate}
              timeZone={calendarTimeZone}
              todayKey={todayKey}
              canCreateAppointments={canUseScheduleInteractions}
              onCreateClick={(date) => openBookingForm(date)}
              onDayOpen={(date) => {
                setCurrentDate(startOfCalendarDay(date));
                setView("day");
              }}
              onAppointmentClick={setSelectedAppointment}
            />
          </>
        )
      ) : (
        <DayCalendar
          appointments={appointmentsWithOptimistic}
          timeZone={calendarTimeZone}
          showNowLine={showDayNowLine}
          nowTop={nowTop}
          onSlotClick={
            canUseScheduleInteractions
              ? (y) => openBookingForm(currentDate, getSnappedTimeFromY(y))
              : undefined
          }
          onAppointmentClick={setSelectedAppointment}
          onDragReschedule={canUseScheduleInteractions ? handleDragReschedule : undefined}
          calendarDate={currentDate}
          canRescheduleAppointment={(appt) =>
            isDraggableStatus(appt.status)
          }
        />
          )}
          </div>
        </>
      )}
      </div>

      {/* Detail popover */}
      {selectedAppointmentFromList &&
        verifiedCalendarSettings &&
        scheduleReady &&
        selectedAppointmentStillListed && (
          <AppointmentDetailPopover
            appointment={selectedAppointmentFromList}
            timeZone={verifiedCalendarSettings.timezone}
            onClose={() => setSelectedAppointment(null)}
            onStatusChange={handleStatusChange}
            onReschedule={handleRescheduleAppointment}
            onDelete={(id, reason) => deleteAppointment.mutate({ id, reason })}
            isDeleting={deleteAppointment.isPending}
            onCancelRecurringSeries={handleCancelRecurringSeries}
            canUpdateStatus={canUpdateAppointmentStatus}
            canManageSchedule={canCreateAppointments}
            canSendReminders={canSendAppointmentReminders}
            isUpdating={updateStatus.isPending}
            isRescheduling={rescheduleAppointment.isPending}
            isCancellingSeries={cancelRecurringSeries.isPending}
          />
        )}

      {/* Booking form */}
      {canUseScheduleInteractions &&
        showBookingForm &&
        verifiedCalendarSettings && (
          <BookingForm
            onClose={() => setShowBookingForm(false)}
            defaultDate={bookingDefaultDate}
            defaultTime={bookingDefaultTime}
            defaultLocationId={
              locationFilter !== "all"
                ? locationFilter
                : scheduleLocations.length === 1
                  ? scheduleLocations[0]!.id
                  : undefined
            }
            defaultPatientSearch={setupPatientSearch || undefined}
            timeZone={verifiedCalendarSettings.timezone}
          />
        )}

      <ActionConfirmationDialog
        open={Boolean(pendingCancelSeriesId)}
        title={isAr ? "إلغاء سلسلة المواعيد المتكررة" : "Cancel recurring appointment series"}
        description={
          isAr
            ? "إلغاء المواعيد القادمة في هذه السلسلة المتكررة؟ ستبقى المواعيد السابقة والمكتملة والجارية دون تغيير."
            : "Cancel future appointments in this recurring series? Past, completed, and in-progress appointments will stay unchanged."
        }
        confirmLabel={isAr ? "إلغاء المواعيد القادمة" : "Cancel future appointments"}
        confirmVariant="destructive"
        isPending={cancelRecurringSeries.isPending}
        onCancel={() => setPendingCancelSeriesId(null)}
        onConfirm={() => {
          if (!pendingCancelSeriesId) return;
          const seriesId = pendingCancelSeriesId;
          setPendingCancelSeriesId(null);
          cancelRecurringSeries.mutate({ seriesId });
        }}
      />
    </div>
  );
}
