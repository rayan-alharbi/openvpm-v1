import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ALLOWED_TEST_PORTS,
  WEBHOOK_URL_MAX_LENGTH,
  classifyIpAddress,
  isAllowedWebhookUrl,
  isSafeWebhookRedirect,
  isWebhookDeliveryUrl,
  resolveAndValidateWebhookUrl,
  validateWebhookHostDns,
  validateWebhookRedirect,
  validateWebhookUrl,
} from "../webhook-urls";

describe("webhook URL validation & SSRF protection", () => {
  it("allows valid public HTTP and HTTPS delivery URLs", () => {
    expect(isWebhookDeliveryUrl("https://example.com/openvpm")).toBe(true);
    expect(isWebhookDeliveryUrl("https://api.external-partner.com/v1/webhook")).toBe(true);
    expect(isWebhookDeliveryUrl("http://public-service.example.org:8080/events")).toBe(true);
    expect(isWebhookDeliveryUrl("https://93.184.216.34/webhook")).toBe(true);
  });

  it("rejects non-deliverable schemes and oversized URLs", () => {
    expect(isWebhookDeliveryUrl("ftp://example.com/openvpm")).toBe(false);
    expect(isWebhookDeliveryUrl("mailto:ops@example.com")).toBe(false);
    expect(isWebhookDeliveryUrl("file:///etc/passwd")).toBe(false);
    expect(isWebhookDeliveryUrl("gopher://example.com")).toBe(false);
    expect(isWebhookDeliveryUrl("javascript:alert(1)")).toBe(false);
    expect(isWebhookDeliveryUrl("data:text/html,<h1>boom</h1>")).toBe(false);
    expect(
      isWebhookDeliveryUrl(
        `https://example.com/${"a".repeat(WEBHOOK_URL_MAX_LENGTH)}`
      )
    ).toBe(false);
  });

  it("rejects URLs containing embedded user credentials (userinfo)", () => {
    expect(isWebhookDeliveryUrl("https://user:password@example.com/webhook")).toBe(false);
    expect(isWebhookDeliveryUrl("https://admin@example.com/webhook")).toBe(false);

    const result = validateWebhookUrl("https://admin:secret@example.com/webhook");
    expect(result.valid).toBe(false);
    expect(result.reason).toContain("embedded user credentials");
  });

  describe("SSRF: IPv4 private, loopback, and link-local ranges", () => {
    it("forbids 127.0.0.0/8 loopback addresses by default", () => {
      expect(isWebhookDeliveryUrl("http://127.0.0.1/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://127.0.0.1:5678/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://127.0.1.1:3000/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://127.255.255.254/webhook")).toBe(false);
    });

    it("forbids 10.0.0.0/8 private network addresses", () => {
      expect(isWebhookDeliveryUrl("http://10.0.0.1/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("https://10.254.254.1/webhook")).toBe(false);
    });

    it("forbids 172.16.0.0/12 private network addresses", () => {
      expect(isWebhookDeliveryUrl("http://172.16.0.1/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://172.31.255.254/webhook")).toBe(false);
      // 172.32.0.1 is public
      expect(isWebhookDeliveryUrl("https://172.32.0.1/webhook")).toBe(true);
    });

    it("forbids 192.168.0.0/16 private network addresses", () => {
      expect(isWebhookDeliveryUrl("http://192.168.1.1/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("https://192.168.100.50/webhook")).toBe(false);
    });

    it("forbids 169.254.0.0/16 link-local and cloud metadata addresses", () => {
      expect(isWebhookDeliveryUrl("http://169.254.169.254/latest/meta-data")).toBe(false);
      expect(isWebhookDeliveryUrl("http://169.254.1.1/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://100.100.100.200/latest/meta-data")).toBe(false);
    });

    it("forbids carrier-grade NAT, benchmark, and multicast IPv4 ranges", () => {
      expect(isWebhookDeliveryUrl("http://0.0.0.0/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://100.64.0.1/webhook")).toBe(false); // CGNAT
      expect(isWebhookDeliveryUrl("http://198.18.0.1/webhook")).toBe(false); // Benchmark
      expect(isWebhookDeliveryUrl("http://224.0.0.1/webhook")).toBe(false); // Multicast
      expect(isWebhookDeliveryUrl("http://240.0.0.1/webhook")).toBe(false); // Reserved
    });
  });

  describe("SSRF: IPv6 forbidden ranges", () => {
    it("forbids loopback ::1 and unspecified ::", () => {
      expect(isWebhookDeliveryUrl("http://[::1]/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://[::]/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://[0:0:0:0:0:0:0:1]/webhook")).toBe(false);
    });

    it("forbids unique local addresses (ULA fc00::/7)", () => {
      expect(isWebhookDeliveryUrl("http://[fc00::1]/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://[fd12:3456:789a::1]/webhook")).toBe(false);
    });

    it("forbids link-local IPv6 (fe80::/10)", () => {
      expect(isWebhookDeliveryUrl("http://[fe80::1]/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://[febf::1]/webhook")).toBe(false);
    });

    it("forbids IPv4-mapped IPv6 pointing to private addresses", () => {
      expect(isWebhookDeliveryUrl("http://[::ffff:127.0.0.1]/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://[::ffff:169.254.169.254]/latest")).toBe(false);
      expect(isWebhookDeliveryUrl("http://[::ffff:10.0.0.1]/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://[::ffff:192.168.1.1]/webhook")).toBe(false);
    });
  });

  describe("SSRF: Forbidden hostnames and cloud metadata domains", () => {
    it("forbids localhost and localhost subdomains by default", () => {
      expect(isWebhookDeliveryUrl("http://localhost/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://localhost:3001/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://sub.localhost:8080/webhook")).toBe(false);
    });

    it("forbids cloud metadata hostnames", () => {
      expect(isWebhookDeliveryUrl("http://metadata.google.internal/computeMetadata/v1")).toBe(false);
      expect(isWebhookDeliveryUrl("http://foo.metadata.google.internal/")).toBe(false);
      expect(isWebhookDeliveryUrl("http://metadata.local/")).toBe(false);
      expect(isWebhookDeliveryUrl("http://instance-data/")).toBe(false);
      expect(isWebhookDeliveryUrl("http://instance-data.ec2.internal/")).toBe(false);
    });

    it("forbids internal and corporate domain suffixes", () => {
      expect(isWebhookDeliveryUrl("http://service.internal/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://vault.local/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://nas.lan/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://router.home/webhook")).toBe(false);
      expect(isWebhookDeliveryUrl("http://intranet.corp/webhook")).toBe(false);
    });
  });

  describe("Restricted test-network allowlist", () => {
    it("allows explicitly configured ports like 5678 on 127.0.0.1 when allowTestNetwork is true", () => {
      const allowedDefault = isAllowedWebhookUrl("http://127.0.0.1:5678/webhook", {
        allowTestNetwork: true,
      });
      expect(allowedDefault).toBe(true);

      const allowedLocalhost = isAllowedWebhookUrl("http://localhost:5678/webhook", {
        allowTestNetwork: true,
      });
      expect(allowedLocalhost).toBe(true);

      const allowedIpv6 = isAllowedWebhookUrl("http://[::1]:5678/webhook", {
        allowTestNetwork: true,
      });
      expect(allowedIpv6).toBe(true);
    });

    it("permits custom configured test ports", () => {
      expect(
        isAllowedWebhookUrl("http://127.0.0.1:3001/webhook", {
          allowTestNetwork: true,
          allowedTestPorts: [3001, 5678],
        })
      ).toBe(true);

      // Port 9999 is not in allowlist
      expect(
        isAllowedWebhookUrl("http://127.0.0.1:9999/webhook", {
          allowTestNetwork: true,
          allowedTestPorts: [3001, 5678],
        })
      ).toBe(false);
    });

    it("rejects unpermitted ports on local test network host", () => {
      // Default allowed port is 5678, so port 80/3000/22 should be rejected
      const result = validateWebhookUrl("http://127.0.0.1:80/webhook", {
        allowTestNetwork: true,
      });
      expect(result.valid).toBe(false);
      expect(result.reason).toContain("Port 80 on test network host");
    });

    it("STILL forbids generic private networks and cloud metadata even when allowTestNetwork is true", () => {
      expect(
        isAllowedWebhookUrl("http://10.0.0.1:5678/webhook", {
          allowTestNetwork: true,
        })
      ).toBe(false);

      expect(
        isAllowedWebhookUrl("http://172.16.0.1:5678/webhook", {
          allowTestNetwork: true,
        })
      ).toBe(false);

      expect(
        isAllowedWebhookUrl("http://192.168.1.1:5678/webhook", {
          allowTestNetwork: true,
        })
      ).toBe(false);

      expect(
        isAllowedWebhookUrl("http://169.254.169.254:5678/latest/meta-data", {
          allowTestNetwork: true,
        })
      ).toBe(false);

      expect(
        isAllowedWebhookUrl("http://metadata.google.internal:5678/computeMetadata/v1", {
          allowTestNetwork: true,
        })
      ).toBe(false);
    });
  });

  describe("Redirect validation guards", () => {
    it("allows safe HTTPS redirects to public targets", () => {
      const res = validateWebhookRedirect(
        "https://example.com/initial",
        "https://example.com/endpoint"
      );
      expect(res.safe).toBe(true);
      expect(res.targetUrl).toBe("https://example.com/endpoint");
      expect(
        isSafeWebhookRedirect(
          "https://example.com/initial",
          "https://cdn.example.org/webhook"
        )
      ).toBe(true);
    });

    it("forbids HTTPS to HTTP protocol downgrade redirects", () => {
      const res = validateWebhookRedirect(
        "https://example.com/webhook",
        "http://example.com/webhook"
      );
      expect(res.safe).toBe(false);
      expect(res.reason).toContain("downgrade from HTTPS to HTTP");
    });

    it("forbids redirects targeting private IPs, loopback, or metadata", () => {
      expect(
        isSafeWebhookRedirect(
          "https://example.com/initial",
          "http://169.254.169.254/latest/meta-data"
        )
      ).toBe(false);

      expect(
        isSafeWebhookRedirect(
          "https://example.com/initial",
          "http://10.0.0.1/admin"
        )
      ).toBe(false);

      expect(
        isSafeWebhookRedirect(
          "https://example.com/initial",
          "http://localhost:5678/secret"
        )
      ).toBe(false);
    });

    it("supports relative redirects that resolve to valid public URLs", () => {
      const res = validateWebhookRedirect(
        "https://api.example.com/webhooks/v1",
        "/webhooks/v2"
      );
      expect(res.safe).toBe(true);
      expect(res.targetUrl).toBe("https://api.example.com/webhooks/v2");
    });
  });

  describe("DNS rebinding validation guards", () => {
    it("validates domains that resolve only to public IP addresses", async () => {
      const mockDnsLookup = async () => ["93.184.216.34", "93.184.216.35"];
      const res = await validateWebhookHostDns("safe-webhook.example.com", {
        dnsLookup: mockDnsLookup,
      });

      expect(res.safe).toBe(true);
      expect(res.ips).toEqual(["93.184.216.34", "93.184.216.35"]);
    });

    it("rejects domains that rebind or resolve to private IPv4 addresses", async () => {
      const mockDnsLookup = async () => ["10.0.0.1"];
      const res = await validateWebhookHostDns("rebind-to-private.example.com", {
        dnsLookup: mockDnsLookup,
      });

      expect(res.safe).toBe(false);
      expect(res.reason).toContain("forbidden IP '10.0.0.1'");
    });

    it("rejects domains that resolve to cloud metadata (169.254.169.254)", async () => {
      const mockDnsLookup = async () => ["169.254.169.254"];
      const res = await validateWebhookHostDns("rebind-metadata.example.com", {
        dnsLookup: mockDnsLookup,
      });

      expect(res.safe).toBe(false);
      expect(res.reason).toContain("169.254.169.254");
    });

    it("rejects multi-homed domains where ANY resolved address is private", async () => {
      const mockDnsLookup = async () => ["93.184.216.34", "192.168.1.1"];
      const res = await validateWebhookHostDns("mixed-resolution.example.com", {
        dnsLookup: mockDnsLookup,
      });

      expect(res.safe).toBe(false);
      expect(res.reason).toContain("192.168.1.1");
    });

    it("integrates full resolution and URL validation via resolveAndValidateWebhookUrl", async () => {
      const mockDnsLookup = async () => ["93.184.216.34"];
      const validRes = await resolveAndValidateWebhookUrl(
        "https://events.example.com/hook",
        { dnsLookup: mockDnsLookup }
      );
      expect(validRes.safe).toBe(true);
      expect(validRes.ips).toEqual(["93.184.216.34"]);

      const invalidDns = async () => ["127.0.0.1"];
      const invalidRes = await resolveAndValidateWebhookUrl(
        "https://events.example.com/hook",
        { dnsLookup: invalidDns }
      );
      expect(invalidRes.safe).toBe(false);
      expect(invalidRes.reason).toContain("127.0.0.1");
    });
  });

  it("guards dispatcher delivery URLs before fetch", () => {
    const source = readFileSync("lib/webhook-dispatcher.ts", "utf8");

    const hasUrlGuard =
      source.includes("isWebhookDeliveryUrl") ||
      source.includes("isAllowedWebhookUrl") ||
      source.includes("isUrlAllowed");
    expect(hasUrlGuard).toBe(true);

    const guardPos = Math.min(
      ...[
        source.indexOf("isWebhookDeliveryUrl"),
        source.indexOf("isUrlAllowed(wh.url"),
      ].filter((pos) => pos !== -1)
    );
    expect(guardPos).toBeLessThan(source.indexOf("fetch(wh.url"));
  });
});
