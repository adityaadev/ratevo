import { Link } from 'react-router-dom'
import { Button } from '../components'

export default function FAQ() {
  const faqs = [
    {
      category: "Getting Started",
      questions: [
        {
          q: "What is Ratevo?",
          a: "Ratevo is a QR-based customer feedback and Google review drafting SaaS for local businesses. Customers scan a business QR code, share their own experience, edit a review draft, and decide whether to post on Google. Ratevo never posts automatically."
        },
        {
          q: "Who built Ratevo?",
          a: "Ratevo was built by Aditya Singh under XOIEX. The official product website is ratevo.site."
        },
        {
          q: "How do I create a Ratevo account?",
          a: "Click 'Start Your 7-Day Free Trial' on the homepage or go to /signup. You can sign up with email/password or use Google OAuth. After verifying your email, you'll land on the business setup page."
        },
        {
          q: "What information do I need to set up my business?",
          a: "You'll need: business name, category, full address, phone number (optional), and your Google Review URL (the 'Ask for reviews' link from Google Business Profile or a Google Maps link)."
        },
        {
          q: "How do I get my Google Review link?",
          a: "In Google Business Profile, go to 'Get more reviews' → 'Share review form' and copy the link. It looks like https://g.page/yourbusiness/review or https://maps.app.goo.gl/... Ratevo automatically converts Maps links to review links."
        },
      ]
    },
    {
      category: "Customer Review Flow",
      questions: [
        {
          q: "What does the customer see when they scan the QR code?",
          a: "They see your business name and category, then a 5-star rating selector. After rating, they can choose feedback tags (e.g., 'Helpful staff', 'Clean environment') and add custom text. AI then generates a review draft they can edit."
        },
        {
          q: "Can customers skip the feedback tags?",
          a: "Yes, the 'Skip & Write Review' button lets them go straight to the custom text step."
        },
        {
          q: "What if the AI generates something inaccurate?",
          a: "The customer sees the draft and can edit it freely before copying. They can also click 'Regenerate' for a different version. The business never posts automatically — the customer controls the final review."
        },
        {
          q: "Does Ratevo post reviews automatically?",
          a: "No. Ratevo never posts automatically. The customer clicks 'Copy & Open Google Review', which copies the text to clipboard and opens Google Maps in a new tab. They paste and submit manually."
        },
      ]
    },
    {
      category: "Billing & Subscription",
      questions: [
        {
          q: "What are the current prices?",
          a: "Monthly: ₹99/month (regular ₹149) — limited time offer. Yearly: ₹1,099/year (regular ₹1,788) — limited time offer, saves ₹689 vs monthly (about ₹92/month)."
        },
        {
          q: "Can I switch between monthly and yearly plans?",
          a: "You can renew the same plan or select a different one when paid access ends. No automatic renewal or prorated plan switching."
        },
        {
          q: "What payment methods are accepted?",
          a: "When online checkout is enabled, available Cashfree payment methods are shown at checkout. Payments are in INR."
        },
        {
          q: "What's your refund policy?",
          a: "Monthly plan: no refund after activation except for a billing error (duplicate or wrong charge). Yearly plan: refund on request within 7 days of activation. Contact ratevo.business@gmail.com or WhatsApp to request. Refund review within 7 working days."
        },
        {
          q: "How does the monthly review cap work?",
          a: "AI review generation is subject to service limits. Your dashboard shows actual activity and current plan time; there is no displayed monthly allowance reset."
        },
      ]
    },
    {
      category: "Technical & Privacy",
      questions: [
        {
          q: "What data does Ratevo collect from customers?",
          a: "Only anonymous feedback: star rating, selected tags, and optional custom text. We never collect names, emails, or phone numbers from customers leaving reviews."
        },
        {
          q: "Is customer feedback used to train AI models?",
          a: "No, customer feedback is not used for AI model training. It's only used to generate that specific review draft and is not shared with third parties beyond the AI provider (Google Gemini) for that single generation request."
        },
        {
          q: "How is my business data handled?",
          a: "Data is stored in Supabase (PostgreSQL) with Row Level Security — you can only access your own businesses. All traffic uses TLS. Authentication uses Supabase Auth with JWT tokens."
        },
        {
          q: "Can I export my data?",
          a: "Yes, you can download your QR code as PNG. For full data export (analytics, review sessions), contact ratevo.business@gmail.com. Account deletion requests go to ratevo.business@gmail.com."
        },
      ]
    },
  ]

  return (
    <div className="bg-bg py-10 sm:py-16 lg:py-24">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center mb-10 sm:mb-16">
          <h1 className="text-3xl sm:text-heading-lg leading-tight font-bold text-white tracking-tight">
            Frequently Asked Questions
          </h1>
          <p className="mt-4 text-base sm:text-lg leading-relaxed text-[var(--text-muted)]">
            Can&apos;t find your answer? <Link to="/contact" className="text-white hover:underline font-medium">Contact us</Link>
          </p>
        </div>

        <div className="space-y-7 sm:space-y-8">
          {faqs.map((section) => (
            <div key={section.category} className="card p-4 sm:p-6">
              <h2 className="text-xl font-semibold text-white mb-4 sm:mb-6">{section.category}</h2>
              <div className="space-y-3">
                {section.questions.map(({ q, a }) => (
                  <details key={q} className="group">
                    <summary className="flex items-center justify-between gap-3 cursor-pointer list-none px-3 py-4 sm:p-4 bg-white/5 rounded-xl">
                      <span className="font-medium text-white leading-snug">{q}</span>
                      <svg className="w-5 h-5 text-[var(--text-subtle)] transition-transform duration-200 group-open:rotate-180 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                    </summary>
                    <div className="px-3 sm:px-4 pt-3 pb-4 leading-relaxed text-[var(--text-muted)] animate-slide-down">
                      {a}
                    </div>
                  </details>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-12 text-center">
          <p className="text-[var(--text-muted)] mb-4">
            Still have questions?
          </p>
          <Button variant="primary" size="lg" asChild>
            <Link to="/contact">Contact Support</Link>
          </Button>
        </div>
      </div>
    </div>
  )
}