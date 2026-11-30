"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { X } from "lucide-react";
import { Sidebar } from "@/components/layout/sidebar";
import { TopBar } from "@/components/layout/top-bar";
import { CommandSearch } from "@/components/common/command-search";
import { ErrorBoundary } from "@/components/common/error-boundary";
import { TourProvider } from "@/components/tour/tour-provider";
import { OnboardingJourneyProvider } from "@/components/onboarding/journey-overlay";
import { WelcomeProvider } from "@/components/welcome/welcome-provider";
import { PendingLogoUpload } from "@/components/build/pending-logo-upload";
import { BrandTheme } from "@/components/brand/brand-theme";
import { VerifyEmailBanner } from "@/components/layout/verify-email-banner";
import { DemoConversionBar } from "@/components/demo/demo-conversion-bar";
import { DemoFunnelTracker } from "@/components/demo/demo-funnel-tracker";
import { RecoveryReviewBanner } from "@/components/layout/recovery-review-banner";
import { useTranslation } from "@/lib/i18n";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const mobileNavCloseRef = useRef<HTMLButtonElement | null>(null);

  // Move focus into the mobile navigation dialog when it opens, and hand it
  // back to the element that opened it (the menu button) when it closes.
  useEffect(() => {
    if (!mobileNavOpen) return;
    const opener = document.activeElement as HTMLElement | null;
    mobileNavCloseRef.current?.focus();
    return () => opener?.focus?.();
  }, [mobileNavOpen]);

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    // e.key is "ن" on an Arabic layout and "K" with Caps Lock; e.code is the
    // physical key, so the shortcut works whichever layout is active.
    if (
      (e.metaKey || e.ctrlKey) &&
      (e.code === "KeyK" || e.key.toLowerCase() === "k")
    ) {
      e.preventDefault();
      setSearchOpen((prev) => !prev);
    }
    if (e.key === "Escape") {
      setSearchOpen(false);
      setMobileNavOpen(false);
    }
  }, []);

  useEffect(() => {
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  return (
    <TourProvider>
      <OnboardingJourneyProvider>
        <WelcomeProvider>
          <PendingLogoUpload />
          <div className="flex h-screen overflow-hidden bg-surface">
            <Sidebar className="hidden lg:flex" />
            {mobileNavOpen && (
              <div
                role="dialog"
                aria-modal="true"
                aria-label={isAr ? "التنقل الرئيسي" : "Main navigation"}
                className="fixed inset-0 z-50 lg:hidden"
              >
                <button
                  type="button"
                  aria-label={isAr ? "إغلاق قائمة التنقل" : "Close navigation"}
                  className="absolute inset-0 bg-slate-950/45 backdrop-blur-[2px] animate-in fade-in-0 duration-150"
                  onClick={() => setMobileNavOpen(false)}
                />
                <div className="relative flex h-full w-72 max-w-[85vw] border-e border-sidebar-border bg-sidebar shadow-popover animate-in fade-in-0 duration-150">
                  <Sidebar
                    className="h-full border-e-0"
                    collapsible={false}
                    onNavigate={() => setMobileNavOpen(false)}
                    width="full"
                  />
                  <button
                    ref={mobileNavCloseRef}
                    type="button"
                    aria-label={isAr ? "إغلاق قائمة التنقل" : "Close navigation"}
                    className="absolute end-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => setMobileNavOpen(false)}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}
            <div className="flex min-w-0 w-full max-w-full flex-1 flex-col overflow-hidden">
              <TopBar
                onMenuOpen={() => setMobileNavOpen(true)}
                onSearchOpen={() => setSearchOpen(true)}
              />
              <DemoConversionBar />
              <DemoFunnelTracker />
              <VerifyEmailBanner />
              <RecoveryReviewBanner />
              <main
                id="main-content"
                className="min-w-0 w-full max-w-full flex-1 overflow-x-hidden overflow-y-auto bg-surface p-4 sm:p-6"
              >
                <ErrorBoundary>{children}</ErrorBoundary>
              </main>
            </div>
            <CommandSearch
              open={searchOpen}
              onClose={() => setSearchOpen(false)}
            />
          </div>
        </WelcomeProvider>
      </OnboardingJourneyProvider>
      <BrandTheme />
    </TourProvider>
  );
}
