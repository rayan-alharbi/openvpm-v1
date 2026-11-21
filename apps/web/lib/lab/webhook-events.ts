import { dispatchWebhookEvent } from "@/lib/webhook-dispatcher";

/**
 * Supported webhook events for Saudi Lab Orders & Results module.
 */
export const LAB_ORDER_STATUS_EVENTS = [
  "lab_order.created",
  "lab_order.status_changed",
  "lab_order.sample_collected",
  "lab_order.received",
  "lab_order.preliminary",
  "lab_order.reviewed",
  "lab_order.released",
  "lab_order.corrected",
  "lab_order.overdue",
  "lab_order.cancelled",
] as const;

export type LabOrderStatusEvent = (typeof LAB_ORDER_STATUS_EVENTS)[number];

/**
 * Strict Webhook Payload for Lab Orders.
 * 
 * CRITICAL PRIVACY REQUIREMENT:
 * Webhook payload sends ONLY durable identifiers and status:
 * { event, orderId, accessionNumber, status, timestamp }
 * 
 * ABSOLUTELY NO clinical result values, NO reference ranges, NO interpretations,
 * and NO patient or client PII (names, phone numbers, microchips, etc.).
 */
export interface LabOrderWebhookPayload {
  event: string;
  orderId: string;
  accessionNumber: string;
  status: string;
  timestamp: string;
}

/**
 * Sanitizes and guarantees that only the allowed fields are included in the webhook payload.
 * Any clinical data or PII erroneously passed in is strictly stripped out.
 */
export function sanitizeLabOrderWebhookPayload(input: {
  event: string;
  orderId: string;
  accessionNumber: string;
  status: string;
  timestamp?: string | Date;
  [key: string]: unknown;
}): LabOrderWebhookPayload {
  const ts =
    input.timestamp instanceof Date
      ? input.timestamp.toISOString()
      : typeof input.timestamp === "string"
        ? input.timestamp
        : new Date().toISOString();

  // Return strictly the 5 allowable identifiers & status attributes
  return {
    event: String(input.event),
    orderId: String(input.orderId),
    accessionNumber: String(input.accessionNumber),
    status: String(input.status),
    timestamp: ts,
  };
}

/**
 * Validate that a payload conforms strictly to the LabOrderWebhookPayload contract
 * and contains NO sensitive or unpermitted keys.
 */
export function validateLabOrderWebhookPayload(
  payload: Record<string, unknown>,
): { valid: boolean; disallowedKeys: string[] } {
  const allowedKeys = new Set([
    "event",
    "orderId",
    "accessionNumber",
    "status",
    "timestamp",
  ]);

  const disallowedKeys = Object.keys(payload).filter(
    (key) => !allowedKeys.has(key),
  );

  return {
    valid: disallowedKeys.length === 0,
    disallowedKeys,
  };
}

export interface EmitLabOrderStatusWebhookInput {
  practiceId: string;
  orderId: string;
  accessionNumber: string;
  status: string;
  event?: string;
  timestamp?: string | Date;
}

/**
 * Emits the default webhook on lab order status changes.
 * Enforces strict PII and clinical data exclusion.
 */
export async function emitLabOrderStatusWebhook(
  input: EmitLabOrderStatusWebhookInput,
): Promise<LabOrderWebhookPayload> {
  const eventName = input.event ?? `lab_order.${input.status}`;
  const payload = sanitizeLabOrderWebhookPayload({
    event: eventName,
    orderId: input.orderId,
    accessionNumber: input.accessionNumber,
    status: input.status,
    timestamp: input.timestamp,
  });

  try {
    await dispatchWebhookEvent(input.practiceId, eventName, payload);
  } catch (err) {
    console.error(
      `[LabWebhook] Failed to dispatch lab webhook event ${eventName} for order ${input.orderId}:`,
      err,
    );
  }

  return payload;
}
