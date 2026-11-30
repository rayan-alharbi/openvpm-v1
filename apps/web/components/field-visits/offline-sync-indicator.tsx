"use client";

import React, { useState } from "react";
import {
  Wifi,
  WifiOff,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  CloudOff,
  Cloud,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/utils";

interface OfflineSyncIndicatorProps {
  isOffline: boolean;
  onToggleOffline?: () => void;
  pendingDraftCount: number;
  onManualSync: () => Promise<void> | void;
  isSyncing?: boolean;
  hasConflict?: boolean;
  onResolveConflict?: () => void;
}

export function OfflineSyncIndicator({
  isOffline,
  onToggleOffline,
  pendingDraftCount,
  onManualSync,
  isSyncing = false,
  hasConflict = false,
  onResolveConflict,
}: OfflineSyncIndicatorProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const [syncSuccessToast, setSyncSuccessToast] = useState(false);

  const handleSyncClick = async () => {
    try {
      await onManualSync();
      setSyncSuccessToast(true);
      setTimeout(() => setSyncSuccessToast(false), 3000);
    } catch {
      // Handled by parent or toast
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2.5">
      {/* Online / Offline Status Badge */}
      <div
        className={cn(
          "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors",
          isOffline
            ? "bg-warning-subtle text-warning-subtle-foreground border-warning/30"
            : "bg-success-subtle text-success-subtle-foreground border-success/30"
        )}
      >
        {isOffline ? (
          <>
            <WifiOff className="h-3.5 w-3.5 text-warning animate-pulse" />
            <span>{isAr ? "وضع العمل الميداني (أوفلاين)" : "Field Offline Mode"}</span>
          </>
        ) : (
          <>
            <Wifi className="h-3.5 w-3.5 text-success" />
            <span>{isAr ? "متصل بالنظام السحابي" : "Cloud Connected"}</span>
          </>
        )}
      </div>

      {/* Pending Drafts Count */}
      {pendingDraftCount > 0 && (
        <Badge variant="warning" className="text-xs h-7 gap-1 px-2.5">
          <CloudOff className="h-3 w-3" />
          <span>
            {pendingDraftCount}{" "}
            {isAr ? "مسودة محلية بانتظار المزامنة" : "local drafts pending sync"}
          </span>
        </Badge>
      )}

      {/* Manual Sync Button */}
      <Button
        type="button"
        variant="outline"
        size="sm"
        // Syncing needs the network: in offline mode the request can only fail.
        disabled={isSyncing || pendingDraftCount === 0 || isOffline}
        title={
          isOffline
            ? isAr
              ? "عُد للاتصال أولاً لمزامنة المسودات"
              : "Go back online to sync drafts"
            : undefined
        }
        onClick={handleSyncClick}
        className={cn(
          "h-8 px-3 text-xs gap-1.5 font-medium",
          pendingDraftCount > 0 && !isOffline
            ? "bg-primary text-primary-foreground border-primary hover:bg-primary/90"
            : ""
        )}
      >
        <RefreshCw
          className={cn("h-3.5 w-3.5", isSyncing && "animate-spin")}
        />
        <span>
          {isSyncing
            ? isAr ? "جارٍ المزامنة..." : "Syncing..."
            : isAr ? "مزامنة يدوية" : "Sync Now"}
        </span>
      </Button>

      {/* Offline simulation toggle */}
      {onToggleOffline && (
        <button
          type="button"
          onClick={onToggleOffline}
          className="text-[11px] text-muted-foreground hover:text-foreground underline underline-offset-2 px-1"
        >
          {isOffline
            ? isAr ? "محاكاة العودة للاتصال" : "Simulate Online"
            : isAr ? "محاكاة انقطاع الشبكة" : "Simulate Offline"}
        </button>
      )}

      {/* Conflict Badge */}
      {hasConflict && onResolveConflict && (
        <button
          type="button"
          onClick={onResolveConflict}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-destructive-subtle text-destructive text-xs font-bold border border-destructive/30 hover:bg-destructive/15"
        >
          <AlertTriangle className="h-3.5 w-3.5 text-destructive" />
          <span>
            {isAr
              ? "تعارض في المزامنة: انقر لإعادة تحميل نسخة الخادم"
              : "Sync conflict: click to reload the server copy"}
          </span>
        </button>
      )}

      {/* Success Notification */}
      {syncSuccessToast && (
        <div
          role="status"
          className="inline-flex items-center gap-1 text-xs text-success bg-success-subtle px-2.5 py-1 rounded-md border border-success/30 animate-in fade-in-50"
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          <span>{isAr ? "تمت المزامنة بنجاح!" : "Synced successfully!"}</span>
        </div>
      )}
    </div>
  );
}
