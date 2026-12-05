#!/usr/bin/env node

/**
 * Validation Script for OpenVPM Cloudflare Tunnel & Docker Compose Configuration
 *
 * Verifies:
 * 1. Pinned image tag cloudflare/cloudflared:2025.2.0 (never :latest).
 * 2. Optional tunnel profile in docker/docker-compose.yml.
 * 3. Documented companion overlay docker/docker-compose.tunnel.yml.
 * 4. Zero public port exposure (0.0.0.0 is prohibited; strict 127.0.0.1 loopback only).
 * 5. Internal Docker network connectivity (cloudflared -> http://web:3000).
 * 6. Cloudflare Tunnel credential ingestion (CLOUDFLARE_TUNNEL_TOKEN).
 * 7. Complete documentation in docs/deployment/cloudflare-tunnel.md.
 * 8. Dynamic Docker Compose config validation across all profile and overlay modes.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import process from "node:process";

const ROOT_DIR = process.cwd();
const COMPOSE_BASE = join(ROOT_DIR, "docker", "docker-compose.yml");
const COMPOSE_TUNNEL = join(ROOT_DIR, "docker", "docker-compose.tunnel.yml");
const DOCS_TUNNEL = join(ROOT_DIR, "docs", "deployment", "cloudflare-tunnel.md");

const PINNED_IMAGE = "cloudflare/cloudflared:2025.2.0";

let failures = 0;
let passedChecks = 0;

function pass(name, details = "") {
  passedChecks++;
  console.log(`  [PASS] ${name}${details ? ` (${details})` : ""}`);
}

function fail(name, error) {
  failures++;
  console.error(`  [FAIL] ${name}: ${error}`);
}

function assert(condition, name, errorMsg, passMsg = "") {
  if (condition) {
    pass(name, passMsg);
  } else {
    fail(name, errorMsg);
  }
}

console.log("==================================================================");
console.log("       OpenVPM Cloudflare Tunnel Configuration Test Suite         ");
console.log("==================================================================\n");

// -----------------------------------------------------------------------------
// Stage 1: Static File & Content Verifications
// -----------------------------------------------------------------------------
console.log("Stage 1: Static File & Security Rule Assertions");

assert(existsSync(COMPOSE_BASE), "Base compose file exists", `Missing ${COMPOSE_BASE}`);
assert(existsSync(COMPOSE_TUNNEL), "Companion tunnel overlay exists", `Missing ${COMPOSE_TUNNEL}`);
assert(existsSync(DOCS_TUNNEL), "Deployment documentation exists", `Missing ${DOCS_TUNNEL}`);

let baseContent = "";
let tunnelContent = "";
let docContent = "";

if (existsSync(COMPOSE_BASE)) {
  baseContent = readFileSync(COMPOSE_BASE, "utf8");
}
if (existsSync(COMPOSE_TUNNEL)) {
  tunnelContent = readFileSync(COMPOSE_TUNNEL, "utf8");
}
if (existsSync(DOCS_TUNNEL)) {
  docContent = readFileSync(DOCS_TUNNEL, "utf8");
}

// Pinned image tag checks
assert(
  baseContent.includes(`image: ${PINNED_IMAGE}`),
  "Base compose pins cloudflared image tag",
  `Expected image: ${PINNED_IMAGE} in docker-compose.yml`,
  PINNED_IMAGE
);

assert(
  !baseContent.includes("cloudflare/cloudflared:latest"),
  "Base compose does NOT use :latest for cloudflared",
  "Forbidden image: cloudflare/cloudflared:latest detected in docker-compose.yml"
);

assert(
  tunnelContent.includes(`image: ${PINNED_IMAGE}`),
  "Companion overlay pins cloudflared image tag",
  `Expected image: ${PINNED_IMAGE} in docker-compose.tunnel.yml`,
  PINNED_IMAGE
);

assert(
  !tunnelContent.includes("cloudflare/cloudflared:latest"),
  "Companion overlay does NOT use :latest for cloudflared",
  "Forbidden image: cloudflare/cloudflared:latest detected in docker-compose.tunnel.yml"
);

// Profile check in base compose
assert(
  /profiles:\s*\n\s*-\s*tunnel/.test(baseContent),
  "Base compose defines 'tunnel' profile for cloudflared",
  "Expected profiles: [tunnel] under cloudflared in docker-compose.yml"
);

// Loopback isolation checks in static content
assert(
  baseContent.includes('"127.0.0.1:${WEB_PORT:-3000}:3000"'),
  "Base compose web service strictly binds to 127.0.0.1",
  "Missing strict 127.0.0.1 binding in docker-compose.yml"
);

assert(
  !baseContent.includes('"0.0.0.0:${WEB_PORT') && !baseContent.includes('"3000:3000"'),
  "Base compose has no public 0.0.0.0 binding for web",
  "Detected unisolated port binding in docker-compose.yml"
);

// Internal network connection check
assert(
  baseContent.includes("condition: service_started") && baseContent.includes("web:"),
  "Base compose cloudflared depends_on web",
  "cloudflared must depend on web service"
);

// Tunnel credential ingestion check
assert(
  baseContent.includes("CLOUDFLARE_TUNNEL_TOKEN"),
  "Base compose ingests CLOUDFLARE_TUNNEL_TOKEN",
  "Expected CLOUDFLARE_TUNNEL_TOKEN reference in docker-compose.yml"
);

assert(
  tunnelContent.includes("CLOUDFLARE_TUNNEL_TOKEN"),
  "Companion overlay ingests CLOUDFLARE_TUNNEL_TOKEN",
  "Expected CLOUDFLARE_TUNNEL_TOKEN reference in docker-compose.tunnel.yml"
);

// Documentation completeness checks
console.log("\nStage 2: Deployment Documentation Completeness");
const requiredDocTerms = [
  { term: "cloudflare/cloudflared:2025.2.0", label: "Pinned image version" },
  { term: "CLOUDFLARE_TUNNEL_TOKEN", label: "Tunnel token credential ingestion" },
  { term: "web:3000", label: "Internal network routing to web:3000" },
  { term: "127.0.0.1", label: "Loopback isolation guarantee" },
  { term: "OPENVPM_TRUSTED_PROXY_HOPS", label: "Trusted proxy hop configuration" },
  { term: "Rotation", label: "Token rotation procedures" },
  { term: "Revocation", label: "Token revocation / emergency killswitch" },
  { term: "Disaster Recovery", label: "Disaster recovery scenarios" },
  { term: "Loopback", label: "Local loopback fallback access" },
];

for (const req of requiredDocTerms) {
  assert(
    docContent.toLowerCase().includes(req.term.toLowerCase()),
    `Documentation covers ${req.label}`,
    `docs/deployment/cloudflare-tunnel.md missing mention of '${req.term}'`
  );
}

// -----------------------------------------------------------------------------
// Stage 3: Dynamic Docker Compose Validation
// -----------------------------------------------------------------------------
console.log("\nStage 3: Dynamic Docker Compose Schema & Merge Validation");

function runComposeConfig(args, extraEnv = {}) {
  const env = {
    ...process.env,
    NEXTAUTH_SECRET: "test-secret-value-must-be-at-least-32-chars-long",
    // Synthetic values: compose has no password defaults and refuses to render
    // without them.
    POSTGRES_PASSWORD: "synthetic-postgres-password",
    OPENPIMS_APP_DB_PASSWORD: "synthetic-app-db-password",
    MINIO_ROOT_PASSWORD: "synthetic-minio-root-password",
    S3_APP_SECRET_KEY: "synthetic-s3-app-secret",
    CLOUDFLARE_TUNNEL_TOKEN: "eyJ0ZXN0IjoidG9rZW4ifQ==",
    ...extraEnv,
  };

  try {
    const raw = execFileSync("docker", ["compose", ...args, "config", "--format", "json"], {
      cwd: join(ROOT_DIR, "docker"),
      env,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
    return JSON.parse(raw);
  } catch (err) {
    const stderr = err.stderr ? err.stderr.toString() : err.message;
    throw new Error(`docker compose execution failed: ${stderr}`);
  }
}

// Test 3.1: Base compose WITHOUT profile
try {
  const configNoProfile = runComposeConfig(["-f", "docker-compose.yml"]);
  const servicesNoProfile = Object.keys(configNoProfile.services || {});

  assert(
    !servicesNoProfile.includes("cloudflared"),
    "Base compose without profile excludes cloudflared",
    `cloudflared should be inactive, found: ${servicesNoProfile.join(", ")}`
  );

  assert(
    servicesNoProfile.includes("web"),
    "Base compose without profile includes web service",
    "web service missing from compose output"
  );

  const webPorts = configNoProfile.services.web?.ports || [];
  assert(
    webPorts.length === 1 && webPorts[0].host_ip === "127.0.0.1",
    "Base compose web service host_ip is strictly 127.0.0.1",
    `Expected host_ip 127.0.0.1, got: ${JSON.stringify(webPorts)}`
  );
} catch (err) {
  fail("Base compose without profile execution", err.message);
}

// Test 3.2: Base compose WITH --profile tunnel
try {
  const configWithProfile = runComposeConfig(["-f", "docker-compose.yml", "--profile", "tunnel"]);
  const servicesWithProfile = Object.keys(configWithProfile.services || {});

  assert(
    servicesWithProfile.includes("cloudflared"),
    "Base compose with --profile tunnel includes cloudflared",
    `cloudflared missing with --profile tunnel. Found: ${servicesWithProfile.join(", ")}`
  );

  const cfService = configWithProfile.services.cloudflared;
  assert(
    cfService?.image === PINNED_IMAGE,
    "cloudflared image tag is exact in resolved compose",
    `Expected ${PINNED_IMAGE}, got ${cfService?.image}`
  );

  assert(
    !cfService?.ports || cfService.ports.length === 0,
    "cloudflared publishes ZERO host ports",
    `cloudflared should not have published ports: ${JSON.stringify(cfService?.ports)}`
  );

  const webPorts = configWithProfile.services.web?.ports || [];
  assert(
    webPorts.length === 1 && webPorts[0].host_ip === "127.0.0.1",
    "Web ports remain strictly 127.0.0.1 with tunnel profile",
    `Expected host_ip 127.0.0.1, got: ${JSON.stringify(webPorts)}`
  );
} catch (err) {
  fail("Base compose with tunnel profile execution", err.message);
}

// Test 3.3: Companion overlay merged (-f docker-compose.yml -f docker-compose.tunnel.yml)
try {
  const configOverlay = runComposeConfig([
    "-f",
    "docker-compose.yml",
    "-f",
    "docker-compose.tunnel.yml",
  ]);
  const servicesOverlay = Object.keys(configOverlay.services || {});

  assert(
    servicesOverlay.includes("cloudflared"),
    "Merged companion overlay activates cloudflared by default",
    `cloudflared missing in companion overlay. Found: ${servicesOverlay.join(", ")}`
  );

  const cfService = configOverlay.services.cloudflared;
  assert(
    cfService?.image === PINNED_IMAGE,
    "Companion overlay cloudflared image tag matches pinned image",
    `Expected ${PINNED_IMAGE}, got ${cfService?.image}`
  );

  assert(
    !cfService?.ports || cfService.ports.length === 0,
    "Companion overlay cloudflared publishes ZERO host ports",
    `cloudflared ports: ${JSON.stringify(cfService?.ports)}`
  );

  const webPorts = configOverlay.services.web?.ports || [];
  assert(
    webPorts.length === 1,
    "Compose file merging does not duplicate web ports",
    `Expected 1 web port entry, found ${webPorts.length}`
  );

  assert(
    webPorts[0].host_ip === "127.0.0.1",
    "Merged configuration strictly retains host_ip 127.0.0.1",
    `Merged web port host_ip is ${webPorts[0]?.host_ip}, expected 127.0.0.1`
  );

  const proxyHops = configOverlay.services.web?.environment?.OPENVPM_TRUSTED_PROXY_HOPS;
  assert(
    proxyHops === "1",
    "Merged configuration sets OPENVPM_TRUSTED_PROXY_HOPS to 1",
    `Expected OPENVPM_TRUSTED_PROXY_HOPS: 1, got ${proxyHops}`
  );
} catch (err) {
  fail("Merged companion overlay execution", err.message);
}

// Test 3.4: Port isolation & Wildcard immunity test
try {
  const customPortConfig = runComposeConfig(
    ["-f", "docker-compose.yml", "-f", "docker-compose.tunnel.yml"],
    { WEB_PORT: "3456" }
  );
  const webPorts = customPortConfig.services.web?.ports || [];

  assert(
    webPorts[0]?.published === "3456" && webPorts[0]?.host_ip === "127.0.0.1",
    "Custom WEB_PORT still strictly binds to 127.0.0.1 (immune to wildcard exposure)",
    `Expected 127.0.0.1:3456, got ${webPorts[0]?.host_ip}:${webPorts[0]?.published}`
  );
} catch (err) {
  fail("Port isolation check", err.message);
}

// -----------------------------------------------------------------------------
// Summary & Exit
// -----------------------------------------------------------------------------
console.log("\n==================================================================");
console.log(`Results: ${passedChecks} Passed, ${failures} Failed`);
console.log("==================================================================");

if (failures > 0) {
  console.error(`\nValidation FAILED with ${failures} error(s).`);
  process.exit(1);
} else {
  console.log("\nAll Cloudflare Tunnel and Docker Compose validations PASSED successfully.");
  process.exit(0);
}
