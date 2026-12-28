import { FbrService } from './fbr.service';
import { PosSalesService } from './pos-sales.service';

describe('PosSalesService Cashier Resolution', () => {
  function createHarness() {
    const users = [
      {
        id: 'user-ali',
        firstName: 'Ali',
        lastName: 'Ahmed',
        email: 'ali@example.com',
        employeeId: 'emp-ali',
      },
      {
        id: 'user-zaheer',
        firstName: 'Zaheer',
        lastName: 'User',
        email: 'zaheer@example.com',
        employeeId: 'emp-zaheer',
      },
    ];

    const employees = [
      {
        id: 'emp-ali',
        employeeName: 'Ali Ahmed',
        employeeId: 'EMP-001',
        userId: 'user-ali',
      },
      {
        id: 'emp-zaheer',
        employeeName: 'M Zaheer Khan',
        employeeId: 'EMP-002',
        userId: null, // Linked only via User.employeeId
      },
      {
        id: 'emp-no-user',
        employeeName: 'Bilal Raza',
        employeeId: 'EMP-003',
        userId: null,
      },
    ];

    let storedOrder: any = null;

    const txMock: any = {
      location: {
        findUnique: jest.fn(async () => ({
          id: 'loc-1',
          name: 'Bukhari Commercial',
          shortCode: 'BC',
          fbrEnabled: false,
          fbrNtn: null,
        })),
      },
      warehouse: {
        findFirst: jest.fn(async () => ({
          id: 'wh-1',
          isActive: true,
          isDeleted: false,
        })),
      },
      item: {
        findMany: jest.fn(async () => [
          {
            id: 'item-1',
            sku: 'SKU-1',
            description: 'Test Item',
            hsCodeStr: null,
            hsCode: null,
            taxRate1: 18,
            discountRate: 0,
          },
        ]),
      },
      salesOrder: {
        findFirst: jest.fn(async () => null),
        findUnique: jest.fn(async () => null),
        create: jest.fn(async ({ data }: any) => {
          storedOrder = {
            id: 'order-1',
            ...data,
            createdAt: new Date('2026-12-24T10:00:00Z'),
            items: [
              {
                id: 'oi-1',
                itemId: 'item-1',
                quantity: 1,
                unitPrice: 3850,
                discountPercent: 0,
                discountAmount: 0,
                taxPercent: 18,
                taxAmount: 587,
                lineTotal: 3850,
                item: {
                  description: 'Test Item',
                  sku: 'SKU-1',
                  barCode: 'SKU-1',
                  size: { name: 'SMALL' },
                  color: { name: 'BROWN' },
                },
              },
            ],
            promo: null,
            coupon: null,
            alliance: null,
            merchant: null,
            customer: null,
            voucherRedemptions: [],
          };
          return storedOrder;
        }),
      },
      inventoryItem: {
        findFirst: jest.fn(async () => ({ id: 'inv-1', quantity: 10 })),
        update: jest.fn(async () => ({})),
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
      employee: {
        findMany: jest.fn(async ({ where }: any) => {
          const orList = where?.OR || [];
          return employees.filter((e) =>
            orList.some(
              (cond: any) =>
                (cond.userId?.in && cond.userId.in.includes(e.userId)) ||
                (cond.id?.in && cond.id.in.includes(e.id)),
            ),
          );
        }),
      },
      salesOrder: {
        findUnique: jest.fn(async ({ where }: any) =>
          storedOrder && where?.id === storedOrder.id ? storedOrder : null,
        ),
        findMany: jest.fn(async () => (storedOrder ? [storedOrder] : [])),
        count: jest.fn(async () => (storedOrder ? 1 : 0)),
      },
      stockLedger: {
        findMany: jest.fn(async () => []),
      },
      posClaim: {
        findMany: jest.fn(async () => []),
      },
      voucher: {
        findMany: jest.fn(async () => []),
      },
    };

    const prismaMasterMock: any = {
      user: {
        findMany: jest.fn(async ({ where }: any) => {
          const ids = where?.id?.in || [];
          return users.filter((u) => ids.includes(u.id));
        }),
      },
      role: {
        findUnique: jest.fn(async () => ({
          id: 'role-1',
          name: 'POS Cashier',
          permissions: [],
        })),
      },
    };

    const fbrService = new FbrService();
    const service = new PosSalesService(
      prismaMock,
      prismaMasterMock,
      { createEntry: jest.fn(async () => ({})) } as any,
      fbrService,
      { log: jest.fn(async () => {}) } as any,
      {} as any,
      {} as any,
      {} as any,
      { emit: jest.fn() } as any,
      { get: jest.fn() } as any,
    );

    return {
      service,
      setStoredOrder: (o: any) => {
        storedOrder = o;
      },
    };
  }

  it('returns selected cashier on createOrder even when logged-in user is different, and matches getOrder & listOrders', async () => {
    const { service } = createHarness();

    const created: any = await service.createOrder(
      {
        locationId: 'loc-1',
        cashierUserId: 'user-zaheer',
        tenders: [{ method: 'cash', amount: 3850 }],
        items: [{ itemId: 'item-1', quantity: 1, unitPrice: 3850, taxPercent: 18 }],
      },
      'user-zaheer',
      { userId: 'user-ali' },
    );

    expect(created.status).toBe(true);
    expect(created.data.cashier).toEqual({
      name: 'M Zaheer Khan',
      empCode: 'EMP-002',
      email: 'zaheer@example.com',
    });

    const fetched: any = await service.getOrder('order-1');
    expect(fetched.status).toBe(true);
    expect(fetched.data.cashier).toEqual(created.data.cashier);

    const listed: any = await service.listOrders({ id: 'user-ali', roleId: 'role-1' });
    expect(listed.status).toBe(true);
    expect(listed.data[0].cashier).toEqual(created.data.cashier);
  });

  it('resolves cashier when cashierUserId is an employee id without a linked user and on retryFbrSync', async () => {
    const { service, setStoredOrder } = createHarness();

    setStoredOrder({
      id: 'order-2',
      orderNumber: 'SI-BC26-02948',
      locationId: 'loc-1',
      cashierUserId: 'emp-no-user',
      fbrInvoiceNumber: 'FBR-123',
      fbrStatus: 'SYNCED',
      isRedFlagged: false,
      items: [],
      voucherRedemptions: [],
    });

    const fetched: any = await service.getOrder('order-2');
    expect(fetched.data.cashier).toEqual({
      name: 'Bilal Raza',
      empCode: 'EMP-003',
      email: null,
    });

    const retried: any = await service.retryFbrSync('order-2');
    expect(retried.status).toBe(true);
    expect(retried.data.cashier).toEqual({
      name: 'Bilal Raza',
      empCode: 'EMP-003',
      email: null,
    });
  });
});
