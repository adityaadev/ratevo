-- Independently authorize production NEW CHECKOUT only; never seed or enable here.
-- Run after reviewed 006. Existing gateway reads and settlements remain available.
BEGIN;
ALTER TABLE public.cashfree_target
  ADD COLUMN IF NOT EXISTS production_checkout_authorized boolean NOT NULL DEFAULT false;
CREATE OR REPLACE FUNCTION public.cf_production_checkout_ok(p_scope text,p_origin text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT p_scope LIKE 'production:%' AND public.cf_target_ok(p_scope,p_origin)
   AND EXISTS (SELECT FROM public.cashfree_target t WHERE t.scope=p_scope AND t.origin=p_origin
     AND t.production_checkout_authorized IS TRUE)
$$;
REVOKE ALL ON FUNCTION public.cf_production_checkout_ok(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cf_production_checkout_ok(text,text) TO service_role;
-- A disabled target cannot reserve new production records even through the
-- old reserve RPC. Existing order verification/reconciliation never inserts a
-- new payment parent. No remote provider call occurs under this target lock.
CREATE OR REPLACE FUNCTION public.queue_cashfree_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE binding public.cashfree_target%ROWTYPE;
BEGIN
  SELECT * INTO binding FROM public.cashfree_target WHERE singleton FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cashfree merchant binding missing'; END IF;
  IF binding.scope LIKE 'production:%' AND NOT binding.production_checkout_authorized THEN
    RAISE EXCEPTION 'Production checkout not independently authorized';
  END IF;
  INSERT INTO public.cashfree_recovery(order_id,scope) VALUES (NEW.cashfree_order_id,binding.scope);
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.queue_cashfree_order() FROM PUBLIC,anon,authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
