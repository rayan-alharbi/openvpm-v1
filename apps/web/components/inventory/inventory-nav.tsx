"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Package, Layers, ClipboardCheck, ArrowRightLeft } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/lib/i18n";

export const INVENTORY_NAV_ITEMS = [
  {
    href: "/inventory",
    exact: true,
    label: "Products",
    labelAr: "المنتجات",
    icon: Package,
  },
  {
    href: "/inventory/batches",
    label: "Batches & FEFO",
    labelAr: "الدفعات وتواريخ الصلاحية",
    icon: Layers,
  },
  {
    href: "/inventory/cycle-counts",
    label: "Cycle Counts",
    labelAr: "جرد المخزون",
    icon: ClipboardCheck,
  },
  {
    href: "/inventory/transfers",
    label: "Transfers",
    labelAr: "تحويلات الفروع",
    icon: ArrowRightLeft,
  },
];

export function InventoryNav() {
  const pathname = usePathname();
  const { locale } = useTranslation();

  return (
    <div className="flex gap-1 border-b border-border overflow-x-auto pb-px">
      {INVENTORY_NAV_ITEMS.map((item) => {
        const isActive = item.exact
          ? pathname === item.href
          : pathname?.startsWith(item.href);

        const Icon = item.icon;

        return (
          <Link
            key={item.href}
            href={item.href}
            className={cn(
              "flex items-center gap-2 px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors whitespace-nowrap",
              isActive
                ? "border-primary text-primary font-semibold"
                : "border-transparent text-muted-foreground hover:text-foreground hover:border-border"
            )}
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span>{locale === "ar" ? item.labelAr : item.label}</span>
          </Link>
        );
      })}
    </div>
  );
}
