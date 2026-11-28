"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AlertCircle,
  CalendarClock,
  CalendarPlus,
  History,
  MapPin,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { EmptyState } from "@/components/common/empty-state";
import { splitPortalAppointments } from "@/lib/portal/appointments";
import { formatPortalDateTime } from "@/lib/portal/date";
import { PATIENT_SPECIES_EMOJI } from "@/lib/patients/species";

const statusStyles: Record<string, string> = {
  scheduled: "bg-info-subtle text-info-subtle-foreground",
  confirmed: "bg-primary/10 text-primary",
  checked_in: "bg-warning-subtle text-warning-subtle-foreground",
  in_exam: "bg-primary/15 text-primary",
  checked_out: "bg-success-subtle text-success-subtle-foreground",
  no_show: "bg-destructive-subtle text-destructive-subtle-foreground",
  cancelled: "bg-muted text-muted-foreground",
};

const speciesEmoji: Record<string, string> = PATIENT_SPECIES_EMOJI;

function formatDateTime(d: string | Date, timeZone?: string | null): string {
  return formatPortalDateTime(d, undefined, timeZone);
}

function formatStatusLabel(status: string, isClientRequest: boolean): string {
  // `scheduled` is the internal state for a request that clinic staff have
  // not yet confirmed with the owner only when the server identified its
  // request origin. A staff-created scheduled visit is already scheduled.
  if (status === "scheduled" && isClientRequest) {
    return "Requested — awaiting confirmation";
  }
  // Pet-owner wording: "checked out" is clinic jargon.
  if (status === "checked_out") return "Completed";
  return status.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export default function AppointmentsPage() {
  const router = useRouter();

  const { data, isLoading, error, refetch } = trpc.portal.getAppointments.useQuery({});

  if (isLoading) {
    return (
      <div className="space-y-4 animate-pulse" aria-label="Loading appointments">
        <div className="h-10 w-48 rounded-lg bg-muted" />
        <div className="h-24 rounded-xl border border-border bg-card" />
        <div className="h-24 rounded-xl border border-border bg-card" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="max-w-xl">
        <EmptyState
          className="py-12"
          icon={AlertCircle}
          title="Unable to load appointments"
          description="Please refresh this page or contact your clinic if the portal link has expired."
          action={{ label: "Retry", onClick: () => void refetch() }}
        />
      </div>
    );
  }

  const { upcoming, past } = splitPortalAppointments(data);

  return (
    <div>
      <Link
        href="/portal"
        className="mb-6 inline-flex items-center gap-1 text-sm text-primary hover:text-primary/80"
      >
        <svg
          className="h-4 w-4"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={1.5}
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M15.75 19.5L8.25 12l7.5-7.5"
          />
        </svg>
        Back to portal
      </Link>

      <div className="mb-8 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-foreground">Appointments</h1>
        <Link
          href="/portal/book"
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
        >
          <svg
            className="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 4.5v15m7.5-7.5h-15"
            />
          </svg>
          Request appointment
        </Link>
      </div>

      {/* Upcoming and active */}
      <section className="mb-10">
        <h2 className="text-lg font-semibold text-foreground mb-4 flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-primary" />
          Upcoming and requests
        </h2>
        {upcoming.length === 0 ? (
          <EmptyState
            className="py-10"
            icon={CalendarClock}
            title="No upcoming appointments or requests"
            action={{
              label: "Request appointment",
              onClick: () => router.push("/portal/book"),
              icon: CalendarPlus,
            }}
          />
        ) : (
          <div className="space-y-3">
            {upcoming.map((appt) => (
              <div
                key={appt.id}
                className="rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/30"
              >
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="font-medium text-foreground tabular-data">
                      {formatDateTime(appt.startTime, appt.timezone)}
                    </p>
                    <p className="text-sm text-muted-foreground mt-1">
                      {appt.patientSpecies && (
                        <span className="me-1">
                          {speciesEmoji[appt.patientSpecies] || "🐾"}
                        </span>
                      )}
                      {appt.patientName || "No patient"}
                      {appt.typeName && (
                        <span className="text-muted-foreground/80">
                          {" "}
                          &middot; {appt.typeName}
                        </span>
                      )}
                    </p>
                    {appt.doctorName && (
                      <p className="text-sm text-muted-foreground mt-0.5">
                        with {appt.doctorName}
                      </p>
                    )}
                    {appt.locationName && (
                      <p className="mt-0.5 flex items-center gap-1 text-sm text-muted-foreground">
                        <MapPin className="h-3.5 w-3.5" />
                        {appt.locationName}
                      </p>
                    )}
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium flex-shrink-0 ${
                      statusStyles[appt.status] || "bg-muted text-muted-foreground"
                    }`}
                  >
                    {formatStatusLabel(appt.status, appt.isClientRequest)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Past */}
      <section>
        <h2 className="text-lg font-semibold text-foreground mb-4 flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-muted-foreground" />
          Past
        </h2>
        {past.length === 0 ? (
          <EmptyState
            className="py-10"
            icon={History}
            title="No past appointments"
          />
        ) : (
          <div className="space-y-3">
            {past.map((appt) => (
              <div
                key={appt.id}
                className="rounded-xl border border-border p-4 bg-muted/40"
              >
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="font-medium text-foreground tabular-data">
                      {formatDateTime(appt.startTime, appt.timezone)}
                    </p>
                    <p className="text-sm text-muted-foreground mt-1">
                      {appt.patientSpecies && (
                        <span className="me-1">
                          {speciesEmoji[appt.patientSpecies] || "🐾"}
                        </span>
                      )}
                      {appt.patientName || "No patient"}
                      {appt.typeName && (
                        <span className="text-muted-foreground/80">
                          {" "}
                          &middot; {appt.typeName}
                        </span>
                      )}
                    </p>
                    {appt.doctorName && (
                      <p className="text-sm text-muted-foreground mt-0.5">
                        with {appt.doctorName}
                      </p>
                    )}
                    {appt.locationName && (
                      <p className="mt-0.5 flex items-center gap-1 text-sm text-muted-foreground">
                        <MapPin className="h-3.5 w-3.5" />
                        {appt.locationName}
                      </p>
                    )}
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium flex-shrink-0 ${
                      statusStyles[appt.status] || "bg-muted text-muted-foreground"
                    }`}
                  >
                    {formatStatusLabel(appt.status, appt.isClientRequest)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
