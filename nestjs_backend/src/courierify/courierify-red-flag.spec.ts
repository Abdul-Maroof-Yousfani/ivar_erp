import { CourierifyService } from './courierify.service';

describe('Courierify Red Flag, Barcode Matching & TR/STN Reconciliation', () => {
  const erpItems = [
    {
      id: 'item-brown',
      itemId: 'ITM-1',
      sku: 'IVTPRDFTTHRT-M-BR',
      barCode: '106879',
      description: 'IVAR Tapered Fit Brown Tshirt',
      unitPrice: 1170,
      unitCost: 600,
      taxRate1: 18,
      hsCodeStr: null,
      hsCode: null,
      size: { name: 'M' },
      color: { name: 'Brown' },
    },
    {
      id: 'item-navy',
      itemId: 'ITM-2',
      sku: 'IVTPRDFTTHRT-M-NA',
      barCode: '104453',
      description: 'IVAR Tapered Fit Navy Tshirt',
      unitPrice: 1170,
      unitCost: 600,
      taxRate1: 18,
      hsCodeStr: null,
      hsCode: null,
      size: { name: 'M' },
      color: { name: 'Navy' },
    },
    {
      id: 'item-zipper-l',
      itemId: 'ITM-3',
      sku: 'IVCFQZ', // Shared style SKU! Must NOT match when barcode IVCFQZ63569007 is missing
      barCode: 'IVCFQZ63569008',
      description: 'IVAR Off White Classic Fleece Quarter Zipper - L',
      unitPrice: 3500,
      unitCost: 1800,
      taxRate1: 18,
      hsCodeStr: null,
      hsCode: null,
      size: { name: 'L' },
      color: { name: 'Off White' },
    },
  ];

  function createService(opts?: {
    existingStns?: any[];
  }) {
    const ledgerEntries: any[] = [];
    const trItemsStore: any[] = [];
    const trUpdates: any[] = [];
    const createdTrs: any[] = [];
    const invUpdates: any[] = [];

    const existingStns = opts?.existingStns || [];
    for (const stn of existingStns) {
      for (const ti of stn.items || []) {
        trItemsStore.push({ ...ti, transferRequestId: stn.id });
      }
    }

    const prisma: any = {
      item: {
        findMany: async ({ where }: any) => {
          const codes = (where?.barCode?.in || []).map((c: string) =>
            c.toLowerCase(),
          );
          return erpItems.filter((it) =>
            codes.includes(it.barCode.toLowerCase()),
          );
        },
      },
      location: {
        findUnique: async () => ({ id: 'loc-oms', code: 'OMS-IV', name: 'OMS-IV' }),
      },
      warehouse: {
        findFirst: async () => ({ id: 'wh-khi', code: 'WH-KHI', name: 'Warehouse-IV' }),
      },
    };

    const stockLedgerService: any = {
      createEntry: async (entry: any) => {
        ledgerEntries.push(entry);
        return entry;
      },
    };

    const service = new CourierifyService(
      prisma,
      stockLedgerService,
      {} as any,
      {} as any,
      {} as any,
    );

    const tx: any = {
      transferRequest: {
        findMany: async () => existingStns,
        count: async () => existingStns.length + createdTrs.length,
        findUnique: async () => null,
        create: async ({ data }: any) => {
          const rec = { id: `tr-new-${createdTrs.length + 1}`, ...data };
          createdTrs.push(rec);
          return rec;
        },
        update: async ({ where, data }: any) => {
          trUpdates.push({ where, data });
          return { id: where.id, ...data };
        },
      },
      transferRequestItem: {
        deleteMany: async ({ where }: any) => {
          for (let i = trItemsStore.length - 1; i >= 0; i--) {
            if (trItemsStore[i].transferRequestId === where.transferRequestId) {
              trItemsStore.splice(i, 1);
            }
          }
        },
        createMany: async ({ data }: any) => {
          for (const row of data) trItemsStore.push(row);
        },
      },
      inventoryItem: {
        findFirst: async ({ where }: any) => ({
          id: `inv-${where.itemId}-${where.locationId || 'wh'}`,
          ...where,
          quantity: 10,
        }),
        update: async ({ where, data }: any) => {
          invUpdates.push({ where, data });
        },
        create: async ({ data }: any) => {
          invUpdates.push({ create: data });
        },
      },
    };

    return {
      service,
      tx,
      ledgerEntries,
      trItemsStore,
      trUpdates,
      createdTrs,
      invUpdates,
    };
  }

  it('matches strictly by barCode and does NOT fall back to shared Item.sku', async () => {
    const { service } = createService();
    const lines = [
      {
        title: 'IVAR Tapered Fit Brown Tshirt',
        sku: 'IVTPRDFTTHRT-M-BR',
        barcode: '106879',
        quantity: 1,
        unitPrice: 1170,
      },
      {
        title: 'IVAR Tapered Fit Navy Tshirt',
        sku: 'IVTPRDFTTHRT-M-NA',
        barcode: '104453',
        quantity: 1,
        unitPrice: 1170,
      },
      {
        title: 'IVAR Off White Classic Fleece Quarter Zipper',
        variantTitle: 'M / 320 GSM Cotton Faced Fluff Fleece',
        sku: 'IVCFQZ',
        barcode: 'IVCFQZ63569007', // Missing in ERP; only size L (IVCFQZ63569008) exists with same SKU IVCFQZ!
        quantity: 1,
        unitPrice: 3500,
      },
    ];

    const res = await service.matchOrderLinesByBarcode(lines);
    expect(res.matchedEntries).toHaveLength(2);
    expect(res.unmatchedLines).toHaveLength(1);
    expect(res.unmatchedLines[0].barcode).toBe('IVCFQZ63569007');
    expect(res.unmatchedLines[0].reason).toBe('BARCODE_NOT_FOUND_IN_ERP');

    const redFlag = service.evaluateRedFlag({
      orderData: { items: { count: 3, summary: '3 items', lines } },
      rawLines: lines,
      matchedEntries: res.matchedEntries,
      unmatchedLines: res.unmatchedLines,
    });
    expect(redFlag.isRedFlagged).toBe(true);
    expect(redFlag.expectedItemCount).toBe(3);
    expect(redFlag.expectedTotalQty).toBe(3);
    expect(redFlag.redFlagReason).toContain('IVCFQZ63569007');
    expect(redFlag.courierifySnapshot.unmatchedLines).toHaveLength(1);
  });

  it('clears red flag when all items.count lines match by barCode', async () => {
    const { service } = createService();
    const lines = [
      { title: 'Brown', sku: 'IVTPRDFTTHRT-M-BR', barcode: '106879', quantity: 1, unitPrice: 1170 },
      { title: 'Navy', sku: 'IVTPRDFTTHRT-M-NA', barcode: '104453', quantity: 1, unitPrice: 1170 },
      { title: 'Zipper L', sku: 'IVCFQZ', barcode: 'IVCFQZ63569008', quantity: 1, unitPrice: 3500 },
    ];

    const res = await service.matchOrderLinesByBarcode(lines);
    expect(res.matchedEntries).toHaveLength(3);
    expect(res.unmatchedLines).toHaveLength(0);

    const redFlag = service.evaluateRedFlag({
      orderData: { items: { count: 3, lines } },
      rawLines: lines,
      matchedEntries: res.matchedEntries,
      unmatchedLines: res.unmatchedLines,
    });
    expect(redFlag.isRedFlagged).toBe(false);
    expect(redFlag.redFlagReason).toBeNull();
  });

  it('flags mismatch when Courierify items.count differs from matched items', async () => {
    const { service } = createService();
    const lines = [
      { title: 'Brown', sku: 'IVTPRDFTTHRT-M-BR', barcode: '106879', quantity: 1, unitPrice: 1170 },
    ];
    const res = await service.matchOrderLinesByBarcode(lines);
    const redFlag = service.evaluateRedFlag({
      orderData: { items: { count: 3, lines } },
      rawLines: lines,
      matchedEntries: res.matchedEntries,
      unmatchedLines: res.unmatchedLines,
    });
    expect(redFlag.isRedFlagged).toBe(true);
    expect(redFlag.expectedItemCount).toBe(3);
  });

  it('updates existing TR/STN items and posts exact StockLedger deltas on reconciliation', async () => {
    const existingStn = {
      id: 'stn-1',
      requestNo: 'TR-002200',
      transferType: 'WAREHOUSE_TO_OUTLET',
      status: 'COMPLETED',
      notes: 'STN for Online OMS Order #133001 | ref:order-1',
      items: [
        { itemId: 'item-brown', quantity: 1, fulfilledQty: 1 },
        { itemId: 'item-navy', quantity: 1, fulfilledQty: 1 },
      ],
    };

    const { service, tx, ledgerEntries, trItemsStore } = createService({
      existingStns: [existingStn],
    });

    const result = await service.syncReconciledOrderStnTx(tx, {
      salesOrder: {
        id: 'order-1',
        orderNumber: 'SI-OMSI26-02200',
        referenceNumber: '#133001',
        locationId: 'loc-oms',
        status: 'booked',
        notes: 'Courier: PostEx | Tracking: 123456 | STN: TR-002200',
      },
      reconciledItems: [
        { itemId: 'item-brown', quantity: 1 },
        { itemId: 'item-navy', quantity: 1 },
        { itemId: 'item-zipper-l', quantity: 1 },
      ],
    });

    expect(result.updatedStns).toEqual(['TR-002200']);
    expect(trItemsStore).toHaveLength(3);
    // Only the newly added item-zipper-l (+1) should generate WH-KHI Outbound, OMS Inbound, and POS_SALE Outbound
    expect(ledgerEntries).toHaveLength(3);
    expect(ledgerEntries[0]).toMatchObject({
      itemId: 'item-zipper-l',
      warehouseId: 'wh-khi',
      qty: -1,
      referenceType: 'TRANSFER_REQUEST',
      referenceId: 'stn-1',
    });
    expect(ledgerEntries[1]).toMatchObject({
      itemId: 'item-zipper-l',
      locationId: 'loc-oms',
      qty: 1,
      referenceType: 'TRANSFER_REQUEST',
      referenceId: 'stn-1',
    });
    expect(ledgerEntries[2]).toMatchObject({
      itemId: 'item-zipper-l',
      locationId: 'loc-oms',
      qty: -1,
      referenceType: 'POS_SALE',
      referenceId: 'order-1',
    });
  });

  it('creates a new Outbound TR/STN when reconciling a booked zero-match order that had no STN', async () => {
    const { service, tx, createdTrs, ledgerEntries } = createService({
      existingStns: [],
    });

    const result = await service.syncReconciledOrderStnTx(tx, {
      salesOrder: {
        id: 'order-zero',
        orderNumber: 'SI-OMSI26-02201',
        referenceNumber: '#133002',
        locationId: 'loc-oms',
        status: 'booked',
        notes: 'Courier: TCS | Tracking: 999888',
      },
      reconciledItems: [{ itemId: 'item-brown', quantity: 2 }],
    });

    expect(result.createdStn).toBe('TR-000001');
    expect(result.updatedStns).toEqual(['TR-000001']);
    expect(createdTrs).toHaveLength(1);
    expect(ledgerEntries).toHaveLength(3);
  });
});
