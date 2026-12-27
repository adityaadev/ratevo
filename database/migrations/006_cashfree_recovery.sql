-- After 005. No bootstrap of merchant identities or attestation of historical orders.
BEGIN;
-- Replace cascading parent FKs, don't rely on application existence checks.
-- Reject unexpected FK layouts rather than leaving a second CASCADE path.
DO $$
DECLARE fk record;
BEGIN
  FOR fk IN SELECT conname,conrelid::regclass AS rel FROM pg_constraint
    WHERE contype='f' AND conrelid IN ('public.payments'::regclass,'public.billing_subscriptions'::regclass)
      AND confrelid IN ('public.businesses'::regclass,'auth.users'::regclass) AND confdeltype='c'
  LOOP
    IF fk.conname NOT IN ('payments_owner_id_fkey','payments_business_id_fkey','billing_subscriptions_business_id_fkey')
      THEN RAISE EXCEPTION 'Review unexpected financial cascade %',fk.conname; END IF;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.rel, fk.conname);
  END LOOP;
END; $$;
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS cf_payment_business,
  DROP CONSTRAINT IF EXISTS cf_payment_owner;
ALTER TABLE public.payments ADD CONSTRAINT cf_payment_business FOREIGN KEY (business_id)
  REFERENCES public.businesses(id) ON DELETE RESTRICT,
  ADD CONSTRAINT cf_payment_owner FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE RESTRICT;
ALTER TABLE public.billing_subscriptions DROP CONSTRAINT IF EXISTS cf_subscription_business;
ALTER TABLE public.billing_subscriptions ADD CONSTRAINT cf_subscription_business FOREIGN KEY (business_id)
  REFERENCES public.businesses(id) ON DELETE RESTRICT;
-- Even a historical settlement without a matching payment blocks removal
-- of its business. Preserve the original owner on all new mappings.
ALTER TABLE public.cashfree_settlements DROP CONSTRAINT IF EXISTS cf_ledger_business;
ALTER TABLE public.cashfree_settlements ADD CONSTRAINT cf_ledger_business
  FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT NOT VALID;
CREATE UNIQUE INDEX IF NOT EXISTS cf_business_owner ON public.businesses(id,owner_id);
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS cf_original_owner;
ALTER TABLE public.payments ADD CONSTRAINT cf_original_owner FOREIGN KEY (business_id,owner_id)
  REFERENCES public.businesses(id,owner_id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
-- Keep existing unmapped historical ledger entries for review. New rows must
-- refer to the same order AND business. The previous FKs protect their owners.
CREATE UNIQUE INDEX IF NOT EXISTS cf_payment_mapping ON public.payments(cashfree_order_id,business_id);
ALTER TABLE public.cashfree_settlements DROP CONSTRAINT IF EXISTS cf_settlement_mapping;
ALTER TABLE public.cashfree_settlements ADD CONSTRAINT cf_settlement_mapping
  FOREIGN KEY (order_id,business_id) REFERENCES public.payments(cashfree_order_id,business_id)
  ON DELETE RESTRICT NOT VALID;
REVOKE DELETE,TRUNCATE ON public.payments, public.billing_subscriptions, public.cashfree_settlements,
  public.webhook_events FROM PUBLIC,anon,authenticated,service_role;

-- A service receipt update can change delivery fields only.
REVOKE UPDATE ON public.cashfree_settlements FROM service_role;
GRANT UPDATE(receipt_state,receipt_attempt_at) ON public.cashfree_settlements TO service_role;

CREATE OR REPLACE FUNCTION public.guard_cashfree_mapping() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF (NEW.id,NEW.business_id,NEW.owner_id,NEW.cashfree_order_id,NEW.plan_id,NEW.amount_paise,NEW.currency,NEW.created_at)
     IS DISTINCT FROM
     (OLD.id,OLD.business_id,OLD.owner_id,OLD.cashfree_order_id,OLD.plan_id,OLD.amount_paise,OLD.currency,OLD.created_at)
  THEN RAISE EXCEPTION 'Immutable Cashfree order mapping'; END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS guard_cashfree_mapping ON public.payments;
CREATE TRIGGER guard_cashfree_mapping BEFORE UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.guard_cashfree_mapping();

-- One isolated database per merchant and environment. The fingerprint is
-- SHA-256 of the exact application ID, never the signing secret. No seed data.
CREATE TABLE IF NOT EXISTS public.cashfree_target (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  scope text UNIQUE NOT NULL CHECK(scope ~ '^(sandbox|production):[0-9a-f]{64}$'),
  origin text NOT NULL CHECK(origin ~ '^https://[^/]+$')
);
CREATE TABLE IF NOT EXISTS public.cashfree_recovery (
  order_id text PRIMARY KEY REFERENCES public.payments(cashfree_order_id) ON DELETE RESTRICT,
  scope text REFERENCES public.cashfree_target(scope) ON DELETE RESTRICT,
  due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  generation bigint NOT NULL DEFAULT 0,
  lease_until timestamptz,
  last_probe timestamptz,
  failures int NOT NULL DEFAULT 0,
  reclaims bigint NOT NULL DEFAULT 0,
  outcome text NOT NULL DEFAULT 'new',
  escalation text
);
CREATE INDEX IF NOT EXISTS cf_due ON public.cashfree_recovery(scope,due_at,order_id);
ALTER TABLE public.cashfree_target ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cashfree_recovery ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cashfree_target,public.cashfree_recovery FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.cashfree_target,public.cashfree_recovery TO service_role;

-- Never guess the merchant of a pre-migration order from today's credentials.
INSERT INTO public.cashfree_recovery(order_id,escalation)
SELECT cashfree_order_id,'unbound_history' FROM public.payments ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION public.queue_cashfree_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO public.cashfree_recovery(order_id,scope)
    SELECT NEW.cashfree_order_id,scope FROM public.cashfree_target;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cashfree merchant binding missing'; END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.queue_cashfree_order() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS queue_cashfree_order ON public.payments;
CREATE TRIGGER queue_cashfree_order AFTER INSERT ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.queue_cashfree_order();

CREATE OR REPLACE FUNCTION public.cf_target_ok(p_scope text,p_origin text) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.cashfree_target t WHERE t.scope=p_scope AND t.origin=p_origin
   AND (p_scope LIKE 'production:%' OR EXISTS (
     SELECT FROM public.cashfree_sandbox_target s WHERE s.origin=t.origin)))
$$;

-- Each claim is one short transaction. The gateway call runs with no SQL locks.
-- Move even a crashed job to the back of its due cohort.
CREATE OR REPLACE FUNCTION public.claim_cashfree_probe(p_scope text,p_origin text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE j public.cashfree_recovery%ROWTYPE; p public.payments%ROWTYPE; at_time timestamptz:=clock_timestamp();
BEGIN
 IF NOT public.cf_target_ok(p_scope,p_origin) THEN RAISE EXCEPTION 'Cashfree scope mismatch'; END IF;
 SELECT * INTO j FROM public.cashfree_recovery
 WHERE scope=p_scope AND due_at<=at_time AND (lease_until IS NULL OR lease_until<=at_time)
 ORDER BY due_at,order_id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO STRICT p FROM public.payments WHERE cashfree_order_id=j.order_id;
 UPDATE public.cashfree_recovery SET generation=generation+1,
   reclaims=reclaims+CASE WHEN lease_until IS NULL THEN 0 ELSE 1 END,
   failures=failures+CASE WHEN lease_until IS NULL THEN 0 ELSE 1 END,
   escalation=CASE WHEN lease_until IS NOT NULL AND failures>=4 AND escalation IS NULL
     THEN 'repeated_crash' ELSE escalation END,
   lease_until=at_time+interval '60 seconds',
   due_at=at_time+make_interval(secs=>CASE WHEN lease_until IS NULL THEN 60
     ELSE least(21600,120*(1<<least(8,failures))) END)
 WHERE order_id=j.order_id RETURNING * INTO j;
 RETURN jsonb_build_object('order_id',j.order_id,'generation',j.generation::text,
    'amount_paise',p.amount_paise,'currency',p.currency,'created_at',p.created_at,
    'local_status',p.status,'payment_id',p.cashfree_payment_id);
END; $$;

-- Fenced completion: no ledger, entitlement, inbox or scheduling change escapes
-- if another worker reclaimed this generation or the lease expires mid-commit.
CREATE OR REPLACE FUNCTION public.finish_cashfree_probe(
 p_scope text,p_origin text,p_order text,p_generation bigint,p_outcome text,p_ids jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE
 j public.cashfree_recovery%ROWTYPE; p public.payments%ROWTYPE; tx text; r jsonb;
 n int; delay_seconds int; applied int:=0; held int:=0; has_error boolean;
BEGIN
 IF NOT public.cf_target_ok(p_scope,p_origin) THEN RAISE EXCEPTION 'Cashfree scope mismatch'; END IF;
 IF p_outcome IS NULL OR p_outcome NOT IN
    ('success','active','EXPIRED','TERMINATED','missing','ambiguous','mismatch','history','error')
    OR jsonb_typeof(p_ids) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Bad probe'; END IF;
 n:=jsonb_array_length(p_ids);
 IF (p_outcome='success')<>(n>0) OR n>128 THEN RAISE EXCEPTION 'Bad attempt list'; END IF;
 PERFORM 1 FROM public.businesses b JOIN public.payments pay ON b.id=pay.business_id
   WHERE pay.cashfree_order_id=p_order FOR UPDATE OF b;
 SELECT * INTO STRICT p FROM public.payments WHERE cashfree_order_id=p_order FOR UPDATE;
 SELECT * INTO STRICT j FROM public.cashfree_recovery WHERE order_id=p_order FOR UPDATE;
 IF j.scope IS DISTINCT FROM p_scope OR j.generation IS DISTINCT FROM p_generation
   OR j.lease_until IS NULL OR j.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'Stale probe'; END IF;
 FOR tx IN SELECT value FROM jsonb_array_elements_text(p_ids) ORDER BY value LOOP
    r:=public.record_cashfree_success(p_order,p.amount_paise,p.currency,tx,n>1);
    IF (r->>'reconciliation_required')::boolean THEN held:=held+1;
    ELSIF NOT (r->>'already_processed')::boolean THEN applied:=applied+1; END IF;
    UPDATE public.webhook_events SET processed=true
      WHERE cashfree_order_id=p_order AND cashfree_payment_id=tx
        AND event_type IN ('PAYMENT_SUCCESS_WEBHOOK','payment_success') AND processed IS NOT TRUE;
 END LOOP;
 IF p_outcome IN ('EXPIRED','TERMINATED') THEN
    -- Close only new checkout attempts. All such orders stay eligible for probes.
    PERFORM public.close_cashfree_order(p_order,p_outcome);
 END IF;
 has_error:=p_outcome IN ('missing','ambiguous','mismatch','history','error');
 delay_seconds:=CASE
    WHEN p_outcome='history' THEN 86400
    WHEN has_error THEN least(21600,60*(1<<least(9,j.failures)))
    WHEN p_outcome='active' THEN 120
    WHEN p_outcome='success' THEN 3600
    ELSE 900 END;
 UPDATE public.cashfree_recovery SET lease_until=NULL,last_probe=clock_timestamp(),
    due_at=clock_timestamp()+make_interval(secs=>delay_seconds),outcome=p_outcome,
    failures=CASE WHEN has_error THEN failures+1 ELSE 0 END,
    escalation=CASE WHEN held>0 THEN 'settlement_review'
      WHEN p_outcome IN ('history','mismatch') OR (has_error AND j.failures>=4) THEN p_outcome
      ELSE escalation END
 WHERE order_id=p_order AND generation=p_generation AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'Stale probe'; END IF;
 RETURN jsonb_build_object('applied',applied,'held',held,'outcome',p_outcome);
END; $$;
REVOKE ALL ON FUNCTION public.cf_target_ok(text,text),public.claim_cashfree_probe(text,text),
  public.finish_cashfree_probe(text,text,text,bigint,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cf_target_ok(text,text),public.claim_cashfree_probe(text,text),
  public.finish_cashfree_probe(text,text,text,bigint,text,jsonb) TO service_role;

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
  -- A 404 or local deadline is never a terminal gateway observation.
  IF p_reason='MISSING_AFTER_EXPIRY' THEN RETURN false; END IF;
  UPDATE public.payments SET status='failed',close_reason=p_reason,
    closed_paid_until=b.paid_until,closed_plan=b.subscription_plan WHERE id=p.id;
  RETURN true;
END; $$;
REVOKE ALL ON FUNCTION public.close_cashfree_order(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.close_cashfree_order(text,text) TO service_role;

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
  -- Only new purchase decisions are gated. Settlement never calls this RPC.
  IF biz.paid_until > clock_timestamp() AND biz.subscription_plan IS DISTINCT FROM p_plan_id THEN
    RETURN jsonb_build_object('state','active_plan');
  END IF;
  IF biz.paid_until IS DISTINCT FROM p_expected_paid_until THEN
    RETURN jsonb_build_object('state','stale');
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


NOTIFY pgrst, 'reload schema';
COMMIT;
