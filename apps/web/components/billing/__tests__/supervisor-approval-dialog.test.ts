import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { en, ar, I18nProvider } from "@/lib/i18n";
import {
  SUPERVISOR_APPROVAL_RATE_LIMITED,
  SUPERVISOR_APPROVAL_REJECTED,
  SUPERVISOR_APPROVAL_REQUIRED,
} from "@/lib/pos/supervisor-approval-errors";

const h = vi.hoisted(() => ({
  approvers: [] as Array<{ id: string; name: string; role: string; hasPin: boolean }>,
  isLoading: false,
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    saudiBilling: {
      listApprovers: {
        useQuery: () => ({
          data: h.approvers,
          isLoading: h.isLoading,
          error: null,
          refetch: vi.fn(),
        }),
      },
    },
  },
}));
// Render the dialog's content inline; the real one portals on open.
vi.mock("@/components/ui/dialog", () => {
  const pass = ({ children }: any) => children ?? null;
  return { Dialog: pass, DialogContent: pass, DialogDescription: pass, DialogFooter: pass, DialogHeader: pass, DialogTitle: pass };
});

import { SupervisorApprovalDialog, approvalErrorMessage } from "../supervisor-approval-dialog";

vi.stubGlobal("React", React);

function render(locale: "en" | "ar") {
  return renderToStaticMarkup(
    createElement(I18nProvider, {
      initialLocale: locale,
      children: createElement(SupervisorApprovalDialog, {
        open: true,
        onOpenChange: () => undefined,
        message: "over the limit",
        onApprove: async () => undefined,
      }),
    }),
  );
}

const t = (path: string) =>
  path.split(".").reduce<any>((node, key) => node?.[key], en) ?? path;

describe("SupervisorApprovalDialog", () => {
  it("lists only approvers with a PIN, with labelled supervisor and PIN fields", () => {
    h.approvers = [
      { id: "m1", name: "Noura", role: "manager", hasPin: true },
      { id: "a1", name: "Fahad", role: "admin", hasPin: false },
    ];
    const html = render("en");
    expect(html).toContain("Supervisor approval needed");
    expect(html).toContain("over the limit");
    expect(html).toContain('<label for="billing-approver"');
    expect(html).toContain('id="billing-approver"');
    expect(html).toContain('<label for="billing-approver-pin"');
    expect(html).toContain('type="password"');
    expect(html).toContain('inputMode="numeric"');
    expect(html).toContain('aria-describedby="billing-approver-pin-hint"');
    expect(html).toContain("Noura (Manager)");
    expect(html).not.toContain("Fahad");
  });

  it("renders every string in Arabic, with the PIN field kept left-to-right", () => {
    h.approvers = [{ id: "m1", name: "نورة", role: "manager", hasPin: true }];
    const html = render("ar");
    const s = ar.billing.supervisorApproval;
    for (const text of [s.title, s.supervisorLabel, s.choosePlaceholder, s.pinLabel, s.pinHint, s.approve, s.cancel]) {
      expect(html).toContain(text);
    }
    expect(html).toContain(`نورة (${s.roleManager})`);
    expect(html).toMatch(/id="billing-approver-pin"[^>]*dir="ltr"|dir="ltr"[^>]*id="billing-approver-pin"/);
    expect(html).not.toContain("Supervisor PIN");
  });

  it("explains when no supervisor has a PIN and disables approval", () => {
    h.approvers = [{ id: "a1", name: "Fahad", role: "admin", hasPin: false }];
    const html = render("en");
    expect(html).toContain(en.billing.supervisorApproval.noApprovers);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Approve and issue/);
  });
});

describe("approvalErrorMessage", () => {
  const err = (code: string, reason?: string) =>
    Object.assign(new Error(code), { data: { code, reason } });

  it("maps a wrong PIN and the attempt limit to clear messages", () => {
    expect(approvalErrorMessage(err("FORBIDDEN", SUPERVISOR_APPROVAL_REJECTED), t)).toBe(
      en.billing.supervisorApproval.rejected,
    );
    expect(approvalErrorMessage(err("TOO_MANY_REQUESTS", SUPERVISOR_APPROVAL_RATE_LIMITED), t)).toBe(
      en.billing.supervisorApproval.rateLimited,
    );
    expect(approvalErrorMessage(err("TOO_MANY_REQUESTS"), t)).toBe(
      en.billing.supervisorApproval.rateLimited,
    );
  });

  it("leaves other errors to the caller", () => {
    expect(approvalErrorMessage(err("FORBIDDEN"), t)).toBeNull();
    expect(approvalErrorMessage(err("FORBIDDEN", SUPERVISOR_APPROVAL_REQUIRED), t)).toBeNull();
    expect(approvalErrorMessage(new Error("boom"), t)).toBeNull();
  });
});

describe("approval strings", () => {
  it("exist in both dictionaries with the same keys, none empty", () => {
    const enKeys = Object.keys(en.billing.supervisorApproval).sort();
    expect(Object.keys(ar.billing.supervisorApproval).sort()).toEqual(enKeys);
    for (const key of enKeys) {
      expect((ar.billing.supervisorApproval as any)[key].trim()).not.toBe("");
      expect((en.billing.supervisorApproval as any)[key].trim()).not.toBe("");
    }
  });
});
