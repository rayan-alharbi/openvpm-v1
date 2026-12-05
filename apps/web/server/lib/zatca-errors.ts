import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  ZatcaAuthError,
  ZatcaDeadlineExceededError,
  ZatcaError,
  ZatcaNetworkError,
  ZatcaProductionGuardError,
  ZatcaRejectionError,
  ZatcaServerError,
  ZatcaTimeoutError,
} from "@/lib/billing/zatca-client";
import { ZatcaEncryptionError } from "@/lib/billing/zatca-secrets";

type TrpcCode = "BAD_REQUEST" | "UNAUTHORIZED" | "PRECONDITION_FAILED" | "UNPROCESSABLE_CONTENT" | "SERVICE_UNAVAILABLE" | "INTERNAL_SERVER_ERROR";

export interface PublicZatcaError {
  status: number;
  code: TrpcCode;
  message: string;
  reference?: string;
}

/**
 * Fixed, client-safe messages for known ZATCA failures. Raw error text can
 * carry device identifiers, internal hosts or invoice details, so it is never
 * returned to the client.
 */
function knownZatcaError(err: unknown): PublicZatcaError | null {
  if (err instanceof ZatcaProductionGuardError) {
    return {
      status: 412,
      code: "PRECONDITION_FAILED",
      message:
        "ZATCA production submission is not configured on this server. / إرسال الفواتير إلى بيئة الإنتاج في هيئة الزكاة غير مهيأ على هذا الخادم.",
    };
  }
  if (
    err instanceof ZatcaNetworkError ||
    err instanceof ZatcaTimeoutError ||
    err instanceof ZatcaServerError
  ) {
    return {
      status: 503,
      code: "SERVICE_UNAVAILABLE",
      message:
        "ZATCA could not be reached. The invoice stays queued; try again shortly. / تعذّر الوصول إلى هيئة الزكاة. تبقى الفاتورة في قائمة الانتظار؛ حاول مرة أخرى بعد قليل.",
    };
  }
  if (err instanceof ZatcaDeadlineExceededError) {
    return {
      status: 422,
      code: "UNPROCESSABLE_CONTENT",
      message:
        "The ZATCA reporting deadline for this invoice has passed. / انتهت مهلة إبلاغ هيئة الزكاة عن هذه الفاتورة.",
    };
  }
  if (err instanceof ZatcaEncryptionError) {
    return {
      status: 412,
      code: "PRECONDITION_FAILED",
      message:
        "This device's stored ZATCA credentials could not be read. Check the server's ZATCA encryption key or re-onboard the device. / تعذّرت قراءة بيانات اعتماد الجهاز المحفوظة. تحقق من مفتاح التشفير على الخادم أو أعد تسجيل الجهاز.",
    };
  }
  if (err instanceof ZatcaAuthError) {
    return {
      status: 401,
      code: "UNAUTHORIZED",
      message:
        "ZATCA did not accept this device's credentials. Re-onboard the device. / لم تقبل هيئة الزكاة بيانات اعتماد هذا الجهاز. أعد تسجيل الجهاز.",
    };
  }
  if (err instanceof ZatcaRejectionError) {
    return {
      status: 422,
      code: "UNPROCESSABLE_CONTENT",
      message:
        "ZATCA rejected the invoice. Check the invoice's ZATCA status for the validation details. / رفضت هيئة الزكاة الفاتورة. راجع حالة الفاتورة لدى الهيئة لمعرفة تفاصيل التحقق.",
    };
  }
  return null;
}

/**
 * Maps any error from a ZATCA operation to a client-safe response. Unknown
 * errors are logged server-side under a reference id (error type and message
 * only, never the invoice) and the client gets that reference.
 */
export function publicZatcaError(err: unknown, operation = "zatca"): PublicZatcaError {
  const known = knownZatcaError(err);
  if (known) return known;
  const reference = randomUUID();
  const name = err instanceof Error ? err.name : typeof err;
  const message = err instanceof Error ? err.message.slice(0, 300) : "";
  const category = err instanceof ZatcaError ? err.category : undefined;
  console.error(`[zatca:${reference}] ${operation} failed`, { name, category, message });
  return {
    status: 500,
    code: "INTERNAL_SERVER_ERROR",
    reference,
    message: `ZATCA request failed. Reference: ${reference} / تعذّر تنفيذ طلب هيئة الزكاة. المرجع: ${reference}`,
  };
}

/** The tRPC form of {@link publicZatcaError}; TRPCErrors pass through unchanged. */
export function zatcaTrpcError(err: unknown, operation?: string): TRPCError {
  if (err instanceof TRPCError) return err;
  const safe = publicZatcaError(err, operation);
  return new TRPCError({ code: safe.code, message: safe.message, cause: err });
}
