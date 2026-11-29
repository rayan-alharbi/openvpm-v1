"use client";

import {
  buildCloudSignupUrl,
  cloudSignupAppOrigin,
  FUNNEL_EVENTS,
  funnelToolFromPath,
  isDemoMode,
} from "@/lib/funnel-analytics";
import { trackFunnelEvent } from "@/lib/track-funnel-event";
import { useFunnelVisitorId } from "@/lib/funnel-visitor";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { DemoRoleSwitcher } from "@/components/demo/demo-role-switcher";
import { useTranslation } from "@/lib/i18n";

/**
 * Persistent demo → Cloud signup bridge. Job language on purpose: we sell a
 * workflow they just tried, not a full PIMS rip-replace.
 */
export function DemoConversionBar() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const pathname = usePathname();
  const visitorId = useFunnelVisitorId();
  if (!isDemoMode()) return null;

  const tool = funnelToolFromPath(pathname);
  const href = buildCloudSignupUrl({
    appOrigin: cloudSignupAppOrigin(),
    tool,
    source: "demo",
    medium: "product",
    campaign: `demo_${tool}`,
    visitorId,
  });

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/20 bg-primary/5 px-3 py-2 sm:px-6">
      <p className="text-sm text-foreground">
        <span className="font-medium">
          {isAr ? "عرض تجريبي مشترك." : "Shared demo."}
        </span>{" "}
        <span className="text-muted-foreground">
          {isAr
            ? "استخدم معلومات تجريبية فقط."
            : "Use sample information only."}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/demo-start" className="inline-flex min-h-11 items-center text-sm text-primary hover:underline">
          {isAr ? "اختر سير عمل" : "Choose a workflow"}
        </Link>
        <DemoRoleSwitcher />
        <a
          href={href}
          onClick={() =>
            trackFunnelEvent(FUNNEL_EVENTS.demoCtaStartClinic, {
              tool,
              path: pathname,
            })
          }
          className="inline-flex min-h-11 shrink-0 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 sm:min-h-8"
        >
          {isAr ? "ابدأ عيادتي" : "Start my clinic"}
        </a>
      </div>
    </div>
  );
}
