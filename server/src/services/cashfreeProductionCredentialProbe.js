import { randomBytes } from 'node:crypto'

// Temporary operator-only startup readiness probe. No route, no DB, no orders.
// Run only with all live payment/entitlement features off. Remove flag after
// observing result: each process restart with flag still set would run again.
export function createProductionCredentialProbe({ env = process.env,
  request = globalThis.fetch, log = console.log, nonce = () => randomBytes(16).toString('hex') } = {}) {
  let ran = false
  return async function probe() {
    if (ran || env.CASHFREE_PRODUCTION_CREDENTIAL_PROBE !== 'true') return
    ran = true
    const finish = (result, status) => {
      log('Cashfree production credential probe', result, status ?? '')
      return { result, status }
    }
    const forbidden = ['CASHFREE_PRODUCTION_CHECKOUT_ENABLED','CASHFREE_RECOVERY_ENABLED',
      'CASHFREE_RECOVERY_HTTP_ENABLED','ENFORCE_TRIAL_LOCK','ENFORCE_PAID_EXPIRY_STRICT',
      'ENFORCE_PUBLIC_REVIEW_TRIAL_LOCK','CASHFREE_PRODUCTION_RECEIPTS_ENABLED']
    if (env.NODE_ENV !== 'production' || (env.CASHFREE_ENV || 'sandbox') !== 'sandbox' ||
        forbidden.some(k => env[k] === 'true')) return finish('blocked_by_runtime_gate')
    const app = env.CASHFREE_PRODUCTION_APP_ID
    const secret = env.CASHFREE_PRODUCTION_SECRET_KEY
    if (!app?.trim() || !secret?.trim() || app !== app.trim() || secret !== secret.trim())
      return finish('missing_or_malformed_production_credentials')
    const suffix = nonce()
    if (!/^[a-f0-9]{32}$/.test(suffix)) return finish('invalid_probe_nonce')
    const url = 'https://api.cashfree.com/pg/orders/probe_' + suffix
    const get = (id, key) => request(url, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'x-api-version':'2023-08-01', 'x-client-id':id, 'x-client-secret':key, Accept:'application/json' },
    })
    try {
      const response = await get(app, secret)
      const status = response.status
      if (status === 401 || status === 403) {
        await response.body?.cancel()
        return finish('credentials_rejected', status)
      }
      if (status !== 404) {
        await response.body?.cancel()
        return finish('inconclusive_status', status)
      }
      // Never log raw response, order reference, credentials, or arbitrary provider fields.
      const data = await response.json().catch(() => null)
      if (data?.code !== 'order_not_found') return finish('inconclusive_404', status)
      // Exact provider-specific code is evidence of credential acceptance, not a
      // checkout or settlement test. Never deliberately submit invalid credentials.
      return finish('documented_order_not_found', status)
    } catch {
      return finish('network_or_response_error')
    }
  }
}