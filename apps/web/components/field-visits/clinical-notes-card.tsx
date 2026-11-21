"use client";

import React, { useState } from "react";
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
  const [newFileName, setNewFileName] = useState("");
  const [newFileNotes, setNewFileNotes] = useState("");
  const [isUploading, setIsUploading] = useState(false);

  const isLocked = clinicalStatus === "finalized" || readOnly;

  const handleAddAttachmentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFileName.trim() || !onAddAttachment) return;

    onAddAttachment({
      fileName: newFileName.trim(),
      fileUrl: "#",
      fileType: "image/jpeg",
      fileSize: "1.8 MB",
      notes: newFileNotes.trim() || null,
      uploadedBy: "الطبيب المعالج",
      createdAt: new Date().toISOString(),
    });

    setNewFileName("");
    setNewFileNotes("");
    setIsUploading(false);
  };

  return (
    <div className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-sm space-y-4">
      {/* Header and Locked Status */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border/60">
        <div>
          <div className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-primary" />
            <h3 className="text-base font-semibold text-foreground">
              الملاحظات السريرية والفحوصات الميدانية
            </h3>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            توثيق الملاحظات الطبية ونتائج الفحص الظاهري والمخبري وإرفاق الصور
          </p>
        </div>

        {isLocked ? (
          <Badge variant="outline" className="h-7 px-3 text-xs gap-1.5 bg-muted/60 text-muted-foreground">
            <Lock className="h-3.5 w-3.5 text-amber-600" />
            <span>السجل السريري مقفل (معتمد نهائياً)</span>
          </Badge>
        ) : (
          <Badge variant="secondary" className="h-7 px-3 text-xs gap-1.5">
            <span>مسودة سريرية مفتوحة للتعديل</span>
          </Badge>
        )}
      </div>

      {/* Domain Rule Safety Alert */}
      <div className="p-3 rounded-lg bg-blue-50/70 border border-blue-200/80 text-blue-950 text-xs flex items-start gap-2.5">
        <ShieldCheck className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <p className="font-semibold text-blue-900">
            نطاق التوثيق البيطري السريري المعتمد:
          </p>
          <p className="text-blue-800/90 leading-relaxed">
            يقتصر التسجيل على الملاحظات العيانية، والفحص السريري، ونتائج الفحوصات التشخيصية وإدارة المرفقات دون توليد توصيات دوائية أو جرعات علاجية آلية.
          </p>
        </div>
      </div>

      {/* Notes & Findings Textareas */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className="block text-xs font-semibold text-foreground mb-1.5">
            ملاحظات وسياق الزيارة الميدانية
          </label>
          <textarea
            disabled={isLocked}
            rows={4}
            value={notes ?? ""}
            onChange={(e) => onNotesChange(e.target.value)}
            placeholder="أدخل ملخص أسباب الزيارة والحالة العامة للموقع أو القطيع..."
            className="w-full p-3 text-xs rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none disabled:opacity-75 disabled:bg-muted/40 leading-relaxed"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-foreground mb-1.5">
            نتائج الفحص السريري والملاحظات الوبائية
          </label>
          <textarea
            disabled={isLocked}
            rows={4}
            value={findings ?? ""}
            onChange={(e) => onFindingsChange(e.target.value)}
            placeholder="تفاصيل الفحص السريري الظاهري، الحركة، الشهية، الأغشية المخاطية، نتائج السونار..."
            className="w-full p-3 text-xs rounded-lg border border-input bg-background focus:ring-2 focus:ring-primary focus:outline-none disabled:opacity-75 disabled:bg-muted/40 leading-relaxed"
          />
        </div>
      </div>

      {/* Attachments Section */}
      <div className="pt-2 border-t border-border/60 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Paperclip className="h-4 w-4 text-muted-foreground" />
            <span>المرفقات والتقارير المصورة ({attachments.length})</span>
          </div>

          {!isLocked && onAddAttachment && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsUploading(!isUploading)}
              className="h-8 px-2.5 text-xs gap-1.5"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>إرفاق ملف / صورة سونار</span>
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
                <label className="block text-[11px] font-semibold text-foreground mb-1">
                  اسم الملف أو الصورة *
                </label>
                <input
                  type="text"
                  required
                  placeholder="مثال: سونار_الحمل_رقم_4.jpg"
                  value={newFileName}
                  onChange={(e) => setNewFileName(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs rounded-md border border-input bg-background focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-foreground mb-1">
                  ملاحظات المرفق
                </label>
                <input
                  type="text"
                  placeholder="وصف الصورة أو نتيجة العينة..."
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
                إلغاء
              </Button>
              <Button
                type="submit"
                size="sm"
                className="h-8 px-3 text-xs bg-primary text-primary-foreground font-semibold"
              >
                حفظ المرفق
              </Button>
            </div>
          </form>
        )}

        {/* Attachments List */}
        {attachments.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2 text-center border border-dashed rounded-lg">
            لا توجد مرفقات مصورة مسجلة لهذه الزيارة.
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
                      {att.fileName}
                    </div>
                    {att.notes && (
                      <div className="text-[11px] text-muted-foreground truncate">
                        {att.notes}
                      </div>
                    )}
                    <div className="text-[10px] text-muted-foreground/80 mt-1 font-mono">
                      {att.fileSize} • تم الرفع بواسطة {att.uploadedBy}
                    </div>
                  </div>
                </div>

                {!isLocked && onRemoveAttachment && (
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att.id)}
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
