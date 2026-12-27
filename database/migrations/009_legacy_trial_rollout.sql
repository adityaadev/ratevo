-- 009: one-time legacy free-trial rollout and private owner acknowledgement.
-- Applying this migration creates infrastructure only; NO business or payment
-- records are written. Admin must preview and explicitly invoke rollout in a
-- separate transaction using reviewed fixed UTC cutoff/start timestamps.
BEGIN;

CREATE TABLE IF NOT EXISTS public.legacy_trial_rollout (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  cutoff_at timestamptz NOT NULL,
  started_at timestamptz NOT NULL,
  trial_ends_at timestamptz NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (isfinite(cutoff_at) AND isfinite(started_at) AND cutoff_at<=started_at),
  CHECK (trial_ends_at=started_at+interval '168 hours')
);
CREATE TABLE IF NOT EXISTS public.legacy_trial_notices (
  business_id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  trial_ends_at timestamptz NOT NULL,
  acknowledged_at timestamptz,
  CHECK (trial_ends_at=started_at+interval '168 hours'),
  CHECK (acknowledged_at IS NULL OR acknowledged_at>=started_at)
);
-- Notice records intentionally do not restrict deletion of an unpaid business.
-- The immutable original business UUID remains in the one-time rollout audit.
ALTER TABLE public.legacy_trial_rollout ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legacy_trial_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.legacy_trial_rollout, public.legacy_trial_notices FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.legacy_trial_assert_dates(p_cutoff timestamptz,p_started_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF p_cutoff IS NULL OR p_started_at IS NULL OR NOT isfinite(p_cutoff) OR NOT isfinite(p_started_at)
    OR p_cutoff>p_started_at OR p_started_at>clock_timestamp() THEN
   RAISE EXCEPTION 'Invalid fixed legacy trial rollout dates';
 END IF;
END; $$;

-- A plan marker, payment identity, or evidence of historical paid access is
-- sufficient to exclude a business conservatively. Pending/failed unpaid
-- checkouts alone are not paid access and do not block the one-time gift.
CREATE OR REPLACE FUNCTION public.legacy_trial_candidates(p_cutoff timestamptz)
RETURNS TABLE (business_id uuid,owner_id uuid,created_at timestamptz,prior_trial_ends_at timestamptz,prior_status text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT b.id,b.owner_id,b.created_at,b.trial_ends_at,b.subscription_status
 FROM public.businesses b
 WHERE b.created_at<=p_cutoff
  AND b.paid_until IS NULL AND b.subscription_plan IS NULL
  AND b.subscription_status IN ('trial','expired','grace')
  AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.business_id=b.id
        AND (p.status IN ('paid','refunded') OR p.paid_at IS NOT NULL OR p.cashfree_payment_id IS NOT NULL))
  AND NOT EXISTS (SELECT 1 FROM public.cashfree_settlements s WHERE s.business_id=b.id)
  AND NOT EXISTS (SELECT 1 FROM public.billing_subscriptions s WHERE s.business_id=b.id
        AND (s.paid_until IS NOT NULL OR s.cashfree_payment_id IS NOT NULL OR s.status IN ('active','grace','expired')))
  AND NOT EXISTS (SELECT 1 FROM public.legacy_trial_notices n WHERE n.business_id=b.id)
$$;

-- Admin-only preview. A previously applied rollout has no new eligible targets,
-- even when another previously excluded business later becomes unpaid.
CREATE OR REPLACE FUNCTION public.preview_legacy_trial_rollout(p_cutoff timestamptz,p_started_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE policy public.legacy_trial_rollout%ROWTYPE; targets jsonb;
BEGIN
 PERFORM public.legacy_trial_assert_dates(p_cutoff,p_started_at);
 SELECT * INTO policy FROM public.legacy_trial_rollout WHERE singleton;
 IF FOUND THEN
   IF (policy.cutoff_at,policy.started_at) IS DISTINCT FROM (p_cutoff,p_started_at) THEN
     RAISE EXCEPTION 'Legacy trial rollout already fixed; dates cannot change';
   END IF;
   RETURN jsonb_build_object('state','already_applied','count',0,'targets','[]'::jsonb,
      'cutoff_at',policy.cutoff_at,'started_at',policy.started_at,'trial_ends_at',policy.trial_ends_at);
 END IF;
 SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.business_id),'[]'::jsonb)
   INTO targets FROM public.legacy_trial_candidates(p_cutoff) c;
 RETURN jsonb_build_object('state','preview','count',jsonb_array_length(targets),'targets',targets,
    'cutoff_at',p_cutoff,'started_at',p_started_at,'trial_ends_at',p_started_at+interval '168 hours');
END; $$;

-- Admin-only atomic rollout. The global policy row is inserted exactly once.
-- Acquire candidate business rows in a deterministic order, like settlement,
-- and re-evaluate every historical-paid predicate after those locks are held.
-- No effect on normal paid or new-business trial initiation procedures.
CREATE OR REPLACE FUNCTION public.apply_legacy_trial_rollout(p_cutoff timestamptz,p_started_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET lock_timeout='10s' AS $$
DECLARE policy public.legacy_trial_rollout%ROWTYPE; inserted boolean; targets jsonb; locked_ids uuid[];
BEGIN
 PERFORM public.legacy_trial_assert_dates(p_cutoff,p_started_at);
 INSERT INTO public.legacy_trial_rollout(singleton,cutoff_at,started_at,trial_ends_at)
 VALUES (true,p_cutoff,p_started_at,p_started_at+interval '168 hours')
 ON CONFLICT(singleton) DO NOTHING;
 inserted:=FOUND;
 SELECT * INTO STRICT policy FROM public.legacy_trial_rollout WHERE singleton FOR UPDATE;
 IF (policy.cutoff_at,policy.started_at) IS DISTINCT FROM (p_cutoff,p_started_at) THEN
   RAISE EXCEPTION 'Legacy trial rollout already fixed; dates cannot change';
 END IF;
 IF NOT inserted THEN
   RETURN jsonb_build_object('state','already_applied','count',0,'targets','[]'::jsonb,
     'cutoff_at',policy.cutoff_at,'started_at',policy.started_at,'trial_ends_at',policy.trial_ends_at);
 END IF;

 -- Lock every pre-cutoff candidate on the business row before checking paid
 -- history; normal reserve/finalize/close settlement lock the same row.
 SELECT COALESCE(array_agg(id),ARRAY[]::uuid[]) INTO locked_ids FROM (
   SELECT b.id FROM public.businesses b
   WHERE b.created_at<=p_cutoff AND b.paid_until IS NULL AND b.subscription_plan IS NULL
     AND b.subscription_status IN ('trial','expired','grace')
   ORDER BY b.id FOR UPDATE
 ) locked;

 WITH changed AS (
   UPDATE public.businesses b SET trial_ends_at=policy.trial_ends_at,
     trial_used=true,subscription_status='trial'
   FROM public.legacy_trial_candidates(p_cutoff) c
   WHERE b.id=c.business_id AND b.owner_id=c.owner_id AND b.id=ANY(locked_ids)
   RETURNING b.id,b.owner_id
 ), logged AS (
   INSERT INTO public.legacy_trial_notices(business_id,owner_id,started_at,trial_ends_at)
   SELECT c.id,c.owner_id,policy.started_at,policy.trial_ends_at FROM changed c
   RETURNING business_id
 )
 SELECT COALESCE(jsonb_agg(business_id ORDER BY business_id),'[]'::jsonb) INTO targets FROM logged;
 RETURN jsonb_build_object('state','applied','count',jsonb_array_length(targets),'targets',targets,
    'cutoff_at',policy.cutoff_at,'started_at',policy.started_at,'trial_ends_at',policy.trial_ends_at);
END; $$;

-- Only the server can call these functions (and must bind owner to the
-- authenticated session). No raw notice-table access granted to service_role.
-- Hide a notice if owner or dates changed, paid entitlement now exists, or trial
-- expired. Acknowledge does not initiate, extend, refresh or mutate a trial.
CREATE OR REPLACE FUNCTION public.get_legacy_trial_notice(p_business_id uuid,p_owner_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT COALESCE((
   SELECT jsonb_build_object('state',CASE WHEN n.acknowledged_at IS NULL THEN 'pending' ELSE 'acknowledged' END,
      'started_at',n.started_at,'trial_ends_at',n.trial_ends_at,'acknowledged_at',n.acknowledged_at)
   FROM public.legacy_trial_notices n JOIN public.businesses b ON b.id=n.business_id AND b.owner_id=n.owner_id
   WHERE n.business_id=p_business_id AND n.owner_id=p_owner_id
     AND b.paid_until IS NULL AND b.subscription_plan IS NULL AND b.subscription_status='trial'
     AND b.trial_ends_at=n.trial_ends_at AND n.trial_ends_at>clock_timestamp()
 ),jsonb_build_object('state','unavailable'))
$$;
CREATE OR REPLACE FUNCTION public.ack_legacy_trial_notice(p_business_id uuid,p_owner_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM public.businesses b WHERE b.id=p_business_id AND b.owner_id=p_owner_id FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('state','unavailable'); END IF;
 IF public.get_legacy_trial_notice(p_business_id,p_owner_id)->>'state'='pending' THEN
   UPDATE public.legacy_trial_notices SET acknowledged_at=clock_timestamp()
   WHERE business_id=p_business_id AND owner_id=p_owner_id AND acknowledged_at IS NULL;
 END IF;
 RETURN public.get_legacy_trial_notice(p_business_id,p_owner_id);
END; $$;

REVOKE ALL ON FUNCTION
 public.legacy_trial_assert_dates(timestamptz,timestamptz),public.legacy_trial_candidates(timestamptz),
 public.preview_legacy_trial_rollout(timestamptz,timestamptz),public.apply_legacy_trial_rollout(timestamptz,timestamptz),
 public.get_legacy_trial_notice(uuid,uuid),public.ack_legacy_trial_notice(uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_legacy_trial_notice(uuid,uuid),public.ack_legacy_trial_notice(uuid,uuid) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
