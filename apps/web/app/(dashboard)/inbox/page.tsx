"use client";

import { useEffect, useState, useMemo, useRef } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  Mail,
  MessageSquare,
  Phone,
  Globe,
  Send,
  ArrowLeft,
  ArrowRight,
  Clock,
  Circle,
  Plus,
  Search,
  Inbox as InboxIcon,
  X,
  UserCheck,
  UserMinus,
  UserPlus,
  AlertCircle,
  Loader2,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { formatDateInputForTimeZone } from "@/lib/date-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/common/empty-state";
import { cn } from "@/lib/utils";
import {
  CLIENT_SEARCH_MAX_LENGTH,
  isClientSearchInputValid,
} from "@/lib/clients/policy";
import {
  COMMUNICATION_SUBJECT_MAX_LENGTH,
  communicationContentMaxLength,
  isCommunicationContentValid,
  isCommunicationSubjectValid,
} from "@/lib/communications/policy";
import { communicationStatusLabel } from "@/lib/communications/status";
import { toast } from "sonner";
import { formatDate, useTranslation } from "@/lib/i18n";

type FilterTab = "all" | "unread" | "sent";
type Channel = "phone" | "sms" | "email" | "portal";

type InboxListItem = {
  id: string;
  clientId: string | null;
  channel: string;
  direction: string;
  subject: string | null;
  content: string | null;
  status: string;
  assignedTo: string | null;
  assignedToName: string | null;
  readAt?: Date | string | null;
  providerMessageId: string | null;
  createdAt: Date | string | null;
  clientFirstName: string | null;
  clientLastName: string | null;
  unreadCount?: number;
};

type ClientSearchResult = {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
};

type ConversationGroup =
  | {
      kind: "client";
      id: string;
      clientId: string;
      clientName: string;
      latest: InboxListItem;
      unreadCount: number;
    }
  | {
      kind: "unmatched";
      id: string;
      communicationId: string;
      clientName: string;
      latest: InboxListItem;
      unreadCount: number;
    };

const channelIcons: Record<Channel, React.ElementType> = {
  phone: Phone,
  sms: MessageSquare,
  email: Mail,
  portal: Globe,
};

const channelLabels: Record<Channel, string> = {
  phone: "Phone",
  sms: "SMS",
  email: "Email",
  portal: "Portal",
};

const channelLabelsAr: Record<Channel, string> = {
  phone: "هاتف",
  sms: "رسالة نصية",
  email: "بريد إلكتروني",
  portal: "البوابة",
};

function channelLabel(channel: string, locale: string): string | undefined {
  return (locale === "ar" ? channelLabelsAr : channelLabels)[
    channel as Channel
  ];
}

// Arabic for the labels returned by communicationStatusLabel().
const statusLabelsAr: Record<string, string> = {
  Pending: "قيد الإرسال",
  Sent: "مُرسلة",
  Delivered: "تم التسليم",
  Read: "مقروءة",
  Failed: "فشل الإرسال",
  "Delivery unknown": "التسليم غير مؤكد",
  "Read by clinic": "قرأتها العيادة",
  Unread: "غير مقروءة",
};

function dateInputDayNumber(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return Math.floor(date.getTime() / (1000 * 60 * 60 * 24));
}

function formatInboxDate(
  date: Date,
  timeZone: string | null | undefined,
  locale: string,
): string {
  const options: Intl.DateTimeFormatOptions = {
    dateStyle: "short",
    timeZone: timeZone ?? undefined,
  };

  try {
    return formatDate(date, locale, options);
  } catch {
    return formatDate(date, locale, {
      ...options,
      timeZone: undefined,
    });
  }
}

function relativeTime(
  date: Date | string | null,
  timeZone?: string | null,
  locale = "en",
): string {
  if (!date) return "";
  const isAr = locale === "ar";
  const now = new Date();
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return "";
  const diffMs = now.getTime() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return isAr ? "الآن" : "Just now";
  if (diffMin < 60) return isAr ? `قبل ${diffMin} د` : `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return isAr ? `قبل ${diffHr} س` : `${diffHr}h ago`;
  const todayDay = dateInputDayNumber(
    formatDateInputForTimeZone(now, timeZone),
  );
  const messageDay = dateInputDayNumber(
    formatDateInputForTimeZone(d, timeZone),
  );
  const diffDay =
    todayDay !== null && messageDay !== null
      ? todayDay - messageDay
      : Math.floor(diffHr / 24);
  if (diffDay === 1) return isAr ? "أمس" : "Yesterday";
  if (diffDay < 7)
    return isAr
      ? diffDay === 2
        ? "قبل يومين"
        : `قبل ${diffDay} أيام`
      : `${diffDay}d ago`;
  return formatInboxDate(d, timeZone, locale);
}

function isUnreadInboxMessage(item: {
  direction: string;
  status: string;
  readAt?: Date | string | null;
}) {
  return item.direction === "inbound" && !item.readAt && item.status !== "read";
}

function canMutateInboxRole(role?: string | null): boolean {
  return (
    role === "admin" ||
    role === "veterinarian" ||
    role === "technician" ||
    role === "front_desk"
  );
}

export default function InboxPage() {
  const { data: session } = useSession();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [filter, setFilter] = useState<FilterTab>("all");
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [selectedClientName, setSelectedClientName] = useState<string>("");
  const [selectedUnmatched, setSelectedUnmatched] =
    useState<InboxListItem | null>(null);
  const [linkClientSearch, setLinkClientSearch] = useState("");

  // Compose form state
  const [composeChannel, setComposeChannel] = useState<Channel>("portal");
  const [composeSubject, setComposeSubject] = useState("");
  const [composeContent, setComposeContent] = useState("");

  // New message client picker
  const [newMessageMode, setNewMessageMode] = useState(false);
  const [newClientSearch, setNewClientSearch] = useState("");
  const [smsBannerDismissed, setSmsBannerDismissed] = useState(false);
  const trimmedNewClientSearch = newClientSearch.trim();
  const trimmedLinkClientSearch = linkClientSearch.trim();
  const canSearchNewClients = isClientSearchInputValid(newClientSearch);
  const canSearchLinkClients = isClientSearchInputValid(linkClientSearch);

  const {
    data: inboxSettings,
    isLoading: inboxSettingsLoading,
    error: inboxSettingsError,
  } = trpc.communications.settings.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  });

  const {
    data: commsData,
    isLoading,
    error: inboxError,
    refetch: refetchConversations,
  } = trpc.communications.listConversations.useQuery(
    { inboxFilter: filter, limit: 50, offset: 0 },
    { refetchInterval: 30000 },
  );

  const {
    data: timeline,
    isLoading: timelineLoading,
    error: timelineError,
    refetch: refetchTimeline,
  } = trpc.communications.getByClient.useQuery(
    { clientId: selectedClientId! },
    { enabled: !!selectedClientId },
  );

  const {
    data: searchResults,
    isLoading: searchLoading,
    error: searchError,
  } = trpc.clients.search.useQuery(
    { query: trimmedNewClientSearch },
    { enabled: canSearchNewClients },
  );

  const {
    data: linkClientResults,
    isLoading: linkClientLoading,
    error: linkClientError,
  } = trpc.clients.search.useQuery(
    { query: trimmedLinkClientSearch },
    { enabled: Boolean(selectedUnmatched && canSearchLinkClients) },
  );

  const {
    data: messagingStatus,
    isLoading: messagingStatusLoading,
    error: messagingStatusError,
    refetch: refetchMessagingStatus,
  } = trpc.messaging.getInboxStatus.useQuery(undefined, {
    refetchInterval: 60000,
    retry: false,
  });

  const utils = trpc.useUtils();
  const smsSummary = messagingStatus?.summary;
  const smsStatusUnavailable =
    !messagingStatusLoading &&
    (Boolean(messagingStatusError) || !messagingStatus);
  const smsComposeBlocked =
    composeChannel === "sms" && smsSummary?.smsComposeEnabled !== true;
  const showSmsBanner = Boolean(smsSummary?.showBanner && !smsBannerDismissed);
  const showSmsStatusError = Boolean(
    smsStatusUnavailable && !smsBannerDismissed,
  );
  const currentUserId = session?.user?.id;
  const canMutateInbox = canMutateInboxRole(session?.user?.role);
  const inboxListError = inboxSettingsError ?? inboxError;
  const inboxListLoading = inboxSettingsLoading || isLoading;
  const inboxSettingsMissing =
    !inboxSettingsLoading && !inboxSettingsError && !inboxSettings;
  const inboxMessagesMissing = !isLoading && !inboxError && !commsData?.items;
  const inboxListMissing = inboxSettingsMissing || inboxMessagesMissing;
  const timelineDisplayError = inboxSettingsError ?? timelineError;
  const timelineDisplayLoading = inboxSettingsLoading || timelineLoading;
  const timelineMissing =
    Boolean(selectedClientId) &&
    !timelineLoading &&
    !timelineError &&
    !timeline;
  const timelineDisplayMissing = inboxSettingsMissing || timelineMissing;
  const searchMissing =
    canSearchNewClients && !searchLoading && !searchError && !searchResults;
  const linkClientMissing =
    Boolean(selectedUnmatched && canSearchLinkClients) &&
    !linkClientLoading &&
    !linkClientError &&
    !linkClientResults;
  const verifiedInboxSettings =
    inboxSettingsError || inboxSettingsMissing || !inboxSettings
      ? null
      : inboxSettings;
  const inboxTimeZone = verifiedInboxSettings
    ? verifiedInboxSettings.timezone
    : null;

  useEffect(() => {
    if (inboxSettingsError || inboxSettingsMissing) {
      setSelectedUnmatched(null);
    }
  }, [inboxSettingsError, inboxSettingsMissing]);

  const threadEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!selectedClientId || !timeline?.length) return;
    // The thread renders oldest-first; keep the newest message in view when a
    // conversation opens or a new message arrives.
    threadEndRef.current?.scrollIntoView({ block: "end" });
  }, [selectedClientId, timeline]);

  const externalComposeRequest = useRef<{
    fingerprint: string;
    requestId: string;
  } | null>(null);
  const createMutation = trpc.communications.create.useMutation({
    onSuccess: () => {
      externalComposeRequest.current = null;
      toast.success(isAr ? "تم إرسال الرسالة" : "Message sent");
      utils.communications.listConversations.invalidate();
      if (selectedClientId) {
        utils.communications.getByClient.invalidate({
          clientId: selectedClientId,
        });
      }
      setComposeContent("");
      setComposeSubject("");
    },
    onError: (err) => {
      if (err.data?.code === "BAD_REQUEST") {
        externalComposeRequest.current = null;
      }
      toast.error(err.message);
      utils.communications.listConversations.invalidate();
      if (selectedClientId) {
        utils.communications.getByClient.invalidate({
          clientId: selectedClientId,
        });
      }
    },
  });

  const composeDeliveryChannel =
    composeChannel === "sms"
      ? "sms"
      : composeChannel === "portal"
        ? "portal"
        : "email";
  const composeContentMaxLength = communicationContentMaxLength(
    composeDeliveryChannel,
  );
  const composeContentInvalid =
    composeContent.length > 0 &&
    !isCommunicationContentValid(composeContent, composeDeliveryChannel);
  const composeSubjectInvalid =
    composeChannel === "email" && !isCommunicationSubjectValid(composeSubject);
  const canSendCompose =
    canMutateInbox &&
    Boolean(selectedClientId) &&
    isCommunicationContentValid(composeContent, composeDeliveryChannel) &&
    !composeSubjectInvalid &&
    !createMutation.isPending &&
    !smsComposeBlocked;

  const markReadMutation = trpc.communications.markClientRead.useMutation({
    onSuccess: (_data, variables) => {
      utils.communications.listConversations.invalidate();
      utils.communications.getByClient.invalidate({
        clientId: variables.clientId,
      });
    },
    onError: (err) => {
      toast.error(
        isAr
          ? `تعذّر تعليم المحادثة كمقروءة: ${err.message}`
          : `Could not mark the conversation as read: ${err.message}`,
      );
    },
  });

  const assignMutation = trpc.communications.assignClient.useMutation({
    onSuccess: (_data, variables) => {
      utils.communications.listConversations.invalidate();
      utils.communications.getByClient.invalidate({
        clientId: variables.clientId,
      });
    },
    onError: (err, variables) => {
      toast.error(err.message);
      utils.communications.listConversations.invalidate();
      utils.communications.getByClient.invalidate({
        clientId: variables.clientId,
      });
    },
  });

  const updateStatusMutation = trpc.communications.updateStatus.useMutation({
    onSuccess: () => {
      utils.communications.listConversations.invalidate();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const linkCommunicationMutation =
    trpc.communications.linkCommunicationToClient.useMutation({
      onSuccess: (_data, variables) => {
        utils.communications.listConversations.invalidate();
        utils.communications.getByClient.invalidate({
          clientId: variables.clientId,
        });
      },
      onError: (err) => {
        toast.error(err.message);
      },
    });

  const conversationGroups = useMemo((): ConversationGroup[] => {
    if (!commsData?.items) return [];
    return (commsData.items as InboxListItem[]).map((item) => {
      const unreadCount = Number(
        item.unreadCount ?? (isUnreadInboxMessage(item) ? 1 : 0),
      );
      if (!item.clientId) {
        return {
          kind: "unmatched",
          id: `unmatched:${item.id}`,
          communicationId: item.id,
          clientName: isAr
            ? `${channelLabel(item.channel, locale) ?? "رسالة"} غير مرتبطة`
            : `Unmatched ${channelLabels[item.channel as Channel] ?? "Message"}`,
          latest: item,
          unreadCount,
        };
      }

      return {
        kind: "client",
        id: `client:${item.clientId}`,
        clientId: item.clientId,
        clientName:
          [item.clientFirstName, item.clientLastName]
            .map((part) => part?.trim())
            .filter(Boolean)
            .join(" ") || (isAr ? "عميل غير معروف" : "Unknown Client"),
        latest: item,
        unreadCount,
      };
    });
  }, [commsData, isAr, locale]);

  const selectedGroup = useMemo(
    () =>
      conversationGroups.find(
        (group) =>
          group.kind === "client" && group.clientId === selectedClientId,
      ),
    [conversationGroups, selectedClientId],
  );
  const assignmentSource = selectedGroup?.latest ?? timeline?.[0];
  const assignedTo = assignmentSource?.assignedTo ?? null;
  const assignedToName = assignmentSource?.assignedToName ?? null;
  const assignedToMe = Boolean(assignedTo && assignedTo === currentUserId);
  const assignmentLabel = assignedTo
    ? assignedToMe
      ? isAr
        ? "مُسندة إليك"
        : "Assigned to you"
      : isAr
        ? `مُسندة إلى ${assignedToName ?? "أحد الموظفين"}`
        : `Assigned to ${assignedToName ?? "staff"}`
    : isAr
      ? "غير مُسندة"
      : "Unassigned";
  const SelectedUnmatchedIcon = selectedUnmatched
    ? (channelIcons[selectedUnmatched.channel as Channel] ?? MessageSquare)
    : MessageSquare;
  const selectedUnmatchedChannel = selectedUnmatched
    ? (channelLabel(selectedUnmatched.channel, locale) ??
      (isAr ? "رسالة" : "Message"))
    : isAr
      ? "رسالة"
      : "Message";

  function handleSelectClient(
    clientId: string,
    clientName: string,
    unreadCount = 0,
  ) {
    setSelectedClientId(clientId);
    setSelectedClientName(clientName);
    setSelectedUnmatched(null);
    setLinkClientSearch("");
    setNewMessageMode(false);
    if (unreadCount > 0 && canMutateInbox) {
      markReadMutation.mutate({ clientId });
    }
  }

  function handleSelectUnmatched(item: InboxListItem) {
    setSelectedClientId(null);
    setSelectedClientName("");
    setSelectedUnmatched(item);
    setLinkClientSearch("");
    setNewMessageMode(false);

    if (isUnreadInboxMessage(item) && canMutateInbox) {
      updateStatusMutation.mutate({ id: item.id, status: "read" });
    }
  }

  function handleSend() {
    if (!selectedClientId) return;
    if (smsComposeBlocked) {
      toast.error(
        smsStatusUnavailable
          ? isAr
            ? "تعذّر التحقق من إعداد الرسائل النصية"
            : "Unable to check texting setup"
          : (smsSummary?.title ??
              (isAr ? "جارٍ التحقق من إعداد الرسائل النصية" : "Checking texting setup")),
      );
      return;
    }
    if (!canSendCompose) return;
    const trimmedContent = composeContent.trim();
    const trimmedSubject = composeSubject.trim();
    let requestId: string | undefined;
    if (composeChannel === "sms" || composeChannel === "email") {
      const fingerprint = `${composeChannel}\u0000${selectedClientId}\u0000${trimmedSubject}\u0000${trimmedContent}`;
      if (externalComposeRequest.current?.fingerprint !== fingerprint) {
        externalComposeRequest.current = {
          fingerprint,
          requestId: crypto.randomUUID(),
        };
      }
      requestId = externalComposeRequest.current.requestId;
    }
    createMutation.mutate({
      clientId: selectedClientId,
      channel: composeChannel,
      direction: "outbound",
      subject:
        composeChannel === "email" ? trimmedSubject || undefined : undefined,
      content: trimmedContent,
      ...(requestId ? { requestId } : {}),
    });
  }

  function handleSelectSearchedClient(client: ClientSearchResult) {
    // The client may already have an unread conversation in the rail; opening
    // it from search should clear the unread badge the same way a rail click does.
    const existing = conversationGroups.find(
      (group) => group.kind === "client" && group.clientId === client.id,
    );
    handleSelectClient(
      client.id,
      `${client.firstName} ${client.lastName}`,
      existing?.unreadCount ?? 0,
    );
  }

  function handleNewMessage() {
    if (!canMutateInbox) return;
    externalComposeRequest.current = null;
    setNewMessageMode(true);
    setSelectedClientId(null);
    setSelectedClientName("");
    setSelectedUnmatched(null);
    setLinkClientSearch("");
    setNewClientSearch("");
  }

  function handleAssignmentToggle() {
    if (!canMutateInbox || !selectedClientId) return;
    assignMutation.mutate({
      clientId: selectedClientId,
      action: assignedToMe ? "unassign" : "assign_to_me",
      expectedAssignedTo: assignedTo,
    });
  }

  function handleLinkUnmatchedClient(client: ClientSearchResult) {
    if (!canMutateInbox || !selectedUnmatched) return;
    const clientName = `${client.firstName} ${client.lastName}`;

    linkCommunicationMutation.mutate(
      {
        communicationId: selectedUnmatched.id,
        clientId: client.id,
      },
      {
        onSuccess: () => {
          toast.success(isAr ? "تم ربط الرسالة بالعميل" : "Message linked to client");
          setSelectedUnmatched(null);
          setSelectedClientId(client.id);
          setSelectedClientName(clientName);
          setLinkClientSearch("");
        },
      },
    );
  }

  const filterTabs: { key: FilterTab; label: string }[] = [
    { key: "all", label: isAr ? "الكل" : "All" },
    { key: "unread", label: isAr ? "غير المقروءة" : "Unread" },
    { key: "sent", label: isAr ? "المُرسلة" : "Sent" },
  ];

  return (
    <div className="flex flex-col h-[calc(100vh-8rem)]">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h2 className="font-heading text-xl font-semibold">
            {isAr ? "صندوق الوارد" : "Inbox"}
          </h2>
          <p className="text-sm text-muted-foreground">
            {isAr ? "التواصل مع العملاء" : "Client communications"}
          </p>
        </div>
        {canMutateInbox ? (
          <Button onClick={handleNewMessage} className="gap-2">
            <Plus className="h-4 w-4" />
            {isAr ? "رسالة جديدة" : "New Message"}
          </Button>
        ) : null}
      </div>

      {showSmsStatusError ? (
        <div className="mb-4 rounded-xl border border-destructive/30 bg-destructive/5 p-4 shadow-sm">
          <div className="flex gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <AlertCircle className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-heading text-base font-semibold text-destructive">
                  {isAr
                    ? "تعذّر التحقق من إعداد الرسائل النصية"
                    : "Unable to check texting setup"}
                </h3>
                <Badge variant="destructive">
                  {isAr ? "حالة الرسائل النصية غير متاحة" : "SMS status unavailable"}
                </Badge>
              </div>
              <p className="mt-1 text-sm text-destructive/80">
                {isAr
                  ? "أعد المحاولة قبل أن يرسل الموظفون رسائل نصية من صندوق الوارد المشترك."
                  : "Retry before staff send SMS conversations from the shared inbox."}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void refetchMessagingStatus()}
                >
                  {isAr ? "إعادة المحاولة" : "Retry"}
                </Button>
              </div>
            </div>
            <button
              type="button"
              aria-label={
                isAr
                  ? "إخفاء تنبيه حالة الرسائل النصية"
                  : "Dismiss SMS status warning"
              }
              onClick={() => setSmsBannerDismissed(true)}
              className="h-8 w-8 shrink-0 rounded-md text-destructive/70 transition-colors hover:bg-destructive/10 hover:text-destructive"
            >
              <X className="mx-auto h-4 w-4" />
            </button>
          </div>
        </div>
      ) : showSmsBanner && smsSummary ? (
        <div className="mb-4 rounded-xl border border-border bg-card p-4 shadow-sm">
          <div className="flex gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
              <MessageSquare className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-heading text-base font-semibold">
                  {smsSummary.title}
                </h3>
                <Badge variant={smsSummary.badge.variant}>
                  {smsSummary.badge.label}
                </Badge>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {smsSummary.description}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {messagingStatus?.canManage && smsSummary.actionLabel ? (
                  <Button size="sm" asChild>
                    <Link href="/settings?tab=messaging&setup=texting">
                      {smsSummary.actionLabel}
                    </Link>
                  </Button>
                ) : (
                  <p className="text-xs font-medium text-muted-foreground">
                    {isAr
                      ? "اطلب من مدير النظام إدارة الرسائل النصية."
                      : "Ask an administrator to manage texting."}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              aria-label={isAr ? "إخفاء تنبيه إعداد الرسائل النصية" : "Dismiss SMS setup prompt"}
              onClick={() => setSmsBannerDismissed(true)}
              className="h-8 w-8 shrink-0 rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="mx-auto h-4 w-4" />
            </button>
          </div>
        </div>
      ) : null}

      {/* Two-panel layout; below md the panes swap (list OR thread) so
          neither renders into ~half a phone screen. */}
      <div className="flex flex-1 rounded-lg border border-border bg-card overflow-hidden min-h-0">
        {/* Left panel - list */}
        <div
          data-tour="inbox-list"
          className={cn(
            "w-full flex-col border-border shrink-0 md:flex md:w-80 md:border-e",
            selectedClientId || selectedUnmatched || newMessageMode
              ? "hidden"
              : "flex",
          )}
        >
          {/* Filter tabs */}
          <div className="flex border-b border-border">
            {filterTabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                aria-pressed={filter === tab.key}
                onClick={() => setFilter(tab.key)}
                className={cn(
                  "flex-1 px-3 py-2.5 text-sm font-medium transition-colors",
                  filter === tab.key
                    ? "border-b-2 border-primary text-primary"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Communication list */}
          <div className="flex-1 overflow-y-auto">
            {inboxListError || inboxListMissing ? (
              <div className="m-4 rounded-lg border border-destructive bg-destructive/10 p-4 text-sm text-destructive">
                {inboxListError?.message ??
                  (isAr
                    ? "تعذّر تحميل رسائل صندوق الوارد. يرجى إعادة المحاولة."
                    : "Unable to load inbox messages. Please retry.")}
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-3 block"
                  onClick={() => {
                    void utils.communications.settings.invalidate();
                    void refetchConversations();
                  }}
                >
                  {isAr ? "إعادة المحاولة" : "Retry"}
                </Button>
              </div>
            ) : inboxListLoading ? (
              <div className="flex items-center justify-center gap-2 p-4 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                {isAr ? "جارٍ تحميل الرسائل..." : "Loading messages..."}
              </div>
            ) : conversationGroups.length === 0 ? (
              <EmptyState
                className="border-0 bg-transparent p-8"
                icon={InboxIcon}
                title={
                  filter === "unread"
                    ? isAr
                      ? "لا توجد رسائل غير مقروءة"
                      : "No unread messages"
                    : filter === "sent"
                      ? isAr
                        ? "لا توجد رسائل مُرسلة"
                        : "No sent messages"
                      : isAr
                        ? "لا توجد رسائل بعد"
                        : "No messages yet"
                }
              />
            ) : (
              conversationGroups.map((group) => {
                const Icon =
                  channelIcons[group.latest.channel as Channel] ??
                  MessageSquare;
                const isSelected =
                  group.kind === "client"
                    ? selectedClientId === group.clientId && !selectedUnmatched
                    : selectedUnmatched?.id === group.communicationId;
                const isUnread = group.unreadCount > 0;
                // Slice once below so long bodies get the ellipsis too; slicing
                // here first meant a truncated body never showed "...".
                const preview =
                  group.latest.subject ||
                  group.latest.content ||
                  (isAr ? "بدون محتوى" : "No content");

                return (
                  <button
                    key={group.id}
                    type="button"
                    aria-current={isSelected ? "true" : undefined}
                    onClick={() =>
                      group.kind === "client"
                        ? handleSelectClient(
                            group.clientId,
                            group.clientName,
                            group.unreadCount,
                          )
                        : handleSelectUnmatched(group.latest)
                    }
                    className={cn(
                      "w-full text-start px-4 py-3 border-b border-border transition-colors",
                      isSelected ? "bg-accent" : "hover:bg-accent/50",
                    )}
                  >
                    <div className="flex items-start gap-3">
                      {/* Unread indicator */}
                      <div className="mt-1.5 shrink-0">
                        {isUnread ? (
                          <Circle className="h-2.5 w-2.5 fill-primary text-primary" />
                        ) : (
                          <div className="h-2.5 w-2.5" />
                        )}
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={cn(
                              "text-sm truncate",
                              isUnread ? "font-semibold" : "font-medium",
                            )}
                          >
                            {group.clientName}
                          </span>
                          <div className="flex items-center gap-1 text-muted-foreground shrink-0">
                            <Icon className="h-3 w-3" />
                            <span className="text-xs">
                              {relativeTime(
                                group.latest.createdAt,
                                inboxTimeZone,
                                locale,
                              )}
                            </span>
                          </div>
                        </div>
                        <p className="text-xs text-muted-foreground truncate mt-0.5">
                          {preview.length > 60
                            ? preview.slice(0, 60) + "..."
                            : preview}
                        </p>
                        {group.kind === "unmatched" ? (
                          <p className="mt-1 text-[11px] font-medium text-amber-700">
                            {isAr ? "تحتاج ربطًا بعميل" : "Needs client match"}
                          </p>
                        ) : group.latest.assignedTo ? (
                          <p className="mt-1 text-[11px] font-medium text-muted-foreground">
                            {group.latest.assignedTo === currentUserId
                              ? isAr
                                ? "مُسندة إليك"
                                : "Assigned to you"
                              : isAr
                                ? `مُسندة إلى ${
                                    group.latest.assignedToName ?? "أحد الموظفين"
                                  }`
                                : `Assigned to ${
                                    group.latest.assignedToName ?? "staff"
                                  }`}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right panel - detail/compose */}
        <div
          className={cn(
            "flex-1 flex-col min-w-0 md:flex",
            selectedClientId || selectedUnmatched || newMessageMode
              ? "flex"
              : "hidden",
          )}
        >
          {(selectedClientId || selectedUnmatched || newMessageMode) && (
            <button
              type="button"
              onClick={() => {
                setSelectedClientId(null);
                setSelectedClientName("");
                setSelectedUnmatched(null);
                setLinkClientSearch("");
                setNewMessageMode(false);
              }}
              className="flex items-center gap-1.5 border-b border-border px-4 py-2 text-sm text-muted-foreground hover:text-foreground md:hidden"
            >
              <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
              {isAr ? "العودة إلى المحادثات" : "Back to conversations"}
            </button>
          )}
          {newMessageMode && canMutateInbox ? (
            /* New message - client search */
            <div className="flex-1 flex flex-col">
              <div className="p-4 border-b border-border">
                <h3 className="font-medium text-sm mb-2">
                  {isAr ? "رسالة جديدة" : "New Message"}
                </h3>
                <div className="relative">
                  <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder={isAr ? "ابحث عن عميل..." : "Search clients..."}
                    aria-label={isAr ? "ابحث عن عميل" : "Search clients"}
                    value={newClientSearch}
                    maxLength={CLIENT_SEARCH_MAX_LENGTH}
                    onChange={(e) => setNewClientSearch(e.target.value)}
                    className="ps-9"
                  />
                </div>
              </div>
              <div className="flex-1 overflow-y-auto p-2">
                {searchError || searchMissing ? (
                  <div className="m-2 rounded-lg border border-destructive bg-destructive/10 p-4 text-sm text-destructive">
                    {searchError?.message ??
                      (isAr
                        ? "تعذّر البحث عن العملاء. يرجى إعادة المحاولة."
                        : "Unable to search clients. Please retry.")}
                  </div>
                ) : searchLoading ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {isAr ? "جارٍ البحث عن العملاء..." : "Searching clients..."}
                  </div>
                ) : searchResults && searchResults.length > 0 ? (
                  searchResults.map((client) => (
                    <button
                      key={client.id}
                      type="button"
                      onClick={() => handleSelectSearchedClient(client)}
                      className="w-full text-start px-3 py-2 rounded-md hover:bg-accent transition-colors"
                    >
                      <div className="text-sm font-medium">
                        {client.firstName} {client.lastName}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {client.email ||
                          client.phone ||
                          (isAr ? "لا توجد بيانات تواصل" : "No contact info")}
                      </div>
                    </button>
                  ))
                ) : canSearchNewClients ? (
                  <EmptyState
                    className="border-0 bg-transparent py-8"
                    icon={Search}
                    title={isAr ? "لا يوجد عملاء مطابقون" : "No clients found"}
                  />
                ) : (
                  <EmptyState
                    className="border-0 bg-transparent py-8"
                    icon={Search}
                    title={isAr ? "اكتب للبحث عن عميل" : "Type to search for a client"}
                  />
                )}
              </div>
            </div>
          ) : selectedUnmatched ? (
            <div className="flex-1 flex flex-col min-h-0">
              <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                    <AlertCircle className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="truncate font-medium text-sm">
                      {isAr ? "رسالة واردة غير مرتبطة" : "Unmatched inbound message"}
                    </h3>
                    <Badge variant="secondary" className="mt-1">
                      {isAr ? "تحتاج عميلًا" : "Needs client"}
                    </Badge>
                  </div>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                <div className="flex justify-start">
                  <div className="max-w-[70%] rounded-lg bg-muted px-3 py-2">
                    <div className="flex items-center gap-1.5 mb-1 text-muted-foreground">
                      <ArrowLeft className="h-3 w-3 rtl:rotate-180" />
                      <SelectedUnmatchedIcon className="h-3 w-3" />
                      <span className="text-[10px] uppercase font-medium">
                        {selectedUnmatchedChannel}
                      </span>
                    </div>

                    {selectedUnmatched.subject ? (
                      <p className="text-xs font-semibold mb-0.5">
                        {selectedUnmatched.subject}
                      </p>
                    ) : null}

                    <p className="text-sm whitespace-pre-wrap">
                      {selectedUnmatched.content || (isAr ? "بدون محتوى" : "No content")}
                    </p>

                    <div className="flex items-center gap-1 mt-1 text-muted-foreground">
                      <Clock className="h-2.5 w-2.5" />
                      <span className="text-[10px]">
                        {relativeTime(
                          selectedUnmatched.createdAt,
                          inboxTimeZone,
                          locale,
                        )}
                      </span>
                      {selectedUnmatched.status ? (
                        <span className="text-[10px] ms-1 capitalize">
                          {(() => {
                            const label =
                              communicationStatusLabel(selectedUnmatched) ||
                              selectedUnmatched.status;
                            return isAr ? (statusLabelsAr[label] ?? label) : label;
                          })()}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>

              <div className="border-t border-border p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h4 className="text-sm font-medium">
                      {isAr ? "ربط بعميل" : "Link to client"}
                    </h4>
                    <p className="text-xs text-muted-foreground">
                      {isAr
                        ? "ابحث بالاسم أو البريد الإلكتروني أو رقم الجوال."
                        : "Search by name, email, or phone."}
                    </p>
                  </div>
                </div>

                {canMutateInbox ? (
                  <>
                    <div className="relative">
                      <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        placeholder={isAr ? "ابحث عن عميل..." : "Search clients..."}
                        aria-label={isAr ? "ابحث عن عميل لربط الرسالة" : "Search for a client to link"}
                        value={linkClientSearch}
                        maxLength={CLIENT_SEARCH_MAX_LENGTH}
                        onChange={(e) => setLinkClientSearch(e.target.value)}
                        className="ps-9"
                      />
                    </div>

                    <div className="max-h-44 overflow-y-auto rounded-md border border-border">
                      {linkClientError || linkClientMissing ? (
                        <div className="m-2 rounded-lg border border-destructive bg-destructive/10 p-3 text-sm text-destructive">
                          {linkClientError?.message ??
                            (isAr
                              ? "تعذّر البحث عن العملاء. يرجى إعادة المحاولة."
                              : "Unable to search clients. Please retry.")}
                        </div>
                      ) : linkClientLoading ? (
                        <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          {isAr ? "جارٍ البحث عن العملاء..." : "Searching clients..."}
                        </div>
                      ) : linkClientResults && linkClientResults.length > 0 ? (
                        linkClientResults.map((client) => (
                          <button
                            key={client.id}
                            type="button"
                            onClick={() => handleLinkUnmatchedClient(client)}
                            disabled={linkCommunicationMutation.isPending}
                            className="flex w-full items-center justify-between gap-3 border-b border-border px-3 py-2 text-start transition-colors last:border-b-0 hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-sm font-medium">
                                {client.firstName} {client.lastName}
                              </div>
                              <div className="truncate text-xs text-muted-foreground">
                                {client.email ||
                                  client.phone ||
                                  (isAr ? "لا توجد بيانات تواصل" : "No contact info")}
                              </div>
                            </div>
                            <UserPlus className="h-4 w-4 shrink-0 text-muted-foreground" />
                          </button>
                        ))
                      ) : canSearchLinkClients ? (
                        <EmptyState
                          className="border-0 bg-transparent py-6"
                          icon={Search}
                          title={isAr ? "لا يوجد عملاء مطابقون" : "No clients found"}
                        />
                      ) : (
                        <EmptyState
                          className="border-0 bg-transparent py-6"
                          icon={Search}
                          title={isAr ? "اكتب للبحث عن عميل" : "Type to search for a client"}
                        />
                      )}
                    </div>
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {isAr
                      ? "صلاحية المشاهدة لا تسمح بربط رسائل صندوق الوارد."
                      : "Viewer access cannot link inbox messages."}
                  </p>
                )}
              </div>
            </div>
          ) : selectedClientId ? (
            /* Conversation timeline */
            <div className="flex-1 flex flex-col min-h-0">
              {/* Conversation header */}
              <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate font-medium text-sm">
                      {selectedClientName}
                    </h3>
                    <Badge
                      variant={assignedTo ? "outline" : "secondary"}
                      className="mt-1"
                    >
                      {assignmentLabel}
                    </Badge>
                  </div>
                </div>
                {canMutateInbox ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleAssignmentToggle}
                    disabled={assignMutation.isPending || !timeline?.length}
                    className="shrink-0 gap-1.5"
                  >
                    {assignedToMe ? (
                      <UserMinus className="h-3.5 w-3.5" />
                    ) : (
                      <UserCheck className="h-3.5 w-3.5" />
                    )}
                    {assignedToMe
                      ? isAr
                        ? "إلغاء الإسناد"
                        : "Unassign"
                      : isAr
                        ? "إسناد إليّ"
                        : "Assign to me"}
                  </Button>
                ) : null}
              </div>

              {/* Messages */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                {timelineDisplayError || timelineDisplayMissing ? (
                  <div className="rounded-lg border border-destructive bg-destructive/10 p-4 text-sm text-destructive">
                    {timelineDisplayError?.message ??
                      (isAr
                        ? "تعذّر تحميل رسائل المحادثة. يرجى إعادة المحاولة."
                        : "Unable to load conversation messages. Please retry.")}
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-3 block"
                      onClick={() => {
                        void utils.communications.settings.invalidate();
                        void refetchTimeline();
                      }}
                    >
                      {isAr ? "إعادة المحاولة" : "Retry"}
                    </Button>
                  </div>
                ) : timelineDisplayLoading ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {isAr ? "جارٍ تحميل الرسائل..." : "Loading messages..."}
                  </div>
                ) : timeline && timeline.length > 0 ? (
                  [...timeline].reverse().map((msg) => {
                    // Fall back like the list does: an unknown channel must
                    // not render `undefined` as a component and crash the thread.
                    const Icon =
                      channelIcons[msg.channel as Channel] ?? MessageSquare;
                    const isOutbound = msg.direction === "outbound";
                    const statusLabel = communicationStatusLabel(msg);

                    return (
                      <div
                        key={msg.id}
                        className={cn(
                          "flex gap-2",
                          isOutbound ? "justify-end" : "justify-start",
                        )}
                      >
                        <div
                          className={cn(
                            "max-w-[70%] rounded-lg px-3 py-2",
                            isOutbound
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted",
                          )}
                        >
                          {/* Direction + channel */}
                          <div
                            className={cn(
                              "flex items-center gap-1.5 mb-1",
                              isOutbound
                                ? "text-primary-foreground/70"
                                : "text-muted-foreground",
                            )}
                          >
                            {isOutbound ? (
                              <ArrowRight className="h-3 w-3 rtl:rotate-180" />
                            ) : (
                              <ArrowLeft className="h-3 w-3 rtl:rotate-180" />
                            )}
                            <Icon className="h-3 w-3" />
                            <span className="text-[10px] uppercase font-medium">
                              {channelLabel(msg.channel, locale) ?? msg.channel}
                            </span>
                          </div>

                          {msg.subject && (
                            <p
                              className={cn(
                                "text-xs font-semibold mb-0.5",
                                isOutbound
                                  ? "text-primary-foreground/90"
                                  : "text-foreground",
                              )}
                            >
                              {msg.subject}
                            </p>
                          )}

                          <p className="text-sm whitespace-pre-wrap break-words">
                            {msg.content ||
                              (isAr ? "بدون محتوى" : "No content")}
                          </p>

                          <div
                            className={cn(
                              "flex items-center gap-1 mt-1",
                              isOutbound
                                ? "text-primary-foreground/50"
                                : "text-muted-foreground",
                            )}
                          >
                            <Clock className="h-2.5 w-2.5" />
                            <span className="text-[10px]">
                              {relativeTime(msg.createdAt, inboxTimeZone, locale)}
                            </span>
                            {statusLabel ? (
                              <span className="text-[10px] ms-1 capitalize">
                                {isAr
                                  ? (statusLabelsAr[statusLabel] ?? statusLabel)
                                  : statusLabel}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <EmptyState
                    className="border-0 bg-transparent py-8"
                    icon={MessageSquare}
                    title={
                      isAr
                        ? "لا توجد رسائل مع هذا العميل بعد"
                        : "No messages with this client yet"
                    }
                  />
                )}
                <div ref={threadEndRef} aria-hidden="true" />
              </div>

              {/* Compose area */}
              <div className="border-t border-border p-3 space-y-2">
                <div className="flex gap-2">
                  <select
                    value={composeChannel}
                    onChange={(e) =>
                      setComposeChannel(e.target.value as Channel)
                    }
                    aria-label={isAr ? "قناة الإرسال" : "Delivery channel"}
                    className="rounded-md border border-input bg-background px-3 py-1.5 text-sm"
                  >
                    <option value="sms">{isAr ? "رسالة نصية" : "SMS"}</option>
                    <option value="portal">{isAr ? "البوابة" : "Portal"}</option>
                  </select>

                  {composeChannel === "email" && (
                    <Input
                      placeholder={isAr ? "الموضوع" : "Subject"}
                      aria-label={isAr ? "الموضوع" : "Subject"}
                      value={composeSubject}
                      onChange={(e) => setComposeSubject(e.target.value)}
                      maxLength={COMMUNICATION_SUBJECT_MAX_LENGTH}
                      aria-invalid={composeSubjectInvalid || undefined}
                      className="flex-1"
                    />
                  )}
                </div>

                <div className="flex gap-2">
                  <textarea
                    placeholder={isAr ? "اكتب رسالتك..." : "Type a message..."}
                    aria-label={isAr ? "نص الرسالة" : "Message"}
                    value={composeContent}
                    onChange={(e) => setComposeContent(e.target.value)}
                    maxLength={composeContentMaxLength}
                    aria-invalid={composeContentInvalid || undefined}
                    rows={2}
                    className="flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                  <Button
                    onClick={handleSend}
                    disabled={!canSendCompose}
                    size="sm"
                    className="self-end gap-1"
                  >
                    {createMutation.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5 rtl:-scale-x-100" />
                    )}
                    {isAr ? "إرسال" : "Send"}
                  </Button>
                </div>
                {composeContent.length > composeContentMaxLength ? (
                  <p role="alert" className="text-xs text-destructive">
                    {isAr
                      ? `الرسالة أطول من الحد المسموح لهذه القناة (${composeContent.length} / ${composeContentMaxLength} حرفاً).`
                      : `Message is longer than this channel allows (${composeContent.length} / ${composeContentMaxLength} characters).`}
                  </p>
                ) : null}
                {smsStatusUnavailable ? (
                  <p className="text-xs text-muted-foreground">
                    {isAr
                      ? "تعذّر التحقق من إعداد الرسائل النصية. أعد المحاولة من التنبيه أعلى صندوق الوارد قبل إرسال رسالة نصية."
                      : "Unable to check texting setup. Retry from the inbox banner before sending SMS."}
                  </p>
                ) : composeChannel === "portal" ? (
                  <p className="text-xs text-muted-foreground">
                    {isAr
                      ? "رسائل البوابة تظهر للعميل في محادثته على البوابة، وردوده تصل إلى صندوق الوارد هذا."
                      : "Portal messages are visible to the client in their portal message thread and replies return to this inbox."}
                  </p>
                ) : smsComposeBlocked && smsSummary ? (
                  <p className="text-xs text-muted-foreground">
                    {smsSummary.description}
                  </p>
                ) : smsComposeBlocked ? (
                  <p className="text-xs text-muted-foreground">
                    {isAr
                      ? "جارٍ التحقق من إعداد الرسائل النصية قبل الإرسال."
                      : "Checking texting setup before SMS can be sent."}
                  </p>
                ) : composeChannel === "sms" ? (
                  <p className="text-xs text-muted-foreground">
                    {isAr
                      ? "للرسائل الخدمية فقط: المواعيد ومستجدات الرعاية والردود. الرسائل التسويقية أو الترويجية غير مدعومة."
                      : "Service messages only: appointments, care updates, and replies. Marketing or promotional texting is not supported."}
                  </p>
                ) : null}
              </div>
            </div>
          ) : conversationGroups.length > 0 ? (
            /* Conversations exist but none is selected */
            <div className="flex-1 flex items-center justify-center">
              <EmptyState
                className="border-0 bg-transparent"
                icon={MessageSquare}
                title={isAr ? "اختر محادثة" : "Select a conversation"}
                description={
                  isAr
                    ? "اختر محادثة من القائمة لقراءتها والرد عليها."
                    : "Pick a conversation from the list to read and reply."
                }
              />
            </div>
          ) : filter !== "all" || inboxListLoading || inboxListError ? (
            /* Filtered tab is empty, or the list is still loading/failed */
            <div className="flex-1 flex items-center justify-center">
              <EmptyState
                className="border-0 bg-transparent"
                icon={MessageSquare}
                title={isAr ? "اختر محادثة" : "Select a conversation"}
              />
            </div>
          ) : (
            /* Truly empty inbox */
            <div className="flex-1 flex items-center justify-center">
              <EmptyState
                className="border-0 bg-transparent"
                icon={InboxIcon}
                title={isAr ? "لا توجد رسائل بعد" : "No messages yet"}
                description={
                  canMutateInbox
                    ? isAr
                      ? "أرسل أول رسالة إلى أحد العملاء."
                      : "Send your first message to a client."
                    : isAr
                      ? "لا توجد مراسلات مع العملاء لمراجعتها بعد."
                      : "No client communications to review yet."
                }
                action={
                  canMutateInbox
                    ? {
                        label: isAr ? "رسالة جديدة" : "New message",
                        onClick: handleNewMessage,
                        icon: Plus,
                      }
                    : undefined
                }
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
