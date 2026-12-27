# Cashfree upgrade and reconciliation

This is a rehearsal procedure for a synthetic, isolated database. It gives no authorization to migrate production, configure access, refund a transaction or send mail. Historical records are evidence. A closed order can still have a successful attempt.

For the recovery worker and mandatory isolation checks, also read [Cashfree operations](cashfree_operations.md). Rehearse 006 after 005. Never replay older migrations on top of 006.

## Before rehearsing

1. Establish the exact application revision, database identity, migration history, owner mapping and gateway environment independently. Keep writers, webhook processors and reminders stopped on the test copy. Do not point a staging service at live authentication, email, gateway or customer data.
2. Keep a restorable snapshot of the fixture and a record of the original grants and policies. Validate that a restore works. Use an operator role for migrations and a separate service role for the application. Confirm that businesses has the fields from 003 and that the 003 and 004 payment tables, constraints and triggers match the repository. Stop on unexpected schema, missing unique order IDs, duplicate orders or incompatible types. CREATE TABLE IF NOT EXISTS cannot repair arbitrary schema drift.
3. Run cashfree_preflight.sql separately on the isolated 003 + 004 schema. It uses a read-only transaction. Review every row, including orphaned subscriptions, multiple pending orders, mismatched amounts, historical paid rows, reused transaction IDs and unfinished events. Keep identifiers in restricted audit records. Never export session IDs, signing headers, full payloads or contact details.
4. Compare orders to independent gateway order and attempt history using synthetic fixtures in rehearsal. For eventual authorized reconciliation, match the merchant environment, exact order, transaction, business owner, currency, amount, plan at purchase, capture/refund status, previous access grants and any later order. An empty lookup, timeout or expiry alone cannot disprove settlement.

## Rehearse the migration

Apply 005 as a single transaction on the isolated copy. Do not replay 003 or 004 over 005. They contain broader grants. The migration adds a pending subscription only for a consistent provisional payment, without granting time. It preserves conflicting rows, sets review_reason on ambiguous payments and blocks new orders for affected businesses. It does not fabricate paid intervals. Consistent paid history enters the ledger as historical without sending receipts. Verify before and after counts and confirm that no business entitlement changed. Repeat 005 and check idempotency. Restore the isolated snapshot if checks fail. Do not drop financial tables to roll back.

Sandbox requires an exact HTTPS database origin matching CASHFREE_SANDBOX_DB_ORIGIN, a matching operator-controlled cashfree_sandbox_target row in that isolated database, non-production runtime and independent credentials. The migration creates no marker. Never copy markers to another environment. Verify separate auth, customer data and webhook destinations independently. Neither a hostname check nor a marker proves isolation on its own.

## Review queue

Use read-only inspection under an authorized operator. Do not expose the settlement table to browser roles.

```sql
SELECT business_id, cashfree_order_id, status, review_reason, close_reason, replaced_by
FROM public.payments
WHERE review_reason IS NOT NULL OR status IN ('pending','failed');

SELECT business_id, order_id, payment_id, disposition, reason, receipt_state, receipt_attempt_at
FROM public.cashfree_settlements
WHERE disposition='review' OR receipt_state IN ('pending','sending','uncertain');

SELECT cashfree_order_id, cashfree_payment_id, event_type, created_at
FROM public.webhook_events WHERE processed IS NOT TRUE;
```

- Recheck closed and pending attempts even when no webhook arrived. For a valid signed event with no completed processing, use the gateway's authenticated resend mechanism in the correct environment or reverify through the owning account. Reverification must use the original transaction, never another purchase. An unknown order requires tracing and ownership verification before any manual repair.
- When a later order exists, preserve the newer entitlement. Record both transaction IDs and the decision owner. Do not silently grant stacked days, change plans, cancel an active checkout or assume a refund. Obtain a documented credit, entitlement or refund decision. Verify any previous refund independently. Keep both the original ledger and a separate audit trail of the final resolution. No automatic release of review holds is implemented. Any repair needs an independently reviewed transaction using business, payment and subscription lock order and rechecking all identities before changing a hold.
- If only a provisional subscription is missing, confirm no previous grant or concurrent payment before considering reconstruction. Never infer a historical paid interval from the current business expiry. Multiple unresolved rows stay on hold until each attempt has a known outcome. Orphaned subscriptions also block new reservations.
- A newly reserved order requests a fixed one-hour gateway deadline, shared by retries. An elapsed deadline or 404 does not establish nonpayment. Keep the original order identity until a verified outcome or an audited review. Even confirmed EXPIRED or TERMINATED orders remain eligible for late settlement.
- A pending receipt is eligible for re-verification in its original live environment only. Sandbox sends no receipts. Check the mail provider before addressing sending or uncertain rows. Do not automatically reset or resend unknown outcomes. The payment worker does not dispatch receipts. Reconcile mail outcomes independently and monitor unresolved attempts and events.

## Required evidence before release

Use independent PostgreSQL sessions for concurrent reservation, expiry versus success, duplicate success, competing replacements, transaction rollback and receipt claims. In genuine sandbox verify successful and rejected attempts, retries with the same idempotency key and deadline, duplicate signed events, late settlement in both replacement sequences, return-page loss, and database isolation. Verify lock ordering, least privilege, retry behavior and an approved reconciliation procedure. None of these live or multi-session checks is implied by the in-memory suite.
