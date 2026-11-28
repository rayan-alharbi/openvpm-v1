import { describe, expect, it } from "vitest";
import { chunkCsvText, chunkRecords } from "../import";
import { parseCsv } from "../parse";

describe("CSV Batching & Chunking", () => {
  it("chunks records into configurable batch sizes and preserves source row indices", () => {
    const records = Array.from({ length: 250 }, (_, i) => ({
      id: `item-${i + 1}`,
      name: `Record ${i + 1}`,
    }));
    const sourceRows = Array.from({ length: 250 }, (_, i) => (i + 1) * 2);

    const batches = chunkRecords(records, 100, sourceRows);
    expect(batches).toHaveLength(3);

    expect(batches[0]!.batchIndex).toBe(0);
    expect(batches[0]!.records).toHaveLength(100);
    expect(batches[0]!.startRow).toBe(2);
    expect(batches[0]!.endRow).toBe(200);

    expect(batches[1]!.batchIndex).toBe(1);
    expect(batches[1]!.records).toHaveLength(100);
    expect(batches[1]!.startRow).toBe(202);
    expect(batches[1]!.endRow).toBe(400);

    expect(batches[2]!.batchIndex).toBe(2);
    expect(batches[2]!.records).toHaveLength(50);
    expect(batches[2]!.startRow).toBe(402);
    expect(batches[2]!.endRow).toBe(500);
  });

  it("chunks raw CSV text preserving header row and UTF-8 BOM across all batches", () => {
    const lines = ["Name,Species,Count"];
    for (let i = 1; i <= 350; i++) {
      lines.push(`Herd ${i},camelid,${i * 10}`);
    }
    const csv = lines.join("\r\n");

    const result = chunkCsvText(csv, 150);
    expect(result.totalRows).toBe(350);
    expect(result.batchCount).toBe(3);
    expect(result.headers).toEqual(["Name", "Species", "Count"]);

    for (const batchCsv of result.batches) {
      expect(batchCsv.charCodeAt(0)).toBe(0xfeff);
      const parsed = parseCsv(batchCsv);
      expect(parsed.errors).toEqual([]);
      expect(parsed.headers).toEqual(["Name", "Species", "Count"]);
    }

    const firstBatch = parseCsv(result.batches[0]!);
    expect(firstBatch.rows).toHaveLength(150);
    expect(firstBatch.rows[0]!.Name).toBe("Herd 1");

    const lastBatch = parseCsv(result.batches[2]!);
    expect(lastBatch.rows).toHaveLength(50);
    expect(lastBatch.rows[49]!.Name).toBe("Herd 350");
  });

  it("handles empty or single-item records safely", () => {
    expect(chunkRecords([])).toEqual([]);
    const single = chunkRecords([{ x: 1 }], 50);
    expect(single).toHaveLength(1);
    expect(single[0]!.count).toBe(1);
    expect(single[0]!.startRow).toBe(1);
  });
});
