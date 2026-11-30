"use client";

import React, { useId, useState } from "react";
import {
  FileText,
  Paperclip,
  ShieldCheck,
  Upload,
  Lock,
  FileCheck,
  FileImage,
  ExternalLink,
  Trash2,
} from "lucide-react";
import { FieldVisitAttachment, FieldVisitClinicalStatus } from "./types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";
import { useConfirm } from "@/components/ui/confirm-dialog";

// Attachment type from the file name; every attachment used to be stored as
// image/jpeg, including PDFs and lab reports.
function guessFileType(fileName: string): string {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    heic: "image/heic",
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    csv: "text/csv",
    txt: "text/plain",
    mp4: "video/mp4",
  };
  return map[ext] ?? "application/octet-stream";
}

interface ClinicalNotesCardProps {
  notes?: string | null;
  onNotesChange: (notes: string) => void;
  findings?: string | null;
  onFindingsChange: (findings: string) => void;
  attachments?: FieldVisitAttachment[];
  onAddAttachment?: (att: Omit<FieldVisitAttachment, "id" | "fieldVisitId">) => void;
  onRemoveAttachment?: (attId: string) => void;
  clinicalStatus: FieldVisitClinicalStatus;
  readOnly?: boolean;
}

export function ClinicalNotesCard({
  notes,
  onNotesChange,
  findings,
  onFindingsChange,
  attachments = [],
  onAddAttachment,
  onRemoveAttachment,
  clinicalStatus,
  readOnly = false,
}: ClinicalNotesCardProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const confirm = useConfirm();
  const fieldId = useId();
  const [newFileName, setNewFileName] = useState("");
  const [newFileNotes, setNewFileNotes] = useState("");
  const [isUploading, setIsUploading] = useState(false);

  // An amended record is still signed off: further changes must go through
  // another audited amendment, not direct edits.
  const isLocked =
    clinicalStatus === "finalized" || clinicalStatus === "amended" || readOnly;

  const handleAddAttachmentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFileName.trim() || !onAddAttachment) return;

    onAddAttachment({
      fileName: newFileName.trim(),
      fileUrl: "#",
      fileType: guessFileType(newFileName.trim()),
      // No real file is read here, so don't invent a size (was "1.8 MB").
      notes: newFileNotes.trim() || null,
      uploadedBy: isAr ? "الطبيب المعالج" : "Attending vet",
      createdAt: new Date().toISOString(),
    });

    setNewFileName("");
    setNewFileNotes("");
    setIsUploading(false);
  };

  const handleRemoveAttachment = async (att: FieldVisitAttachment) => {
    if (!onRemoveAttachment) return;
    if (
      !(await confirm({
        title: isAr ? "إزالة المرفق" : "Remove attachment",
        description: isAr
          ? `هل تريد إزالة المرفق "${att.fileName}" من هذه الزيارة؟`
          : `Remove "${att.fileName}" from this visit?`,
        confirmLabel: isAr ? "إزالة" : "Remove",
        destructive: true,
      }))
    )
      return;
    onRemoveAttachment(att.id);
  };

  return (
    <div className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-sm space-y-4">
      {/* Header and Locked Status */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border/60">
        <div>
          <div className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-primary" />
            <h3 className="text-base font-semibold text-foreground">
              {isAr ? "الملاحظات السريرية والفحوصات الميدانية" : "Clinical notes and field findings"}
            </h3>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            {isAr
              ? "توثيق الملاحظات الطبية ونتائج الفحص الظاهري والمخبري وإرفاق الصور"
              : "Record clinical observations, physical and lab findings, and attach images"}
          </p>
        </div>

        {isLocked ? (
          <Badge variant="outline" className="h-7 px-3 text-xs gap-1.5 bg-muted/60 text-muted-foreground">
            <Lock className="h-3.5 w-3.5 text-amber-600" />
            <span>
              {isAr ? "السجل السريري مقفل (معتمد نهائياً)" : "Clinical record locked (signed off)"}
            </span>
          </Badge>
        ) : (
          <Badge variant="secondary" className="h-7 px-3 text-xs gap-1.5">
            <span>{isAr ? "مسودة سريرية مفتوحة للتعديل" : "Clinical draft, open for editing"}</span>
          </Badge>
        )}
      </div>

      {/* Domain Rule Safety Alert */}
      <div className="p-3 rounded-lg bg-blue-50/70 border border-blue-200/80 text-blue-950 text-xs flex items-start gap-2.5">
        <ShieldCheck className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <p className="font-semibold text-blue-900">
            {isAr ? "نطاق التوثيق البيطري السريري المعتمد:" : "Scope of clinical documentation:"}
          </p>
          <p className="text-blue-800/90 leading-relaxed">
            {isAr
              ? "يقتصر التسجيل على الملاحظات العيانية، والفحص السريري، ونتائج الفحوصات التشخيصية وإدارة المرفقات دون توليد توصيات دوائية أو جرعات علاجية آلية."
              : "Records are limited to observations, clinical exam, diagnostic results and attachments. No drug recommendations or doses are generated automatically."}
          </p>
        </div>
      </div>

      {/* Notes & Findings Textareas */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label
            htmlFor={`${fieldId}-notes`}
            className="block text-xs font-semibold text-foreground mb-1.5"
          >
            {isAr ? "ملاحظات وسياق الزيارة الميدانية" : "Visit notes and context"}
          </label>
          <textarea
            id={`${fieldId}-notes`}
            disabled={isLocked}
            rows={4}
            value={notes ?? ""}
            onChange={(e) => onNotesChange(e.target.value)}
            placeholder={
              isAr
                ? "أدخل ملخص أسباب الزيارة والحالة العامة للموقع أو القطيع..."
                : "Summarize the reason for the visit and the general state of the site or herd..."
            }
            className="w-full p-3 text-xs rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none disabled:opacity-75 disabled:bg-muted/40 leading-relaxed"
          />
        </div>

        <div>
          <label
            htmlFor={`${fieldId}-findings`}
            className="block text-xs font-semibold text-foreground mb-1.5"
          >
            {isAr ? "نتائج الفحص السريري والملاحظات الوبائية" : "Clinical exam and epidemiological findings"}
          </label>
          <textarea
            id={`${fieldId}-findings`}
            disabled={isLocked}
            rows={4}
            value={findings ?? ""}
            onChange={(e) => onFindingsChange(e.target.value)}
            placeholder={
              isAr
                ? "تفاصيل الفحص السريري الظاهري، الحركة، الشهية، الأغشية المخاطية، نتائج السونار..."
                : "Physical exam, gait, appetite, mucous membranes, ultrasound results..."
            }
            className="w-full p-3 text-xs rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none disabled:opacity-75 disabled:bg-muted/40 leading-relaxed"
          />
        </div>
      </div>

      {/* Attachments Section */}
      <div className="pt-2 border-t border-border/60 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Paperclip className="h-4 w-4 text-muted-foreground" />
            <span>
              {isAr ? "المرفقات والتقارير المصورة" : "Attachments and imaging"} ({attachments.length})
            </span>
          </div>

          {!isLocked && onAddAttachment && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsUploading(!isUploading)}
              aria-expanded={isUploading}
              className="h-8 px-2.5 text-xs gap-1.5"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{isAr ? "إرفاق ملف / صورة سونار" : "Attach file / ultrasound image"}</span>
            </Button>
          )}
        </div>

        {/* Upload Form */}
        {isUploading && (
          <form
            onSubmit={handleAddAttachmentSubmit}
            className="p-3.5 rounded-lg border border-primary/30 bg-muted/40 space-y-3 animate-in fade-in-50 duration-150"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor={`${fieldId}-file`}
                  className="block text-[11px] font-semibold text-foreground mb-1"
                >
                  {isAr ? "اسم الملف أو الصورة *" : "File or image name *"}
                </label>
                <input
                  id={`${fieldId}-file`}
                  type="text"
                  required
                  placeholder={isAr ? "مثال: سونار_الحمل_رقم_4.jpg" : "e.g. pregnancy_scan_4.jpg"}
                  value={newFileName}
                  onChange={(e) => setNewFileName(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs rounded-md border border-input bg-background focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor={`${fieldId}-file-notes`}
                  className="block text-[11px] font-semibold text-foreground mb-1"
                >
                  {isAr ? "ملاحظات المرفق" : "Attachment notes"}
                </label>
                <input
                  id={`${fieldId}-file-notes`}
                  type="text"
                  placeholder={isAr ? "وصف الصورة أو نتيجة العينة..." : "Describe the image or sample result..."}
                  value={newFileNotes}
                  onChange={(e) => setNewFileNotes(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs rounded-md border border-input bg-background focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setIsUploading(false)}
                className="h-8 px-3 text-xs"
              >
                {isAr ? "إلغاء" : "Cancel"}
              </Button>
              <Button
                type="submit"
                size="sm"
                className="h-8 px-3 text-xs bg-primary text-primary-foreground font-semibold"
              >
                {isAr ? "حفظ المرفق" : "Save attachment"}
              </Button>
            </div>
          </form>
        )}

        {/* Attachments List */}
        {attachments.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2 text-center border border-dashed rounded-lg">
            {isAr ? "لا توجد مرفقات مصورة مسجلة لهذه الزيارة." : "No attachments recorded for this visit."}
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="p-3 rounded-lg border border-border/80 bg-background flex items-start justify-between gap-3 text-xs"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <div className="p-2 rounded-md bg-muted text-primary shrink-0 mt-0.5">
                    <FileImage className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-semibold text-foreground truncate">
                      {att.fileUrl && att.fileUrl !== "#" ? (
                        <a
                          href={att.fileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 hover:text-primary hover:underline"
                        >
                          <span className="truncate">{att.fileName}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="sr-only">
                            {isAr ? "(يفتح في نافذة جديدة)" : "(opens in a new tab)"}
                          </span>
                        </a>
                      ) : (
                        att.fileName
                      )}
                    </div>
                    {att.notes && (
                      <div className="text-[11px] text-muted-foreground truncate">
                        {att.notes}
                      </div>
                    )}
                    {(att.fileSize || att.uploadedBy) && (
                      <div className="text-[10px] text-muted-foreground/80 mt-1 font-mono">
                        {/* Server attachments carry no size; the line used to
                            render "undefined • Uploaded by undefined". */}
                        {[
                          att.fileSize,
                          att.uploadedBy
                            ? `${isAr ? "تم الرفع بواسطة" : "Uploaded by"} ${att.uploadedBy}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" • ")}
                      </div>
                    )}
                  </div>
                </div>

                {!isLocked && onRemoveAttachment && (
                  <button
                    type="button"
                    onClick={() => handleRemoveAttachment(att)}
                    aria-label={
                      isAr ? `إزالة المرفق ${att.fileName}` : `Remove attachment ${att.fileName}`
                    }
                    className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
