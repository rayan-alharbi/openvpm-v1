export interface VisitPatch {
  notes?: string;
  findings?: string;
  headCountCovered?: number | null;
  individualAnimalIds?: string[];
}

export interface SavedVisit {
  version: number;
  revision: number;
}

interface QueueOptions {
  save: (id: string, patch: VisitPatch, expectedVersion: number) => Promise<SavedVisit>;
  /** Errors that resending cannot fix (conflict, record signed off elsewhere). */
  isBlocking: (error: unknown) => boolean;
  onSaved?: (id: string, patch: VisitPatch, saved: SavedVisit) => void;
  onFailed?: (id: string, blocked: boolean) => void;
  delayMs?: number;
}

interface Entry {
  pending: VisitPatch | null;
  base: number;
  timer: ReturnType<typeof setTimeout> | null;
  running: Promise<void> | null;
  blocked: boolean;
  error: unknown;
  last: SavedVisit | null;
}

/**
 * Debounced, serialized saves per visit. The expected version is the one the
 * edit was based on and advances only through our own writes, so a concurrent
 * edit is reported as a conflict instead of overwritten. A failed patch stays
 * pending.
 */
export function createVisitSaveQueue(options: QueueOptions) {
  const entries = new Map<string, Entry>();

  const entryFor = (id: string): Entry => {
    let entry = entries.get(id);
    if (!entry) {
      entry = {
        pending: null,
        base: 0,
        timer: null,
        running: null,
        blocked: false,
        error: null,
        last: null,
      };
      entries.set(id, entry);
    }
    return entry;
  };

  const stopTimer = (entry: Entry) => {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
  };

  const drain = (id: string): Promise<void> => {
    const entry = entryFor(id);
    stopTimer(entry);
    if (entry.running) return entry.running;
    const run = async () => {
      while (entry.pending) {
        if (entry.blocked) throw entry.error;
        const patch: VisitPatch = entry.pending;
        entry.pending = null;
        try {
          const saved = await options.save(id, patch, entry.base);
          entry.base = Math.max(entry.base, saved.version);
          entry.last = saved;
          options.onSaved?.(id, patch, saved);
        } catch (error) {
          const newer = entry.pending as VisitPatch | null;
          entry.pending = { ...patch, ...newer };
          entry.error = error;
          entry.blocked = options.isBlocking(error);
          options.onFailed?.(id, entry.blocked);
          throw error;
        }
      }
    };
    entry.running = run().finally(() => {
      entry.running = null;
    });
    return entry.running;
  };

  return {
    schedule(id: string, patch: VisitPatch, baseVersion: number) {
      const entry = entryFor(id);
      if (!entry.pending && !entry.running) {
        entry.base = Math.max(entry.base, baseVersion);
      }
      entry.pending = { ...entry.pending, ...patch };
      stopTimer(entry);
      entry.timer = setTimeout(() => {
        drain(id).catch(() => {});
      }, options.delayMs ?? 800);
    },

    /** Resolves once nothing is unsaved; rejects if any edit could not be saved. */
    async flush(id: string): Promise<SavedVisit | null> {
      const entry = entryFor(id);
      do {
        await drain(id);
      } while (entry.pending);
      return entry.last;
    },

    flushAll() {
      for (const id of entries.keys()) drain(id).catch(() => {});
    },

    /** Record a version produced by another of our own writes (start, closeout). */
    noteVersion(id: string, version: number) {
      const entry = entryFor(id);
      entry.base = Math.max(entry.base, version);
      if (entry.last) {
        entry.last = { ...entry.last, version: Math.max(entry.last.version, version) };
      }
    },

    discard(id: string) {
      const entry = entryFor(id);
      stopTimer(entry);
      entry.pending = null;
      entry.blocked = false;
      entry.error = null;
    },
  };
}

export type VisitSaveQueue = ReturnType<typeof createVisitSaveQueue>;

export class UnsavedVisitError extends Error {}

/**
 * Save everything, then run a closeout. The closeout endpoints compare their
 * token to `revision`; saves bump only `version`, so sending a version there
 * conflicts after any saved note.
 */
export async function closeAfterSaves<T>(
  queue: Pick<VisitSaveQueue, "flush">,
  visit: { id: string; revision?: number },
  close: (expectedRevision: number | undefined) => Promise<T>
): Promise<T> {
  let saved: SavedVisit | null;
  try {
    saved = await queue.flush(visit.id);
  } catch {
    throw new UnsavedVisitError();
  }
  // Revisions only grow, so the larger of the two is the current one.
  return close(Math.max(saved?.revision ?? 0, visit.revision ?? 0) || undefined);
}

export function isClinicallySignedOff(status: string): boolean {
  return status === "finalized" || status === "amended";
}

export function isClinicalRecordLocked(visit: {
  stageStatus: string;
  clinicalStatus: string;
}): boolean {
  return visit.stageStatus === "completed" || isClinicallySignedOff(visit.clinicalStatus);
}
