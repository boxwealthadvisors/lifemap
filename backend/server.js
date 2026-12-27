import pool from './config/database.js'
import { assertDeployment, checkSecuritySchema, isProduction } from './config/runtime.js'
import { createApi, finishApi } from './lib/http.js'
import { ensureLifemapMockupSchema } from './scripts/ensure-lifemap-mockup-schema.js'
import { purgeExpiredDeletedItems } from './lib/security.js'
import { runDailyLogArchive } from './lib/logArchive.js'
import { authenticateToken } from './middleware/auth.js'
import { authenticateAdmin } from './middleware/adminAuth.js'
import authRoutes from './routes/auth.js'
import googleAuthRoutes from './routes/googleAuth.js'
import adminRoutes from './routes/admin.js'
import financialRoutes from './routes/financial.js'
import adminFinancialRoutes from './routes/adminFinancial.js'

assertDeployment(process.env)
const app = createApi(process.env, pool)
const PORT = process.env.PORT || 10000

async function prepareRoutes() {
  if (isProduction(process.env)) await checkSecuritySchema(pool)
  else await ensureLifemapMockupSchema(pool)

  if (process.env.LOANS_V2 === 'true') {
    // A feature flag alone never authorizes schema changes.
    const { prepareLoanSchema } = await import('./loans/release.js')
    const client = await pool.connect()
    try {
      await prepareLoanSchema(client, process.env)
    } finally {
      client.release()
    }
    const { createLoanRouter } = await import('./loans/router.js')
    const loans = createLoanRouter({ pool })
    app.use('/api/loan-workspace', authenticateToken, loans)
    app.use('/api/admin/loan-workspace', authenticateAdmin, loans)
  }
  app.use('/api', authRoutes)
  app.use('/api', googleAuthRoutes)
  app.use('/api/financial', authenticateToken, financialRoutes)
  app.use('/api/admin', adminRoutes)
  app.use('/api/admin/financial', adminFinancialRoutes)
  finishApi(app)
}

async function dailyMaintenance() {
  await purgeExpiredDeletedItems()
  await runDailyLogArchive()
}

function fatal() {
  // Even Error.message can contain SQL parameters, tokens or connection strings.
  console.error('[server] unexpected failure, shutting down')
  process.exit(1)
}
process.on('uncaughtException', fatal)
process.on('unhandledRejection', fatal)

try {
  await prepareRoutes()
} catch {
  console.error('[startup] Database or schema check failed. No requests accepted.')
  process.exit(1)
}
const HOST = process.env.HOST
const server = HOST
  ? app.listen(PORT, HOST, () => console.log('[server] API ready'))
  : app.listen(PORT, () => console.log('[server] API ready'))
server.headersTimeout = 15000
server.requestTimeout = 30000

// Maintain the existing daily window independently of restarts. Deployments themselves
// must not purge deleted items, prune archives or send archive notifications.
function scheduleMaintenance() {
  const now = new Date()
  const next = new Date(now)
  next.setUTCHours(8, 20, 0, 0)
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1)
  return setTimeout(() => {
    maintenance = scheduleMaintenance()
    dailyMaintenance().catch(() => console.error('[server] scheduled maintenance failed'))
  }, next - now).unref()
}
let maintenance = scheduleMaintenance()

function shutdown() {
  clearTimeout(maintenance)
  server.close(() => pool.end().then(() => process.exit(0)).catch(fatal))
  setTimeout(() => process.exit(1), 25000).unref()
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)

export default app
