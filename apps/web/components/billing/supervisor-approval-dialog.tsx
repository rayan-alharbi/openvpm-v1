"use client";

import { useEffect, useState } from "react";
import { AlertCircle, Loader2, ShieldAlert } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useTranslation } from "@/lib/i18n";
import { SUPERVISOR_PIN_PATTERN } from "@/lib/pos/discount-policy";
import {
  SUPERVISOR_APPROVAL_RATE_LIMITED,
  SUPERVISOR_APPROVAL_REJECTED,
  supervisorApprovalReason,
} from "@/lib/pos/supervisor-approval-errors";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export interface SupervisorApprovalInput {
  supervisorId: string;
  supervisorPin: string;
}

type Translate = (path: string) => string;

/**
 * The message for a failed approval: a wrong PIN or a non-approver, or too
 * many attempts. Anything else is the caller's to explain, so this returns
 * null and the error's own message is shown.
 */
export function approvalErrorMessage(error: unknown, t: Translate): string | null {
  const reason = supervisorApprovalReason(error);
  const code =
    (error as { data?: { code?: string } } | null)?.data?.code ??
    (error as { code?: unknown } | null)?.code;
  if (reason === SUPERVISOR_APPROVAL_RATE_LIMITED || code === "TOO_MANY_REQUESTS") {
    return t("billing.supervisorApproval.rateLimited");
  }
  if (reason === SUPERVISOR_APPROVAL_REJECTED) {
    return t("billing.supervisorApproval.rejected");
  }
  return null;
}

export interface SupervisorApprovalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Why approval is needed, shown at the top of the dialog. */
  message: string;
  /**
   * Resends the action with the approval. Throw to keep the dialog open
   * with the error shown; resolve once the action is done or handed back.
   */
  onApprove: (approval: SupervisorApprovalInput) => Promise<void>;
}

/**
 * Asks an admin or manager to approve an over-limit billing action with
 * their own PIN. The server verifies the PIN; this only collects it.
 */
export function SupervisorApprovalDialog({
  open,
  onOpenChange,
  message,
  onApprove,
}: SupervisorApprovalDialogProps) {
  const { t } = useTranslation();
  const [supervisorId, setSupervisorId] = useState("");
  const [supervisorPin, setSupervisorPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const approversQuery = trpc.saudiBilling.listApprovers.useQuery(undefined, {
    enabled: open,
    staleTime: 60_000,
  });
  const approvers = (approversQuery.data ?? []).filter((a) => a.hasPin);

  // Start clean every time the prompt opens; never keep a PIN around.
  useEffect(() => {
    if (open) {
      setSupervisorId("");
      setSupervisorPin("");
      setError(null);
    }
  }, [open]);

  const handleOpenChange = (next: boolean) => {
    if (!next && submitting) return;
    if (!next) setSupervisorPin("");
    onOpenChange(next);
  };

  const roleLabel = (role: string) =>
    role === "admin"
      ? t("billing.supervisorApproval.roleAdmin")
      : role === "manager"
        ? t("billing.supervisorApproval.roleManager")
        : role;

  const handleApprove = async () => {
    if (!approvers.some((a) => a.id === supervisorId)) {
      setError(t("billing.supervisorApproval.chooseSupervisorError"));
      return;
    }
    if (!SUPERVISOR_PIN_PATTERN.test(supervisorPin)) {
      setError(t("billing.supervisorApproval.pinFormatError"));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onApprove({ supervisorId, supervisorPin });
    } catch (err) {
      setError(
        approvalErrorMessage(err, t) ??
          ((err as Error)?.message || t("billing.supervisorApproval.rejected")),
      );
    } finally {
      // A PIN is entered fresh for every attempt.
      setSupervisorPin("");
      setSubmitting(false);
    }
  };

  const canApprove = !submitting && approvers.length > 0;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md border-border bg-card p-6 text-start">
        <DialogHeader className="space-y-1">
          <DialogTitle className="flex items-center gap-2 text-lg font-bold font-heading">
            <ShieldAlert className="h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
            {t("billing.supervisorApproval.title")}
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            {message}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 rounded-lg border border-warning/30 bg-warning-subtle p-3">
          {approversQuery.isLoading ? (
            <p className="text-xs text-muted-foreground">
              {t("billing.supervisorApproval.loading")}
            </p>
          ) : approversQuery.error ? (
            <div className="flex items-center gap-2">
              <p className="text-xs text-destructive">
                {t("billing.supervisorApproval.loadError")}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => void approversQuery.refetch()}
              >
                {t("common.retry")}
              </Button>
            </div>
          ) : approvers.length === 0 ? (
            <p className="text-xs text-warning-subtle-foreground">
              {t("billing.supervisorApproval.noApprovers")}
            </p>
          ) : (
            <>
              <div>
                <label
                  htmlFor="billing-approver"
                  className="mb-1 block text-xs font-semibold text-foreground"
                >
                  {t("billing.supervisorApproval.supervisorLabel")}
                </label>
                <select
                  id="billing-approver"
                  value={supervisorId}
                  disabled={submitting}
                  onChange={(e) => {
                    setSupervisorId(e.target.value);
                    setError(null);
                  }}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="">{t("billing.supervisorApproval.choosePlaceholder")}</option>
                  {approvers.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({roleLabel(a.role)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="billing-approver-pin"
                  className="mb-1 block text-xs font-semibold text-foreground"
                >
                  {t("billing.supervisorApproval.pinLabel")}
                </label>
                <Input
                  id="billing-approver-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  dir="ltr"
                  maxLength={8}
                  value={supervisorPin}
                  disabled={submitting}
                  aria-describedby="billing-approver-pin-hint"
                  aria-invalid={error !== null}
                  onChange={(e) => {
                    setSupervisorPin(e.target.value.replace(/\D/g, ""));
                    setError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && canApprove) {
                      e.preventDefault();
                      void handleApprove();
                    }
                  }}
                  className="h-10 text-center font-mono text-base tracking-widest"
                />
                <p
                  id="billing-approver-pin-hint"
                  className="mt-1 text-[11px] text-warning-subtle-foreground/90"
                >
                  {t("billing.supervisorApproval.pinHint")}
                </p>
              </div>
            </>
          )}
        </div>

        {error && (
          <p role="alert" className="flex items-center gap-1 text-xs font-medium text-destructive">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {error}
          </p>
        )}

        <DialogFooter className="gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => handleOpenChange(false)}
            disabled={submitting}
          >
            {t("billing.supervisorApproval.cancel")}
          </Button>
          <Button type="button" onClick={() => void handleApprove()} disabled={!canApprove}>
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                {t("billing.supervisorApproval.approving")}
              </>
            ) : (
              t("billing.supervisorApproval.approve")
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
