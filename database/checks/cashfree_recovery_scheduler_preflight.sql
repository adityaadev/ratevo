-- Read-only metadata; no secrets, queued request headers, customer rows or cron commands.
SELECT e.extname,n.nspname AS schema_name,e.extversion
FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
WHERE e.extname IN ('pg_cron','pg_net','pgcrypto','supabase_vault');

-- If any target is missing, verify extension availability separately; do not create here.
WITH target AS (
 SELECT to_regclass(name) AS oid,name FROM unnest(ARRAY[
  'vault.decrypted_secrets','net.http_request_queue','net._http_response','cron.job','cron.job_run_details'
 ]) name
), roles AS (
 SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')
)
SELECT t.name,r.rolname,
 CASE WHEN t.oid IS NOT NULL THEN has_table_privilege(r.rolname,t.oid,'SELECT') END table_select,
 CASE WHEN t.oid IS NOT NULL THEN has_any_column_privilege(r.rolname,t.oid,'SELECT') END column_select,
 CASE WHEN t.oid IS NOT NULL THEN has_table_privilege(r.rolname,t.oid,'INSERT,UPDATE,DELETE') END can_write
FROM target t CROSS JOIN roles r ORDER BY t.name,r.rolname;

-- Observe role names/flags, not passwords or data. Operator must review direct DB login roles
-- and role inheritance; service_role is privileged and must never be exposed to clients.
SELECT rolname,rolcanlogin,rolsuper,rolbypassrls FROM pg_roles
WHERE rolname IN ('anon','authenticated','service_role') OR rolcanlogin
ORDER BY rolname;
