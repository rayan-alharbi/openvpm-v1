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
import { useTranslation } from "@/lib/i18n";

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

interface ClientPickerRecord {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
  vatNumber: string;
  type: "individual" | "breeder" | "business";
}

export function CustomerSelector({
  customer,
  onChangeCustomer,
  className = "",
}: CustomerSelectorProps) {
  const { locale, dir } = useTranslation();
  const isAr = locale === "ar";
  const [isSearching, setIsSearching] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [walkInName, setWalkInName] = useState("");
  const [walkInPhone, setWalkInPhone] = useState("");

  // After a sale (or parking a cart) the page resets the customer to the default
  // walk-in; clear the typed name/phone too so they don't leak into the next sale.
  // Detect the reset by "the customer no longer carries what was typed" rather
  // than by matching the default name text, which differs per language/dictionary.
  const isDefaultWalkIn =
    customer.isWalkIn &&
    !customer.id &&
    !customer.phone &&
    (walkInName.trim() === "" || customer.name !== walkInName.trim());
  useEffect(() => {
    if (isDefaultWalkIn) {
      setWalkInName("");
      setWalkInPhone("");
    }
  }, [isDefaultWalkIn]);

  // Live client search & recent clients via tRPC (no hardcoded fake demo clients)
  const trimmedSearch = searchTerm.trim();
  const { data: searchResults, isLoading: isSearchLoading, error: searchError } =
    trpc.clients.search.useQuery(
      { query: trimmedSearch },
      {
        enabled: isSearching && trimmedSearch.length >= 2,
        retry: false,
      }
    );
  const {
    data: recentClientsData,
    isLoading: isRecentLoading,
    error: recentError,
  } =
    trpc.clients.list.useQuery(
      { limit: 15, offset: 0 },
      {
        enabled: isSearching && trimmedSearch.length < 2,
        retry: false,
      }
    );

  const isLoading =
    trimmedSearch.length >= 2 ? isSearchLoading : isRecentLoading;
  const listError = trimmedSearch.length >= 2 ? searchError : recentError;

  const clientsList: ClientPickerRecord[] = React.useMemo(() => {
    const raw =
      trimmedSearch.length >= 2
        ? searchResults ?? []
        : recentClientsData?.items ?? [];
    return raw.map((c: any) => ({
      id: c.id,
      firstName: c.firstName ?? "",
      lastName: c.lastName ?? "",
      phone: c.phone || "",
      vatNumber: c.vatNumber || "",
      // Use the client's recorded type only. Guessing "breeder" from a 050
      // mobile prefix mislabelled ordinary pet owners.
      type: (c.type === "breeder" || c.type === "business" ? c.type : "individual") as
        | "individual"
        | "breeder"
        | "business",
    }));
  }, [trimmedSearch, searchResults, recentClientsData?.items]);

  const selectWalkIn = () => {
    setIsSearching(false);
    onChangeCustomer({
      name: walkInName.trim() || (isAr ? "عميل نقدي عابر" : "Walk-in Customer"),
      phone: walkInPhone.trim() || null,
      vatNumber: null,
      isWalkIn: true,
      type: "individual",
    });
  };

  const selectClient = (c: ClientPickerRecord) => {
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
    <div className={`p-3 rounded-lg border bg-card/60 ${className}`} dir={dir}>
      {/* Toggle Header: Walk-in vs Registered */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <User className="h-4 w-4 text-primary" />
          {isAr ? "بيانات العميل / المربي" : "Customer / Breeder"}
        </div>

        <div className="flex items-center bg-muted/60 p-0.5 rounded-lg border border-border/50 text-[11px]">
          <button
            type="button"
            onClick={selectWalkIn}
            aria-pressed={customer.isWalkIn}
            className={`px-2.5 py-1 rounded-md transition-all font-medium ${
              customer.isWalkIn
                ? "bg-background text-foreground shadow-xs font-bold"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {isAr ? "عميل نقدي" : "Walk-in"}
          </button>
          <button
            type="button"
            onClick={() => setIsSearching(true)}
            aria-pressed={!customer.isWalkIn}
            className={`px-2.5 py-1 rounded-md transition-all font-medium ${
              !customer.isWalkIn
                ? "bg-background text-foreground shadow-xs font-bold"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {isAr ? "عميل مسجل / مربي" : "Registered"}
          </button>
        </div>
      </div>

      {/* Selected Customer Card */}
      {!isSearching && !customer.isWalkIn ? (
        <div className="flex items-center justify-between p-2.5 rounded-lg bg-success-subtle border border-success/30">
          <div className="flex items-center gap-2.5 overflow-hidden">
            <div className="h-8 w-8 rounded-full bg-primary text-primary-foreground flex items-center justify-center shrink-0">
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
                  <Badge variant="outline" className="text-[10px] px-1 py-0 border-success/40 text-success bg-success-subtle">
                    {isAr ? "مربي ماشية" : "Breeder"}
                  </Badge>
                )}
                {customer.vatNumber && (
                  <Badge variant="outline" className="text-[10px] px-1 py-0 border-info/40 text-info bg-info-subtle">
                    {isAr ? "ضريبي B2B" : "B2B VAT"}
                  </Badge>
                )}
              </div>
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground font-mono mt-0.5">
                {customer.phone && <span>{customer.phone}</span>}
                {customer.vatNumber && (
                  <span className="text-[10px] text-muted-foreground">
                    {isAr ? "الرقم الضريبي:" : "VAT:"} {customer.vatNumber}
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
            {isAr ? "تغيير" : "Change"}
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
              aria-label={isAr ? "بحث عن عميل" : "Search clients"}
              placeholder={
                isAr
                  ? "ابحث بالاسم أو رقم الجوال أو البريد الإلكتروني..."
                  : "Search by name, mobile, or email..."
              }
              className="ps-8 pe-8 h-9 text-xs"
            />
            <button
              type="button"
              onClick={() => setIsSearching(false)}
              aria-label={isAr ? "إغلاق البحث" : "Close search"}
              className="absolute end-2 top-2 p-1 text-muted-foreground hover:text-foreground rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="max-h-48 overflow-y-auto rounded-md border border-border bg-background p-1 divide-y divide-border/40 text-xs">
            {isLoading ? (
              <div className="p-3 text-center text-muted-foreground text-xs">
                {isAr ? "جاري البحث..." : "Searching..."}
              </div>
            ) : listError ? (
              <div role="alert" className="p-3 text-center text-destructive text-xs">
                {isAr ? "تعذر تحميل العملاء. حاول مرة أخرى." : "Couldn't load clients. Please try again."}
              </div>
            ) : clientsList.length === 0 ? (
              <div className="p-3 text-center text-muted-foreground text-xs">
                {isAr ? "لا توجد نتائج مطابقة" : "No matching clients"}
              </div>
            ) : (
              clientsList.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => selectClient(c)}
                  className="group w-full flex items-center justify-between p-2 text-start hover:bg-accent/60 rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                      <div className="text-[10px] text-muted-foreground tabular-data">
                        {c.phone} {c.vatNumber ? `• ${isAr ? "ضريبي" : "VAT"}: ${c.vatNumber}` : ""}
                      </div>
                    </div>
                  </div>
                  <Check className="h-3.5 w-3.5 text-primary opacity-0 group-hover:opacity-100 transition-opacity" />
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
                name: e.target.value.trim() || (isAr ? "عميل نقدي عابر" : "Walk-in Customer"),
              });
            }}
            aria-label={isAr ? "اسم العميل النقدي" : "Walk-in customer name"}
            placeholder={isAr ? "اسم العميل النقدي (اختياري)" : "Walk-in name (optional)"}
            className="h-8 text-xs flex-1 min-w-0"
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
            aria-label={isAr ? "جوال العميل النقدي" : "Walk-in customer mobile"}
            placeholder={isAr ? "الجوال (05xxxx)" : "Mobile (05xxxx)"}
            className="h-8 text-xs w-40 shrink-0 font-mono"
            dir="ltr"
          />
        </div>
      )}
    </div>
  );
}
