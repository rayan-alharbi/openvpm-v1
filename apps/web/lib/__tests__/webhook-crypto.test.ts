import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_TOLERANCE_SECONDS,
  HEADER_WEBHOOK_EVENT,
  HEADER_WEBHOOK_EVENT_ID,
  HEADER_WEBHOOK_IDEMPOTENCY_KEY,
  HEADER_WEBHOOK_SIGNATURE,
  HEADER_WEBHOOK_SIGNATURE_V2,
  HEADER_WEBHOOK_TIMESTAMP,
  computeWebhookIdempotencyKey,
  createWebhookSignatureHeaders,
  generateWebhookSecret,
  normalizeSecrets,
  signWebhookPayloadV1,
  signWebhookPayloadV2,
  toBuffer,
  verifyWebhookDelivery,
  verifyWebhookSignatureV1,
  verifyWebhookSignatureV2,
} from "../webhook-crypto";

describe("webhook-crypto", () => {
  const SECRET = "whsec_live_abcdef1234567890abcdef1234567890";
  const PREVIOUS_SECRET = "whsec_old_9876543210fedcba9876543210fedcba";
  const PAYLOAD = JSON.stringify({
    event: "appointment.created",
    data: { id: "apt_123", clinicId: "clinic_abc" },
  });

  describe("v1 HMAC signing & verification", () => {
    it("generates backward-compatible HMAC-SHA256 hex digest", () => {
      const sig = signWebhookPayloadV1(PAYLOAD, SECRET);
      const expected = createHmac("sha256", SECRET)
        .update(PAYLOAD)
        .digest("hex");

      expect(sig).toBe(expected);
      expect(sig).toMatch(/^[a-f0-9]{64}$/);
    });

    it("produces identical signatures for string, Buffer, and Uint8Array inputs", () => {
      const fromStr = signWebhookPayloadV1(PAYLOAD, SECRET);
      const fromBuf = signWebhookPayloadV1(Buffer.from(PAYLOAD, "utf8"), SECRET);
      const fromUint8 = signWebhookPayloadV1(
        new TextEncoder().encode(PAYLOAD),
        SECRET
      );

      expect(fromStr).toBe(fromBuf);
      expect(fromBuf).toBe(fromUint8);
    });

    it("verifies valid v1 signature successfully", () => {
      const sig = signWebhookPayloadV1(PAYLOAD, SECRET);
      expect(verifyWebhookSignatureV1(PAYLOAD, SECRET, sig)).toBe(true);
    });

    it("verifies v1 signature with sha256= prefix", () => {
      const sig = signWebhookPayloadV1(PAYLOAD, SECRET);
      expect(verifyWebhookSignatureV1(PAYLOAD, SECRET, `sha256=${sig}`)).toBe(true);
    });

    it("rejects invalid secret, corrupted signature, or tampered payload", () => {
      const sig = signWebhookPayloadV1(PAYLOAD, SECRET);

      // Wrong secret
      expect(verifyWebhookSignatureV1(PAYLOAD, "wrong_secret", sig)).toBe(false);

      // Tampered payload
      const tampered = JSON.stringify({ event: "appointment.created", data: { id: "hacked" } });
      expect(verifyWebhookSignatureV1(tampered, SECRET, sig)).toBe(false);

      // Malformed signature
      expect(verifyWebhookSignatureV1(PAYLOAD, SECRET, "invalid_hex")).toBe(false);
      expect(verifyWebhookSignatureV1(PAYLOAD, SECRET, "")).toBe(false);
    });

    it("supports secret rotation during v1 verification", () => {
      const sigActive = signWebhookPayloadV1(PAYLOAD, SECRET);
      const sigPrevious = signWebhookPayloadV1(PAYLOAD, PREVIOUS_SECRET);

      const secretConfig = {
        activeSecret: SECRET,
        previousSecret: PREVIOUS_SECRET,
      };

      // Validates active secret
      expect(verifyWebhookSignatureV1(PAYLOAD, secretConfig, sigActive)).toBe(true);
      // Validates previous secret during rotation grace period
      expect(verifyWebhookSignatureV1(PAYLOAD, secretConfig, sigPrevious)).toBe(true);
      // Rejects unknown secret
      expect(verifyWebhookSignatureV1(PAYLOAD, secretConfig, "invalid")).toBe(false);
    });
  });

  describe("v2 HMAC signing & verification", () => {
    const FIXED_TIMESTAMP = 1700000000;

    it("generates v2 signature with raw bytes HMAC and formatted header", () => {
      const res = signWebhookPayloadV2(PAYLOAD, SECRET, FIXED_TIMESTAMP);

      expect(res.timestamp).toBe(FIXED_TIMESTAMP);
      expect(res.signature.startsWith("v2=")).toBe(true);
      expect(res.rawSignature).toMatch(/^[a-f0-9]{64}$/);
      expect(res.signature).toBe(`v2=${res.rawSignature}`);

      // Verify HMAC matches sha256("${timestamp}.${rawBody}", secret)
      const expectedRaw = createHmac("sha256", SECRET)
        .update(Buffer.concat([Buffer.from(`${FIXED_TIMESTAMP}.`), Buffer.from(PAYLOAD, "utf8")]))
        .digest("hex");

      expect(res.rawSignature).toBe(expectedRaw);
    });

    it("verifies v2 signature within tolerance window", () => {
      const res = signWebhookPayloadV2(PAYLOAD, SECRET, FIXED_TIMESTAMP);

      // Current time is 60 seconds after timestamp (well within 300s tolerance)
      const verifyRes = verifyWebhookSignatureV2(
        PAYLOAD,
        SECRET,
        res.signature,
        FIXED_TIMESTAMP,
        { currentTimestamp: FIXED_TIMESTAMP + 60, toleranceSeconds: 300 }
      );

      expect(verifyRes.valid).toBe(true);
      expect(verifyRes.version).toBe("v2");
      expect(verifyRes.usedPreviousSecret).toBe(false);
      expect(verifyRes.timestamp).toBe(FIXED_TIMESTAMP);
    });

    it("accepts signature without v2= prefix or with sha256= prefix", () => {
      const res = signWebhookPayloadV2(PAYLOAD, SECRET, FIXED_TIMESTAMP);

      const resRaw = verifyWebhookSignatureV2(
        PAYLOAD,
        SECRET,
        res.rawSignature,
        FIXED_TIMESTAMP,
        { currentTimestamp: FIXED_TIMESTAMP }
      );
      expect(resRaw.valid).toBe(true);

      const resSha = verifyWebhookSignatureV2(
        PAYLOAD,
        SECRET,
        `sha256=${res.rawSignature}`,
        FIXED_TIMESTAMP,
        { currentTimestamp: FIXED_TIMESTAMP }
      );
      expect(resSha.valid).toBe(true);
    });

    it("rejects request when timestamp is outside tolerance window (replay attack protection)", () => {
      const res = signWebhookPayloadV2(PAYLOAD, SECRET, FIXED_TIMESTAMP);

      // 301 seconds elapsed (tolerance is 300s) -> EXPIRED
      const expiredRes = verifyWebhookSignatureV2(
        PAYLOAD,
        SECRET,
        res.signature,
        FIXED_TIMESTAMP,
        { currentTimestamp: FIXED_TIMESTAMP + 301, toleranceSeconds: 300 }
      );

      expect(expiredRes.valid).toBe(false);
      expect(expiredRes.error).toContain("Timestamp outside tolerance window");

      // Timestamp far in future (> tolerance) -> CLOCK SKEW / FORGED
      const futureRes = verifyWebhookSignatureV2(
        PAYLOAD,
        SECRET,
        res.signature,
        FIXED_TIMESTAMP + 400,
        { currentTimestamp: FIXED_TIMESTAMP, toleranceSeconds: 300 }
      );

      expect(futureRes.valid).toBe(false);
      expect(futureRes.error).toContain("Timestamp outside tolerance window");
    });

    it("supports custom tolerance windows", () => {
      const res = signWebhookPayloadV2(PAYLOAD, SECRET, FIXED_TIMESTAMP);

      // Within custom 60s tolerance: 50s skew is valid
      const valid50 = verifyWebhookSignatureV2(
        PAYLOAD,
        SECRET,
        res.signature,
        FIXED_TIMESTAMP,
        { currentTimestamp: FIXED_TIMESTAMP + 50, toleranceSeconds: 60 }
      );
      expect(valid50.valid).toBe(true);

      // Exceeds custom 60s tolerance: 70s skew is invalid
      const invalid70 = verifyWebhookSignatureV2(
        PAYLOAD,
        SECRET,
        res.signature,
        FIXED_TIMESTAMP,
        { currentTimestamp: FIXED_TIMESTAMP + 70, toleranceSeconds: 60 }
      );
      expect(invalid70.valid).toBe(false);
    });

    it("rejects tampered body or invalid timestamp header", () => {
      const res = signWebhookPayloadV2(PAYLOAD, SECRET, FIXED_TIMESTAMP);

      // Tampered body
      const tamperedRes = verifyWebhookSignatureV2(
        '{"event":"tampered"}',
        SECRET,
        res.signature,
        FIXED_TIMESTAMP,
        { currentTimestamp: FIXED_TIMESTAMP }
      );
      expect(tamperedRes.valid).toBe(false);
      expect(tamperedRes.error).toBe("Signature mismatch");

      // Malformed timestamp header
      const badTs = verifyWebhookSignatureV2(
        PAYLOAD,
        SECRET,
        res.signature,
        "not-a-number",
        { currentTimestamp: FIXED_TIMESTAMP }
      );
      expect(badTs.valid).toBe(false);
      expect(badTs.error).toContain("Invalid timestamp header");
    });

    describe("Secret Rotation Support in v2", () => {
      const secretConfig = {
        activeSecret: SECRET,
        previousSecret: PREVIOUS_SECRET,
      };

      it("verifies payload signed with activeSecret (usedPreviousSecret = false)", () => {
        const res = signWebhookPayloadV2(PAYLOAD, SECRET, FIXED_TIMESTAMP);
        const result = verifyWebhookSignatureV2(
          PAYLOAD,
          secretConfig,
          res.signature,
          FIXED_TIMESTAMP,
          { currentTimestamp: FIXED_TIMESTAMP }
        );

        expect(result.valid).toBe(true);
        expect(result.version).toBe("v2");
        expect(result.usedPreviousSecret).toBe(false);
      });

      it("verifies payload signed with previousSecret (usedPreviousSecret = true)", () => {
        const res = signWebhookPayloadV2(PAYLOAD, PREVIOUS_SECRET, FIXED_TIMESTAMP);
        const result = verifyWebhookSignatureV2(
          PAYLOAD,
          secretConfig,
          res.signature,
          FIXED_TIMESTAMP,
          { currentTimestamp: FIXED_TIMESTAMP }
        );

        expect(result.valid).toBe(true);
        expect(result.version).toBe("v2");
        expect(result.usedPreviousSecret).toBe(true);
      });

      it("fails verification when signed with unknown secret", () => {
        const res = signWebhookPayloadV2(PAYLOAD, "unknown_secret_1234567890", FIXED_TIMESTAMP);
        const result = verifyWebhookSignatureV2(
          PAYLOAD,
          secretConfig,
          res.signature,
          FIXED_TIMESTAMP,
          { currentTimestamp: FIXED_TIMESTAMP }
        );

        expect(result.valid).toBe(false);
        expect(result.error).toBe("Signature mismatch");
      });

      it("handles array secret inputs [active, previous]", () => {
        const arrayConfig = [SECRET, PREVIOUS_SECRET];
        const resPrev = signWebhookPayloadV2(PAYLOAD, PREVIOUS_SECRET, FIXED_TIMESTAMP);

        const result = verifyWebhookSignatureV2(
          PAYLOAD,
          arrayConfig,
          resPrev.signature,
          FIXED_TIMESTAMP,
          { currentTimestamp: FIXED_TIMESTAMP }
        );

        expect(result.valid).toBe(true);
        expect(result.usedPreviousSecret).toBe(true);
      });
    });
  });

  describe("createWebhookSignatureHeaders & verifyWebhookDelivery", () => {
    const FIXED_TIMESTAMP = 1700000000;

    it("generates complete headers with both v1 and v2 signatures", () => {
      const headers = createWebhookSignatureHeaders(PAYLOAD, SECRET, {
        timestamp: FIXED_TIMESTAMP,
        event: "invoice.issued",
        eventId: "evt_invoice_1001",
        idempotencyKey: "idem_key_1001",
      });

      expect(headers["Content-Type"]).toBe("application/json");
      expect(headers[HEADER_WEBHOOK_SIGNATURE]).toBe(signWebhookPayloadV1(PAYLOAD, SECRET));
      expect(headers[HEADER_WEBHOOK_SIGNATURE_V2]).toBe(
        signWebhookPayloadV2(PAYLOAD, SECRET, FIXED_TIMESTAMP).signature
      );
      expect(headers[HEADER_WEBHOOK_TIMESTAMP]).toBe(FIXED_TIMESTAMP.toString());
      expect(headers[HEADER_WEBHOOK_EVENT]).toBe("invoice.issued");
      expect(headers[HEADER_WEBHOOK_EVENT_ID]).toBe("evt_invoice_1001");
      expect(headers[HEADER_WEBHOOK_IDEMPOTENCY_KEY]).toBe("idem_key_1001");
    });

    it("verifies delivery via verifyWebhookDelivery using v2 headers", () => {
      const headers = createWebhookSignatureHeaders(PAYLOAD, SECRET, {
        timestamp: FIXED_TIMESTAMP,
      });

      const result = verifyWebhookDelivery(headers, PAYLOAD, SECRET, {
        currentTimestamp: FIXED_TIMESTAMP + 10,
      });

      expect(result.valid).toBe(true);
      expect(result.version).toBe("v2");
    });

    it("falls back to v1 verification when only v1 header is present", () => {
      const v1Sig = signWebhookPayloadV1(PAYLOAD, SECRET);
      const headers = {
        [HEADER_WEBHOOK_SIGNATURE]: v1Sig,
      };

      const result = verifyWebhookDelivery(headers, PAYLOAD, SECRET);
      expect(result.valid).toBe(true);
      expect(result.version).toBe("v1");
    });

    it("handles Fetch API Headers object with case-insensitivity", () => {
      const headers = new Headers();
      const v2Res = signWebhookPayloadV2(PAYLOAD, SECRET, FIXED_TIMESTAMP);
      headers.set("x-webhook-signature-v2", v2Res.signature);
      headers.set("x-webhook-timestamp", FIXED_TIMESTAMP.toString());

      const result = verifyWebhookDelivery(headers, PAYLOAD, SECRET, {
        currentTimestamp: FIXED_TIMESTAMP,
      });
      expect(result.valid).toBe(true);
      expect(result.version).toBe("v2");
    });

    it("rejects requests missing any signature header", () => {
      const result = verifyWebhookDelivery({}, PAYLOAD, SECRET);
      expect(result.valid).toBe(false);
      expect(result.error).toContain("No webhook signature headers found");
    });
  });

  describe("Utilities: generateWebhookSecret & computeWebhookIdempotencyKey", () => {
    it("generates random secrets with whsec_ prefix and high entropy", () => {
      const s1 = generateWebhookSecret();
      const s2 = generateWebhookSecret();

      expect(s1.startsWith("whsec_")).toBe(true);
      expect(s2.startsWith("whsec_")).toBe(true);
      expect(s1).not.toBe(s2);
      expect(s1.length).toBeGreaterThanOrEqual(40);
    });

    it("computes deterministic idempotency key = sha256(eventId + webhookId)", () => {
      const eventId = "evt_001";
      const webhookId = "wh_002";
      const key1 = computeWebhookIdempotencyKey(eventId, webhookId);
      const key2 = computeWebhookIdempotencyKey(eventId, webhookId);

      expect(key1).toBe(key2);
      expect(key1).toMatch(/^[a-f0-9]{64}$/);

      // Different inputs yield different keys
      const keyDiff = computeWebhookIdempotencyKey("evt_002", webhookId);
      expect(keyDiff).not.toBe(key1);
    });
  });
});
