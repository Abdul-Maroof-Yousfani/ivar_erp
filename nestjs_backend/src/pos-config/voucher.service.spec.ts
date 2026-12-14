import { VoucherService } from './voucher.service';

describe('VoucherService (two-code EXCHANGE + Free Shipping)', () => {
  function createVoucherServiceHarness() {
    const vouchers: any[] = [];
    const transactions: any[] = [];
    const redemptions: any[] = [];

    const prismaMock: any = {
      voucher: {
        create: jest.fn(async ({ data }: any) => {
          const row = {
            id: `v-${vouchers.length + 1}`,
            isDeleted: false,
            ...data,
          };
          vouchers.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const row = vouchers.find((v) => v.id === where.id);
          if (row) Object.assign(row, data);
          return row;
        }),
        findFirst: jest.fn(async ({ where }: any) =>
          vouchers.find((v) => v.id === where.id && !v.isDeleted) || null,
        ),
        findUnique: jest.fn(async ({ where }: any) =>
          vouchers.find((v) => v.id === where.id) || null,
        ),
      },
      voucherTransaction: {
        create: jest.fn(async ({ data }: any) => {
          transactions.push(data);
          return data;
        }),
      },
      voucherRedemption: {
        create: jest.fn(async ({ data }: any) => {
          redemptions.push(data);
          return data;
        }),
        findFirst: jest.fn(async ({ where }: any) =>
          redemptions.find((r) => r.voucherId === where.voucherId && r.orderId === where.orderId) || null,
        ),
      },
    };

    const activityLogsMock: any = { log: jest.fn(async () => {}) };
    const shopifyMock: any = {
      pushVoucherToShopify: jest.fn(async (v: any) => ({
        success: true,
        priceRuleId: v.freeShippingOnShopify ? 'gid://shopify/DiscountCodeNode/11' : '11',
        discountCodeId: 'dc-11',
        freeShippingCode: v.freeShippingCode,
        freeShippingRuleId: v.freeShippingOnShopify ? 'gid://shopify/DiscountCodeNode/12' : undefined,
      })),
      expirePriceRule: jest.fn(async () => true),
      expirePriceRuleByCode: jest.fn(async () => true),
      deletePriceRule: jest.fn(async () => true),
      updatePriceRuleExpiry: jest.fn(async () => true),
      updatePriceRuleValue: jest.fn(async () => true),
    };

    const service = new VoucherService(prismaMock, activityLogsMock, shopifyMock);
    return { service, prismaMock, shopifyMock, vouchers, transactions };
  }

  it('stores freeShippingOnShopify and FS-EXC code for OMS EXCHANGE vouchers while preserving GIFT/CREDIT behavior', async () => {
    const { service, shopifyMock, vouchers } = createVoucherServiceHarness();

    const excRes = await service.issueExchangeVoucher({
      faceValue: 1500,
      sourceOrderId: 'ord-1',
      issuedByLocationId: 'loc-oms',
      freeShippingOnShopify: true,
    });

    await new Promise((r) => setTimeout(r, 10));

    expect(excRes.status).toBe(true);
    expect(excRes.data!.freeShippingOnShopify).toBe(true);
    expect(excRes.data!.expiresAt).toBeUndefined();
    expect(excRes.data!.shopifyFreeShippingCode).toBe(`FS-${excRes.data!.code}`);
    expect(vouchers[0].shopifyFreeShippingRuleId).toBe('gid://shopify/DiscountCodeNode/12');
    expect(shopifyMock.pushVoucherToShopify).toHaveBeenCalledWith(
      expect.objectContaining({
        code: excRes.data!.code,
        freeShippingOnShopify: true,
        freeShippingCode: `FS-${excRes.data!.code}`,
        expiresAt: undefined,
      }),
    );

    // Normal EXCHANGE voucher has no expiry by default
    const normalExcRes = await service.issueExchangeVoucher({
      faceValue: 1000,
      sourceOrderId: 'ord-normal',
      issuedByLocationId: 'loc-1',
      freeShippingOnShopify: false,
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(normalExcRes.data!.freeShippingOnShopify).toBe(false);
    expect(normalExcRes.data!.expiresAt).toBeUndefined();

    // Normal GIFT voucher must NOT enable freeShippingOnShopify
    const giftRes = await service.issueVoucher({
      voucherType: 'GIFT',
      faceValue: 2000,
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(giftRes.data!.freeShippingOnShopify).toBe(false);
    expect(giftRes.data!.shopifyFreeShippingCode).toBeNull();
  });

  it('voids and updates expiry on both primary and paired free shipping Shopify rules', async () => {
    const { service, shopifyMock } = createVoucherServiceHarness();

    const issued = await service.issueExchangeVoucher({
      faceValue: 1500,
      sourceOrderId: 'ord-2',
      issuedByLocationId: 'loc-oms',
      freeShippingOnShopify: true,
    });
    await new Promise((r) => setTimeout(r, 10));

    await service.updateVoucherExpiry(issued.data!.id, '2027-02-01T00:00:00Z');
    await new Promise((r) => setTimeout(r, 10));
    expect(shopifyMock.updatePriceRuleExpiry).toHaveBeenCalledWith(
      'gid://shopify/DiscountCodeNode/11',
      expect.any(Date),
    );
    expect(shopifyMock.updatePriceRuleExpiry).toHaveBeenCalledWith(
      'gid://shopify/DiscountCodeNode/12',
      expect.any(Date),
    );

    await service.voidVoucher(issued.data!.id, 'Test void');
    await new Promise((r) => setTimeout(r, 10));
    expect(shopifyMock.deletePriceRule).toHaveBeenCalledWith('gid://shopify/DiscountCodeNode/11');
    expect(shopifyMock.deletePriceRule).toHaveBeenCalledWith('gid://shopify/DiscountCodeNode/12');
  });

  it('persists baseValue, bonusPercent, bonusAmount, and pushes uplifted faceValue to Shopify', async () => {
    const { service, shopifyMock, vouchers } = createVoucherServiceHarness();

    const res = await service.issueExchangeVoucher({
      faceValue: 9900,
      baseValue: 9000,
      bonusPercent: 10,
      bonusAmount: 900,
      bonusReason: 'Shopify first-order size exchange',
      bonusApprovedById: 'mgr-1',
      sourceOrderId: 'ord-bonus-1',
      issuedByLocationId: 'loc-1',
    });

    await new Promise((r) => setTimeout(r, 10));

    expect(res.status).toBe(true);
    expect(vouchers[0].faceValue).toBe(9900);
    expect(vouchers[0].remainingBalance).toBe(9900);
    expect(vouchers[0].baseValue).toBe(9000);
    expect(vouchers[0].bonusPercent).toBe(10);
    expect(vouchers[0].bonusAmount).toBe(900);
    expect(vouchers[0].bonusReason).toBe('Shopify first-order size exchange');
    expect(vouchers[0].bonusApprovedById).toBe('mgr-1');
    expect(shopifyMock.pushVoucherToShopify).toHaveBeenCalledWith(
      expect.objectContaining({
        code: res.data!.code,
        faceValue: 9900,
      }),
    );
  });
});
