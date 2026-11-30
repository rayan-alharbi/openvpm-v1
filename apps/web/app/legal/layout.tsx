import Link from "next/link";
import type { Metadata } from "next";
import { ArabicOnly, LocalizedText } from "@/components/portal/localized-text";

export const metadata: Metadata = {
  title: "Legal - OpenVPM",
  description: "OpenVPM terms of service and privacy policy",
};

export default function LegalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-surface">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
          <Link href="/" className="font-heading text-lg font-semibold">
            OpenVPM
          </Link>
          <nav className="flex gap-4 text-sm text-muted-foreground">
            <Link href="/legal/terms" className="hover:text-foreground">
              <LocalizedText en="Terms" ar="الشروط" />
            </Link>
            <Link href="/legal/privacy" className="hover:text-foreground">
              <LocalizedText en="Privacy" ar="الخصوصية" />
            </Link>
          </nav>
        </div>
      </header>
      <main id="main-content" className="mx-auto max-w-3xl px-4 py-10">
        <ArabicOnly>
          <p className="mb-6 rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
            هذه الوثيقة متاحة حاليًا باللغة الإنجليزية فقط، والنص الإنجليزي هو النص المعتمد.
          </p>
        </ArabicOnly>
        {/* The legal text is English-only; keep it left-to-right even when the
            app is in Arabic so punctuation and lists render correctly. */}
        <article
          dir="ltr"
          lang="en"
          className="space-y-6 text-sm leading-6 text-foreground [&_h1]:font-heading [&_h1]:text-3xl [&_h1]:font-semibold [&_h2]:mt-8 [&_h2]:font-heading [&_h2]:text-xl [&_h2]:font-semibold [&_p]:text-muted-foreground [&_li]:text-muted-foreground [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:ps-6"
        >
          {children}
        </article>
      </main>
    </div>
  );
}
