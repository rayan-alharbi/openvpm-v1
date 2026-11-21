import type { CatalogItem, CatalogItemType } from "./types";
import { round2 } from "./policy";

export interface PackageComponentInput {
  item: CatalogItem;
  multiplier?: number;
  quantityMultiplier?: number;
}

export interface ExplodedPackageComponent {
  packageId: string;
  itemId: string;
  item: CatalogItem;
  itemType: CatalogItemType;
  multiplier: number;
  quantity: number;
  // Single inventory movement: component products move stock; package parent itself NEVER moves stock.
  movesStock: boolean;
  // Prevent double discounting: If discount applied at package level, components retain 0% extra discount.
  discountPercent: number;
  unitPrice: number;
  totalPrice: number;
}

export interface PackageExplosionOptions {
  packageQuantity?: number;
  packageDiscountPercent?: number;
}

export interface ExplodedPackage extends Array<ExplodedPackageComponent> {
  packageItem: CatalogItem;
  packageQuantity: number;
  packageMovesStock: false;
  packageDiscountPercent: number;
  components: ExplodedPackageComponent[];
  totalPrice: number;
}

/**
 * Explodes a package item into its constituent component lines.
 *
 * Rules:
 * 1. Single inventory movement:
 *    - Component products move stock (if inventoryTracked).
 *    - Package parent itself NEVER moves stock.
 * 2. Prevent double discounting:
 *    - If a discount is applied at the package level, components retain 0% extra discount.
 */
export function explodePackageComponents(
  pkg: CatalogItem,
  components: Array<PackageComponentInput>,
  packageQuantityOrOptions: number | PackageExplosionOptions = 1,
  legacyDiscountPercent = 0,
): ExplodedPackage {
  let packageQuantity = 1;
  let packageDiscountPercent = legacyDiscountPercent;

  if (typeof packageQuantityOrOptions === "number") {
    packageQuantity = packageQuantityOrOptions;
  } else if (packageQuantityOrOptions && typeof packageQuantityOrOptions === "object") {
    packageQuantity = packageQuantityOrOptions.packageQuantity ?? 1;
    packageDiscountPercent = packageQuantityOrOptions.packageDiscountPercent ?? 0;
  }

  const explodedComponents: ExplodedPackageComponent[] = components.map((comp) => {
    const multiplier = comp.multiplier ?? comp.quantityMultiplier ?? 1;
    const quantity = multiplier * packageQuantity;

    // Rule 1: Component products move stock; services and package parents never do
    const movesStock =
      comp.item.itemType === "product" && comp.item.inventoryTracked !== false;

    // Rule 2: Prevent double discounting: components retain 0% extra discount
    const discountPercent = 0;

    const unitPrice = comp.item.salePrice;
    const totalPrice = round2(unitPrice * quantity);

    return {
      packageId: pkg.id,
      itemId: comp.item.id,
      item: comp.item,
      itemType: comp.item.itemType,
      multiplier,
      quantity,
      movesStock,
      discountPercent,
      unitPrice,
      totalPrice,
    };
  });

  const totalPrice = explodedComponents.reduce((sum, c) => sum + c.totalPrice, 0);

  const result = Object.assign([...explodedComponents], {
    packageItem: pkg,
    packageQuantity,
    packageMovesStock: false as const,
    packageDiscountPercent,
    components: explodedComponents,
    totalPrice: round2(totalPrice),
  });

  return result as ExplodedPackage;
}

/**
 * Checks whether an item moves inventory directly.
 * Package parents and services NEVER move inventory stock directly.
 */
export function doesItemMoveStock(item: CatalogItem): boolean {
  if (item.itemType === "package" || item.itemType === "service") {
    return false;
  }
  return item.inventoryTracked !== false;
}
