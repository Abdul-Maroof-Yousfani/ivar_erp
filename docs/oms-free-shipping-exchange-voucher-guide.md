# OMS-IV Free Shipping Exchange Voucher — Complete Flow, Q&A & Financial Impact Guide

> **Scope:** Issuing an **Exchange Voucher with Free Shipping on Shopify** from the `OMS-IV` location (`Returns & Exchanges`), syncing across **Physical POS**, **Shopify (`ivarclothing.myshopify.com`)**, and **Courierify (`shipment.booked`)**, and how it affects **Sale Invoices** and **Sales Reconciliation (`RS-RV`)**.

---

## 1. Architecture Overview: Two-Code Setup

Because the Shopify store (`Ivar Clothing`) runs on the standard non-Plus `Shopify` plan (`shopifyPlus: false`), Shopify does not allow combining a fixed-amount discount and free shipping inside a single native discount code (and custom apps cannot deploy Shopify Functions without Shopify Plus).

To handle this natively without checkout errors or manual intervention, `OMS-IV` issues a **combinable two-code pair** via Shopify GraphQL API (`2026-10`):

| Code | Purpose | Where It Works | Shopify Type & Limits | Expiry |
|---|---|---|---|---|
| **`EXC-XXXXXX`** | Fixed-amount merchandise voucher | **Physical Outlet POS** + **Shopify Checkout** | `discountCodeBasicCreate` (`combinesWith.shippingDiscounts = true`) | **No expiry** (`expiresAt: null`) when Free Shipping toggle is ON *(normal `EXCHANGE` vouchers keep 30-day expiry)* |
| **`FS-EXC-XXXXXX`** | Free shipping discount | **Shopify Checkout only** | `discountCodeFreeShippingCreate` (`usageLimit: 1`, `combinesWith` order & product discounts = `true`) | Deactivated automatically whenever `EXC-XXXXXX` or `FS-EXC-XXXXXX` is consumed or voided |

### Receipt & POS Visibility
- **Return Receipt (`print-return-receipt.tsx`):** Prints both `EXC-XXXXXX` and `+ SHOPIFY FREE SHIPPING CODE: FS-EXC-XXXXXX`.
- **Vouchers List (`/pos/vouchers`):** Displays a `FS: FS-EXC-XXXXXX` badge with a one-click copy button alongside the primary `EXC-XXXXXX` voucher.

---

## 2. How Synchronization Works Across Channels

### A. Issuance (`OMS-IV` Returns & Exchanges)
- Only `OMS-IV` returns expose the **Free Shipping on Shopify** switch (`pos-sales.service.ts` / `voucher.service.ts`).
- When enabled:
  - Creates the `Voucher` record in POS (`freeShippingOnShopify: true`, `shopifyFreeShippingCode: "FS-EXC-XXXXXX"`, `expiresAt: null`).
  - Pushes both `EXC-XXXXXX` and `FS-EXC-XXXXXX` to Shopify. If creating the second code fails, Shopify creation rolls back cleanly.

### B. Physical Outlet Redemption (POS)
- Handled by [`VoucherService.redeemVouchers`](../nestjs_backend/src/pos-config/voucher.service.ts).
- Marks `EXC-XXXXXX` as redeemed (`REDEEMED_POS`), creates a `VoucherRedemption` row on the POS `SalesOrder`, issues a `CRD-XXXXXX` credit voucher if balance remains, and calls Shopify (`expirePriceRule` / `discountCodeDeactivate`) to expire **both** `EXC-XXXXXX` and `FS-EXC-XXXXXX`.

### C. Online Redemption (Shopify Webhook + Courierify `shipment.booked`)
- Triggered by **Shopify webhooks** (`orders/create`, `orders/paid` in `ShopifyWebhookController`) AND **Courierify webhooks** (`order.created`, `order.updated`, `shipment.booked` in [`CourierifyService`](../nestjs_backend/src/courierify/courierify.service.ts)).
- **Detection in Courierify (`shipment.booked`):**
  - `_onShipmentBookedUnsafe` / `_processOmsOrderToPosUnsafe` / `_syncExistingOrderFromOmsUnsafe` extract codes from `discounts.codes` / `discounts.applications`.
  - If discount codes are missing from the Courierify payload or match `^(FS-)?(GFT|EXC|CRD|CRP|OGT|RFD|SHP)-`, ERP also queries `shopifyService.getOrder(...)` to retrieve true line prices, shipping fees, and per-code merchandise vs shipping discount breakdown (`extractOrderDiscountBreakdown`).
- **Atomic Idempotency (`ShopifyVoucherLifecycleService.redeemOnlineOrderVouchers`):**
  - Locks/updates the voucher row conditionally (`isRedeemed: false, isActive: true, isDeleted: false`) inside a Prisma `$transaction`.
  - Records order markers (`[ShopifyOrder:...]`, `[OrderRef:...]`, `[POSOrder:...]`) so whichever arrives first (**Shopify webhook**, **Courierify `order.created`**, or **Courierify `shipment.booked`**), the voucher is redeemed **exactly once** and subsequent events cleanly skip without double-deduction or duplicate `CRD-` creation.

---

## 3. Scenario Q&A (What Happens in Every Case?)

### Q1. Customer uses BOTH `EXC-XXXXXX` and `FS-EXC-XXXXXX` on Shopify
- **Behavior:** Shopify applies `EXC-XXXXXX` to merchandise items and `FS-EXC-XXXXXX` to waive delivery charges.
- **Voucher Balance Check:** Shipping waived by `FS-EXC-XXXXXX` is strictly excluded from voucher deduction — only the **merchandise discount** reduces `EXC-XXXXXX`.
- **Both codes expired:** Once redeemed, ERP deactivates both `EXC-XXXXXX` and `FS-EXC-XXXXXX` on Shopify.
- **Unused merchandise balance:** If merchandise total < `EXC-` face value, a `CRD-XXXXXX` credit voucher is generated for the unused merchandise balance and pushed to Shopify *(without a new `FS-` code)*.

### Q2. Customer gets `EXC-` + `FS-EXC-`, then redeems at a Physical Outlet POS
- **What happens to `FS-EXC-XXXXXX`?**
  - When the cashier redeems `EXC-XXXXXX` at the physical outlet, POS immediately deactivates **both `EXC-XXXXXX` and `FS-EXC-XXXXXX`** on Shopify.
  - The customer **cannot** use `FS-EXC-XXXXXX` separately on Shopify afterwards.
- **What if someone types `FS-EXC-XXXXXX` at physical POS?**
  - `VoucherService.validateVoucher` searches `Voucher.code` (`EXC-XXXXXX`). Since `FS-EXC-XXXXXX` is only a Shopify shipping code (`shopifyFreeShippingCode`), physical POS returns `"Voucher not found"`.
- **Partial redemption at physical outlet:**
  - Remaining balance creates a normal `CRD-XXXXXX` credit voucher pushed to Shopify **without** a new free-shipping code; both `EXC-XXXXXX` and `FS-EXC-XXXXXX` remain deactivated.

### Q3. Customer uses ONLY `EXC-XXXXXX` on Shopify and forgets `FS-EXC-XXXXXX`
- **Shipping charged:** Because `FS-EXC-XXXXXX` was not applied at Shopify checkout, Shopify charges the standard shipping rate on that order (`deliveryCharges > 0` in ERP, included in customer COD/Card total).
- **What happens to the unused `FS-EXC-XXXXXX`?**
  - When `EXC-XXXXXX` is redeemed (`REDEEMED_ONLINE`), `ShopifyVoucherLifecycleService` deactivates **both `EXC-XXXXXX` and `FS-EXC-XXXXXX`** on Shopify.
  - Therefore, `FS-EXC-XXXXXX` does **not** remain active for a separate future order.
- **If customer realizes before dispatch & cancels the order:**
  - Order cancellation triggers `handleOnlineOrderCancelled`, which restores `EXC-XXXXXX` in POS and **reactivates both `EXC-XXXXXX` and `FS-EXC-XXXXXX`** on Shopify so the customer can re-order using both codes.

### Q4. Customer uses ONLY `FS-EXC-XXXXXX` on Shopify and forgets `EXC-XXXXXX`
- **Shopify & Payment:** Shopify grants free shipping (`Rs 0` shipping), and because `EXC-XXXXXX` was not applied, the customer pays the **full item total** (COD or Card). Since `FS-EXC-XXXXXX` has `usageLimit: 1`, Shopify consumes it and ERP also expires `FS-EXC-XXXXXX` (`expirePriceRule` / `expirePriceRuleByCode`).
- **Parent `EXC-` protection:** `CourierifyService` ignores `FS-EXC-` for merchandise tender (`voucherAmount = 0`), and `ShopifyVoucherLifecycleService` logs an audit transaction **`FREE_SHIPPING_USED_STANDALONE`** (`amountUsed: 0`) on the parent `EXC-XXXXXX` voucher while **leaving the parent `EXC-XXXXXX` 100% active with its full face value intact**. The customer can still use `EXC-XXXXXX` later on Shopify (with standard shipping) or at any physical POS outlet.
- **Sale Invoice & Reconciliation:** `SalesOrder` records full item revenue (`deliveryCharges = 0`, `voucherAmount = null`, full payment in `cashAmount` / `cardAmount`), no `VoucherRedemption` row is created, and Reconciliation counts full Cash/Card received (`Rs 0` under Exchange Vouchers Redeemed).
- **If that order is later cancelled:** `handleOnlineOrderCancelled` only restores vouchers with `REDEEMED_ONLINE` / `PARTIAL_REDEEMED_ONLINE` transactions — `EXC-XXXXXX` stays active as before, while the standalone-used `FS-EXC-XXXXXX` is **not** automatically reactivated on Shopify.

### Q5. Online order is Cancelled (via Shopify `orders/cancelled` or Courierify Cancel + Auto-Return)
- `ShopifyVoucherLifecycleService.handleOnlineOrderCancelled`:
  - Checks if a child `CRD-XXXXXX` credit voucher was issued for that order:
    - If `CRD-` is **unused**: voids/soft-deletes `CRD-`, deletes its Shopify rule, restores `EXC-XXXXXX` (`isRedeemed: false, isActive: true, remainingBalance: faceValue`), and **reactivates both `EXC-XXXXXX` and `FS-EXC-XXXXXX`** on Shopify.
    - If `CRD-` was **already redeemed** on another order: skips restoring `EXC-XXXXXX` and logs `CANCEL_RESTORE_SKIPPED` so balance cannot be doubled.

---

## 4. Effect on Sale Invoice (`SalesOrder` & FBR)

Vouchers act as a **payment tender** (not a line-item promotional discount), and `FS-EXC-XXXXXX` only sets Shopify shipping to Rs 0.

### Worked Examples (`OMS-IV` Online Order)

| Scenario | Item Retail | Voucher Face Value | Shopify Shipping | Invoice `grandTotal` | `deliveryCharges` | `voucherAmount` | Customer Payable (`COD` / `Card`) | `CRD-` Issued |
|---|---|---|---|---|---|---|---|---|
| **A. Both codes, Item > Voucher** | Rs 2,500 | Rs 1,925 | Rs 200 → **Rs 0** (`FS-EXC-`) | **Rs 2,500** | **Rs 0** | **Rs 1,925** | **Rs 575** | Rs 0 |
| **B. Both codes, Item < Voucher** | Rs 1,500 | Rs 1,925 | Rs 200 → **Rs 0** (`FS-EXC-`) | **Rs 1,500** | **Rs 0** | **Rs 1,500** | **Rs 0** *(tender: `voucher`)* | **Rs 425** (`CRD-`) |
| **C. Item = Voucher (Exact 100%)** | Rs 1,925 | Rs 1,925 | Rs 200 → **Rs 0** (`FS-EXC-`) | **Rs 1,925** | **Rs 0** | **Rs 1,925** | **Rs 0** *(tender: `voucher`)* | Rs 0 |
| **D. Forgot `FS-EXC-` (used `EXC-` only)** | Rs 2,500 | Rs 1,925 | **Rs 200** *(charged)* | **Rs 2,700** | **Rs 200** | **Rs 1,925** | **Rs 775** | Rs 0 |
| **E. Forgot `EXC-` (used `FS-EXC-` only)** | Rs 2,500 | Rs 1,925 *(unused)* | Rs 200 → **Rs 0** (`FS-EXC-`) | **Rs 2,500** | **Rs 0** | **Rs 0** | **Rs 2,500** | Rs 0 *(`EXC-` still active)* |

### FBR POS Integration
- [`syncOmsOrderFbr`](../nestjs_backend/src/courierify/courierify.service.ts) posts `orderItemsData` using the full merchandise values and taxes (`discountAmount: 0` unless an actual promo code like `IVAR10` was also used). Free shipping and exchange vouchers do not distort FBR item tax reporting.

---

## 5. Effect on Sales Reconciliation & `RS-RV` Accounting Voucher

Handled by [`PosSessionService`](../nestjs_backend/src/pos-session/pos-session.service.ts) (`getReconciliationDetails`, `getDaywiseReconciliation`, and `generateDaywiseReconciliationVoucherForDate`):

1. **Cash / Card vs Voucher Split:**
   - **Cash (`cashAmount`)**: Customer COD / cash portion paid (e.g., Rs 575 in Scenario A).
   - **Card (`cardAmount`)**: Customer prepaid card portion **net of voucher** (`max(0, totalOrderAmount - voucherAmount)`). Fully voucher-covered prepaid orders (`Rs 0` payable) use `tenderType: 'voucher'` with no `cardAmount`, preventing card + voucher double-counting.
   - **Exchange Vouchers Collected (`totalVouchersReceivedAmt`)**: Adds full `v.faceValue` of redeemed `EXCHANGE` vouchers (e.g., Rs 1,925) and debits Voucher Payable in the `RS-RV` voucher (`Exchange Vouchers collected/redeemed`).
2. **Partial Redemption Balance (`CRD-` Offset):**
   - In Scenario B (Item Rs 1,500, `EXC-` Rs 1,925, `CRD-` Rs 425), reconciliation adds Rs 1,925 to `totalVouchersReceivedAmt` and subtracts Rs 425 via `unusedBalanceVouchersTotal` (`Credit voucher for unused balance from EXC-...`).
   - Net `computedSale` = `1,925 - 425 - 1 (FBR)` = **Rs 1,499**, keeping `Sales Reconciliation` and the auto-generated `RS-RV` voucher balanced without auto-balancing discrepancies.
3. **Free Shipping (`FS-EXC-`):**
   - Does not add any extra voucher liability or discount line to reconciliation — `deliveryCharges` is simply `0` on that `SalesOrder`.

---

## 6. Key Files & Operational Notes

### Modified / Core Files
- Schema: [`pos.prisma`](../nestjs_backend/prisma/schema/pos/pos.prisma) (`freeShippingOnShopify`, `shopifyFreeShippingCode`, `shopifyFreeShippingRuleId`)
- Shopify GraphQL & Breakdown: [`shopify.service.ts`](../nestjs_backend/src/shopify/shopify.service.ts)
- Atomic Online Lifecycle: [`shopify-voucher-lifecycle.service.ts`](../nestjs_backend/src/shopify/shopify-voucher-lifecycle.service.ts) & [`shopify-webhook.controller.ts`](../nestjs_backend/src/shopify/shopify-webhook.controller.ts)
- Courierify Sync & `shipment.booked`: [`courierify.service.ts`](../nestjs_backend/src/courierify/courierify.service.ts)
- POS Voucher & Return Issuance: [`voucher.service.ts`](../nestjs_backend/src/pos-config/voucher.service.ts), [`pos-sales.service.ts`](../nestjs_backend/src/pos-sales/pos-sales.service.ts)
- UI & Receipt: [`returns/page.tsx`](../frontend/app/pos/sales/returns/page.tsx), [`print-return-receipt.tsx`](../frontend/components/pos/print-return-receipt.tsx), [`vouchers/page.tsx`](../frontend/app/pos/vouchers/page.tsx)

### Pre-Test Checklist
1. Ensure tenant DB has the updated `Voucher` columns/index (`bun run prisma:tenant:push` in `nestjs_backend`).
2. Restart the NestJS backend with the latest compiled build (`bun run build` verified clean on 736 files; 4/4 voucher & Courierify Jest suites / 17 tests passing).
3. Clean up earlier internal test vouchers (`EXC-DGQS1L`, `FS-EXC-DGQS1L`, `EXC-X4FGDO`, `FS-EXC-X4FGDO`) before production UAT if not already removed.
