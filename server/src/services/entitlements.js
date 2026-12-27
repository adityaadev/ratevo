import { BILLING_CONFIG } from '../config/billing.js'
import { checkoutEnabled } from '../config/cashfree.js'
import { verifiedScope } from './cashfreeReconciliation.js'

export const DAY_MS = 24 * 60 * 60 * 1000
export const TRIAL_MS = BILLING_CONFIG.freeTrialDays * DAY_MS
export const PUBLIC_SESSION_DRAIN_MS = 30 * 60 * 1000
export const ENTITLEMENT_COLUMNS = 'trial_ends_at,paid_until,subscription_status,subscription_plan,trial_used'
export function timestamp(value) {
  if (value == null || value === '') return null
  const t = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(t) ? t : null
}
export function trialDeadline(start) {
  const t = timestamp(start)
  if (t == null) throw Object.assign(new Error('Trial timing requires support'), {status:409})
  return new Date(t + TRIAL_MS).toISOString()
}

// Existing stored dates are authoritative; never extend a trial for page visits.
// Active/grace paid records include legitimate manual admin activations.
export function evaluateEntitlement(row, now = Date.now(), {strictPaid=false}={}) {
  const trial = timestamp(row.trial_ends_at), paid = timestamp(row.paid_until)
  const raw = row.subscription_status
  let kind = 'unknown', status = 'unknown', expiry = null, eligible = false
  if (paid != null && (raw === 'active' || raw === 'grace')) {
    kind = 'paid'
    if (now < paid) { status = 'active'; expiry = paid; eligible = true }
    else if (!strictPaid && now < paid + BILLING_CONFIG.gracePeriodDays * DAY_MS) {
      status = 'grace'; expiry = paid + BILLING_CONFIG.gracePeriodDays * DAY_MS; eligible = true
    } else { status = 'expired'; expiry = paid }
  } else if (paid == null && trial != null && ['trial','grace','expired'].includes(raw)) {
    // The legacy cron could mark expired trials 'grace'. Trial has NO grace.
    kind = 'trial'; expiry = trial
    eligible = now < trial; status = eligible ? 'trial' : 'expired'
  } else if (paid != null && raw === 'expired' && now >= paid) {
    kind = 'paid'; status = 'expired'; expiry = paid
  }
  const remaining = expiry != null ? Math.max(0, expiry - now) : null
  return {kind,status,eligible,expiry:expiry==null?null:new Date(expiry).toISOString(),
    remainingMs:remaining,daysLeft:remaining==null?0:Math.ceil(remaining/DAY_MS),
    inGrace:status==='grace',serverTime:new Date(now).toISOString()}
}

// Share the same fail-closed merchant/DB authorization as checkout, but never
// perform a gateway call as part of an entitlement read.
export async function checkoutAvailable(db, orderId) {
  if (!checkoutEnabled()) return false
  try {
    const scope = await verifiedScope(db, orderId)
    if (!scope) return false
    if (process.env.CASHFREE_ENV === 'sandbox') return true
    const request = db.rpc('cf_production_checkout_ok',scope)
    const {data,error} = await (typeof request.abortSignal==='function'
      ? request.abortSignal(AbortSignal.timeout(8000)) : request)
    return !error && data===true
  } catch { return false }
}

// Explicitly stage lock rollout. Existing ENFORCE_TRIAL_LOCK alone is NOT enough.
// Public review gating needs a separate opt-in. Recovery/upgrade stay accessible.
export function enforcementRequested(publicReview=false,env=process.env) {
  return env.NODE_ENV==='production' && env.CASHFREE_ENV==='production' &&
    env.PAYMENTS_PROVIDER==='cashfree' && env.BILLING_UI_ENABLED!=='false' &&
    env.ENFORCE_TRIAL_LOCK==='true' && env.TRIAL_LOCK_ROLLOUT_APPROVED==='true' &&
    (!publicReview || env.ENFORCE_PUBLIC_REVIEW_TRIAL_LOCK==='true')
}
export async function enforcementActive(db,publicReview=false) {
  return enforcementRequested(publicReview) && await checkoutAvailable(db)
}
export async function accessDecision(db,row,{publicReview=false,sessionCreatedAt=null,now=Date.now()}={}) {
  const legacyStatus=evaluateEntitlement(row,now)
  const strictPaid=process.env.ENFORCE_PAID_EXPIRY_STRICT==='true'
  if(legacyStatus.eligible && !(strictPaid && legacyStatus.status==='grace')) return {allowed:true,status:legacyStatus}
  const enforced=await enforcementActive(db,publicReview)
  const status=enforced&&strictPaid?evaluateEntitlement(row,now,{strictPaid:true}):legacyStatus
  if(status.eligible || !enforced) return {allowed:true,status}
  // Only an already-created public session may finish its bounded in-progress
  // work. Existing generated reviews remain retrievable independently.
  const created=timestamp(sessionCreatedAt)
  if(publicReview && created!=null && created<=now && now-created<PUBLIC_SESSION_DRAIN_MS) return {allowed:true,status}
  return {allowed:false,status}
}
export function ownerAccessDenied(res) {
  return res.status(402).json({code:'PLAN_ACCESS_REQUIRED',
    message:'Your trial or subscription has ended. Upgrade or contact support in Billing to restore access.'})
}
export function publicAccessDenied(res) {
  return res.status(402).json({code:'REVIEW_ASSISTANCE_UNAVAILABLE',
    message:'Review assistance is unavailable right now. You can still leave a review on Google.'})
}
