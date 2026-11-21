import { sanitizeWebhookPayload } from "./webhook-sanitizer";

export { sanitizeWebhookPayload } from "./webhook-sanitizer";

export const DEFAULT_WEBHOOK_EVENT_VERSION = "1.0" as const;

export interface WebhookEventDefinition {
  event: WebhookEvent;
  description: string;
  version: string;
}

export const WEBHOOK_EVENT_DEFINITIONS = [
  // Core / legacy events (18 events)
  {
    event: "appointment.created",
    description: "New appointment created",
    version: "1.0",
  },
  {
    event: "appointment.checked_in",
    description: "Appointment checked in",
    version: "1.0",
  },
  {
    event: "appointment.rescheduled",
    description: "Appointment rescheduled",
    version: "1.0",
  },
  {
    event: "appointment.cancelled",
    description: "Appointment cancelled",
    version: "1.0",
  },
  {
    event: "client.created",
    description: "New client record created",
    version: "1.0",
  },
  {
    event: "patient.created",
    description: "New patient record created",
    version: "1.0",
  },
  {
    event: "soap_note.created",
    description: "SOAP note created",
    version: "1.0",
  },
  {
    event: "vaccination.recorded",
    description: "Vaccination recorded",
    version: "1.0",
  },
  {
    event: "problem.created",
    description: "Problem list item created",
    version: "1.0",
  },
  {
    event: "prescription.created",
    description: "Prescription created",
    version: "1.0",
  },
  {
    event: "prescription.refill_dispensed",
    description: "Prescription refill dispensed",
    version: "1.0",
  },
  {
    event: "prescription.refill_authorized",
    description: "External prescription refill authorized",
    version: "1.0",
  },
  {
    event: "prescription.completed",
    description: "Prescription completed",
    version: "1.0",
  },
  {
    event: "prescription.cancelled",
    description: "Prescription cancelled",
    version: "1.0",
  },
  {
    event: "prescription.expired",
    description: "Prescription expired",
    version: "1.0",
  },
  {
    event: "lab_result.created",
    description: "Lab result created",
    version: "1.0",
  },
  {
    event: "procedure.created",
    description: "Procedure created",
    version: "1.0",
  },
  {
    event: "invoice.paid",
    description: "Invoice marked paid",
    version: "1.0",
  },
  // New domain events
  {
    event: "visit.completed",
    description: "Clinical or field visit completed",
    version: "1.0",
  },
  {
    event: "inventory.level_changed",
    description: "Inventory stock level changed",
    version: "1.0",
  },
  {
    event: "invoice.issued",
    description: "Invoice issued to client",
    version: "1.0",
  },
  {
    event: "payment.settled",
    description: "Payment settled against invoice",
    version: "1.0",
  },
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENT_DEFINITIONS)[number]["event"];

export const WEBHOOK_EVENTS = WEBHOOK_EVENT_DEFINITIONS.map(
  (definition) => definition.event
) as [WebhookEvent, ...WebhookEvent[]];

/**
 * The 18 original backward-compatible webhook events.
 */
export const LEGACY_WEBHOOK_EVENTS = [
  "appointment.created",
  "appointment.checked_in",
  "appointment.rescheduled",
  "appointment.cancelled",
  "client.created",
  "patient.created",
  "soap_note.created",
  "vaccination.recorded",
  "problem.created",
  "prescription.created",
  "prescription.refill_dispensed",
  "prescription.refill_authorized",
  "prescription.completed",
  "prescription.cancelled",
  "prescription.expired",
  "lab_result.created",
  "procedure.created",
  "invoice.paid",
] as const;

export type LegacyWebhookEvent = (typeof LEGACY_WEBHOOK_EVENTS)[number];

/**
 * Domain events with explicit schema versions.
 */
export const DOMAIN_WEBHOOK_EVENTS = [
  "appointment.rescheduled",
  "visit.completed",
  "inventory.level_changed",
  "invoice.issued",
  "payment.settled",
] as const;

export type DomainWebhookEvent = (typeof DOMAIN_WEBHOOK_EVENTS)[number];

/**
 * Newly introduced domain events beyond the original 18.
 */
export const NEW_WEBHOOK_EVENTS = [
  "visit.completed",
  "inventory.level_changed",
  "invoice.issued",
  "payment.settled",
] as const;

export type NewWebhookEvent = (typeof NEW_WEBHOOK_EVENTS)[number];

/**
 * Map of event name to active version.
 */
export const WEBHOOK_EVENT_VERSIONS: Record<WebhookEvent, string> =
  Object.fromEntries(
    WEBHOOK_EVENT_DEFINITIONS.map((def) => [def.event, def.version])
  ) as Record<WebhookEvent, string>;

/**
 * Get the version string for a webhook event.
 */
export function getWebhookEventVersion(event: string): string {
  const match = WEBHOOK_EVENT_DEFINITIONS.find((def) => def.event === event);
  return match?.version ?? DEFAULT_WEBHOOK_EVENT_VERSION;
}

/**
 * Check if a string is a registered webhook event.
 */
export function isValidWebhookEvent(event: string): event is WebhookEvent {
  return (WEBHOOK_EVENTS as readonly string[]).includes(event);
}

// ---------------------------------------------------------------------------
// Domain Event Payload Contracts
// ---------------------------------------------------------------------------

export interface AppointmentRescheduledPayload {
  id: string;
  appointmentId: string;
  previousStartTime?: string | Date;
  previousEndTime?: string | Date;
  startTime: string | Date;
  endTime: string | Date;
  patientId: string;
  clientId?: string;
  doctorId?: string;
  roomId?: string;
  locationId?: string;
  version?: string;
  [key: string]: unknown;
}

export interface VisitCompletedPayload {
  visitId: string;
  appointmentId?: string;
  patientId: string;
  clientId: string;
  completedAt: string | Date;
  completedBy?: string;
  type?: "clinic" | "field" | string;
  version?: string;
  [key: string]: unknown;
}

export interface InventoryLevelChangedPayload {
  itemId: string;
  batchId?: string;
  locationId?: string;
  changeType: "dispense" | "receive" | "adjustment" | "transfer" | "waste" | string;
  quantityChange: number;
  newLevel: number;
  previousLevel?: number;
  unit?: string;
  reason?: string;
  occurredAt: string | Date;
  version?: string;
  [key: string]: unknown;
}

export interface InvoiceIssuedPayload {
  invoiceId: string;
  invoiceNumber?: string;
  clientId: string;
  patientId?: string;
  appointmentId?: string;
  total: string | number;
  currency?: string;
  issuedAt: string | Date;
  dueDate?: string | Date | null;
  status: string;
  version?: string;
  [key: string]: unknown;
}

export interface PaymentSettledPayload {
  paymentId: string;
  invoiceId: string;
  clientId: string;
  amount: string | number;
  currency?: string;
  paymentMethod: string;
  settledAt: string | Date;
  version?: string;
  [key: string]: unknown;
}
