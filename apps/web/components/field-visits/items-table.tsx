"use client";

import React, { useId, useState } from "react";
import {
  Plus,
  CheckCircle2,
  XCircle,
  Package,
  Stethoscope,
  FlaskConical,
  Syringe,
  Trash2,
  Clock,
  Layers,
  Archive,
} from "lucide-react";
import {
  FieldVisitItem,
  FieldVisitItemStatus,
  FieldVisitItemType,
} from "./types";
import {
  MOCK_CATALOG_ITEMS,
} from "./mock-data";
import {
  formatSAR,
  getItemStatusBadge,
  getItemTypeLabel,
} from "./utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/utils";

interface ItemsTableProps {
  items: FieldVisitItem[];
  onAddItem: (item: Omit<FieldVisitItem, "id" | "fieldVisitId">) => void;
  onUpdateItemStatus: (itemId: string, status: FieldVisitItemStatus) => void;
  onRemoveItem: (itemId: string) => void;
  readOnly?: boolean;
  defaultHeadCount?: number | null;
}

export function ItemsTable({
  items,
  onAddItem,
  onUpdateItemStatus,
  onRemoveItem,
  readOnly = false,
  defaultHeadCount,
}: ItemsTableProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const confirm = useConfirm();
  const fieldId = useId();
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [itemType, setItemType] = useState<FieldVisitItemType>("service");
  const [selectedCatalogId, setSelectedCatalogId] = useState<string>("");
  const [customName, setCustomName] = useState<string>("");
  const [itemHeadCount, setItemHeadCount] = useState<string>(
    defaultHeadCount !== null && defaultHeadCount !== undefined
      ? String(defaultHeadCount)
      : ""
  );
  // Kept as text: clamping on every keystroke turned a cleared field into
  // "1", so typing 5 after backspace produced 15.
  const [quantityInput, setQuantityInput] = useState<string>("1");
  const parsedQuantity = parseInt(quantityInput, 10);
  const quantity = Number.isFinite(parsedQuantity) && parsedQuantity >= 1 ? parsedQuantity : 0;
  const defaultHeadCountText =
    defaultHeadCount !== null && defaultHeadCount !== undefined
      ? String(defaultHeadCount)
      : "";

  // The head-count default was captured once at mount, so after switching
  // visits (or recounting) new items were pre-filled with a stale count.
  const openAddForm = () => {
    setItemHeadCount(defaultHeadCountText);
    setIsAddOpen(true);
  };
  const [unitPriceSAR, setUnitPriceSAR] = useState<string>("0");
  const [notes, setNotes] = useState<string>("");

  const handleSelectCatalog = (catId: string) => {
    setSelectedCatalogId(catId);
    const cat = MOCK_CATALOG_ITEMS.find((c) => c.id === catId);
    if (cat) {
      setItemType(cat.type);
      setCustomName(cat.name);
      setUnitPriceSAR((cat.unitPriceCents / 100).toFixed(2));
    }
  };

  const handleSaveNewItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customName.trim()) return;

    const unitCents = Math.round(parseFloat(unitPriceSAR || "0") * 100);
    if (!Number.isFinite(unitCents) || unitCents < 0) return;
    if (quantity < 1) return;
    const parsedHeadCount =
      itemHeadCount.trim() === "" ? null : parseInt(itemHeadCount, 10);
    const totalCents = unitCents * (quantity || 1);

    onAddItem({
      itemType,
      name: customName.trim(),
      catalogItemId: selectedCatalogId || null,
      // Negative or non-numeric head counts are treated as "not assigned".
      headCountCovered:
        parsedHeadCount === null ||
        !Number.isFinite(parsedHeadCount) ||
        parsedHeadCount < 0
          ? null
          : parsedHeadCount,
      quantity: quantity || 1,
      unitPriceCents: unitCents,
      totalPriceCents: totalCents,
      status: "executed",
      inventoryDeducted: false,
      notes: notes.trim() || null,
      executionProvenance: isAr
        ? "تنفيذ فوري أثناء الزيارة الميدانية"
        : "Performed on site during the field visit",
    });

    // Reset Form
    setIsAddOpen(false);
    setItemType("service");
    setSelectedCatalogId("");
    setCustomName("");
    setQuantityInput("1");
    setUnitPriceSAR("0");
    setNotes("");
  };

  const totalCents = items.reduce(
    (sum, item) => (item.status !== "cancelled" ? sum + item.totalPriceCents : sum),
    0
  );

  const getItemIcon = (type: FieldVisitItemType) => {
    switch (type) {
      case "service":
        return <Syringe className="h-4 w-4 text-emerald-600" />;
      case "examination":
        return <Stethoscope className="h-4 w-4 text-blue-600" />;
      case "test":
        return <FlaskConical className="h-4 w-4 text-purple-600" />;
      case "consumable":
        return <Package className="h-4 w-4 text-amber-600" />;
      default:
        return <Layers className="h-4 w-4 text-muted-foreground" />;
    }
  };

  return (
    <div className="rounded-xl border border-border bg-card p-4 sm:p-5 shadow-sm space-y-4">
      {/* Header and Add Item Button */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border/60">
        <div>
          <h3 className="text-base font-semibold text-foreground">
            {isAr
              ? "جدول الخدمات والفحوصات والمستهلكات المنفذة"
              : "Services, Procedures & Consumables"}
          </h3>
          <p className="text-xs text-muted-foreground">
            {isAr
              ? "تسجيل كل إجراء سريري أو فحص أو مستهلك مع عدد الرؤوس الخاص به وحالة خصم المخزون"
              : "Log each clinical procedure, test, or consumable with head count coverage and inventory status"}
          </p>
        </div>

        {!readOnly && (
          <Button
            size="sm"
            onClick={openAddForm}
            className="h-9 px-3.5 gap-1.5 self-start sm:self-auto"
          >
            <Plus className="h-4 w-4" />
            <span>{isAr ? "إضافة خدمة أو مستهلك" : "Add Service or Item"}</span>
          </Button>
        )}
      </div>

      {/* Modal / Inline Add Form */}
      {isAddOpen && (
        <form
          onSubmit={handleSaveNewItem}
          className="p-4 rounded-xl border border-primary/40 bg-primary/5 space-y-4 animate-in fade-in-50 duration-150"
        >
          <div className="flex items-center justify-between pb-2 border-b border-primary/20">
            <h4 className="text-sm font-bold text-primary flex items-center gap-1.5">
              <Plus className="h-4 w-4" />
              <span>{isAr ? "إدراج بند جديد في الزيارة" : "Add Line Item to Visit"}</span>
            </h4>
            <button
              type="button"
              onClick={() => setIsAddOpen(false)}
              className="text-muted-foreground hover:text-foreground text-xs"
            >
              {isAr ? "إلغاء" : "Cancel"}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label
                htmlFor={`${fieldId}-type`}
                className="block text-xs font-semibold text-foreground mb-1"
              >
                {isAr ? "نوع البند *" : "Item Type *"}
              </label>
              <select
                id={`${fieldId}-type`}
                value={itemType}
                onChange={(e) =>
                  setItemType(e.target.value as FieldVisitItemType)
                }
                className="w-full h-9 px-2 text-xs rounded-md border border-input bg-background focus:ring-1 focus:ring-primary focus:outline-none"
              >
                <option value="service">{isAr ? "خدمة بيطرية" : "Veterinary Service"}</option>
                <option value="examination">{isAr ? "فحص سريري" : "Clinical Exam"}</option>
                <option value="test">{isAr ? "فحص مخبري / عينات" : "Lab Test / Sample"}</option>
                <option value="consumable">{isAr ? "مستهلكات ومستلزمات" : "Consumable / Meds"}</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor={`${fieldId}-name`}
                className="block text-xs font-semibold text-foreground mb-1"
              >
                {isAr ? "اختر من الدليل أو اكتب اسماً مخصصاً *" : "Select from Catalog or Enter Name *"}
              </label>
              <div className="flex gap-2">
                <select
                  aria-label={isAr ? "دليل الخدمات" : "Service catalog"}
                  value={selectedCatalogId}
                  onChange={(e) => handleSelectCatalog(e.target.value)}
                  className="w-1/2 h-9 px-2 text-xs rounded-md border border-input bg-background focus:ring-1 focus:ring-primary focus:outline-none"
                >
                  <option value="">
                    {isAr ? "-- اختر من دليل الخدمات --" : "-- Select from Service Catalog --"}
                  </option>
                  {MOCK_CATALOG_ITEMS.map((c) => (
                    <option key={c.id} value={c.id}>
                      [{getItemTypeLabel(c.type, locale)}] {c.name}
                    </option>
                  ))}
                </select>

                <input
                  id={`${fieldId}-name`}
                  type="text"
                  required
                  placeholder={isAr ? "اسم الخدمة أو المستهلك..." : "Service or item name..."}
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  className="w-1/2 h-9 px-2.5 text-xs rounded-md border border-input bg-background focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label
                htmlFor={`${fieldId}-heads`}
                className="block text-xs font-semibold text-foreground mb-1"
              >
                {isAr ? "عدد الرؤوس للبند" : "Heads Covered"}
              </label>
              <input
                id={`${fieldId}-heads`}
                type="number"
                min="0"
                placeholder={isAr ? "اتركه فارغاً لغير المحدد" : "Leave blank if N/A"}
                value={itemHeadCount}
                onChange={(e) => setItemHeadCount(e.target.value)}
                className="w-full h-9 px-2.5 text-xs rounded-md border border-input bg-background focus:ring-1 focus:ring-primary focus:outline-none"
              />
              <span className="text-[10px] text-muted-foreground">
                {isAr ? "مستقل عن إجمالي الزيارة" : "Independent of the visit total"}
              </span>
            </div>

            <div>
              <label
                htmlFor={`${fieldId}-qty`}
                className="block text-xs font-semibold text-foreground mb-1"
              >
                {isAr ? "الكمية *" : "Quantity *"}
              </label>
              <input
                id={`${fieldId}-qty`}
                type="number"
                min="1"
                required
                step="1"
                inputMode="numeric"
                value={quantityInput}
                onChange={(e) => setQuantityInput(e.target.value)}
                className="w-full h-9 px-2.5 text-xs rounded-md border border-input bg-background focus:ring-1 focus:ring-primary focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor={`${fieldId}-price`}
                className="block text-xs font-semibold text-foreground mb-1"
              >
                {isAr ? "سعر الوحدة (ر.س) *" : "Unit price (SAR) *"}
              </label>
              <input
                id={`${fieldId}-price`}
                type="number"
                step="0.01"
                min="0"
                required
                value={unitPriceSAR}
                onChange={(e) => setUnitPriceSAR(e.target.value)}
                className="w-full h-9 px-2.5 text-xs rounded-md border border-input bg-background focus:ring-1 focus:ring-primary focus:outline-none"
              />
            </div>

            <div className="flex items-end gap-2">
              <Button
                type="submit"
                size="sm"
                className="w-full h-9 bg-primary text-primary-foreground font-semibold"
              >
                {isAr ? "إضافة البند" : "Add item"}
              </Button>
            </div>
          </div>
        </form>
      )}

      {/* Responsive Table / Cards */}
      {items.length === 0 ? (
        <div className="p-8 text-center rounded-lg border border-dashed border-border/80 text-muted-foreground">
          <Layers className="h-8 w-8 mx-auto mb-2 text-muted-foreground/60" />
          <p className="text-sm font-semibold">
            {isAr ? "لم يتم إدراج أي بنود في هذه الزيارة بعد" : "No items added to this visit yet"}
          </p>
          <p className="text-xs mt-1">
            {isAr ? (
              <>انقر على &ldquo;إضافة خدمة أو مستهلك&rdquo; لتسجيل الفحوصات أو التطعيمات أو المواد المصروفة.</>
            ) : (
              <>Click &ldquo;Add Service or Item&rdquo; to record exams, vaccinations or dispensed supplies.</>
            )}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border/70">
          <table className="w-full text-start text-xs border-collapse">
            <thead>
              <tr className="bg-muted/50 border-b border-border/80 text-muted-foreground">
                <th className="py-2.5 px-3 text-start font-semibold">{isAr ? "النوع" : "Type"}</th>
                <th className="py-2.5 px-3 text-start font-semibold">{isAr ? "اسم البند / الخدمة" : "Item / service"}</th>
                <th className="py-2.5 px-3 text-center font-semibold">{isAr ? "الرؤوس المشمولة" : "Heads covered"}</th>
                <th className="py-2.5 px-3 text-center font-semibold">{isAr ? "الكمية" : "Qty"}</th>
                <th className="py-2.5 px-3 text-end font-semibold">{isAr ? "سعر الوحدة" : "Unit price"}</th>
                <th className="py-2.5 px-3 text-end font-semibold">{isAr ? "الإجمالي" : "Total"}</th>
                <th className="py-2.5 px-3 text-center font-semibold">{isAr ? "حالة التنفيذ" : "Status"}</th>
                <th className="py-2.5 px-3 text-center font-semibold">{isAr ? "حالة المخزون" : "Inventory"}</th>
                {!readOnly && (
                  <th className="py-2.5 px-3 text-center font-semibold">{isAr ? "إجراءات" : "Actions"}</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {items.map((item) => {
                const statusBadge = getItemStatusBadge(item.status, locale);
                const isCancelled = item.status === "cancelled";

                return (
                  <tr
                    key={item.id}
                    className={cn(
                      "hover:bg-muted/30 transition-colors",
                      isCancelled && "opacity-60 bg-muted/20"
                    )}
                  >
                    {/* Item Type */}
                    <td className="py-3 px-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        {getItemIcon(item.itemType)}
                        <span className="font-medium">
                          {getItemTypeLabel(item.itemType, locale)}
                        </span>
                      </div>
                    </td>

                    {/* Item Name & Provenance */}
                    <td className="py-3 px-3">
                      <div className="font-semibold text-foreground">
                        {item.name}
                      </div>
                      {item.executionProvenance && (
                        <div className="text-[11px] text-muted-foreground font-mono mt-0.5">
                          {item.executionProvenance}
                        </div>
                      )}
                    </td>

                    {/* Head Count Covered per line item */}
                    <td className="py-3 px-3 text-center whitespace-nowrap">
                      {item.headCountCovered !== null &&
                      item.headCountCovered !== undefined ? (
                        <span className="font-mono font-bold text-foreground">
                          {item.headCountCovered} {isAr ? "رأس" : "head"}
                        </span>
                      ) : (
                        <span className="text-muted-foreground text-[11px]">
                          {isAr ? "غير مخصص" : "Not assigned"}
                        </span>
                      )}
                    </td>

                    {/* Quantity */}
                    <td className="py-3 px-3 text-center font-mono font-medium whitespace-nowrap">
                      {item.quantity}
                    </td>

                    {/* Unit Price */}
                    <td className="py-3 px-3 text-end font-mono whitespace-nowrap text-muted-foreground">
                      {formatSAR(item.unitPriceCents, locale)}
                    </td>

                    {/* Total Price */}
                    <td className="py-3 px-3 text-end font-mono font-bold text-foreground whitespace-nowrap">
                      {formatSAR(item.totalPriceCents, locale)}
                    </td>

                    {/* Execution Status */}
                    <td className="py-3 px-3 text-center whitespace-nowrap">
                      <Badge variant={statusBadge.variant} className="text-[11px]">
                        {statusBadge.label}
                      </Badge>
                    </td>

                    {/* Inventory Status (for consumables) */}
                    <td className="py-3 px-3 text-center whitespace-nowrap">
                      {item.itemType === "consumable" ? (
                        item.inventoryDeducted ? (
                          <Badge
                            variant="success"
                            className="text-[10px] gap-1 bg-emerald-100 text-emerald-800"
                          >
                            <Archive className="h-3 w-3" />
                            <span>{isAr ? "مخصوم من المستودع" : "Deducted from stock"}</span>
                          </Badge>
                        ) : (
                          <Badge
                            variant="warning"
                            className="text-[10px] gap-1 bg-amber-100 text-amber-800"
                          >
                            <Clock className="h-3 w-3" />
                            <span>{isAr ? "بانتظار الفوترة/الخصم" : "Awaiting billing / deduction"}</span>
                          </Badge>
                        )
                      ) : (
                        <span className="text-muted-foreground text-[11px]">—</span>
                      )}
                    </td>

                    {/* Actions */}
                    {!readOnly && (
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <div className="flex items-center justify-center gap-1">
                          {item.status === "planned" && (
                            <button
                              type="button"
                              title={isAr ? "تأكيد التنفيذ الميداني" : "Mark as performed"}
                              aria-label={
                                isAr
                                  ? `تأكيد تنفيذ ${item.name}`
                                  : `Mark ${item.name} as performed`
                              }
                              onClick={() =>
                                onUpdateItemStatus(item.id, "executed")
                              }
                              className="p-1 rounded text-emerald-600 hover:bg-emerald-50"
                            >
                              <CheckCircle2 className="h-4 w-4" />
                            </button>
                          )}

                          {item.status !== "cancelled" && (
                            <button
                              type="button"
                              title={isAr ? "إلغاء البند" : "Cancel item"}
                              aria-label={
                                isAr ? `إلغاء البند ${item.name}` : `Cancel item ${item.name}`
                              }
                              onClick={async () => {
                                // Cancelling can't be undone from this table
                                // and drops the line from the invoice total.
                                if (
                                  !(await confirm({
                                    title: isAr ? "إلغاء البند؟" : "Cancel this item?",
                                    description: isAr
                                      ? `سيُستبعد البند "${item.name}" من إجمالي الزيارة ويبقى ظاهراً في السجل كبند ملغي.`
                                      : `"${item.name}" will be excluded from the visit total and kept on record as cancelled.`,
                                    confirmLabel: isAr ? "إلغاء البند" : "Cancel item",
                                    cancelLabel: isAr ? "رجوع" : "Back",
                                    destructive: true,
                                  }))
                                )
                                  return;
                                onUpdateItemStatus(item.id, "cancelled");
                              }}
                              className="p-1 rounded text-amber-600 hover:bg-amber-50"
                            >
                              <XCircle className="h-4 w-4" />
                            </button>
                          )}

                          <button
                            type="button"
                            title={isAr ? "حذف البند" : "Delete item"}
                            aria-label={
                              isAr ? `حذف البند ${item.name}` : `Delete item ${item.name}`
                            }
                            onClick={async () => {
                              if (
                                !(await confirm({
                                  title: isAr ? "حذف البند؟" : "Delete this item?",
                                  description: isAr
                                    ? `سيُحذف البند "${item.name}" من الزيارة. لإبقائه في السجل استخدم "إلغاء البند" بدلاً من ذلك.`
                                    : `"${item.name}" will be removed from the visit. To keep it on record, cancel the item instead.`,
                                  confirmLabel: isAr ? "حذف" : "Delete",
                                  destructive: true,
                                }))
                              )
                                return;
                              onRemoveItem(item.id);
                            }}
                            className="p-1 rounded text-red-500 hover:bg-red-50"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Summary Row */}
      {items.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-border/80">
          <div className="text-xs text-muted-foreground">
            {isAr
              ? `إجمالي البنود: ${items.length} (منفذ: ${items.filter((i) => i.status === "executed").length}، ملغي: ${items.filter((i) => i.status === "cancelled").length})`
              : `Items: ${items.length} (performed: ${items.filter((i) => i.status === "executed").length}, cancelled: ${items.filter((i) => i.status === "cancelled").length})`}
          </div>

          <div className="flex items-center gap-3 self-end sm:self-auto">
            <span className="text-xs font-semibold text-muted-foreground">
              {isAr ? "المجموع الإجمالي للزيارة:" : "Visit grand total:"}
            </span>
            <span className="text-base font-bold font-mono text-primary">
              {formatSAR(totalCents, locale)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
