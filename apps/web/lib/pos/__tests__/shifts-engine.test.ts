import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  invoices,
  invoiceItems,
  saudiPaymentLedger,
  posShifts,
  posShiftSummaries,
  posCashDrawerLogs,
  inventoryBatches,
  saudiCreditNotes,
  saudiCreditNoteLines,
} from "@openpims/db";
import {
  buildPosReceiptData,
  render80mmThermalReceiptHtml,
  renderA4InvoiceHtml,
  renderPos80mmReceiptText,
  generatePosZatcaQr,
} from "../receipt-templates";
import {
  openShift,
  closeShift,
  recordCashMovement,
  ShiftOperationError,
} from "../shift-engine";
import {
  processRefund,
  RefundOperationError,
} from "../refund-engine";

describe("POS Receipt Templates Engine", () => {
  const sampleSeller = {
    nameEn: "Riyadh Veterinary Medical Complex",
    nameAr: "مجمع الرياض البيطري الطبي",
    vatNumber: "310123456700003",
    crNumber: "1010998877",
    branchNameAr: "فرع النرجس",
    branchNameEn: "Al Narjis Branch",
    addressAr: "طريق عثمان بن عفان، الرياض",
    phone: "+966 11 456 7890",
  };

  const sampleBuyer = {
    name: "خالد التميمي / Khalid Al-Tamimi",
    phone: "+966 50 123 4567",
    vatNumber: "310998877600003",
  };

  it("builds PosReceiptData and computes exact halalas and 15% VAT", async () => {
    const data = await buildPosReceiptData({
      invoiceNumber: "INV-2026-0001",
      seller: sampleSeller,
      buyer: sampleBuyer,
      items: [
        {
          description: "Antibiotic Ampicillin 500mg",
          arabicDescription: "مضاد حيوي أمبيسيلين 500 ملغ",
          quantity: 2,
          unitPriceHalalas: 5000, // 50.00 SAR
          discountHalalas: 1000, // 10.00 SAR discount
          taxCategory: "standard_15",
          batchNumber: "LOT-99201",
        },
      ],
      payments: [
        {
          method: "cash",
          amountHalalas: 10350, // 103.50 SAR
          tenderedHalalas: 15000, // 150.00 SAR cash given
          changeHalalas: 4650, // 46.50 SAR change
        },
      ],
    });

    // 2 * 50.00 = 100.00, discount 10.00 = 90.00 subtotal (9000 halalas)
    expect(data.summary.taxableSubtotalHalalas).toBe(9000);
    expect(data.summary.taxableSubtotalSar).toBe("90.00");
    // 15% VAT on 90.00 = 13.50 SAR (1350 halalas)
    expect(data.summary.vat15Halalas).toBe(1350);
    expect(data.summary.vat15Sar).toBe("13.50");
    // Grand total = 103.50 SAR (10350 halalas)
    expect(data.summary.grandTotalHalalas).toBe(10350);
    expect(data.summary.grandTotalSar).toBe("103.50");
    expect(data.summary.changeDueHalalas).toBe(4650);
    expect(data.summary.changeDueSar).toBe("46.50");

    // ZATCA QR generated
    expect(data.zatcaQrBase64).toBeTruthy();
    expect(data.zatcaQrSvg).toContain("<svg");
  });

  it("renders 80mm thermal receipt HTML with bilingual labels and ZATCA QR", async () => {
    const data = await buildPosReceiptData({
      invoiceNumber: "INV-2026-0002",
      seller: sampleSeller,
      items: [
        {
          description: "Routine Vaccine Shot",
          arabicDescription: "تطعيم وقائي روتيني",
          quantity: 1,
          unitPriceHalalas: 10000, // 100.00 SAR
        },
      ],
      payments: [
        {
          method: "mada",
          amountHalalas: 11500, // 115.00 SAR
          transactionRef: "MADA-AUTH-789123",
          authCode: "654321",
        },
      ],
    });

    const html = await render80mmThermalReceiptHtml(data);
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("فاتورة ضريبية مبسطة");
    expect(html).toContain("SIMPLIFIED TAX INVOICE");
    expect(html).toContain("310123456700003");
    expect(html).toContain("تطعيم وقائي روتيني");
    expect(html).toContain("115.00 SAR");
    expect(html).toContain("MADA-AUTH-789123");
    expect(html).toContain("<svg");
    // Should NOT have reprint banner
    expect(html).not.toContain("نسخة معاد طباعتها");
  });

  it("renders prominent reprint banner when isReprint is true", async () => {
    const data = await buildPosReceiptData({
      invoiceNumber: "INV-2026-0003",
      seller: sampleSeller,
      isReprint: true,
      reprintCount: 2,
      reprintReason: "Customer requested duplicate receipt for insurance",
      items: [
        {
          description: "Veterinary Consultation",
          arabicDescription: "كشف واستشارة بيطرية",
          quantity: 1,
          unitPriceHalalas: 10000,
        },
      ],
    });

    const html = await render80mmThermalReceiptHtml(data);
    expect(html).toContain("نسخة معاد طباعتها / REPRINT COPY");
    expect(html).toContain("#2");
    expect(html).toContain("Customer requested duplicate receipt for insurance");

    const a4Html = await renderA4InvoiceHtml(data);
    expect(a4Html).toContain("نسخة معاد طباعتها - REPRINT COPY");
    expect(a4Html).toContain("طبعة #2");

    const textReceipt = renderPos80mmReceiptText(data);
    expect(textReceipt).toContain("*** REPRINT COPY / نسخة معاد طباعتها ***");
    expect(textReceipt).toContain("Reprint #2");
  });

  it("renders A4 standard invoice format with credit note details", async () => {
    const data = await buildPosReceiptData({
      documentType: "credit_note",
      invoiceNumber: "CN-INV-2026-0001-01",
      seller: sampleSeller,
      buyer: sampleBuyer,
      originalInvoiceNumber: "INV-2026-0001",
      originalInvoiceDate: new Date("2026-11-20"),
      refundReasonText: "Client returned unopened medication package",
      items: [
        {
          description: "Antibiotic Ampicillin 500mg",
          arabicDescription: "مضاد حيوي أمبيسيلين 500 ملغ",
          quantity: 1,
          unitPriceHalalas: 5000,
        },
      ],
      payments: [
        {
          method: "cash",
          amountHalalas: 5750,
        },
      ],
    });

    const a4Html = await renderA4InvoiceHtml(data);
    expect(a4Html).toContain("إشعار دائن");
    expect(a4Html).toContain("INV-2026-0001");
    expect(a4Html).toContain("Client returned unopened medication package");
    expect(a4Html).toContain("مضاد حيوي أمبيسيلين 500 ملغ");
    expect(a4Html).toContain("57.50 SAR");
  });
});

describe("POS Shift Lifecycle Engine", () => {
  it("rejects opening shift with negative opening float", async () => {
    await expect(
      openShift({
        practiceId: "00000000-0000-0000-0000-000000000001",
        registerId: "00000000-0000-0000-0000-000000000002",
        cashierId: "00000000-0000-0000-0000-000000000003",
        openingFloatHalalas: -500,
      })
    ).rejects.toThrow(ShiftOperationError);
  });

  it("rejects closing shift when variance != 0 and differenceReason is omitted", async () => {
    // Mock db client to return an active shift
    const mockShift = {
      id: "shift-1",
      practiceId: "prac-1",
      registerId: "reg-1",
      cashierId: "cashier-1",
      status: "open",
      openingFloatHalalas: 10000, // 100.00 SAR
      expectedCashHalalas: 10000,
      openedAt: new Date(),
    };

    const mockDb: any = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => [mockShift],
            orderBy: () => [],
          }),
        }),
      }),
    };

    // Expected cash is 10000 halalas, but actual is 9000 halalas (shortage of 1000 halalas)
    // Closing without reason should throw REASON_REQUIRED_FOR_VARIANCE
    await expect(
      closeShift(
        {
          shiftId: "shift-1",
          practiceId: "prac-1",
          cashierId: "cashier-1",
          actualCashHalalas: 9000, // Shortage of 10 SAR
          differenceReason: "", // Empty reason!
        },
        mockDb
      )
    ).rejects.toThrow(
      "Explanation reason is mandatory when cash variance is detected"
    );

    // Another cashier cannot close (and sign off) this drawer.
    await expect(
      closeShift(
        {
          shiftId: "shift-1",
          practiceId: "prac-1",
          cashierId: "cashier-2",
          actualCashHalalas: 10000,
        },
        mockDb
      )
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 403 });
  });

  it("flags shift for supervisor review when variance != 0 with reason provided", async () => {
    const mockShift = {
      id: "shift-2",
      practiceId: "prac-1",
      registerId: "reg-1",
      cashierId: "cashier-1",
      supervisorId: "sup-1",
      status: "open",
      openingFloatHalalas: 10000, // 100.00 SAR
      expectedCashHalalas: 10000,
      openedAt: new Date(Date.now() - 3600000), // 1 hour ago
      totalSalesHalalas: 0,
      totalReturnsHalalas: 0,
      totalNetHalalas: 0,
    };

    let updatedShiftPayload: any = null;

    const mockDb: any = {
      select: () => ({
        from: () => {
          const res: any = [mockShift];
          res.where = () => {
            const sub: any = [mockShift];
            sub.limit = () => [mockShift];
            sub.orderBy = () => [];
            return sub;
          };
          return res;
        },
      }),
      insert: () => ({
        values: () => ({
          returning: () => [{ id: "log-1" }],
        }),
      }),
      update: () => ({
        set: (payload: any) => {
          updatedShiftPayload = payload;
          return {
            where: () => ({
              returning: () => [{ ...mockShift, ...payload }],
            }),
          };
        },
      }),
    };

    const result = await closeShift(
      {
        shiftId: "shift-2",
        practiceId: "prac-1",
        cashierId: "cashier-1",
        actualCashHalalas: 9500, // 500 halalas shortage (5.00 SAR)
        differenceReason: "Cash drawer missing 5 SAR coin discrepancy",
      },
      mockDb
    );

    expect(updatedShiftPayload).toBeDefined();
    expect(updatedShiftPayload.cashDifferenceHalalas).toBe(-500);
    expect(updatedShiftPayload.reviewStatus).toBe("flagged");
    expect(updatedShiftPayload.differenceReason).toBe(
      "Cash drawer missing 5 SAR coin discrepancy"
    );
    expect(result.reconciliation.varianceStatus).toBe("shortage");
    expect(result.reconciliation.reviewStatus).toBe("flagged");
  });

  it("approves shift when variance == 0", async () => {
    const mockShift = {
      id: "shift-3",
      practiceId: "prac-1",
      registerId: "reg-1",
      cashierId: "cashier-1",
      status: "open",
      openingFloatHalalas: 20000, // 200.00 SAR
      expectedCashHalalas: 20000,
      openedAt: new Date(),
      totalSalesHalalas: 0,
      totalReturnsHalalas: 0,
      totalNetHalalas: 0,
    };

    let updatedShiftPayload: any = null;

    const mockDb: any = {
      select: () => ({
        from: () => {
          const res: any = [mockShift];
          res.where = () => {
            const sub: any = [mockShift];
            sub.limit = () => [mockShift];
            sub.orderBy = () => [];
            return sub;
          };
          return res;
        },
      }),
      update: () => ({
        set: (payload: any) => {
          updatedShiftPayload = payload;
          return {
            where: () => ({
              returning: () => [{ ...mockShift, ...payload }],
            }),
          };
        },
      }),
    };

    const result = await closeShift(
      {
        shiftId: "shift-3",
        practiceId: "prac-1",
        cashierId: "cashier-1",
        actualCashHalalas: 20000, // Exactly matched!
      },
      mockDb
    );

    expect(updatedShiftPayload.cashDifferenceHalalas).toBe(0);
    expect(updatedShiftPayload.reviewStatus).toBe("approved");
    expect(result.reconciliation.varianceStatus).toBe("balanced");
  });
});

describe("POS Refund & Credit Note Engine", () => {
  it("strictly enforces mandatory references to original invoice and payment ID", async () => {
    await expect(
      processRefund({
        practiceId: "prac-1",
        originalInvoiceId: "", // Missing!
        originalPaymentId: "pay-1",
        performedBy: "user-1",
        reasonCode: "return",
        lines: [{ originalInvoiceItemId: "item-1", quantityCredited: 1 }],
      })
    ).rejects.toThrow("originalInvoiceId is required");

    await expect(
      processRefund({
        practiceId: "prac-1",
        originalInvoiceId: "inv-1",
        originalPaymentId: "", // Missing!
        performedBy: "user-1",
        reasonCode: "return",
        lines: [{ originalInvoiceItemId: "item-1", quantityCredited: 1 }],
      })
    ).rejects.toThrow("originalPaymentId is required");
  });

  it("rejects refund when lines are empty", async () => {
    await expect(
      processRefund({
        practiceId: "prac-1",
        originalInvoiceId: "inv-1",
        originalPaymentId: "pay-1",
        performedBy: "user-1",
        reasonCode: "return",
        lines: [],
      })
    ).rejects.toThrow("At least one line item is required");
  });

  it("processes a partial refund with credit note creation, payment ledger entry, and batch restock", async () => {
    const mockInvoice = {
      id: "inv-100",
      practiceId: "prac-1",
      clientId: "client-1",
      invoiceNumber: "INV-100",
      isTaxInclusive: false,
      status: "paid",
    };

    const mockPayment = {
      id: "pay-100",
      practiceId: "prac-1",
      invoiceId: "inv-100",
      amountHalalas: 11500, // 115.00 SAR (100 base + 15 VAT)
      method: "cash",
      status: "succeeded",
      isRefund: false,
    };

    const mockInvoiceItem = {
      id: "line-1",
      invoiceId: "inv-100",
      description: "Antibiotic Ampicillin",
      quantity: 2,
      unitPrice: "50.00",
      taxRate: "0.1500",
      itemId: "product-1",
    };

    const mockBatch = {
      id: "batch-1",
      practiceId: "prac-1",
      productId: "product-1",
      batchNumber: "LOT-001",
      stockQuantity: 10,
      costPrice: "30.00",
      status: "active",
      locationId: "loc-1",
    };

    const mockShift = {
      id: "shift-100",
      practiceId: "prac-1",
      registerId: "reg-1",
      cashierId: "cashier-1",
      status: "open",
      expectedCashHalalas: 50000,
      totalSalesHalalas: 50000,
      totalReturnsHalalas: 0,
      totalNetHalalas: 50000,
    };

    const makeChainableArray = (items: any[]) => {
      const arr: any = [...items];
      arr.limit = (n: number) => makeChainableArray(items.slice(0, n));
      arr.orderBy = () => makeChainableArray(items);
      return arr;
    };

    let paymentSelectCount = 0;

    const mockDb: any = {
      select: () => ({
        from: (table: any) => {
          const res: any = [];
          res.where = () => {
            if (table === invoices) return makeChainableArray([mockInvoice]);
            if (table === saudiPaymentLedger) {
              paymentSelectCount++;
              // First query is for original payment, second query is for previous refunds
              if (paymentSelectCount === 1) return makeChainableArray([mockPayment]);
              return makeChainableArray([]);
            }
            if (table === posShifts) return makeChainableArray([mockShift]);
            if (table === inventoryBatches) return makeChainableArray([mockBatch]);
            if (table === invoiceItems) return makeChainableArray([mockInvoiceItem]);
            if (table === saudiCreditNotes) return makeChainableArray([]);
            if (table === saudiCreditNoteLines) return makeChainableArray([]);
            if (table === posCashDrawerLogs) return makeChainableArray([]);
            if (table === posShiftSummaries) return makeChainableArray([{
              id: "sum-1",
              shiftId: "shift-100",
              paymentMethod: "cash",
              grossSalesHalalas: 50000,
              returnsHalalas: 0,
              netTotalsHalalas: 50000,
              transactionCount: 1,
              returnCount: 0,
            }]);
            return makeChainableArray([]);
          };
          return res;
        },
      }),
      insert: () => ({
        values: (payload: any) => ({
          returning: () => [{ id: "mock-id", ...payload }],
        }),
      }),
      update: () => ({
        set: (payload: any) => ({
          where: () => [{ id: "mock-id", ...payload }],
        }),
      }),
    };

    const result = await processRefund(
      {
        practiceId: "prac-1",
        originalInvoiceId: "inv-100",
        originalPaymentId: "pay-100",
        shiftId: "shift-100",
        performedBy: "cashier-1",
        reasonCode: "return",
        reasonText: "Returned 1 box of antibiotics",
        lines: [
          {
            originalInvoiceItemId: "line-1",
            quantityCredited: 1,
            restock: true,
            batchId: "batch-1",
          },
        ],
      },
      mockDb
    );

    expect(result.creditNote).toBeDefined();
    expect(result.totals.subtotalHalalas).toBe(5000); // 50.00 SAR
    expect(result.totals.taxHalalas).toBe(750); // 15% VAT on 50 = 7.50 SAR (750 halalas)
    expect(result.totals.totalHalalas).toBe(5750); // 57.50 SAR
    expect(result.paymentLedgerEntry.isRefund).toBe(true);
    expect(result.paymentLedgerEntry.amountHalalas).toBe(5750);
  });
});

describe("POS Cash Drawer Movements", () => {
  it("rejects payout exceeding drawer balance", async () => {
    const mockShift = {
      id: "shift-drawer",
      practiceId: "prac-1",
      registerId: "reg-1",
      status: "open",
      expectedCashHalalas: 5000, // 50.00 SAR in drawer
    };

    const mockDb: any = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => [mockShift],
            orderBy: () => [{ balanceAfterHalalas: 5000 }],
          }),
        }),
      }),
    };

    // Attempting to payout 100.00 SAR (10000 halalas) with only 50.00 SAR (5000 halalas)
    await expect(
      recordCashMovement(
        {
          shiftId: "shift-drawer",
          practiceId: "prac-1",
          performedBy: "user-1",
          entryType: "payout",
          amountHalalas: 10000,
        },
        mockDb
      )
    ).rejects.toThrow("Insufficient funds in cash drawer");
  });
});
