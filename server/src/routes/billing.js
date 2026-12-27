import { verifiedScope, inspectOrder, terminal } from '../services/cashfreeReconciliation.js'
import express from 'express'
import rateLimit from 'express-rate-limit'
import { createHash } from 'node:crypto'
import { supabase } from '../config/supabase.js'
import { authMiddleware } from '../middleware/auth.js'
import { BILLING_CONFIG } from '../config/billing.js'
import { trialDeadline, evaluateEntitlement, checkoutAvailable, enforcementRequested } from '../services/entitlements.js'
import { createOrderSchema, couponQuoteSchema, cancelOrderSchema, legacyTrialAckSchema } from '../utils/validation.js'
import { checkoutEnabled, createCashfreeOrder, getCashfreeOrder, getCashfreePayments, terminateCashfreeOrder, verifyCashfreeWebhookSignature, buildWebhookIdempotencyKey, buildCustomerDetails, buildOrderMeta } from '../config/cashfree.js'
import { PAYMENTS_PROVIDER } from '../config/features.js'
import { sendPaymentReceiptEmail } from '../services/email.js'

const router = express.Router()

// Production reads reconcile previously issued orders under the independent
// merchant/database/order binding; never require the new-checkout marker.
const authorizeRecovery = orderId => async () => !!await verifiedScope(supabase(), orderId)
const readCashfreeOrder = orderId => getCashfreeOrder(orderId, authorizeRecovery(orderId))

export async function billingAvailable(orderId) {
  return checkoutAvailable(supabase(), orderId)
}

async function closePendingOrder(orderId, reason) {
  const { data, error } = await supabase().rpc('close_cashfree_order', {
    p_order_id: orderId, p_reason: reason,
  })
  if (error) throw error
  return data
}

// A crash before claiming leaves a pending receipt for replay. After claiming,
// an unknown delivery outcome needs provider reconciliation, never blind resend.
export async function deliverReceipt(db, send, id, orderId, payment, businessId) {
  const { data: claim, error } = await db.from('cashfree_settlements')
    .update({ receipt_state: 'sending', receipt_attempt_at: new Date().toISOString() })
    .eq('payment_id', id).eq('order_id', orderId).eq('business_id', businessId)
    .eq('disposition', 'applied').eq('receipt_state', 'pending').select('recorded_at').maybeSingle()
  if (error) throw error
  if (!claim) return
  let state = 'pending'
  try {
    const { data: biz } = await db.from('businesses').select('owner_id,name').eq('id', businessId).single()
    if (biz?.owner_id === payment.owner_id) {
      const { data: profile } = await db.from('profiles').select('email').eq('id', biz.owner_id).single()
      if (profile?.email) {
        state = 'uncertain'
        const result = await send({
          to: profile.email, businessName: biz.name, planId: payment.plan_id,
          amountPaise: payment.amount_paise, orderId, paidAt: claim.recorded_at,
        })
        if (result?.success && result.emailId) state = 'sent'
      }
    }
  } finally {
    const { error: updateError } = await db.from('cashfree_settlements').update({ receipt_state: state })
      .eq('payment_id', id).eq('receipt_state', 'sending')
    if (updateError) throw updateError
  }
}

async function reconcileOrder(orderId, payment, cfOrder, webhookPaymentId = null) {
  if (!await verifiedScope(supabase(), orderId)) throw new Error('Unbound payment')
  const { outcome, ids } = await inspectOrder(orderId, payment, cfOrder, authorizeRecovery(orderId))
  if (terminal(outcome) && webhookPaymentId == null) {
    await closePendingOrder(orderId, outcome)
    return null
  }
  const successes = new Set(ids)
  if (!successes.size || (webhookPaymentId != null && !successes.has(String(webhookPaymentId)))) {
    throw new Error('Successful payment could not be uniquely confirmed')
  }
  let result
  for (const id of successes) {
    const { data, error } = await supabase().rpc('record_cashfree_success', {
      p_order_id: orderId, p_amount_paise: payment.amount_paise, p_currency: payment.currency,
      p_payment_id: id, p_multiple: successes.size > 1,
    })
    if (error || !(data?.paid_until || data?.reconciliation_required)) {
      throw new Error('Verified payment could not be recorded safely')
    }
    if (data.reconciliation_required || !result) result = data
    if (!data.reconciliation_required && successes.size === 1 && process.env.CASHFREE_ENV === 'production' &&
        process.env.CASHFREE_PRODUCTION_RECEIPTS_ENABLED === 'true') {
      try { await deliverReceipt(supabase(), sendPaymentReceiptEmail, id, orderId, payment, data.business_id) }
      catch { console.warn('Receipt requires reconciliation') }
    }
    // Also repair a previous crash between settlement commit and webhook acknowledgement.
    for (const event of ['PAYMENT_SUCCESS_WEBHOOK', 'payment_success']) {
      const { error: eventError } = await supabase().from('webhook_events')
        .update({ processed: true }).eq('cashfree_order_id', orderId)
        .eq('cashfree_payment_id', id).eq('event_type', event)
      if (eventError) throw eventError
    }
  }
  return result
}

// ============================================================================
// TRIAL INITIALIZATION
// ============================================================================

async function initializeTrial(businessId, supabaseClient) {
  const { data: business, error: bizError } = await supabaseClient
    .from('businesses')
    .select('created_at, trial_ends_at, trial_used, subscription_status, paid_until')
    .eq('id', businessId)
    .single()

  if (bizError || !business) {
    throw new Error('Business not found')
  }

  if (business.paid_until != null || business.trial_ends_at || business.trial_used || business.subscription_status !== 'trial') {
    return business
  }

  // Explicit legacy initialization honors original business creation; never extends time on reads.
  const trialEndsAt = trialDeadline(business.created_at)

  const { data: updated, error: updateError } = await supabaseClient
    .from('businesses')
    .update({
      trial_ends_at: trialEndsAt,
      trial_used: true,
      subscription_status: 'trial',
      updated_at: new Date().toISOString()
    })
    .eq('id', businessId)
    .eq('subscription_status', 'trial')
    .eq('trial_used', false)
    .is('trial_ends_at', null)
    .is('paid_until', null)
    .select()
    .single()

  if (updateError) {
    throw updateError
  }

  return updated
}

// Legacy trial notice rollout is independent of expiry enforcement. Keep it
// disabled until the additive migration and operator-approved rollout are ready.
const legacyTrialNoticesEnabled = () => process.env.RATEVO_LEGACY_TRIAL_NOTICE_ENABLED === 'true'
const legacyTrialNotice = async (businessId, ownerId, status, business) => {
  if (!legacyTrialNoticesEnabled() || status.kind !== 'trial' || status.status !== 'trial' || !status.eligible ||
      business.paid_until != null || !business.trial_ends_at) return null
  try {
    const {data: notice, error} = await supabase().rpc('get_legacy_trial_notice', {
      p_business_id: businessId, p_owner_id: ownerId,
    })
    if (error || !notice || !['pending','acknowledged'].includes(notice.state) ||
        !Number.isFinite(Date.parse(notice.started_at)) ||
        Date.parse(notice.trial_ends_at) !== Date.parse(business.trial_ends_at) ||
        trialDeadline(notice.started_at) !== new Date(notice.trial_ends_at).toISOString()) return null
    return {business_id: businessId, owner_id: ownerId, start_at: new Date(notice.started_at).toISOString(),
      expires_at: new Date(notice.trial_ends_at).toISOString(), acknowledged: notice.state === 'acknowledged'}
  } catch {
    // A missing or unavailable notice must never take Billing or paid access down.
    return null
  }
}

// ============================================================================
// GET /api/billing/status - Get current subscription/trial status
// ============================================================================
router.get('/status', authMiddleware, async (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  try {
    const { business_id, order_id } = req.query

    if (!business_id) {
      return res.status(400).json({ message: 'business_id is required' })
    }

    const { data: business, error: bizError } = await supabase()
      .from('businesses')
      .select('id, trial_ends_at, paid_until, subscription_status, subscription_plan, trial_used')
      .eq('id', business_id)
      .eq('owner_id', req.user.id)
      .single()

    if (bizError || !business) {
      return res.status(404).json({ message: 'Business not found' })
    }

    // GET status is read-only. Legacy missing deadlines require explicit review.
    const canCheckout = PAYMENTS_PROVIDER === 'cashfree' && (await billingAvailable())
    const lockEnforced = enforcementRequested() && canCheckout
    const strictPaid = lockEnforced && process.env.ENFORCE_PAID_EXPIRY_STRICT==='true'
    const status = evaluateEntitlement(business,Date.now(),{strictPaid})
    const notice = await legacyTrialNotice(business.id, req.user.id, status, business)

    res.json({
      business_id: business.id,
      subscription_status: status.status,
      in_grace: status.inGrace,
      days_left: status.daysLeft,
      server_time: status.serverTime,
      plan_kind: status.kind,
      access_expires_at: status.expiry,
      remaining_ms: status.remainingMs,
      access_eligible: status.eligible,
      trial_lock_enforced: lockEnforced,
      paid_expiry_strict: strictPaid,
      public_review_lock_enforced: enforcementRequested(true) && canCheckout,
      trial_ends_at: business.trial_ends_at,
      paid_until: business.paid_until,
      subscription_plan: business.subscription_plan,
      trial_used: business.trial_used,
      checkout_enabled: canCheckout,
      checkout_mode: canCheckout ? process.env.CASHFREE_ENV : null,
      legacy_trial_notice: notice,
      is_trial: status.status === 'trial',
      is_active: status.status === 'active',
      is_expired: status.status === 'expired',
      // Include order_id if provided (for result page polling)
      ...(order_id && { order_id })
    })
  } catch (err) {
    next(err)
  }
})

// Explicit acknowledgement records that a legacy trial notification was seen.
// It never creates, extends, resets, or activates an entitlement.
router.post('/legacy-trial/acknowledge', authMiddleware, async (req, res) => {
  res.set('Cache-Control', 'no-store')
  if (!legacyTrialNoticesEnabled()) return res.status(404).json({message:'Trial notice unavailable'})
  const parsed = legacyTrialAckSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({message:'Invalid trial notice'})
  const {business_id} = parsed.data
  try {
    const {data: notice, error} = await supabase().rpc('ack_legacy_trial_notice', {
      p_business_id: business_id, p_owner_id: req.user.id,
    })
    if (error || !notice) return res.status(503).json({message:'Trial notice could not be acknowledged'})
    if (notice.state !== 'acknowledged') return res.status(404).json({message:'Trial notice unavailable'})
    return res.json({business_id, acknowledged:true})
  } catch {
    return res.status(503).json({message:'Trial notice could not be acknowledged'})
  }
})

// ============================================================================
// POST /api/billing/initialize-trial - Explicitly initialize trial
// ============================================================================
router.post('/initialize-trial', authMiddleware, async (req, res, next) => {
  try {
    const { business_id } = req.body

    if (!business_id) {
      return res.status(400).json({ message: 'business_id is required' })
    }

    const { data: business, error: bizError } = await supabase()
      .from('businesses')
      .select('id')
      .eq('id', business_id)
      .eq('owner_id', req.user.id)
      .single()

    if (bizError || !business) {
      return res.status(404).json({ message: 'Business not found' })
    }

    const updated = await initializeTrial(business_id, supabase())

    res.json({
      message: 'Trial initialized successfully',
      trial_ends_at: updated.trial_ends_at,
      subscription_status: updated.subscription_status
    })
  } catch (err) {
    next(err)
  }
})

// Coupon codes are hashed before entering the database. Never log or echo them.
// Disabled by default; existing issued orders continue normal reconciliation.
const couponHash = code => createHash('sha256').update(code, 'utf8').digest('hex')
const isLaunchCoupon = code => /^RATEVO100$/i.test(code)
const couponKey = code => couponHash(isLaunchCoupon(code) ? 'RATEVO100' : code)
const launchCouponError = state => ({
  expired: 'The 24-hour launch offer has expired.',
  used: 'This launch coupon has already been redeemed by this account or business.',
})[state]
const couponsEnabled = () => process.env.RATEVO_COUPONS_ENABLED === 'true'
const COUPON_AMOUNT_PAISE = 100
const launchOfferLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 300, standardHeaders: true, legacyHeaders: false,
  message: { active: false },
})

// Public marketing state only; reads no claims, customers, payments or secrets.
// Server UTC clock supplies the remaining duration so browser clock drift can't
// create a fabricated countdown. Reservation still uses the DB's own clock.
export async function launchOfferStatus(db) {
  const request = db.from('cashfree_launch_campaigns').select('starts_at,expires_at')
    .eq('code_hash', couponKey('RATEVO100')).maybeSingle()
  const { data, error } = await (typeof request.abortSignal === 'function'
    ? request.abortSignal(AbortSignal.timeout(5000)) : request)
  const now = Date.now()
  const start = Date.parse(data?.starts_at), expires = Date.parse(data?.expires_at)
  if (error || !Number.isFinite(start) || !Number.isFinite(expires) ||
      expires - start !== 86400000 || now < start || now >= expires) return { active: false }
  return {
    active: true, expiresAt: new Date(expires).toISOString(), remainingMs: expires - now,
    code: 'RATEVO100', amountPaise: 100, regularAmountPaise: 9900, currency: 'INR', days: 30,
  }
}
router.get('/launch-offer', launchOfferLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store')
  try {
    if (!couponsEnabled() || PAYMENTS_PROVIDER !== 'cashfree' ||
        process.env.CASHFREE_ENV !== 'production' || !(await billingAvailable())) return res.json({ active: false })
    return res.json(await launchOfferStatus(supabase()))
  } catch {
    return res.json({ active: false })
  }
})


router.post('/coupon/quote', authMiddleware, async (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  try {
    if (!couponsEnabled() || PAYMENTS_PROVIDER !== 'cashfree' || !(await billingAvailable())) {
      return res.status(404).json({ message: 'Coupons are unavailable.' })
    }
    const parsed = couponQuoteSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ message: 'Invalid coupon or plan.' })
    const { business_id, coupon_code } = parsed.data
    const { data: quote, error } = await supabase().rpc(isLaunchCoupon(coupon_code) ? 'quote_cashfree_launch_coupon' : 'quote_cashfree_coupon', {
      p_code_hash: couponKey(coupon_code), p_business_id: business_id, p_owner_id: req.user.id,
    })
    if (error || !quote) throw new Error('Coupon quote unavailable')
    if (quote.state === 'conflict') return res.status(409).json({ code: 'PENDING_CHECKOUT', message: 'A previous checkout is still open. Continue it or wait until it closes or expires before applying a coupon.' })
    if (isLaunchCoupon(coupon_code) && launchCouponError(quote.state)) return res.status(409).json({ code: 'LAUNCH_COUPON_' + quote.state.toUpperCase(), message: launchCouponError(quote.state) })
    if (!['eligible', 'pending'].includes(quote.state) || quote.amount_paise !== COUPON_AMOUNT_PAISE ||
        quote.plan_id !== 'monthly' || quote.currency !== 'INR' ||
        !Number.isFinite(Date.parse(quote.expires_at)) || Date.parse(quote.expires_at) <= Date.now()) {
      return res.status(409).json({ message: 'Coupon is invalid, expired, used, or unavailable for this business.' })
    }
    return res.json({
      business_id, plan_id: 'monthly', currency: 'INR', amount_paise: quote.amount_paise,
      expires_at: quote.expires_at, coupon_state: quote.state,
      checkout_mode: process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox',
    })
  } catch (err) {
    next(err)
  }
})

// ============================================================================
// POST /api/billing/orders - Create Cashfree order (requires PAYMENTS_PROVIDER=cashfree)
// ============================================================================
router.post('/orders', authMiddleware, async (req, res, next) => {
  try {
    if (PAYMENTS_PROVIDER !== 'cashfree' || !(await billingAvailable())) {
      return res.status(404).json({ message: 'Payments not enabled' })
    }

    if (req.body?.checkout_version !== 3) {
      return res.status(409).json({ message: 'Please refresh Ratevo before starting checkout.' })
    }
    const parseResult = createOrderSchema.safeParse(req.body)
    if (!parseResult.success) {
      return res.status(400).json({ message: 'Invalid input', errors: parseResult.error.flatten() })
    }

    const { business_id, plan_id, coupon_code } = parseResult.data
    if (coupon_code && (!couponsEnabled() || plan_id !== 'monthly')) {
      return res.status(409).json({ message: 'Coupon is unavailable for this plan.' })
    }

    // Verify ownership
    const { data: business, error: bizError } = await supabase()
      .from('businesses')
      .select('id, owner_id, name, phone, paid_until, subscription_plan')
      .eq('id', business_id)
      .eq('owner_id', req.user.id)
      .single()

    if (bizError || !business) {
      return res.status(404).json({ message: 'Business not found' })
    }

    if (Date.parse(business.paid_until) > Date.now() && business.subscription_plan !== plan_id) {
      return res.status(409).json({ message: 'You can renew your current plan. Choose another after paid access ends.' })
    }
    const plan = BILLING_CONFIG.plans[plan_id]
    if (!plan) {
      return res.status(400).json({ message: 'Invalid plan' })
    }

    const expected = req.body.expected_paid_until
    if (expected !== null && (typeof expected !== 'string' || !Number.isFinite(Date.parse(expected)))) {
      return res.status(409).json({ message: 'Refresh billing before starting checkout.' })
    }
    let customerDetails
    try { customerDetails = buildCustomerDetails(business, req.user) }
    catch (err) { return res.status(400).json({ message: err.message }) }

    const { data: reservation, error } = coupon_code
      ? await supabase().rpc(isLaunchCoupon(coupon_code) ? 'reserve_cashfree_launch_coupon_order' : 'reserve_cashfree_coupon_order', {
          p_code_hash: couponKey(coupon_code), p_business_id: business_id, p_owner_id: req.user.id,
          p_expected_paid_until: expected,
        })
      : await supabase().rpc('reserve_cashfree_order', {
          p_business_id: business_id, p_owner_id: req.user.id, p_plan_id: plan_id,
          p_amount_paise: plan.amountPaise, p_currency: BILLING_CONFIG.currency,
          p_expected_paid_until: expected,
        })
    if (error || !reservation) throw new Error('Could not reserve checkout')
    const conflict = message => res.status(409).json({ message })
    if (reservation.state === 'active_plan') return conflict('Plan changes are unavailable until paid access ends.')
    if (reservation.state === 'stale') return conflict('Your subscription changed. Refresh billing before paying again.')
    if (reservation.state === 'review') return conflict('Payment reconciliation is pending. Contact support before paying again.')
    if (coupon_code && reservation.state === 'conflict') return res.status(409).json({ code: 'PENDING_CHECKOUT', message: 'A previous checkout is still open. Continue it or wait until it closes or expires before applying a coupon.' })
    if (coupon_code && isLaunchCoupon(coupon_code) && launchCouponError(reservation.state)) return res.status(409).json({ code: 'LAUNCH_COUPON_' + reservation.state.toUpperCase(), message: launchCouponError(reservation.state) })
    if (coupon_code && (reservation.state !== 'pending' || reservation.amount_paise !== COUPON_AMOUNT_PAISE)) {
      return conflict('Coupon is invalid, expired, used, or unavailable for this business. Reapply it before paying.')
    }
    const amountPaise = coupon_code ? reservation.amount_paise : plan.amountPaise
    const orderId = reservation.order_id
    if (!await verifiedScope(supabase(), orderId)) return conflict('Checkout needs merchant reconciliation.')
    let cfOrder
    if (!reservation.fresh) {
      // A missing response does not imply a missing order. Check before retrying
      // and never start a second order while the first may still be payable.
      try {
        cfOrder = await readCashfreeOrder(orderId)
      } catch (err) {
        if (err.gatewayStatus !== 404) throw err
        // A missing lookup never releases a payable identity.
        if (!reservation.can_create || !reservation.expires_at || Date.parse(reservation.expires_at) <= Date.now()) {
          return conflict('An earlier checkout is unresolved. Check billing or contact support before paying again.')
        }
      }
      if (cfOrder) {
        if (cfOrder.order_id !== orderId) throw new Error('Unexpected gateway order')
        if (terminal(cfOrder.order_status) || cfOrder.order_status === 'PAID') {
          // Reconcile a lost return and a delayed webhook before allowing a renewal.
          const { data: existing, error: lookupError } = await supabase().from('payments')
            .select('amount_paise,currency,plan_id,owner_id').eq('cashfree_order_id', orderId)
            .eq('owner_id', req.user.id).eq('business_id', business_id).single()
          if (lookupError || !existing) throw new Error('Checkout record missing')
          const recorded = await reconcileOrder(orderId, existing, cfOrder)
          if (!recorded) return conflict('Checkout closed. Check billing before trying again if you attempted payment.')
          if (recorded.reconciliation_required) return conflict('Payment received and under review. Do not pay again.')
          return conflict('Payment already received. Refresh billing to see your subscription.')
        }
      }
    }
    if (reservation.state !== 'pending') return conflict('A different checkout is pending. Resolve it before switching plans.')
    if (!cfOrder) {
      if (!reservation.can_create || !reservation.key) throw new Error('Checkout creation unavailable')
      try {
        cfOrder = await createCashfreeOrder({
          order_id: orderId, order_amount: amountPaise / 100, customer_details: customerDetails,
          order_meta: buildOrderMeta(process.env.CLIENT_URL, orderId, business_id),
          idempotency_key: reservation.key, order_expiry_time: reservation.expires_at,
        }, () => billingAvailable(orderId))
      } catch (err) {
        // Never close a previously ambiguous order on a later POST error.
        if (reservation.fresh && err.rejected) await closePendingOrder(orderId, 'REJECTED')
        if (!reservation.fresh && err.rejected) {
          // A validation error on a retry cannot disprove a lost first success.
          // Recheck the original order. Otherwise keep its fixed expiry fence.
          const known = await readCashfreeOrder(orderId).catch(() => null)
          if (known?.order_id === orderId && terminal(known.order_status)) {
            const recorded = await reconcileOrder(orderId, {
              owner_id: req.user.id, plan_id, amount_paise: amountPaise, currency: BILLING_CONFIG.currency,
            }, known)
            if (recorded) return conflict('Payment received. Check billing before paying again.')
          }
          return conflict('Checkout could not be confirmed. Check billing before paying again.')
        }
        throw err
      }
    }
    if (cfOrder.order_id !== orderId || cfOrder.order_status !== 'ACTIVE' ||
        cfOrder.order_currency !== BILLING_CONFIG.currency ||
        Number(cfOrder.order_amount) !== amountPaise / 100 || !cfOrder.payment_session_id) {
      return conflict('This checkout is unavailable. Check billing before paying again.')
    }


    // Recheck the independent production marker after a provider response.
    // Disable new sessions without preventing recovery of already-issued orders.
    if (process.env.CASHFREE_ENV === 'production' && !(await billingAvailable(orderId))) {
      return conflict('Checkout is unavailable. Check billing before paying again.')
    }
    res.set('Cache-Control', 'no-store')
    res.json({
      payment_session_id: cfOrder.payment_session_id,
      order_id: cfOrder.order_id,
      amount_paise: amountPaise,
      checkout_mode: process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox',
    })
  } catch (err) {
    console.error('Create order error:', err.message)
    next(err)
  }
})

// ============================================================================
// Old clients put checkout sessions into URLs. Never forward or echo them.
router.get('/checkout', authMiddleware, (req, res) => {
  res.set('Cache-Control', 'no-store')
  return res.status(410).json({ message: 'Refresh Ratevo and use the billing page.' })
})

// ============================================================================
// GET /api/billing/verify - Verify order status from Cashfree (for result page polling)
// ============================================================================
router.get('/verify', authMiddleware, async (req, res, next) => {
  try {
    if (!(await verifiedScope(supabase()))) {
      return res.status(404).json({ message: 'Payments not enabled' })
    }

    const { order_id, business_id } = req.query

    if (typeof order_id !== 'string' || !/^[A-Za-z0-9_-]{3,45}$/.test(order_id) || typeof business_id !== 'string' || !business_id) {
      return res.status(400).json({ message: 'order_id and business_id are required' })
    }

    // Verify ownership
    const { data: business, error: bizError } = await supabase()
      .from('businesses')
      .select('id, paid_until, subscription_status')
      .eq('id', business_id)
      .eq('owner_id', req.user.id)
      .single()

    if (bizError || !business) {
      return res.status(404).json({ message: 'Business not found' })
    }

    const { data: payment, error: paymentError } = await supabase().from('payments')
      .select('id, owner_id, plan_id, amount_paise, currency').eq('cashfree_order_id', order_id)
      .eq('business_id', business_id).eq('owner_id', req.user.id).single()
    if (paymentError || !payment) return res.status(404).json({ message: 'Order not found for this business' })
    if (!await verifiedScope(supabase(), order_id)) return res.status(409).json({ message: 'Unbound order' })
    const cfOrder = await readCashfreeOrder(order_id)
    if (cfOrder.order_id !== order_id || Number(cfOrder.order_amount) !== payment.amount_paise / 100 || cfOrder.order_currency !== payment.currency) {
      return res.status(400).json({ message: 'Order verification mismatch', verified: false })
    }
    if (cfOrder.order_status === 'PAID' || terminal(cfOrder.order_status)) {
      const result = await reconcileOrder(order_id, payment, cfOrder)
      if (result?.reconciliation_required) return res.json({ verified: false, reconciliation_required: true })
      if (result) return res.json({ verified: true, plan_id: payment.plan_id,
        already_processed: result.already_processed, paid_until: result.paid_until })
    }
    // Individual failed attempts can be retried while the order remains active.
    res.json({ verified: false, order_status: cfOrder.order_status })
  } catch (err) {
    console.error('Verify order error:', err.message)
    next(err)
  }
})

// Cancel only an authenticated owner's already-bound, unpaid checkout.
// Cashfree confirmation is authoritative; leaving a checkout is never closure.
router.post('/cancel-order', authMiddleware, async (req, res) => {
  res.set('Cache-Control', 'no-store')
  const parsed = cancelOrderSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Invalid checkout' })
  const { business_id, order_id } = parsed.data
  const owner = req.user.id
  const reply = outcome => res.json({ outcome, business_id, order_id })
  const db = supabase()
  const scopedPayment = async () => {
    const { data: business, error: bizError } = await db.from('businesses').select('id')
      .eq('id', business_id).eq('owner_id', owner).single()
    if (bizError || !business) return null
    const { data: payment, error } = await db.from('payments')
      .select('id,owner_id,business_id,cashfree_order_id,plan_id,amount_paise,currency,status,review_reason,close_reason,cashfree_payment_id,paid_at')
      .eq('cashfree_order_id', order_id).eq('business_id', business_id).eq('owner_id', owner).single()
    return error ? null : payment
  }
  const stillUnheld = async () => {
    if (!await verifiedScope(db, order_id)) return false
    const { data: job, error } = await db.from('cashfree_recovery').select('escalation')
      .eq('order_id', order_id).single()
    return !error && !!job && job.escalation == null
  }
  try {
    const payment = await scopedPayment()
    if (!payment) return res.status(404).json({ message: 'Checkout not found for this business' })
    if (!await verifiedScope(db, order_id)) return reply('review')
    if (payment.review_reason != null || !await stillUnheld()) return reply('review')
    if (payment.status === 'paid') return reply('paid')
    if (payment.cashfree_payment_id != null || payment.paid_at != null) return reply('review')
    if (payment.status !== 'pending' && !(payment.status === 'failed' && terminal(payment.close_reason))) {
      return reply('review')
    }
    const samePayment = current => current?.id === payment.id && current.owner_id === owner &&
      current.business_id === business_id && current.cashfree_order_id === order_id &&
      current.plan_id === payment.plan_id && current.amount_paise === payment.amount_paise &&
      current.currency === payment.currency
    const authorizeCancellation = async () => {
      const current = await scopedPayment()
      return !!(samePayment(current) && current.status === 'pending' &&
        current.review_reason == null && current.cashfree_payment_id == null && current.paid_at == null && await stillUnheld())
    }
    const checkLocal = async () => {
      const current = await scopedPayment()
      if (!samePayment(current) || current.review_reason != null || !await stillUnheld()) return 'review'
      if (current.status === 'paid') return 'paid'
      if (current.status === 'failed' && terminal(current.close_reason)) return 'closed'
      return current.status === 'pending' ? 'pending' : 'review'
    }
    const snapshot = async () => {
      if (!await verifiedScope(db, order_id)) return { outcome: 'review' }
      const order = await readCashfreeOrder(order_id)
      if (!order || order.order_id !== order_id || order.order_currency !== 'INR' ||
          payment.currency !== 'INR' || !Number.isSafeInteger(payment.amount_paise) ||
          payment.amount_paise <= 0 || Number(order.order_amount) !== payment.amount_paise / 100) {
        return { outcome: 'review' }
      }
      const attempts = await getCashfreePayments(order_id, authorizeRecovery(order_id))
      if (!Array.isArray(attempts) || attempts.length > 128) return { outcome: 'pending' }
      let hasSuccess = false, uncertain = false
      for (const attempt of attempts) {
        if (!attempt || attempt.order_id !== order_id || attempt.payment_currency !== payment.currency ||
            Number(attempt.payment_amount) !== payment.amount_paise / 100) return { outcome: 'review' }
        if (attempt.payment_status === 'SUCCESS') hasSuccess = true
        else if (!['FAILED','CANCELLED','USER_DROPPED','VOID'].includes(attempt.payment_status)) uncertain = true
      }
      if (!await verifiedScope(db, order_id)) return { outcome: 'review' }
      if (hasSuccess) {
        // Do not terminate if a payment succeeded, even if the order still says ACTIVE.
        if (order.order_status === 'PAID' || terminal(order.order_status)) return { outcome: 'success', order }
        return { outcome: 'pending' }
      }
      if (uncertain || order.order_status === 'PAID' || order.order_status === 'TERMINATION_REQUESTED') {
        return { outcome: 'pending' }
      }
      if (terminal(order.order_status)) return { outcome: 'terminal', order }
      return { outcome: order.order_status === 'ACTIVE' ? 'active' : 'pending' }
    }
    const settleObservation = async observation => {
      if (observation.outcome === 'success' || observation.outcome === 'terminal') {
        // Reuse strict payment inspection; a late success can arrive after
        // the first snapshot and must be reconciled, not locally overwritten.
        if (!await stillUnheld()) return reply('review')
        const result = await reconcileOrder(order_id, payment, observation.order)
        return reply(result?.reconciliation_required ? 'review' : await checkLocal())
      }
      return reply(observation.outcome === 'review' ? 'review' : 'pending')
    }
    const before = await snapshot()
    if (before.outcome !== 'active') return await settleObservation(before)
    if (payment.status !== 'pending') return reply('review')
    // The provider may respond TERMINATION_REQUESTED or an error while an
    // in-flight transaction is settling. Never use PATCH response to close.
    try { await terminateCashfreeOrder(order_id, authorizeCancellation) }
    catch { /* Re-read the provider; timeout/conflict does not prove closure. */ }
    const after = await snapshot()
    return await settleObservation(after)
  } catch {
    // No provider error, missing order, timeout or ambiguous observation is
    // evidence of cancellation. Keep the payment pending for reconciliation.
    return reply('pending')
  }
})

// ============================================================================
// GET /api/billing/payments - Get payment history for a business
// ============================================================================
router.get('/payments', authMiddleware, async (req, res, next) => {
  try {
    const { business_id } = req.query

    if (!business_id) {
      return res.status(400).json({ message: 'business_id is required' })
    }

    const { data: business, error: bizError } = await supabase()
      .from('businesses')
      .select('id')
      .eq('id', business_id)
      .eq('owner_id', req.user.id)
      .single()

    if (bizError || !business) {
      return res.status(404).json({ message: 'Business not found' })
    }

    const { data: payments, error } = await supabase()
      .from('payments')
      .select('*')
      .eq('business_id', business_id)
      .order('created_at', { ascending: false })

    if (error) {
      throw error
    }

    res.json({ payments })
  } catch (err) {
    next(err)
  }
})

// ============================================================================
// POST /api/billing/webhook - Cashfree webhook (requires PAYMENTS_PROVIDER=cashfree)
// NOTE: This route uses raw body parser mounted in index.js
// ============================================================================
router.post('/webhook', async (req, res, next) => {
  try {
    if (!(await verifiedScope(supabase()))) {
      return res.status(404).send('Not found')
    }

    const signature = req.headers['x-webhook-signature']
    const timestamp = req.headers['x-webhook-timestamp']
    const rawBody = req.rawBody

    if (!rawBody) {
      console.warn('Webhook received without raw body')
      return res.status(400).send('Missing raw body')
    }

    // Verify signature
    if (!verifyCashfreeWebhookSignature(rawBody, signature, timestamp)) {
      console.warn('Invalid webhook signature', { hasSignature: !!signature, hasTimestamp: !!timestamp })
      return res.status(401).send('Invalid signature')
    }

    let payload
    try { payload = JSON.parse(rawBody) } catch { return res.status(400).send('Invalid event') }
    if (!payload || typeof payload !== 'object') return res.status(400).send('Invalid event')
    const eventType = payload.type || payload.event_type
    const idempotencyKey = buildWebhookIdempotencyKey(payload)
    const orderId = payload.data?.order?.order_id || payload.data?.order_id
    const paymentId = payload.data?.payment?.cf_payment_id || payload.data?.payment?.payment_id || payload.data?.payment_id

    if (!eventType || typeof orderId !== 'string' || !/^[A-Za-z0-9_-]{3,45}$/.test(orderId)) return res.status(400).send('Invalid event')
    if (!await verifiedScope(supabase(), orderId)) return res.status(409).send('Unbound order')
    const { error: eventError } = await supabase().from('webhook_events').upsert({
      event_type: eventType, cashfree_order_id: orderId, cashfree_payment_id: paymentId || null,
      idempotency_key: idempotencyKey, payload_jsonb: { status: payload.data?.payment?.payment_status,
        amount: payload.data?.payment?.payment_amount, currency: payload.data?.payment?.payment_currency },
    }, {onConflict: 'idempotency_key', ignoreDuplicates: true})
    if (eventError) throw eventError
    if (eventType === 'PAYMENT_SUCCESS_WEBHOOK' || eventType === 'payment_success') {
      const attempt = payload.data?.payment
      if (!paymentId || attempt?.payment_status !== 'SUCCESS') return res.status(400).send('Invalid success event')
      const { data: payment, error: paymentError } = await supabase().from('payments')
        .select('id, owner_id, business_id, plan_id, amount_paise, currency, status').eq('cashfree_order_id', orderId).single()
      if (paymentError || !payment) throw new Error('Payment record missing')
      if (attempt.payment_currency !== payment.currency || Number(attempt.payment_amount) !== payment.amount_paise / 100) {
        return res.status(400).send('Payment mismatch')
      }
      const cfOrder = await readCashfreeOrder(orderId)
      await reconcileOrder(orderId, payment, cfOrder, paymentId)
    }
    const { error: processedError } = await supabase().from('webhook_events').update({processed:true}).eq('idempotency_key',idempotencyKey)
    if (processedError) throw processedError

    res.status(200).send('OK')
  } catch (err) {
    console.error('Webhook error:', err.message)
    res.status(500).send('Internal error')
  }
})

// ============================================================================
// GET /api/billing/subscriptions - Get subscription history
// ============================================================================
router.get('/subscriptions', authMiddleware, async (req, res, next) => {
  try {
    const { business_id } = req.query

    if (!business_id) {
      return res.status(400).json({ message: 'business_id is required' })
    }

    const { data: business, error: bizError } = await supabase()
      .from('businesses')
      .select('id')
      .eq('id', business_id)
      .eq('owner_id', req.user.id)
      .single()

    if (bizError || !business) {
      return res.status(404).json({ message: 'Business not found' })
    }

    const { data: subscriptions, error } = await supabase()
      .from('billing_subscriptions')
      .select('*')
      .eq('business_id', business_id)
      .order('created_at', { ascending: false })

    if (error) {
      throw error
    }

    res.json({ subscriptions })
  } catch (err) {
    next(err)
  }
})

export default router