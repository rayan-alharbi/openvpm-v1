import { describe, expect, it } from "vitest";
import {
  calculateItemTax,
  canManageCatalog,
  canModifyPrice,
  canAuthorizeZeroPrice,
  validateDiscount,
  validatePriceInput,
  ValidationError,
  convertSaleQuantityToBaseQuantity,
  convertBaseQuantityToSaleQuantity,
  calculateUnitCost,
  getUnitConversion,
  calculateServiceCharge,
  calculateHerdWithSampleService,
  explodePackageComponents,
  doesItemMoveStock,
} from "../index";
import type { CatalogItem } from "../types";

describe("Saudi Unified Catalog Domain Engine", () => {
  describe("ZATCA 15% VAT Tax Calculations", () => {
    it("calculates tax-exclusive amounts with standard 15% VAT", () => {
      const result = calculateItemTax({
        price: 100,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: false,
      });

      expect(result.netPrice).toBe(100.0);
      expect(result.taxAmount).toBe(15.0);
      expect(result.grossPrice).toBe(115.0);
      expect(result.vatRate).toBe(0.15);
      expect(result.taxCategory).toBe("standard_15");
      expect(result.isTaxInclusive).toBe(false);
    });

    it("calculates tax-inclusive amounts with standard 15% VAT preserving total", () => {
      const result = calculateItemTax({
        price: 115,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: true,
      });

      expect(result.netPrice).toBe(100.0);
      expect(result.taxAmount).toBe(15.0);
      expect(result.grossPrice).toBe(115.0);
      expect(result.vatRate).toBe(0.15);
      expect(result.netPrice + result.taxAmount).toBe(115.0);
    });

    it("handles fractional cents rounding properly for inclusive VAT", () => {
      // 10.50 SAR inclusive at 15%
      // 10.50 / 1.15 = 9.13043478 -> net 9.13, tax 1.37, gross 10.50
      const result = calculateItemTax({
        price: 10.5,
        taxable: true,
        taxCategory: "standard_15",
        isTaxInclusive: true,
      });

      expect(result.netPrice).toBe(9.13);
      expect(result.taxAmount).toBe(1.37);
      expect(result.grossPrice).toBe(10.5);
      expect(result.netPrice + result.taxAmount).toBe(result.grossPrice);
    });

    it("handles zero-rated, exempt, and non-taxable items with 0% VAT", () => {
      const zeroRated = calculateItemTax({
        price: 250,
        taxable: true,
        taxCategory: "zero_rated",
        isTaxInclusive: false,
      });
      expect(zeroRated.netPrice).toBe(250.0);
      expect(zeroRated.taxAmount).toBe(0.0);
      expect(zeroRated.grossPrice).toBe(250.0);
      expect(zeroRated.vatRate).toBe(0.0);

      const exempt = calculateItemTax({
        price: 300,
        taxable: false,
        taxCategory: "exempt",
        isTaxInclusive: true,
      });
      expect(exempt.netPrice).toBe(300.0);
      expect(exempt.taxAmount).toBe(0.0);
      expect(exempt.grossPrice).toBe(300.0);
      expect(exempt.vatRate).toBe(0.0);
    });
  });

  describe("Unit Conversion (e.g. Box of 10 Vials)", () => {
    it("converts sale quantity to base unit quantity", () => {
      // 1 box of 10 vials -> 10 vials
      expect(convertSaleQuantityToBaseQuantity(1, 10)).toBe(10);
      // 0.5 box of 10 vials -> 5 vials
      expect(convertSaleQuantityToBaseQuantity(0.5, 10)).toBe(5);
      // 2.5 boxes of 10 vials -> 25 vials
      expect(convertSaleQuantityToBaseQuantity(2.5, 10)).toBe(25);
    });

    it("converts base unit quantity back to sale quantity", () => {
      expect(convertBaseQuantityToSaleQuantity(10, 10)).toBe(1);
      expect(convertBaseQuantityToSaleQuantity(5, 10)).toBe(0.5);
      expect(convertBaseQuantityToSaleQuantity(25, 10)).toBe(2.5);
    });

    it("calculates unit cost per base unit from package cost", () => {
      // 150 SAR box of 10 vials -> 15.00 SAR per vial
      expect(calculateUnitCost(150, 10)).toBe(15.0);
      // 100 SAR box of 3 vials -> 33.33 SAR per vial
      expect(calculateUnitCost(100, 3)).toBe(33.33);
    });

    it("returns structured unit conversion results", () => {
      const conversion = getUnitConversion(3, 10, 120);
      expect(conversion).toEqual({
        saleQuantity: 3,
        baseQuantity: 30,
        conversionFactor: 10,
        unitCost: 12.0,
      });
    });

    it("rejects non-positive conversion factor", () => {
      expect(() => convertSaleQuantityToBaseQuantity(1, 0)).toThrow();
      expect(() => convertSaleQuantityToBaseQuantity(1, -5)).toThrow();
    });
  });

  describe("Service Pricing & 40-Head Livestock Herd Calculations", () => {
    it("calculates 40-head service with independent sample count and transport fee", () => {
      // Herd visit: 40 heads examined at 50 SAR/head
      // 10 blood samples collected at 30 SAR/sample
      // Minimum fee: 500 SAR, Transport fee: 150 SAR
      const result = calculateHerdWithSampleService({
        headCount: 40,
        headServicePrice: 50,
        sampleCount: 10,
        sampleServicePrice: 30,
        minFee: 500,
        transportFee: 150,
      });

      // 40 * 50 = 2000 SAR (> minFee of 500)
      // Head charge = 2000 + 150 = 2150 SAR
      expect(result.headSubtotal).toBe(2000.0);
      expect(result.headCharge).toBe(2150.0);
      expect(result.minFeeApplied).toBe(false);

      // Sample charge: 10 * 30 = 300 SAR
      expect(result.sampleCharge).toBe(300.0);

      // Total = 2150 + 300 = 2450 SAR
      expect(result.total).toBe(2450.0);
      expect(result.transportFee).toBe(150.0);
    });

    it("applies minimum fee when head subtotal is less than minimum fee", () => {
      // Small herd check: 4 heads at 50 SAR = 200 SAR (< minFee 500 SAR)
      const result = calculateHerdWithSampleService({
        headCount: 4,
        headServicePrice: 50,
        sampleCount: 2,
        sampleServicePrice: 30,
        minFee: 500,
        transportFee: 100,
      });

      expect(result.headSubtotal).toBe(200.0);
      expect(result.minFeeApplied).toBe(true);
      // Head charge = minFee (500) + transport (100) = 600 SAR
      expect(result.headCharge).toBe(600.0);
      // Sample charge = 2 * 30 = 60 SAR
      expect(result.sampleCharge).toBe(60.0);
      // Total = 600 + 60 = 660 SAR
      expect(result.total).toBe(660.0);
    });

    it("calculates individual service charges correctly across billing types", () => {
      // Visit flat charge
      const visit = calculateServiceCharge({
        billingType: "visit",
        basePrice: 250,
        transportFee: 50,
      });
      expect(visit.total).toBe(300.0);

      // Head billing
      const head = calculateServiceCharge({
        billingType: "head",
        basePrice: 45,
        headCount: 20,
        minFee: 500,
        transportFee: 100,
      });
      // 20 * 45 = 900 SAR -> 900 + 100 = 1000 SAR
      expect(head.total).toBe(1000.0);
      expect(head.minFeeApplied).toBe(false);

      // Sample billing
      const sample = calculateServiceCharge({
        billingType: "sample",
        basePrice: 35,
        sampleCount: 5,
        minFee: 100,
      });
      // 5 * 35 = 175 SAR
      expect(sample.total).toBe(175.0);
      expect(sample.minFeeApplied).toBe(false);
    });
  });

  describe("Authorized Zero Price vs Rejected Negative Price/Discount", () => {
    it("authorizes zero price for admin, billing_admin, and veterinarian", () => {
      expect(validatePriceInput(0, { role: "admin" })).toBe(true);
      expect(validatePriceInput(0, { role: "billing_admin" })).toBe(true);
      expect(validatePriceInput(0, { role: "veterinarian" })).toBe(true);
      expect(validatePriceInput(0, { allowZero: true })).toBe(true);
    });

    it("rejects zero price for unauthorized roles or missing authorization", () => {
      expect(validatePriceInput(0, { role: "front_desk" })).toBe(false);
      expect(validatePriceInput(0, { role: "technician" })).toBe(false);
      expect(validatePriceInput(0, { role: "viewer" })).toBe(false);
      expect(validatePriceInput(0)).toBe(false);
      expect(validatePriceInput("0")).toBe(false);
    });

    it("rejects negative price under all circumstances", () => {
      expect(validatePriceInput(-10, { role: "admin", allowZero: true })).toBe(false);
      expect(validatePriceInput(-0.01)).toBe(false);
      expect(validatePriceInput("-50.00", { role: "admin" })).toBe(false);
    });

    it("rejects negative discount or discount > 100%", () => {
      // Returns false
      expect(
        validateDiscount({
          price: 100,
          discountPercent: -5,
          role: "admin",
        }),
      ).toBe(false);

      expect(
        validateDiscount({
          price: 100,
          discountPercent: 105,
          role: "admin",
        }),
      ).toBe(false);

      // Throws ValidationError when throwOnError is enabled
      expect(() =>
        validateDiscount(
          {
            price: 100,
            discountPercent: -10,
            role: "admin",
          },
          { throwOnError: true },
        ),
      ).toThrow(ValidationError);

      expect(() =>
        validateDiscount({
          price: 100,
          discountPercent: 120,
          role: "admin",
          throwOnError: true,
        }),
      ).toThrow(ValidationError);
    });
  });

  describe("Permission Checks for Catalog Management and Price Updates", () => {
    it("verifies catalog management roles", () => {
      expect(canManageCatalog("admin")).toBe(true);
      expect(canManageCatalog("billing_admin")).toBe(true);
      expect(canManageCatalog("practice_manager")).toBe(true);

      expect(canManageCatalog("veterinarian")).toBe(false);
      expect(canManageCatalog("technician")).toBe(false);
      expect(canManageCatalog("front_desk")).toBe(false);
      expect(canManageCatalog("viewer")).toBe(false);
      expect(canManageCatalog(null)).toBe(false);
    });

    it("verifies price modification roles", () => {
      expect(canModifyPrice("admin")).toBe(true);
      expect(canModifyPrice("billing_admin")).toBe(true);

      expect(canModifyPrice("practice_manager")).toBe(false);
      expect(canModifyPrice("veterinarian")).toBe(false);
      expect(canModifyPrice("technician")).toBe(false);
      expect(canModifyPrice("front_desk")).toBe(false);
      expect(canModifyPrice("viewer")).toBe(false);
      expect(canModifyPrice(undefined)).toBe(false);
    });

    it("verifies zero price authorization roles", () => {
      expect(canAuthorizeZeroPrice("admin")).toBe(true);
      expect(canAuthorizeZeroPrice("billing_admin")).toBe(true);
      expect(canAuthorizeZeroPrice("veterinarian")).toBe(true);

      expect(canAuthorizeZeroPrice("practice_manager")).toBe(false);
      expect(canAuthorizeZeroPrice("technician")).toBe(false);
      expect(canAuthorizeZeroPrice("front_desk")).toBe(false);
      expect(canAuthorizeZeroPrice("viewer")).toBe(false);
    });

    it("enforces front desk 20% max discount vs admin 100% max discount", () => {
      // Front desk can give up to 20%
      expect(
        validateDiscount({ price: 100, discountPercent: 15, role: "front_desk" }),
      ).toBe(true);
      expect(
        validateDiscount({ price: 100, discountPercent: 20, role: "front_desk" }),
      ).toBe(true);
      // Front desk rejected above 20%
      expect(
        validateDiscount({ price: 100, discountPercent: 25, role: "front_desk" }),
      ).toBe(false);

      // Admin can give up to 100%
      expect(
        validateDiscount({ price: 100, discountPercent: 50, role: "admin" }),
      ).toBe(true);
      expect(
        validateDiscount({ price: 100, discountPercent: 100, role: "admin" }),
      ).toBe(true);
    });
  });

  describe("Package Explosion Preventing Double Inventory Movement", () => {
    const mockPackageItem: CatalogItem = {
      id: "pkg-1",
      practiceId: "practice-1",
      itemType: "package",
      name: "Camel Vaccination Bundle",
      nameAr: "باقة تطعيم الإبل",
      salePrice: 450.0,
      taxable: true,
      taxCategory: "standard_15",
      status: "active",
      isTaxInclusive: false,
    };

    const mockVaccineProduct: CatalogItem = {
      id: "prod-1",
      practiceId: "practice-1",
      itemType: "product",
      name: "Enterotoxemia Vaccine 50ml",
      salePrice: 120.0,
      taxable: true,
      taxCategory: "standard_15",
      status: "active",
      isTaxInclusive: false,
      inventoryTracked: true,
      stockQuantity: 100,
    };

    const mockSyringeProduct: CatalogItem = {
      id: "prod-2",
      practiceId: "practice-1",
      itemType: "product",
      name: "Sterile Disposable Syringe 20ml",
      salePrice: 10.0,
      taxable: true,
      taxCategory: "standard_15",
      status: "active",
      isTaxInclusive: false,
      inventoryTracked: true,
      stockQuantity: 500,
    };

    const mockVetService: CatalogItem = {
      id: "serv-1",
      practiceId: "practice-1",
      itemType: "service",
      name: "Herd Veterinary Injection Service",
      salePrice: 200.0,
      taxable: true,
      taxCategory: "standard_15",
      status: "active",
      isTaxInclusive: false,
      billingType: "visit",
    };

    it("explodes package components multiplying quantities by package quantity", () => {
      const components = [
        { item: mockVaccineProduct, multiplier: 2 },
        { item: mockSyringeProduct, multiplier: 5 },
        { item: mockVetService, multiplier: 1 },
      ];

      // Order 3 bundles
      const exploded = explodePackageComponents(mockPackageItem, components, 3);

      expect(exploded).toHaveLength(3);

      // Vaccine: 2 * 3 = 6
      expect(exploded[0].quantity).toBe(6);
      expect(exploded[0].totalPrice).toBe(720.0);

      // Syringes: 5 * 3 = 15
      expect(exploded[1].quantity).toBe(15);
      expect(exploded[1].totalPrice).toBe(150.0);

      // Vet service: 1 * 3 = 3
      expect(exploded[2].quantity).toBe(3);
      expect(exploded[2].totalPrice).toBe(600.0);
    });

    it("ensures single inventory movement: component products move stock, package parent NEVER moves stock", () => {
      const components = [
        { item: mockVaccineProduct, multiplier: 1 },
        { item: mockVetService, multiplier: 1 },
      ];

      const exploded = explodePackageComponents(mockPackageItem, components, 1);

      // Rule check: Package parent itself never moves stock
      expect(exploded.packageMovesStock).toBe(false);
      expect(doesItemMoveStock(mockPackageItem)).toBe(false);

      // Component product moves stock
      expect(exploded[0].movesStock).toBe(true);
      expect(doesItemMoveStock(mockVaccineProduct)).toBe(true);

      // Component service does NOT move stock
      expect(exploded[1].movesStock).toBe(false);
      expect(doesItemMoveStock(mockVetService)).toBe(false);
    });

    it("prevents double discounting: components retain 0% extra discount when discount is at package level", () => {
      const components = [
        { item: mockVaccineProduct, multiplier: 1 },
        { item: mockVetService, multiplier: 1 },
      ];

      // Package discounted by 15%
      const exploded = explodePackageComponents(mockPackageItem, components, {
        packageQuantity: 2,
        packageDiscountPercent: 15,
      });

      expect(exploded.packageDiscountPercent).toBe(15);
      // Exploded components MUST have 0% discount to prevent compounding double discounts
      for (const component of exploded) {
        expect(component.discountPercent).toBe(0);
      }
    });
  });
});
