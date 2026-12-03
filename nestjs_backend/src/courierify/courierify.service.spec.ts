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
      findFirst: async () => ({ id: 'cust-1' }),
      create: async () => ({ id: 'cust-1' }),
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
});
