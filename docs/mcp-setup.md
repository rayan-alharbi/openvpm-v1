# OpenVPM MCP Server Setup & Integration Guide

The Model Context Protocol (MCP) server for OpenVPM exposes veterinary practice management capabilities to AI clients (Claude Desktop, Hermes Agent, MCP Inspector, custom LLM tool-calling pipelines) using standard JSON-RPC 2.0.

It runs locally over **stdio** (completely decoupled from cloud AI provider API keys) or remotely over **Streamable HTTP** with scoped Bearer token authentication.

---

## Architecture & Security Principles

1. **Decoupled from Cloud AI Keys**: The MCP server operates as a tool provider. It does not require OpenAI/Anthropic/Google API keys to run.
2. **Multi-Tenant & Location Isolation**: Strict multi-tenant isolation via `OPENVPM_PRACTICE_ID` and optional `OPENVPM_LOCATION_ID`. Requests cross-referencing entities belonging to another practice return `403 Forbidden` / `TenantMismatch`.
3. **Read Tools & Read-Only Invariant**: All querying tools are strictly read-only. Currency is standardized to `SAR` (Saudi Riyal) and timezones to `Asia/Riyadh`.
4. **Untrusted Data Containment**: All user remarks, breeder notes, and unvetted free-text fields returned in tool outputs are wrapped in delimiters (e.g., `[UNTRUSTED_BREEDER_NOTE: ...]` / `[UNTRUSTED_DATA: ...]`) to protect consuming LLMs from prompt injection.
5. **Two-Phase Confirmation for Writes**: High-impact actions such as rescheduling appointments cannot mutate state in a single unvetted call. Phase 1 calculates impact and generates a proposal with an idempotency token; Phase 2 requires explicit `confirmExecution: true` along with the proposal ID.
6. **Strictly Forbidden Mutations**: Financial transactions, payment processing, invoice issuance, lab approval, and inventory stock deductions are explicitly excluded and rejected with `Operation forbidden via MCP toolset`.
7. **Safe Logging**: Only JSON-RPC messages are sent to `stdout`. Logs and diagnostics are directed to `stderr` with API keys, tokens, and PII automatically redacted.

---

## Environment Variables

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `OPENVPM_API_KEY` | Yes (stdio/REST) | — | API key for authenticating with the OpenVPM REST backend |
| `OPENVPM_PRACTICE_ID` | Yes | — | UUID of the active veterinary practice/tenant |
| `OPENVPM_LOCATION_ID` | No | — | UUID of the specific branch or clinic location |
| `OPENVPM_API_URL` | No | `http://localhost:3000/api/v1` | URL of the OpenVPM REST API |
| `MCP_TRANSPORT` | No | `stdio` | Transport mode: `stdio` or `http` |
| `MCP_PORT` | No | `3001` | Port for Streamable HTTP server (when `MCP_TRANSPORT=http`) |
| `MCP_HOST` | No | `127.0.0.1` | Host binding for Streamable HTTP server |
| `MCP_AUTH_TOKEN` | No | — | Expected bearer token for HTTP transport authentication |

---

## Available Tools

### Read-Only Tools

1. **`search_farms`**
   - Query client agricultural holdings, farms, or stables.
   - Parameters: `query` (optional string), `locationId` (optional string), `page` (default 1), `limit` (default 20, max 100).
   - Returns paginated farm records with branch scoping.

2. **`get_herd_summary`**
   - Retrieve livestock counts, species breakdown, production category, and active health alerts.
   - Parameters: `farmId` or `clientId` (string).
   - Free-text breeder notes and remarks are wrapped in untrusted containment tags.

3. **`list_today_appointments`**
   - Lists appointments scheduled for today in `Asia/Riyadh` timezone.
   - Parameters: `locationId` (optional string), `status` (optional string: `SCHEDULED`, `CONFIRMED`, `CHECKED_IN`, `IN_PROGRESS`, etc.).
   - Applies PII field minimization (hiding client national IDs, raw payment references).

4. **`list_stock_alerts`**
   - Lists inventory items at or below reorder threshold and FEFO (First-Expired, First-Out) expiring medication batches.
   - Parameters: `locationId` (optional string), `expiringWithinDays` (default 30).
   - Valuation and unit costs are denominated in `SAR`.

5. **`get_invoice_status`**
   - Query invoice balance, ZATCA e-invoicing compliance phase, and payment status in `SAR`.
   - Parameters: `invoiceId` (string).
   - Strictly read-only; does not generate or finalize tax invoices.

### Controlled Write Tools (Two-Phase Execution)

1. **`request_appointment_reschedule`**
   - **Phase 1 (`confirmExecution: false`)**: Validates appointment existence, verifies doctor availability, checks notice period, and generates a pending reschedule proposal ID with an expiration window and idempotency key. Returns an impact summary for review.
   - **Phase 2 (`confirmExecution: true`)**: Requires `proposalId` and `idempotencyKey`. Atomically executes the reschedule, updates appointment records, and records an audit log entry.

### Forbidden Operations

The following actions are explicitly forbidden via MCP and will immediately return an error:
- Payment recording or credit card processing (`process_payment`, `create_payment`)
- Tax invoice generation / ZATCA submission (`generate_invoice`, `issue_tax_invoice`)
- Lab test approval or medical release (`approve_lab_result`)
- Manual inventory balance adjustments or wastage writes (`adjust_stock`, `mutate_inventory`)

---

## Client Configurations

### 1. Claude Desktop

Configuration file path:
- **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows**: `%APPDATA%\Claude\claude_desktop_config.json` (e.g. `C:\Users\<username>\AppData\Roaming\Claude\claude_desktop_config.json`)
- **Linux**: `~/.config/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "openvpm": {
      "command": "pnpm",
      "args": [
        "--filter",
        "@openpims/web",
        "tsx",
        "bin/mcp-server.ts"
      ],
      "cwd": "/path/to/openvpm-v1",
      "env": {
        "OPENVPM_API_KEY": "vpm_live_xxxxxxxxxxxxxxxx",
        "OPENVPM_PRACTICE_ID": "11111111-1111-1111-1111-111111111111",
        "OPENVPM_LOCATION_ID": "22222222-2222-2222-2222-222222222222",
        "OPENVPM_API_URL": "http://localhost:3000/api/v1",
        "NODE_ENV": "production"
      }
    }
  }
}
```

*For Windows paths:*
```json
{
  "mcpServers": {
    "openvpm": {
      "command": "cmd.exe",
      "args": [
        "/c",
        "pnpm --filter @openpims/web tsx bin/mcp-server.ts"
      ],
      "cwd": "C:\\Users\\Username\\Documents\\github\\openvpm-v1",
      "env": {
        "OPENVPM_API_KEY": "vpm_live_xxxxxxxxxxxxxxxx",
        "OPENVPM_PRACTICE_ID": "11111111-1111-1111-1111-111111111111",
        "OPENVPM_LOCATION_ID": "22222222-2222-2222-2222-222222222222",
        "OPENVPM_API_URL": "http://localhost:3000/api/v1"
      }
    }
  }
}
```

---

### 2. Hermes Agent

Hermes CLI agent reads configuration from either JSON or YAML:

#### `~/.hermes/config.json`
```json
{
  "mcp_servers": {
    "openvpm": {
      "command": "tsx",
      "args": ["apps/web/bin/mcp-server.ts"],
      "environment": {
        "OPENVPM_API_KEY": "vpm_live_xxxxxxxxxxxxxxxx",
        "OPENVPM_PRACTICE_ID": "11111111-1111-1111-1111-111111111111",
        "OPENVPM_LOCATION_ID": "22222222-2222-2222-2222-222222222222",
        "OPENVPM_API_URL": "http://localhost:3000/api/v1"
      }
    }
  }
}
```

#### `~/.hermes/config.yaml`
```yaml
mcp_servers:
  openvpm:
    command: tsx
    args:
      - apps/web/bin/mcp-server.ts
    environment:
      OPENVPM_API_KEY: "vpm_live_xxxxxxxxxxxxxxxx"
      OPENVPM_PRACTICE_ID: "11111111-1111-1111-1111-111111111111"
      OPENVPM_LOCATION_ID: "22222222-2222-2222-2222-222222222222"
      OPENVPM_API_URL: "http://localhost:3000/api/v1"
```

---

### 3. MCP Inspector

The official MCP Inspector provides an interactive developer GUI for probing tools, schemas, and responses.

To launch with stdio transport:
```bash
npx @modelcontextprotocol/inspector pnpm --filter @openpims/web tsx bin/mcp-server.ts
```

With explicit environment variables:
```bash
OPENVPM_API_KEY=vpm_live_test \
OPENVPM_PRACTICE_ID=11111111-1111-1111-1111-111111111111 \
npx @modelcontextprotocol/inspector tsx apps/web/bin/mcp-server.ts
```

In the Inspector UI (`http://localhost:5173`):
1. Click **Connect**.
2. Select **Tools** tab to view `tools/list`.
3. Test tool execution (e.g. `search_farms`, `list_stock_alerts`).

---

### 4. Streamable HTTP Mode (Remote MCP)

When deployed as a shared internal microservice:
```bash
MCP_TRANSPORT=http \
MCP_PORT=3001 \
MCP_AUTH_TOKEN=mcp_sec_shared_token_123 \
OPENVPM_API_URL=http://localhost:3000/api/v1 \
pnpm --filter @openpims/web tsx bin/mcp-server.ts
```

Client connecting via HTTP:
```json
{
  "mcpServers": {
    "openvpm-remote": {
      "url": "http://127.0.0.1:3001/mcp",
      "headers": {
        "Authorization": "Bearer mcp_sec_shared_token_123",
        "X-Practice-Id": "11111111-1111-1111-1111-111111111111",
        "X-Location-Id": "22222222-2222-2222-2222-222222222222"
      }
    }
  }
}
```

---

## Verifying Server Health & Running Tests

To verify that the MCP server and tool implementations pass all acceptance tests:

```bash
pnpm vitest run apps/web/lib/mcp
```

This runs:
- `mcp-server.test.ts`: JSON-RPC protocol handshake (`initialize`, `tools/list`, `tools/call`).
- `mcp-read-tools.test.ts`: Pagination, SAR currency, branch isolation, and response formatting for the 5 read tools.
- `mcp-write-safety.test.ts`: Rejection of forbidden operations, two-phase confirmation for reschedule, and idempotency guarantees.
- `mcp-security-isolation.test.ts`: Multi-tenant isolation, prompt injection containment in free-text notes, and REST disconnect resilience.
