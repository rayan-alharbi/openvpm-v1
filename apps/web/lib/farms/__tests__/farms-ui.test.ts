import { describe, expect, it } from "vitest";
import { availableNavigation, isNavigationActive } from "@/lib/navigation";
import { ar } from "@/lib/i18n/dictionaries/ar";
import { en } from "@/lib/i18n/dictionaries/en";
import {
  INITIAL_BREEDERS,
  INITIAL_HOLDINGS,
  INITIAL_HERDS,
  INITIAL_LEDGER_ENTRIES,
  SAMPLE_MIGRATION_PREVIEW,
} from "../mock-data";

describe("Livestock, Farms & Herds Frontend Integration", () => {
  describe("Sidebar and Navigation Integration", () => {
    it("includes /farms in availableNavigation for all primary roles", () => {
      const adminNav = availableNavigation("admin");
      const vetNav = availableNavigation("veterinarian");
      const techNav = availableNavigation("technician");
      const frontDeskNav = availableNavigation("front_desk");

      const farmsAdmin = adminNav.find((item) => item.href === "/farms");
      const farmsVet = vetNav.find((item) => item.href === "/farms");
      const farmsTech = techNav.find((item) => item.href === "/farms");
      const farmsFront = frontDeskNav.find((item) => item.href === "/farms");

      expect(farmsAdmin).toBeDefined();
      expect(farmsVet).toBeDefined();
      expect(farmsTech).toBeDefined();
      expect(farmsFront).toBeDefined();

      expect(farmsAdmin?.label).toBe("Livestock & Herds");
      expect(farmsAdmin?.description).toContain("MEWA");
    });

    it("correctly identifies active navigation state for /farms", () => {
      expect(isNavigationActive("/farms", "/farms")).toBe(true);
      expect(isNavigationActive("/farms", "/farms/new")).toBe(true);
      expect(isNavigationActive("/farms", "/farms/herds")).toBe(true);
      expect(isNavigationActive("/farms", "/patients")).toBe(false);
    });

    it("provides localized labels in Arabic and English dictionaries", () => {
      expect(en.nav.farms).toBe("Livestock & Herds");
      expect(ar.nav.farms).toBe("الحيازات والقطعان");
    });
  });

  describe("Livestock Species and MEWA i18n Completeness", () => {
    it("translates all required livestock species in Arabic and English", () => {
      const speciesKeys = [
        "ovine",
        "caprine",
        "camelid",
        "bovine",
        "poultry",
        "equine",
        "other",
      ] as const;

      for (const sp of speciesKeys) {
        expect(en.farms.species[sp]).toBeTruthy();
        expect(ar.farms.species[sp]).toBeTruthy();
      }

      expect(ar.farms.species.ovine).toContain("أغنام");
      expect(ar.farms.species.caprine).toContain("ماعز");
      expect(ar.farms.species.camelid).toContain("إبل");
      expect(ar.farms.species.bovine).toContain("أبقار");
      expect(ar.farms.species.equine).toContain("خيول");
    });

    it("translates all movement types and verifies audit ledger concepts", () => {
      const movementKeys = [
        "opening",
        "addition",
        "birth",
        "mortality",
        "sale",
        "transfer_out",
        "transfer_in",
        "adjustment",
      ] as const;

      for (const m of movementKeys) {
        expect(en.farms.movementTypes[m]).toBeTruthy();
        expect(ar.farms.movementTypes[m]).toBeTruthy();
      }

      expect(ar.farms.movementTypes.birth).toBe("ولادات جديدة");
      expect(ar.farms.movementTypes.mortality).toBe("نفوق");
      expect(ar.farms.movementTypes.sale).toContain("بيع");
      expect(ar.farms.movementTypes.transfer_out).toBe("مناقلة صادرة");
      expect(ar.farms.movementTypes.transfer_in).toBe("مناقلة واردة");
    });

    it("translates official MEWA identifiers and holding fields", () => {
      expect(ar.farms.mewaLabels.mewaHoldingNumber).toBe("رقم الحيازة المعتمد");
      expect(ar.farms.mewaLabels.mewaHerdNumber).toBe("معرف القطيع الموحد");
      expect(ar.farms.mewaLabels.electronicTag).toContain("شريحة إلكترونية");
      expect(ar.farms.mewaLabels.earTag).toContain("رقم الأذن");
      expect(ar.farms.mewaLabels.brandMark).toContain("الوسم");
    });
  });

  describe("Acceptance Criteria Verification with Seed & Mock Data", () => {
    it("Criterion 1: Breeder has 2 holdings and a herd of 120 head", () => {
      const breeder = INITIAL_BREEDERS.find(
        (b) => b.id === "breeder-1" && b.name.includes("الهاجري")
      );
      expect(breeder).toBeDefined();

      const breederHoldings = INITIAL_HOLDINGS.filter(
        (h) => h.clientId === breeder?.clientId
      );
      expect(breederHoldings.length).toBe(2);

      const sheepHerd = INITIAL_HERDS.find(
        (h) => h.holdingId === "holding-1" && h.species === "ovine"
      );
      expect(sheepHerd).toBeDefined();
      expect(sheepHerd?.currentCount).toBe(120);
    });

    it("Criterion 2: Clinical visit for 40 head keeps total herd count at 120 while recording servedCount = 40", () => {
      const visitLedger = INITIAL_LEDGER_ENTRIES.find(
        (l) => l.herdId === "herd-1" && l.servedCount === 40
      );
      expect(visitLedger).toBeDefined();
      expect(visitLedger?.servedCount).toBe(40);
      expect(visitLedger?.delta).toBe(0);
      expect(visitLedger?.headCountAfter).toBe(120);

      // Verify the herd's currentCount is unchanged at 120
      const herd = INITIAL_HERDS.find((h) => h.id === "herd-1");
      expect(herd?.currentCount).toBe(120);
    });

    it("Criterion 3: Sample migration preview has structured dry-run items", () => {
      expect(SAMPLE_MIGRATION_PREVIEW.length).toBeGreaterThanOrEqual(4);
      for (const item of SAMPLE_MIGRATION_PREVIEW) {
        expect(item.breederName).toBeTruthy();
        expect(item.holdingName).toBeTruthy();
        expect(item.mewaHoldingNumber).toMatch(/^MEWA-HLD-/);
        expect(item.headCount).toBeGreaterThan(0);
        expect(item.validationStatus).toBe("valid");
      }
    });
  });
});
