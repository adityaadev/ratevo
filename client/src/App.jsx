import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { useAuth } from './hooks/useAuth'
import { lazy, Suspense } from 'react'
import PublicLayout from './layouts/PublicLayout'
import DashboardLayout from './layouts/DashboardLayout'
import Home from './pages/Home'
import Login from './pages/Login'
import Signup from './pages/Signup'
import VerifyOTP from './pages/VerifyOTP'
import PublicReviewPage from './pages/PublicReviewPage'
import ReviewResultPage from './pages/ReviewResultPage'
import BillingResult from './pages/BillingResult'
import NotFound from './pages/NotFound'
import QRScanLoader from './components/QRScanLoader'

const Dashboard = lazy(() => import('./pages/Dashboard'))
const BusinessSetup = lazy(() => import('./pages/BusinessSetup'))
const BusinessSettings = lazy(() => import('./pages/BusinessSettings'))
const QrCodePage = lazy(() => import('./pages/QrCodePage'))
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage'))
const Terms = lazy(() => import('./pages/Terms'))
const Privacy = lazy(() => import('./pages/Privacy'))
const Refund = lazy(() => import('./pages/Refund'))
const Contact = lazy(() => import('./pages/Contact'))
const Pricing = lazy(() => import('./pages/Pricing'))
const HowItWorks = lazy(() => import('./pages/HowItWorks'))
const FAQ = lazy(() => import('./pages/FAQ'))
const About = lazy(() => import('./pages/About'))
const BillingSuccess = lazy(() => import('./pages/BillingSuccess'))
const BillingFailed = lazy(() => import('./pages/BillingFailed'))

function BillingSettingsRedirect() {
  const location = useLocation()
  const query = new URLSearchParams(location.search)
  query.set('tab', 'billing')
  return <Navigate to={`/dashboard/settings?${query.toString()}`} replace />
}

function PageLoader() {
  return <div className="fixed inset-0 z-50 bg-bg flex items-center justify-center px-5"><QRScanLoader /></div>
}

function ProtectedRoute({ children }) {
  const { isAuthenticated, loading } = useAuth()
  
  if (loading) {
    return (
      <PageLoader />
    )
  }
  
  if (!isAuthenticated) {
    return <Navigate to="/login" replace />
  }
  
  return children
}

function PublicOnlyRoute({ children }) {
  const { isAuthenticated, loading } = useAuth()
  
  if (loading) {
    return (
      <PageLoader />
    )
  }
  
  if (isAuthenticated) {
    return <Navigate to="/dashboard" replace />
  }
  
  return children
}

function App() {
  return (
    <Routes>
      <Route path="/r/:businessSlug" element={<PublicReviewPage />} />
      <Route path="/r/:businessSlug/result" element={<ReviewResultPage />} />
      <Route element={<PublicLayout />}>
        <Route path="/" element={<Home />} />
        <Route path="/about" element={<Suspense fallback={<PageLoader />}><About /></Suspense>} />
        <Route path="/login" element={<PublicOnlyRoute><Login /></PublicOnlyRoute>} />
        <Route path="/signup" element={<PublicOnlyRoute><Signup /></PublicOnlyRoute>} />
        <Route path="/verify-otp" element={<VerifyOTP />} />
        <Route path="/pricing" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <Pricing />
          </Suspense>
        } />
        <Route path="/how-it-works" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <HowItWorks />
          </Suspense>
        } />
        <Route path="/faq" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <FAQ />
          </Suspense>
        } />
        <Route path="/terms" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <Terms />
          </Suspense>
        } />
        <Route path="/privacy" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <Privacy />
          </Suspense>
        } />
        <Route path="/refund" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <Refund />
          </Suspense>
        } />
        <Route path="/contact" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <Contact />
          </Suspense>
        } />
        <Route path="/billing/result" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <BillingResult />
          </Suspense>
        } />
        <Route path="/billing/success" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <BillingSuccess />
          </Suspense>
        } />
        <Route path="/billing/failed" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <BillingFailed />
          </Suspense>
        } />
      </Route>
      
      <Route element={<ProtectedRoute><DashboardLayout /></ProtectedRoute>}>
        <Route path="/dashboard" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <Dashboard />
          </Suspense>
        } />
        <Route path="/dashboard/business" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <BusinessSetup />
          </Suspense>
        } />
        <Route path="/dashboard/qr" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <QrCodePage />
          </Suspense>
        } />
        <Route path="/dashboard/analytics" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <AnalyticsPage />
          </Suspense>
        } />
        <Route path="/dashboard/billing" element={<BillingSettingsRedirect />} />
        <Route path="/dashboard/settings" element={
          <Suspense fallback={
            <PageLoader />
          }>
            <BusinessSettings />
          </Suspense>
        } />
      </Route>
      
      <Route path="*" element={<NotFound />} />
    </Routes>
  )
}

export default App