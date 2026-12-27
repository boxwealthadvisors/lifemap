// Real PostgreSQL only. Uses a throwaway local server from LIFEMAP_TEST_PG, never port 5432.
// Route races use the generated previous-version schema plus the existing maintenance script.
// Google-only migration is verified separately in migrateGoogleSignin.pg.test.js.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import bcrypt from 'bcryptjs'
import { createApi, finishApi } from './http.js'

const urlText = process.env.LIFEMAP_TEST_PG
const enabled = Boolean(urlText)
const password = 'Example-1-' + randomBytes(12).toString('hex')
const webClient = '1234567890-webclient.apps.googleusercontent.com'
const outbox = []
let adminUrl, pool, server, base, dbName

function assertThrowaway(url) {
  assert.ok(url.hostname === '127.0.0.1' && url.port && url.port !== '5432', 'Tests only use a separate local server, never the usual port')
}

async function applyGeneratedSchema(db) {
  const sql = (await readFile(new URL('../scripts/init-render-db-generated.js', import.meta.url), 'utf8')).replaceAll('\r', '')
  for (const [, table, body] of sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\)\n/g)) {
    await db.query(`CREATE TABLE "${table}" (${body
      .replace(/id INTEGER NOT NULL DEFAULT nextval\([^)]*\)/, 'id SERIAL')
      .replace(/REFERENCES user\(/g, 'REFERENCES "user"(')})`)
  }
}

async function googleSchema(db) {
  const columns = await db.query(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'user' AND column_name = 'password_login'`)
  const tables = await db.query(`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name IN ('google_identity', 'google_auth_nonce', 'google_token_use')
    ORDER BY 1`)
  const disconnected = await db.query(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'google_identity' AND column_name = 'disconnected_at'`)
  return {
    passwordLogin: columns.rows.length === 1,
    tables: tables.rows.map(row => row.table_name),
    disconnected: disconnected.rows.length === 1,
  }
}

before(async () => {
  if (!enabled) return
  adminUrl = new URL(urlText)
  assertThrowaway(adminUrl)
  const { default: pg } = await import('pg')
  dbName = 'lifemap_google_' + process.pid + '_' + Math.random().toString(36).slice(2, 8)
  const admin = new pg.Client({ connectionString: adminUrl.href })
  await admin.connect()
  await admin.query('CREATE DATABASE ' + dbName)
  await admin.end()
  const dbUrl = new URL(adminUrl.href)
  dbUrl.pathname = '/' + dbName
  pool = new pg.Pool({ connectionString: dbUrl.href, max: 8 })

  process.env.NODE_ENV = 'test'
  process.env.JWT_SECRET = randomBytes(32).toString('hex')
  process.env.JWT_EXPIRES_IN = '2h'
  process.env.APP_BASE_URL = 'http://127.0.0.1:5174'
  process.env.CORS_ORIGIN = 'http://127.0.0.1:5174'
  process.env.GOOGLE_SIGNIN_ENABLED = 'true'
  process.env.GOOGLE_CLIENT_ID_WEB = webClient
  process.env.GOOGLE_CLIENT_ID_ANDROID = '1234567890-android.apps.googleusercontent.com'
  process.env.GOOGLE_SIGNIN_TEST = '1'
  globalThis.__googleVerify = async (token) => {
    const parsed = JSON.parse(Buffer.from(token, 'base64url').toString())
    if (parsed.forged) throw new Error('bad signature')
    return parsed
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
  const app = createApi({ NODE_ENV: 'test', CORS_ORIGIN: process.env.CORS_ORIGIN }, pool)
  try {
    app.use('/api', (await import('../routes/auth.js')).default)
    app.use('/api', (await import('../routes/googleAuth.js')).default)
    app.use('/api/admin', (await import('../routes/admin.js')).default)
  } finally {
    hooks.deregister()
  }
  server = finishApi(app).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = 'http://127.0.0.1:' + server.address().port
})

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve))
  if (pool) await pool.end()
  if (enabled && dbName) {
    const { default: pg } = await import('pg')
    const drop = new pg.Client({ connectionString: adminUrl.href })
    await drop.connect()
    await drop.query('DROP DATABASE IF EXISTS ' + dbName)
    await drop.end()
  }
  delete globalThis.__googleVerify
  delete globalThis.__authTest
})

async function call(path, status, body, token, method = body ? 'POST' : 'GET') {
  const headers = { 'content-type': 'application/json' }
  if (token) headers.authorization = 'Bearer ' + token
  const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const result = await response.json()
  if (status != null) {
    assert.equal(response.status, status, method + ' ' + path + ' returned ' + response.status + ' ' + JSON.stringify(result))
  }
  return { status: response.status, body: result }
}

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

function credential(extra) {
  return Buffer.from(JSON.stringify(payload(extra))).toString('base64url')
}

async function nonce() {
  return (await call('/api/google/nonce', 200, {})).body.nonce
}

function emailedCode() {
  return outbox.at(-1).text.match(/\b\d{6}\b/)[0]
}

async function signIn(identifier) {
  await pool.query('DELETE FROM email_otp')
  const pending = await call('/api/login', 200, { identifier, password })
  const verified = await call('/api/login/verify', 200, { pendingToken: pending.body.pendingToken, otp: emailedCode() })
  return verified.body.token
}

async function seedClient(email) {
  const digest = await bcrypt.hash(password, 4)
  const inserted = await pool.query(
    `INSERT INTO "user" (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id`,
    [email, 'Client', digest]
  )
  return inserted.rows[0].id
}

test('actual migration creates Google schema twice on fresh and existing PostgreSQL', { skip: !enabled }, async () => {
  await applyGeneratedSchema(pool)
  const { ensureLifemapMockupSchema } = await import('../scripts/ensure-lifemap-mockup-schema.js')
  await ensureLifemapMockupSchema(pool)
  await ensureLifemapMockupSchema(pool)
  const fresh = await googleSchema(pool)
  assert.equal(fresh.passwordLogin, true)
  assert.deepEqual(fresh.tables, ['google_auth_nonce', 'google_identity', 'google_token_use'])
  assert.equal(fresh.disconnected, true)

  await pool.query(`ALTER TABLE public."user" ADD COLUMN IF NOT EXISTS password_login BOOLEAN DEFAULT TRUE`)
  await ensureLifemapMockupSchema(pool)
  const existing = await googleSchema(pool)
  assert.equal(existing.passwordLogin, true)
  assert.deepEqual(existing.tables, ['google_auth_nonce', 'google_identity', 'google_token_use'])

  const digest = await bcrypt.hash(password, 4)
  await pool.query(`INSERT INTO admin (username, email, password_hash) VALUES ('advisor', 'staff@example.org', $1)`, [digest])
  await pool.query(`INSERT INTO super_admin (username, email, password_hash) VALUES ('manager', 'manager@example.org', $1)`, [digest])
})

async function liveSessions(userId) {
  const rows = await pool.query(
    `SELECT jti FROM auth_session WHERE role = 'client' AND subject_id = $1 AND revoked_at IS NULL`,
    [userId]
  )
  return rows.rows
}

async function assertUnusable(token, label) {
  if (!token) return
  await call('/api/profile', 401, undefined, token)
  assert.ok(true, label)
}

test('Google sign-in racing email change uses a distinct nonce and OTP and leaves no stale session', { skip: !enabled }, async () => {
  const email = 'race-signin-email@example.org'
  const userId = await seedClient(email)
  const passwordToken = await signIn(email)
  await pool.query('DELETE FROM email_otp')
  await call('/api/otp', 200, { email, purpose: 'sensitive' }, passwordToken)
  const linkNonce = await nonce()
  await call('/api/google/link', 200, {
    credential: credential({ nonce: linkNonce, email, sub: 'google-sub-race-email' }),
    nonce: linkNonce, otp: emailedCode(), consentAccepted: true,
  }, passwordToken)

  await pool.query('DELETE FROM email_otp')
  await call('/api/otp', 200, { email, purpose: 'sensitive' }, passwordToken)
  const otp = emailedCode()
  const signInNonce = await nonce()
  assert.notEqual(signInNonce, linkNonce)
  const [google, moved] = await Promise.all([
    call('/api/google/signin', null, {
      credential: credential({ nonce: signInNonce, email, sub: 'google-sub-race-email' }),
      nonce: signInNonce,
    }),
    call('/api/profile', null, {
      email: 'moved-signin@example.org', currentPassword: password, otp,
    }, passwordToken, 'PUT'),
  ])
  assert.ok([200, 401, 403].includes(google.status), JSON.stringify(google))
  assert.ok([200, 400, 401].includes(moved.status), JSON.stringify(moved))
  assert.ok(google.status === 200 || moved.status === 200, 'one of the concurrent route handlers must succeed')

  const account = await pool.query(`SELECT email FROM "user" WHERE id = $1`, [userId])
  const identity = await pool.query(
    `SELECT disconnected_at FROM google_identity WHERE user_id = $1 AND provider = 'google'`,
    [userId]
  )
  if (moved.status === 200) {
    assert.equal(account.rows[0].email, 'moved-signin@example.org')
    assert.ok(identity.rows[0].disconnected_at)
    await assertUnusable(google.body?.token, 'Google session issued around email change must not stay usable')
    const blockedNonce = await nonce()
    const blocked = await call('/api/google/signin', 403, {
      credential: credential({ nonce: blockedNonce, email, sub: 'google-sub-race-email' }),
      nonce: blockedNonce,
    })
    assert.equal(blocked.body.code, 'google_relink_required')
  } else {
    assert.equal(google.status, 200)
    assert.equal(account.rows[0].email, email)
    assert.equal(identity.rows[0].disconnected_at, null)
    await call('/api/profile', 200, undefined, google.body.token)
  }
})

test('Google sign-in racing unlink uses a distinct nonce and OTP and leaves no stale session', { skip: !enabled }, async () => {
  const email = 'race-signin-unlink@example.org'
  const userId = await seedClient(email)
  const passwordToken = await signIn(email)
  await pool.query('DELETE FROM email_otp')
  await call('/api/otp', 200, { email, purpose: 'sensitive' }, passwordToken)
  const linkNonce = await nonce()
  await call('/api/google/link', 200, {
    credential: credential({ nonce: linkNonce, email, sub: 'google-sub-race-signin-unlink' }),
    nonce: linkNonce, otp: emailedCode(), consentAccepted: true,
  }, passwordToken)

  await pool.query('DELETE FROM email_otp')
  await call('/api/otp', 200, { email, purpose: 'sensitive' }, passwordToken)
  const otp = emailedCode()
  const signInNonce = await nonce()
  assert.notEqual(signInNonce, linkNonce)
  const [google, unlinked] = await Promise.all([
    call('/api/google/signin', null, {
      credential: credential({ nonce: signInNonce, email, sub: 'google-sub-race-signin-unlink' }),
      nonce: signInNonce,
    }),
    call('/api/google/unlink', null, { otp, password }, passwordToken),
  ])
  assert.ok([200, 401, 403].includes(google.status), JSON.stringify(google))
  assert.ok([200, 400, 401].includes(unlinked.status), JSON.stringify(unlinked))
  assert.ok(google.status === 200 || unlinked.status === 200, 'one of the concurrent route handlers must succeed')

  const identity = await pool.query(
    `SELECT disconnected_at FROM google_identity WHERE user_id = $1 AND provider = 'google'`,
    [userId]
  )
  if (unlinked.status === 200) {
    assert.equal(unlinked.body.reauthRequired, true)
    assert.ok(identity.rows[0].disconnected_at)
    await assertUnusable(passwordToken, 'password session must die with unlink')
    await assertUnusable(google.body?.token, 'Google session issued around unlink must not stay usable')
    assert.equal((await liveSessions(userId)).length, 0)
    const blockedNonce = await nonce()
    const blocked = await call('/api/google/signin', 403, {
      credential: credential({ nonce: blockedNonce, email, sub: 'google-sub-race-signin-unlink' }),
      nonce: blockedNonce,
    })
    assert.equal(blocked.body.code, 'google_relink_required')
  } else {
    assert.equal(google.status, 200)
    assert.equal(identity.rows[0].disconnected_at, null)
    await call('/api/profile', 200, undefined, google.body.token)
  }
})

test('unlink and email change through real routes revoke the prior session', { skip: !enabled }, async () => {
  const email = 'revoke@example.org'
  const userId = await seedClient(email)
  let token = await signIn(email)
  await pool.query('DELETE FROM email_otp')
  await call('/api/otp', 200, { email, purpose: 'sensitive' }, token)
  const n = await nonce()
  await call('/api/google/link', 200, {
    credential: credential({ nonce: n, email, sub: 'google-sub-revoke' }),
    nonce: n, otp: emailedCode(), consentAccepted: true,
  }, token)

  await pool.query('DELETE FROM email_otp')
  await call('/api/otp', 200, { email, purpose: 'sensitive' }, token)
  const unlinked = await call('/api/google/unlink', 200, { otp: emailedCode(), password }, token)
  assert.equal(unlinked.body.reauthRequired, true)
  await call('/api/profile', 401, undefined, token)
  let sessions = await pool.query(
    `SELECT count(*)::int AS n FROM auth_session WHERE role = 'client' AND subject_id = $1 AND revoked_at IS NULL`,
    [userId]
  )
  assert.equal(sessions.rows[0].n, 0)

  const movedEmail = 'revoke-email@example.org'
  const movedId = await seedClient(movedEmail)
  token = await signIn(movedEmail)
  await pool.query('DELETE FROM email_otp')
  await call('/api/otp', 200, { email: movedEmail, purpose: 'sensitive' }, token)
  const relink = await nonce()
  await call('/api/google/link', 200, {
    credential: credential({ nonce: relink, email: movedEmail, sub: 'google-sub-revoke-email' }),
    nonce: relink, otp: emailedCode(), consentAccepted: true,
  }, token)
  const other = await signIn(movedEmail)
  await pool.query('DELETE FROM email_otp')
  await call('/api/otp', 200, { email: movedEmail, purpose: 'sensitive' }, token)
  const moved = await call('/api/profile', 200, {
    email: 'revoke-moved@example.org', currentPassword: password, otp: emailedCode(),
  }, token, 'PUT')
  assert.equal(moved.body.user.email, 'revoke-moved@example.org')
  await call('/api/profile', 401, undefined, other)
  sessions = await pool.query(
    `SELECT jti, revoked_at FROM auth_session WHERE role = 'client' AND subject_id = $1 ORDER BY id`,
    [movedId]
  )
  assert.ok(sessions.rows.some(row => row.revoked_at), 'email change must revoke the other session')
  const identity = await pool.query(
    `SELECT disconnected_at FROM google_identity WHERE user_id = $1 AND provider = 'google'`,
    [movedId]
  )
  assert.ok(identity.rows[0].disconnected_at)
  const blockedNonce = await nonce()
  const blocked = await call('/api/google/signin', 403, {
    credential: credential({ nonce: blockedNonce, email: movedEmail, sub: 'google-sub-revoke-email' }),
    nonce: blockedNonce,
  })
  assert.equal(blocked.body.code, 'google_relink_required')
})
