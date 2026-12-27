-- Standalone least-privilege hotfix for business billing fields only.
-- Apply only after independently confirming target schema and approval.
-- Does not modify data, tables, RLS policies, payment rows, entitlements, or service_role grants.
BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '20s';
REVOKE INSERT, UPDATE ON public.businesses FROM PUBLIC, anon, authenticated;
REVOKE UPDATE (trial_ends_at, paid_until, subscription_status, subscription_plan, trial_used, owner_id),
       INSERT (trial_ends_at, paid_until, subscription_status, subscription_plan, trial_used)
  ON public.businesses FROM PUBLIC, anon, authenticated;
-- Match 005's intended allowlist, but handle older schemas where 004 did not add phone yet.
GRANT INSERT (owner_id,name,category,address,google_review_url,slug),
      UPDATE (name,category,address,google_review_url,slug)
  ON public.businesses TO authenticated;
DO $$ DECLARE role_name text; col text;
BEGIN
 IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='businesses' AND column_name='phone') THEN
   EXECUTE 'GRANT INSERT (phone), UPDATE (phone) ON public.businesses TO authenticated';
 END IF;
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
   FOREACH col IN ARRAY ARRAY['trial_ends_at','paid_until','subscription_status','subscription_plan','trial_used'] LOOP
     IF has_column_privilege(role_name,'public.businesses',col,'INSERT') OR has_column_privilege(role_name,'public.businesses',col,'UPDATE') THEN
       RAISE EXCEPTION 'Remaining browser privilege on protected billing column'; END IF;
   END LOOP;
   IF has_column_privilege(role_name,'public.businesses','owner_id','UPDATE') THEN
     RAISE EXCEPTION 'Remaining browser privilege to update business owner'; END IF;
 END LOOP;
END; $$;
NOTIFY pgrst,'reload schema';
COMMIT;
