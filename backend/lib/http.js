import express from 'express'
import helmet from 'helmet'
import cors from 'cors'
import rateLimit from 'express-rate-limit'
import { randomUUID } from 'node:crypto'
import { isProduction } from '../config/runtime.js'

function positiveInt(value, fallback) {
  const n = Number(value)
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(n) || n < 1 || n > 2147483647) throw new Error('Invalid request limit')
  return n
}

export function allowedOrigins(env) {
  const prod = isProduction(env)
  const configured = env.CORS_ORIGIN || (prod ? env.APP_BASE_URL || 'https://lifemap.finance' : '')
  const origins = new Set()
  for (const item of configured.split(',').map(v => v.trim()).filter(Boolean)) {
    let url
    try { url = new URL(item) } catch { throw new Error('Invalid CORS origin') }
    if ((url.protocol !== 'https:' && (prod || url.protocol !== 'http:')) ||
        url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
        url.hostname.includes('*') || (prod && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) {
      throw new Error('Use exact frontend origins in CORS_ORIGIN and HTTPS in production')
    }
    origins.add(url.origin)
  }
  if (prod && !origins.size) throw new Error('No trusted frontend configured')
  return origins
}

export function concurrencyLimit(max) {
  const clients = new Map()
  return (req, res, next) => {
    const key = req.ip
    const count = clients.get(key) || 0
    if (count >= max) {
      res.set('Retry-After', '1')
      return res.status(429).json({ error: 'Too many concurrent requests. Please slow down.' })
    }
    clients.set(key, count + 1)
    let released = false
    function release() {
      if (released) return
      released = true
      const remaining = clients.get(key) - 1
      if (remaining > 0) clients.set(key, remaining)
      else clients.delete(key)
    }
    for (const event of ['finish', 'close', 'error']) res.once(event, release)
    next()
  }
}

export function createApi(env = process.env, db) {
  const prod = isProduction(env)
  const origins = allowedOrigins(env)
  const app = express()
  app.disable('etag')
  // Only trust the nearest Render ingress hop. Never take the first forwarded value.
  app.set('trust proxy', env.RENDER === 'true' ? 1 : false)
  app.set('query parser', 'simple')
  app.use(helmet({ frameguard: { action: 'deny' }, strictTransportSecurity: { maxAge: 31536000, includeSubDomains: false } }))
  app.use((req, res, next) => {
    const id = randomUUID()
    res.set({ 'Cache-Control': 'private, no-store', 'X-Request-Id': id })
    res.vary('Origin')
    res.once('finish', () => {
      // Only metadata. Fields, URLs, identities, secrets and error strings stay out of process logs.
      if (res.statusCode >= 400) console.warn('[http]', id, req.method, res.statusCode)
    })
    next()
  })
  // Coalesce readiness checks. No account records or database diagnostics enter this response.
  let checking
  let healthyUntil = 0
  app.get('/health', async (_req, res) => {
    try {
      if (db && Date.now() >= healthyUntil) {
        checking ||= db.query({ text: 'SELECT 1', query_timeout: 2500 })
          .then(() => { healthyUntil = Date.now() + 5000 })
          .finally(() => { checking = undefined })
        await checking
      }
      res.json({ status: 'OK' })
    } catch {
      res.status(503).json({ status: 'Unavailable' })
    }
  })
  app.use((req, res, next) => {
    const origin = req.get('Origin')
    const local = !prod && /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/.test(origin)
    if (origin !== undefined && !local && !origins.has(origin)) {
      return res.status(403).json({ error: 'Origin not allowed' })
    }
    next()
  })
  app.use(cors({
    origin: true, credentials: true, maxAge: 600, optionsSuccessStatus: 200,
    methods: ['GET','HEAD','POST','PUT','PATCH','DELETE'],
    allowedHeaders: ['Authorization','Content-Type','X-File-Metadata'],
    exposedHeaders: ['X-Request-Id','Content-Disposition','Retry-After'],
  }))
  app.use(rateLimit({
    windowMs: positiveInt(env.RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
    limit: positiveInt(env.RATE_LIMIT_MAX_REQUESTS, 2000),
    standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many requests from this IP. Please try again later.' },
  }))
  app.use(concurrencyLimit(positiveInt(env.MAX_CONCURRENT_REQUESTS, 50)))
  app.use(express.json({ limit: '1mb', inflate: false, strict: true }))
  return app
}

export function finishApi(app) {
  app.use((_req, res) => res.status(404).json({ error: 'API endpoint not found' }))
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return res.destroy()
    const status = [400, 413, 415].includes(error.status) ? error.status : 500
    const messages = { 400: 'Invalid request', 413: 'Request too large', 415: 'Unsupported encoding' }
    return res.status(status).json({ error: messages[status] || 'Internal server error' })
  })
  return app
}
