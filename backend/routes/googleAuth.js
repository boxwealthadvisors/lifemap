import express from 'express'
import bcrypt from 'bcryptjs'
import rateLimit from 'express-rate-limit'
import { body, validationResult } from 'express-validator'
import { randomBytes } from 'node:crypto'
import pool from '../config/database.js'
import { generateToken, authenticateToken } from '../middleware/auth.js'
import {
  PRIVACY_NOTICE_VERSION,
  accountPurpose,
  consumeOtp,
  createSession,
  isLocked,
  logActivity,
  newJti,
  normalizeEmail,
  revokeAllSessions,
  withAuthTransaction,
} from '../lib/security.js'
import {
  consumeGoogleNonce,
  consumeGoogleToken,
  googleSignInConfig,
  issueGoogleNonce,
  publicGoogleConfig,
  verifyGoogleIdToken,
} from '../lib/googleAuth.js'

const router = express.Router()

const makeLimiter = (max, message) => rateLimit({
  windowMs: 15 * 60 * 1000,
  max,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: message },
})

const testTraffic = process.env.GOOGLE_SIGNIN_TEST === '1' || process.env.GOOGLE_SIGNIN_TEST === 'true'
const googleLimiter = makeLimiter(testTraffic ? 200 : 20, 'Too many Google sign-in attempts. Try again later.')
const nonceLimiter = makeLimiter(testTraffic ? 400 : 40, 'Too many Google sign-in attempts. Try again later.')

function validationFailed(req, res) {
  const errors = validationResult(req)
  if (errors.isEmpty()) return false
  res.status(400).json({ error: errors.array()[0]?.msg || 'Validation failed' })
  return true
}

function clientMeta(req) {
  return {
    userAgent: String(req.headers['user-agent'] || '').slice(0, 500) || null,
    ip: req.ip || null,
  }
}

function requireEnabled(req, res) {
  if (googleSignInConfig().enabled) return true
  res.status(404).json({ error: 'Google sign-in is not available' })
  return false
}

async function staffEmailTaken(email) {
  const admin = await pool.query(
    'SELECT id FROM admin WHERE LOWER(email) = $1 AND deleted_at IS NULL LIMIT 1', [email]
  )
  if (admin.rows[0]) return true
  const owner = await pool.query(
    'SELECT id FROM super_admin WHERE LOWER(email) = $1 LIMIT 1', [email]
  )
  return Boolean(owner.rows[0])
}

async function loadClient(id) {
  const result = await pool.query(
    `SELECT id, email, name, admin_id, failed_attempts, locked_until, session_version, password_login, deleted_at
     FROM "user" WHERE id = $1`,
    [id]
  )
  return result.rows[0] || null
}

async function openClientSession(req, account) {
  const jti = newJti()
  const opened = await createSession({
    role: 'client', subjectId: account.id, jti, version: account.session_version ?? 1, ...clientMeta(req),
  })
  if (!opened) return null
  await pool.query('UPDATE "user" SET last_login_at = NOW() WHERE id = $1', [account.id])
  return { token: generateToken(account.id, jti), user: { id: account.id, email: account.email, name: account.name } }
}

async function verifiedCredential(req, res) {
  const nonce = String(req.body.nonce || '')
  const credential = String(req.body.credential || '')
  if (!(await consumeGoogleNonce(nonce))) {
    res.status(401).json({ error: 'Google sign-in expired. Try again.' })
    return null
  }
  let identity
  try {
    identity = await verifyGoogleIdToken(credential, nonce)
  } catch (error) {
    res.status(error.status || 401).json({ error: error.message || 'Invalid Google credential' })
    return null
  }
  if (!(await consumeGoogleToken(credential))) {
    res.status(401).json({ error: 'Google sign-in was already used. Try again.' })
    return null
  }
  return identity
}

router.get('/google/config', (req, res) => {
  res.json(publicGoogleConfig())
})

router.post('/google/nonce', nonceLimiter, async (req, res) => {
  try {
    if (!requireEnabled(req, res)) return
    res.json({ nonce: await issueGoogleNonce() })
  } catch {
    console.error('Google nonce error:')
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.post('/google/signin', googleLimiter, [
  body('credential').isString().isLength({ min: 20, max: 8192 }),
  body('nonce').isString().matches(/^[a-f0-9]{64}$/),
  body('consentAccepted').optional(),
], async (req, res) => {
  try {
    if (!requireEnabled(req, res)) return
    if (validationFailed(req, res)) return
    const identity = await verifiedCredential(req, res)
    if (!identity) return

    if (await staffEmailTaken(identity.email)) {
      return res.status(403).json({ error: 'Staff accounts sign in with username, password and a security code.' })
    }

    const linked = await pool.query(
      `SELECT u.id, u.email, u.name, u.admin_id, u.failed_attempts, u.locked_until, u.session_version, u.password_login, u.deleted_at,
              g.email AS google_email, g.disconnected_at
       FROM google_identity g JOIN "user" u ON u.id = g.user_id
       WHERE g.provider = 'google' AND g.subject = $1`,
      [identity.sub]
    )
    if (linked.rows[0]) {
      const account = linked.rows[0]
      if (account.disconnected_at) {
        return res.status(403).json({
          error: 'This Google account was disconnected. Sign in with your password, then connect Google again.',
          code: 'google_relink_required',
        })
      }
      if (account.deleted_at) return res.status(403).json({ error: 'This account is closed.' })
      if (normalizeEmail(account.email) !== identity.email || normalizeEmail(account.google_email) !== identity.email) {
        return res.status(403).json({
          error: 'This Google account is no longer connected to this LifeMap email. Sign in with your password and connect Google again.',
          code: 'google_relink_required',
        })
      }
      if (isLocked(account)) {
        return res.status(429).json({ error: 'Account temporarily locked. Try again later.' })
      }
      const session = await openClientSession(req, account)
      if (!session) return res.status(401).json({ error: 'Could not start a session. Try again.' })
      await logActivity({
        actorRole: 'client', actorId: account.id, actorLabel: account.email,
        action: 'login', targetType: 'user', targetId: account.id,
        teamAdminId: account.admin_id || null, meta: { method: 'google' },
      })
      return res.json({ message: 'Login successful', role: 'client', ...session })
    }

    const existing = await pool.query(
      'SELECT id, deleted_at FROM "user" WHERE LOWER(email) = $1 LIMIT 1',
      [normalizeEmail(identity.email)]
    )
    if (existing.rows[0]) {
      return res.status(409).json({
        error: 'This email already has a LifeMap account. Sign in with your password, then connect Google from Account.',
        code: 'link_required',
      })
    }

    if (!identity.authoritative) {
      return res.status(403).json({
        error: 'This Google email is not a Gmail or Google Workspace address. Create the LifeMap account with email and a code first, then connect Google.',
        code: 'google_email_not_authoritative',
      })
    }

    if (req.body.consentAccepted !== true && req.body.consentAccepted !== 'true') {
      return res.status(400).json({
        error: 'You must accept the Privacy Notice to create an account',
        code: 'consent_required',
        email: identity.email,
        name: identity.name,
      })
    }

    const passwordHash = await bcrypt.hash(randomBytes(32).toString('hex'), 12)
    const jti = newJti()
    const user = await withAuthTransaction(async client => {
      const inserted = await client.query(
        `INSERT INTO "user"
           (email, password_hash, name, admin_id, consent_version, consent_at, last_login_at, created_at, password_login)
         VALUES ($1, $2, $3, NULL, $4, NOW(), NOW(), NOW(), FALSE)
         RETURNING id, email, name, session_version`,
        [identity.email, passwordHash, identity.name, PRIVACY_NOTICE_VERSION]
      )
      const row = inserted.rows[0]
      await client.query(
        `INSERT INTO google_identity (user_id, provider, subject, email) VALUES ($1, 'google', $2, $3)`,
        [row.id, identity.sub, identity.email]
      )
      await client.query(
        `INSERT INTO financial_profile
           (user_id, age, lifespan_years, income_growth_rate, asset_growth_rate, inflation_rate, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
        [row.id, 32, 85, 0.08, 0.11, 0.06]
      )
      const opened = await createSession({
        role: 'client', subjectId: row.id, jti, version: row.session_version ?? 1, ...clientMeta(req),
      }, client)
      if (!opened) throw new Error('Account creation failed')
      return row
    })

    await logActivity({
      actorRole: 'client', actorId: user.id, actorLabel: user.email,
      action: 'client_signup', targetType: 'user', targetId: user.id,
      meta: { consentVersion: PRIVACY_NOTICE_VERSION, method: 'google' },
    })

    return res.status(201).json({
      message: 'Account created',
      role: 'client',
      token: generateToken(user.id, jti),
      user: { id: user.id, email: user.email, name: user.name },
    })
  } catch (error) {
    console.error('Google sign-in error:')
    if (error.code === '23505') {
      return res.status(409).json({ error: 'This Google account or email is already in use. Sign in instead.' })
    }
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.get('/google/status', authenticateToken, async (req, res) => {
  try {
    const account = await loadClient(req.user.id)
    if (!account || account.deleted_at) return res.status(404).json({ error: 'User not found' })
    const linked = await pool.query(
      `SELECT email FROM google_identity WHERE user_id = $1 AND provider = 'google' AND disconnected_at IS NULL`,
      [req.user.id]
    )
    res.json({
      enabled: googleSignInConfig().enabled,
      linked: Boolean(linked.rows[0]),
      email: linked.rows[0]?.email || null,
      passwordLogin: account.password_login !== false,
    })
  } catch {
    console.error('Google status error:')
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.post('/google/link', googleLimiter, authenticateToken, [
  body('credential').isString().isLength({ min: 20, max: 8192 }),
  body('nonce').isString().matches(/^[a-f0-9]{64}$/),
  body('otp').notEmpty().withMessage('Enter the 6-digit code we emailed you'),
  body('consentAccepted').custom(value => value === true || value === 'true')
    .withMessage('You must accept the Privacy Notice to connect Google'),
], async (req, res) => {
  try {
    if (!requireEnabled(req, res)) return
    if (validationFailed(req, res)) return
    if (req.body.consentAccepted !== true && req.body.consentAccepted !== 'true') {
      return res.status(400).json({
        error: 'You must accept the Privacy Notice to connect Google',
        code: 'consent_required',
      })
    }
    const account = await loadClient(req.user.id)
    if (!account || account.deleted_at) return res.status(404).json({ error: 'User not found' })
    if ((account.session_version ?? 1) !== (req.user.session_version ?? 1)) {
      return res.status(401).json({ error: 'Access token expired. Please sign in again.' })
    }
    const code = await consumeOtp(account.email, accountPurpose('sensitive', 'client', req.user), req.body.otp)
    if (code.error) return res.status(code.status || 400).json({ error: code.error })

    const identity = await verifiedCredential(req, res)
    if (!identity) return
    if (identity.email !== normalizeEmail(account.email)) {
      return res.status(403).json({ error: 'Connect the Google account that uses this LifeMap email address.' })
    }
    if (await staffEmailTaken(identity.email)) {
      return res.status(403).json({ error: 'Staff accounts cannot use Google sign-in.' })
    }

    try {
      await withAuthTransaction(async db => {
        const locked = await db.query(
          `SELECT id, email, session_version FROM "user"
           WHERE id = $1 AND deleted_at IS NULL AND COALESCE(session_version,1) = $2
           FOR UPDATE`,
          [account.id, req.user.session_version ?? 1]
        )
        if (!locked.rows[0] || normalizeEmail(locked.rows[0].email) !== identity.email) {
          const error = new Error('Access token expired. Please sign in again.')
          error.status = 401
          throw error
        }
        const taken = await db.query(
          `SELECT user_id, disconnected_at FROM google_identity WHERE provider = 'google' AND subject = $1 FOR UPDATE`,
          [identity.sub]
        )
        if (taken.rows[0] && Number(taken.rows[0].user_id) !== Number(account.id)) {
          const error = new Error('This Google account is already connected to a LifeMap account.')
          error.status = 409
          throw error
        }
        const mine = await db.query(
          `SELECT subject, disconnected_at FROM google_identity WHERE user_id = $1 AND provider = 'google' FOR UPDATE`,
          [account.id]
        )
        if (mine.rows[0] && !mine.rows[0].disconnected_at && mine.rows[0].subject !== identity.sub) {
          const error = new Error('Disconnect the current Google account before connecting a different one.')
          error.status = 409
          throw error
        }
        if (mine.rows[0]) {
          await db.query(
            `UPDATE google_identity SET subject = $2, email = $3, disconnected_at = NULL, created_at = NOW()
             WHERE user_id = $1 AND provider = 'google'`,
            [account.id, identity.sub, identity.email]
          )
        } else {
          await db.query(
            `INSERT INTO google_identity (user_id, provider, subject, email) VALUES ($1, 'google', $2, $3)`,
            [account.id, identity.sub, identity.email]
          )
        }
        await db.query(
          `UPDATE "user" SET consent_version = $2, consent_at = NOW() WHERE id = $1`,
          [account.id, PRIVACY_NOTICE_VERSION]
        )
      })
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message })
      if (error.code === '23505') {
        return res.status(409).json({ error: 'This Google account is already connected to a LifeMap account.' })
      }
      throw error
    }

    await logActivity({
      actorRole: 'client', actorId: account.id, actorLabel: account.email,
      action: 'google_linked', targetType: 'user', targetId: account.id,
      teamAdminId: account.admin_id || null, meta: { consentVersion: PRIVACY_NOTICE_VERSION },
    })
    res.json({ message: 'Google sign-in connected', linked: true })
  } catch {
    console.error('Google link error:')
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.post('/google/unlink', googleLimiter, authenticateToken, [
  body('otp').notEmpty().withMessage('Enter the 6-digit code we emailed you'),
  body('password').isString().notEmpty().withMessage('Enter your password'),
], async (req, res) => {
  try {
    if (validationFailed(req, res)) return
    const account = await pool.query(
      `SELECT id, email, password_hash, password_login, admin_id, session_version FROM "user" WHERE id = $1 AND deleted_at IS NULL`,
      [req.user.id]
    )
    const row = account.rows[0]
    if (!row) return res.status(404).json({ error: 'User not found' })
    if ((row.session_version ?? 1) !== (req.user.session_version ?? 1)) {
      return res.status(401).json({ error: 'Access token expired. Please sign in again.' })
    }
    if (row.password_login === false) {
      return res.status(400).json({ error: 'Set a LifeMap password before disconnecting Google.' })
    }
    const passwordOk = await bcrypt.compare(String(req.body.password), row.password_hash || '')
    if (!passwordOk) return res.status(401).json({ error: 'Current password is incorrect' })
    const code = await consumeOtp(row.email, accountPurpose('sensitive', 'client', req.user), req.body.otp)
    if (code.error) return res.status(code.status || 400).json({ error: code.error })
    await withAuthTransaction(async db => {
      const locked = await db.query(
        `SELECT id FROM "user" WHERE id = $1 AND deleted_at IS NULL AND COALESCE(session_version,1) = $2 FOR UPDATE`,
        [row.id, req.user.session_version ?? 1]
      )
      if (!locked.rows[0]) {
        const error = new Error('Access token expired. Please sign in again.')
        error.status = 401
        throw error
      }
      await db.query(
        `UPDATE google_identity SET disconnected_at = NOW()
         WHERE user_id = $1 AND provider = 'google' AND disconnected_at IS NULL`,
        [row.id]
      )
      await revokeAllSessions('client', row.id, db)
    })
    await logActivity({
      actorRole: 'client', actorId: row.id, actorLabel: row.email,
      action: 'google_unlinked', targetType: 'user', targetId: row.id,
      teamAdminId: row.admin_id || null,
    })
    res.json({ message: 'Google sign-in disconnected. Please sign in again.', linked: false, reauthRequired: true })
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message })
    console.error('Google unlink error:')
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router
