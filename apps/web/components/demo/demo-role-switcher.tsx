"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { signIn, useSession } from "next-auth/react";
import { Loader2, UserRoundCog } from "lucide-react";
import {
  DEMO_ROLE_OPTIONS,
  addDemoRoleSwitchMarker,
  type DemoSwitcherRole,
  demoRoleDestination,
  demoRoleLabel,
  isDemoSwitcherRole,
  requestDemoRoleSwitch,
  shouldShowDemoRoleSwitcher,
} from "@/lib/demo-role-switcher";
import { useTranslation } from "@/lib/i18n";

const DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE?.trim() === "true";

const ROLE_LABELS_AR: Record<DemoSwitcherRole, string> = {
  admin: "مدير العيادة",
  veterinarian: "طبيب بيطري",
  technician: "فني بيطري",
  front_desk: "الاستقبال",
};

type DemoRoleSwitcherViewProps = {
  currentRole: DemoSwitcherRole;
  pendingRole: DemoSwitcherRole | null;
  error: string | null;
  onRoleChange: (role: DemoSwitcherRole) => void;
  /** Arabic UI; passed in so the view stays renderable without a provider. */
  isAr?: boolean;
};

export function DemoRoleSwitcherView({
  currentRole,
  pendingRole,
  error,
  onRoleChange,
  isAr = false,
}: DemoRoleSwitcherViewProps) {
  const isSwitching = pendingRole !== null;
  const roleLabel = (role: DemoSwitcherRole) =>
    isAr ? ROLE_LABELS_AR[role] : demoRoleLabel(role);
  const currentLabel = roleLabel(currentRole);

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-center gap-2">
        <label
          htmlFor="demo-role-switcher"
          className="shrink-0 text-xs font-medium text-muted-foreground"
        >
          {isAr ? "استكشف بدور" : "Explore as"}
        </label>
        <div className="relative">
          <UserRoundCog
            aria-hidden="true"
            className="pointer-events-none absolute start-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <select
            id="demo-role-switcher"
            value={currentRole}
            disabled={isSwitching}
            aria-label={
              isAr
                ? `دور العرض التجريبي. الدور الحالي: ${currentLabel}`
                : `Demo role. Current role: ${currentLabel}`
            }
            onChange={(event) => {
              const nextRole = event.currentTarget.value;
              if (isDemoSwitcherRole(nextRole)) onRoleChange(nextRole);
            }}
            className="h-8 max-w-40 appearance-none rounded-md border border-input bg-background py-1 ps-7 pe-7 text-xs font-medium text-foreground disabled:cursor-wait disabled:opacity-60"
          >
            {DEMO_ROLE_OPTIONS.map((role) => (
              <option key={role.value} value={role.value}>
                {isAr ? ROLE_LABELS_AR[role.value] : role.label}
              </option>
            ))}
          </select>
          {isSwitching ? (
            <Loader2
              aria-hidden="true"
              className="pointer-events-none absolute end-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-muted-foreground"
            />
          ) : (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute end-2 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground"
            >
              ▾
            </span>
          )}
        </div>
      </div>
      <span className="sr-only" aria-live="polite">
        {pendingRole
          ? isAr
            ? `جارٍ التبديل إلى ${roleLabel(pendingRole)}`
            : `Switching to ${demoRoleLabel(pendingRole)}`
          : isAr
            ? `تستعرض العرض التجريبي بدور ${currentLabel}`
            : `Viewing demo as ${currentLabel}`}
      </span>
      {error ? (
        <p role="alert" className="max-w-64 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function DemoRoleSwitcher() {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const pathname = usePathname();
  const { data: session, status } = useSession();
  const [pendingRole, setPendingRole] =
    React.useState<DemoSwitcherRole | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const sessionRole = session?.user?.role;

  if (!shouldShowDemoRoleSwitcher(DEMO_MODE, status, sessionRole)) {
    return null;
  }

  async function handleRoleChange(nextRole: DemoSwitcherRole) {
    if (pendingRole || nextRole === sessionRole) return;

    setError(null);
    setPendingRole(nextRole);
    const switched = await requestDemoRoleSwitch(
      nextRole,
      (provider, options) => signIn(provider, options),
    );
    if (!switched) {
      setPendingRole(null);
      setError(
        isAr
          ? "تعذّر تبديل الدور. دورك الحالي لم يتغيّر. حاول مرة أخرى."
          : "We couldn't switch roles. Your current role is unchanged. Try again.",
      );
      return;
    }

    try {
      const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      const destination = demoRoleDestination(
        nextRole,
        pathname,
        currentPath,
      );
      // A full local navigation reloads the JWT-backed session before any
      // role-gated page or query can render under the new identity.
      window.location.assign(addDemoRoleSwitchMarker(destination));
    } catch {
      setPendingRole(null);
      setError(
        isAr
          ? "تم تغيير الدور. حدّث الصفحة لإكمال تبديل العرض."
          : "Role changed. Refresh this page to finish switching views.",
      );
    }
  }

  return (
    <DemoRoleSwitcherView
      currentRole={sessionRole}
      pendingRole={pendingRole}
      error={error}
      onRoleChange={handleRoleChange}
      isAr={isAr}
    />
  );
}
