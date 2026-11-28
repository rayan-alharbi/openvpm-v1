"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";

/** The lab orders, ordered results, and PDF inbox views of the lab workspace. */
export function LabNavigation({
  active,
}: {
  active: "orders" | "results" | "reports";
}) {
  const { t } = useTranslation();

  return (
    <nav className="flex flex-wrap gap-2" aria-label={t.nav.labOrders ?? "Lab workspace"}>
      <Button
        asChild
        variant={active === "orders" ? "secondary" : "ghost"}
        size="sm"
      >
        <Link
          href="/lab-orders"
          aria-current={active === "orders" ? "page" : undefined}
        >
          {t.nav.labOrders ?? "Lab Orders"}
        </Link>
      </Button>
      <Button
        asChild
        variant={active === "results" ? "secondary" : "ghost"}
        size="sm"
      >
        <Link
          href="/lab-results"
          aria-current={active === "results" ? "page" : undefined}
        >
          {t.nav.labInbox ?? "Results & follow-up"}
        </Link>
      </Button>
      <Button
        asChild
        variant={active === "reports" ? "secondary" : "ghost"}
        size="sm"
      >
        <Link
          href="/lab-reports"
          aria-current={active === "reports" ? "page" : undefined}
        >
          {t.nav.labReports ?? "Report PDFs"}
        </Link>
      </Button>
    </nav>
  );
}
