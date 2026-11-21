import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { verifyApiKey } from "@/lib/api-auth";
import { apiError } from "@/lib/compat/shared/errors";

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
 * - Session cookie (front_desk, veterinarian, technician, admin, viewer)
 */
export async function authPosRead(req: Request): Promise<PosAuthResult> {
  const authHeader =
    req.headers.get("authorization") || req.headers.get("x-api-key");

  if (authHeader) {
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

  const session = (await getServerSession(authOptions)) as any;
  if (session?.user?.practiceId) {
    return {
      ok: true,
      ctx: {
        practiceId: session.user.practiceId,
        userId: session.user.id,
        userRole: session.user.role,
      },
    };
  }

  return await verifyApiKey(req, "pos:read");
}

/**
 * Authenticate write access for POS endpoints.
 * Supports:
 * - API Key with pos:write (fallback to billing:write / records:write / *)
 * - Session cookie (disallows viewer role)
 */
export async function authPosWrite(req: Request): Promise<PosAuthResult> {
  const authHeader =
    req.headers.get("authorization") || req.headers.get("x-api-key");

  if (authHeader) {
    let auth = await verifyApiKey(req, "pos:write");
    if (!auth.ok && auth.response.status === 403) {
      let fallback = await verifyApiKey(req, "billing:write");
      if (fallback.ok) {
        auth = fallback;
      } else {
        fallback = await verifyApiKey(req, "records:write");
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

  const session = (await getServerSession(authOptions)) as any;
  if (session?.user?.practiceId) {
    if (session.user.role === "viewer") {
      return {
        ok: false,
        response: apiError(
          "Viewer accounts do not have write access to POS.",
          403,
        ),
      };
    }
    return {
      ok: true,
      ctx: {
        practiceId: session.user.practiceId,
        userId: session.user.id,
        userRole: session.user.role,
      },
    };
  }

  return await verifyApiKey(req, "pos:write");
}
