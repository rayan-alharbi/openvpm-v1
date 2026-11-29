"use client";

import * as React from "react";
import { useTranslation } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface ConfirmOptions {
  title: string;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button for actions that delete, revoke or overwrite. */
  destructive?: boolean;
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = React.createContext<ConfirmFn | null>(null);

interface PendingConfirm extends ConfirmOptions {
  resolve: (value: boolean) => void;
}

/**
 * Accessible, localized replacement for `window.confirm`. Mount once near the
 * root; call `const confirm = useConfirm()` then `if (!(await confirm({...})))`.
 */
export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const { locale, dir } = useTranslation();
  const isAr = locale === "ar";
  const [pending, setPending] = React.useState<PendingConfirm | null>(null);

  const confirm = React.useCallback<ConfirmFn>(
    (options) =>
      new Promise<boolean>((resolve) => {
        setPending((previous) => {
          // A new request supersedes an unanswered one.
          previous?.resolve(false);
          return { ...options, resolve };
        });
      }),
    [],
  );

  const settle = (value: boolean) => {
    setPending((current) => {
      current?.resolve(value);
      return null;
    });
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Dialog open={pending !== null} onOpenChange={(open) => !open && settle(false)}>
        <DialogContent className="sm:max-w-md" dir={dir} role="alertdialog">
          <DialogHeader>
            <DialogTitle className="text-base">{pending?.title}</DialogTitle>
            {pending?.description ? (
              <DialogDescription>{pending.description}</DialogDescription>
            ) : null}
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => settle(false)}>
              {pending?.cancelLabel ?? (isAr ? "إلغاء" : "Cancel")}
            </Button>
            <Button
              type="button"
              variant={pending?.destructive ? "destructive" : "default"}
              onClick={() => settle(true)}
              autoFocus
            >
              {pending?.confirmLabel ?? (isAr ? "تأكيد" : "Confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const confirm = React.useContext(ConfirmContext);
  if (confirm) return confirm;
  // Outside the provider (isolated tests, standalone pages) fall back to the
  // browser prompt so the guard still holds.
  return async (options) =>
    typeof window !== "undefined" &&
    window.confirm(
      [options.title, typeof options.description === "string" ? options.description : ""]
        .filter(Boolean)
        .join("\n\n"),
    );
}
