import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Drives the real components without a DOM. useState/useEffect/useRef are
 * replaced by a persistent store, so each `render` sees the previous state and
 * the submit button's real onClick handler can be called.
 */
const h = vi.hoisted(() => ({
  slots: [] as any[],
  cursor: 0,
  effects: [] as Array<() => void>,
  buttons: [] as any[],
  creditProps: null as any,
  saudiPay: vi.fn(),
  saudiCredit: vi.fn(),
  core: vi.fn(),
  creditPdf: vi.fn(() => ({ save: vi.fn() })),
  adjustments: [] as any[],
  approvalProps: null as any,
  persist: false,
}));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const slot = (init: any) => {
    const i = h.cursor++;
    if (!(i in h.slots)) h.slots[i] = typeof init === "function" ? init() : init;
    return i;
  };
  return {
    ...react,
    useState: (init: any) => {
      if (!h.persist) return react.useState(init);
      const i = slot(init);
      return [h.slots[i], (v: any) => void (h.slots[i] = typeof v === "function" ? v(h.slots[i]) : v)];
    },
    useRef: (init: any) => (h.persist ? h.slots[slot({ current: init })] : react.useRef(init)),
    useMemo: (fn: any, deps: any) => (h.persist ? fn() : react.useMemo(fn, deps)),
    useEffect: (fn: any, deps: any) => (h.persist ? void h.effects.push(fn) : react.useEffect(fn, deps)),
  };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/i18n", async (original) => {
  const actual = await original<typeof import("@/lib/i18n")>();
  const t = (path: string) =>
    path.split(".").reduce<any>((node, key) => node?.[key], actual.en) ?? path;
  return { ...actual, useTranslation: () => ({ locale: "en", dir: "ltr", t }) };
});
// The PIN prompt is covered on its own; here we drive its onApprove.
vi.mock("../supervisor-approval-dialog", () => ({
  SupervisorApprovalDialog: (props: any) => {
    h.approvalProps = props;
    return createElement("div", { "data-approval-prompt": "" }, props.message);
  },
}));
vi.mock("@/lib/trpc", () => {
  const utils: any = new Proxy(() => undefined, { get: () => utils, apply: () => undefined });
  const query = (name: string) => ({
    useQuery: () => ({ data: name === "listAdjustments" ? h.adjustments : [], isError: false, isLoading: false, refetch: vi.fn() }),
  });
  const mutation = (fn: any) => ({ useMutation: () => ({ mutateAsync: fn, isPending: false }) });
  return {
    trpc: {
      useUtils: () => utils,
      saudiBilling: {
        recordPayment: mutation(h.saudiPay),
        createCreditNote: mutation(h.saudiCredit),
        issueInvoice: mutation(vi.fn()),
        getPaymentLedger: query("ledger"),
        listCreditNotes: query("notes"),
      },
      billing: {
        recordPayment: mutation(h.core),
        applyInvoiceAdjustment: mutation(h.core),
        updateInvoiceStatus: mutation(vi.fn()),
        listPayments: query("listPayments"),
        listAdjustments: query("listAdjustments"),
      },
    },
  };
});
vi.mock("@/components/ui/dialog", () => {
  const pass = ({ children }: any) => children ?? null;
  return { Dialog: pass, DialogContent: pass, DialogDescription: pass, DialogFooter: pass, DialogHeader: pass, DialogTitle: pass, DialogTrigger: pass };
});
vi.mock("@/components/ui/button", () => ({
  Button: (props: any) => {
    h.buttons.push(props);
    return createElement("button", { disabled: props.disabled }, props.children);
  },
}));
vi.mock("@/components/common/action-confirmation-dialog", () => ({ ActionConfirmationDialog: () => null }));
vi.mock("../invoice-print-actions", () => ({ InvoicePrintActions: () => null }));
vi.mock("@/lib/pdf/saudi-invoice-pdf", () => ({
  generateSaudiInvoicePdf: vi.fn(),
  generateSaudiCreditNotePdf: h.creditPdf,
  formatSaudiDateTime: () => "",
}));

import { PaymentDialog } from "../payment-dialog";
import { CreditNoteDialog } from "../credit-note-dialog";
import { SaudiInvoiceView } from "../saudi-invoice-view";

// vitest compiles JSX to React.createElement here.
vi.stubGlobal("React", React);

const trpcError = (code: string) => Object.assign(new Error(code), { data: { code } });
const text = (node: any): string =>
  node == null || typeof node === "boolean" ? "" : Array.isArray(node) ? node.map(text).join("") : typeof node === "object" ? text(node.props?.children) : String(node);

let seq = 0;
function mount(component: any, props: any) {
  h.slots = [];
  const render = (open = true) => {
    let html = "";
    // Two passes: the first runs effects, the second shows the state they set.
    for (let pass = 0; pass < 2; pass++) {
      h.cursor = 0;
      h.effects = [];
      h.buttons = [];
      html = renderToStaticMarkup(createElement(component, { ...props, open, onOpenChange: vi.fn() }));
      h.effects.forEach((effect) => effect());
    }
    return html;
  };
  return { render };
}
const click = async (label: RegExp) => {
  const button = h.buttons.find((b) => label.test(text(b.children)));
  if (!button) throw new Error(`no button ${label}`);
  expect(button.disabled ?? false).toBe(false);
  await button.onClick();
};

beforeEach(() => {
  vi.clearAllMocks();
  h.persist = true;
  h.adjustments = [];
  h.approvalProps = null;
});

const unknowns = [new Error("fetch failed"), trpcError("INTERNAL_SERVER_ERROR"), trpcError("NOT_FOUND")];
const paymentProps = () => ({ invoice: { id: `pay-${++seq}`, total: "100.00", paidAmount: "0.00", balanceDue: "100.00" } });

describe("B: PaymentDialog", () => {
  it.each(unknowns)("single: %s is retried unchanged and never reaches the core ledger", async (error) => {
    h.saudiPay.mockRejectedValueOnce(error).mockResolvedValueOnce({});
    const view = mount(PaymentDialog, paymentProps());
    view.render();
    await click(/^Record payment/);
    const html = view.render();
    expect(html).toContain("may already be recorded");
    expect(html).toContain("<fieldset disabled");
    await click(/^Retry/);
    expect(h.saudiPay).toHaveBeenCalledTimes(2);
    expect(h.saudiPay.mock.calls[1]).toEqual(h.saudiPay.mock.calls[0]);
    expect(h.core).not.toHaveBeenCalled();
  });

  it("keeps the same key after the dialog is remounted", async () => {
    h.saudiPay.mockRejectedValueOnce(new Error("lost")).mockResolvedValueOnce({});
    const props = paymentProps();
    const first = mount(PaymentDialog, props);
    first.render();
    await click(/^Record payment/);
    const second = mount(PaymentDialog, props);
    second.render();
    await click(/^Retry/);
    expect(h.saudiPay.mock.calls[1]).toEqual(h.saudiPay.mock.calls[0]);
  });

  it("split: leg 2 unknown, retry sends only leg 2 with its own leg key", async () => {
    h.saudiPay.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("lost")).mockResolvedValueOnce({});
    const view = mount(PaymentDialog, paymentProps());
    view.render();
    await click(/^Split payment/);
    view.render();
    await click(/^Record payment/);
    expect(view.render()).toContain("1 of 2 payments were recorded");
    await click(/^Retry/);
    const keys = h.saudiPay.mock.calls.map(([p]) => p.idempotencyKey);
    expect(keys).toHaveLength(3);
    expect(keys[2]).toBe(keys[1]);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys[1]).toMatch(/^[0-9a-f-]{36}-leg-[0-9a-f-]{36}$/);
    expect(h.core).not.toHaveBeenCalled();
  });

  it("a CONFLICT is shown and blocks further submits", async () => {
    h.saudiPay.mockRejectedValueOnce(trpcError("CONFLICT"));
    const view = mount(PaymentDialog, paymentProps());
    view.render();
    await click(/^Record payment/);
    expect(view.render()).toContain("already recorded with a different amount");
    expect(h.buttons.find((b) => /^Record payment/.test(text(b.children))).disabled).toBe(true);
    expect(h.core).not.toHaveBeenCalled();
  });
});

describe("A/C: CreditNoteDialog", () => {
  const props = () => ({
    invoice: {
      id: `cn-${++seq}`, total: "115.00", tax: "15.00", isTaxInclusive: false,
      items: [{ id: "l1", description: "Visit", quantity: 1, unitPrice: "100.00", total: "115.00", taxAmount: "15.00", grossAmount: "100.00", taxCategory: "standard_15" }],
    },
  });
  // Types the amount and reason the way the inputs' onChange handlers would.
  const fill = (view: ReturnType<typeof mount>) => {
    view.render();
    const amountSlot = h.slots.findIndex((s, i) => s === "" && h.slots[i - 1] === "");
    h.slots[amountSlot - 1] = "Client returned the item";
    h.slots[amountSlot] = "20.00";
    h.slots[0] = "amount";
    view.render();
  };

  it.each(unknowns)("%s is retried unchanged, with isTaxInclusive, never via the core ledger", async (error) => {
    h.saudiCredit.mockRejectedValueOnce(error).mockResolvedValueOnce({});
    const view = mount(CreditNoteDialog, props());
    fill(view);
    await click(/^Issue credit note/);
    expect(h.saudiCredit.mock.calls[0]![0]).toMatchObject({ amount: "20.00", isTaxInclusive: true });
    expect(view.render()).toContain("may already be recorded");
    await click(/^Retry/);
    expect(h.saudiCredit.mock.calls[1]).toEqual(h.saudiCredit.mock.calls[0]);
    expect(h.core).not.toHaveBeenCalled();
  });

  it("keeps the same attempt after the dialog is remounted", async () => {
    h.saudiCredit.mockRejectedValueOnce(new Error("lost")).mockResolvedValueOnce({});
    const p = props();
    fill(mount(CreditNoteDialog, p));
    await click(/^Issue credit note/);
    mount(CreditNoteDialog, p).render();
    await click(/^Retry/);
    expect(h.saudiCredit.mock.calls[1]).toEqual(h.saudiCredit.mock.calls[0]);
  });

  describe("supervisor approval", () => {
    const approvalError = (code: string, reason: string) =>
      Object.assign(new Error(reason), { data: { code, reason } });
    const required = () => approvalError("FORBIDDEN", "SUPERVISOR_APPROVAL_REQUIRED");
    const approval = { supervisorId: "mgr-1", supervisorPin: "482913" };

    it("asks for a supervisor PIN when the server needs approval, then resends the same attempt with it", async () => {
      h.saudiCredit.mockRejectedValueOnce(required()).mockResolvedValueOnce({});
      const view = mount(CreditNoteDialog, props());
      fill(view);
      await click(/^Issue credit note/);
      const html = view.render();
      expect(html).toContain("data-approval-prompt");
      expect(html).toContain("over 500 SAR");
      expect(html).not.toContain("may already be recorded");

      await h.approvalProps.onApprove(approval);
      const [first, second] = h.saudiCredit.mock.calls.map(([p]) => p);
      expect(first.supervisorOverride).toBeUndefined();
      expect(second).toEqual({ ...first, supervisorOverride: approval });
      expect(view.render()).not.toContain("data-approval-prompt");
      expect(h.core).not.toHaveBeenCalled();
    });

    it.each([
      ["a wrong PIN", approvalError("FORBIDDEN", "SUPERVISOR_APPROVAL_REJECTED")],
      ["the attempt limit", approvalError("TOO_MANY_REQUESTS", "SUPERVISOR_APPROVAL_RATE_LIMITED")],
    ])("keeps the prompt open on %s so the PIN can be re-entered", async (_label, error) => {
      h.saudiCredit.mockRejectedValueOnce(required()).mockRejectedValueOnce(error).mockResolvedValueOnce({});
      const view = mount(CreditNoteDialog, props());
      fill(view);
      await click(/^Issue credit note/);
      view.render();
      await expect(h.approvalProps.onApprove(approval)).rejects.toMatchObject({
        approvalReason: error.data.reason,
      });
      expect(view.render()).toContain("data-approval-prompt");
      await h.approvalProps.onApprove(approval);
      expect(h.saudiCredit).toHaveBeenCalledTimes(3);
      expect(view.render()).not.toContain("data-approval-prompt");
    });

    it("explains the limit when the prompt is cancelled", async () => {
      h.saudiCredit.mockRejectedValueOnce(required());
      const view = mount(CreditNoteDialog, props());
      fill(view);
      await click(/^Issue credit note/);
      view.render();
      h.approvalProps.onOpenChange(false);
      const html = view.render();
      expect(html).not.toContain("data-approval-prompt");
      expect(html).toContain('role="alert"');
      expect(html).toContain("An admin or manager must approve it");
    });

    it("never keeps the PIN in a stored retry after an unknown outcome", async () => {
      h.saudiCredit
        .mockRejectedValueOnce(required())
        .mockRejectedValueOnce(new Error("lost"))
        .mockResolvedValueOnce({});
      const view = mount(CreditNoteDialog, props());
      fill(view);
      await click(/^Issue credit note/);
      view.render();
      await h.approvalProps.onApprove(approval);
      expect(view.render()).toContain("may already be recorded");
      await click(/^Retry/);
      const third = h.saudiCredit.mock.calls[2]![0];
      expect(third.supervisorOverride).toBeUndefined();
      expect(third.idempotencyKey).toBe(h.saudiCredit.mock.calls[0]![0].idempotencyKey);
    });
  });
});

describe("D/E: SaudiInvoiceView", () => {
  const invoice = {
    id: "11111111-1111-4111-8111-111111111111", status: "issued", subtotal: "100.00", tax: "15.00", total: "115.00",
    paidAmount: "0.00", createdAt: "2026-11-20T10:00:00Z", isTaxInclusive: false,
    items: [{ id: "l1", description: "Visit", quantity: 1, unitPrice: "100.00", total: "115.00", itemType: "service", taxable: true, taxAmount: "15.00", grossAmount: "100.00", taxCategory: "standard_15" }],
  };
  const render = (props: any) => {
    h.persist = false;
    h.buttons = [];
    return renderToStaticMarkup(createElement(SaudiInvoiceView, { practiceName: "Clinic", canManageBilling: false, ...props }));
  };

  it("shows a 115.00 line as 115.00, registered or not", () => {
    for (const practiceVatNumber of ["300000000000003", undefined]) {
      const html = render({ invoice, practiceVatNumber });
      expect(html).not.toContain("132.25");
      expect(html).toContain("15% أساسية");
      expect(html).not.toContain("0% معفاة");
    }
  });

  it("shows no QR and no VAT number without a valid one", () => {
    const html = render({ invoice, practiceVatNumber: "12345" });
    expect(html).not.toContain("12345");
    expect(html).not.toContain("TLV Base64");
    expect(render({ invoice, practiceVatNumber: "300000000000003" })).toContain("TLV Base64");
  });

  it("the credit-note PDF reverses the VAT charged even with no VAT number", () => {
    h.adjustments = [{ id: "22222222", amount: "23.00", reason: "r", createdAt: null }];
    render({ invoice });
    h.buttons.find((b) => /PDF/.test(text(b.children)))!.onClick();
    expect((h.creditPdf.mock.calls as any[])[0][0]).toMatchObject({
      vatNumber: undefined,
      summary: { taxableSubtotal: 20, totalVat: 3, totalAmountDue: 23 },
    });
  });
});
