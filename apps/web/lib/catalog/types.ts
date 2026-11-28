export type CatalogItemType = "product" | "service" | "package";

export type CatalogTaxCategory = "standard_15" | "zero_rated" | "exempt";

export type ServiceBillingType = "visit" | "herd" | "head" | "sample";

export type CatalogItemStatus = "active" | "inactive" | "archived";

export interface CatalogItem {
  id: string;
  practiceId: string;
  locationId?: string | null;
  itemType: CatalogItemType;
  name: string;
  nameAr?: string | null;
  description?: string | null;
  descriptionAr?: string | null;
  sku?: string | null;
  barcode?: string | null;
  category?: string | null;
  salePrice: number;
  costPrice?: number | null;
  taxable: boolean;
  taxCategory: CatalogTaxCategory;
  status: CatalogItemStatus;
  isTaxInclusive: boolean;
  // Product specific fields
  inventoryTracked?: boolean;
  stockQuantity?: number;
  reorderPoint?: number | null;
  saleUnit?: string | null;
  purchaseUnit?: string | null;
  conversionFactor?: number;
  // Service specific fields
  billingType?: ServiceBillingType | null;
  minFee?: number | null;
  transportFee?: number | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;
  deletedAt?: Date | string | null;
}

export interface PackageComponent {
  id?: string;
  packageId: string;
  componentItemId: string;
  quantityMultiplier: number;
  practiceId?: string;
  item?: CatalogItem;
}

export interface PriceHistoryRecord {
  id?: string;
  practiceId: string;
  catalogItemId: string;
  previousPrice?: number | null;
  newPrice: number;
  isTaxInclusive: boolean;
  effectiveFrom: Date | string;
  effectiveTo?: Date | string | null;
  changedBy?: string | null;
  changeReason?: string | null;
}

export interface TaxCalculationResult {
  netPrice: number;
  taxAmount: number;
  grossPrice: number;
  vatRate: number;
  taxCategory: CatalogTaxCategory;
  isTaxInclusive: boolean;
}

export interface ServiceChargeCalculationInput {
  billingType: ServiceBillingType;
  basePrice: number;
  quantity?: number;
  headCount?: number;
  sampleCount?: number;
  minFee?: number;
  transportFee?: number;
}

export interface ServiceChargeCalculationResult {
  billingType: ServiceBillingType;
  basePrice: number;
  effectiveQuantity: number;
  subtotal: number;
  chargeBeforeFees: number;
  minFeeApplied: boolean;
  transportFee: number;
  total: number;
}

export interface UnitConversionResult {
  saleQuantity: number;
  baseQuantity: number;
  conversionFactor: number;
  unitCost?: number;
}
