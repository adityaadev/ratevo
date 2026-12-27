import QRScanLoader from '../components/QRScanLoader'
import { useState, useEffect } from 'react'
import { useSearchParams, Link } from 'react-router-dom'
import { Button, Logo } from '../components'
import { billingApi } from '../services/api'
import { useAuth } from '../hooks/useAuth'
import { BillingStatusSkeleton } from '../components'

export default function BillingResult() {
  const { isAuthenticated, loading, user } = useAuth()
  const [searchParams] = useSearchParams()
  const orderId = searchParams.get('order_id')
  const businessId = searchParams.get('business_id')

  const [verified, setVerified] = useState(false)
  const [failed, setFailed] = useState(false)
  const [checking, setChecking] = useState(true)
  const [details, setDetails] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    setVerified(false); setDetails(null); setError(null)
    if (loading || !isAuthenticated) return
    const verificationEnabled = import.meta.env.VITE_CASHFREE_RESULT_VERIFICATION_ENABLED === 'true' && ['sandbox','production'].includes(import.meta.env.VITE_CASHFREE_ENV)
    if (!verificationEnabled) {
      setChecking(false); setFailed(true); setError('Online payment verification is not yet available. If you attempted payment, check Billing or contact support before paying again.'); return
    }
    if (!orderId || !businessId || !/^[A-Za-z0-9_-]{3,45}$/.test(orderId)) {
      setChecking(false)
      setFailed(true)
      setError('Missing order ID or business ID')
      return
    }
    setVerified(false)
    setFailed(false)
    setChecking(true)
    return verifyPayment()
  }, [orderId, businessId, loading, isAuthenticated, user?.id])

  const verifyPayment = () => {
    let cancelled = false
    let timer
    let attempts = 0
    const maxAttempts = 15
    const interval = 3000

    const check = async () => {
      try {
        const data = await billingApi.verifyOrder(orderId, businessId)
        if (cancelled) return
        if (data.reconciliation_required === true) {
          setError('Payment received. Your access is under review. Do not pay again. Contact support with your order ID.')
          setFailed(true)
          setChecking(false)
          return
        }
        if (data.verified === true && ['monthly','yearly'].includes(data.plan_id) && typeof data.paid_until === 'string' && Number.isFinite(Date.parse(data.paid_until))) {
          setVerified(true)
          setDetails(data)
          setChecking(false)
          return
        }

        if (['EXPIRED', 'TERMINATED'].includes(data.order_status)) {
          setError('Checkout closed. A payment already started can still arrive. If you attempted payment, check billing or contact support before retrying.')
          setFailed(true)
          setChecking(false)
          return
        }
        attempts++
        if (attempts < maxAttempts) {
          timer = setTimeout(check, interval)
        } else {
          setFailed(true)
          setChecking(false)
          setError('Check billing history before paying again. Contact support if you were charged.')
        }
      } catch (err) {
        if (cancelled) return
        if ([400,401,403,404,409].includes(err.status)) {setFailed(true);setChecking(false);setError('Payment could not be confirmed for this order and business. Check Billing or contact support before paying again.');return}
        attempts++
        if (attempts < maxAttempts) {
          timer = setTimeout(check, interval)
        } else {
          setFailed(true)
          setChecking(false)
          setError('Payment could not be confirmed. Check billing history before paying again or contact support.')
        }
      }
    }

    check()
    return () => { cancelled = true; clearTimeout(timer) }
  }

  if (!loading && !isAuthenticated) {
    return <div className="min-h-[calc(100dvh-3.5rem)] sm:min-h-screen flex items-center justify-center bg-bg px-4"><div className="card p-6 max-w-md w-full text-center"><h2 className="text-xl font-bold text-white">Sign in to check your payment</h2><p className="mt-3 text-sm text-[var(--text-muted)]">No payment status can be confirmed until you sign in to your Ratevo account. Check Billing before attempting payment again.</p><Button asChild width="full" className="mt-6"><Link to="/login">Sign in</Link></Button></div></div>
  }
  if (loading || checking) {
    return (
      <div className="min-h-[calc(100dvh-3.5rem)] sm:min-h-screen flex items-center justify-center bg-bg px-4">
        <div className="card p-5 sm:p-8 max-w-md w-full text-center">
          <QRScanLoader label={null} />
          <h2 className="mt-4 text-xl font-bold text-white">Verifying your payment...</h2>
          <p className="mt-2 text-[var(--text-muted)]">This may take a few moments</p>
          <BillingStatusSkeleton className="mt-8" />
        </div>
      </div>
    )
  }

  if (failed || !verified) {
    return (
      <div className="min-h-[calc(100dvh-3.5rem)] sm:min-h-screen flex items-center justify-center bg-bg px-4">
        <div className="card p-5 sm:p-8 max-w-md w-full text-center">
          <svg className="mx-auto h-16 w-16 text-[var(--error)]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <h2 className="mt-4 text-xl font-semibold text-white">Payment status</h2>
          <p className="mt-2 text-[var(--text-muted)]">{error}</p>
          <div className="mt-6 flex flex-col sm:flex-row gap-3">
            <Button variant="secondary" width="full" asChild>
              <Link to={`/dashboard/settings?tab=billing&business_id=${encodeURIComponent(businessId || "")}`}>Go to Billing</Link>
            </Button>
            <Button variant="primary" width="full" asChild>
              <Link to="/contact">Contact Support</Link>
            </Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-[calc(100dvh-3.5rem)] sm:min-h-screen bg-bg py-5 sm:py-16 px-4">
      <div className="max-w-md mx-auto">
        <div className="card p-5 sm:p-8 text-center">
          <div className="mx-auto w-16 h-16 bg-white/10 rounded-full flex items-center justify-center">
            <svg className="w-8 h-8 text-white" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
              <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
            </svg>
          </div>
          <h2 className="mt-6 text-xl font-bold text-white">Payment Successful!</h2>
          <p className="mt-2 text-[var(--text-muted)]">Cashfree confirmed this payment.</p>

          {details && (
            <div className="mt-8 p-4 bg-white/5 rounded-xl text-left space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-[var(--text-muted)]">Plan</span>
                <span className="font-medium text-white capitalize">{details.plan_id || 'Unknown'}</span>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-[var(--text-muted)]">Status</span>
                <span className="font-medium text-white capitalize">Paid</span>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-[var(--text-muted)]">Valid until</span>
                <span className="font-medium text-white">{details.paid_until ? new Date(details.paid_until).toLocaleDateString() : '—'}</span>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-[var(--text-muted)]">Order ID</span>
                <span className="font-mono text-xs text-white break-all min-w-0 text-right">{orderId}</span>
              </div>
            </div>
          )}

          <div className="mt-8 flex flex-col sm:flex-row gap-3">
            <Button variant="primary" width="full" asChild>
              <Link to={"/dashboard?business_id="+encodeURIComponent(businessId)}>Go to Dashboard</Link>
            </Button>
            <Button variant="secondary" width="full" asChild>
              <Link to={`/dashboard/settings?tab=billing&business_id=${encodeURIComponent(businessId || "")}`}>View Billing</Link>
            </Button>
          </div>

          <p className="mt-6 text-center text-xs text-[var(--text-subtle)]">
            Your payment is recorded in your billing history. A previous verified payment does not automatically renew your plan.
          </p>
        </div>

        <p className="mt-4 text-center text-xs text-[var(--text-subtle)] flex items-center justify-center gap-1.5">
          Powered by <Logo size="sm" standalone /> by Xoiex
        </p>
      </div>
    </div>
  )
}