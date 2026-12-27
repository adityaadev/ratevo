-- One-time Ratevo pilot coupon. Run only after 007. No coupon seeded here.
-- Coupon hashes are SHA-256 of exact high-entropy codes; never store raw codes.
BEGIN;
CREATE TABLE IF NOT EXISTS public.cashfree_pilot_coupons (
  code_hash text PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  plan_id text NOT NULL DEFAULT 'monthly' CHECK (plan_id='monthly'),
  amount_paise integer NOT NULL DEFAULT 100 CHECK (amount_paise=100),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency='INR'),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  claimed_business_id uuid,
  claimed_owner_id uuid,
  claimed_order_id text UNIQUE,
  claimed_at timestamptz,
  CHECK (expires_at>created_at),
  CHECK (num_nonnulls(claimed_business_id,claimed_owner_id,claimed_order_id,claimed_at) IN (0,4))
);
ALTER TABLE public.cashfree_pilot_coupons ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cashfree_pilot_coupons FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.cashfree_pilot_coupons TO service_role;
GRANT UPDATE (claimed_business_id,claimed_owner_id,claimed_order_id,claimed_at)
  ON public.cashfree_pilot_coupons TO service_role;

-- Once claimed, even an ambiguous or terminal order permanently burns the coupon.
-- Do not create a second order for this hash, reassign its owner, or set claim fields to NULL.
CREATE OR REPLACE FUNCTION public.guard_cashfree_coupon_claim() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF OLD.claimed_order_id IS NOT NULL OR
     (NEW.code_hash,NEW.plan_id,NEW.amount_paise,NEW.currency,NEW.expires_at,NEW.created_at) IS DISTINCT FROM
     (OLD.code_hash,OLD.plan_id,OLD.amount_paise,OLD.currency,OLD.expires_at,OLD.created_at) THEN
    RAISE EXCEPTION 'Immutable Cashfree coupon identity and claim';
  END IF;
  IF NEW.claimed_order_id IS NULL OR OLD.expires_at<=clock_timestamp() OR NOT EXISTS (
      SELECT FROM public.payments p WHERE p.cashfree_order_id=NEW.claimed_order_id
        AND p.business_id=NEW.claimed_business_id AND p.owner_id=NEW.claimed_owner_id
        AND p.plan_id='monthly' AND p.amount_paise=100 AND p.currency='INR'
        AND p.status='pending' AND p.gateway_expires_at>clock_timestamp()
  ) THEN RAISE EXCEPTION 'Invalid Cashfree coupon claim'; END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS guard_cashfree_coupon_claim ON public.cashfree_pilot_coupons;
CREATE TRIGGER guard_cashfree_coupon_claim BEFORE UPDATE ON public.cashfree_pilot_coupons
  FOR EACH ROW EXECUTE FUNCTION public.guard_cashfree_coupon_claim();
REVOKE ALL ON FUNCTION public.guard_cashfree_coupon_claim() FROM PUBLIC,anon,authenticated;

-- A quote is advisory only. Order creation revalidates under locks; it does not
-- trust amounts, plan IDs, expiration or authorization sent from the browser.
CREATE OR REPLACE FUNCTION public.quote_cashfree_coupon(
  p_code_hash text,p_business_id uuid,p_owner_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  coupon public.cashfree_pilot_coupons%ROWTYPE;
  biz public.businesses%ROWTYPE;
  pay public.payments%ROWTYPE;
BEGIN
  SELECT * INTO biz FROM public.businesses WHERE id=p_business_id AND owner_id=p_owner_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','unavailable'); END IF;
  SELECT * INTO coupon FROM public.cashfree_pilot_coupons WHERE code_hash=p_code_hash;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','unavailable'); END IF;
  IF coupon.claimed_order_id IS NOT NULL AND
     (coupon.claimed_business_id IS DISTINCT FROM p_business_id OR coupon.claimed_owner_id IS DISTINCT FROM p_owner_id) THEN
    RETURN jsonb_build_object('state','unavailable');
  END IF;
  IF biz.paid_until>clock_timestamp() AND biz.subscription_plan IS DISTINCT FROM 'monthly' THEN
    RETURN jsonb_build_object('state','active_plan');
  END IF;
  IF EXISTS (SELECT FROM public.cashfree_recovery j JOIN public.payments p
        ON p.cashfree_order_id=j.order_id WHERE p.business_id=p_business_id
        AND j.scope IS NULL AND p.status IN ('pending','failed'))
     OR EXISTS (SELECT FROM public.billing_subscriptions s WHERE s.business_id=p_business_id
       AND s.cashfree_order_id IS NOT NULL AND NOT EXISTS (
         SELECT FROM public.payments parent WHERE parent.cashfree_order_id=s.cashfree_order_id
           AND parent.business_id=p_business_id))
     OR EXISTS (SELECT FROM public.payments WHERE business_id=p_business_id AND review_reason IS NOT NULL)
     OR EXISTS (SELECT FROM public.cashfree_settlements WHERE business_id=p_business_id AND disposition='review') THEN
    RETURN jsonb_build_object('state','review');
  END IF;
  IF coupon.claimed_order_id IS NOT NULL THEN
    SELECT * INTO pay FROM public.payments WHERE cashfree_order_id=coupon.claimed_order_id
      AND business_id=p_business_id AND owner_id=p_owner_id;
    IF NOT FOUND OR pay.status IS DISTINCT FROM 'pending' OR pay.plan_id IS DISTINCT FROM 'monthly'
       OR pay.amount_paise IS DISTINCT FROM 100 OR pay.currency IS DISTINCT FROM 'INR'
       OR pay.gateway_expires_at IS NULL OR pay.gateway_expires_at<=clock_timestamp() THEN
      RETURN jsonb_build_object('state','unavailable');
    END IF;
    RETURN jsonb_build_object('state','pending','amount_paise',100,'expires_at',pay.gateway_expires_at,
      'plan_id','monthly','currency','INR');
  END IF;
  IF coupon.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('state','unavailable'); END IF;
  IF EXISTS (SELECT FROM public.payments WHERE business_id=p_business_id AND status='pending') THEN
    RETURN jsonb_build_object('state','conflict');
  END IF;
  RETURN jsonb_build_object('state','eligible','amount_paise',100,'expires_at',coupon.expires_at,
    'plan_id','monthly','currency','INR');
END; $$;

CREATE OR REPLACE FUNCTION public.reserve_cashfree_coupon_order(
  p_code_hash text,p_business_id uuid,p_owner_id uuid,p_expected_paid_until timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  coupon public.cashfree_pilot_coupons%ROWTYPE;
  biz public.businesses%ROWTYPE;
  pay public.payments%ROWTYPE;
  reservation jsonb;
BEGIN
  -- Serialize competing redeemers, then serialize with all ordinary orders
  -- and payment reconciliation by taking the same business lock as 006.
  SELECT * INTO coupon FROM public.cashfree_pilot_coupons WHERE code_hash=p_code_hash FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','unavailable'); END IF;
  IF coupon.claimed_order_id IS NOT NULL AND
     (coupon.claimed_business_id IS DISTINCT FROM p_business_id OR coupon.claimed_owner_id IS DISTINCT FROM p_owner_id) THEN
    RETURN jsonb_build_object('state','unavailable');
  END IF;
  SELECT * INTO biz FROM public.businesses WHERE id=p_business_id AND owner_id=p_owner_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','unavailable'); END IF;
  IF biz.paid_until>clock_timestamp() AND biz.subscription_plan IS DISTINCT FROM 'monthly' THEN
    RETURN jsonb_build_object('state','active_plan');
  END IF;
  IF biz.paid_until IS DISTINCT FROM p_expected_paid_until THEN
    RETURN jsonb_build_object('state','stale');
  END IF;
  SELECT * INTO pay FROM public.payments WHERE business_id=p_business_id AND status='pending' FOR UPDATE;
  IF coupon.claimed_order_id IS NOT NULL THEN
    -- Only the original order may resume. Never open another discounted order
    -- after an uncertain, closed, paid, or expired attempt.
    IF NOT FOUND OR pay.cashfree_order_id IS DISTINCT FROM coupon.claimed_order_id
       OR pay.owner_id IS DISTINCT FROM p_owner_id OR pay.plan_id IS DISTINCT FROM 'monthly'
       OR pay.amount_paise IS DISTINCT FROM 100 OR pay.currency IS DISTINCT FROM 'INR'
       OR pay.gateway_expires_at IS NULL OR pay.gateway_expires_at<=clock_timestamp() THEN
      RETURN jsonb_build_object('state','unavailable');
    END IF;
  ELSE
    IF coupon.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('state','unavailable'); END IF;
    -- A previously opened ordinary checkout may already have a live Cashfree
    -- session; do not claim it, even if its amount happened to be INR 1.
    IF FOUND THEN RETURN jsonb_build_object('state','conflict'); END IF;
  END IF;

  -- Existing reservation logic retains stale entitlement checks, recovery
  -- guards, merchant/production trigger authorization and idempotency fences.
  reservation := public.reserve_cashfree_order(p_business_id,p_owner_id,'monthly',100,'INR',p_expected_paid_until);
  IF reservation->>'state' IS DISTINCT FROM 'pending' THEN RETURN reservation; END IF;
  IF reservation->>'order_id' IS NULL THEN RAISE EXCEPTION 'Coupon reservation invariant failed'; END IF;
  IF coupon.claimed_order_id IS NOT NULL THEN
    IF reservation->>'order_id' IS DISTINCT FROM coupon.claimed_order_id OR
       (reservation->>'fresh')::boolean IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Coupon reservation invariant failed';
    END IF;
  ELSE
    IF (reservation->>'fresh')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Coupon reservation invariant failed';
    END IF;
    UPDATE public.cashfree_pilot_coupons SET claimed_business_id=p_business_id,
      claimed_owner_id=p_owner_id,claimed_order_id=reservation->>'order_id',claimed_at=clock_timestamp()
      WHERE code_hash=p_code_hash AND claimed_order_id IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Coupon claim invariant failed'; END IF;
  END IF;
  RETURN reservation || jsonb_build_object('amount_paise',100);
END; $$;

REVOKE ALL ON FUNCTION public.quote_cashfree_coupon(text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.reserve_cashfree_coupon_order(text,uuid,uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.quote_cashfree_coupon(text,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_cashfree_coupon_order(text,uuid,uuid,timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
