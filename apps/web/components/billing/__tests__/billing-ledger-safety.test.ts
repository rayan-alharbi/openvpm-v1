import { describe, expect, it, vi } from "vitest";
import { calculateSaudiCreditNoteTotals, calculateSaudiInvoiceTotals } from "@/lib/billing/saudi-tax";
import { createPendingAttempts, InvoiceSubmitError, submitLegs } from "../billing-submit";
import {
  creditAmountRequest,
  creditLinesRequest,
  creditRequestTotals,
  invoiceLineFigures,
  splitCreditByInvoice,
  type CreditRequest,
  type FigureInvoice,
} from "../invoice-figures";

/** A server ledger that commits by key and can lose the response afterwards. */
function ledger() {
  const rows = new Map<string, string>();
  let loseNext: unknown = null;
  return {
    rows,
    loseResponse: (error: unknown) => void (loseNext = error),
    send: vi.fn(async (p: { key: string; amount: string }) => {
      const existing = rows.get(p.key);
      if (existing !== undefined && existing !== p.amount) throw trpcError("CONFLICT");
      rows.set(p.key, p.amount);
      if (loseNext) {
        const error = loseNext;
        loseNext = null;
        throw error;
      }
    }),
  };
}
const trpcError = (code: string) => Object.assign(new Error(code), { data: { code } });
const leg = (id: string, amount = "10.00") => ({ id, payload: { key: `k-leg-${id}`, amount } });
const failure = async (promise: Promise<void>) => {
  const error = await promise.then(() => null, (e) => e);
  expect(error).toBeInstanceOf(InvoiceSubmitError);
  return error as InvoiceSubmitError;
};

describe("A/B: unknown outcomes are retried with the same key", () => {
  for (const [name, error] of [
    ["lost response", new Error("fetch failed")],
    ["500", trpcError("INTERNAL_SERVER_ERROR")],
    ["timeout", trpcError("TIMEOUT")],
    ["NOT_FOUND", trpcError("NOT_FOUND")],
  ] as const) {
    it(`${name} after commit: reported unknown, one row after retry`, async () => {
      const db = ledger();
      db.loseResponse(error);
      const args = { legs: [leg("a")], recordedIds: [], send: db.send };
      expect((await failure(submitLegs({ ...args, priorUnknown: false }))).kind).toBe("unknown");
      expect(db.send).toHaveBeenCalledTimes(1);
      await submitLegs({ ...args, priorUnknown: true });
      expect([...db.rows]).toEqual([["k-leg-a", "10.00"]]);
      expect(db.send.mock.calls[1]).toEqual(db.send.mock.calls[0]);
    });
  }

  it("split: stops at the unknown leg, then sends only what is left", async () => {
    const db = ledger();
    const recorded: string[] = [];
    const legs = [leg("a"), leg("b"), leg("c")];
    const onRecorded = (id: string) => void recorded.push(id);
    const send = async (p: { key: string; amount: string }) => {
      if (p.key === "k-leg-b" && !db.rows.has(p.key)) db.loseResponse(new Error("reset"));
      return db.send(p);
    };
    const error = await failure(
      submitLegs({ legs, recordedIds: [], priorUnknown: false, send, onRecorded }),
    );
    expect([error.kind, error.legIndex, recorded]).toEqual(["unknown", 1, ["a"]]);
    await submitLegs({ legs, recordedIds: [...recorded], priorUnknown: true, send, onRecorded });
    expect(recorded).toEqual(["a", "b", "c"]);
    expect([...db.rows.keys()]).toEqual(["k-leg-a", "k-leg-b", "k-leg-c"]);
  });

  it("a 401/403/429 on a retry does not resolve the earlier unknown send", async () => {
    for (const code of ["UNAUTHORIZED", "FORBIDDEN", "TOO_MANY_REQUESTS"]) {
      const send = async () => Promise.reject(trpcError(code));
      const args = { legs: [leg("a")], recordedIds: [], send };
      expect((await failure(submitLegs({ ...args, priorUnknown: false }))).kind).toBe("rejected");
      expect((await failure(submitLegs({ ...args, priorUnknown: true }))).kind).toBe("unknown");
    }
  });

  it("surfaces a CONFLICT and stops before later legs", async () => {
    const db = ledger();
    db.rows.set("k-leg-a", "99.00");
    const error = await failure(
      submitLegs({ legs: [leg("a"), leg("b")], recordedIds: [], priorUnknown: false, send: db.send }),
    );
    expect(error.kind).toBe("conflict");
    expect(db.rows.has("k-leg-b")).toBe(false);
  });

  it("keeps an unresolved attempt per invoice until it is cleared", () => {
    const store = createPendingAttempts<{ key: string }>();
    store.set("i1", { key: "k1" });
    expect(store.get("i1")).toEqual({ key: "k1" });
    expect(store.get("i2")).toBeUndefined();
    store.clear("i1");
    expect(store.get("i1")).toBeUndefined();
  });
});

/** Same mapping as saudiBilling.createCreditNote. */
function serverTotal(invoice: FigureInvoice, request: CreditRequest): number {
  const inclusive = Boolean(invoice.isTaxInclusive);
  const inputs = request.creditLines
    ? request.creditLines.map((l) => ({
        lineId: l.lineId,
        quantityCredited: l.quantity,
        creditAmountSar: l.creditAmount,
        taxCategory: l.taxCategory,
        isTaxInclusive: inclusive,
        reasonCode: "return",
      }))
    : [
        {
          creditAmountSar: request.amount!,
          taxCategory: "standard_15" as const,
          isTaxInclusive: request.isTaxInclusive ?? inclusive,
          reasonCode: "return",
        },
      ];
  const original = calculateSaudiInvoiceTotals(
    (invoice.items ?? []).map((i) => ({
      id: i.id,
      description: i.id,
      quantity: Number(i.quantity),
      unitPriceSar: i.unitPrice,
      taxCategory: "standard_15" as const,
      isTaxInclusive: inclusive,
    })),
    { isTaxInclusive: inclusive },
  );
  return calculateSaudiCreditNoteTotals(original, inputs).creditedTotalHalalas;
}

const saudi = (over: Partial<FigureInvoice["items"] extends readonly (infer T)[] | undefined ? T : never> = {}) => ({
  id: "l1", quantity: 2, unitPrice: "50.00", total: "115.00", taxable: true,
  taxCategory: "standard_15", taxAmount: "15.00", grossAmount: "100.00", ...over,
});
const exclusive: FigureInvoice = { tax: "15.00", total: "115.00", isTaxInclusive: false, items: [saudi()] };
const inclusive: FigureInvoice = {
  tax: "15.00", total: "115.00", isTaxInclusive: true,
  items: [saudi({ unitPrice: "57.50", grossAmount: "115.00" })],
};
const untaxed: FigureInvoice = {
  tax: "0.00", total: "100.00", taxCategory: "standard_15",
  items: [{ id: "l1", quantity: 1, unitPrice: "100.00", total: "100.00", taxable: false, taxCategory: "standard_15" }],
};

describe("C: the recorded credit is the amount shown", () => {
  it("amount mode: 20.00 stays 20.00 on exclusive, inclusive and untaxed invoices", () => {
    for (const invoice of [exclusive, inclusive, untaxed]) {
      const request = creditAmountRequest(invoice, 2000);
      expect(serverTotal(invoice, request)).toBe(2000);
      expect(creditRequestTotals(invoice, request).totalHalalas).toBe(2000);
    }
    expect(creditAmountRequest(exclusive, 2000)).toEqual({ amount: "20.00", isTaxInclusive: true });
    expect(creditRequestTotals(untaxed, creditAmountRequest(untaxed, 2000)).vatHalalas).toBe(0);
  });

  it("line mode: preview equals the server for full and partial quantities", () => {
    for (const invoice of [exclusive, inclusive]) {
      for (const [quantity, expected] of [[2, 11500], [1, 5750]] as const) {
        const request = creditLinesRequest(invoice, [{ lineId: "l1", quantity }]);
        expect(serverTotal(invoice, request)).toBe(expected);
        expect(creditRequestTotals(invoice, request).totalHalalas).toBe(expected);
      }
    }
    const request = creditLinesRequest(untaxed, [{ lineId: "l1", quantity: 1 }]);
    expect(serverTotal(untaxed, request)).toBe(10000);
  });

  it("line mode: a discounted line is credited at the price paid, a free one not at all", () => {
    const half: FigureInvoice = { ...exclusive, tax: "7.50", total: "57.50", items: [saudi({ total: "57.50", taxAmount: "7.50" })] };
    expect(serverTotal(half, creditLinesRequest(half, [{ lineId: "l1", quantity: 2 }]))).toBe(5750);
    const free: FigureInvoice = { ...exclusive, tax: "0.00", total: "0.00", items: [saudi({ total: "0.00", taxAmount: "0.00" })] };
    expect(creditLinesRequest(free, [{ lineId: "l1", quantity: 2 }])).toEqual({ creditLines: [] });
  });
});

const figure = (invoice: FigureInvoice) => invoiceLineFigures(invoice).get("l1")!;

describe("D: stored totals are not taxed again", () => {
  it("shows 115.00 for an issued Saudi line in both price modes", () => {
    for (const invoice of [exclusive, inclusive]) {
      expect(figure(invoice)).toMatchObject({ netHalalas: 10000, vatHalalas: 1500, grossHalalas: 11500, ratePercent: 15 });
    }
  });

  it("keeps a fully discounted line at zero", () => {
    expect(figure({ tax: "0.00", items: [saudi({ total: "0.00", taxAmount: "0.00" })] })).toMatchObject({ grossHalalas: 0, vatHalalas: 0 });
    expect(figure({ tax: "15.00", items: [{ id: "l1", quantity: 1, unitPrice: "50.00", total: "0.00" }] })).toMatchObject({ grossHalalas: 0, vatHalalas: 0 });
  });

  it("matches the engine for real calculated lines, including zero-rated and discounted", () => {
    for (const isTaxInclusive of [false, true]) {
      const t = calculateSaudiInvoiceTotals(
        [
          { id: "a", description: "a", quantity: 1.5, unitPriceSar: "33.33", taxCategory: "standard_15" },
          { id: "b", description: "b", quantity: 1, unitPriceSar: "40.00", taxCategory: "zero_rated", exemptionReasonCode: "VATEX-SA-32" },
          { id: "c", description: "c", quantity: 1, unitPriceSar: "10.00", taxCategory: "standard_15", discount: { type: "percentage", percent: 100 } },
        ],
        { isTaxInclusive },
      );
      const figures = invoiceLineFigures({
        tax: t.taxAmountSar, total: t.totalSar, isTaxInclusive,
        items: t.lines.map((l) => ({
          id: l.id!, quantity: l.quantity, unitPrice: l.unitPriceSar, total: l.lineTotalSar,
          taxable: true, taxCategory: l.taxCategory, taxAmount: l.taxSar, grossAmount: l.grossLineAmountSar,
        })),
      });
      for (const l of t.lines) expect(figures.get(l.id!)!.grossHalalas).toBe(l.lineTotalHalalas);
      expect([...figures.values()].reduce((s, f) => s + f.grossHalalas, 0)).toBe(t.totalHalalas);
    }
  });
});

describe("E: VAT follows what the invoice charged", () => {
  it("core lines carry the invoice VAT and sum to its total, to the halala", () => {
    const figures = invoiceLineFigures({
      tax: "15.01", total: "115.05",
      items: ["33.34", "33.35", "33.35"].map((total, i) => ({ id: `${i}`, quantity: 1, unitPrice: total, total, taxable: true, taxAmount: "0.00", grossAmount: "0.00" })),
    });
    const lines = [...figures.values()];
    expect(lines.reduce((s, l) => s + l.vatHalalas, 0)).toBe(1501);
    expect(lines.reduce((s, l) => s + l.grossHalalas, 0)).toBe(11505);
  });

  it("leaves non-taxable lines and untaxed invoices without VAT", () => {
    const figures = invoiceLineFigures({
      tax: "15.00",
      items: [
        { id: "t", quantity: 1, unitPrice: "100.00", total: "100.00", taxable: true },
        { id: "n", quantity: 1, unitPrice: "50.00", total: "50.00", taxable: false },
      ],
    });
    expect(figures.get("t")).toMatchObject({ vatHalalas: 1500, ratePercent: 15 });
    expect(figures.get("n")).toMatchObject({ vatHalalas: 0, grossHalalas: 5000 });
    expect(figure(untaxed)).toMatchObject({ vatHalalas: 0, ratePercent: 0 });
  });

  it("a credit note reverses the VAT that was charged, or none", () => {
    expect(splitCreditByInvoice(exclusive, 2300)).toEqual({ netHalalas: 2000, vatHalalas: 300, ratePercent: 15 });
    expect(splitCreditByInvoice(untaxed, 2300)).toEqual({ netHalalas: 2300, vatHalalas: 0, ratePercent: 0 });
  });
});
