import { describe, expect, it, vi, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const PRACTICE_ID = "11111111-1111-4000-8000-111111111111";

const { issueMock } = vi.hoisted(() => ({
  issueMock: vi.fn(async (params: any, _options?: any) => ({ invoice: { id: "doc" }, params })),
}));

vi.mock("@/lib/billing/zatca-outbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/zatca-outbox")>();
  return { ...actual, issueAndEnqueueZatcaInvoice: issueMock };
});
vi.mock("@/lib/audit", () => ({ recordAuditLog: vi.fn(async () => undefined) }));
vi.mock("@/lib/tenant-db", () => ({
  withTenant: vi.fn(async (db: any, _practiceId: string, fn: any) => fn(db)),
  withSystem: vi.fn(async (db: any, fn: any) => fn(db)),
}));
vi.mock("@openpims/db/client", () => ({ db: { marker: "db" } }));
const fakeTx = { marker: "tx", execute: vi.fn(async () => []) };
vi.mock("@/lib/api-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-auth")>();
  return {
    ...actual,
    verifyApiKey: vi.fn(async () => ({
      ok: true,
      ctx: { practiceId: PRACTICE_ID, apiKeyId: "key-1", scopes: ["billing:write"] },
    })),
  };
});

const { appRouter } = await import("../routers/_app");
const { POST } = await import("@/app/api/v1/billing/zatca/route");

const caller = () =>
  appRouter.createCaller({
    practiceId: PRACTICE_ID,
    userId: "user-123",
    userRole: "cashier",
    session: { user: { practiceId: PRACTICE_ID, role: "cashier", id: "user-123" } },
    db: fakeTx,
  } as any);

const post = (body: unknown) =>
  POST(
    new Request("http://localhost/api/v1/billing/zatca", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": "k" },
      body: JSON.stringify(body),
    })
  );

const ids = () => ({ egsUnitId: randomUUID(), invoiceId: randomUUID() });

describe("issuing a ZATCA document names the stored record, never its contents", () => {
  beforeEach(() => issueMock.mockClear());

  it("zatca.issueInvoice refuses document contents from the caller", async () => {
    await expect(
      caller().zatca.issueInvoice({
        ...ids(),
        documentType: "simplified",
        ublInput: { lines: [{ name: "Forged", quantity: 1, unitPrice: 1 }] },
      } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().zatca.issueInvoice({ ...ids(), documentType: "simplified", uuid: randomUUID() } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(issueMock).not.toHaveBeenCalled();
  });

  it("zatca.issueInvoice passes only the record ids to the issuer", async () => {
    const input = { ...ids(), documentType: "credit_note" as const, creditNoteId: randomUUID() };
    await caller().zatca.issueInvoice(input);
    expect(issueMock).toHaveBeenCalledTimes(1);
    expect(issueMock.mock.calls[0]![0]).toEqual({ ...input, practiceId: PRACTICE_ID });
  });

  it("zatca.issueInvoice never returns raw error text", async () => {
    issueMock.mockRejectedValueOnce(new Error("internal host db-7.local refused"));
    const err: any = await caller()
      .zatca.issueInvoice({ ...ids(), documentType: "simplified" })
      .catch((e) => e);
    expect(err.code).toBe("INTERNAL_SERVER_ERROR");
    expect(err.message).not.toContain("db-7.local");
  });

  it("REST issue refuses document contents and unknown fields", async () => {
    const res = await post({
      action: "issue",
      ...ids(),
      documentType: "simplified",
      ublInput: { totalAmount: "1.00" },
    });
    expect(res.status).toBe(400);
    expect(issueMock).not.toHaveBeenCalled();
  });

  it("REST issue passes only the record ids to the issuer", async () => {
    const body = { ...ids(), documentType: "simplified" };
    const res = await post({ action: "issue", ...body });
    expect(res.status).toBe(200);
    expect(issueMock.mock.calls[0]![0]).toEqual({ ...body, practiceId: PRACTICE_ID });
    expect(issueMock.mock.calls[0]![1]).toEqual({ db: { marker: "db" } });
  });
});
