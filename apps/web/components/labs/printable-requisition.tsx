"use client";

import React, { useRef } from "react";
import { Printer, Download, ArrowLeft, Check, Shield, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatCurrency, formatRiyadhDateTime } from "@/lib/locale/format";
import { useTranslation } from "@/lib/i18n";
import { LabOrderStatusBadge, LabOrderPriorityBadge, LabSourceBadge } from "./lab-order-status-badge";

/**
 * Procedural barcode generator producing SVG lines for Code 39 / Code 128 style representation.
 */
export function BarcodeSvg({
  code,
  className = "h-12 w-48",
  height = 40,
}: {
  code: string;
  className?: string;
  height?: number;
}) {
  const cleanCode = (code || "ACCESSION").replace(/[^A-Za-z0-9_-]/g, "").toUpperCase();

  // Deterministic bar widths pattern based on char codes
  const bars: { x: number; width: number }[] = [];
  let currentX = 10;

  // Start guard
  bars.push({ x: currentX, width: 2 });
  currentX += 4;
  bars.push({ x: currentX, width: 1 });
  currentX += 3;

  for (let i = 0; i < cleanCode.length; i++) {
    const charCode = cleanCode.charCodeAt(i);
    const b1 = (charCode % 3) + 1;
    const b2 = ((charCode >> 1) % 2) + 1;
    const b3 = ((charCode >> 2) % 3) + 1;
    const space = (charCode % 2) + 2;

    bars.push({ x: currentX, width: b1 });
    currentX += b1 + 1;
    bars.push({ x: currentX, width: b2 });
    currentX += b2 + space;
    bars.push({ x: currentX, width: b3 });
    currentX += b3 + 2;
  }

  // Stop guard
  bars.push({ x: currentX, width: 2 });
  currentX += 4;
  bars.push({ x: currentX, width: 1 });
  currentX += 14;

  return (
    <div className="flex flex-col items-center">
      <svg
        viewBox={`0 0 ${currentX} ${height}`}
        className={className}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <rect width={currentX} height={height} fill="#ffffff" />
        {bars.map((bar, index) => (
          <rect
            key={index}
            x={bar.x}
            y={2}
            width={bar.width}
            height={height - 4}
            fill="#0f172a"
          />
        ))}
      </svg>
      <span className="font-mono text-[11px] tracking-widest text-slate-800 dark:text-slate-200 mt-0.5 select-all">
        *{cleanCode}*
      </span>
    </div>
  );
}

export interface PrintableRequisitionData {
  orderNumber: string;
  accessionNumber: string;
  orderedAt: Date | string;
  status: string;
  priority: "routine" | "urgent" | "stat";
  labSource: "internal" | "external_lab";
  externalLabName?: string | null;
  externalLabReferenceNumber?: string | null;
  expectedTurnaroundHours: number;
  orderedByName?: string;
  specialInstructions?: string | null;
  clinicalNotes?: string | null;
  billed?: boolean;

  // Target: Individual Patient
  patient?: {
    id?: string;
    name: string;
    species: string;
    breed?: string | null;
    sex?: string | null;
    ageOrDob?: string | null;
    microchipId?: string | null;
    ownerName: string;
    ownerPhone?: string | null;
  } | null;

  // Target: Herd / Flock
  herd?: {
    id?: string;
    name: string;
    holdingCode?: string | null;
    species: string;
    headCountCovered?: number | null;
    breederName: string;
    breederPhone?: string | null;
  } | null;

  // Specimens
  specimens: Array<{
    id?: string;
    specimenNumber: string;
    barcode: string;
    specimenType: string;
    collectionMethod?: string | null;
    sampleCount: number;
    storageCondition: string;
    status: string;
    collectedAt?: Date | string | null;
    collectedBy?: string | null;
  }>;

  // Test Items
  items: Array<{
    id?: string;
    testName: string;
    testCode?: string | null;
    quantity: number;
    unitPrice?: number | string | null;
  }>;
}

export function PrintableRequisition({
  data,
  onClose,
}: {
  data: PrintableRequisitionData;
  onClose?: () => void;
}) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const requisitionRef = useRef<HTMLDivElement>(null);

  const handlePrint = () => {
    window.print();
  };

  const isHerd = Boolean(data.herd && !data.patient);
  const targetTitle = isHerd ? "Herd / Livestock Holding" : "Individual Patient";
  const targetTitleAr = isHerd ? "بيانات القطيع والحيازة" : "بيانات الحيوان والمريض";

  return (
    <div className="flex flex-col gap-4">
      {/* Top action toolbar (hidden during window.print) */}
      <div className="flex items-center justify-between border-b pb-3 print:hidden">
        <div className="flex items-center gap-2">
          {onClose && (
            <Button type="button" variant="ghost" size="sm" onClick={onClose} className="gap-1">
              <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
              <span>{isAr ? "رجوع" : "Back"}</span>
            </Button>
          )}
          <h2 className="text-sm font-semibold text-foreground">
            {isAr ? "نموذج طلب التحليل للطباعة" : "Printable Requisition"} ·{" "}
            <span className="font-mono" dir="ltr">{data.accessionNumber}</span>
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            onClick={handlePrint}
            size="sm"
            className="gap-2 bg-slate-900 text-white hover:bg-slate-800"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            <span>{isAr ? "طباعة النموذج" : "Print Requisition"}</span>
          </Button>
        </div>
      </div>

      {/* Printable Sheet View */}
      <div
        ref={requisitionRef}
        id="printable-requisition-sheet"
        className="w-full bg-white text-slate-900 p-8 rounded-lg shadow-sm border border-slate-200 print:border-none print:shadow-none print:p-0 print:w-full max-w-4xl mx-auto text-xs leading-relaxed font-sans"
        dir="ltr"
      >
        {/* Practice Header & Requisition Title */}
        <div className="border-b-2 border-slate-900 pb-4 mb-4">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="font-bold text-lg tracking-tight uppercase text-slate-900">
                  Saudi Veterinary Diagnostic Laboratory
                </span>
                <span className="text-slate-500 font-normal">|</span>
                <span className="text-sm text-slate-700 font-medium font-arabic">
                  المختبر البيطري التشخيصي السعودي
                </span>
              </div>
              <p className="text-slate-600 text-[11px]">
                Kingdom of Saudi Arabia · Ministry of Environment, Water and Agriculture Regulated
              </p>
              <p className="text-slate-500 text-[10px]">
                Operational Timezone: Asia/Riyadh (AST UTC+3)
              </p>
            </div>

            {/* Accession Barcode Stamp */}
            <div className="text-right flex flex-col items-end">
              <BarcodeSvg code={data.accessionNumber} className="h-10 w-44" />
              <div className="mt-1 flex items-center gap-2">
                <LabOrderPriorityBadge priority={data.priority} bilingual={true} />
                <LabSourceBadge
                  source={data.labSource}
                  externalLabName={data.externalLabName}
                  bilingual={false}
                />
              </div>
            </div>
          </div>

          <div className="mt-3 flex justify-between items-end border-t border-slate-200 pt-2">
            <div>
              <h1 className="text-base font-extrabold tracking-wide uppercase text-slate-900">
                LABORATORY ANALYSIS REQUISITION &amp; CHAIN OF CUSTODY
              </h1>
              <span className="text-xs font-semibold text-slate-600">
                نموذج طلب التحاليل المخبرية وتتبع العينات
              </span>
            </div>
            <div className="text-right text-[11px] tabular-nums">
              <div>
                <span className="font-semibold text-slate-700">Accession No: </span>
                <span className="font-mono font-bold text-slate-900">{data.accessionNumber}</span>
              </div>
              <div>
                <span className="font-semibold text-slate-700">Order No: </span>
                <span className="font-mono text-slate-900">{data.orderNumber}</span>
              </div>
              <div>
                <span className="font-semibold text-slate-700">Date/Time (Riyadh): </span>
                <span>{formatRiyadhDateTime(data.orderedAt, "en-US")}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Target Details Grid (Patient vs Herd) */}
        <div className="mb-4 rounded border border-slate-300 p-3 bg-slate-50/50 print:bg-white">
          <div className="flex justify-between items-center border-b border-slate-200 pb-1.5 mb-2">
            <span className="font-bold uppercase tracking-wider text-[11px] text-slate-800">
              1. SUBJECT / TARGET INFORMATION · {targetTitle} ({targetTitleAr})
            </span>
            <span className="text-[10px] text-slate-600 font-medium">
              Mode: {isHerd ? "Livestock Herd (قطيع)" : "Companion / Individual (فردي)"}
            </span>
          </div>

          {isHerd && data.herd ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11px]">
              <div>
                <span className="block text-slate-500 font-medium">Herd / Flock Name:</span>
                <span className="font-bold text-slate-900">{data.herd.name}</span>
              </div>
              <div>
                <span className="block text-slate-500 font-medium">Holding / Farm Code:</span>
                <span className="font-mono font-semibold text-slate-900">
                  {data.herd.holdingCode || "N/A (غير محدد)"}
                </span>
              </div>
              <div>
                <span className="block text-slate-500 font-medium">Species &amp; Head Count:</span>
                <span className="font-semibold text-slate-900">
                  {data.herd.species} · {data.herd.headCountCovered ? `${data.herd.headCountCovered} head` : "—"}
                </span>
              </div>
              <div>
                <span className="block text-slate-500 font-medium">Breeder / Owner &amp; Phone:</span>
                <span className="font-semibold text-slate-900">
                  {data.herd.breederName} ({data.herd.breederPhone || "—"})
                </span>
              </div>
            </div>
          ) : data.patient ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11px]">
              <div>
                <span className="block text-slate-500 font-medium">Patient Name:</span>
                <span className="font-bold text-slate-900">{data.patient.name}</span>
              </div>
              <div>
                <span className="block text-slate-500 font-medium">Species / Breed:</span>
                <span className="font-semibold text-slate-900">
                  {data.patient.species} {data.patient.breed ? `· ${data.patient.breed}` : ""}
                </span>
              </div>
              <div>
                <span className="block text-slate-500 font-medium">Sex / Age:</span>
                <span className="font-semibold text-slate-900">
                  {data.patient.sex || "—"} / {data.patient.ageOrDob || "—"}
                </span>
              </div>
              <div>
                <span className="block text-slate-500 font-medium">Microchip / ID:</span>
                <span className="font-mono font-semibold text-slate-900">
                  {data.patient.microchipId || "None"}
                </span>
              </div>
              <div className="col-span-2 pt-1 border-t border-slate-200">
                <span className="text-slate-500 font-medium">Owner / Client: </span>
                <span className="font-semibold text-slate-900">
                  {data.patient.ownerName} ({data.patient.ownerPhone || "—"})
                </span>
              </div>
              <div className="col-span-2 pt-1 border-t border-slate-200">
                <span className="text-slate-500 font-medium">Ordering Practitioner: </span>
                <span className="font-semibold text-slate-900">
                  {data.orderedByName || "Licensed Veterinarian"}
                </span>
              </div>
            </div>
          ) : null}

          {isHerd && data.herd && (
            <div className="mt-2 pt-1 border-t border-slate-200 text-[11px]">
              <span className="text-slate-500 font-medium">Ordering Practitioner: </span>
              <span className="font-semibold text-slate-900">
                {data.orderedByName || "Licensed Veterinarian"}
              </span>
            </div>
          )}

          {/* Clinical notes and instructions */}
          {(data.clinicalNotes || data.specialInstructions) && (
            <div className="mt-2 pt-2 border-t border-slate-200 text-[11px] grid grid-cols-1 sm:grid-cols-2 gap-2">
              {data.clinicalNotes && (
                <div>
                  <span className="font-semibold text-slate-700">Clinical History / Notes: </span>
                  <span className="text-slate-800">{data.clinicalNotes}</span>
                </div>
              )}
              {data.specialInstructions && (
                <div>
                  <span className="font-semibold text-slate-700">Special Instructions: </span>
                  <span className="text-slate-800">{data.specialInstructions}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Ordered Tests & Catalog Items */}
        <div className="mb-4">
          <div className="flex justify-between items-center mb-1">
            <span className="font-bold uppercase tracking-wider text-[11px] text-slate-800">
              2. REQUESTED LABORATORY TESTS · الفحوصات والتحاليل المطلوبة
            </span>
            <span className="text-[10px] text-slate-600">
              Expected SLA Turnaround: {data.expectedTurnaroundHours} Hours
            </span>
          </div>
          <table className="w-full border-collapse border border-slate-300 text-[11px]">
            <thead>
              <tr className="bg-slate-100 print:bg-slate-100 text-slate-800">
                <th className="border border-slate-300 px-2 py-1.5 text-left font-bold w-12">#</th>
                <th className="border border-slate-300 px-2 py-1.5 text-left font-bold w-28">Test Code</th>
                <th className="border border-slate-300 px-2 py-1.5 text-left font-bold">Analysis Description</th>
                <th className="border border-slate-300 px-2 py-1.5 text-center font-bold w-16">Qty</th>
                <th className="border border-slate-300 px-2 py-1.5 text-right font-bold w-28">Unit Price</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item, idx) => (
                <tr key={item.id ?? `item-${idx}`} className="border-b border-slate-200">
                  <td className="border border-slate-300 px-2 py-1 text-center font-mono text-slate-600">
                    {idx + 1}
                  </td>
                  <td className="border border-slate-300 px-2 py-1 font-mono text-slate-800">
                    {item.testCode || "LAB-001"}
                  </td>
                  <td className="border border-slate-300 px-2 py-1 font-semibold text-slate-900">
                    {item.testName}
                  </td>
                  <td className="border border-slate-300 px-2 py-1 text-center tabular-nums">
                    {item.quantity}
                  </td>
                  <td className="border border-slate-300 px-2 py-1 text-right tabular-nums">
                    {/* unitPrice may arrive as a numeric string ("0.00"), which is
                        truthy; compare the number. The sheet is LTR with Latin
                        digits, so format with an English locale. */}
                    {Number(item.unitPrice) > 0
                      ? formatCurrency(Number(item.unitPrice), "sar", "GB")
                      : "Included"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Specimen Tracking & Chain of Custody */}
        <div className="mb-4">
          <div className="flex justify-between items-center mb-1">
            <span className="font-bold uppercase tracking-wider text-[11px] text-slate-800">
              3. SPECIMEN TRACKING LABELS &amp; INTAKE INSPECTION · ملصقات تتبع العينات
            </span>
            <span className="text-[10px] text-slate-600">
              Total Specimens: {data.specimens.length}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {data.specimens.map((specimen, idx) => (
              <div
                key={specimen.id ?? specimen.specimenNumber}
                className="rounded border-2 border-dashed border-slate-300 p-2.5 bg-slate-50/40 print:bg-white text-[11px]"
              >
                <div className="flex justify-between items-start">
                  <div>
                    <span className="font-mono font-bold text-slate-900 text-xs">
                      {specimen.specimenNumber}
                    </span>
                    <span className="block font-semibold text-slate-800">
                      {specimen.specimenType} ({specimen.sampleCount}{" "}
                      {specimen.sampleCount === 1 ? "sample" : "samples"})
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="inline-block font-mono text-[10px] bg-slate-200 px-1.5 py-0.5 rounded">
                      {specimen.barcode}
                    </span>
                  </div>
                </div>

                <div className="mt-1.5 grid grid-cols-2 gap-1 text-[10px] text-slate-600">
                  <div>
                    <span className="font-medium">Method: </span>
                    {specimen.collectionMethod || "Standard"}
                  </div>
                  <div>
                    <span className="font-medium">Storage: </span>
                    <span className="font-semibold text-slate-900">{specimen.storageCondition}</span>
                  </div>
                  <div className="col-span-2">
                    <span className="font-medium">Collection Time: </span>
                    {specimen.collectedAt ? formatRiyadhDateTime(specimen.collectedAt, "en-US") : "Pending"}
                  </div>
                </div>

                {/* Laboratory Accessioning Checklist */}
                <div className="mt-2 pt-1.5 border-t border-slate-200 text-[10px] text-slate-700 flex flex-wrap gap-3">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <span className="inline-block w-3 h-3 border border-slate-400 rounded-sm" />
                    <span>Intact / Non-hemolyzed</span>
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <span className="inline-block w-3 h-3 border border-slate-400 rounded-sm" />
                    <span>Temp Verified</span>
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <span className="inline-block w-3 h-3 border border-slate-400 rounded-sm" />
                    <span>Adequate Volume</span>
                  </label>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Chain of Custody & Signatures */}
        <div className="rounded border border-slate-300 p-3 bg-slate-50/50 print:bg-white text-[11px]">
          <div className="font-bold uppercase tracking-wider text-[11px] text-slate-800 mb-2">
            4. CHAIN OF CUSTODY SIGN-OFF &amp; RECEIVING VERIFICATION · الاعتماد والتوقيع
          </div>
          <div className="grid grid-cols-3 gap-4 pt-2">
            <div className="border-t border-slate-400 pt-1">
              <span className="block font-semibold text-slate-800">Ordering Veterinarian:</span>
              <span className="block text-slate-600 text-[10px]">
                {data.orderedByName || "Dr. Authorized Vet"}
              </span>
              <div className="h-8 mt-1 border-b border-dotted border-slate-300" />
              <span className="text-[9px] text-slate-500">Signature / Seal &amp; Date</span>
            </div>

            <div className="border-t border-slate-400 pt-1">
              <span className="block font-semibold text-slate-800">Sample Collector:</span>
              <span className="block text-slate-600 text-[10px]">Staff / Technician</span>
              <div className="h-8 mt-1 border-b border-dotted border-slate-300" />
              <span className="text-[9px] text-slate-500">Signature &amp; Collection Time</span>
            </div>

            <div className="border-t border-slate-400 pt-1">
              <span className="block font-semibold text-slate-800">Laboratory Intake:</span>
              <span className="block text-slate-600 text-[10px]">Receiver / Accessioner</span>
              <div className="h-8 mt-1 border-b border-dotted border-slate-300" />
              <span className="text-[9px] text-slate-500">Signature &amp; Temp at Receipt (°C)</span>
            </div>
          </div>
        </div>

        {/* Footer print note */}
        <div className="mt-4 pt-2 border-t border-slate-200 text-center text-[10px] text-slate-500">
          Generated via OpenVPM Saudi Veterinary Platform · All dates recorded in Asia/Riyadh AST ·
          Accession ID: {data.accessionNumber}
        </div>
      </div>
    </div>
  );
}
