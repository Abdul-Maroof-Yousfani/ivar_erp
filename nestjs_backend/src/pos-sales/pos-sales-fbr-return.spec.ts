import { FbrService } from './fbr.service';
import { PosSalesService } from './pos-sales.service';

describe('PosSalesService FBR Return/Exchange Guard', () => {
  function createHarness(orderOverrides: Record<string, any> = {}) {
    const locations: Record<string, any> = {
      'loc-oms': {
        id: 'loc-oms',
        code: 'OMS-IV',
        shortCode: 'OMS',
        name: 'OMS-IV',
        warehouseId: 'wh-1',
        fbrEnabled: false,
        fbrBposId: null,
        fbrBearerToken: null,
      },
      'loc-store': {
        id: 'loc-store',
        code: 'SFD2',
        shortCode: 'SFD2',
        name: 'Safdarabad Store',
        warehouseId: 'wh-1',
        fbrEnabled: true,
        fbrBposId: '123456',
        fbrBearerToken: 'test-token',
        fbrNtn: '1234567',
        fbrSellerName: 'Test Store',
      },
    };

    const order: any = {
      id: 'order-oms-1',
      orderNumber: 'SI-OMS26-00001',
      locationId: 'loc-oms',
      status: 'delivered',
      grandTotal: 2500,
      notes: 'Source: Courierify',
      couponId: null,
      isVoucherRestored: false,
      cashierUserId: 'user-1',
      customerId: 'cust-1',
      customerName: 'Test Customer',
      fbrInvoiceNumber: null,
      fbrStatus: 'PENDING',
      items: [
        {
          id: 'oi-1',
          itemId: 'item-1',
          quantity: 1,
          unitPrice: 2500,
          discountPercent: 0,
          discountAmount: 0,
          taxPercent: 18,
          taxAmount: 381.36,
          lineTotal: 2500,
        },
      ],
      ...orderOverrides,
    };

    const posReturns: any[] = [];
    const postInvoiceMock = jest.fn(async (_payload: any) => ({
      Code: '100',
      InvoiceNumber: 'FBR-CN-99999',
    }));

    const fbrService = new FbrService();
    fbrService.postInvoice = postInvoiceMock;

    const txMock: any = {
      salesOrder: {
        findUnique: jest.fn(async ({ where }: any) => {
          if (where?.id === order.id) return { ...order };
          return null;
        }),
        findFirst: jest.fn(async () => null),
        update: jest.fn(async ({ where, data }: any) => ({
          ...order,
          ...data,
          id: where.id,
        })),
      },
      warehouse: {
        findFirst: jest.fn(async () => ({ id: 'wh-1', isActive: true, isDeleted: false })),
      },
      location: {
        findUnique: jest.fn(async ({ where }: any) => locations[where.id] || null),
      },
      transferRequest: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async ({ data }: any) => ({ id: 'stn-1', ...data })),
      },
      posReturn: {
        findFirst: jest.fn(async () => null),
        findUnique: jest.fn(async () => null),
        create: jest.fn(async ({ data }: any) => {
          const created = { id: `ret-${posReturns.length + 1}`, ...data };
          posReturns.push(created);
          return created;
        }),
      },
      stockLedger: {
        findMany: jest.fn(async () => []),
      },
      inventoryItem: {
        findFirst: jest.fn(async () => ({ id: 'inv-1', quantity: 10 })),
        update: jest.fn(async () => ({})),
        create: jest.fn(async () => ({})),
      },
      stockMovement: {
        create: jest.fn(async () => ({})),
      },
      item: {
        findUnique: jest.fn(async () => ({
          id: 'item-1',
          sku: 'SKU-1',
          unitPrice: 2500,
          discountRate: 0,
        })),
        findMany: jest.fn(async () => [
          {
            id: 'item-1',
            sku: 'SKU-1',
            description: 'Test Item',
            hsCodeStr: '62040000',
            hsCode: null,
          },
        ]),
      },
      campaign: {
        findMany: jest.fn(async () => []),
      },
      discountCampaignItem: {
        findMany: jest.fn(async () => []),
      },
    };

    const prismaMock: any = {
      $transaction: jest.fn(async (cb: any) => cb(txMock)),
    };

    const stockLedgerServiceMock: any = {
      createEntry: jest.fn(async () => ({})),
    };
    const activityLogsMock: any = {
      log: jest.fn(async () => {}),
    };
    const voucherServiceMock: any = {
      issueExchangeVoucher: jest.fn(async () => ({
        status: true,
        data: { code: 'EXC-000001', faceValue: 2500 },
      })),
    };
    const notificationsServiceMock: any = {
      sendPosLocationNotification: jest.fn(async () => {}),
    };

    const service = new PosSalesService(
      prismaMock,
      {} as any,
      stockLedgerServiceMock,
      fbrService,
      activityLogsMock,
      voucherServiceMock,
      notificationsServiceMock,
      {} as any,
      { emit: jest.fn() } as any,
      { get: jest.fn() } as any,
    );

    return { service, postInvoiceMock, posReturns };
  }

  it('skips FBR Credit Note when an unfiscalized OMS-IV sale (by location) is exchanged at an FBR-enabled outlet', async () => {
    const { service, postInvoiceMock, posReturns } = createHarness({
      locationId: 'loc-oms',
      notes: null,
      fbrInvoiceNumber: null,
      fbrStatus: 'PENDING',
    });

    const res = await service.exchangeItems(
      'order-oms-1',
      [{ orderItemId: 'oi-1', itemId: 'item-1', quantity: 1 }],
      [{ itemId: 'item-2', quantity: 1, unitPrice: 2500 }],
      'Size exchange',
      'loc-store',
      { userId: 'user-1' },
    );

    expect(res.status).toBe(true);
    expect(postInvoiceMock).not.toHaveBeenCalled();
    expect(posReturns).toHaveLength(1);
    expect(posReturns[0].fbrCreditNoteNumber).toBeNull();
    expect(posReturns[0].fbrStatus).toBe('SKIPPED');
  });

  it('skips FBR Credit Note when an unfiscalized OMS-IV sale is returned at an FBR-enabled outlet', async () => {
    const { service, postInvoiceMock, posReturns } = createHarness({
      fbrInvoiceNumber: null,
      fbrStatus: 'PENDING',
    });

    const res: any = await service.returnItems(
      'order-oms-1',
      [{ orderItemId: 'oi-1', itemId: 'item-1', quantity: 1 }],
      'Online return at store',
      'loc-store',
      { userId: 'user-1' },
    );

    expect(res.status).toBe(true);
    expect(postInvoiceMock).not.toHaveBeenCalled();
    expect(res.fbrCreditNoteNumber).toBeNull();
    expect(res.fbrStatus).toBe('SKIPPED');
    expect(posReturns[0].fbrStatus).toBe('SKIPPED');
  });

  it('sends FBR Credit Note (InvoiceType 3) when a fiscalized OMS-IV order is exchanged at an FBR-enabled outlet', async () => {
    const { service, postInvoiceMock, posReturns } = createHarness({
      fbrInvoiceNumber: '123456260000001',
      fbrStatus: 'SYNCED',
    });

    const res = await service.exchangeItems(
      'order-oms-1',
      [{ orderItemId: 'oi-1', itemId: 'item-1', quantity: 1 }],
      [{ itemId: 'item-2', quantity: 1, unitPrice: 2500 }],
      'Size exchange',
      'loc-store',
      { userId: 'user-1' },
    );

    expect(res.status).toBe(true);
    expect(postInvoiceMock).toHaveBeenCalledTimes(1);
    const [payload] = postInvoiceMock.mock.calls[0];
    expect(payload.InvoiceType).toBe(3);
    expect(payload.RefUSIN).toBe('SI-OMS26-00001');
    expect(posReturns[0].fbrCreditNoteNumber).toBe('FBR-CN-99999');
    expect(posReturns[0].fbrStatus).toBe('SYNCED');
  });

  it('does not block non-OMS store orders from FBR Credit Note sync', async () => {
    const { service, postInvoiceMock, posReturns } = createHarness({
      orderNumber: 'SI-SFD226-00001',
      locationId: 'loc-store',
      notes: null,
      fbrInvoiceNumber: null,
      fbrStatus: 'FAILED',
    });

    const res = await service.exchangeItems(
      'order-oms-1',
      [{ orderItemId: 'oi-1', itemId: 'item-1', quantity: 1 }],
      [{ itemId: 'item-2', quantity: 1, unitPrice: 2500 }],
      'Size exchange',
      'loc-store',
      { userId: 'user-1' },
    );

    expect(res.status).toBe(true);
    expect(postInvoiceMock).toHaveBeenCalledTimes(1);
    expect(posReturns[0].fbrCreditNoteNumber).toBe('FBR-CN-99999');
    expect(posReturns[0].fbrStatus).toBe('SYNCED');
  });
});
