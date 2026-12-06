# AQX Comments Ad Placement — 300×250
## Placement specification and advertiser booking / AQX Wallet payment lifecycle

**Status:** Specification recorded in GitHub. This document does not itself deploy code, create database objects, or activate wallet charging.

## 1. Placement identity

- Product: AQX Comments — Company-owned ad inventory
- Placement key: `AQX_COMMENTS_300X250`
- Placement ID: `56eb1534-5068-4f83-8872-378fee369bfa`
- Scope: `aqx_comments_embed`
- Dimensions: 300 × 250 CSS pixels
- Current delivery functions:
  - `aqx-comments-ad-embed`
  - `aqx-comments-ad-delivery`
- Supabase project: `rtrqvxurtcefxxbuqjgf`
- Company direct-tag provider: `AQX_DIRECT_TAG`
- Current company tag inventory ID: `direct-571e549b94`

## 2. Publisher embed contract (approved — preserve exactly)

The existing embed snippet is the integration contract. Do not rename its target, placement key, function URL, or dimensions without an explicit change request.

```html
<!-- AQX Comments Ad Slot | 300x250 -->
<div id="AQX_COMMENTS_AD_300X250"></div>

<script
  async
  src="https://rtrqvxurtcefxxbuqjgf.supabase.co/functions/v1/aqx-comments-ad-embed"
  data-target="AQX_COMMENTS_AD_300X250"
  data-placement="AQX_COMMENTS_300X250">
</script>
```

## 3. Ad selection and fallback policy

The selection priority currently configured for this placement is:

1. Eligible advertiser campaign.
2. Company direct-tag inventory (`AQX_DIRECT_TAG`).
3. AQX house ad.
4. If no eligible fill exists, return `no_fill` and keep the slot empty.

The legacy “أعلن لدينا” fallback is removed from this placement and must not be reintroduced. The slot must never fabricate an impression or render a promotional substitute as if it were a paid campaign.

Company direct-tag record:
- Label: إعلان الشركة
- Size: 300 × 250
- Provider: `AQX_DIRECT_TAG`
- Inventory ID: `direct-571e549b94`
- Third-party tag class: `x571e549b94`
- Third-party host: `data527.click`

The tag is inventory data, not a guarantee that a third-party creative will render in every browser. Record a billable impression only after the agreed viewability/impression event is verified.

## 4. Advertiser booking journey

1. Advertiser signs in to their AQX account.
2. Opens Advertise / Available placements.
3. Selects AQX Comments 300×250.
4. Reviews placement description, dimensions, audience/targeting availability, campaign dates, pricing basis, estimated delivery, and terms.
5. Enters campaign details:
   - campaign name;
   - destination URL;
   - creative or approved third-party ad tag;
   - start and end dates;
   - budget or quantity (impressions), as supported by the pricing model;
   - geographic/device/language targeting only where supported.
6. System validates the creative, destination URL, dimensions, policy compliance, schedule, and available inventory.
7. System calculates the final quote and displays it before payment.
8. Advertiser confirms the order and wallet debit.
9. Campaign enters the review/ready state. Payment alone must not bypass creative review or inventory validation.
10. Once approved and within its schedule, campaign becomes eligible for delivery.
11. Advertiser can view status, spend, verified impressions, clicks, and remaining budget in the campaign report.

## 5. AQX Wallet payment lifecycle

**Currency:** USD, consistent with the AQX Wallet account ledger.

At checkout:
- Read the authenticated user's wallet from the trusted server side.
- Lock or atomically reserve the required amount to prevent concurrent overspending.
- Verify wallet status, available balance, campaign quote, and idempotency key.
- Show the advertiser the amount, placement, campaign, schedule, and refund/cancellation terms.
- On explicit confirmation, debit or reserve funds using a server-side wallet transaction. Never trust a balance or price supplied by browser JavaScript.
- Link the wallet ledger transaction to the campaign/order ID and placement ID.
- Return a receipt and order status.

Required payment states:
- `awaiting_payment`
- `payment_reserved`
- `paid`
- `payment_failed`
- `partially_refunded`
- `refunded`
- `cancelled`

Financial invariants:
- Never debit twice for one order; enforce idempotency.
- Never mark an order paid unless the wallet ledger confirms the transaction.
- Never treat a client-side success message as proof of payment.
- Keep an immutable transaction/audit reference.
- Release reserved funds if validation or approval fails within the defined policy.
- Refund unused prepaid balance on eligible cancellation/termination according to the published terms.
- Do not charge for unverified impressions or time periods in which the placement did not deliver.

## 6. Campaign delivery, measurement, and billing

Each delivery event should include:
- placement ID/key;
- campaign/order ID (nullable for company house inventory);
- source/provider;
- event type;
- server timestamp;
- pseudonymous session/event identifier;
- page origin/domain;
- device class and locale where lawfully available;
- deduplication/idempotency key.

Track separately:
- ad request;
- eligible selection;
- creative response;
- render attempt;
- verified impression;
- click;
- error/no-fill.

Only verified impressions and valid clicks may feed advertiser-facing metrics and billing. Apply deduplication, invalid-traffic filtering, and a documented viewability rule. Never infer a successful impression solely from a successful HTTP response or a database selection.

For prepaid campaigns, decrement the campaign balance only from verified billable events, using an atomic server-side ledger operation. Stop delivery when the budget or impression cap is exhausted, the schedule ends, the campaign is paused, or policy review suspends it.

## 7. Campaign states

- `draft`
- `awaiting_payment`
- `pending_review`
- `approved`
- `scheduled`
- `active`
- `paused`
- `completed`
- `rejected`
- `cancelled`
- `suspended_delivery_error`

A delivery outage must pause billable delivery and prevent charges for unserved inventory. Notify the advertiser and preserve diagnostic events.

## 8. Required data model (implementation target)

Suggested entities:
- `ad_placements`: immutable placement identity, dimensions, scope, status, allowed formats.
- `ad_inventory`: company tags and house creatives; provider, creative payload, approval, availability.
- `advertiser_orders`: advertiser, placement, quote, schedule, budget/cap, order state.
- `advertiser_campaigns`: creative, destination, targeting, schedule, delivery state.
- `wallet_transactions`: authoritative AQX Wallet debit/reserve/release/refund entries.
- `ad_events`: request, selection, render, impression, click and error events.
- `campaign_daily_stats`: deduplicated reporting aggregates.
- `ad_audit_log`: status, approval, payment and configuration changes.

Use foreign keys, row-level security, server-side authorization, database constraints, and transactional RPC/Edge Function operations. Never expose service-role keys or wallet secrets in browser code.

## 9. Server operations / API responsibilities

Implementation should provide authenticated server-side operations equivalent to:
- list placements available to the advertiser;
- quote a proposed campaign;
- create an unpaid order;
- reserve/debit wallet funds idempotently;
- submit creative for review;
- approve/reject campaign;
- activate/pause/cancel campaign;
- record and deduplicate delivery events;
- reconcile campaign spend against wallet ledger;
- refund/release eligible funds;
- retrieve advertiser reports.

The browser must not directly update wallet balances, payment states, billable event totals, or campaign approval fields.

## 10. Acceptance checklist

- [ ] Approved embed snippet remains unchanged.
- [ ] 300×250 placement renders inside the intended container.
- [ ] Company direct tag loads and actual creative visibility is verified in a real target page/browser.
- [ ] No “أعلن لدينا” fallback exists in database selection or embed rendering.
- [ ] No-fill is recorded honestly; no fake impression is counted.
- [ ] Advertiser can select the placement and receive a server-calculated quote.
- [ ] AQX Wallet checkout is authenticated, atomic, idempotent, and ledger-backed.
- [ ] Campaign cannot activate before payment and required review.
- [ ] Billing uses only verified, deduplicated billable events.
- [ ] Delivery errors pause charging and trigger diagnostics.
- [ ] Cancellation/refund/reconciliation paths are tested.
- [ ] Advertiser can see receipt, campaign status, spend, impressions, clicks, and remaining balance.

## 11. Current implementation boundary

The placement selector and embed/delivery Edge Functions exist in Supabase as described above. The database selector was verified to select the company direct-tag record, but actual browser rendering has not yet been proven. This document records the target booking and wallet workflow; it does **not** claim that advertiser checkout, AQX Wallet debit, campaign management UI, or end-to-end billing have already been implemented or tested.

Implementation must be performed against the actual AQX Wallet schema and existing authentication/session contract. Do not replace or modify unrelated AQX identity/session functions.
