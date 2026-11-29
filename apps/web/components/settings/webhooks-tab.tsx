"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  EyeOff,
  Key,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Webhook,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useTranslation } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/common/empty-state";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatRiyadhDateTime } from "@/lib/locale/format";

type NewWebhookForm = {
  url: string;
  events: string[];
};

const INITIAL_FORM: NewWebhookForm = {
  url: "",
  events: [],
};

const EVENT_CATEGORY_LABELS_AR: Record<string, string> = {
  Appointments: "المواعيد",
  "Visits & Field": "الزيارات والعمل الميداني",
  "Clients & Patients": "العملاء والحيوانات",
  Clinical: "السجلات السريرية",
  Prescriptions: "الوصفات",
  "Billing & Invoices": "الفوترة والفواتير",
  Inventory: "المخزون",
  Other: "أخرى",
};

export function WebhooksTab() {
  const utils = trpc.useUtils();
  const [showAddForm, setShowAddForm] = useState(false);
  const [form, setForm] = useState<NewWebhookForm>(INITIAL_FORM);
  const [selectedWebhookFilter, setSelectedWebhookFilter] = useState<string>("all");

  // Newly created webhook secret modal
  const [newlyCreatedSecret, setNewlyCreatedSecret] = useState<{
    id: string;
    url: string;
    secret: string;
  } | null>(null);

  // Rotate secret modal
  const [rotateTarget, setRotateTarget] = useState<{
    id: string;
    url: string;
  } | null>(null);
  const [rotatedSecret, setRotatedSecret] = useState<{
    id: string;
    secret: string;
    previousSecret?: string | null;
  } | null>(null);

  // Delete target modal
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    url: string;
  } | null>(null);

  // Secret reveal cache: webhookId -> secret string
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, string>>({});
  const [revealingId, setRevealingId] = useState<string | null>(null);

  // Queries
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  // Riyadh wall-clock time in the UI language, with Latin digits like the
  // rest of the app (the bare "SA" locale renders Arabic-Indic digits even
  // for English users).
  const formatWebhookTime = (value: Date | string) =>
    formatRiyadhDateTime(value, isAr ? "SA" : "GB", { numberingSystem: "latn" });
  const {
    data: subscriptions = [],
    isLoading: isSubscriptionsLoading,
    error: subscriptionsError,
    refetch: refetchSubscriptions,
  } = trpc.webhooks.list.useQuery();

  const {
    data: availableEvents = [],
    error: eventsError,
    isFetching: isEventsFetching,
    refetch: refetchEvents,
  } = trpc.webhooks.events.useQuery();

  const {
    data: deliveries = [],
    isLoading: isDeliveriesLoading,
    isFetching: isDeliveriesFetching,
    error: deliveriesError,
    refetch: refetchDeliveries,
  } = trpc.webhooks.deliveries.useQuery({
    webhookId: selectedWebhookFilter === "all" ? undefined : selectedWebhookFilter,
    limit: 50,
  });

  // Mutations
  const createMutation = trpc.webhooks.create.useMutation({
    onSuccess: (created) => {
      utils.webhooks.list.invalidate();
      setNewlyCreatedSecret({
        id: created.id,
        url: created.url,
        secret: created.secret,
      });
      setForm(INITIAL_FORM);
      setShowAddForm(false);
      toast.success(
        isAr
          ? "تم تسجيل نقطة استقبال الـ Webhook بنجاح"
          : "Webhook endpoint registered successfully"
      );
    },
    onError: (err) => {
      toast.error(
        err.message ||
          (isAr ? "تعذّر إنشاء نقطة الاستقبال" : "Failed to create webhook endpoint")
      );
    },
  });

  const toggleMutation = trpc.webhooks.toggle.useMutation({
    onSuccess: (updated) => {
      utils.webhooks.list.invalidate();
      toast.success(
        updated.active
          ? isAr
            ? "تم تفعيل نقطة الاستقبال"
            : "Webhook endpoint activated"
          : isAr
            ? "تم إيقاف نقطة الاستقبال مؤقتاً"
            : "Webhook endpoint paused"
      );
    },
    onError: (err) => {
      toast.error(
        err.message ||
          (isAr ? "تعذّر تحديث حالة نقطة الاستقبال" : "Failed to update webhook status")
      );
    },
  });

  const deleteMutation = trpc.webhooks.delete.useMutation({
    onSuccess: (_result, variables) => {
      utils.webhooks.list.invalidate();
      utils.webhooks.deliveries.invalidate();
      // Drop state that still points at the removed endpoint: a delivery
      // filter on it would leave the select on a missing option, and its
      // revealed secret would linger in memory.
      if (selectedWebhookFilter === variables.id) setSelectedWebhookFilter("all");
      setRevealedSecrets((prev) => {
        if (!(variables.id in prev)) return prev;
        const next = { ...prev };
        delete next[variables.id];
        return next;
      });
      setDeleteTarget(null);
      toast.success(isAr ? "تم حذف نقطة الاستقبال" : "Webhook endpoint removed");
    },
    onError: (err) => {
      toast.error(
        err.message || (isAr ? "تعذّر حذف نقطة الاستقبال" : "Failed to remove webhook")
      );
    },
  });

  const rotateMutation = trpc.webhooks.rotateSecret.useMutation({
    onSuccess: (res) => {
      utils.webhooks.list.invalidate();
      setRotateTarget(null);
      setRotatedSecret({
        id: res.id,
        secret: res.secret,
        previousSecret: res.previousSecret,
      });
      // Update revealed secret cache
      setRevealedSecrets((prev) => ({ ...prev, [res.id]: res.secret }));
      toast.success(
        isAr
          ? "تم تغيير مفتاح التوقيع (فترة السماح مفعّلة)"
          : "Signing secret rolled successfully (grace period active)"
      );
    },
    onError: (err) => {
      toast.error(
        err.message || (isAr ? "تعذّر تغيير مفتاح التوقيع" : "Failed to rotate signing secret")
      );
    },
  });

  const replayMutation = trpc.webhooks.replayDelivery.useMutation({
    onSuccess: (res) => {
      utils.webhooks.deliveries.invalidate();
      toast.success(
        isAr
          ? `تمت جدولة إعادة الإرسال (الحدث ${res.eventId.slice(0, 8)}…)`
          : `Delivery replay scheduled (Event ${res.eventId.slice(0, 8)}…)`
      );
    },
    onError: (err) => {
      toast.error(
        err.message || (isAr ? "تعذّر إعادة الإرسال" : "Failed to trigger delivery replay")
      );
    },
  });

  // Copy helper
  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(isAr ? "تم نسخ مفتاح التوقيع" : "Signing secret copied to clipboard");
    } catch {
      toast.error(isAr ? "تعذّر النسخ إلى الحافظة" : "Failed to copy to clipboard");
    }
  };

  // Reveal secret on demand
  const handleToggleRevealSecret = async (webhookId: string) => {
    if (revealedSecrets[webhookId]) {
      // Hide
      setRevealedSecrets((prev) => {
        const next = { ...prev };
        delete next[webhookId];
        return next;
      });
      return;
    }

    try {
      setRevealingId(webhookId);
      const res = await utils.client.webhooks.getSecret.query({ id: webhookId });
      setRevealedSecrets((prev) => ({ ...prev, [webhookId]: res.secret }));
    } catch (err: any) {
      toast.error(err.message || (isAr ? "تعذّر عرض المفتاح" : "Could not reveal secret"));
    } finally {
      setRevealingId(null);
    }
  };

  // Group events by domain category for easier selection
  const eventCategories = useMemo(() => {
    const categories: Record<string, typeof availableEvents> = {
      Appointments: [],
      "Visits & Field": [],
      "Clients & Patients": [],
      Clinical: [],
      Prescriptions: [],
      "Billing & Invoices": [],
      Inventory: [],
      Other: [],
    };

    availableEvents.forEach((item) => {
      const e = item.event;
      if (e.startsWith("appointment.")) {
        categories.Appointments.push(item);
      } else if (e.startsWith("visit.") || e.startsWith("field_visit.")) {
        categories["Visits & Field"].push(item);
      } else if (e.startsWith("client.") || e.startsWith("patient.")) {
        categories["Clients & Patients"].push(item);
      } else if (
        e.startsWith("soap_note.") ||
        e.startsWith("problem.") ||
        e.startsWith("procedure.") ||
        e.startsWith("vaccination.") ||
        e.startsWith("lab_result.")
      ) {
        categories.Clinical.push(item);
      } else if (e.startsWith("prescription.")) {
        categories.Prescriptions.push(item);
      } else if (e.startsWith("invoice.") || e.startsWith("payment.")) {
        categories["Billing & Invoices"].push(item);
      } else if (e.startsWith("inventory.")) {
        categories.Inventory.push(item);
      } else {
        // Unknown prefixes used to be filed under Appointments, which hid
        // them among unrelated events.
        categories.Other.push(item);
      }
    });

    return Object.entries(categories).filter(([_, items]) => items.length > 0);
  }, [availableEvents]);

  const toggleSelectEvent = (event: string) => {
    setForm((prev) => {
      const exists = prev.events.includes(event);
      return {
        ...prev,
        events: exists
          ? prev.events.filter((e) => e !== event)
          : [...prev.events, event],
      };
    });
  };

  const selectAllEvents = () => {
    setForm((prev) => ({
      ...prev,
      events: availableEvents.map((e) => e.event),
    }));
  };

  const clearAllEvents = () => {
    setForm((prev) => ({
      ...prev,
      events: [],
    }));
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const url = form.url.trim();
    if (!url) {
      toast.error(isAr ? "رابط نقطة الاستقبال مطلوب" : "Endpoint URL is required");
      return;
    }
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      toast.error(
        isAr
          ? "يجب أن يبدأ الرابط بـ http:// أو https://"
          : "Webhook URL must use http:// or https://"
      );
      return;
    }
    if (form.events.length === 0) {
      toast.error(
        isAr ? "اختر حدثاً واحداً على الأقل للاشتراك" : "Please select at least one event subscription"
      );
      return;
    }

    createMutation.mutate({
      url,
      events: form.events as any,
    });
  };

  return (
    <div className="space-y-8 min-w-0">
      {/* ── Section: Subscriptions Header ── */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="font-heading text-lg font-semibold text-foreground flex items-center gap-2">
            <Webhook className="h-5 w-5 text-primary" aria-hidden="true" />
            {isAr ? "اشتراكات الـ Webhook" : "Webhook Subscriptions"}
          </h3>
          <p className="text-sm text-muted-foreground mt-0.5">
            {isAr
              ? "أرسل إشعارات فورية بأحداث العيادة إلى أنظمة الأتمتة الخارجية أو مسارات n8n أو الأنظمة الداخلية."
              : "Deliver real-time transactional event notifications to external automation, n8n workflows, or internal systems."}
          </p>
        </div>

        <Button
          type="button"
          onClick={() => setShowAddForm((prev) => !prev)}
          className="shrink-0 gap-1.5"
          size="sm"
        >
          {showAddForm ? (
            <>
              <X className="h-4 w-4" aria-hidden="true" />
              {isAr ? "إلغاء" : "Cancel"}
            </>
          ) : (
            <>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {isAr ? "إضافة نقطة استقبال" : "Add Endpoint"}
            </>
          )}
        </Button>
      </div>

      {/* ── Section: Add Webhook Form ── */}
      {showAddForm && (
        <form
          onSubmit={handleCreateSubmit}
          className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-5 animate-in fade-in duration-200"
        >
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div>
              <h4 className="font-medium text-sm text-foreground">
                {isAr ? "نقطة استقبال جديدة" : "New Webhook Endpoint"}
              </h4>
              <p className="text-xs text-muted-foreground">
                {isAr
                  ? "مع تحقق من التوقيع عبر HMAC-SHA256 وتسليم مضمون مرة واحدة على الأقل."
                  : "Configured with HMAC-SHA256 signature verification and at-least-once transactional outbox delivery."}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={selectAllEvents}
                disabled={availableEvents.length === 0}
                className="text-xs h-7 px-2"
              >
                {isAr ? "تحديد الكل" : "Select All"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={clearAllEvents}
                className="text-xs h-7 px-2"
              >
                {isAr ? "مسح" : "Clear"}
              </Button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="webhook-endpoint-url" className="text-xs font-medium text-foreground">
              {isAr ? "رابط نقطة الاستقبال" : "Endpoint Destination URL"}
            </label>
            <Input
              id="webhook-endpoint-url"
              aria-describedby="webhook-endpoint-url-hint"
              type="url"
              dir="ltr"
              placeholder="https://receiver.your-clinic.com/api/webhooks/openvpm"
              value={form.url}
              onChange={(e) => setForm({ ...form, url: e.target.value })}
              className="font-mono text-sm"
              required
            />
            <p id="webhook-endpoint-url-hint" className="text-[11px] text-muted-foreground">
              {isAr
                ? "يجب أن يكون متاحاً عبر HTTP/HTTPS. عناوين الشبكات الخاصة (RFC 1918) وعناوين بيانات السحابة محمية من هجمات SSRF."
                : "Must be reachable via HTTP/HTTPS. Private network addresses (RFC 1918) and cloud metadata targets are protected against SSRF."}
            </p>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-foreground">
                {isAr
                  ? `الأحداث المشترك بها (المحدد: ${form.events.length})`
                  : `Event Subscriptions (${form.events.length} selected)`}
              </span>
            </div>

            {eventsError ? (
              <div
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"
              >
                <p className="font-medium">
                  {isAr ? "تعذّر تحميل قائمة الأحداث" : "Could not load the event list"}
                </p>
                <p className="mt-1">{eventsError.message}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2 h-7 text-xs"
                  disabled={isEventsFetching}
                  onClick={() => void refetchEvents()}
                >
                  {isAr ? "إعادة المحاولة" : "Retry"}
                </Button>
              </div>
            ) : null}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-h-72 overflow-y-auto p-1 rounded-md border border-border/60 bg-muted/20">
              {eventCategories.map(([category, items]) => (
                <div key={category} className="space-y-1.5 p-2 rounded-md bg-background border border-border/40">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground block">
                    {isAr ? EVENT_CATEGORY_LABELS_AR[category] ?? category : category}
                  </span>
                  <div className="space-y-1">
                    {items.map((item) => {
                      const isSelected = form.events.includes(item.event);
                      return (
                        <label
                          key={item.event}
                          className="flex items-start gap-2 p-1.5 rounded hover:bg-muted/50 cursor-pointer text-xs transition-colors"
                        >
                          <Checkbox
                            checked={isSelected}
                            onChange={() => toggleSelectEvent(item.event)}
                            className="mt-0.5 shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <span className="font-mono text-[11px] font-medium text-foreground block truncate">
                              {item.event}
                            </span>
                            {item.description && (
                              <span dir="auto" className="text-[11px] text-muted-foreground block truncate">
                                {item.description}
                              </span>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setShowAddForm(false);
                setForm(INITIAL_FORM);
              }}
            >
              {isAr ? "إلغاء" : "Cancel"}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={createMutation.isPending || !form.url || form.events.length === 0}
            >
              {createMutation.isPending ? (
                <>
                  <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" />
                  {isAr ? "جارٍ التسجيل..." : "Registering..."}
                </>
              ) : isAr ? (
                "حفظ وإنشاء المفتاح"
              ) : (
                "Save & Generate Secret"
              )}
            </Button>
          </div>
        </form>
      )}

      {/* ── Subscriptions List ── */}
      <div className="space-y-3">
        {isSubscriptionsLoading ? (
          <div className="flex items-center justify-center py-12 text-sm text-muted-foreground gap-2">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {isAr ? "جارٍ تحميل نقاط الاستقبال..." : "Loading webhook endpoints..."}
          </div>
        ) : subscriptionsError ? (
          <div
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"
          >
            <p className="font-medium">
              {isAr
                ? "تعذّر تحميل نقاط استقبال الـ Webhook"
                : "Could not load webhook endpoints"}
            </p>
            <p className="mt-1">{subscriptionsError.message}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => void refetchSubscriptions()}
            >
              {isAr ? "إعادة المحاولة" : "Retry"}
            </Button>
          </div>
        ) : subscriptions.length === 0 ? (
          <EmptyState
            icon={Webhook}
            title={isAr ? "لا توجد نقاط استقبال بعد" : "No webhook endpoints configured"}
            description={
              isAr
                ? "اشترك في أحداث العيادة مثل المواعيد والمدفوعات والتحاليل وتعديلات المخزون."
                : "Subscribe to clinic lifecycle events like appointments, payments, lab tests, and inventory adjustments."
            }
            action={{
              label: isAr ? "إضافة نقطة استقبال" : "Add Endpoint",
              icon: Plus,
              onClick: () => setShowAddForm(true),
            }}
          />
        ) : (
          subscriptions.map((wh) => {
            const isRevealed = Boolean(revealedSecrets[wh.id]);
            const isRevealing = revealingId === wh.id;
            const secretValue = revealedSecrets[wh.id];
            const eventList = (wh.events as string[]) || [];

            return (
              <div
                key={wh.id}
                className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-4 transition-colors"
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-sm font-semibold text-foreground break-all" dir="ltr">
                        {wh.url}
                      </span>
                      <Badge
                        variant={wh.active ? "success" : "secondary"}
                        className="text-[11px] h-5"
                      >
                        {wh.active ? (isAr ? "مفعّل" : "Active") : isAr ? "متوقف" : "Paused"}
                      </Badge>
                      {wh.hasPreviousSecret && (
                        <Badge variant="warning" className="text-[11px] h-5">
                          {isAr ? "مفتاحان (فترة السماح)" : "Dual secret (Grace period)"}
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {isAr
                        ? `أُنشئ في ${formatWebhookTime(wh.createdAt)} (بتوقيت الرياض Asia/Riyadh)`
                        : `Created on ${formatWebhookTime(wh.createdAt)} (Asia/Riyadh)`}
                      {wh.secretRotatedAt && (
                        <>
                          {" · "}
                          {isAr ? "آخر تغيير للمفتاح " : "Last rotated "}
                          {formatWebhookTime(wh.secretRotatedAt)}
                        </>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 self-start shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => toggleMutation.mutate({ id: wh.id })}
                      disabled={toggleMutation.isPending}
                      className="text-xs h-8"
                    >
                      {wh.active ? (isAr ? "إيقاف مؤقت" : "Pause") : isAr ? "تفعيل" : "Enable"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setRotateTarget({ id: wh.id, url: wh.url })}
                      className="text-xs h-8 gap-1"
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      {isAr ? "تغيير المفتاح" : "Rotate Secret"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDeleteTarget({ id: wh.id, url: wh.url })}
                      aria-label={
                        isAr
                          ? `حذف نقطة الاستقبال ${wh.url}`
                          : `Delete endpoint ${wh.url}`
                      }
                      title={isAr ? "حذف" : "Delete endpoint"}
                      className="text-xs h-8 text-destructive hover:text-destructive hover:bg-destructive/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                {/* Subscribed Event Badges */}
                <div className="space-y-1.5">
                  <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider block">
                    {isAr
                      ? `الأحداث المشترك بها (${eventList.length})`
                      : `Subscribed Events (${eventList.length})`}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {eventList.map((ev) => (
                      <Badge
                        key={ev}
                        variant="outline"
                        className="font-mono text-[11px] bg-muted/40 font-normal"
                      >
                        {ev}
                      </Badge>
                    ))}
                  </div>
                </div>

                {/* Secret Management Bar */}
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pt-2 border-t border-border/60 text-xs">
                  <div className="flex items-center gap-2 min-w-0 max-w-full">
                    <Key className="h-3.5 w-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                    <span className="text-muted-foreground font-medium shrink-0">
                      {isAr ? "مفتاح التوقيع:" : "Signing Secret:"}
                    </span>
                    <span
                      dir="ltr"
                      className="font-mono bg-muted/60 px-2 py-0.5 rounded text-[11px] truncate max-w-[200px] sm:max-w-[320px]"
                    >
                      {isRevealed ? secretValue : "••••••••••••••••••••••••••••••••"}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleToggleRevealSecret(wh.id)}
                      disabled={isRevealing}
                      className="h-6 w-6 p-0 shrink-0 text-muted-foreground hover:text-foreground"
                      title={
                        isRevealed
                          ? isAr
                            ? "إخفاء المفتاح"
                            : "Hide secret"
                          : isAr
                            ? "إظهار المفتاح"
                            : "Reveal secret"
                      }
                      aria-label={
                        isRevealed
                          ? isAr
                            ? "إخفاء المفتاح"
                            : "Hide secret"
                          : isAr
                            ? "إظهار المفتاح"
                            : "Reveal secret"
                      }
                    >
                      {isRevealing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : isRevealed ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </Button>
                    {isRevealed && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => copyToClipboard(secretValue)}
                        className="h-6 w-6 p-0 shrink-0 text-muted-foreground hover:text-foreground"
                        title={isAr ? "نسخ المفتاح" : "Copy secret"}
                        aria-label={isAr ? "نسخ المفتاح" : "Copy secret"}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>

                  <span className="text-[11px] text-muted-foreground">
                    {isAr
                      ? "HMAC-SHA256 (يدعم توقيعات v1 و v2)"
                      : "HMAC-SHA256 (v1 & v2 signatures supported)"}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* ── Section: Deliveries Telemetry Log ── */}
      <div className="space-y-4 pt-4 border-t border-border">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="font-heading text-lg font-semibold text-foreground flex items-center gap-2">
              <Clock className="h-5 w-5 text-primary" aria-hidden="true" />
              {isAr ? "سجل عمليات الإرسال الأخيرة" : "Recent Deliveries Telemetry"}
            </h3>
            <p className="text-sm text-muted-foreground mt-0.5">
              {isAr
                ? "سجل مختصر لعمليات الإرسال الخارجية. تُحفظ خصوصية المحتوى (لا تُخزَّن بيانات المرضى)."
                : "Minimal delivery log for external subscriptions. Payload privacy is preserved (no patient details retained)."}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label={isAr ? "تصفية حسب نقطة الاستقبال" : "Filter by endpoint"}
              value={selectedWebhookFilter}
              onChange={(e) => setSelectedWebhookFilter(e.target.value)}
              className="text-xs rounded-md border border-input bg-background px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-ring"
            >
              <option value="all">{isAr ? "كل نقاط الاستقبال" : "All Endpoints"}</option>
              {subscriptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.url.length > 40 ? `${s.url.slice(0, 37)}...` : s.url}
                </option>
              ))}
            </select>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => refetchDeliveries()}
              disabled={isDeliveriesFetching}
              className="h-8 px-2 text-xs gap-1"
            >
              <RefreshCw
                aria-hidden="true"
                className={`h-3.5 w-3.5 ${
                  isDeliveriesFetching ? "animate-spin text-primary" : ""
                }`}
              />
              {isAr ? "تحديث" : "Refresh"}
            </Button>
          </div>
        </div>

        {isDeliveriesLoading ? (
          <div className="flex items-center justify-center py-12 text-sm text-muted-foreground gap-2">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {isAr ? "جارٍ تحميل سجل الإرسال..." : "Loading delivery records..."}
          </div>
        ) : deliveriesError ? (
          <div
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"
          >
            <p className="font-medium">
              {isAr ? "تعذّر تحميل سجل الإرسال" : "Could not load delivery records"}
            </p>
            <p className="mt-1">{deliveriesError.message}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => void refetchDeliveries()}
            >
              {isAr ? "إعادة المحاولة" : "Retry"}
            </Button>
          </div>
        ) : deliveries.length === 0 ? (
          <EmptyState
            icon={Clock}
            title={isAr ? "لا توجد عمليات إرسال بعد" : "No deliveries recorded yet"}
            description={
              isAr
                ? "ستظهر هنا محاولات الإرسال عند وقوع أحداث في النظام."
                : "Outbound webhook delivery attempts will appear here when triggered by system events."
            }
          />
        ) : (
          <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-start">
                <thead className="bg-muted/50 border-b border-border text-muted-foreground font-medium">
                  <tr>
                    <th className="py-2.5 px-3 text-start">{isAr ? "الحالة" : "Status"}</th>
                    <th className="py-2.5 px-3 text-start">{isAr ? "الحدث" : "Event"}</th>
                    <th className="py-2.5 px-3 text-start">HTTP</th>
                    <th className="py-2.5 px-3 text-start">{isAr ? "زمن الاستجابة" : "Response Time"}</th>
                    <th className="py-2.5 px-3 text-start">{isAr ? "المحاولة" : "Attempt"}</th>
                    <th className="py-2.5 px-3 text-start">
                      {isAr ? "وقت الإرسال (بتوقيت الرياض)" : "Delivered At (Asia/Riyadh)"}
                    </th>
                    <th className="py-2.5 px-3 text-end">{isAr ? "إجراء" : "Action"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {deliveries.map((delivery) => {
                    const isDelivered = delivery.status === "delivered";
                    const isProcessing =
                      delivery.status === "processing" || delivery.status === "pending";
                    const isFailed = !isDelivered && !isProcessing;

                    return (
                      <tr key={delivery.id} className="hover:bg-muted/30 transition-colors">
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {isDelivered ? (
                            <Badge variant="success" className="gap-1 font-normal text-[11px]">
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                              {isAr ? "تم الإرسال" : "Delivered"}
                            </Badge>
                          ) : isProcessing ? (
                            <Badge variant="warning" className="gap-1 font-normal text-[11px]">
                              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                              {delivery.status === "processing"
                                ? isAr
                                  ? "قيد الإرسال"
                                  : "In Flight"
                                : isAr
                                  ? "بانتظار الإرسال"
                                  : "Pending"}
                            </Badge>
                          ) : (
                            <Badge variant="destructive" className="gap-1 font-normal text-[11px]">
                              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                              {isAr ? "فشل" : "Failed"}
                            </Badge>
                          )}
                        </td>

                        <td className="py-2.5 px-3 font-mono font-medium text-foreground whitespace-nowrap">
                          {delivery.event}
                        </td>

                        <td className="py-2.5 px-3 font-mono text-muted-foreground whitespace-nowrap">
                          {delivery.statusCode ? (
                            <span
                              className={
                                delivery.statusCode >= 200 && delivery.statusCode < 300
                                  ? "text-emerald-600 font-semibold"
                                  : "text-destructive font-semibold"
                              }
                            >
                              {delivery.statusCode}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>

                        <td className="py-2.5 px-3 text-muted-foreground whitespace-nowrap font-mono">
                          {delivery.responseTimeMs != null
                            ? `${delivery.responseTimeMs} ${isAr ? "ملي ث" : "ms"}`
                            : "—"}
                        </td>

                        <td className="py-2.5 px-3 text-muted-foreground whitespace-nowrap">
                          {isAr ? `المحاولة ${delivery.attempt}` : `Attempt ${delivery.attempt}`}
                        </td>

                        <td className="py-2.5 px-3 text-muted-foreground whitespace-nowrap">
                          {formatWebhookTime(delivery.createdAt)}
                        </td>

                        <td className="py-2.5 px-3 text-end whitespace-nowrap">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              replayMutation.mutate({ eventId: delivery.eventId })
                            }
                            disabled={replayMutation.isPending}
                            className="h-7 px-2 text-xs gap-1"
                            title={
                              isAr
                                ? `إعادة إرسال الحدث ${delivery.eventId}`
                                : `Replay event ${delivery.eventId}`
                            }
                          >
                            {replayMutation.isPending &&
                            replayMutation.variables?.eventId === delivery.eventId ? (
                              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <RotateCcw className="h-3 w-3" aria-hidden="true" />
                            )}
                            {isAr ? "إعادة الإرسال" : "Replay"}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* ── Dialog: Newly Created Webhook Secret ── */}
      <Dialog
        open={Boolean(newlyCreatedSecret)}
        onOpenChange={(open) => !open && setNewlyCreatedSecret(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <ShieldCheck className="h-5 w-5 text-emerald-600" aria-hidden="true" />
              {isAr ? "مفتاح توقيع الـ Webhook" : "Webhook Signing Secret"}
            </DialogTitle>
            <DialogDescription>
              {isAr
                ? "انسخ مفتاح التوقيع الآن، فهو يُستخدم للتحقق من توقيع الطلبات الواردة في التطبيق المستقبل."
                : "Copy this signing secret now. It is used to verify signatures on incoming HTTP payloads in your receiver application."}
            </DialogDescription>
          </DialogHeader>

          {newlyCreatedSecret && (
            <div className="space-y-4 my-2">
              <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-2">
                <span className="text-xs text-muted-foreground font-medium block">
                  {isAr ? "نقطة الاستقبال:" : "Endpoint Destination:"}
                </span>
                <span className="font-mono text-xs text-foreground break-all block" dir="ltr">
                  {newlyCreatedSecret.url}
                </span>
              </div>

              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-foreground block">
                  {isAr ? "المفتاح المشترك (HMAC-SHA256):" : "Shared Secret (HMAC-SHA256):"}
                </span>
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    dir="ltr"
                    aria-label={isAr ? "مفتاح التوقيع" : "Signing secret"}
                    value={newlyCreatedSecret.secret}
                    className="font-mono text-xs select-all bg-background"
                  />
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => copyToClipboard(newlyCreatedSecret.secret)}
                    className="shrink-0 gap-1"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    {isAr ? "نسخ" : "Copy"}
                  </Button>
                </div>
              </div>

              <div className="rounded-md border border-emerald-200 bg-emerald-50 dark:bg-emerald-950/20 dark:border-emerald-800 p-3 text-xs text-emerald-900 dark:text-emerald-200">
                <p className="font-medium">{isAr ? "ترويسات التحقق:" : "Verification Headers:"}</p>
                <p className="mt-1 font-mono text-[11px]" dir="ltr">
                  X-Webhook-Signature-V2: v2=&lt;hmac_sha256&gt;
                </p>
                <p className="font-mono text-[11px]" dir="ltr">
                  X-Webhook-Timestamp: &lt;unix_seconds&gt; (300s window)
                </p>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              onClick={() => setNewlyCreatedSecret(null)}
              className="w-full sm:w-auto"
            >
              {isAr ? "حفظت المفتاح" : "I have saved the secret"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Dialog: Confirm Rotate Secret ── */}
      <Dialog
        open={Boolean(rotateTarget)}
        onOpenChange={(open) => !open && setRotateTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <RefreshCw className="h-5 w-5 text-amber-600" aria-hidden="true" />
              {isAr ? "تغيير مفتاح توقيع الـ Webhook" : "Rotate Webhook Signing Secret"}
            </DialogTitle>
            <DialogDescription>
              {isAr ? "هل تريد تغيير مفتاح التوقيع لـ " : "Are you sure you want to roll the signing secret for "}
              <span className="font-mono text-foreground font-semibold" dir="ltr">
                {rotateTarget?.url}
              </span>
              {isAr ? "؟" : "?"}
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-md border border-amber-200 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800 p-3 text-xs text-amber-900 dark:text-amber-200 space-y-1">
            <p className="font-medium">{isAr ? "حماية فترة السماح:" : "Grace Period Protection:"}</p>
            <p>
              {isAr
                ? "سيُحتفظ بالمفتاح الحالي كمفتاح سابق، وسيستمر التطبيق المستقبل في قبول الطلبات الموقّعة به أثناء التغيير."
                : "The existing secret will be preserved as a previous secret. Your receiver application will continue accepting webhooks signed with the previous secret during rotation."}
            </p>
          </div>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setRotateTarget(null)}
              disabled={rotateMutation.isPending}
            >
              {isAr ? "إلغاء" : "Cancel"}
            </Button>
            <Button
              type="button"
              variant="default"
              onClick={() => rotateTarget && rotateMutation.mutate({ id: rotateTarget.id })}
              disabled={rotateMutation.isPending}
            >
              {rotateMutation.isPending ? (
                <>
                  <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" />
                  {isAr ? "جارٍ تغيير المفتاح..." : "Rolling Secret..."}
                </>
              ) : isAr ? (
                "تأكيد تغيير المفتاح"
              ) : (
                "Confirm Secret Rotation"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Dialog: Rotated Secret Result ── */}
      <Dialog
        open={Boolean(rotatedSecret)}
        onOpenChange={(open) => !open && setRotatedSecret(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <CheckCircle2 className="h-5 w-5 text-emerald-600" aria-hidden="true" />
              {isAr ? "تم تفعيل المفتاح الجديد" : "New Secret Activated"}
            </DialogTitle>
            <DialogDescription>
              {isAr
                ? "تم إنشاء مفتاح توقيع جديد. حدّث إعدادات التطبيق المستقبل."
                : "A new signing secret has been generated. Update your webhook receiver configuration."}
            </DialogDescription>
          </DialogHeader>

          {rotatedSecret && (
            <div className="space-y-4 my-2">
              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-foreground block">
                  {isAr ? "المفتاح النشط الجديد:" : "New Active Secret:"}
                </span>
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    dir="ltr"
                    aria-label={isAr ? "المفتاح النشط الجديد" : "New active secret"}
                    value={rotatedSecret.secret}
                    className="font-mono text-xs select-all bg-background"
                  />
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => copyToClipboard(rotatedSecret.secret)}
                    className="shrink-0 gap-1"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    {isAr ? "نسخ" : "Copy"}
                  </Button>
                </div>
              </div>

              {rotatedSecret.previousSecret && (
                <div className="space-y-1">
                  <span className="text-[11px] font-medium text-muted-foreground block">
                    {isAr ? "المفتاح السابق (فترة السماح):" : "Previous Secret (Grace Period):"}
                  </span>
                  <div className="flex items-center gap-2">
                    <Input
                      readOnly
                      dir="ltr"
                      aria-label={isAr ? "المفتاح السابق" : "Previous secret"}
                      value={rotatedSecret.previousSecret}
                      className="font-mono text-xs select-all bg-muted/40 text-muted-foreground"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          <DialogFooter>
            <Button type="button" onClick={() => setRotatedSecret(null)}>
              {isAr ? "تم" : "Done"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Dialog: Confirm Delete Webhook ── */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <Trash2 className="h-5 w-5" aria-hidden="true" />
              {isAr ? "حذف نقطة الاستقبال" : "Remove Webhook Endpoint"}
            </DialogTitle>
            <DialogDescription>
              {isAr ? "هل تريد حذف اشتراك الـ Webhook لـ " : "Are you sure you want to remove the webhook subscription for "}
              <span className="font-mono text-foreground font-semibold" dir="ltr">
                {deleteTarget?.url}
              </span>
              {isAr
                ? "؟ سيتوقف إرسال جميع الأحداث المستقبلية إلى هذا الرابط."
                : "? This action stops all future event deliveries to this URL."}
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setDeleteTarget(null)}
              disabled={deleteMutation.isPending}
            >
              {isAr ? "إلغاء" : "Cancel"}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => deleteTarget && deleteMutation.mutate({ id: deleteTarget.id })}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? (
                <>
                  <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" />
                  {isAr ? "جارٍ الحذف..." : "Removing..."}
                </>
              ) : isAr ? (
                "حذف نقطة الاستقبال"
              ) : (
                "Delete Endpoint"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
