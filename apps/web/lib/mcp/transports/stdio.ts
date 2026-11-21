/**
 * OpenVPM MCP Stdio Transport
 *
 * Implements the standard input/output transport for the OpenVPM MCP server.
 * Connects directly to process.stdin and process.stdout using @modelcontextprotocol/sdk.
 *
 * CRITICAL REQUIREMENTS:
 * 1. JSON-RPC over stdio requires stdout to be strictly reserved for JSON-RPC messages.
 *    Any unstructured stdout printing (e.g. console.log from libraries) corrupts
 *    the transport. We automatically install safe logging to route all diagnostics to stderr.
 * 2. Completely decoupled from cloud AI providers (OpenAI, Anthropic, Google Vertex, etc.).
 *    Runs locally in any offline, air-gapped, or local environment without cloud AI API keys.
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { installStdioSafeLogging, safeLogger } from "../safe-logger.js";

export interface StdioTransportOptions {
  /**
   * Custom readable stream for standard input (defaults to process.stdin).
   */
  stdin?: NodeJS.ReadableStream;

  /**
   * Custom writable stream for standard output (defaults to process.stdout).
   */
  stdout?: NodeJS.WritableStream;

  /**
   * Whether to redirect console.log / console.info to stderr
   * to protect stdout from JSON-RPC protocol corruption (defaults to true).
   */
  installSafeLogging?: boolean;

  /**
   * Whether to attach process signal handlers for graceful shutdown (SIGINT, SIGTERM).
   * Defaults to true in standalone/CLI environments.
   */
  handleSignals?: boolean;

  /**
   * Callback invoked when the transport closes.
   */
  onClose?: () => void;

  /**
   * Callback invoked on transport error.
   */
  onError?: (error: Error) => void;
}

export interface StdioTransportHandle {
  transport: StdioServerTransport;
  close: () => Promise<void>;
}

/**
 * Starts the MCP server on stdio transport (process.stdin / process.stdout).
 */
export async function startStdioTransport(
  server: McpServer,
  options: StdioTransportOptions = {},
): Promise<StdioTransportHandle> {
  const {
    stdin = process.stdin,
    stdout = process.stdout,
    installSafeLogging: shouldInstallSafeLogging = true,
    handleSignals = true,
    onClose,
    onError,
  } = options;

  let uninstallSafeLogging: (() => void) | undefined;
  if (shouldInstallSafeLogging) {
    uninstallSafeLogging = installStdioSafeLogging();
  }

  const transport = new StdioServerTransport(stdin as any, stdout as any);

  let isClosing = false;

  const cleanup = async () => {
    if (isClosing) return;
    isClosing = true;

    safeLogger.info("Closing MCP Stdio transport...");
    try {
      await server.close();
    } catch (err) {
      safeLogger.error("Error closing MCP server:", err);
    }

    try {
      await transport.close();
    } catch (err) {
      safeLogger.error("Error closing stdio transport:", err);
    }

    if (uninstallSafeLogging) {
      uninstallSafeLogging();
    }

    if (onClose) {
      try {
        onClose();
      } catch (err) {
        safeLogger.error("Error in onClose callback:", err);
      }
    }
  };

  transport.onclose = () => {
    safeLogger.info("Stdio transport closed by client.");
    void cleanup();
  };

  transport.onerror = (err) => {
    safeLogger.error("Stdio transport error:", err);
    if (onError) {
      onError(err);
    }
  };

  if (handleSignals) {
    const signalHandler = async (signal: string) => {
      safeLogger.info(`Received ${signal}, gracefully shutting down MCP stdio server...`);
      await cleanup();
      process.exit(0);
    };

    const onSigInt = () => void signalHandler("SIGINT");
    const onSigTerm = () => void signalHandler("SIGTERM");

    process.once("SIGINT", onSigInt);
    process.once("SIGTERM", onSigTerm);

    const prevOnClose = transport.onclose;
    transport.onclose = () => {
      process.removeListener("SIGINT", onSigInt);
      process.removeListener("SIGTERM", onSigTerm);
      if (prevOnClose) prevOnClose();
    };
  }

  safeLogger.info("Connecting OpenVPM MCP server to Stdio transport...");
  await server.connect(transport);
  safeLogger.info("OpenVPM MCP server connected and listening on Stdio.");

  return {
    transport,
    close: cleanup,
  };
}
