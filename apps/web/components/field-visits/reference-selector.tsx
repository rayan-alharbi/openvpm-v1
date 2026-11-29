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
import { useTranslation } from "@/lib/i18n";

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
  /** Breeder / herd / animal are fixed once the visit is saved on the server. */
  lockReference?: boolean;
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
  lockReference = false,
}: ReferenceSelectorProps) {
  const { t, locale } = useTranslation();
  const referenceDisabled = readOnly || lockReference;
  const isAr = locale === "ar";
  const fieldId = React.useId();
  const head = isAr ? "رأس" : "head";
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
    if (!tag || !onAddAnimalId) return;
    // The same tag twice would duplicate the animal ID (and the React key).
    if (!individualAnimalIds.includes(tag)) onAddAnimalId(tag);
    setNewTagInput("");
  };

  return (
    <div className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-sm space-y-5">
      {/* Header and Mode Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border/60">
        <div>
          <h3 className="text-base font-semibold text-foreground">
            {isAr ? "المرجع والمستفيد من الزيارة" : "Visit subject"}
          </h3>
          <p className="text-xs text-muted-foreground">
            {isAr
              ? "تحديد نطاق الزيارة إما على مستوى القطيع/الحيازة أو حيوان فردي"
              : "Scope the visit to a herd / holding or to an individual animal"}
          </p>
        </div>

        {/* Toggle Mode Button Group */}
        <div className="inline-flex p-1 rounded-lg bg-muted/60 border border-border/80 self-start sm:self-auto">
          <button
            type="button"
            disabled={referenceDisabled}
            aria-pressed={mode === "herd"}
            onClick={() => onModeChange("herd")}
            className={cn(
              "flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-all",
              mode === "herd"
                ? "bg-card text-foreground shadow-xs border border-border/50"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <Tractor className="h-3.5 w-3.5 text-success" />
            <span>{isAr ? "قطيع / حيازة زراعية" : "Herd / holding"}</span>
          </button>

          <button
            type="button"
            disabled={referenceDisabled}
            aria-pressed={mode === "individual"}
            onClick={() => onModeChange("individual")}
            className={cn(
              "flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-all",
              mode === "individual"
                ? "bg-card text-foreground shadow-xs border border-border/50"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <PawPrint className="h-3.5 w-3.5 text-info" />
            <span>{isAr ? "حيوان فردي (كشف خاص)" : "Individual animal"}</span>
          </button>
        </div>
      </div>

      {lockReference && !readOnly && (
        <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            {isAr
              ? "المربي والقطيع أو الحيوان ثابتة بعد حفظ الزيارة. لتغييرها أنشئ زيارة جديدة."
              : "The breeder and herd or animal are fixed once the visit is saved. Create a new visit to change them."}
          </span>
        </p>
      )}

      {/* Common Client Selector */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label
            htmlFor={`${fieldId}-client`}
            className="block text-xs font-semibold text-foreground mb-1.5"
          >
            {isAr ? "المربي / العميل صاحب المنشأة *" : "Breeder / client *"}
          </label>
          <Select
            id={`${fieldId}-client`}
            disabled={referenceDisabled}
            value={clientId}
            onChange={(e) => onClientChange(e.target.value)}
          >
            <option value="">{isAr ? "-- اختر المربي / العميل --" : "-- Select breeder / client --"}</option>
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
            <label
              htmlFor={`${fieldId}-holding`}
              className="block text-xs font-semibold text-foreground mb-1.5"
            >
              {isAr ? "الحيازة الزراعية / المزرعة (MEWA) *" : "Holding / farm (MEWA) *"}
            </label>
            <Select
              id={`${fieldId}-holding`}
              disabled={referenceDisabled}
              value={holdingId ?? ""}
              onChange={(e) => onHoldingChange(e.target.value)}
            >
              <option value="">{isAr ? "-- اختر الحيازة الميدانية --" : "-- Select holding --"}</option>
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
            <label
              htmlFor={`${fieldId}-patient`}
              className="block text-xs font-semibold text-foreground mb-1.5"
            >
              {isAr ? "الحيوان الفردي (ملف المريض) *" : "Individual animal (patient record) *"}
            </label>
            <Select
              id={`${fieldId}-patient`}
              disabled={referenceDisabled}
              value={patientId ?? ""}
              onChange={(e) => onPatientChange(e.target.value)}
            >
              <option value="">{isAr ? "-- اختر الحيوان المستهدف --" : "-- Select animal --"}</option>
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
              <label
                htmlFor={`${fieldId}-herd`}
                className="block text-xs font-semibold text-foreground mb-1.5"
              >
                {isAr ? "القطيع / الدفعة المشمولة بالزيارة *" : "Herd / batch covered by the visit *"}
              </label>
              <Select
                id={`${fieldId}-herd`}
                disabled={referenceDisabled}
                value={herdId ?? ""}
                onChange={(e) => onHerdChange(e.target.value)}
              >
                <option value="">{isAr ? "-- اختر القطيع --" : "-- Select herd --"}</option>
                {filteredHerds.map((herd) => (
                  <option key={herd.id} value={herd.id}>
                    {herd.name} ({isAr ? "حجم القطيع" : "herd size"}: {herd.currentCount} {head})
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
                        .join(isAr ? "، " : ", ") || "—"}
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
                {/* speciesAr was never populated, and English showed the raw
                    enum ("ovine"); use the farms species labels. */}
                {selectedHerd.species && (
                  <span className="opacity-80">
                    (
                    {(t.farms.species as Record<string, string>)[selectedHerd.species] ??
                      (isAr ? selectedHerd.speciesAr : undefined) ??
                      selectedHerd.species}
                    )
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                <span className="opacity-80">
                  {isAr ? "إجمالي حجم القطيع المسجل:" : "Recorded herd size:"}
                </span>
                <span className="font-bold text-sm font-mono tabular-data">
                  {selectedHerd.currentCount} {head}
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
                      <span>
                        {isAr ? "رقم الشريحة:" : "Microchip:"} {selectedPatient.microchip}
                      </span>
                    )}
                    {selectedPatient.tagNumber && (
                      <span>
                        {isAr ? "رقم التعريف:" : "Tag:"} {selectedPatient.tagNumber}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="text-end">
                <Badge variant="info">
                  {isAr ? "حالة فردية مشمولة برأس واحد" : "Individual case, counts as 1 head"}
                </Badge>
              </div>
            </div>
          )}

          {/* Individual Tag IDs Management */}
          <div className="space-y-2">
            <label
              htmlFor={`${fieldId}-tag`}
              className="block text-xs font-semibold text-foreground"
            >
              {isAr
                ? "أرقام الشرائح والوسوم التعريفية المحددة للحيوان"
                : "Microchip and tag numbers for this animal"}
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
                      aria-label={isAr ? `إزالة الوسم ${tag}` : `Remove tag ${tag}`}
                      className="text-muted-foreground hover:text-destructive text-sm leading-none"
                    >
                      <span aria-hidden="true">×</span>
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
                    id={`${fieldId}-tag`}
                    type="text"
                    dir="ltr"
                    value={newTagInput}
                    onChange={(e) => setNewTagInput(e.target.value)}
                    placeholder={isAr ? "أدخل رقم وسم أو شريحة..." : "Enter a tag or microchip number..."}
                    className="h-8 px-2.5 text-xs rounded-md border border-input bg-background font-mono focus:ring-1 focus:ring-primary focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="h-8 px-2.5 text-xs rounded-md bg-muted text-foreground hover:bg-accent font-medium"
                  >
                    {isAr ? "إضافة وسم" : "Add tag"}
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
