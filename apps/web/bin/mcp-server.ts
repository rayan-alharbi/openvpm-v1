#!/usr/bin/env tsx
/**
 * OpenVPM MCP Server CLI Runner
 *
 * Runs the OpenVPM MCP server locally using stdio or Streamable HTTP transport.
 *
 * ZERO CLOUD AI DEPENDENCY:
 * Decoupled from cloud AI providers; runs 100% locally on process.stdin/process.stdout
 * or local HTTP without requiring OpenAI, Anthropic, or Vertex API keys.
 *
 * Usage:
 *   npx tsx bin/mcp-server.ts [--transport=stdio|http] [--port=3001]
 *   node bin/mcp-server.mjs
 *
 * Examples:
 *   # Run on local stdio (for Claude Desktop, Hermes, MCP Inspector)
 *   tsx bin/mcp-server.ts
 *
 *   # Run Streamable HTTP transport on port 3001
 *   tsx bin/mcp-server.ts --transport=http --port=3001
 *
 *   # Provide practice credentials via CLI flags
 *   tsx bin/mcp-server.ts --practice-id="prac_123" --api-key="ovpm_test_key"
 */

import { createOpenVpmMcpServer } from "../lib/mcp/server.js";
import { startStdioTransport } from "../lib/mcp/transports/stdio.js";
import { startHttpTransport } from "../lib/mcp/transports/http.js";
import { resolveAuthContext } from "../lib/mcp/context.js";
import { safeLogger } from "../lib/mcp/safe-logger.js";

interface CliArgs {
  transport: "stdio" | "http";
  port: number;
  host: string;
  practiceId?: string;
  locationId?: string;
  apiKey?: string;
  apiUrl?: string;
  issuer?: string;
  audience?: string;
  secret?: string;
  help: boolean;
  version: boolean;
}

function parseArgs(args: string[]): CliArgs {
  const result: CliArgs = {
    transport: (process.env.MCP_TRANSPORT as "stdio" | "http") || "stdio",
    port: parseInt(process.env.MCP_PORT || process.env.PORT || "3001", 10),
    host: process.env.MCP_HOST || "127.0.0.1",
    practiceId: process.env.OPENVPM_PRACTICE_ID,
    locationId: process.env.OPENVPM_LOCATION_ID,
    apiKey: process.env.OPENVPM_API_KEY,
    apiUrl: process.env.OPENVPM_API_URL,
    issuer: process.env.OPENVPM_MCP_ISSUER,
    audience: process.env.OPENVPM_MCP_AUDIENCE,
    secret: process.env.OPENVPM_MCP_SECRET,
    help: false,
    version: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === "--help" || arg === "-h") {
      result.help = true;
    } else if (arg === "--version" || arg === "-v") {
      result.version = true;
    } else if (arg === "--stdio") {
      result.transport = "stdio";
    } else if (arg === "--http") {
      result.transport = "http";
    } else if (arg.startsWith("--transport=")) {
      result.transport = arg.split("=")[1] as "stdio" | "http";
    } else if (arg === "-t" || arg === "--transport") {
      result.transport = (args[++i] || "stdio") as "stdio" | "http";
    } else if (arg.startsWith("--port=")) {
      result.port = parseInt(arg.split("=")[1], 10);
    } else if (arg === "-p" || arg === "--port") {
      result.port = parseInt(args[++i], 10);
    } else if (arg.startsWith("--host=")) {
      result.host = arg.split("=")[1];
    } else if (arg === "--host") {
      result.host = args[++i];
    } else if (arg.startsWith("--practice-id=")) {
      result.practiceId = arg.split("=")[1];
    } else if (arg === "--practice-id") {
      result.practiceId = args[++i];
    } else if (arg.startsWith("--location-id=")) {
      result.locationId = arg.split("=")[1];
    } else if (arg === "--location-id") {
      result.locationId = args[++i];
    } else if (arg.startsWith("--api-key=")) {
      result.apiKey = arg.split("=")[1];
    } else if (arg === "--api-key") {
      result.apiKey = args[++i];
    } else if (arg.startsWith("--api-url=")) {
      result.apiUrl = arg.split("=")[1];
    } else if (arg === "--api-url") {
      result.apiUrl = args[++i];
    } else if (arg.startsWith("--issuer=")) {
      result.issuer = arg.split("=")[1];
    } else if (arg === "--issuer") {
      result.issuer = args[++i];
    } else if (arg.startsWith("--audience=")) {
      result.audience = arg.split("=")[1];
    } else if (arg === "--audience") {
      result.audience = args[++i];
    }
  }

  return result;
}

function printHelp(): void {
  // Use stderr so we never corrupt stdout if invoked via stdio MCP client
  process.stderr.write(`
OpenVPM Model Context Protocol (MCP) Server CLI

Usage:
  tsx bin/mcp-server.ts [options]

Transports:
  --stdio                  Run on standard input/output (default). Reserved for MCP clients.
  --http                   Run Streamable HTTP transport.
  -t, --transport <mode>   Transport mode: "stdio" | "http" (default: stdio)
  -p, --port <number>      HTTP port when using http transport (default: 3001)
  --host <host>            HTTP host to bind (default: 127.0.0.1)

Authentication & Multi-Tenancy:
  --practice-id <uuid>     Practice ID (env: OPENVPM_PRACTICE_ID)
  --location-id <uuid>     Branch/location ID (env: OPENVPM_LOCATION_ID)
  --api-key <key>          OpenVPM API key (env: OPENVPM_API_KEY)
  --api-url <url>          OpenVPM REST endpoint (env: OPENVPM_API_URL, default: http://localhost:3000/api/v1)
  --issuer <iss>           Expected JWT issuer in HTTP mode (env: OPENVPM_MCP_ISSUER)
  --audience <aud>         Expected JWT audience in HTTP mode (env: OPENVPM_MCP_AUDIENCE)

General:
  -v, --version            Display version
  -h, --help               Display this help message

Offline / Cloud-Free Guarantee:
  This server does not connect to or require any cloud AI service (no OpenAI, Anthropic, or Vertex keys).
\n`);
}

async function main(): Promise<void> {
  const cliArgs = parseArgs(process.argv.slice(2));

  if (cliArgs.help) {
    printHelp();
    process.exit(0);
  }

  if (cliArgs.version) {
    process.stderr.write("openvpm-mcp-server v0.1.0\n");
    process.exit(0);
  }

  // Populate environment overrides if provided via CLI
  if (cliArgs.practiceId) process.env.OPENVPM_PRACTICE_ID = cliArgs.practiceId;
  if (cliArgs.locationId) process.env.OPENVPM_LOCATION_ID = cliArgs.locationId;
  if (cliArgs.apiKey) process.env.OPENVPM_API_KEY = cliArgs.apiKey;
  if (cliArgs.apiUrl) process.env.OPENVPM_API_URL = cliArgs.apiUrl;
  if (cliArgs.issuer) process.env.OPENVPM_MCP_ISSUER = cliArgs.issuer;
  if (cliArgs.audience) process.env.OPENVPM_MCP_AUDIENCE = cliArgs.audience;

  const authContext = resolveAuthContext();

  safeLogger.info("Starting OpenVPM MCP server CLI runner...");
  safeLogger.info(`Mode: ${cliArgs.transport.toUpperCase()}`);
  safeLogger.info(`Practice ID: ${authContext.practiceId || "[not configured]"}`);
  if (authContext.locationId) {
    safeLogger.info(`Location ID: ${authContext.locationId}`);
  }

  // Create MCP Server instance
  const server = createOpenVpmMcpServer({
    authContext,
  });

  if (cliArgs.transport === "http") {
    const handle = await startHttpTransport(server, {
      port: cliArgs.port,
      host: cliArgs.host,
      expectedIssuer: cliArgs.issuer,
      expectedAudience: cliArgs.audience,
      secretKey: cliArgs.secret,
      handleSignals: true,
    });
    safeLogger.info(`HTTP MCP Server running at ${handle.url}`);
  } else {
    // Default: Stdio transport
    await startStdioTransport(server, {
      handleSignals: true,
      installSafeLogging: true,
    });
  }
}

main().catch((err) => {
  safeLogger.error("Fatal error starting MCP Server:", err);
  process.exit(1);
});
