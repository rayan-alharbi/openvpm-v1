/**
 * OpenVPM MCP Server Factory & Lifecycle Manager
 *
 * Implements the core OpenVPM MCP server factory, lifecycle management, and tool registration.
 *
 * KEY ATTRIBUTES:
 * 1. Cloud-Decoupled: Decoupled entirely from cloud AI providers (OpenAI, Anthropic, Google Vertex, etc.).
 *    Runs locally without requiring cloud AI API keys.
 * 2. Multi-Tenancy & Auth: Accepts authentication and tenancy context from auth_bridge (McpAuthContext).
 * 3. Tool Registration: Automatically registers read tools (search_farms, get_herd_summary,
 *    list_today_appointments, list_stock_alerts, get_invoice_status) and controlled safe write tools
 *    (request_appointment_reschedule and forbidden write rejections).
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  type McpAuthContext,
  resolveAuthContext,
} from "./context.js";
import {
  type McpRestClient,
  createRestClient,
} from "./rest-client.js";
import { safeLogger } from "./safe-logger.js";

// Tool registration imports
import { registerReadTools } from "./tools/read.js";
import { registerWriteTools } from "./tools/write.js";

export const DEFAULT_SERVER_NAME = "openvpm-mcp-server";
export const DEFAULT_SERVER_VERSION = "0.1.0";

export interface OpenVpmMcpServerOptions {
  /**
   * MCP server name identifier (defaults to "openvpm-mcp-server").
   */
  name?: string;

  /**
   * MCP server semantic version (defaults to "0.1.0").
   */
  version?: string;

  /**
   * Authentication context or dynamic context getter function.
   * If omitted, falls back to resolveAuthContext() loading from environment or headers.
   */
  authContext?: McpAuthContext | (() => McpAuthContext);

  /**
   * REST client instance to bridge to OpenVPM API or fallback to DB.
   * If omitted, an OpenVpmRestClient is automatically instantiated.
   */
  restClient?: McpRestClient;

  /**
   * Whether to register read tools (defaults to true).
   */
  enableReadTools?: boolean;

  /**
   * Whether to register write tools (defaults to true).
   */
  enableWriteTools?: boolean;

  /**
   * Optional custom hook to register additional tools or handlers.
   */
  onRegisterTools?: (
    server: McpServer,
    context: () => McpAuthContext,
    restClient: McpRestClient,
  ) => void;
}

/**
 * Factory that creates and configures an OpenVPM MCP Server instance.
 *
 * Registers tools from tools_read and tools_write, binds authentication context
 * from auth_bridge, and prepares the server for stdio or streamable HTTP transport.
 */
export function createOpenVpmMcpServer(
  options: OpenVpmMcpServerOptions = {},
): McpServer {
  const name = options.name || DEFAULT_SERVER_NAME;
  const version = options.version || DEFAULT_SERVER_VERSION;

  safeLogger.info(`Initializing OpenVPM MCP Server "${name}" v${version}...`);

  // Initialize MCP Server instance from @modelcontextprotocol/sdk
  // Capabilities advertise tools, resources, and prompts support
  const server = new McpServer(
    {
      name,
      version,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
        logging: {},
      },
    },
  );

  // Normalize auth context resolver
  const getContext = (): McpAuthContext => {
    if (typeof options.authContext === "function") {
      return options.authContext();
    }
    if (options.authContext) {
      return options.authContext;
    }
    return resolveAuthContext();
  };

  // Normalize REST client instance
  const restClient =
    options.restClient ||
    createRestClient({
      context: getContext,
    });

  // Register Read Tools (search_farms, get_herd_summary, list_today_appointments, list_stock_alerts, get_invoice_status)
  if (options.enableReadTools !== false) {
    try {
      registerReadTools(server, getContext, restClient);
      safeLogger.info("Registered MCP read tools successfully.");
    } catch (err: any) {
      safeLogger.warn(
        `Read tools registration error: ${err?.message || err}`,
      );
    }
  }

  // Register Controlled Safe Write Tools (request_appointment_reschedule & forbidden write guards)
  if (options.enableWriteTools !== false) {
    try {
      registerWriteTools(server, getContext, restClient);
      safeLogger.info("Registered MCP write tools & safety guards successfully.");
    } catch (err: any) {
      safeLogger.warn(
        `Write tools registration error: ${err?.message || err}`,
      );
    }
  }

  // Allow custom tool registration
  if (options.onRegisterTools) {
    options.onRegisterTools(server, getContext, restClient);
  }

  safeLogger.info(`OpenVPM MCP Server "${name}" ready.`);

  return server;
}
