import { NextResponse } from "next/server";
import { verifyApiKey } from "@/lib/api-auth";

export interface PosAuthContext {
  practiceId: string;
  userId?: string;
  userRole?: string;
}

export type PosAuthResult =
  | { ok: true; ctx: PosAuthContext }
  | { ok: false; response: NextResponse };

/**
 * Authenticate read access for POS endpoints.
 * Supports:
 * - API Key (Bearer token or X-API-Key) with pos:read (fallback to billing:read / records:read / *)
 */
export async function authPosRead(req: Request): Promise<PosAuthResult> {
  let auth = await verifyApiKey(req, "pos:read");
  if (!auth.ok && auth.response.status === 403) {
    let fallback = await verifyApiKey(req, "billing:read");
    if (fallback.ok) {
      auth = fallback;
    } else {
      fallback = await verifyApiKey(req, "records:read");
      if (fallback.ok) auth = fallback;
    }
  }
  if (auth.ok) {
    return {
      ok: true,
      ctx: { practiceId: auth.ctx.practiceId },
    };
  }
  return auth;
}

/**
 * Authenticate write access for POS endpoints.
 * Supports:
 * - API Key with pos:write (fallback to billing:write / *)
 *
 * records:write is deliberately not accepted: a key issued to sync clinical
 * records must not be able to take payments, refund money or close shifts.
 */
export async function authPosWrite(req: Request): Promise<PosAuthResult> {
  let auth = await verifyApiKey(req, "pos:write");
  if (!auth.ok && auth.response.status === 403) {
    const fallback = await verifyApiKey(req, "billing:write");
    if (fallback.ok) auth = fallback;
  }
  if (auth.ok) {
    return {
      ok: true,
      ctx: { practiceId: auth.ctx.practiceId },
    };
  }
  return auth;
}
