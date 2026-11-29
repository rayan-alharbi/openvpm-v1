"use client";

import { useState } from "react";
import { useSession } from "next-auth/react";
import { CalendarPlus, Copy, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useTranslation } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  emitGuideSignal,
  GUIDE_SIGNALS,
} from "@/components/tour/guide-signals";

/**
 * "Add to your calendar" on the schedule header: turns on and shares the
 * practice-wide ICS subscription URL. Lives here (not in Settings) so front
 * desk staff can reach it; Settings is admin-only in the sidebar.
 */
export function CalendarSubscribe() {
  const { data: session } = useSession();
  const isAdmin = session?.user?.role === "admin";
  const isViewer = session?.user?.role === "viewer";
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();
  const feed = trpc.appointments.calendarFeed.useQuery();
  const [confirmRotate, setConfirmRotate] = useState(false);

  const enable = trpc.appointments.enableCalendarFeed.useMutation({
    onSuccess: (data) => {
      utils.appointments.calendarFeed.setData(undefined, { url: data.url });
    },
    onError: (err) => toast.error(err.message),
  });
  const rotate = trpc.appointments.rotateCalendarFeed.useMutation({
    onSuccess: (data) => {
      utils.appointments.calendarFeed.setData(undefined, { url: data.url });
      setConfirmRotate(false);
      toast.success(
        isAr
          ? "تم إنشاء رابط تقويم جديد، وتوقف الرابط القديم عن العمل."
          : "New calendar link created. The old one stopped working.",
      );
    },
    onError: (err) => toast.error(err.message),
  });

  const url = feed.data?.url ?? null;

  const copyUrl = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast.success(isAr ? "تم نسخ رابط التقويم" : "Calendar link copied");
      emitGuideSignal(GUIDE_SIGNALS.calendarUrlCopied);
    } catch {
      toast.error(isAr ? "تعذّر نسخ الرابط" : "Could not copy the link");
    }
  };

  return (
    <Popover onOpenChange={() => setConfirmRotate(false)}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" data-tour="calendar-subscribe">
          <CalendarPlus className="me-1.5 h-3.5 w-3.5" />
          {isAr ? "أضِف إلى تقويمك" : "Add to your calendar"}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <h4 className="font-heading text-sm font-semibold">
          {isAr ? "جدولك في تقويمك" : "Your schedule, in your calendar"}
        </h4>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          {isAr
            ? "اشترك مرة واحدة ويبقى جدول العيادة محدّثًا تلقائيًا في Google أو Apple أو Outlook. يعرض الرابط أسماء المرضى وأنواع الزيارات فقط، لذا شاركه مع الموظفين لا مع العملاء."
            : "Subscribe once and the clinic schedule stays up to date in Google, Apple, or Outlook on its own. The link shows patient names and visit types only, so share it with staff, not clients."}
        </p>

        {feed.isLoading ? (
          <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {isAr ? "جارٍ التحقق من الرابط..." : "Checking the feed..."}
          </div>
        ) : feed.error ? (
          <div className="mt-3 text-xs text-destructive">
            {isAr ? "تعذّر تحميل رابط التقويم." : "Could not load the feed."}{" "}
            <button
              type="button"
              className="underline"
              onClick={() => void feed.refetch()}
            >
              {isAr ? "إعادة المحاولة" : "Retry"}
            </button>
          </div>
        ) : url ? (
          <>
            <div
              dir="ltr"
              className="mt-3 break-all rounded-md border border-border bg-muted px-2.5 py-2 text-start font-mono text-[11px]"
            >
              {url}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {isAr ? (
                <>
                  في تطبيق التقويم، ابحث عن &quot;الاشتراك عبر رابط&quot; أو
                  &quot;من الإنترنت&quot; والصق الرابط.
                </>
              ) : (
                <>
                  In your calendar app, look for &quot;subscribe by URL&quot; or
                  &quot;from internet&quot; and paste the link.
                </>
              )}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={copyUrl} className="gap-1.5">
                <Copy className="h-3.5 w-3.5" />
                {isAr ? "نسخ الرابط" : "Copy link"}
              </Button>
              {isAdmin ? (
                <Button
                  variant={confirmRotate ? "destructive" : "outline"}
                  size="sm"
                  disabled={rotate.isPending}
                  onClick={() =>
                    confirmRotate ? rotate.mutate() : setConfirmRotate(true)
                  }
                  className="gap-1.5"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {rotate.isPending
                    ? isAr
                      ? "جارٍ التحديث..."
                      : "Updating..."
                    : confirmRotate
                      ? isAr
                        ? "تأكيد الرابط الجديد"
                        : "Confirm new link"
                      : isAr
                        ? "إنشاء رابط جديد"
                        : "Get a new link"}
                </Button>
              ) : null}
            </div>
            {confirmRotate ? (
              <p className="mt-2 text-xs text-amber-700">
                {isAr
                  ? "الرابط الجديد يوقف القديم لدى كل من اشترك به."
                  : "A new link stops the old one for everyone who subscribed."}
              </p>
            ) : null}
          </>
        ) : isViewer ? (
          // Viewers are read-only: the server's mutation guard rejects
          // turning the feed on, so offer the next step instead of a button
          // that can only fail.
          <p className="mt-3 text-xs text-muted-foreground">
            {isAr
              ? "رابط التقويم غير مفعّل بعد. اطلب من أحد أعضاء الفريق تفعيله."
              : "The calendar link is not turned on yet. Ask a team member to turn it on."}
          </p>
        ) : (
          <Button
            size="sm"
            className="mt-3"
            disabled={enable.isPending}
            onClick={() => enable.mutate()}
          >
            {enable.isPending ? (
              <>
                <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" />
                {isAr ? "جارٍ التفعيل..." : "Turning on..."}
              </>
            ) : isAr ? (
              "تفعيل رابط التقويم"
            ) : (
              "Turn on the calendar link"
            )}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
