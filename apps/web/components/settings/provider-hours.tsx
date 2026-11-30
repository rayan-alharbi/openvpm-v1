"use client";

import { useMemo, useState } from "react";
import { Clock3, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { trpc } from "@/lib/trpc";
import { useTranslation } from "@/lib/i18n";

type ProviderWindow = {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
};

const DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const DAYS_AR = [
  "الأحد",
  "الاثنين",
  "الثلاثاء",
  "الأربعاء",
  "الخميس",
  "الجمعة",
  "السبت",
] as const;

/** Saudi clinics typically work Sunday–Thursday. */
function sundayToThursdayPreset(): ProviderWindow[] {
  return [0, 1, 2, 3, 4].map((dayOfWeek) => ({
    dayOfWeek,
    startTime: "08:00",
    endTime: "18:00",
  }));
}

function weekdayPreset(): ProviderWindow[] {
  return [1, 2, 3, 4, 5].map((dayOfWeek) => ({
    dayOfWeek,
    startTime: "08:00",
    endTime: "18:00",
  }));
}

function scheduleError(
  windows: ProviderWindow[],
  isAr = false,
): string | null {
  for (let dayOfWeek = 0; dayOfWeek < DAYS.length; dayOfWeek += 1) {
    const day = windows
      .filter((window) => window.dayOfWeek === dayOfWeek)
      .sort((left, right) => left.startTime.localeCompare(right.startTime));
    if (day.length > 3)
      return isAr
        ? "الحد الأقصى ثلاث فترات عمل في اليوم."
        : "Use at most three working windows per day.";
    for (let index = 0; index < day.length; index += 1) {
      const window = day[index]!;
      if (window.startTime >= window.endTime) {
        return isAr
          ? `يجب أن تنتهي ساعات يوم ${DAYS_AR[dayOfWeek]} بعد بدايتها.`
          : `${DAYS[dayOfWeek]} hours must end after they start.`;
      }
      if (index > 0 && window.startTime < day[index - 1]!.endTime) {
        return isAr
          ? `لا يمكن أن تتداخل فترات العمل في يوم ${DAYS_AR[dayOfWeek]}.`
          : `${DAYS[dayOfWeek]} working windows cannot overlap.`;
      }
    }
  }
  return null;
}

function oneHourAfter(time: string) {
  const [hours, minutes] = time.split(":").map(Number);
  const totalMinutes = Math.min((hours ?? 0) * 60 + (minutes ?? 0) + 60, 1439);
  return `${String(Math.floor(totalMinutes / 60)).padStart(2, "0")}:${String(totalMinutes % 60).padStart(2, "0")}`;
}

export function ProviderHours() {
  const utils = trpc.useUtils();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const setup = trpc.settings.providerScheduleSetup.useQuery();
  const [editingProviderId, setEditingProviderId] = useState<string | null>(
    null,
  );
  const [editingRevision, setEditingRevision] = useState<string | null>(null);
  const [draft, setDraft] = useState<ProviderWindow[]>([]);
  const [selectedLocationId, setSelectedLocationId] = useState("");
  const validationError = useMemo(
    () => scheduleError(draft, isAr),
    [draft, isAr],
  );
  const save = trpc.settings.replaceProviderSchedule.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.settings.providerScheduleSetup.invalidate(),
        utils.settings.listUsers.invalidate(),
      ]);
      setEditingProviderId(null);
      setEditingRevision(null);
      toast.success(isAr ? "تم حفظ ساعات عمل الطبيب" : "Provider hours saved");
    },
    onError: (error) => toast.error(error.message),
  });

  if (setup.isLoading) {
    return (
      <div className="rounded-lg border border-border p-6">
        <Loader2
          className="mx-auto h-5 w-5 animate-spin text-muted-foreground"
          aria-label={isAr ? "جارٍ تحميل ساعات العمل" : "Loading provider hours"}
        />
      </div>
    );
  }
  if (setup.error || !setup.data) {
    return (
      <div
        role="alert"
        className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm"
      >
        <p className="font-medium">
          {isAr
            ? "تعذّر تحميل ساعات عمل الأطباء."
            : "Provider hours could not be loaded."}
        </p>
        <p className="mt-1 text-muted-foreground">
          {setup.error?.message ??
            (isAr ? "حدّث الصفحة وحاول مرة أخرى." : "Refresh and try again.")}
        </p>
        <Button
          type="button"
          className="mt-3"
          size="sm"
          variant="outline"
          disabled={setup.isFetching}
          onClick={() => void setup.refetch()}
        >
          {isAr ? "إعادة المحاولة" : "Try again"}
        </Button>
      </div>
    );
  }

  const { locations, primaryLocation, providers, timezone } = setup.data;
  const selectedLocation =
    locations.find((location) => location.id === selectedLocationId) ??
    primaryLocation ??
    locations[0];

  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-start">
        <div>
          <div className="flex items-center gap-2">
            <Clock3 className="h-4 w-4 text-primary" aria-hidden="true" />
            <h3 className="text-sm font-semibold">
              {isAr ? "ساعات عمل الأطباء" : "Provider working hours"}
            </h3>
          </div>
          <p className="mt-1 max-w-2xl text-xs text-muted-foreground">
            {isAr ? (
              <>
                حدّد التغطية الأسبوعية لكل طبيب بيطري في كل فرع. الأوقات بتوقيت{" "}
                <span dir="ltr">{timezone}</span>. لا تظهر طلبات العملاء التي
                تتطلب طبيباً إلا ضمن التغطية المحددة بعد أن تحفظ العيادة أول
                ساعات عمل.
              </>
            ) : (
              <>
                Set each veterinarian&apos;s weekly coverage at every clinic. Times
                use {timezone}. Doctor-required client requests only show configured
                provider coverage once your clinic saves its first hours.
              </>
            )}
          </p>
        </div>
        {locations.length > 0 ? (
          <label className="text-xs font-medium text-muted-foreground">
            {isAr ? "فرع العيادة" : "Clinic location"}
            <select
              aria-label={
                isAr ? "فرع العيادة لساعات عمل الأطباء" : "Provider hours clinic location"
              }
              disabled={save.isPending}
              className="mt-1 block h-9 min-w-48 rounded-md border border-input bg-background px-3 text-sm text-foreground"
              value={selectedLocation?.id ?? ""}
              onChange={(event) => {
                setSelectedLocationId(event.target.value);
                setEditingProviderId(null);
                setEditingRevision(null);
                setDraft([]);
              }}
            >
              {locations.map((location) => (
                <option key={location.id} value={location.id}>
                  {location.name}
                  {location.isPrimary ? (isAr ? " (رئيسي)" : " (primary)") : ""}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      {!selectedLocation ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          {isAr
            ? "أضف فرعاً نشطاً للعيادة قبل تحديد ساعات عمل الأطباء."
            : "Add an active clinic location before setting provider hours."}
        </div>
      ) : providers.length === 0 ? (
        <div className="rounded-md bg-muted/50 p-4 text-sm text-muted-foreground">
          {isAr
            ? "حدّد موظفاً نشطاً واحداً على الأقل كطبيب بيطري لإعداد تغطية المواعيد."
            : "Mark at least one active staff member as a veterinarian provider to configure appointment coverage."}
        </div>
      ) : (
        <div className="space-y-3">
          {providers.map((provider) => {
            const editing = editingProviderId === provider.id;
            const windows =
              provider.locationSchedules.find(
                (schedule) => schedule.locationId === selectedLocation.id,
              )?.windows ?? [];
            const homeLocation = locations.find(
              (location) => location.id === provider.locationId,
            );
            const dayCount = new Set(windows.map((window) => window.dayOfWeek))
              .size;
            return (
              <div
                key={provider.id}
                className="rounded-md border border-border p-3"
              >
                <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                  <div>
                    <p className="text-sm font-medium">{provider.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {windows.length === 0
                        ? isAr
                          ? `لا توجد ساعات محددة في ${selectedLocation.name}`
                          : `No hours set at ${selectedLocation.name}`
                        : isAr
                          ? `عدد الأيام: ${dayCount} · عدد الفترات: ${windows.length}`
                          : `${dayCount} day${dayCount === 1 ? "" : "s"} · ${windows.length} working window${windows.length === 1 ? "" : "s"}`}
                    </p>
                    {homeLocation ? (
                      <p className="text-xs text-muted-foreground">
                        {isAr ? "الفرع الأساسي: " : "Home base: "}
                        {homeLocation.name}
                      </p>
                    ) : null}
                    {provider.unspecifiedWindowCount > 0 ? (
                      <p className="text-xs text-amber-700">
                        {isAr
                          ? `فترات عمل قديمة على مستوى العيادة كلها: ${provider.unspecifiedWindowCount}`
                          : `${provider.unspecifiedWindowCount} legacy practice-wide working ${provider.unspecifiedWindowCount === 1 ? "window" : "windows"}`}
                      </p>
                    ) : null}
                  </div>
                  <Button
                    size="sm"
                    variant={editing ? "secondary" : "outline"}
                    disabled={save.isPending}
                    onClick={() => {
                      if (editing) {
                        setEditingProviderId(null);
                        setEditingRevision(null);
                        return;
                      }
                      setEditingProviderId(provider.id);
                      setEditingRevision(provider.revision);
                      setDraft(windows.map((window) => ({ ...window })));
                    }}
                  >
                    {editing
                      ? isAr
                        ? "إغلاق المحرر"
                        : "Close editor"
                      : isAr
                        ? "تحديد الساعات"
                        : "Set hours"}
                  </Button>
                </div>

                {editing ? (
                  <div className="mt-4 space-y-3 border-t border-border pt-4">
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={save.isPending}
                        onClick={() => setDraft(sundayToThursdayPreset())}
                      >
                        {isAr ? "الأحد–الخميس، 8–6" : "Use Sun–Thu, 8–6"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={save.isPending}
                        onClick={() => setDraft(weekdayPreset())}
                      >
                        {isAr ? "الاثنين–الجمعة، 8–6" : "Use Mon–Fri, 8–6"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={save.isPending}
                        onClick={() => setDraft([])}
                      >
                        {isAr ? "إغلاق كل الأيام" : "Mark all closed"}
                      </Button>
                    </div>

                    <div className="space-y-2">
                      {DAYS.map((dayName, dayOfWeek) => {
                        const windows = draft
                          .map((window, index) => ({ window, index }))
                          .filter(
                            ({ window }) => window.dayOfWeek === dayOfWeek,
                          )
                          .sort(({ window: left }, { window: right }) =>
                            left.startTime.localeCompare(right.startTime),
                          );
                        return (
                          <div
                            key={dayName}
                            className="grid gap-2 rounded-md bg-muted/30 p-2 sm:grid-cols-[7rem_1fr]"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-medium">
                                {isAr ? DAYS_AR[dayOfWeek] : dayName}
                              </span>
                              {windows.length === 0 ? (
                                <span className="text-xs text-muted-foreground">
                                  {isAr ? "مغلق" : "Closed"}
                                </span>
                              ) : null}
                            </div>
                            <div className="space-y-2">
                              {windows.map(({ window, index }) => (
                                <div
                                  key={index}
                                  className="flex items-center gap-2"
                                >
                                  <Input
                                    aria-label={
                                      isAr
                                        ? `وقت البدء يوم ${DAYS_AR[dayOfWeek]}`
                                        : `${dayName} start time`
                                    }
                                    className="h-8 w-32"
                                    type="time"
                                    disabled={save.isPending}
                                    value={window.startTime}
                                    onChange={(event) =>
                                      setDraft((current) =>
                                        current.map(
                                          (candidate, candidateIndex) =>
                                            candidateIndex === index
                                              ? {
                                                  ...candidate,
                                                  startTime: event.target.value,
                                                }
                                              : candidate,
                                        ),
                                      )
                                    }
                                  />
                                  <span className="text-xs text-muted-foreground">
                                    {isAr ? "إلى" : "to"}
                                  </span>
                                  <Input
                                    aria-label={
                                      isAr
                                        ? `وقت الانتهاء يوم ${DAYS_AR[dayOfWeek]}`
                                        : `${dayName} end time`
                                    }
                                    className="h-8 w-32"
                                    type="time"
                                    disabled={save.isPending}
                                    value={window.endTime}
                                    onChange={(event) =>
                                      setDraft((current) =>
                                        current.map(
                                          (candidate, candidateIndex) =>
                                            candidateIndex === index
                                              ? {
                                                  ...candidate,
                                                  endTime: event.target.value,
                                                }
                                              : candidate,
                                        ),
                                      )
                                    }
                                  />
                                  <Button
                                    aria-label={
                                      isAr
                                        ? `حذف فترة عمل يوم ${DAYS_AR[dayOfWeek]}`
                                        : `Remove ${dayName} working window`
                                    }
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={save.isPending}
                                    onClick={() =>
                                      setDraft((current) =>
                                        current.filter(
                                          (_, candidateIndex) =>
                                            candidateIndex !== index,
                                        ),
                                      )
                                    }
                                  >
                                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                                  </Button>
                                </div>
                              ))}
                              {windows.length < 3 &&
                              (windows.at(-1)?.window.endTime ?? "00:00") <
                                "23:59" ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={save.isPending}
                                  onClick={() =>
                                    setDraft((current) => [
                                      ...current,
                                      {
                                        dayOfWeek,
                                        startTime:
                                          windows.at(-1)?.window.endTime ??
                                          "08:00",
                                        endTime: windows.length
                                          ? oneHourAfter(
                                              windows.at(-1)!.window.endTime,
                                            )
                                          : "18:00",
                                      },
                                    ])
                                  }
                                >
                                  <Plus className="me-1 h-3.5 w-3.5" />
                                  {isAr ? "إضافة فترة" : "Add window"}
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {validationError ? (
                      <p role="alert" className="text-xs text-destructive">
                        {validationError}
                      </p>
                    ) : null}
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        disabled={
                          Boolean(validationError) ||
                          save.isPending ||
                          editingRevision === null
                        }
                        onClick={() =>
                          save.mutate({
                            userId: provider.id,
                            locationId: selectedLocation.id,
                            windows: draft,
                            expectedRevision: editingRevision!,
                          })
                        }
                      >
                        {save.isPending ? (
                          <Loader2 className="me-2 h-4 w-4 animate-spin" />
                        ) : null}
                        {isAr ? "حفظ ساعات الطبيب" : "Save provider hours"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={save.isPending}
                        onClick={() => {
                          setEditingProviderId(null);
                          setEditingRevision(null);
                        }}
                      >
                        {isAr ? "إلغاء" : "Cancel"}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
