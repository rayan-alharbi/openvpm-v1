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
  const {
    data: subscriptions = [],
    isLoading: isSubscriptionsLoading,
    error: subscriptionsError,
    refetch: refetchSubscriptions,
  } = trpc.webhooks.list.useQuery();

  const { data: availableEvents = [] } = trpc.webhooks.events.useQuery();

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
      toast.success("Webhook endpoint registered successfully");
    },
    onError: (err) => {
      toast.error(err.message || "Failed to create webhook endpoint");
    },
  });

  const toggleMutation = trpc.webhooks.toggle.useMutation({
    onSuccess: (updated) => {
      utils.webhooks.list.invalidate();
      toast.success(
        updated.active
          ? "Webhook endpoint activated"
          : "Webhook endpoint paused"
      );
    },
    onError: (err) => {
      toast.error(err.message || "Failed to update webhook status");
    },
  });

  const deleteMutation = trpc.webhooks.delete.useMutation({
    onSuccess: () => {
      utils.webhooks.list.invalidate();
      setDeleteTarget(null);
      toast.success("Webhook endpoint removed");
    },
    onError: (err) => {
      toast.error(err.message || "Failed to remove webhook");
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
      toast.success("Signing secret rolled successfully (grace period active)");
    },
    onError: (err) => {
      toast.error(err.message || "Failed to rotate signing secret");
    },
  });

  const replayMutation = trpc.webhooks.replayDelivery.useMutation({
    onSuccess: (res) => {
      utils.webhooks.deliveries.invalidate();
      toast.success(`Delivery replay scheduled (Event ${res.eventId.slice(0, 8)}…)`);
    },
    onError: (err) => {
      toast.error(err.message || "Failed to trigger delivery replay");
    },
  });

  // Copy helper
  const copyToClipboard = async (text: string, label = "Secret") => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied to clipboard`);
    } catch {
      toast.error("Failed to copy to clipboard");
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
      toast.error(err.message || "Could not reveal secret");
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
        categories.Appointments.push(item);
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
      toast.error("Endpoint URL is required");
      return;
    }
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      toast.error("Webhook URL must use http:// or https://");
      return;
    }
    if (form.events.length === 0) {
      toast.error("Please select at least one event subscription");
      return;
    }

    createMutation.mutate({
      url,
      events: form.events as any,
    });
  };

  return (
    <div className="space-y-8 min-w-0" dir="auto">
      {/* ── Section: Subscriptions Header ── */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="font-heading text-lg font-semibold text-foreground flex items-center gap-2">
            <Webhook className="h-5 w-5 text-primary" />
            Webhook Subscriptions
          </h3>
          <p className="text-sm text-muted-foreground mt-0.5">
            Deliver real-time transactional event notifications to external automation, n8n workflows, or internal systems.
          </p>
        </div>

        <Button
          onClick={() => setShowAddForm((prev) => !prev)}
          className="shrink-0 gap-1.5"
          size="sm"
        >
          {showAddForm ? (
            <>
              <X className="h-4 w-4" />
              Cancel
            </>
          ) : (
            <>
              <Plus className="h-4 w-4" />
              Add Endpoint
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
              <h4 className="font-medium text-sm text-foreground">New Webhook Endpoint</h4>
              <p className="text-xs text-muted-foreground">
                Configured with HMAC-SHA256 signature verification and at-least-once transactional outbox delivery.
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={selectAllEvents}
                className="text-xs h-7 px-2"
              >
                Select All
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={clearAllEvents}
                className="text-xs h-7 px-2"
              >
                Clear
              </Button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              Endpoint Destination URL
            </label>
            <Input
              type="url"
              dir="ltr"
              placeholder="https://receiver.your-clinic.com/api/webhooks/openvpm"
              value={form.url}
              onChange={(e) => setForm({ ...form, url: e.target.value })}
              className="font-mono text-sm"
              required
            />
            <p className="text-[11px] text-muted-foreground">
              Must be reachable via HTTP/HTTPS. Private network addresses (RFC 1918) and cloud metadata targets are protected against SSRF.
            </p>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-foreground">
                Event Subscriptions ({form.events.length} selected)
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-h-72 overflow-y-auto p-1 rounded-md border border-border/60 bg-muted/20">
              {eventCategories.map(([category, items]) => (
                <div key={category} className="space-y-1.5 p-2 rounded-md bg-background border border-border/40">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground block">
                    {category}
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
                              <span className="text-[11px] text-muted-foreground block truncate">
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
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={createMutation.isPending || !form.url || form.events.length === 0}
            >
              {createMutation.isPending ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Registering...
                </>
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
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading webhook endpoints...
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
            title="No webhook endpoints configured"
            description="Subscribe to clinic lifecycle events like appointments, payments, lab tests, and inventory adjustments."
            action={{
              label: "Add Endpoint",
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
                        {wh.active ? "Active" : "Paused"}
                      </Badge>
                      {wh.hasPreviousSecret && (
                        <Badge variant="warning" className="text-[11px] h-5">
                          Dual secret (Grace period)
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Created on {formatRiyadhDateTime(wh.createdAt)} (Asia/Riyadh)
                      {wh.secretRotatedAt && (
                        <> · Last rotated {formatRiyadhDateTime(wh.secretRotatedAt)}</>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 self-start shrink-0">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => toggleMutation.mutate({ id: wh.id })}
                      disabled={toggleMutation.isPending}
                      className="text-xs h-8"
                    >
                      {wh.active ? "Pause" : "Enable"}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setRotateTarget({ id: wh.id, url: wh.url })}
                      className="text-xs h-8 gap-1"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Rotate Secret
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
                    Subscribed Events ({eventList.length})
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
                    <Key className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="text-muted-foreground font-medium shrink-0">
                      Signing Secret:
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
                      title={isRevealed ? "Hide secret" : "Reveal secret"}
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
                        onClick={() => copyToClipboard(secretValue, "Signing secret")}
                        className="h-6 w-6 p-0 shrink-0 text-muted-foreground hover:text-foreground"
                        title="Copy secret"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>

                  <span className="text-[11px] text-muted-foreground">
                    HMAC-SHA256 (v1 & v2 signatures supported)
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
              <Clock className="h-5 w-5 text-primary" />
              Recent Deliveries Telemetry
            </h3>
            <p className="text-sm text-muted-foreground mt-0.5">
              Minimal delivery log for external subscriptions. Payload privacy is preserved (no patient details retained).
            </p>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={selectedWebhookFilter}
              onChange={(e) => setSelectedWebhookFilter(e.target.value)}
              className="text-xs rounded-md border border-input bg-background px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-ring"
            >
              <option value="all">All Endpoints</option>
              {subscriptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.url.length > 40 ? `${s.url.slice(0, 37)}...` : s.url}
                </option>
              ))}
            </select>

            <Button
              variant="outline"
              size="sm"
              onClick={() => refetchDeliveries()}
              disabled={isDeliveriesFetching}
              className="h-8 px-2 text-xs gap-1"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  isDeliveriesFetching ? "animate-spin text-primary" : ""
                }`}
              />
              Refresh
            </Button>
          </div>
        </div>

        {isDeliveriesLoading ? (
          <div className="flex items-center justify-center py-12 text-sm text-muted-foreground gap-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading delivery records...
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
            title="No deliveries recorded yet"
            description="Outbound webhook delivery attempts will appear here when triggered by system events."
          />
        ) : (
          <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-start">
                <thead className="bg-muted/50 border-b border-border text-muted-foreground font-medium">
                  <tr>
                    <th className="py-2.5 px-3 text-start">Status</th>
                    <th className="py-2.5 px-3 text-start">Event</th>
                    <th className="py-2.5 px-3 text-start">HTTP</th>
                    <th className="py-2.5 px-3 text-start">Response Time</th>
                    <th className="py-2.5 px-3 text-start">Attempt</th>
                    <th className="py-2.5 px-3 text-start">Delivered At (Asia/Riyadh)</th>
                    <th className="py-2.5 px-3 text-end">Action</th>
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
                              <CheckCircle2 className="h-3 w-3" />
                              Delivered
                            </Badge>
                          ) : isProcessing ? (
                            <Badge variant="warning" className="gap-1 font-normal text-[11px]">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              {delivery.status === "processing" ? "In Flight" : "Pending"}
                            </Badge>
                          ) : (
                            <Badge variant="destructive" className="gap-1 font-normal text-[11px]">
                              <AlertTriangle className="h-3 w-3" />
                              Failed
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
                            ? `${delivery.responseTimeMs} ms`
                            : "—"}
                        </td>

                        <td className="py-2.5 px-3 text-muted-foreground whitespace-nowrap">
                          Attempt {delivery.attempt}
                        </td>

                        <td className="py-2.5 px-3 text-muted-foreground whitespace-nowrap">
                          {formatRiyadhDateTime(delivery.createdAt)}
                        </td>

                        <td className="py-2.5 px-3 text-end whitespace-nowrap">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              replayMutation.mutate({ eventId: delivery.eventId })
                            }
                            disabled={replayMutation.isPending}
                            className="h-7 px-2 text-xs gap-1"
                            title={`Replay event ${delivery.eventId}`}
                          >
                            <RotateCcw className="h-3 w-3" />
                            Replay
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
              <ShieldCheck className="h-5 w-5 text-emerald-600" />
              Webhook Signing Secret
            </DialogTitle>
            <DialogDescription>
              Copy this signing secret now. It is used to verify signatures on incoming HTTP payloads in your receiver application.
            </DialogDescription>
          </DialogHeader>

          {newlyCreatedSecret && (
            <div className="space-y-4 my-2">
              <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-2">
                <span className="text-xs text-muted-foreground font-medium block">
                  Endpoint Destination:
                </span>
                <span className="font-mono text-xs text-foreground break-all block" dir="ltr">
                  {newlyCreatedSecret.url}
                </span>
              </div>

              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-foreground block">
                  Shared Secret (HMAC-SHA256):
                </span>
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    dir="ltr"
                    value={newlyCreatedSecret.secret}
                    className="font-mono text-xs select-all bg-background"
                  />
                  <Button
                    size="sm"
                    onClick={() =>
                      copyToClipboard(newlyCreatedSecret.secret, "Signing secret")
                    }
                    className="shrink-0 gap-1"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Copy
                  </Button>
                </div>
              </div>

              <div className="rounded-md border border-emerald-200 bg-emerald-50 dark:bg-emerald-950/20 dark:border-emerald-800 p-3 text-xs text-emerald-900 dark:text-emerald-200">
                <p className="font-medium">Verification Headers:</p>
                <p className="mt-1 font-mono text-[11px]">
                  X-Webhook-Signature-V2: v2=&lt;hmac_sha256&gt;
                </p>
                <p className="font-mono text-[11px]">
                  X-Webhook-Timestamp: &lt;unix_seconds&gt; (300s window)
                </p>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button onClick={() => setNewlyCreatedSecret(null)} className="w-full sm:w-auto">
              I have saved the secret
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
              <RefreshCw className="h-5 w-5 text-amber-600" />
              Rotate Webhook Signing Secret
            </DialogTitle>
            <DialogDescription>
              Are you sure you want to roll the signing secret for{" "}
              <span className="font-mono text-foreground font-semibold" dir="ltr">
                {rotateTarget?.url}
              </span>
              ?
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-md border border-amber-200 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800 p-3 text-xs text-amber-900 dark:text-amber-200 space-y-1">
            <p className="font-medium">Grace Period Protection:</p>
            <p>
              The existing secret will be preserved as a previous secret. Your receiver application will continue accepting webhooks signed with the previous secret during rotation.
            </p>
          </div>

          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setRotateTarget(null)}
              disabled={rotateMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="default"
              onClick={() => rotateTarget && rotateMutation.mutate({ id: rotateTarget.id })}
              disabled={rotateMutation.isPending}
            >
              {rotateMutation.isPending ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Rolling Secret...
                </>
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
              <CheckCircle2 className="h-5 w-5 text-emerald-600" />
              New Secret Activated
            </DialogTitle>
            <DialogDescription>
              A new signing secret has been generated. Update your webhook receiver configuration.
            </DialogDescription>
          </DialogHeader>

          {rotatedSecret && (
            <div className="space-y-4 my-2">
              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-foreground block">
                  New Active Secret:
                </span>
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    dir="ltr"
                    value={rotatedSecret.secret}
                    className="font-mono text-xs select-all bg-background"
                  />
                  <Button
                    size="sm"
                    onClick={() =>
                      copyToClipboard(rotatedSecret.secret, "New active secret")
                    }
                    className="shrink-0 gap-1"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Copy
                  </Button>
                </div>
              </div>

              {rotatedSecret.previousSecret && (
                <div className="space-y-1">
                  <span className="text-[11px] font-medium text-muted-foreground block">
                    Previous Secret (Grace Period):
                  </span>
                  <div className="flex items-center gap-2">
                    <Input
                      readOnly
                      dir="ltr"
                      value={rotatedSecret.previousSecret}
                      className="font-mono text-xs select-all bg-muted/40 text-muted-foreground"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          <DialogFooter>
            <Button onClick={() => setRotatedSecret(null)}>Done</Button>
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
              <Trash2 className="h-5 w-5" />
              Remove Webhook Endpoint
            </DialogTitle>
            <DialogDescription>
              Are you sure you want to remove the webhook subscription for{" "}
              <span className="font-mono text-foreground font-semibold" dir="ltr">
                {deleteTarget?.url}
              </span>
              ? This action stops all future event deliveries to this URL.
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setDeleteTarget(null)}
              disabled={deleteMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleteTarget && deleteMutation.mutate({ id: deleteTarget.id })}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Removing...
                </>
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
