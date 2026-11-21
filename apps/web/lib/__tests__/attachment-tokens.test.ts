import { describe, expect, it, beforeEach } from "vitest";
import {
  generateAttachmentSignedToken,
  verifyAttachmentSignedToken,
} from "../attachment-tokens";

const TEST_SECRET = "test-secret-at-least-32-characters-long";
const practiceId = "00000000-0000-0000-0000-000000000001";
const fileKey = `${practiceId}/documents/medical-report.pdf`;
const userId = "00000000-0000-0000-0000-000000000002";

describe("attachment tokens", () => {
  beforeEach(() => {
    process.env.NEXTAUTH_SECRET = TEST_SECRET;
  });

  it("generates and verifies a valid signed token", () => {
    const token = generateAttachmentSignedToken({
      practiceId,
      fileKey,
      userId,
      role: "veterinarian",
      expiresInSeconds: 300,
    });

    expect(token).toBeDefined();
    expect(typeof token).toBe("string");
    expect(token.includes(".")).toBe(true);

    const result = verifyAttachmentSignedToken(token, {
      practiceId,
      fileKey,
    });

    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.practiceId).toBe(practiceId);
      expect(result.fileKey).toBe(fileKey);
      expect(result.userId).toBe(userId);
      expect(result.role).toBe("veterinarian");
      expect(result.payload.practiceId).toBe(practiceId);
      expect(result.payload.fileKey).toBe(fileKey);
      expect(result.payload.userId).toBe(userId);
      expect(result.payload.role).toBe("veterinarian");
      expect(result.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
      expect(result.error).toBeNull();
      expect(result.reason).toBeNull();
    }
  });

  it("rejects an expired signed token", () => {
    const fixedNow = new Date("2026-01-01T12:00:00Z");
    const token = generateAttachmentSignedToken({
      practiceId,
      fileKey,
      userId,
      role: "veterinarian",
      expiresInSeconds: 60,
      now: fixedNow,
    });

    // Check at a time after expiration
    const later = new Date("2026-01-01T12:02:00Z");
    const result = verifyAttachmentSignedToken(token, {
      practiceId,
      fileKey,
      now: later,
    });

    expect(result.valid).toBe(false);
    expect(result.reason).toBe("expired");
    expect(result.error).toBe("Attachment link expired");
    expect(result.payload).toBeNull();
  });

  it("rejects a tampered signature", () => {
    const token = generateAttachmentSignedToken({
      practiceId,
      fileKey,
      userId,
      role: "veterinarian",
      expiresInSeconds: 300,
    });

    const [payloadPart, sigPart] = token.split(".");
    // Tamper with the signature
    const tamperedSig = sigPart!.slice(0, -4) + "XXXX";
    const tamperedToken = `${payloadPart}.${tamperedSig}`;

    const result = verifyAttachmentSignedToken(tamperedToken, {
      practiceId,
      fileKey,
    });

    expect(result.valid).toBe(false);
    expect(result.reason).toBe("invalid_signature");
    expect(result.error).toBe("Invalid attachment signature");
  });

  it("rejects a tampered payload", () => {
    const token = generateAttachmentSignedToken({
      practiceId,
      fileKey,
      userId,
      role: "cashier",
      expiresInSeconds: 300,
    });

    const [payloadPart, sigPart] = token.split(".");
    const decoded = JSON.parse(
      Buffer.from(payloadPart!, "base64url").toString("utf8"),
    );
    // Attacker tries to elevate role from cashier to admin
    decoded.role = "admin";
    const elevatedPayloadPart = Buffer.from(JSON.stringify(decoded)).toString(
      "base64url",
    );
    const tamperedToken = `${elevatedPayloadPart}.${sigPart}`;

    const result = verifyAttachmentSignedToken(tamperedToken, {
      practiceId,
      fileKey,
    });

    expect(result.valid).toBe(false);
    expect(result.reason).toBe("invalid_signature");
    expect(result.error).toBe("Invalid attachment signature");
  });

  it("rejects token when practiceId does not match", () => {
    const token = generateAttachmentSignedToken({
      practiceId,
      fileKey,
      userId,
      role: "veterinarian",
      expiresInSeconds: 300,
    });

    const wrongPracticeId = "00000000-0000-0000-0000-999999999999";
    const result = verifyAttachmentSignedToken(token, {
      practiceId: wrongPracticeId,
      fileKey,
    });

    expect(result.valid).toBe(false);
    expect(result.reason).toBe("mismatch");
    expect(result.error).toBe("Invalid attachment signature");
  });

  it("rejects token when fileKey does not match", () => {
    const token = generateAttachmentSignedToken({
      practiceId,
      fileKey,
      userId,
      role: "veterinarian",
      expiresInSeconds: 300,
    });

    const wrongFileKey = `${practiceId}/documents/other-file.pdf`;
    const result = verifyAttachmentSignedToken(token, {
      practiceId,
      fileKey: wrongFileKey,
    });

    expect(result.valid).toBe(false);
    expect(result.reason).toBe("mismatch");
    expect(result.error).toBe("Invalid attachment signature");
  });

  it("rejects empty, null or malformed tokens", () => {
    expect(verifyAttachmentSignedToken(null).valid).toBe(false);
    expect(verifyAttachmentSignedToken("").valid).toBe(false);
    expect(verifyAttachmentSignedToken("not-a-token").valid).toBe(false);
    expect(verifyAttachmentSignedToken("a.b.c.d").valid).toBe(false);
  });
});
