"use client";

import type { CSSProperties, ReactNode } from "react";
import { useState } from "react";
import { usePathname } from "next/navigation";
import { PawMark } from "@/components/brand/paw-mark";
import { trpc } from "@/lib/trpc";
import { hexToHslString, initials } from "@/lib/utils";
import { DEFAULT_PORTAL_BRAND_COLOR } from "@/lib/portal/branding";
import { useTranslation } from "@/lib/i18n";
import { LanguageSwitcher } from "@/components/layout/language-switcher";

type PortalThemeStyle = CSSProperties & {
  "--primary"?: string;
  "--ring"?: string;
};

export function PortalShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { t, locale } = useTranslation();
  const isAr = locale === "ar";
  const [signingOut, setSigningOut] = useState(false);
  const isAccessExchange = pathname.startsWith("/portal/access/");
  const client = trpc.portal.getClient.useQuery(
    {},
    {
      enabled: !isAccessExchange,
      retry: false,
      staleTime: 5 * 60 * 1000,
    },
  );
  const practice = client.data?.practice;
  const brandHsl = hexToHslString(
    practice?.brandColor ?? DEFAULT_PORTAL_BRAND_COLOR,
  );
  const themeStyle: PortalThemeStyle | undefined = brandHsl
    ? { "--primary": brandHsl, "--ring": brandHsl }
    : undefined;
  const practiceName = practice?.name ?? "OpenVPM";

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await fetch("/api/portal/session", { method: "DELETE" });
    } finally {
      window.location.replace("/");
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground" style={themeStyle}>
      <header className="sticky top-0 z-10 border-b border-border bg-card">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            {practice?.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={practice.logoUrl}
                alt={isAr ? `شعار ${practiceName}` : `${practiceName} logo`}
                className="h-10 w-10 shrink-0 rounded-lg border border-border bg-card object-contain p-0.5"
              />
            ) : practice ? (
              <span
                aria-hidden="true"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground"
              >
                {initials(practiceName) || "VP"}
              </span>
            ) : (
              <span
                aria-hidden="true"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground"
              >
                <PawMark className="h-5 w-5" />
              </span>
            )}
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-foreground">
                {practiceName}
              </p>
              <p className="text-sm font-medium text-primary">{t.portal.portalTitle ?? "Pet Portal"}</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <LanguageSwitcher variant="minimal" />
            {client.data ? (
              <button
                type="button"
                onClick={signOut}
                disabled={signingOut}
                className="shrink-0 text-sm font-medium text-muted-foreground hover:text-foreground disabled:opacity-60"
              >
                {signingOut ? t.common.loading : t.nav.logout}
              </button>
            ) : null}
          </div>
        </div>
      </header>
      <main id="main-content" className="mx-auto max-w-4xl px-4 py-6">
        {children}
      </main>
      <footer className="mt-12 border-t border-border">
        <div className="mx-auto max-w-4xl px-4 py-6 text-center text-sm text-muted-foreground">
          {isAr ? "مدعوم من OpenVPM" : "Powered by OpenVPM"}
          <span className="mx-2" aria-hidden="true">
            ·
          </span>
          <a
            href="/legal/privacy"
            className="underline-offset-2 hover:text-foreground hover:underline"
          >
            {isAr ? "الخصوصية" : "Privacy"}
          </a>
        </div>
      </footer>
    </div>
  );
}
