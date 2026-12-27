# Optional free-hosted payment recovery scheduler (not provisioned)

This change merely adds a default-disabled server-to-server endpoint. It neither schedules a job nor grants permission to make payments. Do not enable it until the exact backend staging candidate, restorable backup, migrations/preflight 003a–007, merchant production approval, actual signed webhook and recovery test have been approved. The worker can acknowledge/settle an already verified payment; it cannot create an order, charge, refund, send receipts, change trial dates, or process other merchants. Existing checkout and entitlement flags stay off. Recovery authorization uses the operator-owned `cashfree_target` scope/origin, distinct from the new-checkout marker; keep recovery available when revoking new checkout after activation.

## Runtime configuration (separate from new checkout)

- Existing `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY`, `CASHFREE_WEBHOOK_SECRET` are **sandbox only**. Production requires `NODE_ENV=production`, `CASHFREE_ENV=production`, `CASHFREE_PRODUCTION_APP_ID`, `CASHFREE_PRODUCTION_SECRET_KEY`, the exact `CASHFREE_PRODUCTION_DB_ORIGIN`, `CASHFREE_RECOVERY_ENABLED=true`, and independently provisioned production merchant/DB marker. No fallback to sandbox. `CASHFREE_PRODUCTION_WEBHOOK_SECRET`, if omitted, defaults only to the production API secret; an explicitly empty value disables webhook/checkout. Do not send credentials to an external verifier or copy them into source.
- Leave `CASHFREE_RECOVERY_HTTP_ENABLED=false` unless deliberately activating this scheduler. Generate a new independent 32-byte cryptographically random base64url secret, save it directly into Render's `CASHFREE_RECOVERY_HTTP_SECRET` and Supabase Vault secret name `ratevo_cashfree_recovery_scheduler`. Never reuse Cashfree, Supabase service-role, legacy cron or auth credentials. Application uses HMAC-SHA256 with that secret, not the raw header.
- Endpoint is POST `/api/internal/cashfree/reconcile`, with `x-ratevo-recovery-timestamp` ten-digit UTC epoch seconds, `x-ratevo-recovery-signature` lowercase hex HMAC of UTF-8 `ratevo-recovery-v1\nPOST\n/api/internal/cashfree/reconcile\n<timestamp>`. Empty JSON object only; no query, user order, limit, browser token or legacy secret. Invalid mode/header/timestamp returns non-informative 404; duplicate/cooldown 429; failed worker 503. Response only aggregate counts. No bearer credential appears in queued request metadata. Timestamp accepts up to 180 seconds of age and 10 seconds future skew, a single-process monotonic replay fence and 60-second cooldown; a restart can lose that replay fence, but each claim has a DB fenced generation and lease. Do not consider it a distributed global rate limiter.
- Fixed max two recovery jobs per accepted request; no long-running resident worker. Existing worker stops claiming after 45 seconds and each DB/gateway call has timeout; a final bounded job can extend wall time beyond 45 seconds. A lost response does not imply no settlement: generation/lease fences and replay-safe accounting are authoritative. Do not automatically start another order. Inspect reconciliation backlog and escalations.

## Supabase Cron / pg_net example (DO NOT EXECUTE without separate approval)

First run the metadata-only preflight in `cashfree_recovery_scheduler_preflight.sql`; confirm extensions, schema resolution, and role grants. Vault decrypt view, queue/request/response tables, and cron jobs/logs must not be exposed to anon/authenticated or untrusted direct DB roles. Inspect effective privileges and RLS with an operator; do not modify existing shared extension grants blindly. Supabase documents that pg_net stores header values in an unlogged request queue: this design queues only a short-lived signature, not the shared secret. Store the secret through the secure Vault interface, never in cron command history, SQL logs, or repo. Do not expose the signing SQL as a public RPC. Review all actual endpoint destinations/redirects and use canonical HTTPS.

Illustrative SQL after approvals, with deliberately invalid placeholder endpoint:

```sql
-- Replace only the approved destination; use Dashboard Vault for secret.
-- Verify pgcrypto is in extensions schema first; no key appears in cron command.
SELECT cron.schedule(
  'ratevo-cashfree-recovery-v1',
  '*/5 * * * *',
  $job$
    WITH secret AS (
      SELECT min(decrypted_secret) AS value FROM vault.decrypted_secrets
      WHERE name='ratevo_cashfree_recovery_scheduler'
      HAVING count(*)=1
    ), stamp AS (
      SELECT floor(extract(epoch FROM statement_timestamp()))::bigint::text AS value
    )
    SELECT net.http_post(
      url := 'https://approved-render-service.invalid/api/internal/cashfree/reconcile',
      body := '{}'::jsonb,
      headers := jsonb_build_object(
        'Content-Type','application/json',
        'x-ratevo-recovery-timestamp', stamp.value,
        'x-ratevo-recovery-signature', encode(extensions.hmac(
          convert_to('ratevo-recovery-v1'||chr(10)||'POST'||chr(10)||'/api/internal/cashfree/reconcile'||chr(10)||stamp.value,'UTF8'),
          convert_to(secret.value,'UTF8'),'sha256'),'hex')
      ),
      timeout_milliseconds := 150000
    )
    FROM secret CROSS JOIN stamp
    WHERE secret.value ~ '^[A-Za-z0-9_-]{43,128}$';
  $job$
);
-- Rollback only this dedicated scheduled job, after separately approved:
-- SELECT cron.unschedule('ratevo-cashfree-recovery-v1');
```

An HTTP response timeout/cold start is not proof that the worker did not complete. Check the specific job's run metadata and request response status/timeout only; never dump header, secret or request queue contents. Database cron history grows; obtain separate authorization to retain/clean only this job's old rows. Existing free Render service can sleep after 15 idle minutes; a timer every five minutes may keep it awake continuously and use approximately all monthly free hours (750 shared workspace hours), not guarantee uptime. Verify shared usage before scheduling. A longer cadence, e.g. 20–30 minutes, saves hours but delays recovery and may cold-start; initially keep manual/off and test one signed invocation first. Free hosting limits and outages preclude a guaranteed recovery SLA. Alert operator on repeated 503/timeout or queue backlog; no paid plan or automatic cleanup is provisioned.

References: [Supabase pg_net reference](https://supabase.com/docs/guides/database/extensions/pg_net), [Supabase Cron](https://supabase.com/docs/guides/cron/quickstart), [Supabase Vault and queued header warning](https://supabase.com/docs/guides/functions/schedule-functions), [Render Free limits](https://render.com/docs/free).
