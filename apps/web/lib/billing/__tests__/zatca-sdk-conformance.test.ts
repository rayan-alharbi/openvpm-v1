/**
 * ZATCA SDK conformance harness.
 *
 * Builds the five golden documents (simplified/standard invoice, simplified/
 * standard credit note, standard debit note) through the real code path, then
 * runs the official ZATCA e-invoicing SDK ("fatoora" CLI) against each one and
 * writes a report. Skipped unless ZATCA_SDK_HOME points at an extracted SDK.
 *
 * See docs/compliance/zatca-conformance-report.md for how to obtain and install
 * the SDK and how to read the report.
 *
 * Environment:
 *   ZATCA_SDK_HOME          SDK root (contains Apps/, Data/, Configuration/). Required.
 *   ZATCA_SDK_CERT          Signing certificate; default Data/Certificates/cert.pem.
 *   ZATCA_SDK_PRIVATE_KEY   Matching key; default Data/Certificates/ec-secp256k1-priv-key.pem.
 *   ZATCA_SDK_CLI           CLI launcher; default Apps/fatoora(.bat).
 *   ZATCA_SDK_VALIDATE_ARGS Arguments for validation, "{file}" is replaced. Default
 *                           "-validate -invoice {file}".
 *   ZATCA_SDK_HASH_ARGS     Arguments for hash generation. Default
 *                           "-generateHash -invoice {file}".
 *   ZATCA_SDK_OUT           Output folder; default a new temp folder.
 *
 * The default arguments are NOT confirmed against an SDK copy (none was
 * available when this harness was written). Check them with `fatoora -help`
 * and override through the variables above if they differ. The raw SDK output
 * is kept in the report so a wrong flag is visible rather than silent.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildGoldenDocument, GOLDEN_DOCUMENT_KINDS, type GoldenDocument } from "./fixtures/zatca-golden-documents";
import { decodeZatcaPhase2QrCode } from "../zatca-crypto";

const SDK_HOME = process.env.ZATCA_SDK_HOME?.trim();

function readPemFile(file: string, label: "CERTIFICATE" | "EC PRIVATE KEY"): string {
  const text = fs.readFileSync(file, "utf8").trim();
  if (text.includes("-----BEGIN")) return text;
  // The SDK ships some keys/certificates as bare base64.
  const body = text.replace(/\s+/g, "").match(/.{1,64}/g)?.join("\n") ?? text;
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
}

function runSdk(cli: string, argTemplate: string, file: string, sdkHome: string): { code: number; output: string } {
  const args = argTemplate.split(/\s+/).filter(Boolean).map((a) => a.replace("{file}", file));
  const env = { ...process.env };
  const config = path.join(sdkHome, "Configuration", "config.json");
  if (!env.SDK_CONFIG && fs.existsSync(config)) env.SDK_CONFIG = config;
  const isBat = /\.(bat|cmd)$/i.test(cli);
  try {
    const output = execFileSync(isBat ? "cmd.exe" : cli, isBat ? ["/c", cli, ...args] : args, {
      cwd: path.dirname(cli),
      env,
      encoding: "utf8",
      timeout: 120_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, output };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string; message: string };
    return { code: e.status ?? -1, output: `${e.stdout ?? ""}\n${e.stderr ?? ""}\n${e.message}` };
  }
}

/** Lines that look like validation errors. Heuristic: confirm against real SDK output. */
function errorLines(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /(^|[\s\[:])(ERROR|FAILED)([\s\]:]|$)/.test(l));
}

function warningLines(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /(^|[\s\[:])WARNING([\s\]:]|$)/i.test(l));
}

describe.skipIf(!SDK_HOME)("ZATCA SDK conformance (requires ZATCA_SDK_HOME)", () => {
  it("validates the five golden documents with the official SDK", () => {
    const sdkHome = SDK_HOME!;
    const certFile = process.env.ZATCA_SDK_CERT || path.join(sdkHome, "Data", "Certificates", "cert.pem");
    const keyFile =
      process.env.ZATCA_SDK_PRIVATE_KEY || path.join(sdkHome, "Data", "Certificates", "ec-secp256k1-priv-key.pem");
    const cli =
      process.env.ZATCA_SDK_CLI ||
      path.join(sdkHome, "Apps", process.platform === "win32" ? "fatoora.bat" : "fatoora");
    for (const [label, file] of [
      ["certificate", certFile],
      ["private key", keyFile],
      ["CLI", cli],
    ]) {
      if (!fs.existsSync(file)) throw new Error(`ZATCA SDK ${label} not found at ${file}`);
    }
    const validateArgs = process.env.ZATCA_SDK_VALIDATE_ARGS || "-validate -invoice {file}";
    const hashArgs = process.env.ZATCA_SDK_HASH_ARGS || "-generateHash -invoice {file}";
    const outDir = process.env.ZATCA_SDK_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "zatca-conformance-"));
    fs.mkdirSync(outDir, { recursive: true });

    const certificate = readPemFile(certFile, "CERTIFICATE");
    const privateKey = readPemFile(keyFile, "EC PRIVATE KEY");

    const report: string[] = [
      "# ZATCA SDK conformance run",
      "",
      `- Run at: ${new Date().toISOString()}`,
      `- SDK: ${path.basename(sdkHome)}`,
      `- Validate args: \`${validateArgs}\``,
      `- Hash args: \`${hashArgs}\``,
      "",
    ];
    const failures: string[] = [];

    GOLDEN_DOCUMENT_KINDS.forEach((kind, i) => {
      const doc: GoldenDocument = buildGoldenDocument(kind, privateKey, certificate, i + 1);
      const file = path.join(outDir, `${kind}.xml`);
      fs.writeFileSync(file, doc.signedXml, "utf8");

      const validation = runSdk(cli, validateArgs, file, sdkHome);
      const hash = runSdk(cli, hashArgs, file, sdkHome);
      const sdkHash = hash.output.match(/[A-Za-z0-9+/]{43}=/)?.[0] ?? null;
      const errors = errorLines(validation.output);
      const warnings = warningLines(validation.output);
      const qr = decodeZatcaPhase2QrCode(doc.qrCode);

      report.push(
        `## ${kind}`,
        "",
        `- Validation exit code: ${validation.code}`,
        `- Errors: ${errors.length === 0 ? "none" : ""}`,
        ...errors.map((e) => `  - \`${e}\``),
        `- Warnings: ${warnings.length === 0 ? "none" : ""}`,
        ...warnings.map((w) => `  - \`${w}\``),
        `- Our hash: \`${doc.invoiceHash}\``,
        `- SDK hash: \`${sdkHash ?? "(not found in output)"}\` → ${sdkHash === doc.invoiceHash ? "match" : "MISMATCH"}`,
        `- QR tags present: ${Object.keys(qr.tags).join(", ")}`,
        "",
        "<details><summary>Raw SDK output</summary>",
        "",
        "```",
        validation.output.trim(),
        "---",
        hash.output.trim(),
        "```",
        "",
        "</details>",
        ""
      );

      if (validation.code !== 0 || errors.length > 0) failures.push(`${kind}: validation`);
      if (sdkHash !== doc.invoiceHash) failures.push(`${kind}: hash`);
    });

    const reportFile = path.join(outDir, "report.md");
    fs.writeFileSync(reportFile, report.join("\n"), "utf8");
    console.info(`ZATCA conformance report: ${reportFile}`);

    expect(failures, `see ${reportFile}`).toEqual([]);
  });
});
