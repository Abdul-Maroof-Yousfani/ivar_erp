# Implementation Plan: GPOS Return/Exchange Voucher Extra Percentage ("Voucher Bonus / Uplift %")

## 1. Business Problem & Requirement

Customers frequently purchase items on **Shopify / Website** using promotional discounts or first-time order discount codes (e.g., 10% off).  
When a customer visits an outlet (or contacts OMS) to return/exchange the item (e.g., for a size or color change), the current GPOS Return & Exchange flow computes the exchange voucher (`EXC-XXXXXX`) strictly at the **after-discount paid price**.

### Example Scenario
- **Original Retail Price (Tag / MRP):** Rs. 10,000
- **Shopify Promo / First-Time Discount (10%):** -Rs. 1,000
- **Customer Paid Price:** Rs. 9,000
- **Current Exchange Voucher Issued:** Rs. 9,000
- **New Size Price at Outlet:** Rs. 10,000 → Customer has to pay Rs. 1,000 difference for a same-article size exchange.

### Goal
Provide an optional **"Add Extra Percentage (%)"** feature on the **GPOS Return/Exchange Terminal** when generating an **Exchange Voucher**, so authorized staff can add a percentage uplift on top of the return value, while keeping **Sales**, **Vouchers**, **FBR**, **Shopify**, and **Sales Reconciliation (RS-RV accounting)** 100% accurate and auditable.

---

## 2. Core Architectural Principle

**Never inflate `PosReturn.grandTotal` or FBR Credit Note values with the added percentage.**

Instead, cleanly separate:
1. **`baseValue` (Actual Return Value):** What the customer originally paid (e.g. **Rs. 9,000**).
   - Used for `PosReturn.grandTotal`, FBR Credit Note (`syncReturnWithFbr`), Sales Return reports, and original-sale reversal.
2. **`bonusPercent` / `bonusAmount` (Voucher Uplift / Promotional Goodwill):** Extra percentage added at the terminal (e.g. **+10% = Rs. 900**).
   - Tracked explicitly on both `PosReturn` and `Voucher`, and booked to a dedicated Promotional/Discount Expense GL in RS-RV accounting.
3. **`Voucher.faceValue` & `remainingBalance`:** `baseValue + bonusAmount` (e.g. **Rs. 9,900**).

> **Important Scope Rule:** This option must **ONLY** be enabled for **Exchange Voucher (`RETURN` mode)** — **never** for **Cash Refund (`REFUND` mode)**, so cash is never refunded above what the customer paid.

---

## 3. Business Rules & Calculation Options

Before coding, finalize which calculation base is desired (both are supported by the same schema):

| Option | Formula | Example (Retail 10,000, Paid 9,000, +10%) | Notes |
| :--- | :--- | :--- | :--- |
| **Option A: % on Paid Return Value** | `bonus = baseRefund * (pct / 100)` | `9,000 + 10% (900) = Rs. 9,900` | Simplest & predictable for any percentage (`5%`, `10%`, `15%`, etc.). |
| **Option B: Restore Up to Retail Price (Capped)** | `bonus = min(baseRefund * pct / 100, retailTotal - baseRefund)` | `9,000 + min(1,111, 1,000) = Rs. 10,000` | Prevents issuing a voucher higher than the item's current MRP/retail price. |

### Recommended Guardrails
- **Permission / Manager Verification:** Require either a dedicated permission (`pos.return.voucher_bonus`) or `ManagerVerificationDialog` whenever `voucherBonusPercent > 0`.
- **Max Cap:** Enforce a configurable or hard-coded max cap (e.g., `0%` to `30%`, or capped at `originalRetailPrice - paidPrice`) on both Frontend and Backend.
- **Reason / Note:** Require selecting a reason (e.g. *"Website Promo / First-Time Order Size Exchange"*) or note when bonus > 0.
- **Audit Logging:** Log `userId`, `managerUserId`, `baseValue`, `bonusPercent`, `bonusAmount`, and `faceValue` in `ActivityLog` and `VoucherTransaction`.

---

## 4. Database Schema Changes

**File:** `nestjs_backend/prisma/schema/pos/pos.prisma`

### 4.1 `Voucher` Model
Add fields to track the breakdown of an exchange voucher's `faceValue`:
```prisma
  baseValue         Decimal? @map("base_value") @db.Decimal(15, 2)
  bonusPercent      Decimal  @default(0) @map("bonus_percent") @db.Decimal(5, 2)
  bonusAmount       Decimal  @default(0) @map("bonus_amount") @db.Decimal(15, 2)
  bonusReason       String?  @map("bonus_reason")
  bonusApprovedById String?  @map("bonus_approved_by_id")
```
- For normal vouchers, `bonusPercent = 0`, `bonusAmount = 0`, `baseValue = faceValue`.
- For uplifted exchange vouchers, `faceValue = baseValue + bonusAmount` and `remainingBalance = faceValue`.

### 4.2 `PosReturn` Model
Add fields to separate actual sales return from voucher uplift:
```prisma
  voucherBonusPercent Decimal  @default(0) @map("voucher_bonus_percent") @db.Decimal(5, 2)
  voucherBonusAmount  Decimal  @default(0) @map("voucher_bonus_amount") @db.Decimal(15, 2)
  voucherFaceValue    Decimal? @map("voucher_face_value") @db.Decimal(15, 2)
```
- `PosReturn.grandTotal` remains **`baseRefundAmount`** (`9,000`).
- `PosReturn.voucherFaceValue` stores **`9,900`**.

---

## 5. Backend Implementation Plan

### 5.1 Controller (`nestjs_backend/src/pos-sales/pos-sales.controller.ts`)
Update `returnOrder` (`POST /pos-sales/orders/:id/return`) body type:
```ts
body: {
  items: { orderItemId: string; itemId: string; quantity: number }[];
  reason?: string;
  returnLocationId?: string;
  locationId?: string;
  freeShippingOnShopify?: boolean;
  voucherBonusPercent?: number;
  bonusReason?: string;
  managerUserId?: string;
}
```
Pass `voucherBonusPercent`, `bonusReason`, and `managerUserId` to `posSalesService.returnItems(...)`.

### 5.2 Return Service (`nestjs_backend/src/pos-sales/pos-sales.service.ts`)
In `returnItems(...)`:
1. **Validate `voucherBonusPercent`:**
   - Default `0`. Reject negative numbers or values above the configured max cap (e.g. `> 50` or business limit).
   - Verify permission / `managerUserId` if `voucherBonusPercent > 0`.
2. **Compute Amounts:**
   - `baseRefundAmount = Math.round(totalRefundAmount * 100) / 100` (e.g. `9,000`).
   - `bonusAmount = voucherBonusPercent > 0 ? Math.round(baseRefundAmount * (voucherBonusPercent / 100) * 100) / 100 : 0` (e.g. `900`).
   - *(If Option B cap is enabled: `bonusAmount = Math.min(bonusAmount, Math.max(0, totalRetailValue - baseRefundAmount))`.)*
   - `finalVoucherFaceValue = Math.round((baseRefundAmount + bonusAmount) * 100) / 100` (e.g. `9,900`).
3. **Keep FBR Credit Note Unchanged (`syncReturnWithFbr`):**
   - Pass `itemRefundDetails` at actual paid/return values (`baseRefundAmount = 9,000`). Do **not** include `bonusAmount` in FBR credit note.
4. **Issue Exchange Voucher (`voucherService.issueExchangeVoucher`):**
   - Pass `faceValue: finalVoucherFaceValue`, `baseValue: baseRefundAmount`, `bonusPercent: voucherBonusPercent`, `bonusAmount`, `bonusReason`, `bonusApprovedById: managerUserId`.
5. **Save `PosReturn`:**
   - `grandTotal: baseRefundAmount` (`9,000`)
   - `voucherBonusPercent`, `voucherBonusAmount`, `voucherFaceValue: finalVoucherFaceValue`
6. **Return Response Payload:**
   - Return `refundAmount: baseRefundAmount`, `voucherBonusPercent`, `voucherBonusAmount`, and `exchangeVoucher: { code, faceValue: finalVoucherFaceValue, baseValue: baseRefundAmount, bonusPercent, bonusAmount, ... }`.
7. **Update `getReturnDetails`:**
   - Include `voucherBonusPercent`, `voucherBonusAmount`, `voucherFaceValue`, `baseValue` so reprinting a return slip from Sales History also shows the breakdown.

### 5.3 Voucher Service (`nestjs_backend/src/pos-config/voucher.service.ts`)
- Update `issueExchangeVoucher()` and `issueVoucher()` signatures to accept `baseValue`, `bonusPercent`, `bonusAmount`, `bonusReason`, `bonusApprovedById`.
- Save these fields on `prisma.voucher.create(...)`.
- In `VoucherTransaction` creation (`action: 'ISSUED'`), record clear notes when bonus > 0, e.g.:
  `Issued as EXCHANGE (Base: Rs. 9,000 + 10% Bonus: Rs. 900 = Rs. 9,900)`.
- `shopifyService.pushVoucherToShopify(...)` continues using `Number(voucher.faceValue)` (`9,900`), so the voucher automatically works for `Rs. 9,900` on Shopify as well.

### 5.4 Voucher Register & Exports (`nestjs_backend/src/pos-sales/voucher-register-export.service.ts` + processor)
- Add `baseValue`, `bonusPercent`, `bonusAmount` to `VoucherRegisterItem` and Excel/PDF export columns so Finance can filter/audit how much voucher value came from returns vs. added percentage bonuses.

---

## 6. Frontend Implementation Plan

### 6.1 GPOS Return & Exchange Terminal (`frontend/app/pos/sales/returns/page.tsx`)
In `mode === "return"` (inside the Summary card, above the `Notes` field):
1. **UI Controls:**
   - Toggle/Switch: **"Add Extra Percentage to Voucher"** (only visible when `mode === "return"` and `selectedLines.length > 0`).
   - Quick-select preset chips (e.g., `+5%`, `+10%`, `+15%`, `+20%`) + custom numeric `%` input.
   - Optional **"Match Original Price"** helper button: automatically calculates the `%` needed to bring `refundTotal` up to `sum(originalUnitPrice * returnQty)` when the order had a website/promo discount.
   - Bonus Reason input / preset dropdown (e.g., *"Shopify Promo / First-Time Order Exchange"*).
2. **Live Summary Breakdown:**
   ```text
   Return value (at paid price):      Rs. 9,000
   Added Voucher Bonus (+10%):       +Rs.   900
   ─────────────────────────────────────────────
   Exchange Voucher Total:            Rs. 9,900
   ```
3. **Manager Verification Flow:**
   - Update submit button click handler: if `mode === "return" && addBonusEnabled && bonusPercent > 0`, open `ManagerVerificationDialog` (passing `managerUserId` to `handleSubmit`), just like `mode === "refund"` and `mode === "claim"`.
4. **Multi-Order Return Loop:**
   - Pass `voucherBonusPercent`, `bonusReason`, `managerUserId` in the `POST /pos-sales/orders/${order.id}/return` request body.

### 6.2 Return Thermal Receipt (`frontend/components/pos/print-return-receipt.tsx`)
- Extend `PrintReturnReceiptProps.exchangeVoucher` with optional `baseValue?: number`, `bonusPercent?: number`, `bonusAmount?: number`.
- When `bonusAmount > 0`, display on the thermal receipt:
  - `Return Value: Rs. 9,000`
  - `Exchange Bonus (+10%): Rs. 900`
  - `Voucher Value: Rs. 9,900`

### 6.3 Reconciliation Report UI (`frontend/app/pos/reports/reconciliation/page.tsx`)
- Under `ISSUED VOUCHERS` (both Thermal & Desktop A4 layouts, right below `exchangeAndClaims`), display an italic info line similar to `GIFT VOUCHERS DISCOUNT`:
  - `EXCHANGE VOUCHER BONUS (+%): Rs. 900` (when `activeReport.issuedVouchers?.totalExchangeVoucherBonus > 0`).
- This immediately explains to auditors why `Exchange Vouchers Issued (9,900)` is higher than `Returns / Claims (9,000)`.

---

## 7. Detailed Impact Analysis (Sales, Vouchers, Reconciliation & Accounting)

Using the concrete example: **Original Retail = Rs. 10,000 | Shopify Paid = Rs. 9,000 | Added Bonus = +10% (Rs. 900) | Voucher = Rs. 9,900 | New Size Taken = Rs. 10,000 (Customer pays Rs. 100 cash)**.

### 7.1 Effect on **Vouchers**
| Area | Impact |
| :--- | :--- |
| **Issued Voucher (`pos_vouchers`)** | Created with `voucherType = 'EXCHANGE'`, `baseValue = 9,000`, `bonusPercent = 10`, `bonusAmount = 900`, `faceValue = 9,900`, `remainingBalance = 9,900`. |
| **Partial Use (`CRD-XXXXXX`)** | In `VoucherService.redeemVouchers` (`voucher.service.ts`), if customer buys an item worth Rs. 8,000 using the Rs. 9,900 voucher, a `CREDIT` voucher (`CRD-XXXXXX`) is auto-issued for the remaining **Rs. 1,900** (bonus value carries forward). *Optional rule: if business wants bonus forfeited on partial use, cap `remainingBalance` at `max(0, baseValue - amountUsed)`.* |
| **Shopify Online Use** | `pushVoucherToShopify` syncs a fixed discount code of **Rs. 9,900**. If used online, `ShopifyVoucherLifecycleService.redeemOnlineOrderVouchers` marks it redeemed and creates any unused balance credit voucher. |
| **Voucher Register Report** | Total Issued Vouchers = Rs. 9,900, broken down into Base (`9,000`) and Bonus (`900`). |

### 7.2 Effect on **Sales & Sales Reports**
| Report / Metric | Day 1 (Return + Voucher Issued) | Day 2 (Voucher Redeemed on Rs. 10,000 Item + Rs. 100 Cash) | Net Combined Effect (Day 1 + Day 2) |
| :--- | :--- | :--- | :--- |
| **Gross Sales** | Rs. 0 | **Rs. 10,000** (`SalesOrder.grandTotal` = 10,000; POS treats voucher as payment tender, not discount) | **+Rs. 10,000** |
| **Sales Return** | **Rs. 9,000** (`PosReturn.grandTotal` = 9,000; `StockLedger` return reports use original paid value) | Rs. 0 | **-Rs. 9,000** |
| **Net Sales (`Gross - Return`)** | -Rs. 9,000 | +Rs. 10,000 | **+Rs. 1,000** |
| **Actual Cash / Card Collected** | Rs. 0 | **Rs. 100** (Cash) | **+Rs. 100** |
| **Company Promotional Cost (Bonus)** | **Rs. 900** (Voucher Bonus Expense) | Rs. 0 | **-Rs. 900** (True Profit Impact: `1,000 - 900 = +100` cash!) |
| **FBR Reporting** | Credit Note on **Rs. 9,000** (matches original invoice) | New POS Invoice on **Rs. 10,000** (100% compliant, no negative tax issues) | Net FBR taxable value = +Rs. 1,000 |

> **Why keeping `PosReturn.grandTotal = 9,000` is critical:**
> Reports like `getSalesRegisterReport`, `getNetSalesSummaryReport`, and `getGrossSalesReturnReport` in `pos-sales.service.ts` compute returns from `StockLedger` (`POS_RETURN`) and `SalesOrderItem` (original paid price = `9,000`). Keeping `PosReturn.grandTotal = 9,000` guarantees all Sales reports stay 100% consistent with each other and with FBR.

### 7.3 Effect on **Sales Reconciliation & RS-RV Accounting** (`pos-session.service.ts`)

> **Critical Codebase Finding Found During Analysis:**
> Currently, `getReconciliationDetails` (session-based, line 1164) computes `financials.salesReturn` by summing `exchangeAndClaims` (`Voucher.faceValue`), whereas `getDaywiseReconciliation` (daywise report at `/pos/reports/reconciliation`, line 2024) computes `financials.salesReturn` by summing `PosReturn.grandTotal`.
> If `Voucher.faceValue` (`9,900`) differs from `PosReturn.grandTotal` (`9,000`), those two methods would disagree unless aligned!

#### Required Reconciliation Updates in `nestjs_backend/src/pos-session/pos-session.service.ts`
1. **Align `getReconciliationDetails` with `getDaywiseReconciliation`:**
   - Compute `salesReturn` from `PosReturn.grandTotal` (`9,000`) in **both** methods (or sum `v.baseValue ?? v.faceValue` for `EXCHANGE` vouchers) so `financials.salesReturn` is always **Rs. 9,000** and never overstated.
   - Expose `totalExchangeVoucherBonus` (sum of `v.bonusAmount` for issued `EXCHANGE` vouchers = **Rs. 900**) in `issuedVouchers`.
2. **Update `generateReconciliationVoucher` (RS-RV Journal Lines — lines 2772–2868):**
   Currently:
   - `Credit 12070010` (`Exchange Voucher Issued`) = `ev.amount` (**Rs. 9,900**)
   - `Debit 40020014` (`Retail Sales Return`) = `salesReturn` (**Rs. 9,000**)
   Without a bonus line, the voucher would be unbalanced by Rs. 900 and trigger `[AUTO-BALANCING LINE]`.
   **Add explicit Debit line for Voucher Bonus:**
   - `Debit <Bonus/Promo Discount GL, e.g. 80180012>` = `totalExchangeVoucherBonus` (**Rs. 900**)
   - Narration: `Exchange Voucher Bonus (+%) | ${jvDateStr}`
   
   **Resulting Balanced Accounting Entries:**
   - **Day 1 (Return & Voucher Issuance):**
     - `Dr. 40020014 Retail Sales Return`: **9,000**
     - `Dr. 80180012 (or Promo Discount GL) Exchange Voucher Bonus`: **900**
     - `Cr. 12070010 Exchange Voucher Liability`: **9,900**
     *(Debits 9,900 = Credits 9,900 — Balanced!)*
   - **Day 2 (Redemption on Rs. 10,000 Sale + Rs. 100 Cash):**
     - `Dr. 12070002 / Bank (Cash)`: **100**
     - `Dr. 12070010 Exchange Voucher Collected`: **9,900**
     - `Cr. Sales Revenue`: **10,000** *(net of FBR fee)*
     *(Debits 10,000 = Credits 10,000 — Balanced, and `12070010` liability clears to 0!)*
3. **Update `generateDaywiseReconciliationVoucherForDate` (Midnight RSRV — lines 3162–3246):**
   - Include the `totalExchangeVoucherBonus` debit line alongside `salesReturn` if needed, or ensure cross-day RSRV accounting stays aligned with `getDaywiseReconciliation`.
4. **Effect on Cash Drawer (`expectedCash` / `cashBreakdown`):**
   - **Zero impact** on `expectedCash`, `actualCash`, or `cashBreakdown.total`, because no extra cash leaves the drawer — the uplift exists purely inside the `EXCHANGE` voucher balance.

---

## 8. Step-by-Step Implementation Checklist

- [ ] **Step 1 (Decision):** Confirm Calculation Option (Option A: `%` on Paid Price vs. Option B: Capped at Retail Price), Max `%` cap, Manager PIN requirement, and exact COA GL Code for RS-RV bonus debit.
- [ ] **Step 2 (Prisma Schema & Migration):** Add `baseValue`, `bonusPercent`, `bonusAmount`, `bonusReason`, `bonusApprovedById` on `Voucher` and `voucherBonusPercent`, `voucherBonusAmount`, `voucherFaceValue` on `PosReturn` in `nestjs_backend/prisma/schema/pos/pos.prisma`. Run `npx prisma migrate dev`.
- [ ] **Step 3 (Backend Voucher & Return):** Update `VoucherService.issueVoucher` / `issueExchangeVoucher`, `PosSalesController.returnOrder`, and `PosSalesService.returnItems` / `getReturnDetails`.
- [ ] **Step 4 (Backend Reconciliation & Exports):** Update `PosSessionService` (`getReconciliationDetails`, `getDaywiseReconciliation`, `generateReconciliationVoucher`, `generateDaywiseReconciliationVoucherForDate`) and `VoucherRegisterExportService`.
- [ ] **Step 5 (Frontend UI & Receipts):** Update `frontend/app/pos/sales/returns/page.tsx`, `frontend/components/pos/print-return-receipt.tsx`, and `frontend/app/pos/reports/reconciliation/page.tsx`.
- [ ] **Step 6 (Testing):**
  - Test return with `0%` bonus (regression check — everything identical to current behavior).
  - Test return with `+10%` bonus (verify `PosReturn.grandTotal = 9,000`, `Voucher.faceValue = 9,900`, FBR Credit Note = `9,000`, Shopify discount code = `9,900`).
  - Test redeeming the `9,900` voucher on a `10,000` item (`+100` cash) and verify `/pos/reports/reconciliation` and RS-RV Debit/Credit balance.
  - Test partial redemption (`8,000` used → `1,900` `CRD-` generated) and cross-outlet return (`STN` + original outlet reconciliation).
