/**
 * Saudi Arabia (ZATCA) Phase 2 Fatoora API Client
 *
 * Implements full integration with the ZATCA E-Invoicing API for:
 * 1. Onboarding & Compliance checks (CSR, CSID issuance, compliance verification)
 * 2. Standard Tax Invoices Clearance (B2B - real-time clearance with ZATCA stamp)
 * 3. Simplified Tax Invoices Reporting (B2C - reporting within 24 hours)
 * 4. CSID Renewal (production CSID renewal cycle)
 *
 * Resilience & Reliability Features:
 * - Isolated environments: local (in-memory mock engine), simulation (sandbox), production (live core)
 * - Strict production safety guard preventing test certificates, sandbox VATs, or mock OTPs in live mode
 * - Deterministic error classification: transient (network, timeout, 5xx server errors for outbox retry)
 *   vs fatal non-transient (validation rejections, 401 auth revocation, production violations)
 * - Complete status matrix extraction for unified result processing
 * - Strict 24-hour deadline verification helper for simplified invoice reporting
 */

export type ZatcaEnvironment = "local" | "simulation" | "production";

export const ZATCA_BASE_URLS: Record<ZatcaEnvironment, string> = {
  local: "http://localhost:local-mock/e-invoicing",
  simulation: "https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation",
  production: "https://gw-fatoora.zatca.gov.sa/e-invoicing/core",
};

export const ZATCA_REPORTING_DEADLINE_HOURS = 24;
export const ZATCA_REPORTING_DEADLINE_MS = ZATCA_REPORTING_DEADLINE_HOURS * 60 * 60 * 1000;

// Official ZATCA simulation sandbox test VAT number
export const ZATCA_SANDBOX_TEST_VAT = "300075588700003";

/**
 * ZATCA API Version & Header constants
 */
export const ZATCA_API_VERSION = "V2";
export const ZATCA_DEFAULT_LANGUAGE = "en";

// ============================================================================
// Types & Interfaces
// ============================================================================

export interface ZatcaValidationMessage {
  type?: "INFO" | "WARNING" | "ERROR" | string;
  code: string;
  category?: string;
  message: string;
  status?: string;
}

export interface ZatcaValidationResults {
  infoMessages: ZatcaValidationMessage[];
  warningMessages: ZatcaValidationMessage[];
  errorMessages: ZatcaValidationMessage[];
}

export type ZatcaClearanceStatus = "CLEARED" | "NOT_CLEARED";
export type ZatcaReportingStatus = "REPORTED" | "NOT_REPORTED";

export interface ZatcaCsidResponse {
  requestID: string | number;
  dispositionFlag: "ISSUED" | "REJECTED" | string;
  binarySecurityToken: string; // Base64 encoded X.509 certificate
  secret: string; // API Secret
  errors?: ZatcaValidationMessage[] | null;
}

export interface ZatcaComplianceInvoiceParams {
  invoiceHash: string;
  uuid: string;
  invoice: string; // Base64 encoded signed XML
}

export interface ZatcaComplianceInvoiceResponse {
  status: "PASS" | "ERROR" | "WARNING" | string;
  validationResults: ZatcaValidationResults;
  clearedInvoice?: string;
  reportingStatus?: string;
  clearanceStatus?: string;
}

export interface ZatcaClearanceParams {
  invoiceHash: string;
  uuid: string;
  invoiceBase64?: string;
  invoice?: string;
}

export interface ZatcaClearanceResponse {
  clearanceStatus: ZatcaClearanceStatus;
  clearedInvoice: string; // Base64 signed & stamped XML
  validationResults: ZatcaValidationResults;
}

export interface ZatcaReportParams {
  invoiceHash: string;
  uuid: string;
  invoiceBase64?: string;
  invoice?: string;
  issueDate?: string | Date;
  enforceDeadline?: boolean;
}

export interface ZatcaReportingResponse {
  reportingStatus: ZatcaReportingStatus;
  validationResults: ZatcaValidationResults;
  deadlineCheck?: ZatcaDeadlineCheck;
}

export interface ZatcaDeadlineCheck {
  isExpired: boolean;
  elapsedMs: number;
  elapsedHours: number;
  remainingMs: number;
  remainingHours: number;
  issuedAt: Date;
  deadline: Date;
}

export interface ZatcaStatusMatrix {
  clearanceStatus?: ZatcaClearanceStatus;
  reportingStatus?: ZatcaReportingStatus;
  isSuccess: boolean;
  hasWarnings: boolean;
  hasErrors: boolean;
  warnings: string[];
  errors: string[];
  info: string[];
  validationResults: ZatcaValidationResults;
  rawResponse?: unknown;
}

export interface ZatcaRequestOptions {
  csid?: string;
  secret?: string;
  timeoutMs?: number;
  throwOnRejection?: boolean;
}

export interface ZatcaMockConfig {
  simulateNetworkError?: boolean;
  simulateTimeout?: boolean;
  simulateServerError?: number; // e.g. 500, 502, 503, 504
  simulateAuthError?: boolean; // 401
  simulateRejection?: boolean; // 400
  customClearanceResponse?: Partial<ZatcaClearanceResponse>;
  customReportingResponse?: Partial<ZatcaReportingResponse>;
  customCsidResponse?: Partial<ZatcaCsidResponse>;
}

export interface ZatcaClientConfig {
  environment: ZatcaEnvironment;
  baseUrl?: string;
  csid?: string;
  secret?: string;
  vatNumber?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  mockConfig?: ZatcaMockConfig;
}

// ============================================================================
// Custom Error Hierarchy
// ============================================================================

export class ZatcaError extends Error {
  readonly isTransient: boolean;
  readonly statusCode?: number;
  readonly category: string;

  constructor(
    message: string,
    options?: {
      isTransient?: boolean;
      statusCode?: number;
      category?: string;
      cause?: unknown;
    }
  ) {
    super(message);
    this.name = this.constructor.name;
    this.isTransient = options?.isTransient ?? false;
    this.statusCode = options?.statusCode;
    this.category = options?.category ?? "GENERAL";
    if (options?.cause) {
      this.cause = options?.cause;
    }
  }
}

/**
 * Thrown when production configuration or payload contains mock/test credentials.
 * Strictly non-transient.
 */
export class ZatcaProductionGuardError extends ZatcaError {
  constructor(message: string, public readonly violations: string[]) {
    super(`[ZATCA Production Guard] ${message}`, {
      isTransient: false,
      category: "PRODUCTION_GUARD",
    });
  }
}

/**
 * Thrown when a simplified tax invoice is reported after the mandatory 24-hour statutory deadline.
 * Non-transient.
 */
export class ZatcaDeadlineExceededError extends ZatcaError {
  constructor(message: string, public readonly deadlineCheck: ZatcaDeadlineCheck) {
    super(message, {
      isTransient: false,
      category: "DEADLINE_EXCEEDED",
    });
  }
}

/**
 * Transient network failures (DNS, socket reset, ECONNREFUSED, fetch failure).
 * Safe to retry via outbox.
 */
export class ZatcaNetworkError extends ZatcaError {
  constructor(message: string, cause?: unknown) {
    super(message, {
      isTransient: true,
      category: "NETWORK",
      cause,
    });
  }
}

/**
 * Transient request timeout (connection or gateway timeout).
 * Safe to retry via outbox.
 */
export class ZatcaTimeoutError extends ZatcaError {
  constructor(message: string, public readonly timeoutMs: number) {
    super(message, {
      isTransient: true,
      statusCode: 408,
      category: "TIMEOUT",
    });
  }
}

/**
 * Non-transient authentication failure (401 Unauthorized / revoked CSID).
 * Requires manual or automated certificate re-issuance/renewal.
 */
export class ZatcaAuthError extends ZatcaError {
  constructor(message: string, statusCode = 401, public readonly details?: unknown) {
    super(message, {
      isTransient: false,
      statusCode,
      category: "AUTHENTICATION",
    });
  }
}

/**
 * Transient server failure from ZATCA gateway (HTTP 500, 502, 503, 504).
 * Safe to retry via outbox.
 */
export class ZatcaServerError extends ZatcaError {
  constructor(message: string, statusCode: number, public readonly details?: unknown) {
    super(message, {
      isTransient: true,
      statusCode,
      category: "SERVER",
    });
  }
}

/**
 * Non-transient schema, business rule, or invoice hash validation failure (HTTP 400).
 * Cannot be retried without fixing invoice XML or data.
 */
export class ZatcaRejectionError extends ZatcaError {
  readonly clearanceStatus?: ZatcaClearanceStatus;
  readonly reportingStatus?: ZatcaReportingStatus;

  constructor(
    message: string,
    public readonly validationResults: ZatcaValidationResults,
    statusCode = 400,
    public readonly rawResponse?: unknown
  ) {
    super(message, {
      isTransient: false,
      statusCode,
      category: "VALIDATION_REJECTION",
    });
    if (rawResponse && typeof rawResponse === "object") {
      const resp = rawResponse as Record<string, unknown>;
      if (resp.clearanceStatus === "CLEARED" || resp.clearanceStatus === "NOT_CLEARED") {
        this.clearanceStatus = resp.clearanceStatus;
      }
      if (resp.reportingStatus === "REPORTED" || resp.reportingStatus === "NOT_REPORTED") {
        this.reportingStatus = resp.reportingStatus;
      }
    }
  }
}

// ============================================================================
// Helpers & Utility Functions
// ============================================================================

function toBase64(str: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(str, "utf-8").toString("base64");
  }
  return btoa(unescape(encodeURIComponent(str)));
}

function tryDecodeBase64(str: string): string {
  try {
    if (typeof Buffer !== "undefined") {
      return Buffer.from(str, "base64").toString("utf-8");
    }
    return atob(str);
  } catch {
    return str;
  }
}

/**
 * The CSID APIs take the CSR as base64 of its PEM text ("LS0tLS1CRUdJTi…").
 * A PEM CSR is encoded; a value that is already base64 is passed through.
 */
export function encodeCsrForZatca(csr: string): string {
  const trimmed = (csr || "").trim();
  if (/-----BEGIN [A-Z ]*CERTIFICATE REQUEST-----/.test(trimmed)) {
    return toBase64(trimmed.split(/\r?\n/).join("\n") + "\n");
  }
  return trimmed;
}

/**
 * Helper to determine whether an error can be safely retried in the outbox processor.
 */
export function isTransientZatcaError(error: unknown): boolean {
  if (error instanceof ZatcaError) {
    return error.isTransient;
  }
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return true;
    }
    const msg = error.message.toLowerCase();
    if (
      msg.includes("timeout") ||
      msg.includes("econnrefused") ||
      msg.includes("enotfound") ||
      msg.includes("etimedout") ||
      msg.includes("econnreset") ||
      msg.includes("network") ||
      msg.includes("fetch failed")
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Validates whether a simplified invoice is within the statutory 24-hour reporting deadline.
 */
export function verifyReportingDeadline(
  issueDate: string | Date,
  referenceDate: Date = new Date()
): ZatcaDeadlineCheck {
  const issuedAt = typeof issueDate === "string" ? new Date(issueDate) : issueDate;
  if (isNaN(issuedAt.getTime())) {
    throw new Error(`Invalid issueDate provided for ZATCA deadline check: ${issueDate}`);
  }

  const deadline = new Date(issuedAt.getTime() + ZATCA_REPORTING_DEADLINE_MS);
  const elapsedMs = referenceDate.getTime() - issuedAt.getTime();
  const remainingMs = deadline.getTime() - referenceDate.getTime();
  const isExpired = elapsedMs > ZATCA_REPORTING_DEADLINE_MS;
  const elapsedHours = elapsedMs / (60 * 60 * 1000);
  const remainingHours = Math.max(0, remainingMs / (60 * 60 * 1000));

  return {
    isExpired,
    elapsedMs,
    elapsedHours,
    remainingMs,
    remainingHours,
    issuedAt,
    deadline,
  };
}

/**
 * Throws ZatcaDeadlineExceededError if issueDate exceeds the 24-hour statutory deadline.
 */
export function assertWithinReportingDeadline(
  issueDate: string | Date,
  referenceDate: Date = new Date()
): void {
  const check = verifyReportingDeadline(issueDate, referenceDate);
  if (check.isExpired) {
    throw new ZatcaDeadlineExceededError(
      `Simplified invoice reported past 24-hour deadline. Issued: ${check.issuedAt.toISOString()}, Deadline: ${check.deadline.toISOString()} (${check.elapsedHours.toFixed(1)}h elapsed)`,
      check
    );
  }
}

/**
 * Inspects a value for mock/test strings.
 */
function checkMockString(name: string, value: string, options?: { minLength?: number }): string[] {
  const issues: string[] = [];
  const val = value.trim();
  const valLower = val.toLowerCase();
  const mockKeywords = [
    "mock",
    "test",
    "dummy",
    "sandbox",
    "simulation",
    "fake",
    "sample",
    "changeme",
    "demo",
    "placeholder",
  ];

  for (const kw of mockKeywords) {
    if (valLower.includes(kw)) {
      issues.push(
        `${name} contains test/mock indicator ('${kw}') which is strictly forbidden in production.`
      );
      break;
    }
  }

  if (options?.minLength && val.length < options.minLength) {
    issues.push(
      `${name} length (${val.length}) is suspiciously short for production credentials (minimum expected: ${options.minLength}).`
    );
  }

  return issues;
}

/**
 * Verifies that the client configuration contains genuine production credentials.
 */
export function assertProductionConfigSafe(config: ZatcaClientConfig): void {
  if (config.environment !== "production") {
    return;
  }

  const violations: string[] = [];

  // 1. VAT Number validation
  if (!config.vatNumber) {
    violations.push(
      "A valid 15-digit Saudi VAT registration number is mandatory in production environment."
    );
  } else {
    const vat = config.vatNumber.trim();
    if (!/^3\d{13}3$/.test(vat)) {
      violations.push(
        `VAT number '${vat}' is invalid. Saudi VAT numbers must be exactly 15 digits, starting and ending with 3.`
      );
    }

    const KNOWN_TEST_VATS = [
      ZATCA_SANDBOX_TEST_VAT,
      "300000000000003",
      "311111111111113",
      "399999999999993",
      "333333333333333",
      "312345678901233",
    ];

    if (KNOWN_TEST_VATS.includes(vat) || /^3(\d)\1{12}3$/.test(vat)) {
      violations.push(
        `VAT number '${vat}' is a known simulation/sandbox test VAT number and is prohibited in production.`
      );
    }
  }

  // 2. CSID validation (if provided)
  if (config.csid) {
    const csidViolations = checkMockString("CSID", config.csid, { minLength: 64 });
    violations.push(...csidViolations);

    const csidLower = config.csid.toLowerCase();
    if (
      csidLower.includes("mock_production_certificate") ||
      csidLower.includes("mock_compliance_certificate") ||
      csidLower.includes("zatca-code-signing-test") ||
      csidLower.includes("test ca") ||
      csidLower.includes("simulation ca")
    ) {
      violations.push(
        "CSID appears to be a mock or test CA certificate, which is prohibited in production."
      );
    }
  }

  // 3. Secret validation (if provided)
  if (config.secret) {
    const secretViolations = checkMockString("Secret", config.secret, { minLength: 12 });
    violations.push(...secretViolations);
  }

  if (violations.length > 0) {
    throw new ZatcaProductionGuardError(
      `Production configuration security audit failed:\n- ${violations.join("\n- ")}`,
      violations
    );
  }
}

/**
 * Validates an OTP for production usage.
 */
export function assertProductionOtpSafe(otp: string): void {
  const cleanOtp = otp.trim();
  const testOtps = ["123456", "000000", "111111", "999999", "123123", "654321"];
  const violations: string[] = [];

  if (!/^\d{6}$/.test(cleanOtp)) {
    violations.push(`OTP '${otp}' must be a 6-digit numeric string.`);
  }

  if (
    testOtps.includes(cleanOtp) ||
    cleanOtp.toLowerCase().includes("test") ||
    cleanOtp.toLowerCase().includes("mock")
  ) {
    violations.push(
      `OTP '${cleanOtp}' is a known test OTP (such as sandbox '123456') and is prohibited in production.`
    );
  }

  if (violations.length > 0) {
    throw new ZatcaProductionGuardError(
      `Production OTP validation failed:\n- ${violations.join("\n- ")}`,
      violations
    );
  }
}

/**
 * Validates a CSR for production usage.
 */
export function assertProductionCsrSafe(csr: string): void {
  const violations = checkMockString("CSR", csr, { minLength: 100 });
  if (violations.length > 0) {
    throw new ZatcaProductionGuardError(
      `Production CSR validation failed:\n- ${violations.join("\n- ")}`,
      violations
    );
  }
}

/**
 * Standardizes extraction of clearanceStatus, reportingStatus, warning list, and error list
 * into a typed status matrix structure.
 */
export function extractStatusMatrix(
  input:
    | ZatcaClearanceResponse
    | ZatcaReportingResponse
    | ZatcaComplianceInvoiceResponse
    | ZatcaRejectionError
    | unknown
): ZatcaStatusMatrix {
  if (input instanceof ZatcaRejectionError) {
    const vr = input.validationResults;
    const errors = (vr.errorMessages || []).map((m) =>
      m.code ? `[${m.code}] ${m.message}` : m.message
    );
    const warnings = (vr.warningMessages || []).map((m) =>
      m.code ? `[${m.code}] ${m.message}` : m.message
    );
    const info = (vr.infoMessages || []).map((m) =>
      m.code ? `[${m.code}] ${m.message}` : m.message
    );

    return {
      clearanceStatus: input.clearanceStatus,
      reportingStatus: input.reportingStatus,
      isSuccess: false,
      hasWarnings: warnings.length > 0,
      hasErrors: true,
      warnings,
      errors,
      info,
      validationResults: vr,
      rawResponse: input.rawResponse,
    };
  }

  const obj = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;

  const clearanceStatus: ZatcaClearanceStatus | undefined =
    obj.clearanceStatus === "CLEARED" || obj.clearanceStatus === "NOT_CLEARED"
      ? (obj.clearanceStatus as ZatcaClearanceStatus)
      : undefined;

  const reportingStatus: ZatcaReportingStatus | undefined =
    obj.reportingStatus === "REPORTED" || obj.reportingStatus === "NOT_REPORTED"
      ? (obj.reportingStatus as ZatcaReportingStatus)
      : undefined;

  const rawVr = (obj.validationResults ?? {}) as Record<string, unknown>;
  const validationResults: ZatcaValidationResults = {
    infoMessages: Array.isArray(rawVr.infoMessages)
      ? (rawVr.infoMessages as ZatcaValidationMessage[])
      : [],
    warningMessages: Array.isArray(rawVr.warningMessages)
      ? (rawVr.warningMessages as ZatcaValidationMessage[])
      : [],
    errorMessages: Array.isArray(rawVr.errorMessages)
      ? (rawVr.errorMessages as ZatcaValidationMessage[])
      : [],
  };

  // Check for root-level errors array
  if (Array.isArray(obj.errors) && obj.errors.length > 0) {
    for (const err of obj.errors) {
      if (typeof err === "string") {
        validationResults.errorMessages.push({ code: "ERR", message: err });
      } else if (err && typeof err === "object") {
        const item = err as Record<string, unknown>;
        validationResults.errorMessages.push({
          code: String(item.code ?? "ERR"),
          message: String(item.message ?? JSON.stringify(item)),
          category: item.category ? String(item.category) : undefined,
        });
      }
    }
  }

  const errors = validationResults.errorMessages.map((m) =>
    m.code ? `[${m.code}] ${m.message}` : m.message
  );
  const warnings = validationResults.warningMessages.map((m) =>
    m.code ? `[${m.code}] ${m.message}` : m.message
  );
  const info = validationResults.infoMessages.map((m) =>
    m.code ? `[${m.code}] ${m.message}` : m.message
  );

  let isSuccess = false;
  if (clearanceStatus) {
    isSuccess = clearanceStatus === "CLEARED" && errors.length === 0;
  } else if (reportingStatus) {
    isSuccess = reportingStatus === "REPORTED" && errors.length === 0;
  } else if (obj.dispositionFlag) {
    isSuccess = obj.dispositionFlag === "ISSUED" && errors.length === 0;
  } else if (obj.status) {
    isSuccess = (obj.status === "PASS" || obj.status === "SUCCESS") && errors.length === 0;
  } else {
    isSuccess = errors.length === 0;
  }

  return {
    clearanceStatus,
    reportingStatus,
    isSuccess,
    hasWarnings: warnings.length > 0,
    hasErrors: errors.length > 0,
    warnings,
    errors,
    info,
    validationResults,
    rawResponse: input,
  };
}

// ============================================================================
// Main ZATCA API Client
// ============================================================================

export class ZatcaClient {
  readonly environment: ZatcaEnvironment;
  readonly baseUrl: string;
  readonly timeoutMs: number;
  private csid?: string;
  private secret?: string;
  private vatNumber?: string;
  private fetchFn: typeof fetch;
  private mockConfig?: ZatcaMockConfig;

  constructor(config: ZatcaClientConfig) {
    this.environment = config.environment;
    this.baseUrl = config.baseUrl ?? ZATCA_BASE_URLS[config.environment];
    this.timeoutMs = config.timeoutMs ?? 20000;
    this.csid = config.csid;
    this.secret = config.secret;
    this.vatNumber = config.vatNumber;
    this.fetchFn = config.fetchFn ?? globalThis.fetch;
    this.mockConfig = config.mockConfig;

    // Strict guard check on production initialization
    if (this.environment === "production") {
      assertProductionConfigSafe(config);
    }
  }

  public setMockConfig(config: ZatcaMockConfig): void {
    this.mockConfig = config;
  }

  public setCredentials(credentials: { csid?: string; secret?: string; vatNumber?: string }): void {
    if (this.environment === "production") {
      assertProductionConfigSafe({
        environment: "production",
        csid: credentials.csid ?? this.csid,
        secret: credentials.secret ?? this.secret,
        vatNumber: credentials.vatNumber ?? this.vatNumber,
      });
    }
    if (credentials.csid !== undefined) this.csid = credentials.csid;
    if (credentials.secret !== undefined) this.secret = credentials.secret;
    if (credentials.vatNumber !== undefined) this.vatNumber = credentials.vatNumber;
  }

  // --------------------------------------------------------------------------
  // 1. Compliance Checks & Onboarding
  // --------------------------------------------------------------------------

  /**
   * Request a Compliance CSID using an OTP and a PKCS#10 CSR.
   * Endpoint: POST /compliance
   */
  async issueComplianceCsid(
    otp: string,
    csr: string,
    options?: ZatcaRequestOptions
  ): Promise<ZatcaCsidResponse> {
    if (this.environment === "production") {
      assertProductionOtpSafe(otp);
      assertProductionCsrSafe(csr);
    }

    if (this.environment === "local") {
      return this.mockIssueComplianceCsid(otp, csr);
    }

    return this.executeRequest<ZatcaCsidResponse>("/compliance", {
      method: "POST",
      headers: {
        "Accept-Version": ZATCA_API_VERSION,
        "Accept-Language": ZATCA_DEFAULT_LANGUAGE,
        "Content-Type": "application/json",
        OTP: otp,
      },
      body: JSON.stringify({ csr: encodeCsrForZatca(csr) }),
      timeoutMs: options?.timeoutMs,
      throwOnRejection: options?.throwOnRejection ?? true,
    });
  }

  /**
   * Verify a sample compliance invoice against ZATCA rules.
   * Endpoint: POST /compliance/invoices
   */
  async verifyComplianceInvoice(
    params: ZatcaComplianceInvoiceParams,
    options?: ZatcaRequestOptions
  ): Promise<ZatcaComplianceInvoiceResponse> {
    if (this.environment === "local") {
      return this.mockVerifyComplianceInvoice(params);
    }

    const csid = options?.csid ?? this.csid;
    const secret = options?.secret ?? this.secret;

    if (!csid || !secret) {
      throw new ZatcaAuthError(
        "Compliance CSID and secret are required to verify compliance invoices."
      );
    }

    return this.executeRequest<ZatcaComplianceInvoiceResponse>("/compliance/invoices", {
      method: "POST",
      headers: {
        "Accept-Version": ZATCA_API_VERSION,
        "Accept-Language": ZATCA_DEFAULT_LANGUAGE,
        "Content-Type": "application/json",
        Authorization: `Basic ${toBase64(`${csid}:${secret}`)}`,
      },
      body: JSON.stringify({
        invoiceHash: params.invoiceHash,
        uuid: params.uuid,
        invoice: params.invoice,
      }),
      timeoutMs: options?.timeoutMs,
      throwOnRejection: options?.throwOnRejection ?? true,
    });
  }

  /**
   * Issue a Production CSID after successful compliance checks.
   * Endpoint: POST /production/csids
   */
  async issueProductionCsid(
    complianceRequestId: string | number,
    options?: ZatcaRequestOptions
  ): Promise<ZatcaCsidResponse> {
    if (this.environment === "local") {
      return this.mockIssueProductionCsid(complianceRequestId);
    }

    const csid = options?.csid ?? this.csid;
    const secret = options?.secret ?? this.secret;

    if (!csid || !secret) {
      throw new ZatcaAuthError(
        "Compliance CSID and secret are required to issue a Production CSID."
      );
    }

    return this.executeRequest<ZatcaCsidResponse>("/production/csids", {
      method: "POST",
      headers: {
        "Accept-Version": ZATCA_API_VERSION,
        "Accept-Language": ZATCA_DEFAULT_LANGUAGE,
        "Content-Type": "application/json",
        Authorization: `Basic ${toBase64(`${csid}:${secret}`)}`,
      },
      body: JSON.stringify({
        compliance_request_id: complianceRequestId,
        complianceRequestId,
      }),
      timeoutMs: options?.timeoutMs,
      throwOnRejection: options?.throwOnRejection ?? true,
    });
  }

  /**
   * Renew an existing Production CSID.
   * Endpoint: PATCH /production/csids
   */
  async renewProductionCsid(
    otp: string,
    csr: string,
    options?: ZatcaRequestOptions
  ): Promise<ZatcaCsidResponse> {
    if (this.environment === "production") {
      assertProductionOtpSafe(otp);
      assertProductionCsrSafe(csr);
      assertProductionConfigSafe({
        environment: "production",
        csid: options?.csid ?? this.csid,
        secret: options?.secret ?? this.secret,
        vatNumber: this.vatNumber,
      });
    }

    if (this.environment === "local") {
      return this.mockRenewProductionCsid(otp, csr);
    }

    const csid = options?.csid ?? this.csid;
    const secret = options?.secret ?? this.secret;

    if (!csid || !secret) {
      throw new ZatcaAuthError(
        "Current Production CSID and secret are required to renew Production CSID."
      );
    }

    return this.executeRequest<ZatcaCsidResponse>("/production/csids", {
      method: "PATCH",
      headers: {
        "Accept-Version": ZATCA_API_VERSION,
        "Accept-Language": ZATCA_DEFAULT_LANGUAGE,
        "Content-Type": "application/json",
        OTP: otp,
        Authorization: `Basic ${toBase64(`${csid}:${secret}`)}`,
      },
      body: JSON.stringify({ csr: encodeCsrForZatca(csr) }),
      timeoutMs: options?.timeoutMs,
      throwOnRejection: options?.throwOnRejection ?? true,
    });
  }

  // --------------------------------------------------------------------------
  // 2. Clearance (Standard Invoices / B2B)
  // --------------------------------------------------------------------------

  /**
   * Submit a Standard Invoice or Note for real-time ZATCA clearance.
   * Endpoint: POST /invoices/clearance/single
   * Headers: Accept-Version: V2, Accept-Language: en, Clearance-Status: 1, Basic Auth
   */
  async clearInvoice(
    params: ZatcaClearanceParams,
    options?: ZatcaRequestOptions
  ): Promise<ZatcaClearanceResponse> {
    const invoiceBase64 = params.invoiceBase64 ?? params.invoice;
    if (!invoiceBase64) {
      throw new ZatcaError("invoiceBase64 (or invoice) is required for invoice clearance", {
        category: "VALIDATION",
      });
    }

    if (this.environment === "local") {
      return this.mockClearInvoice({
        invoiceHash: params.invoiceHash,
        uuid: params.uuid,
        invoiceBase64,
      });
    }

    const csid = options?.csid ?? this.csid;
    const secret = options?.secret ?? this.secret;

    if (!csid || !secret) {
      throw new ZatcaAuthError(
        "Production CSID and secret are required for standard invoice clearance."
      );
    }

    if (this.environment === "production") {
      assertProductionConfigSafe({
        environment: "production",
        csid,
        secret,
        vatNumber: this.vatNumber,
      });
      const violations = checkMockString("Invoice XML", invoiceBase64);
      if (violations.length > 0) {
        throw new ZatcaProductionGuardError(
          "Mock invoice payload submitted to production clearance.",
          violations
        );
      }
    }

    return this.executeRequest<ZatcaClearanceResponse>("/invoices/clearance/single", {
      method: "POST",
      headers: {
        "Accept-Version": ZATCA_API_VERSION,
        "Accept-Language": ZATCA_DEFAULT_LANGUAGE,
        "Clearance-Status": "1",
        "Content-Type": "application/json",
        Authorization: `Basic ${toBase64(`${csid}:${secret}`)}`,
      },
      body: JSON.stringify({
        invoiceHash: params.invoiceHash,
        uuid: params.uuid,
        invoice: invoiceBase64,
      }),
      timeoutMs: options?.timeoutMs,
      throwOnRejection: options?.throwOnRejection ?? true,
    });
  }

  // --------------------------------------------------------------------------
  // 3. Reporting (Simplified Invoices / B2C)
  // --------------------------------------------------------------------------

  /**
   * Submit a Simplified Tax Invoice or Note for ZATCA reporting.
   * Endpoint: POST /invoices/reporting/single
   * Deadline: Must report within 24 hours of issueDate.
   */
  async reportInvoice(
    params: ZatcaReportParams,
    options?: ZatcaRequestOptions
  ): Promise<ZatcaReportingResponse> {
    const invoiceBase64 = params.invoiceBase64 ?? params.invoice;
    if (!invoiceBase64) {
      throw new ZatcaError("invoiceBase64 (or invoice) is required for invoice reporting", {
        category: "VALIDATION",
      });
    }

    let deadlineCheck: ZatcaDeadlineCheck | undefined;
    if (params.issueDate) {
      deadlineCheck = verifyReportingDeadline(params.issueDate);
      if (params.enforceDeadline && deadlineCheck.isExpired) {
        throw new ZatcaDeadlineExceededError(
          `Simplified invoice reported past 24-hour statutory deadline. Issued: ${deadlineCheck.issuedAt.toISOString()}, Deadline: ${deadlineCheck.deadline.toISOString()} (${deadlineCheck.elapsedHours.toFixed(1)}h elapsed)`,
          deadlineCheck
        );
      }
    }

    if (this.environment === "local") {
      return this.mockReportInvoice(
        {
          invoiceHash: params.invoiceHash,
          uuid: params.uuid,
          invoiceBase64,
          issueDate: params.issueDate,
        },
        deadlineCheck
      );
    }

    const csid = options?.csid ?? this.csid;
    const secret = options?.secret ?? this.secret;

    if (!csid || !secret) {
      throw new ZatcaAuthError(
        "Production CSID and secret are required for simplified invoice reporting."
      );
    }

    if (this.environment === "production") {
      assertProductionConfigSafe({
        environment: "production",
        csid,
        secret,
        vatNumber: this.vatNumber,
      });
      const violations = checkMockString("Invoice XML", invoiceBase64);
      if (violations.length > 0) {
        throw new ZatcaProductionGuardError(
          "Mock invoice payload submitted to production reporting.",
          violations
        );
      }
    }

    const response = await this.executeRequest<ZatcaReportingResponse>(
      "/invoices/reporting/single",
      {
        method: "POST",
        headers: {
          "Accept-Version": ZATCA_API_VERSION,
          "Accept-Language": ZATCA_DEFAULT_LANGUAGE,
          "Content-Type": "application/json",
          Authorization: `Basic ${toBase64(`${csid}:${secret}`)}`,
        },
        body: JSON.stringify({
          invoiceHash: params.invoiceHash,
          uuid: params.uuid,
          invoice: invoiceBase64,
        }),
        timeoutMs: options?.timeoutMs,
        throwOnRejection: options?.throwOnRejection ?? true,
      }
    );

    if (deadlineCheck) {
      response.deadlineCheck = deadlineCheck;
      if (deadlineCheck.isExpired) {
        response.validationResults.warningMessages.push({
          type: "WARNING",
          code: "ZATCA_DEADLINE_EXCEEDED",
          category: "REPORTING_TIMELINESS",
          message: `Invoice was reported past the statutory 24-hour deadline (${deadlineCheck.elapsedHours.toFixed(1)} hours since issuance).`,
          status: "WARNING",
        });
      }
    }

    return response;
  }

  // --------------------------------------------------------------------------
  // HTTP Execution & Error Categorization
  // --------------------------------------------------------------------------

  private async executeRequest<T>(
    endpoint: string,
    options: {
      method: string;
      headers: Record<string, string>;
      body?: string;
      timeoutMs?: number;
      throwOnRejection?: boolean;
    }
  ): Promise<T> {
    const timeout = options.timeoutMs ?? this.timeoutMs;
    const cleanBase = this.baseUrl.replace(/\/+$/, "");
    const cleanPath = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
    const url = `${cleanBase}${cleanPath}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: options.method,
        headers: options.headers,
        body: options.body,
        signal: controller.signal,
      });
    } catch (err: unknown) {
      clearTimeout(timeoutId);
      if (err instanceof Error && err.name === "AbortError") {
        throw new ZatcaTimeoutError(
          `ZATCA API request to ${cleanPath} timed out after ${timeout}ms`,
          timeout
        );
      }
      throw new ZatcaNetworkError(
        `ZATCA API network connection failure at ${cleanPath}: ${err instanceof Error ? err.message : String(err)}`,
        err
      );
    } finally {
      clearTimeout(timeoutId);
    }

    const contentType = res.headers.get("content-type") ?? "";
    const isJson = contentType.includes("application/json");

    let rawData: unknown = null;
    let textBody = "";

    try {
      if (isJson) {
        rawData = await res.json();
      } else {
        textBody = await res.text();
        try {
          rawData = JSON.parse(textBody);
        } catch {
          rawData = textBody;
        }
      }
    } catch {
      rawData = textBody;
    }

    // Handle HTTP Error Codes
    if (!res.ok) {
      // 401 / 403 Authentication Error
      if (res.status === 401 || res.status === 403) {
        throw new ZatcaAuthError(
          `ZATCA authentication failed (${res.status}): CSID invalid or expired.`,
          res.status,
          rawData
        );
      }

      // 408 Timeout Error
      if (res.status === 408) {
        throw new ZatcaTimeoutError(
          `ZATCA server reported request timeout (408).`,
          timeout
        );
      }

      // 5xx Server Error (Transient)
      if (res.status >= 500) {
        throw new ZatcaServerError(
          `ZATCA server error (${res.status}): Gateway unavailable or internal server error.`,
          res.status,
          rawData
        );
      }

      // 400 / 422 Rejection Error
      if (res.status === 400 || res.status === 422) {
        const matrix = extractStatusMatrix(rawData);
        if (options.throwOnRejection === false) {
          return rawData as T;
        }
        const errorSummary =
          matrix.errors.length > 0
            ? matrix.errors.slice(0, 3).join("; ")
            : res.statusText || "Invoice validation failed";

        throw new ZatcaRejectionError(
          `ZATCA rejected request (${res.status}): ${errorSummary}`,
          matrix.validationResults,
          res.status,
          rawData
        );
      }

      // 429 rate limit / 409 conflict: ZATCA is busy or still processing the
      // same document. Nothing is wrong with the document, so retry later.
      if (res.status === 429 || res.status === 409) {
        throw new ZatcaError(
          `ZATCA API busy (${res.status} ${res.statusText}): retry later.`,
          {
            statusCode: res.status,
            isTransient: true,
            category: res.status === 429 ? "RATE_LIMIT" : "CONFLICT",
          }
        );
      }

      // Other generic errors
      throw new ZatcaError(
        `ZATCA API error (${res.status} ${res.statusText}): ${JSON.stringify(rawData)}`,
        {
          statusCode: res.status,
          isTransient: false,
        }
      );
    }

    return rawData as T;
  }

  // --------------------------------------------------------------------------
  // Local In-Memory Mock Engine
  // --------------------------------------------------------------------------

  private checkMockSimulations(): void {
    if (!this.mockConfig) return;

    if (this.mockConfig.simulateNetworkError) {
      throw new ZatcaNetworkError(
        "Simulated network connection failure: ECONNREFUSED",
        new Error("connect ECONNREFUSED 127.0.0.1:443")
      );
    }

    if (this.mockConfig.simulateTimeout) {
      throw new ZatcaTimeoutError("Simulated request timeout after 15000ms", 15000);
    }

    if (this.mockConfig.simulateServerError) {
      throw new ZatcaServerError(
        `Simulated ZATCA server failure (${this.mockConfig.simulateServerError})`,
        this.mockConfig.simulateServerError
      );
    }

    if (this.mockConfig.simulateAuthError) {
      throw new ZatcaAuthError("Simulated unauthorized CSID certificate", 401);
    }

    if (this.mockConfig.simulateRejection) {
      throw new ZatcaRejectionError(
        "Simulated validation rejection: BR-KSA-04 hash mismatch",
        {
          infoMessages: [],
          warningMessages: [],
          errorMessages: [
            {
              type: "ERROR",
              code: "BR-KSA-04",
              category: "BUSINESS_RULES",
              message: "Simulated hash mismatch",
              status: "ERROR",
            },
          ],
        },
        400
      );
    }
  }

  private mockIssueComplianceCsid(otp: string, csr: string): ZatcaCsidResponse {
    this.checkMockSimulations();

    if (otp === "000000" || otp.toLowerCase().includes("fail")) {
      throw new ZatcaRejectionError(
        "Invalid OTP provided for compliance CSID.",
        {
          infoMessages: [],
          warningMessages: [],
          errorMessages: [
            {
              type: "ERROR",
              code: "INVALID_OTP",
              category: "AUTHENTICATION",
              message: "The provided OTP has expired or is invalid.",
              status: "ERROR",
            },
          ],
        },
        400
      );
    }

    if (this.mockConfig?.customCsidResponse) {
      return {
        requestID: "mock-custom-req-001",
        dispositionFlag: "ISSUED",
        binarySecurityToken: toBase64("MOCK_CUSTOM_CSID"),
        secret: "mock-custom-secret",
        ...this.mockConfig.customCsidResponse,
      };
    }

    return {
      requestID: `mock-compliance-${Date.now()}`,
      dispositionFlag: "ISSUED",
      binarySecurityToken: toBase64(`MOCK_COMPLIANCE_CERTIFICATE_${otp}`),
      secret: `mock-compliance-secret-${toBase64(csr.slice(0, 16))}`,
      errors: null,
    };
  }

  private mockVerifyComplianceInvoice(
    params: ZatcaComplianceInvoiceParams
  ): ZatcaComplianceInvoiceResponse {
    this.checkMockSimulations();

    const raw = params.invoice;
    const decoded = tryDecodeBase64(raw);

    if (
      raw.includes("FAIL_COMPLIANCE") ||
      decoded.includes("FAIL_COMPLIANCE") ||
      raw.includes("REJECT") ||
      decoded.includes("REJECT") ||
      params.invoiceHash === "invalid-hash"
    ) {
      return {
        status: "ERROR",
        clearanceStatus: "NOT_CLEARED",
        reportingStatus: "NOT_REPORTED",
        validationResults: {
          infoMessages: [],
          warningMessages: [],
          errorMessages: [
            {
              type: "ERROR",
              code: "BR-KSA-XSD-01",
              category: "XSD_SCHEMA",
              message: "Compliance invoice failed XML schema validation rules.",
              status: "ERROR",
            },
          ],
        },
      };
    }

    return {
      status: "PASS",
      clearanceStatus: "CLEARED",
      reportingStatus: "REPORTED",
      clearedInvoice: params.invoice,
      validationResults: {
        infoMessages: [
          {
            type: "INFO",
            code: "COMPLIANCE_PASS",
            category: "COMPLIANCE",
            message: "Invoice successfully satisfied all compliance checks.",
            status: "PASS",
          },
        ],
        warningMessages: [],
        errorMessages: [],
      },
    };
  }

  private mockIssueProductionCsid(complianceRequestId: string | number): ZatcaCsidResponse {
    this.checkMockSimulations();

    if (String(complianceRequestId) === "invalid" || String(complianceRequestId) === "fail") {
      throw new ZatcaRejectionError(
        "Invalid compliance request ID.",
        {
          infoMessages: [],
          warningMessages: [],
          errorMessages: [
            {
              type: "ERROR",
              code: "INVALID_COMPLIANCE_REQUEST",
              category: "ONBOARDING",
              message: "The compliance request ID was rejected or does not exist.",
              status: "ERROR",
            },
          ],
        },
        400
      );
    }

    return {
      requestID: `mock-prod-req-${Date.now()}`,
      dispositionFlag: "ISSUED",
      binarySecurityToken: toBase64(`MOCK_PRODUCTION_CERTIFICATE_${complianceRequestId}`),
      secret: `mock-production-secret-${Date.now()}`,
      errors: null,
    };
  }

  private mockRenewProductionCsid(otp: string, csr: string): ZatcaCsidResponse {
    this.checkMockSimulations();

    if (otp === "000000" || otp.toLowerCase().includes("fail")) {
      throw new ZatcaRejectionError(
        "Invalid renewal OTP.",
        {
          infoMessages: [],
          warningMessages: [],
          errorMessages: [
            {
              type: "ERROR",
              code: "INVALID_RENEWAL_OTP",
              category: "AUTHENTICATION",
              message: "The provided renewal OTP is invalid.",
              status: "ERROR",
            },
          ],
        },
        400
      );
    }

    return {
      requestID: `mock-renew-req-${Date.now()}`,
      dispositionFlag: "ISSUED",
      binarySecurityToken: toBase64(`MOCK_RENEWED_PRODUCTION_CERTIFICATE_${otp}`),
      secret: `mock-renewed-secret-${Date.now()}`,
      errors: null,
    };
  }

  private mockClearInvoice(params: {
    invoiceHash: string;
    uuid: string;
    invoiceBase64: string;
  }): ZatcaClearanceResponse {
    this.checkMockSimulations();

    if (this.mockConfig?.customClearanceResponse) {
      return {
        clearanceStatus: "CLEARED",
        clearedInvoice: params.invoiceBase64,
        validationResults: { infoMessages: [], warningMessages: [], errorMessages: [] },
        ...this.mockConfig.customClearanceResponse,
      };
    }

    const raw = params.invoiceBase64;
    const decoded = tryDecodeBase64(raw);
    const isReject =
      raw.includes("REJECT") || decoded.includes("REJECT") || params.invoiceHash === "fail-hash";
    const isWarn = raw.includes("WARN") || decoded.includes("WARN");

    // Failure / Rejection heuristics
    if (isReject) {
      return {
        clearanceStatus: "NOT_CLEARED",
        clearedInvoice: "",
        validationResults: {
          infoMessages: [],
          warningMessages: [],
          errorMessages: [
            {
              type: "ERROR",
              code: "BR-KSA-04",
              category: "BUSINESS_RULES",
              message: "Invoice hashing mismatch against transformed document.",
              status: "ERROR",
            },
          ],
        },
      };
    }

    // Warning heuristic
    if (isWarn) {
      return {
        clearanceStatus: "CLEARED",
        clearedInvoice: params.invoiceBase64,
        validationResults: {
          infoMessages: [
            {
              type: "INFO",
              code: "MSG-01",
              category: "CLEARANCE",
              message: "Invoice cleared with advisory notices.",
              status: "PASS",
            },
          ],
          warningMessages: [
            {
              type: "WARNING",
              code: "BR-KSA-EN16931-01",
              category: "BUSINESS_RULES",
              message: "Advisory note for line item description formatting.",
              status: "WARNING",
            },
          ],
          errorMessages: [],
        },
      };
    }

    // Default clean success
    return {
      clearanceStatus: "CLEARED",
      clearedInvoice: params.invoiceBase64,
      validationResults: {
        infoMessages: [
          {
            type: "INFO",
            code: "MSG-01",
            category: "CLEARANCE",
            message: "Invoice successfully cleared and stamped by ZATCA.",
            status: "PASS",
          },
        ],
        warningMessages: [],
        errorMessages: [],
      },
    };
  }

  private mockReportInvoice(
    params: {
      invoiceHash: string;
      uuid: string;
      invoiceBase64: string;
      issueDate?: string | Date;
    },
    deadlineCheck?: ZatcaDeadlineCheck
  ): ZatcaReportingResponse {
    this.checkMockSimulations();

    if (this.mockConfig?.customReportingResponse) {
      const resp: ZatcaReportingResponse = {
        reportingStatus: "REPORTED",
        validationResults: { infoMessages: [], warningMessages: [], errorMessages: [] },
        deadlineCheck,
        ...this.mockConfig.customReportingResponse,
      };
      return resp;
    }

    const raw = params.invoiceBase64;
    const decoded = tryDecodeBase64(raw);
    const isReject =
      raw.includes("REJECT") || decoded.includes("REJECT") || params.invoiceHash === "fail-hash";
    const isWarn = raw.includes("WARN") || decoded.includes("WARN");

    // Failure / Rejection heuristics
    if (isReject) {
      return {
        reportingStatus: "NOT_REPORTED",
        validationResults: {
          infoMessages: [],
          warningMessages: [],
          errorMessages: [
            {
              type: "ERROR",
              code: "BR-KSA-31",
              category: "BUSINESS_RULES",
              message: "Simplified invoice structure or tax amount is invalid.",
              status: "ERROR",
            },
          ],
        },
        deadlineCheck,
      };
    }

    const warningMessages: ZatcaValidationMessage[] = [];
    if (deadlineCheck?.isExpired) {
      warningMessages.push({
        type: "WARNING",
        code: "ZATCA_DEADLINE_EXCEEDED",
        category: "REPORTING_TIMELINESS",
        message: `Invoice was reported past the statutory 24-hour deadline (${deadlineCheck.elapsedHours.toFixed(1)} hours since issuance).`,
        status: "WARNING",
      });
    }

    if (isWarn) {
      warningMessages.push({
        type: "WARNING",
        code: "BR-KSA-EN16931-02",
        category: "BUSINESS_RULES",
        message: "Advisory: buyer identification should be verified.",
        status: "WARNING",
      });
    }

    return {
      reportingStatus: "REPORTED",
      validationResults: {
        infoMessages: [
          {
            type: "INFO",
            code: "MSG-01",
            category: "REPORTING",
            message: "Simplified invoice reported successfully.",
            status: "PASS",
          },
        ],
        warningMessages,
        errorMessages: [],
      },
      deadlineCheck,
    };
  }
}
