-- MANUAL OPERATOR TEMPLATE. Not a migration. Run after 009 is applied.
-- 1) Select explicitly reviewed fixed UTC cutoff and rollout start (normally
--    same timestamp). Both must be <= current time, and cutoff <= start.
-- 2) Preview with those exact timestamps:
--    SELECT public.preview_legacy_trial_rollout('<cutoff UTC>','<start UTC>');
--    Review every returned business UUID, including current financial history.
-- 3) Fill the three variables below. Leave ROLLBACK for the first rehearsal.
-- 4) Only after reviewing the rehearsal, rerun EXACT same variables, changing
--    the final ROLLBACK to COMMIT. If preview/target count drifts, abort.
-- Unfilled variables intentionally abort before any mutation.
BEGIN;
DO $$
DECLARE
 cutoff_at timestamptz := NULL;
 started_at timestamptz := NULL;
 reviewed_ids uuid[] := NULL; -- e.g. ARRAY['reviewed-business-uuid']::uuid[]
 expected uuid[];
 actual uuid[];
 preview_result jsonb;
 applied_result jsonb;
BEGIN
 IF cutoff_at IS NULL OR started_at IS NULL OR reviewed_ids IS NULL THEN
   RAISE EXCEPTION 'Fill and review all legacy trial rollout parameters first';
 END IF;
 SELECT COALESCE(array_agg(id ORDER BY id),ARRAY[]::uuid[]) INTO expected
 FROM unnest(reviewed_ids) id;
 IF EXISTS (SELECT 1 FROM unnest(expected) id WHERE id IS NULL)
     OR (SELECT count(DISTINCT id) FROM unnest(expected) id)<>cardinality(expected) THEN
   RAISE EXCEPTION 'Expected target UUIDs must be non-null and unique';
 END IF;
 preview_result:=public.preview_legacy_trial_rollout(cutoff_at,started_at);
 IF preview_result->>'state'<>'preview' THEN
   RAISE EXCEPTION 'Legacy rollout already applied; refusing operator repeat';
 END IF;
 SELECT COALESCE(array_agg((item->>'business_id')::uuid ORDER BY (item->>'business_id')::uuid),ARRAY[]::uuid[])
 INTO actual FROM jsonb_array_elements(preview_result->'targets') item;
 IF actual IS DISTINCT FROM expected THEN
   RAISE EXCEPTION 'Legacy rollout preview differs from reviewed business UUIDs';
 END IF;
 applied_result:=public.apply_legacy_trial_rollout(cutoff_at,started_at);
 SELECT COALESCE(array_agg(item::uuid ORDER BY item::uuid),ARRAY[]::uuid[])
 INTO actual FROM jsonb_array_elements_text(applied_result->'targets') item;
 IF applied_result->>'state'<>'applied' OR actual IS DISTINCT FROM expected THEN
   RAISE EXCEPTION 'Legacy trial application target drift; entire transaction aborted';
 END IF;
 RAISE NOTICE 'Legacy trial reviewed target count: %, fixed start: %, exact expiry: %',
   cardinality(actual),started_at,started_at+interval '168 hours';
END; $$;
SELECT r.cutoff_at,r.started_at,r.trial_ends_at,count(n.business_id) AS applied_businesses
FROM public.legacy_trial_rollout r LEFT JOIN public.legacy_trial_notices n ON true
GROUP BY r.cutoff_at,r.started_at,r.trial_ends_at;
ROLLBACK; -- Replace with COMMIT only after reviewing the rollback rehearsal.
