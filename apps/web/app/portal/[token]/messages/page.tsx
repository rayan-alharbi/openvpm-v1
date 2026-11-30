"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowLeft, MessageSquare, Send } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { EmptyState } from "@/components/common/empty-state";
import { formatPortalDateTime } from "@/lib/portal/date";
import { COMMUNICATION_CONTENT_MAX_LENGTH } from "@/lib/communications/policy";
import { formatNumber, useTranslation } from "@/lib/i18n";

export default function PortalMessagesPage() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [content, setContent] = useState("");
  const utils = trpc.useUtils();

  const { data, isLoading, error, refetch } = trpc.portal.getMessages.useQuery(
    {},
    { refetchInterval: 30000 }
  );
  const sendMessage = trpc.portal.createMessage.useMutation({
    onSuccess: () => {
      setContent("");
      toast.success(isAr ? "تم إرسال الرسالة" : "Message sent");
      utils.portal.getMessages.invalidate({});
    },
    onError: (err) => {
      toast.error(
        isAr
          ? "تعذّر إرسال الرسالة. حاول مرة أخرى."
          : err.message || "Message could not be sent. Please try again.",
      );
    },
  });
  const markMessagesRead = trpc.portal.markMessagesRead.useMutation({
    onSuccess: () => {
      utils.portal.getMessages.invalidate({});
    },
    onError: () => {
      // Allow the next poll to try marking these messages read again.
      markedReadSignature.current = null;
    },
  });

  const messages = useMemo(() => {
    return [...(data?.items ?? [])].reverse();
  }, [data?.items]);
  const unreadClinicMessageIds = useMemo(() => {
    const ids = (data?.items ?? [])
      .filter(
        (message) =>
          message.direction === "outbound" &&
          !message.readAt &&
          message.status !== "read"
      )
      .map((message) => message.id);
    return ids.length > 0 ? ids.join(",") : "";
  }, [data?.items]);
  const markedReadSignature = useRef<string | null>(null);
  const historyRef = useRef<HTMLDivElement | null>(null);
  const newestMessageId = messages.at(-1)?.id ?? null;
  const trimmedContent = content.trim();
  const canSend =
    trimmedContent.length > 0 &&
    trimmedContent.length <= COMMUNICATION_CONTENT_MAX_LENGTH &&
    !sendMessage.isPending;

  useEffect(() => {
    if (
      !unreadClinicMessageIds ||
      markMessagesRead.isPending ||
      markedReadSignature.current === unreadClinicMessageIds
    ) {
      return;
    }

    markedReadSignature.current = unreadClinicMessageIds;
    markMessagesRead.mutate({});
  }, [markMessagesRead, unreadClinicMessageIds]);

  // The history box scrolls; keep the newest message (rendered last) in view
  // on first load, after sending and when the poll brings in a reply.
  useEffect(() => {
    const el = historyRef.current;
    if (el && newestMessageId) el.scrollTop = el.scrollHeight;
  }, [newestMessageId]);

  function handleSend() {
    if (!canSend) return;
    sendMessage.mutate({
      content: trimmedContent,
    });
  }

  if (isLoading) {
    return (
      <div
        className="flex items-center justify-center py-20"
        role="status"
        aria-label={isAr ? "جارٍ تحميل الرسائل" : "Loading messages"}
      >
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="max-w-xl">
        <EmptyState
          className="py-12"
          icon={AlertCircle}
          title={isAr ? "تعذّر تحميل الرسائل" : "Unable to load messages"}
          description={
            isAr
              ? "حدّث الصفحة أو تواصل مع عيادتك إذا انتهت صلاحية رابط البوابة."
              : "Please refresh this page or contact your clinic if the portal link has expired."
          }
          action={{ label: isAr ? "إعادة المحاولة" : "Retry", onClick: () => void refetch() }}
        />
      </div>
    );
  }

  return (
    <div>
      <Link
        href="/portal"
        className="mb-6 inline-flex items-center gap-1 text-sm text-primary hover:text-primary/80"
      >
        <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
        {isAr ? "العودة إلى البوابة" : "Back to portal"}
      </Link>

      <div className="mb-8">
        <h1 className="text-2xl font-bold text-foreground">
          {isAr ? "الرسائل" : "Messages"}
        </h1>
        <p className="mt-1 text-muted-foreground">
          {isAr
            ? "أرسل أسئلتك ومتابعاتك مباشرة إلى عيادتك."
            : "Send questions and follow-ups directly to your clinic."}
        </p>
      </div>

      <div className="rounded-xl border border-border bg-card">
        <div
          ref={historyRef}
          className="max-h-[520px] min-h-[280px] space-y-4 overflow-y-auto p-4"
          role="log"
          aria-live="polite"
          aria-label={isAr ? "سجل الرسائل" : "Message history"}
        >
          {messages.length === 0 ? (
            <EmptyState
              className="border-0 py-10"
              icon={MessageSquare}
              title={isAr ? "لا توجد رسائل بعد" : "No portal messages yet"}
              description={
                isAr
                  ? "ستظهر هنا رسائل عيادتك وردودك عليها."
                  : "Messages from your clinic and your replies will appear here."
              }
            />
          ) : (
            messages.map((message) => {
              const isClientMessage = message.direction === "inbound";
              return (
                <div
                  key={message.id}
                  className={`flex ${isClientMessage ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[82%] rounded-xl px-4 py-3 text-sm ${
                      isClientMessage
                        ? "bg-primary text-primary-foreground"
                        : "border border-border bg-surface text-foreground"
                    }`}
                  >
                    {message.subject && !isClientMessage ? (
                      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {message.subject}
                      </p>
                    ) : null}
                    <p className="whitespace-pre-wrap leading-relaxed">
                      {message.content}
                    </p>
                    <p
                      className={`mt-2 text-xs ${
                        isClientMessage
                          ? "text-primary-foreground/80"
                          : "text-muted-foreground"
                      }`}
                    >
                      {isClientMessage ? (isAr ? "أنت" : "You") : isAr ? "العيادة" : "Clinic"} -{" "}
                      {formatPortalDateTime(
                        message.createdAt,
                        undefined,
                        data.timezone,
                        locale
                      )}
                    </p>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="border-t border-border p-4">
          <label className="sr-only" htmlFor="portal-message-content">
            {isAr ? "الرسالة" : "Message"}
          </label>
          <textarea
            id="portal-message-content"
            value={content}
            onChange={(event) => setContent(event.target.value)}
            maxLength={COMMUNICATION_CONTENT_MAX_LENGTH}
            rows={3}
            placeholder={isAr ? "اكتب رسالتك..." : "Type your message..."}
            aria-describedby="portal-message-count"
            className="w-full resize-none rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
          <div className="mt-3 flex items-center justify-between gap-3">
            <p
              id="portal-message-count"
              className="text-xs text-muted-foreground tabular-data"
            >
              {formatNumber(trimmedContent.length, locale)}/
              {formatNumber(COMMUNICATION_CONTENT_MAX_LENGTH, locale)}
            </p>
            <button
              type="button"
              onClick={handleSend}
              disabled={!canSend}
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
              {sendMessage.isPending
                ? isAr
                  ? "جارٍ الإرسال..."
                  : "Sending..."
                : isAr
                  ? "إرسال"
                  : "Send"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
