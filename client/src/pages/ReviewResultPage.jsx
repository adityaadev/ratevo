import QRScanLoader from '../components/QRScanLoader'
import { useState, useEffect } from 'react'
import { Link, useParams, useLocation } from 'react-router-dom'
import { businessApi, reviewApi } from '../services/api'
import { trackEvent } from '../utils/analytics'
import { getReviewGenerationErrorMessage } from '../utils/helpers'
import { Button, Logo } from '../components'
import { takeReviewDraft } from '../utils/reviewDraftHandoff'

export default function ReviewResultPage() {
  const { businessSlug } = useParams()

  
  const [business, setBusiness] = useState(null)
  const [generatedReview, setGeneratedReview] = useState('')
  const [editedReview, setEditedReview] = useState('')
  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState(null)
  const [sessionId, setSessionId] = useState(null)
  const [submittedData, setSubmittedData] = useState(null)

  const [copyMessage, setCopyMessage] = useState('')
  const [generationError, setGenerationError] = useState(null)

  const location = useLocation()
  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    const loadSession = async () => {
      try {
        const id = new URLSearchParams(location.search).get('session')
        if (!id) throw new Error('No review session found')
        const cached = takeReviewDraft(businessSlug, id)
        let biz, session
        if (cached) {
          biz = cached.business
          session = { generated_review: cached.draft, rating: cached.feedback.rating, feedback_data: cached.feedback.selected_feedback, customer_text: cached.feedback.customer_text }
        } else {
          ;[biz, session] = await Promise.all([businessApi.getPublic(businessSlug), reviewApi.getSession(id)])
          if (session.business_id && session.business_id !== biz.id) throw new Error('This review does not match the business')
        }
        if (!active) return
        setSessionId(id)
        setBusiness(biz)
        setGeneratedReview(session.generated_review || '')
        setEditedReview(session.generated_review || '')
        setSubmittedData({ rating: session.rating, selected_feedback: session.feedback_data, customer_text: session.customer_text })
      } catch (err) {
        if (active) setError(err)
      } finally {
        if (active) setLoading(false)
      }
    }
    loadSession()
    return () => { active = false }
  }, [businessSlug, location.search])

  const handleRegenerate = async () => {
    if (!sessionId || !submittedData) return
    setGenerating(true)
    setGenerationError(null)
    try {
      const data = await reviewApi.generate(sessionId, submittedData)
      setGeneratedReview(data.generated_review)
      setEditedReview(data.generated_review)
      trackEvent('review_generated', { businessSlug, business_id: business?.id, sessionId, regenerated: true })
    } catch (err) {
      setGenerationError(getReviewGenerationErrorMessage(err.status))
    } finally {
      setGenerating(false)
    }
  }

  const copyToClipboard = async (text) => {
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch (e) {
        console.warn('Clipboard API failed, falling back:', e)
      }
    }
    try {
      const textarea = document.createElement('textarea')
      textarea.value = text
      textarea.style.position = 'fixed'
      textarea.style.left = '-9999px'
      textarea.style.top = '-9999px'
      document.body.appendChild(textarea)
      textarea.select()
      textarea.setSelectionRange(0, text.length)
      const success = document.execCommand('copy')
      document.body.removeChild(textarea)
      return success
    } catch (e) {
      console.error('Fallback copy failed:', e)
      return false
    }
  }

  const buildGoogleReviewUrl = () => {
    if (business?.google_review_url) {
      return business.google_review_url
    }
    return null
  }

  const handleGoogleClick = () => {
    const url = buildGoogleReviewUrl()
    if (!url) {
      setCopyMessage('No Google review link configured for this business.')
      return
    }

    const textToCopy = editedReview.trim()
    if (!textToCopy) {
      setCopyMessage('No review text to copy.')
      return
    }

    const copyPromise = copyToClipboard(textToCopy)
    window.open(url, '_blank', 'noopener,noreferrer')

    copyPromise.then(success => {
      if (success) {

        setCopyMessage('Review copied! Paste it in the Google box and press Submit.')
      } else {
        setCopyMessage('Failed to copy review. Please copy manually.')
      }
    })

    try {
      trackEvent('google_review_clicked', { businessSlug, business_id: business?.id, sessionId })
    } catch (e) {
      console.warn('Analytics tracking failed:', e)
    }
  }

  const handleCopyAgain = () => {
    const textToCopy = editedReview.trim()
    if (!textToCopy) {
      setCopyMessage('No review text to copy.')
      return
    }

    copyToClipboard(textToCopy).then(success => {
      if (success) {
        setCopyMessage('Review copied again! Paste it in the Google box and press Submit.')
      } else {
        setCopyMessage('Failed to copy review. Please copy manually.')
      }
    })
  }

  if (loading) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-bg px-4">
        <QRScanLoader label="Loading your review" />
      </div>
    )
  }

  if (error || !business) {
    const notFound = error?.status === 404
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-bg px-4">
        <div className="card p-5 sm:p-8 max-w-md w-full text-center">
          <svg className="mx-auto h-16 w-16 text-[var(--error)]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <h2 className="mt-4 text-xl font-semibold text-white">{notFound ? 'Review Not Found' : 'Unable to Load Review'}</h2>
          <p className="mt-2 text-[var(--text-muted)]">{notFound ? 'This review session has expired or doesn\'t exist.' : error?.message || 'The review could not be loaded.'}</p>
          <Button variant="primary" size="lg" asChild className="mt-6">
            <a href={`/r/${businessSlug}`}>Start New Review</a>
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-[100dvh] bg-bg flex flex-col justify-center py-4 sm:py-6 px-3 sm:px-5">
      <div className="w-full max-w-md mx-auto">
        <div className="card overflow-hidden">
          <div className="bg-white/5 px-3.5 sm:px-5 py-3 border-b border-[var(--border)]">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 shrink-0 bg-white/5 rounded-lg flex items-center justify-center">
                <BuildingIcon className="w-5 h-5 text-white" />
              </div>
              <div className="min-w-0">
                <h1 className="font-semibold text-white break-words">{business.name}</h1>
                <p className="text-sm text-[var(--text-muted)] break-words">{business.category}</p>
              </div>
            </div>
          </div>

          <div className="p-3.5 sm:p-5 space-y-3">
            <div className="text-center">
              <h2 className="text-heading-sm font-bold text-white">Your review draft</h2>
              <p className="mt-1 text-sm text-[var(--text-muted)]">Edit to match your real experience. You decide what to post.</p>
            </div>

            <div className="bg-white/5 rounded-xl p-3 min-h-[104px]">
              <textarea
                value={editedReview}
                onChange={(e) => setEditedReview(e.target.value)}
                rows={4}
                className="w-full min-w-0 leading-relaxed bg-transparent border-none focus:outline-none focus:ring-0 resize-none text-white"
                aria-label="Your review draft"
                placeholder="Your generated review will appear here..."
              />
            </div>

            <div className="flex flex-col gap-2">
              <Button onClick={handleGoogleClick} variant="primary" width="full" className="min-h-[46px]" disabled={!business?.google_review_url || !editedReview.trim()}>
                Copy &amp; Open Google Review
              </Button>
              <div className="grid grid-cols-2 gap-2">
                <Button onClick={handleRegenerate} variant="secondary" width="full" className="min-h-[44px]" disabled={generating}>
                  {generating ? 'Regenerating…' : generationError ? 'Try again' : 'Regenerate'}
                </Button>
                <Button onClick={handleCopyAgain} variant="secondary" width="full" className="min-h-[44px]" disabled={!editedReview.trim()}>
                  Copy only
                </Button>
              </div>
              {business?.google_review_url && <a className="min-h-[44px] text-sm flex items-center justify-center underline underline-offset-2" href={business.google_review_url} target="_blank" rel="noopener noreferrer">Write directly on Google</a>}
            </div>

            {generationError && <p role="alert" className="text-sm text-[var(--error)]">{generationError}</p>}

            {copyMessage && (
              <p className="text-center text-sm text-[var(--text-muted)] bg-white/5 px-4 py-2 rounded-xl">
                {copyMessage}
              </p>
            )}

            <p className="text-center text-xs text-[var(--text-subtle)]">
              Ratevo never posts automatically. You control the final review on Google.
            </p>
          </div>
        </div>

        <p className="mt-4 text-center text-xs text-[var(--text-subtle)] flex items-center justify-center gap-1.5">
          Powered by <Logo size="sm" standalone /> <span>·</span> <Link to="/privacy" className="underline underline-offset-2">Privacy</Link>
        </p>
      </div>
    </div>
  )
}

function BuildingIcon({ className }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" /></svg>
}