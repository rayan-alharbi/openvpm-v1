"use client";

import { useTranslation } from "@/lib/i18n";

/**
 * First focusable element on every page. A client component so its label
 * follows the language the staff member picked, including after switching
 * language without a reload.
 */
export function SkipLink() {
  const { t } = useTranslation();
  return (
    <a
      href="#main-content"
      className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:start-4 focus:z-[100] focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground"
    >
      {t.nav.skipToContent}
    </a>
  );
}
