"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import {
  AlertTriangle,
  Archive,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  FileText,
  FlaskConical,
  Loader2,
  Pill,
  Receipt,
  Search,
  Users,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useCurrencyFormatter } from "@/lib/locale/useCurrency";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/common/empty-state";
import type { AppRouter } from "@/server/routers/_app";
import { MigrationReviewChecklist } from "@/components/migration/migration-review-checklist";
import {
  formatDate as formatLocaleDate,
  formatNumber,
  useTranslation,
} from "@/lib/i18n";

const PAGE_SIZE = 50;

const sections = [
  { id: "contacts", label: "Co-owners", labelAr: "المالكون المشاركون", icon: Users },
  { id: "appointments", label: "Appointments", labelAr: "المواعيد", icon: CalendarClock },
  { id: "medications", label: "Medications", labelAr: "الأدوية", icon: Pill },
  { id: "labs", label: "Labs", labelAr: "التحاليل", icon: FlaskConical },
  { id: "financial", label: "Financial", labelAr: "المالية", icon: Receipt },
  { id: "documents", label: "Documents", labelAr: "المستندات", icon: FileText },
] as const;

type ArchiveSection = (typeof sections)[number]["id"];
type ArchiveDetailData =
  inferRouterOutputs<AppRouter>["migrationArchive"]["detail"];

function formatDate(value: string, locale: string): string {
  return formatLocaleDate(value, locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function metric(value: number | undefined, locale: string): string {
  return formatNumber(value ?? 0, locale);
}

function titleCase(value: string): string {
  return value
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

// Arabic for the archive status / kind / document-type enums. The server sends
// some with underscores and some already spaced, so look them up normalized.
const ARCHIVE_STATUS_AR: Record<string, string> = {
  "co owner": "مالك مشارك",
  "authorized contact": "جهة اتصال مفوّضة",
  "billing contact": "جهة اتصال الفوترة",
  "emergency contact": "جهة اتصال للطوارئ",
  other: "أخرى",
  completed: "مكتمل",
  cancelled: "ملغى",
  "no show": "لم يحضر",
  unknown: "غير معروف",
  active: "نشط",
  expired: "منتهي",
  ordered: "مطلوب",
  partial: "جزئي",
  final: "نهائي",
  corrected: "مصحّح",
  open: "مفتوح",
  paid: "مدفوع",
  void: "ملغى",
  invoice: "فاتورة",
  "credit note": "إشعار دائن",
  estimate: "عرض سعر",
  "patient record": "سجل مريض",
  "lab report": "تقرير مختبر",
  prescription: "وصفة",
  appointment: "موعد",
  financial: "مالي",
  linked: "مرتبط",
  "needs review": "بحاجة إلى مراجعة",
  matched: "مطابق",
};

function archiveStatusLabel(value: string, isAr: boolean): string {
  if (!isAr) return titleCase(value);
  const key = value.replaceAll("_", " ").trim().toLowerCase();
  return ARCHIVE_STATUS_AR[key] ?? titleCase(value);
}

export default function MigrationArchivePage() {
  const formatCurrency = useCurrencyFormatter();
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [section, setSection] = useState<ArchiveSection>("contacts");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Whitespace-only input is not a search; sending it returned "No matching
  // records" for a box that looks empty.
  const trimmedQuery = query.trim();
  const summary = trpc.migrationArchive.summary.useQuery();
  const list = trpc.migrationArchive.list.useQuery({
    section,
    query: trimmedQuery,
    limit: PAGE_SIZE,
    offset: page * PAGE_SIZE,
  });
  const canExpand = ["medications", "labs", "financial"].includes(section);
  const detail = trpc.migrationArchive.detail.useQuery(
    { section, id: selectedId ?? "00000000-0000-0000-0000-000000000000" },
    { enabled: canExpand && !!selectedId },
  );

  // Reset paging in the same update as the filter change. Resetting from an
  // effect let one request go out with the new section and the old page
  // offset, briefly showing an empty "page 3" of a short list.
  function changeSection(next: ArchiveSection) {
    setSection(next);
    setPage(0);
    setSelectedId(null);
  }

  function changeQuery(next: string) {
    setQuery(next);
    setPage(0);
    setSelectedId(null);
  }

  const detailRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!selectedId || !canExpand) return;
    // Below xl the detail card renders after the whole list, out of sight.
    if (window.matchMedia("(min-width: 1280px)").matches) return;
    detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [selectedId, canExpand]);

  const activeSection = sections.find((item) => item.id === section)!;
  const sectionLabel = isAr
    ? activeSection.labelAr
    : activeSection.label.toLowerCase();
  const totalPages = Math.max(
    1,
    Math.ceil((list.data?.total ?? 0) / PAGE_SIZE),
  );

  // If the archive shrinks under us (records re-linked elsewhere), keep the
  // page in range instead of showing "Showing 101–80 of 80".
  useEffect(() => {
    if (list.data && page > 0 && page >= totalPages) {
      setPage(totalPages - 1);
    }
  }, [list.data, page, totalPages]);
  const summaryCards = useMemo(() => {
    const data = summary.data;
    return [
      {
        id: "contacts",
        label: isAr ? "المالكون المشاركون" : "Co-owners",
        value: data?.contacts.total,
        note: isAr
          ? `${metric(data?.contacts.needsReview, locale)} بحاجة إلى مطابقة`
          : `${metric(data?.contacts.needsReview, locale)} need matching`,
      },
      {
        id: "appointments",
        label: isAr ? "المواعيد" : "Appointments",
        value: data?.appointments.total,
        note: isAr ? "سجل مرجعي" : "Reference history",
      },
      {
        id: "medications",
        label: isAr ? "الوصفات" : "Prescriptions",
        value: data?.medications.total,
        note: isAr
          ? `${metric(data?.medications.fills, locale)} عملية صرف محفوظة`
          : `${metric(data?.medications.fills, locale)} fills preserved`,
      },
      {
        id: "labs",
        label: isAr ? "تقارير المختبر" : "Lab reports",
        value: data?.labs.total,
        note: isAr
          ? `${metric(data?.labs.needsReview, locale)} بحاجة إلى مراجعة`
          : `${metric(data?.labs.needsReview, locale)} need review`,
      },
      {
        id: "financial",
        label: isAr ? "المستندات المالية" : "Financial documents",
        value: data?.financial.total,
        note: data
          ? isAr
            ? `رصيد تاريخي ${formatCurrency(data.financial.openBalance)}`
            : `${formatCurrency(data.financial.openBalance)} historical balance`
          : isAr
            ? "مرجع تاريخي"
            : "Historical reference",
      },
      {
        id: "documents",
        label: isAr ? "المستندات" : "Documents",
        value: data?.documents.total,
        note: isAr
          ? `${metric(data?.documents.needsReview, locale)} بحاجة إلى ربط`
          : `${metric(data?.documents.needsReview, locale)} need linking`,
      },
    ];
  }, [formatCurrency, summary.data, isAr, locale]);

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <div className="flex items-center gap-2.5">
          <Archive className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
          <h2 className="font-heading text-2xl font-semibold tracking-tight">
            {isAr ? "أرشيف العيادة" : "Clinic archive"}
          </h2>
        </div>
        <p className="max-w-4xl text-sm leading-6 text-muted-foreground">
          {isAr
            ? "سجل منقول من نظام سابق مع ذكر مصدره. يدعم هذا السجل السياق السريري والإداري، لكنه لا ينشئ مواعيد فعلية ولا يصرف من المخزون ولا يغيّر الذمم المدينة ولا يأذن بالتواصل مع العملاء دون علمك."
            : "Source-attributed history from a prior system. These records support clinical and business context, but they do not silently create live appointments, dispense inventory, change accounts receivable, or authorize client communication."}
        </p>
      </header>

      <MigrationReviewChecklist />

      {summary.data ? (
        <section aria-labelledby="practice-data-heading" className="space-y-3">
          <div>
            <h3 id="practice-data-heading" className="font-heading text-lg font-semibold">
              {isAr ? "لمحة عن بيانات العيادة" : "Practice data snapshot"}
            </h3>
            <p className="mt-1 text-sm text-muted-foreground">
              {isAr
                ? "استخدم هذه الإجماليات للتحقق من معقولية النقل، ثم راجع عينة من السجلات أدناه."
                : "Use these totals as a reasonableness check, then sample the records below."}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            {[
              ["clients", isAr ? "العملاء" : "Clients", summary.data.practiceData.clients],
              ["patients", isAr ? "المرضى" : "Patients", summary.data.practiceData.patients],
              ["reminders", isAr ? "تذكيرات مفتوحة" : "Open reminders", summary.data.practiceData.openReminders],
              ["services", isAr ? "الخدمات" : "Services", summary.data.practiceData.services],
              ["products", isAr ? "المنتجات" : "Products", summary.data.practiceData.products],
            ].map(([id, label, value]) => (
              <Card key={String(id)}>
                <CardContent className="p-4">
                  <p className="text-xs font-medium text-muted-foreground">{label}</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums">
                    {metric(value as number, locale)}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>
      ) : null}

      {summary.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <div
              key={index}
              className="h-28 animate-pulse rounded-lg border border-border bg-muted/40"
            />
          ))}
        </div>
      ) : summary.error ? (
        <EmptyState
          icon={AlertTriangle}
          title={isAr ? "تعذّر تحميل ملخص الأرشيف" : "Could not load the archive summary"}
          description={summary.error.message}
          action={{ label: isAr ? "إعادة المحاولة" : "Retry", onClick: () => summary.refetch() }}
        />
      ) : (
        <section
          aria-label={isAr ? "إجماليات السجل المستورد" : "Imported history totals"}
          className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
        >
          {summaryCards.map((card) => (
            <Card key={card.id}>
              <CardContent className="p-4">
                <p className="text-sm font-medium text-muted-foreground">
                  {card.label}
                </p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {metric(card.value, locale)}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {card.note}
                </p>
              </CardContent>
            </Card>
          ))}
        </section>
      )}

      <Card>
        <CardHeader className="space-y-4">
          <div>
            <CardTitle>{isAr ? "تصفّح السجلات المستوردة" : "Browse imported records"}</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {isAr
                ? "ابحث بالأسماء والتسميات المحفوظة في هذه العيادة. معرّفات النظام السابق لا تظهر في الواجهة."
                : "Search by the clinic-facing names and labels already stored in this practice. Source identifiers stay out of the interface."}
            </p>
          </div>
          <div
            role="tablist"
            aria-label={isAr ? "أقسام السجل المستورد" : "Imported history sections"}
            className="flex max-w-full gap-1 overflow-x-auto rounded-lg bg-muted p-1"
          >
            {sections.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={section === item.id}
                aria-controls="archive-records"
                className={cn(
                  "inline-flex min-h-9 shrink-0 items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                  section === item.id
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onClick={() => changeSection(item.id)}
              >
                <item.icon className="h-4 w-4" aria-hidden="true" />
                {isAr ? item.labelAr : item.label}
              </button>
            ))}
          </div>
          <div className="relative max-w-xl">
            <Search
              className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label={
                isAr
                  ? `ابحث في ${sectionLabel}`
                  : `Search ${activeSection.label.toLowerCase()}`
              }
              value={query}
              onChange={(event) => changeQuery(event.target.value)}
              placeholder={
                isAr
                  ? `ابحث في ${sectionLabel}`
                  : `Search ${activeSection.label.toLowerCase()}`
              }
              className="ps-9"
            />
          </div>
        </CardHeader>
        <CardContent>
          <div
            id="archive-records"
            role="tabpanel"
            className={cn(
              "grid gap-5",
              selectedId && canExpand
                ? "xl:grid-cols-[minmax(0,1fr)_24rem]"
                : "",
            )}
          >
            <div className="min-w-0 space-y-3">
              {list.isLoading ? (
                <div className="flex items-center gap-2 rounded-lg border border-border p-5 text-sm text-muted-foreground">
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    aria-hidden="true"
                  />
                  {isAr ? `جارٍ تحميل ${sectionLabel}…` : `Loading ${sectionLabel}…`}
                </div>
              ) : list.error ? (
                <EmptyState
                  icon={AlertTriangle}
                  title={isAr ? `تعذّر تحميل ${sectionLabel}` : `Could not load ${sectionLabel}`}
                  description={list.error.message}
                  action={{ label: isAr ? "إعادة المحاولة" : "Retry", onClick: () => list.refetch() }}
                />
              ) : list.data?.items.length === 0 ? (
                <EmptyState
                  icon={activeSection.icon}
                  title={
                    trimmedQuery
                      ? isAr
                        ? "لا توجد سجلات مطابقة"
                        : "No matching records"
                      : isAr
                        ? "لم يُستورد شيء بعد"
                        : "Nothing imported yet"
                  }
                  description={
                    trimmedQuery
                      ? isAr
                        ? "جرّب كلمة بحث أعم."
                        : "Try a broader search term."
                      : isAr
                        ? `لم تُضف أي سجلات في ${sectionLabel} إلى هذا الأرشيف.`
                        : `No ${sectionLabel} have been added to this archive.`
                  }
                />
              ) : (
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {list.data?.items.map((item) => (
                    <li
                      key={item.id}
                      className={cn(
                        "p-4 transition-colors",
                        selectedId === item.id ? "bg-primary/5" : "bg-card",
                      )}
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-medium">{item.title}</p>
                            <Badge
                              variant={
                                item.needsReview ? "destructive" : "secondary"
                              }
                            >
                              {item.needsReview
                                ? isAr
                                  ? "بحاجة إلى مراجعة"
                                  : "Needs review"
                                : archiveStatusLabel(item.status, isAr)}
                            </Badge>
                          </div>
                          <p className="mt-1 text-sm text-muted-foreground">
                            {item.subtitle}
                          </p>
                          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                            <span>{formatDate(item.date, locale)}</span>
                            {item.meta.map((part, index) => (
                              <span
                                key={`${item.id}:meta:${index}`}
                                className="truncate"
                              >
                                {part}
                              </span>
                            ))}
                          </div>
                          {item.patientId || item.clientId ? (
                            <div className="mt-3 flex flex-wrap gap-3 text-sm">
                              {item.patientId ? (
                                <Link
                                  href={`/patients/${item.patientId}`}
                                  className="font-medium text-primary underline-offset-4 hover:underline"
                                >
                                  {isAr ? "فتح ملف المريض" : "Open patient"}
                                </Link>
                              ) : null}
                              {item.clientId ? (
                                <Link
                                  href={`/clients/${item.clientId}`}
                                  className="font-medium text-primary underline-offset-4 hover:underline"
                                >
                                  {isAr ? "فتح ملف العميل" : "Open client"}
                                </Link>
                              ) : null}
                            </div>
                          ) : null}
                          {item.fileUrl ? (
                            <div className="mt-3">
                              <Link
                                href={item.fileUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex min-h-9 items-center font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                              >
                                {isAr ? "فتح المستند" : "Open document"}
                              </Link>
                            </div>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-3 sm:flex-col sm:items-end">
                          {item.amount != null ? (
                            <div className="text-end text-sm tabular-nums">
                              <p className="font-semibold">
                                {formatCurrency(item.amount)}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {isAr
                                  ? `الرصيد ${formatCurrency(item.balance)}`
                                  : `${formatCurrency(item.balance)} balance`}
                              </p>
                            </div>
                          ) : null}
                          {canExpand ? (
                            <Button
                              size="sm"
                              variant={
                                selectedId === item.id ? "secondary" : "outline"
                              }
                              aria-expanded={selectedId === item.id}
                              onClick={() =>
                                setSelectedId((current) =>
                                  current === item.id ? null : item.id,
                                )
                              }
                            >
                              {selectedId === item.id
                                ? isAr
                                  ? "إغلاق التفاصيل"
                                  : "Close details"
                                : isAr
                                  ? "عرض التفاصيل"
                                  : "View details"}
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              {list.data && list.data.total > 0 ? (
                <div className="flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-muted-foreground">
                    {isAr ? "عرض " : "Showing "}
                    {metric(page * PAGE_SIZE + 1, locale)}–
                    {metric(Math.min((page + 1) * PAGE_SIZE, list.data.total), locale)}
                    {isAr ? " من " : " of "}
                    {metric(list.data.total, locale)}
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={page === 0}
                      onClick={() =>
                        setPage((current) => Math.max(0, current - 1))
                      }
                    >
                      <ChevronLeft
                        className="me-1 h-4 w-4 rtl:rotate-180"
                        aria-hidden="true"
                      />
                      {isAr ? "السابق" : "Previous"}
                    </Button>
                    <span
                      className="text-sm tabular-nums text-muted-foreground"
                      aria-live="polite"
                    >
                      {isAr ? "صفحة " : "Page "}
                      {metric(page + 1, locale)} / {metric(totalPages, locale)}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={page + 1 >= totalPages}
                      onClick={() => setPage((current) => current + 1)}
                    >
                      {isAr ? "التالي" : "Next"}
                      <ChevronRight
                        className="ms-1 h-4 w-4 rtl:rotate-180"
                        aria-hidden="true"
                      />
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>

            {selectedId && canExpand ? (
              <aside
                ref={detailRef}
                aria-label={isAr ? "تفاصيل السجل المستورد" : "Imported record details"}
                className="min-w-0"
              >
                <Card className="sticky top-4">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <ClipboardList className="h-4 w-4" aria-hidden="true" />
                      {isAr ? "تفاصيل المصدر" : "Source detail"}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <ArchiveDetail
                      data={detail.data}
                      isLoading={detail.isLoading}
                      errorMessage={detail.error?.message}
                      onRetry={() => void detail.refetch()}
                      formatCurrency={formatCurrency}
                      locale={locale}
                    />
                  </CardContent>
                </Card>
              </aside>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <section aria-labelledby="archive-boundaries-heading">
        <Card>
          <CardHeader>
            <CardTitle id="archive-boundaries-heading">
              {isAr ? "كيف تتصرف السجلات المستوردة" : "How imported records behave"}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-5 text-sm md:grid-cols-3">
            <div>
              <p className="font-medium">{isAr ? "جاهزة كسجل تاريخي" : "Ready as history"}</p>
              <p className="mt-1 leading-6 text-muted-foreground">
                {isAr
                  ? "المواعيد والوصفات وعمليات الصرف وتقارير المختبر والمستندات المالية السابقة سجلات مرجعية قابلة للبحث، ولا تتحول إلى زيارات قادمة أو وصفات فعّالة أو ذمم مدينة حالية."
                  : "Prior appointments, prescriptions, fills, lab reports, and financial documents are searchable reference records. They do not become upcoming visits, active prescriptions, or current receivables."}
              </p>
            </div>
            <div>
              <p className="font-medium">{isAr ? "راجعها قبل الاعتماد عليها" : "Review before relying on it"}</p>
              <p className="mt-1 leading-6 text-muted-foreground">
                {isAr
                  ? "العناصر المعلّمة بـ«بحاجة إلى مراجعة» تفتقر إلى ربط دقيق بالمصدر. تحقّق من مطابقة العيادة أو العميل أو المريض قبل استخدامها في قرارات الرعاية أو العمل."
                  : "Items marked Needs review lack an exact source relationship. Verify the clinic, client, or patient match before using them for care or business decisions."}
              </p>
            </div>
            <div>
              <p className="font-medium">{isAr ? "لا تُستعاد تلقائيًا أبدًا" : "Never restored automatically"}</p>
              <p className="mt-1 leading-6 text-muted-foreground">
                {isAr
                  ? "صلاحيات الموظفين وكلمات المرور وموافقات المراسلة وطوابير الإرسال وأرصدة الذمم المدينة وكميات المخزون تتطلب قرارًا جديدًا في OpenVPM أو رصيدًا افتتاحيًا تمت مراجعته."
                  : "Staff access, passwords, messaging consent, send queues, accounts-receivable balances, and stock counts require a fresh OpenVPM decision or reviewed opening value."}
              </p>
            </div>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}

function ArchiveDetail({
  data,
  isLoading,
  errorMessage,
  onRetry,
  formatCurrency,
  locale,
}: {
  data: ArchiveDetailData | undefined;
  isLoading: boolean;
  errorMessage?: string;
  onRetry: () => void;
  formatCurrency: (value: string | number | null | undefined) => string;
  locale: string;
}) {
  const isAr = locale === "ar";
  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {isAr ? "جارٍ تحميل التفاصيل…" : "Loading detail…"}
      </div>
    );
  }
  if (errorMessage || !data) {
    return (
      <div className="space-y-2 text-sm text-destructive">
        <p>
          {errorMessage ?? (isAr ? "التفاصيل غير متاحة." : "Detail is unavailable.")}
        </p>
        <Button size="sm" variant="outline" onClick={onRetry}>
          {isAr ? "إعادة المحاولة" : "Retry"}
        </Button>
      </div>
    );
  }
  if (data.kind === "medications") {
    return (
      <div className="space-y-4 text-sm">
        <div>
          <p className="font-medium">{data.record.medicationName}</p>
          <p className="text-muted-foreground">{data.record.patientName}</p>
        </div>
        {data.record.directions ? (
          <p className="rounded-md bg-muted p-3 leading-6">
            {data.record.directions}
          </p>
        ) : null}
        <dl className="grid grid-cols-2 gap-3">
          <div>
            <dt className="text-xs text-muted-foreground">{isAr ? "الكمية" : "Quantity"}</dt>
            <dd>{data.record.quantity ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{isAr ? "عدد مرات إعادة الصرف" : "Refills written"}</dt>
            <dd>{data.record.refillCount ?? "—"}</dd>
          </div>
        </dl>
        <div>
          <p className="font-medium">{isAr ? "سجل الصرف" : "Fill history"}</p>
          {data.entries.length ? (
            <ul className="mt-2 divide-y divide-border rounded-md border border-border">
              {data.entries.map((entry) => (
                <li key={entry.id} className="p-3">
                  <p>
                    {entry.occurredAt
                      ? formatDate(entry.occurredAt.toISOString(), locale)
                      : isAr
                        ? "التاريخ غير متوفر"
                        : "Date unavailable"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {entry.quantity
                      ? isAr
                        ? `الكمية ${entry.quantity}`
                        : `Quantity ${entry.quantity}`
                      : isAr
                        ? "الكمية غير متوفرة"
                        : "Quantity unavailable"}
                    {entry.status
                      ? ` · ${archiveStatusLabel(entry.status, isAr)}`
                      : ""}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-muted-foreground">
              {isAr ? "لا توجد عمليات صرف في ملف التصدير." : "No fills in the source export."}
            </p>
          )}
        </div>
      </div>
    );
  }
  if (data.kind === "labs") {
    return (
      <div className="space-y-4 text-sm">
        <div>
          <p className="font-medium">
            {data.record.title ?? (isAr ? "تقرير مختبر مستورد" : "Imported lab report")}
          </p>
          <p className="text-muted-foreground">
            {data.record.patientName ??
              (isAr ? "مطابقة المريض بحاجة إلى مراجعة" : "Patient match needs review")}
          </p>
        </div>
        {data.record.summary ? (
          <p className="leading-6">{data.record.summary}</p>
        ) : null}
        {data.entries.length ? (
          <ul className="divide-y divide-border rounded-md border border-border">
            {data.entries.map((entry) => (
              <li key={entry.id} className="flex justify-between gap-3 p-3">
                <span>{entry.name}</span>
                <span className="text-end font-medium">
                  {[entry.value, entry.unit].filter(Boolean).join(" ") || "—"}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-md border border-dashed border-border p-3 text-muted-foreground">
            {isAr
              ? "ورد هذا من المصدر كتقرير غير منظّم، ونسخته الموثّقة محفوظة بشكل منفصل."
              : "The source supplied this as an unstructured report. Its verified document is preserved separately."}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-4 text-sm">
      <div>
        <p className="font-medium">
          {data.record.documentNumber ??
            archiveStatusLabel(data.record.documentType, isAr)}
        </p>
        <p className="text-muted-foreground">{data.record.clientName}</p>
      </div>
      <dl className="grid grid-cols-2 gap-3">
        <div>
          <dt className="text-xs text-muted-foreground">{isAr ? "الإجمالي" : "Total"}</dt>
          <dd className="font-medium">{formatCurrency(data.record.total)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{isAr ? "الرصيد التاريخي" : "Historical balance"}</dt>
          <dd className="font-medium">{formatCurrency(data.record.balance)}</dd>
        </div>
      </dl>
      <div>
        <p className="font-medium">{isAr ? "البنود" : "Line items"}</p>
        {data.entries.length === 0 ? (
          <p className="mt-1 text-muted-foreground">
            {isAr
              ? "لا توجد بنود في ملف التصدير."
              : "No line items in the source export."}
          </p>
        ) : (
        <ul className="mt-2 divide-y divide-border rounded-md border border-border">
          {data.entries.map((entry) => (
            <li key={entry.id} className="flex justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="break-words">{entry.description}</p>
                <p className="text-xs text-muted-foreground">
                  <bdi>{entry.quantity}</bdi> × {formatCurrency(entry.unitPrice)}
                </p>
              </div>
              <span className="shrink-0 font-medium">
                {formatCurrency(entry.total)}
              </span>
            </li>
          ))}
        </ul>
        )}
      </div>
      {data.allocations.length ? (
        <div>
          <p className="font-medium">{isAr ? "توزيع الدفعات" : "Payment allocations"}</p>
          <ul className="mt-2 space-y-2 text-muted-foreground">
            {data.allocations.map((allocation) => (
              <li key={allocation.id}>
                {formatCurrency(allocation.amount)} ·{" "}
                {formatDate(
                  (
                    allocation.allocatedAt ?? allocation.paymentReceivedAt
                  ).toISOString(),
                  locale,
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
