import { ProductionService } from './production.service';

describe('ProductionService - Accessories Costing', () => {
  const makeService = () => {
    const prismaMock: any = {};
    const stockLedgerMock: any = {};
    const purchaseInvoiceMock: any = {};
    return new ProductionService(
      prismaMock,
      stockLedgerMock,
      purchaseInvoiceMock,
    );
  };

  it('adds consumed accessories cost per piece to product costing without changing CMT vendor bill', () => {
    const service = makeService();

    const result = service.calculateCosting({
      qtyFabricUsed: 100,
      fabricRate: 500, // Fabric total = 50,000 => 500/pc
      items: [
        {
          articleItemId: 'art-1',
          sizeName: 'M',
          qtyTotalReceived: 60,
          qtyBGrade: 10,
          cmtRate: 200,
        },
        {
          articleItemId: 'art-2',
          sizeName: 'L',
          qtyTotalReceived: 40,
          qtyBGrade: 0,
          cmtRate: 200,
        },
      ],
      accessories: [
        {
          itemId: 'acc-box',
          qtyUsed: 100,
          unitRate: 30, // 3,000
        },
        {
          itemId: 'acc-sticker',
          qtyUsed: 100,
          unitRate: 10, // 1,000
        },
      ],
      deductBGradeCmt: false,
    });

    // Total accessories = 4,000 across 100 pcs => 40/pc
    expect(result.totalAccessoriesCost).toBe(4000);
    expect(result.accessoriesCostPerPc).toBe(40);
    // Fabric/pc = 500, Accessories/pc = 40, CMT/pc = 200 => Initial Net = 740
    expect(result.initialNetCost).toBe(740);
    // Total batch bill = 740 * 100 = 74,000
    expect(result.totalBill).toBe(74000);
    // Vendor CMT bill stays CMT-only: 100 * 200 = 20,000
    expect(result.vendorCmtBillAmount).toBe(20000);
    // Line 1 (60 pcs, 10 B-grade @ 50% = 370 * 10 = 3,700): A total = 44,400 - 3,700 = 40,700 / 50 = 814
    expect(result.items[0].aFinalUnitCost).toBe(814);
    expect(result.items[1].aFinalUnitCost).toBe(740);
  });

  it('keeps existing costing identical when no accessories are provided', () => {
    const service = makeService();

    const result = service.calculateCosting({
      qtyFabricUsed: 100,
      fabricRate: 500,
      qtyTotalReceived: 100,
      qtyBGrade: 0,
      cmtRate: 200,
    });

    expect(result.totalAccessoriesCost).toBe(0);
    expect(result.accessoriesCostPerPc).toBe(0);
    expect(result.initialNetCost).toBe(700);
    expect(result.vendorCmtBillAmount).toBe(20000);
  });
});
