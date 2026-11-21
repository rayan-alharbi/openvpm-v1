"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useTranslation, Bdi } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Tractor,
  Building2,
  ExternalLink,
  Plus,
  FileText,
  CheckCircle2,
  MapPin,
  User,
  Building,
  RefreshCw,
  Tag,
  ArrowRight,
  ArrowLeft,
} from "lucide-react";

interface BreederLivestockPanelProps {
  clientId: string;
  clientName: string;
  clientCity?: string | null;
}

export function BreederLivestockPanel({
  clientId,
  clientName,
  clientCity,
}: BreederLivestockPanelProps) {
  const { t, dir } = useTranslation();
  const router = useRouter();
  const utils = trpc.useUtils();

  const [registerModalOpen, setRegisterModalOpen] = useState(false);
  const [breederType, setBreederType] = useState<"individual" | "commercial_entity">(
    "individual"
  );
  const [nationalId, setNationalId] = useState("");
  const [commercialRegistration, setCommercialRegistration] = useState("");
  const [agriculturalRegistryNumber, setAgriculturalRegistryNumber] =
    useState("");
  const [notes, setNotes] = useState("");

  const {
    data: breederData,
    isLoading,
    error,
  } = trpc.herds.getBreeder.useQuery(
    { clientId },
    { enabled: Boolean(clientId), retry: false }
  );

  const upsertProfile = trpc.herds.upsertBreederProfile.useMutation({
    onSuccess: () => {
      utils.herds.getBreeder.invalidate({ clientId });
      toast.success("تم تسجيل العميل كمربي ماشية بنجاح");
      setRegisterModalOpen(false);
    },
    onError: (err) => {
      toast.error(err.message || "تعذر تسجيل ملف المربي");
    },
  });

  const handleRegisterSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    upsertProfile.mutate({
      clientId,
      breederType,
      nationalId: nationalId.trim() || undefined,
      commercialRegistration: commercialRegistration.trim() || undefined,
      agriculturalRegistryNumber:
        agriculturalRegistryNumber.trim() || undefined,
      notes: notes.trim() || undefined,
    });
  };

  if (isLoading) {
    return (
      <div className="mt-6 rounded-lg border border-border bg-card p-6">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <RefreshCw className="h-4 w-4 animate-spin text-primary" />
          <span>جارٍ فحص بيانات المربي والحيازات...</span>
        </div>
      </div>
    );
  }

  const profile = breederData?.profile;
  const holdings = breederData?.holdings ?? [];
  const herds = breederData?.herds ?? [];

  const isRegisteredBreeder = Boolean(profile) || holdings.length > 0;
  const totalLivestockHeads = herds.reduce(
    (sum, h) => sum + (h.currentCount ?? 0),
    0
  );

  const ArrowIcon = dir === "rtl" ? ArrowLeft : ArrowRight;

  return (
    <div className="mt-6 rounded-lg border border-border bg-card p-6 shadow-xs">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center text-primary shrink-0">
            <Tractor className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-heading text-lg font-semibold text-foreground">
                ملف مربي الماشية والحيازات (MEWA)
              </h3>
              {isRegisteredBreeder && (
                <Badge
                  variant={
                    profile?.breederType === "individual"
                      ? "secondary"
                      : "default"
                  }
                  className="text-xs"
                >
                  {profile?.breederType === "individual" ? (
                    <span className="flex items-center gap-1">
                      <User className="h-3 w-3" />
                      {t.farms.badges.individual}
                    </span>
                  ) : (
                    <span className="flex items-center gap-1">
                      <Building className="h-3 w-3" />
                      {t.farms.badges.entity}
                    </span>
                  )}
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              سجل الحيازات الزراعية، أرقام MEWA، وتتبع تعداد قطعان المواشي
            </p>
          </div>
        </div>

        {isRegisteredBreeder ? (
          <Button
            onClick={() => router.push(`/farms?breederId=${clientId}`)}
            className="gap-2 shrink-0"
          >
            <span>إدارة الحيازات والقطعان</span>
            <ArrowIcon className="h-4 w-4" />
          </Button>
        ) : (
          <Button
            onClick={() => setRegisterModalOpen(true)}
            variant="outline"
            className="border-primary/40 text-primary hover:bg-primary/5 gap-2 shrink-0"
          >
            <Plus className="h-4 w-4" />
            <span>تسجيل كمربي ماشية</span>
          </Button>
        )}
      </div>

      {isRegisteredBreeder ? (
        <div className="mt-5 space-y-4 pt-4 border-t border-border">
          {/* Summary Metric Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center text-xs">
            <div className="rounded-lg border border-border bg-muted/20 p-3">
              <span className="text-muted-foreground block text-[11px]">
                {t.farms.holdings}
              </span>
              <span className="text-lg font-bold text-foreground block mt-0.5">
                {holdings.length}
              </span>
            </div>
            <div className="rounded-lg border border-border bg-muted/20 p-3">
              <span className="text-muted-foreground block text-[11px]">
                {t.farms.herds}
              </span>
              <span className="text-lg font-bold text-foreground block mt-0.5">
                {herds.length}
              </span>
            </div>
            <div className="rounded-lg border border-border bg-muted/20 p-3">
              <span className="text-muted-foreground block text-[11px]">
                إجمالي رؤوس الماشية
              </span>
              <span className="text-lg font-bold text-primary block mt-0.5">
                {totalLivestockHeads} {t.farms.badges.headCount}
              </span>
            </div>
            <div className="rounded-lg border border-border bg-muted/20 p-3">
              <span className="text-muted-foreground block text-[11px]">
                {t.farms.fields.agriculturalRegistry}
              </span>
              <span className="font-mono font-bold text-foreground block mt-0.5 truncate">
                <Bdi>
                  {profile?.agriculturalRegistryNumber ||
                    profile?.nationalId ||
                    profile?.commercialRegistration ||
                    "—"}
                </Bdi>
              </span>
            </div>
          </div>

          {/* Holdings List */}
          {holdings.length > 0 && (
            <div className="space-y-2 mt-3">
              <span className="text-xs font-semibold text-muted-foreground block">
                الحيازات المسجلة ({holdings.length})
              </span>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {holdings.map((h) => (
                  <div
                    key={h.id}
                    onClick={() =>
                      router.push(
                        `/farms?holdingId=${h.id}&breederId=${clientId}`
                      )
                    }
                    className="cursor-pointer rounded-lg border border-border p-3 hover:bg-muted/30 transition-colors flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-sm text-foreground truncate">
                          {h.name}
                        </span>
                        {h.isPrimary && (
                          <Badge
                            variant="secondary"
                            className="text-[10px] px-1.5 py-0"
                          >
                            {t.farms.badges.primary}
                          </Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground mt-0.5">
                        <span className="font-mono text-[11px]">
                          MEWA: <Bdi>{h.holdingNumber}</Bdi>
                        </span>
                        <span>•</span>
                        <span>{h.city || h.region}</span>
                      </div>
                    </div>
                    <ArrowIcon className="h-4 w-4 text-muted-foreground shrink-0" />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Empty / Not Registered Prompt */
        <div className="mt-4 rounded-lg bg-muted/20 p-4 border border-border/60 text-xs text-muted-foreground flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <p className="leading-relaxed">
            هذا العميل غير مسجل كمربي ماشية حتى الآن. عند التسجيل، يمكنك توثيق
            الحيازات الزراعية وأرقام MEWA ومتابعة حركة القطعان والتطعيمات
            الميدانية.
          </p>
          <Button
            size="sm"
            onClick={() => setRegisterModalOpen(true)}
            className="shrink-0 gap-1.5"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>تسجيل كمربي ماشية</span>
          </Button>
        </div>
      )}

      {/* Registration Modal Dialog */}
      <Dialog open={registerModalOpen} onOpenChange={setRegisterModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Tractor className="h-5 w-5 text-primary" />
              <span>تسجيل العميل كمربي ماشية</span>
            </DialogTitle>
            <DialogDescription>
              إنشاء الملف الزراعي لـ ({clientName}) لربط الحيازات والقطعان
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleRegisterSubmit} className="space-y-4 py-2">
            {/* Breeder Type */}
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                نوع المربي *
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setBreederType("individual")}
                  className={`flex items-center justify-center gap-2 p-2.5 rounded-lg border text-xs font-medium transition-colors ${
                    breederType === "individual"
                      ? "border-primary bg-primary/10 text-primary font-bold"
                      : "border-border hover:bg-muted/40 text-foreground"
                  }`}
                >
                  <User className="h-4 w-4" />
                  <span>{t.farms.badges.individual}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBreederType("commercial_entity")}
                  className={`flex items-center justify-center gap-2 p-2.5 rounded-lg border text-xs font-medium transition-colors ${
                    breederType === "commercial_entity"
                      ? "border-primary bg-primary/10 text-primary font-bold"
                      : "border-border hover:bg-muted/40 text-foreground"
                  }`}
                >
                  <Building className="h-4 w-4" />
                  <span>{t.farms.badges.entity}</span>
                </button>
              </div>
            </div>

            {breederType === "individual" ? (
              <div>
                <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                  {t.farms.fields.nationalId}
                </label>
                <Input
                  value={nationalId}
                  onChange={(e) => setNationalId(e.target.value)}
                  placeholder="10XXXXXXXX"
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                  {t.farms.fields.commercialRegistration}
                </label>
                <Input
                  value={commercialRegistration}
                  onChange={(e) => setCommercialRegistration(e.target.value)}
                  placeholder="1010XXXXXX"
                />
              </div>
            )}

            {/* Agricultural Registry Number */}
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                {t.farms.fields.agriculturalRegistry} (رقم السجل الزراعي MEWA)
              </label>
              <Input
                value={agriculturalRegistryNumber}
                onChange={(e) =>
                  setAgriculturalRegistryNumber(e.target.value)
                }
                placeholder="AR-XXXXX"
              />
            </div>

            {/* Notes */}
            <div>
              <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                {t.farms.fields.notes}
              </label>
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="ملاحظات حول النشاط الزراعي أو التراخيص..."
                rows={2}
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setRegisterModalOpen(false)}
              >
                {t.farms.actions.cancel}
              </Button>
              <Button
                type="submit"
                disabled={upsertProfile.isPending}
              >
                {upsertProfile.isPending ? (
                  <RefreshCw className="h-4 w-4 animate-spin me-2" />
                ) : null}
                <span>حفظ وتسجيل المربي</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
