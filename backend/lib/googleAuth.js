import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { OAuth2Client } from 'google-auth-library'
import pool from '../config/database.js'
import { isProduction } from '../config/runtime.js'
import { hashToken } from './security.js'

const ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com'])
const NONCE_TTL_MS = 10 * 60 * 1000
const TOKEN_TTL_MS = 60 * 60 * 1000
const CLIENT_ID_RE = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i

const googleClient = new OAuth2Client()

function flagOn(value) {
  return value === true || value === 'true' || value === '1'
}

function clientId(value) {
  const id = String(value || '').trim()
  return CLIENT_ID_RE.test(id) ? id : ''
}

export function googleSignInConfig(env = process.env) {
  const enabled = flagOn(env.GOOGLE_SIGNIN_ENABLED)
  const webClientId = clientId(env.GOOGLE_CLIENT_ID_WEB)
  const androidClientId = clientId(env.GOOGLE_CLIENT_ID_ANDROID)
  const androidQaClientId = clientId(env.GOOGLE_CLIENT_ID_ANDROID_QA)
  // Credential Manager and GIS ID tokens use the web/server client ID as audience.
  // Android OAuth clients are registered by package + SHA-1 and are not token audiences.
  const audiences = webClientId ? [webClientId] : []
  // azp is the client that requested the token when that client is not the audience.
  // Web GIS uses the web client. Android Credential Manager uses an Android client as presenter
  // and the web client as audience.
  const authorizedParties = [...new Set([webClientId, androidClientId, androidQaClientId].filter(Boolean))]
  const ready = enabled && Boolean(webClientId)
  return {
    enabled: ready,
    requested: enabled,
    webClientId: ready ? webClientId : '',
    androidClientId: ready ? androidClientId : '',
    androidQaClientId: ready ? androidQaClientId : '',
    audiences: ready ? audiences : [],
    authorizedParties: ready ? authorizedParties : [],
    scopes: ['openid', 'email', 'profile'],
  }
}

export function assertGoogleDeployment(env = process.env) {
  if (flagOn(env.GOOGLE_SIGNIN_TEST) && isProduction(env)) {
    throw new Error('GOOGLE_SIGNIN_TEST cannot be set in production')
  }
  if (!flagOn(env.GOOGLE_SIGNIN_ENABLED)) return
  if (!clientId(env.GOOGLE_CLIENT_ID_WEB)) {
    throw new Error('GOOGLE_CLIENT_ID_WEB is required when Google sign-in is enabled')
  }
}

export function inspectGooglePayload(payload, { nonce, audiences, authorizedParties }) {
  if (!payload || typeof payload !== 'object') throw Object.assign(new Error('Invalid Google credential'), { status: 401 })
  if (!ISSUERS.has(payload.iss)) throw Object.assign(new Error('Invalid Google credential'), { status: 401 })
  const expectedAud = audiences?.[0]
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  // Audience must be exactly the registered web/server client. Extra audiences are refused.
  if (!expectedAud || aud.length !== 1 || aud[0] !== expectedAud) {
    throw Object.assign(new Error('Invalid Google credential'), { status: 401 })
  }
  // azp is the requesting client. When present it must be a registered party in this project.
  // Web GIS may omit azp when the presenter is the audience. Android tokens include the Android client.
  if (payload.azp != null && payload.azp !== '') {
    const parties = authorizedParties?.length ? authorizedParties : audiences
    if (!parties.includes(payload.azp)) throw Object.assign(new Error('Invalid Google credential'), { status: 401 })
  }
  const exp = Number(payload.exp)
  if (!Number.isFinite(exp) || exp * 1000 <= Date.now()) throw Object.assign(new Error('Google credential expired'), { status: 401 })
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 255) {
    throw Object.assign(new Error('Invalid Google credential'), { status: 401 })
  }
  if (payload.email_verified !== true && payload.email_verified !== 'true') {
    throw Object.assign(new Error('Google email is not verified'), { status: 401 })
  }
  const email = String(payload.email || '').trim().toLowerCase()
  if (!email || !email.includes('@') || email.length > 255) {
    throw Object.assign(new Error('Invalid Google credential'), { status: 401 })
  }
  const got = String(payload.nonce || '')
  const want = String(nonce || '')
  const a = Buffer.from(got)
  const b = Buffer.from(want)
  if (!want || a.length !== b.length || !timingSafeEqual(a, b)) {
    throw Object.assign(new Error('Invalid Google credential'), { status: 401 })
  }
  const name = String(payload.name || payload.given_name || email.split('@')[0]).trim().slice(0, 255)
  const hd = payload.hd ? String(payload.hd).trim() : null
  return {
    sub: payload.sub,
    email,
    name: name.length >= 2 ? name : 'LifeMap user',
    hd,
    authoritative: googleEmailAuthoritative(email, hd),
  }
}

// Google treats Gmail and Workspace (hd) mailboxes as authoritative. Other domains, even with
// email_verified, are not proof of current mailbox control. New Google signup is limited to
// authoritative addresses until a later OTP path is reviewed.
export function googleEmailAuthoritative(email, hd) {
  const value = String(email || '').trim().toLowerCase()
  if (value.endsWith('@gmail.com') || value.endsWith('@googlemail.com')) return true
  return Boolean(String(hd || '').trim())
}

export async function googleAuthSchemaReady(db = pool) {
  try {
    const result = await db.query(`
      SELECT
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'user' AND column_name = 'password_login'
        ) AS password_login,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'google_identity' AND column_name = 'disconnected_at'
        ) AS google_identity
    `)
    const flag = (value) => value === true || value === 't' || value === 'true' || value === 1
    return {
      password_login: flag(result.rows[0]?.password_login),
      google_identity: flag(result.rows[0]?.google_identity),
    }
  } catch {
    return { password_login: false, google_identity: false }
  }
}

export async function disconnectGoogleIdentity(userId, db = pool) {
  const schema = await googleAuthSchemaReady(db)
  if (!schema.google_identity) return
  await db.query(
    `UPDATE google_identity SET disconnected_at = NOW()
     WHERE user_id = $1 AND provider = 'google' AND disconnected_at IS NULL`,
    [userId]
  )
}

export async function verifyGoogleIdToken(idToken, nonce, env = process.env) {
  const config = googleSignInConfig(env)
  if (!config.enabled) throw Object.assign(new Error('Google sign-in is not available'), { status: 404 })
  const token = String(idToken || '')
  if (token.length < 20 || token.length > 8192) throw Object.assign(new Error('Invalid Google credential'), { status: 401 })

  let payload
  try {
    if (flagOn(env.GOOGLE_SIGNIN_TEST) && !isProduction(env) && typeof globalThis.__googleVerify === 'function') {
      payload = await globalThis.__googleVerify(token)
    } else {
      const ticket = await googleClient.verifyIdToken({ idToken: token, audience: config.audiences })
      payload = ticket.getPayload()
    }
  } catch {
    throw Object.assign(new Error('Invalid Google credential'), { status: 401 })
  }
  return inspectGooglePayload(payload, {
    nonce,
    audiences: config.audiences,
    authorizedParties: config.authorizedParties,
  })
}

export async function issueGoogleNonce(db = pool) {
  const nonce = randomBytes(32).toString('hex')
  await db.query(
    `INSERT INTO google_auth_nonce (nonce_hash, expires_at) VALUES ($1, NOW() + INTERVAL '10 minutes')`,
    [hashToken(nonce)]
  )
  await db.query(`DELETE FROM google_auth_nonce WHERE expires_at < NOW() - INTERVAL '1 day'`)
  await db.query(`DELETE FROM google_token_use WHERE expires_at < NOW()`)
  return nonce
}

export async function consumeGoogleNonce(nonce, db = pool) {
  const value = String(nonce || '')
  if (!/^[a-f0-9]{64}$/.test(value)) return false
  const result = await db.query(
    `UPDATE google_auth_nonce SET consumed_at = NOW()
     WHERE nonce_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
     RETURNING nonce_hash`,
    [hashToken(value)]
  )
  return Boolean(result.rows[0])
}

export async function consumeGoogleToken(idToken, db = pool) {
  const digest = createHash('sha256').update(String(idToken)).digest('hex')
  try {
    await db.query(
      `INSERT INTO google_token_use (token_hash, expires_at) VALUES ($1, NOW() + INTERVAL '1 hour')`,
      [digest]
    )
    return true
  } catch (error) {
    if (error.code === '23505') return false
    throw error
  }
}

export function publicGoogleConfig(env = process.env) {
  const config = googleSignInConfig(env)
  return {
    enabled: config.enabled,
    webClientId: config.webClientId,
    androidClientId: config.androidClientId,
    androidQaClientId: config.androidQaClientId,
    scopes: config.scopes,
  }
}
