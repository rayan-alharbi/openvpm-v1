"use client";

import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { Camera, Loader2, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";

const CAPTURE_POLL_INTERVAL_MS = 5_000;

/**
 * "Capture photos" button + QR modal. Staff open it during a consult; anyone
 * scans the QR with a phone and lands on the no-login /capture/[token] page.
 * Photos attach to this patient and appear here as thumbnails while the
 * modal is open. Mount only for roles that can manage the patient.
 */
export function CapturePhotos({
  patientId,
  appointmentId,
}: {
  patientId: string;
  appointmentId?: string;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [open, setOpen] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrFailed, setQrFailed] = useState(false);
  const baselineCountRef = useRef<number | null>(null);
  const openedAtRef = useRef(0);

  const createSession = trpc.records.createCaptureSession.useMutation({
    onError: (err) => toast.error(err.message),
  });

  const captureFiles = trpc.records.listCaptureFiles.useQuery(
    { patientId },
    {
      enabled: open,
      refetchInterval: open ? CAPTURE_POLL_INTERVAL_MS : false,
    }
  );

  const session = createSession.data;

  useEffect(() => {
    let cancelled = false;
    setQrFailed(false);
    if (!session?.url) {
      setQrDataUrl(null);
      return;
    }
    QRCode.toDataURL(session.url, { width: 240, margin: 1 })
      .then((dataUrl) => {
        if (!cancelled) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (!cancelled) {
          setQrDataUrl(null);
          setQrFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [session?.url]);

  // Photo count baseline: the first list fetched after opening. Anything above
  // it arrived through this capture session. Cached data from an earlier open
  // is ignored so photos added in between are not counted as new.
  useEffect(() => {
    if (!open) {
      baselineCountRef.current = null;
      return;
    }
    if (
      baselineCountRef.current === null &&
      captureFiles.data &&
      captureFiles.dataUpdatedAt >= openedAtRef.current
    ) {
      baselineCountRef.current = captureFiles.data.length;
    }
  }, [open, captureFiles.data, captureFiles.dataUpdatedAt]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // handleClose only resets local state; re-binding on open is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function handleOpen() {
    openedAtRef.current = Date.now();
    setOpen(true);
    createSession.mutate({ patientId, appointmentId });
  }

  function handleClose() {
    setOpen(false);
    createSession.reset();
    setQrDataUrl(null);
  }

  const files = captureFiles.data ?? [];
  const addedCount =
    baselineCountRef.current === null
      ? 0
      : Math.max(0, files.length - baselineCountRef.current);
  const recentFiles = files.slice(0, addedCount > 0 ? addedCount : 0);

  return (
    <>
      <Button variant="outline" size="sm" onClick={handleOpen}>
        <Camera className="me-2 h-4 w-4" />
        {isAr ? "التقاط صور" : "Capture photos"}
      </Button>

      {open && (
        <div
          className="fixed inset-0 z-[90] overflow-y-auto bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={isAr ? "التقاط صور" : "Capture photos"}
        >
          <div className="flex min-h-full items-center justify-center">
            <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-xl">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h3 className="font-heading text-base font-semibold">
                    {isAr ? "التقاط صور" : "Capture photos"}
                  </h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {isAr
                      ? "امسح الرمز بأي جوال. الرمز صالح لمدة 30 دقيقة."
                      : "Scan with any phone. The code works for 30 minutes."}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleClose}
                  aria-label={isAr ? "إغلاق" : "Close"}
                  className="rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-4 flex flex-col items-center gap-3">
                {createSession.isPending ? (
                  <div className="flex h-60 w-60 items-center justify-center rounded-lg border border-border bg-muted/30">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : createSession.isError ? (
                  <div className="flex h-60 w-full flex-col items-center justify-center gap-3 rounded-lg border border-border bg-muted/30 p-4 text-center">
                    <p className="text-sm text-muted-foreground">
                      {isAr
                        ? "تعذّر إنشاء الرمز. حاول مرة أخرى."
                        : "Could not make a code. Please try again."}
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        createSession.mutate({ patientId, appointmentId })
                      }
                    >
                      <RefreshCw className="me-2 h-4 w-4" />
                      {isAr ? "إعادة المحاولة" : "Try again"}
                    </Button>
                  </div>
                ) : (
                  <>
                    {qrDataUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={qrDataUrl}
                        alt={isAr ? "رمز QR لرابط التقاط الصور" : "QR code for the photo capture link"}
                        className="h-60 w-60 rounded-lg border border-border bg-white p-2"
                      />
                    ) : qrFailed ? (
                      <div
                        role="alert"
                        className="flex h-60 w-60 items-center justify-center rounded-lg border border-border bg-muted/30 p-4 text-center text-sm text-muted-foreground"
                      >
                        {isAr
                          ? "تعذّر إنشاء رمز QR. شارك الرابط أدناه بدلاً منه."
                          : "The QR code could not be drawn. Share the link below instead."}
                      </div>
                    ) : (
                      <div className="flex h-60 w-60 items-center justify-center rounded-lg border border-border bg-muted/30">
                        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                      </div>
                    )}
                    {session?.url && (
                      <p className="w-full break-all text-center text-xs text-muted-foreground">
                        {session.url}
                      </p>
                    )}
                  </>
                )}
              </div>

              <div className="mt-5 border-t border-border pt-4">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium">
                    {addedCount === 0
                      ? isAr ? "لا توجد صور بعد" : "No photos yet"
                      : addedCount === 1
                        ? isAr ? "أُضيفت صورة واحدة" : "1 photo added"
                        : isAr
                          ? `أُضيفت ${addedCount} صور`
                          : `${addedCount} photos added`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {isAr ? "تظهر الصور الجديدة هنا." : "New photos show up here."}
                  </p>
                </div>
                {captureFiles.isError ? (
                  <div
                    role="alert"
                    className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-destructive"
                  >
                    <span>
                      {isAr
                        ? "تعذّر التحقق من الصور الجديدة. ستُعاد المحاولة تلقائيًا."
                        : "Could not check for new photos. Retrying automatically."}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={captureFiles.isFetching}
                      onClick={() => void captureFiles.refetch()}
                    >
                      {isAr ? "إعادة المحاولة" : "Retry now"}
                    </Button>
                  </div>
                ) : null}
                {recentFiles.length > 0 && (
                  <div className="mt-3 grid grid-cols-4 gap-2">
                    {recentFiles.map((file) => (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        key={file.id}
                        src={file.fileUrl}
                        alt={file.fileName}
                        className="aspect-square w-full rounded-md border border-border object-cover"
                      />
                    ))}
                  </div>
                )}
              </div>

              <div className="mt-5 flex justify-end">
                <Button variant="outline" size="sm" onClick={handleClose}>
                  {isAr ? "تم" : "Done"}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
