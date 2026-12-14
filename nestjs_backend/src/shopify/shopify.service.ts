import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';

@Injectable()
export class ShopifyService {
  private readonly logger = new Logger(ShopifyService.name);
  private readonly shopDomain = process.env.SHOPIFY_SHOP_DOMAIN || '';
  private readonly clientId = process.env.SHOPIFY_API_KEY || '';
  private readonly clientSecret = process.env.SHOPIFY_API_SECRET || '';
  private readonly apiVersion = process.env.SHOPIFY_API_VERSION || '2026-10';
  private readonly webhookSecret = process.env.SHOPIFY_WEBHOOK_SECRET || '';
  private readonly SYNCABLE_TYPES = ['EXCHANGE', 'GIFT', 'CREDIT'];

  private cachedAccessToken: string | null = null;
  private tokenExpiresAt: number | null = null;

  private get baseUrl(): string {
    return 'https://' + this.shopDomain + '/admin/api/' + this.apiVersion;
  }

  // Fetch access token via client_credentials grant
  private async getAccessToken(): Promise<string> {
    // Return cached token if valid (with 1 min buffer)
    if (this.cachedAccessToken && this.tokenExpiresAt && Date.now() < this.tokenExpiresAt - 60000) {
      return this.cachedAccessToken;
    }

    if (!this.clientId || !this.clientSecret || !this.shopDomain) {
      throw new Error('Missing Shopify API credentials in environment.');
    }

    const tokenUrl = 'https://' + this.shopDomain + '/admin/oauth/access_token';
    const params = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });

    const response = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    if (!response.ok) {
      const err = await response.text();
      this.logger.error('[Shopify] Failed to fetch access token: ' + err);
      throw new Error('Failed to authenticate with Shopify: ' + err);
    }

    const data: any = await response.json();
    this.cachedAccessToken = data.access_token;
    // Default to 24h if expires_in is somehow missing
    const expiresInSec = data.expires_in || 86400; 
    this.tokenExpiresAt = Date.now() + (expiresInSec * 1000);

    this.logger.log('[Shopify] Successfully fetched new client_credentials access token.');
    return this.cachedAccessToken!;
  }

  verifyWebhookHmac(rawBody: string | Buffer, hmacHeader: string): boolean {
    if (!this.webhookSecret || !hmacHeader) return false;
    const bodyStr = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
    const computed = crypto.createHmac('sha256', this.webhookSecret).update(bodyStr, 'utf8').digest('base64');
    try { return crypto.timingSafeEqual(Buffer.from(computed), Buffer.from(hmacHeader)); }
    catch { return false; }
  }

  private isGid(id?: string | null): boolean {
    return Boolean(id && id.startsWith('gid://'));
  }

  private async graphql<T = any>(
    query: string,
    variables?: Record<string, any>,
  ): Promise<T> {
    const token = await this.getAccessToken();
    const res = await fetch(`${this.baseUrl}/graphql.json`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Access-Token': token,
      },
      body: JSON.stringify({ query, variables }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Shopify GraphQL HTTP ${res.status}: ${errText}`);
    }

    const json: any = await res.json();
    if (Array.isArray(json.errors) && json.errors.length > 0) {
      throw new Error(
        `Shopify GraphQL errors: ${json.errors.map((e: any) => e.message).join('; ')}`,
      );
    }
    return json.data as T;
  }

  private async verifyGraphqlDiscountNode(discountNodeId: string): Promise<{
    found: boolean;
    title: string;
    typename?: string;
  }> {
    const data = await this.graphql<{
      codeDiscountNode: {
        id: string;
        codeDiscount: { __typename: string; title?: string } | null;
      } | null;
    }>(
      `query getCodeDiscountNode($id: ID!) {
        codeDiscountNode(id: $id) {
          id
          codeDiscount {
            __typename
            ... on DiscountCodeBasic { title }
            ... on DiscountCodeFreeShipping { title }
          }
        }
      }`,
      { id: discountNodeId },
    );

    if (!data?.codeDiscountNode?.codeDiscount) {
      return { found: false, title: '' };
    }
    return {
      found: true,
      title: String(data.codeDiscountNode.codeDiscount.title || ''),
      typename: data.codeDiscountNode.codeDiscount.__typename,
    };
  }

  private normalizeEndsAt(expiresAt?: Date | string | null): string | undefined {
    if (!expiresAt) return undefined;
    const d =
      expiresAt instanceof Date
        ? new Date(expiresAt.getTime())
        : new Date(expiresAt);
    if (isNaN(d.getTime())) return undefined;
    if (
      d.getUTCHours() === 0 &&
      d.getUTCMinutes() === 0 &&
      d.getUTCSeconds() === 0
    ) {
      d.setUTCHours(23, 59, 59, 999);
    }
    return d.toISOString();
  }

  async pushVoucherToShopify(voucher: {
    id: string;
    code: string;
    voucherType: string;
    faceValue: number;
    expiresAt?: Date | null;
    freeShippingOnShopify?: boolean;
    freeShippingCode?: string | null;
  }): Promise<{
    success: boolean;
    priceRuleId?: string;
    discountCodeId?: string;
    freeShippingCode?: string;
    freeShippingRuleId?: string;
    partialOrphanedRuleId?: string;
    error?: string;
  }> {
    if (!this.SYNCABLE_TYPES.includes(voucher.voucherType)) return { success: false, error: 'NOT_SYNCABLE_TYPE' };
    if (!this.shopDomain) {
      this.logger.warn('[Shopify] Missing shop domain - skipping push');
      return { success: false, error: 'MISSING_CREDENTIALS' };
    }
    try {
      const endsAt = this.normalizeEndsAt(voucher.expiresAt);

      // When Free Shipping on Shopify is enabled, use Shopify GraphQL API so the fixed-amount
      // voucher and its paired Free Shipping code have combinesWith configured to stack together.
      if (voucher.freeShippingOnShopify) {
        const startsAt = new Date().toISOString();
        const fsCode = (voucher.freeShippingCode || `FS-${voucher.code}`)
          .trim()
          .toUpperCase();

        const basicMutation = `mutation discountCodeBasicCreate($basicCodeDiscount: DiscountCodeBasicInput!) {
          discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) {
            codeDiscountNode {
              id
              codeDiscount {
                ... on DiscountCodeBasic {
                  title
                  codes(first: 1) {
                    nodes { id code }
                  }
                }
              }
            }
            userErrors { field message }
          }
        }`;

        const basicData = await this.graphql<any>(basicMutation, {
          basicCodeDiscount: {
            title: 'POS-VOUCHER-' + voucher.code,
            code: voucher.code,
            startsAt,
            ...(endsAt ? { endsAt } : {}),
            context: { all: 'ALL' },
            customerGets: {
              value: {
                discountAmount: {
                  amount: voucher.faceValue.toFixed(2),
                  appliesOnEachItem: false,
                },
              },
              items: { all: true },
            },
            appliesOncePerCustomer: false,
            combinesWith: {
              orderDiscounts: false,
              productDiscounts: false,
              shippingDiscounts: true,
            },
          },
        });

        const basicResult = basicData?.discountCodeBasicCreate;
        if (basicResult?.userErrors?.length) {
          const msg = basicResult.userErrors
            .map((e: any) => e.message)
            .join('; ');
          this.logger.error(
            `[Shopify] GraphQL discountCodeBasicCreate failed for ${voucher.code}: ${msg}`,
          );
          return { success: false, error: msg };
        }

        const primaryNode = basicResult?.codeDiscountNode;
        const priceRuleId = String(primaryNode?.id || '');
        const discountCodeId = String(
          primaryNode?.codeDiscount?.codes?.nodes?.[0]?.id || priceRuleId,
        );
        if (!priceRuleId) {
          return {
            success: false,
            error: 'Missing codeDiscountNode.id from discountCodeBasicCreate',
          };
        }
        this.logger.log(
          `[Shopify] GraphQL DiscountCodeBasic created: ${priceRuleId} for ${voucher.code} (combinesWith shippingDiscounts=true)`,
        );

        const fsMutation = `mutation discountCodeFreeShippingCreate($freeShippingCodeDiscount: DiscountCodeFreeShippingInput!) {
          discountCodeFreeShippingCreate(freeShippingCodeDiscount: $freeShippingCodeDiscount) {
            codeDiscountNode {
              id
              codeDiscount {
                ... on DiscountCodeFreeShipping {
                  title
                  codes(first: 1) {
                    nodes { id code }
                  }
                }
              }
            }
            userErrors { field message }
          }
        }`;

        const fsData = await this.graphql<any>(fsMutation, {
          freeShippingCodeDiscount: {
            title: 'POS-VOUCHER-FS-' + voucher.code,
            code: fsCode,
            startsAt,
            ...(endsAt ? { endsAt } : {}),
            context: { all: 'ALL' },
            destination: { all: true },
            appliesOncePerCustomer: false,
            usageLimit: 1,
            combinesWith: {
              orderDiscounts: true,
              productDiscounts: true,
              shippingDiscounts: false,
            },
          },
        });

        const fsResult = fsData?.discountCodeFreeShippingCreate;
        if (fsResult?.userErrors?.length) {
          const msg = fsResult.userErrors
            .map((e: any) => e.message)
            .join('; ');
          this.logger.error(
            `[Shopify] GraphQL discountCodeFreeShippingCreate failed for ${fsCode}: ${msg}`,
          );
          let cleanedUp = await this.deletePriceRule(priceRuleId).catch(() => false);
          if (!cleanedUp) {
            this.logger.warn(
              `[Shopify] Rollback delete failed for ${priceRuleId}, falling back to deactivate`,
            );
            cleanedUp = await this.expirePriceRule(priceRuleId).catch(() => false);
          }
          return {
            success: false,
            error: msg,
            ...(cleanedUp ? {} : { partialOrphanedRuleId: priceRuleId }),
          };
        }

        const freeShippingRuleId = String(fsResult?.codeDiscountNode?.id || '');
        this.logger.log(
          `[Shopify] GraphQL FreeShipping Discount created: ${freeShippingRuleId} (${fsCode}) for ${voucher.code}`,
        );

        return {
          success: true,
          priceRuleId,
          discountCodeId,
          freeShippingCode: fsCode,
          freeShippingRuleId,
        };
      }

      const token = await this.getAccessToken();

      const priceRuleRes = await fetch(this.baseUrl + '/price_rules.json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
        body: JSON.stringify({
          price_rule: {
            title: 'POS-VOUCHER-' + voucher.code,
            value_type: 'fixed_amount',
            value: '-' + voucher.faceValue.toFixed(2),
            customer_selection: 'all',
            target_type: 'line_item',
            target_selection: 'all',
            allocation_method: 'across',
            starts_at: new Date().toISOString(),
            ...(endsAt ? { ends_at: endsAt } : {}),
            usage_limit: null,
            once_per_customer: false,
          },
        }),
      });
      if (!priceRuleRes.ok) {
        const errText = await priceRuleRes.text();
        this.logger.error('[Shopify] PriceRule failed for ' + voucher.code + ': ' + errText);
        return { success: false, error: 'PriceRule failed: ' + errText };
      }
      const priceRuleData: any = await priceRuleRes.json();
      const priceRuleId = String(priceRuleData.price_rule.id);
      this.logger.log('[Shopify] PriceRule created: ' + priceRuleId + ' for ' + voucher.code);

      const discountCodeRes = await fetch(
        this.baseUrl + '/price_rules/' + priceRuleId + '/discount_codes.json',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
          body: JSON.stringify({ discount_code: { code: voucher.code } }),
        },
      );
      if (!discountCodeRes.ok) {
        const errText = await discountCodeRes.text();
        this.logger.error('[Shopify] DiscountCode failed for ' + voucher.code + ': ' + errText);
        await this.deletePriceRule(priceRuleId).catch(() => {});
        return { success: false, error: 'DiscountCode failed: ' + errText };
      }
      const discountCodeData: any = await discountCodeRes.json();
      const discountCodeId = String(discountCodeData.discount_code.id);
      this.logger.log('[Shopify] DiscountCode created: ' + discountCodeId + ' for ' + voucher.code);
      return { success: true, priceRuleId, discountCodeId };
    } catch (err: any) {
      this.logger.error('[Shopify] Unexpected error for ' + voucher.code + ': ' + err.message, err.stack);
      return { success: false, error: err.message };
    }
  }

  async deletePriceRule(priceRuleId: string): Promise<boolean> {
    if (!priceRuleId || !this.shopDomain) return false;
    try {
      if (this.isGid(priceRuleId)) {
        const info = await this.verifyGraphqlDiscountNode(priceRuleId);
        if (!info.found) return true;
        if (!info.title.startsWith('POS-VOUCHER-')) {
          this.logger.warn(
            `[Shopify Safety Guard] Refusing to delete GraphQL discount ${priceRuleId} ("${info.title}"): title does NOT start with "POS-VOUCHER-".`,
          );
          return false;
        }
        const res = await this.graphql<any>(
          `mutation discountCodeDelete($id: ID!) {
            discountCodeDelete(id: $id) {
              deletedCodeDiscountId
              userErrors { field message }
            }
          }`,
          { id: priceRuleId },
        );
        const errs = res?.discountCodeDelete?.userErrors;
        if (errs?.length) {
          this.logger.error(`[Shopify] GraphQL discountCodeDelete error for ${priceRuleId}: ${errs.map((e: any) => e.message).join('; ')}`);
          return false;
        }
        this.logger.log(`[Shopify] GraphQL discount ${priceRuleId} deleted`);
        return true;
      }

      const token = await this.getAccessToken();

      // SAFETY GUARD: Check PriceRule title on Shopify before deleting.
      // Must start with POS-VOUCHER- to guarantee we NEVER delete store promotional discounts.
      const verifyRes = await fetch(`${this.baseUrl}/price_rules/${priceRuleId}.json`, {
        headers: { 'X-Shopify-Access-Token': token },
      });
      if (verifyRes.status === 404) {
        return true;
      }
      if (!verifyRes.ok) {
        this.logger.warn(
          `[Shopify Safety Guard] Could not verify PriceRule ${priceRuleId} before delete (status ${verifyRes.status}) — aborting delete`,
        );
        return false;
      }
      const verifyData: any = await verifyRes.json();
      const prTitle = String(verifyData?.price_rule?.title || '');
      if (!prTitle.startsWith('POS-VOUCHER-')) {
        this.logger.warn(
          `[Shopify Safety Guard] Refusing to delete PriceRule ${priceRuleId} ("${prTitle}"): title does NOT start with "POS-VOUCHER-". Protecting store promo discounts!`,
        );
        return false;
      }

      const res = await fetch(this.baseUrl + '/price_rules/' + priceRuleId + '.json', {
        method: 'DELETE',
        headers: { 'X-Shopify-Access-Token': token },
      });
      this.logger.log('[Shopify] PriceRule ' + priceRuleId + ' deleted (status: ' + res.status + ')');
      return res.ok || res.status === 404;
    } catch (err: any) {
      this.logger.error('[Shopify] Failed to delete PriceRule ' + priceRuleId + ': ' + err.message);
      return false;
    }
  }

  async deletePriceRuleByCode(code: string): Promise<boolean> {
    if (!code || !this.shopDomain) return false;

    // SAFETY GUARD: Only allow deleting POS-issued vouchers with known prefixes
    const voucherPrefixRegex = /^(FS-)?(GFT|EXC|CRD|CRP|OGT|RFD|SHP)-/i;
    const cleanCode = code.trim().toUpperCase();
    if (!voucherPrefixRegex.test(cleanCode)) {
      this.logger.warn(
        `[Shopify Safety Guard] Refusing to delete non-voucher code "${cleanCode}". General promotional discounts must remain untouched!`,
      );
      return false;
    }

    try {
      const token = await this.getAccessToken();

      // Method 1: Lookup via discount_codes lookup endpoint
      try {
        const lookupRes = await fetch(
          `${this.baseUrl}/discount_codes/lookup.json?code=${encodeURIComponent(cleanCode)}`,
          {
            headers: { 'X-Shopify-Access-Token': token },
            redirect: 'manual',
          },
        );

        const location = lookupRes.headers.get('location');
        if (location) {
          const match = location.match(/\/price_rules\/(\d+)/);
          if (match && match[1]) {
            this.logger.log(`[Shopify] Found PriceRule ${match[1]} for discount code ${cleanCode} via lookup`);
            return await this.deletePriceRule(match[1]);
          }
        }
      } catch (lookupErr: any) {
        this.logger.debug(`[Shopify] Discount lookup error: ${lookupErr.message}`);
      }

      // Method 2: GraphQL lookup by code (works for both basic & free shipping discounts)
      try {
        const gqlData = await this.graphql<{
          codeDiscountNodeByCode: { id: string } | null;
        }>(
          `query getByCode($code: String!) {
            codeDiscountNodeByCode(code: $code) { id }
          }`,
          { code: cleanCode },
        );
        if (gqlData?.codeDiscountNodeByCode?.id) {
          return await this.deletePriceRule(gqlData.codeDiscountNodeByCode.id);
        }
      } catch (gqlErr: any) {
        this.logger.debug(`[Shopify] GraphQL discount lookup error: ${gqlErr.message}`);
      }

      // Method 3: Search recent price rules by exact title POS-VOUCHER-<code>
      const res = await fetch(`${this.baseUrl}/price_rules.json?limit=50`, {
        headers: { 'X-Shopify-Access-Token': token },
      });
      if (res.ok) {
        const data: any = await res.json();
        const priceRules: any[] = data.price_rules || [];
        const target = priceRules.find(
          (pr: any) => pr.title === `POS-VOUCHER-${cleanCode}`,
        );
        if (target) {
          this.logger.log(`[Shopify] Found PriceRule ${target.id} (${target.title}) for code ${cleanCode}`);
          return await this.deletePriceRule(String(target.id));
        }
      }

      return false;
    } catch (err: any) {
      this.logger.error(`[Shopify] Failed to delete PriceRule by code ${code}: ${err.message}`);
      return false;
    }
  }

  async expirePriceRule(priceRuleId: string): Promise<boolean> {
    if (!priceRuleId || !this.shopDomain) return false;
    try {
      if (this.isGid(priceRuleId)) {
        const info = await this.verifyGraphqlDiscountNode(priceRuleId);
        if (!info.found) return true;
        if (!info.title.startsWith('POS-VOUCHER-')) {
          this.logger.warn(
            `[Shopify Safety Guard] Refusing to expire GraphQL discount ${priceRuleId} ("${info.title}"): title does NOT start with "POS-VOUCHER-".`,
          );
          return false;
        }
        const res = await this.graphql<any>(
          `mutation discountCodeDeactivate($id: ID!) {
            discountCodeDeactivate(id: $id) {
              codeDiscountNode { id }
              userErrors { field message }
            }
          }`,
          { id: priceRuleId },
        );
        const errs = res?.discountCodeDeactivate?.userErrors;
        if (errs?.length) {
          this.logger.error(`[Shopify] GraphQL discountCodeDeactivate error for ${priceRuleId}: ${errs.map((e: any) => e.message).join('; ')}`);
          return false;
        }
        this.logger.log(`[Shopify] GraphQL discount ${priceRuleId} deactivated`);
        return true;
      }

      const token = await this.getAccessToken();

      // SAFETY GUARD: Check PriceRule title on Shopify before expiring.
      // Must start with POS-VOUCHER- to guarantee we NEVER touch store promotional discounts (e.g. IVAR10).
      const verifyRes = await fetch(`${this.baseUrl}/price_rules/${priceRuleId}.json`, {
        headers: { 'X-Shopify-Access-Token': token },
      });
      if (verifyRes.status === 404) {
        return true;
      }
      if (!verifyRes.ok) {
        this.logger.warn(
          `[Shopify Safety Guard] Could not verify PriceRule ${priceRuleId} before expire (status ${verifyRes.status}) — aborting expire`,
        );
        return false;
      }
      const verifyData: any = await verifyRes.json();
      const prTitle = String(verifyData?.price_rule?.title || '');
      if (!prTitle.startsWith('POS-VOUCHER-')) {
        this.logger.warn(
          `[Shopify Safety Guard] Refusing to expire PriceRule ${priceRuleId} ("${prTitle}"): title does NOT start with "POS-VOUCHER-". Protecting store promo discounts!`,
        );
        return false;
      }

      const res = await fetch(`${this.baseUrl}/price_rules/${priceRuleId}.json`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Shopify-Access-Token': token,
        },
        body: JSON.stringify({
          price_rule: {
            id: Number(priceRuleId),
            ends_at: new Date().toISOString(),
          },
        }),
      });

      if (!res.ok) {
        const err = await res.text();
        this.logger.error(`[Shopify] Failed to expire PriceRule ${priceRuleId}: ${err}`);
        return false;
      }

      this.logger.log(`[Shopify] PriceRule ${priceRuleId} marked as EXPIRED (ends_at set)`);
      return true;
    } catch (err: any) {
      this.logger.error(`[Shopify] Error expiring PriceRule ${priceRuleId}: ${err.message}`);
      return false;
    }
  }

  async expirePriceRuleByCode(code: string): Promise<boolean> {
    if (!code || !this.shopDomain) return false;

    // SAFETY GUARD: Only allow expiring POS-issued vouchers with known prefixes
    const voucherPrefixRegex = /^(FS-)?(GFT|EXC|CRD|CRP|OGT|RFD|SHP)-/i;
    const cleanCode = code.trim().toUpperCase();
    if (!voucherPrefixRegex.test(cleanCode)) {
      this.logger.warn(
        `[Shopify Safety Guard] Refusing to expire non-voucher code "${cleanCode}". General promotional discounts must remain untouched!`,
      );
      return false;
    }

    try {
      const token = await this.getAccessToken();

      // Method 1: Lookup via discount_codes lookup endpoint
      try {
        const lookupRes = await fetch(
          `${this.baseUrl}/discount_codes/lookup.json?code=${encodeURIComponent(cleanCode)}`,
          {
            headers: { 'X-Shopify-Access-Token': token },
            redirect: 'manual',
          },
        );

        const location = lookupRes.headers.get('location');
        if (location) {
          const match = location.match(/\/price_rules\/(\d+)/);
          if (match && match[1]) {
            this.logger.log(`[Shopify] Found PriceRule ${match[1]} for voucher code ${cleanCode} via lookup. Expiring it.`);
            return await this.expirePriceRule(match[1]);
          }
        }
      } catch (lookupErr: any) {
        this.logger.debug(`[Shopify] Discount lookup error: ${lookupErr.message}`);
      }

      // Method 2: GraphQL lookup by code
      try {
        const gqlData = await this.graphql<{
          codeDiscountNodeByCode: { id: string } | null;
        }>(
          `query getByCode($code: String!) {
            codeDiscountNodeByCode(code: $code) { id }
          }`,
          { code: cleanCode },
        );
        if (gqlData?.codeDiscountNodeByCode?.id) {
          return await this.expirePriceRule(gqlData.codeDiscountNodeByCode.id);
        }
      } catch (gqlErr: any) {
        this.logger.debug(`[Shopify] GraphQL discount lookup error: ${gqlErr.message}`);
      }

      // Method 3: Search recent price rules by exact title POS-VOUCHER-<code>
      const res = await fetch(`${this.baseUrl}/price_rules.json?limit=50`, {
        headers: { 'X-Shopify-Access-Token': token },
      });
      if (res.ok) {
        const data: any = await res.json();
        const priceRules: any[] = data.price_rules || [];
        const target = priceRules.find(
          (pr: any) => pr.title === `POS-VOUCHER-${cleanCode}`,
        );
        if (target) {
          this.logger.log(`[Shopify] Found PriceRule ${target.id} (${target.title}) for code ${cleanCode}. Expiring it.`);
          return await this.expirePriceRule(String(target.id));
        }
      }

      return false;
    } catch (err: any) {
      this.logger.error(`[Shopify] Failed to expire PriceRule by code ${code}: ${err.message}`);
      return false;
    }
  }

  async updatePriceRuleExpiry(priceRuleId: string, expiresAt?: Date | string | null): Promise<boolean> {
    if (!priceRuleId || !this.shopDomain) return false;
    try {
      const endsAt = this.normalizeEndsAt(expiresAt) ?? null;

      if (this.isGid(priceRuleId)) {
        const info = await this.verifyGraphqlDiscountNode(priceRuleId);
        if (!info.found) return false;
        if (!info.title.startsWith('POS-VOUCHER-')) {
          this.logger.warn(
            `[Shopify Safety Guard] Refusing to update expiry of GraphQL discount ${priceRuleId} ("${info.title}").`,
          );
          return false;
        }
        if (info.typename === 'DiscountCodeFreeShipping') {
          const res = await this.graphql<any>(
            `mutation updateFreeShipping($id: ID!, $freeShippingCodeDiscount: DiscountCodeFreeShippingInput!) {
              discountCodeFreeShippingUpdate(id: $id, freeShippingCodeDiscount: $freeShippingCodeDiscount) {
                codeDiscountNode { id }
                userErrors { field message }
              }
            }`,
            { id: priceRuleId, freeShippingCodeDiscount: { endsAt } },
          );
          const errs = res?.discountCodeFreeShippingUpdate?.userErrors;
          if (errs?.length) {
            this.logger.error(`[Shopify] Failed GraphQL free shipping expiry update ${priceRuleId}: ${errs.map((e: any) => e.message).join('; ')}`);
            return false;
          }
        } else {
          const res = await this.graphql<any>(
            `mutation updateBasic($id: ID!, $basicCodeDiscount: DiscountCodeBasicInput!) {
              discountCodeBasicUpdate(id: $id, basicCodeDiscount: $basicCodeDiscount) {
                codeDiscountNode { id }
                userErrors { field message }
              }
            }`,
            { id: priceRuleId, basicCodeDiscount: { endsAt } },
          );
          const errs = res?.discountCodeBasicUpdate?.userErrors;
          if (errs?.length) {
            this.logger.error(`[Shopify] Failed GraphQL basic expiry update ${priceRuleId}: ${errs.map((e: any) => e.message).join('; ')}`);
            return false;
          }
        }
        this.logger.log(`[Shopify] GraphQL discount ${priceRuleId} expiry updated to ${endsAt || 'No expiry'}`);
        return true;
      }

      const token = await this.getAccessToken();

      const res = await fetch(`${this.baseUrl}/price_rules/${priceRuleId}.json`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Shopify-Access-Token': token,
        },
        body: JSON.stringify({
          price_rule: {
            id: Number(priceRuleId),
            ends_at: endsAt,
          },
        }),
      });

      if (!res.ok) {
        const err = await res.text();
        this.logger.error(`[Shopify] Failed to update PriceRule expiry ${priceRuleId}: ${err}`);
        return false;
      }

      this.logger.log(`[Shopify] PriceRule ${priceRuleId} expiry updated to ${endsAt || 'No expiry'}`);
      return true;
    } catch (err: any) {
      this.logger.error(`[Shopify] Error updating PriceRule expiry ${priceRuleId}: ${err.message}`);
      return false;
    }
  }

  async reactivatePriceRule(priceRuleId: string, expiresAt?: Date | string | null): Promise<boolean> {
    if (!priceRuleId || !this.shopDomain) return false;
    try {
      if (this.isGid(priceRuleId)) {
        const info = await this.verifyGraphqlDiscountNode(priceRuleId);
        if (!info.found) return false;
        if (!info.title.startsWith('POS-VOUCHER-')) {
          this.logger.warn(
            `[Shopify Safety Guard] Refusing to reactivate GraphQL discount ${priceRuleId} ("${info.title}").`,
          );
          return false;
        }
        const res = await this.graphql<any>(
          `mutation discountCodeActivate($id: ID!) {
            discountCodeActivate(id: $id) {
              codeDiscountNode { id }
              userErrors { field message }
            }
          }`,
          { id: priceRuleId },
        );
        const errs = res?.discountCodeActivate?.userErrors;
        if (errs?.length) {
          this.logger.error(`[Shopify] GraphQL discountCodeActivate error for ${priceRuleId}: ${errs.map((e: any) => e.message).join('; ')}`);
          return false;
        }
        if (expiresAt !== undefined) {
          await this.updatePriceRuleExpiry(priceRuleId, expiresAt);
        }
        this.logger.log(`[Shopify] GraphQL discount ${priceRuleId} reactivated`);
        return true;
      }

      return await this.updatePriceRuleExpiry(priceRuleId, expiresAt ?? null);
    } catch (err: any) {
      this.logger.error(`[Shopify] Error reactivating PriceRule ${priceRuleId}: ${err.message}`);
      return false;
    }
  }

  extractDiscountCodesFromOrder(orderPayload: any): string[] {
    const codes = new Set<string>();
    if (Array.isArray(orderPayload?.discount_codes)) {
      for (const dc of orderPayload.discount_codes) {
        if (dc?.code) codes.add(String(dc.code).toUpperCase().trim());
      }
    }
    if (Array.isArray(orderPayload?.discount_applications)) {
      for (const app of orderPayload.discount_applications) {
        if (app?.code) codes.add(String(app.code).toUpperCase().trim());
      }
    }
    return Array.from(codes);
  }

  /**
   * Separate merchandise-only discounts from shipping discounts in a Shopify/Courierify order payload.
   * Ensures free-shipping discounts (type: 'shipping', target_type: 'shipping_line', or FS- codes)
   * are NEVER deducted from a merchandise voucher's remaining balance.
   */
  extractOrderDiscountBreakdown(orderPayload: any): {
    merchandiseByCode: Record<string, number>;
    shippingByCode: Record<string, number>;
    totalMerchandiseDiscount: number;
    totalShippingDiscount: number;
  } {
    const merchandiseByCode: Record<string, number> = {};
    const shippingByCode: Record<string, number> = {};

    const shippingCodeSet = new Set<string>();
    const applications =
      orderPayload?.discount_applications ||
      orderPayload?.discounts?.applications ||
      [];
    if (Array.isArray(applications)) {
      for (const app of applications) {
        const appCode = String(app?.code || app?.title || '')
          .toUpperCase()
          .trim();
        const targetType = String(app?.target_type || app?.targetType || '').toLowerCase();
        if (appCode && (targetType === 'shipping_line' || appCode.startsWith('FS-'))) {
          shippingCodeSet.add(appCode);
        }
      }
    }

    if (Array.isArray(orderPayload?.discount_codes)) {
      for (const dc of orderPayload.discount_codes) {
        if (!dc?.code || dc?.amount === undefined) continue;
        const code = String(dc.code).toUpperCase().trim();
        const amt = parseFloat(dc.amount) || 0;
        const dcType = String(dc.type || '').toLowerCase();
        const isShipping =
          dcType === 'shipping' ||
          code.startsWith('FS-') ||
          shippingCodeSet.has(code);

        if (isShipping) {
          shippingByCode[code] = (shippingByCode[code] || 0) + amt;
        } else {
          merchandiseByCode[code] = (merchandiseByCode[code] || 0) + amt;
        }
      }
    }

    // Fallback: if discount_codes lacked shipping entries but shipping_lines has discount_allocations
    if (Object.keys(shippingByCode).length === 0 && Array.isArray(orderPayload?.shipping_lines)) {
      let shippingAllocTotal = 0;
      for (const sl of orderPayload.shipping_lines) {
        if (Array.isArray(sl?.discount_allocations)) {
          for (const alloc of sl.discount_allocations) {
            shippingAllocTotal += parseFloat(alloc?.amount ?? 0) || 0;
          }
        } else if (sl?.price !== undefined && sl?.discounted_price !== undefined) {
          const diff = (parseFloat(sl.price) || 0) - (parseFloat(sl.discounted_price) || 0);
          if (diff > 0) shippingAllocTotal += diff;
        }
      }
      if (shippingAllocTotal > 0) {
        for (const sc of shippingCodeSet) {
          shippingByCode[sc] = shippingAllocTotal;
          break;
        }
      }
    }

    const totalMerchandiseDiscount = parseFloat(
      Object.values(merchandiseByCode)
        .reduce((s, v) => s + v, 0)
        .toFixed(2),
    );
    const totalShippingDiscount = parseFloat(
      Object.values(shippingByCode)
        .reduce((s, v) => s + v, 0)
        .toFixed(2),
    );

    return {
      merchandiseByCode,
      shippingByCode,
      totalMerchandiseDiscount,
      totalShippingDiscount,
    };
  }

  /**
   * Extract the ACTUAL merchandise discount amount applied per code from a Shopify order payload.
   * Shipping discounts (type: 'shipping', target_type: 'shipping_line', FS-*) are strictly excluded.
   */
  extractDiscountAmounts(orderPayload: any): Record<string, number> {
    return this.extractOrderDiscountBreakdown(orderPayload).merchandiseByCode;
  }

  /**
   * Update a Shopify PriceRule's fixed discount value to a new amount.
   * Used when a voucher is partially redeemed — the remaining balance is pushed back to Shopify
   * so the customer can use the same code for future purchases with the correct remaining value.
   *
   * SAFETY: Only updates rules starting with POS-VOUCHER- prefix.
   */
  async updatePriceRuleValue(priceRuleId: string, newValue: number): Promise<boolean> {
    if (!this.shopDomain) {
      this.logger.warn('[Shopify] Missing shop domain — skipping updatePriceRuleValue');
      return false;
    }
    try {
      if (this.isGid(priceRuleId)) {
        const info = await this.verifyGraphqlDiscountNode(priceRuleId);
        if (!info.found) return false;
        if (!info.title.startsWith('POS-VOUCHER-')) {
          this.logger.error(
            `[Shopify Safety Guard] Refusing to update GraphQL discount ${priceRuleId} ("${info.title}").`,
          );
          return false;
        }
        const res = await this.graphql<any>(
          `mutation updateBasicValue($id: ID!, $basicCodeDiscount: DiscountCodeBasicInput!) {
            discountCodeBasicUpdate(id: $id, basicCodeDiscount: $basicCodeDiscount) {
              codeDiscountNode { id }
              userErrors { field message }
            }
          }`,
          {
            id: priceRuleId,
            basicCodeDiscount: {
              customerGets: {
                value: {
                  discountAmount: {
                    amount: newValue.toFixed(2),
                    appliesOnEachItem: false,
                  },
                },
                items: { all: true },
              },
            },
          },
        );
        const errs = res?.discountCodeBasicUpdate?.userErrors;
        if (errs?.length) {
          this.logger.error(`[Shopify] Failed GraphQL value update ${priceRuleId}: ${errs.map((e: any) => e.message).join('; ')}`);
          return false;
        }
        this.logger.log(`[Shopify] GraphQL discount ${priceRuleId} updated to -${newValue.toFixed(2)}`);
        return true;
      }

      const token = await this.getAccessToken();

      // Safety check: verify this is a POS voucher rule before updating
      const verifyRes = await fetch(`${this.baseUrl}/price_rules/${priceRuleId}.json`, {
        headers: { 'X-Shopify-Access-Token': token },
      });
      if (verifyRes.ok) {
        const verifyData: any = await verifyRes.json();
        const prTitle = String(verifyData?.price_rule?.title || '');
        if (!prTitle.startsWith('POS-VOUCHER-')) {
          this.logger.error(
            `[Shopify Safety Guard] Refusing to update PriceRule ${priceRuleId} ("${prTitle}"): title does NOT start with "POS-VOUCHER-".`,
          );
          return false;
        }
      }

      const res = await fetch(`${this.baseUrl}/price_rules/${priceRuleId}.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
        body: JSON.stringify({
          price_rule: {
            id: priceRuleId,
            value: '-' + newValue.toFixed(2),
          },
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        this.logger.error(`[Shopify] Failed to update PriceRule ${priceRuleId} to ${newValue}: ${errText}`);
        return false;
      }

      this.logger.log(`[Shopify] PriceRule ${priceRuleId} updated to -${newValue.toFixed(2)} (remaining balance)`);
      return true;
    } catch (err: any) {
      this.logger.error(`[Shopify] Error updating PriceRule value ${priceRuleId}: ${err.message}`);
      return false;
    }
  }

  /**
   * Fetch Shopify ProductVariant barcodes for a list of variant IDs via REST/GraphQL.
   * Needed because Shopify Order REST line_items omit `barcode` on the line itself.
   */
  async getVariantBarcodes(
    variantIds: Array<string | number>,
  ): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const uniqueIds = Array.from(
      new Set(
        variantIds
          .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
          .map((v) => String(v).trim()),
      ),
    );
    if (uniqueIds.length === 0 || !this.shopDomain) return result;

    try {
      const gids = uniqueIds.map((id) =>
        id.startsWith('gid://') ? id : `gid://shopify/ProductVariant/${id}`,
      );
      const data = await this.graphql<{
        nodes: Array<{ id: string; barcode?: string | null } | null>;
      }>(
        `query getVariantBarcodes($ids: [ID!]!) {
          nodes(ids: $ids) {
            ... on ProductVariant {
              id
              barcode
            }
          }
        }`,
        { ids: gids },
      );

      if (Array.isArray(data?.nodes)) {
        for (const node of data.nodes) {
          if (node?.id && node.barcode) {
            const numericId = node.id.split('/').pop() || node.id;
            result.set(numericId, String(node.barcode).trim());
            result.set(node.id, String(node.barcode).trim());
          }
        }
        if (result.size > 0) return result;
      }
    } catch (err: any) {
      this.logger.debug(
        `[Shopify] GraphQL getVariantBarcodes fallback to REST: ${err.message}`,
      );
    }

    // REST fallback per variant ID
    try {
      const token = await this.getAccessToken();
      await Promise.all(
        uniqueIds.map(async (vid) => {
          const cleanVid = vid.includes('/') ? vid.split('/').pop() || vid : vid;
          try {
            const res = await fetch(`${this.baseUrl}/variants/${cleanVid}.json`, {
              headers: { 'X-Shopify-Access-Token': token },
            });
            if (res.ok) {
              const json: any = await res.json();
              const bc = json?.variant?.barcode;
              if (bc) {
                result.set(cleanVid, String(bc).trim());
              }
            }
          } catch {
            // ignore single variant failure
          }
        }),
      );
    } catch (err: any) {
      this.logger.warn(`[Shopify] REST variant barcode lookup error: ${err.message}`);
    }

    return result;
  }

  async getOrder(orderIdOrName: string): Promise<any> {
    if (!this.shopDomain) return null;
    try {
      const token = await this.getAccessToken();
      
      // If it's a GID, extract the numeric ID
      let numericId = String(orderIdOrName || '').trim();
      if (numericId.includes('gid://shopify/Order/')) {
        numericId = numericId.split('/').pop() || '';
      }

      const stripped = numericId.replace(/^#+/, '').trim();
      const withHash = `#${stripped}`;

      // Helper to search orders by name
      const searchByName = async (name: string) => {
        try {
          const res = await fetch(
            this.baseUrl + `/orders.json?name=${encodeURIComponent(name)}&status=any`,
            { headers: { 'X-Shopify-Access-Token': token } },
          );
          if (res.ok) {
            const data: any = await res.json();
            if (data.orders && data.orders.length > 0) {
              const exact = data.orders.find(
                (o: any) =>
                  String(o.name).toLowerCase() === withHash.toLowerCase() ||
                  String(o.name).toLowerCase() === stripped.toLowerCase() ||
                  String(o.order_number) === stripped,
              );
              return exact || data.orders[0];
            }
          }
        } catch (e: any) {
          this.logger.warn(`[Shopify] Order search by name "${name}" failed: ${e.message}`);
        }
        return null;
      };

      // 1. If numericId is an order number/name (e.g. "125324", "#125324", or < 11 digits),
      // Shopify internal DB IDs are always 11-13 digits long. Search by name first!
      const isShopifyInternalId = /^\d{11,}$/.test(numericId);

      if (!isShopifyInternalId) {
        let found = await searchByName(withHash);
        if (!found && stripped !== withHash) {
          found = await searchByName(stripped);
        }
        if (found) return found;
      }

      // 2. Fetch by internal ID
      const res = await fetch(this.baseUrl + `/orders/${stripped}.json`, {
        headers: { 'X-Shopify-Access-Token': token },
      });
      if (res.ok) {
        const data: any = await res.json();
        if (data.order) return data.order;
      }

      // 3. Fallback: if ID lookup failed or was tried first, fallback to name search
      if (isShopifyInternalId) {
        let found = await searchByName(withHash);
        if (!found && stripped !== withHash) {
          found = await searchByName(stripped);
        }
        if (found) return found;
      }

      this.logger.warn(`[Shopify] Order "${orderIdOrName}" could not be found by ID or name.`);
      return null;
    } catch (err: any) {
      this.logger.error(`[Shopify] Failed to fetch order ${orderIdOrName}: ${err.message}`);
      return null;
    }
  }
}