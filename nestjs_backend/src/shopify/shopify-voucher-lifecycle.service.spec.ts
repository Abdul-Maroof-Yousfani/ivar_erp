import { ShopifyVoucherLifecycleService } from './shopify-voucher-lifecycle.service';
import { ShopifyWebhookController } from './shopify-webhook.controller';
import { ShopifyService } from './shopify.service';

function createVoucherHarness(initialVouchers: any[] = []) {
  const vouchers = [...initialVouchers];
  const transactions: any[] = [];
  const redemptions: any[] = [];
  const salesOrders: any[] = [];

  const matchesOr = (row: any, orConds: any[]) =>
    orConds.some((cond) => {
      if (cond.notes?.contains) {
        return String(row.notes || '').includes(cond.notes.contains);
      }
      if (cond.description?.contains) {
        return String(row.description || '').includes(cond.description.contains);
      }
      if (cond.orderId !== undefined) {
        return row.orderId === cond.orderId;
      }
      if (cond.code?.equals) {
        return String(row.code || '').toLowerCase() === String(cond.code.equals).toLowerCase();
      }
      if (cond.shopifyFreeShippingCode?.equals) {
        return (
          String(row.shopifyFreeShippingCode || '').toLowerCase() ===
          String(cond.shopifyFreeShippingCode.equals).toLowerCase()
        );
      }
      return false;
    });

  const tx: any = {
    voucher: {
      findFirst: async ({ where }: any) => {
        return (
          vouchers.find((v) => {
            if (where.isDeleted !== undefined && v.isDeleted !== where.isDeleted) return false;
            if (where.voucherType && v.voucherType !== where.voucherType) return false;
            if (where.description?.contains && !String(v.description || '').includes(where.description.contains)) {
              return false;
            }
            if (where.code?.equals) {
              if (String(v.code).toLowerCase() !== String(where.code.equals).toLowerCase()) return false;
            } else if (where.code && v.code !== where.code) {
              return false;
            }
            if (where.OR && !matchesOr(v, where.OR)) return false;
            if (where.transactions?.some) {
              const someCond = where.transactions.some;
              const hasTx = transactions.some((t) => {
                if (t.voucherId !== v.id) return false;
                if (someCond.action && t.action !== someCond.action) return false;
                if (someCond.OR && !matchesOr(t, someCond.OR)) return false;
                return true;
              });
              if (!hasTx) return false;
            }
            return true;
          }) || null
        );
      },
      findUnique: async ({ where }: any) => vouchers.find((v) => v.id === where.id) || null,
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
        if (v) {
          Object.assign(v, data);
          if (data.remainingBalance !== undefined) v.remainingBalance = Number(data.remainingBalance);
          if (data.faceValue !== undefined) v.faceValue = Number(data.faceValue);
        }
        return v;
      },
      create: async ({ data }: any) => {
        const id = `v-${vouchers.length + 1}`;
        const row: any = {
          id,
          isDeleted: false,
          ...data,
          faceValue: Number(data.faceValue),
          remainingBalance: Number(data.remainingBalance),
        };
        delete row.transactions;
        vouchers.push(row);
        if (data.transactions?.create) {
          transactions.push({
            id: `tx-${transactions.length + 1}`,
            voucherId: id,
            ...data.transactions.create,
            amountUsed: Number(data.transactions.create.amountUsed ?? 0),
          });
        }
        return row;
      },
    },
    voucherTransaction: {
      findFirst: async ({ where }: any) =>
        transactions.find((t) => {
          if (where.voucherId && t.voucherId !== where.voucherId) return false;
          if (where.action?.in && !where.action.in.includes(t.action)) return false;
          if (typeof where.action === 'string' && t.action !== where.action) return false;
          if (where.OR && !matchesOr(t, where.OR)) return false;
          return true;
        }) || null,
      findMany: async ({ where }: any) =>
        transactions.filter((t) => {
          if (where.action?.in && !where.action.in.includes(t.action)) return false;
          if (where.OR && !matchesOr(t, where.OR)) return false;
          return true;
        }),
      create: async ({ data }: any) => {
        const row = {
          id: `tx-${transactions.length + 1}`,
          ...data,
          amountUsed: Number(data.amountUsed ?? 0),
        };
        transactions.push(row);
        return row;
      },
    },
    voucherRedemption: {
      findUnique: async ({ where }: any) =>
        redemptions.find(
          (r) =>
            r.voucherId === where.voucherId_orderId.voucherId &&
            r.orderId === where.voucherId_orderId.orderId,
        ) || null,
      upsert: async ({ where, update, create }: any) => {
        const existing = redemptions.find(
          (r) =>
            r.voucherId === where.voucherId_orderId.voucherId &&
            r.orderId === where.voucherId_orderId.orderId,
        );
        if (existing) {
          Object.assign(existing, { ...update, amountUsed: Number(update.amountUsed) });
          return existing;
        }
        const row = { ...create, amountUsed: Number(create.amountUsed) };
        redemptions.push(row);
        return row;
      },
    },
    salesOrder: {
      findUnique: async ({ where }: any) => salesOrders.find((o) => o.id === where.id) || null,
      update: async ({ where, data }: any) => {
        const o = salesOrders.find((x) => x.id === where.id);
        if (o) Object.assign(o, data);
        return o;
      },
    },
  };

  const prismaMock: any = {
    ...tx,
    $transaction: async (fn: any) => fn(tx),
  };

  const shopifyMock: any = {
    expirePriceRule: jest.fn(async () => true),
    expirePriceRuleByCode: jest.fn(async () => true),
    deletePriceRule: jest.fn(async () => true),
    reactivatePriceRule: jest.fn(async () => true),
    pushVoucherToShopify: jest.fn(async ({ code }: any) => ({
      success: true,
      priceRuleId: `pr-${code}`,
      discountCodeId: `dc-${code}`,
    })),
  };

  const lifecycle = new ShopifyVoucherLifecycleService(prismaMock, shopifyMock);
  return { lifecycle, prismaMock, shopifyMock, vouchers, transactions, redemptions };
}

describe('ShopifyVoucherLifecycleService & ShopifyWebhookController', () => {
  it('handles full redemption (PKR 1,500 merch + PKR 200 shipping) with zero CRD issued', async () => {
    const { lifecycle, shopifyMock, vouchers, transactions } = createVoucherHarness([
      {
        id: 'v-exc-1',
        code: 'EXC-FULL01',
        voucherType: 'EXCHANGE',
        faceValue: 1500,
        remainingBalance: 1500,
        isActive: true,
        isRedeemed: false,
        isDeleted: false,
        shopifyPriceRuleId: 'gid://shopify/DiscountCodeNode/101',
        shopifyFreeShippingCode: 'FS-EXC-FULL01',
        shopifyFreeShippingRuleId: 'gid://shopify/DiscountCodeNode/102',
      },
    ]);

    const res = await lifecycle.redeemOnlineOrderVouchers({
      discountCodes: ['EXC-FULL01', 'FS-EXC-FULL01'],
      merchandiseAmountsByCode: { 'EXC-FULL01': 1500 },
      shippingAmountsByCode: { 'FS-EXC-FULL01': 200 },
      shopifyOrderId: '9001',
      orderRef: '140001',
      source: 'SHOPIFY_WEBHOOK',
      topic: 'orders/paid',
    });

    expect(res.redeemedCodes).toEqual(['EXC-FULL01']);
    expect(res.createdCreditVouchers).toEqual([]);
    expect(vouchers.length).toBe(1);
    expect(vouchers[0].isRedeemed).toBe(true);
    expect(shopifyMock.expirePriceRule).toHaveBeenCalledWith('gid://shopify/DiscountCodeNode/101');
    expect(shopifyMock.expirePriceRule).toHaveBeenCalledWith('gid://shopify/DiscountCodeNode/102');
    expect(transactions[0].amountUsed).toBe(1500);
    expect(transactions[0].notes).toContain('Shipping discount (FS-EXC-FULL01): Rs 200');
  });

  it('partial redemption: PKR 1,500 voucher with PKR 1,000 merch + PKR 200 free delivery yields CRD PKR 500 (NOT 300)', async () => {
    const { lifecycle, shopifyMock, vouchers, transactions } = createVoucherHarness([
      {
        id: 'v-exc-2',
        code: 'EXC-PART01',
        voucherType: 'EXCHANGE',
        faceValue: 1500,
        remainingBalance: 1500,
        isActive: true,
        isRedeemed: false,
        isDeleted: false,
        shopifyPriceRuleId: 'gid://shopify/DiscountCodeNode/201',
        shopifyFreeShippingCode: 'FS-EXC-PART01',
        shopifyFreeShippingRuleId: 'gid://shopify/DiscountCodeNode/202',
      },
    ]);

    const realShopify = new ShopifyService();
    const webhookController = new ShopifyWebhookController(realShopify, lifecycle);
    const breakdown = realShopify.extractOrderDiscountBreakdown({
      id: 9002,
      name: '#140002',
      discount_codes: [
        { code: 'EXC-PART01', amount: '1000.00', type: 'fixed_amount' },
        { code: 'FS-EXC-PART01', amount: '200.00', type: 'shipping' },
      ],
    });
    expect(breakdown.merchandiseByCode).toEqual({ 'EXC-PART01': 1000 });
    expect(breakdown.shippingByCode).toEqual({ 'FS-EXC-PART01': 200 });

    await (webhookController as any).handleOrderWebhook(
      {
        id: 9002,
        name: '#140002',
        discount_codes: [
          { code: 'EXC-PART01', amount: '1000.00', type: 'fixed_amount' },
          { code: 'FS-EXC-PART01', amount: '200.00', type: 'shipping' },
        ],
      },
      'orders/paid',
    );

    expect(vouchers.length).toBe(2);
    const crd = vouchers.find((v) => v.voucherType === 'CREDIT');
    expect(crd).toBeDefined();
    expect(crd.faceValue).toBe(500);
    expect(crd.remainingBalance).toBe(500);
    expect(shopifyMock.pushVoucherToShopify).toHaveBeenCalledWith(
      expect.objectContaining({ code: crd.code, faceValue: 500, voucherType: 'CREDIT' }),
    );
    expect(transactions.find((t) => t.action === 'REDEEMED_ONLINE')?.amountUsed).toBe(1000);
  });

  it('handles only-one-code applied: EXC- only still deactivates FS-; FS- only preserves EXC- balance and audits', async () => {
    // 1. EXC- applied without FS-
    const h1 = createVoucherHarness([
      {
        id: 'v-1',
        code: 'EXC-ONLY1',
        voucherType: 'EXCHANGE',
        faceValue: 1500,
        remainingBalance: 1500,
        isActive: true,
        isRedeemed: false,
        isDeleted: false,
        shopifyPriceRuleId: 'gid://shopify/DiscountCodeNode/301',
        shopifyFreeShippingCode: 'FS-EXC-ONLY1',
        shopifyFreeShippingRuleId: 'gid://shopify/DiscountCodeNode/302',
      },
    ]);
    await h1.lifecycle.redeemOnlineOrderVouchers({
      discountCodes: ['EXC-ONLY1'],
      merchandiseAmountsByCode: { 'EXC-ONLY1': 1500 },
      shopifyOrderId: '9003',
      source: 'SHOPIFY_WEBHOOK',
    });
    expect(h1.shopifyMock.expirePriceRule).toHaveBeenCalledWith('gid://shopify/DiscountCodeNode/301');
    expect(h1.shopifyMock.expirePriceRule).toHaveBeenCalledWith('gid://shopify/DiscountCodeNode/302');

    // 2. FS- applied standalone on an unrelated order without EXC-
    const h2 = createVoucherHarness([
      {
        id: 'v-2',
        code: 'EXC-ALONE1',
        voucherType: 'EXCHANGE',
        faceValue: 1500,
        remainingBalance: 1500,
        isActive: true,
        isRedeemed: false,
        isDeleted: false,
        shopifyPriceRuleId: 'gid://shopify/DiscountCodeNode/401',
        shopifyFreeShippingCode: 'FS-EXC-ALONE1',
        shopifyFreeShippingRuleId: 'gid://shopify/DiscountCodeNode/402',
      },
    ]);
    const res = await h2.lifecycle.redeemOnlineOrderVouchers({
      discountCodes: ['FS-EXC-ALONE1'],
      shippingAmountsByCode: { 'FS-EXC-ALONE1': 200 },
      shopifyOrderId: '9004',
      source: 'SHOPIFY_WEBHOOK',
    });
    expect(res.standaloneFreeShippingCodes).toEqual(['FS-EXC-ALONE1']);
    expect(h2.vouchers[0].isActive).toBe(true);
    expect(h2.vouchers[0].isRedeemed).toBe(false);
    expect(h2.vouchers[0].remainingBalance).toBe(1500);
    expect(h2.shopifyMock.expirePriceRule).toHaveBeenCalledWith('gid://shopify/DiscountCodeNode/402');
    expect(h2.shopifyMock.expirePriceRule).not.toHaveBeenCalledWith('gid://shopify/DiscountCodeNode/401');
    expect(h2.transactions[0].action).toBe('FREE_SHIPPING_USED_STANDALONE');
  });

  it('prevents double redemption and duplicate CRD across concurrent orders/create + orders/paid + Courierify retries', async () => {
    const { lifecycle, vouchers } = createVoucherHarness([
      {
        id: 'v-race',
        code: 'EXC-RACE01',
        voucherType: 'EXCHANGE',
        faceValue: 1500,
        remainingBalance: 1500,
        isActive: true,
        isRedeemed: false,
        isDeleted: false,
        shopifyPriceRuleId: 'gid://shopify/DiscountCodeNode/501',
        shopifyFreeShippingCode: 'FS-EXC-RACE01',
        shopifyFreeShippingRuleId: 'gid://shopify/DiscountCodeNode/502',
      },
    ]);

    const [r1, r2, r3] = await Promise.all([
      lifecycle.redeemOnlineOrderVouchers({
        discountCodes: ['EXC-RACE01', 'FS-EXC-RACE01'],
        merchandiseAmountsByCode: { 'EXC-RACE01': 1000 },
        shippingAmountsByCode: { 'FS-EXC-RACE01': 200 },
        shopifyOrderId: '9005',
        orderRef: '140005',
        source: 'SHOPIFY_WEBHOOK',
        topic: 'orders/paid',
      }),
      lifecycle.redeemOnlineOrderVouchers({
        discountCodes: ['EXC-RACE01', 'FS-EXC-RACE01'],
        merchandiseAmountsByCode: { 'EXC-RACE01': 1000 },
        shippingAmountsByCode: { 'FS-EXC-RACE01': 200 },
        shopifyOrderId: '9005',
        orderRef: '140005',
        source: 'SHOPIFY_WEBHOOK',
        topic: 'orders/create',
      }),
      lifecycle.redeemOnlineOrderVouchers({
        discountCodes: ['EXC-RACE01', 'FS-EXC-RACE01'],
        merchandiseAmountsByCode: { 'EXC-RACE01': 1000 },
        shippingAmountsByCode: { 'FS-EXC-RACE01': 200 },
        orderRef: '140005',
        posOrderId: 'pos-9005',
        source: 'COURIERIFY',
      }),
    ]);

    const totalRedeemed = [r1, r2, r3].reduce((s, r) => s + r.redeemedCodes.length, 0);
    const totalCrds = vouchers.filter((v) => v.voucherType === 'CREDIT');
    expect(totalRedeemed).toBe(1);
    expect(totalCrds.length).toBe(1);
    expect(totalCrds[0].faceValue).toBe(500);
  });

  it('restores parent voucher and voids unused child CRD on order cancellation, but skips if CRD already redeemed', async () => {
    const h1 = createVoucherHarness([
      {
        id: 'v-c1',
        code: 'EXC-CANC01',
        voucherType: 'EXCHANGE',
        faceValue: 1500,
        remainingBalance: 1500,
        isActive: true,
        isRedeemed: false,
        isDeleted: false,
        expiresAt: new Date('2027-01-01T00:00:00Z'),
        shopifyPriceRuleId: 'gid://shopify/DiscountCodeNode/601',
        shopifyFreeShippingCode: 'FS-EXC-CANC01',
        shopifyFreeShippingRuleId: 'gid://shopify/DiscountCodeNode/602',
      },
    ]);

    await h1.lifecycle.redeemOnlineOrderVouchers({
      discountCodes: ['EXC-CANC01', 'FS-EXC-CANC01'],
      merchandiseAmountsByCode: { 'EXC-CANC01': 1000 },
      shippingAmountsByCode: { 'FS-EXC-CANC01': 200 },
      shopifyOrderId: '9006',
      orderRef: '140006',
      source: 'SHOPIFY_WEBHOOK',
    });

    const childCrd = h1.vouchers.find((v) => v.voucherType === 'CREDIT');
    expect(childCrd).toBeDefined();

    // Cancel order before child CRD is redeemed -> restores EXC- and voids CRD-
    const cancelRes = await h1.lifecycle.handleOnlineOrderCancelled({
      shopifyOrderId: '9006',
      orderRef: '140006',
      reason: 'Shopify orders/cancelled',
    });

    expect(cancelRes.restoredCodes).toEqual(['EXC-CANC01']);
    expect(h1.vouchers[0].isActive).toBe(true);
    expect(h1.vouchers[0].isRedeemed).toBe(false);
    expect(h1.vouchers[0].remainingBalance).toBe(1500);
    expect(childCrd.isDeleted).toBe(true);
    expect(childCrd.isActive).toBe(false);
    expect(h1.shopifyMock.deletePriceRule).toHaveBeenCalledWith(`pr-${childCrd.code}`);
    expect(h1.shopifyMock.reactivatePriceRule).toHaveBeenCalledWith(
      'gid://shopify/DiscountCodeNode/601',
      h1.vouchers[0].expiresAt,
    );
    expect(h1.shopifyMock.reactivatePriceRule).toHaveBeenCalledWith(
      'gid://shopify/DiscountCodeNode/602',
      h1.vouchers[0].expiresAt,
    );

    // Case 2: If child CRD was ALREADY redeemed, cancellation must NOT restore parent EXC-
    const h2 = createVoucherHarness([
      {
        id: 'v-c2',
        code: 'EXC-CANC02',
        voucherType: 'EXCHANGE',
        faceValue: 1500,
        remainingBalance: 1500,
        isActive: true,
        isRedeemed: false,
        isDeleted: false,
        shopifyPriceRuleId: 'gid://shopify/DiscountCodeNode/701',
        shopifyFreeShippingCode: 'FS-EXC-CANC02',
        shopifyFreeShippingRuleId: 'gid://shopify/DiscountCodeNode/702',
      },
    ]);
    await h2.lifecycle.redeemOnlineOrderVouchers({
      discountCodes: ['EXC-CANC02', 'FS-EXC-CANC02'],
      merchandiseAmountsByCode: { 'EXC-CANC02': 1000 },
      shopifyOrderId: '9007',
      source: 'SHOPIFY_WEBHOOK',
    });
    const usedCrd = h2.vouchers.find((v) => v.voucherType === 'CREDIT');
    usedCrd.isRedeemed = true;
    usedCrd.isActive = false;

    const skipRes = await h2.lifecycle.handleOnlineOrderCancelled({
      shopifyOrderId: '9007',
      reason: 'Shopify orders/cancelled',
    });
    expect(skipRes.skippedCodes).toEqual(['EXC-CANC02']);
    expect(h2.vouchers[0].isRedeemed).toBe(true);
  });
});
