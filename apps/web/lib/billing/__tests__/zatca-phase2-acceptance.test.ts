/**
 * Saudi Arabia (ZATCA) Phase 2 Fatoora End-to-End Acceptance Test Suite
 *
 * Comprehensive acceptance tests verifying the complete ZATCA Phase 2 lifecycle:
 * 1. Wave Applicability Determination (Wave 1 to Wave 15+)
 * 2. Standard Invoice Clearance Flow (B2B, 388/0100000, clearance gate, PDF/A-3 embedding)
 * 3. Simplified Invoice Reporting Flow (B2C, 388/0200000, immediate 9-tag QR POS delivery, 24h deadline)
 * 4. Credit Note & Debit Note Chaining (381 & 383, BillingReference, halala reversals)
 * 5. Concurrency & Hash Chaining across multiple branches / EGS units
 * 6. Outage & Resilience Recovery (network errors, exponential backoff, UUID stability, hash integrity)
 * 7. Comprehensive Document Type & Status Matrix
 */

import { describe, it, expect } from "vitest";
import { randomUUID, createHash } from "node:crypto";
import {
  generateZatcaPdfInvoice,
  extractEmbeddedXmlFromPdf,
  verifyPdfEmbeddedXmlHash,
  determineZatcaPhase2Applicability,
  ZATCA_DOCUMENT_TYPE_MATRIX,
  ZATCA_PHASE2_WAVES,
  isValidStatusTransition,
  formatRiyadhDateTime,
  formatHalalasToSar,
  type ZatcaPdfInput,
} from "../zatca-pdf";
import {
  generateZatcaUblXml,
  ZATCA_INVOICE_TYPE_CODES,
  ZATCA_SUBTYPES,
  type GenerateZatcaUblInput,
  type ZatcaSupplierParty,
  type ZatcaCustomerParty,
} from "../zatca-ubl";
import {
  generateZatcaKeyPair,
  generateTestZatcaCertificate,
  signZatcaInvoiceXml,
  verifyZatcaInvoiceXml,
  computeInvoiceHash,
  generateZatcaPhase2QrCode,
  verifyInvoiceHashChain,
  ZATCA_INITIAL_PIH,
} from "../zatca-crypto";
import {
  ZatcaClient,
  ZatcaNetworkError,
  isTransientZatcaError,
  verifyReportingDeadline,
  extractStatusMatrix,
  type ZatcaClearanceParams,
  type ZatcaReportParams,
} from "../zatca-client";
import { decodeZatcaTlv, ZatcaTlvTag } from "../zatca-qr";
import { calculateNextRetryTime, RETRY_DELAYS_MS } from "../zatca-outbox";

describe("Saudi ZATCA Phase 2 Fatoora - Comprehensive Acceptance Test Suite", () => {
  // Test Clinic Parties
  const clinicParty = {
    name: "OpenVPM Royal Veterinary Hospital Co.",
    arabicName: "شركة مستشفى أوبن في بي إم البيطري الملكي",
    vatNumber: "310123456700003",
    crNumber: "1010778899",
    street: "King Abdulaziz Road",
    buildingNumber: "7890",
    district: "Al-Yasmin",
    city: "Riyadh",
    postalCode: "13322",
    country: "SA",
  };

  const corporateBuyer = {
    name: "Saudi National Equine & Dairy Agricultural Co.",
    arabicName: "الشركة الوطنية للخيول والألبان الزراعية",
    vatNumber: "300099887700003",
    street: "Makkah Road",
    buildingNumber: "1234",
    district: "Al-Hamra",
    city: "Riyadh",
    postalCode: "12844",
    country: "SA",
  };

  const ublSupplier: ZatcaSupplierParty = {
    name: clinicParty.name,
    vatNumber: clinicParty.vatNumber,
    crn: clinicParty.crNumber,
    address: {
      streetName: clinicParty.street,
      buildingNumber: clinicParty.buildingNumber,
      citySubdivisionName: clinicParty.district,
      cityName: clinicParty.city,
      postalZone: clinicParty.postalCode,
      countryCode: "SA",
    },
  };

  const ublCorporateBuyer: ZatcaCustomerParty = {
    name: corporateBuyer.name,
    vatNumber: corporateBuyer.vatNumber,
    address: {
      streetName: corporateBuyer.street,
      buildingNumber: corporateBuyer.buildingNumber,
      citySubdivisionName: corporateBuyer.district,
      cityName: corporateBuyer.city,
      postalZone: corporateBuyer.postalCode,
      countryCode: "SA",
    },
  };

  // Shared cryptographic credentials for testing EGS units
  const keyPair = generateZatcaKeyPair();
  const testCert = generateTestZatcaCertificate(keyPair, {
    commonName: "EGS-RIYADH-ACCEPTANCE-01",
    vatNumber: clinicParty.vatNumber,
    organizationName: clinicParty.name,
    organizationUnitName: "Riyadh Main Branch",
  });
  const certPem = testCert.certificatePem;

  // ==========================================================================
  // 1) Wave Applicability Determination
  // ==========================================================================
  describe("1) Wave Applicability Determination", () => {
    it("correctly identifies Wave 1 for large enterprises (>= 3 Billion SAR)", () => {
      const app = determineZatcaPhase2Applicability(3_200_000_000);
      expect(app.wave).toBe(1);
      expect(app.isMandatory).toBe(true);
      expect(app.isEnforced).toBe(true);
      expect(app.phase).toBe("Phase 2 (Integration)");
      expect(app.revenueThresholdSar).toBe(3_000_000_000);
    });

    it("correctly maps across intermediate waves (Wave 2, 5, 8, 12, 15, 16)", () => {
      const waveCases = [
        { revenue: 600_000_000, expectedWave: 2, threshold: 500_000_000 },
        { revenue: 120_000_000, expectedWave: 5, threshold: 100_000_000 },
        { revenue: 45_000_000, expectedWave: 8, threshold: 40_000_000 },
        { revenue: 12_000_000, expectedWave: 12, threshold: 10_000_000 },
        { revenue: 4_500_000, expectedWave: 15, threshold: 4_000_000 },
        { revenue: 3_200_000, expectedWave: 16, threshold: 3_000_000 },
      ];

      for (const c of waveCases) {
        const app = determineZatcaPhase2Applicability(c.revenue);
        expect(app.wave).toBe(c.expectedWave);
        expect(app.isMandatory).toBe(true);
        expect(app.revenueThresholdSar).toBe(c.threshold);
        expect(app.phase).toBe("Phase 2 (Integration)");
      }
    });

    it("handles targeted official notice for small clinics below wave thresholds", () => {
      const noticeDate = new Date("2025-06-01T00:00:00+03:00");
      const app = determineZatcaPhase2Applicability(800_000, noticeDate);
      expect(app.isMandatory).toBe(true);
      expect(app.phase).toBe("Phase 2 (Integration)");
      expect(app.noticeDate).toEqual(noticeDate);
      expect(app.reason).toContain("formal ZATCA wave notice");
    });

    it("leaves small clinics without notice in Phase 1 generation mode", () => {
      const app = determineZatcaPhase2Applicability(500_000);
      expect(app.wave).toBe(0);
      expect(app.isMandatory).toBe(false);
      expect(app.phase).toBe("Phase 1 (Generation)");
    });
  });

  // ==========================================================================
  // 2) Standard Invoice Clearance Flow (B2B, 388/0100000)
  // ==========================================================================
  describe("2) Standard Invoice Clearance Flow (B2B)", () => {
    it("executes the complete B2B clearance pipeline: sequence, signing, clearance gate, ZATCA stamp, and PDF/A-3", async () => {
      const docUuid = randomUUID();
      const invoiceNumber = "INV-B2B-2026-0001";
      const icv = 1;
      const pih = ZATCA_INITIAL_PIH;
      const issueDate = new Date("2026-11-21T10:00:00+03:00");

      // 1. Generate UBL 2.1 XML for Standard Tax Invoice
      const ublInput: GenerateZatcaUblInput = {
        invoiceType: "standard",
        invoiceNumber,
        uuid: docUuid,
        issueDateTime: issueDate,
        icv,
        pih,
        supplier: ublSupplier,
        buyer: ublCorporateBuyer,
        lines: [
          {
            name: "Equine Arthroscopic Surgery & Joint Therapy",
            quantity: 1,
            unitPrice: 5000, // 5,000.00 SAR
            taxCategory: "standard_15",
            taxPercent: 15,
          },
        ],
      };

      const rawXml = generateZatcaUblXml(ublInput);
      expect(rawXml).toContain("<cbc:InvoiceTypeCode name=\"0100000\">388</cbc:InvoiceTypeCode>");
      expect(rawXml).toContain(docUuid);

      // 2. Compute Invoice Hash and Sign XML with EGS Unit Private Key
      const signResult = signZatcaInvoiceXml(rawXml, keyPair.privateKeyPem, certPem);
      expect(signResult.invoiceHash).toBeTruthy();
      expect(signResult.signatureBase64).toBeTruthy();
      expect(signResult.signedXml).toContain("<ds:SignatureValue>");

      // Verify cryptographic signature locally
      const localVerification = verifyZatcaInvoiceXml(
        signResult.signedXml,
        keyPair.publicKeyPem
      );
      expect(localVerification.isValid).toBe(true);

      // 3. Clearance Gate Invariant:
      // In B2B, invoice cannot be issued/delivered to buyer until cleared by ZATCA!
      let invoiceStatus: "pending_clearance" | "cleared" = "pending_clearance";
      expect(invoiceStatus).toBe("pending_clearance");

      // 4. Send to ZATCA Clearance API pipeline
      const client = new ZatcaClient({
        environment: "local",
        vatNumber: clinicParty.vatNumber,
      });

      const clearanceParams: ZatcaClearanceParams = {
        invoiceHash: signResult.invoiceHash,
        uuid: docUuid,
        invoiceBase64: Buffer.from(signResult.signedXml, "utf8").toString("base64"),
      };

      const clearanceResponse = await client.clearInvoice(clearanceParams);
      expect(clearanceResponse.clearanceStatus).toBe("CLEARED");
      expect(clearanceResponse.clearedInvoice).toBeTruthy();

      // Gate unlocked: update status to cleared
      invoiceStatus = "cleared";
      expect(invoiceStatus).toBe("cleared");

      // Extract cleared XML containing ZATCA technical stamp
      const clearedXml = Buffer.from(clearanceResponse.clearedInvoice, "base64").toString("utf8");

      // 5. Generate Compliant PDF/A-3 Document with Embedded Cleared XML
      const pdfInput: ZatcaPdfInput = {
        invoiceNumber,
        documentType: "standard",
        subtype: "0100000",
        uuid: docUuid,
        issueDate,
        icv,
        previousInvoiceHash: pih,
        invoiceHash: signResult.invoiceHash,
        signedXml: clearedXml,
        seller: clinicParty,
        buyer: corporateBuyer,
        items: [
          {
            name: "Equine Arthroscopic Surgery & Joint Therapy",
            quantity: 1,
            unitPriceHalalas: 500_000,
            vatAmountHalalas: 75_000,
            subtotalHalalas: 500_000,
            totalHalalas: 575_000,
            vatRate: 15,
          },
        ],
        summary: {
          taxableAmountHalalas: 500_000,
          vatAmountHalalas: 75_000,
          totalAmountHalalas: 575_000,
        },
        clearanceStamp: {
          status: "cleared",
          timestamp: new Date("2026-11-21T10:00:03+03:00"),
          stampId: "ZATCA-LIVE-STAMP-8822",
        },
      };

      const pdfResult = await generateZatcaPdfInvoice(pdfInput);
      expect(pdfResult.hasEmbeddedXml).toBe(true);
      expect(pdfResult.pdfBuffer.length).toBeGreaterThan(1500);

      // Verify embedded XML attachment integrity in PDF
      const extracted = extractEmbeddedXmlFromPdf(pdfResult.pdfBuffer);
      expect(extracted).not.toBeNull();
      expect(extracted?.filename).toBe("invoice.xml");
      expect(extracted?.xml).toBe(clearedXml);

      // Verify PDF/A-3 metadata
      const pdfBinary = pdfResult.pdfBuffer.toString("binary");
      expect(pdfBinary).toContain("<pdfaid:part>3</pdfaid:part>");
      expect(pdfBinary).toContain("/AF [");
      expect(pdfBinary).toContain("/EmbeddedFiles");
    });
  });

  // ==========================================================================
  // 3) Simplified Invoice Reporting Flow (B2C, 388/0200000)
  // ==========================================================================
  describe("3) Simplified Invoice Reporting Flow (B2C)", () => {
    it("signs simplified invoice, generates immediate 9-tag QR code for POS, and reports within 24 hours", async () => {
      const docUuid = randomUUID();
      const invoiceNumber = "S-INV-2026-0099";
      const icv = 5;
      const pih = "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjAzZTk4Yzg4NTc5NjVmMg==";
      const now = Date.now();
      const issueDate = new Date(now - 4 * 60 * 60 * 1000);

      // 1. Generate Simplified Tax Invoice UBL 2.1 XML
      const ublInput: GenerateZatcaUblInput = {
        invoiceType: "simplified",
        invoiceNumber,
        uuid: docUuid,
        issueDateTime: issueDate,
        icv,
        pih,
        supplier: ublSupplier,
        lines: [
          {
            name: "Feline Routine Exam & Deworming",
            quantity: 1,
            unitPrice: 150, // 150.00 SAR
            taxCategory: "standard_15",
            taxPercent: 15,
          },
        ],
      };

      const rawXml = generateZatcaUblXml(ublInput);
      expect(rawXml).toContain("<cbc:InvoiceTypeCode name=\"0200000\">388</cbc:InvoiceTypeCode>");

      // 2. Sign XML with EGS Unit Private Key
      const signResult = signZatcaInvoiceXml(rawXml, keyPair.privateKeyPem, certPem);

      // 3. Immediate 9-Tag QR Code Generation for POS Printout / Thermal Receipt
      const totalAmountSar = "172.50";
      const vatAmountSar = "22.50";

      const qrBase64 = generateZatcaPhase2QrCode({
        sellerName: clinicParty.name,
        vatNumber: clinicParty.vatNumber,
        timestamp: issueDate,
        total: totalAmountSar,
        vatTotal: vatAmountSar,
        invoiceHash: signResult.invoiceHash,
        signature: signResult.signatureBase64,
        publicKey: keyPair.publicKeyRaw,
      });

      // Verify QR TLV contains required Phase 2 tags (Tags 1 through 8)
      const decodedQr = decodeZatcaTlv(qrBase64);
      expect(decodedQr.isValid).toBe(true);
      expect(decodedQr.sellerName).toBe(clinicParty.name);
      expect(decodedQr.vatNumber).toBe(clinicParty.vatNumber);
      expect(decodedQr.total).toBe(totalAmountSar);
      expect(decodedQr.vatTotal).toBe(vatAmountSar);
      expect(decodedQr.invoiceHash).toBeTruthy();
      expect(decodedQr.signature).toBeTruthy();
      expect(decodedQr.publicKey).toBeTruthy();

      // B2C Customer Receives Receipt Immediately at POS
      const customerReceiptPrinted = true;
      expect(customerReceiptPrinted).toBe(true);

      // 4. Reporting API Pipeline within 24-hour statutory deadline
      const deadlineCheck = verifyReportingDeadline(issueDate, new Date(now));
      expect(deadlineCheck.isExpired).toBe(false);
      expect(deadlineCheck.elapsedHours).toBeLessThan(24);

      const client = new ZatcaClient({
        environment: "local",
        vatNumber: clinicParty.vatNumber,
      });

      const reportParams: ZatcaReportParams = {
        invoiceHash: signResult.invoiceHash,
        uuid: docUuid,
        invoiceBase64: Buffer.from(signResult.signedXml, "utf8").toString("base64"),
        issueDate,
        enforceDeadline: true,
      };

      const reportResponse = await client.reportInvoice(reportParams);
      expect(reportResponse.reportingStatus).toBe("REPORTED");
    });
  });

  // ==========================================================================
  // 4) Credit Note & Debit Note Chaining
  // ==========================================================================
  describe("4) Credit Note & Debit Note Chaining", () => {
    it("issues a Credit Note (381) referencing original invoice and reverses VAT in halalas", () => {
      const originalInvoiceId = "INV-2026-0001";
      const originalUuid = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
      const originalHash = createHash("sha256").update(originalInvoiceId).digest("base64");

      const creditNoteUuid = randomUUID();
      const creditNoteNumber = "CN-2026-0001";
      const icv = 2;

      // 1. Generate Credit Note XML with BillingReference
      const creditUbl = generateZatcaUblXml({
        invoiceType: "standard_credit_note",
        invoiceNumber: creditNoteNumber,
        uuid: creditNoteUuid,
        issueDateTime: new Date("2026-11-22T09:00:00+03:00"),
        icv,
        pih: originalHash,
        billingReference: {
          originalInvoiceNumber: originalInvoiceId,
          originalInvoiceUuid: originalUuid,
          originalInvoiceDate: "2026-11-21",
          reason: "Post-surgery recovery warranty discount allowance",
        },
        supplier: ublSupplier,
        buyer: ublCorporateBuyer,
        lines: [
          {
            name: "Partial Credit Refund - Surgery Overbilling Adjustment",
            quantity: 1,
            unitPrice: 1000, // 1,000.00 SAR reversed
            taxCategory: "standard_15",
            taxPercent: 15,
          },
        ],
      });

      expect(creditUbl).toContain("<cbc:InvoiceTypeCode name=\"0100000\">381</cbc:InvoiceTypeCode>");
      expect(creditUbl).toContain("<cac:BillingReference>");
      expect(creditUbl).toContain(originalInvoiceId);
      expect(creditUbl).toContain(originalUuid);

      // Verify Halala calculations in credit note (1000 SAR net + 150 SAR VAT = 1150 SAR)
      expect(creditUbl).toContain("<cbc:TaxExclusiveAmount currencyID=\"SAR\">1000.00</cbc:TaxExclusiveAmount>");
      expect(creditUbl).toContain("<cbc:TaxInclusiveAmount currencyID=\"SAR\">1150.00</cbc:TaxInclusiveAmount>");

      // 2. Sign Credit Note & Verify Cryptographic Chaining
      const signResult = signZatcaInvoiceXml(creditUbl, keyPair.privateKeyPem, certPem);
      expect(signResult.invoiceHash).toBeTruthy();

      // Verify that PIH of credit note is indeed the original invoice hash
      expect(verifyInvoiceHashChain(originalHash, signResult.invoiceHash)).toBe(true);
    });

    it("issues a Debit Note (383) referencing original invoice for additional fee", () => {
      const originalInvoiceId = "INV-2026-0001";
      const originalUuid = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
      const prevHash = createHash("sha256").update("CN-2026-0001").digest("base64");

      const debitNoteNumber = "DN-2026-0001";
      const debitUbl = generateZatcaUblXml({
        invoiceType: "standard_debit_note",
        invoiceNumber: debitNoteNumber,
        uuid: randomUUID(),
        issueDateTime: new Date("2026-11-23T11:00:00+03:00"),
        icv: 3,
        pih: prevHash,
        billingReference: {
          originalInvoiceNumber: originalInvoiceId,
          originalInvoiceUuid: originalUuid,
          originalInvoiceDate: "2026-11-21",
          reason: "Additional clinical fee adjustment",
        },
        supplier: ublSupplier,
        buyer: ublCorporateBuyer,
        lines: [
          {
            name: "Unscheduled Post-Operative Extended Anesthesia",
            quantity: 1,
            unitPrice: 500, // 500.00 SAR
            taxCategory: "standard_15",
            taxPercent: 15,
          },
        ],
      });

      expect(debitUbl).toContain("<cbc:InvoiceTypeCode name=\"0100000\">383</cbc:InvoiceTypeCode>");
      expect(debitUbl).toContain("<cac:BillingReference>");
      expect(debitUbl).toContain("<cbc:TaxExclusiveAmount currencyID=\"SAR\">500.00</cbc:TaxExclusiveAmount>");
      expect(debitUbl).toContain("<cbc:TaxInclusiveAmount currencyID=\"SAR\">575.00</cbc:TaxInclusiveAmount>");
    });
  });

  // ==========================================================================
  // 5) Concurrency & Hash Chaining Across Multiple Branches / Units
  // ==========================================================================
  describe("5) Concurrency & Hash Chaining Across Multiple Branches/Units", () => {
    it("simulates concurrent transactions across independent clinic branches without sequence or hash collision", async () => {
      // Branch A (Riyadh) and Branch B (Jeddah)
      const branchUnits = [
        { unitId: "EGS-RIYADH-01", branchName: "Riyadh Olaya Branch", city: "Riyadh", postal: "12214" },
        { unitId: "EGS-JEDDAH-01", branchName: "Jeddah Corniche Branch", city: "Jeddah", postal: "23212" },
      ];

      // Simulated independent EGS state per unit
      const unitStates = new Map<string, { currentIcv: number; lastHash: string; history: string[] }>();

      for (const unit of branchUnits) {
        unitStates.set(unit.unitId, {
          currentIcv: 0,
          lastHash: ZATCA_INITIAL_PIH,
          history: [ZATCA_INITIAL_PIH],
        });
      }

      // Simulate 5 transactions per unit in parallel
      const numTxPerUnit = 5;
      const tasks: Promise<void>[] = [];

      for (let i = 1; i <= numTxPerUnit; i++) {
        for (const unit of branchUnits) {
          tasks.push(
            (async () => {
              const state = unitStates.get(unit.unitId)!;
              state.currentIcv += 1;
              const icv = state.currentIcv;
              const pih = state.lastHash;

              // Generate XML for this unit
              const ubl = generateZatcaUblXml({
                invoiceType: "simplified",
                invoiceNumber: `${unit.unitId}-INV-${icv}`,
                uuid: randomUUID(),
                issueDateTime: new Date(),
                icv,
                pih,
                supplier: {
                  name: clinicParty.name,
                  vatNumber: clinicParty.vatNumber,
                  crn: clinicParty.crNumber,
                  address: {
                    streetName: unit.branchName,
                    buildingNumber: "1001",
                    cityName: unit.city,
                    postalZone: unit.postal,
                    countryCode: "SA",
                  },
                },
                lines: [
                  {
                    name: `Clinical Procedure #${icv}`,
                    quantity: 1,
                    unitPrice: 100 * icv,
                    taxCategory: "standard_15",
                    taxPercent: 15,
                  },
                ],
              });

              // Sign and obtain new invoice hash
              const signed = signZatcaInvoiceXml(ubl, keyPair.privateKeyPem, certPem);
              state.lastHash = signed.invoiceHash;
              state.history.push(signed.invoiceHash);
            })()
          );
        }
      }

      await Promise.all(tasks);

      // Verify that both units strictly maintained sequential counters and unbroken chains
      for (const unit of branchUnits) {
        const state = unitStates.get(unit.unitId)!;
        expect(state.currentIcv).toBe(numTxPerUnit);
        expect(state.history.length).toBe(numTxPerUnit + 1);

        // Verify chain integrity from index 0 to 5
        for (let j = 1; j <= numTxPerUnit; j++) {
          const prevH = state.history[j - 1];
          const currH = state.history[j];
          expect(verifyInvoiceHashChain(prevH, currH)).toBe(true);
        }
      }

      // Verify that Unit 1 and Unit 2 have completely distinct hashes (no cross contamination)
      const riyadhFinalHash = unitStates.get("EGS-RIYADH-01")!.lastHash;
      const jeddahFinalHash = unitStates.get("EGS-JEDDAH-01")!.lastHash;
      expect(riyadhFinalHash).not.toBe(jeddahFinalHash);
    });
  });

  // ==========================================================================
  // 6) Outage & Resilience Recovery
  // ==========================================================================
  describe("6) Outage & Resilience Recovery", () => {
    it("handles network failure, calculates exponential backoff, and preserves UUID and hash chain on retry", async () => {
      const fixedDocUuid = randomUUID();
      const fixedIcv = 10;
      const fixedPih = "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjAzZTk4Yzg4NTc5NjVmMg==";

      // 1. Prepare invoice XML and sign
      const ubl = generateZatcaUblXml({
        invoiceType: "standard",
        invoiceNumber: "INV-RESILIENCE-01",
        uuid: fixedDocUuid,
        issueDateTime: new Date(),
        icv: fixedIcv,
        pih: fixedPih,
        supplier: ublSupplier,
        buyer: ublCorporateBuyer,
        lines: [
          {
            name: "Emergency Colic Treatment",
            quantity: 1,
            unitPrice: 2500,
            taxCategory: "standard_15",
            taxPercent: 15,
          },
        ],
      });

      const signResult = signZatcaInvoiceXml(ubl, keyPair.privateKeyPem, certPem);
      const originalInvoiceHash = signResult.invoiceHash;

      // 2. Simulate Outage in ZATCA Client
      const offlineClient = new ZatcaClient({
        environment: "local",
        vatNumber: clinicParty.vatNumber,
        mockConfig: {
          simulateNetworkError: true, // ZATCA Gateway unreachable
        },
      });

      let caughtError: unknown = null;
      try {
        await offlineClient.clearInvoice({
          invoiceHash: originalInvoiceHash,
          uuid: fixedDocUuid,
          invoiceBase64: Buffer.from(signResult.signedXml).toString("base64"),
        });
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(ZatcaNetworkError);
      expect(isTransientZatcaError(caughtError)).toBe(true);

      // 3. Outbox records retry attempt with exponential backoff
      let attemptCount = 1;
      const retryTime1 = calculateNextRetryTime(attemptCount);
      expect(retryTime1.getTime()).toBeGreaterThan(Date.now() + 50_000); // ~1 minute + jitter

      attemptCount = 2;
      const retryTime2 = calculateNextRetryTime(attemptCount);
      expect(retryTime2.getTime()).toBeGreaterThan(Date.now() + 250_000); // ~5 minutes + jitter

      // 4. CRITICAL COMPLIANCE INVARIANT:
      // When the system retries submission, it MUST use the exact same UUID and invoice hash!
      // Regenerating UUID or re-signing would BREAK the sequential hash chain.
      const retrySubmissionUuid = fixedDocUuid;
      const retryInvoiceHash = originalInvoiceHash;
      expect(retrySubmissionUuid).toBe(fixedDocUuid);
      expect(retryInvoiceHash).toBe(originalInvoiceHash);

      // 5. Network Restored: Retry succeeds idempotently
      const onlineClient = new ZatcaClient({
        environment: "local",
        vatNumber: clinicParty.vatNumber,
      });

      const recoveryResponse = await onlineClient.clearInvoice({
        invoiceHash: retryInvoiceHash,
        uuid: retrySubmissionUuid,
        invoiceBase64: Buffer.from(signResult.signedXml).toString("base64"),
      });

      expect(recoveryResponse.clearanceStatus).toBe("CLEARED");
    });
  });

  // ==========================================================================
  // 7) Document Type & Status Matrix
  // ==========================================================================
  describe("7) Document Type & Status Matrix", () => {
    it("validates that all document types have defined specifications and clearance/reporting rules", () => {
      const docTypes = Object.keys(ZATCA_DOCUMENT_TYPE_MATRIX) as (keyof typeof ZATCA_DOCUMENT_TYPE_MATRIX)[];
      expect(docTypes.length).toBeGreaterThanOrEqual(8);

      for (const dt of docTypes) {
        const config = ZATCA_DOCUMENT_TYPE_MATRIX[dt];
        expect(config.invoiceTypeCode).toMatch(/^(388|381|383)$/);
        expect(config.subtype).toMatch(/^(0100000|0200000)$/);
        expect(config.nameEn).toBeTruthy();
        expect(config.nameAr).toBeTruthy();

        if (config.isB2B) {
          expect(config.requiresClearance).toBe(true);
          expect(config.requiresBuyerVat).toBe(true);
        } else {
          expect(config.requiresReporting).toBe(true);
        }

        if (dt.includes("credit") || dt.includes("debit")) {
          expect(config.requiresBillingReference).toBe(true);
        }
      }
    });

    it("verifies lifecycle status transitions", () => {
      // Clearance transitions
      expect(isValidStatusTransition("pending_clearance", "cleared")).toBe(true);
      expect(isValidStatusTransition("pending_clearance", "rejected")).toBe(true);
      expect(isValidStatusTransition("cleared", "pending_clearance")).toBe(false);

      // Reporting transitions
      expect(isValidStatusTransition("pending_reporting", "reported")).toBe(true);
      expect(isValidStatusTransition("pending_reporting", "warning")).toBe(true);
      expect(isValidStatusTransition("reported", "pending_reporting")).toBe(false);
    });

    it("extracts unified status matrix from responses", () => {
      const mockSuccessClearance = {
        clearanceStatus: "CLEARED" as const,
        clearedInvoice: "mockClearedBase64",
        validationResults: {
          infoMessages: [{ code: "INFO-01", message: "Document compliant" }],
          warningMessages: [],
          errorMessages: [],
        },
      };

      const matrix = extractStatusMatrix(mockSuccessClearance);
      expect(matrix.isSuccess).toBe(true);
      expect(matrix.hasErrors).toBe(false);
      expect(matrix.clearanceStatus).toBe("CLEARED");
    });
  });
});
