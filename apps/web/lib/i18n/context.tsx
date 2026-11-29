"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { Dictionary, Direction, Locale, PluralCategory, PluralForms } from "./types";
import { en } from "./dictionaries/en";
import { ar } from "./dictionaries/ar";
import { formatPlural, getPluralCategory } from "./plural";

export const LOCALE_COOKIE_NAME = "openvpm_locale";
export const LOCALE_STORAGE_KEY = "openvpm_locale";

export type TranslateFunction = ((
  path: string,
  params?: Record<string, string | number>,
) => string) &
  Dictionary;

export interface I18nContextValue {
  locale: Locale;
  direction: Direction;
  dir: Direction;
  isRtl: boolean;
  setLocale: (locale: Locale) => void;
  t: TranslateFunction;
  tPlural: (
    count: number,
    forms: PluralForms,
    options?: { formatNumber?: boolean }
  ) => string;
  getPluralCategory: (count: number) => PluralCategory;
  dict: Dictionary;
}

const dictionaries: Record<Locale, Dictionary> = {
  en,
  ar,
};

const I18nContext = createContext<I18nContextValue | null>(null);

function getNestedValue(obj: unknown, path: string): string | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  const parts = path.split(".");
  let current: unknown = obj;
  for (const part of parts) {
    if (current == null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : undefined;
}

export function I18nProvider({
  children,
  initialLocale = "en",
}: {
  children: React.ReactNode;
  initialLocale?: Locale;
}) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);

  // Sync with localStorage on client mount if available and different
  useEffect(() => {
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
        if ((stored === "ar" || stored === "en") && stored !== locale) {
          setLocaleState(stored);
        }
      }
    } catch {
      // LocalStorage might be restricted
    }
  }, []);

  const setLocale = useCallback((newLocale: Locale) => {
    setLocaleState(newLocale);
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, newLocale);
      }
    } catch {}

    try {
      if (typeof document !== "undefined") {
        const secureAttr = window.location.protocol === "https:" ? "; Secure" : "";
        document.cookie = `${LOCALE_COOKIE_NAME}=${newLocale}; path=/; max-age=31536000; SameSite=Lax${secureAttr}`;
        document.documentElement.lang = newLocale;
        document.documentElement.dir = newLocale === "ar" ? "rtl" : "ltr";
      }
    } catch {}
  }, []);

  // Sync documentElement attributes when locale changes
  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale;
      document.documentElement.dir = locale === "ar" ? "rtl" : "ltr";
    }
  }, [locale]);

  const dict = dictionaries[locale] ?? dictionaries.en;
  const direction: Direction = locale === "ar" ? "rtl" : "ltr";
  const isRtl = direction === "rtl";

  const t = useCallback(
    (path: string, params?: Record<string, string | number>): string => {
      let message = getNestedValue(dict, path);
      if (message === undefined) {
        // Fallback to English dictionary
        message = getNestedValue(dictionaries.en, path) ?? path;
      }
      if (params) {
        for (const [paramKey, paramVal] of Object.entries(params)) {
          message = message.replace(
            new RegExp(`\\{${paramKey}\\}`, "g"),
            String(paramVal)
          );
        }
      }
      return message;
    },
    [dict]
  );

  const tPlural = useCallback(
    (
      count: number,
      forms: PluralForms,
      options?: { formatNumber?: boolean }
    ): string => {
      return formatPlural(count, forms, locale, options);
    },
    [locale]
  );

  const getPluralCat = useCallback(
    (count: number): PluralCategory => {
      return getPluralCategory(count, locale);
    },
    [locale]
  );

  const translateFn = useMemo(() => {
    const fn = (path: string, params?: Record<string, string | number>) =>
      t(path, params);
    return Object.assign(fn, dict) as TranslateFunction;
  }, [t, dict]);

  const value = useMemo(
    () => ({
      locale,
      direction,
      dir: direction,
      isRtl,
      setLocale,
      t: translateFn,
      tPlural,
      getPluralCategory: getPluralCat,
      dict,
    }),
    [locale, direction, isRtl, setLocale, translateFn, tPlural, getPluralCat, dict]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useTranslation(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useTranslation must be used within an I18nProvider");
  }
  return ctx;
}

/**
 * Current locale without requiring a provider. Shared UI primitives use this
 * so they still render (in English) in isolated tests and standalone pages.
 */
export function useOptionalLocale(): Locale {
  return useContext(I18nContext)?.locale ?? "en";
}
