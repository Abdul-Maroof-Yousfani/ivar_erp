import { ProductionService } from './production.service';
import { FabricVendorTrackerService } from '../fabric-vendor-tracker/fabric-vendor-tracker.service';
import { AccountRoleKey } from '../finance/finance-account-config/dto/finance-account-config.dto';

const makeAccountMap = () => ({
  [AccountRoleKey.FABRIC_ASSET]: 'acc-fabric',
  [AccountRoleKey.ACCESSORIES_ASSET]: 'acc-accessories',
  [AccountRoleKey.WIP_VENDOR_STOCK]: 'acc-wip',
  [AccountRoleKey.FINISHED_GOODS_ASSET]: 'acc-fg',
  [AccountRoleKey.B_GRADE_STOCK_ASSET]: 'acc-bstock',
  [AccountRoleKey.INVENTORY_SHORTAGE]: 'acc-shortage',
});

const makeTxMocks = () => {
  const accountMap = makeAccountMap();
  const stockEntries: any[] = [];
  const createdJvs: any[] = [];
  const postedGlCalls: Array<{ lines: any[]; options: any }> = [];

  const tx: any = {
    item: {
      findUnique: jest.fn(async ({ where }: any) => ({
        id: where.id,
        sku: `SKU-${where.id}`,
        description: `Item ${where.id}`,
        uom: 'Yard',
        unitCost: 100,
        unitPrice: 100,
      })),
    },
    supplier: {
      findUnique: jest.fn(async ({ where }: any) => ({
        id: where.id,
        name: 'HAFIZ PRINTERS',
        code: '20010002',
      })),
    },
    warehouse: {
      findUnique: jest.fn(async ({ where }: any) => ({
        id: where.id,
        code: 'WH',
        name: 'WAREHOUSE-IV',
      })),
    },
    fabricVendorTracker: {
      count: jest.fn(async () => 0),
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.trackerNumber) return null;
        return {
          id: where.id,
          trackerNumber: 'FT-2027-0025',
          supplierId: 'sup-1',
          itemId: 'fab-1',
          warehouseId: 'wh-1',
          qtyIssued: 60,
          qtyUsed: 0,
          qtyReturned: 0,
          qtyShortage: 0,
          unitCost: 100,
          accessories: [],
        };
      }),
      create: jest.fn(async ({ data }: any) => ({ id: 'tr-1', ...data })),
      update: jest.fn(async ({ data }: any) => data),
    },
    fabricVendorConsumptionLog: {
      create: jest.fn(async ({ data }: any) => data),
    },
    productionBatch: {
      count: jest.fn(async () => 0),
      findUnique: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => ({ id: 'pb-1', ...data })),
      update: jest.fn(async ({ data }: any) => ({ id: 'pb-1', ...data })),
    },
    purchaseInvoice: {
      count: jest.fn(async () => 0),
      create: jest.fn(async ({ data }: any) => ({ id: 'pi-1', ...data })),
    },
    inventoryItem: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => data),
      update: jest.fn(async ({ data }: any) => data),
    },
    journalVoucher: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => {
        const jv = { id: `jv-${createdJvs.length + 1}`, ...data };
        createdJvs.push(jv);
        return jv;
      }),
    },
    paymentVoucher: { findFirst: jest.fn(async () => null) },
    receiptVoucher: { findFirst: jest.fn(async () => null) },
    chartOfAccount: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => ({ id: 'acc-wip-created', ...data })),
    },
  };

  const prismaMock: any = {
    $transaction: jest.fn(async (cb: any) => cb(tx)),
  };

  const stockLedgerMock: any = {
    createEntry: jest.fn(async (entry: any) => {
      stockEntries.push(entry);
      return entry;
    }),
  };

  const accountingMock: any = {
    postLines: jest.fn(async (lines: any[], options: any) => {
      postedGlCalls.push({ lines, options });
    }),
  };

  const financeConfigMock: any = {
    resolveAccountOptional: jest.fn(
      async (key: AccountRoleKey) => (accountMap as any)[key] ?? null,
    ),
  };

  return {
    tx,
    prismaMock,
    stockLedgerMock,
    accountingMock,
    financeConfigMock,
    stockEntries,
    createdJvs,
    postedGlCalls,
  };
};

describe('ProductionService - Accessories Costing', () => {
  const makeService = () => {
    const prismaMock: any = {};
    const stockLedgerMock: any = {};
    const purchaseInvoiceMock: any = {};
    const accountingMock: any = {};
    const financeConfigMock: any = {};
    return new ProductionService(
      prismaMock,
      stockLedgerMock,
      purchaseInvoiceMock,
      accountingMock,
      financeConfigMock,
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

describe('WIP Accounting & Stock Ledger Flow', () => {
  it('posts Dr WIP / Cr Fabric on fabric issue', async () => {
    const mocks = makeTxMocks();
    const trackerService = new FabricVendorTrackerService(
      mocks.prismaMock,
      mocks.stockLedgerMock,
      mocks.accountingMock,
      mocks.financeConfigMock,
    );

    await trackerService.create({
      supplierId: 'sup-1',
      itemId: 'fab-1',
      warehouseId: 'wh-1',
      qtyIssued: 60,
      unitCost: 100,
    } as any);

    expect(mocks.stockEntries).toHaveLength(1);
    expect(mocks.stockEntries[0].referenceType).toBe('FABRIC_ISSUE');
    expect(mocks.stockEntries[0].qty).toBe(-60);

    expect(mocks.postedGlCalls).toHaveLength(1);
    const lines = mocks.postedGlCalls[0].lines;
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountId: 'acc-wip', debit: 6000, credit: 0 }),
        expect.objectContaining({ accountId: 'acc-fabric', debit: 0, credit: 6000 }),
      ]),
    );
  });

  it('tracker-linked production batch avoids double stock deduction and posts balanced WIP JV', async () => {
    const mocks = makeTxMocks();
    const prodService = new ProductionService(
      mocks.prismaMock,
      mocks.stockLedgerMock,
      {} as any,
      mocks.accountingMock,
      mocks.financeConfigMock,
    );

    await prodService.createBatch({
      supplierId: 'sup-1',
      fabricItemId: 'fab-1',
      fabricWarehouseId: 'wh-1',
      trackerId: 'tr-1',
      qtyFabricUsed: 60,
      fabricRate: 100,
      articleItemId: 'art-1',
      qtyTotalReceived: 40,
      qtyBGrade: 5,
      cmtRate: 350,
      aGradeWarehouseId: 'wh-a',
      bGradeWarehouseId: 'wh-b',
    } as any);

    // Must NOT deduct fabric again when linked to a tracker
    expect(
      mocks.stockEntries.find((e) => e.referenceType === 'PRODUCTION_FABRIC_CONSUMPTION'),
    ).toBeUndefined();
    expect(
      mocks.stockEntries.find((e) => e.referenceType === 'PRODUCTION_A_GRADE')?.qty,
    ).toBe(35);
    expect(
      mocks.stockEntries.find((e) => e.referenceType === 'PRODUCTION_B_GRADE')?.qty,
    ).toBe(5);

    expect(mocks.postedGlCalls).toHaveLength(1);
    const lines = mocks.postedGlCalls[0].lines;
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountId: 'acc-fg', debit: 18750, credit: 0 }),
        expect.objectContaining({ accountId: 'acc-bstock', debit: 1250, credit: 0 }),
        expect.objectContaining({ accountId: 'acc-wip', debit: 0, credit: 20000 }),
      ]),
    );
    const totalDr = lines.reduce((s, l) => s + l.debit, 0);
    const totalCr = lines.reduce((s, l) => s + l.credit, 0);
    expect(totalDr).toBe(totalCr);
  });

  it('direct production (no tracker) deducts fabric stock and credits FABRIC_ASSET directly', async () => {
    const mocks = makeTxMocks();
    const prodService = new ProductionService(
      mocks.prismaMock,
      mocks.stockLedgerMock,
      {} as any,
      mocks.accountingMock,
      mocks.financeConfigMock,
    );

    await prodService.createBatch({
      supplierId: 'sup-1',
      fabricItemId: 'fab-1',
      fabricWarehouseId: 'wh-1',
      qtyFabricUsed: 60,
      fabricRate: 100,
      articleItemId: 'art-1',
      qtyTotalReceived: 40,
      qtyBGrade: 5,
      cmtRate: 350,
      aGradeWarehouseId: 'wh-a',
      bGradeWarehouseId: 'wh-b',
      deductBGradeCmt: true,
    } as any);

    // Direct production MUST deduct fabric from warehouse StockLedger
    expect(
      mocks.stockEntries.find((e) => e.referenceType === 'PRODUCTION_FABRIC_CONSUMPTION')?.qty,
    ).toBe(-60);

    expect(mocks.postedGlCalls).toHaveLength(1);
    const lines = mocks.postedGlCalls[0].lines;
    // CMT = 35 * 350 = 12,250; Fabric = 6,000; Total = 18,250
    // B-Stock = 5 * 250 = 1,250; A-Grade = 18,250 - 1,250 = 17,000
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountId: 'acc-fg', debit: 17000, credit: 0 }),
        expect.objectContaining({ accountId: 'acc-bstock', debit: 1250, credit: 0 }),
        expect.objectContaining({ accountId: 'acc-wip', debit: 0, credit: 12250 }),
        expect.objectContaining({ accountId: 'acc-fabric', debit: 0, credit: 6000 }),
      ]),
    );
    const totalDr = lines.reduce((s, l) => s + l.debit, 0);
    const totalCr = lines.reduce((s, l) => s + l.credit, 0);
    expect(totalDr).toBe(totalCr);
  });

  it('posts balanced WIP JVs for B-Grade refresh send, receive (book value), and cancel', async () => {
    const mocks = makeTxMocks();
    mocks.tx.bGradeRefreshOrder = {
      count: jest.fn(async () => 0),
      create: jest.fn(async ({ data }: any) => ({
        id: 'bgo-1',
        ...data,
        supplier: { id: 'sup-2', name: 'REWORK VENDOR' },
      })),
      findUnique: jest.fn(async () => ({
        id: 'bgo-1',
        orderNumber: 'BGO-2027-0001',
        supplierId: 'sup-2',
        bGradeWarehouseId: 'wh-b',
        status: 'PENDING',
        supplier: { id: 'sup-2', name: 'REWORK VENDOR' },
        items: [
          {
            id: 'bgoi-1',
            itemId: 'art-1',
            qtySent: 10,
            qtyReceived: 0,
            qtyReturnedBGrade: 0,
            bUnitValue: 250,
            aFinalUnitCost: 535.71,
            item: { sku: 'IOPCCS' },
          },
        ],
      })),
      update: jest.fn(async ({ data }: any) => data),
    };
    mocks.tx.bGradeRefreshOrderItem = {
      update: jest.fn(async () => ({})),
      findMany: jest.fn(async () => [
        { qtySent: 10, qtyReceived: 8, qtyReturnedBGrade: 2 },
      ]),
    };
    mocks.tx.bGradeRefreshReceiving = {
      count: jest.fn(async () => 0),
      create: jest.fn(async ({ data }: any) => ({ id: 'bgr-1', ...data })),
    };

    const prodService = new ProductionService(
      mocks.prismaMock,
      mocks.stockLedgerMock,
      {} as any,
      mocks.accountingMock,
      mocks.financeConfigMock,
    );

    // 1. Send 10 pcs B-grade @ Rs 250 = Rs 2,500
    await prodService.createBGradeRefreshOrder({
      supplierId: 'sup-2',
      bGradeWarehouseId: 'wh-b',
      items: [{ itemId: 'art-1', qtySent: 10, bUnitValue: 250, aFinalUnitCost: 535.71 }],
    } as any);

    expect(mocks.postedGlCalls[0].lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountId: 'acc-wip', debit: 2500, credit: 0 }),
        expect.objectContaining({ accountId: 'acc-bstock', debit: 0, credit: 2500 }),
      ]),
    );

    // 2. Receive 8 fresh (@ 100 rework = 800) + 2 returned B (@ 50 rework = 100)
    await prodService.createBGradeRefreshReceiving({
      orderId: 'bgo-1',
      aGradeWarehouseId: 'wh-a',
      refreshCostPerPc: 100,
      bRefreshCostPerPc: 50,
      items: [{ orderItemId: 'bgoi-1', itemId: 'art-1', qtyReceived: 8, qtyReturnedBGrade: 2 }],
    } as any);

    const recvLines = mocks.postedGlCalls[1].lines;
    expect(recvLines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountId: 'acc-fg', debit: 2800, credit: 0 }),
        expect.objectContaining({ accountId: 'acc-bstock', debit: 600, credit: 0 }),
        expect.objectContaining({ accountId: 'acc-wip', debit: 0, credit: 3400 }),
      ]),
    );
    expect(recvLines.reduce((s, l) => s + l.debit, 0)).toBe(
      recvLines.reduce((s, l) => s + l.credit, 0),
    );

    // 3. Cancel order reverses send
    await prodService.cancelBGradeRefreshOrder('bgo-1');
    expect(mocks.postedGlCalls[2].lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountId: 'acc-bstock', debit: 2500, credit: 0 }),
        expect.objectContaining({ accountId: 'acc-wip', debit: 0, credit: 2500 }),
      ]),
    );
  });
});
