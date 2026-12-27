import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StaticRouter } from 'react-router-dom/server.js'
import { Routes, Route } from 'react-router-dom'
import PublicLayout from '../layouts/PublicLayout'
import Home from '../pages/Home'
import Pricing from '../pages/Pricing'
import HowItWorks from '../pages/HowItWorks'
import FAQ from '../pages/FAQ'
import Terms from '../pages/Terms'
import Privacy from '../pages/Privacy'
import Refund from '../pages/Refund'
import Contact from '../pages/Contact'

export function renderPublicPage(pathname) {
  return renderToStaticMarkup(
    <StaticRouter location={pathname}>
      <Routes>
        <Route element={<PublicLayout />}>
          <Route path="/" element={<Home />} />
          <Route path="/pricing" element={<Pricing />} />
          <Route path="/how-it-works" element={<HowItWorks />} />
          <Route path="/faq" element={<FAQ />} />
          <Route path="/terms" element={<Terms />} />
          <Route path="/privacy" element={<Privacy />} />
          <Route path="/refund" element={<Refund />} />
          <Route path="/contact" element={<Contact />} />
        </Route>
      </Routes>
    </StaticRouter>
  )
}
