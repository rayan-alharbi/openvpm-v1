import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  WEBHOOK_EVENTS,
  WEBHOOK_EVENT_DEFINITIONS,
  LEGACY_WEBHOOK_EVENTS,
  DOMAIN_WEBHOOK_EVENTS,
  NEW_WEBHOOK_EVENTS,
  getWebhookEventVersion,
  isValidWebhookEvent,
  sanitizeWebhookPayload,
} from "../webhook-events";

describe("webhook event catalog", () => {
  it("maintains backward compatibility for all existing 18 events and verifies emission", () => {
    const emissionSource = [
      "server/routers/appointments.ts",
      "server/routers/clients.ts",
      "server/routers/patients.ts",
      "server/routers/records.ts",
      "server/routers/billing.ts",
      "server/routers/whiteboard.ts",
      "app/api/v1/appointments/route.ts",
      "app/api/webhooks/stripe/route.ts",
      "server/routers/portal.ts",
      "lib/agent/tools.ts",
      "app/api/cron/prescription-expiry/route.ts",
    ]
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");

    const expectedLegacyEvents = [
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
    ];

    expect(LEGACY_WEBHOOK_EVENTS).toEqual(expectedLegacyEvents);
    expect(expectedLegacyEvents.length).toBe(18);

    // Ensure every single legacy event is in WEBHOOK_EVENTS
    for (const event of expectedLegacyEvents) {
      expect(WEBHOOK_EVENTS).toContain(event);
      expect(emissionSource).toContain(`"${event}"`);
    }
  });

  it("includes required new domain events with versions", () => {
    const expectedDomainEvents = [
      "appointment.rescheduled",
      "visit.completed",
      "inventory.level_changed",
      "invoice.issued",
      "payment.settled",
    ];

    expect(DOMAIN_WEBHOOK_EVENTS).toEqual(expectedDomainEvents);

    const expectedAllEvents = [
      ...LEGACY_WEBHOOK_EVENTS,
      ...NEW_WEBHOOK_EVENTS,
    ];

    expect(WEBHOOK_EVENTS).toEqual(expectedAllEvents);

    // Verify all definitions have non-empty event, description, and version
    for (const def of WEBHOOK_EVENT_DEFINITIONS) {
      expect(def.event).toBeDefined();
      expect(def.description).toBeDefined();
      expect(def.version).toBe("1.0");
      expect(getWebhookEventVersion(def.event)).toBe("1.0");
      expect(isValidWebhookEvent(def.event)).toBe(true);
    }

    expect(isValidWebhookEvent("unknown.fake_event" as any)).toBe(false);
  });

  it("documents the actual webhook delivery headers and payload", () => {
    const apiDocs = readFileSync("app/api-docs/page.tsx", "utf8");
    const aiDocs = readFileSync("app/api-docs/ai/page.tsx", "utf8");
    const readmeWebhooks =
      readFileSync("../../README.md", "utf8")
        .split("### Webhooks")[1]
        ?.split("### API Keys")[0] ?? "";

    expect(apiDocs).toContain("X-Webhook-Signature");
    expect(apiDocs).toContain("X-Webhook-Event");
    expect(apiDocs).not.toContain("X-OpenVPM-Signature");
    expect(apiDocs).not.toContain('"practice_id"');
    expect(aiDocs).not.toContain('"practiceId"');
    expect(apiDocs).toContain("WEBHOOK_EVENT_DEFINITIONS");
    expect(aiDocs).toContain("WEBHOOK_EVENT_DEFINITIONS");
    for (const [, event] of readmeWebhooks.matchAll(
      /"([a-z_]+(?:\.[a-z_]+)+)"/g,
    )) {
      expect(WEBHOOK_EVENTS).toContain(event);
    }
  });
});

describe("sanitizeWebhookPayload", () => {
  it("strips lab test result bodies, clinical notes, and findings on lab_result.created", () => {
    const input = {
      id: "lab-result-101",
      patientId: "patient-456",
      testName: "Complete Blood Count",
      status: "completed",
      orderedBy: "doc-789",
      source: "dashboard",
      resultValue: "18.5 10^3/uL",
      findings: "Marked leukocytosis indicative of severe systemic infection",
      clinicalNotes: "Patient has high fever and lethargy; prescribe antibiotic immediately",
      notes: "Internal lab tech notes: specimen was slightly hemolyzed",
      interpretation: "Abnormal high",
      referenceRange: "4.5 - 11.0",
      abnormalFlag: "H",
      results: [
        { parameter: "WBC", value: "18.5", unit: "10^3/uL" },
        { parameter: "RBC", value: "4.8", unit: "10^6/uL" },
      ],
      body: { details: "raw analyzer output" },
      timestamp: "2026-11-21T10:00:00.000Z",
    };

    const sanitized = sanitizeWebhookPayload("lab_result.created", input);

    // Non-sensitive durable identifiers and metadata are preserved
    expect(sanitized.id).toBe("lab-result-101");
    expect(sanitized.patientId).toBe("patient-456");
    expect(sanitized.testName).toBe("Complete Blood Count");
    expect(sanitized.status).toBe("completed");
    expect(sanitized.orderedBy).toBe("doc-789");
    expect(sanitized.source).toBe("dashboard");
    expect(sanitized.timestamp).toBe("2026-11-21T10:00:00.000Z");

    // All sensitive clinical finding / result body fields are strictly stripped
    expect(sanitized).not.toHaveProperty("resultValue");
    expect(sanitized).not.toHaveProperty("findings");
    expect(sanitized).not.toHaveProperty("clinicalNotes");
    expect(sanitized).not.toHaveProperty("notes");
    expect(sanitized).not.toHaveProperty("interpretation");
    expect(sanitized).not.toHaveProperty("referenceRange");
    expect(sanitized).not.toHaveProperty("abnormalFlag");
    expect(sanitized).not.toHaveProperty("results");
    expect(sanitized).not.toHaveProperty("body");
  });

  it("removes national ID and Iqama numbers from generic payloads across root and nested objects", () => {
    const clientPayload = {
      id: "client-001",
      firstName: "Fatima",
      lastName: "Al-Zahrani",
      phone: "+966501234567",
      email: "fatima@example.sa",
      nationalId: "1098765432",
      iqamaNumber: "2098765432",
      idNumber: "1098765432",
      national_id: "1098765432",
      iqama_number: "2098765432",
      iqama: "2098765432",
      id_number: "1098765432",
      metadata: {
        registeredAt: "2026-01-01",
        ownerIdNumber: "1098765432",
        guardian: {
          name: "Sultan Al-Zahrani",
          nationalId: "1011121314",
          iqamaNumber: "2011121314",
        },
      },
    };

    const sanitized = sanitizeWebhookPayload("client.created", clientPayload);

    // Identity and contact fields preserved
    expect(sanitized.id).toBe("client-001");
    expect(sanitized.firstName).toBe("Fatima");
    expect(sanitized.lastName).toBe("Al-Zahrani");
    expect(sanitized.phone).toBe("+966501234567");
    expect(sanitized.email).toBe("fatima@example.sa");
    expect(sanitized.metadata.registeredAt).toBe("2026-01-01");
    expect(sanitized.metadata.guardian.name).toBe("Sultan Al-Zahrani");

    // National ID and Iqama numbers stripped from root
    expect(sanitized).not.toHaveProperty("nationalId");
    expect(sanitized).not.toHaveProperty("iqamaNumber");
    expect(sanitized).not.toHaveProperty("idNumber");
    expect(sanitized).not.toHaveProperty("national_id");
    expect(sanitized).not.toHaveProperty("iqama_number");
    expect(sanitized).not.toHaveProperty("iqama");
    expect(sanitized).not.toHaveProperty("id_number");

    // Stripped from nested objects
    expect(sanitized.metadata.guardian).not.toHaveProperty("nationalId");
    expect(sanitized.metadata.guardian).not.toHaveProperty("iqamaNumber");
  });

  it("removes national ID and Iqama numbers inside arrays", () => {
    const payload = {
      invoiceId: "inv-200",
      clients: [
        { id: "c-1", name: "Ali", nationalId: "1111111111" },
        { id: "c-2", name: "Zaid", iqamaNumber: "2222222222" },
      ],
    };

    const sanitized = sanitizeWebhookPayload("invoice.issued", payload);

    expect(sanitized.invoiceId).toBe("inv-200");
    expect(sanitized.clients[0].id).toBe("c-1");
    expect(sanitized.clients[0].name).toBe("Ali");
    expect(sanitized.clients[0]).not.toHaveProperty("nationalId");
    expect(sanitized.clients[1].id).toBe("c-2");
    expect(sanitized.clients[1].name).toBe("Zaid");
    expect(sanitized.clients[1]).not.toHaveProperty("iqamaNumber");
  });

  it("strips BOTH lab findings and national ID when both are present on lab events", () => {
    const payload = {
      id: "lab-999",
      testName: "Urinalysis",
      status: "completed",
      nationalId: "1098765432",
      iqamaNumber: "2098765432",
      findings: "Proteinuria present",
      clinicalNotes: "Renal monitoring required",
    };

    const sanitized = sanitizeWebhookPayload("lab_result.created", payload);

    expect(sanitized.id).toBe("lab-999");
    expect(sanitized.testName).toBe("Urinalysis");
    expect(sanitized.status).toBe("completed");
    expect(sanitized).not.toHaveProperty("nationalId");
    expect(sanitized).not.toHaveProperty("iqamaNumber");
    expect(sanitized).not.toHaveProperty("findings");
    expect(sanitized).not.toHaveProperty("clinicalNotes");
  });

  it("preserves notes on non-lab events (e.g. appointment.created)", () => {
    const payload = {
      appointmentId: "apt-55",
      notes: "Client requested Dr. Sarah for annual vaccine booster",
      nationalId: "1098765432",
    };

    const sanitized = sanitizeWebhookPayload("appointment.created", payload);

    expect(sanitized.appointmentId).toBe("apt-55");
    expect(sanitized.notes).toBe(
      "Client requested Dr. Sarah for annual vaccine booster"
    );
    expect(sanitized).not.toHaveProperty("nationalId");
  });

  it("does not mutate the input object (immutability)", () => {
    const original = {
      id: "client-orig",
      nationalId: "1098765432",
      nested: {
        iqamaNumber: "2098765432",
      },
    };

    const copy = JSON.parse(JSON.stringify(original));
    const sanitized = sanitizeWebhookPayload("client.created", original);

    expect(original).toEqual(copy);
    expect(sanitized).not.toBe(original);
    expect(sanitized).not.toHaveProperty("nationalId");
    expect(original.nationalId).toBe("1098765432");
  });

  it("handles null, undefined, primitives, and dates gracefully", () => {
    expect(sanitizeWebhookPayload("any.event", null as any)).toBeNull();
    expect(sanitizeWebhookPayload("any.event", undefined as any)).toBeUndefined();
    expect(sanitizeWebhookPayload("any.event", "hello" as any)).toBe("hello");

    const date = new Date("2026-11-21T12:00:00Z");
    const payloadWithDate = {
      id: "event-1",
      timestamp: date,
      nationalId: "123",
    };

    const sanitized = sanitizeWebhookPayload("visit.completed", payloadWithDate);
    expect(sanitized.timestamp).toBeInstanceOf(Date);
    expect(sanitized.timestamp.toISOString()).toBe("2026-11-21T12:00:00.000Z");
    expect(sanitized).not.toHaveProperty("nationalId");
  });
});
