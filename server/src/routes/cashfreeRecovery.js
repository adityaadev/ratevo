// Server-to-server recovery only. This route is intentionally not mounted
// under the legacy reminder cron secret/query interface.
import express from 'express'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { supabase } from '../config/supabase.js'
import { reconcileTick } from '../services/cashfreeReconciliation.js'

const SECRET_PATTERN = /^[A-Za-z0-9_-]{43,128}$/
const SIGNING_PREFIX = 'ratevo-recovery-v1\nPOST\n/api/internal/cashfree/reconcile\n'
const MAX_AGE_MS = 180000
const FUTURE_TOLERANCE_MS = 10000
const signatureFor = (secret, stamp) => createHmac('sha256', secret).update(SIGNING_PREFIX + stamp).digest()
export const RECOVERY_BATCH_SIZE = 2
const COOLDOWN_MS = 60000

export function createCashfreeRecoveryRouter({ env = process.env, db = supabase,
  tick = reconcileTick, now = Date.now } = {}) {
  const router = express.Router()
  let running = false
  let nextAllowed = 0
  let lastAcceptedStamp = -1

  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
  router.post('/reconcile', async (req, res) => {
    const secret = env.CASHFREE_RECOVERY_HTTP_SECRET
    const stamp = req.headers['x-ratevo-recovery-timestamp']
    const received = req.headers['x-ratevo-recovery-signature']
    // No URL, user-supplied order/limit, session token or old CRON_SECRET fallback.
    const enabled = env.NODE_ENV === 'production' && env.CASHFREE_ENV === 'production' &&
      env.CASHFREE_RECOVERY_ENABLED === 'true' && env.CASHFREE_RECOVERY_HTTP_ENABLED === 'true'
    const validSecret = typeof secret === 'string' && SECRET_PATTERN.test(secret)
    const validHeader = typeof received === 'string' && /^[a-f0-9]{64}$/.test(received)
    const validStamp = typeof stamp === 'string' && /^\d{10}$/.test(stamp)
    const timestamp = validStamp ? Number(stamp) * 1000 : NaN
    const startedAt = now()
    const fresh = Number.isFinite(timestamp) && startedAt - timestamp <= MAX_AGE_MS &&
      timestamp - startedAt <= FUTURE_TOLERANCE_MS
    if (!enabled || !validSecret || !validHeader || !fresh ||
        !timingSafeEqual(signatureFor(secret, stamp), Buffer.from(received, 'hex'))) {
      return res.status(404).json({ message: 'Not found' })
    }
    // Do not accept any query or parameter payload. pg_net supplies an empty JSON object.
    if (req.originalUrl.includes('?') || req.headers['transfer-encoding'] ||
        ![undefined, '0', '2'].includes(req.headers['content-length'])) {
      return res.status(400).json({ message: 'Unsupported request' })
    }
    // No body parser is needed. Regardless of its two bytes, no payload is ever interpreted.
    req.resume()
    if (running || startedAt < nextAllowed || timestamp <= lastAcceptedStamp) {
      res.set('Retry-After', '60')
      return res.status(429).json({ message: 'Recovery temporarily unavailable' })
    }
    running = true
    lastAcceptedStamp = timestamp
    nextAllowed = startedAt + COOLDOWN_MS
    try {
      // reconcileTick validates exact operator-owned merchant/DB scope before
      // claiming. Database generation fences remain authoritative across restarts.
      const result = await tick(db(), RECOVERY_BATCH_SIZE)
      // Public-facing response is coarse totals only, no orders, scopes or identities.
      const metrics = { claimed: result.claimed, applied: result.applied, held: result.held, failed: result.failed }
      return res.status(metrics.failed ? 503 : 200).json({ ok: !metrics.failed, ...metrics })
    } catch {
      // Never expose exception text, headers, credentials or order details.
      return res.status(503).json({ message: 'Recovery temporarily unavailable' })
    } finally {
      running = false
    }
  })
  router.use((req, res) => res.status(404).json({ message: 'Not found' }))
  return router
}

export default createCashfreeRecoveryRouter()
