/**
 * Locale constants and pure helpers that are safe to import from server
 * components, route handlers and client code alike.
 *
 * Keep this module free of "use client" and React imports. When a server
 * component imports a value from a "use client" module it receives a client
 * reference instead of the value, so reading the cookie with it silently
 * fails and every page renders in English until hydration.
 */
import type { Direction, Locale } from "./types";

export const LOCALE_COOKIE_NAME = "openvpm_locale";
export const LOCALE_STORAGE_KEY = "openvpm_locale";
export const DEFAULT_LOCALE: Locale = "en";
/** One year, in seconds. */
export const LOCALE_COOKIE_MAX_AGE = 31536000;

export function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "ar";
}

/** Normalises a stored cookie or storage value, falling back to English. */
export function parseLocale(value: string | null | undefined): Locale {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

export function localeDirection(locale: Locale): Direction {
  return locale === "ar" ? "rtl" : "ltr";
}

/** Reads the locale cookie from a `document.cookie`-style header string. */
export function readLocaleCookie(cookieHeader: string | null | undefined): Locale | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== LOCALE_COOKIE_NAME) continue;
    const value = part.slice(eq + 1).trim();
    return isLocale(value) ? value : null;
  }
  return null;
}
