-- Read-only metadata; never reads business/customer rows. Verify before and after.
BEGIN TRANSACTION READ ONLY;
SELECT r.role_name,c.column_name,
  has_column_privilege(r.role_name,'public.businesses',c.column_name,'INSERT') AS can_insert,
  has_column_privilege(r.role_name,'public.businesses',c.column_name,'UPDATE') AS can_update
FROM (VALUES ('anon'),('authenticated'),('service_role')) r(role_name)
CROSS JOIN information_schema.columns c
WHERE c.table_schema='public' AND c.table_name='businesses'
ORDER BY r.role_name,c.column_name;
SELECT policyname,cmd,roles,qual,with_check FROM pg_policies
WHERE schemaname='public' AND tablename='businesses';
ROLLBACK;
