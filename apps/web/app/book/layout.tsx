import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE_NAME } from "@/lib/i18n/locale";

export const metadata: Metadata = {
  title: "Book an appointment",
  description: "Book an appointment online",
};

export default async function BookingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const isAr = (await cookies()).get(LOCALE_COOKIE_NAME)?.value === "ar";
  return (
    <div className="min-h-screen bg-surface text-foreground">
      <main id="main-content" className="mx-auto max-w-2xl px-4 py-8">{children}</main>
      <footer className="mt-12 border-t border-border bg-card">
        <div className="mx-auto max-w-2xl px-4 py-6 text-center text-sm text-muted-foreground">
          {isAr ? "مدعوم من" : "Powered by"}{" "}
          <a
            href="https://openvpm.com"
            className="underline-offset-2 hover:text-foreground hover:underline"
          >
            OpenVPM
          </a>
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
