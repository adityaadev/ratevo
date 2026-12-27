-- Ratevo: review session/event least-privilege grants.
-- Based on exact production frontend ac0c551 (all review table access via backend API).
-- No row data is queried or modified. Existing owner SELECT RLS policies remain intact.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $$
DECLARE
  t text;
  c text;
BEGIN
  FOREACH t IN ARRAY ARRAY['review_sessions', 'review_events'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_class r JOIN pg_namespace n ON n.oid = r.relnamespace
      WHERE n.nspname = 'public' AND r.relname = t AND r.relrowsecurity
    ) THEN
      RAISE EXCEPTION 'RLS must be enabled before hardening %', t;
    END IF;

    -- Revoke broad table grants and separately revoke pre-existing column grants.
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    FOR c IN SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = t
    LOOP
      EXECUTE format('REVOKE SELECT (%1$I), INSERT (%1$I), UPDATE (%1$I), REFERENCES (%1$I) ON TABLE public.%2$I FROM PUBLIC, anon, authenticated', c, t);
    END LOOP;
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', t);
    -- Backend RLS-bypassing service role is the only intended writer.
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role', t);

    IF has_table_privilege('anon', 'public.' || t, 'SELECT')
       OR has_any_column_privilege('anon', 'public.' || t, 'SELECT')
       OR has_table_privilege('anon', 'public.' || t, 'INSERT')
       OR has_any_column_privilege('anon', 'public.' || t, 'INSERT')
       OR has_table_privilege('anon', 'public.' || t, 'UPDATE')
       OR has_any_column_privilege('anon', 'public.' || t, 'UPDATE')
       OR has_table_privilege('anon', 'public.' || t, 'DELETE')
       OR has_table_privilege('anon', 'public.' || t, 'TRUNCATE')
       OR has_table_privilege('authenticated', 'public.' || t, 'INSERT')
       OR has_any_column_privilege('authenticated', 'public.' || t, 'INSERT')
       OR has_table_privilege('authenticated', 'public.' || t, 'UPDATE')
       OR has_any_column_privilege('authenticated', 'public.' || t, 'UPDATE')
       OR has_table_privilege('authenticated', 'public.' || t, 'DELETE')
       OR has_table_privilege('authenticated', 'public.' || t, 'TRUNCATE')
       OR NOT has_table_privilege('authenticated', 'public.' || t, 'SELECT')
       OR NOT has_table_privilege('service_role', 'public.' || t, 'SELECT')
       OR NOT has_table_privilege('service_role', 'public.' || t, 'INSERT')
       OR NOT has_table_privilege('service_role', 'public.' || t, 'UPDATE')
       OR NOT has_table_privilege('service_role', 'public.' || t, 'DELETE')
    THEN
      RAISE EXCEPTION 'Unexpected effective privileges for %; transaction aborted', t;
    END IF;
  END LOOP;
END;
$$;

NOTIFY pgrst,'reload schema';
COMMIT;
