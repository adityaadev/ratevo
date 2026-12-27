import { useEffect, useRef, useState } from 'react'
import sampleQr from '../assets/ratevo-sample-qr.svg'
import { Button } from './Button'

const stages = ['Scan', 'Feedback', 'Draft']

export default function WorkflowMotion() {
  const sectionRef = useRef(null)
  const [run, setRun] = useState(0)

  useEffect(() => {
    const element = sectionRef.current
    if (!element || !('IntersectionObserver' in window)) return
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      setRun((value) => value || 1)
      observer.disconnect()
    }, { threshold: 0.15 })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={sectionRef} className="ratevo-workflow relative overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-7">
      <div className="relative flex flex-wrap items-start justify-between gap-3 mb-5">
        <div>
          <p className="text-[10px] uppercase font-semibold tracking-[0.2em] text-[var(--text-muted)]">Illustrative product demo</p>
          <h2 className="mt-1 text-xl sm:text-2xl font-semibold tracking-tight text-white">From a scan to a review.</h2>
        </div>
        <button type="button" onClick={() => setRun((value) => value + 1)} className="ratevo-motion-replay min-h-[44px] inline-flex items-center gap-2 px-3 rounded-full border border-white/15 text-xs font-medium text-white hover:bg-white/10 focus-visible-ring">
          <svg aria-hidden="true" viewBox="0 0 20 20" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M4.5 7.5a6 6 0 1 1-.1 4M4.5 7.5V3.8m0 3.7h3.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Replay demo
        </button>
      </div>
      <div key={run} className={`relative ${run ? 'ratevo-motion-playing' : ''}`}>
        <ol className="ratevo-motion-rail grid grid-cols-3 gap-2 mb-5" aria-label="Review workflow steps">
          {stages.map((stage, index) => <li key={stage} className={`ratevo-motion-stage ratevo-motion-stage-${index + 1} flex flex-col sm:flex-row items-start sm:items-center gap-1.5 sm:gap-2 px-2.5 py-2.5 sm:px-3 rounded-lg border border-white/10 bg-black/30 text-xs sm:text-sm text-white`}>
            <span className="mono text-[10px] tracking-wider text-[var(--text-muted)]">0{index + 1}</span><span className="font-medium">{stage}</span>
          </li>)}
        </ol>
        <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,210px)_minmax(0,1fr)] gap-4 sm:gap-5">
          <div className="ratevo-motion-scan-panel min-w-0 rounded-xl border border-white/10 bg-black/40 px-3 py-5 flex flex-col items-center justify-center text-center">
            <div className="ratevo-motion-qr relative rounded-xl bg-white p-2.5 overflow-hidden">
              <img src={sampleQr} width={116} height={116} alt="Sample QR code opens the Ratevo how-it-works page" />
              <span className="ratevo-motion-scan-line" aria-hidden="true" />
            </div>
            <p className="mt-3 text-sm text-white font-medium">Scan the sample QR</p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">Opens How it works</p>
          </div>
          <div className="min-w-0 rounded-xl border border-white/10 bg-black/40 p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap justify-between items-center gap-2">
              <p className="text-xs text-[var(--text-muted)] font-medium">Example customer feedback</p>
              <div className="flex items-center gap-1" aria-label="Example: 5 out of 5 stars">
                {[1, 2, 3, 4, 5].map((n) => <svg key={n} className="ratevo-motion-star w-4 h-4 sm:w-5 sm:h-5 text-white" style={{ '--star-index': n - 1 }} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.539 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" /></svg>)}
              </div>
            </div>
            <p className="text-sm leading-relaxed text-[var(--text-muted)]">&ldquo;The team was attentive and the service was excellent.&rdquo;</p>
            <div className="ratevo-motion-draft min-w-0 rounded-xl border border-white/15 bg-white/[0.035] p-3.5">
              <div className="flex items-center gap-2 mb-2 text-xs font-semibold text-white">
                <svg className="w-4 h-4" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3Z" strokeLinejoin="round" /></svg>
                Editable AI draft <span className="ratevo-motion-ready ml-auto text-[10px] text-[var(--text-muted)] tracking-wide">EXAMPLE</span>
              </div>
              <p className="text-sm leading-relaxed text-[var(--text)]">The team was attentive and helpful, and the service was excellent. I had a positive experience.</p>
            </div>
            <Button variant="secondary" size="md" width="full" disabled>Copy &amp; Open Google Review</Button>
          </div>
        </div>
      </div>
      <p className="relative text-xs mt-4 text-[var(--text-muted)]">Sample only. Customers choose what to write and whether to publish. No review is posted by this demo.</p>
    </div>
  )
}
