import QRScanLoader from '../components/QRScanLoader'
import { useState, useEffect } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { billingLink } from '../components/PlanStatusCard'
import { businessApi } from '../services/api'
import { QR_DESIGNS, renderQrCard } from '../utils/qrCard'
import { Button } from '../components'

export default function QrCodePage() {
  const [searchParams]=useSearchParams()
  const requestedBusiness=searchParams.get("business_id")
  const [business, setBusiness] = useState(null)
  const [qrUrl, setQrUrl] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [copied, setCopied] = useState(false)
  const [selectedDesign, setSelectedDesign] = useState('light')
  const [card, setCard] = useState(null)
  const [cardError, setCardError] = useState(false)
  const [cardRetry, setCardRetry] = useState(0)

  useEffect(() => {
    let active = true
    let objectUrl
    setCard(null)
    setCardError(false)
    if (business && qrUrl) {
      renderQrCard({ businessName: business.name, qrUrl, design: selectedDesign })
        .then(blob => {
          if (!active) return
          objectUrl = URL.createObjectURL(blob)
          setCard({ url: objectUrl, design: selectedDesign, qrUrl, name: business.name })
        })
        .catch(() => { if (active) setCardError(true) })
    }
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [business?.name, qrUrl, selectedDesign, cardRetry])

  useEffect(()=>{
    let active=true;setLoading(true);setError(null);setBusiness(null);setQrUrl('')
    async function load(){
      try{
        const items=await businessApi.getAll()
        const biz=requestedBusiness?items.find(b=>b.id===requestedBusiness):items[0]
        if(!active)return
        if(!biz){if(requestedBusiness)setError({message:'Business not found'});return}
        setBusiness(biz)
        setQrUrl(window.location.origin+'/r/'+biz.slug)
      }catch(err){if(active)setError({message:err.message,status:err.status})}
      finally{if(active)setLoading(false)}
    }
    load();return()=>{active=false}
  },[requestedBusiness])

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(qrUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (err) {
      console.error('Failed to copy:', err)
    }
  }

  const readyCard = card?.design === selectedDesign && card?.qrUrl === qrUrl && card?.name === business?.name ? card : null

  const downloadQr = () => {
    if (!business || !readyCard) return
    const link = document.createElement('a')
    const safeName = (business.name || 'ratevo').replace(/[^a-z0-9]+/gi, '_').toLowerCase().replace(/^_+|_+$/g, '').slice(0, 80) || 'ratevo'
    link.download = safeName + '-qr-' + selectedDesign + '.png'
    link.href = readyCard.url
    document.body.appendChild(link)
    link.click()
    link.remove()
  }

  const downloadButton = (
    <Button
      variant="primary"
      onClick={downloadQr}
      width="full"
      disabled={!readyCard}
    >
      <svg className="w-5 h-5 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
      </svg>
      Download QR ({QR_DESIGNS[selectedDesign].label})
    </Button>
  )

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto safe-top safe-bottom safe-horizontal">
        <div className="flex items-center justify-center min-h-[calc(100dvh-7rem)] sm:min-h-0 sm:h-64">
          <QRScanLoader label="Loading QR card" />
        </div>
      </div>
    )
  }

  if(error)return <div className="card p-6" role="alert">{error.status===402?"Paid tools are paused for this business.":(error.message||"Unable to load business.")} {business&&error.status===402?<Link className="underline text-white" to={billingLink(business.id)}>Upgrade plan</Link>:<Link className="underline text-white" to="/dashboard">Back to dashboard</Link>}</div>
  if (!business) {
    return (
      <div className="max-w-2xl mx-auto safe-top safe-bottom safe-horizontal">
        <div className="text-center py-16">
          <svg className="mx-auto h-16 w-16 text-[var(--text-subtle)]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 3v2m6-2v2M9 19v2m6-2v2M5 9H3m2 6H3m18-6h-2m2 6h-2M7 19h10a2 2 0 002-2V7a2 2 0 00-2-2H7a2 2 0 00-2 2v10a2 2 0 002 2zM9 9h6v6H9V9z" />
          </svg>
          <h2 className="mt-4 text-heading-md font-semibold text-white">No business found</h2>
          <p className="mt-2 text-[var(--text-muted)]">Create a business first to generate your QR code</p>
        </div>
      </div>
    )
  }

  return (
    <div className="max-w-2xl mx-auto safe-top safe-bottom safe-horizontal">
      <div className="mb-4 sm:mb-8">
        <h1 className="text-heading-lg font-bold text-white">QR Code</h1>
        <p className="text-[var(--text-muted)]">Share this QR code to collect customer reviews</p>
      </div>

      <div className="card p-4 sm:p-6 space-y-4 sm:space-y-6 min-w-0">
        {/* Design Selector */}
        <div className="space-y-4">
          <label className="label">Design Style</label>
          <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label="QR Design Style">
            {Object.entries(QR_DESIGNS).map(([key, design]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSelectedDesign(key)}
                className={`relative p-3 sm:p-4 rounded-xl border-2 text-left transition-all flex flex-col items-center gap-3 ${
                  selectedDesign === key
                    ? 'border-white bg-white/5 ring-2 ring-white ring-offset-2 ring-offset-bg'
                    : 'border-[var(--border)] hover:border-white/50 hover:bg-white/5'
                }`}
                role="radio"
                aria-checked={selectedDesign === key}
              >
                <div aria-hidden="true" className="w-12 h-16 rounded-md border p-1.5 flex flex-col items-center justify-between shadow-sm" style={{background:design.background,borderColor:design.rule}}>
                  <span className="w-7 h-1 rounded-full" style={{background:design.text}} />
                  <span className="grid grid-cols-3 gap-[2px] p-1 bg-white rounded-sm border border-black/10">
                    {[0,1,2,3,4,5,6,7,8].map((cell) => <span key={cell} className="w-1 h-1" style={{background:[0,1,3,5,7,8].includes(cell)?'#000':'#FFF'}} />)}
                  </span>
                  <span className="w-4 h-1 rounded-full" style={{background:design.muted}} />
                </div>
                <span className="text-sm font-medium text-white capitalize">{design.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Keep the primary action in reach on small screens; desktop placement is unchanged. */}
        <div className="sm:hidden">{downloadButton}</div>

        {/* Preview is the same print-resolution PNG that the customer downloads. */}
        <div className="text-center space-y-3">
          <div className="mx-auto w-full max-w-[200px] sm:max-w-[320px] aspect-[2/3] rounded-xl overflow-hidden border border-[var(--border)] bg-[var(--surface)] flex items-center justify-center">
            {readyCard ? (
              <img src={readyCard.url} alt={business.name + ' branded QR feedback card, ' + QR_DESIGNS[selectedDesign].label + ' design'} className="w-full h-full object-contain" />
            ) : cardError ? (
              <div role="alert" className="p-4 text-sm text-[var(--text-muted)]">QR card could not be prepared. <button type="button" className="underline text-white ml-1" onClick={() => setCardRetry(value => value + 1)}>Try again</button></div>
            ) : (
              <QRScanLoader label="Preparing print card..." />
            )}
          </div>
          <p className="text-xs text-[var(--text-muted)]">Print-ready PNG · 4 × 6 in · 1200 × 1800 px · 300 DPI</p>
          <p className="text-xs sm:text-sm leading-relaxed text-[var(--text-muted)]">Scans open: <span className="font-mono text-white break-all">{qrUrl}</span></p>
        </div>

        <div className="border-t border-[var(--border)] pt-4 sm:pt-6 space-y-3 sm:space-y-4">
          <div>
            <label className="label">Public Review URL</label>
            <div className="flex flex-col min-[390px]:flex-row gap-3">
              <input
                type="text"
                value={qrUrl}
                readOnly
                className="input flex-1 min-w-0 bg-white/5"
              />
              <Button
                variant="secondary"
                onClick={copyUrl}
                className={copied ? 'bg-white text-black' : ''}
                aria-label={copied ? 'Copied!' : 'Copy URL'}
              >
                {copied ? 'Copied!' : 'Copy'}
              </Button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <div className="hidden sm:block w-full">{downloadButton}</div>
            <Button variant="outline" width="full" asChild>
              <a
                href={qrUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <svg className="w-5 h-5 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                </svg>
                Test Link
              </a>
            </Button>
          </div>
        </div>

        <div className="border-t border-[var(--border)] pt-6">
          <h3 className="text-lg font-medium text-white mb-4">How to use</h3>
          <ol className="space-y-3 text-sm leading-relaxed text-[var(--text-muted)] list-decimal pl-5">
            <li>Choose a design style (Light or Dark)</li>
            <li>Download the print-ready branded QR card as a PNG image</li>
            <li>Print at 4 × 6 inches or resize proportionally for table tents, stickers, or menus</li>
            <li>Customers scan with their phone camera</li>
            <li>They rate their experience and AI generates a review draft</li>
            <li>They click &ldquo;Review on Google&rdquo; to post directly</li>
          </ol>
        </div>
      </div>
    </div>
  )
}