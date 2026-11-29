"use client";

import { useState } from "react";
import { KeyRound, ShieldCheck, ShieldOff } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useTranslation } from "@/lib/i18n";
import { SUPERVISOR_PIN_PATTERN } from "@/lib/pos/discount-policy";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface SupervisorPinDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Admins also see every supervisor's PIN status and can revoke PINs. */
  isAdmin: boolean;
  currentUserId?: string;
}

/**
 * Approval PINs for supervisors (admins and managers). Each supervisor sets
 * their own PIN after confirming their password, so nobody else ever knows
 * it. Admins can revoke a PIN, for example when a supervisor leaves.
 */
export function SupervisorPinDialog({
  open,
  onOpenChange,
  isAdmin,
  currentUserId,
}: SupervisorPinDialogProps) {
  const { locale, dir } = useTranslation();
  const isAr = locale === "ar";
  const utils = trpc.useUtils();

  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const approversQuery = trpc.pos.listApprovers.useQuery(undefined, {
    enabled: open,
  });
  const setPinMutation = trpc.pos.setMySupervisorPin.useMutation();
  const clearPinMutation = trpc.pos.clearSupervisorPin.useMutation();

  const me = approversQuery.data?.find((a) => a.id === currentUserId);

  const reset = () => {
    setPassword("");
    setPin("");
    setConfirmPin("");
    setError(null);
    setRevokingId(null);
  };

  const handleSave = async () => {
    setError(null);
    if (!password) {
      setError(isAr ? "أدخل كلمة مرور حسابك." : "Enter your account password.");
      return;
    }
    if (!SUPERVISOR_PIN_PATTERN.test(pin)) {
      setError(isAr ? "الرمز من 4 إلى 8 أرقام." : "The PIN must be 4 to 8 digits.");
      return;
    }
    if (pin !== confirmPin) {
      setError(isAr ? "الرمزان غير متطابقين." : "The PINs do not match.");
      return;
    }
    try {
      await setPinMutation.mutateAsync({ currentPassword: password, pin });
      await utils.pos.listApprovers.invalidate();
      toast.success(isAr ? "تم حفظ رمز الاعتماد." : "Approval PIN saved.");
      reset();
    } catch (err) {
      setPassword("");
      const code = (err as { data?: { code?: string } })?.data?.code;
      setError(
        code === "FORBIDDEN"
          ? isAr
            ? "كلمة المرور غير صحيحة."
            : "Your password is incorrect."
          : code === "TOO_MANY_REQUESTS"
            ? isAr
              ? "محاولات كثيرة. انتظر بضع دقائق ثم أعد المحاولة."
              : "Too many attempts. Wait a few minutes and try again."
            : isAr
              ? "تعذر حفظ الرمز."
              : "Could not save the PIN."
      );
    }
  };

  const handleRevoke = async (userId: string) => {
    try {
      await clearPinMutation.mutateAsync({ userId });
      await utils.pos.listApprovers.invalidate();
      toast.success(isAr ? "تم إلغاء رمز الاعتماد." : "Approval PIN revoked.");
    } catch {
      toast.error(isAr ? "تعذر إلغاء الرمز." : "Could not revoke the PIN.");
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md" dir={dir}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <KeyRound className="h-4 w-4 text-primary" />
            {isAr ? "رموز الاعتماد" : "Approval PINs"}
          </DialogTitle>
          <DialogDescription>
            {isAr
              ? "يُدخل المشرف رمزه بنفسه لاعتماد الخصومات والمبالغ المستردة التي تتجاوز حد الكاشير."
              : "A supervisor enters their own PIN to approve discounts and refunds over the cashier limit."}
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave();
          }}
        >
          <p className="text-sm font-semibold">
            {me?.hasPin
              ? isAr
                ? "تغيير رمزك"
                : "Change your PIN"
              : isAr
                ? "ضبط رمزك"
                : "Set your PIN"}
          </p>
          <div>
            <label htmlFor="pin-password" className="mb-1 block text-xs font-medium">
              {isAr ? "كلمة مرور حسابك" : "Your account password"}
            </label>
            <Input
              id="pin-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="pin-new" className="mb-1 block text-xs font-medium">
                {isAr ? "الرمز الجديد" : "New PIN"}
              </label>
              <Input
                id="pin-new"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
                className="text-center font-mono tracking-widest"
              />
            </div>
            <div>
              <label htmlFor="pin-confirm" className="mb-1 block text-xs font-medium">
                {isAr ? "تأكيد الرمز" : "Confirm PIN"}
              </label>
              <Input
                id="pin-confirm"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ""))}
                className="text-center font-mono tracking-widest"
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {isAr ? "من 4 إلى 8 أرقام. لا تشاركه مع أحد." : "4 to 8 digits. Do not share it."}
          </p>
          {error && (
            <p role="alert" className="text-xs font-medium text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={setPinMutation.isPending}>
              {setPinMutation.isPending
                ? isAr
                  ? "جارٍ الحفظ..."
                  : "Saving..."
                : isAr
                  ? "حفظ الرمز"
                  : "Save PIN"}
            </Button>
          </DialogFooter>
        </form>

        {isAdmin && (
          <section className="mt-2 border-t border-border pt-4" aria-labelledby="pin-status-heading">
            <h3 id="pin-status-heading" className="mb-2 text-sm font-semibold">
              {isAr ? "المشرفون" : "Supervisors"}
            </h3>
            {approversQuery.isLoading ? (
              <p className="text-xs text-muted-foreground">
                {isAr ? "جارٍ التحميل..." : "Loading..."}
              </p>
            ) : approversQuery.error ? (
              <div className="flex items-center gap-2">
                <p className="text-xs text-destructive">
                  {isAr ? "تعذر تحميل المشرفين." : "Could not load supervisors."}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() => void approversQuery.refetch()}
                >
                  {isAr ? "إعادة المحاولة" : "Retry"}
                </Button>
              </div>
            ) : (approversQuery.data ?? []).length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {isAr
                  ? "لا يوجد مديرون أو مشرفون في العيادة بعد."
                  : "There are no admins or managers in this clinic yet."}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {(approversQuery.data ?? []).map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm">{a.name}</p>
                      <p className="flex items-center gap-1 text-xs text-muted-foreground">
                        {a.hasPin ? (
                          <ShieldCheck className="h-3.5 w-3.5 text-success" />
                        ) : (
                          <ShieldOff className="h-3.5 w-3.5" />
                        )}
                        {a.hasPin
                          ? isAr
                            ? "الرمز مضبوط"
                            : "PIN set"
                          : isAr
                            ? "لا يوجد رمز"
                            : "No PIN"}
                      </p>
                    </div>
                    {a.hasPin &&
                      (revokingId === a.id ? (
                        <div className="flex shrink-0 gap-1">
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={clearPinMutation.isPending}
                            onClick={() => void handleRevoke(a.id)}
                          >
                            {isAr ? "تأكيد الإلغاء" : "Confirm revoke"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setRevokingId(null)}
                          >
                            {isAr ? "تراجع" : "Keep"}
                          </Button>
                        </div>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setRevokingId(a.id)}
                        >
                          {isAr ? "إلغاء الرمز" : "Revoke"}
                        </Button>
                      ))}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
