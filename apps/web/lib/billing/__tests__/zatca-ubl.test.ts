import { describe, it, expect } from "vitest";
import {
  generateZatcaUblXml,
  validateZatcaUblInput,
  generateZatcaUblFromSnapshot,
  parseZatcaUblXml,
  formatRiyadhDateTime,
  escapeXml,
  ZatcaUblValidationError,
  ZATCA_PROFILE_ID,
  ZATCA_DEFAULT_CURRENCY,
  ZATCA_INITIAL_PIH,
  ZATCA_INVOICE_TYPE_CODES,
  ZATCA_SUBTYPES,
  ZATCA_PAYMENT_MEANS,
  type GenerateZatcaUblInput,
} from "../zatca-ubl";
import { decodeZatcaTlv } from "../zatca-qr";
import { createSaudiInvoiceSnapshot } from "../saudi-invoice-snapshot";

describe("ZATCA UBL 2.1 XML Generator", () => {
  const sampleSupplier = {
    name: "Al-Amal Veterinary Clinic LLC",
    vatNumber: "310123456700003",
    crn: "1010123456",
    schemeId: "CRN",
    address: {
      streetName: "King Fahd Road",
      buildingNumber: "1234",
      citySubdivisionName: "Al Olaya",
      cityName: "Riyadh",
      postalZone: "12211",
      countryCode: "SA",
    },
  };

  const sampleBuyer = {
    name: "Saudi Livestock Development Co.",
    vatNumber: "310987654300003",
    crn: "1010987654",
    schemeId: "CRN",
    address: {
      streetName: "Al Tahlia Street",
      buildingNumber: "5678",
      citySubdivisionName: "Al Sulaimaniyah",
      cityName: "Riyadh",
      postalZone: "12243",
      countryCode: "SA",
    },
  };

  describe("1. Standard Tax Invoice (B2B - 388, 0100000)", () => {
    it("generates valid standard tax invoice XML with required root namespaces, ProfileID, and party details", () => {
      const input: GenerateZatcaUblInput = {
        invoiceNumber: "INV-2026-0001",
        uuid: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
        issueDate: "2026-11-21",
        issueTime: "10:30:00",
        invoiceType: "standard",
        icv: 1,
        pih: ZATCA_INITIAL_PIH,
        supplier: sampleSupplier,
        buyer: sampleBuyer,
        paymentMeans: {
          code: ZATCA_PAYMENT_MEANS.BANK_TRANSFER,
          instructionNote: "Settled via corporate wire",
        },
        lines: [
          {
            id: 1,
            name: "Veterinary Surgical Consultation",
            quantity: 1,
            unitCode: "PCE",
            unitPrice: 500.0,
            taxCategory: "standard_15",
          },
        ],
      };

      const xml = generateZatcaUblXml(input);

      // Verify UTF-8 without BOM
      expect(xml.charCodeAt(0)).not.toBe(0xfeff);
      expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);

      // Verify root element and namespaces
      expect(xml).toContain('<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"');
      expect(xml).toContain('xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"');
      expect(xml).toContain('xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"');
      expect(xml).toContain('xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2"');

      // Verify ProfileID and ID
      expect(xml).toContain(`<cbc:ProfileID>${ZATCA_PROFILE_ID}</cbc:ProfileID>`);
      expect(xml).toContain("<cbc:ID>INV-2026-0001</cbc:ID>");
      expect(xml).toContain("<cbc:UUID>f47ac10b-58cc-4372-a567-0e02b2c3d479</cbc:UUID>");

      // IssueDate and IssueTime
      expect(xml).toContain("<cbc:IssueDate>2026-11-21</cbc:IssueDate>");
      expect(xml).toContain("<cbc:IssueTime>10:30:00</cbc:IssueTime>");

      // InvoiceTypeCode: 388 with name="0100000"
      expect(xml).toContain('<cbc:InvoiceTypeCode name="0100000">388</cbc:InvoiceTypeCode>');

      // Currencies
      expect(xml).toContain("<cbc:DocumentCurrencyCode>SAR</cbc:DocumentCurrencyCode>");
      expect(xml).toContain("<cbc:TaxCurrencyCode>SAR</cbc:TaxCurrencyCode>");

      // AdditionalDocumentReferences: ICV & PIH
      expect(xml).toContain("<cbc:ID>ICV</cbc:ID>");
      expect(xml).toContain("<cbc:UUID>1</cbc:UUID>");
      expect(xml).toContain("<cbc:DocumentDescription>1</cbc:DocumentDescription>");
      expect(xml).toContain("<cbc:ID>PIH</cbc:ID>");
      expect(xml).toContain(ZATCA_INITIAL_PIH);

      // AccountingSupplierParty
      expect(xml).toContain("<cac:AccountingSupplierParty>");
      expect(xml).toContain('<cbc:ID schemeID="CRN">1010123456</cbc:ID>');
      expect(xml).toContain("<cbc:RegistrationName>Al-Amal Veterinary Clinic LLC</cbc:RegistrationName>");
      expect(xml).toContain("<cbc:CompanyID>310123456700003</cbc:CompanyID>");
      expect(xml).toContain("<cbc:StreetName>King Fahd Road</cbc:StreetName>");
      expect(xml).toContain("<cbc:BuildingNumber>1234</cbc:BuildingNumber>");
      expect(xml).toContain("<cbc:CitySubdivisionName>Al Olaya</cbc:CitySubdivisionName>");
      expect(xml).toContain("<cbc:CityName>Riyadh</cbc:CityName>");
      expect(xml).toContain("<cbc:PostalZone>12211</cbc:PostalZone>");

      // AccountingCustomerParty (B2B mandatory fields)
      expect(xml).toContain("<cac:AccountingCustomerParty>");
      expect(xml).toContain('<cbc:ID schemeID="CRN">1010987654</cbc:ID>');
      expect(xml).toContain("<cbc:RegistrationName>Saudi Livestock Development Co.</cbc:RegistrationName>");
      expect(xml).toContain("<cbc:CompanyID>310987654300003</cbc:CompanyID>");
      expect(xml).toContain("<cbc:StreetName>Al Tahlia Street</cbc:StreetName>");
      expect(xml).toContain("<cbc:BuildingNumber>5678</cbc:BuildingNumber>");
      expect(xml).toContain("<cbc:PostalZone>12243</cbc:PostalZone>");

      // PaymentMeans
      expect(xml).toContain("<cac:PaymentMeans>");
      expect(xml).toContain("<cbc:PaymentMeansCode>42</cbc:PaymentMeansCode>");
      expect(xml).toContain("<cbc:InstructionNote>Settled via corporate wire</cbc:InstructionNote>");

      // Financial totals: 500 SAR net + 75 SAR VAT (15%) = 575 SAR
      expect(xml).toContain('<cbc:LineExtensionAmount currencyID="SAR">500.00</cbc:LineExtensionAmount>');
      expect(xml).toContain('<cbc:TaxExclusiveAmount currencyID="SAR">500.00</cbc:TaxExclusiveAmount>');
      expect(xml).toContain('<cbc:TaxInclusiveAmount currencyID="SAR">575.00</cbc:TaxInclusiveAmount>');
      expect(xml).toContain('<cbc:PayableAmount currencyID="SAR">575.00</cbc:PayableAmount>');

      // TaxTotal & TaxSubtotal
      expect(xml).toContain('<cbc:TaxAmount currencyID="SAR">75.00</cbc:TaxAmount>');
      expect(xml).toContain('<cbc:TaxableAmount currencyID="SAR">500.00</cbc:TaxableAmount>');
      expect(xml).toContain("<cbc:ID>S</cbc:ID>");
      expect(xml).toContain("<cbc:Percent>15.00</cbc:Percent>");

      // Parse and verify round-trip
      const parsed = parseZatcaUblXml(xml);
      expect(parsed.id).toBe("INV-2026-0001");
      expect(parsed.uuid).toBe("f47ac10b-58cc-4372-a567-0e02b2c3d479");
      expect(parsed.invoiceTypeCode).toBe("388");
      expect(parsed.invoiceSubtype).toBe("0100000");
      expect(parsed.supplier.vatNumber).toBe("310123456700003");
      expect(parsed.customer?.vatNumber).toBe("310987654300003");
      expect(parsed.legalMonetaryTotal.taxInclusiveAmount).toBe("575.00");
    });
  });

  describe("2. Simplified Tax Invoice (B2C - 388, 0200000)", () => {
    it("generates simplified invoice with name='0200000', optional consumer details, and generated QR code", () => {
      const input: GenerateZatcaUblInput = {
        invoiceNumber: "SIMP-2026-0042",
        issueDateTime: "2026-11-21T14:45:00Z",
        invoiceType: "simplified",
        icv: 42,
        pih: "aGVsbG8td29ybGQtdGVzdC1oYXNoLTEyMzQ1Njc4OTA=",
        supplier: sampleSupplier,
        buyer: {
          name: "Mohammed Al-Harbi (Pet Owner)",
        },
        lines: [
          {
            name: "Feline Vaccination & Wellness Check",
            quantity: 1,
            unitPrice: 200.0,
            taxCategory: "standard_15",
          },
        ],
      };

      const xml = generateZatcaUblXml(input);

      // Verify subtype
      expect(xml).toContain('<cbc:InvoiceTypeCode name="0200000">388</cbc:InvoiceTypeCode>');

      // Verify buyer name is included but address is omitted gracefully
      expect(xml).toContain("<cac:AccountingCustomerParty>");
      expect(xml).toContain("<cbc:RegistrationName>Mohammed Al-Harbi (Pet Owner)</cbc:RegistrationName>");

      // Verify QR Code AdditionalDocumentReference is automatically generated
      expect(xml).toContain("<cbc:ID>QR</cbc:ID>");
      const qrMatch = xml.match(/<cbc:ID>QR<\/cbc:ID>[\s\S]*?<cbc:EmbeddedDocumentBinaryObject[^>]*>([\s\S]*?)<\/cbc:EmbeddedDocumentBinaryObject>/i);
      expect(qrMatch).not.toBeNull();
      const qrBase64 = qrMatch![1].trim();

      // Decode and verify the generated TLV QR
      const decodedQr = decodeZatcaTlv(qrBase64);
      expect(decodedQr.isValid).toBe(true);
      expect(decodedQr.sellerName).toBe("Al-Amal Veterinary Clinic LLC");
      expect(decodedQr.vatNumber).toBe("310123456700003");
      expect(decodedQr.total).toBe("230.00");
      expect(decodedQr.vatTotal).toBe("30.00");
    });

    it("handles completely anonymous consumer buyer in simplified invoice", () => {
      const input: GenerateZatcaUblInput = {
        invoiceNumber: "SIMP-2026-ANON",
        issueDate: "2026-11-21",
        issueTime: "11:00:00",
        invoiceType: "simplified",
        icv: 2,
        supplier: sampleSupplier,
        lines: [
          {
            name: "Emergency Medication",
            quantity: 2,
            unitPrice: 50.0,
            taxCategory: "standard_15",
          },
        ],
      };

      const xml = generateZatcaUblXml(input);
      expect(xml).toContain("<cac:AccountingCustomerParty>");
      expect(xml).toContain("<cbc:RegistrationName>Consumer</cbc:RegistrationName>");
      expect(xml).toContain('<cbc:InvoiceTypeCode name="0200000">388</cbc:InvoiceTypeCode>');
    });
  });

  describe("3. Standard Credit Note (381) with BillingReference", () => {
    it("generates credit note with code 381, name 0100000, and mandatory cac:BillingReference", () => {
      const input: GenerateZatcaUblInput = {
        invoiceNumber: "CN-2026-0005",
        uuid: "7e5b3211-1a2b-4c3d-8e4f-5a6b7c8d9e0f",
        issueDate: "2026-11-21",
        issueTime: "12:00:00",
        invoiceType: "standard_credit_note",
        icv: 15,
        pih: "cGlocHJldmlvdXNoYXNoMTIzNDU2Nzg5MA==",
        supplier: sampleSupplier,
        buyer: sampleBuyer,
        billingReference: {
          originalInvoiceNumber: "INV-2026-0001",
          originalInvoiceUuid: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
          originalInvoiceDate: "2026-11-20",
          reason: "Partial refund for cancelled lab test",
        },
        note: "Cancelled diagnostic test refund",
        lines: [
          {
            id: 1,
            name: "Canine Bloodwork Reversal",
            quantity: 1,
            unitPrice: 150.0,
            taxCategory: "standard_15",
          },
        ],
      };

      const xml = generateZatcaUblXml(input);

      // Verify InvoiceTypeCode 381 with standard subtype
      expect(xml).toContain('<cbc:InvoiceTypeCode name="0100000">381</cbc:InvoiceTypeCode>');

      // Verify BillingReference
      expect(xml).toContain("<cac:BillingReference>");
      expect(xml).toContain("<cac:InvoiceDocumentReference>");
      expect(xml).toContain("<cbc:ID>INV-2026-0001</cbc:ID>");
      expect(xml).toContain("<cbc:UUID>f47ac10b-58cc-4372-a567-0e02b2c3d479</cbc:UUID>");
      expect(xml).toContain("<cbc:IssueDate>2026-11-20</cbc:IssueDate>");

      // Note
      expect(xml).toContain("<cbc:Note>Cancelled diagnostic test refund</cbc:Note>");

      // Financials: 150 SAR + 22.50 SAR VAT = 172.50 SAR
      expect(xml).toContain('<cbc:LineExtensionAmount currencyID="SAR">150.00</cbc:LineExtensionAmount>');
      expect(xml).toContain('<cbc:TaxAmount currencyID="SAR">22.50</cbc:TaxAmount>');
      expect(xml).toContain('<cbc:TaxInclusiveAmount currencyID="SAR">172.50</cbc:TaxInclusiveAmount>');

      const parsed = parseZatcaUblXml(xml);
      expect(parsed.invoiceTypeCode).toBe("381");
      expect(parsed.billingReference?.originalInvoiceNumber).toBe("INV-2026-0001");
      expect(parsed.billingReference?.originalInvoiceUuid).toBe("f47ac10b-58cc-4372-a567-0e02b2c3d479");
    });

    it("throws validation error when credit note omits BillingReference", () => {
      const input: GenerateZatcaUblInput = {
        invoiceNumber: "CN-INVALID",
        invoiceType: "credit_note",
        icv: 3,
        supplier: sampleSupplier,
        buyer: sampleBuyer,
        lines: [
          {
            name: "Refund item",
            quantity: 1,
            unitPrice: 100.0,
          },
        ],
      };

      expect(() => generateZatcaUblXml(input)).toThrow(ZatcaUblValidationError);
      expect(() => generateZatcaUblXml(input)).toThrow(
        /Credit and Debit notes must include a BillingReference/i
      );
    });
  });

  describe("4. Simplified Debit Note (383)", () => {
    it("generates debit note with code 383, name 0200000, and billing reference", () => {
      const input: GenerateZatcaUblInput = {
        invoiceNumber: "DN-2026-0008",
        issueDate: "2026-11-21",
        issueTime: "13:15:00",
        invoiceType: "simplified_debit_note",
        icv: 8,
        supplier: sampleSupplier,
        billingReference: {
          originalInvoiceNumber: "SIMP-2026-0042",
          originalInvoiceDate: "2026-11-21",
          reason: "Additional ultrasound scan required during examination",
        },
        lines: [
          {
            name: "Supplemental Ultrasound Imaging",
            quantity: 1,
            unitPrice: 80.0,
            taxCategory: "standard_15",
          },
        ],
      };

      const xml = generateZatcaUblXml(input);

      // Verify code 383 and subtype 0200000
      expect(xml).toContain('<cbc:InvoiceTypeCode name="0200000">383</cbc:InvoiceTypeCode>');
      expect(xml).toContain("<cac:BillingReference>");
      expect(xml).toContain("<cbc:ID>SIMP-2026-0042</cbc:ID>");

      // Financials: 80 SAR + 12 SAR VAT = 92 SAR
      expect(xml).toContain('<cbc:LineExtensionAmount currencyID="SAR">80.00</cbc:LineExtensionAmount>');
      expect(xml).toContain('<cbc:TaxAmount currencyID="SAR">12.00</cbc:TaxAmount>');
      expect(xml).toContain('<cbc:TaxInclusiveAmount currencyID="SAR">92.00</cbc:TaxInclusiveAmount>');

      const parsed = parseZatcaUblXml(xml);
      expect(parsed.invoiceTypeCode).toBe("383");
      expect(parsed.invoiceSubtype).toBe("0200000");
    });
  });

  describe("5. Multi-item calculation, 15% VAT, Halalas rounding consistency & SAR currency", () => {
    it("handles multiple items, fractional quantities, line discounts, and mixed tax categories with deterministic halala rounding", () => {
      const input: GenerateZatcaUblInput = {
        invoiceNumber: "INV-MULTI-001",
        invoiceType: "standard",
        icv: 10,
        supplier: sampleSupplier,
        buyer: sampleBuyer,
        lines: [
          // Line 1: Standard 15% (3 items @ 10.33 SAR = 30.99 SAR net, 15% VAT = 4.6485 -> 4.65 SAR VAT, total 35.64 SAR)
          {
            id: 1,
            name: "Veterinary Syringes Pack",
            quantity: 3,
            unitPrice: 10.33,
            taxCategory: "standard_15",
          },
          // Line 2: Fractional quantity (2.500 units @ 100.00 SAR = 250.00 SAR gross, 25.00 SAR discount = 225.00 SAR net, 15% VAT = 33.75 SAR, total 258.75 SAR)
          {
            id: 2,
            name: "Veterinary Anesthesia Liquid",
            quantity: 2.5,
            unitPrice: 100.0,
            discount: 25.0,
            taxCategory: "standard_15",
          },
          // Line 3: Zero-rated 0% (Qualifying veterinary medicine, VATEX-SA-34-1)
          {
            id: 3,
            name: "Essential Livestock Antibiotics",
            quantity: 5,
            unitPrice: 40.0,
            taxCategory: "zero_rated",
            exemptionReasonCode: "VATEX-SA-34-1",
            exemptionReasonText: "Qualifying veterinary medicines and medical supplies",
          },
          // Line 4: Exempt 0%
          {
            id: 4,
            name: "Veterinary Insurance Admin Fee",
            quantity: 1,
            unitPrice: 50.0,
            taxCategory: "exempt",
            exemptionReasonCode: "VATEX-SA-24-1",
            exemptionReasonText: "Qualifying financial services",
          },
        ],
      };

      const xml = generateZatcaUblXml(input);

      // Verify line 1
      expect(xml).toContain('<cbc:InvoicedQuantity unitCode="PCE">3.000</cbc:InvoicedQuantity>');
      expect(xml).toContain('<cbc:LineExtensionAmount currencyID="SAR">30.99</cbc:LineExtensionAmount>');

      // Verify line 2 with fractional quantity and discount
      expect(xml).toContain('<cbc:InvoicedQuantity unitCode="PCE">2.500</cbc:InvoicedQuantity>');
      expect(xml).toContain('<cbc:LineExtensionAmount currencyID="SAR">225.00</cbc:LineExtensionAmount>');
      expect(xml).toContain("<cac:AllowanceCharge>");
      expect(xml).toContain('<cbc:Amount currencyID="SAR">25.00</cbc:Amount>');

      // Verify line 3 zero-rated with exemption code
      expect(xml).toContain('<cbc:LineExtensionAmount currencyID="SAR">200.00</cbc:LineExtensionAmount>');
      expect(xml).toContain("<cbc:ID>Z</cbc:ID>");
      expect(xml).toContain("<cbc:TaxExemptionReasonCode>VATEX-SA-34-1</cbc:TaxExemptionReasonCode>");

      // Verify line 4 exempt with exemption code
      expect(xml).toContain('<cbc:LineExtensionAmount currencyID="SAR">50.00</cbc:LineExtensionAmount>');
      expect(xml).toContain("<cbc:ID>E</cbc:ID>");
      expect(xml).toContain("<cbc:TaxExemptionReasonCode>VATEX-SA-24-1</cbc:TaxExemptionReasonCode>");

      // Totals calculation:
      // Line 1: Net = 30.99, Tax = 4.65
      // Line 2: Net = 225.00, Tax = 33.75
      // Standard Category Total: Taxable = 255.99, Tax = 38.40
      // Zero-rated Category: Taxable = 200.00, Tax = 0.00
      // Exempt Category: Taxable = 50.00, Tax = 0.00
      // Total Line Extension = 30.99 + 225.00 + 200.00 + 50.00 = 505.99 SAR
      // Total Tax = 38.40 SAR
      // Total Tax Inclusive = 505.99 + 38.40 = 544.39 SAR
      // Total Allowance = 25.00 SAR
      expect(xml).toContain('<cbc:LineExtensionAmount currencyID="SAR">505.99</cbc:LineExtensionAmount>');
      expect(xml).toContain('<cbc:TaxExclusiveAmount currencyID="SAR">505.99</cbc:TaxExclusiveAmount>');
      expect(xml).toContain('<cbc:TaxAmount currencyID="SAR">38.40</cbc:TaxAmount>');
      expect(xml).toContain('<cbc:TaxInclusiveAmount currencyID="SAR">544.39</cbc:TaxInclusiveAmount>');
      expect(xml).toContain('<cbc:AllowanceTotalAmount currencyID="SAR">25.00</cbc:AllowanceTotalAmount>');
      expect(xml).toContain('<cbc:PayableAmount currencyID="SAR">544.39</cbc:PayableAmount>');

      // Verify round-trip parsing
      const parsed = parseZatcaUblXml(xml);
      expect(parsed.legalMonetaryTotal.lineExtensionAmount).toBe("505.99");
      expect(parsed.legalMonetaryTotal.taxInclusiveAmount).toBe("544.39");
      expect(parsed.taxTotal.totalTaxAmount).toBe("38.40");
      expect(parsed.lines).toHaveLength(4);
    });
  });

  describe("6. Proper error handling for missing 15-digit VAT or invalid inputs", () => {
    it("throws error when supplier VAT number is missing or invalid", () => {
      // Missing VAT
      expect(() =>
        generateZatcaUblXml({
          invoiceNumber: "INV-ERR-01",
          icv: 1,
          supplier: { ...sampleSupplier, vatNumber: "" },
          lines: [{ name: "Item", quantity: 1, unitPrice: 10 }],
        })
      ).toThrow(ZatcaUblValidationError);

      // Invalid VAT (14 digits)
      expect(() =>
        generateZatcaUblXml({
          invoiceNumber: "INV-ERR-02",
          icv: 1,
          supplier: { ...sampleSupplier, vatNumber: "31012345670000" },
          lines: [{ name: "Item", quantity: 1, unitPrice: 10 }],
        })
      ).toThrow(/Must be exactly 15 digits starting and ending with 3/i);

      // Invalid VAT (does not start with 3)
      expect(() =>
        generateZatcaUblXml({
          invoiceNumber: "INV-ERR-03",
          icv: 1,
          supplier: { ...sampleSupplier, vatNumber: "110123456700003" },
          lines: [{ name: "Item", quantity: 1, unitPrice: 10 }],
        })
      ).toThrow(/Must be exactly 15 digits starting and ending with 3/i);

      // Invalid VAT (does not end with 3)
      expect(() =>
        generateZatcaUblXml({
          invoiceNumber: "INV-ERR-04",
          icv: 1,
          supplier: { ...sampleSupplier, vatNumber: "310123456700004" },
          lines: [{ name: "Item", quantity: 1, unitPrice: 10 }],
        })
      ).toThrow(/Must be exactly 15 digits starting and ending with 3/i);
    });

    it("throws error when Standard (B2B) invoice is missing buyer or buyer 15-digit VAT", () => {
      // Missing buyer completely
      expect(() =>
        generateZatcaUblXml({
          invoiceNumber: "INV-ERR-B2B-1",
          invoiceType: "standard",
          icv: 1,
          supplier: sampleSupplier,
          lines: [{ name: "Item", quantity: 1, unitPrice: 10 }],
        })
      ).toThrow(/Standard Tax Invoice \(B2B\) requires AccountingCustomerParty/i);

      // Missing buyer VAT
      expect(() =>
        generateZatcaUblXml({
          invoiceNumber: "INV-ERR-B2B-2",
          invoiceType: "standard",
          icv: 1,
          supplier: sampleSupplier,
          buyer: { ...sampleBuyer, vatNumber: "" },
          lines: [{ name: "Item", quantity: 1, unitPrice: 10 }],
        })
      ).toThrow(/requires buyer 15-digit VAT/i);

      // Invalid buyer VAT
      expect(() =>
        generateZatcaUblXml({
          invoiceNumber: "INV-ERR-B2B-3",
          invoiceType: "standard",
          icv: 1,
          supplier: sampleSupplier,
          buyer: { ...sampleBuyer, vatNumber: "223456789012345" },
          lines: [{ name: "Item", quantity: 1, unitPrice: 10 }],
        })
      ).toThrow(/Invalid buyer VAT registration number/i);
    });

    it("throws error for non-SAR currencies", () => {
      expect(() =>
        generateZatcaUblXml({
          invoiceNumber: "INV-ERR-CURR",
          icv: 1,
          documentCurrencyCode: "USD",
          supplier: sampleSupplier,
          lines: [{ name: "Item", quantity: 1, unitPrice: 10 }],
        })
      ).toThrow(/DocumentCurrencyCode must be "SAR"/i);

      expect(() =>
        generateZatcaUblXml({
          invoiceNumber: "INV-ERR-CURR2",
          icv: 1,
          taxCurrencyCode: "EUR",
          supplier: sampleSupplier,
          lines: [{ name: "Item", quantity: 1, unitPrice: 10 }],
        })
      ).toThrow(/TaxCurrencyCode must be "SAR"/i);
    });

    it("throws error for invalid ICV value (0 or negative)", () => {
      expect(() =>
        generateZatcaUblXml({
          invoiceNumber: "INV-ERR-ICV",
          icv: 0,
          supplier: sampleSupplier,
          lines: [{ name: "Item", quantity: 1, unitPrice: 10 }],
        })
      ).toThrow(/Invoice Counter Value \(ICV\) must be a positive integer >= 1/i);

      expect(() =>
        generateZatcaUblXml({
          invoiceNumber: "INV-ERR-ICV2",
          icv: -5,
          supplier: sampleSupplier,
          lines: [{ name: "Item", quantity: 1, unitPrice: 10 }],
        })
      ).toThrow(/Invoice Counter Value \(ICV\) must be a positive integer >= 1/i);
    });

    it("throws error for invalid UUID format", () => {
      expect(() =>
        generateZatcaUblXml({
          invoiceNumber: "INV-ERR-UUID",
          uuid: "not-a-valid-uuid",
          icv: 1,
          supplier: sampleSupplier,
          lines: [{ name: "Item", quantity: 1, unitPrice: 10 }],
        })
      ).toThrow(/Must be an RFC 4122 v4 compliant UUID/i);
    });

    it("throws error for empty line items", () => {
      expect(() =>
        generateZatcaUblXml({
          invoiceNumber: "INV-ERR-LINES",
          icv: 1,
          supplier: sampleSupplier,
          lines: [],
        })
      ).toThrow(/Invoice must contain at least one invoice line item/i);
    });
  });

  describe("7. Snapshot Adapter & Edge Cases", () => {
    it("converts a SaudiInvoiceSnapshot to a compliant UBL XML document", () => {
      const mockSnapshot = createSaudiInvoiceSnapshot({
        snapshotId: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
        documentType: "tax_invoice",
        invoiceNumber: "INV-SNAP-001",
        issuedAt: "2026-11-21T09:15:00Z",
        seller: {
          nameEn: "Saudi Equine Hospital",
          vatNumber: "310123456700003",
          crNumber: "1010123456",
          taxRegistrationStatus: "registered",
          eInvoicePhase: "phase_2",
          address: {
            streetName: "Al Khaleej Road",
            buildingNumber: "9988",
            district: "Al Rawdah",
            city: "Riyadh",
            postalCode: "13211",
            countryCode: "SA",
          },
        },
        buyer: {
          name: "Arabian Stud Farms",
          vatNumber: "310987654300003",
          buyerType: "business",
          address: {
            streetName: "Janadriyah Highway",
            buildingNumber: "1122",
            city: "Riyadh",
            postalCode: "13421",
            countryCode: "SA",
          },
        },
        lines: [
          {
            id: "line-1",
            description: "Equine Dental Surgery",
            quantity: 1,
            unitPriceHalalas: 150000,
            taxCategory: "standard_15",
          },
        ],
      });

      const xml = generateZatcaUblFromSnapshot(mockSnapshot, { icv: 5 });

      expect(xml).toContain("<cbc:ID>INV-SNAP-001</cbc:ID>");
      expect(xml).toContain("<cbc:UUID>a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d</cbc:UUID>");
      expect(xml).toContain("<cbc:RegistrationName>Saudi Equine Hospital</cbc:RegistrationName>");
      expect(xml).toContain("<cbc:RegistrationName>Arabian Stud Farms</cbc:RegistrationName>");
      expect(xml).toContain('<cbc:LineExtensionAmount currencyID="SAR">1500.00</cbc:LineExtensionAmount>');
      expect(xml).toContain('<cbc:TaxAmount currencyID="SAR">225.00</cbc:TaxAmount>');
      expect(xml).toContain('<cbc:TaxInclusiveAmount currencyID="SAR">1725.00</cbc:TaxInclusiveAmount>');
      expect(xml).toContain("<cbc:UUID>5</cbc:UUID>");
    });

    it("correctly escapes XML characters in names, notes, and addresses", () => {
      const escaped = escapeXml('Special & "Quotes" <Tags> & \'Apos\'');
      expect(escaped).toBe("Special &amp; &quot;Quotes&quot; &lt;Tags&gt; &amp; &apos;Apos&apos;");

      const input: GenerateZatcaUblInput = {
        invoiceNumber: "INV-ESC-&1",
        icv: 1,
        supplier: {
          ...sampleSupplier,
          name: "Clinic & Grooming <Center> \"Riyadh\"",
        },
        buyer: {
          ...sampleBuyer,
          name: "Buyer & Partner 'Farm'",
        },
        note: "Note with <XML> & symbols",
        lines: [
          {
            name: "Product <X> & 'Y' \"Z\"",
            quantity: 1,
            unitPrice: 100.0,
          },
        ],
      };

      const xml = generateZatcaUblXml(input);
      expect(xml).toContain("Clinic &amp; Grooming &lt;Center&gt; &quot;Riyadh&quot;");
      expect(xml).toContain("Buyer &amp; Partner &apos;Farm&apos;");
      expect(xml).toContain("Note with &lt;XML&gt; &amp; symbols");
      expect(xml).toContain("Product &lt;X&gt; &amp; &apos;Y&apos; &quot;Z&quot;");
    });

    it("formats Riyadh date & time from UTC timestamps properly", () => {
      // 2026-11-20T21:30:00Z is 2026-11-21 00:30:00 in Asia/Riyadh (UTC+3)
      const res = formatRiyadhDateTime("2026-11-20T21:30:00Z");
      expect(res.issueDate).toBe("2026-11-21");
      expect(res.issueTime).toBe("00:30:00");
    });
  });
});
