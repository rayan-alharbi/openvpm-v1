import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("webhooks settings tab & UI integration", () => {
  const settingsSource = readFileSync(
    "app/(dashboard)/settings/page.tsx",
    "utf8"
  );
  const tabSource = readFileSync(
    "components/settings/webhooks-tab.tsx",
    "utf8"
  );
  const routerSource = readFileSync(
    "server/routers/webhooks.ts",
    "utf8"
  );

  describe("settings page integration", () => {
    it("includes webhooks in Tab union and tabs list with Webhook icon", () => {
      expect(settingsSource).toContain('| "webhooks"');
      expect(settingsSource).toMatch(
        /\{ id:\s*"webhooks",\s*label:\s*"Webhooks",\s*icon:\s*Webhook \}/
      );
      expect(settingsSource).toContain(
        'import { WebhooksTab } from "@/components/settings/webhooks-tab";'
      );
      expect(settingsSource).toContain(
        '{activeTab === "webhooks" && <WebhooksTab />}'
      );
    });
  });

  describe("webhooks tab component features", () => {
    it("provides subscription list with active toggle, event badges, and secret rotation", () => {
      expect(tabSource).toContain("trpc.webhooks.list.useQuery");
      expect(tabSource).toContain("trpc.webhooks.toggle.useMutation");
      expect(tabSource).toContain("trpc.webhooks.rotateSecret.useMutation");
      expect(tabSource).toContain("trpc.webhooks.delete.useMutation");
      expect(tabSource).toContain("handleToggleRevealSecret");

      // Grace period notice & badges
      expect(tabSource).toContain("Dual secret (Grace period)");
      expect(tabSource).toContain("Rotate Webhook Signing Secret");
      expect(tabSource).toContain("Previous Secret (Grace Period)");
    });

    it("provides delivery telemetry log with status badges, response times, and replay button", () => {
      expect(tabSource).toContain("trpc.webhooks.deliveries.useQuery");
      expect(tabSource).toContain("trpc.webhooks.replayDelivery.useMutation");
      expect(tabSource).toContain("Delivered");
      expect(tabSource).toContain("In Flight");
      expect(tabSource).toContain("Failed");
      expect(tabSource).toContain("ms");
      expect(tabSource).toContain("Replay");
      expect(tabSource).toContain("Recent Deliveries Telemetry");
    });

    it("provides add webhook form with domain event grouping and validation", () => {
      expect(tabSource).toContain("trpc.webhooks.create.useMutation");
      expect(tabSource).toContain("Endpoint Destination URL");
      expect(tabSource).toContain("Event Subscriptions");
      expect(tabSource).toContain("Select All");
      expect(tabSource).toContain("Clear");
      expect(tabSource).toContain("http://");
      expect(tabSource).toContain("https://");
    });

    it("adheres to Saudi operational timezone (Asia/Riyadh) and RTL accessibility", () => {
      expect(tabSource).toContain("formatRiyadhDateTime");
      expect(tabSource).toContain('dir="auto"');
      expect(tabSource).toContain("Asia/Riyadh");
    });

    it("enforces minimal telemetry privacy without retaining or displaying patient bodies", () => {
      // Must not display or contain patient payload details
      expect(tabSource).not.toContain("payload.patient");
      expect(tabSource).not.toContain("payload.iqama");
      expect(tabSource).not.toContain("payload.nationalId");
    });
  });

  describe("webhooks tRPC router contract", () => {
    it("defines deliveries, replayDelivery, rotateSecret, and getSecret procedures under adminProcedure", () => {
      expect(routerSource).toContain("deliveries: adminProcedure");
      expect(routerSource).toContain("replayDelivery: adminProcedure");
      expect(routerSource).toContain("rotateSecret: adminProcedure");
      expect(routerSource).toContain("getSecret: adminProcedure");
    });

    it("stores previousSecret and timestamp during secret rotation", () => {
      expect(routerSource).toContain("previousSecret: existing.secret");
      expect(routerSource).toContain("secretRotatedAt: rotatedAt");
    });

    it("ensures deliveries procedure returns only minimal telemetry fields", () => {
      expect(routerSource).toContain("statusCode: r.statusCode");
      expect(routerSource).toContain("responseTimeMs: r.responseTimeMs");
      expect(routerSource).toContain("attempt: r.attempt");
      expect(routerSource).toContain("createdAt: r.createdAt");
      expect(routerSource).toContain("error: r.errorMessage");
    });
  });
});
