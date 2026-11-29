"use client";

import { useOptionalLocale } from "@/lib/i18n";

/**
 * Bilingual text for server-rendered shells (layouts) on the public, no-login
 * pages. Follows the UI language without needing a page-level hook and keeps
 * working (in English) outside the i18n provider.
 */
export function LocalizedText({ en, ar }: { en: string; ar: string }) {
  const locale = useOptionalLocale();
  return <>{locale === "ar" ? ar : en}</>;
}

/** Renders its children only when the UI language is Arabic. */
export function ArabicOnly({ children }: { children: React.ReactNode }) {
  const locale = useOptionalLocale();
  return locale === "ar" ? <>{children}</> : null;
}
