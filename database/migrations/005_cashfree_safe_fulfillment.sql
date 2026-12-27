BEGIN;
CREATE TABLE IF NOT EXISTS public.billing_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL CHECK (plan_id IN ('monthly', 'yearly')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'trial', 'active', 'grace', 'expired', 'cancelled')),
  cashfree_order_id TEXT UNIQUE,
  cashfree_payment_id TEXT,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency='INR'),
  trial_ends_at TIMESTAMPTZ,
  paid_until TIMESTAMPTZ,
  started_at TIMESTAMPTZ DEFAULT NOW(),
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_billing_subscriptions_business_id ON public.billing_subscriptions(business_id);
CREATE INDEX IF NOT EXISTS idx_billing_subscriptions_cashfree_order ON public.billing_subscriptions(cashfree_order_id);

ALTER TABLE public.billing_subscriptions ENABLE ROW LEVEL SECURITY;

-- Owner can view their own subscriptions
DROP POLICY IF EXISTS "Owners can view own subscriptions" ON public.billing_subscriptions;
CREATE POLICY "Owners can view own subscriptions"
  ON public.billing_subscriptions FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.businesses
      WHERE public.businesses.id = public.billing_subscriptions.business_id
      AND public.businesses.owner_id = auth.uid()
    )
  );

-- Service role (backend) manages subscriptions
GRANT ALL ON public.billing_subscriptions TO service_role;
GRANT SELECT ON public.billing_subscriptions TO authenticated;

-- Updated_at trigger for billing_subscriptions
CREATE OR REPLACE FUNCTION public.update_billing_subscriptions_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog;

DROP TRIGGER IF EXISTS update_billing_subscriptions_updated_at ON public.billing_subscriptions;
CREATE TRIGGER update_billing_subscriptions_updated_at
  BEFORE UPDATE ON public.billing_subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION public.update_billing_subscriptions_updated_at();

-- ============================================================================
CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  cashfree_order_id TEXT NOT NULL UNIQUE,
  cashfree_payment_id TEXT,
  plan_id TEXT NOT NULL CHECK (plan_id IN ('monthly', 'yearly')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency='INR'),
  status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'failed', 'refunded')),
  payment_method_label TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payments_business_id ON public.payments(business_id);
CREATE INDEX IF NOT EXISTS idx_payments_owner_id ON public.payments(owner_id);
CREATE INDEX IF NOT EXISTS idx_payments_cashfree_order_id ON public.payments(cashfree_order_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON public.payments(status);

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

-- Owner can view their own payments
DROP POLICY IF EXISTS "Owners can view own payments" ON public.payments;
CREATE POLICY "Owners can view own payments"
  ON public.payments FOR SELECT
  USING (auth.uid() = owner_id);

-- Service role (backend) manages payments
GRANT ALL ON public.payments TO service_role;
GRANT SELECT ON public.payments TO authenticated;

-- Updated_at trigger for payments
CREATE OR REPLACE FUNCTION public.update_payments_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog;

DROP TRIGGER IF EXISTS update_payments_updated_at ON public.payments;
CREATE TRIGGER update_payments_updated_at
  BEFORE UPDATE ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION public.update_payments_updated_at();

-- ============================================================================
-- WEBHOOK_EVENTS TABLE
-- Idempotency log for Cashfree webhooks (at-least-once delivery)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL,
  cashfree_order_id TEXT NOT NULL,
  cashfree_payment_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE, -- event_type + order_id + payment_id (or event_id)
  payload_jsonb JSONB NOT NULL,
  processed BOOLEAN DEFAULT FALSE,
  processing_error TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webhook_events_order_id ON public.webhook_events(cashfree_order_id);
CREATE INDEX IF NOT EXISTS idx_webhook_events_idempotency_key ON public.webhook_events(idempotency_key);

ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;

-- No direct access for authenticated users (internal only)
-- Service role manages webhook events
GRANT ALL ON public.webhook_events TO service_role;
REVOKE ALL ON public.webhook_events FROM anon, authenticated;

-- ============================================================================

ALTER TABLE public.billing_subscriptions DROP CONSTRAINT IF EXISTS billing_subscriptions_status_check;
ALTER TABLE public.billing_subscriptions ADD CONSTRAINT billing_subscriptions_status_check CHECK (status IN ('pending','trial','active','grace','expired','cancelled'));
-- A pending order and subscription must be inserted in the same transaction.
CREATE OR REPLACE FUNCTION public.track_cashfree_order()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    UPDATE public.billing_subscriptions SET status='cancelled', cancelled_at=now()
      WHERE cashfree_order_id=NEW.cashfree_order_id AND status='pending';
    RETURN NEW;
  END IF;
  INSERT INTO public.billing_subscriptions(business_id, plan_id, status, cashfree_order_id, amount_paise, currency)
  VALUES (NEW.business_id, NEW.plan_id, 'pending', NEW.cashfree_order_id, NEW.amount_paise, NEW.currency);
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.track_cashfree_order() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS track_cashfree_order ON public.payments;
CREATE TRIGGER track_cashfree_order AFTER INSERT ON public.payments
  FOR EACH ROW WHEN (NEW.status='pending') EXECUTE FUNCTION public.track_cashfree_order();
DROP TRIGGER IF EXISTS close_cashfree_order ON public.payments;
CREATE TRIGGER close_cashfree_order AFTER UPDATE OF status ON public.payments
  FOR EACH ROW WHEN (OLD.status='pending' AND NEW.status='failed') EXECUTE FUNCTION public.track_cashfree_order();
-- No sandbox target is trusted by default. An isolated database must be
-- explicitly identified by its operator, outside this migration.
CREATE TABLE IF NOT EXISTS public.cashfree_sandbox_target (
  origin text PRIMARY KEY
);
ALTER TABLE public.cashfree_sandbox_target ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cashfree_sandbox_target FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.cashfree_sandbox_target TO service_role;

-- Preserve historical rows. A review is not a cancellation, refund or new grant.
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS review_reason text,
  ADD COLUMN IF NOT EXISTS close_reason text,
  ADD COLUMN IF NOT EXISTS replaced_by text,
  ADD COLUMN IF NOT EXISTS closed_paid_until timestamptz,
  ADD COLUMN IF NOT EXISTS closed_plan text,
  ADD COLUMN IF NOT EXISTS gateway_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS create_claim_until timestamptz;

-- No cascading deletion of financial evidence. Never infer an earlier grant
-- from the business's current expiry, which can include other purchases.
CREATE TABLE IF NOT EXISTS public.cashfree_settlements (
  payment_id text PRIMARY KEY CHECK (btrim(payment_id) <> ''),
  order_id text NOT NULL,
  business_id uuid NOT NULL,
  plan_id text NOT NULL,
  amount_paise integer NOT NULL,
  currency text NOT NULL,
  disposition text NOT NULL CHECK (disposition IN ('applied','review','historical')),
  reason text,
  paid_until timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  receipt_state text NOT NULL DEFAULT 'none' CHECK (receipt_state IN ('none','pending','sending','sent','uncertain')),
  receipt_attempt_at timestamptz,
  CHECK (disposition <> 'review' OR reason IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS cashfree_one_grant ON public.cashfree_settlements(order_id)
  WHERE disposition IN ('applied','historical');
ALTER TABLE public.cashfree_settlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cashfree_settlements FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE ON public.cashfree_settlements TO service_role;

-- On upgrade, multiple unresolved orders must all remain discoverable.
UPDATE public.payments p SET review_reason='historical_multiple_pending'
WHERE p.status='pending' AND p.review_reason IS NULL AND p.business_id IN (
  SELECT business_id FROM public.payments WHERE status='pending' GROUP BY business_id HAVING count(*)>1
);
UPDATE public.payments p SET review_reason='historical_duplicate_payment_id'
WHERE p.cashfree_payment_id IN (
  SELECT cashfree_payment_id FROM public.payments WHERE cashfree_payment_id IS NOT NULL
  GROUP BY cashfree_payment_id HAVING count(*)>1
) AND p.review_reason IS NULL;

-- Old partial fulfillment can leave the business active while the payment
-- still looks pending. Never re-grant it just because its history is missing.
UPDATE public.payments p SET review_reason='historical_access_uncertain'
FROM public.businesses b WHERE p.business_id=b.id AND p.status='pending'
  AND p.gateway_expires_at IS NULL AND p.review_reason IS NULL
  AND (b.paid_until IS NOT NULL OR b.subscription_status='active')
  AND NOT EXISTS (SELECT FROM public.billing_subscriptions s WHERE s.cashfree_order_id=p.cashfree_order_id);

-- A missing provisional row is repairable only with unambiguous pending data.
INSERT INTO public.billing_subscriptions(business_id,plan_id,status,cashfree_order_id,amount_paise,currency,created_at)
SELECT p.business_id,p.plan_id,'pending',p.cashfree_order_id,p.amount_paise,p.currency,p.created_at
FROM public.payments p JOIN public.businesses b ON b.id=p.business_id AND b.owner_id=p.owner_id
WHERE p.status='pending' AND p.review_reason IS NULL AND p.amount_paise>0 AND p.currency='INR'
  AND p.cashfree_payment_id IS NULL AND p.paid_at IS NULL
ON CONFLICT (cashfree_order_id) DO NOTHING;

UPDATE public.payments p SET review_reason='historical_inconsistent_record'
WHERE p.review_reason IS NULL AND (
  p.amount_paise<=0 OR p.currency IS DISTINCT FROM 'INR'
  OR NOT EXISTS (SELECT FROM public.businesses b WHERE b.id=p.business_id AND b.owner_id=p.owner_id)
  OR (p.status='pending' AND (p.cashfree_payment_id IS NOT NULL OR p.paid_at IS NOT NULL))
  OR (p.status='paid' AND nullif(btrim(p.cashfree_payment_id),'') IS NULL)
  OR (p.status IN ('pending','paid') AND NOT EXISTS (
    SELECT FROM public.billing_subscriptions s WHERE s.cashfree_order_id=p.cashfree_order_id
      AND s.business_id=p.business_id AND s.plan_id=p.plan_id AND s.amount_paise=p.amount_paise
      AND s.currency=p.currency AND (
        (p.status='pending' AND s.status='pending' AND s.cashfree_payment_id IS NULL AND s.paid_until IS NULL)
        OR (p.status='paid' AND s.status IN ('active','grace','expired') AND s.paid_until IS NOT NULL
            AND s.cashfree_payment_id=p.cashfree_payment_id)
      )
  ))
);
INSERT INTO public.cashfree_settlements(payment_id,order_id,business_id,plan_id,amount_paise,currency,disposition,paid_until)
SELECT p.cashfree_payment_id,p.cashfree_order_id,p.business_id,p.plan_id,p.amount_paise,p.currency,'historical',s.paid_until
FROM public.payments p JOIN public.billing_subscriptions s USING(cashfree_order_id)
WHERE p.status='paid' AND p.review_reason IS NULL
ON CONFLICT DO NOTHING;

CREATE UNIQUE INDEX IF NOT EXISTS payments_unique_gateway_payment ON public.payments(cashfree_payment_id)
  WHERE cashfree_payment_id IS NOT NULL AND review_reason IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_pending_business
  ON public.payments(business_id) WHERE status='pending' AND review_reason IS NULL;

-- Consistent lock order for reservation, closure and settlement: business,
-- then payment, then subscription. A terminal order can still settle later.
CREATE OR REPLACE FUNCTION public.close_cashfree_order(p_order_id text, p_reason text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE b public.businesses%ROWTYPE; p public.payments%ROWTYPE;
BEGIN
  IF p_reason IS NULL OR p_reason NOT IN ('EXPIRED','TERMINATED','REJECTED','MISSING_AFTER_EXPIRY','LEGACY_MISSING') THEN
    RAISE EXCEPTION 'Invalid closure';
  END IF;
  SELECT biz.* INTO STRICT b FROM public.businesses biz JOIN public.payments pay
    ON pay.business_id=biz.id AND pay.owner_id=biz.owner_id
    WHERE pay.cashfree_order_id=p_order_id FOR UPDATE OF biz;
  SELECT * INTO STRICT p FROM public.payments WHERE cashfree_order_id=p_order_id
    AND business_id=b.id AND owner_id=b.owner_id FOR UPDATE;
  IF p.status <> 'pending' OR p.review_reason IS NOT NULL THEN RETURN false; END IF;
  IF p_reason='LEGACY_MISSING' THEN
    IF p.gateway_expires_at IS NULL THEN
      UPDATE public.payments SET review_reason='legacy_creation_unknown' WHERE id=p.id;
    END IF;
    RETURN false;
  END IF;
  IF p_reason='MISSING_AFTER_EXPIRY' AND
     (p.gateway_expires_at IS NULL OR clock_timestamp() < p.gateway_expires_at + interval '1 minute'
      OR p.create_claim_until > clock_timestamp()) THEN RETURN false; END IF;
  UPDATE public.payments SET status='failed',close_reason=p_reason,
    closed_paid_until=b.paid_until,closed_plan=b.subscription_plan WHERE id=p.id;
  RETURN true;
END; $$;
REVOKE ALL ON FUNCTION public.close_cashfree_order(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.close_cashfree_order(text,text) TO service_role;

-- Serialize decisions per business. The payment row UUID is also the stable gateway
-- idempotency key. A claim only throttles POST retries, never expires an order.
CREATE OR REPLACE FUNCTION public.reserve_cashfree_order(
  p_business_id uuid, p_owner_id uuid, p_plan_id text, p_amount_paise integer,
  p_currency text, p_expected_paid_until timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  biz public.businesses%ROWTYPE;
  pay public.payments%ROWTYPE;
  fresh boolean := false;
  can_create boolean := false;
BEGIN
  SELECT * INTO STRICT biz FROM public.businesses
    WHERE id=p_business_id AND owner_id=p_owner_id FOR UPDATE;
  IF biz.paid_until IS DISTINCT FROM p_expected_paid_until THEN
    RETURN jsonb_build_object('state','stale');
  END IF;

  IF EXISTS (SELECT FROM public.billing_subscriptions s WHERE s.business_id=p_business_id
       AND s.cashfree_order_id IS NOT NULL AND NOT EXISTS (
         SELECT FROM public.payments parent WHERE parent.cashfree_order_id=s.cashfree_order_id
           AND parent.business_id=p_business_id))
     OR EXISTS (SELECT FROM public.payments WHERE business_id=p_business_id AND review_reason IS NOT NULL)
     OR EXISTS (SELECT FROM public.cashfree_settlements WHERE business_id=p_business_id AND disposition='review') THEN
    RETURN jsonb_build_object('state','review');
  END IF;
  SELECT * INTO pay FROM public.payments
    WHERE business_id=p_business_id AND status='pending' FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.payments(business_id, owner_id, cashfree_order_id, plan_id, amount_paise, currency, status, gateway_expires_at)
    VALUES (p_business_id, p_owner_id, 'ord_' || replace(gen_random_uuid()::text,'-',''),
            p_plan_id, p_amount_paise, p_currency, 'pending',date_trunc('second',clock_timestamp())+interval '1 hour') RETURNING * INTO pay;
    UPDATE public.payments SET replaced_by=pay.cashfree_order_id
      WHERE business_id=p_business_id AND status='failed' AND replaced_by IS NULL;
    fresh := true;
  END IF;
  IF pay.owner_id IS DISTINCT FROM p_owner_id THEN RAISE EXCEPTION 'Checkout owner mismatch'; END IF;
  IF pay.plan_id IS DISTINCT FROM p_plan_id OR pay.amount_paise IS DISTINCT FROM p_amount_paise
     OR pay.currency IS DISTINCT FROM p_currency THEN
    RETURN jsonb_build_object('state','conflict','order_id',pay.cashfree_order_id,'expires_at',pay.gateway_expires_at);
  END IF;
  IF pay.gateway_expires_at > clock_timestamp() AND
     (pay.create_claim_until IS NULL OR pay.create_claim_until <= clock_timestamp()) THEN
    UPDATE public.payments SET create_claim_until=clock_timestamp()+interval '30 seconds' WHERE id=pay.id;
    can_create := true;
  END IF;
  RETURN jsonb_build_object('state','pending','order_id',pay.cashfree_order_id,
    'key',pay.id,'expires_at',pay.gateway_expires_at,'fresh',fresh,'can_create',can_create);
END; $$;
REVOKE ALL ON FUNCTION public.reserve_cashfree_order(uuid,uuid,text,integer,text,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_cashfree_order(uuid,uuid,text,integer,text,timestamptz) TO service_role;


-- One immutable financial identity per confirmed Cashfree transaction.
-- Entitlement is a separate decision. Do not infer a refund or switch plans
-- when a late payment overlaps a successor or a historical inconsistency.
CREATE OR REPLACE FUNCTION public.record_cashfree_success(
  p_order_id text,p_amount_paise integer,p_currency text,p_payment_id text,p_multiple boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  b public.businesses%ROWTYPE; p public.payments%ROWTYPE;
  s public.billing_subscriptions%ROWTYPE; previous public.cashfree_settlements%ROWTYPE;
  reason text; expiry timestamptz; settled timestamptz;
BEGIN
  IF nullif(btrim(p_payment_id),'') IS NULL THEN RAISE EXCEPTION 'Missing payment ID'; END IF;
  SELECT biz.* INTO STRICT b FROM public.businesses biz JOIN public.payments pay ON pay.business_id=biz.id
    WHERE pay.cashfree_order_id=p_order_id FOR UPDATE OF biz;
  SELECT * INTO STRICT p FROM public.payments WHERE cashfree_order_id=p_order_id AND business_id=b.id FOR UPDATE;
  IF p.amount_paise IS DISTINCT FROM p_amount_paise OR p.currency IS DISTINCT FROM p_currency
     OR p_currency IS DISTINCT FROM 'INR' OR p_amount_paise<=0 THEN RAISE EXCEPTION 'Payment mismatch'; END IF;
  SELECT * INTO previous FROM public.cashfree_settlements WHERE payment_id=p_payment_id;
  IF FOUND THEN
    IF previous.order_id<>p_order_id OR previous.business_id<>b.id OR previous.amount_paise<>p_amount_paise
       OR previous.currency<>p_currency OR previous.plan_id<>p.plan_id THEN
      RAISE EXCEPTION 'duplicate transaction identity conflict';
    END IF;
    RETURN jsonb_build_object('already_processed',true,'business_id',b.id,
      'paid_until',previous.paid_until,'reconciliation_required',previous.disposition='review' OR p.review_reason IS NOT NULL);
  END IF;
  SELECT * INTO s FROM public.billing_subscriptions WHERE cashfree_order_id=p_order_id FOR UPDATE;
  settled := clock_timestamp();
  reason := CASE
    WHEN b.owner_id IS DISTINCT FROM p.owner_id THEN 'owner_changed'
    WHEN p.review_reason IS NOT NULL THEN p.review_reason
    WHEN p.status='pending' AND EXISTS (SELECT FROM public.payments later
      WHERE later.business_id=p.business_id AND later.id<>p.id AND later.status='paid'
        AND later.created_at>p.created_at AND later.review_reason IS NULL) THEN 'newer_payment_exists'
    WHEN p_multiple OR p.status IN ('paid','refunded') OR p.cashfree_payment_id IS NOT NULL THEN 'additional_or_historical_success'
    WHEN EXISTS (SELECT FROM public.payments WHERE cashfree_payment_id=p_payment_id AND id<>p.id) THEN 'historical_identity_conflict'
    WHEN p.status='failed' AND (p.close_reason IS NULL OR p.close_reason='REJECTED') THEN 'unexpected_late_success'
    WHEN p.status='failed' AND (p.replaced_by IS NOT NULL OR b.paid_until IS DISTINCT FROM p.closed_paid_until
      OR b.subscription_plan IS DISTINCT FROM p.closed_plan OR EXISTS (
        SELECT FROM public.payments newer WHERE newer.business_id=b.id AND newer.id<>p.id
          AND (newer.status='pending' OR (newer.status='paid' AND newer.created_at>=p.created_at))
      )) THEN 'late_after_replacement'
    WHEN s.id IS NULL OR s.business_id<>p.business_id OR s.plan_id<>p.plan_id OR s.amount_paise<>p.amount_paise
      OR s.currency IS DISTINCT FROM p.currency OR s.cashfree_payment_id IS NOT NULL OR s.paid_until IS NOT NULL
      OR s.status<>CASE WHEN p.status='failed' THEN 'cancelled' ELSE 'pending' END THEN 'subscription_mismatch'
  END;
  IF reason IS NULL THEN
    expiry := greatest(settled,b.paid_until) + CASE p.plan_id WHEN 'monthly' THEN interval '30 days'
      WHEN 'yearly' THEN interval '365 days' END;
    IF expiry IS NULL THEN RAISE EXCEPTION 'Invalid plan'; END IF;
  END IF;

  INSERT INTO public.cashfree_settlements(payment_id,order_id,business_id,plan_id,amount_paise,currency,
    disposition,reason,paid_until,receipt_state)
  VALUES(p_payment_id,p_order_id,b.id,p.plan_id,p.amount_paise,p.currency,
    CASE WHEN reason IS NULL THEN 'applied' ELSE 'review' END,reason,expiry,
    CASE WHEN reason IS NULL THEN 'pending' ELSE 'none' END);
  IF reason IS NOT NULL THEN
    -- Preserve existing paid/refunded identities and contradictory history.
    UPDATE public.payments SET review_reason=reason,
      status=CASE WHEN status='refunded' THEN status ELSE 'paid' END,
      paid_at=coalesce(paid_at,settled),
      cashfree_payment_id=CASE WHEN reason='historical_identity_conflict' THEN cashfree_payment_id
        ELSE coalesce(cashfree_payment_id,p_payment_id) END WHERE id=p.id;
  ELSE
    UPDATE public.businesses SET subscription_status='active',subscription_plan=p.plan_id,
      paid_until=expiry,updated_at=settled WHERE id=b.id;
    UPDATE public.payments SET status='paid',cashfree_payment_id=p_payment_id,paid_at=settled WHERE id=p.id;
    UPDATE public.billing_subscriptions SET status='active',cancelled_at=NULL,started_at=settled,
      cashfree_payment_id=p_payment_id,paid_until=expiry WHERE id=s.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Missing subscription'; END IF;
  END IF;
  RETURN jsonb_build_object('already_processed',false,'business_id',b.id,'paid_until',expiry,
    'reconciliation_required',reason IS NOT NULL);
END; $$;
REVOKE ALL ON FUNCTION public.record_cashfree_success(text,integer,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_cashfree_success(text,integer,text,text,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.finalize_cashfree_payment(p_order_id text,p_amount_paise integer,p_currency text,p_payment_id text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT public.record_cashfree_success(p_order_id,p_amount_paise,p_currency,p_payment_id,false)
$$;
REVOKE ALL ON FUNCTION public.finalize_cashfree_payment(text,integer,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_cashfree_payment(text,integer,text,text) TO service_role;
-- Never permit a browser client to set billing/trial privileges or payment state.
REVOKE INSERT, UPDATE ON public.businesses FROM PUBLIC, anon, authenticated;
REVOKE UPDATE (trial_ends_at,paid_until,subscription_status,subscription_plan,trial_used,owner_id),
       INSERT (trial_ends_at,paid_until,subscription_status,subscription_plan,trial_used)
  ON public.businesses FROM PUBLIC, anon, authenticated;
GRANT INSERT (owner_id,name,category,address,phone,google_review_url,slug), UPDATE (name,category,address,phone,google_review_url,slug) ON public.businesses TO authenticated;
REVOKE ALL ON public.payments, public.billing_subscriptions, public.webhook_events FROM PUBLIC, anon;
REVOKE INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON public.payments,public.billing_subscriptions,public.webhook_events FROM authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
