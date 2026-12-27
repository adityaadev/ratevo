-- Aggregate-only entitlement audit; no names, IDs, customers, or DML.
BEGIN TRANSACTION READ ONLY;
SELECT CASE
 WHEN paid_until IS NOT NULL AND subscription_status IN ('active','grace') AND paid_until>now() THEN 'paid_active'
 WHEN paid_until IS NOT NULL AND subscription_status IN ('active','grace') AND paid_until + interval '120 hours'>now() THEN 'paid_grace'
 WHEN paid_until IS NOT NULL AND (subscription_status IN ('active','grace') OR (subscription_status='expired' AND paid_until<=now())) THEN 'paid_expired'
 WHEN paid_until IS NULL AND trial_ends_at IS NOT NULL AND subscription_status IN ('trial','grace','expired') AND trial_ends_at>now() THEN 'trial_active'
 WHEN paid_until IS NULL AND trial_ends_at IS NOT NULL AND subscription_status IN ('trial','grace','expired') THEN 'trial_expired'
 ELSE 'needs_operator_review'
 END AS access_cohort, count(*) AS business_count
FROM public.businesses GROUP BY 1 ORDER BY 1;
SELECT count(*) FILTER (WHERE subscription_status IN ('active','grace') AND paid_until>now() AND subscription_plan IS NULL) AS paid_plan_name_missing,
 count(*) FILTER (WHERE trial_ends_at IS NULL AND paid_until IS NULL) AS no_deadline,
 count(*) FILTER (WHERE trial_ends_at>now() AND subscription_status='expired') AS stale_expired
FROM public.businesses;
ROLLBACK;
