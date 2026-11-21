import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { PRACTICE_EXPORT_SECTIONS } from "../export";

const script = existsSync(resolve("scripts/verify-backup-evidence.mjs"))
  ? resolve("scripts/verify-backup-evidence.mjs")
  : resolve(__dirname, "../../../scripts/verify-backup-evidence.mjs");
const tempDirectories: string[] = [];
const practiceId = "11111111-1111-4111-8111-111111111111";
const backupDate = "2026-08-10";
const exportedAt = "2026-08-10T09:30:00.000Z";

function sha256(body: Buffer): string {
  return createHash("sha256").update(body).digest("hex");
}

function evidenceFixture(
  options: {
    omitVersion?: boolean;
    beforeLabReports?: boolean;
    providerNullVersion?: boolean;
    formatVersion?: number;
    includeSaudiSections?: boolean;
  } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "openvpm-backup-evidence-"));
  tempDirectories.push(directory);
  const objectPath = join(directory, "backup.json");
  const catalogPath = join(directory, "catalog.json");
  const sections = Object.fromEntries(
    PRACTICE_EXPORT_SECTIONS.map((section) => [section, []]),
  ) as Record<string, unknown[]>;
  if (options.beforeLabReports) {
    delete sections.labReportReceipts;
    delete sections.labReportDecisions;
  }
  sections.clients = [{ id: "client-1" }, { id: "client-2" }];
  sections.patients = [
    { id: "patient-1" },
    { id: "patient-2" },
    { id: "patient-3" },
  ];
  if (options.includeSaudiSections) {
    sections.herds = [{ id: "herd-1", name: "Al-Safwa Camels" }];
    sections.zatcaInvoices = [{ id: "inv-1", uuid: "z-1" }];
    sections.inventoryBatches = [{ id: "batch-1", batchNumber: "B123" }];
  }
  const counts = Object.fromEntries(
    Object.keys(sections).map((section) => [
      section,
      sections[section]!.length,
    ]),
  );
  const formatVersion = options.formatVersion ?? 10;
  const objectBody = Buffer.from(
    JSON.stringify({
      formatVersion,
      practiceId,
      exportedAt,
      counts,
      ...sections,
    }),
  );
  const checksumSha256 = sha256(objectBody);
  const objectKey =
    `database-backups/v2/${practiceId}/${backupDate}/` +
    `${checksumSha256}.json`;
  const catalogBody = Buffer.from(
    JSON.stringify({
      catalogFormatVersion: 2,
      practiceId,
      backupDate,
      exportedAt,
      objectKey,
      checksumSha256,
      fileSizeBytes: objectBody.byteLength,
      exportFormatVersion: formatVersion,
      counts,
      contentType: "application/json",
      objectEtag: '"replica-etag"',
      objectVersionId: options.omitVersion
        ? null
        : options.providerNullVersion
          ? "null"
          : "replica-version-17",
    }),
  );
  const catalogKey =
    `database-backup-catalog/v2/${practiceId}/${backupDate}/` +
    `${sha256(catalogBody)}.json`;
  writeFileSync(objectPath, objectBody);
  writeFileSync(catalogPath, catalogBody);
  return { catalogKey, catalogPath, objectPath };
}

function run(fixture: ReturnType<typeof evidenceFixture>) {
  return spawnSync(
    process.execPath,
    [
      script,
      "--catalog",
      fixture.catalogPath,
      "--catalog-key",
      fixture.catalogKey,
      "--object",
      fixture.objectPath,
      "--expected-practice",
      practiceId,
      "--expected-date",
      backupDate,
    ],
    { encoding: "utf8" },
  );
}

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("backup recovery evidence CLI", () => {
  it("accepts an intact v8 backup created before lab-report intake sections existed", () => {
    const result = run(evidenceFixture({ beforeLabReports: true }));
    expect(result.status).toBe(0);
  });
  it("verifies checksum-addressed catalog and exact-version recovery evidence without restoring", () => {
    const result = run(evidenceFixture());

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: "artifact_integrity_verified",
      verificationScope: "artifact_integrity_and_canonical_counts",
      applicationRestoreValidationPerformed: false,
      restorePerformed: false,
      practiceId,
      backupDate,
      objectVersionId: "replica-version-17",
      fileSizeBytes: expect.any(Number),
      counts: { clients: 2, patients: 3 },
    });
  });

  it("rejects the provider-null sentinel as exact-version evidence", () => {
    const result = run(evidenceFixture({ providerNullVersion: true }));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "objectVersionId must identify a versioned object",
    );
  });

  it("rejects artifacts outside the one canonical supported export format", () => {
    const result = run(evidenceFixture({ formatVersion: 7 }));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("exportFormatVersion must be 10");
  });

  it("checks catalog counts against the actual canonical section arrays", () => {
    const fixture = evidenceFixture();
    const backup = JSON.parse(
      readFileSync(fixture.objectPath, "utf8"),
    ) as Record<string, unknown>;
    backup.clients = [];
    const objectBody = Buffer.from(JSON.stringify(backup));
    writeFileSync(fixture.objectPath, objectBody);
    const objectChecksum = sha256(objectBody);
    const catalog = JSON.parse(
      readFileSync(fixture.catalogPath, "utf8"),
    ) as Record<string, unknown>;
    catalog.checksumSha256 = objectChecksum;
    catalog.fileSizeBytes = objectBody.byteLength;
    catalog.objectKey =
      `database-backups/v2/${practiceId}/${backupDate}/` +
      `${objectChecksum}.json`;
    const catalogBody = Buffer.from(JSON.stringify(catalog));
    writeFileSync(fixture.catalogPath, catalogBody);
    fixture.catalogKey =
      `database-backup-catalog/v2/${practiceId}/${backupDate}/` +
      `${sha256(catalogBody)}.json`;

    const result = run(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "backup object count for clients does not match its actual rows",
    );
  });

  it("rejects a catalog that cannot identify an exact provider version", () => {
    const result = run(evidenceFixture({ omitVersion: true }));

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      "objectVersionId must be a non-empty string",
    );
  });

  it("rejects object bytes that no longer match the immutable catalog", () => {
    const fixture = evidenceFixture();
    writeFileSync(fixture.objectPath, '{"tampered":true}');

    const result = run(fixture);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/byte length|checksum/);
  });

  it("verifies backup evidence containing populated Saudi sections", () => {
    const result = run(evidenceFixture({ includeSaudiSections: true }));

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const parsed = JSON.parse(result.stdout);
    expect(parsed).toMatchObject({
      status: "artifact_integrity_verified",
      exportFormatVersion: 10,
      counts: expect.objectContaining({
        clients: 2,
        patients: 3,
        herds: 1,
        zatcaInvoices: 1,
        inventoryBatches: 1,
      }),
    });
  });

  it("checks catalog counts against actual Saudi section arrays", () => {
    const fixture = evidenceFixture({ includeSaudiSections: true });
    const backup = JSON.parse(
      readFileSync(fixture.objectPath, "utf8"),
    ) as Record<string, unknown>;
    backup.herds = [];
    const objectBody = Buffer.from(JSON.stringify(backup));
    writeFileSync(fixture.objectPath, objectBody);
    const objectChecksum = sha256(objectBody);
    const catalog = JSON.parse(
      readFileSync(fixture.catalogPath, "utf8"),
    ) as Record<string, unknown>;
    catalog.checksumSha256 = objectChecksum;
    catalog.fileSizeBytes = objectBody.byteLength;
    catalog.objectKey =
      `database-backups/v2/${practiceId}/${backupDate}/` +
      `${objectChecksum}.json`;
    const catalogBody = Buffer.from(JSON.stringify(catalog));
    writeFileSync(fixture.catalogPath, catalogBody);
    fixture.catalogKey =
      `database-backup-catalog/v2/${practiceId}/${backupDate}/` +
      `${sha256(catalogBody)}.json`;

    const result = run(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "backup object count for herds does not match its actual rows",
    );
  });

  it("rejects catalog counts with negative numbers (bounds checking)", () => {
    const fixture = evidenceFixture();
    const catalog = JSON.parse(
      readFileSync(fixture.catalogPath, "utf8"),
    ) as Record<string, unknown>;
    (catalog.counts as Record<string, number>).clients = -1;
    const catalogBody = Buffer.from(JSON.stringify(catalog));
    writeFileSync(fixture.catalogPath, catalogBody);
    fixture.catalogKey =
      `database-backup-catalog/v2/${practiceId}/${backupDate}/` +
      `${sha256(catalogBody)}.json`;

    const result = run(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "catalog counts contains an invalid section count",
    );
  });

  it("rejects catalog reporting size over 50 MB bound", () => {
    const fixture = evidenceFixture();
    const catalog = JSON.parse(
      readFileSync(fixture.catalogPath, "utf8"),
    ) as Record<string, unknown>;
    catalog.fileSizeBytes = 50_000_001;
    const catalogBody = Buffer.from(JSON.stringify(catalog));
    writeFileSync(fixture.catalogPath, catalogBody);
    fixture.catalogKey =
      `database-backup-catalog/v2/${practiceId}/${backupDate}/` +
      `${sha256(catalogBody)}.json`;

    const result = run(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "cataloged backup exceeds the supported 50 MB restore cap",
    );
  });
});
