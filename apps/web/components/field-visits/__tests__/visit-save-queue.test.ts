import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeAfterSaves,
  createVisitSaveQueue,
  isClinicalRecordLocked,
  UnsavedVisitError,
  type VisitPatch,
} from "../visit-save-queue";
import { SignedOffNotice } from "../signed-off-notice";

/** A server with the real rules: saves bump `version` only; close checks `revision`. */
function fakeServer() {
  const row = { version: 1, revision: 1, signedOff: false, data: {} as VisitPatch };
  return {
    row,
    save: vi.fn(async (_id: string, patch: VisitPatch, expected: number) => {
      if (row.signedOff) throw new Error("PRECONDITION_FAILED");
      if (expected !== row.version) throw new Error("CONFLICT");
      row.version += 1;
      Object.assign(row.data, patch);
      return { version: row.version, revision: row.revision };
    }),
    close: vi.fn(async (expectedRevision: number | undefined) => {
      if (expectedRevision !== undefined && expectedRevision !== row.revision) {
        throw new Error("CONFLICT");
      }
      row.signedOff = true;
      row.version += 1;
      row.revision += 1;
    }),
  };
}

const isBlocking = (error: unknown) =>
  ["CONFLICT", "PRECONDITION_FAILED"].includes((error as Error).message);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("finalizing with unsaved edits", () => {
  it("saves pending notes, findings and head count before closing", async () => {
    const server = fakeServer();
    const queue = createVisitSaveQueue({ save: server.save, isBlocking });
    queue.schedule("v", { notes: "late note" }, 1);
    queue.schedule("v", { findings: "lame" }, 1);
    queue.schedule("v", { headCountCovered: 45 }, 1);

    await closeAfterSaves(queue, { id: "v", revision: 1 }, server.close);

    expect(server.row.data).toEqual({
      notes: "late note",
      findings: "lame",
      headCountCovered: 45,
    });
    expect(server.row.signedOff).toBe(true);
    await vi.runAllTimersAsync();
    expect(server.save).toHaveBeenCalledTimes(1);
  });

  it("waits for a save already in flight and any edit made meanwhile", async () => {
    const server = fakeServer();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const queue = createVisitSaveQueue({
      isBlocking,
      save: async (id, patch, version) => {
        await gate;
        return server.save(id, patch, version);
      },
    });
    queue.schedule("v", { notes: "a" }, 1);
    await vi.advanceTimersByTimeAsync(800);
    queue.schedule("v", { notes: "ab" }, 1);
    const closing = closeAfterSaves(queue, { id: "v", revision: 1 }, server.close);
    expect(server.close).not.toHaveBeenCalled();
    release();
    await closing;
    expect(server.row.data.notes).toBe("ab");
    expect(server.row.signedOff).toBe(true);
  });

  it("aborts when the save fails and keeps the edit for a retry", async () => {
    const server = fakeServer();
    const onFailed = vi.fn();
    const queue = createVisitSaveQueue({ save: server.save, isBlocking, onFailed });
    server.save.mockRejectedValueOnce(new Error("network"));
    queue.schedule("v", { notes: "keep me" }, 1);

    await expect(
      closeAfterSaves(queue, { id: "v", revision: 1 }, server.close)
    ).rejects.toBeInstanceOf(UnsavedVisitError);
    expect(server.close).not.toHaveBeenCalled();
    expect(onFailed).toHaveBeenCalledWith("v", false);

    await closeAfterSaves(queue, { id: "v", revision: 1 }, server.close);
    expect(server.row.data.notes).toBe("keep me");
  });

  it("uses the newer revision when an earlier save result is out of date", async () => {
    const close = vi.fn(async () => {});
    const queue = { flush: async () => ({ version: 2, revision: 1 }) };
    await closeAfterSaves(queue, { id: "v", revision: 3 }, close);
    expect(close).toHaveBeenCalledWith(3);
  });
});

describe("save queue", () => {
  it("serializes consecutive saves with the version each one returned", async () => {
    const server = fakeServer();
    const queue = createVisitSaveQueue({ save: server.save, isBlocking });
    queue.schedule("v", { headCountCovered: 4 }, 1);
    await queue.flush("v");
    queue.schedule("v", { headCountCovered: 45 }, 1);
    await queue.flush("v");
    expect(server.save.mock.calls.map((call) => call[2])).toEqual([1, 2]);
  });

  it("never overwrites a concurrent edit, even if the caller refetches", async () => {
    const server = fakeServer();
    const queue = createVisitSaveQueue({ save: server.save, isBlocking });
    queue.schedule("v", { notes: "mine" }, 1);
    server.row.version = 2;
    server.row.data.notes = "theirs";
    queue.schedule("v", { notes: "mine!" }, 2);
    await expect(queue.flush("v")).rejects.toThrow("CONFLICT");
    await expect(queue.flush("v")).rejects.toThrow("CONFLICT");
    expect(server.save).toHaveBeenCalledTimes(1);
    expect(server.row.data.notes).toBe("theirs");

    queue.discard("v");
    queue.schedule("v", { notes: "theirs + mine" }, 2);
    await queue.flush("v");
    expect(server.row.data.notes).toBe("theirs + mine");
  });

  it("keeps visits separate and flushes all of them on unmount", async () => {
    const save = vi.fn(async () => ({ version: 2, revision: 1 }));
    const queue = createVisitSaveQueue({ save, isBlocking });
    queue.schedule("a", { notes: "A" }, 1);
    queue.schedule("b", { notes: "B" }, 1);
    queue.flushAll();
    expect(save.mock.calls).toEqual([
      ["a", { notes: "A" }, 1],
      ["b", { notes: "B" }, 1],
    ]);
  });
});

describe("signed-off lock", () => {
  it("locks on sign-off even while the stage is still open", () => {
    const at = (stageStatus: string, clinicalStatus: string) =>
      isClinicalRecordLocked({ stageStatus, clinicalStatus });
    expect(at("in_progress", "draft")).toBe(false);
    expect(at("in_progress", "finalized")).toBe(true);
    expect(at("in_progress", "amended")).toBe(true);
    expect(at("completed", "draft")).toBe(true);
  });

  it("gives the reason, and the amend action only to those who may amend", () => {
    const render = (canAmend: boolean) =>
      renderToStaticMarkup(
        createElement(SignedOffNotice, { isAr: false, canAmend, onAmend: () => {} })
      );
    expect(render(true)).toContain("signed off");
    expect(render(true)).toContain("Amend record</button>");
    expect(render(false)).toContain("signed off");
    expect(render(false)).toContain("Ask a veterinarian");
    expect(render(false)).not.toContain("<button");
  });
});
