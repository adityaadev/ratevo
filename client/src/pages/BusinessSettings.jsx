import { useState, useEffect, useRef } from 'react'
import { useAuth } from '../hooks/useAuth'
import { Link, useSearchParams } from 'react-router-dom'
import { businessApi, billingApi } from '../services/api'
import { Button } from '../components'
import { formatDate } from '../utils/helpers'
import { normalizeCheckoutMobile, checkoutPhoneFor, isCheckoutPhoneError } from '../utils/checkoutMobile.mjs'
import { getWhatsAppUrl } from '../config/business'
import { BILLING_CONFIG } from '../config/billing'
import { ProfilePlanPanel, BillingPlanExtras } from '../components/PlanStatusCard'
import { AccountSettingError, displayNameFor, hasEmailPassword, saveDisplayName, changeAccountPassword } from '../services/accountSettings'

export default function BusinessSettings() {
  const { user } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()

  const billingEnabled = import.meta.env.VITE_BILLING_UI_ENABLED === 'true' && import.meta.env.VITE_PAYMENTS_PROVIDER === 'cashfree' && import.meta.env.VITE_CASHFREE_RESULT_VERIFICATION_ENABLED === 'true' && (import.meta.env.VITE_CASHFREE_ENV === 'sandbox' || (import.meta.env.VITE_CASHFREE_ENV === 'production' && import.meta.env.VITE_CASHFREE_PRODUCTION_CHECKOUT_ENABLED === 'true'))
  const paymentsProvider = import.meta.env.VITE_PAYMENTS_PROVIDER || 'manual'

  const tabs = [
    { id: 'account', label: 'Account', icon: UserIcon },
    { id: 'security', label: 'Security', icon: ShieldIcon },
    { id: 'billing', label: 'Billing', icon: CreditCardIcon },
  ]
  const requestedTab = searchParams.get('tab')
  const activeTab = tabs.some((tab) => tab.id === requestedTab) ? requestedTab : 'account'
  const setActiveTab = (tab) => {
    const next = new URLSearchParams(searchParams)
    next.set('tab', tab)
    setSearchParams(next)
  }
  const setBusinessId = (businessId) => {
    const next = new URLSearchParams(searchParams)
    next.set('tab', 'billing')
    next.set('business_id', businessId)
    setSearchParams(next)
  }


  return (
    <div className="max-w-4xl mx-auto">
      <div className="mb-4 sm:mb-8">
        <h1 className="text-heading-lg font-bold text-white">Settings</h1>
        <p className="text-[var(--text-muted)]">Manage your account and preferences</p>
      </div>

      <div className="card">
        <div className="border-b border-[var(--border)]">
          <nav className="grid grid-cols-3 sm:flex -mb-px" aria-label="Settings tabs" role="tablist">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex flex-col sm:flex-row items-center justify-center gap-1.5 sm:gap-2 min-w-0 px-1 sm:px-6 py-3 sm:py-4 text-xs sm:text-sm font-medium border-b-2 transition-colors ${
                  activeTab === tab.id
                    ? 'border-white text-white'
                    : 'border-transparent text-[var(--text-muted)] hover:text-white hover:border-[var(--border)]'
                }`}
                role="tab"
                aria-selected={activeTab === tab.id}
              >
                <tab.icon className="w-5 h-5" />
                {tab.label}
              </button>
            ))}
          </nav>
        </div>

        <div className="p-4 sm:p-6">
          {activeTab === 'account' && <div className="space-y-6"><ProfilePlanPanel requestedBusinessId={searchParams.get('business_id')} /><AccountTab key={user?.id} user={user} /></div>}
          {activeTab === 'security' && <SecurityTab key={user?.id} user={user} />}
          {activeTab === 'billing' && (billingEnabled ? <BillingTab requestedBusinessId={searchParams.get('business_id')} onBusinessChange={setBusinessId} billingEnabled={billingEnabled} paymentsProvider={paymentsProvider} /> : <ReadOnlyBillingTab key={searchParams.get('business_id')||'default'} requestedBusinessId={searchParams.get('business_id')} onBusinessChange={setBusinessId} />)}
        </div>
      </div>
    </div>
  )
}

function ReadOnlyBillingTab({requestedBusinessId,onBusinessChange}) {
  const [selectedPlanId,setSelectedPlanId] = useState('')
  return <div className="space-y-6">
    <ProfilePlanPanel requestedBusinessId={requestedBusinessId} showAction={false} onBusinessChange={onBusinessChange} />
    <section className="card p-4 sm:p-6">
      <fieldset>
        <legend className="text-lg font-semibold text-white mb-2">Choose your plan</legend>
        <p className="text-sm text-[var(--text-muted)] mb-4">Compare monthly and yearly options. Selecting a plan here does not charge you, activate a subscription or change your current access.</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {Object.values(BILLING_CONFIG.plans).map(plan=><PlanOption key={plan.id} plan={plan} selected={selectedPlanId===plan.id} current={false} onChange={setSelectedPlanId}/>)}
        </div>
      </fieldset>
      <p role="status" className="mt-4 text-sm text-[var(--text-muted)]">Online payment is not yet available. Contact support for plan information and activation.</p>
      <Button width="full" className="mt-4" variant="secondary" asChild><Link to="/contact">Contact support</Link></Button>
      <Link className="block mt-3 text-sm underline text-center" to="/pricing">View public pricing</Link>
    </section>
  </div>
}
function AccountTab({ user }) {
  const initial = displayNameFor(user)
  const [name, setName] = useState(initial)
  const [savedName, setSavedName] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState(null)
  const busy = useRef(false)
  const alive = useRef(false)
  useEffect(() => { alive.current=true; return () => { alive.current=false } }, [])
  useEffect(() => { if (!busy.current) {setName(initial);setSavedName(initial)} },[initial])

  const handleSave = async (e) => {
    e.preventDefault()
    if (busy.current || !user?.id || !name.trim() || name.trim()===savedName) return
    busy.current=true;setSaving(true);setMessage(null)
    try {
      const saved=await saveDisplayName(user.id,name)
      const confirmed=displayNameFor(saved)
      if(alive.current){setName(confirmed);setSavedName(confirmed);setMessage({type:'success',text:'Display name saved.'})}
    } catch(err) {
      if(alive.current)setMessage({type:'error',text:err instanceof AccountSettingError ? err.message : 'Display name could not be saved. Please try again.'})
    } finally {
      busy.current=false
      if(alive.current)setSaving(false)
    }
  }
  return (
    <form onSubmit={handleSave} className="space-y-4 sm:space-y-6 max-w-md">
      {message && (
        <div role="status" className={`p-3 rounded-xl text-sm ${
          message.type === 'success'
            ? 'bg-white/5 border border-white/10 text-white'
            : 'bg-[var(--error-bg)] border border-[var(--error-border)] text-[var(--error)]'
        }`}>
        {message.text}
      </div>
      )}

      <div>
        <label htmlFor="email" className="label">Email</label>
        <input
          id="email"
          type="email"
          value={user?.email || ''}
          disabled
          className="input bg-white/5"
        />
        <p className="mt-1 text-sm text-[var(--text-subtle)]">Email cannot be changed</p>
      </div>

      <div>
        <label htmlFor="name" className="label">Display Name</label>
        <input
          id="name"
          type="text"
          value={name}
          onChange={(e) => {setName(e.target.value);setMessage(null)}}
          required maxLength={80} disabled={saving}
          className="input"
          placeholder="Your name"
        />
      </div>

      <Button type="submit" variant="primary" disabled={saving || !user?.id || !name.trim() || name.trim()===savedName}>
        {saving ? 'Saving...' : 'Save Changes'}
      </Button>
    </form>
  )
}

function SecurityTab({user}) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState(null)
  const busy = useRef(false)
  const alive = useRef(false)
  useEffect(() => { alive.current=true; return () => { alive.current=false } }, [])

  const handleSave = async (e) => {
    e.preventDefault()
    if(busy.current || !user?.id || !hasEmailPassword(user))return
    setMessage(null)
    if(newPassword!==confirmPassword){setMessage({type:'error',text:'Passwords do not match.'});return}
    if(!currentPassword || newPassword.length<8 || newPassword.length>128){setMessage({type:'error',text:'Enter your current password and a new password of 8 to 128 characters.'});return}
    busy.current=true;setSaving(true)
    const current=currentPassword, next=newPassword
    // Do not retain typed passwords in the UI after handing off the request.
    setCurrentPassword('');setNewPassword('');setConfirmPassword('')
    try {
      await changeAccountPassword(user.id,current,next)
      if(alive.current)setMessage({type:'success',text:'Password changed. You may need to sign in again.'})
    } catch(err) {
      if(alive.current)setMessage({type:'error',text:err instanceof AccountSettingError ? err.message : 'Password change could not be confirmed. Check your sign-in before retrying.'})
    } finally {
      busy.current=false
      if(alive.current)setSaving(false)
    }
  }

  if(!hasEmailPassword(user))return <div className="space-y-3 max-w-md">
    <h3 className="text-lg font-medium text-white">Password security</h3>
    <p className="text-[var(--text-muted)]">Your account does not use email and password sign-in. If you sign in with Google, manage your password in your Google Account. For help with Ratevo access, contact support.</p>
    <a href="https://myaccount.google.com/security" target="_blank" rel="noopener noreferrer" className="block text-sm underline">Google Account security</a>
    <Link to="/contact" className="block text-sm underline">Contact support</Link>
  </div>
  return (
    <form onSubmit={handleSave} className="space-y-4 sm:space-y-6 max-w-md">
      {message && (
        <div role="status" className={`p-3 rounded-xl text-sm ${
          message.type === 'success'
            ? 'bg-white/5 border border-white/10 text-white'
            : 'bg-[var(--error-bg)] border border-[var(--error-border)] text-[var(--error)]'
        }`}>
        {message.text}
      </div>
      )}
      <div>
        <h3 className="text-lg font-medium text-white mb-4">Change Password</h3>
        <div className="space-y-4">
          <div>
            <label htmlFor="currentPassword" className="label">Current Password</label>
            <input
              id="currentPassword"
              autoComplete="current-password" maxLength={128} disabled={saving}
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="input"
              required
            />
          </div>
          <div>
            <label htmlFor="newPassword" className="label">New Password</label>
            <input
              id="newPassword"
              autoComplete="new-password" maxLength={128} disabled={saving}
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="input"
              minLength={8}
              required
            />
          </div>
          <div>
            <label htmlFor="confirmPassword" className="label">Confirm New Password</label>
            <input
              id="confirmPassword"
              autoComplete="new-password" maxLength={128} disabled={saving}
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="input"
              required
            />
          </div>
        </div>
      </div>

      <Button type="submit" variant="primary" disabled={saving || !currentPassword || !newPassword || !confirmPassword}>
        {saving ? 'Updating...' : 'Update Password'}
      </Button>
    </form>
  )
}

function boundedBillingRequest(request) {
  let timer
  return Promise.race([
    request,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Request timed out')), 45000) }),
  ]).finally(() => clearTimeout(timer))
}

function BillingTab({ requestedBusinessId, onBusinessChange, billingEnabled, paymentsProvider }) {
  const [businesses, setBusinesses] = useState([])
  const [businessesLoading, setBusinessesLoading] = useState(true)
  const [businessError, setBusinessError] = useState(null)
  const [status, setStatus] = useState(null)
  const [payments, setPayments] = useState([])
  const [historyError, setHistoryError] = useState(null)
  const [statusError, setStatusError] = useState(null)
  const [billingLoading, setBillingLoading] = useState(true)
  const [historyLoading, setHistoryLoading] = useState(true)
  const [dataBusinessId, setDataBusinessId] = useState(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [selectedPlanId, setSelectedPlanId] = useState(null)
  const [creatingOrder, setCreatingOrder] = useState(null)
  const orderInFlight = useRef(false)
  const cancelInFlight = useRef(false)
  const cancelSequence = useRef(0)
  const [cancellingOrder, setCancellingOrder] = useState(null)
  const [cancelNotice, setCancelNotice] = useState(null)
  const { user } = useAuth()
  const [couponCode, setCouponCode] = useState('')
  const [couponQuote, setCouponQuote] = useState(null)
  const [couponLoading, setCouponLoading] = useState(false)
  const [couponError, setCouponError] = useState(null)
  const couponRequest = useRef(0)
  const [message, setMessage] = useState(null)
  const business = requestedBusinessId ? businesses.find((item) => item.id === requestedBusinessId) : businesses[0]
  const businessId = business?.id
  const [phoneDraft, setPhoneDraft] = useState('')
  const [phoneNotice, setPhoneNotice] = useState(null)
  const [savingPhone, setSavingPhone] = useState(false)
  const [phoneRejectedFor, setPhoneRejectedFor] = useState(null)
  const phoneInFlight = useRef(false)
  const needsPhone = !checkoutPhoneFor(business, user) || phoneRejectedFor === businessId
  useEffect(() => {
    setPhoneDraft('')
    setPhoneNotice(null)
    setPhoneRejectedFor(null)
  }, [businessId])
  const configuredMode = import.meta.env.VITE_CASHFREE_ENV
  const modeAllowed = configuredMode === 'sandbox' || (configuredMode === 'production' && import.meta.env.VITE_CASHFREE_PRODUCTION_CHECKOUT_ENABLED === 'true')
  const legacyDates = status?.business_id === businessId && status?.trial_ends_at === null && status?.paid_until === null
  const currentScope = useRef(null)
  currentScope.current = businessId
  useEffect(() => () => { currentScope.current = null }, [])
  useEffect(() => {
    cancelSequence.current += 1
    setCancelNotice(null)
  }, [businessId])
  const showPayButtons = !billingLoading && !statusError && dataBusinessId === businessId && billingEnabled && paymentsProvider === 'cashfree' && modeAllowed &&
    status?.business_id === businessId && status?.checkout_enabled === true && status?.checkout_mode === configuredMode
  const cancellingCheckout = !!cancellingOrder
  const canCancelPayment = (payment) => !historyLoading && !historyError && dataBusinessId === businessId &&
    !!businessId && !!user?.id && payment.business_id === businessId && payment.owner_id === user.id &&
    payment.status === 'pending' && !payment.review_reason && !payment.cashfree_payment_id && !payment.paid_at &&
    typeof payment.cashfree_order_id === 'string' && /^[A-Za-z0-9_-]{3,45}$/.test(payment.cashfree_order_id)
  const incompatible = planId => Date.parse(status?.paid_until) > Date.now() && status?.subscription_plan !== planId
  const resetCoupon = (code = '') => {
    couponRequest.current += 1
    setCouponCode(code)
    setCouponQuote(null)
    setCouponError(null)
    setCouponLoading(false)
  }
  const couponEntered = selectedPlanId === 'monthly' && couponCode.length > 0
  const currentQuote = couponEntered && couponQuote && showPayButtons &&
    couponQuote.code === couponCode.trim() && couponQuote.business_id === businessId &&
    couponQuote.paidUntil === status?.paid_until && Date.parse(couponQuote.expires_at) > Date.now()
    ? couponQuote : null
  const couponBlocksPayment = couponEntered && (!currentQuote || couponLoading)
  const choosePlan = (planId) => {
    if (selectedPlanId !== planId) resetCoupon()
    setSelectedPlanId(planId)
  }

  useEffect(() => {
    if (!couponQuote) return
    const expire = () => {
      if (Date.parse(couponQuote.expires_at) <= Date.now()) {
        setCouponQuote(null)
        setCouponError('Coupon quote expired. Apply the code again before paying.')
      }
    }
    expire()
    const timer = setInterval(expire, 1000)
    return () => clearInterval(timer)
  }, [couponQuote])

  const launchCouponMessage = err => err?.status === 409 ? ({
    LAUNCH_COUPON_EXPIRED: 'The 24-hour launch offer has expired.',
    LAUNCH_COUPON_USED: 'This offer has already been redeemed by this account or business.',
  })[err?.code] : null

  const applyCoupon = async () => {
    const code = couponCode.trim()
    if (!code || code.length > 128 || selectedPlanId !== 'monthly' || !showPayButtons ||
        !businessId || couponLoading || orderInFlight.current || cancelInFlight.current || incompatible('monthly')) return
    const requestId = ++couponRequest.current
    const paidUntil = status.paid_until
    setCouponQuote(null)
    setCouponError(null)
    setCouponLoading(true)
    try {
      const quote = await boundedBillingRequest(billingApi.quoteCoupon(businessId, code))
      if (couponRequest.current !== requestId || currentScope.current !== businessId) return
      const expires = typeof quote?.expires_at === 'string' ? Date.parse(quote.expires_at) : NaN
      if (!quote || quote.business_id !== businessId || quote.plan_id !== 'monthly' ||
          quote.amount_paise !== 100 || quote.currency !== 'INR' || quote.checkout_mode !== configuredMode ||
          !['eligible', 'pending'].includes(quote.coupon_state) || !Number.isFinite(expires) || expires <= Date.now()) {
        throw new Error('Coupon quote could not be confirmed')
      }
      setCouponQuote({ ...quote, code, paidUntil })
    } catch (err) {
      if (couponRequest.current === requestId && currentScope.current === businessId) {
        setCouponError(err?.code === 'PENDING_CHECKOUT' && err.status === 409
          ? 'A previous checkout is still open. Continue it or wait until it closes or expires before applying a coupon.'
          : launchCouponMessage(err) || 'Coupon unavailable, invalid, used, or expired. Check the code before trying again.')
      }
    } finally {
      if (couponRequest.current === requestId && currentScope.current === businessId) setCouponLoading(false)
    }
  }

  useEffect(() => {
    let active = true
    setBusinessesLoading(true)
    setBusinessError(null)
    boundedBillingRequest(businessApi.getAll())
      .then((items) => {
        if (!active) return
        if (!Array.isArray(items)) throw new Error('Invalid business response')
        setBusinesses(items)
      })
      .catch(() => {
        if (!active) return
        setBusinesses([])
        setBusinessError('Could not load your businesses.')
      })
      .finally(() => { if (active) setBusinessesLoading(false) })
    return () => { active = false }
  }, [reloadKey])

  useEffect(() => {
    let active = true
    setMessage(null)
    setSelectedPlanId(null)
    resetCoupon()
    setStatus(null)
    setPayments([])
    setHistoryError(null)
    setStatusError(null)
    setDataBusinessId(null)
    if (!businessId) {
      setBillingLoading(false)
      setHistoryLoading(false)
      return () => { active = false }
    }
    setDataBusinessId(businessId)
    setBillingLoading(true)
    setHistoryLoading(true)
    boundedBillingRequest(billingApi.getStatus(businessId))
      .then((value) => {
        if (!active) return
        if (!value || value.business_id !== businessId) throw new Error('Invalid billing response')
        setStatus(value)
      })
      .catch(() => { if (active) setStatusError('Billing status is unavailable.') })
      .finally(() => { if (active) setBillingLoading(false) })
    boundedBillingRequest(billingApi.getPayments(businessId))
      .then((value) => {
        if (!active) return
        if (!Array.isArray(value?.payments)) throw new Error('Invalid payment history response')
        setPayments(value.payments)
      })
      .catch(() => { if (active) setHistoryError('Payment history is unavailable.') })
      .finally(() => { if (active) setHistoryLoading(false) })
    return () => { active = false }
  }, [businessId, reloadKey])

  const handleCancelOrder = async (payment) => {
    if (!canCancelPayment(payment) || cancelInFlight.current || orderInFlight.current || couponLoading ||
        !payments.some((item) => item.id === payment.id && item.cashfree_order_id === payment.cashfree_order_id && canCancelPayment(item))) return
    const orderId = payment.cashfree_order_id
    if (!window.confirm('Cancel this unpaid checkout? If payment has already started or its status is uncertain, the checkout will stay open until it can be verified. No money will be refunded or charged by this action.')) return
    if (currentScope.current !== businessId || cancelInFlight.current || orderInFlight.current) return
    const requestId = ++cancelSequence.current
    cancelInFlight.current = true
    setCancellingOrder(orderId)
    setCancelNotice(null)
    resetCoupon(couponCode)
    try {
      const response = await boundedBillingRequest(billingApi.cancelOrder(businessId, orderId))
      if (currentScope.current !== businessId || cancelSequence.current !== requestId) return
      if (!response || response.business_id !== businessId || response.order_id !== orderId ||
          !['closed', 'paid', 'pending', 'review'].includes(response.outcome)) {
        throw new Error('Invalid cancellation response')
      }
      const notices = {
        closed: 'Checkout closed. Choose a plan and reapply your coupon if needed.',
        paid: 'Payment was already received and verified. Check your updated plan and payment history.',
        pending: 'Checkout is still pending. Cancellation has not been confirmed. Check its status before paying again.',
        review: 'Checkout requires payment review. Cancellation has not been confirmed. Contact support before paying again.',
      }
      setCancelNotice({ businessId, text: notices[response.outcome], type: ['closed', 'paid'].includes(response.outcome) ? 'success' : 'info' })
      setReloadKey((value) => value + 1)
    } catch {
      if (currentScope.current === businessId && cancelSequence.current === requestId) {
        setCancelNotice({ businessId, type: 'error', text: 'Cancellation could not be confirmed. Check your payment history before trying again.' })
        setReloadKey((value) => value + 1)
      }
    } finally {
      cancelInFlight.current = false
      setCancellingOrder(null)
    }
  }

  const saveCheckoutPhone = async () => {
    const mobile = normalizeCheckoutMobile(phoneDraft)
    if (!businessId || !showPayButtons || !mobile || phoneInFlight.current || orderInFlight.current || cancelInFlight.current) return
    phoneInFlight.current = true
    setSavingPhone(true)
    setPhoneNotice(null)
    try {
      const saved = await boundedBillingRequest(businessApi.update(businessId, { phone: mobile }))
      if (currentScope.current !== businessId) return
      if (saved?.id !== businessId || normalizeCheckoutMobile(saved.phone) !== mobile) throw new Error('Phone save not confirmed')
      setBusinesses(items => items.map(item => item.id === businessId ? { ...item, phone: saved.phone } : item))
      setPhoneRejectedFor(null)
      setPhoneDraft('')
      setMessage(null)
      setPhoneNotice({ type: 'success', text: 'Mobile number saved. You can now continue to payment.' })
    } catch {
      if (currentScope.current === businessId) setPhoneNotice({ type: 'error', text: 'Mobile number could not be saved. Please try again.' })
    } finally {
      phoneInFlight.current = false
      setSavingPhone(false)
    }
  }
  const handleCreateOrder = async (planId) => {
    if (!showPayButtons || !businessId || planId !== selectedPlanId || !['monthly', 'yearly'].includes(planId) || incompatible(planId) ||
        (status.paid_until !== null && (typeof status.paid_until !== 'string' || !Number.isFinite(Date.parse(status.paid_until)))) ||
        orderInFlight.current || cancelInFlight.current || phoneInFlight.current || needsPhone || billingLoading || statusError || dataBusinessId !== businessId ||
        couponBlocksPayment || (couponEntered && (!currentQuote || Date.parse(currentQuote.expires_at) <= Date.now()))) return
    const coupon = couponEntered ? currentQuote?.code : undefined
    const expectedAmount = coupon ? currentQuote.amount_paise : BILLING_CONFIG.plans[planId].amountPaise
    orderInFlight.current = true
    setCreatingOrder(planId)
    setMessage(null)
    try {
      const res = await boundedBillingRequest(billingApi.createOrder(businessId, planId, status.paid_until, coupon))
      if (currentScope.current !== businessId || !res?.payment_session_id || res.checkout_mode !== configuredMode || !res.order_id ||
          (coupon ? res.amount_paise !== expectedAmount : ('amount_paise' in res && res.amount_paise !== expectedAmount))) {
        throw new Error('Checkout is unavailable. Refresh billing before paying again.')
      }
      await boundedBillingRequest(loadCashfreeSDK())
      if (currentScope.current !== businessId) return
      const cashfree = window.Cashfree({ mode: res.checkout_mode })
      const result = await cashfree.checkout({ paymentSessionId: res.payment_session_id, redirectTarget: '_self' })
      if (result?.error) throw new Error('Checkout could not open. Check billing before paying again.')
    } catch (err) {
      // Avoid logging order/session details.
      if (currentScope.current === businessId) {
        if (isCheckoutPhoneError(err)) {
          setPhoneRejectedFor(businessId)
          setPhoneNotice({ type: 'error', text: 'Cashfree requires a valid Indian mobile number. Save it below to continue.' })
        } else if (coupon && err?.code === 'PENDING_CHECKOUT' && err.status === 409) {
          setCouponQuote(null)
          setCouponError('A previous checkout is still open. Continue it or wait until it closes or expires before applying a coupon.')
        } else if (coupon && launchCouponMessage(err)) {
          setCouponQuote(null)
          setCouponError(launchCouponMessage(err))
        } else setMessage({ type: 'error', text: 'Checkout is unavailable. Check billing before paying again.' })
      }
    } finally {
      orderInFlight.current = false
      setCreatingOrder(null)
    }
  }

  const loadCashfreeSDK = () => {
    return new Promise((resolve, reject) => {
      if (typeof window.Cashfree === 'function') {
        resolve()
        return
      }
      const script = document.createElement('script')
      script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js'
      script.onload = () => typeof window.Cashfree === 'function' ? resolve() : reject(new Error('Checkout SDK is unavailable'))
      script.onerror = () => { script.remove(); reject(new Error('Failed to load Cashfree SDK')) }
      document.head.appendChild(script)
    })
  }

  if (businessesLoading) {
    return <div className="flex items-center justify-center h-32" role="status">Loading businesses…</div>
  }
  if (businessError) {
    return <div className="text-center py-12" role="alert"><p className="text-white mb-4">{businessError}</p><Button variant="secondary" onClick={() => setReloadKey((value) => value + 1)}>Retry</Button></div>
  }
  if (!businessId && businesses.length > 0) {
    return (
      <div className="space-y-4">
        <p className="text-[var(--text-muted)]" role="alert">The requested business is not available for this account. Choose one of your businesses.</p>
        <label htmlFor="billing-business" className="label">Billing business</label>
        <select id="billing-business" value="" onChange={(event) => onBusinessChange(event.target.value)} className="input">
          <option value="" disabled>Choose a business</option>
          {businesses.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </div>
    )
  }
  if (!businessId) {
    return (
      <div className="text-center py-16">
        <h3 className="mt-4 text-lg font-medium text-white">No business selected</h3>
        <p className="mt-2 text-[var(--text-muted)]">Create a business to manage billing</p>
        <Button variant="primary" className="mt-4" asChild><Link to="/dashboard/business">Create Business</Link></Button>
      </div>
    )
  }
  const isBillingLoading = billingLoading || dataBusinessId !== businessId
  const isHistoryLoading = historyLoading || dataBusinessId !== businessId
  const plan = BILLING_CONFIG.plans[selectedPlanId]
  const currentPlan = !isBillingLoading && BILLING_CONFIG.plans[status?.subscription_plan]
  const selectedIsCurrent = !legacyDates && currentPlan?.id === selectedPlanId && status?.is_active
  const interval = selectedPlanId === 'yearly' ? 'year' : 'month'

  return (
    <div className="space-y-6">
      <div>
        <label htmlFor="billing-business" className="label">Billing business</label>
        <select id="billing-business" value={businessId} onChange={(event) => { resetCoupon(); onBusinessChange(event.target.value) }} disabled={!!creatingOrder || cancellingCheckout || savingPhone} className="input">
          {businesses.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </div>
      {message && <div className="p-4 rounded-xl text-sm bg-[var(--error-bg)] border border-[var(--error-border)] text-[var(--error)]" role="alert">{message.text}</div>}
      {cancelNotice?.businessId === businessId && <div className={`p-4 rounded-xl text-sm border ${cancelNotice.type === 'error' ? 'bg-[var(--error-bg)] border-[var(--error-border)] text-[var(--error)]' : 'bg-white/5 border-[var(--border)] text-white'}`} role={cancelNotice.type === 'error' ? 'alert' : 'status'}>{cancelNotice.text}</div>}
      <div className="card p-4 sm:p-6">
        <h3 className="text-lg font-semibold text-white mb-4">Current Plan</h3>
        {isBillingLoading ? (
          <p role="status" className="text-[var(--text-muted)]">Loading billing status…</p>
        ) : statusError ? (
          <div role="alert"><p className="text-[var(--text-muted)] mb-4">{statusError}</p><Button variant="secondary" onClick={() => setReloadKey((value) => value + 1)}>Retry billing</Button></div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2 space-y-3">
              {legacyDates && <p role="status" className="text-sm text-[var(--text-muted)]">This business has no configured trial or paid expiry. Your existing access is unchanged. {showPayButtons ? 'You can choose a paid plan; access timing updates only after verified payment.' : 'Online checkout must be confirmed before you can purchase a plan.'}</p>}
              {status && <BillingPlanExtras status={status} business={business}/>}
            </div>
            {currentPlan && !legacyDates && <div className="text-center md:text-left"><div className="text-3xl font-bold text-white mono">₹{currentPlan.amountDisplay}</div><div className="text-sm text-[var(--text-muted)]">{currentPlan.id === 'yearly' ? '/year' : '/month'}</div></div>}
          </div>
        )}
      </div>
      <div className="card p-4 sm:p-6">
        <fieldset disabled={!!creatingOrder || cancellingCheckout}>
          <legend className="text-lg font-semibold text-white mb-2">Choose your plan</legend>
          <p className="text-[var(--text-muted)] mb-6">Choose a fixed-term plan for this business: 30 days or 365 days. One-time payment, no automatic renewal.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {Object.values(BILLING_CONFIG.plans).map((option) => <PlanOption key={option.id} plan={option} selected={selectedPlanId === option.id} current={!legacyDates && !isBillingLoading && !statusError && status?.subscription_plan === option.id && status?.is_active} onChange={choosePlan} />)}
          </div>
        </fieldset>
        {showPayButtons && selectedPlanId && (needsPhone || phoneNotice) && <div className="mt-5 space-y-2">
          {needsPhone && (
            <div className="rounded-xl border border-[var(--border)] p-3 space-y-2 bg-white/5">
              <label htmlFor="checkout-mobile" className="label">Mobile number for payment</label>
              <p id="checkout-mobile-help" className="text-sm text-[var(--text-muted)]">Cashfree requires a valid Indian mobile number. Save your business mobile number to continue. No payment will be made yet.</p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input id="checkout-mobile" type="tel" inputMode="tel" autoComplete="tel" maxLength={30}
                  aria-describedby="checkout-mobile-help" className="input min-w-0 flex-1"
                  placeholder="10-digit mobile number" value={phoneDraft} disabled={savingPhone || !!creatingOrder || cancellingCheckout}
                  onChange={e => { setPhoneDraft(e.target.value); setPhoneNotice(null) }} />
                <Button type="button" variant="secondary" disabled={!normalizeCheckoutMobile(phoneDraft) || savingPhone || !!creatingOrder || cancellingCheckout} onClick={saveCheckoutPhone}>{savingPhone ? 'Saving…' : 'Save number'}</Button>
              </div>
            </div>
          )}
          {phoneNotice && <p role={phoneNotice.type === 'error' ? 'alert' : 'status'} className={phoneNotice.type === 'error' ? 'text-sm text-[var(--error)]' : 'text-sm text-white'}>{phoneNotice.text}</p>}
        </div>}
        {showPayButtons && selectedPlanId === 'monthly' && (
          <div className="mt-5 pt-4 border-t border-[var(--border)] space-y-2">
            <label htmlFor="billing-coupon" className="label">Coupon code (optional)</label>
            <div className="flex items-center gap-2">
              <input
                id="billing-coupon"
                type="text"
                value={couponCode}
                onChange={(event) => resetCoupon(event.target.value)}
                maxLength={128}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                disabled={!!creatingOrder || cancellingCheckout}
                className="input min-w-0 flex-1"
                placeholder="Enter code"
              />
              <Button variant="secondary" disabled={!couponCode.trim() || couponLoading || !!creatingOrder || cancellingCheckout || incompatible('monthly')} onClick={applyCoupon}>{couponLoading ? 'Checking…' : 'Apply'}</Button>
            </div>
            {!!couponCode && <button type="button" className="text-sm text-[var(--text-muted)] underline min-h-[44px]" disabled={!!creatingOrder || cancellingCheckout} onClick={() => resetCoupon()}>Remove coupon</button>}
            {couponError && <p className="text-sm text-[var(--error)]" role="alert">{couponError}</p>}
            {currentQuote && <div role="status" className="rounded-xl border border-[var(--border)] p-3 bg-white/5 text-sm">
              <p className="font-semibold text-white">Coupon applied: <span className="line-through text-[var(--text-muted)]">₹99</span> → ₹{currentQuote.amount_paise / 100}</p>
              <p className="mt-1 text-[var(--text-muted)]">One-time payment for 30 days. Access starts or extends only after verified payment.</p>
              {/^RATEVO100$/i.test(currentQuote.code) && <p className="mt-2 text-[var(--text-muted)]">{currentQuote.coupon_state === "pending" ? "Your original launch checkout is reserved. Continue before " : "Limited launch offer. Claim before "}{new Date(currentQuote.expires_at).toLocaleString()}.</p>}
            </div>}
          </div>
        )}
        <div className="mt-6 space-y-3">
          {!showPayButtons && <p className="text-sm text-[var(--text-muted)]">{isBillingLoading ? 'Checking online checkout availability.' : statusError || typeof status?.checkout_enabled !== 'boolean' ? 'Online checkout availability could not be confirmed.' : 'Online checkout is not enabled for this business.'} Contact support for plan information. Choosing a plan does not charge you or activate a subscription.</p>}
          {showPayButtons ? (
            <Button width="full" disabled={!plan || needsPhone || savingPhone || couponBlocksPayment || incompatible(selectedPlanId) || !!creatingOrder || cancellingCheckout || isBillingLoading || !!statusError || (status?.paid_until !== null && (typeof status?.paid_until !== 'string' || !Number.isFinite(Date.parse(status.paid_until))))} onClick={() => handleCreateOrder(selectedPlanId)}>{creatingOrder ? 'Opening checkout…' : plan && needsPhone ? 'Save mobile number to continue' : couponBlocksPayment ? 'Apply coupon before paying' : currentQuote ? `Pay ₹${currentQuote.amount_paise / 100} for 30 days` : plan ? `Pay ₹${plan.amountDisplay}/${interval}` : 'Choose a plan first'}</Button>
          ) : (
            <Button width="full" disabled={!plan || selectedIsCurrent || isBillingLoading} asChild><a href={plan && !selectedIsCurrent ? getWhatsAppUrl(`Hi, I'd like to request activation of the ${plan.name} plan (₹${plan.amountDisplay}/${interval}) for ${business.name}.`) : '#'} target="_blank" rel="noopener noreferrer">{plan ? 'Contact support on WhatsApp' : 'Choose a plan first'}</a></Button>
          )}
          {showPayButtons && selectedPlanId && incompatible(selectedPlanId) && <p className="text-sm text-[var(--text-muted)]">You can renew your current plan. Choose another after paid access ends.</p>}
          {selectedIsCurrent && <p className="text-sm text-[var(--text-muted)]">This is your current active plan.</p>}
        </div>
      </div>
      <div className="card">
        <div className="p-4 sm:p-6 border-b border-[var(--border)]"><h3 className="text-lg font-semibold text-white">Payment History</h3></div>
        <div className="divide-y divide-[var(--border)]">
          {isHistoryLoading ? <div className="p-4 sm:p-6 text-center text-[var(--text-muted)]" role="status">Loading payment history…</div>
            : historyError ? <div className="p-4 sm:p-6 text-center text-[var(--text-muted)]" role="alert">{historyError}</div>
            : payments.length === 0 ? <div className="p-4 sm:p-6 text-center text-[var(--text-muted)]">No payments yet</div>
            : payments.map((payment) => <PaymentHistoryItem key={payment.id} payment={payment}
                onCancel={canCancelPayment(payment) ? () => handleCancelOrder(payment) : null}
                cancelDisabled={!!creatingOrder || couponLoading || cancellingCheckout}
                cancelling={cancellingOrder === payment.cashfree_order_id} />)}
        </div>
      </div>
    </div>
  )
}

function PlanOption({ plan, selected, current, onChange }) {
  const interval = plan.id === 'yearly' ? 'year' : 'month'
  return (
    <label className={`flex items-start gap-3 p-4 sm:p-5 rounded-xl border-2 cursor-pointer transition-colors ${selected ? 'border-white bg-white/10' : 'border-[var(--border)] hover:border-white/50'}`}>
      <input type="radio" name="billing-plan" value={plan.id} checked={selected} onChange={() => onChange(plan.id)} className="mt-1 accent-white" />
      <span className="flex-1 min-w-0">
        <span className="block font-semibold text-white">{plan.name} {current ? '(Current plan)' : ''}</span>
        <span className="block mt-2 text-2xl font-bold text-white">₹{plan.amountDisplay}<span className="text-sm text-[var(--text-muted)] font-normal">/{interval}</span></span>
        {plan.regularPriceDisplay && <span className="block mt-1 text-sm text-[var(--text-subtle)] line-through">Regular: ₹{plan.regularPriceDisplay}/{interval}</span>}
        {plan.id === 'yearly' && <span className="block mt-1 text-sm text-[var(--text-muted)]">Billed yearly</span>}
      </span>
    </label>
  )
}

function PaymentHistoryItem({ payment, onCancel, cancelDisabled, cancelling }) {
  const statusColors = {
    paid: 'text-green-400',
    pending: 'text-yellow-400',
    failed: 'text-red-400',
    refunded: 'text-[var(--text-muted)]',
  }
  const statusLabels = {
    paid: 'Paid',
    pending: 'Pending',
    failed: payment.close_reason === 'TERMINATED' ? 'Cancelled' : payment.close_reason === 'EXPIRED' ? 'Expired' : 'Failed',
    refunded: 'Refunded',
  }

  return (
    <div className="p-4 hover:bg-white/5 transition-colors duration-fast">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 sm:gap-4">
          <div className="p-2 bg-white/5 rounded-lg">
            <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
            </svg>
          </div>
          <div>
            <p className="font-medium text-white capitalize">{payment.plan_id}</p>
            <p className="text-sm text-[var(--text-muted)]">
              ₹{(payment.amount_paise / 100).toFixed(0)} • {formatDate(payment.created_at)}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:gap-4">
          <span className={`text-sm font-medium ${statusColors[payment.status] || 'text-white'}`}>
            {statusLabels[payment.status] || payment.status}
          </span>
          {payment.payment_method_label && (
            <span className="text-xs text-[var(--text-subtle)] px-2 py-1 bg-white/5 rounded">
              {payment.payment_method_label}
            </span>
          )}
          {payment.review_reason && <span className="text-xs text-[var(--text-muted)]">Payment under review</span>}
          {payment.paid_at && (
            <span className="text-xs text-[var(--text-subtle)]">
              Paid {formatDate(payment.paid_at)}
            </span>
          )}
        </div>
      </div>
      {onCancel && <Button className="mt-3" variant="danger" size="sm" width="full" disabled={cancelDisabled} loading={cancelling} onClick={onCancel}>{cancelling ? 'Checking checkout…' : 'Cancel checkout'}</Button>}
    </div>
  )
}

function UserIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
}
function ShieldIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
}
function CreditCardIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" /></svg>
}