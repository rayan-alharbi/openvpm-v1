"use client";

import { Suspense } from "react";
import { FieldVisitsView } from "@/components/field-visits/field-visits-view";

function FieldVisitsLoading() {
  return (
    <div className="space-y-6 animate-pulse p-4" dir="rtl">
      <div className="h-14 bg-muted/60 rounded-xl" />
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 h-96 bg-muted/40 rounded-xl" />
        <div className="lg:col-span-8 space-y-4">
          <div className="h-32 bg-muted/50 rounded-xl" />
          <div className="h-64 bg-muted/30 rounded-xl" />
          <div className="h-48 bg-muted/40 rounded-xl" />
        </div>
      </div>
    </div>
  );
}

export default function FieldVisitsPage() {
  return (
    <Suspense fallback={<FieldVisitsLoading />}>
      <FieldVisitsView />
    </Suspense>
  );
}
