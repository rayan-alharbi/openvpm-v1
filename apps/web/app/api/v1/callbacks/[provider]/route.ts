import { NextRequest, NextResponse } from "next/server";
import { readRequestTextWithLimit } from "@/lib/request-json";
import {
  verifyOriginCallback,
  CallbackVerificationResult,
} from "@/lib/restricted-callbacks";
import { isDesignatedCallbackPath } from "@/lib/cloudflare-service-auth";

const CALLBACK_BODY_MAX_BYTES = 256 * 1024; // 256 KB
const ALLOWED_CALLBACK_PROVIDERS = new Set([
  "zatca",
  "stripe",
  "telnyx",
  "twilio",
  "resend",
  "generic",
]);

function getProviderSecret(provider: string): string | null {
  switch (provider) {
    case "zatca":
      return (
        process.env.ZATCA_CALLBACK_SECRET ||
        process.env.ZATCA_WEBHOOK_SECRET ||
        process.env.WEBHOOK_SECRET ||
        null
      );
    case "stripe":
      return (
        process.env.STRIPE_WEBHOOK_SECRET ||
        process.env.STRIPE_SECRET_KEY ||
        null
      );
    case "telnyx":
      return (
        process.env.TELNYX_WEBHOOK_SECRET ||
        process.env.TELNYX_PUBLIC_KEY ||
        null
      );
    case "twilio":
      return (
        process.env.TWILIO_AUTH_TOKEN ||
        process.env.TWILIO_WEBHOOK_SECRET ||
        null
      );
    default:
      return (
        process.env.WEBHOOK_SECRET ||
        process.env.CALLBACK_SECRET ||
        null
      );
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ provider: string }> | { provider: string } },
) {
  const { provider } = await Promise.resolve(context.params);
  const normalizedProvider = provider?.trim().toLowerCase();

  // Strict path check
  const pathname = req.nextUrl.pathname;
  if (!isDesignatedCallbackPath(pathname)) {
    return NextResponse.json(
      { error: "Callback not permitted on non-designated path" },
      { status: 403 },
    );
  }

  if (!normalizedProvider || !ALLOWED_CALLBACK_PROVIDERS.has(normalizedProvider)) {
    return NextResponse.json(
      { error: `Unsupported callback provider: ${provider}` },
      { status: 400 },
    );
  }

  const bodyResult = await readRequestTextWithLimit(
    req,
    CALLBACK_BODY_MAX_BYTES,
  );
  if (!bodyResult.ok) {
    return NextResponse.json(
      { error: "Callback payload exceeds limit" },
      { status: 413 },
    );
  }

  const secret = getProviderSecret(normalizedProvider);
  if (!secret) {
    return NextResponse.json(
      { error: `Provider ${normalizedProvider} secret not configured` },
      { status: 500 },
    );
  }

  const verification: CallbackVerificationResult = verifyOriginCallback(
    {
      url: req.url,
      headers: req.headers,
      bodyText: bodyResult.text,
    },
    normalizedProvider,
    secret,
  );

  if (!verification.valid) {
    return NextResponse.json(
      { error: verification.error || "Callback verification failed" },
      { status: verification.status || 401 },
    );
  }

  return NextResponse.json({
    received: true,
    provider: normalizedProvider,
    timestamp: verification.timestamp,
  });
}
