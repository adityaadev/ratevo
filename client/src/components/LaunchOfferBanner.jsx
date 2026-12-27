import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'

const OFFER_CODE = 'RATEVO100'
const MAX_WINDOW = 24 * 60 * 60 * 1000
const API_URL = import.meta.env.VITE_API_URL

function confirmedOffer(data, elapsed) {
  if (data?.active !== true || data.code !== OFFER_CODE || data.currency !== 'INR' ||
      data.amountPaise !== 100 || data.regularAmountPaise !== 9900 || data.days !== 30 ||
      !Number.isFinite(Date.parse(data.expiresAt)) ||
      !Number.isFinite(data.remainingMs) || data.remainingMs <= 0 || data.remainingMs > MAX_WINDOW) return null
  // Conservative monotonic clock: no reliance on user-adjustable wall time.
  const remaining = Math.max(0, data.remainingMs - elapsed)
  return remaining ? performance.now() + remaining : null
}

function formatRemaining(ms) {
  const secs = Math.max(0, Math.ceil(ms / 1000))
  const h = String(Math.floor(secs / 3600)).padStart(2, '0')
  const m = String(Math.floor(secs / 60) % 60).padStart(2, '0')
  const s = String(secs % 60).padStart(2, '0')
  return h + ':' + m + ':' + s
}

export default function LaunchOfferBanner({ owner = false }) {
  const location = useLocation()
  const [deadline, setDeadline] = useState(null)
  const [, setTick] = useState(0)

  useEffect(() => {
    let mounted = true, controller, requestId = 0
    const refresh = async () => {
      const id = ++requestId
      controller?.abort()
      const currentController = new AbortController()
      controller = currentController
      const started = performance.now()
      const timeout = setTimeout(() => currentController.abort(), 8000)
      try {
        const response = await fetch(API_URL.replace(/\/$/, '') + '/api/billing/launch-offer', {
          method: 'GET', cache: 'no-store', credentials: 'omit', signal: currentController.signal,
        })
        if (!response.ok) throw new Error('Offer unavailable')
        const data = await response.json()
        if (mounted && requestId === id) setDeadline(confirmedOffer(data, performance.now()-started))
      } catch {
        if (mounted && requestId === id) setDeadline(null)
      } finally { clearTimeout(timeout) }
    }
    const visible = () => { if (document.visibilityState === 'visible') refresh() }
    refresh()
    const poll = setInterval(refresh, 60000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', visible)
    return () => {
      mounted = false; controller?.abort(); clearInterval(poll)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [])
  useEffect(() => {
    if (!deadline) return
    const timer = setInterval(() => {
      if (performance.now() >= deadline) setDeadline(null)
      else setTick(t => t + 1)
    }, 250)
    return () => clearInterval(timer)
  }, [deadline])

  const remaining = deadline ? deadline - performance.now() : 0
  if (remaining <= 0) return null
  const businessId = new URLSearchParams(location.search).get('business_id')
  const link = owner ? '/dashboard/settings?tab=billing' + (businessId ? '&business_id=' + encodeURIComponent(businessId) : '') : '/signup'
  return (
    <aside aria-label="Ratevo launch offer" className="bg-white text-black border-b border-black/10 px-2 sm:px-4">
      <div className="mx-auto max-w-7xl min-w-0 flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 py-1.5 text-[11px] sm:text-sm leading-tight text-center">
        <span className="font-semibold">Launch offer: <span className="line-through text-black/50">₹99</span> ₹1 for 30 days</span>
        <span className="whitespace-nowrap">Code <strong>{OFFER_CODE}</strong></span>
        <span className="tabular-nums whitespace-nowrap text-black/65" aria-label="Time left">⏱ {formatRemaining(remaining)}</span>
        <Link to={link} className="whitespace-nowrap font-bold !text-black underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-black rounded px-1 py-1">Get offer →</Link>
      </div>
    </aside>
  )
}
