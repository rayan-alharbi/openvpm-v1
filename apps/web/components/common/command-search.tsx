"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { Command } from "cmdk";
import {
  PawPrint,
  Users,
  Calendar,
  FileText,
  X,
  Search,
  Package,
  DollarSign,
  BarChart3,
  Settings,
  Clipboard,
  Mail,
  Loader2,
  AlertCircle,
  Syringe,
  FlaskConical,
  BellRing,
  Archive,
  Tractor,
  Building2,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { PATIENT_SPECIES_EMOJI } from "@/lib/patients/species";
import { useTranslation, Bdi } from "@/lib/i18n";
import { Badge } from "@/components/ui/badge";

const speciesEmoji: Record<string, string> = PATIENT_SPECIES_EMOJI;

type UserRole =
  | "admin"
  | "veterinarian"
  | "technician"
  | "front_desk"
  | "viewer";

type CommandItemConfig = {
  label: string;
  href: string;
  Icon: React.ElementType;
  roles: UserRole[];
};

const allRoles: UserRole[] = [
  "admin",
  "veterinarian",
  "technician",
  "front_desk",
  "viewer",
];

const navigationItems: CommandItemConfig[] = [
  { label: "Dashboard", href: "/", Icon: BarChart3, roles: allRoles },
  { label: "Patients", href: "/patients", Icon: PawPrint, roles: allRoles },
  { label: "Clients", href: "/clients", Icon: Users, roles: allRoles },
  {
    label: "Livestock & Herds",
    href: "/farms",
    Icon: Tractor,
    roles: allRoles,
  },
  { label: "Schedule", href: "/schedule", Icon: Calendar, roles: allRoles },
  {
    label: "Whiteboard",
    href: "/whiteboard",
    Icon: Clipboard,
    roles: allRoles,
  },
  { label: "Records", href: "/records", Icon: FileText, roles: allRoles },
  {
    label: "Lab Inbox",
    href: "/lab-results",
    Icon: FlaskConical,
    roles: ["admin", "veterinarian", "technician", "front_desk", "viewer"],
  },
  { label: "Billing", href: "/billing", Icon: DollarSign, roles: allRoles },
  { label: "Inventory", href: "/inventory", Icon: Package, roles: allRoles },
  { label: "Inbox", href: "/inbox", Icon: Mail, roles: allRoles },
  {
    label: "Vaccination Recalls",
    href: "/recalls",
    Icon: Syringe,
    roles: ["admin", "veterinarian", "front_desk"],
  },
  {
    label: "Care Reminders",
    href: "/care-reminders",
    Icon: BellRing,
    roles: allRoles,
  },
  {
    label: "Imported History",
    href: "/migration-archive",
    Icon: Archive,
    roles: allRoles,
  },
  { label: "Settings", href: "/settings", Icon: Settings, roles: ["admin"] },
];

const quickActionItems: CommandItemConfig[] = [
  {
    label: "New Client",
    href: "/clients/new",
    Icon: Users,
    roles: ["admin", "veterinarian", "technician", "front_desk"],
  },
  {
    label: "New Patient",
    href: "/patients/new",
    Icon: PawPrint,
    roles: ["admin", "veterinarian", "technician", "front_desk"],
  },
  {
    label: "New Invoice",
    href: "/billing/new",
    Icon: DollarSign,
    roles: ["admin", "front_desk"],
  },
  {
    label: "New Holding",
    href: "/farms?action=new-holding",
    Icon: Building2,
    roles: ["admin", "veterinarian", "technician", "front_desk"],
  },
  {
    label: "New Herd",
    href: "/farms?action=new-herd",
    Icon: Tractor,
    roles: ["admin", "veterinarian", "technician", "front_desk"],
  },
];

function isUserRole(role?: string | null): role is UserRole {
  return allRoles.includes(role as UserRole);
}

export function CommandSearch({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const { data: session, status } = useSession();
  const role = isUserRole(session?.user?.role) ? session.user.role : undefined;
  const canUseCommandSearch = status === "authenticated" && role !== undefined;
  const [search, setSearch] = useState("");

  const debouncedSearch = useDebounce(search, 200);
  const hasQuery = debouncedSearch.trim().length >= 1;

  const navLabelMap: Record<string, string> = {
    "/": t.nav.dashboard,
    "/patients": t.nav.patients,
    "/clients": t.nav.clients,
    "/farms": t.nav.farms,
    "/schedule": t.nav.schedule,
    "/whiteboard": t.nav.whiteboard,
    "/records": t.nav.records,
    "/lab-results": t.nav.labInbox,
    "/billing": t.nav.billing,
    "/inventory": t.nav.inventory,
    "/inbox": t.nav.inbox,
    "/recalls": t.nav.recalls,
    "/care-reminders": t.nav.careReminders,
    "/migration-archive": t.nav.importedHistory,
    "/settings": t.nav.settings,
  };

  const quickActionLabelMap: Record<string, string> = {
    "/clients/new": t.nav.newClient,
    "/patients/new": t.nav.newPatient,
    "/billing/new": t.nav.newInvoice,
    "/farms?action=new-holding": t.farms.actions.addHolding,
    "/farms?action=new-herd": t.farms.actions.addHerd,
  };

  const patients = trpc.patients.search.useQuery(
    { query: debouncedSearch },
    { enabled: open && hasQuery && canUseCommandSearch },
  );

  const clients = trpc.clients.search.useQuery(
    { query: debouncedSearch },
    { enabled: open && hasQuery && canUseCommandSearch },
  );

  const herdsSearch = trpc.herds.search.useQuery(
    { query: debouncedSearch },
    { enabled: open && hasQuery && canUseCommandSearch },
  );

  const checkingSearchAccess = hasQuery && status === "loading";
  const isSearching =
    hasQuery &&
    (checkingSearchAccess ||
      (canUseCommandSearch &&
        (patients.isFetching || clients.isFetching || herdsSearch.isFetching)));
  const searchAccessUnavailable =
    hasQuery && !checkingSearchAccess && !canUseCommandSearch;
  const searchUnavailable =
    hasQuery &&
    canUseCommandSearch &&
    !isSearching &&
    (Boolean(patients.error) ||
      Boolean(clients.error) ||
      Boolean(herdsSearch.error) ||
      !patients.data ||
      !clients.data);
  const visibleNavigationItems =
    status === "authenticated" && role !== undefined
      ? navigationItems.filter((item) => item.roles.includes(role))
      : [];
  const visibleQuickActionItems =
    status === "authenticated" && role !== undefined
      ? quickActionItems.filter((item) => item.roles.includes(role))
      : [];

  useEffect(() => {
    if (!open) setSearch("");
  }, [open]);

  function navigate(path: string) {
    onClose();
    router.push(path);
  }

  if (!open) return null;

  const patientResults =
    searchUnavailable || !patients.data ? [] : patients.data;
  const clientResults = searchUnavailable || !clients.data ? [] : clients.data;
  const holdingResults =
    searchUnavailable || !herdsSearch.data?.holdings
      ? []
      : herdsSearch.data.holdings;
  const herdResults =
    searchUnavailable || !herdsSearch.data?.herds
      ? []
      : herdsSearch.data.herds;
  const hasResults =
    patientResults.length > 0 ||
    clientResults.length > 0 ||
    holdingResults.length > 0 ||
    herdResults.length > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[20vh]"
      role="dialog"
      aria-label={t.search.searchModalTitle}
      aria-modal="true"
    >
      <div className="fixed inset-0 bg-black/50" onClick={onClose} />
      <div className="relative mx-4 w-full max-w-2xl rounded-lg border border-border bg-background shadow-elevated">
        <Command className="flex flex-col" shouldFilter={!hasQuery}>
          <div className="flex items-center border-b border-border px-3">
            {isSearching ? (
              <Loader2 className="me-2 h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
            ) : (
              <Search className="me-2 h-4 w-4 shrink-0 text-muted-foreground" />
            )}
            <Command.Input
              value={search}
              onValueChange={setSearch}
              placeholder={t.search.searchPlaceholderExtended}
              className="flex h-11 w-full bg-transparent py-3 text-sm outline-none placeholder:text-muted-foreground"
            />
            <button
              onClick={onClose}
              className="rounded-md p-1 text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <Command.List className="max-h-80 overflow-y-auto p-2">
            {searchUnavailable && (
              <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                <AlertCircle className="mx-auto mb-2 h-5 w-5 text-destructive" />
                <p className="font-medium text-foreground">
                  {t.search.unableToLoadResults}
                </p>
                <p className="mt-1">
                  Retry before deciding this client or patient is missing.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    void patients.refetch();
                    void clients.refetch();
                    void herdsSearch.refetch();
                  }}
                  className="mt-3 rounded-md border border-input px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
                >
                  {t.search.retrySearch}
                </button>
              </div>
            )}

            {searchAccessUnavailable && (
              <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                <AlertCircle className="mx-auto mb-2 h-5 w-5 text-destructive" />
                <p className="font-medium text-foreground">
                  {t.search.unableToConfirmAccess}
                </p>
                <p className="mt-1">
                  Close and reopen search after your session is ready.
                </p>
              </div>
            )}

            {hasQuery &&
              !isSearching &&
              !searchAccessUnavailable &&
              !searchUnavailable &&
              !hasResults && (
                <Command.Empty className="px-3 py-6 text-center text-sm text-muted-foreground">
                  {t.search.noResults}
                </Command.Empty>
              )}

            {/* Live search results: Patients */}
            {hasQuery && !searchUnavailable && patientResults.length > 0 && (
              <Command.Group
                heading={t.search.patientsHeading}
                className="mb-2 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                {patientResults.map((patient) => (
                  <Command.Item
                    key={patient.id}
                    value={`patient-${patient.id}`}
                    onSelect={() => navigate(`/patients/${patient.id}`)}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm aria-selected:bg-accent"
                  >
                    <span className="text-base">
                      {speciesEmoji[patient.species ?? "other"] ??
                        "\uD83D\uDC3E"}
                    </span>
                    <span className="font-medium">{patient.name}</span>
                    {patient.breed && (
                      <span className="text-muted-foreground">
                        {patient.breed}
                      </span>
                    )}
                    {(patient.clientFirstName || patient.clientLastName) && (
                      <span className="text-muted-foreground">
                        {t.search.ownerLabel}{" "}
                        {[patient.clientFirstName, patient.clientLastName]
                          .filter(Boolean)
                          .join(" ")}
                      </span>
                    )}
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {/* Live search results: Clients */}
            {hasQuery && !searchUnavailable && clientResults.length > 0 && (
              <Command.Group
                heading={t.search.clientsHeading}
                className="mb-2 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                {clientResults.map((client) => (
                  <Command.Item
                    key={client.id}
                    value={`client-${client.id}`}
                    onSelect={() => navigate(`/clients/${client.id}`)}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm aria-selected:bg-accent"
                  >
                    <Users className="h-4 w-4 text-muted-foreground" />
                    <span className="font-medium">
                      {client.firstName} {client.lastName}
                    </span>
                    {client.email && (
                      <span className="text-muted-foreground">
                        {client.email}
                      </span>
                    )}
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {/* Live search results: Holdings / Farms */}
            {hasQuery && !searchUnavailable && holdingResults.length > 0 && (
              <Command.Group
                heading={t.search.holdingsHeading}
                className="mb-2 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                {holdingResults.map((holding) => (
                  <Command.Item
                    key={`holding-${holding.id}`}
                    value={`holding-${holding.id}-${holding.name}-${holding.holdingNumber}`}
                    onSelect={() =>
                      navigate(
                        `/farms?holdingId=${holding.id}&breederId=${holding.clientId}`,
                      )
                    }
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm aria-selected:bg-accent"
                  >
                    <Building2 className="h-4 w-4 text-primary shrink-0" />
                    <div className="flex flex-col min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-foreground">
                          {holding.name}
                        </span>
                        <Badge
                          variant="outline"
                          className="font-mono text-[10px] px-1.5 py-0"
                        >
                          <Bdi>{holding.holdingNumber}</Bdi>
                        </Badge>
                      </div>
                      <span className="text-xs text-muted-foreground truncate">
                        {holding.city}، {holding.region}
                        {holding.clientFirstName
                          ? ` • ${holding.clientFirstName} ${holding.clientLastName}`
                          : ""}
                      </span>
                    </div>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {/* Live search results: Herds */}
            {hasQuery && !searchUnavailable && herdResults.length > 0 && (
              <Command.Group
                heading={t.search.herdsHeading}
                className="mb-2 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                {herdResults.map((herd) => (
                  <Command.Item
                    key={`herd-${herd.id}`}
                    value={`herd-${herd.id}-${herd.name}-${herd.species}`}
                    onSelect={() =>
                      navigate(
                        `/farms?herdId=${herd.id}&holdingId=${herd.holdingId}&breederId=${herd.clientId}`,
                      )
                    }
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm aria-selected:bg-accent"
                  >
                    <Tractor className="h-4 w-4 text-emerald-600 shrink-0" />
                    <div className="flex flex-col min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-foreground">
                          {herd.name}
                        </span>
                        <Badge
                          variant="secondary"
                          className="text-[10px] px-1.5 py-0"
                        >
                          {herd.currentCount ?? 0} {t.farms.badges.headCount}
                        </Badge>
                      </div>
                      <span className="text-xs text-muted-foreground truncate">
                        {herd.holdingName ? `${herd.holdingName} • ` : ""}
                        {herd.clientFirstName
                          ? `${herd.clientFirstName} ${herd.clientLastName}`
                          : ""}
                      </span>
                    </div>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {/* Navigation (shown when no search query) */}
            {!hasQuery && visibleNavigationItems.length > 0 && (
              <Command.Group
                heading={t.search.navigation}
                className="mb-2 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                {visibleNavigationItems.map(({ label, href, Icon }) => (
                  <Command.Item
                    key={href}
                    onSelect={() => navigate(href)}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm aria-selected:bg-accent"
                  >
                    <Icon className="h-4 w-4" />
                    {navLabelMap[href] ?? label}
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {!hasQuery && visibleQuickActionItems.length > 0 && (
              <Command.Group
                heading={t.search.quickActions}
                className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                {visibleQuickActionItems.map(({ label, href, Icon }) => (
                  <Command.Item
                    key={href}
                    onSelect={() => navigate(href)}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm aria-selected:bg-accent"
                  >
                    <Icon className="h-4 w-4" />
                    {quickActionLabelMap[href] ?? label}
                  </Command.Item>
                ))}
              </Command.Group>
            )}
          </Command.List>
        </Command>
      </div>
    </div>
  );
}

function useDebounce<T>(value: T, delay: number): T {
  const [debouncedValue, setDebouncedValue] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedValue(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);

  return debouncedValue;
}
