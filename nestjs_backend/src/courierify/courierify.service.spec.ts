import { CourierifyService } from './courierify.service';

type StoreState = {
  itemsMaster: Array<{
    id: string;
    itemId: string;
    sku: string;
    barCode: string;
    description: string;
    unitPrice: number;
    unitCost: number;
    taxRate1: number;
    hsCodeStr: string | null;
    hsCode: null;
  }>;
  salesOrder: any | null;
  salesOrderItems: any[];
  customers: any[];
  otherOrderCountByCustomer: Record<string, number>;
  transferRequests: any[];
  stockLedger: any[];
  inventoryItems: any[];
  posReturnsCount: number;
  remoteOrderResponse: any | null;
  trSeq: number;
};

function createHarness(initialState: Partial<StoreState> = {}) {
  const state: StoreState = {
    itemsMaster: [
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `item-${i + 1}`,
        itemId: `ITM-${i + 1}`,
        sku: `SKU-${i + 1}`,
        barCode: `BC-${i + 1}`,
        description: `Shirt ${i + 1}`,
        unitPrice: i === 0 ? 1410 : i < 3 ? 1199 : 1170,
        unitCost: 500,
        taxRate1: 18,
        hsCodeStr: null,
        hsCode: null,
      })),
      {
        id: 'item-7',
        itemId: 'ITM-7',
        sku: 'IVTPRDMSLETSHRT',
        barCode: '106222',
        description: 'IVAR TIPPED MUSCLE TSHIRT SMALL',
        unitPrice: 1410,
        unitCost: 500,
        taxRate1: 18,
        hsCodeStr: null,
        hsCode: null,
      },
    ],
    salesOrder: null,
    salesOrderItems: [],
    customers: [],
    otherOrderCountByCustomer: {},
    transferRequests: [],
    stockLedger: [],
    inventoryItems: [],
    posReturnsCount: 0,
    remoteOrderResponse: null,
    trSeq: 0,
    ...initialState,
  };

  for (const it of state.itemsMaster) {
    state.inventoryItems.push({
      id: `inv-wh-${it.id}`,
      itemId: it.id,
      warehouseId: 'wh-khi',
      locationId: null,
      quantity: 10,
      status: 'AVAILABLE',
    });
    state.inventoryItems.push({
      id: `inv-oms-${it.id}`,
      itemId: it.id,
      warehouseId: 'wh-khi',
      locationId: 'loc-oms',
      quantity: 0,
      status: 'AVAILABLE',
    });
  }

  const makeTx = () => ({
    transferRequest: {
      count: async () => state.transferRequests.length,
      findUnique: async ({ where }: any) =>
        state.transferRequests.find((t) => t.requestNo === where.requestNo) || null,
      create: async ({ data }: any) => {
        state.trSeq++;
        const tr = {
          id: `tr-${state.trSeq}`,
          requestNo: data.requestNo,
          fromWarehouseId: data.fromWarehouseId ?? null,
          toWarehouseId: data.toWarehouseId ?? null,
          fromLocationId: data.fromLocationId ?? null,
          toLocationId: data.toLocationId ?? null,
          transferType: data.transferType,
          status: data.status,
          notes: data.notes,
          createdAt: new Date(),
          items: (data.items?.create || []).map((li: any) => ({ ...li })),
        };
        state.transferRequests.push(tr);
        return tr;
      },
      findMany: async ({ where }: any) => {
        return state.transferRequests.filter((tr) => {
          if (where.transferType?.in && !where.transferType.in.includes(tr.transferType)) {
            return false;
          }
          if (where.status && tr.status !== where.status) return false;
          if (where.OR) {
            return where.OR.some((cond: any) => {
              if (cond.notes?.contains) {
                return String(tr.notes || '').includes(cond.notes.contains);
              }
              if (cond.requestNo?.in) {
                return cond.requestNo.in.includes(tr.requestNo);
              }
              return false;
            });
          }
          return true;
        });
      },
    },
    inventoryItem: {
      findFirst: async ({ where }: any) =>
        state.inventoryItems.find(
          (inv) =>
            inv.itemId === where.itemId &&
            (where.warehouseId === undefined || inv.warehouseId === where.warehouseId) &&
            (where.locationId === undefined || inv.locationId === where.locationId) &&
            inv.status === where.status,
        ) || null,
      update: async ({ where, data }: any) => {
        const inv = state.inventoryItems.find((x) => x.id === where.id);
        if (inv) {
          if (data.quantity?.increment !== undefined) inv.quantity += data.quantity.increment;
          if (data.quantity?.decrement !== undefined) inv.quantity -= data.quantity.decrement;
        }
        return inv;
      },
      create: async ({ data }: any) => {
        const inv = { id: `inv-${state.inventoryItems.length + 1}`, ...data };
        state.inventoryItems.push(inv);
        return inv;
      },
    },
    salesOrder: {
      create: async ({ data }: any) => {
        const so = {
          id: 'so-1',
          ...data,
          items: undefined,
        };
        state.salesOrder = so;
        state.salesOrderItems = (data.items?.create || []).map((it: any, idx: number) => ({
          id: `soi-${idx + 1}`,
          salesOrderId: so.id,
          ...it,
        }));
        return { ...so, items: [...state.salesOrderItems] };
      },
      update: async ({ where, data }: any) => {
        if (state.salesOrder && state.salesOrder.id === where.id) {
          Object.assign(state.salesOrder, data);
        }
        return { ...state.salesOrder, items: [...state.salesOrderItems] };
      },
    },
    salesOrderItem: {
      deleteMany: async ({ where }: any) => {
        state.salesOrderItems = state.salesOrderItems.filter(
          (i) => i.salesOrderId !== where.salesOrderId,
        );
      },
      createMany: async ({ data }: any) => {
        for (const it of data) {
          state.salesOrderItems.push({
            id: `soi-${state.salesOrderItems.length + 1}`,
            ...it,
          });
        }
      },
    },
  });

  const tx = makeTx();

  const prismaMock: any = {
    location: {
      findFirst: async () => ({
        id: 'loc-oms',
        code: 'OMS-IV',
        name: 'OMS-IV',
        fbrEnabled: false,
        warehouseLinks: [{ warehouseId: 'wh-khi' }],
      }),
      findUnique: async () => ({
        id: 'loc-oms',
        code: 'OMS-IV',
        name: 'OMS-IV',
        fbrEnabled: false,
        warehouseLinks: [{ warehouseId: 'wh-khi' }],
      }),
    },
    warehouse: {
      findFirst: async () => ({ id: 'wh-khi', code: 'WH-KHI', name: 'Warehouse-IV' }),
      findUnique: async () => ({ id: 'wh-khi', code: 'WH-KHI', name: 'Warehouse-IV' }),
    },
    customer: {
      findUnique: async ({ where }: any) =>
        state.customers.find((c) => c.id === where.id) || null,
      findFirst: async ({ where }: any) => {
        if (!where?.OR) return state.customers[0] || null;
        return (
          state.customers.find((c) =>
            where.OR.some(
              (cond: any) =>
                (cond.contactNo && c.contactNo === cond.contactNo) ||
                (cond.email && c.email === cond.email),
            ),
          ) || null
        );
      },
      create: async ({ data }: any) => {
        const cust = { id: `cust-${state.customers.length + 1}`, ...data };
        state.customers.push(cust);
        return cust;
      },
      update: async ({ where, data }: any) => {
        const cust = state.customers.find((c) => c.id === where.id);
        if (cust) Object.assign(cust, data);
        return cust;
      },
    },
    item: {
      findMany: async () => state.itemsMaster,
    },
    voucher: {
      findMany: async () => [],
    },
    posReturn: {
      count: async () => state.posReturnsCount,
    },
    salesOrder: {
      findFirst: async ({ where }: any) => {
        if (!state.salesOrder) return null;
        if (where?.OR) {
          const matched = where.OR.some((c: any) => {
            if (c.referenceNumber?.in) {
              return c.referenceNumber.in.some(
                (v: string) => v.toLowerCase() === String(state.salesOrder.referenceNumber || '').toLowerCase(),
              );
            }
            if (c.orderNumber?.in) {
              return c.orderNumber.in.some(
                (v: string) => v.toLowerCase() === String(state.salesOrder.orderNumber || '').toLowerCase(),
              );
            }
            return false;
          });
          if (!matched) return null;
        }
        return {
          ...state.salesOrder,
          items: [...state.salesOrderItems],
          returns: state.posReturnsCount > 0 ? [{ id: 'ret-1' }] : [],
        };
      },
      findUnique: async ({ where }: any) =>
        state.salesOrder?.id === where.id
          ? {
              ...state.salesOrder,
              items: [...state.salesOrderItems],
              returns: state.posReturnsCount > 0 ? [{ id: 'ret-1' }] : [],
            }
          : null,
      count: async ({ where }: any) => {
        const cid = where?.customerId;
        const currentMatch = state.salesOrder?.customerId === cid ? 1 : 0;
        return currentMatch + (state.otherOrderCountByCustomer[cid] || 0);
      },
      update: tx.salesOrder.update,
    },
    salesOrderItem: {
      findMany: async ({ where }: any) =>
        state.salesOrderItems.filter((i) => i.salesOrderId === where.salesOrderId),
    },
    transferRequest: tx.transferRequest,
    $transaction: async (fn: any) => fn(tx),
  };

  const stockLedgerServiceMock: any = {
    createEntry: async (entry: any) => {
      state.stockLedger.push(entry);
      return entry;
    },
  };

  const fbrServiceMock: any = {
    buildPayload: () => ({}),
    postInvoice: async () => ({}),
  };

  const posSalesServiceMock: any = {
    generateOrderNumber: async () => 'SI-OMSI26-01281',
  };

  const shopifyServiceMock: any = {
    getOrder: async () => null,
    extractDiscountCodesFromOrder: () => [],
  };

  const service = new CourierifyService(
    prismaMock,
    stockLedgerServiceMock,
    fbrServiceMock,
    posSalesServiceMock,
    shopifyServiceMock,
  );

  (service as any).getOrder = async () => state.remoteOrderResponse;

  return { service, state };
}

function makeOrderPayload(itemIds: number[], tracking: string, total: number, subtotal = total) {
  return {
    orderName: '#132473',
    orderId: 'ord-132473',
    courier: 'postex',
    trackingNumber: tracking,
    customer: { name: 'Safwan Ahmed', phone: '03232547617', city: 'KARACHI' },
    money: { total, subtotal, codToCollect: total, discountTotal: 0 },
    payment: { method: 'COD', financialStatus: 'pending' },
    items: {
      lines: itemIds.map((id) => ({
        sku: id === 7 ? 'IVTPRDMSLETSHRT' : `SKU-${id}`,
        barcode: id === 7 ? '106222' : `BC-${id}`,
        quantity: 1,
        unitPrice: id === 1 || id === 7 ? 1410 : id <= 3 ? 1199 : 1170,
      })),
    },
  };
}

function sendWebhook(
  service: CourierifyService,
  eventId: string,
  topic: string,
  occurredAt: string,
  data: any,
) {
  return service.handleWebhook({
    eventId,
    topic,
    occurredAt,
    shopId: 'shop-test-1',
    data,
  });
}

describe('CourierifyService order edit & cancel/rebook stock reconciliation', () => {
  it('re-books cleanly after cancel (Order #132473 flow): syncs 7 -> 6 items & re-deducts 6 items from WH-KHI', async () => {
    const { service, state } = createHarness();

    // 1. 12:25 PM: First booking with 7 items (Rs. 8728)
    await sendWebhook(
      service,
      'ev-1',
      'shipment.booked',
      '2026-11-12T07:25:29Z',
      makeOrderPayload([1, 2, 3, 4, 5, 6, 7], '20030550122643', 8728),
    );

    expect(state.salesOrderItems.length).toBe(7);
    expect(Number(state.salesOrder.grandTotal)).toBeCloseTo(8728.05, 2);
    expect(state.transferRequests.length).toBe(1);
    expect(state.transferRequests[0].transferType).toBe('WAREHOUSE_TO_OUTLET');

    // 2. 04:27 PM: Cancel old shipment 20030550122643
    await sendWebhook(service, 'ev-2', 'shipment.cancelled', '2026-11-12T11:27:10Z', {
      orderName: '#132473',
      orderId: 'ord-132473',
      trackingNumber: '20030550122643',
    });

    expect(state.salesOrder.status).toBe('cancelled');
    expect(state.transferRequests.length).toBe(2);
    expect(state.transferRequests[1].transferType).toBe('OUTLET_TO_WAREHOUSE');
    expect(state.transferRequests[1].items.length).toBe(7);

    // 3. 04:28 PM: Re-book with 6 items (item 7 removed, subtotal stale at 8728, total = 7318)
    state.remoteOrderResponse = makeOrderPayload([1, 2, 3, 4, 5, 6], '22030550122797', 7318, 8728);
    await sendWebhook(service, 'ev-3', 'shipment.booked', '2026-11-12T11:28:33Z', {
      orderName: '#132473',
      orderId: 'ord-132473',
      courier: 'postex',
      trackingNumber: '22030550122797',
      money: { total: 7318, codToCollect: 7318 },
    });

    expect(state.salesOrder.status).toBe('booked');
    expect(state.salesOrderItems.length).toBe(6);
    expect(state.salesOrderItems.some((i) => i.itemId === 'item-7')).toBe(false);
    expect(Number(state.salesOrder.grandTotal)).toBe(7318);
    expect(Number(state.salesOrder.cashAmount)).toBe(7318);

    // Must create a NEW Outbound STN for ONLY the 6 re-booked items
    expect(state.transferRequests.length).toBe(3);
    expect(state.transferRequests[2].transferType).toBe('WAREHOUSE_TO_OUTLET');
    expect(state.transferRequests[2].items.length).toBe(6);

    // Verify warehouse net inventory: item 1..6 = 9 (10 - 1), item 7 = 10 (net 0 deducted)
    for (let i = 1; i <= 6; i++) {
      const whInv = state.inventoryItems.find((x) => x.itemId === `item-${i}` && x.locationId === null);
      expect(whInv.quantity).toBe(9);
    }
    const whInv7 = state.inventoryItems.find((x) => x.itemId === 'item-7' && x.locationId === null);
    expect(whInv7.quantity).toBe(10);
  });

  it('creates partial Return STN for ONLY removed item when re-booked directly without prior cancel webhook', async () => {
    const { service, state } = createHarness();

    await sendWebhook(
      service,
      'ev-10',
      'shipment.booked',
      '2026-11-12T07:25:29Z',
      makeOrderPayload([1, 2, 3, 4, 5, 6, 7], 'TRK-A', 8728),
    );

    state.remoteOrderResponse = makeOrderPayload([1, 2, 3, 4, 5, 6], 'TRK-B', 7318, 8728);
    await sendWebhook(service, 'ev-11', 'shipment.booked', '2026-11-12T11:28:33Z', {
      orderName: '#132473',
      orderId: 'ord-132473',
      courier: 'postex',
      trackingNumber: 'TRK-B',
      money: { total: 7318, codToCollect: 7318 },
    });

    expect(state.salesOrderItems.length).toBe(6);
    expect(Number(state.salesOrder.grandTotal)).toBe(7318);
    expect(state.transferRequests.length).toBe(2);
    expect(state.transferRequests[1].transferType).toBe('OUTLET_TO_WAREHOUSE');
    expect(state.transferRequests[1].items).toEqual([
      expect.objectContaining({ itemId: 'item-7' }),
    ]);

    // Delayed cancellation for old superseded TRK-A must NOT cancel active TRK-B order!
    await sendWebhook(service, 'ev-12', 'shipment.cancelled', '2026-11-12T11:29:00Z', {
      orderName: '#132473',
      orderId: 'ord-132473',
      trackingNumber: 'TRK-A',
    });

    expect(state.salesOrder.status).toBe('booked');
    expect(state.transferRequests.length).toBe(2);
  });

  it('creates supplemental Outbound STN for ONLY newly added item when order grows (6 -> 7 items)', async () => {
    const { service, state } = createHarness();

    await sendWebhook(
      service,
      'ev-20',
      'shipment.booked',
      '2026-11-12T07:25:29Z',
      makeOrderPayload([1, 2, 3, 4, 5, 6], 'TRK-1', 7318),
    );

    state.remoteOrderResponse = makeOrderPayload([1, 2, 3, 4, 5, 6, 7], 'TRK-2', 8728);
    await sendWebhook(service, 'ev-21', 'order.updated', '2026-11-12T08:00:00Z', {
      orderName: '#132473',
      orderId: 'ord-132473',
    });

    expect(state.salesOrderItems.length).toBe(7);
    expect(Number(state.salesOrder.grandTotal)).toBeCloseTo(8728.05, 2);
    expect(state.transferRequests.length).toBe(2);
    expect(state.transferRequests[1].transferType).toBe('WAREHOUSE_TO_OUTLET');
    expect(state.transferRequests[1].items).toEqual([
      expect.objectContaining({ itemId: 'item-7' }),
    ]);
  });

  it('does not overwrite items on delivered orders', async () => {
    const { service, state } = createHarness();

    await sendWebhook(
      service,
      'ev-30',
      'shipment.booked',
      '2026-11-12T07:25:29Z',
      makeOrderPayload([1, 2, 3, 4, 5, 6, 7], 'TRK-1', 8728),
    );

    await sendWebhook(service, 'ev-31', 'shipment.delivered', '2026-11-13T10:00:00Z', {
      orderName: '#132473',
      orderId: 'ord-132473',
      trackingNumber: 'TRK-1',
    });

    state.remoteOrderResponse = makeOrderPayload([1, 2, 3, 4, 5, 6], 'TRK-2', 7318);
    await sendWebhook(service, 'ev-32', 'order.updated', '2026-11-14T10:00:00Z', {
      orderName: '#132473',
      orderId: 'ord-132473',
    });

    expect(state.salesOrder.status).toBe('delivered');
    expect(state.salesOrderItems.length).toBe(7);
    expect(state.transferRequests.length).toBe(1);
  });

  it('separates EXC merchandise discount (PKR 1,000) from FS-EXC shipping discount (PKR 200) and issues CRD PKR 500 without duplicates on replay', async () => {
    const { service } = createHarness();
    const vouchers: any[] = [
      {
        id: 'v-1',
        code: 'EXC-M1500',
        voucherType: 'EXCHANGE',
        faceValue: 1500,
        remainingBalance: 1500,
        isActive: true,
        isRedeemed: false,
        isDeleted: false,
        shopifyPriceRuleId: 'gid://shopify/DiscountCodeNode/91',
        shopifyFreeShippingCode: 'FS-EXC-M1500',
        shopifyFreeShippingRuleId: 'gid://shopify/DiscountCodeNode/92',
      },
    ];
    const transactions: any[] = [];
    const redemptions: any[] = [];

    // Attach voucher tables & ShopifyService breakdown to the existing mock harness
    const prisma = (service as any).prisma;
    prisma.voucher = {
      findMany: async () => vouchers.filter((v) => !v.isDeleted),
      findFirst: async ({ where }: any) =>
        vouchers.find((v) => {
          if (where.isDeleted !== undefined && v.isDeleted !== where.isDeleted) return false;
          if (where.code?.equals) {
            return String(v.code).toLowerCase() === String(where.code.equals).toLowerCase();
          }
          return true;
        }) || null,
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const v of vouchers) {
          if (where.id && v.id !== where.id) continue;
          if (where.isRedeemed !== undefined && v.isRedeemed !== where.isRedeemed) continue;
          if (where.isActive !== undefined && v.isActive !== where.isActive) continue;
          if (where.isDeleted !== undefined && v.isDeleted !== where.isDeleted) continue;
          Object.assign(v, data);
          count++;
        }
        return { count };
      },
      update: async ({ where, data }: any) => {
        const v = vouchers.find((x) => x.id === where.id);
        if (v) Object.assign(v, data);
        return v;
      },
      create: async ({ data }: any) => {
        const row = {
          id: `v-${vouchers.length + 1}`,
          isDeleted: false,
          ...data,
          faceValue: Number(data.faceValue),
          remainingBalance: Number(data.remainingBalance),
        };
        vouchers.push(row);
        if (data.transactions?.create) {
          transactions.push({ voucherId: row.id, ...data.transactions.create });
        }
        return row;
      },
    };
    prisma.voucherTransaction = {
      findFirst: async ({ where }: any) =>
        transactions.find(
          (t) =>
            t.voucherId === where.voucherId &&
            (!where.action?.in || where.action.in.includes(t.action)) &&
            (!where.OR || where.OR.some((c: any) => (c.orderId ? t.orderId === c.orderId : false))),
        ) || null,
      create: async ({ data }: any) => {
        const row = { ...data, amountUsed: Number(data.amountUsed ?? 0) };
        transactions.push(row);
        return row;
      },
    };
    prisma.voucherRedemption = {
      findUnique: async () => null,
      upsert: async ({ create }: any) => {
        redemptions.push(create);
        return create;
      },
    };
    const origTx = prisma.$transaction;
    prisma.$transaction = async (fn: any) =>
      origTx(async (tx: any) =>
        fn({
          ...tx,
          voucher: prisma.voucher,
          voucherTransaction: prisma.voucherTransaction,
          voucherRedemption: prisma.voucherRedemption,
        }),
      );

    (service as any).shopifyService = {
      getOrder: async () => ({
        id: 777001,
        name: '#132473',
        discount_codes: [
          { code: 'EXC-M1500', amount: '1000.00', type: 'fixed_amount' },
          { code: 'FS-EXC-M1500', amount: '200.00', type: 'shipping' },
        ],
      }),
      extractDiscountCodesFromOrder: (o: any) => o.discount_codes.map((d: any) => d.code),
      extractOrderDiscountBreakdown: () => ({
        merchandiseByCode: { 'EXC-M1500': 1000 },
        shippingByCode: { 'FS-EXC-M1500': 200 },
        totalMerchandiseDiscount: 1000,
        totalShippingDiscount: 200,
      }),
      expirePriceRule: jest.fn(async () => true),
      expirePriceRuleByCode: jest.fn(async () => true),
      pushVoucherToShopify: jest.fn(async () => ({ success: true, priceRuleId: 'pr-crd', discountCodeId: 'dc-crd' })),
    };

    const payload: any = {
      ...makeOrderPayload([1], 'TRK-V1', 410, 1410),
      discounts: { codes: ['EXC-M1500', 'FS-EXC-M1500'], total: 1200 },
      money: { total: 410, subtotal: 1410, discountTotal: 1200, codToCollect: 410 },
    };

    await sendWebhook(service, 'ev-v1', 'order.created', '2026-12-03T10:00:00Z', payload);
    // Replay / order.updated must NOT create a second CRD
    await sendWebhook(service, 'ev-v2', 'order.updated', '2026-12-03T10:05:00Z', payload);

    const crds = vouchers.filter((v) => v.voucherType === 'CREDIT');
    expect(crds.length).toBe(1);
    expect(crds[0].faceValue).toBe(500);
    expect(transactions.find((t) => t.action === 'REDEEMED_ONLINE')?.amountUsed).toBe(1000);
  });

  it('updates Customer record and SalesOrder.notes when cancelled and re-booked with updated name, phone, city, and address', async () => {
    const { service, state } = createHarness();

    await sendWebhook(service, 'ev-c1', 'shipment.booked', '2026-12-17T06:18:00Z', {
      ...makeOrderPayload([1, 2], 'TRK-OLD', 2609),
      customer: {
        name: 'test order',
        phone: '03498712798',
        city: 'KARACHI',
        address: 'mehran town',
      },
    });

    expect(state.customers).toHaveLength(1);
    expect(state.salesOrder.customerId).toBe('cust-1');
    expect(state.salesOrder.notes).toContain('Customer: test order (03498712798)');
    expect(state.salesOrder.notes).toContain('City: KARACHI');
    expect(state.salesOrder.notes).toContain('Address: mehran town, KARACHI');

    await sendWebhook(service, 'ev-c2', 'shipment.cancelled', '2026-12-17T06:20:00Z', {
      orderName: '#132473',
      orderId: 'ord-132473',
      trackingNumber: 'TRK-OLD',
    });

    const updatedPayload = {
      ...makeOrderPayload([1, 2], 'TRK-NEW', 2609),
      customer: {
        name: 'Ali Raza',
        phone: '03001112233',
        city: 'LAHORE',
        address: 'House 12, Gulberg III',
      },
    };
    state.remoteOrderResponse = updatedPayload;

    await sendWebhook(service, 'ev-c3', 'shipment.booked', '2026-12-17T06:25:00Z', updatedPayload);

    expect(state.salesOrder.status).toBe('booked');
    expect(state.customers).toHaveLength(1);
    expect(state.customers[0]).toMatchObject({
      id: 'cust-1',
      name: 'Ali Raza',
      contactNo: '03001112233',
      address: 'House 12, Gulberg III, LAHORE',
    });
    expect(state.salesOrder.notes).toContain('Customer: Ali Raza (03001112233)');
    expect(state.salesOrder.notes).toContain('City: LAHORE');
    expect(state.salesOrder.notes).toContain('Address: House 12, Gulberg III, LAHORE');
    expect(state.salesOrder.notes).toContain('Tracking: TRK-NEW');
    expect(state.transferRequests[2].notes).toContain('(Ali Raza)');
  });

  it('creates and links a new Customer when phone changes on a customer shared across multiple orders', async () => {
    const { service, state } = createHarness({
      otherOrderCountByCustomer: { 'cust-1': 2 },
    });

    await sendWebhook(service, 'ev-s1', 'shipment.booked', '2026-12-17T06:18:00Z', {
      ...makeOrderPayload([1], 'TRK-1', 1410),
      customer: {
        name: 'Original Customer',
        phone: '03009998888',
        city: 'KARACHI',
        address: 'Clifton',
      },
    });

    const updatedPayload = {
      ...makeOrderPayload([1], 'TRK-2', 1410),
      customer: {
        name: 'New Recipient',
        phone: '03217776655',
        city: 'ISLAMABAD',
        address: 'F-7 Markaz',
      },
    };
    state.remoteOrderResponse = updatedPayload;

    await sendWebhook(service, 'ev-s2', 'shipment.booked', '2026-12-17T06:22:00Z', updatedPayload);

    expect(state.customers).toHaveLength(2);
    expect(state.customers[0]).toMatchObject({
      id: 'cust-1',
      name: 'Original Customer',
      contactNo: '03009998888',
    });
    expect(state.customers[1]).toMatchObject({
      id: 'cust-2',
      name: 'New Recipient',
      contactNo: '03217776655',
      address: 'F-7 Markaz, ISLAMABAD',
    });
    expect(state.salesOrder.customerId).toBe('cust-2');
    expect(state.salesOrder.notes).toContain('Customer: New Recipient (03217776655)');
    expect(state.salesOrder.notes).toContain('City: ISLAMABAD');
  });
});
