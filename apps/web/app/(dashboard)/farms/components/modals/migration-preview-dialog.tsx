"use client";

import { useState } from "react";
import { toast } from "sonner";
import { SAMPLE_MIGRATION_PREVIEW } from "@/lib/farms/mock-data";
import { MigrationPreviewItem } from "@/lib/farms/types";
import { useTranslation, Bdi } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  FileSpreadsheet,
  CheckCircle2,
  Search,
  Check,
  RefreshCw,
  Sparkles,
} from "lucide-react";

interface MigrationPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCommit: (importedItems: MigrationPreviewItem[]) => void;
}

export function MigrationPreviewDialog({
  open,
  onOpenChange,
  onCommit,
}: MigrationPreviewDialogProps) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const [isCommitting, setIsCommitting] = useState(false);
  const [isCommitted, setIsCommitted] = useState(false);

  const filteredItems = SAMPLE_MIGRATION_PREVIEW.filter(
    (item) =>
      item.breederName.includes(search) ||
      item.holdingName.includes(search) ||
      item.mewaHoldingNumber.toLowerCase().includes(search.toLowerCase()) ||
      item.city.includes(search) ||
      item.region.includes(search)
  );

  const totalBreeders = new Set(
    SAMPLE_MIGRATION_PREVIEW.map((i) => i.breederName)
  ).size;
  const totalHoldings = SAMPLE_MIGRATION_PREVIEW.length;
  const totalHeads = SAMPLE_MIGRATION_PREVIEW.reduce(
    (sum, i) => sum + i.headCount,
    0
  );

  const handleCommit = () => {
    setIsCommitting(true);
    setTimeout(() => {
      setIsCommitting(false);
      setIsCommitted(true);
      onCommit(SAMPLE_MIGRATION_PREVIEW);
      toast.success(t.farms.modals.migrationCommittedSuccess);
      setTimeout(() => {
        onOpenChange(false);
        setIsCommitted(false);
      }, 700);
    }, 600);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[88vh] flex flex-col p-6">
        <DialogHeader className="shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <DialogTitle className="flex items-center gap-2 text-xl font-bold">
              <FileSpreadsheet className="h-6 w-6 text-primary" />
              {t.farms.modals.migrationTitle}
            </DialogTitle>
            <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300 gap-1.5 py-1">
              <Sparkles className="h-3.5 w-3.5 text-amber-600" />
              {t.farms.modals.migrationDryRunBadge}
            </Badge>
          </div>
          <DialogDescription className="text-sm">
            {t.farms.modals.migrationDesc}
          </DialogDescription>
        </DialogHeader>

        {/* Summary Metric Strip */}
        <div className="shrink-0 grid grid-cols-2 sm:grid-cols-4 gap-3 my-2">
          <div className="rounded-lg border border-border bg-card p-3 text-center">
            <span className="block text-xs text-muted-foreground">
              {t.farms.breeders}
            </span>
            <span className="text-lg font-bold text-foreground">
              {totalBreeders}
            </span>
          </div>
          <div className="rounded-lg border border-border bg-card p-3 text-center">
            <span className="block text-xs text-muted-foreground">
              {t.farms.holdings}
            </span>
            <span className="text-lg font-bold text-foreground">
              {totalHoldings}
            </span>
          </div>
          <div className="rounded-lg border border-border bg-card p-3 text-center">
            <span className="block text-xs text-muted-foreground">
              {t.farms.herds}
            </span>
            <span className="text-lg font-bold text-foreground">
              {SAMPLE_MIGRATION_PREVIEW.length}
            </span>
          </div>
          <div className="rounded-lg border border-border bg-card p-3 text-center">
            <span className="block text-xs text-muted-foreground">
              {t.farms.fields.currentCount}
            </span>
            <span className="text-lg font-bold text-primary">
              {totalHeads} {t.farms.badges.headCount}
            </span>
          </div>
        </div>

        {/* Search Input */}
        <div className="shrink-0 relative my-2">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="البحث في عينة الاستيراد..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="ps-9 h-9"
          />
        </div>

        {/* Dry-run Table Preview */}
        <div className="flex-1 overflow-auto overflow-x-auto rounded-lg border border-border mt-1">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/60 sticky top-0 z-10">
                <th className="px-3 py-2.5 text-start font-semibold text-muted-foreground">
                  {t.farms.breeders}
                </th>
                <th className="px-3 py-2.5 text-start font-semibold text-muted-foreground">
                  {t.farms.holdings}
                </th>
                <th className="px-3 py-2.5 text-start font-semibold text-muted-foreground">
                  {t.farms.fields.region}
                </th>
                <th className="px-3 py-2.5 text-start font-semibold text-muted-foreground">
                  {t.farms.herds}
                </th>
                <th className="px-3 py-2.5 text-start font-semibold text-muted-foreground">
                  {t.farms.fields.currentCount}
                </th>
                <th className="px-3 py-2.5 text-start font-semibold text-muted-foreground">
                  حالة التحقق
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredItems.map((item) => (
                <tr key={item.id} className="hover:bg-muted/30 transition-colors">
                  <td className="px-3 py-2.5">
                    <div className="font-semibold text-foreground">
                      {item.breederName}
                    </div>
                    <Badge
                      variant="outline"
                      className="text-[10px] px-1.5 py-0 mt-0.5"
                    >
                      {item.breederType === "individual"
                        ? t.farms.badges.individual
                        : t.farms.badges.entity}
                    </Badge>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="font-medium text-foreground">
                      {item.holdingName}
                    </div>
                    <div className="text-[11px] text-muted-foreground font-mono">
                      <Bdi>{item.mewaHoldingNumber}</Bdi>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-muted-foreground">
                    {item.region} - {item.city}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="font-medium text-foreground">
                      {item.herdName}
                    </div>
                    <div className="flex items-center gap-1 mt-0.5">
                      <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                        {t.farms.species[item.species]}
                      </Badge>
                      <span className="text-[10px] text-muted-foreground">
                        {t.farms.purpose[item.purpose]}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 font-bold text-foreground">
                    {item.headCount} {t.farms.badges.headCount}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 dark:text-emerald-300 px-2 py-0.5 rounded-full font-medium">
                      <CheckCircle2 className="h-3 w-3" />
                      مطابق ومعتمد
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <DialogFooter className="shrink-0 pt-4 flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground hidden sm:block">
            سيتم استيراد {filteredItems.length} سجلات حيازات وقطعان وإنشاء ملفات المربين تلقائياً.
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {t.farms.actions.cancel}
            </Button>
            <Button
              onClick={handleCommit}
              disabled={isCommitting || isCommitted}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              {isCommitting ? (
                <RefreshCw className="h-4 w-4 animate-spin me-2" />
              ) : isCommitted ? (
                <Check className="h-4 w-4 me-2" />
              ) : (
                <CheckCircle2 className="h-4 w-4 me-2" />
              )}
              {isCommitted ? "تم الاستيراد بنجاح" : t.farms.actions.executeMigration}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
