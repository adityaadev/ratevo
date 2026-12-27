import 'dotenv/config'

import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import morgan from 'morgan'

import authRoutes from './routes/auth.js'
import businessRoutes from './routes/business.js'
import reviewRoutes from './routes/review.js'
import analyticsRoutes from './routes/analytics.js'
import billingRoutes from './routes/billing.js'
import cronRoutes from './routes/cron.js'
import cashfreeRecoveryRoutes from './routes/cashfreeRecovery.js'
import { errorHandler } from './middleware/errorHandler.js'
import { safeLogPath } from './middleware/safeLogPath.js'
import { authMiddleware } from './middleware/auth.js'
import { rawBodyParser, attachRawBody } from './middleware/rawBodyParser.js'
import { PAYMENTS_PROVIDER } from './config/features.js'

const app = express()
const PORT = process.env.PORT || 4001

if (!process.env.CLIENT_URL) {
  console.error('FATAL: CLIENT_URL environment variable is required')
  process.exit(1)
}

// Validate Cashfree configuration when payments provider is cashfree
if (PAYMENTS_PROVIDER === 'cashfree') {
  const requiredCashfreeVars = process.env.CASHFREE_ENV === 'production'
    ? ['CASHFREE_PRODUCTION_APP_ID', 'CASHFREE_PRODUCTION_SECRET_KEY']
    : ['CASHFREE_APP_ID', 'CASHFREE_SECRET_KEY']
  const missingVars = requiredCashfreeVars.filter(v => !process.env[v])
  if (missingVars.length > 0) {
    console.warn('Cashfree checkout disabled: missing configuration', missingVars.join(', '))
  }
  const webhookSecret = process.env.CASHFREE_ENV === 'production' ? process.env.CASHFREE_PRODUCTION_WEBHOOK_SECRET : process.env.CASHFREE_WEBHOOK_SECRET
  if (webhookSecret !== undefined && !webhookSecret.trim()) {
    console.warn('An explicitly blank webhook secret disables checkout')
  }
}

app.set('trust proxy', 1)

const clientUrls = process.env.CLIENT_URL.split(',').map(s => s.trim()).filter(Boolean)

// Cashfree domains for CSP (sandbox + production)
const cashfreeDomains = [
  'https://sandbox.cashfree.com',
  'https://api.cashfree.com',
  'https://sdk.cashfree.com',
]

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", ...cashfreeDomains],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'", ...clientUrls, "https://*.supabase.co", "https://generativelanguage.googleapis.com", ...cashfreeDomains],
      frameSrc: ["'self'", ...cashfreeDomains],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'", ...cashfreeDomains],
    },
  },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  permissionsPolicy: {
    features: {
      camera: [],
      microphone: [],
      geolocation: [],
      payment: ['self', ...cashfreeDomains],
    },
  },
  crossOriginOpenerPolicy: { policy: 'same-origin' },
  crossOriginEmbedderPolicy: false,
}))

function parseAllowedOrigins() {
  const raw = process.env.CLIENT_URL || ''
  const origins = raw.split(',').map(s => s.trim()).filter(Boolean)
  if (process.env.NODE_ENV !== 'production') {
    origins.push('http://localhost:5174')
  }
  return [...new Set(origins)]
}

const allowedOrigins = parseAllowedOrigins()

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true)
    }
    return callback(new Error('Not allowed by CORS'))
  },
  credentials: true,
}))

// Never log query strings or anonymous session capabilities; billing keeps its existing skip.
morgan.token('safe-route', req => safeLogPath(req.originalUrl || req.path))
app.use(morgan(':method :safe-route :status :response-time ms - :res[content-length]', {
  skip: req => /^\/api\/(?:billing|internal\/cashfree)(?:\/|$)/i.test(req.path),
}))

// Mount raw body parser for Cashfree webhook BEFORE global json parser
// This must be on the specific route path to avoid interfering with other routes
app.use('/api/billing/webhook', rawBodyParser, attachRawBody)
// This server-to-server endpoint authenticates before parsing any request body.
app.use('/api/internal/cashfree', cashfreeRecoveryRoutes)

// Preserve deployed security fix: reject compressed JSON bodies.
app.use(express.json({ limit: '1mb', inflate: false }))

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() })
})

app.use('/api/auth', authRoutes)
app.use('/api/business', authMiddleware, businessRoutes)
app.use('/api/review', reviewRoutes)
app.use('/api/analytics', authMiddleware, analyticsRoutes)
// Customer endpoints authenticate individually. The webhook uses the raw-body signature.
app.use('/api/billing', billingRoutes)
app.use('/api/cron', cronRoutes)

app.use(errorHandler)

const modelName = process.env.GEMINI_MODEL || 'gemini-3.8-flash'
console.log(`Using Gemini model: ${modelName}`)

// Validate model exists at startup
async function validateModel(modelName, apiKey) {
  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelName}`, {
      headers: { 'x-goog-api-key': apiKey }
    })
    if (response.status === 404) {
      console.error(`ERROR: Configured GEMINI_MODEL not found: ${modelName}`)
    }
  } catch (err) {
    console.error(`ERROR: Failed to validate GEMINI_MODEL ${modelName}:`, err.message)
  }
}

if (process.env.GEMINI_API_KEY) {
  validateModel(modelName, process.env.GEMINI_API_KEY)
}

// Handle unhandled rejections and uncaught exceptions to keep server alive
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason)
})

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err)
})

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`)
})

export default app