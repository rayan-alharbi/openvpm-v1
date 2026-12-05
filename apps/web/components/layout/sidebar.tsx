"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut, useSession } from "next-auth/react";
import { trpc } from "@/lib/trpc";
import { cn, initials } from "@/lib/utils";
import {
  ChevronLeft,
  ChevronRight,
  LogOut,
  Grid2X2,
  Pin,
  PinOff,
} from "lucide-react";
import {
  availableNavigation,
  CORE_PATHS,
  isUserRole,
  isNavigationActive,
  type NavigationItem,
} from "@/lib/navigation";
import { useSidebarPins } from "@/lib/use-sidebar-pins";
import { SidebarTools } from "./sidebar-tools";
import { BrandBadge } from "@/components/brand/paw-mark";
import { useTranslation } from "@/lib/i18n";
import { isValidRole, ROLE_LABELS_AR, ROLE_LABELS_EN } from "@/lib/roles-config";

type SidebarProps = {
  className?: string;
  collapsible?: boolean;
  onNavigate?: () => void;
  width?: "fixed" | "full";
};

export function Sidebar({
  className,
  collapsible = true,
  onNavigate,
  width = "fixed",
}: SidebarProps = {}) {
  const [collapsed, setCollapsed] = useState(false);
  const pathname = usePathname();
  const { t, dir } = useTranslation();
  const { data: session, status } = useSession();
  const role = isUserRole(session?.user?.role) ? session.user.role : undefined;
  const { data: branding } = trpc.settings.getBranding.useQuery();
  const isCollapsed = collapsible && collapsed;
  const canShowNav = status === "authenticated" && role !== undefined;

  function getLocalizedNavLabel(href: string, fallback: string): string {
    const map: Record<string, string | undefined> = {
      "/": t.nav.dashboard,
      "/pos": t.nav.pos ?? (dir === "rtl" ? "نقطة البيع" : fallback),
      "/patients": t.nav.patients,
      "/clients": t.nav.clients,
      "/farms": t.nav.farms,
      "/field-visits": t.nav.fieldVisits ?? fallback,
      "/schedule": t.nav.schedule,
      "/records": t.nav.records,
      "/lab-results": t.nav.labInbox,
      "/lab-orders": t.nav.labOrders,
      "/lab-reports": t.nav.labReports,
      "/catalog": t.nav.catalog,
      "/billing": t.nav.billing,
      "/inventory": t.nav.inventory,
      "/inbox": t.nav.inbox,
      "/recalls": t.nav.recalls,
      "/care-reminders": t.nav.careReminders,
      "/migration-archive": t.nav.importedHistory,
      "/whiteboard": t.nav.whiteboard,
      "/agent": t.nav.agent,
      "/controlled-substances": t.nav.controlledSubstances,
      "/reports": t.nav.reports,
      "/admin": t.nav.admin,
      "/settings": t.nav.settings,
      "/offline/field.html": t.nav.offlineField,
    };
    return map[href] ?? fallback;
  }

  const { data: unreadInbox } = trpc.communications.listConversations.useQuery(
    { inboxFilter: "unread", limit: 1, offset: 0 },
    {
      enabled: canShowNav,
      refetchInterval: 30000,
      retry: false,
    },
  );
  const { data: fieldPilot } = trpc.offlineField.availability.useQuery(
    undefined,
    {
      enabled: canShowNav && role === "admin",
      staleTime: 300_000,
      retry: false,
    },
  );
  const availableItems = canShowNav
    ? availableNavigation(role, fieldPilot?.enabled)
    : [];
  const coreItems = CORE_PATHS.flatMap((href) =>
    availableItems.filter((item) => item.href === href),
  );
  const toolItems = availableItems.filter(
    (item) => !CORE_PATHS.includes(item.href) && item.href !== "/settings",
  );
  const settingsItem = availableItems.find((item) => item.href === "/settings");
  const { pinned, togglePin, layout, setLayout } = useSidebarPins(
    session?.user?.practiceId,
    session?.user?.id,
  );
  const focused = layout === "focused";
  const pinnedItems = pinned.flatMap((href) =>
    toolItems.filter((item) => item.href === href),
  );
  const currentTool = toolItems.find(
    (item) =>
      !pinned.includes(item.href) && isNavigationActive(item.href, pathname),
  );
  const [toolsOpen, setToolsOpen] = useState(false);
  const unreadInboxCount = Math.max(0, Number(unreadInbox?.total ?? 0));
  const unreadInboxLabel =
    unreadInboxCount > 99 ? "99+" : String(unreadInboxCount);
  const unreadInboxAria = t.nav.unreadConversations.replace(
    "{count}",
    String(unreadInboxCount),
  );
  const labelFor = (item: NavigationItem) =>
    getLocalizedNavLabel(item.href, item.label);
  const sessionRole = session?.user?.role;
  const roleLabel = isValidRole(sessionRole)
    ? (dir === "rtl" ? ROLE_LABELS_AR : ROLE_LABELS_EN)[sessionRole]
    : (sessionRole as string | undefined)?.replace("_", " ");

  function navLink(item: NavigationItem) {
    const active = isNavigationActive(item.href, pathname);
    const label = labelFor(item);
    return (
      <Link
        href={item.href}
        data-tour={`nav-${item.href}`}
        aria-label={label}
        title={isCollapsed ? label : undefined}
        aria-current={active ? "page" : undefined}
        onClick={onNavigate}
        className={cn(
          "group flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          isCollapsed && "justify-center px-2",
          active
            ? "bg-primary/10 font-semibold text-primary"
            : "font-medium text-muted-foreground hover:bg-accent/80 hover:text-foreground",
        )}
      >
        <span className="relative shrink-0">
          <item.icon
            className={cn(
              "h-4 w-4 transition-colors",
              active ? "text-primary" : "text-muted-foreground group-hover:text-foreground",
            )}
            aria-hidden="true"
          />
          {isCollapsed && item.href === "/inbox" && unreadInboxCount > 0 && (
            <span
              aria-label={unreadInboxAria}
              className="absolute -end-1 -top-1 h-2.5 w-2.5 rounded-full bg-primary ring-2 ring-sidebar"
            />
          )}
        </span>
        {!isCollapsed && <span className="truncate">{label}</span>}
        {!isCollapsed && item.href === "/inbox" && unreadInboxCount > 0 && (
          <span
            aria-label={unreadInboxAria}
            className="ms-auto rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold leading-none text-primary-foreground tabular-data"
          >
            {unreadInboxLabel}
          </span>
        )}
      </Link>
    );
  }

  return (
    <aside
      className={cn(
        "flex h-dvh shrink-0 flex-col border-e border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200 ease-out",
        width === "full" ? "w-full" : isCollapsed ? "w-16" : "w-60",
        className,
      )}
    >
      {/* Brand Lockup */}
      <div
        className={cn(
          "flex h-14 shrink-0 items-center border-b border-sidebar-border px-3.5",
          isCollapsed && "justify-center px-2",
          // The mobile drawer overlays its close button on this row.
          width === "full" && "pe-12",
        )}
      >
        <Link
          href="/"
          className="flex min-w-0 items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {branding?.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={branding.logoUrl}
              alt={branding.name ?? "Practice logo"}
              className="h-8 w-8 shrink-0 rounded-lg object-cover ring-1 ring-border"
            />
          ) : (
            <BrandBadge className="h-8 w-8 shrink-0 shadow-sm" />
          )}
          {!isCollapsed && (
            <div className="min-w-0 leading-tight">
              <span
                dir="auto"
                className="block truncate text-start font-heading text-base font-semibold tracking-tight text-foreground"
              >
                {branding?.name || "OpenVPM"}
              </span>
              {branding?.name ? (
                <span className="block truncate text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  OpenVPM
                </span>
              ) : null}
            </div>
          )}
        </Link>
      </div>

      {/* Navigation */}
      <nav
        className="flex-1 overflow-y-auto px-2.5 py-3"
        role="navigation"
        aria-label={t.nav.mainNavigation}
      >
        <ul
          className="space-y-0.5"
          aria-label={focused ? t.nav.coreNavigation : t.nav.fullNavigation}
        >
          {(focused ? coreItems : availableItems).map((item) => (
            <li key={item.href}>{navLink(item)}</li>
          ))}
        </ul>
        {canShowNav && (
          <div className="mt-4 border-t border-sidebar-border pt-3">
            {focused && (
              <>
                {!isCollapsed && (
                  <p className="mb-1.5 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {t.nav.yourTools}
                  </p>
                )}
                <ul className="space-y-0.5" aria-label={t.nav.pinnedToolsLabel}>
                  {pinnedItems.map((item) => (
                    <li key={item.href} className="flex items-center gap-0.5">
                      {navLink(item)}
                      {!isCollapsed && (
                        <button
                          type="button"
                          onClick={() => togglePin(item.href)}
                          aria-label={t.nav.unpinTool.replace("{label}", labelFor(item))}
                          title={t.nav.unpinTool.replace("{label}", labelFor(item))}
                          className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
                {!isCollapsed && !pinnedItems.length && (
                  <p className="px-2.5 pb-2 text-xs leading-relaxed text-muted-foreground">
                    {t.nav.pinnedToolsEmpty}
                  </p>
                )}
                {currentTool && (
                  <div className="my-2" role="group" aria-label={t.nav.currentTool}>
                    {!isCollapsed && (
                      <p className="mb-1 px-2.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                        {t.nav.currentlyViewing}
                      </p>
                    )}
                    <div className="flex items-center gap-0.5">
                      {navLink(currentTool)}
                      {!isCollapsed && (
                        <button
                          type="button"
                          onClick={() => togglePin(currentTool.href)}
                          aria-label={t.nav.pinTool.replace("{label}", labelFor(currentTool))}
                          title={t.nav.pinTool.replace("{label}", labelFor(currentTool))}
                          className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
            <SidebarTools
              open={toolsOpen}
              onOpenChange={setToolsOpen}
              items={toolItems}
              pinned={pinned}
              layout={layout}
              onLayoutChange={setLayout}
              onTogglePin={togglePin}
              onNavigate={onNavigate}
              labelFor={labelFor}
            >
              <button
                type="button"
                aria-label={t.nav.allTools}
                title={isCollapsed ? t.nav.allTools : undefined}
                className={cn(
                  "mt-1 flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px] font-medium text-muted-foreground transition-colors hover:bg-accent/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isCollapsed && "justify-center px-2",
                )}
              >
                <Grid2X2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                {!isCollapsed && (
                  <>
                    <span>{t.nav.allTools}</span>
                    <ChevronRight
                      className="ms-auto h-3.5 w-3.5 rtl:rotate-180"
                      aria-hidden="true"
                    />
                  </>
                )}
              </button>
            </SidebarTools>
          </div>
        )}
      </nav>

      {focused && settingsItem && (
        <div className="border-t border-sidebar-border px-2.5 py-2">
          {navLink(settingsItem)}
        </div>
      )}

      {/* User & Collapse */}
      <div className="border-t border-sidebar-border p-2.5">
        {session?.user && !isCollapsed && (
          <div className="mb-1.5 flex items-center gap-2.5 rounded-lg border border-border/70 bg-background/70 px-2.5 py-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/12 text-xs font-semibold text-primary">
              {initials(session.user.name ?? "U")}
            </div>
            <div className="min-w-0 flex-1">
              <p
                dir="auto"
                className="truncate text-start text-xs font-semibold text-foreground"
              >
                {session.user.name}
              </p>
              <p className="truncate text-[11px] text-muted-foreground">
                {roleLabel}
              </p>
            </div>
            <button
              type="button"
              onClick={() => signOut({ callbackUrl: "/login" })}
              aria-label={t.nav.logout}
              title={t.nav.logout}
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <LogOut className="h-4 w-4 rtl:rotate-180" />
            </button>
          </div>
        )}
        {collapsible && (
          <button
            type="button"
            onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? t.nav.expandSidebar : t.nav.collapseSidebar}
            className="flex w-full items-center justify-center gap-2 rounded-lg p-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4 rtl:rotate-180" />
            ) : (
              <>
                <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
                <span>{t.nav.collapse}</span>
              </>
            )}
          </button>
        )}
      </div>
    </aside>
  );
}
