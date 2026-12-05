/**
 * In-memory stand-in for the outbox claim statement (`UPDATE … FOR UPDATE SKIP
 * LOCKED … RETURNING *`) used by the ZATCA unit tests' mock databases. The real
 * statement is exercised against PostgreSQL in
 * server/__tests__/zatca-outbox.integration.test.ts.
 */

function flatten(query: any, text: string[], params: unknown[], seen = new Set<any>()) {
  if (!query || seen.has(query)) return;
  seen.add(query);
  const chunks: any[] = query.queryChunks ?? [];
  for (const chunk of chunks) {
    if (chunk == null) continue;
    if (typeof chunk === "string" || typeof chunk === "number") {
      params.push(chunk);
    } else if (chunk.queryChunks) {
      flatten(chunk, text, params, seen);
    } else if (Array.isArray(chunk.value)) {
      text.push(chunk.value.join(""));
    } else if ("value" in chunk) {
      params.push(chunk.value);
    }
  }
}

const toSnake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Returns `RETURNING *` rows for a claim statement, `[]` for anything else. */
export function simulateOutboxClaim(outboxRows: any[], query: any): any[] {
  const text: string[] = [];
  const params: unknown[] = [];
  flatten(query, text, params);
  const statement = text.join(" ");
  if (!statement.includes("SKIP LOCKED")) return [];

  // Parameter order follows the statement: lockedBy, lease seconds, then the
  // optional practice/job filters, then the batch size.
  const lockedBy = params[0] as string;
  const leaseSeconds = Number(params[1]);
  const batchSize = Number(params[params.length - 1]);
  const filters = params.slice(2, -1);
  const byPractice = statement.includes("practice_id =");
  const byJob = statement.includes("id IN (") && statement.includes("AND id IN");
  const now = Date.now();

  const due = outboxRows.filter((row) => {
    if (row.deletedAt) return false;
    if (byPractice && !filters.includes(row.practiceId)) return false;
    if (byJob && !filters.includes(row.id)) return false;
    if (row.status === "pending") return true;
    if (row.status === "failed") {
      return !row.nextRetryAt || new Date(row.nextRetryAt).getTime() <= now + 50;
    }
    if (row.status === "processing") {
      return !row.lockedUntil || new Date(row.lockedUntil).getTime() < now;
    }
    return false;
  });

  return due.slice(0, batchSize).map((row) => {
    Object.assign(row, {
      status: "processing",
      lockedBy,
      lockedUntil: new Date(now + leaseSeconds * 1000),
      updatedAt: new Date(now),
    });
    return Object.fromEntries(Object.entries(row).map(([k, v]) => [toSnake(k), v]));
  });
}
