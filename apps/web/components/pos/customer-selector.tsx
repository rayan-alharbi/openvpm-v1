"use client";

import React, { useState, useEffect } from "react";
import {
  User,
  Users,
  Tractor,
  Building2,
  Phone,
  Search,
  X,
  Check,
  Receipt,
  FileCheck2,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { trpc } from "@/lib/trpc";

export interface SelectedCustomer {
  id?: string;
  name: string;
  phone?: string | null;
  vatNumber?: string | null;
  isWalkIn: boolean;
  type?: "individual" | "breeder" | "business";
}

export interface CustomerSelectorProps {
  customer: SelectedCustomer;
  onChangeCustomer: (customer: SelectedCustomer) => void;
  className?: string;
}

// Fallback demo clients for instant response or offline
const DEMO_CLIENTS = [
  {
    id: "demo-client-1",
    firstName: "سعد",
    lastName: "الدوسري (مربي إبل)",
    phone: "0501234567",
    vatNumber: "",
    type: "breeder" as const,
  },
  {
    id: "demo-client-2",
    firstName: "مزرعة الخالدية",
    lastName: "للإنتاج الحيواني",
    phone: "0559876543",
    vatNumber: "300123456700003",
    type: "business" as const,
  },
  {
    id: "demo-client-3",
    firstName: "عبدالله",
    lastName: "العتيبي",
    phone: "0541122334",
    vatNumber: "",
    type: "individual" as const,
  },
];

export function CustomerSelector({
  customer,
  onChangeCustomer,
  className = "",
}: CustomerSelectorProps) {
  const [isSearching, setIsSearching] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [walkInName, setWalkInName] = useState("");
  const [walkInPhone, setWalkInPhone] = useState("");

  // Live client search via tRPC
  const { data: searchResults, isLoading } = trpc.clients.search.useQuery(
    { query: searchTerm.trim() },
    {
      enabled: isSearching && searchTerm.trim().length >= 2,
      retry: false,
    }
  );

  const clientsList = React.useMemo(() => {
    if (searchResults && searchResults.length > 0) {
      return searchResults.map((c) => ({
        id: c.id,
        firstName: c.firstName,
        lastName: c.lastName,
        phone: c.phone || "",
        vatNumber: "",
        type: (c.phone?.startsWith("050") ? "breeder" : "individual") as "individual" | "breeder" | "business",
      }));
    }
    if (searchTerm.trim().length >= 2) {
      const q = searchTerm.toLowerCase();
      return DEMO_CLIENTS.filter(
        (c) =>
          c.firstName.toLowerCase().includes(q) ||
          c.lastName.toLowerCase().includes(q) ||
          c.phone.includes(q) ||
          (c.vatNumber && c.vatNumber.includes(q))
      );
    }
    return DEMO_CLIENTS;
  }, [searchResults, searchTerm]);

  const selectWalkIn = () => {
    setIsSearching(false);
    onChangeCustomer({
      name: walkInName.trim() || "عميل نقدي عابر",
      phone: walkInPhone.trim() || null,
      vatNumber: null,
      isWalkIn: true,
      type: "individual",
    });
  };

  const selectClient = (c: typeof DEMO_CLIENTS[0]) => {
    setIsSearching(false);
    setSearchTerm("");
    onChangeCustomer({
      id: c.id,
      name: `${c.firstName} ${c.lastName}`.trim(),
      phone: c.phone || null,
      vatNumber: c.vatNumber || null,
      isWalkIn: false,
      type: c.type,
    });
  };

  return (
    <div className={`p-3 rounded-lg border bg-card/60 ${className}`} dir="rtl">
      {/* Toggle Header: Walk-in vs Registered */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <User className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          بيانات العميل / المربي
        </div>

        <div className="flex items-center bg-muted/60 p-0.5 rounded-lg border border-border/50 text-[11px]">
          <button
            type="button"
            onClick={selectWalkIn}
            className={`px-2.5 py-1 rounded-md transition-all font-medium ${
              customer.isWalkIn
                ? "bg-background text-foreground shadow-xs font-bold"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            عميل نقدي
          </button>
          <button
            type="button"
            onClick={() => setIsSearching(true)}
            className={`px-2.5 py-1 rounded-md transition-all font-medium ${
              !customer.isWalkIn
                ? "bg-background text-foreground shadow-xs font-bold"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            عميل مسجل / مربي
          </button>
        </div>
      </div>

      {/* Selected Customer Card */}
      {!isSearching && !customer.isWalkIn ? (
        <div className="flex items-center justify-between p-2.5 rounded-lg bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800">
          <div className="flex items-center gap-2.5 overflow-hidden">
            <div className="h-8 w-8 rounded-full bg-emerald-600 text-white flex items-center justify-center shrink-0">
              {customer.type === "breeder" ? (
                <Tractor className="h-4 w-4" />
              ) : customer.type === "business" ? (
                <Building2 className="h-4 w-4" />
              ) : (
                <User className="h-4 w-4" />
              )}
            </div>
            <div className="overflow-hidden">
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-xs text-foreground truncate max-w-[160px]">
                  {customer.name}
                </span>
                {customer.type === "breeder" && (
                  <Badge variant="outline" className="text-[10px] px-1 py-0 border-emerald-400 text-emerald-700 bg-emerald-100/50 dark:bg-emerald-900/50">
                    مربي ماشية
                  </Badge>
                )}
                {customer.vatNumber && (
                  <Badge variant="outline" className="text-[10px] px-1 py-0 border-blue-400 text-blue-700 bg-blue-100/50 dark:bg-blue-900/50">
                    ضريبي B2B
                  </Badge>
                )}
              </div>
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground font-mono mt-0.5">
                {customer.phone && <span>{customer.phone}</span>}
                {customer.vatNumber && (
                  <span className="text-[10px] text-muted-foreground">
                    الرقم الضريبي: {customer.vatNumber}
                  </span>
                )}
              </div>
            </div>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setIsSearching(true)}
            className="h-7 text-xs text-muted-foreground hover:text-foreground shrink-0"
          >
            تغيير
          </Button>
        </div>
      ) : isSearching ? (
        /* Search Box & Dropdown */
        <div className="space-y-2">
          <div className="relative">
            <Search className="absolute start-2.5 top-2.5 h-4 w-4 text-muted-foreground pointer-events-none" />
            <Input
              type="text"
              autoFocus
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="ابحث بالاسم، رقم الجوال أو الرقم الضريبي..."
              className="ps-8 pe-8 h-9 text-xs"
            />
            <button
              type="button"
              onClick={() => setIsSearching(false)}
              className="absolute end-2 top-2 p-1 text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="max-h-48 overflow-y-auto rounded-md border border-border bg-background p-1 divide-y divide-border/40 text-xs">
            {isLoading ? (
              <div className="p-3 text-center text-muted-foreground text-xs">جاري البحث...</div>
            ) : clientsList.length === 0 ? (
              <div className="p-3 text-center text-muted-foreground text-xs">
                لا توجد نتائج مطابقة
              </div>
            ) : (
              clientsList.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => selectClient(c)}
                  className="w-full flex items-center justify-between p-2 text-start hover:bg-accent/60 rounded transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <div className="p-1 rounded bg-muted text-muted-foreground">
                      {c.type === "breeder" ? (
                        <Tractor className="h-3.5 w-3.5" />
                      ) : (
                        <User className="h-3.5 w-3.5" />
                      )}
                    </div>
                    <div>
                      <div className="font-semibold text-foreground text-xs">
                        {c.firstName} {c.lastName}
                      </div>
                      <div className="text-[10px] text-muted-foreground font-mono">
                        {c.phone} {c.vatNumber ? `• ضريبي: ${c.vatNumber}` : ""}
                      </div>
                    </div>
                  </div>
                  <Check className="h-3.5 w-3.5 text-muted-foreground opacity-0 group-hover:opacity-100" />
                </button>
              ))
            )}
          </div>
        </div>
      ) : (
        /* Walk-in Customer Fields */
        <div className="flex items-center gap-2">
          <Input
            type="text"
            value={walkInName}
            onChange={(e) => {
              setWalkInName(e.target.value);
              onChangeCustomer({
                ...customer,
                name: e.target.value.trim() || "عميل نقدي عابر",
              });
            }}
            placeholder="اسم العميل النقدي (اختياري للإيصال)"
            className="h-8 text-xs flex-1"
          />
          <Input
            type="tel"
            value={walkInPhone}
            onChange={(e) => {
              setWalkInPhone(e.target.value);
              onChangeCustomer({
                ...customer,
                phone: e.target.value.trim() || null,
              });
            }}
            placeholder="رقم الجوال (05xxxxxxx)"
            className="h-8 text-xs w-36 font-mono"
            dir="ltr"
          />
        </div>
      )}
    </div>
  );
}
