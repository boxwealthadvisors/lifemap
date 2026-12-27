// Isolated local Google Sign-In API. PGlite only. Never reads DATABASE_URL, .env, or a production database.
//   node backend/scripts/local-google-test.mjs
// Requires GOOGLE_SIGNIN_ENABLED and GOOGLE_CLIENT_ID_WEB in the process environment.
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'

const blocked = [
  'DATABASE_URL', 'DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'RENDER',
  'RESEND_API_KEY', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_SECURE',
  'MAIL_FROM', 'OPENAI_API_KEY', 'LOG_ARCHIVE_WEBHOOK_URL', 'CLASSIFIER_SERVICE_URL',
  'JWT_SECRET', 'TOTP_ENC_KEY', 'GOOGLE_SIGNIN_TEST',
]
for (const key of blocked) delete process.env[key]
if (process.env.NODE_ENV === 'production' || process.env.GOOGLE_SIGNIN_TEST) {
  console.error('Refusing to start the local Google test in production or with the synthetic verifier')
  process.exit(1)
}
if (process.env.GOOGLE_SIGNIN_ENABLED !== 'true' || !process.env.GOOGLE_CLIENT_ID_WEB) {
  console.error('Set GOOGLE_SIGNIN_ENABLED=true and GOOGLE_CLIENT_ID_WEB before starting the local Google test')
  process.exit(1)
}

const port = Number(process.env.PORT || 10000)
const controlPort = Number(process.env.GOOGLE_TEST_CONTROL_PORT || port + 1)
process.env.NODE_ENV = 'test'
process.env.PORT = String(port)
process.env.HOST = '127.0.0.1'
process.env.JWT_SECRET = randomBytes(32).toString('hex')
process.env.JWT_EXPIRES_IN ||= '2h'
process.env.APP_BASE_URL = 'http://localhost:5174'
// Web GIS stays on loopback. The QA APK uses its own WebView origin, never the live site.
process.env.CORS_ORIGIN = port === 4410
  ? 'http://localhost:5174,http://127.0.0.1:5174,https://qa.lifemap.local'
  : 'http://localhost:5174,http://127.0.0.1:5174'
process.env.ENABLE_EXTERNAL_CLASSIFICATION = 'false'

if (process.env.DATABASE_URL || process.env.SMTP_HOST || process.env.RESEND_API_KEY || process.env.RENDER) {
  console.error('Local Google test refused leftover production credentials or mail settings')
  process.exit(1)
}
if (/lifemap\.finance|onrender\.com/i.test(process.env.CORS_ORIGIN) || /lifemap\.finance|onrender\.com/i.test(process.env.APP_BASE_URL)) {
  console.error('Local Google test refused a production origin')
  process.exit(1)
}

const db = new PGlite()
const mails = []
let tail = Promise.resolve()
async function lock() {
  const prior = tail
  let release
  tail = new Promise(resolve => { release = resolve })
  await prior
  return release
}
const run = async (q, args) => {
  const text = typeof q === 'string' ? q : q.text
  const values = args ?? q.values
  const result = await db.query(text, values)
  return { ...result, rowCount: result.rows.length || result.affectedRows || 0 }
}
class Pool {
  on() {}
  async query(q, args) { const free = await lock(); try { return await run(q, args) } finally { free() } }
  async connect() { const free = await lock(); return { query: run, release: free } }
  async end() { await db.close() }
}

globalThis.__localGoogle = { pool: new Pool(), sendMail: async mail => { mails.push(mail) } }
const inline = source => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true })
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'pg') return inline('export default { Pool: class { constructor(){ return globalThis.__localGoogle.pool } } }')
    if (specifier === 'dotenv') return inline('export default { config() {} }')
    if (specifier.endsWith('/mailer.js') || specifier.endsWith('/config/database.js')) {
      if (specifier.endsWith('/mailer.js')) return inline('export const sendMail = globalThis.__localGoogle.sendMail')
      return inline('export default globalThis.__localGoogle.pool')
    }
    return next(specifier, context)
  },
})

const generated = await readFile(new URL('./init-render-db-generated.js', import.meta.url), 'utf8')
for (const [, table, body] of generated.replaceAll('\r', '').matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\)\n/g)) {
  await db.exec(`CREATE TABLE "${table}" (${body
    .replace(/id INTEGER NOT NULL DEFAULT nextval\([^)]*\)/, 'id SERIAL')
    .replace(/REFERENCES user\(/g, 'REFERENCES "user"(')})`)
}

await import(pathToFileURL(fileURLToPath(new URL('../server.js', import.meta.url))).href)

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  res.setHeader('Content-Type', 'application/json')
  if (url.pathname === '/otp') {
    const mail = mails.findLast(item => item.to === url.searchParams.get('email'))
    const code = mail && `${mail.text || ''} ${mail.html || ''}`.match(/\b\d{6}\b/)?.[0]
    res.end(JSON.stringify({ sent: mails.length, code: code || null }))
    return
  }
  res.statusCode = 404
  res.end('{}')
}).listen(controlPort, '127.0.0.1', () => {
  console.log(`[local-google] API http://127.0.0.1:${port} control http://127.0.0.1:${controlPort}`)
})
