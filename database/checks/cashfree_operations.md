# Cashfree recovery operations

**Release status is HOLD.** Production order creation is disabled by default. The proposed 007 migration adds an independent false-by-default production opt-in, described in [production rollout](cashfree_production_rollout.md). No scheduler, merchant binding, live account, credentials, email sender or deployment is provisioned by this change.

## Scope and prerequisite checks

- Use only a dedicated synthetic database for rehearsal. Read cashfree_reconciliation.md before applying migrations. The full sequence is 003, 004, 005, 006 on the appropriate base schema. 004 supplies businesses.phone. Skipping it can cause SQLSTATE 42703 in the column grants of 005. 005 alone is not the historical upgrade path.
- Inspect existing foreign key names, nonstandard cascades, grants, owner relationships and unbound or orphaned history. 006 is transactional and fails on unexpected cascading FK names. It adds restrictive references, keeps prior evidence, and prevents order remapping. NOT VALID constraints still check new writes and parent deletions. Investigate old violations separately before validation. Rehearse lock impact and rollback on a restorable test copy. Never rerun old migrations over 006.
- The operator must independently confirm database identity, gateway mode and merchant of record. There is one cashfree_target per isolated database. Its scope combines the precise environment with the SHA-256 fingerprint of the app ID, and its origin is the canonical HTTPS database origin. No secret or raw app ID goes into the queue. Fingerprinting is an identity comparison, not a substitute for authenticating Cashfree. Do not copy bindings across environments. A rotated app ID or moved merchant needs an independently audited mapping.
- Sandbox requires non-production runtime, the matching CASHFREE_SANDBOX_DB_ORIGIN and independent cashfree_sandbox_target marker. Production **reads** additionally require production runtime, matching CASHFREE_PRODUCTION_DB_ORIGIN, and explicit CASHFREE_RECOVERY_ENABLED authorization. Proposed production checkout additionally requires the explicit runtime switch, approved HTTPS client/API origins, and independently provisioned checkout marker from 007. Target mismatch fails closed. No binding or marker is created or enabled automatically.
- New orders acquire a durable queue row in the same transaction. Earlier orders without evidence of their merchant are held as unbound_history. Never assign all historical rows to the current merchant by default. Reconcile the order, owner, currency, plan, amount and environment against independently verified records. Obtain approval for any binding repair, preserve an audit trail and make each approved row due. Until then the worker must skip it. Orphaned subscriptions and events require separate investigation.

## Scheduled work

The CLI scheduler entry point is server/src/reconcileCashfree.js. A separate default-disabled HMAC HTTP trigger for free-hosted schedules is documented in [recovery scheduler](cashfree_recovery_scheduler.md). One invocation polls independently of browser returns, webhook redelivery, the checkout switch and the payment provider switch. It starts no HTTP service. It must have only approved read access to the gateway and scoped database access. It fetches order and attempt data, never creates a gateway order, charges, refunds, emails or retries a checkout. The application and worker share the same validation routine and settlement RPC. Scheduler provisioning and cadence require separate authorization.

The default tick claims up to 8 orders sequentially, with a 32-order hard cap and a 45-second admission window. An admitted operation can outlast that window. Gateway requests have 10-second timeouts, PostgREST requests use an 8-second abort when supported, and queue RPCs use a 4-second lock timeout. Establish an external job deadline, concurrency budget, gateway quota and alert routing before activation.

Due time and order ID break ties. SKIP LOCKED avoids a stalled row blocking its peers. A claim advances due time, issues a new generation and starts a 60-second lease. No database lock is held during provider reads. Completion locks business, payment and job, checks scope, generation and expiry, and rechecks expiry after processing. A stale generation cannot acknowledge events or apply credit. All returned successful IDs, matching inbox acknowledgements and the next probe commit together. Crash or lost acknowledgement leaves a recoverable lease or a committed idempotent result. Reclaims count toward backoff. No fallback writes run outside the fence.

Initial polling intervals are 2 minutes for active, 15 minutes for gateway-closed and 1 hour for successful observations. Ambiguity and failures back off exponentially from one minute up to six hours. Repeated crashes back off too. These are operational defaults, not finality, retention or service-level guarantees. Quarantines and escalations require explicit review. A job never concludes that no further attempt can arrive.

## Evidence and escalation

Treat expiry as closure to new attempts only. The worker keeps inspecting failed, expired, refunded, reviewed and already paid rows. A confirmed additional success can create another financial record but cannot automatically add access to the same order twice. An overlapping replacement cannot silently change the newer plan. Inspect both cashfree_settlements and payments.review_reason, including when the queue shows a successful probe.

A 404, unrecognized state, truncated or contradictory evidence, unavailable attempt list or mismatch never authorizes a new identity or a credit. One observation can include at most 128 attempts. Escalate incomplete evidence. Reconcile open inbox rows without matching local payments separately. Do not interpret an empty history response as a refund or as proof of nonpayment.

Use the reported current and prior Indian financial years as a conservative history boundary, April 1 at 00:00 IST. Orders created earlier are escalated and revisited daily without inferring a payment outcome. This is a lookup-horizon assumption, not a retention policy. Reconcile older activity against independently obtained settlement evidence. Verify actual version behavior, pagination, status transitions, idempotency semantics, late settlements, merchant identity and date boundaries in genuine sandbox before any release. The default integration still requests 2023-08-01. Latest public documentation cannot establish that version's behavior.

## Monitoring

Monitor scheduler heartbeat and exit status, claimed, newly applied, held observations, failure count and per-outcome counts. Held observations may repeat. Use distinct payment IDs for financial totals. Restrict these diagnostics to authorized operators. Do not log order payloads, customer identity, credentials or session tokens.

```sql
SELECT outcome, escalation, count(*) AS orders,
       count(*) FILTER (WHERE due_at<=now() AND scope IS NOT NULL) AS due,
       max(now()-due_at) FILTER (WHERE due_at<=now() AND scope IS NOT NULL) AS oldest_due,
       count(*) FILTER (WHERE lease_until<=now()) AS expired_leases,
       sum(reclaims) AS reclaims, max(failures) AS worst_failure_streak,
       count(*) FILTER (WHERE last_probe IS NULL) AS never_probed
FROM public.cashfree_recovery GROUP BY outcome, escalation;

SELECT disposition, receipt_state, currency, count(*) AS transactions,
       sum(amount_paise) AS recorded_paise, min(recorded_at) AS oldest
FROM public.cashfree_settlements GROUP BY disposition,receipt_state,currency;

SELECT event_type,count(*) AS outstanding,min(created_at) AS oldest
FROM public.webhook_events WHERE processed IS NOT TRUE GROUP BY event_type;
```

Escalate identity mismatches, unbound history, repeated crashes, unprocessed successes, missing scheduler heartbeats, growing queue age, receipt uncertainty, unexpected deadlocks and discrepancies with independent gateway totals. Agree on response times, ownership, rate limits and retry budgets before scheduling. No automatic receipt sender, refund, credit allocation or manual hold-release policy is implied.

## Remaining decisions and release evidence

- Payment-bearing businesses and auth users cannot be hard-deleted through the old cascades. No purge deadline, waiver or permanent retention policy has been selected. Obtain an approved deletion, privacy, archival and merchant-rotation process that preserves late settlement mapping.
- New cross-plan purchases are held during paid access. Same-plan renewal and post-expiry choice remain subject to the ordinary order and reconciliation checks. Existing sessions can settle. No proration, scheduled downgrade or financial remedy has been selected.
- Keep the dedicated PostgreSQL harness separate. Its original pins do not cover 006. An independently reviewed update must load 006, seed isolated identity fixtures, adapt T34 to invoke the actual worker against the verified database and add separate-session deletion, lease-expiry, reclaim and plan-change races. Test both parent deletion orderings, SKIP LOCKED fairness, lock waits, transaction rollback, network ambiguity, and real PostgREST role and parameter behavior. PGlite checks serial outcomes, not independent backend schedules or durable process restart.
