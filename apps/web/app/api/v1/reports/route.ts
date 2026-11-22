import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@openpims/db/client";
import { inventoryLocations, locations } from "@openpims/db";
import { authenticateApiKey } from "@/lib/api-auth";
import { withTenant } from "@/lib/tenant-db";
import {
  apiError,
  badRequest,
  withErrorHandling,
} from "@/lib/compat/shared/errors";
import { isUuid } from "@/lib/compat/shared/validation";
import { assertActivePractice } from "@/lib/compat/shared/active-practice";
import { toApiReportResponse, type ReportInput } from "@/lib/compat/openvpm";
import { generateFinancialReport } from "@/lib/billing/saudi-financial-reports";
import { getInventoryValuationReport } from "@/lib/reports/inventory-reports";
import { generateFieldVisitsReport } from "@/lib/reports/field-visits-reports";
import { getCurrentRiyadhDateString } from "@/lib/inventory";

export const dynamic = "force-dynamic";

const VALID_REPORT_TYPES = ["financial", "inventory", "field-visits"] as const;
type ReportType = (typeof VALID_REPORT_TYPES)[number];

async function authReportsRead(req: Request) {
  let auth = await authenticateApiKey(req, "reports:read");
  if (!auth.ok && auth.response.status === 403) {
    const fallbackBilling = await authenticateApiKey(req, "billing:read");
    if (fallbackBilling.ok) auth = fallbackBilling;
    else {
      const fallbackInventory = await authenticateApiKey(req, "inventory:read");
      if (fallbackInventory.ok) auth = fallbackInventory;
    }
  }
  return auth;
}

function normalizeDateInput(value: string | null, defaultDate: string): string {
  if (!value || !value.trim()) return defaultDate;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  // If ISO string, extract YYYY-MM-DD
  const parsed = new Date(trimmed);
  if (!isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return trimmed;
}

// GET /api/v1/reports — authorized financial, inventory, and field-visit reports
export async function GET(req: Request) {
  const auth = await authReportsRead(req);
  if (!auth.ok) return auth.response;

  return withErrorHandling(async () => {
    const { searchParams } = new URL(req.url);

    const typeParam = searchParams.get("type")?.trim().toLowerCase();
    if (typeParam && !VALID_REPORT_TYPES.includes(typeParam as ReportType)) {
      return badRequest(
        `Invalid report type: '${typeParam}'. Allowed types: 'financial', 'inventory', 'field-visits'`,
      );
    }
    const reportType = (typeParam as ReportType) || undefined;

    const todayYmd = getCurrentRiyadhDateString();
    const rawFrom = searchParams.get("from");
    const rawTo = searchParams.get("to");

    const startDate = normalizeDateInput(rawFrom, todayYmd);
    const endDate = normalizeDateInput(rawTo, startDate);

    // Validate date format
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      return badRequest(`Invalid 'from' date format: ${rawFrom}`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return badRequest(`Invalid 'to' date format: ${rawTo}`);
    }
    if (startDate > endDate) {
      return badRequest("'from' date must be before or equal to 'to' date");
    }

    const branchId = searchParams.get("branch_id")?.trim() || undefined;
    if (branchId && !isUuid(branchId)) {
      return apiError("branch_id must be a valid UUID", 400);
    }

    return withTenant(db, auth.ctx.practiceId, async (tx) => {
      const activePractice = await assertActivePractice(
        tx,
        auth.ctx.practiceId,
      );
      if (!activePractice.ok) return activePractice.response;

      // Strict branch isolation check
      let branchBelongsToPractice = true;
      if (branchId) {
        const [invLoc] = await tx
          .select({ id: inventoryLocations.id })
          .from(inventoryLocations)
          .where(
            and(
              eq(inventoryLocations.id, branchId),
              eq(inventoryLocations.practiceId, auth.ctx.practiceId),
              isNull(inventoryLocations.deletedAt),
            ),
          )
          .limit(1);

        if (!invLoc) {
          const [clinicLoc] = await tx
            .select({ id: locations.id })
            .from(locations)
            .where(
              and(
                eq(locations.id, branchId),
                eq(locations.practiceId, auth.ctx.practiceId),
                isNull(locations.deletedAt),
              ),
            )
            .limit(1);

          if (!clinicLoc) {
            branchBelongsToPractice = false;
          }
        }
      }

      // Default baseline metrics
      const reportInput: ReportInput = {
        startDate,
        endDate,
        financial: {
          totalRevenue: 0,
          totalInvoiced: 0,
          totalCollected: 0,
          totalTax: 0,
          totalOutstanding: 0,
          invoiceCount: 0,
        },
        inventory: {
          totalValuation: 0,
          totalItemsCount: 0,
          totalBatchesCount: 0,
          lowStockItemsCount: 0,
          expiredItemsCount: 0,
        },
        fieldVisits: {
          totalVisits: 0,
          completedVisits: 0,
          cancelledVisits: 0,
          scheduledVisits: 0,
          totalHeadsCovered: 0,
          averageHeadsPerVisit: 0,
        },
      };

      // If branch does not belong to this practice, return zeroed metrics (isolated)
      if (!branchBelongsToPractice) {
        return NextResponse.json({
          data: toApiReportResponse(reportInput),
        });
      }

      // 1. Financial Report
      if (!reportType || reportType === "financial") {
        try {
          const financialResult: any = await generateFinancialReport(tx, {
            practiceId: auth.ctx.practiceId,
            startDate,
            endDate,
            branchId: branchId ?? undefined,
            rejectMixedCurrency: false,
          });

          reportInput.financial = {
            totalRevenue:
              parseFloat(
                financialResult.financialSummary?.totalCollectedPaymentsSar ??
                  financialResult.netReceiptsSar ??
                  "0",
              ) || 0,
            totalInvoiced:
              parseFloat(
                financialResult.financialSummary?.totalNetInvoicedSar ??
                  financialResult.salesTotalSar ??
                  "0",
              ) || 0,
            totalCollected:
              parseFloat(
                financialResult.financialSummary?.totalCollectedPaymentsSar ??
                  financialResult.grossReceiptsSar ??
                  "0",
              ) || 0,
            totalTax:
              parseFloat(
                financialResult.financialSummary?.totalTaxSar ??
                  financialResult.salesTaxSar ??
                  "0",
              ) || 0,
            totalOutstanding:
              parseFloat(
                financialResult.financialSummary?.outstandingBalanceSar ??
                  financialResult.outstandingBalanceSar ??
                  "0",
              ) || 0,
            invoiceCount:
              financialResult.financialSummary?.invoiceCount ??
              financialResult.emittedSales?.invoiceCount ??
              0,
          };
        } catch (e) {
          console.error("[api/v1/reports] financial report calculation error:", e);
        }
      }

      // 2. Inventory Report
      if (!reportType || reportType === "inventory") {
        try {
          const inventoryResult = await getInventoryValuationReport(tx, {
            practiceId: auth.ctx.practiceId,
            locationId: branchId ?? undefined,
            startDate,
            endDate,
          });

          reportInput.inventory = {
            totalValuation:
              (inventoryResult as any).totalValuationSar ??
              inventoryResult.totalValuation ??
              0,
            totalItemsCount:
              (inventoryResult as any).totalItems ??
              inventoryResult.totalUnits ??
              0,
            totalBatchesCount:
              (inventoryResult as any).totalBatches ??
              inventoryResult.totalBatchesCount ??
              0,
            lowStockItemsCount: (inventoryResult as any).lowStockItems ?? 0,
            expiredItemsCount: (inventoryResult as any).expiredBatches ?? 0,
          };
        } catch (e) {
          console.error("[api/v1/reports] inventory report calculation error:", e);
        }
      }

      // 3. Field Visits Report
      if (!reportType || reportType === "field-visits") {
        try {
          const visitsResult: any = await generateFieldVisitsReport(tx, {
            practiceId: auth.ctx.practiceId,
            locationId: branchId ?? undefined,
            startDate,
            endDate,
          });

          const summary = visitsResult.summary ?? {};
          const headCount = visitsResult.headCount ?? {};
          reportInput.fieldVisits = {
            totalVisits: summary.totalVisits ?? summary.visitCount ?? 0,
            completedVisits: summary.completedVisits ?? 0,
            cancelledVisits: summary.cancelledVisits ?? 0,
            scheduledVisits: summary.scheduledVisits ?? 0,
            totalHeadsCovered:
              summary.totalHeadsCovered ?? headCount.totalHeadCountCovered ?? 0,
            averageHeadsPerVisit:
              summary.averageHeadsPerVisit ?? headCount.averageHeadsPerVisit ?? 0,
          };
        } catch (e) {
          console.error("[api/v1/reports] field-visits report calculation error:", e);
        }
      }

      const reportResponse = toApiReportResponse(reportInput);

      return NextResponse.json({
        data: reportResponse,
      });
    });
  }, req);
}
