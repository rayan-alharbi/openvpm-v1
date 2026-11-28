import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Book an appointment",
  description: "Book an appointment online",
};

export default function BookingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-surface text-foreground">
      <main className="mx-auto max-w-2xl px-4 py-8">{children}</main>
      <footer className="mt-12 border-t border-border bg-card">
        <div className="mx-auto max-w-2xl px-4 py-6 text-center text-sm text-muted-foreground">
          Powered by{" "}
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
            Privacy
          </a>
        </div>
      </footer>
    </div>
  );
}
