import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { AuthProvider } from './hooks/useAuth'
import { ErrorBoundary } from './components'
import RouteMetadata from './seo/RouteMetadata'
import { Analytics } from '@vercel/analytics/react'
import { beforeTrafficSend } from './utils/webTrafficAnalytics.mjs'
import './index.css'

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter
      future={{
        v7_startTransition: true,
        v7_relativeSplatPath: true
      }}
    >
      <AuthProvider>
        <ErrorBoundary>
          <RouteMetadata />
          <App />
          {import.meta.env.PROD && <Analytics beforeSend={beforeTrafficSend} />}
        </ErrorBoundary>
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>
)