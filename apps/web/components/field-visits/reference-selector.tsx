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
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Select } from "@/components/ui/select";

export interface ReferenceClientOption {
  id: string;
  name: string;
  phone?: string | null;
  city?: string | null;
  region?: string | null;
}

export interface ReferenceHoldingOption {
  id: string;
  clientId: string;
  name: string;
  holdingNumber?: string | null;
  city?: string | null;
  region?: string | null;
}

export interface ReferenceHerdOption {
  id: string;
  holdingId?: string | null;
  clientId: string;
  name: string;
  species: string;
  speciesAr?: string;
  currentCount: number;
}

export interface ReferencePatientOption {
  id: string;
  clientId: string;
  name: string;
  species?: string | null;
  breed?: string | null;
  age?: string | null;
  microchip?: string | null;
  tagNumber?: string | null;
}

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
  clients?: ReferenceClientOption[];
  holdings?: ReferenceHoldingOption[];
  herds?: ReferenceHerdOption[];
  patients?: ReferencePatientOption[];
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
  clients = [],
  holdings = [],
  herds = [],
  patients = [],
  readOnly = false,
}: ReferenceSelectorProps) {
  const [newTagInput, setNewTagInput] = React.useState("");

  const filteredHoldings = holdings.filter(
    (h) => h.clientId === clientId
  );

  const selectedHolding = holdings.find((h) => h.id === holdingId);

  const filteredHerds = herds.filter(
    (herd) =>
      herd.clientId === clientId &&
      (!holdingId || herd.holdingId === holdingId)
  );

  const selectedHerd = herds.find((h) => h.id === herdId);

  const filteredPatients = patients.filter(
    (p) => p.clientId === clientId
  );

  const selectedPatient = patients.find((p) => p.id === patientId);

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
            <Tractor className="h-3.5 w-3.5 text-success" />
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
            <PawPrint className="h-3.5 w-3.5 text-info" />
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
          <Select
            disabled={readOnly}
            value={clientId}
            onChange={(e) => onClientChange(e.target.value)}
          >
            <option value="">-- اختر المربي / العميل --</option>
            {clients.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
                {b.city || b.phone
                  ? ` (${[b.city, b.phone].filter(Boolean).join(" - ")})`
                  : ""}
              </option>
            ))}
          </Select>
        </div>

        {mode === "herd" ? (
          <div>
            <label className="block text-xs font-semibold text-foreground mb-1.5">
              الحيازة الزراعية / المزرعة (MEWA) *
            </label>
            <Select
              disabled={readOnly}
              value={holdingId ?? ""}
              onChange={(e) => onHoldingChange(e.target.value)}
            >
              <option value="">-- اختر الحيازة الميدانية --</option>
              {filteredHoldings.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                  {h.holdingNumber ? ` [${h.holdingNumber}]` : ""}
                </option>
              ))}
            </Select>
          </div>
        ) : (
          <div>
            <label className="block text-xs font-semibold text-foreground mb-1.5">
              الحيوان الفردي (ملف المريض) *
            </label>
            <Select
              disabled={readOnly}
              value={patientId ?? ""}
              onChange={(e) => onPatientChange(e.target.value)}
            >
              <option value="">-- اختر الحيوان المستهدف --</option>
              {filteredPatients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.breed ? ` - ${p.breed}` : ""}
                  {p.tagNumber ? ` (${p.tagNumber})` : ""}
                </option>
              ))}
            </Select>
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
              <Select
                disabled={readOnly}
                value={herdId ?? ""}
                onChange={(e) => onHerdChange(e.target.value)}
              >
                <option value="">-- اختر القطيع --</option>
                {filteredHerds.map((herd) => (
                  <option key={herd.id} value={herd.id}>
                    {herd.name} (حجم القطيع: {herd.currentCount} رأس)
                  </option>
                ))}
              </Select>
            </div>

            {/* Holding and Herd Quick Info Preview */}
            <div className="flex flex-col justify-end">
              {selectedHolding && (
                <div className="p-2.5 rounded-lg bg-muted/40 border border-border/70 text-xs flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-muted-foreground">
                    <MapPin className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span>
                      {[selectedHolding.city, selectedHolding.region]
                        .filter(Boolean)
                        .join("، ") || "—"}
                    </span>
                  </div>
                  {selectedHolding.holdingNumber && (
                    <Badge variant="outline" className="font-mono text-[11px]">
                      {selectedHolding.holdingNumber}
                    </Badge>
                  )}
                </div>
              )}
            </div>
          </div>

          {selectedHerd && (
            <div className="p-3 rounded-lg bg-success-subtle border border-success/25 flex flex-wrap items-center justify-between gap-3 text-xs text-success-subtle-foreground">
              <div className="flex items-center gap-2">
                <Tractor className="h-4 w-4 text-success" />
                <span className="font-semibold">{selectedHerd.name}</span>
                {selectedHerd.speciesAr && (
                  <span className="opacity-80">({selectedHerd.speciesAr})</span>
                )}
              </div>
              <div className="flex items-center gap-3">
                <span className="opacity-80">
                  إجمالي حجم القطيع المسجل:
                </span>
                <span className="font-bold text-sm font-mono tabular-data">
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
            <div className="p-3.5 rounded-lg bg-info-subtle border border-info/25 flex flex-wrap items-center justify-between gap-3 text-xs text-info-subtle-foreground">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <PawPrint className="h-4 w-4 text-info" />
                  <span className="font-bold text-sm">
                    {selectedPatient.name}
                  </span>
                  {(selectedPatient.breed || selectedPatient.age) && (
                    <Badge variant="outline" className="bg-card text-foreground">
                      {[selectedPatient.breed, selectedPatient.age]
                        .filter(Boolean)
                        .join(" · ")}
                    </Badge>
                  )}
                </div>
                {(selectedPatient.microchip || selectedPatient.tagNumber) && (
                  <div className="flex items-center gap-3 opacity-85 font-mono text-[11px]">
                    {selectedPatient.microchip && (
                      <span>رقم الشريحة: {selectedPatient.microchip}</span>
                    )}
                    {selectedPatient.tagNumber && (
                      <span>رقم التعريف: {selectedPatient.tagNumber}</span>
                    )}
                  </div>
                )}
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
