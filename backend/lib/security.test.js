// In-memory PostgreSQL and a synthetic mail sink. No external DB, credentials or mail transport.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createApi, finishApi } from './http.js'
import bcrypt from 'bcryptjs'
import { PGlite } from '@electric-sql/pglite'
import { decryptTotpSecret, encryptTotpSecret, generateTotpSecret, totpAt } from './totp.js'
import { signPending, readPending, verifySession } from './authTokens.js'

const db = new PGlite()
const outbox = []
const password = 'Example-1-' + randomBytes(12).toString('hex')
let server, base, security

before(async () => {
  process.env.JWT_SECRET = randomBytes(32).toString('hex')
  process.env.TOTP_ENC_KEY = randomBytes(32).toString('hex')
  process.env.JWT_EXPIRES_IN = '2h'
  process.env.APP_BASE_URL = 'https://app.example.org'
  await db.exec(`
    CREATE TABLE "user" (id serial primary key, email text unique, name text, password_hash text,
      admin_id int, session_version int default 1, created_at timestamp, updated_at timestamp,
      consent_version text, consent_at timestamp, deleted_at timestamp, failed_attempts int default 0,
      locked_until timestamp, last_login_at timestamp, password_login boolean default true);
    CREATE TABLE admin (LIKE "user" INCLUDING DEFAULTS, username text, is_active bool default true,
      totp_secret text, totp_pending_secret text);
    CREATE TABLE super_admin (LIKE admin INCLUDING DEFAULTS);
    CREATE TABLE financial_profile (user_id int, age int, lifespan_years int,
      income_growth_rate numeric, asset_growth_rate numeric, inflation_rate numeric, created_at timestamp);
    CREATE TABLE auth_session (id serial primary key, jti text unique, role text, subject_id int,
      revoked_at timestamp, last_seen_at timestamp default now(), user_agent text, ip text);
    CREATE TABLE password_reset_token (id serial primary key, role text, subject_id int, email text,
      token_hash text, purpose text, expires_at timestamp, used_at timestamp, created_at timestamp default now());
    CREATE TABLE email_otp (id serial primary key, email text, code_hash text, purpose varchar(40),
      expires_at timestamp, attempts int default 0, consumed_at timestamp, created_at timestamp default now());
    CREATE TABLE activity_log (actor_role text, actor_id int, actor_label text, action text,
      target_type text, target_id int, team_admin_id int, meta jsonb);`)
  const digest = await bcrypt.hash(password, 4)
  await db.query(`INSERT INTO "user" (id,email,password_hash,admin_id) VALUES
    (100,'client@example.org',$1,200), (101,'second@example.org',$1,201)`, [digest])
  await db.query("INSERT INTO admin (id,username,email,password_hash) VALUES (200,'advisor','staff@example.org',$1)", [digest])
  await db.query("INSERT INTO super_admin (id,username,email,password_hash) VALUES (300,'manager','manager@example.org',$1)", [digest])

  // PGlite has one connection. Give each transaction an exclusive lease.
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
    security = await import('./security.js')
    app.use('/api', (await import('../routes/auth.js')).default)
    app.use('/api/admin', (await import('../routes/admin.js')).default)
    const { authenticateAdmin } = await import('../middleware/adminAuth.js')
    const { setAdminUserContext } = await import('../middleware/adminUserContext.js')
    app.use('/context', authenticateAdmin, setAdminUserContext, (req,res) => res.json({ id: req.user.id }))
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
  const response = await fetch(base + path, { method, headers, body: JSON.stringify(body) })
  const result = await response.json()
  assert.equal(response.status, status, method + ' ' + path + ' returned ' + response.status)
  assert.equal(Object.hasOwn(result, 'devCode'), false)
  return result
}

function emailedCode() {
  return outbox.at(-1).text.match(/\b\d{6}\b/)[0]
}

async function signIn(identifier) {
  const { pendingToken } = await call('/api/login', 200, { identifier, password })
  const otp = emailedCode()
  const { token } = await call('/api/login/verify', 200, { pendingToken, otp })
  return token
}

test('production links require a secure origin independent of the CORS allowlist', () => {
  const env = { NODE_ENV: 'production', CORS_ORIGIN: 'https://preview.example.org' }
  assert.equal(security.publicAppOrigin(env), 'https://lifemap.finance')
  assert.throws(() => security.publicAppOrigin({ ...env, APP_BASE_URL: 'http://app.example.org' }))
  assert.throws(() => security.publicAppOrigin({ ...env, APP_BASE_URL: 'https://app.example.org/#redirect' }))
  assert.equal(security.publicAppOrigin({ ...env, APP_BASE_URL: 'https://app.example.org/' }), 'https://app.example.org')
})

test('secret protection fails closed without configured keys', () => {
  const { TOTP_ENC_KEY, JWT_SECRET } = process.env
  try {
    delete process.env.TOTP_ENC_KEY
    delete process.env.JWT_SECRET
    assert.throws(() => encryptTotpSecret(generateTotpSecret()))
    assert.throws(() => security.hashToken('test'))
  } finally {
    process.env.TOTP_ENC_KEY = TOTP_ENC_KEY
    process.env.JWT_SECRET = JWT_SECRET
  }
})

test('separate token purposes and no validation echo of passwords, codes or links', async () => {
  const pending = signPending('client', { id: 100 })
  assert.equal(readPending(pending).id, 100)
  assert.throws(() => verifySession(pending))
  await call('/api/profile', 403, undefined, pending)
  const failed = await call('/api/reset-password', 400, { token: 'invalid-link', password: 'weak-value' })
  assert.doesNotMatch(JSON.stringify(failed), /invalid-link|weak-value|"value":/)
  assert.ok(security.validateStrongPassword('Valid-123' + 'ह'.repeat(22)))
  assert.ok(security.validateStrongPassword([password]))
  await call('/api/otp', 400, { email: 'client@example.org', purpose: 'login' })
  await call('/api/otp', 400, { email: ['client@example.org', 'second@example.org'] })
})

test('one signup, one session and atomic duplicate code claims', async () => {
  const email = 'signup@example.org'
  await call('/api/otp', 200, { email })
  const data = { email, password, name: 'Example User', consentAccepted: true, otp: emailedCode() }
  const { token } = await call('/api/register', 201, data)
  await call('/api/register', 400, data)
  assert.equal(readPending(token), null)
  await call('/api/profile', 200, undefined, token)
  await call('/api/logout', 200, {}, token)
  await call('/api/profile', 401, undefined, token)
  const results = await Promise.all([security.issueOtp(email, 'test'), security.issueOtp(email, 'test')])
  assert.equal(results.filter(r => r.status === 429).length, 1)
  const code = results.find(r => r.code).code
  const claims = await Promise.all([security.consumeOtp(email, 'test', code), security.consumeOtp(email, 'test', code)])
  assert.equal(claims.filter(r => r.id).length, 1)
})

test('codes are per-account and cannot outlive the attempt limit or clock', async () => {
  const email = 'pending@example.org'
  const client = security.accountPurpose('login', 'client', { id: 1 })
  const staff = security.accountPurpose('login', 'admin', { id: 1 })
  const { code } = await security.issueOtp(email, client)
  assert.ok((await security.consumeOtp(email, staff, code)).error)
  const wrong = code === '123456' ? '654321' : '123456'
  await db.query('UPDATE email_otp SET attempts = $1 WHERE email = $2', [security.MAX_FAILED_ATTEMPTS - 1, email])
  assert.ok((await security.consumeOtp(email, client, wrong)).error)
  assert.ok((await security.consumeOtp(email, client, code)).error)
  const expires = await security.issueOtp(email, staff)
  await db.query('UPDATE email_otp SET expires_at = NOW() WHERE email = $1', [email])
  assert.ok((await security.consumeOtp(email, staff, expires.code)).error)
})

test('server enforces idle expiry, binds challenges to session version and prevents stale sessions', async () => {
  const token = await signIn('client@example.org')
  const { jti } = verifySession(token)
  await db.query("UPDATE auth_session SET last_seen_at = NOW() - INTERVAL '61 minutes' WHERE jti = $1", [jti])
  await call('/api/profile', 401, undefined, token)
  await call('/api/profile', 401, undefined, token)
  await db.query("UPDATE auth_session SET last_seen_at = NULL WHERE jti = $1", [jti])
  await call('/api/profile', 401, undefined, token)
  const pendingToken = signPending('client', { id: 100, session_version: 1 })
  await security.revokeAllSessions('client', 100)
  await call('/api/login/resend', 401, { pendingToken })
  await call('/api/login/verify', 401, { pendingToken, otp: '123456' })
  assert.equal(await security.createSession({ role: 'client', subjectId: 100, jti: security.newJti(), version: 1 }), false)
})

test('client email and password changes revoke old proofs and preserve only the intended session', async () => {
  const email = 'settings@example.org'
  const next = 'verified@example.org'
  await call('/api/otp', 200, { email })
  const { token } = await call('/api/register', 201,
    { email, password, name: 'Settings', consentAccepted: true, otp: emailedCode() })
  const other = await signIn(email)
  await call('/api/otp', 200, { email, purpose: 'sensitive' }, token)
  const saved = await call('/api/profile', 200, { email: next, currentPassword: password, otp: emailedCode() }, token, 'PUT')
  assert.equal(saved.user.email, next)
  await call('/api/profile', 401, undefined, other)
  await call('/api/otp', 200, { email: next, purpose: 'sensitive' }, token)
  await call('/api/change-password', 200, { currentPassword: password, newPassword: password + '1', otp: emailedCode() }, token)
  await call('/api/profile', 401, undefined, token)
})

test('reset checks mailbox and consumes all outstanding links and sessions together', async () => {
  const email = 'second@example.org'
  const session = await signIn(email)
  const issue = purpose => security.createResetOrInviteToken({ role: 'client', subjectId: 101, email, purpose, ttlMs: 60000 })
  const stale = await issue('reset')
  await db.exec(`UPDATE "user" SET email='updated@example.org' WHERE id=101`)
  assert.equal(await security.resetPasswordWithToken(stale, password), null)
  await db.exec(`UPDATE "user" SET email='second@example.org' WHERE id=101`)
  const invite = await issue('invite')
  const token = await issue('reset')
  assert.equal(await security.createResetOrInviteToken({
    role: 'client', subjectId: 101, email, purpose: 'reset', ttlMs: 60000, throttle: true,
  }), null)
  const link = new URL(security.resetLink(token))
  assert.equal(link.search, '')
  assert.equal(link.hash, '#token=' + token)
  const changed = await Promise.all([security.resetPasswordWithToken(token, password), security.resetPasswordWithToken(token, password)])
  assert.equal(changed.filter(Boolean).length, 1)
  await call('/api/profile', 401, undefined, session)
  await call('/api/reset-password', 400, { token: invite, password })
})

test('restoring a register never attaches another client’s profile or linked expenses', async () => {
  await db.exec(`
    ALTER TABLE financial_profile ADD COLUMN id serial primary key;
    INSERT INTO financial_profile (id, user_id) VALUES (50,101);
    CREATE TABLE assets (id int primary key, user_id int, profile_id int);
  `)
  await security.restoreRegisterRow(db, {
    entity_type: 'assets', payload: { id: 1, user_id: 100, profile_id: 50 },
  })
  const restored = await db.query('SELECT user_id, profile_id FROM assets WHERE id=1')
  assert.deepEqual(restored.rows, [{ user_id: 100, profile_id: null }])
  await assert.rejects(security.restoreRegisterRow(db, {
    entity_type: 'assets', payload: { id: 2, user_id: 100, _linkedExpenses: [{ id: 99, user_id: 101 }] },
  }), { statusCode: 409 })
})

test('advisors only act on assigned clients, with no inference from write record IDs', async () => {
  const token = await signIn('advisor')
  await call('/context/asset/100', 200, undefined, token)
  await call('/context/asset/101', 403, undefined, token)
  await call('/context/asset/101?userId=100', 403, undefined, token)
  await call('/context/asset/100', 400, {}, token, 'PUT')
  await call('/context/asset/55?userId=100', 403, { userId: 101 }, token, 'PUT')
  await call('/context/asset/55?userId=100', 200, {}, token, 'PUT')
  await call('/api/admin/super-admin/admins', 403, undefined, token)
  await call('/api/otp', 200, { email: 'staff@example.org', purpose: 'sensitive' }, token)
  const updated = await call('/api/admin/admin/profile', 200,
    { username: 'advisor2', current_password: password, otp: emailedCode() }, token, 'PUT')
  assert.equal(updated.reauthRequired, true)
  await call('/api/admin/admin/profile', 401, undefined, token)
})

test('staff authenticator uses authenticated encryption and consumes the same challenge as email', async () => {
  const secret = generateTotpSecret()
  const ciphertext = encryptTotpSecret(secret)
  assert.equal(decryptTotpSecret(ciphertext), secret)
  const damaged = ciphertext.split(':')
  damaged[3] = Buffer.alloc(4).toString('base64')
  assert.equal(decryptTotpSecret(damaged.join(':')), null)
  await db.query('UPDATE super_admin SET totp_secret=$1 WHERE id=300', [ciphertext])
  const { pendingToken } = await call('/api/login', 200, { identifier: 'manager', password })
  const emailOtp = emailedCode()
  const { token } = await call('/api/login/verify', 200, { pendingToken, otp: totpAt(secret) })
  await call('/api/login/verify', 400, { pendingToken, otp: emailOtp })
  await call('/api/totp/status', 200, undefined, token)
  await call('/api/profile', 403, undefined, token)
})
