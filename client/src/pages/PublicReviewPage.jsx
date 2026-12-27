import QRScanLoader from '../components/QRScanLoader'
import { useState, useEffect, useRef } from 'react'
import { Link, useParams, useNavigate } from 'react-router-dom'
import { reviewApi, businessApi } from '../services/api'
import { trackEvent } from '../utils/analytics'
import { getReviewGenerationErrorMessage, cn } from '../utils/helpers'
import { Button, Logo } from '../components'
import { rememberReviewDraft } from '../utils/reviewDraftHandoff'

const FEEDBACK_OPTIONS = [
  { id: 'helpful_staff', label: 'Helpful staff', icon: UsersIcon },
  { id: 'rude_staff', label: 'Rude staff', icon: FrownIcon },
  { id: 'clean_environment', label: 'Clean environment', icon: SparklesIcon },
  { id: 'unclean', label: 'Unclean', icon: TrashIcon },
  { id: 'fast_service', label: 'Fast service', icon: BoltIcon },
  { id: 'long_wait', label: 'Long waiting time', icon: ClockIcon },
  { id: 'clear_communication', label: 'Clear communication', icon: ChatIcon },
  { id: 'poor_communication', label: 'Poor communication', icon: XCircleIcon },
  { id: 'good_service', label: 'Good service', icon: CheckIcon },
  { id: 'expensive', label: 'Too expensive', icon: DollarIcon },
  { id: 'friendly_staff', label: 'Friendly staff', icon: HeartIcon },
  { id: 'good_experience', label: 'Good experience', icon: StarIcon },
]

export default function PublicReviewPage() {
  const { businessSlug } = useParams()
  const navigate = useNavigate()
  const [business, setBusiness] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [actionError, setActionError] = useState(null)
  const [step, setStep] = useState('rating')
  const [rating, setRating] = useState(0)
  const [selectedFeedback, setSelectedFeedback] = useState([])
  const [customerText, setCustomerText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [sessionId, setSessionId] = useState(null)
  const busy = useRef(false)
  const stepContent = useRef(null)
  const previousStep = useRef(step)
  const hasDetails = selectedFeedback.length > 0 || customerText.trim().length > 0

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    setBusiness(null)
    setStep('rating')
    setRating(0)
    setSelectedFeedback([])
    setCustomerText('')
    setSessionId(null)
    setActionError(null)
    businessApi.getPublic(businessSlug).then(data => {
      if (!active) return
      setBusiness(data)
      trackEvent('qr_scan', { businessSlug, business_id: data.id })
    }).catch(err => { if (active) setError(err.message) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [businessSlug])

  useEffect(() => {
    if (previousStep.current !== step) {
      previousStep.current = step
      window.scrollTo(0, 0)
      stepContent.current?.querySelector('h2')?.focus({ preventScroll: true })
    }
  }, [step])

  const handleRatingSelect = (stars) => {
    setRating(stars)
    setActionError(null)
    setStep('feedback')
  }

  const toggleFeedback = (id) => setSelectedFeedback(prev =>
    prev.includes(id) ? prev.filter(f => f !== id) : [...prev, id])

  const handleGenerateReview = async (e) => {
    e.preventDefault()
    if (!rating || !hasDetails || busy.current) return
    busy.current = true
    setSubmitting(true)
    setStep('generating')
    setActionError(null)
    let id = sessionId
    const feedback = { rating, selected_feedback: selectedFeedback, customer_text: customerText.trim() }
    try {
      if (!id) {
        const data = await reviewApi.start(businessSlug, feedback)
        id = data.session_id
        if (!id) throw new Error('Unable to start the review. Please try again.')
        setSessionId(id)
        trackEvent('feedback_submitted', { businessSlug, business_id: business?.id, sessionId: id })
      }
      const data = await reviewApi.generate(id, feedback)
      if (typeof data.generated_review !== 'string' || !data.generated_review.trim()) throw new Error('A draft could not be generated')
      rememberReviewDraft({ businessSlug, sessionId: id, business, feedback, draft: data.generated_review })
      trackEvent('review_generated', { businessSlug, business_id: business?.id, sessionId: id })
      navigate('/r/' + businessSlug + '/result?session=' + encodeURIComponent(id))
    } catch (err) {
      setActionError(getReviewGenerationErrorMessage(err.status))
      setStep('feedback')
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  if (loading) return <ReviewCentered><QRScanLoader label="Loading review page" /></ReviewCentered>

  if (error || !business) return (
    <ReviewCentered>
      <div className="card p-5 max-w-md w-full text-center">
        <h2 className="text-xl font-semibold text-white">Business Not Found</h2>
        <p className="mt-2 text-sm text-[var(--text-muted)]">This review link may be invalid or temporarily unavailable.</p>
        <Button onClick={() => window.location.reload()} variant="secondary" width="full" className="mt-4">Try again</Button>
      </div>
    </ReviewCentered>
  )

  if (step === 'generating') return (
    <main className="min-h-[100dvh] bg-bg relative flex items-center justify-center px-4">
      <div className="absolute inset-0 flex items-center justify-center pointer-events-none"><QRScanLoader label={null} /></div>
      <div className="absolute inset-x-4 top-[calc(50%+46px)] mx-auto text-center max-w-sm" aria-live="polite">

        <h2 className="text-lg font-bold text-white">Drafting your review…</h2>
        <p className="mt-1 text-sm text-[var(--text-muted)]">Using only your feedback.</p>
        {business.google_review_url && <a className="mt-3 inline-flex min-h-[44px] items-center text-sm underline underline-offset-2" href={business.google_review_url} target="_blank" rel="noopener noreferrer">Write directly on Google</a>}
      </div>
    </main>
  )

  const centered = step !== 'feedback'
  return (
    <main className={cn('min-h-[100dvh] bg-bg flex flex-col px-3 sm:px-5 py-4 sm:py-6', centered ? 'justify-center' : 'justify-start sm:justify-center')} style={{paddingTop:'max(1rem,env(safe-area-inset-top))',paddingBottom:'max(1rem,env(safe-area-inset-bottom))'}}>
      <div className="w-full max-w-md mx-auto">
        <section className="card">
          <header className="flex items-center gap-2.5 px-3.5 sm:px-5 py-3 border-b border-[var(--border)]">
            <div className="w-9 h-9 shrink-0 bg-white/5 rounded-lg flex items-center justify-center"><BuildingIcon className="w-5 h-5 text-white" /></div>
            <div className="min-w-0"><h1 className="font-semibold text-white leading-tight break-words">{business.name}</h1><p className="text-xs text-[var(--text-muted)] break-words">{business.category}</p></div>
          </header>
          <div className="p-3.5 sm:p-5" ref={stepContent}>
            {step === 'rating' && <RatingStep rating={rating} onSelect={handleRatingSelect} businessName={business.name} />}
            {step === 'feedback' && <FeedbackStep
              rating={rating} selectedFeedback={selectedFeedback} onToggle={toggleFeedback}
              customerText={customerText} onChange={setCustomerText} onSubmit={handleGenerateReview}
              onBack={sessionId ? null : () => setStep('rating')} error={actionError}
              submitting={submitting} hasDetails={hasDetails} googleUrl={business.google_review_url}
            />}
            
            {step === 'rating' && business.google_review_url && (
              <div className="mt-3 pt-3 border-t border-[var(--border)] text-center">
                <Button asChild variant="secondary" width="full" className="min-h-[44px]">
                  <a href={business.google_review_url} target="_blank" rel="noopener noreferrer">Write directly on Google</a>
                </Button>
                {step === 'rating' && <p className="mt-2 text-xs text-[var(--text-muted)]">Any honest experience is welcome. AI is optional.</p>}
              </div>
            )}
          </div>
        </section>
        <ReviewBrandFooter />
      </div>
    </main>
  )
}

function ReviewCentered({ children }) {
  return <main className="min-h-[100dvh] bg-bg flex items-center justify-center p-4">{children}</main>
}
function ReviewBrandFooter() {
  return <footer className="mt-3 text-center text-xs text-[var(--text-subtle)] flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1">
    Powered by <Logo size="sm" standalone /> <span>·</span> <Link to="/privacy" className="underline underline-offset-2">Privacy</Link>
  </footer>
}

function RatingStep({ rating, onSelect, businessName }) {
  return (
    <div className="space-y-4">
      <div className="text-center">
        <h2 tabIndex={-1} className="text-xl font-bold text-white">How was your experience?</h2>
        <p className="mt-1 text-sm text-[var(--text-muted)]">Tap a star to rate {businessName}</p>
      </div>
      <div className="grid grid-cols-5 items-center gap-1" role="group" aria-label="Star rating">
        {[1,2,3,4,5].map(star => (
          <button type="button" key={star} onClick={() => onSelect(star)}
            className={cn('min-h-[52px] min-w-0 rounded-lg flex items-center justify-center transition-colors focus-visible-ring', star <= rating ? 'text-white bg-white/10' : 'text-[var(--text-subtle)] hover:text-white hover:bg-white/5')}
            aria-pressed={rating === star} aria-label={star + (star===1 ? ' star' : ' stars')}>
            <svg className="w-8 h-8 sm:w-10 sm:h-10" fill={star <= rating ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.196-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118L2.98 10.101c-.783-.57-.38-1.81.588-1.81h4.915a1 1 0 00.951-.69l1.566-4.674z"/></svg>
          </button>
        ))}
      </div>
    </div>
  )
}

function FeedbackStep({ rating, selectedFeedback, onToggle, customerText, onChange, onSubmit, onBack, submitting, hasDetails, error, googleUrl }) {
  const [showAll,setShowAll] = useState(false)
  return (
    <form onSubmit={onSubmit} className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-base text-[var(--text-muted)]" aria-label={rating + ' out of 5 stars'}>{'★'.repeat(rating)}{'☆'.repeat(5-rating)} <span className="sr-only">{rating}/5</span></span>
        {onBack && <button type="button" onClick={onBack} className="min-h-[44px] px-2 text-xs text-white underline underline-offset-2">Change rating</button>}
      </div>
      <div>
        <h2 tabIndex={-1} className="text-lg font-bold text-white">What stood out?</h2>
        <p className="mt-0.5 text-xs text-[var(--text-muted)]">Pick true details, good or bad.</p>
      </div>
      <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Feedback options">
        {(showAll ? FEEDBACK_OPTIONS : FEEDBACK_OPTIONS.filter((option,i) => i < 6 || selectedFeedback.includes(option.id))).map(option => <FeedbackOption key={option.id} option={option} selected={selectedFeedback.includes(option.id)} onToggle={onToggle} />)}
      </div>
      <button type="button" className="min-h-[44px] text-xs text-white underline underline-offset-2 w-full" aria-expanded={showAll} onClick={() => setShowAll(value=>!value)}>{showAll ? 'Show fewer options' : 'Show 6 more options'}</button>
      <textarea value={customerText} onChange={e => onChange(e.target.value)} rows={2} className="input text-sm min-h-[58px]" placeholder="Add a detail (optional)" aria-label="Your own feedback" maxLength={500} />
      {!hasDetails && <p className="text-xs text-[var(--text-muted)]">Select or write one real detail to draft with AI.</p>}
      {error && <p role="alert" className="text-sm text-[var(--error)]">{error}</p>}
      <div className="sticky bottom-0 z-10 bg-[var(--surface)] py-2 space-y-1.5" style={{paddingBottom:'max(.5rem,env(safe-area-inset-bottom))'}}><Button type="submit" variant="primary" width="full" className="min-h-[46px]" disabled={submitting || !hasDetails}>{error ? 'Try again' : 'Draft with AI'}</Button>{googleUrl && <a className="flex items-center justify-center min-h-[44px] text-sm underline underline-offset-2" href={googleUrl} target="_blank" rel="noopener noreferrer">Write directly on Google</a>}</div>
    </form>
  )
}

function FeedbackOption({ option, selected, onToggle }) {
  return (
    <label className={cn('min-h-[44px] px-2 py-1.5 rounded-lg border flex items-center gap-1.5 cursor-pointer focus-within:ring-2 focus-within:ring-white', selected ? 'border-white bg-white/10' : 'border-[var(--border)] hover:border-white/50')}>
      <input type="checkbox" checked={selected} onChange={() => onToggle(option.id)} className="sr-only" aria-label={option.label} />
      <option.icon className={cn('w-4 h-4 shrink-0', selected ? 'text-white' : 'text-[var(--text-subtle)]')} />
      <span className="text-sm font-medium text-white leading-tight min-w-0 break-words">{option.label}</span>
      {selected && <span aria-hidden="true" className="ml-auto text-white text-xs">✓</span>}
    </label>
  )
}

function BuildingIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" /></svg>
}
function UsersIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" /></svg>
}
function CheckIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
}
function SparklesIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 3v4M3 5h4M5 21v-4M3 17h4M21 5v4M17 3h4M21 19v-4M17 21h4" /></svg>
}
function HeartIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" /></svg>
}
function BoltIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
}
function ChatIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" /></svg>
}
function StarIcon({ className }) {
  return <svg className={className} fill="currentColor" viewBox="0 0 20 20" aria-hidden="true"><path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" /></svg>
}
function ClockIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
}
function XCircleIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
}
function TrashIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
}
function FrownIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" /></svg>
}
function DollarIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
}