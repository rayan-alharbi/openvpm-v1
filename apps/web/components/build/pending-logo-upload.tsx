"use client";

import { useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { trpc } from "@/lib/trpc";
import { dataUrlToFile } from "@/lib/build/logo";

/** Set by "Build your clinic" just before Stripe Checkout. */
const PENDING_LOGO_KEY = "openvpm_build_logo_pending";

/** RFC 4122 v4 UUID; randomUUID is missing outside secure contexts. */
function randomUuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Finishes "Build your clinic" inside the workspace: the logo a clinic
 * uploaded before signup lives in this browser until the first visit with an
 * active trial, then goes through the regular logo upload. It never replaces
 * a logo the clinic already has, and tries again on a later visit if the
 * upload is refused (for example, before Stripe confirms the trial).
 */
export function PendingLogoUpload() {
  const { data: session, status } = useSession();
  const isAdmin = status === "authenticated" && session?.user?.role === "admin";
  const [pending, setPending] = useState<string | null>(null);
  const attempted = useRef(false);
  const utils = trpc.useUtils();

  useEffect(() => {
    try {
      setPending(window.localStorage.getItem(PENDING_LOGO_KEY));
    } catch {
      setPending(null);
    }
  }, []);

  const branding = trpc.settings.getBranding.useQuery(undefined, {
    enabled: isAdmin && Boolean(pending),
    retry: false,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (!isAdmin || !pending || attempted.current || !branding.data) return;
    attempted.current = true;
    const clear = () => {
      try {
        window.localStorage.removeItem(PENDING_LOGO_KEY);
      } catch {
        // Nothing else to do.
      }
    };
    if (branding.data.logoUrl) {
      clear();
      return;
    }
    // This runs in the dashboard layout for every admin page: a corrupted
    // stored value (atob throws on bad base64) or a browser without
    // crypto.randomUUID (plain-http self-host) must not crash the workspace.
    let file: File | null;
    let idempotencyKey: string;
    try {
      const mime = /^data:(image\/[a-z+.-]+);/i.exec(pending)?.[1] ?? "";
      const ext =
        mime === "image/jpeg"
          ? "jpg"
          : mime === "image/svg+xml"
            ? "svg"
            : (mime.split("/")[1] ?? "png");
      file = dataUrlToFile(pending, `logo.${ext}`);
      idempotencyKey = randomUuid();
    } catch {
      file = null;
      idempotencyKey = "";
    }
    if (!file) {
      clear();
      return;
    }
    const body = new FormData();
    body.append("file", file);
    body.append("category", "branding");
    void fetch("/api/upload", {
      method: "POST",
      body,
      headers: { "Idempotency-Key": idempotencyKey },
    })
      .then(async (response) => {
        if (!response.ok) return;
        clear();
        await utils.settings.getBranding.invalidate();
      })
      .catch(() => undefined);
  }, [isAdmin, pending, branding.data, utils]);

  return null;
}
