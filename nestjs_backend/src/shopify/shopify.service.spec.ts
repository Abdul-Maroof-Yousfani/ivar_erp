import { ShopifyService } from './shopify.service';

describe('ShopifyService', () => {
  const originalEnv = { ...process.env };
  let fetchMock: jest.Mock;

  beforeEach(() => {
    process.env.SHOPIFY_SHOP_DOMAIN = 'test-store.myshopify.com';
    process.env.SHOPIFY_API_KEY = 'test-key';
    process.env.SHOPIFY_API_SECRET = 'test-secret';
    process.env.SHOPIFY_API_VERSION = '2026-10';
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  function mockTokenFetch() {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ access_token: 'shpat_test', expires_in: 3600 }),
    });
  }

  it('preserves REST PriceRule path for standard GIFT / CREDIT / normal EXCHANGE vouchers', async () => {
    const service = new ShopifyService();
    mockTokenFetch();
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: async () => ({ price_rule: { id: 101 } }),
    });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: async () => ({ discount_code: { id: 202 } }),
    });

    const res = await service.pushVoucherToShopify({
      id: 'v-1',
      code: 'EXC-NORMAL',
      voucherType: 'EXCHANGE',
      faceValue: 1500,
      freeShippingOnShopify: false,
    });

    expect(res).toEqual({
      success: true,
      priceRuleId: '101',
      discountCodeId: '202',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toContain('/price_rules.json');
    expect(fetchMock.mock.calls[2][0]).toContain('/price_rules/101/discount_codes.json');
  });

  it('creates paired GraphQL Basic + Free Shipping discounts with combinesWith when freeShippingOnShopify is true', async () => {
    const service = new ShopifyService();
    mockTokenFetch();
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          discountCodeBasicCreate: {
            codeDiscountNode: {
              id: 'gid://shopify/DiscountCodeNode/111',
              codeDiscount: {
                title: 'POS-VOUCHER-EXC-ABC123',
                codes: { nodes: [{ id: 'gid://shopify/DiscountRedeemCode/222', code: 'EXC-ABC123' }] },
              },
            },
            userErrors: [],
          },
        },
      }),
    });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          discountCodeFreeShippingCreate: {
            codeDiscountNode: {
              id: 'gid://shopify/DiscountCodeNode/333',
              codeDiscount: {
                title: 'POS-VOUCHER-FS-EXC-ABC123',
                codes: { nodes: [{ id: 'gid://shopify/DiscountRedeemCode/444', code: 'FS-EXC-ABC123' }] },
              },
            },
            userErrors: [],
          },
        },
      }),
    });

    const res = await service.pushVoucherToShopify({
      id: 'v-2',
      code: 'EXC-ABC123',
      voucherType: 'EXCHANGE',
      faceValue: 1500,
      freeShippingOnShopify: true,
      freeShippingCode: 'FS-EXC-ABC123',
    });

    expect(res).toEqual({
      success: true,
      priceRuleId: 'gid://shopify/DiscountCodeNode/111',
      discountCodeId: 'gid://shopify/DiscountRedeemCode/222',
      freeShippingCode: 'FS-EXC-ABC123',
      freeShippingRuleId: 'gid://shopify/DiscountCodeNode/333',
    });

    const basicPayload = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(basicPayload.variables.basicCodeDiscount.context).toEqual({ all: 'ALL' });
    expect(basicPayload.variables.basicCodeDiscount.combinesWith).toEqual({
      orderDiscounts: false,
      productDiscounts: false,
      shippingDiscounts: true,
    });

    const fsPayload = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(fsPayload.variables.freeShippingCodeDiscount.destination).toEqual({ all: true });
    expect(fsPayload.variables.freeShippingCodeDiscount.usageLimit).toBe(1);
    expect(fsPayload.variables.freeShippingCodeDiscount.combinesWith).toEqual({
      orderDiscounts: true,
      productDiscounts: true,
      shippingDiscounts: false,
    });
  });

  it('rolls back primary discount via delete (and falls back to deactivate if delete fails) when free shipping creation fails', async () => {
    const service = new ShopifyService();
    mockTokenFetch();
    // 1. Basic create succeeds
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          discountCodeBasicCreate: {
            codeDiscountNode: {
              id: 'gid://shopify/DiscountCodeNode/111',
              codeDiscount: { title: 'POS-VOUCHER-EXC-FAIL', codes: { nodes: [] } },
            },
            userErrors: [],
          },
        },
      }),
    });
    // 2. FreeShipping create fails
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          discountCodeFreeShippingCreate: {
            codeDiscountNode: null,
            userErrors: [{ field: ['code'], message: 'Code already taken' }],
          },
        },
      }),
    });
    // 3. Delete verify node
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          codeDiscountNode: {
            id: 'gid://shopify/DiscountCodeNode/111',
            codeDiscount: { __typename: 'DiscountCodeBasic', title: 'POS-VOUCHER-EXC-FAIL' },
          },
        },
      }),
    });
    // 4. Delete fails with userError
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          discountCodeDelete: { deletedCodeDiscountId: null, userErrors: [{ message: 'Temp error' }] },
        },
      }),
    });
    // 5. Fallback expire verify node
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          codeDiscountNode: {
            id: 'gid://shopify/DiscountCodeNode/111',
            codeDiscount: { __typename: 'DiscountCodeBasic', title: 'POS-VOUCHER-EXC-FAIL' },
          },
        },
      }),
    });
    // 6. Fallback deactivate succeeds
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          discountCodeDeactivate: {
            codeDiscountNode: { id: 'gid://shopify/DiscountCodeNode/111' },
            userErrors: [],
          },
        },
      }),
    });

    const res = await service.pushVoucherToShopify({
      id: 'v-3',
      code: 'EXC-FAIL',
      voucherType: 'EXCHANGE',
      faceValue: 1500,
      freeShippingOnShopify: true,
    });

    expect(res.success).toBe(false);
    expect(res.error).toContain('Code already taken');
    expect(res.partialOrphanedRuleId).toBeUndefined();
    const deactivateCall = fetchMock.mock.calls[6];
    expect(JSON.parse(deactivateCall[1].body).query).toContain('discountCodeDeactivate');
  });

  it('handles REST vs GraphQL expiry/deactivation and enforces POS-VOUCHER- safety guard on verify failure', async () => {
    const service = new ShopifyService();
    mockTokenFetch();
    // REST verify fails with 500 -> must abort, NOT expire
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
    expect(await service.expirePriceRule('999')).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // REST verify succeeds with non-voucher promo title -> must refuse
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ price_rule: { title: 'IVAR10' } }),
    });
    expect(await service.expirePriceRule('888')).toBe(false);

    // GraphQL expire succeeds for POS-VOUCHER-FS-*
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          codeDiscountNode: {
            id: 'gid://shopify/DiscountCodeNode/777',
            codeDiscount: { __typename: 'DiscountCodeFreeShipping', title: 'POS-VOUCHER-FS-EXC-1' },
          },
        },
      }),
    });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          discountCodeDeactivate: {
            codeDiscountNode: { id: 'gid://shopify/DiscountCodeNode/777' },
            userErrors: [],
          },
        },
      }),
    });
    expect(await service.expirePriceRule('gid://shopify/DiscountCodeNode/777')).toBe(true);

    // Safety guard blocks non-voucher promo code by code
    expect(await service.expirePriceRuleByCode('IVAR10')).toBe(false);
  });

  it('separates merchandise voucher discount from shipping discount in order breakdown', () => {
    const service = new ShopifyService();
    const payload = {
      discount_codes: [
        { code: 'EXC-TEST01', amount: '1000.00', type: 'fixed_amount' },
        { code: 'FS-EXC-TEST01', amount: '200.00', type: 'shipping' },
      ],
      discount_applications: [
        { code: 'EXC-TEST01', target_type: 'line_item', value: '1500.00' },
        { code: 'FS-EXC-TEST01', target_type: 'shipping_line', value: '100.0' },
      ],
    };

    const breakdown = service.extractOrderDiscountBreakdown(payload);
    expect(breakdown.merchandiseByCode).toEqual({ 'EXC-TEST01': 1000 });
    expect(breakdown.shippingByCode).toEqual({ 'FS-EXC-TEST01': 200 });
    expect(breakdown.totalMerchandiseDiscount).toBe(1000);
    expect(breakdown.totalShippingDiscount).toBe(200);
    expect(service.extractDiscountAmounts(payload)).toEqual({ 'EXC-TEST01': 1000 });
  });
});
