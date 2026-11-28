/**
 * OpenVPM MCP Server - Main Module Entry Point
 *
 * Provides a production-grade Model Context Protocol (MCP) server for OpenVPM,
 * supporting Saudi veterinary and agricultural practice operations.
 *
 * Features:
 * - Local stdio transport decoupled from cloud AI provider keys.
 * - Streamable HTTP transport with independent bearer token verification and host/origin protection.
 * - Multi-tenancy isolation with strict practiceId checks.
 * - Safe read tools for holdings, herds, appointments, stock alerts, and invoices.
 * - Controlled two-phase appointment rescheduling and safety exclusion of financial/inventory mutations.
 */

// Server factory and options
export {
  createOpenVpmMcpServer,
  type OpenVpmMcpServerOptions,
  DEFAULT_SERVER_NAME,
  DEFAULT_SERVER_VERSION,
} from "./server.js";

// Transports
export {
  startStdioTransport,
  type StdioTransportOptions,
  type StdioTransportHandle,
} from "./transports/stdio.js";

export {
  startHttpTransport,
  validateBearerToken,
  verifyHostAndOrigin,
  type HttpTransportOptions,
  type HttpTransportHandle,
  type BearerTokenPayload,
  type TokenValidationResult,
  type TokenValidationOptions,
  type HostOriginOptions,
  DEFAULT_MCP_ISSUER,
  DEFAULT_MCP_AUDIENCE,
  DEFAULT_HTTP_PORT,
  DEFAULT_HTTP_HOST,
  WRITE_TOOL_NAMES,
} from "./transports/http.js";

// Authentication & Context
export {
  type McpAuthContext,
  type ResolveAuthContextInput,
  type TenantTarget,
  TenantMismatchError,
  McpAuthError,
  resolveAuthContext,
  loadMcpContextFromEnv,
  createMcpContextFromHeaders,
  validateTenantAccess,
  assertPracticeAccess,
  runWithMcpContext,
  getMcpContext,
  requireMcpContext,
  DEFAULT_API_URL,
} from "./context.js";

// REST & DB Client Bridge
export {
  type McpRestClient,
  type RestResult,
  type RestSuccess,
  type RestError,
  type RestRequestOptions,
  type RestClientConfig,
  OpenVpmRestClient,
  createRestClient,
} from "./rest-client.js";

// Safe Logging (stdout protection & PII scrubbing)
export {
  type SafeLogger,
  type LogLevel,
  safeLogger,
  createSafeLogger,
  installStdioSafeLogging,
  redactSensitiveData,
} from "./safe-logger.js";

// Untrusted Data Sanitization & Prompt Injection Protection
export {
  wrapUntrustedData,
  sanitizeUntrustedText,
  wrapBreederNote,
  wrapUntrustedNote,
  sanitizeUntrustedObject,
  isUntrustedContainer,
  DEFAULT_UNTRUSTED_FIELD_NAMES,
} from "./untrusted.js";
