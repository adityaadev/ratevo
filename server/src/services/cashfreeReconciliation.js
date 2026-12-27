// Shared gateway validation. Only the scheduled tick owns a fenced queue lease.
// This module never creates sessions or sends receipts.
import { gatewayScope, getCashfreeOrder, getCashfreePayments } from '../config/cashfree.js'

export const terminal = status => ['EXPIRED', 'TERMINATED'].includes(status)

// PostgREST builders support abortSignal. In-memory test doubles are ordinary promises.
function bounded(request) {
  return typeof request.abortSignal === 'function'
    ? request.abortSignal(AbortSignal.timeout(8000))
    : request
}

export async function verifiedScope(db, orderId) {
  const scope = gatewayScope()
  if (!scope) return null
  const { data, error } = await bounded(db.rpc('cf_target_ok', scope))
  if (error || data !== true) return null
  if (orderId !== undefined) {
    const job = await bounded(db.from('cashfree_recovery').select('scope').eq('order_id', orderId).single())
    if (job.error || job.data?.scope !== scope.p_scope) return null
  }
  return scope
}

// Treat the documented current and previous Indian financial years as a
// conservative discovery window. Never classify an old order as unpaid.
export function outsideHistory(created, now = Date.now()) {
  const ist = 330 * 60000
  const local = new Date(now + ist)
  const startYear = local.getUTCFullYear() - (local.getUTCMonth() < 3 ? 2 : 1)
  const timestamp = Date.parse(created)
  return !Number.isFinite(timestamp) || timestamp < Date.UTC(startYear, 3, 1) - ist
}

function outcome(code) {
  return { outcome: code, ids: [] }
}

export async function inspectOrder(orderId, payment, order, authorizeProduction) {
  if (!order || order.order_id !== orderId || order.order_currency !== 'INR' ||
      payment.currency !== 'INR' || !Number.isSafeInteger(payment.amount_paise) ||
      payment.amount_paise <= 0 || Number(order.order_amount) !== payment.amount_paise / 100) {
    return outcome('mismatch')
  }
  const state = order.order_status
  if (!terminal(state) && !['PAID','ACTIVE'].includes(state)) return outcome('ambiguous')
  const attempts = await getCashfreePayments(orderId, authorizeProduction)
  if (!Array.isArray(attempts) || attempts.length > 128) return outcome('ambiguous')
  const successful = new Set()
  let uncertain = false
  for (const row of attempts) {
    if (!row || row.order_id !== orderId) return outcome('mismatch')
    if (row.payment_status !== 'SUCCESS') {
      if (!['FAILED','CANCELLED','USER_DROPPED','VOID'].includes(row.payment_status)) uncertain = true
      continue
    }
    const id = row.cf_payment_id
    if (row.payment_currency !== payment.currency || Number(row.payment_amount) !== payment.amount_paise / 100 ||
        !(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
          Number.isSafeInteger(id) && id > 0)) return outcome('mismatch')
    successful.add(String(id))
  }
  if (state === 'ACTIVE' && successful.size) return outcome('ambiguous')
  if (successful.size) return { outcome: 'success', ids: [...successful].sort() }
  if (state === 'PAID' || uncertain || ['paid','refunded'].includes(payment.local_status)) return outcome('ambiguous')
  return outcome(terminal(state) ? state : 'active')
}

async function probe(db, job) {
  if (outsideHistory(job.created_at)) return outcome('history')
  try {
    const authorizeRecovery = async () => !!await verifiedScope(db, job.order_id)
    const order = await getCashfreeOrder(job.order_id, authorizeRecovery)
    return await inspectOrder(job.order_id, job, order, authorizeRecovery)
  } catch (err) {
    return outcome(err.gatewayStatus === 404 ? 'missing' : 'error')
  }
}

export async function reconcileTick(db, limit = 8) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 32) throw new Error('Invalid batch size')
  const scope = await verifiedScope(db)
  if (!scope) throw new Error('Unverified reconciliation target')
  const metrics = { claimed: 0, applied: 0, held: 0, failed: 0, outcomes: {} }
  const deadline = Date.now() + 45000
  while (metrics.claimed < limit && Date.now() < deadline) {
    const { data: job, error } = await bounded(db.rpc('claim_cashfree_probe', scope))
    if (error) throw new Error('Cannot claim reconciliation work')
    if (!job) break
    metrics.claimed++
    const found = await probe(db, job)
    try {
      const completed = await bounded(db.rpc('finish_cashfree_probe', {
        ...scope, p_order: job.order_id, p_generation: job.generation,
        p_outcome: found.outcome, p_ids: found.ids,
      }))
      if (completed.error || !completed.data) throw new Error('Unconfirmed completion')
      metrics.applied += completed.data.applied
      metrics.held += completed.data.held
      metrics.outcomes[found.outcome] = (metrics.outcomes[found.outcome] || 0) + 1
    } catch {
      // Lost acknowledgement, deadlock or stale lease: never issue an
      // unfenced fallback. Expiration returns the work to the fair queue.
      metrics.failed++
    }
  }
  return metrics
}
