"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  Bot,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  AlertTriangle,
  CreditCard,
  Wrench,
  Loader2,
  Sparkles,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { formatNumber, useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/common/empty-state";
import {
  emitGuideSignal,
  GUIDE_SIGNALS,
} from "@/components/tour/guide-signals";
import {
  AGENT_INSTRUCTION_MAX_LENGTH,
  isAgentInstructionValid,
} from "@/lib/agent/policy";

const SUGGESTIONS = [
  "Which patients are overdue for vaccinations?",
  "Summarize today's appointments.",
  "What's the carprofen dose for a 12 kg dog?",
  "Pull a clinical summary for the next patient checked in.",
];

const SUGGESTIONS_AR = [
  "ما المرضى المتأخرون عن مواعيد التطعيم؟",
  "لخّص مواعيد اليوم.",
  "ما جرعة الكاربروفين لكلب وزنه 12 كجم؟",
  "اعرض الملخص السريري للمريض التالي الذي وصل.",
];

type ToolCall = { name: string; input: unknown; error?: string | null };
type ChatMessage = {
  id: number;
  role: "user" | "assistant";
  content: string;
  toolCalls?: ToolCall[];
  isError?: boolean;
};

function canRunAgentRole(role?: string | null): boolean {
  return role === "admin" || role === "veterinarian";
}

export default function AgentPage() {
  const router = useRouter();
  const { data: session, status } = useSession();
  const { locale } = useTranslation();
  const isAr = locale === "ar";

  if (status === "loading") {
    return (
      <div className="mx-auto max-w-3xl rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
        <div className="flex items-center gap-2" role="status">
          <Loader2 className="h-4 w-4 animate-spin" />
          {isAr ? "جارٍ التحقق من صلاحية الوصول للمساعد..." : "Checking agent access..."}
        </div>
      </div>
    );
  }

  if (!canRunAgentRole(session?.user?.role)) {
    return (
      <div className="mx-auto max-w-3xl">
        <EmptyState
          icon={Bot}
          title={isAr ? "الوصول إلى المساعد مقيّد" : "Agent access is restricted"}
          description={
            isAr
              ? "تشغيل مساعد OpenVPM متاح لمديري النظام والأطباء البيطريين فقط."
              : "Only administrators and veterinarians can run the OpenVPM Agent."
          }
          action={{
            label: isAr ? "العودة إلى لوحة التحكم" : "Back to dashboard",
            onClick: () => router.push("/"),
          }}
        />
      </div>
    );
  }

  return <AgentRunner isAdmin={session?.user?.role === "admin"} />;
}

function AgentRunner({ isAdmin }: { isAdmin: boolean }) {
  const router = useRouter();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const status = trpc.agent.status.useQuery();
  const run = trpc.agent.run.useMutation();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [instruction, setInstruction] = useState("");
  const [allowWrites, setAllowWrites] = useState(false);
  const idRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const prefilled = useRef(false);

  // One-shot ?ask= prefill (guides deep-link here with a ready question).
  // The param is stripped right away so a refresh will not re-fill.
  useEffect(() => {
    if (prefilled.current || typeof window === "undefined") return;
    prefilled.current = true;
    const ask = new URLSearchParams(window.location.search).get("ask");
    if (ask?.trim()) {
      setInstruction(ask.trim().slice(0, AGENT_INSTRUCTION_MAX_LENGTH));
      router.replace("/agent");
      textareaRef.current?.focus();
    }
  }, [router]);

  const statusMissing = !status.isLoading && !status.error && !status.data;
  const verifiedAgentStatus =
    status.error || statusMissing || !status.data ? null : status.data;
  const configured = verifiedAgentStatus
    ? verifiedAgentStatus.configured
    : false;
  const canUseAi = verifiedAgentStatus?.canUseAi ?? false;
  const needsBillingSetup = verifiedAgentStatus?.needsBillingSetup ?? false;
  const canRun = !status.isLoading && configured && canUseAi;
  const instructionInvalid =
    instruction.length > 0 && !isAgentInstructionValid(instruction);
  const submitDisabled =
    !canRun || !isAgentInstructionValid(instruction) || run.isPending;
  const hasConversation = messages.length > 0;
  const lastReplyId = [...messages]
    .reverse()
    .find((m) => m.role === "assistant" && !m.isError)?.id;

  // Signal the tour AFTER the reply is committed to the DOM so its next step
  // can spotlight the answer. Firing from onSuccess ran before render, and
  // the tour moved on from a reply that was not on screen yet.
  const signaledReplyId = useRef<number | null>(null);
  useEffect(() => {
    if (lastReplyId == null || signaledReplyId.current === lastReplyId) return;
    signaledReplyId.current = lastReplyId;
    emitGuideSignal(GUIDE_SIGNALS.agentRunSucceeded);
  }, [lastReplyId]);

  useEffect(() => {
    if (!canRun && allowWrites) {
      setAllowWrites(false);
    }
  }, [allowWrites, canRun]);

  // Auto-scroll to the newest message (or the typing indicator) as it arrives.
  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [messages, run.isPending]);

  // The composer is disabled while a run is pending, which drops focus.
  // Hand it back when the reply lands so the next question can be typed.
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !run.isPending && canRun) {
      textareaRef.current?.focus();
    }
    wasPending.current = run.isPending;
  }, [run.isPending, canRun]);

  function nextId() {
    idRef.current += 1;
    return idRef.current;
  }

  function submit() {
    if (submitDisabled) return;
    const text = instruction.trim();
    // Send a trailing window of the conversation for multi-turn context.
    // Drop failed replies AND the question that produced them; otherwise the
    // model receives two user turns in a row with no answer in between.
    const history = messages
      .filter((m, index) => {
        if (m.isError) return false;
        const next = messages[index + 1];
        return !(m.role === "user" && next?.isError);
      })
      .slice(-12)
      .map((m) => ({ role: m.role, content: m.content }));
    const writes = allowWrites;
    setMessages((prev) => [
      ...prev,
      { id: nextId(), role: "user", content: text },
    ]);
    setInstruction("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
    run.mutate(
      {
        instruction: text,
        allowWrites: writes,
        history: history.length > 0 ? history : undefined,
      },
      {
        onSuccess: (data) => {
          setMessages((prev) => [
            ...prev,
            {
              id: nextId(),
              role: "assistant",
              content: data.text,
              toolCalls: data.toolCalls,
            },
          ]);
        },
        onError: (err) => {
          setInstruction((current) => (current.trim() ? current : text));
          setMessages((prev) => [
            ...prev,
            {
              id: nextId(),
              role: "assistant",
              content: err.message,
              isError: true,
            },
          ]);
        },
        onSettled: () => setAllowWrites(false),
      },
    );
  }

  function pickSuggestion(text: string) {
    setInstruction(text);
    textareaRef.current?.focus();
  }

  const statusBanner = status.isLoading ? (
    <div className="mb-4 flex items-center gap-2 rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" />
      {isAr ? "جارٍ التحقق من إعدادات المساعد…" : "Checking agent configuration…"}
    </div>
  ) : status.error ? (
    <div className="mb-4 flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div>
        <p className="font-medium">
          {isAr ? "تعذّر التحقق من حالة المساعد" : "Could not check agent status"}
        </p>
        <p className="mt-1">{status.error.message}</p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          disabled={status.isFetching}
          onClick={() => void status.refetch()}
        >
          {isAr ? "إعادة المحاولة" : "Retry"}
        </Button>
      </div>
    </div>
  ) : statusMissing ? (
    <div className="mb-4 flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div>
        <p className="font-medium">
          {isAr ? "حالة المساعد غير متاحة" : "Agent status is unavailable"}
        </p>
        <p className="mt-1">
          {isAr
            ? "لم نتمكن من التأكد من جاهزية المساعد. أعد المحاولة قبل التشغيل."
            : "We could not confirm the agent is ready. Retry before running."}
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          disabled={status.isFetching}
          onClick={() => void status.refetch()}
        >
          {isAr ? "إعادة المحاولة" : "Retry"}
        </Button>
      </div>
    </div>
  ) : needsBillingSetup ? (
    <div className="mb-4 flex items-start gap-3 rounded-lg border border-primary/20 bg-primary/5 p-4 text-sm">
      <CreditCard className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
      <div>
        <p className="font-medium">
          {isAr ? "أضف بطاقة لتجربة الذكاء الاصطناعي" : "Add a card to try AI"}
        </p>
        <p className="mt-1 text-muted-foreground">
          {verifiedAgentStatus?.accessMessage}
        </p>
        {isAdmin ? (
          <Button
            size="sm"
            className="mt-3"
            onClick={() => router.push("/settings?tab=billing")}
          >
            {isAr ? "إضافة بطاقة" : "Add a card"}
          </Button>
        ) : (
          <p className="mt-2 text-muted-foreground">
            {isAr
              ? "اطلب من مدير العيادة إضافة البطاقة."
              : "Ask a practice administrator to add the card."}
          </p>
        )}
      </div>
    </div>
  ) : !canUseAi ? (
    <div className="mb-4 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <p>
        {verifiedAgentStatus?.accessMessage ??
          (isAr
            ? "الذكاء الاصطناعي في OpenVPM غير متاح لهذه المساحة."
            : "OpenVPM AI is not available for this workspace.")}
      </p>
    </div>
  ) : !configured ? (
    <div className="mb-4 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      {verifiedAgentStatus?.hosted ? (
        // Hosted clinics can't fix a platform key. Keep it human; ops sees
        // the missing config through /api/health checks.
        <p>
          {isAr
            ? "المساعد غير متاح حاليًا، ونعمل على إصلاح ذلك. يرجى المحاولة لاحقًا."
            : "The agent is not available right now. We are on it. Please check back soon."}
        </p>
      ) : (
        <p>
          {isAr ? "اضبط Google Vertex AI باستخدام " : "Configure Google Vertex AI with "}
          <code className="break-all font-mono">GOOGLE_VERTEX_PROJECT</code>,{" "}
          <code className="break-all font-mono">GOOGLE_VERTEX_LOCATION</code>,{" "}
          {isAr
            ? "وبيانات اعتماد حساب الخدمة لـ Gemini، أو عيّن "
            : "and service-account credentials for Gemini, or set "}
          <code className="break-all font-mono">ANTHROPIC_API_KEY</code>
          {isAr ? " لاستخدام نموذج Claude صراحةً." : " for an explicit Claude model."}
        </p>
      )}
    </div>
  ) : null;

  return (
    <div className="mx-auto flex h-[calc(100vh-8rem)] max-w-3xl flex-col">
      {/* Header */}
      <div className="mb-4 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <Bot className="h-5 w-5" />
        </div>
        <div>
          <h1 className="font-heading text-2xl font-semibold">
            {isAr ? "مساعد OpenVPM" : "OpenVPM Agent"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {isAr
              ? "اسأل عن عيادتك. يبحث عن المعلومات، وبموافقتك ينجز المهام."
              : "Ask about your clinic. It can look things up and, with your okay, do the work."}
          </p>
        </div>
      </div>

      {statusBanner}

      {/* Conversation */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        {!hasConversation ? (
          <div className="flex h-full flex-col items-center justify-center px-4 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <Sparkles className="h-6 w-6" />
            </div>
            <h2 className="mt-4 font-heading text-xl font-semibold">
              {isAr ? "كيف أقدر أساعدك؟" : "What can I help you with?"}
            </h2>
            <p className="mt-1 max-w-md text-sm text-muted-foreground">
              {isAr
                ? "الذكاء الاصطناعي مدمج في OpenVPM. اكتب سؤالك بكلمات بسيطة، أو ابدأ بأحد هذه الاقتراحات."
                : "AI is built into OpenVPM. Ask a question in plain words, or start with one of these."}
            </p>
            <div className="mt-6 grid w-full max-w-xl gap-2 sm:grid-cols-2">
              {(isAr ? SUGGESTIONS_AR : SUGGESTIONS).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => pickSuggestion(s)}
                  disabled={!canRun}
                  className="rounded-xl border border-border bg-card p-3 text-start text-sm text-foreground transition-colors hover:border-primary/40 hover:bg-accent/40 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-4 pb-2">
            {messages.map((m) =>
              m.id === lastReplyId ? (
                // The tour's reply beat spotlights the newest good answer.
                <div key={m.id} data-tour="agent-reply">
                  <MessageBubble message={m} isAr={isAr} locale={locale} />
                </div>
              ) : (
                <MessageBubble
                  key={m.id}
                  message={m}
                  isAr={isAr}
                  locale={locale}
                />
              ),
            )}
            {run.isPending ? <TypingIndicator isAr={isAr} /> : null}
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="mt-3 shrink-0">
        <div
          data-tour="agent-input"
          className="rounded-2xl border border-border bg-card p-2 shadow-sm focus-within:border-primary/40"
        >
          <textarea
            ref={textareaRef}
            value={instruction}
            onChange={(e) => {
              setInstruction(e.target.value);
              const el = e.target;
              el.style.height = "auto";
              el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
            }}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                submit();
              }
            }}
            rows={1}
            maxLength={AGENT_INSTRUCTION_MAX_LENGTH}
            aria-label={isAr ? "اكتب سؤالك للمساعد" : "Message the agent"}
            aria-invalid={instructionInvalid || undefined}
            disabled={!canRun || run.isPending}
            placeholder={
              canRun
                ? isAr
                  ? "اسأل المساعد عن أي شيء…  (Enter للإرسال، Shift+Enter لسطر جديد)"
                  : "Ask the agent anything…  (Enter to send, Shift+Enter for a new line)"
                : needsBillingSetup
                  ? isAr
                    ? "أضف بطاقة لتجربة الذكاء الاصطناعي."
                    : "Add a card to try AI."
                  : isAr
                    ? "المساعد غير متاح حاليًا."
                    : "The agent is not available right now."
            }
            className="max-h-40 w-full resize-none bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground"
          />
          <div className="flex items-center justify-between gap-3 px-1">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={allowWrites}
                onChange={(e) => setAllowWrites(e.target.checked)}
                disabled={!canRun || run.isPending}
                className="h-3.5 w-3.5 rounded border-border"
              />
              {isAr
                ? "السماح بالتعديل: المواعيد والعلامات الحيوية للمرضى"
                : "Allow writes: appointments and patient vitals"}
            </label>
            <Button
              type="button"
              size="icon"
              onClick={submit}
              disabled={submitDisabled}
              aria-label={isAr ? "إرسال" : "Send"}
              className="h-8 w-8 rounded-full"
            >
              {run.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowUp className="h-4 w-4" aria-hidden="true" />
              )}
            </Button>
          </div>
        </div>
        {allowWrites ? (
          <div className="mt-2 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <p>
              {isAr
                ? "وضع التعديل يتيح إنشاء مواعيد أو تسجيل العلامات الحيوية للمرضى، ويتوقف تلقائيًا بعد هذا التشغيل."
                : "Write mode can create appointments or record patient vitals. It turns off automatically after this run."}
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function MessageBubble({
  message,
  isAr,
  locale,
}: {
  message: ChatMessage;
  isAr: boolean;
  locale: string;
}) {
  const [traceOpen, setTraceOpen] = useState(false);
  const isUser = message.role === "user";

  return (
    <div className={cn("flex", isUser ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed",
          isUser
            ? "bg-primary text-primary-foreground"
            : message.isError
              ? "border border-destructive/30 bg-destructive/5 text-destructive"
              : "bg-muted text-foreground",
        )}
      >
        <div dir="auto" className="whitespace-pre-wrap break-words">
          {message.content}
        </div>

        {message.toolCalls && message.toolCalls.length > 0 ? (
          <div className="mt-3 border-t border-border/60 pt-2">
            <button
              type="button"
              onClick={() => setTraceOpen((o) => !o)}
              aria-expanded={traceOpen}
              className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              {traceOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" />
              )}
              <Wrench className="h-3.5 w-3.5" />
              {isAr
                ? `${formatNumber(message.toolCalls.length, locale)} ${
                    message.toolCalls.length === 1 ? "استدعاء أداة" : "استدعاءات أدوات"
                  }`
                : `${message.toolCalls.length} tool call${
                    message.toolCalls.length === 1 ? "" : "s"
                  }`}
            </button>
            {traceOpen ? (
              <ul className="mt-2 space-y-2">
                {message.toolCalls.map((call, i) => (
                  <li
                    key={i}
                    className={cn(
                      "rounded-md border p-2 font-mono text-xs",
                      call.error
                        ? "border-destructive/30 bg-destructive/5 text-destructive"
                        : "border-border bg-surface text-muted-foreground",
                    )}
                  >
                    <div className="font-semibold text-foreground">
                      {call.name}
                    </div>
                    <div className="mt-1 break-all">
                      {JSON.stringify(call.input)}
                    </div>
                    {call.error ? (
                      <div className="mt-1">⚠ {call.error}</div>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function TypingIndicator({ isAr }: { isAr: boolean }) {
  return (
    <div className="flex justify-start">
      <div
        role="status"
        aria-label={isAr ? "المساعد يكتب الرد" : "The agent is replying"}
        className="flex items-center gap-1.5 rounded-2xl bg-muted px-4 py-3"
      >
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted-foreground/60"
            style={{ animationDelay: `${i * 0.15}s` }}
          />
        ))}
      </div>
    </div>
  );
}
