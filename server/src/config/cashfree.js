import { createHash, createHmac, timingSafeEqual } from 'crypto'

// Cashfree API Configuration
// Uses stable API version 2023-08-01 (GA)
// Docs: https://developer.cashfree.com/docs/api-reference/introduction

const CASHFREE_CONFIG = {
  appId: process.env.CASHFREE_APP_ID,
  secretKey: process.env.CASHFREE_SECRET_KEY,
  env: process.env.CASHFREE_ENV, // 'sandbox' | 'production'
  apiVersion: process.env.CASHFREE_API_VERSION || '2023-08-01',
  webhookSecret: process.env.CASHFREE_WEBHOOK_SECRET ?? process.env.CASHFREE_SECRET_KEY,
}

// Read/recovery authorization remains independent from new checkout authorization.
export function gatewayScope() {
  const { appId, secretKey, env } = CASHFREE_CONFIG
  if (!appId || !secretKey || !['sandbox','production'].includes(env)) return null
  try {
    const db = new URL(process.env.SUPABASE_URL)
    const sandbox = env === 'sandbox'
    const approved = sandbox ? process.env.CASHFREE_SANDBOX_DB_ORIGIN : process.env.CASHFREE_PRODUCTION_DB_ORIGIN
    if (db.protocol !== 'https:' || db.origin !== process.env.SUPABASE_URL || db.origin !== approved) return null
    if (sandbox && (process.env.NODE_ENV === 'production' || db.hostname.includes('kzlxehqgqnverqfhkodp'))) return null
    if (!sandbox && (process.env.NODE_ENV !== 'production' || process.env.CASHFREE_RECOVERY_ENABLED !== 'true')) return null
    return { p_origin: db.origin, p_scope: env + ':' + createHash('sha256').update(appId).digest('hex') }
  } catch { return null }
}

function approvedHttpsOrigin(value, expected) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password &&
      url.pathname === '/' && !url.search && !url.hash && url.origin === expected
  } catch { return false }
}

// This is a runtime prerequisite, not authorization by itself. Production
// requires the separately operator-controlled database marker at checkout time.
export function checkoutEnabled() {
  if (!gatewayScope() || !CASHFREE_CONFIG.webhookSecret?.trim() || !process.env.API_BASE_URL) return false
  if (CASHFREE_CONFIG.env === 'sandbox') return true
  return process.env.CASHFREE_PRODUCTION_CHECKOUT_ENABLED === 'true' &&
    approvedHttpsOrigin(process.env.CLIENT_URL?.split(',')[0]?.trim(), process.env.CASHFREE_PRODUCTION_CLIENT_ORIGIN) &&
    approvedHttpsOrigin(process.env.API_BASE_URL, process.env.CASHFREE_PRODUCTION_API_ORIGIN)
}

function getBaseUrl() {
  if (!gatewayScope()) throw new Error('Cashfree environment unavailable')
  return CASHFREE_CONFIG.env === 'production' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg'
}

function getHeaders() {
  return {
    'x-api-version': CASHFREE_CONFIG.apiVersion,
    'x-client-id': CASHFREE_CONFIG.appId,
    'x-client-secret': CASHFREE_CONFIG.secretKey,
    'Content-Type': 'application/json',
  }
}

/**
 * Create a Cashfree Order
 * @param {Object} params
 * @param {string} params.order_id - Unique order ID (≤40 alphanumeric)
 * @param {number} params.order_amount - Amount in INR (float, e.g., 99.00)
 * @param {Object} params.customer_details - Required: customer_id, customer_name, customer_email, customer_phone
 * @param {Object} params.order_meta - Required: return_url, notify_url
 * @returns {Promise<Object>} Cashfree order response with payment_session_id
 */
export async function createCashfreeOrder({ order_id, order_amount, customer_details, order_meta, idempotency_key, order_expiry_time }, authorizeProduction) {
  if (!checkoutEnabled()) {
    throw new Error('Cashfree not configured: set CASHFREE_APP_ID and CASHFREE_SECRET_KEY')
  }

  if (CASHFREE_CONFIG.env === 'production' &&
      (typeof authorizeProduction !== 'function' || await authorizeProduction() !== true)) {
    throw new Error('Production checkout is not independently authorized')
  }

  if (!Number.isFinite(Date.parse(order_expiry_time)) || !idempotency_key) {
    throw new Error('Missing checkout deadline or transaction identity')
  }
  const body = {
    order_expiry_time,
    order_id,
    order_amount,
    order_currency: 'INR',
    customer_details,
    order_meta,
  }

  const response = await fetch(`${getBaseUrl()}/orders`, {
    method: 'POST', redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { ...getHeaders(), ...(idempotency_key && { 'x-idempotency-key': idempotency_key }) },
    body: JSON.stringify(body),
  })

  const data = await response.json().catch(() => ({}))

  if (!response.ok) {
    const message = `Cashfree create order failed: ${response.status}`
    const error = new Error(message)
    error.rejected = [400, 422].includes(response.status) && !/duplicate|already|exists|conflict|idempoten/i.test(data.code || '')
    throw error
  }

  if (!data.payment_session_id || data.order_id !== order_id) throw new Error('Cashfree returned an invalid order session')
  return data
}

/**
 * Get Order from Cashfree (server-side verification)
 * @param {string} order_id
 * @returns {Promise<Object>} Order details including order_status, order_amount, order_currency
 */
export function getCashfreeOrder(orderId) {
  return fetchOrderResource(encodeURIComponent(orderId))
}

export function getCashfreePayments(orderId) {
  return fetchOrderResource(encodeURIComponent(orderId) + '/payments')
}

async function fetchOrderResource(order_id) {
  if (!CASHFREE_CONFIG.appId || !CASHFREE_CONFIG.secretKey) {
    throw new Error('Cashfree not configured')
  }

  const response = await fetch(`${getBaseUrl()}/orders/${order_id}`, {
    method: 'GET', redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: getHeaders(),
  })

  const data = await response.json().catch(() => ({}))

  if (!response.ok) {
    const message = `Cashfree get order failed: ${response.status}`
    throw Object.assign(new Error(message), { gatewayStatus: response.status })
  }

  return data
}

/**
 * Verify Cashfree Webhook Signature
 * Per docs: Base64(HMAC-SHA256(timestamp + raw_body, webhook_secret)) === signature
 * Headers: x-webhook-signature, x-webhook-timestamp
 * @param {string} rawBody - Raw request body (string)
 * @param {string} signature - x-webhook-signature header
 * @param {string} timestamp - x-webhook-timestamp header
 * @returns {boolean}
 */
export function verifyCashfreeWebhookSignature(rawBody, signature, timestamp) {
  if (!CASHFREE_CONFIG.webhookSecret?.trim()) {
    console.error('Cashfree webhook secret not configured')
    return false
  }

  if (!signature || !timestamp) {
    return false
  }

  // Cashfree signs the timestamp followed by the unmodified raw request body, encoded in Base64.
  if (!/^\d+$/.test(String(timestamp)) || !Buffer.isBuffer(rawBody)) return false
  const expectedSignature = createHmac('sha256', CASHFREE_CONFIG.webhookSecret)
    .update(String(timestamp)).update(rawBody)
    .digest('base64')
  const sigBuffer = Buffer.from(String(signature), 'utf8')
  const expectedBuffer = Buffer.from(expectedSignature, 'utf8')

  if (sigBuffer.length !== expectedBuffer.length) {
    return false
  }

  return timingSafeEqual(sigBuffer, expectedBuffer)
}

/**
 * Build idempotency key for webhook_events table
 * Cashfree sends event_id in payload for some events; fallback to order_id + payment_id + event_type
 * @param {Object} payload - Webhook payload
 * @returns {string}
 */
export function buildWebhookIdempotencyKey(payload) {
  const eventId = payload?.data?.event_id || payload?.event_id
  const orderId = payload?.data?.order?.order_id || payload?.data?.order_id
  const paymentId = payload?.data?.payment?.cf_payment_id || payload?.data?.payment?.payment_id || payload?.data?.payment_id
  const eventType = payload?.type || payload?.event_type

  if (eventId) {
    return `evt_${eventId}`
  }
  return `${eventType}_${orderId}_${paymentId || 'no_payment_id'}`
}

/**
 * Extract customer details for Cashfree order
 * Phone is mandatory per Cashfree docs
 * @param {Object} business - Business row from DB
 * @param {Object} user - Auth user row
 * @returns {Object} customer_details
 */
export function buildCustomerDetails(business, user) {
  const phone = business.phone || user.phone || ''
  const formattedPhone = phone.trim().replace(/[ ()-]/g, '').replace(/^(?:\+?91|0)(?=[6-9]\d{9}$)/, '')
  if (!/^[6-9]\d{9}$/.test(formattedPhone)) throw new Error('Enter a valid Indian mobile number in business settings before payment')
  return {
    customer_id: business.owner_id,
    customer_name: business.name || user.email?.split('@')[0] || 'Customer',
    customer_email: user.email,
    customer_phone: formattedPhone,
  }
}

/**
 * Extract order meta for Cashfree order
 * @param {string} baseUrl - Client base URL (e.g., https://ratevo.site)
 * @param {string} orderId - Order ID
 * @returns {Object} order_meta
 */
export function buildOrderMeta(baseUrl, orderId, businessId) {
  baseUrl = new URL(baseUrl.split(',')[0].trim()).origin
  const apiUrl = new URL(process.env.API_BASE_URL).origin
  if (CASHFREE_CONFIG.env === 'production' && ![baseUrl, apiUrl].every(url => url.startsWith('https://'))) {
    throw new Error('Checkout requires HTTPS')
  }
  return {
    return_url: `${baseUrl}/billing/result?order_id=${encodeURIComponent(orderId)}&business_id=${encodeURIComponent(businessId)}`,
    notify_url: `${apiUrl}/api/billing/webhook`,
    // payment_methods: ['upi', 'card', 'netbanking', 'wallet'], // Allow all
  }
}