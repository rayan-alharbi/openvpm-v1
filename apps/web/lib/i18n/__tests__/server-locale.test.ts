import { readFileSync } from "fs";
import { resolve } from "path";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCALE_COOKIE_NAME,
  localeDirection,
  parseLocale,
  readLocaleCookie,
} from "../locale";

// The unit-test transform uses the classic JSX runtime, which expects a
// global React; Next compiles the layout with the automatic runtime.
vi.stubGlobal("React", React);

const cookieJar = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined,
  }),
}));

vi.mock("next/font/google", () => {
  const font = () => ({ variable: "font-var", className: "font-class" });
  return { Inter: font, DM_Sans: font, JetBrains_Mono: font, Noto_Sans_Arabic: font };
});

vi.mock("@/lib/providers", () => ({
  Providers: ({ children }: { children: unknown }) => children,
}));

vi.mock("@/styles/globals.css", () => ({}));

async function renderRootLayout(): Promise<string> {
  const { default: RootLayout } = await import("@/app/layout");
  const tree = await RootLayout({ children: createElement("main", null, "page") });
  return renderToStaticMarkup(tree);
}

describe("root layout server render", () => {
  beforeEach(() => cookieJar.clear());

  it("renders Arabic and right-to-left when the locale cookie is ar", async () => {
    cookieJar.set(LOCALE_COOKIE_NAME, "ar");
    const html = await renderRootLayout();
    expect(html).toMatch(/<html[^>]*\blang="ar"/);
    expect(html).toMatch(/<html[^>]*\bdir="rtl"/);
  });

  it("renders English and left-to-right when the cookie is en", async () => {
    cookieJar.set(LOCALE_COOKIE_NAME, "en");
    const html = await renderRootLayout();
    expect(html).toMatch(/<html[^>]*\blang="en"/);
    expect(html).toMatch(/<html[^>]*\bdir="ltr"/);
  });

  it("falls back to English without a cookie or with an unknown value", async () => {
    expect(await renderRootLayout()).toMatch(/<html[^>]*\blang="en"[^>]*\bdir="ltr"/);
    cookieJar.set(LOCALE_COOKIE_NAME, "fr");
    expect(await renderRootLayout()).toMatch(/<html[^>]*\blang="en"[^>]*\bdir="ltr"/);
  });
});

describe("server-safe locale module", () => {
  const webRoot = resolve(__dirname, "../../..");
  const read = (rel: string) => readFileSync(resolve(webRoot, rel), "utf8");

  it("is not a client module", () => {
    // A server component importing from a "use client" module gets a client
    // reference instead of the value, so the cookie name would be undefined.
    expect(read("lib/i18n/locale.ts")).not.toMatch(/^\s*["']use client["']/m);
  });

  it.each([
    "app/layout.tsx",
    "app/book/layout.tsx",
    "app/clinic-fit/page.tsx",
    "app/feedback/nps/page.tsx",
    "app/feedback/stop-reason/page.tsx",
  ])("%s reads the cookie name from the server-safe module", (file) => {
    const source = read(file);
    expect(source).toContain('from "@/lib/i18n/locale"');
    expect(source).not.toMatch(/LOCALE_COOKIE_NAME[^;]*from "@\/lib\/i18n"/);
  });

  it("parses locale values and cookie headers", () => {
    expect(parseLocale("ar")).toBe("ar");
    expect(parseLocale(undefined)).toBe("en");
    expect(parseLocale("AR")).toBe("en");
    expect(localeDirection("ar")).toBe("rtl");
    expect(localeDirection("en")).toBe("ltr");
    expect(readLocaleCookie(`a=1; ${LOCALE_COOKIE_NAME}=ar; b=2`)).toBe("ar");
    expect(readLocaleCookie(`x${LOCALE_COOKIE_NAME}=ar`)).toBeNull();
    expect(readLocaleCookie(`${LOCALE_COOKIE_NAME}=de`)).toBeNull();
    expect(readLocaleCookie("")).toBeNull();
  });
});
