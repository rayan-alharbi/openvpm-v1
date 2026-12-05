"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import * as Dialog from "@radix-ui/react-dialog";
import { Pin, PinOff, Search, X } from "lucide-react";
import { NAV_DESCRIPTIONS_AR, type NavigationItem } from "@/lib/navigation";
import type { SidebarLayout } from "@/lib/sidebar-pins";
import { useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export function SidebarTools({
  children,
  open,
  onOpenChange,
  items,
  pinned,
  layout,
  onLayoutChange,
  onTogglePin,
  onNavigate,
  labelFor,
}: {
  children: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: NavigationItem[];
  pinned: string[];
  layout: SidebarLayout;
  onLayoutChange: (layout: SidebarLayout) => void;
  onTogglePin: (href: string) => void;
  onNavigate?: () => void;
  /** Localised tool name; defaults to the English navigation label. */
  labelFor?: (item: NavigationItem) => string;
}) {
  const { t, locale } = useTranslation();
  const isAr = locale === "ar";
  const [query, setQuery] = useState("");
  const nameOf = (item: NavigationItem) => labelFor?.(item) ?? item.label;
  const describe = (item: NavigationItem) =>
    (isAr ? NAV_DESCRIPTIONS_AR[item.href] : undefined) ?? item.description;
  const terms = query.trim().toLocaleLowerCase().split(/\s+/);
  // Match the localised text and the English name, so a search in either
  // language finds the tool.
  const filtered = items.filter((item) => {
    const text =
      `${nameOf(item)} ${describe(item)} ${item.label}`.toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  });
  const navigate = () => {
    onOpenChange(false);
    onNavigate?.();
  };
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        onOpenChange(value);
        if (value) setQuery("");
      }}
    >
      <Dialog.Trigger asChild>{children}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-slate-950/50 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-background p-4 shadow-popover sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="font-heading text-xl font-semibold">
                {t.nav.toolsTitle}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                {t.nav.toolsDescription}
              </Dialog.Description>
            </div>
            <Dialog.Close
              className="rounded-md p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={t.nav.closeTools}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Dialog.Close>
          </div>
          <fieldset className="mt-4 shrink-0">
            <legend className="mb-2 text-xs font-medium text-muted-foreground">
              {t.nav.sidebarLayout}
            </legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(
                [
                  [
                    "full",
                    t.nav.fullNavigation,
                    t.nav.fullNavigationHint,
                  ],
                  [
                    "focused",
                    t.nav.focusedNavigation,
                    t.nav.focusedNavigationHint,
                  ],
                ] as const
              ).map(([value, label, description]) => (
                <label
                  key={value}
                  className={cn(
                    "flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors focus-within:ring-2 focus-within:ring-ring",
                    layout === value
                      ? "border-primary bg-primary/5"
                      : "border-border hover:border-foreground/20",
                  )}
                >
                  <input
                    type="radio"
                    name="sidebar-layout"
                    value={value}
                    checked={layout === value}
                    onChange={() => onLayoutChange(value)}
                    aria-label={label}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-foreground">
                      {label}
                    </span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                      {description}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="my-4 flex shrink-0 items-center gap-2 rounded-lg border border-input bg-surface/50 px-3 focus-within:border-primary focus-within:bg-background focus-within:ring-2 focus-within:ring-ring/25">
            <Search
              className="h-4 w-4 text-muted-foreground"
              aria-hidden="true"
            />
            <span className="sr-only">{t.nav.searchToolsLabel}</span>
            <input
              autoFocus
              className="min-w-0 flex-1 bg-transparent py-2.5 text-sm outline-none placeholder:text-muted-foreground"
              placeholder={t.nav.searchTools}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <ul
            className="min-h-0 flex-1 space-y-1 overflow-y-auto"
            aria-label={t.nav.availableTools}
          >
            {filtered.map((item) => {
              const isPinned = pinned.includes(item.href);
              const name = nameOf(item);
              const content = (
                <>
                  <span className="rounded-lg bg-primary/10 p-2.5 text-primary">
                    <item.icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-foreground">
                      {name}
                    </span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                      {describe(item)}
                    </span>
                  </span>
                </>
              );
              const props = {
                className:
                  "flex min-w-0 flex-1 items-center gap-3 rounded-lg p-2 transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                onClick: navigate,
                "aria-label": t.nav.openTool.replace("{label}", name),
              };
              const pinLabel = (
                isPinned ? t.nav.unpinTool : t.nav.pinTool
              ).replace("{label}", name);
              return (
                <li
                  key={item.href}
                  className="flex items-center gap-2 rounded-lg border border-transparent p-1 transition-colors hover:border-border"
                >
                  {item.href.startsWith("/offline/") ? (
                    <a href={item.href} {...props}>
                      {content}
                    </a>
                  ) : (
                    <Link href={item.href} {...props}>
                      {content}
                    </Link>
                  )}
                  <button
                    type="button"
                    onClick={() => onTogglePin(item.href)}
                    aria-pressed={isPinned}
                    aria-label={pinLabel}
                    title={pinLabel}
                    className={cn(
                      "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isPinned
                        ? "border-primary/25 bg-primary/10 text-primary hover:bg-primary/15"
                        : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    {isPinned ? (
                      <PinOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Pin className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          {!filtered.length && (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t.nav.noToolsMatch}
            </p>
          )}
          <p className="mt-4 shrink-0 border-t border-border pt-3 text-xs text-muted-foreground">
            {t.nav.toolsFootnote}
          </p>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
