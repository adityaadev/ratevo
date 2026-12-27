import { Link } from 'react-router-dom'
import { Button, PricingCardTeaser } from '../components'
import { BILLING_CONFIG } from '../config/billing'
import { cn } from '../utils/helpers'
import WorkflowMotion from '../components/WorkflowMotion'

export default function Home() {
  const plans = Object.values(BILLING_CONFIG.plans)

  return (
    <div className="flex-1 flex flex-col bg-bg">
      <section className="relative overflow-hidden pt-6 pb-7 sm:pt-16 sm:pb-16 lg:py-24">
        <div className="absolute inset-0 ratevo-hero-glow pointer-events-none bg-gradient-to-b from-white/5 via-transparent to-transparent" />
        <div className="relative max-w-7xl mx-auto px-5 sm:px-6 lg:px-8">
          <div className="text-left sm:text-center max-w-[800px] mx-auto animate-fade-in-up">
            <h1 className="font-semibold text-white tracking-[-0.03em] leading-[1.1] text-balance"
              style={{ fontSize: 'clamp(2rem, 6vw, 4rem)', lineHeight: '1.12', letterSpacing: '-0.035em' }}>
              Turn real experiences into <span className="text-white">better reviews</span>
            </h1>
            <p className="mt-4 sm:mt-6 text-[15px] sm:text-lg text-[var(--text-muted)] max-w-[560px] sm:mx-auto leading-relaxed animate-fade-in delay-1">
              QR feedback and ready-to-edit Google review drafts for local businesses. Real experiences, in the customer’s own words.
            </p>
            <div className="mt-4 sm:mt-9 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2 sm:gap-4 animate-fade-in delay-2">
              <Button variant="primary" size="lg" asChild className="ratevo-motion-cta w-full sm:w-auto">
                <Link to="/signup">Start Your 7-Day Free Trial</Link>
              </Button>
              <Link to="/how-it-works" className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 rounded-xl sm:border sm:border-white/20 text-sm sm:text-base font-medium hover:bg-white/5 focus-visible-ring">See how it works <svg className="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M5 15 15 5M7 5h8v8" strokeLinecap="round" strokeLinejoin="round" /></svg></Link>
            </div>
            <p className="mt-2 sm:mt-4 text-xs sm:text-sm text-center text-[var(--text-muted)]">No payment details required. Your trial starts when you create your business.</p>
          </div>

          <div className="mt-5 sm:mt-14 max-w-[860px] mx-auto">
            <WorkflowMotion />
          </div>

        </div>
      </section>

      <section className="py-8 sm:py-16 lg:py-24 bg-bg">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-2xl mx-auto mb-5 sm:mb-12">
            <span className="inline-block px-3 py-1 text-xs font-semibold text-white bg-white/10 rounded-full mb-4">Limited time offer</span>
            <h2 className="text-heading-lg font-bold text-white tracking-tight">
              Simple, transparent pricing
            </h2>
            <p className="mt-4 text-lg text-[var(--text-muted)]">
              7 days free. No payment details required to get started.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-8 max-w-4xl mx-auto mb-6 sm:mb-16">
            {plans.map((plan) => (
              <PricingCardTeaser key={plan.id} plan={plan} />
            ))}
          </div>

          <div className="text-center">
            <Button variant="secondary" size="lg" asChild>
              <Link to="/pricing">View full pricing & FAQ</Link>
            </Button>
          </div>
        </div>
      </section>

      <section id="how-it-works" className="py-8 sm:py-16 lg:py-24 bg-bg">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-2xl mx-auto mb-6 sm:mb-16 animate-fade-in-up">
            <h2 className="text-heading-lg font-bold text-white tracking-tight">
              How it works
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-8">
            <Step number="1" title="Scan the QR code" description="Customer opens their camera, scans the code, and lands on a simple rating page." delay="1">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 3v2m6-2v2M9 19v2m6-2v2M5 9H3m2 6H3m18-6h-2m2 6h-2M7 19h10a2 2 0 002-2V7a2 2 0 00-2-2H7a2 2 0 00-2 2v10a2 2 0 002 2zM9 9h6v6H9V9z" />
              </svg>
            </Step>
            <Step number="2" title="Share your feedback" description="Rate the experience, pick what stood out, and add a sentence in your own words." delay="2">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
              </svg>
            </Step>
            <Step number="3" title="Copy and post on Google" description="AI generates a natural draft. Customer reviews, copies, and posts directly on Google with one click." delay="3">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
              </svg>
            </Step>
          </div>
        </div>
      </section>

      <section id="pricing" className="py-8 sm:py-16 lg:py-24 bg-bg">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-2xl mx-auto mb-5 sm:mb-12">
            <h2 className="text-heading-lg font-bold text-white tracking-tight">
              Frequently asked questions
            </h2>
          </div>
          <div className="max-w-3xl mx-auto">
            <div className="card p-4 sm:p-6 space-y-3 sm:space-y-4">
              <FAQItem 
                question="What payment methods do you accept?" 
                answer="When online checkout is enabled, available Cashfree payment methods are shown at checkout. Payments are in INR."
              />
              <FAQItem 
                question="What's your refund policy?" 
                answer="Monthly plan: no refund after activation except for a billing error (duplicate or wrong charge). Yearly plan: refund on request within 7 days of activation. Contact ratevo.business@gmail.com or WhatsApp to request. Refund review within 7 working days."
              />
              <FAQItem 
                question="How does the monthly review cap work?" 
                answer="AI review generation is subject to service limits. Your dashboard shows actual activity and current plan time; there is no displayed monthly allowance reset."
              />
            </div>
          </div>
        </div>
      </section>
      <p className="px-5 pb-8 text-center text-xs sm:text-sm text-[var(--text-muted)]">
        Built by <Link to="/about" className="font-medium text-white hover:underline focus-visible-ring rounded">Aditya Singh</Link> under XOIEX.
      </p>
    </div>
  )
}

function Step({ number, title, description, children, delay }) {
  return (
    <div className={cn('card p-6 relative ratevo-motion-step', delay && `delay-${delay}`)}>
      <span className="absolute -top-3 left-6 w-6 h-6 rounded-full bg-white text-black text-xs font-semibold flex items-center justify-center mono">
        {number}
      </span>
      <div className="pt-2">
        <div className="w-10 h-10 bg-white/5 rounded-xl flex items-center justify-center mb-4 text-white">
          {children}
        </div>
        <h3 className="text-base font-semibold text-white mb-2">{title}</h3>
        <p className="text-sm text-[var(--text-muted)] leading-relaxed">{description}</p>
      </div>
    </div>
  )
}

function FAQItem({ question, answer }) {
  return (
    <details className="group">
      <summary className="flex items-center justify-between cursor-pointer list-none p-4 bg-white/5 rounded-xl">
        <span className="font-medium text-white">{question}</span>
        <svg className="w-5 h-5 text-[var(--text-subtle)] transition-transform duration-200 group-open:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </summary>
      <div className="px-4 pb-4 text-[var(--text-muted)] animate-slide-down">
        {answer}
      </div>
    </details>
  )
}