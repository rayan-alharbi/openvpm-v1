"use client";
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { priceWithMarkup } from "@/lib/inventory/markup";
import { useTranslation } from "@/lib/i18n";

export function MarkupInput({
  cost,
  onApply,
}: {
  cost: string;
  onApply: (price: string) => void;
}) {
  const [markup, setMarkup] = useState("");
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const price = priceWithMarkup(cost, markup);
  return (
    <div className="mt-2 space-y-1">
      <label className="block text-xs text-muted-foreground">
        {isAr ? "هامش الربح على التكلفة (%)" : "Markup on cost (%)"}
        <Input
          type="number"
          min="0"
          step="0.01"
          value={markup}
          onChange={(event) => setMarkup(event.target.value)}
          className="mt-1 h-8"
        />
      </label>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={price === null}
        onClick={() => {
          if (price !== null) onApply(price);
        }}
      >
        {isAr ? "تطبيق الهامش" : "Apply markup"}
      </Button>
      <p className="text-xs text-muted-foreground">
        {price === null
          ? isAr
            ? "أدخل تكلفة الوحدة ونسبة هامش الربح."
            : "Enter cost per unit and a markup percentage."
          : isAr
            ? `سعر بيع الوحدة: ${price}. احفظ المنتج لاعتماد هذا السعر.`
            : `Selling price per unit: ${price}. Save the product to keep this price.`}
      </p>
    </div>
  );
}
