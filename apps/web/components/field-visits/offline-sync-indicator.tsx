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
            ? "bg-amber-50 text-amber-900 border-amber-300"
            : "bg-emerald-50 text-emerald-900 border-emerald-300"
        )}
      >
        {isOffline ? (
          <>
            <WifiOff className="h-3.5 w-3.5 text-amber-600 animate-pulse" />
            <span>وضع العمل الميداني (أوفلاين)</span>
          </>
        ) : (
          <>
            <Wifi className="h-3.5 w-3.5 text-emerald-600" />
            <span>متصل بالنظام السحابي</span>
          </>
        )}
      </div>

      {/* Pending Drafts Count */}
      {pendingDraftCount > 0 && (
        <Badge variant="warning" className="text-xs h-7 gap-1 px-2.5">
          <CloudOff className="h-3 w-3" />
          <span>{pendingDraftCount} مسودة محلية بانتظار المزامنة</span>
        </Badge>
      )}

      {/* Manual Sync Button */}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={isSyncing || (isOffline && pendingDraftCount === 0)}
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
        <span>{isSyncing ? "جارٍ المزامنة..." : "مزامنة يدوية"}</span>
      </Button>

      {/* Offline simulation toggle */}
      {onToggleOffline && (
        <button
          type="button"
          onClick={onToggleOffline}
          className="text-[11px] text-muted-foreground hover:text-foreground underline underline-offset-2 px-1"
        >
          {isOffline ? "محاكاة العودة للاتصال" : "محاكاة انقطاع الشبكة"}
        </button>
      )}

      {/* Conflict Badge */}
      {hasConflict && onResolveConflict && (
        <button
          type="button"
          onClick={onResolveConflict}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-red-100 text-red-900 text-xs font-bold border border-red-300 hover:bg-red-200"
        >
          <AlertTriangle className="h-3.5 w-3.5 text-red-600" />
          <span>يوجد تعارض في التزامن (انقر للحل)</span>
        </button>
      )}

      {/* Success Notification */}
      {syncSuccessToast && (
        <div className="inline-flex items-center gap-1 text-xs text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-md border border-emerald-200 animate-in fade-in-50">
          <CheckCircle2 className="h-3.5 w-3.5" />
          <span>تمت المزامنة بنجاح!</span>
        </div>
      )}
    </div>
  );
}
