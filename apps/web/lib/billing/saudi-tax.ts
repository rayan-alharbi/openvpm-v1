/**
 * Saudi Arabia (ZATCA) VAT and Financial Math Engine
 *
 * Implements deterministic integer arithmetic in exact halalas (1 SAR = 100 Halalas)
 * adhering to ZATCA / GAZT e-invoicing standards, UBL 2.1 specifications, and Saudi tax law.
 *
 * Key capabilities:
 * 1. Exact Halala integer math with BigInt determinism (no floating-point rounding drifts).
 * 2. Standard VAT 15% (1500 basis points), Zero-rated 0%, Exempt 0%, Out of scope 0%.
 * 3. Tax-exclusive and Tax-inclusive pricing (base = round(gross * 10000 / 11500), tax = gross - base).
 * 4. Proportional invoice-level discount distribution via the Largest-Remainder (Hamilton) method.
 * 5. Line-level discounts (fixed halalas or percentage) applied before tax.
 * 6. Fractional quantity support (up to 3 decimal places e.g. 2.500 units @ 100.00 SAR).
 * 7. Multi-line halala rounding fixtures and category summaries matching ZATCA requirements.
 * 8. Credit note tax reversal calculation.
 */

import { BILLING_MAX_MONEY_CENTS } from "./policy";

export const HALALAS_PER_SAR = 100;
export const STANDARD_VAT_BASIS_POINTS = 1500; // 15.00%
export const BASIS_POINTS_DENOMINATOR = 10_000n;
export const QUANTITY_PRECISION_DENOMINATOR = 1000n; // 3 decimal places
export const SAUDI_MAX_HALALAS = BILLING_MAX_MONEY_CENTS; // 9,999,999,999 halalas (99.99M SAR)

export type SaudiTaxCategory =
  | "standard_15"
  | "zero_rated"
  | "exempt"
  | "out_of_scope";

export type ZatcaTaxCategoryCode = "S" | "Z" | "E" | "O";

export interface SaudiTaxCategoryConfig {
  code: SaudiTaxCategory;
  zatcaCode: ZatcaTaxCategoryCode;
  basisPoints: number;
  percentString: string;
  nameEn: string;
  nameAr: string;
}

export const SAUDI_TAX_CATEGORIES: Record<SaudiTaxCategory, SaudiTaxCategoryConfig> = {
  standard_15: {
    code: "standard_15",
    zatcaCode: "S",
    basisPoints: 1500,
    percentString: "15.00",
    nameEn: "Standard Rate (15%)",
    nameAr: "النسبة الأساسية (15%)",
  },
  zero_rated: {
    code: "zero_rated",
    zatcaCode: "Z",
    basisPoints: 0,
    percentString: "0.00",
    nameEn: "Zero Rated (0%)",
    nameAr: "نسبة الصفر (0%)",
  },
  exempt: {
    code: "exempt",
    zatcaCode: "E",
    basisPoints: 0,
    percentString: "0.00",
    nameEn: "Exempt (0%)",
    nameAr: "معفى من الضريبة (0%)",
  },
  out_of_scope: {
    code: "out_of_scope",
    zatcaCode: "O",
    basisPoints: 0,
    percentString: "0.00",
    nameEn: "Out of Scope (0%)",
    nameAr: "خارج نطاق الضريبة (0%)",
  },
};

/** Predefined ZATCA Exemption Reason Codes */
export const ZATCA_EXEMPTION_REASONS = {
  // Zero-rated reasons
  VET_MEDICAL_SUPPLIES: {
    code: "VATEX-SA-34-1",
    textEn: "Qualifying veterinary medicines and medical supplies",
    textAr: "الأدوية البيطرية والتجهيزات الطبية المؤهلة",
    category: "zero_rated" as SaudiTaxCategory,
  },
  EXPORT_GOODS: {
    code: "VATEX-SA-29",
    textEn: "Export of goods outside GCC",
    textAr: "تصدير السلع خارج دول مجلس التعاون",
    category: "zero_rated" as SaudiTaxCategory,
  },
  EXPORT_SERVICES: {
    code: "VATEX-SA-30",
    textEn: "Export of services outside GCC",
    textAr: "تصدير الخدمات خارج دول مجلس التعاون",
    category: "zero_rated" as SaudiTaxCategory,
  },
  INTL_TRANSPORT: {
    code: "VATEX-SA-32",
    textEn: "International transport of goods/passengers",
    textAr: "النقل الدولي للسلع والركاب",
    category: "zero_rated" as SaudiTaxCategory,
  },
  QUALIFYING_METALS: {
    code: "VATEX-SA-33",
    textEn: "Supply of qualifying investment metals",
    textAr: "المعادن الاستثمارية المؤهلة",
    category: "zero_rated" as SaudiTaxCategory,
  },
  CUSTOM_ZERO_RATED: {
    code: "VAT-Z-CUSTOM",
    textEn: "Other qualifying zero-rated supply",
    textAr: "توريدات خاضعة لنسبة الصفر أخرى",
    category: "zero_rated" as SaudiTaxCategory,
  },

  // Exempt reasons
  FINANCIAL_SERVICES: {
    code: "VATEX-SA-24-1",
    textEn: "Qualifying financial services",
    textAr: "الخدمات المالية المؤهلة",
    category: "exempt" as SaudiTaxCategory,
  },
  LIFE_INSURANCE: {
    code: "VATEX-SA-24-2",
    textEn: "Life insurance services",
    textAr: "خدمات التأمين على الحياة",
    category: "exempt" as SaudiTaxCategory,
  },
  RESIDENTIAL_LEASES: {
    code: "VATEX-SA-24-3",
    textEn: "Residential real estate leases",
    textAr: "تأجير العقارات السكنية",
    category: "exempt" as SaudiTaxCategory,
  },
  CUSTOM_EXEMPT: {
    code: "VAT-E-CUSTOM",
    textEn: "Other exempt supply",
    textAr: "توريدات معفاة أخرى",
    category: "exempt" as SaudiTaxCategory,
  },

  // Out of scope reasons
  OUT_OF_SCOPE: {
    code: "VATEX-SA-OOS",
    textEn: "Out of scope supplies",
    textAr: "توريدات خارج نطاق ضريبة القيمة المضافة",
    category: "out_of_scope" as SaudiTaxCategory,
  },
} as const;

export type SaudiTaxErrorReason =
  | "invalid_price"
  | "invalid_quantity"
  | "invalid_discount"
  | "discount_exceeds_line_amount"
  | "discount_exceeds_total"
  | "unsupported_amount"
  | "invalid_tax_category"
  | "missing_exemption_reason";

export class SaudiTaxCalculationError extends Error {
  constructor(
    public readonly reason: SaudiTaxErrorReason,
    message: string,
  ) {
    super(message);
    this.name = "SaudiTaxCalculationError";
  }
}

/** Divide positive integers with standard deterministic round-half-up */
export function divideRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) {
    throw new SaudiTaxCalculationError("unsupported_amount", "Division by zero is not permitted.");
  }
  if (numerator < 0n || denominator < 0n) {
    throw new SaudiTaxCalculationError("unsupported_amount", "Negative amounts are not permitted in rounding division.");
  }
  return (numerator + denominator / 2n) / denominator;
}

/** Parse an amount in SAR (string or number) into integer halalas */
export function sarToHalalas(amount: string | number): number {
  if (typeof amount === "number") {
    if (!Number.isFinite(amount) || amount < 0) {
      throw new SaudiTaxCalculationError("invalid_price", "SAR amount must be a finite non-negative number.");
    }
    const scaled = Math.round(amount * 100);
    if (!Number.isSafeInteger(scaled) || scaled > SAUDI_MAX_HALALAS) {
      throw new SaudiTaxCalculationError("unsupported_amount", "SAR amount exceeds supported range.");
    }
    return scaled;
  }

  const trimmed = amount.trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) {
    throw new SaudiTaxCalculationError(
      "invalid_price",
      `Invalid SAR currency format: "${amount}". Expected positive number with up to 2 decimals.`,
    );
  }

  const whole = Number(match[1]);
  const fractionStr = (match[2] ?? "").padEnd(2, "0");
  const fraction = Number(fractionStr);
  const halalas = whole * 100 + fraction;

  if (!Number.isSafeInteger(halalas) || halalas > SAUDI_MAX_HALALAS) {
    throw new SaudiTaxCalculationError("unsupported_amount", "SAR amount exceeds supported range.");
  }
  return halalas;
}

/** Convert halalas to SAR string with 2 decimal places */
export function halalasToSar(halalas: number): string {
  if (!Number.isSafeInteger(halalas) || halalas < 0) {
    throw new SaudiTaxCalculationError("unsupported_amount", `Invalid halalas value: ${halalas}`);
  }
  const whole = Math.floor(halalas / 100);
  const fraction = halalas % 100;
  return `${whole}.${fraction.toString().padStart(2, "0")}`;
}

/** Format halalas as formatted SAR currency */
export function formatSar(halalas: number, locale: "en-US" | "ar-SA" = "en-US"): string {
  const sarString = halalasToSar(halalas);
  const num = Number(sarString);
  if (locale === "ar-SA") {
    return `${num.toLocaleString("ar-SA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ر.س`;
  }
  return `SAR ${num.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Line amount calculation supporting fractional quantities up to 3 decimals:
 * qty * unitPrice in halalas rounded half-up.
 */
export function calculateQuantityLineAmount(
  unitPriceHalalas: number,
  quantity: number,
): number {
  if (!Number.isSafeInteger(unitPriceHalalas) || unitPriceHalalas < 0) {
    throw new SaudiTaxCalculationError("invalid_price", "Unit price must be a non-negative integer in halalas.");
  }
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new SaudiTaxCalculationError("invalid_quantity", "Quantity must be a positive finite number.");
  }

  // Check up to 3 decimal places
  const scaledQty = Math.round(quantity * 1000);
  if (Math.abs(quantity * 1000 - scaledQty) > 0.0001) {
    throw new SaudiTaxCalculationError(
      "invalid_quantity",
      "Quantity must have at most 3 decimal places (e.g. 2.500).",
    );
  }

  const numerator = BigInt(unitPriceHalalas) * BigInt(scaledQty);
  const result = divideRoundHalfUp(numerator, QUANTITY_PRECISION_DENOMINATOR);
  const lineAmount = Number(result);

  if (!Number.isSafeInteger(lineAmount) || lineAmount > SAUDI_MAX_HALALAS) {
    throw new SaudiTaxCalculationError("unsupported_amount", "Calculated line total exceeds maximum storable currency.");
  }
  return lineAmount;
}

export type SaudiDiscountInput =
  | { type: "percentage"; percent: number }
  | { type: "percentage"; basisPoints: number }
  | { type: "fixed"; amountHalalas: number }
  | { type: "fixed"; amountSar: string | number };

/** Resolve discount input to integer halalas against a base amount */
export function resolveDiscountHalalas(
  discount: SaudiDiscountInput,
  baseHalalas: number,
  isInvoiceDiscount = false,
): number {
  if (!Number.isSafeInteger(baseHalalas) || baseHalalas < 0) {
    throw new SaudiTaxCalculationError("unsupported_amount", "Base halalas must be a non-negative integer.");
  }

  if (discount.type === "fixed") {
    const fixedHalalas =
      "amountHalalas" in discount
        ? discount.amountHalalas
        : sarToHalalas(discount.amountSar);

    if (!Number.isSafeInteger(fixedHalalas) || fixedHalalas < 0) {
      throw new SaudiTaxCalculationError("invalid_discount", "Fixed discount must be non-negative.");
    }
    if (fixedHalalas > baseHalalas) {
      throw new SaudiTaxCalculationError(
        isInvoiceDiscount ? "discount_exceeds_total" : "discount_exceeds_line_amount",
        isInvoiceDiscount
          ? `Invoice discount (${fixedHalalas} halalas) cannot exceed subtotal (${baseHalalas} halalas).`
          : `Discount (${fixedHalalas} halalas) cannot exceed line amount (${baseHalalas} halalas).`,
      );
    }
    return fixedHalalas;
  }

  if (discount.type === "percentage") {
    let basisPoints: number;
    if ("basisPoints" in discount) {
      basisPoints = discount.basisPoints;
    } else {
      if (!Number.isFinite(discount.percent) || discount.percent < 0 || discount.percent > 100) {
        throw new SaudiTaxCalculationError("invalid_discount", "Percentage discount must be between 0 and 100.");
      }
      basisPoints = Math.round(discount.percent * 100);
    }

    if (!Number.isSafeInteger(basisPoints) || basisPoints < 0 || basisPoints > 10_000) {
      throw new SaudiTaxCalculationError("invalid_discount", "Discount basis points must be between 0 and 10000.");
    }

    const numerator = BigInt(baseHalalas) * BigInt(basisPoints);
    const discountHalalas = Number(divideRoundHalfUp(numerator, BASIS_POINTS_DENOMINATOR));
    if (discountHalalas > baseHalalas) {
      return baseHalalas;
    }
    return discountHalalas;
  }

  throw new SaudiTaxCalculationError("invalid_discount", "Unsupported discount configuration.");
}

/**
 * Largest Remainder (Hamilton / Hare-Niemeyer) Algorithm
 *
 * Proportionally distributes an invoice-level discount across lines in exact halalas.
 * Guarantees that the sum of distributed halalas exactly equals the requested total discount.
 */
export function distributeInvoiceDiscount(
  lineAmountsHalalas: readonly number[],
  totalDiscountHalalas: number,
): number[] {
  if (lineAmountsHalalas.length === 0) {
    if (totalDiscountHalalas > 0) {
      throw new SaudiTaxCalculationError("discount_exceeds_total", "Cannot apply discount to an empty invoice.");
    }
    return [];
  }

  if (!Number.isSafeInteger(totalDiscountHalalas) || totalDiscountHalalas < 0) {
    throw new SaudiTaxCalculationError("invalid_discount", "Invoice discount must be a non-negative integer.");
  }

  if (totalDiscountHalalas === 0) {
    return new Array(lineAmountsHalalas.length).fill(0);
  }

  let totalWeight = 0;
  for (const amt of lineAmountsHalalas) {
    if (!Number.isSafeInteger(amt) || amt < 0) {
      throw new SaudiTaxCalculationError("unsupported_amount", "Line amount must be a non-negative integer.");
    }
    totalWeight += amt;
  }

  if (totalDiscountHalalas > totalWeight) {
    throw new SaudiTaxCalculationError(
      "discount_exceeds_total",
      `Invoice discount (${totalDiscountHalalas} halalas) exceeds subtotal (${totalWeight} halalas).`,
    );
  }

  if (totalWeight === 0) {
    return new Array(lineAmountsHalalas.length).fill(0);
  }

  const bigTotalWeight = BigInt(totalWeight);
  const bigTotalDiscount = BigInt(totalDiscountHalalas);

  interface RemainderItem {
    index: number;
    integerShare: number;
    remainder: bigint;
  }

  const items: RemainderItem[] = [];
  let sumIntegerShares = 0;

  for (let i = 0; i < lineAmountsHalalas.length; i++) {
    const lineAmt = BigInt(lineAmountsHalalas[i]!);
    const exactShare = bigTotalDiscount * lineAmt;
    const integerShare = Number(exactShare / bigTotalWeight);
    const remainder = exactShare % bigTotalWeight;

    items.push({ index: i, integerShare, remainder });
    sumIntegerShares += integerShare;
  }

  let shortfall = totalDiscountHalalas - sumIntegerShares;

  // Sort by remainder descending, tie-breaking by line index ascending
  items.sort((a, b) => {
    if (b.remainder !== a.remainder) {
      return b.remainder > a.remainder ? 1 : -1;
    }
    return a.index - b.index;
  });

  const allocated = new Array<number>(lineAmountsHalalas.length).fill(0);
  for (const item of items) {
    let share = item.integerShare;
    if (shortfall > 0) {
      share += 1;
      shortfall -= 1;
    }
    allocated[item.index] = share;
  }

  return allocated;
}

export interface SaudiLineItemInput {
  id?: string;
  description: string;
  quantity: number; // e.g. 1, 2.500
  unitPriceHalalas?: number; // e.g. 10000 (100.00 SAR)
  unitPriceSar?: string | number; // alternative e.g. "100.00" or 100.00
  taxCategory?: SaudiTaxCategory; // defaults to "standard_15"
  isTaxInclusive?: boolean; // defaults to invoice-level setting
  discount?: SaudiDiscountInput; // optional line-level discount
  exemptionReasonCode?: string;
  exemptionReasonText?: string;
}

export interface SaudiCalculatedLine {
  id?: string;
  description: string;
  quantity: number;
  unitPriceHalalas: number;
  taxCategory: SaudiTaxCategory;
  isTaxInclusive: boolean;
  rateBasisPoints: number;

  grossLineAmountHalalas: number; // qty * unitPrice
  lineDiscountHalalas: number; // line discount
  netAfterLineDiscountHalalas: number; // gross - line discount
  allocatedInvoiceDiscountHalalas: number; // distributed invoice discount
  totalDiscountHalalas: number; // line discount + allocated invoice discount

  taxableBaseHalalas: number; // base subject to VAT
  taxHalalas: number; // VAT amount
  lineTotalHalalas: number; // final line total (base + tax)

  exemptionReasonCode?: string;
  exemptionReasonText?: string;

  // Formatted string representations
  unitPriceSar: string;
  grossLineAmountSar: string;
  totalDiscountSar: string;
  taxableBaseSar: string;
  taxSar: string;
  lineTotalSar: string;
}

export interface SaudiTaxCategorySummary {
  category: SaudiTaxCategory;
  zatcaCode: ZatcaTaxCategoryCode;
  rateBasisPoints: number;
  taxRatePercent: string;
  taxableAmountHalalas: number;
  taxAmountHalalas: number;
  exemptionReasonCode?: string;
  exemptionReasonText?: string;

  // Formatted string representations
  taxableAmountSar: string;
  taxAmountSar: string;
}

export interface SaudiInvoiceCalculationOptions {
  isTaxInclusive?: boolean; // Default invoice tax inclusion (default false)
  invoiceDiscount?: SaudiDiscountInput; // Invoice-level discount
  requireExemptionReason?: boolean; // Validate exemption reasons for zero-rated / exempt
}

export interface SaudiInvoiceTotals {
  subtotalHalalas: number; // Sum of line gross amounts before discounts
  lineDiscountsHalalas: number; // Sum of line-level discounts
  invoiceDiscountHalalas: number; // Distributed invoice-level discount
  totalDiscountHalalas: number; // line discounts + invoice discount

  taxableSubtotalHalalas: number; // Standard 15% base
  zeroRatedSubtotalHalalas: number; // Zero-rated base
  exemptSubtotalHalalas: number; // Exempt base
  outOfScopeSubtotalHalalas: number; // Out of scope base

  taxExclusiveAmountHalalas: number; // Total net taxable base (all categories)
  taxAmountHalalas: number; // Total VAT
  totalHalalas: number; // Grand total (taxExclusiveAmountHalalas + taxAmountHalalas)

  isTaxInclusive: boolean;
  categorySummaries: SaudiTaxCategorySummary[];
  lines: SaudiCalculatedLine[];

  // Formatted SAR values
  subtotalSar: string;
  lineDiscountsSar: string;
  invoiceDiscountSar: string;
  totalDiscountSar: string;
  taxableSubtotalSar: string;
  zeroRatedSubtotalSar: string;
  exemptSubtotalSar: string;
  outOfScopeSubtotalSar: string;
  taxExclusiveAmountSar: string;
  taxAmountSar: string;
  totalSar: string;
}

/**
 * Main Saudi VAT calculation engine for invoices.
 */
export function calculateSaudiInvoiceTotals(
  lines: readonly SaudiLineItemInput[],
  options: SaudiInvoiceCalculationOptions = {},
): SaudiInvoiceTotals {
  const defaultTaxInclusive = options.isTaxInclusive ?? false;

  // Step 1: Precompute line gross and line-level discounts
  interface IntermediateLine {
    input: SaudiLineItemInput;
    unitPriceHalalas: number;
    isTaxInclusive: boolean;
    taxCategory: SaudiTaxCategory;
    rateBasisPoints: number;
    grossHalalas: number;
    lineDiscountHalalas: number;
    netAfterLineDiscountHalalas: number;
    exemptionReasonCode?: string;
    exemptionReasonText?: string;
  }

  const intermediateLines: IntermediateLine[] = [];
  let subtotalHalalas = 0;
  let lineDiscountsHalalas = 0;

  for (const line of lines) {
    const unitPriceHalalas =
      line.unitPriceHalalas !== undefined
        ? line.unitPriceHalalas
        : line.unitPriceSar !== undefined
          ? sarToHalalas(line.unitPriceSar)
          : (() => {
              throw new SaudiTaxCalculationError("invalid_price", "Line must specify unitPriceHalalas or unitPriceSar.");
            })();

    const isTaxInclusive = line.isTaxInclusive ?? defaultTaxInclusive;
    const taxCategory = line.taxCategory ?? "standard_15";

    const config = SAUDI_TAX_CATEGORIES[taxCategory];
    if (!config) {
      throw new SaudiTaxCalculationError(
        "invalid_tax_category",
        `Unsupported Saudi tax category: "${taxCategory}"`,
      );
    }

    let exemptionReasonCode = line.exemptionReasonCode;
    let exemptionReasonText = line.exemptionReasonText;

    if (options.requireExemptionReason) {
      if (taxCategory === "zero_rated" && !exemptionReasonCode && !exemptionReasonText) {
        throw new SaudiTaxCalculationError(
          "missing_exemption_reason",
          `Line "${line.description}" is zero-rated but missing a mandatory exemption reason.`,
        );
      }
      if (taxCategory === "exempt" && !exemptionReasonCode && !exemptionReasonText) {
        throw new SaudiTaxCalculationError(
          "missing_exemption_reason",
          `Line "${line.description}" is exempt but missing a mandatory exemption reason.`,
        );
      }
    }

    // Default veterinary clinic exemption code if zero-rated and none supplied
    if (taxCategory === "zero_rated" && !exemptionReasonCode) {
      exemptionReasonCode = ZATCA_EXEMPTION_REASONS.VET_MEDICAL_SUPPLIES.code;
      exemptionReasonText = exemptionReasonText ?? ZATCA_EXEMPTION_REASONS.VET_MEDICAL_SUPPLIES.textEn;
    } else if (taxCategory === "exempt" && !exemptionReasonCode) {
      exemptionReasonCode = ZATCA_EXEMPTION_REASONS.CUSTOM_EXEMPT.code;
      exemptionReasonText = exemptionReasonText ?? ZATCA_EXEMPTION_REASONS.CUSTOM_EXEMPT.textEn;
    } else if (taxCategory === "out_of_scope" && !exemptionReasonCode) {
      exemptionReasonCode = ZATCA_EXEMPTION_REASONS.OUT_OF_SCOPE.code;
      exemptionReasonText = exemptionReasonText ?? ZATCA_EXEMPTION_REASONS.OUT_OF_SCOPE.textEn;
    }

    const grossHalalas = calculateQuantityLineAmount(unitPriceHalalas, line.quantity);
    let lineDiscountHalalas = 0;
    if (line.discount) {
      lineDiscountHalalas = resolveDiscountHalalas(line.discount, grossHalalas);
    }

    const netAfterLineDiscountHalalas = grossHalalas - lineDiscountHalalas;

    subtotalHalalas += grossHalalas;
    lineDiscountsHalalas += lineDiscountHalalas;

    intermediateLines.push({
      input: line,
      unitPriceHalalas,
      isTaxInclusive,
      taxCategory,
      rateBasisPoints: config.basisPoints,
      grossHalalas,
      lineDiscountHalalas,
      netAfterLineDiscountHalalas,
      exemptionReasonCode,
      exemptionReasonText,
    });
  }

  // Step 2: Invoice-level discount distribution
  const netBeforeInvoiceDiscount = subtotalHalalas - lineDiscountsHalalas;
  let invoiceDiscountHalalas = 0;

  if (options.invoiceDiscount) {
    invoiceDiscountHalalas = resolveDiscountHalalas(
      options.invoiceDiscount,
      netBeforeInvoiceDiscount,
      true,
    );
  }

  const lineWeights = intermediateLines.map((l) => l.netAfterLineDiscountHalalas);
  const distributedDiscounts = distributeInvoiceDiscount(
    lineWeights,
    invoiceDiscountHalalas,
  );

  // Step 3: Compute exact line base and tax
  const calculatedLines: SaudiCalculatedLine[] = [];
  let taxableSubtotalHalalas = 0;
  let zeroRatedSubtotalHalalas = 0;
  let exemptSubtotalHalalas = 0;
  let outOfScopeSubtotalHalalas = 0;
  let totalTaxHalalas = 0;
  let grandTotalHalalas = 0;

  const categoryMap = new Map<
    SaudiTaxCategory,
    {
      category: SaudiTaxCategory;
      taxableAmountHalalas: number;
      taxAmountHalalas: number;
      exemptionReasonCode?: string;
      exemptionReasonText?: string;
    }
  >();

  for (let i = 0; i < intermediateLines.length; i++) {
    const item = intermediateLines[i]!;
    const allocatedInvoiceDiscount = distributedDiscounts[i] ?? 0;
    const totalDiscount = item.lineDiscountHalalas + allocatedInvoiceDiscount;
    const netAmount = item.netAfterLineDiscountHalalas - allocatedInvoiceDiscount;

    let taxableBaseHalalas: number;
    let taxHalalas: number;
    let lineTotalHalalas: number;

    if (item.taxCategory === "standard_15") {
      if (item.isTaxInclusive) {
        // Tax-inclusive pricing (unit price includes 15% VAT):
        // base = round(gross * 10000 / 11500), tax = gross - base
        const numerator = BigInt(netAmount) * BASIS_POINTS_DENOMINATOR;
        const denominator = BASIS_POINTS_DENOMINATOR + BigInt(item.rateBasisPoints); // 11500n
        taxableBaseHalalas = Number(divideRoundHalfUp(numerator, denominator));
        taxHalalas = netAmount - taxableBaseHalalas;
        lineTotalHalalas = netAmount;
      } else {
        // Tax-exclusive pricing:
        // taxable base = netAmount, tax = round(base * 1500 / 10000), total = base + tax
        taxableBaseHalalas = netAmount;
        const numerator = BigInt(taxableBaseHalalas) * BigInt(item.rateBasisPoints);
        taxHalalas = Number(divideRoundHalfUp(numerator, BASIS_POINTS_DENOMINATOR));
        lineTotalHalalas = taxableBaseHalalas + taxHalalas;
      }
      taxableSubtotalHalalas += taxableBaseHalalas;
    } else {
      // 0% rates (zero_rated, exempt, out_of_scope)
      taxableBaseHalalas = netAmount;
      taxHalalas = 0;
      lineTotalHalalas = netAmount;

      if (item.taxCategory === "zero_rated") {
        zeroRatedSubtotalHalalas += taxableBaseHalalas;
      } else if (item.taxCategory === "exempt") {
        exemptSubtotalHalalas += taxableBaseHalalas;
      } else {
        outOfScopeSubtotalHalalas += taxableBaseHalalas;
      }
    }

    totalTaxHalalas += taxHalalas;
    grandTotalHalalas += lineTotalHalalas;

    // Track category summary
    const catEntry = categoryMap.get(item.taxCategory) ?? {
      category: item.taxCategory,
      taxableAmountHalalas: 0,
      taxAmountHalalas: 0,
      exemptionReasonCode: item.exemptionReasonCode,
      exemptionReasonText: item.exemptionReasonText,
    };
    catEntry.taxableAmountHalalas += taxableBaseHalalas;
    catEntry.taxAmountHalalas += taxHalalas;
    categoryMap.set(item.taxCategory, catEntry);

    calculatedLines.push({
      id: item.input.id,
      description: item.input.description,
      quantity: item.input.quantity,
      unitPriceHalalas: item.unitPriceHalalas,
      taxCategory: item.taxCategory,
      isTaxInclusive: item.isTaxInclusive,
      rateBasisPoints: item.rateBasisPoints,

      grossLineAmountHalalas: item.grossHalalas,
      lineDiscountHalalas: item.lineDiscountHalalas,
      netAfterLineDiscountHalalas: item.netAfterLineDiscountHalalas,
      allocatedInvoiceDiscountHalalas: allocatedInvoiceDiscount,
      totalDiscountHalalas: totalDiscount,

      taxableBaseHalalas,
      taxHalalas,
      lineTotalHalalas,

      exemptionReasonCode: item.exemptionReasonCode,
      exemptionReasonText: item.exemptionReasonText,

      unitPriceSar: halalasToSar(item.unitPriceHalalas),
      grossLineAmountSar: halalasToSar(item.grossHalalas),
      totalDiscountSar: halalasToSar(totalDiscount),
      taxableBaseSar: halalasToSar(taxableBaseHalalas),
      taxSar: halalasToSar(taxHalalas),
      lineTotalSar: halalasToSar(lineTotalHalalas),
    });
  }

  const taxExclusiveAmountHalalas =
    taxableSubtotalHalalas +
    zeroRatedSubtotalHalalas +
    exemptSubtotalHalalas +
    outOfScopeSubtotalHalalas;

  const totalDiscountHalalas = lineDiscountsHalalas + invoiceDiscountHalalas;

  // Build sorted category summaries
  const categorySummaries: SaudiTaxCategorySummary[] = Array.from(categoryMap.values()).map(
    (cat) => {
      const cfg = SAUDI_TAX_CATEGORIES[cat.category];
      return {
        category: cat.category,
        zatcaCode: cfg.zatcaCode,
        rateBasisPoints: cfg.basisPoints,
        taxRatePercent: cfg.percentString,
        taxableAmountHalalas: cat.taxableAmountHalalas,
        taxAmountHalalas: cat.taxAmountHalalas,
        exemptionReasonCode: cat.exemptionReasonCode,
        exemptionReasonText: cat.exemptionReasonText,
        taxableAmountSar: halalasToSar(cat.taxableAmountHalalas),
        taxAmountSar: halalasToSar(cat.taxAmountHalalas),
      };
    },
  );

  return {
    subtotalHalalas,
    lineDiscountsHalalas,
    invoiceDiscountHalalas,
    totalDiscountHalalas,

    taxableSubtotalHalalas,
    zeroRatedSubtotalHalalas,
    exemptSubtotalHalalas,
    outOfScopeSubtotalHalalas,

    taxExclusiveAmountHalalas,
    taxAmountHalalas: totalTaxHalalas,
    totalHalalas: grandTotalHalalas,

    isTaxInclusive: defaultTaxInclusive,
    categorySummaries,
    lines: calculatedLines,

    subtotalSar: halalasToSar(subtotalHalalas),
    lineDiscountsSar: halalasToSar(lineDiscountsHalalas),
    invoiceDiscountSar: halalasToSar(invoiceDiscountHalalas),
    totalDiscountSar: halalasToSar(totalDiscountHalalas),
    taxableSubtotalSar: halalasToSar(taxableSubtotalHalalas),
    zeroRatedSubtotalSar: halalasToSar(zeroRatedSubtotalHalalas),
    exemptSubtotalSar: halalasToSar(exemptSubtotalHalalas),
    outOfScopeSubtotalSar: halalasToSar(outOfScopeSubtotalHalalas),
    taxExclusiveAmountSar: halalasToSar(taxExclusiveAmountHalalas),
    taxAmountSar: halalasToSar(totalTaxHalalas),
    totalSar: halalasToSar(grandTotalHalalas),
  };
}

/** Safe wrapper that returns null on SaudiTaxCalculationError */
export function tryCalculateSaudiInvoiceTotals(
  lines: readonly SaudiLineItemInput[],
  options?: SaudiInvoiceCalculationOptions,
): SaudiInvoiceTotals | null {
  try {
    return calculateSaudiInvoiceTotals(lines, options);
  } catch (err) {
    if (err instanceof SaudiTaxCalculationError) return null;
    throw err;
  }
}

/**
 * Credit Note Calculations
 *
 * Computes reversed subtotal, VAT, and totals when issuing a credit note
 * against an issued invoice. Supports line-item crediting and partial amounts.
 */
export interface SaudiCreditNoteLineInput {
  lineIndex?: number;
  lineId?: string;
  description?: string;
  quantityCredited?: number;
  /**
   * Units of the referenced line already credited by earlier, non-void credit
   * notes. Lets several partial credits add up to exactly what was charged.
   */
  quantityAlreadyCredited?: number;
  creditAmountHalalas?: number;
  creditAmountSar?: string | number;
  taxCategory?: SaudiTaxCategory;
  isTaxInclusive?: boolean;
  reasonCode: string;
  reasonText?: string;
}

/** One credit-note line as it is stored: every figure in exact halalas. */
export interface SaudiCreditNoteCalculatedLine {
  lineId?: string;
  lineIndex?: number;
  /** Credited units; 0 for a credit given as an amount only. */
  quantity: number;
  unitPriceHalalas: number;
  taxCategory: SaudiTaxCategory;
  isTaxInclusive: boolean;
  rateBasisPoints: number;
  subtotalHalalas: number;
  taxHalalas: number;
  totalHalalas: number;

  unitPriceSar: string;
  subtotalSar: string;
  taxSar: string;
  totalSar: string;
}

export interface SaudiCreditNoteTotals {
  creditedSubtotalHalalas: number;
  creditedTaxHalalas: number;
  creditedTotalHalalas: number;
  remainingInvoiceBalanceHalalas: number;

  creditedSubtotalSar: string;
  creditedTaxSar: string;
  creditedTotalSar: string;
  remainingInvoiceBalanceSar: string;

  /** Per-line results; they add up to the totals above exactly. */
  lines: SaudiCreditNoteCalculatedLine[];
}

/** A quantity (up to 3 decimals) as integer thousandths of a unit. */
export function quantityToThousandths(quantity: number | string): bigint {
  const n = Number(quantity);
  if (!Number.isFinite(n) || n < 0) {
    throw new SaudiTaxCalculationError("invalid_quantity", "Quantity must be a non-negative finite number.");
  }
  return BigInt(Math.round(n * 1000));
}

/**
 * The part of a charged line amount that `creditedQuantity` units take, when
 * `alreadyCreditedQuantity` units were credited before. Rounding is
 * cumulative, so partial credits of a whole line add up to it exactly.
 */
export function shareOfChargedHalalas(
  chargedHalalas: number,
  lineQuantity: number | string,
  alreadyCreditedQuantity: number,
  creditedQuantity: number,
): number {
  const whole = quantityToThousandths(lineQuantity);
  if (whole === 0n) {
    throw new SaudiTaxCalculationError("invalid_quantity", "The original line has no quantity to credit.");
  }
  const before = quantityToThousandths(alreadyCreditedQuantity);
  const after = before + quantityToThousandths(creditedQuantity);
  if (after > whole) {
    throw new SaudiTaxCalculationError(
      "invalid_quantity",
      `Cannot credit ${creditedQuantity} more unit(s): only ${Number(whole - before) / 1000} remain on the original line.`,
    );
  }
  const upTo = (q: bigint) => Number(divideRoundHalfUp(BigInt(chargedHalalas) * q, whole));
  return upTo(after) - upTo(before);
}

export function calculateSaudiCreditNoteTotals(
  originalInvoice: SaudiInvoiceTotals,
  creditLines: readonly SaudiCreditNoteLineInput[],
  previouslyPaidHalalas = 0,
): SaudiCreditNoteTotals {
  let creditedSubtotalHalalas = 0;
  let creditedTaxHalalas = 0;
  let creditedTotalHalalas = 0;
  const lines: SaudiCreditNoteCalculatedLine[] = [];

  for (const crLine of creditLines) {
    // If referencing original line by index or ID
    let refLine: SaudiCalculatedLine | undefined;
    if (crLine.lineIndex !== undefined) {
      refLine = originalInvoice.lines[crLine.lineIndex];
    } else if (crLine.lineId !== undefined) {
      refLine = originalInvoice.lines.find((l) => l.id === crLine.lineId);
    }

    const taxCategory = crLine.taxCategory ?? refLine?.taxCategory ?? "standard_15";
    const isTaxInclusive = crLine.isTaxInclusive ?? refLine?.isTaxInclusive ?? false;

    let lineCreditHalalas = 0;
    let lineTaxHalalas = 0;
    let lineBaseHalalas = 0;
    let quantity = 0;
    let byQuantity = false;

    if (crLine.creditAmountHalalas !== undefined) {
      lineCreditHalalas = crLine.creditAmountHalalas;
    } else if (crLine.creditAmountSar !== undefined) {
      lineCreditHalalas = sarToHalalas(crLine.creditAmountSar);
    } else if (crLine.quantityCredited !== undefined && refLine) {
      // Credit the share of what the line actually charged (after its own and
      // its share of the invoice discount), never of the list price.
      quantity = crLine.quantityCredited;
      if (!Number.isFinite(quantity) || quantity <= 0) {
        throw new SaudiTaxCalculationError("invalid_quantity", "Credited quantity must be greater than zero.");
      }
      const already = crLine.quantityAlreadyCredited ?? 0;
      lineCreditHalalas = shareOfChargedHalalas(refLine.lineTotalHalalas, refLine.quantity, already, quantity);
      lineTaxHalalas = shareOfChargedHalalas(refLine.taxHalalas, refLine.quantity, already, quantity);
      lineBaseHalalas = lineCreditHalalas - lineTaxHalalas;
      byQuantity = true;
    } else {
      throw new SaudiTaxCalculationError(
        "invalid_price",
        "Credit line must specify creditAmountHalalas, creditAmountSar, or quantityCredited referencing an existing line.",
      );
    }

    if (!byQuantity && crLine.quantityCredited !== undefined && refLine) {
      // An amount given with the units it covers: the units count as
      // returned, so they cannot be credited again.
      quantity = crLine.quantityCredited;
      const remaining =
        quantityToThousandths(refLine.quantity) -
        quantityToThousandths(crLine.quantityAlreadyCredited ?? 0);
      if (quantity <= 0 || quantityToThousandths(quantity) > remaining) {
        throw new SaudiTaxCalculationError(
          "invalid_quantity",
          `Cannot credit ${quantity} unit(s): only ${Number(remaining) / 1000} remain on the original line.`,
        );
      }
    }

    if (!Number.isSafeInteger(lineCreditHalalas) || lineCreditHalalas < 0) {
      throw new SaudiTaxCalculationError("unsupported_amount", "Credit amount must be a non-negative amount in halalas.");
    }

    if (byQuantity) {
      // Base and VAT already taken from the charged line.
    } else if (taxCategory === "standard_15") {
      if (isTaxInclusive) {
        // In tax-inclusive, lineCreditHalalas is inclusive of 15% VAT
        const num = BigInt(lineCreditHalalas) * BASIS_POINTS_DENOMINATOR;
        const den = BASIS_POINTS_DENOMINATOR + BigInt(STANDARD_VAT_BASIS_POINTS); // 11500n
        lineBaseHalalas = Number(divideRoundHalfUp(num, den));
        lineTaxHalalas = lineCreditHalalas - lineBaseHalalas;
      } else {
        lineBaseHalalas = lineCreditHalalas;
        const num = BigInt(lineBaseHalalas) * BigInt(STANDARD_VAT_BASIS_POINTS);
        lineTaxHalalas = Number(divideRoundHalfUp(num, BASIS_POINTS_DENOMINATOR));
      }
    } else {
      lineBaseHalalas = lineCreditHalalas;
      lineTaxHalalas = 0;
    }

    const lineTotalHalalas = lineBaseHalalas + lineTaxHalalas;
    creditedSubtotalHalalas += lineBaseHalalas;
    creditedTaxHalalas += lineTaxHalalas;
    creditedTotalHalalas += lineTotalHalalas;

    const unitPriceHalalas = refLine?.unitPriceHalalas ?? lineBaseHalalas;
    const rateBasisPoints = SAUDI_TAX_CATEGORIES[taxCategory]?.basisPoints ?? 0;
    lines.push({
      lineId: refLine?.id ?? crLine.lineId,
      lineIndex: crLine.lineIndex,
      quantity,
      unitPriceHalalas,
      taxCategory,
      isTaxInclusive,
      rateBasisPoints,
      subtotalHalalas: lineBaseHalalas,
      taxHalalas: lineTaxHalalas,
      totalHalalas: lineTotalHalalas,
      unitPriceSar: halalasToSar(unitPriceHalalas),
      subtotalSar: halalasToSar(lineBaseHalalas),
      taxSar: halalasToSar(lineTaxHalalas),
      totalSar: halalasToSar(lineTotalHalalas),
    });
  }

  const remainingInvoiceBalanceHalalas = Math.max(
    0,
    originalInvoice.totalHalalas - creditedTotalHalalas - previouslyPaidHalalas,
  );

  return {
    creditedSubtotalHalalas,
    creditedTaxHalalas,
    creditedTotalHalalas,
    remainingInvoiceBalanceHalalas,

    creditedSubtotalSar: halalasToSar(creditedSubtotalHalalas),
    creditedTaxSar: halalasToSar(creditedTaxHalalas),
    creditedTotalSar: halalasToSar(creditedTotalHalalas),
    remainingInvoiceBalanceSar: halalasToSar(remainingInvoiceBalanceHalalas),
    lines,
  };
}

/**
 * Map Saudi exact halala totals to the standard InvoiceTaxTotals shape.
 */
export function saudiTotalsToInvoiceTaxTotals(
  totals: SaudiInvoiceTotals,
): {
  subtotalCents: number;
  taxableSubtotalCents: number;
  taxCents: number;
  totalCents: number;
} {
  return {
    subtotalCents: totals.subtotalHalalas,
    taxableSubtotalCents: totals.taxableSubtotalHalalas,
    taxCents: totals.taxAmountHalalas,
    totalCents: totals.totalHalalas,
  };
}

/**
 * Calculate Saudi invoice tax totals and return both the standard
 * format and full Saudi breakdown.
 */
export function calculateSaudiInvoiceTaxTotals(
  lines: readonly SaudiLineItemInput[],
  options?: SaudiInvoiceCalculationOptions,
): {
  subtotalCents: number;
  taxableSubtotalCents: number;
  taxCents: number;
  totalCents: number;
  saudiTotals: SaudiInvoiceTotals;
} {
  const saudiTotals = calculateSaudiInvoiceTotals(lines, options);
  return {
    ...saudiTotalsToInvoiceTaxTotals(saudiTotals),
    saudiTotals,
  };
}
