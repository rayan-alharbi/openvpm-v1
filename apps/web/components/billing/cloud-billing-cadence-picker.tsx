"use client";

import { CalendarDays, Check, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  CLOUD_BILLING_OPTIONS,
  type BillingCadence,
} from "@/lib/billing/catalog";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/lib/i18n";

// Arabic copy for the catalog options, which only carry English text.
const CADENCE_COPY_AR: Record<BillingCadence, { name: string; interval: string; supporting: string }> = {
  month: {
    name: "شهري",
    interval: "/شهرياً",
    supporting: "ادفع شهراً بشهر، وألغِ في أي وقت.",
  },
  year: {
    name: "سنوي",
    interval: "/سنوياً",
    supporting: "شهران مجاناً، ويُحاسب مرة واحدة كل سنة.",
  },
};

interface CloudBillingCadencePickerProps {
  value: BillingCadence;
  onValueChange: (cadence: BillingCadence) => void;
  locationCount?: number;
  availableCadences?: BillingCadence[];
  disabled?: boolean;
}

function dollars(value: number) {
  return `$${value.toLocaleString("en-US")}`;
}

/** Display copy for one cadence option in the current UI language. */
function cadenceOptionCopy(
  option: (typeof CLOUD_BILLING_OPTIONS)[number],
  isAr: boolean,
): { name: string; interval: string; supporting: string } {
  if (isAr) return CADENCE_COPY_AR[option.cadence];
  return {
    name: option.name,
    interval: option.shortIntervalLabel,
    supporting: option.supportingText,
  };
}

export function CloudBillingCadencePicker({
  value,
  onValueChange,
  locationCount = 1,
  availableCadences = ["month", "year"],
  disabled = false,
}: CloudBillingCadencePickerProps) {
  const { locale } = useTranslation();
  const isAr = locale === "ar";
  const normalizedLocationCount = Math.max(1, locationCount);

  return (
    <fieldset disabled={disabled} className="min-w-0 w-full max-w-full">
      <legend className="font-heading text-base font-semibold">
        {isAr ? "اختر دورة الفوترة" : "Choose a billing schedule"}
      </legend>
      <p className="mt-1 text-sm text-muted-foreground">
        {isAr
          ? "خطة سحابية واحدة بعدد غير محدود من الموظفين. الاشتراك السنوي يشمل شهرين مجاناً."
          : "One Cloud plan with unlimited staff. Annual billing includes two months free."}
      </p>

      <div className="mt-4 grid min-w-0 w-full max-w-full gap-3 sm:grid-cols-2">
        {CLOUD_BILLING_OPTIONS.map((option) => {
          const selected = option.cadence === value;
          const available = availableCadences.includes(option.cadence);
          const total = option.priceUsd * normalizedLocationCount;
          const savings = option.savingsUsd * normalizedLocationCount;
          const Icon = option.cadence === "year" ? CalendarDays : RefreshCw;
          const copy = cadenceOptionCopy(option, isAr);

          return (
            <label
              key={option.cadence}
              className={cn(
                "block min-w-0 max-w-full rounded-lg outline-none transition-opacity focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2",
                available && !disabled
                  ? "cursor-pointer"
                  : "cursor-not-allowed opacity-55",
              )}
            >
              <input
                type="radio"
                name="billing-cadence"
                value={option.cadence}
                checked={selected}
                disabled={disabled || !available}
                onChange={() => onValueChange(option.cadence)}
                className="sr-only"
              />
              <Card
                className={cn(
                  "min-w-0 max-w-full h-full shadow-none transition-colors",
                  selected
                    ? "border-primary bg-primary/5 ring-1 ring-primary"
                    : "hover:border-primary/40",
                )}
              >
                <CardHeader className="gap-3 p-4 pb-3">
                  <div className="flex items-start justify-between gap-3">
                    <span className="flex size-9 items-center justify-center rounded-md bg-primary/10 text-primary">
                      <Icon className="size-4" aria-hidden="true" />
                    </span>
                    {savings > 0 ? (
                      <Badge variant="success">
                        {isAr ? `وفّر ${dollars(savings)}` : `Save ${dollars(savings)}`}
                      </Badge>
                    ) : null}
                  </div>
                  <div>
                    <CardTitle className="text-base">{copy.name}</CardTitle>
                    <CardDescription className="mt-1">
                      {copy.supporting}
                    </CardDescription>
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 p-4 pt-0">
                  <div>
                    <span className="font-heading text-2xl font-bold" dir="ltr">
                      {dollars(total)}
                    </span>
                    <span className="ms-1 text-sm text-muted-foreground">
                      {copy.interval}
                    </span>
                    {normalizedLocationCount > 1 ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {isAr
                          ? `${dollars(option.priceUsd)} لكل فرع نشط`
                          : `${dollars(option.priceUsd)} per active location`}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                    <span className="flex items-center gap-2">
                      <Check
                        className="size-3.5 text-primary"
                        aria-hidden="true"
                      />
                      {isAr ? "عدد غير محدود من الموظفين" : "Unlimited staff included"}
                    </span>
                    <span className="flex items-center gap-2">
                      <Check
                        className="size-3.5 text-primary"
                        aria-hidden="true"
                      />
                      {isAr ? "دفع آمن عبر Stripe" : "Secure checkout powered by Stripe"}
                    </span>
                  </div>

                  {!available ? (
                    <p className="text-xs font-medium text-destructive">
                      {isAr ? "غير متاح مؤقتاً" : "Temporarily unavailable"}
                    </p>
                  ) : null}
                </CardContent>
              </Card>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
