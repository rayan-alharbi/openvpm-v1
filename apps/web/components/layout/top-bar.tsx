"use client";

import { useState, useRef, useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  Search,
  Plus,
  Users,
  PawPrint,
  Calendar,
  Receipt,
  Menu,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { TrialBadge } from "@/components/layout/trial-badge";
import { useTranslation } from "@/lib/i18n";
import { LanguageSwitcher } from "@/components/layout/language-switcher";

const routeLabels: Record<string, string> = {
  "/": "Dashboard",
  "/pos": "Point of Sale",
  "/patients": "Patients",
  "/clients": "Clients",
  "/farms": "Livestock & Herds",
  "/field-visits": "Field Visits",
  "/schedule": "Schedule",
  "/records": "Records",
  "/lab-results": "Lab Inbox",
  "/lab-orders": "Lab Orders",
  "/lab-reports": "Lab Reports",
  "/catalog": "Service Catalog",
  "/billing": "Billing",
  "/inventory": "Inventory",
  "/inbox": "Inbox",
  "/recalls": "Vaccination Recalls",
  "/care-reminders": "Care Reminders",
  "/migration-archive": "Imported History",
  "/whiteboard": "Whiteboard",
  "/agent": "Agent",
  "/controlled-substances": "Controlled Substances",
  "/reports": "Reports",
  "/admin": "Practice Admin",
  "/settings": "Settings",
};

const routeKeys: Record<string, string> = {
  "/": "dashboard",
  "/pos": "pos",
  "/patients": "patients",
  "/clients": "clients",
  "/farms": "farms",
  "/field-visits": "fieldVisits",
  "/schedule": "schedule",
  "/records": "records",
  "/lab-results": "labInbox",
  "/lab-orders": "labOrders",
  "/lab-reports": "labReports",
  "/catalog": "catalog",
  "/billing": "billing",
  "/inventory": "inventory",
  "/inbox": "inbox",
  "/recalls": "recalls",
  "/care-reminders": "careReminders",
  "/migration-archive": "importedHistory",
  "/whiteboard": "whiteboard",
  "/agent": "agent",
  "/controlled-substances": "controlledSubstances",
  "/reports": "reports",
  "/admin": "admin",
  "/settings": "settings",
};

type UserRole =
  | "admin"
  | "veterinarian"
  | "technician"
  | "front_desk"
  | "viewer";

type NewAction = {
  label: string;
  href: string;
  Icon: React.ElementType;
  roles: UserRole[];
};

const NEW_ACTIONS: NewAction[] = [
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
    label: "New Appointment",
    href: "/schedule",
    Icon: Calendar,
    roles: ["admin", "veterinarian", "front_desk"],
  },
  {
    label: "New Invoice",
    href: "/billing/new",
    Icon: Receipt,
    roles: ["admin", "front_desk"],
  },
];

const noopSubscribe = () => () => {};

/** "⌘K" on Apple platforms, "Ctrl K" elsewhere (the shortcut accepts both keys). */
function useShortcutHint() {
  return useSyncExternalStore(
    noopSubscribe,
    () =>
      /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
        ? "⌘K"
        : "Ctrl K",
    () => "⌘K",
  );
}

export function TopBar({
  onMenuOpen,
  onSearchOpen,
}: {
  onMenuOpen?: () => void;
  onSearchOpen?: () => void;
}) {
  const pathname = usePathname();
  const basePath = "/" + (pathname.split("/")[1] ?? "");
  const { t, locale } = useTranslation();
  const isAr = locale === "ar";
  const routeKey = routeKeys[basePath] as keyof typeof t.nav | undefined;
  const label =
    (routeKey && routeKey in t.nav ? t.nav[routeKey] : undefined) ??
    routeLabels[basePath] ??
    "OpenVPM";
  const { data: session } = useSession();
  const role = session?.user?.role as UserRole | undefined;
  const availableNewActions = role
    ? NEW_ACTIONS.filter((action) => action.roles.includes(role))
    : [];

  const shortcutHint = useShortcutHint();
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const newMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!newMenuOpen) return;
    function handleClickOutside(e: MouseEvent) {
      if (
        newMenuRef.current &&
        !newMenuRef.current.contains(e.target as Node)
      ) {
        setNewMenuOpen(false);
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") setNewMenuOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [newMenuOpen]);

  const getActionLabel = (href: string) => {
    switch (href) {
      case "/clients/new":
        return t.nav.newClient;
      case "/patients/new":
        return t.nav.newPatient;
      case "/schedule":
        return t.nav.newAppointment;
      case "/billing/new":
        return t.nav.newInvoice;
      default:
        return t.nav.newAction;
    }
  };

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border/90 bg-background/95 px-3 backdrop-blur-sm sm:px-6">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onMenuOpen}
          aria-label={isAr ? "فتح قائمة التنقل" : "Open navigation"}
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>
        <h1 className="truncate font-heading text-base font-semibold tracking-tight text-foreground sm:text-lg">
          {label}
        </h1>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <LanguageSwitcher variant="minimal" />

        {/* Below sm the pill would crush the page title into one character. */}
        <div className="hidden sm:block">
          <TrialBadge />
        </div>

        <button
          type="button"
          onClick={onSearchOpen}
          aria-label={isAr ? "فتح البحث" : "Open search"}
          className="flex h-9 items-center gap-2 rounded-lg border border-input bg-surface/60 px-2.5 text-sm text-muted-foreground transition-all duration-150 hover:border-foreground/25 hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-64 sm:px-3 md:w-72"
        >
          <Search className="h-4 w-4 shrink-0" />
          <span className="hidden sm:inline">{t.search.placeholder}</span>
          <kbd
            dir="ltr"
            className="ms-auto hidden rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground md:inline"
          >
            {shortcutHint}
          </kbd>
        </button>

        {availableNewActions.length > 0 && (
          <div className="relative" ref={newMenuRef}>
            <Button
              size="sm"
              className="gap-1.5"
              onClick={() => setNewMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={newMenuOpen}
              aria-label={t.nav.newAction}
            >
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">{t.nav.newAction}</span>
            </Button>
            {newMenuOpen && (
              <div
                role="menu"
                className="absolute end-0 top-full z-50 mt-1.5 w-56 overflow-hidden rounded-xl border border-border bg-popover p-1.5 shadow-popover animate-in fade-in-0 zoom-in-95 duration-150"
              >
                {availableNewActions.map(({ href, Icon }) => (
                  <Link
                    key={href}
                    href={href}
                    role="menuitem"
                    onClick={() => setNewMenuOpen(false)}
                    className="group flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground transition-colors group-hover:bg-primary/10 group-hover:text-primary">
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                    <span className="truncate">{getActionLabel(href)}</span>
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
