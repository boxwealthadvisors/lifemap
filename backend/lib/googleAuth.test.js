// Synthetic Google credentials only. No Google network, mailbox or production database.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto'
import { once } from 'node:events'
import { createApi, finishApi } from './http.js'
import bcrypt from 'bcryptjs'
import { PGlite } from '@electric-sql/pglite'
import { OAuth2Client } from 'google-auth-library'
let inspectGooglePayload, googleSignInConfig, assertGoogleDeployment, googleEmailAuthoritative

const db = new PGlite()
const outbox = []
const password = 'Example-1-' + randomBytes(12).toString('hex')
const webClient = '1234567890-webclient.apps.googleusercontent.com'
let server, base

function payload(extra = {}) {
  return {
    iss: 'https://accounts.google.com',
    aud: webClient,
    exp: Math.floor(Date.now() / 1000) + 600,
    sub: extra.sub || 'google-sub-1',
    email: extra.email || 'new.google@gmail.com',
    email_verified: extra.email_verified ?? true,
    nonce: extra.nonce,
    name: extra.name || 'Google User',
    ...extra,
  }
}

before(async () => {
  process.env.NODE_ENV = 'test'
  process.env.JWT_SECRET = randomBytes(32).toString('hex')
  process.env.JWT_EXPIRES_IN = '2h'
  process.env.APP_BASE_URL = 'https://app.example.org'
  process.env.GOOGLE_SIGNIN_ENABLED = 'true'
  process.env.GOOGLE_CLIENT_ID_WEB = webClient
  process.env.GOOGLE_CLIENT_ID_ANDROID = '1234567890-android.apps.googleusercontent.com'
  process.env.GOOGLE_SIGNIN_TEST = '1'
  globalThis.__googleVerify = async (token) => {
    const parsed = JSON.parse(Buffer.from(token, 'base64url').toString())
    if (parsed.forged) throw new Error('bad signature')
    return parsed
  }
  await db.exec(`
    CREATE TABLE "user" (id serial primary key, email text unique, name text, password_hash text,
      admin_id int, session_version int default 1, created_at timestamp, updated_at timestamp,
      consent_version text, consent_at timestamp, deleted_at timestamp, delete_reason text,
      failed_attempts int default 0, locked_until timestamp, last_login_at timestamp,
      password_login boolean default true);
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
      target_type text, target_id int, team_admin_id int, meta jsonb);
    CREATE TABLE deleted_items (id serial primary key, entity_type text, entity_id int, payload jsonb,
      deleted_by_role text, deleted_by_id int, reason text, purge_after timestamp, restored_at timestamp,
      deleted_at timestamp default now(), legal_hold boolean default false);
    CREATE TABLE google_identity (id serial primary key, user_id int, provider text, subject text,
      email text, created_at timestamp default now(), disconnected_at timestamp,
      unique(provider, subject), unique(user_id, provider));
    CREATE TABLE google_auth_nonce (nonce_hash text primary key, expires_at timestamp, consumed_at timestamp);
    CREATE TABLE google_token_use (token_hash text primary key, expires_at timestamp);`)
  const digest = await bcrypt.hash(password, 4)
  await db.query(`INSERT INTO "user" (id,email,name,password_hash,admin_id) VALUES
    (100,'client@example.org','Client',$1,200)`, [digest])
  await db.query("INSERT INTO admin (id,username,email,password_hash) VALUES (200,'advisor','staff@example.org',$1)", [digest])
  await db.query("INSERT INTO super_admin (id,username,email,password_hash) VALUES (300,'manager','manager@example.org',$1)", [digest])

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
    ;({ inspectGooglePayload, googleSignInConfig, assertGoogleDeployment, googleEmailAuthoritative } = await import('./googleAuth.js'))
    app.use('/api', (await import('../routes/auth.js')).default)
    app.use('/api', (await import('../routes/googleAuth.js')).default)
    app.use('/api/admin', (await import('../routes/admin.js')).default)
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
  delete globalThis.__googleVerify
})

async function call(path, status, body, token, method = body ? 'POST' : 'GET') {
  const headers = { 'content-type': 'application/json' }
  if (token) headers.authorization = 'Bearer ' + token
  const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const result = await response.json()
  assert.equal(response.status, status, method + ' ' + path + ' returned ' + response.status + ' ' + JSON.stringify(result))
  return result
}

function credential(extra) {
  return Buffer.from(JSON.stringify(payload(extra))).toString('base64url')
}

function b64url(value) {
  return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')
}

function realisticJwt(claims, signature = randomBytes(64)) {
  return `${b64url({ alg: 'RS256', typ: 'JWT', kid: 'synthetic' })}.${b64url(claims)}.${Buffer.from(signature).toString('base64url')}`
}

async function nonce() {
  return (await call('/api/google/nonce', 200, {})).nonce
}

function emailedCode() {
  return outbox.at(-1).text.match(/\b\d{6}\b/)[0]
}

async function signIn(identifier) {
  await db.query('DELETE FROM email_otp')
  const pending = await call('/api/login', 200, { identifier, password })
  const { token } = await call('/api/login/verify', 200, { pendingToken: pending.pendingToken, otp: emailedCode() })
  return token
}

test('feature flag stays off without a web client id and production refuses the test verifier', () => {
  assert.equal(googleSignInConfig({ GOOGLE_SIGNIN_ENABLED: 'true' }).enabled, false)
  assert.equal(googleSignInConfig({}).enabled, false)
  assert.throws(() => assertGoogleDeployment({ NODE_ENV: 'production', GOOGLE_SIGNIN_TEST: '1' }))
  assert.throws(() => assertGoogleDeployment({ GOOGLE_SIGNIN_ENABLED: 'true' }))
})

test('ID token audience is the web client id, not an Android package client', () => {
  const android = '1234567890-android.apps.googleusercontent.com'
  const config = googleSignInConfig({
    GOOGLE_SIGNIN_ENABLED: 'true',
    GOOGLE_CLIENT_ID_WEB: webClient,
    GOOGLE_CLIENT_ID_ANDROID: android,
  })
  assert.deepEqual(config.audiences, [webClient])
  assert.equal(config.androidClientId, android)
  assert.deepEqual(config.authorizedParties, [webClient, android])
})

test('inspect rejects forged claims: issuer, audience, expiry, nonce, subject, unverified email and foreign presenter', () => {
  const android = '1234567890-android.apps.googleusercontent.com'
  const audiences = [webClient]
  const authorizedParties = [webClient, android]
  const nonceValue = 'a'.repeat(64)
  const check = extra => inspectGooglePayload(payload({ nonce: nonceValue, ...extra }), {
    nonce: nonceValue, audiences, authorizedParties,
  })
  check()
  check({ azp: webClient })
  check({ azp: android })
  for (const bad of [
    { iss: 'https://evil.example' },
    { aud: 'other.apps.googleusercontent.com' },
    { aud: android },
    { aud: [webClient, android] },
    { exp: Math.floor(Date.now() / 1000) - 10 },
    { nonce: 'b'.repeat(64) },
    { sub: '' },
    { email_verified: false },
    { azp: '999-foreign.apps.googleusercontent.com' },
  ]) {
    assert.throws(() => check(bad))
  }
})

test('Gmail and Workspace emails are authoritative; other verified domains are not', () => {
  assert.equal(googleEmailAuthoritative('a@gmail.com'), true)
  assert.equal(googleEmailAuthoritative('a@googlemail.com'), true)
  assert.equal(googleEmailAuthoritative('a@example.org', 'example.org'), true)
  assert.equal(googleEmailAuthoritative('a@example.org'), false)
})

test('Google sign-up needs consent, creates only a client, and returning users sign in by sub', async () => {
  const n1 = await nonce()
  const created = await call('/api/google/signin', 400, { credential: credential({ nonce: n1 }), nonce: n1 })
  assert.equal(created.code, 'consent_required')
  const n2 = await nonce()
  const signup = await call('/api/google/signin', 201, {
    credential: credential({ nonce: n2, sub: 'google-sub-new' }), nonce: n2, consentAccepted: true,
  })
  assert.equal(signup.role, 'client')
  await call('/api/profile', 200, undefined, signup.token)
  const n3 = await nonce()
  const again = await call('/api/google/signin', 200, {
    credential: credential({ nonce: n3, sub: 'google-sub-new' }), nonce: n3,
  })
  assert.equal(again.user.email, 'new.google@gmail.com')
  await call('/api/logout', 200, {}, again.token)
  await call('/api/profile', 401, undefined, again.token)
})

test('non-authoritative Google emails cannot create an account or take over an existing one', async () => {
  const n1 = await nonce()
  const refused = await call('/api/google/signin', 403, {
    credential: credential({ nonce: n1, email: 'other@example.org', sub: 'google-sub-other' }),
    nonce: n1, consentAccepted: true,
  })
  assert.equal(refused.code, 'google_email_not_authoritative')
  const n2 = await nonce()
  const collision = await call('/api/google/signin', 409, {
    credential: credential({ nonce: n2, email: 'client@example.org', sub: 'google-sub-client' }), nonce: n2, consentAccepted: true,
  })
  assert.equal(collision.code, 'link_required')
})

test('existing password accounts are not silently linked and staff stay on password plus OTP or TOTP', async () => {
  const n2 = await nonce()
  await call('/api/google/signin', 403, {
    credential: credential({ nonce: n2, email: 'staff@example.org', sub: 'google-sub-staff' }), nonce: n2, consentAccepted: true,
  })
  const n3 = await nonce()
  await call('/api/google/signin', 403, {
    credential: credential({ nonce: n3, email: 'manager@example.org', sub: 'google-sub-owner' }), nonce: n3, consentAccepted: true,
  })
  const login = await call('/api/login', 200, { identifier: 'client@example.org', password })
  assert.equal(login.requiresOtp, true)
})

test('forged, replayed, cancelled and mismatched Google credentials are refused', async () => {
  const n1 = await nonce()
  await call('/api/google/signin', 401, { credential: credential({ nonce: n1, forged: true }), nonce: n1, consentAccepted: true })
  const nRetry = await nonce()
  assert.notEqual(nRetry, n1)
  await call('/api/google/signin', 400, { credential: 'short', nonce: nRetry })
  const n2 = await nonce()
  const token = credential({ nonce: n2, sub: 'google-sub-replay', email: 'replay@gmail.com' })
  await call('/api/google/signin', 201, { credential: token, nonce: n2, consentAccepted: true })
  await call('/api/google/signin', 401, { credential: token, nonce: n2, consentAccepted: true })
  const n3 = await nonce()
  await call('/api/google/signin', 401, { credential: credential({ nonce: n3, aud: 'wrong.apps.googleusercontent.com', sub: 'x' }), nonce: n3 })
})

test('explicit linking needs a signed-in session and email code, then Google can sign in', async () => {
  const token = await signIn('client@example.org')
  await call('/api/google/status', 200, undefined, token)
  await call('/api/otp', 200, { email: 'client@example.org', purpose: 'sensitive' }, token)
  const linkOtp = emailedCode()
  const n = await nonce()
  await call('/api/google/link', 400, {
    credential: credential({ nonce: n, email: 'client@example.org', sub: 'google-sub-linked' }),
    nonce: n, otp: linkOtp,
  }, token)
  await call('/api/google/link', 200, {
    credential: credential({ nonce: n, email: 'client@example.org', sub: 'google-sub-linked' }),
    nonce: n, otp: linkOtp, consentAccepted: true,
  }, token)
  const linked = await db.query(`SELECT consent_version FROM "user" WHERE id = 100`)
  assert.equal(linked.rows[0].consent_version, 'v1.2-2026-12-27')
  const status = await call('/api/google/status', 200, undefined, token)
  assert.equal(status.linked, true)
  const n2 = await nonce()
  const google = await call('/api/google/signin', 200, {
    credential: credential({ nonce: n2, email: 'client@example.org', sub: 'google-sub-linked' }), nonce: n2,
  })
  await call('/api/logout', 200, {}, google.token)
  await call('/api/profile', 401, undefined, google.token)
})

test('email change disconnects Google in the same step and the old subject cannot sign in', async () => {
  const token = await signIn('client@example.org')
  await call('/api/otp', 200, { email: 'client@example.org', purpose: 'sensitive' }, token)
  const saved = await call('/api/profile', 200, {
    email: 'moved@example.org', currentPassword: password, otp: emailedCode(),
  }, token, 'PUT')
  assert.equal(saved.user.email, 'moved@example.org')
  const n = await nonce()
  const blocked = await call('/api/google/signin', 403, {
    credential: credential({ nonce: n, email: 'client@example.org', sub: 'google-sub-linked' }), nonce: n,
  })
  assert.equal(blocked.code, 'google_relink_required')
  await db.query(`UPDATE "user" SET email = 'client@example.org' WHERE id = 100`)
  await db.query(`UPDATE google_identity SET disconnected_at = NULL, email = 'client@example.org' WHERE user_id = 100`)
})

test('unlink revokes sessions and a locked account cannot use Google', async () => {
  const token = await signIn('client@example.org')
  await call('/api/otp', 200, { email: 'client@example.org', purpose: 'sensitive' }, token)
  const unlinked = await call('/api/google/unlink', 200, { otp: emailedCode(), password }, token)
  assert.equal(unlinked.reauthRequired, true)
  await call('/api/profile', 401, undefined, token)
  const n = await nonce()
  await call('/api/google/signin', 403, {
    credential: credential({ nonce: n, email: 'client@example.org', sub: 'google-sub-linked' }), nonce: n,
  })
  await db.query(`UPDATE google_identity SET disconnected_at = NULL WHERE user_id = 100`)
  await db.query(`UPDATE "user" SET locked_until = NOW() + INTERVAL '15 minutes' WHERE id = 100`)
  const n2 = await nonce()
  await call('/api/google/signin', 429, {
    credential: credential({ nonce: n2, email: 'client@example.org', sub: 'google-sub-linked' }), nonce: n2,
  })
  await db.query(`UPDATE "user" SET locked_until = NULL, failed_attempts = 0 WHERE id = 100`)
})

test('Google-only users recover a password through reset, then password login works', async () => {
  const n = await nonce()
  const created = await call('/api/google/signin', 201, {
    credential: credential({ nonce: n, sub: 'google-sub-recover', email: 'recover@gmail.com' }),
    nonce: n, consentAccepted: true,
  })
  const profile = await call('/api/profile', 200, undefined, created.token)
  assert.equal(profile.user.password_login, false)
  await call('/api/forgot-password', 200, { emailOrUsername: 'recover@gmail.com' })
  let link = null
  for (let i = 0; i < 20 && !link; i++) {
    link = outbox.at(-1)?.text?.match(/#token=([a-f0-9]{64})/)
    if (!link) await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.ok(link)
  const nextPassword = password + 'R'
  await call('/api/reset-password', 200, { token: link[1], password: nextPassword })
  await call('/api/profile', 401, undefined, created.token)
  const pending = await call('/api/login', 200, { identifier: 'recover@gmail.com', password: nextPassword })
  assert.equal(pending.requiresOtp, true)
})

test('admin email change and soft-delete disconnect Google; restore does not turn it back on', async () => {
  const advisor = await signIn('advisor')
  await db.query(`UPDATE google_identity SET disconnected_at = NULL, email = 'client@example.org' WHERE user_id = 100`)
  await call('/api/admin/admin/users/100', 200, { email: 'advisor-moved@example.org' }, advisor, 'PUT')
  const n = await nonce()
  await call('/api/google/signin', 403, {
    credential: credential({ nonce: n, email: 'client@example.org', sub: 'google-sub-linked' }), nonce: n,
  })
  await db.query(`UPDATE "user" SET email = 'client@example.org' WHERE id = 100`)
  await db.query(`UPDATE google_identity SET disconnected_at = NULL, email = 'client@example.org' WHERE user_id = 100`)
  await call('/api/admin/admin/users/100', 200, { reason: 'test close' }, advisor, 'DELETE')
  const n2 = await nonce()
  await call('/api/google/signin', 403, {
    credential: credential({ nonce: n2, email: 'client@example.org', sub: 'google-sub-linked' }), nonce: n2,
  })
  const items = await db.query(`SELECT id FROM deleted_items WHERE entity_type = 'user' AND entity_id = 100 ORDER BY id DESC LIMIT 1`)
  const owner = await signIn('manager')
  await call('/api/admin/deleted-items/' + items.rows[0].id + '/restore', 200, {}, owner)
  const n3 = await nonce()
  const restored = await call('/api/google/signin', 403, {
    credential: credential({ nonce: n3, email: 'client@example.org', sub: 'google-sub-linked' }), nonce: n3,
  })
  assert.equal(restored.code, 'google_relink_required')
})

test('concurrent Google sign-ups for the same subject create one account', async () => {
  const n1 = await nonce()
  const n2 = await nonce()
  const body = sub => ({ credential: credential({ nonce: sub.n, sub: 'google-sub-race', email: 'race@gmail.com' }), nonce: sub.n, consentAccepted: true })
  const results = await Promise.all([
    fetch(base + '/api/google/signin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body({ n: n1 })) }),
    fetch(base + '/api/google/signin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body({ n: n2 })) }),
  ])
  const statuses = results.map(r => r.status).sort()
  assert.ok(statuses.includes(201))
  assert.ok(statuses.every(s => s === 201 || s === 200 || s === 409))
  const rows = await db.query(`SELECT count(*)::int AS n FROM google_identity WHERE subject = 'google-sub-race'`)
  assert.equal(rows.rows[0].n, 1)
})

test('google-auth-library rejects a realistically structured invalid-signature JWT', async () => {
  const { verifyGoogleIdToken } = await import('./googleAuth.js')
  const previous = process.env.GOOGLE_SIGNIN_TEST
  process.env.GOOGLE_SIGNIN_TEST = ''
  const forged = realisticJwt(payload({ nonce: 'a'.repeat(64), sub: 'google-sub-lib' }))
  assert.ok(forged.length > 20)
  assert.equal(forged.split('.').length, 3)
  try {
    await assert.rejects(() => verifyGoogleIdToken(forged, 'a'.repeat(64)))
  } finally {
    process.env.GOOGLE_SIGNIN_TEST = previous
  }
})

test('google-auth-library accepts a synthetic signed JWT and inspect still checks nonce and audience', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const nonceValue = 'c'.repeat(64)
  const claims = payload({
    nonce: nonceValue, sub: 'google-sub-signed', email: 'signed@gmail.com',
    iat: Math.floor(Date.now() / 1000) - 5,
  })
  const unsigned = `${b64url({ alg: 'RS256', typ: 'JWT', kid: 'synthetic' })}.${b64url(claims)}`
  const signature = cryptoSign('RSA-SHA256', Buffer.from(unsigned), privateKey)
  const token = `${unsigned}.${signature.toString('base64url')}`
  const client = new OAuth2Client()
  const ticket = await client.verifySignedJwtWithCertsAsync(
    token,
    { synthetic: publicKey.export({ type: 'pkcs1', format: 'pem' }) },
    webClient,
    ['accounts.google.com', 'https://accounts.google.com']
  )
  const identity = inspectGooglePayload(ticket.getPayload(), {
    nonce: nonceValue, audiences: [webClient], authorizedParties: [webClient],
  })
  assert.equal(identity.email, 'signed@gmail.com')
  assert.throws(() => inspectGooglePayload(ticket.getPayload(), {
    nonce: 'd'.repeat(64), audiences: [webClient], authorizedParties: [webClient],
  }))
  const digest = createHash('sha256').update(token).digest('hex')
  assert.equal(digest.length, 64)
})

test('disabled Google sign-in leaves password and OTP login unchanged', async () => {
  const previous = process.env.GOOGLE_SIGNIN_ENABLED
  process.env.GOOGLE_SIGNIN_ENABLED = 'false'
  try {
    const config = await call('/api/google/config', 200)
    assert.equal(config.enabled, false)
    await call('/api/google/nonce', 404, {})
    await db.query('DELETE FROM email_otp')
    const login = await call('/api/login', 200, { identifier: 'advisor', password })
    assert.equal(login.requiresOtp, true)
    const token = await signIn('advisor')
    await call('/api/admin/admin/users', 200, undefined, token)
  } finally {
    process.env.GOOGLE_SIGNIN_ENABLED = previous
  }
})
