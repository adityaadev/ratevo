-- Read-only schema metadata. Never selects business/payment/customer rows.
-- Run before/after 010_security_hardening.sql on independently verified Ratevo project.
SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relname IN ('businesses','payments','billing_subscriptions','review_sessions','review_events');
SELECT tablename,policyname,cmd,roles,qual,with_check
FROM pg_policies WHERE schemaname='public' AND tablename='businesses'
ORDER BY policyname;
SELECT r, has_table_privilege(r,'public.businesses','SELECT') AS table_select,
       has_any_column_privilege(r,'public.businesses','INSERT') AS effective_insert,
       has_any_column_privilege(r,'public.businesses','UPDATE') AS effective_update,
       has_table_privilege(r,'public.businesses','DELETE') AS table_delete,
       has_table_privilege(r,'public.businesses','TRUNCATE') AS table_truncate,
       has_any_column_privilege(r,'public.businesses','REFERENCES') AS effective_references
FROM unnest(ARRAY['anon','authenticated','service_role']) AS r;
SELECT c.conname, t.relname AS referencing_table, c.confdeltype
FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid
WHERE c.contype='f' AND c.confrelid='public.businesses'::regclass
ORDER BY referencing_table;
