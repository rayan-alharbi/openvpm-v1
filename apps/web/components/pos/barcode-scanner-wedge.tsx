"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";
import { ScanBarcode, Keyboard, Volume2, VolumeX, CheckCircle2, AlertCircle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useTranslation } from "@/lib/i18n";

export interface BarcodeScannerWedgeProps {
  onScan: (barcode: string) => void;
  autoFocus?: boolean;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  enableAudioFeedback?: boolean;
}

/**
 * High-performance Keyboard Wedge Barcode Scanner component.
 *
 * Detects rapid keystroke bursts (< 50ms interval) terminated by Enter
 * typical of physical laser/CCD handheld USB & Bluetooth barcode scanners.
 * Also provides an explicit autofocus input for manual entry or fixed scanners.
 */
export function BarcodeScannerWedge({
  onScan,
  autoFocus = true,
  disabled = false,
  placeholder,
  className = "",
  enableAudioFeedback = true,
}: BarcodeScannerWedgeProps) {
  const { locale, dir } = useTranslation();
  const isAr = locale === "ar";
  const resolvedPlaceholder =
    placeholder ??
    (isAr
      ? "امسح الباركود بجهاز القارئ أو أدخل الرمز يدوياً... [Enter]"
      : "Scan a barcode or type the code... [Enter]");
  const [manualInput, setManualInput] = useState("");
  const [lastScanned, setLastScanned] = useState<string | null>(null);
  const [scanStatus, setScanStatus] = useState<"idle" | "success" | "error">("idle");
  const [soundEnabled, setSoundEnabled] = useState(enableAudioFeedback);
  const inputRef = useRef<HTMLInputElement>(null);

  // Buffer state for hardware wedge scanner detection
  const bufferRef = useRef<string>("");
  const lastKeyTimeRef = useRef<number>(0);
  const statusTimerRef = useRef<NodeJS.Timeout | null>(null);

  // Play synthetic POS confirmation beep
  const playBeep = useCallback((success: boolean = true) => {
    if (!soundEnabled || typeof window === "undefined") return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(success ? 1760 : 330, ctx.currentTime); // High pitch for success, low for error
      if (!success) {
        osc.frequency.setValueAtTime(220, ctx.currentTime + 0.08);
      }

      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (success ? 0.09 : 0.2));

      osc.connect(gain);
      gain.connect(ctx.destination);
      // Release the context after the beep: browsers cap live AudioContexts,
      // so leaking one per scan silenced the beep after a few dozen scans.
      osc.onended = () => {
        void ctx.close().catch(() => undefined);
      };
      osc.start();
      osc.stop(ctx.currentTime + (success ? 0.1 : 0.22));
    } catch {
      // AudioContext may be restricted by browser autoplay policy before user gesture
    }
  }, [soundEnabled]);

  const triggerScan = useCallback((code: string) => {
    const trimmed = code.trim();
    if (!trimmed) return;

    setLastScanned(trimmed);
    setScanStatus("success");
    playBeep(true);
    onScan(trimmed);

    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    statusTimerRef.current = setTimeout(() => {
      setScanStatus("idle");
    }, 2500);
  }, [onScan, playBeep]);

  // Global keyboard wedge listener for physical barcode scanners
  useEffect(() => {
    if (disabled) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const now = Date.now();
      const timeSinceLastKey = now - lastKeyTimeRef.current;
      lastKeyTimeRef.current = now;

      // Check if user is typing in a modal, textarea or other input
      const target = e.target as HTMLElement | null;
      const isInsideOtherInput =
        target &&
        target !== inputRef.current &&
        (target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable ||
          (target.tagName === "INPUT" && (target as HTMLInputElement).type !== "button"));

      // Keys typed into the scanner field itself (by hand or by the scanner)
      // are submitted by its form with the whole value. Buffering them here too
      // scanned only the fast tail of a code typed with a pause ("ABC…DEF" -> "DEF").
      if (target && target === inputRef.current) {
        bufferRef.current = "";
        return;
      }

      // Scanner keystroke timing: Hardware scanners output characters with ~5ms - 45ms gap.
      // If typing speed is fast (< 55ms) or buffer is already rolling, capture into wedge buffer.
      // Fast typing in another field (walk-in name, cash tendered, supervisor PIN)
      // must not be hijacked as a scan, nor have its Enter swallowed.
      if (isInsideOtherInput) {
        bufferRef.current = "";
        return;
      }

      if (e.key === "Enter") {
        if (bufferRef.current.length >= 3) {
          // Trigger scanned barcode
          const barcode = bufferRef.current;
          bufferRef.current = "";
          e.preventDefault();
          e.stopPropagation();
          triggerScan(barcode);
          if (inputRef.current) {
            inputRef.current.value = "";
            setManualInput("");
          }
          return;
        }
        bufferRef.current = "";
      } else if (e.key.length === 1) {
        // Printable ASCII character
        if (timeSinceLastKey > 90) {
          // Reset buffer if delay exceeds threshold
          bufferRef.current = e.key;
        } else {
          bufferRef.current += e.key;
        }

        // If buffer has accumulated enough chars rapidly while focused on non-text elements,
        // intercept to prevent random focus changes
        if (bufferRef.current.length >= 4 && !isInsideOtherInput) {
          // Actively scanning via wedge
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [disabled, triggerScan]);

  // Clear the status timer on unmount only. Clearing it whenever the listener
  // re-subscribed (every cart change gives a new onScan) left the green
  // "scanned" state stuck on after the first scan.
  useEffect(() => {
    return () => {
      if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    };
  }, []);

  // Autofocus input
  useEffect(() => {
    if (autoFocus && inputRef.current) {
      inputRef.current.focus();
    }
  }, [autoFocus]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (manualInput.trim()) {
      triggerScan(manualInput.trim());
      setManualInput("");
      if (inputRef.current) {
        inputRef.current.focus();
      }
    }
  };

  return (
    <div
      className={`relative flex flex-col sm:flex-row items-stretch sm:items-center gap-2 p-2.5 rounded-lg border bg-card/60 shadow-sm transition-colors ${
        scanStatus === "success"
          ? "border-emerald-500 bg-emerald-50/20 dark:bg-emerald-950/20"
          : "border-border"
      } ${className}`}
      dir={dir}
    >
      <div className="flex items-center gap-2 text-muted-foreground shrink-0">
        <div
          className={`p-1.5 rounded-md transition-colors ${
            scanStatus === "success"
              ? "bg-emerald-600 text-white"
              : "bg-muted text-foreground"
          }`}
          title={isAr ? "ماسح الباركود متصل وجاهز" : "Barcode scanner ready"}
        >
          <ScanBarcode className="h-5 w-5" />
        </div>
        <span className="text-xs font-medium hidden md:inline-block">
          {isAr ? "القارئ الآلي" : "Scanner"}
        </span>
      </div>

      <form onSubmit={handleManualSubmit} className="relative flex-1 flex items-center gap-1.5">
        <div className="relative flex-1">
          <Input
            ref={inputRef}
            type="text"
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
            disabled={disabled}
            placeholder={resolvedPlaceholder}
            aria-label={isAr ? "الباركود أو رمز الصنف" : "Barcode or item code"}
            className="pe-9 ps-3 h-9 text-sm font-mono tracking-wide placeholder:font-sans placeholder:tracking-normal focus-visible:ring-emerald-500"
            autoComplete="off"
            spellCheck="false"
          />
          <Keyboard className="absolute end-2.5 top-2.5 h-4 w-4 text-muted-foreground pointer-events-none" />
        </div>

        <Button
          type="submit"
          size="sm"
          variant="secondary"
          disabled={disabled || !manualInput.trim()}
          className="h-9 px-3 text-xs shrink-0"
        >
          {isAr ? "إضافة" : "Add"}
        </Button>
      </form>

      <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
        <span role="status" aria-live="polite">
          {scanStatus === "success" && lastScanned && (
            <Badge
              variant="outline"
              className="bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/50 dark:text-emerald-300 text-[11px] py-0.5 px-2 flex items-center gap-1 animate-in fade-in"
            >
              <CheckCircle2 className="h-3 w-3 text-emerald-600" />
              <span className="sr-only">{isAr ? "تم المسح:" : "Scanned:"}</span>
              <span className="font-mono">{lastScanned}</span>
            </Badge>
          )}
        </span>

        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="h-8 w-8 text-muted-foreground hover:text-foreground"
          onClick={() => setSoundEnabled((prev) => !prev)}
          title={
            soundEnabled
              ? isAr
                ? "كتم صوت التنبيه"
                : "Mute scan beep"
              : isAr
                ? "تفعيل صوت المسح"
                : "Turn on scan beep"
          }
          aria-label={
            soundEnabled
              ? isAr
                ? "كتم صوت التنبيه"
                : "Mute scan beep"
              : isAr
                ? "تفعيل صوت المسح"
                : "Turn on scan beep"
          }
          aria-pressed={soundEnabled}
        >
          {soundEnabled ? (
            <Volume2 className="h-4 w-4" />
          ) : (
            <VolumeX className="h-4 w-4 text-muted-foreground/60" />
          )}
        </Button>
      </div>
    </div>
  );
}
