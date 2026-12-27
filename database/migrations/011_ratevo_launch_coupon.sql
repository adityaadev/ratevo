-- RATEVO100 launch campaign. No campaign is activated or seeded by this migration.
BEGIN;
CREATE TABLE IF NOT EXISTS public.cashfree_launch_campaigns (
  code_hash text PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  starts_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (extract(epoch FROM (expires_at-starts_at))=86400)
);
CREATE TABLE IF NOT EXISTS public.cashfree_launch_claims (
  code_hash text NOT NULL REFERENCES public.cashfree_launch_campaigns(code_hash),
  owner_id uuid NOT NULL,
  business_id uuid NOT NULL,
  order_id text NOT NULL UNIQUE,
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (code_hash,owner_id),
  UNIQUE (code_hash,business_id)
);
ALTER TABLE public.cashfree_launch_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cashfree_launch_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cashfree_launch_campaigns,public.cashfree_launch_claims FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.cashfree_launch_campaigns,public.cashfree_launch_claims TO service_role;
-- SELECT FOR UPDATE requires column-level UPDATE privilege, but identity is
-- immutable via trigger. Campaign activation is operator-only.
GRANT UPDATE (code_hash) ON public.cashfree_launch_campaigns TO service_role;
GRANT INSERT ON public.cashfree_launch_claims TO service_role;

CREATE OR REPLACE FUNCTION public.guard_cashfree_launch_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'Immutable launch campaign or claim';
END; $$;
DROP TRIGGER IF EXISTS guard_launch_campaign_identity ON public.cashfree_launch_campaigns;
CREATE TRIGGER guard_launch_campaign_identity BEFORE UPDATE OR DELETE ON public.cashfree_launch_campaigns
  FOR EACH ROW EXECUTE FUNCTION public.guard_cashfree_launch_immutable();
DROP TRIGGER IF EXISTS guard_launch_claim_identity ON public.cashfree_launch_claims;
CREATE TRIGGER guard_launch_claim_identity BEFORE UPDATE OR DELETE ON public.cashfree_launch_claims
  FOR EACH ROW EXECUTE FUNCTION public.guard_cashfree_launch_immutable();

-- A direct insert cannot attach a mismatched payment.
-- Row lock serializes all claim insertions for a campaign.
CREATE OR REPLACE FUNCTION public.guard_cashfree_launch_claim() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE campaign public.cashfree_launch_campaigns%ROWTYPE;
BEGIN
  SELECT * INTO campaign FROM public.cashfree_launch_campaigns WHERE code_hash=NEW.code_hash FOR UPDATE;
  IF NOT FOUND OR campaign.starts_at>clock_timestamp() OR campaign.expires_at<=clock_timestamp()
     OR NOT EXISTS (
       SELECT FROM public.payments p WHERE p.cashfree_order_id=NEW.order_id AND p.business_id=NEW.business_id
         AND p.owner_id=NEW.owner_id AND p.plan_id='monthly' AND p.amount_paise=100 AND p.currency='INR'
         AND p.status='pending' AND p.gateway_expires_at>clock_timestamp()
     ) OR NOT EXISTS (SELECT FROM public.businesses b WHERE b.id=NEW.business_id AND b.owner_id=NEW.owner_id)
  THEN RAISE EXCEPTION 'Invalid launch coupon claim'; END IF;
  NEW.claimed_at := clock_timestamp();
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS guard_launch_claim_insert ON public.cashfree_launch_claims;
CREATE TRIGGER guard_launch_claim_insert BEFORE INSERT ON public.cashfree_launch_claims
  FOR EACH ROW EXECUTE FUNCTION public.guard_cashfree_launch_claim();
REVOKE ALL ON FUNCTION public.guard_cashfree_launch_claim(),public.guard_cashfree_launch_immutable() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.quote_cashfree_launch_coupon(
  p_code_hash text,p_business_id uuid,p_owner_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  campaign public.cashfree_launch_campaigns%ROWTYPE;
  claim public.cashfree_launch_claims%ROWTYPE;
  biz public.businesses%ROWTYPE;
  pay public.payments%ROWTYPE;
BEGIN
  SELECT * INTO biz FROM public.businesses WHERE id=p_business_id AND owner_id=p_owner_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','unavailable'); END IF;
  SELECT * INTO campaign FROM public.cashfree_launch_campaigns WHERE code_hash=p_code_hash;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','unavailable'); END IF;
  SELECT * INTO claim FROM public.cashfree_launch_claims
    WHERE code_hash=p_code_hash AND (owner_id=p_owner_id OR business_id=p_business_id) LIMIT 1;
  IF FOUND AND (claim.owner_id IS DISTINCT FROM p_owner_id OR claim.business_id IS DISTINCT FROM p_business_id) THEN
    RETURN jsonb_build_object('state','used');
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
  IF claim.order_id IS NOT NULL THEN
    SELECT * INTO pay FROM public.payments WHERE cashfree_order_id=claim.order_id
      AND business_id=p_business_id AND owner_id=p_owner_id;
    IF NOT FOUND OR pay.status IS DISTINCT FROM 'pending' OR pay.plan_id IS DISTINCT FROM 'monthly'
       OR pay.amount_paise IS DISTINCT FROM 100 OR pay.currency IS DISTINCT FROM 'INR'
       OR pay.gateway_expires_at IS NULL OR pay.gateway_expires_at<=clock_timestamp()
       OR EXISTS (SELECT FROM public.payments WHERE business_id=p_business_id AND status='pending'
          AND cashfree_order_id IS DISTINCT FROM claim.order_id) THEN
      RETURN jsonb_build_object('state','used');
    END IF;
    RETURN jsonb_build_object('state','pending','amount_paise',100,'expires_at',pay.gateway_expires_at,
      'plan_id','monthly','currency','INR');
  END IF;
  IF campaign.starts_at>clock_timestamp() THEN RETURN jsonb_build_object('state','unavailable'); END IF;
  IF campaign.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('state','expired'); END IF;
  IF EXISTS (SELECT FROM public.payments WHERE business_id=p_business_id AND status='pending') THEN
    RETURN jsonb_build_object('state','conflict');
  END IF;
  RETURN jsonb_build_object('state','eligible','amount_paise',100,'expires_at',campaign.expires_at,
    'plan_id','monthly','currency','INR');
END; $$;

CREATE OR REPLACE FUNCTION public.reserve_cashfree_launch_coupon_order(
  p_code_hash text,p_business_id uuid,p_owner_id uuid,p_expected_paid_until timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  campaign public.cashfree_launch_campaigns%ROWTYPE;
  claim public.cashfree_launch_claims%ROWTYPE;
  biz public.businesses%ROWTYPE;
  pay public.payments%ROWTYPE;
  reservation jsonb;
BEGIN
  -- Same lock order as the pilot: coupon/campaign, then business, then payment.
  SELECT * INTO campaign FROM public.cashfree_launch_campaigns WHERE code_hash=p_code_hash FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','unavailable'); END IF;
  SELECT * INTO claim FROM public.cashfree_launch_claims
    WHERE code_hash=p_code_hash AND (owner_id=p_owner_id OR business_id=p_business_id) LIMIT 1;
  IF FOUND AND (claim.owner_id IS DISTINCT FROM p_owner_id OR claim.business_id IS DISTINCT FROM p_business_id) THEN
    RETURN jsonb_build_object('state','used');
  END IF;
  SELECT * INTO biz FROM public.businesses WHERE id=p_business_id AND owner_id=p_owner_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','unavailable'); END IF;
  IF biz.paid_until>clock_timestamp() AND biz.subscription_plan IS DISTINCT FROM 'monthly' THEN
    RETURN jsonb_build_object('state','active_plan');
  END IF;
  IF biz.paid_until IS DISTINCT FROM p_expected_paid_until THEN RETURN jsonb_build_object('state','stale'); END IF;
  SELECT * INTO pay FROM public.payments WHERE business_id=p_business_id AND status='pending' FOR UPDATE;
  IF claim.order_id IS NOT NULL THEN
    IF NOT FOUND OR pay.cashfree_order_id IS DISTINCT FROM claim.order_id
       OR pay.owner_id IS DISTINCT FROM p_owner_id OR pay.plan_id IS DISTINCT FROM 'monthly'
       OR pay.amount_paise IS DISTINCT FROM 100 OR pay.currency IS DISTINCT FROM 'INR'
       OR pay.gateway_expires_at IS NULL OR pay.gateway_expires_at<=clock_timestamp() THEN
      RETURN jsonb_build_object('state','used');
    END IF;
  ELSE
    IF FOUND THEN RETURN jsonb_build_object('state','conflict'); END IF;
    IF campaign.starts_at>clock_timestamp() THEN RETURN jsonb_build_object('state','unavailable'); END IF;
    IF campaign.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('state','expired'); END IF;
  END IF;
  reservation := public.reserve_cashfree_order(p_business_id,p_owner_id,'monthly',100,'INR',p_expected_paid_until);
  IF reservation->>'state' IS DISTINCT FROM 'pending' THEN RETURN reservation; END IF;
  IF reservation->>'order_id' IS NULL THEN RAISE EXCEPTION 'Launch reservation invariant failed'; END IF;
  IF claim.order_id IS NOT NULL THEN
    IF reservation->>'order_id' IS DISTINCT FROM claim.order_id OR
       (reservation->>'fresh')::boolean IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Launch reservation invariant failed';
    END IF;
  ELSE
    IF (reservation->>'fresh')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'Launch reservation invariant failed'; END IF;
    INSERT INTO public.cashfree_launch_claims(code_hash,owner_id,business_id,order_id)
      VALUES (p_code_hash,p_owner_id,p_business_id,reservation->>'order_id');
  END IF;
  RETURN reservation || jsonb_build_object('amount_paise',100);
END; $$;

REVOKE ALL ON FUNCTION public.quote_cashfree_launch_coupon(text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.reserve_cashfree_launch_coupon_order(text,uuid,uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.quote_cashfree_launch_coupon(text,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_cashfree_launch_coupon_order(text,uuid,uuid,timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
