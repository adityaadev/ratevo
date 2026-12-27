
import { Link } from 'react-router-dom'
import { Button } from '../components'

export default function About() {
  return (
    <div className="bg-bg py-6 sm:py-16 lg:py-24">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 space-y-5 sm:space-y-10">
        <header className="max-w-3xl mx-auto text-center">
          <p className="text-sm font-medium text-[var(--text-muted)] mb-4">Ratevo by XOIEX</p>
          <h1 className="text-3xl sm:text-heading-lg leading-tight font-bold text-white tracking-tight">About Ratevo</h1>
          <p className="mt-4 text-base sm:text-lg text-[var(--text-muted)] leading-relaxed">
            Ratevo is a QR-based customer feedback and Google review drafting SaaS for local businesses.
            It is built by Aditya Singh under XOIEX, with the goal of making it easier for customers to share their own experiences.
          </p>
        </header>

        <section aria-labelledby="what-is-ratevo" className="card p-4 sm:p-8 space-y-3 sm:space-y-4">
          <h2 id="what-is-ratevo" className="text-xl sm:text-2xl font-semibold text-white">What is Ratevo?</h2>
          <p className="text-[var(--text-muted)] leading-relaxed">
            Ratevo is an online software service (Software as a Service, or SaaS) designed for businesses such as
            cafés, restaurants, clinics, salons and other local services. A business creates its profile, connects
            its Google review link and shares a branded QR card at its location. Customers scan the code using a phone camera,
            select a rating and provide feedback. Ratevo helps turn those details into an editable review draft.
          </p>
          <p className="text-[var(--text-muted)] leading-relaxed">
            The customer decides what to write and whether to publish a review on Google. Ratevo never posts a review
            automatically or requires a positive rating. Business owners can view feedback activity and manage their QR cards from a web dashboard.
          </p>
          <Link to="/how-it-works" className="inline-block text-white font-medium underline underline-offset-4 focus-visible-ring rounded">
            See how Ratevo works
          </Link>
        </section>

        <section aria-labelledby="features-heading">
          <h2 id="features-heading" className="text-xl sm:text-2xl font-semibold text-white mb-5">What businesses can do with Ratevo</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <article className="card p-5 sm:p-6">
              <h3 className="font-semibold text-white">Share a QR card</h3>
              <p className="mt-2 text-base text-[var(--text-muted)] leading-relaxed">Download branded, scannable cards for counters, menus or signs that open the business feedback page.</p>
            </article>
            <article className="card p-5 sm:p-6">
              <h3 className="font-semibold text-white">Collect genuine feedback</h3>
              <p className="mt-2 text-base text-[var(--text-muted)] leading-relaxed">Customers can describe their experience and review or edit an AI-assisted draft before choosing to post.</p>
            </article>
            <article className="card p-5 sm:p-6">
              <h3 className="font-semibold text-white">Understand activity</h3>
              <p className="mt-2 text-base text-[var(--text-muted)] leading-relaxed">Use the dashboard to see feedback and review activity for your own business.</p>
            </article>
          </div>
        </section>

        <section id="creator" aria-labelledby="creator-heading" className="card p-4 sm:p-8 space-y-3 sm:space-y-4">
          <p className="text-xs uppercase tracking-widest text-[var(--text-muted)]">Creator and product identity</p>
          <h2 id="creator-heading" className="text-xl sm:text-2xl font-semibold text-white">Who built Ratevo?</h2>
          <h3 className="text-lg font-semibold text-white">Aditya Singh</h3>
          <p className="text-[var(--text-muted)] leading-relaxed">
            Ratevo was built by Aditya Singh under XOIEX. The official Ratevo product website is{' '}
            <Link to="/" className="text-white underline underline-offset-4 focus-visible-ring rounded">ratevo.site</Link>.
            It is a web-based business software product for QR feedback and customer-controlled review drafting.
          </p>
          <p className="text-[var(--text-muted)] leading-relaxed">
            For questions about the product or help with a Ratevo account, use the official{' '}
            <Link to="/contact" className="text-white underline underline-offset-4 focus-visible-ring rounded">contact and support page</Link>.
          </p>
        </section>

        <div className="text-center">
          <p className="text-[var(--text-muted)] mb-5">Explore Ratevo for your business with a 7-day free trial. No payment details are required to get started.</p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Button variant="primary" size="lg" asChild><Link to="/signup">Start Your 7-Day Free Trial</Link></Button>
            <Button variant="secondary" size="lg" asChild><Link to="/pricing">View plans</Link></Button>
          </div>
        </div>
      </div>
    </div>
  )
}
