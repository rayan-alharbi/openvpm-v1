"use client";

import React from "react";
import {
  Tractor,
  PawPrint,
  Building2,
  Tag,
  Hash,
  MapPin,
  Info,
} from "lucide-react";
import { ReferenceMode } from "./types";
import {
  MOCK_BREEDERS,
  MOCK_HOLDINGS,
  MOCK_HERDS,
  MOCK_PATIENTS,
} from "./mock-data";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

interface ReferenceSelectorProps {
  mode: ReferenceMode;
  onModeChange: (mode: ReferenceMode) => void;
  clientId: string;
  onClientChange: (clientId: string) => void;
  holdingId?: string | null;
  onHoldingChange: (holdingId: string) => void;
  herdId?: string | null;
  onHerdChange: (herdId: string) => void;
  patientId?: string | null;
  onPatientChange: (patientId: string) => void;
  individualAnimalIds?: string[];
  onAddAnimalId?: (idStr: string) => void;
  onRemoveAnimalId?: (idStr: string) => void;
  readOnly?: boolean;
}

export function ReferenceSelector({
  mode,
  onModeChange,
  clientId,
  onClientChange,
  holdingId,
  onHoldingChange,
  herdId,
  onHerdChange,
  patientId,
  onPatientChange,
  individualAnimalIds = [],
  onAddAnimalId,
  onRemoveAnimalId,
  readOnly = false,
}: ReferenceSelectorProps) {
  const [newTagInput, setNewTagInput] = React.useState("");

  const filteredHoldings = MOCK_HOLDINGS.filter(
    (h) => h.clientId === clientId
  );

  const selectedHolding = MOCK_HOLDINGS.find((h) => h.id === holdingId);

  const filteredHerds = MOCK_HERDS.filter(
    (herd) =>
      herd.clientId === clientId &&
      (!holdingId || herd.holdingId === holdingId)
  );

  const selectedHerd = MOCK_HERDS.find((h) => h.id === herdId);

  const filteredPatients = MOCK_PATIENTS.filter(
    (p) => p.clientId === clientId
  );

  const selectedPatient = MOCK_PATIENTS.find((p) => p.id === patientId);

  const handleAddTag = (e: React.FormEvent) => {
    e.preventDefault();
    const tag = newTagInput.trim();
    if (tag && onAddAnimalId) {
      onAddAnimalId(tag);
      setNewTagInput("");
    }
  };

  return (
    <div className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-sm space-y-5">
      {/* Header and Mode Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border/60">
        <div>
          <h3 className="text-base font-semibold text-foreground">
            المرجع والمستفيد من الزيارة
          </h3>
          <p className="text-xs text-muted-foreground">
            تحديد نطاق الزيارة إما على مستوى القطيع/الحيازة أو حيوان فردي
          </p>
        </div>

        {/* Toggle Mode Button Group */}
        <div className="inline-flex p-1 rounded-lg bg-muted/60 border border-border/80 self-start sm:self-auto">
          <button
            type="button"
            disabled={readOnly}
            onClick={() => onModeChange("herd")}
            className={cn(
              "flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-all",
              mode === "herd"
                ? "bg-card text-foreground shadow-xs border border-border/50"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <Tractor className="h-3.5 w-3.5 text-emerald-600" />
            <span>قطيع / حيازة زراعية</span>
          </button>

          <button
            type="button"
            disabled={readOnly}
            onClick={() => onModeChange("individual")}
            className={cn(
              "flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-all",
              mode === "individual"
                ? "bg-card text-foreground shadow-xs border border-border/50"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <PawPrint className="h-3.5 w-3.5 text-blue-600" />
            <span>حيوان فردي (كشف خاص)</span>
          </button>
        </div>
      </div>

      {/* Common Client Selector */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className="block text-xs font-semibold text-foreground mb-1.5">
            المربي / العميل صاحب المنشأة *
          </label>
          <select
            disabled={readOnly}
            value={clientId}
            onChange={(e) => onClientChange(e.target.value)}
            className="w-full h-10 px-3 text-sm rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none"
          >
            {MOCK_BREEDERS.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.city} - {b.phone})
              </option>
            ))}
          </select>
        </div>

        {mode === "herd" ? (
          <div>
            <label className="block text-xs font-semibold text-foreground mb-1.5">
              الحيازة الزراعية / المزرعة (MEWA) *
            </label>
            <select
              disabled={readOnly}
              value={holdingId ?? ""}
              onChange={(e) => onHoldingChange(e.target.value)}
              className="w-full h-10 px-3 text-sm rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none"
            >
              <option value="">-- اختر الحيازة الميدانية --</option>
              {filteredHoldings.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name} [{h.holdingNumber}]
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div>
            <label className="block text-xs font-semibold text-foreground mb-1.5">
              الحيوان الفردي (ملف المريض) *
            </label>
            <select
              disabled={readOnly}
              value={patientId ?? ""}
              onChange={(e) => onPatientChange(e.target.value)}
              className="w-full h-10 px-3 text-sm rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none"
            >
              <option value="">-- اختر الحيوان المستهدف --</option>
              {filteredPatients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} - {p.breed} ({p.tagNumber})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Herd Mode Details */}
      {mode === "herd" && (
        <div className="space-y-4 pt-2">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-foreground mb-1.5">
                القطيع / الدفعة المشمولة بالزيارة *
              </label>
              <select
                disabled={readOnly}
                value={herdId ?? ""}
                onChange={(e) => onHerdChange(e.target.value)}
                className="w-full h-10 px-3 text-sm rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none"
              >
                <option value="">-- اختر القطيع --</option>
                {filteredHerds.map((herd) => (
                  <option key={herd.id} value={herd.id}>
                    {herd.name} (حجم القطيع: {herd.currentCount} رأس)
                  </option>
                ))}
              </select>
            </div>

            {/* Holding and Herd Quick Info Preview */}
            <div className="flex flex-col justify-end">
              {selectedHolding && (
                <div className="p-2.5 rounded-lg bg-muted/40 border border-border/70 text-xs flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-muted-foreground">
                    <MapPin className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span>
                      {selectedHolding.city}، {selectedHolding.region}
                    </span>
                  </div>
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {selectedHolding.holdingNumber}
                  </Badge>
                </div>
              )}
            </div>
          </div>

          {selectedHerd && (
            <div className="p-3 rounded-lg bg-emerald-50/50 border border-emerald-200/60 flex flex-wrap items-center justify-between gap-3 text-xs text-emerald-950">
              <div className="flex items-center gap-2">
                <Tractor className="h-4 w-4 text-emerald-600" />
                <span className="font-semibold">{selectedHerd.name}</span>
                <span className="text-emerald-700">({selectedHerd.speciesAr})</span>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-emerald-800">
                  إجمالي حجم القطيع المسجل:
                </span>
                <span className="font-bold text-sm text-emerald-900 font-mono">
                  {selectedHerd.currentCount} رأس
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Individual Mode Details */}
      {mode === "individual" && (
        <div className="space-y-4 pt-2">
          {selectedPatient && (
            <div className="p-3.5 rounded-lg bg-blue-50/50 border border-blue-200/60 flex flex-wrap items-center justify-between gap-3 text-xs text-blue-950">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <PawPrint className="h-4 w-4 text-blue-600" />
                  <span className="font-bold text-sm text-blue-900">
                    {selectedPatient.name}
                  </span>
                  <Badge variant="outline" className="bg-white text-blue-800">
                    {selectedPatient.breed} ({selectedPatient.age})
                  </Badge>
                </div>
                <div className="flex items-center gap-3 text-blue-700 font-mono text-[11px]">
                  <span>رقم الشريحة: {selectedPatient.microchip}</span>
                  <span>رقم التعريف: {selectedPatient.tagNumber}</span>
                </div>
              </div>

              <div className="text-end">
                <Badge variant="info">حالة فردية مشمولة برأس واحد</Badge>
              </div>
            </div>
          )}

          {/* Individual Tag IDs Management */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-foreground">
              أرقام الشرائح والوسوم التعريفية المحددة للحيوان
            </label>
            <div className="flex flex-wrap gap-1.5 items-center">
              {individualAnimalIds.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-secondary text-secondary-foreground text-xs font-mono"
                >
                  <Tag className="h-3 w-3 text-muted-foreground" />
                  <span>{tag}</span>
                  {!readOnly && onRemoveAnimalId && (
                    <button
                      type="button"
                      onClick={() => onRemoveAnimalId(tag)}
                      className="text-muted-foreground hover:text-destructive text-sm leading-none"
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}

              {!readOnly && onAddAnimalId && (
                <form
                  onSubmit={handleAddTag}
                  className="inline-flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={newTagInput}
                    onChange={(e) => setNewTagInput(e.target.value)}
                    placeholder="أدخل رقم وسم أو شريحة..."
                    className="h-8 px-2.5 text-xs rounded-md border border-input bg-background font-mono focus:ring-1 focus:ring-primary focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="h-8 px-2.5 text-xs rounded-md bg-muted text-foreground hover:bg-accent font-medium"
                  >
                    إضافة وسم
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
