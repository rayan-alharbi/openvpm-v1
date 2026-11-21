import { describe, it, expect } from "vitest";
import bcrypt from "bcryptjs";
import {
  generateApiKey,
  extractApiKey,
  hasScope,
  API_KEY_PREFIX,
  API_SCOPES,
  apiScopesHaveValidDependencies,
  apiScopeCanMutate,
} from "../api-auth";

describe("generateApiKey", () => {
  it("produces a prefixed key whose hash verifies and whose prefix is the first 12 chars", async () => {
    const { raw, prefix, hash } = await generateApiKey();
    expect(raw.startsWith(API_KEY_PREFIX)).toBe(true);
    expect(prefix).toBe(raw.slice(0, 12));
    expect(await bcrypt.compare(raw, hash)).toBe(true);
  });

  it(
    "does not verify against a different key",
    async () => {
      const a = await generateApiKey();
      const b = await generateApiKey();
      expect(await bcrypt.compare(b.raw, a.hash)).toBe(false);
      expect(a.raw).not.toBe(b.raw);
    },
    15_000,
  );
});

describe("extractApiKey", () => {
  it("reads a Bearer token", () => {
    const h = new Headers({ authorization: "Bearer ovpm_abc123" });
    expect(extractApiKey(h)).toBe("ovpm_abc123");
  });

  it("reads X-API-Key when no Bearer present", () => {
    const h = new Headers({ "x-api-key": "ovpm_xyz789" });
    expect(extractApiKey(h)).toBe("ovpm_xyz789");
  });

  it("prefers Bearer over X-API-Key", () => {
    const h = new Headers({
      authorization: "Bearer ovpm_bearer",
      "x-api-key": "ovpm_header",
    });
    expect(extractApiKey(h)).toBe("ovpm_bearer");
  });

  it("returns null when no key is present", () => {
    expect(extractApiKey(new Headers())).toBeNull();
  });

  it("returns null for a non-Bearer Authorization scheme", () => {
    const h = new Headers({ authorization: "Basic dXNlcjpwYXNz" });
    expect(extractApiKey(h)).toBeNull();
  });
});

describe("hasScope", () => {
  it("grants when the exact scope is present", () => {
    expect(hasScope(["clients:read", "patients:read"], "clients:read")).toBe(true);
  });

  it("denies when the scope is absent", () => {
    expect(hasScope(["patients:read"], "appointments:write")).toBe(false);
  });

  it("grants any scope when the wildcard is present", () => {
    expect(hasScope(["*"], "appointments:write")).toBe(true);
  });

  it("denies on an empty scope list", () => {
    expect(hasScope([], "clients:read")).toBe(false);
  });
});

describe("API_SCOPES", () => {
  it("includes all integrator scopes", () => {
    const expectedScopes = [
      "clients:read",
      "clients:write",
      "patients:read",
      "patients:write",
      "appointments:read",
      "appointments:write",
      "field-visits:read",
      "field-visits:write",
      "catalog:read",
      "catalog:write",
      "inventory:read",
      "inventory:write",
      "billing:read",
      "billing:write",
      "reports:read",
      "records:read",
      "records:write",
      "holdings:read",
      "holdings:write",
      "herds:read",
      "herds:write",
      "lab-orders:read",
      "lab-orders:write",
      "labs:read",
      "labs:write",
      "agent:run",
      "agent:write",
      "*",
    ];

    for (const scope of expectedScopes) {
      expect(API_SCOPES).toContain(scope);
    }
    expect(API_SCOPES.length).toBe(expectedScopes.length);
  });

  it("classifies every API surface that can write or invoke an agent", () => {
    expect(apiScopeCanMutate("appointments:write")).toBe(true);
    expect(apiScopeCanMutate("records:write")).toBe(true);
    expect(apiScopeCanMutate("clients:write")).toBe(true);
    expect(apiScopeCanMutate("patients:write")).toBe(true);
    expect(apiScopeCanMutate("field-visits:write")).toBe(true);
    expect(apiScopeCanMutate("catalog:write")).toBe(true);
    expect(apiScopeCanMutate("inventory:write")).toBe(true);
    expect(apiScopeCanMutate("billing:write")).toBe(true);
    expect(apiScopeCanMutate("holdings:write")).toBe(true);
    expect(apiScopeCanMutate("herds:write")).toBe(true);
    expect(apiScopeCanMutate("lab-orders:write")).toBe(true);
    expect(apiScopeCanMutate("labs:write")).toBe(true);
    expect(apiScopeCanMutate("agent:run")).toBe(true);
    expect(apiScopeCanMutate("agent:write")).toBe(true);

    expect(apiScopeCanMutate("appointments:read")).toBe(false);
    expect(apiScopeCanMutate("clients:read")).toBe(false);
    expect(apiScopeCanMutate("patients:read")).toBe(false);
    expect(apiScopeCanMutate("field-visits:read")).toBe(false);
    expect(apiScopeCanMutate("catalog:read")).toBe(false);
    expect(apiScopeCanMutate("inventory:read")).toBe(false);
    expect(apiScopeCanMutate("billing:read")).toBe(false);
    expect(apiScopeCanMutate("reports:read")).toBe(false);
    expect(apiScopeCanMutate("records:read")).toBe(false);
    expect(apiScopeCanMutate("holdings:read")).toBe(false);
    expect(apiScopeCanMutate("herds:read")).toBe(false);
    expect(apiScopeCanMutate("lab-orders:read")).toBe(false);
    expect(apiScopeCanMutate("labs:read")).toBe(false);
  });

  it("includes separate agent run/write scopes and the wildcard", () => {
    expect(API_SCOPES).toContain("agent:run");
    expect(API_SCOPES).toContain("agent:write");
    expect(API_SCOPES).toContain("*");
  });

  it("treats agent:write as a companion to agent:run or the wildcard", () => {
    expect(apiScopesHaveValidDependencies(["agent:run"])).toBe(true);
    expect(apiScopesHaveValidDependencies(["agent:run", "agent:write"])).toBe(
      true
    );
    expect(apiScopesHaveValidDependencies(["*"])).toBe(true);
    expect(apiScopesHaveValidDependencies(["*", "agent:write"])).toBe(true);
    expect(apiScopesHaveValidDependencies(["agent:write"])).toBe(false);
    expect(
      apiScopesHaveValidDependencies(["agent:write", "appointments:write"])
    ).toBe(false);
  });
});
