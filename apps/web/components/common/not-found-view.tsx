"use client";

import * as React from "react";
import Link from "next/link";
import { Calendar, Home, SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BrandBadge } from "@/components/brand/paw-mark";
import { useOptionalLocale } from "@/lib/i18n";

export function NotFoundView() {
  const isAr = useOptionalLocale() === "ar";
  return (
    <main
      id="main-content"
      className="flex min-h-screen flex-col items-center justify-center bg-surface p-6"
    >
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-8 text-center shadow-elevated">
        <div className="mx-auto flex items-center justify-center">
          <BrandBadge className="h-9 w-9 shadow-sm" />
        </div>
        <div className="mx-auto mt-5 flex h-12 w-12 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 text-primary">
          <SearchX className="h-5 w-5" aria-hidden="true" />
        </div>
        <p className="mt-4 font-mono text-xs font-semibold tracking-widest text-primary tabular-data">
          404
        </p>
        <h1 className="mt-1 font-heading text-2xl font-semibold tracking-tight text-foreground">
          {isAr ? "الصفحة غير موجودة" : "Page not found"}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {isAr
            ? "ربما نُقلت هذه الصفحة، أو لم يعد الرابط متاحاً."
            : "This page may have moved, or the link may no longer be available."}
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <Button asChild className="gap-2">
            <Link href="/">
              <Home className="h-4 w-4" aria-hidden="true" />
              {isAr ? "الذهاب إلى لوحة التحكم" : "Go to Dashboard"}
            </Link>
          </Button>
          <Button variant="outline" asChild className="gap-2">
            <Link href="/schedule">
              <Calendar className="h-4 w-4" aria-hidden="true" />
              {isAr ? "فتح الجدول" : "Open Schedule"}
            </Link>
          </Button>
        </div>
      </div>
    </main>
  );
}
