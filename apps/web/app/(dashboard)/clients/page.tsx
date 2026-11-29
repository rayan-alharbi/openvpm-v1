"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { Search, Plus, Users } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/common/empty-state";
import { TableSkeleton } from "@/components/common/loading";
import { CLIENT_SEARCH_MAX_LENGTH } from "@/lib/clients/policy";
import { formatClinicalDate } from "@/lib/records/clinical-dates";
import { useTranslation, Bdi } from "@/lib/i18n";

function canManageClientsRole(role?: string | null): boolean {
  return (
    role === "admin" ||
    role === "veterinarian" ||
    role === "technician" ||
    role === "front_desk"
  );
}

export default function ClientsPage() {
  const router = useRouter();
  const { t, tPlural, locale } = useTranslation();
  const isAr = locale === "ar";
  const { data: session } = useSession();
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const limit = 25;
  const trimmedSearch = search.trim();
  const hasSearch = trimmedSearch.length > 0;
  const canManageClients = canManageClientsRole(session?.user?.role);

  const { data, isLoading, error, refetch } = trpc.clients.list.useQuery({
    search: hasSearch ? trimmedSearch : undefined,
    limit,
    offset,
  });
  const clientsMissing = !isLoading && !error && !data;
  const verifiedClientList = error || clientsMissing || !data ? null : data;
  const clientListTimeZone = verifiedClientList
    ? verifiedClientList.timezone
    : null;

  return (
    <div>
      <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-heading text-xl font-semibold">{t.clients.title}</h2>
          <p className="text-sm text-muted-foreground">
            {t.clients.manageClientsSubtitle}
          </p>
        </div>
        {canManageClients && (
          <Button
            onClick={() => router.push("/clients/new")}
            className="h-11 w-full sm:h-10 sm:w-auto"
          >
            <Plus className="me-2 h-4 w-4" />
            {t.clients.newClient}
          </Button>
        )}
      </div>

      <div className="mt-6 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:gap-4">
        <div className="relative w-full min-w-0 sm:max-w-sm sm:flex-1">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder={t.clients.searchClients}
            aria-label={t.clients.searchClients}
            value={search}
            maxLength={CLIENT_SEARCH_MAX_LENGTH}
            onChange={(e) => {
              setSearch(e.target.value);
              setOffset(0);
            }}
            className="h-11 ps-9 sm:h-10"
          />
        </div>
        {verifiedClientList && (
          <p className="text-sm text-muted-foreground tabular-data sm:shrink-0">
            {tPlural(verifiedClientList.total, t.clients.pluralCount)}
          </p>
        )}
      </div>

      {error || clientsMissing ? (
        <div className="mt-6 flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive-subtle p-4 text-sm text-destructive-subtle-foreground sm:flex-row sm:items-center sm:justify-between">
          <span>
            {error?.message ??
              (isAr
                ? "تعذّر تحميل العملاء. يرجى إعادة المحاولة."
                : "Unable to load clients. Please retry.")}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
            {isAr ? "إعادة المحاولة" : "Retry"}
          </Button>
        </div>
      ) : isLoading ? (
        <TableSkeleton rows={8} cols={5} />
      ) : verifiedClientList && verifiedClientList.items.length > 0 ? (
        <>
          <div className="mt-6 space-y-3 sm:hidden">
            {verifiedClientList.items.map((client) => {
              const fullName = `${client.firstName} ${client.lastName}`;

              return (
                <button
                  key={client.id}
                  type="button"
                  onClick={() => router.push(`/clients/${client.id}`)}
                  aria-label={isAr ? `فتح ملف العميل ${fullName}` : `Open client ${fullName}`}
                  className="min-h-11 w-full min-w-0 overflow-hidden rounded-lg border border-border bg-card p-4 text-start transition-colors hover:bg-muted/30 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                >
                  <span className="block truncate text-sm font-semibold text-foreground">
                    {fullName}
                  </span>
                  <span className="mt-2 block min-w-0 space-y-1 text-sm text-muted-foreground">
                    <span className="block truncate">
                      {client.phone ? (
                        <Bdi>{client.phone}</Bdi>
                      ) : (
                        t.clients.noPhone
                      )}
                    </span>
                    <span className="block truncate">
                      {client.email || t.clients.noEmail}
                    </span>
                    <span className="flex min-w-0 items-center justify-between gap-3 text-xs">
                      <span className="truncate">
                        {client.city || t.clients.cityNotListed}
                      </span>
                      <span className="shrink-0">
                        {t.clients.addedOn}{" "}
                        {formatClinicalDate(
                          client.createdAt,
                          clientListTimeZone,
                          "—",
                          locale
                        )}
                      </span>
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-6 hidden overflow-x-auto rounded-lg border border-border sm:block">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50">
                <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                  {t.clients.nameHeader}
                </th>
                <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                  {t.clients.emailHeader}
                </th>
                <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                  {t.clients.phoneHeader}
                </th>
                <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                  {t.clients.cityHeader}
                </th>
                <th className="px-4 py-3 text-start font-medium text-muted-foreground">
                  {t.clients.createdHeader}
                </th>
              </tr>
            </thead>
            <tbody>
              {verifiedClientList.items.map((client) => (
                <tr
                  key={client.id}
                  onClick={() => router.push(`/clients/${client.id}`)}
                  className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/30 transition-colors"
                >
                  <td className="px-4 py-3 font-medium">
                    <Link
                      href={`/clients/${client.id}`}
                      onClick={(event) => event.stopPropagation()}
                      className="text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                    >
                      {client.firstName} {client.lastName}
                    </Link>
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {client.email || "\u2014"}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {client.phone ? <Bdi>{client.phone}</Bdi> : "\u2014"}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {client.city || "\u2014"}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {formatClinicalDate(
                      client.createdAt,
                      clientListTimeZone,
                      "\u2014",
                      locale
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>

          {verifiedClientList.total > limit && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground tabular-data">
              <span>
                {offset + 1}–{Math.min(offset + verifiedClientList.items.length, verifiedClientList.total)} / {verifiedClientList.total}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={offset === 0}
                  onClick={() => setOffset((prev) => Math.max(0, prev - limit))}
                >
                  {t.common.previous}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={offset + verifiedClientList.items.length >= verifiedClientList.total}
                  onClick={() => setOffset((prev) => prev + limit)}
                >
                  {t.common.next}
                </Button>
              </div>
            </div>
          )}
        </>
      ) : (
        <EmptyState
          className="mt-6"
          icon={Users}
          title={hasSearch ? t.clients.emptySearchTitle : t.clients.emptyTitle}
          description={
            hasSearch
              ? t.clients.emptySearchDesc
              : t.clients.emptyDesc
          }
          action={
            !hasSearch && canManageClients
              ? {
                  label: t.clients.addFirstClient,
                  onClick: () => router.push("/clients/new"),
                  icon: Plus,
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
