// Feature-off rollback on a schema that has never received the Google migration.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createApi, finishApi } from './http.js'
import bcrypt from 'bcryptjs'
import { PGlite } from '@electric-sql/pglite'

const db = new PGlite()
const outbox = []
const password = 'Example-1-' + randomBytes(12).toString('hex')
let server, base

before(async () => {
  process.env.NODE_ENV = 'test'
  process.env.JWT_SECRET = randomBytes(32).toString('hex')
  process.env.JWT_EXPIRES_IN = '2h'
  process.env.APP_BASE_URL = 'https://app.example.org'
  process.env.GOOGLE_SIGNIN_ENABLED = 'false'
  delete process.env.GOOGLE_SIGNIN_TEST
  await db.exec(`
    CREATE TABLE "user" (id serial primary key, email text unique, name text, password_hash text,
      admin_id int, session_version int default 1, created_at timestamp, updated_at timestamp,
      consent_version text, consent_at timestamp, deleted_at timestamp, failed_attempts int default 0,
      locked_until timestamp, last_login_at timestamp);
    CREATE TABLE admin (LIKE "user" INCLUDING DEFAULTS, username text, is_active bool default true,
      totp_secret text, totp_pending_secret text);
    CREATE TABLE super_admin (LIKE admin INCLUDING DEFAULTS);
    CREATE TABLE financial_profile (user_id int, age int, lifespan_years int,
      income_growth_rate numeric, asset_growth_rate numeric, inflation_rate numeric, created_at timestamp);
    CREATE TABLE auth_session (id serial primary key, jti text unique, role text, subject_id int,
      revoked_at timestamp, last_seen_at timestamp default now(), user_agent text, ip text);
    CREATE TABLE email_otp (id serial primary key, email text, code_hash text, purpose varchar(40),
      expires_at timestamp, attempts int default 0, consumed_at timestamp, created_at timestamp default now());
    CREATE TABLE password_reset_token (id serial primary key, role text, subject_id int, email text,
      token_hash text, purpose text, expires_at timestamp, used_at timestamp, created_at timestamp default now());
    CREATE TABLE activity_log (actor_role text, actor_id int, actor_label text, action text,
      target_type text, target_id int, team_admin_id int, meta jsonb);`)
  const digest = await bcrypt.hash(password, 4)
  await db.query(`INSERT INTO "user" (id,email,name,password_hash) VALUES (100,'legacy@example.org','Legacy',$1)`, [digest])

  let ready = Promise.resolve()
  const pool = {
    async connect() {
      const prior = ready
      let release
      ready = new Promise(resolve => { release = resolve })
      await prior
      return { query: db.query.bind(db), release }
    },
    async query(...args) {
      const lease = await pool.connect()
      try { return await lease.query(...args) } finally { lease.release() }
    },
  }
  globalThis.__authTest = { pool, send: async message => outbox.push(message) }
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === '../config/database.js') return {
        url: 'data:text/javascript,export default globalThis.__authTest.pool', shortCircuit: true,
      }
      if (name === './mailer.js') return {
        url: 'data:text/javascript,export const sendMail=globalThis.__authTest.send', shortCircuit: true,
      }
      if (name === 'pg' || name === 'nodemailer') throw new Error('Unexpected external connection')
      return next(name, context)
    },
  })
  const app = createApi({ NODE_ENV: 'production', CORS_ORIGIN: process.env.APP_BASE_URL })
  try {
    app.use('/api', (await import('../routes/auth.js')).default)
    app.use('/api', (await import('../routes/googleAuth.js')).default)
  } finally {
    hooks.deregister()
    delete globalThis.__authTest
  }
  server = finishApi(app).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = 'http://127.0.0.1:' + server.address().port
})

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve))
  await db.close()
})

async function call(path, status, body, token, method = body ? 'POST' : 'GET') {
  const headers = { 'content-type': 'application/json' }
  if (token) headers.authorization = 'Bearer ' + token
  const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const result = await response.json()
  assert.equal(response.status, status, method + ' ' + path + ' returned ' + response.status + ' ' + JSON.stringify(result))
  return result
}

function emailedCode() {
  return outbox.at(-1).text.match(/\b\d{6}\b/)[0]
}

test('password profile, change and reset work when Google is off and password_login was never migrated', async () => {
  const pending = await call('/api/login', 200, { identifier: 'legacy@example.org', password })
  const { token } = await call('/api/login/verify', 200, { pendingToken: pending.pendingToken, otp: emailedCode() })
  const profile = await call('/api/profile', 200, undefined, token)
  assert.equal(profile.user.email, 'legacy@example.org')
  assert.equal(profile.user.password_login, true)
  await call('/api/otp', 200, { email: 'legacy@example.org', purpose: 'sensitive' }, token)
  await call('/api/change-password', 200, {
    currentPassword: password, newPassword: password + '2', otp: emailedCode(),
  }, token)
  await call('/api/forgot-password', 200, { emailOrUsername: 'legacy@example.org' })
  let link = null
  for (let i = 0; i < 20 && !link; i++) {
    link = outbox.at(-1)?.text?.match(/#token=([a-f0-9]{64})/)
    if (!link) await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.ok(link)
  await call('/api/reset-password', 200, { token: link[1], password: password + '3' })
  const again = await call('/api/login', 200, { identifier: 'legacy@example.org', password: password + '3' })
  assert.equal(again.requiresOtp, true)
  await call('/api/google/nonce', 404, {})
})
