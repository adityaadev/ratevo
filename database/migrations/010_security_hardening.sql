-- Ratevo business write permissions: API only. No customer data, payment,
-- subscription or review rows are updated or deleted by this migration.
-- Apply only to independently verified Ratevo project, after metadata preflight.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $$
DECLARE
  c text;
  r text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public' AND t.relname = 'businesses' AND t.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'Businesses RLS must already be enabled';
  END IF;

  -- Both table grants and prior column-level grants must be revoked.
  REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
    ON TABLE public.businesses FROM PUBLIC, anon, authenticated;
  FOR c IN SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'businesses'
  LOOP
    EXECUTE format('REVOKE INSERT (%1$I), UPDATE (%1$I), REFERENCES (%1$I) ON TABLE public.businesses FROM PUBLIC, anon, authenticated', c);
  END LOOP;

  -- Direct browser writes are unsupported by the production frontend.
  DROP POLICY IF EXISTS "Owners can insert own businesses" ON public.businesses;
  DROP POLICY IF EXISTS "Owners can update own businesses" ON public.businesses;
  DROP POLICY IF EXISTS "Owners can delete own businesses" ON public.businesses;

  -- Preserve authenticated RLS-filtered reads and service-role writes.
  IF NOT has_table_privilege('authenticated','public.businesses','SELECT')
    OR NOT has_table_privilege('service_role','public.businesses','SELECT')
    OR NOT has_table_privilege('service_role','public.businesses','INSERT')
    OR NOT has_table_privilege('service_role','public.businesses','UPDATE')
    OR NOT has_table_privilege('service_role','public.businesses','DELETE')
  THEN
    RAISE EXCEPTION 'Expected existing read/write privileges missing';
  END IF;

  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF has_table_privilege(r,'public.businesses','INSERT')
       OR has_any_column_privilege(r,'public.businesses','INSERT')
       OR has_table_privilege(r,'public.businesses','UPDATE')
       OR has_any_column_privilege(r,'public.businesses','UPDATE')
       OR has_table_privilege(r,'public.businesses','DELETE')
       OR has_table_privilege(r,'public.businesses','TRUNCATE')
       OR has_table_privilege(r,'public.businesses','TRIGGER')
       OR has_table_privilege(r,'public.businesses','REFERENCES')
       OR has_any_column_privilege(r,'public.businesses','REFERENCES')
    THEN
      RAISE EXCEPTION 'Unexpected remaining business write privileges for %', r;
    END IF;
  END LOOP;
END;
$$;
NOTIFY pgrst, 'reload schema';
COMMIT;
