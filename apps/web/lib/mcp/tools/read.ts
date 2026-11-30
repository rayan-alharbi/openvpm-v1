import { adjustedHalalasForInvoice } from "@/lib/billing/saudi-payments";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  McpAuthContext,
  resolveAuthContext,
  validateTenantAccess,
  TenantMismatchError,
  McpAuthError,
} from "../context";
import { OpenVpmRestClient, McpRestClient, RestResult } from "../rest-client";
import { safeLogger } from "../safe-logger";
import {
  wrapBreederNote,
  wrapUntrustedNote,
  wrapUntrustedData,
  sanitizeUntrustedText,
} from "../untrusted";
import {
  RIYADH_TIMEZONE,
  DEFAULT_CURRENCY,
  searchFarmsParamsShape,
  SearchFarmsInputSchema,
  SearchFarmsOutputSchema,
  SearchFarmsInput,
  SearchFarmsOutput,
  FarmItem,
  getHerdSummaryParamsShape,
  GetHerdSummaryInputSchema,
  GetHerdSummaryOutputSchema,
  GetHerdSummaryInput,
  GetHerdSummaryOutput,
  HerdDetail,
  HerdHealthAlert,
  listTodayAppointmentsParamsShape,
  ListTodayAppointmentsInputSchema,
  ListTodayAppointmentsOutputSchema,
  ListTodayAppointmentsInput,
  ListTodayAppointmentsOutput,
  MinimizedAppointmentItem,
  listStockAlertsParamsShape,
  ListStockAlertsInputSchema,
  ListStockAlertsOutputSchema,
  ListStockAlertsInput,
  ListStockAlertsOutput,
  LowStockItem,
  FefoBatchItem,
  getInvoiceStatusParamsShape,
  GetInvoiceStatusInputSchema,
  GetInvoiceStatusOutputSchema,
  GetInvoiceStatusInput,
  GetInvoiceStatusOutput,
} from "../schemas/read";
import { db } from "@openpims/db/client";
import { withTenant } from "@/lib/tenant-db";
import {
  holdings,
  herds,
  clients,
  patients,
  appointments,
  appointmentTypes,
  users,
  locations,
  catalogItems,
  inventoryBatches,
  inventoryLocations,
  invoices,
  zatcaInvoices,
} from "@openpims/db";
import {
  eq,
  and,
  or,
  isNull,
  desc,
  asc,
  gte,
  lte,
  sql,
  ilike,
  not,
  inArray,
} from "drizzle-orm";

/**
 * PII masking helper: mask names (e.g. "Ahmed Al-Mansour" -> "A*** A***")
 * to guarantee field minimization on sensitive personal data.
 */
export function maskPiiName(name: string | null | undefined): string | null {
  if (!name || !name.trim()) return null;
  const parts = name.trim().split(/\s+/);
  return parts
    .map((part) => {
      if (part.length <= 1) return part;
      return `${part[0]}***`;
    })
    .join(" ");
}

/**
 * Get today's calendar date string formatted as YYYY-MM-DD in Asia/Riyadh timezone.
 */
export function getTodayRiyadhDate(): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: RIYADH_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(new Date());
}

/**
 * Helper to resolve the active MCP Auth Context from context or getter.
 */
function resolveContext(
  contextOrGetter?: McpAuthContext | (() => McpAuthContext),
): McpAuthContext {
  if (typeof contextOrGetter === "function") {
    return contextOrGetter();
  }
  if (contextOrGetter) {
    return contextOrGetter;
  }
  return resolveAuthContext();
}

/**
 * Helper to standardize tool error responses for MCP callers.
 */
function toToolError(err: unknown) {
  if (err instanceof TenantMismatchError) {
    safeLogger.warn("[mcp-read-tools] Tenant mismatch error:", err.message);
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              ok: false,
              error: "TenantMismatch",
              status: 403,
              message: err.message,
              contextPracticeId: err.contextPracticeId,
              targetPracticeId: err.targetPracticeId,
            },
            null,
            2,
          ),
        },
      ],
    };
  }

  if (err instanceof McpAuthError) {
    safeLogger.warn("[mcp-read-tools] Auth error:", err.message);
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              ok: false,
              error: err.code || "UNAUTHORIZED",
              status: err.status || 401,
              message: err.message,
            },
            null,
            2,
          ),
        },
      ],
    };
  }

  const message = err instanceof Error ? err.message : String(err);
  safeLogger.error("[mcp-read-tools] Tool execution failure:", message);

  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            ok: false,
            error: (err as any)?.code || "TOOL_EXECUTION_ERROR",
            status: (err as any)?.status || 500,
            message,
          },
          null,
          2,
        ),
      },
    ],
  };
}

/**
 * Helper to handle REST client errors (e.g. REST_SERVICE_UNAVAILABLE, TenantMismatch).
 */
function restErrorToToolResult(res: { ok: false; error: string; message: string; status?: number }) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            ok: false,
            error: res.error,
            status: res.status ?? (res.error === "TenantMismatch" ? 403 : 503),
            message: res.message,
          },
          null,
          2,
        ),
      },
    ],
  };
}

// ============================================================================
// 1. Tool Handler: search_farms
// ============================================================================

export async function handleSearchFarms(
  rawInput: SearchFarmsInput,
  context: McpAuthContext,
  restClient?: McpRestClient,
): Promise<SearchFarmsOutput> {
  const input = SearchFarmsInputSchema.parse(rawInput);
  const targetLocationId = input.branchId || input.locationId;

  // Multi-tenancy isolation validation
  validateTenantAccess(context, context.practiceId, targetLocationId);

  const page = input.page ?? 1;
  const limit = input.limit ?? 20;
  const offset = (page - 1) * limit;

  // 1. If REST client is available, try fetching via REST endpoint
  if (restClient) {
    const restRes = await restClient.get<any>("/holdings", {
      params: {
        client_id: input.clientId,
        branch_id: targetLocationId,
        location_id: targetLocationId,
        limit,
        offset,
        search: input.search,
      },
    });

    if (!restRes.ok) {
      // Re-throw or propagate structured error
      if (restRes.error === "TenantMismatch") {
        throw new TenantMismatchError(restRes.message);
      }
      throw Object.assign(new Error(restRes.message), {
        code: restRes.error,
        status: restRes.status || 503,
      });
    }

    const rawData = restRes.data;
    const rawItems: any[] = Array.isArray(rawData?.data)
      ? rawData.data
      : Array.isArray(rawData?.items)
        ? rawData.items
        : Array.isArray(rawData)
          ? rawData
          : [];

    const total =
      Number(rawData?.pagination?.total ?? rawData?.total ?? rawItems.length) ||
      rawItems.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));

    const mappedItems: FarmItem[] = rawItems.map((h: any) => ({
      id: h.id,
      clientId: h.clientId ?? h.client_id,
      name: h.name,
      holdingNumber: h.holdingNumber ?? h.holding_number ?? null,
      region: h.region ?? null,
      city: h.city ?? null,
      address: h.address ?? null,
      latitude: h.latitude != null ? Number(h.latitude) : null,
      longitude: h.longitude != null ? Number(h.longitude) : null,
      contactName: h.contactName ?? h.contact_name ?? null,
      contactPhone: h.contactPhone ?? h.contact_phone ?? null,
      isPrimary: Boolean(h.isPrimary ?? h.is_primary ?? false),
      notes: wrapUntrustedNote(h.notes),
      herdsCount: Number(h.herdsCount ?? h.herds_count ?? 0),
      totalHeads: Number(h.totalHeads ?? h.total_heads ?? 0),
      createdAt:
        h.createdAt ?? h.created_at ?? new Date().toISOString(),
    }));

    return {
      data: mappedItems,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasMore: page < totalPages,
      },
    };
  }

  // 2. Direct database query via tenant RLS
  return withTenant(db, context.practiceId, async (tx) => {
    const conditions = [
      eq(holdings.practiceId, context.practiceId),
      isNull(holdings.deletedAt),
    ];

    if (input.clientId) {
      conditions.push(eq(holdings.clientId, input.clientId));
    }

    if (input.search && input.search.trim()) {
      const q = `%${input.search.trim()}%`;
      conditions.push(
        or(
          ilike(holdings.name, q),
          ilike(holdings.holdingNumber, q),
          ilike(holdings.city, q),
          ilike(holdings.region, q),
        )!,
      );
    }

    const whereClause = and(...conditions);

    const [rows, countRes] = await Promise.all([
      tx
        .select()
        .from(holdings)
        .where(whereClause)
        .orderBy(desc(holdings.isPrimary), desc(holdings.createdAt))
        .limit(limit)
        .offset(offset),
      tx
        .select({ count: sql<number>`count(*)` })
        .from(holdings)
        .where(whereClause),
    ]);

    const total = Number(countRes[0]?.count ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / limit));

    const farmItems: FarmItem[] = rows.map((h) => ({
      id: h.id,
      clientId: h.clientId,
      name: h.name,
      holdingNumber: h.holdingNumber,
      region: h.region,
      city: h.city,
      address: h.address,
      latitude: h.latitude != null ? Number(h.latitude) : null,
      longitude: h.longitude != null ? Number(h.longitude) : null,
      contactName: h.contactName,
      contactPhone: h.contactPhone,
      isPrimary: h.isPrimary,
      notes: wrapUntrustedNote(h.notes),
      herdsCount: 0,
      totalHeads: 0,
      createdAt: h.createdAt.toISOString(),
    }));

    return {
      data: farmItems,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasMore: page < totalPages,
      },
    };
  });
}

// ============================================================================
// 2. Tool Handler: get_herd_summary
// ============================================================================

export async function handleGetHerdSummary(
  rawInput: GetHerdSummaryInput,
  context: McpAuthContext,
  restClient?: McpRestClient,
): Promise<GetHerdSummaryOutput> {
  const input = GetHerdSummaryInputSchema.parse(rawInput);
  const targetHoldingId = input.farmId || input.holdingId;

  // Multi-tenancy isolation validation
  validateTenantAccess(context, context.practiceId);

  // 1. If REST client is provided, query via REST endpoint
  if (restClient) {
    const restRes = await restClient.get<any>("/herds", {
      params: {
        holding_id: targetHoldingId,
        client_id: input.clientId,
        id: input.herdId,
      },
    });

    if (!restRes.ok) {
      if (restRes.error === "TenantMismatch") {
        throw new TenantMismatchError(restRes.message);
      }
      throw Object.assign(new Error(restRes.message), {
        code: restRes.error,
        status: restRes.status || 503,
      });
    }

    const rawHerds: any[] = Array.isArray(restRes.data?.data)
      ? restRes.data.data
      : Array.isArray(restRes.data?.herds)
        ? restRes.data.herds
        : Array.isArray(restRes.data)
          ? restRes.data
          : [];

    return buildHerdSummaryFromHerds(rawHerds, {
      farmId: targetHoldingId,
      clientId: input.clientId,
      herdId: input.herdId,
    });
  }

  // 2. Direct database query
  return withTenant(db, context.practiceId, async (tx) => {
    const conditions = [
      eq(herds.practiceId, context.practiceId),
      isNull(herds.deletedAt),
    ];

    if (targetHoldingId) {
      conditions.push(eq(herds.holdingId, targetHoldingId));
    }
    if (input.clientId) {
      conditions.push(eq(herds.clientId, input.clientId));
    }
    if (input.herdId) {
      conditions.push(eq(herds.id, input.herdId));
    }

    const herdRows = await tx
      .select()
      .from(herds)
      .where(and(...conditions))
      .orderBy(desc(herds.createdAt));

    return buildHerdSummaryFromHerds(herdRows, {
      farmId: targetHoldingId,
      clientId: input.clientId,
      herdId: input.herdId,
    });
  });
}

function buildHerdSummaryFromHerds(
  rawHerds: any[],
  target: { farmId?: string; clientId?: string; herdId?: string },
): GetHerdSummaryOutput {
  const speciesMap = new Map<string, { count: number; herdsCount: number }>();
  const purposeMap = new Map<string, { count: number; herdsCount: number }>();
  const statusMap = new Map<string, { count: number; herdsCount: number }>();

  const alerts: HerdHealthAlert[] = [];
  let totalHeadCount = 0;

  const herdDetails: HerdDetail[] = rawHerds.map((h: any) => {
    const count = Number(h.currentCount ?? h.current_count ?? h.headCount ?? 0);
    totalHeadCount += count;

    const species = String(h.species || "other");
    const purpose = String(h.purpose || "mixed");
    const status = String(h.status || "active");

    // Aggregate species
    const spEntry = speciesMap.get(species) || { count: 0, herdsCount: 0 };
    spEntry.count += count;
    spEntry.herdsCount += 1;
    speciesMap.set(species, spEntry);

    // Aggregate purpose / production type
    const purpEntry = purposeMap.get(purpose) || { count: 0, herdsCount: 0 };
    purpEntry.count += count;
    purpEntry.herdsCount += 1;
    purposeMap.set(purpose, purpEntry);

    // Aggregate status
    const statEntry = statusMap.get(status) || { count: 0, herdsCount: 0 };
    statEntry.count += count;
    statEntry.herdsCount += 1;
    statusMap.set(status, statEntry);

    const herdAlerts: HerdHealthAlert[] = [];

    // Health Alert: Quarantine
    if (status === "quarantined") {
      const alert: HerdHealthAlert = {
        id: `alert-quarantine-${h.id}`,
        herdId: h.id,
        herdName: h.name,
        type: "quarantine",
        severity: "critical",
        message: `Herd "${h.name}" is currently under quarantine restriction.`,
        date: new Date().toISOString(),
      };
      herdAlerts.push(alert);
      alerts.push(alert);
    }

    // Health Alert: Zero Count Warning
    if (status === "active" && count === 0) {
      const alert: HerdHealthAlert = {
        id: `alert-depleted-${h.id}`,
        herdId: h.id,
        herdName: h.name,
        type: "head_count_discrepancy",
        severity: "warning",
        message: `Active herd "${h.name}" has 0 head count recorded. Verification recommended.`,
        date: new Date().toISOString(),
      };
      herdAlerts.push(alert);
      alerts.push(alert);
    }

    return {
      id: h.id,
      name: h.name,
      holdingId: h.holdingId ?? h.holding_id ?? null,
      clientId: h.clientId ?? h.client_id,
      species,
      purpose,
      ageGroup: h.ageGroup ?? h.age_group ?? null,
      currentCount: count,
      status,
      // Breeder notes wrapped in untrusted data container & sanitized
      notes: wrapBreederNote(h.notes),
      healthAlerts: herdAlerts,
    };
  });

  const speciesBreakdown = Array.from(speciesMap.entries()).map(
    ([species, data]) => ({
      species,
      count: data.count,
      herdsCount: data.herdsCount,
    }),
  );

  const productionTypeBreakdown = Array.from(purposeMap.entries()).map(
    ([productionType, data]) => ({
      productionType,
      count: data.count,
      herdsCount: data.herdsCount,
    }),
  );

  const statusBreakdown = Array.from(statusMap.entries()).map(
    ([status, data]) => ({
      status,
      count: data.count,
      herdsCount: data.herdsCount,
    }),
  );

  return {
    target: {
      farmId: target.farmId ?? null,
      clientId: target.clientId ?? null,
      herdId: target.herdId ?? null,
    },
    summary: {
      totalHerds: herdDetails.length,
      totalHeadCount,
      speciesBreakdown,
      productionTypeBreakdown,
      statusBreakdown,
    },
    herds: herdDetails,
    activeAlerts: alerts,
    activeAlertsCount: alerts.length,
    currency: DEFAULT_CURRENCY,
  };
}

// ============================================================================
// 3. Tool Handler: list_today_appointments
// ============================================================================

export async function handleListTodayAppointments(
  rawInput: ListTodayAppointmentsInput,
  context: McpAuthContext,
  restClient?: McpRestClient,
): Promise<ListTodayAppointmentsOutput> {
  const input = ListTodayAppointmentsInputSchema.parse(rawInput);
  const targetLocationId = input.branchId || input.locationId;

  // Strict tenant & location isolation check
  validateTenantAccess(context, context.practiceId, targetLocationId);

  // Target date in Asia/Riyadh timezone (defaulting to current day)
  const targetDate = input.date || getTodayRiyadhDate();
  const dayStartIso = `${targetDate}T00:00:00+03:00`;
  const dayEndIso = `${targetDate}T23:59:59+03:00`;

  const page = input.page ?? 1;
  const limit = input.limit ?? 50;
  const offset = (page - 1) * limit;

  // 1. If REST client is available, call appointments endpoint
  if (restClient) {
    const restRes = await restClient.get<any>("/appointments", {
      params: {
        from: dayStartIso,
        to: dayEndIso,
        location_id: targetLocationId,
        status: input.status,
        limit,
        offset,
      },
    });

    if (!restRes.ok) {
      if (restRes.error === "TenantMismatch") {
        throw new TenantMismatchError(restRes.message);
      }
      throw Object.assign(new Error(restRes.message), {
        code: restRes.error,
        status: restRes.status || 503,
      });
    }

    const rawData = restRes.data;
    const rawItems: any[] = Array.isArray(rawData?.data)
      ? rawData.data
      : Array.isArray(rawData?.appointments)
        ? rawData.appointments
        : Array.isArray(rawData)
          ? rawData
          : [];

    const minimizedItems: MinimizedAppointmentItem[] = rawItems.map(
      (a: any) => {
        const clientRawName =
          a.clientName ??
          a.client_name ??
          (a.client?.firstName
            ? `${a.client.firstName} ${a.client.lastName ?? ""}`.trim()
            : null);

        return {
          id: a.id,
          startTime: a.startTime ?? a.start_time,
          endTime: a.endTime ?? a.end_time,
          status: a.status,
          appointmentType:
            a.appointmentType?.name ??
            a.appointment_type?.name ??
            a.appointmentTypeName ??
            null,
          branchId: a.locationId ?? a.location_id ?? targetLocationId ?? null,
          locationName:
            a.location?.name ?? a.locationName ?? a.location_name ?? null,
          roomId: a.roomId ?? a.room_id ?? null,
          doctorId: a.doctorId ?? a.doctor_id ?? null,
          doctorName:
            a.doctor?.name ?? a.doctorName ?? a.doctor_name ?? null,
          patientId: a.patientId ?? a.patient_id ?? null,
          patientName:
            a.patient?.name ?? a.patientName ?? a.patient_name ?? null,
          patientSpecies:
            a.patient?.species ??
            a.patientSpecies ??
            a.patient_species ??
            null,
          // Field minimization: masked initials/name only; no unmasked client PII
          clientMaskedName: maskPiiName(clientRawName),
          notes: wrapUntrustedNote(a.notes),
        };
      },
    );

    return {
      appointments: minimizedItems,
      metadata: {
        timezone: RIYADH_TIMEZONE,
        queryDate: targetDate,
        totalCount: minimizedItems.length,
        branchFilter: targetLocationId ?? null,
        fieldMinimizationApplied: true,
      },
    };
  }

  // 2. Direct database query via tenant RLS
  return withTenant(db, context.practiceId, async (tx) => {
    const dayStart = new Date(dayStartIso);
    const dayEnd = new Date(dayEndIso);

    const conditions = [
      eq(appointments.practiceId, context.practiceId),
      isNull(appointments.deletedAt),
      gte(appointments.startTime, dayStart),
      lte(appointments.startTime, dayEnd),
    ];

    if (targetLocationId) {
      conditions.push(eq(appointments.locationId, targetLocationId));
    }

    if (input.status) {
      conditions.push(eq(appointments.status, input.status as any));
    }

    const rows = await tx
      .select({
        id: appointments.id,
        startTime: appointments.startTime,
        endTime: appointments.endTime,
        status: appointments.status,
        locationId: appointments.locationId,
        roomId: appointments.roomId,
        doctorId: appointments.doctorId,
        patientId: appointments.patientId,
        clientId: appointments.clientId,
        notes: appointments.notes,
        typeName: appointmentTypes.name,
        doctorName: users.name,
        patientName: patients.name,
        patientSpecies: patients.species,
        clientFirstName: clients.firstName,
        clientLastName: clients.lastName,
      })
      .from(appointments)
      .leftJoin(
        appointmentTypes,
        and(
          eq(appointments.typeId, appointmentTypes.id),
          isNull(appointmentTypes.deletedAt),
        ),
      )
      .leftJoin(
        users,
        and(eq(appointments.doctorId, users.id), isNull(users.deletedAt)),
      )
      .leftJoin(
        patients,
        and(eq(appointments.patientId, patients.id), isNull(patients.deletedAt)),
      )
      .leftJoin(
        clients,
        and(eq(appointments.clientId, clients.id), isNull(clients.deletedAt)),
      )
      .where(and(...conditions))
      .orderBy(asc(appointments.startTime))
      .limit(limit)
      .offset(offset);

    const minimizedItems: MinimizedAppointmentItem[] = rows.map((r) => {
      const clientFullName = r.clientFirstName
        ? `${r.clientFirstName} ${r.clientLastName || ""}`.trim()
        : null;

      const doctorFullName = (r as any).doctorName
        ? `Dr. ${(r as any).doctorName}`.trim()
        : null;

      return {
        id: r.id,
        startTime: r.startTime.toISOString(),
        endTime: r.endTime.toISOString(),
        status: r.status,
        appointmentType: r.typeName || null,
        branchId: r.locationId || targetLocationId || null,
        locationName: null,
        roomId: r.roomId || null,
        doctorId: r.doctorId || null,
        doctorName: doctorFullName,
        patientId: r.patientId || null,
        patientName: r.patientName || null,
        patientSpecies: r.patientSpecies || null,
        // Field minimization: strictly masked initials, no address/phone/email
        clientMaskedName: maskPiiName(clientFullName),
        notes: wrapUntrustedNote(r.notes),
      };
    });

    return {
      appointments: minimizedItems,
      metadata: {
        timezone: RIYADH_TIMEZONE,
        queryDate: targetDate,
        totalCount: minimizedItems.length,
        branchFilter: targetLocationId ?? null,
        fieldMinimizationApplied: true,
      },
    };
  });
}

// ============================================================================
// 4. Tool Handler: list_stock_alerts
// ============================================================================

export async function handleListStockAlerts(
  rawInput: ListStockAlertsInput,
  context: McpAuthContext,
  restClient?: McpRestClient,
): Promise<ListStockAlertsOutput> {
  const input = ListStockAlertsInputSchema.parse(rawInput);
  const targetLocationId =
    input.branchId || input.warehouseId || input.locationId;

  // Strict tenant isolation
  validateTenantAccess(context, context.practiceId, targetLocationId);

  const alertType = input.alertType ?? "all";
  const expiringWithinDays = input.expiringWithinDays ?? 90;
  const now = new Date();
  const thresholdDate = new Date(
    now.getTime() + expiringWithinDays * 24 * 60 * 60 * 1000,
  );
  const thresholdDateStr = thresholdDate.toISOString().slice(0, 10);

  // 1. If REST client is provided, query via availability endpoint
  if (restClient) {
    const restRes = await restClient.get<any>("/inventory/availability", {
      params: {
        branch_id: targetLocationId,
        location_id: targetLocationId,
      },
    });

    if (!restRes.ok) {
      if (restRes.error === "TenantMismatch") {
        throw new TenantMismatchError(restRes.message);
      }
      throw Object.assign(new Error(restRes.message), {
        code: restRes.error,
        status: restRes.status || 503,
      });
    }

    const items: any[] = Array.isArray(restRes.data?.data)
      ? restRes.data.data
      : Array.isArray(restRes.data)
        ? restRes.data
        : [];

    const lowStockAlerts: LowStockItem[] = [];
    const fefoExpiringBatches: FefoBatchItem[] = [];

    for (const item of items) {
      const stock = Number(item.availableQuantity ?? item.available_quantity ?? item.stockQuantity ?? 0);
      const reorder = Number(item.reorderPoint ?? item.reorder_point ?? 0);

      if ((alertType === "all" || alertType === "low_stock") && stock <= reorder) {
        lowStockAlerts.push({
          productId: item.productId ?? item.product_id ?? item.id,
          sku: item.sku ?? null,
          name: item.name,
          nameAr: item.nameAr ?? item.name_ar ?? null,
          currentStock: stock,
          reorderPoint: reorder,
          unit: item.saleUnit ?? item.sale_unit ?? "unit",
          deficit: Math.max(0, reorder - stock),
          unitCostSar:
            item.costPrice != null
              ? Number(item.costPrice)
              : null,
          branchId: targetLocationId ?? null,
          branchName: item.locationName ?? item.location_name ?? null,
        });
      }

      // Check batches for FEFO
      const batches: any[] = Array.isArray(item.batches) ? item.batches : [];
      if (alertType === "all" || alertType === "expiring_batches") {
        for (const b of batches) {
          const expStr = String(b.expirationDate ?? b.expiration_date ?? "");
          if (!expStr) continue;
          const expDate = new Date(expStr);
          const diffDays = Math.ceil(
            (expDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24),
          );

          if (diffDays <= expiringWithinDays && b.status !== "depleted") {
            const qty = Number(b.quantity ?? b.stockQuantity ?? 0);
            const unitCost =
              b.costPrice != null ? Number(b.costPrice) : null;
            const totalVal = unitCost != null ? qty * unitCost : null;

            fefoExpiringBatches.push({
              batchId: b.id ?? b.batchId ?? b.batch_id,
              batchNumber: b.batchNumber ?? b.batch_number ?? "UNKNOWN",
              productId: item.productId ?? item.product_id ?? item.id,
              productName: item.name,
              locationId: targetLocationId ?? null,
              locationName: item.locationName ?? item.location_name ?? null,
              expirationDate: expStr.slice(0, 10),
              daysUntilExpiration: diffDays,
              quantity: qty,
              unit: item.saleUnit ?? item.sale_unit ?? "unit",
              unitCostSar: unitCost,
              totalValueSar: totalVal,
              status:
                diffDays < 0
                  ? "expired"
                  : b.status === "quarantined"
                    ? "quarantined"
                    : "active",
            });
          }
        }
      }
    }

    // Sort batches by FEFO (First Expired, First Out)
    fefoExpiringBatches.sort(
      (a, b) =>
        new Date(a.expirationDate).getTime() -
        new Date(b.expirationDate).getTime(),
    );

    return {
      currency: DEFAULT_CURRENCY,
      branchId: targetLocationId ?? null,
      summary: {
        totalLowStockItems: lowStockAlerts.length,
        totalExpiringBatches: fefoExpiringBatches.length,
        expiringWithinDays,
        currency: DEFAULT_CURRENCY,
      },
      lowStockAlerts,
      fefoExpiringBatches,
    };
  }

  // 2. Direct database query
  return withTenant(db, context.practiceId, async (tx) => {
    const lowStockAlerts: LowStockItem[] = [];
    const fefoExpiringBatches: FefoBatchItem[] = [];

    // Query low stock items
    if (alertType === "all" || alertType === "low_stock") {
      const catalogConditions = [
        eq(catalogItems.practiceId, context.practiceId),
        eq(catalogItems.inventoryTracked, true),
        isNull(catalogItems.deletedAt),
      ];

      if (targetLocationId) {
        catalogConditions.push(
          or(
            eq(catalogItems.locationId, targetLocationId),
            isNull(catalogItems.locationId),
          )!,
        );
      }

      const products = await tx
        .select()
        .from(catalogItems)
        .where(and(...catalogConditions));

      for (const p of products) {
        const stock = Number(p.stockQuantity ?? 0);
        const reorder = Number(p.reorderPoint ?? 0);

        if (stock <= reorder) {
          lowStockAlerts.push({
            productId: p.id,
            sku: p.sku,
            name: p.name,
            nameAr: p.nameAr,
            currentStock: stock,
            reorderPoint: reorder,
            unit: p.saleUnit || "unit",
            deficit: Math.max(0, reorder - stock),
            unitCostSar: p.costPrice != null ? Number(p.costPrice) : null,
            branchId: targetLocationId ?? null,
            branchName: null,
          });
        }
      }
    }

    // Query FEFO expiring batches
    if (alertType === "all" || alertType === "expiring_batches") {
      const batchConditions = [
        eq(inventoryBatches.practiceId, context.practiceId),
        isNull(inventoryBatches.deletedAt),
        not(inArray(inventoryBatches.status, ["depleted", "expired"])),
        lte(inventoryBatches.expirationDate, thresholdDateStr),
      ];

      if (targetLocationId) {
        batchConditions.push(
          eq(inventoryBatches.locationId, targetLocationId),
        );
      }

      const batchRows = await tx
        .select({
          batch: inventoryBatches,
          productName: catalogItems.name,
        })
        .from(inventoryBatches)
        .leftJoin(
          catalogItems,
          eq(inventoryBatches.productId, catalogItems.id),
        )
        .where(and(...batchConditions))
        .orderBy(asc(inventoryBatches.expirationDate));

      for (const { batch: b, productName } of batchRows) {
        const expDate = new Date(b.expirationDate);
        const diffDays = Math.ceil(
          (expDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24),
        );
        const qty = Number(b.stockQuantity ?? 0);
        const unitCost = b.costPrice != null ? Number(b.costPrice) : null;
        const totalVal = unitCost != null ? qty * unitCost : null;

        fefoExpiringBatches.push({
          batchId: b.id,
          batchNumber: b.batchNumber,
          productId: b.productId,
          productName: productName || "Unknown Product",
          locationId: b.locationId,
          locationName: null,
          expirationDate: String(b.expirationDate),
          daysUntilExpiration: diffDays,
          quantity: qty,
          unit: b.unitOfMeasure || "unit",
          unitCostSar: unitCost,
          totalValueSar: totalVal,
          status:
            diffDays < 0
              ? "expired"
              : b.status === "quarantined"
                ? "quarantined"
                : "active",
        });
      }
    }

    return {
      currency: DEFAULT_CURRENCY,
      branchId: targetLocationId ?? null,
      summary: {
        totalLowStockItems: lowStockAlerts.length,
        totalExpiringBatches: fefoExpiringBatches.length,
        expiringWithinDays,
        currency: DEFAULT_CURRENCY,
      },
      lowStockAlerts,
      fefoExpiringBatches,
    };
  });
}

// ============================================================================
// 5. Tool Handler: get_invoice_status
// ============================================================================

export async function handleGetInvoiceStatus(
  rawInput: GetInvoiceStatusInput,
  context: McpAuthContext,
  restClient?: McpRestClient,
): Promise<GetInvoiceStatusOutput> {
  const input = GetInvoiceStatusInputSchema.parse(rawInput);

  // Multi-tenancy isolation
  validateTenantAccess(context, context.practiceId);

  // 1. If REST client is provided, query via billing REST endpoint
  if (restClient) {
    let invoiceUrl = "/billing/invoices";
    let restParams: Record<string, string | undefined> = {};

    if (input.invoiceId) {
      invoiceUrl = `/billing/invoices/${input.invoiceId}`;
    } else {
      restParams = {
        invoice_number: input.invoiceNumber,
        client_id: input.clientId,
      };
    }

    const restRes = await restClient.get<any>(invoiceUrl, {
      params: restParams,
    });

    if (!restRes.ok) {
      if (restRes.error === "TenantMismatch") {
        throw new TenantMismatchError(restRes.message);
      }
      throw Object.assign(new Error(restRes.message), {
        code: restRes.error,
        status: restRes.status || 503,
      });
    }

    let inv = restRes.data;
    if (Array.isArray(inv?.data)) {
      inv = inv.data[0];
    } else if (Array.isArray(inv?.items)) {
      inv = inv.items[0];
    } else if (Array.isArray(inv)) {
      inv = inv[0];
    }

    if (!inv || !inv.id) {
      throw Object.assign(new Error("Invoice not found."), {
        code: "NOT_FOUND",
        status: 404,
      });
    }

    // Verify tenant ownership
    const invPracticeId = inv.practiceId ?? inv.practice_id;
    if (invPracticeId && invPracticeId !== context.practiceId) {
      throw new TenantMismatchError(
        `403 Forbidden: Requested invoice belongs to practice "${invPracticeId}", not "${context.practiceId}".`,
      );
    }

    return buildInvoiceStatusOutput(inv);
  }

  // 2. Direct database query
  return withTenant(db, context.practiceId, async (tx) => {
    const conditions = [
      eq(invoices.practiceId, context.practiceId),
      isNull(invoices.deletedAt),
    ];

    if (input.invoiceId) {
      conditions.push(eq(invoices.id, input.invoiceId));
    } else if (input.invoiceNumber) {
      conditions.push(eq(invoices.invoiceNumber, input.invoiceNumber));
    } else if (input.clientId) {
      conditions.push(eq(invoices.clientId, input.clientId));
    }

    const [inv] = await tx
      .select()
      .from(invoices)
      .where(and(...conditions))
      .orderBy(desc(invoices.createdAt))
      .limit(1);

    if (!inv) {
      throw Object.assign(new Error("Invoice not found."), {
        code: "NOT_FOUND",
        status: 404,
      });
    }

    // Query corresponding ZATCA compliance record
    const [zatcaRecord] = await tx
      .select()
      .from(zatcaInvoices)
      .where(
        and(
          eq(zatcaInvoices.invoiceId, inv.id),
          eq(zatcaInvoices.practiceId, context.practiceId),
          isNull(zatcaInvoices.deletedAt),
        ),
      )
      .limit(1);

    return buildInvoiceStatusOutput(
      inv,
      zatcaRecord,
      (await adjustedHalalasForInvoice(tx, inv.id)) / 100,
    );
  });
}

function buildInvoiceStatusOutput(
  inv: any,
  zatcaRecord?: any,
  adjustedAmount = 0,
): GetInvoiceStatusOutput {
  const subtotal = Number(inv.subtotal ?? 0);
  const tax = Number(inv.tax ?? 0);
  const total = Number(inv.total ?? 0);
  const paidAmount = Number(inv.paidAmount ?? inv.paid_amount ?? 0);
  const balanceDue =
    Math.round(Math.max(0, total - paidAmount - adjustedAmount) * 100) / 100;

  const rawStatus = String(inv.status || "draft");
  const validStatuses = [
    "draft",
    "issued",
    "partially_paid",
    "paid",
    "overdue",
    "void",
    "credited",
    "sent",
  ] as const;

  const paymentStatus = validStatuses.includes(rawStatus as any)
    ? (rawStatus as (typeof validStatuses)[number])
    : "issued";

  // ZATCA compliance state
  const zatca = zatcaRecord || inv.zatca || {};
  const complianceStatus =
    zatca.zatcaStatus ??
    zatca.zatca_status ??
    inv.zatcaStatus ??
    inv.zatca_compliance_status ??
    "not_applicable";

  const documentType =
    zatca.documentType ??
    zatca.document_type ??
    inv.documentType ??
    (inv.billingType === "b2b" ? "standard" : "simplified");

  const icv =
    zatca.icv != null
      ? Number(zatca.icv)
      : inv.icv != null
        ? Number(inv.icv)
        : null;

  const hasQrCode = Boolean(
    zatca.qrCode ??
      zatca.qr_code ??
      inv.qrCode ??
      inv.qr_code ??
      inv.zatcaQrPayload,
  );

  const clearedAt = zatca.clearanceTimestamp
    ? new Date(zatca.clearanceTimestamp).toISOString()
    : null;

  const reportingDeadline = zatca.reportingDeadline
    ? new Date(zatca.reportingDeadline).toISOString()
    : null;

  const reportedAt = zatca.reportingTimestamp
    ? new Date(zatca.reportingTimestamp).toISOString()
    : null;

  return {
    invoiceId: inv.id,
    invoiceNumber: inv.invoiceNumber ?? inv.invoice_number ?? inv.id.slice(0, 8),
    currency: DEFAULT_CURRENCY,
    issueDate: inv.issueDate
      ? new Date(inv.issueDate).toISOString()
      : inv.createdAt
        ? new Date(inv.createdAt).toISOString()
        : null,
    dueDate: inv.dueDate ? String(inv.dueDate) : null,
    subtotalSar: subtotal,
    taxSar: tax,
    totalSar: total,
    paidAmountSar: paidAmount,
    balanceDueSar: balanceDue,
    paymentStatus,
    zatca: {
      complianceStatus: [
        "pending_clearance",
        "cleared",
        "reported",
        "rejected",
        "warning",
        "not_applicable",
      ].includes(complianceStatus)
        ? complianceStatus
        : "not_applicable",
      documentType: ["standard", "simplified", "credit_note", "debit_note"].includes(
        documentType,
      )
        ? documentType
        : null,
      icv,
      hasQrCode,
      clearedAt,
      reportingDeadline,
      reportedAt,
      errors: Array.isArray(zatca.errors) ? zatca.errors : undefined,
    },
    // Explicit read-only safety guard: invoice creation is strictly excluded
    isReadOnly: true,
    notes: wrapUntrustedNote(inv.notes),
  };
}

// ============================================================================
// Tool Registration for MCP Server
// ============================================================================

/**
 * Register all 5 read tools on the given McpServer instance.
 *
 * Registered tools:
 * 1. search_farms: Agricultural holdings & farms with branch location filter & pagination.
 * 2. get_herd_summary: Herd counts, species breakdown, production type, and health alerts.
 * 3. list_today_appointments: Asia/Riyadh today's appointments with field minimization (PII redacted).
 * 4. list_stock_alerts: Low stock alerts and FEFO expiring batches in SAR.
 * 5. get_invoice_status: Read-only invoice balance, ZATCA tax/e-invoicing status in SAR.
 *
 * @param server The McpServer instance.
 * @param context Optional auth context or context getter function.
 * @param restClient Optional REST client instance.
 */
export function registerReadTools(
  server: McpServer,
  context?: McpAuthContext | (() => McpAuthContext),
  restClient?: McpRestClient,
): void {
  const getContext = () => resolveContext(context);
  const getClient = () => restClient || new OpenVpmRestClient(getContext);

  // 1. search_farms
  server.registerTool(
    "search_farms",
    {
      description:
        "Query client agricultural holdings and farms with branch location filter and pagination. Notes are sanitized as untrusted data.",
      inputSchema: searchFarmsParamsShape,
    },
    async (args) => {
      try {
        const result = await handleSearchFarms(
          args as SearchFarmsInput,
          getContext(),
          getClient(),
        );
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (err: any) {
        return toToolError(err);
      }
    },
  );

  // 2. get_herd_summary
  server.registerTool(
    "get_herd_summary",
    {
      description:
        "Retrieve herd statistics, species counts, production/purpose breakdown, and veterinary health alerts by farm/holding ID or client ID. Breeder notes are wrapped in untrusted data containers.",
      inputSchema: getHerdSummaryParamsShape,
    },
    async (args) => {
      try {
        const result = await handleGetHerdSummary(
          args as GetHerdSummaryInput,
          getContext(),
          getClient(),
        );
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (err: any) {
        return toToolError(err);
      }
    },
  );

  // 3. list_today_appointments
  server.registerTool(
    "list_today_appointments",
    {
      description:
        "List today's veterinary clinic and field appointments in Asia/Riyadh timezone with branch location filtering. Field minimization is strictly applied: sensitive PII (addresses, phone numbers, national IDs) is redacted/masked.",
      inputSchema: listTodayAppointmentsParamsShape,
    },
    async (args) => {
      try {
        const result = await handleListTodayAppointments(
          args as ListTodayAppointmentsInput,
          getContext(),
          getClient(),
        );
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (err: any) {
        return toToolError(err);
      }
    },
  );

  // 4. list_stock_alerts
  server.registerTool(
    "list_stock_alerts",
    {
      description:
        "List low stock alerts and FEFO (First Expired, First Out) expiring batches for medications and supplies. All values and costs are reported in SAR. Supports branch and warehouse filtering.",
      inputSchema: listStockAlertsParamsShape,
    },
    async (args) => {
      try {
        const result = await handleListStockAlerts(
          args as ListStockAlertsInput,
          getContext(),
          getClient(),
        );
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (err: any) {
        return toToolError(err);
      }
    },
  );

  // 5. get_invoice_status
  server.registerTool(
    "get_invoice_status",
    {
      description:
        "Retrieve invoice balance, payment status, and ZATCA Phase 2 electronic invoicing clearance status in SAR. READ-ONLY: invoice generation or alteration is forbidden via this tool.",
      inputSchema: getInvoiceStatusParamsShape,
    },
    async (args) => {
      try {
        const result = await handleGetInvoiceStatus(
          args as GetInvoiceStatusInput,
          getContext(),
          getClient(),
        );
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (err: any) {
        return toToolError(err);
      }
    },
  );

  safeLogger.info("[mcp-read-tools] Registered 5 read tools successfully.");
}
