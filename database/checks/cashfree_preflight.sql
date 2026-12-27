-- Read-only diagnostic for an ISOLATED copy after 003 and 004, before 005.
-- Run separately from migrations. No DDL, credentials, payer details or webhook bodies.
BEGIN TRANSACTION READ ONLY;
SELECT 'multiple_pending' AS problem,business_id,count(*) AS row_count
FROM public.payments WHERE status='pending' GROUP BY business_id HAVING count(*)>1;

SELECT 'reused_payment_id' AS problem,cashfree_payment_id,count(*) AS row_count
FROM public.payments WHERE cashfree_payment_id IS NOT NULL
GROUP BY cashfree_payment_id HAVING count(*)>1;

SELECT p.business_id,p.cashfree_order_id,p.status,p.plan_id,
       CASE
         WHEN b.owner_id IS DISTINCT FROM p.owner_id THEN 'owner_mismatch'
         WHEN p.currency IS DISTINCT FROM 'INR' OR p.amount_paise<=0 THEN 'invalid_money'
         WHEN p.status='paid' AND nullif(btrim(p.cashfree_payment_id),'') IS NULL THEN 'missing_payment_id'
         WHEN p.status='pending' AND (p.paid_at IS NOT NULL OR p.cashfree_payment_id IS NOT NULL) THEN 'pending_with_payment_evidence'
         WHEN s.id IS NULL THEN 'missing_subscription'
         WHEN (s.business_id,s.plan_id,s.amount_paise,s.currency,s.cashfree_payment_id)
           IS DISTINCT FROM (p.business_id,p.plan_id,p.amount_paise,p.currency,p.cashfree_payment_id) THEN 'subscription_mismatch'
         WHEN p.status='pending' AND (s.status<>'pending' OR s.paid_until IS NOT NULL) THEN 'pending_state_mismatch'
         WHEN p.status='paid' AND (s.status NOT IN ('active','grace','expired') OR s.paid_until IS NULL) THEN 'paid_state_mismatch'
         WHEN p.status IN ('failed','refunded') THEN 'check_final_gateway_outcome'
         ELSE 'compare_to_gateway'
       END AS action
FROM public.payments p LEFT JOIN public.businesses b ON b.id=p.business_id
LEFT JOIN public.billing_subscriptions s USING(cashfree_order_id)
ORDER BY p.business_id,p.created_at,p.id;

SELECT s.business_id,s.cashfree_order_id,s.status AS orphan_subscription
FROM public.billing_subscriptions s LEFT JOIN public.payments p USING(cashfree_order_id)
WHERE s.cashfree_order_id IS NOT NULL AND p.id IS NULL;

SELECT event_type,cashfree_order_id,cashfree_payment_id,created_at
FROM public.webhook_events WHERE processed IS NOT TRUE ORDER BY created_at;
ROLLBACK;
