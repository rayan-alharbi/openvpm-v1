import { describe, it, expect, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import {
  handleIdempotency,
  clearIdempotencyCache,
  getIdempotencyKey,
} from "../idempotency";

describe("getIdempotencyKey", () => {
  it("extracts Idempotency-Key header", () => {
    const req = new Request("https://example.com/api/v1/herds", {
      headers: { "Idempotency-Key": "test-key-123" },
    });
    expect(getIdempotencyKey(req)).toBe("test-key-123");
  });

  it("extracts X-Idempotency-Key header", () => {
    const req = new Request("https://example.com/api/v1/herds", {
      headers: { "X-Idempotency-Key": "alt-key-456" },
    });
    expect(getIdempotencyKey(req)).toBe("alt-key-456");
  });

  it("returns null when no key is present or is empty", () => {
    expect(getIdempotencyKey(new Request("https://example.com"))).toBeNull();
    const emptyReq = new Request("https://example.com", {
      headers: { "Idempotency-Key": "   " },
    });
    expect(getIdempotencyKey(emptyReq)).toBeNull();
  });
});

describe("handleIdempotency", () => {
  beforeEach(() => {
    clearIdempotencyCache();
  });

  it("executes action directly when no Idempotency-Key header is present", async () => {
    let callCount = 0;
    const action = async () => {
      callCount++;
      return NextResponse.json({ ok: true, count: callCount }, { status: 201 });
    };

    const req = new Request("https://example.com/api/v1/herds", { method: "POST" });
    const res1 = await handleIdempotency(req, "practice-1", action);
    expect(res1.status).toBe(201);
    expect(await res1.json()).toEqual({ ok: true, count: 1 });

    const res2 = await handleIdempotency(req, "practice-1", action);
    expect(res2.status).toBe(201);
    expect(await res2.json()).toEqual({ ok: true, count: 2 });
    expect(callCount).toBe(2);
  });

  it("caches completed response and replays on duplicate request with same key", async () => {
    let callCount = 0;
    const action = async () => {
      callCount++;
      return NextResponse.json({ id: "herd-42", name: "Majahim" }, { status: 201 });
    };

    const req = new Request("https://example.com/api/v1/herds", {
      method: "POST",
      headers: { "Idempotency-Key": "key-unique-1" },
    });

    const res1 = await handleIdempotency(req, "practice-1", action);
    expect(res1.status).toBe(201);
    expect(await res1.json()).toEqual({ id: "herd-42", name: "Majahim" });
    expect(callCount).toBe(1);

    // Second call with same key
    const res2 = await handleIdempotency(req, "practice-1", action);
    expect(res2.status).toBe(201);
    expect(res2.headers.get("Idempotency-Replayed")).toBe("true");
    expect(await res2.json()).toEqual({ id: "herd-42", name: "Majahim" });
    expect(callCount).toBe(1); // Action not called again!
  });

  it("returns 409 Conflict when a duplicate request is currently in-flight", async () => {
    let resolveAction!: (res: NextResponse) => void;
    const actionPromise = new Promise<NextResponse>((resolve) => {
      resolveAction = resolve;
    });

    const action = () => actionPromise;

    const req = new Request("https://example.com/api/v1/herds", {
      method: "POST",
      headers: { "Idempotency-Key": "key-in-flight" },
    });

    // Start first request (hangs)
    const p1 = handleIdempotency(req, "practice-1", action);

    // Second request arrives while first is still in-flight
    const res2 = await handleIdempotency(req, "practice-1", action);
    expect(res2.status).toBe(409);
    const body2 = await res2.json();
    expect(body2.error.message).toContain("Concurrent request in flight");

    // Complete the first request
    resolveAction(NextResponse.json({ success: true }, { status: 201 }));
    const res1 = await p1;
    expect(res1.status).toBe(201);
  });

  it("isolates idempotency keys by practiceId", async () => {
    let callCount = 0;
    const action = async () => {
      callCount++;
      return NextResponse.json({ ok: true, count: callCount });
    };

    const req = new Request("https://example.com/api/v1/herds", {
      method: "POST",
      headers: { "Idempotency-Key": "shared-key-value" },
    });

    const resP1 = await handleIdempotency(req, "practice-1", action);
    expect(await resP1.json()).toEqual({ ok: true, count: 1 });

    // Same key, different practice
    const resP2 = await handleIdempotency(req, "practice-2", action);
    expect(await resP2.json()).toEqual({ ok: true, count: 2 });
    expect(callCount).toBe(2);
  });

  it("does not cache 500 server errors allowing immediate retry", async () => {
    let callCount = 0;
    const action = async () => {
      callCount++;
      if (callCount === 1) {
        return NextResponse.json({ error: { message: "DB connection error" } }, { status: 500 });
      }
      return NextResponse.json({ id: "recovered" }, { status: 200 });
    };

    const req = new Request("https://example.com/api/v1/herds", {
      method: "POST",
      headers: { "Idempotency-Key": "retry-key" },
    });

    const res1 = await handleIdempotency(req, "practice-1", action);
    expect(res1.status).toBe(500);

    const res2 = await handleIdempotency(req, "practice-1", action);
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({ id: "recovered" });
    expect(callCount).toBe(2);
  });

  it("cleans up in-flight state when action throws unhandled exception", async () => {
    let callCount = 0;
    const action = async () => {
      callCount++;
      if (callCount === 1) {
        throw new Error("Unexpected crash");
      }
      return NextResponse.json({ ok: true });
    };

    const req = new Request("https://example.com/api/v1/herds", {
      method: "POST",
      headers: { "Idempotency-Key": "crash-key" },
    });

    await expect(handleIdempotency(req, "practice-1", action)).rejects.toThrow("Unexpected crash");

    // Second call with same key should not be stuck as 409 in-flight
    const res2 = await handleIdempotency(req, "practice-1", action);
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({ ok: true });
  });
});
