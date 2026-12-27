import crypto from 'crypto'
import bcrypt from 'bcryptjs'
import { escapeHtml } from './notify.js'
import pool from '../config/database.js'
import { sendMail } from './mailer.js'

export const PRIVACY_NOTICE_VERSION = 'v1.2-2026-12-27'
// Treat the public app origin as configuration, never derive emailed links from a request.
export function publicAppOrigin({ APP_BASE_URL, CORS_ORIGIN, NODE_ENV, RENDER }) {
  const production = NODE_ENV === 'production' || RENDER === 'true'
  const configured = APP_BASE_URL || (!production && CORS_ORIGIN?.split(',')[0]?.trim()) || 'https://lifemap.finance'
  let url
  try { url = new URL(configured) } catch { throw new Error('Invalid APP_BASE_URL') }
  const schemeAllowed = url.protocol === 'https:' || (!production && url.protocol === 'http:')
  if (!schemeAllowed || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Set APP_BASE_URL to the secure public app origin')
  }
  return url.origin
}

export const APP_BASE_URL = publicAppOrigin(process.env)
export const PRIVACY_CONTACT = process.env.PRIVACY_CONTACT || 'arunwealthmanagement@gmail.com'
export const PRIVACY_CONTACT_NAME = process.env.PRIVACY_CONTACT_NAME || 'Arun Mandal'
/** Render Postgres region shown in the Privacy Notice. Confirm in Render → DB → Info → Region. */
export const DATA_HOSTING_REGION = process.env.DATA_HOSTING_REGION || 'Oregon, United States (Render)'
export const LOCKOUT_MS = 15 * 60 * 1000
export const MAX_FAILED_ATTEMPTS = 5
export const OTP_TTL_MS = 10 * 60 * 1000
export const RESET_TTL_MS = 15 * 60 * 1000
export const INVITE_TTL_MS = 48 * 60 * 60 * 1000
export const SOFT_DELETE_DAYS = 90

export const ROLE_TABLE = Object.freeze({
  client: 'public."user"', admin: 'admin', super_admin: 'super_admin',
})

export async function withAuthTransaction(fn) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const result = await fn(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    try { await db.query('ROLLBACK') } catch { /* failed connection */ }
    throw error
  } finally {
    db.release()
  }
}

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', 'qwerty123',
  'welcome1', 'admin123', 'letmein1', 'lifemap123', 'boxwealth', 'boxwealth1',
])

export function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase()
}

export function isBoxWealthEmail(email) {
  return /@boxwealth\.in$/i.test(normalizeEmail(email))
}

export function validateStrongPassword(password) {
  if (typeof password !== 'string') return 'Enter a password'
  const p = password
  // bcrypt uses the first 72 bytes. Reject longer new passwords instead of silently truncating.
  if (Buffer.byteLength(p, 'utf8') > 72) return 'Password must be 72 UTF-8 bytes or fewer'
  if (p.length < 8) return 'Password must be at least 8 characters'
  if (!/[a-z]/.test(p)) return 'Password must include a lowercase letter'
  if (!/[A-Z]/.test(p)) return 'Password must include an uppercase letter'
  if (!/[0-9]/.test(p)) return 'Password must include a number'
  if (!/[^A-Za-z0-9]/.test(p)) return 'Password must include a special character'
  if (COMMON_PASSWORDS.has(p.toLowerCase())) return 'Choose a less common password'
  return null
}

function hashSecret(value) {
  const secret = process.env.JWT_SECRET
  if (!secret) throw new Error('Signing key is missing')
  return crypto.createHmac('sha256', secret).update(String(value)).digest('hex')
}

export function hashOtp(email, code, purpose) {
  return hashSecret(`otp:${purpose}:${normalizeEmail(email)}:${code}`)
}

export function hashToken(token) {
  return hashSecret(token)
}

export function otpMatches(email, code, storedHash, purpose) {
  const a = Buffer.from(hashOtp(email, code, purpose))
  const b = Buffer.from(String(storedHash || ''), 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export function newJti() {
  return crypto.randomBytes(24).toString('hex')
}

export function newToken() {
  return crypto.randomBytes(32).toString('hex')
}

export function newPrivacyRef() {
  const d = new Date()
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  return `PR-${stamp}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
}

export async function logActivity({
  actorRole = null,
  actorId = null,
  actorLabel = null,
  action,
  targetType = null,
  targetId = null,
  teamAdminId = null,
  meta = {},
}) {
  try {
    await pool.query(
      `INSERT INTO activity_log
        (actor_role, actor_id, actor_label, action, target_type, target_id, team_admin_id, meta)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [actorRole, actorId, actorLabel, action, targetType, targetId, teamAdminId, JSON.stringify(meta || {})]
    )
  } catch (error) {
    console.error('activity_log insert failed')
  }
}

export function isLocked(row) {
  if (!row?.locked_until) return false
  return new Date(row.locked_until).getTime() > Date.now()
}

export async function registerFailure(tableSql, id) {
  const result = await pool.query(
    `UPDATE ${tableSql}
     SET failed_attempts = CASE WHEN locked_until <= NOW() THEN 1 ELSE COALESCE(failed_attempts, 0) + 1 END,
         locked_until = CASE
           WHEN locked_until <= NOW() THEN NULL
           WHEN COALESCE(failed_attempts, 0) + 1 >= $2 THEN NOW() + ($3 || ' milliseconds')::interval
           ELSE locked_until
         END,
         updated_at = NOW()
     WHERE id = $1 AND (locked_until IS NULL OR locked_until <= NOW())
     RETURNING failed_attempts, locked_until`,
    [id, MAX_FAILED_ATTEMPTS, String(LOCKOUT_MS)]
  )
  return result.rows[0]
}

export async function alertSuperAdmins(subject, text) {
  try {
    const result = await pool.query(
      `SELECT email FROM super_admin WHERE email IS NOT NULL AND TRIM(email) <> ''`
    )
    for (const row of result.rows) {
      await sendMail({ to: row.email, subject, text, html: `<p>${escapeHtml(text)}</p>` })
    }
  } catch (error) {
    console.error('alertSuperAdmins failed')
  }
}

// A mailbox may serve multiple roles. Codes must belong to the current account and version.
export function accountPurpose(purpose, role, account) {
  return `${purpose}:${role}:${account.id}:${account.session_version ?? 1}`
}

export async function issueOtp(email, purpose) {
  const normalized = normalizeEmail(email)
  return withAuthTransaction(async db => {
    // A row lock alone cannot serialize the first two requests for a new address.
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`otp:${normalized}:${purpose}`])
    const latest = await db.query(
      `SELECT consumed_at IS NULL AND expires_at > NOW() AND COALESCE(attempts,0) < $3 AS active
       FROM email_otp WHERE email = $1 AND purpose = $2
       AND created_at > NOW() - INTERVAL '45 seconds' ORDER BY id DESC LIMIT 1`,
      [normalized, purpose, MAX_FAILED_ATTEMPTS]
    )
    if (latest.rows[0]) {
      return { error: 'Wait a moment before requesting another code.', status: 429, active: latest.rows[0].active }
    }
    const code = String(crypto.randomInt(100000, 1000000))
    await db.query(
      `UPDATE email_otp SET consumed_at = NOW()
       WHERE email = $1 AND purpose = $2 AND consumed_at IS NULL`,
      [normalized, purpose]
    )
    await db.query(
      `INSERT INTO email_otp (email, code_hash, purpose, expires_at)
       VALUES ($1, $2, $3, NOW() + $4 * INTERVAL '1 millisecond')`,
      [normalized, hashOtp(normalized, code, purpose), purpose, OTP_TTL_MS]
    )
    return { email: normalized, code }
  })
}

const LOCKED_OTP_ERROR = `Too many incorrect codes. This account is locked for ${Math.round(LOCKOUT_MS / 60000)} minutes.`

/**
 * Verify and consume an emailed one-time code.
 *
 * `account` is optional: `{ role, subjectId, tableSql, actorLabel?, teamAdminId?, ip? }`. When given, every wrong
 * code is recorded against that account (registerFailure + a `failed_login` activity entry) and, once the code's
 * attempts reach MAX_FAILED_ATTEMPTS (or the account lock trips), the call returns `{ locked: true, status: 429 }`.
 */
export async function consumeOtp(email, purpose, code, account = null, { verifiedTotp = false } = {}) {
  const normalized = normalizeEmail(email)
  const clean = String(code || '').replace(/\s+/g, '')
  if (!/^\d{6}$/.test(clean)) {
    return { error: 'Enter the 6-digit code we emailed you', status: 400 }
  }
  const result = await pool.query(
    `SELECT id, code_hash, expires_at <= NOW() AS expired, attempts
     FROM email_otp
     WHERE email = $1 AND purpose = $2 AND consumed_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [normalized, purpose]
  )
  const row = result.rows[0]
  if (!row) return { error: 'Enter the code we emailed you', status: 400 }
  if (row.expired) {
    return { error: 'That code has expired. Request a new one.', status: 400 }
  }
  if ((row.attempts || 0) >= MAX_FAILED_ATTEMPTS) {
    return { error: 'Too many incorrect codes. Request a new one.', status: 400 }
  }
  // Reserve a single attempt atomically. PostgreSQL rechecks all conditions after waiting
  // for concurrent updates, including when the email and authenticator arrive together.
  const accepted = verifiedTotp || otpMatches(normalized, clean, row.code_hash, purpose)
  const claimed = await pool.query(
    `UPDATE email_otp
     SET attempts = COALESCE(attempts,0) + CASE WHEN $2 THEN 0 ELSE 1 END,
         consumed_at = CASE WHEN $2 THEN NOW() ELSE NULL END
     WHERE id = $1 AND consumed_at IS NULL AND expires_at > NOW()
       AND COALESCE(attempts,0) < $3
     RETURNING attempts`,
    [row.id, accepted, MAX_FAILED_ATTEMPTS]
  )
  if (!claimed.rows[0]) return { error: 'Request a new code and try again.', status: 400 }
  if (!accepted) {
    const attempts = claimed.rows[0].attempts

    if (account?.role && account?.subjectId && account?.tableSql) {
      const failure = await registerFailure(account.tableSql, account.subjectId)
      await logActivity({
        actorRole: account.role,
        actorId: account.subjectId,
        actorLabel: account.actorLabel || null,
        action: 'failed_login',
        targetType: account.role === 'client' ? 'user' : account.role,
        targetId: account.subjectId,
        teamAdminId: account.teamAdminId || null,
        meta: { stage: 'otp', purpose: purpose.split(':')[0], attempts, ip: account.ip || null },
      })
      if (attempts >= MAX_FAILED_ATTEMPTS || (failure && isLocked(failure))) {
        // Make sure the account itself is locked, not just this code burned.
        if (!(failure && isLocked(failure))) {
          await pool.query(
            `UPDATE ${account.tableSql}
             SET locked_until = NOW() + ($2 || ' milliseconds')::interval, updated_at = NOW()
             WHERE id = $1`,
            [account.subjectId, String(LOCKOUT_MS)]
          )
        }
        return { error: LOCKED_OTP_ERROR, status: 429, locked: true, failedAttempts: failure?.failed_attempts }
      }
    }
    return { error: 'That code is incorrect', status: 400 }
  }
  return { id: row.id, email: normalized }
}

// Complete sign-in only if no intervening password reset, lockout, deactivation or
// sign-out-all has cancelled the pending password proof. Hold the account row through insert.
export async function createSession({ role, subjectId, jti, userAgent, ip, version }, db = null) {
  if (!db) return withAuthTransaction(tx => createSession({ role, subjectId, jti, userAgent, ip, version }, tx))
  const current = await db.query(
    `UPDATE ${ROLE_TABLE[role]}
     SET failed_attempts = 0, locked_until = NULL, last_login_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND COALESCE(session_version, 1) = $2
       AND (locked_until IS NULL OR locked_until <= NOW())
       ${role !== 'super_admin' ? 'AND deleted_at IS NULL' : ''}
       ${role === 'admin' ? 'AND is_active = TRUE' : ''}
     RETURNING id`,
    [subjectId, version]
  )
  if (!current.rows.length) return false
  await db.query(
    `INSERT INTO auth_session (jti, role, subject_id, user_agent, ip)
     VALUES ($1, $2, $3, $4, $5)`,
    [jti, role, subjectId, userAgent || null, ip || null]
  )
  return true
}

// Lock account first on every path that can change a credential or issue a session/link.
export async function revokeAllSessions(role, subjectId, db = null, keepJti = null) {
  if (!db) return withAuthTransaction(tx => revokeAllSessions(role, subjectId, tx, keepJti))
  await db.query(
    `UPDATE ${ROLE_TABLE[role]} SET session_version = COALESCE(session_version, 1) + 1,
     updated_at = NOW() WHERE id = $1`,
    [subjectId]
  )
  await db.query(
    `UPDATE auth_session SET revoked_at = NOW()
     WHERE role = $1 AND subject_id = $2 AND revoked_at IS NULL
       AND jti IS DISTINCT FROM $3`,
    [role, subjectId, keepJti]
  )
  await db.query(
    `UPDATE password_reset_token SET used_at = NOW()
     WHERE role = $1 AND subject_id = $2 AND used_at IS NULL`,
    [role, subjectId]
  )
}

export async function isSessionValid(jti, role, subjectId) {
  if (!jti) return false
  // Count server requests only. A missing timestamp is not evidence of recent activity.
  const result = await pool.query(
    `UPDATE auth_session SET last_seen_at = NOW()
     WHERE jti = $1 AND role = $2 AND subject_id = $3 AND revoked_at IS NULL
       AND last_seen_at > NOW() - INTERVAL '60 minutes'
     RETURNING id`,
    [jti, role, subjectId]
  )
  return result.rows.length === 1
}

async function lockActiveAccount(db, role, id, email) {
  if (!Object.hasOwn(ROLE_TABLE, role)) return null
  const result = await db.query(
    `SELECT id, email, ${role === 'client' ? 'admin_id' : 'username'}
     FROM ${ROLE_TABLE[role]} WHERE id = $1 AND LOWER(email) = $2
       ${role !== 'super_admin' ? 'AND deleted_at IS NULL' : ''}
       ${role === 'admin' ? 'AND is_active = TRUE' : ''}
     FOR UPDATE`,
    [id, normalizeEmail(email)]
  )
  return result.rows[0]
}

export async function createResetOrInviteToken({ role, subjectId, email, purpose, ttlMs, throttle = false }) {
  return withAuthTransaction(async db => {
    const account = await lockActiveAccount(db, role, subjectId, email)
    if (!account) return null
    if (throttle) {
      const recent = await db.query(
        `SELECT 1 FROM password_reset_token WHERE role = $1 AND subject_id = $2 AND purpose = $3
         AND used_at IS NULL AND expires_at > NOW() AND created_at > NOW() - INTERVAL '45 seconds'
         AND email = $4 LIMIT 1`,
        [role, subjectId, purpose, normalizeEmail(email)]
      )
      if (recent.rows.length) return null
    }
    const token = newToken()
    await db.query(
      `UPDATE password_reset_token SET used_at = NOW()
       WHERE role = $1 AND subject_id = $2 AND purpose = $3 AND used_at IS NULL`,
      [role, subjectId, purpose]
    )
    await db.query(
      `INSERT INTO password_reset_token (role, subject_id, email, token_hash, purpose, expires_at)
       VALUES ($1,$2,$3,$4,$5,NOW() + $6 * INTERVAL '1 millisecond')`,
      [role, subjectId, normalizeEmail(email), hashToken(token), purpose, ttlMs]
    )
    return token
  })
}

// Do the expensive hash only after a valid link lookup and before taking a database lock.
// Recheck the link under lock and change the password, sessions and all links atomically.
export async function resetPasswordWithToken(token, password) {
  const result = await pool.query(
    `SELECT id, role, subject_id, email, purpose FROM password_reset_token
     WHERE token_hash = $1 AND purpose IN ('reset', 'invite') AND used_at IS NULL
       AND expires_at > NOW() LIMIT 1`,
    [hashToken(token)]
  )
  const row = result.rows[0]
  if (!row) return null
  const passwordHash = await bcrypt.hash(password, 12)
  return withAuthTransaction(async db => {
    const account = await lockActiveAccount(db, row.role, row.subject_id, row.email)
    if (!account) return null
    const claimed = await db.query(
      `UPDATE password_reset_token SET used_at = NOW()
       WHERE id = $1 AND used_at IS NULL AND expires_at > clock_timestamp() RETURNING id`,
      [row.id]
    )
    if (!claimed.rows.length) return null
    let clientPasswordSql = `UPDATE "user" SET password_hash = $1, failed_attempts = 0,
           locked_until = NULL, updated_at = NOW() WHERE id = $2`
    if (row.role === 'client') {
      const column = await db.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'user' AND column_name = 'password_login'`
      )
      if (column.rows.length) {
        clientPasswordSql = `UPDATE "user" SET password_hash = $1, password_login = TRUE, failed_attempts = 0,
           locked_until = NULL, updated_at = NOW() WHERE id = $2`
      }
    }
    await db.query(
      row.role === 'client'
        ? clientPasswordSql
        : `UPDATE ${ROLE_TABLE[row.role]} SET password_hash = $1, failed_attempts = 0,
           locked_until = NULL, updated_at = NOW() WHERE id = $2`,
      [passwordHash, row.subject_id]
    )
    await revokeAllSessions(row.role, row.subject_id, db)
    return { role: row.role, account, wasInvite: row.purpose === 'invite' }
  })
}

export async function softDeleteEntity({
  entityType,
  entityId,
  payload,
  deletedByRole,
  deletedById,
  reason,
}, db = pool) {
  const purgeAfter = new Date(Date.now() + SOFT_DELETE_DAYS * 24 * 60 * 60 * 1000)
  const result = await db.query(
    `INSERT INTO deleted_items
      (entity_type, entity_id, payload, deleted_by_role, deleted_by_id, reason, purge_after)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING *`,
    [entityType, entityId, JSON.stringify(payload), deletedByRole, deletedById, reason || null, purgeAfter]
  )
  return result.rows[0]
}

// ---- soft-deleted plan register rows (goals, expenses, loans, assets, ...) ----
// entity_type is the live table name. The row is copied (as JSON computed by Postgres) into deleted_items
// and then removed from the live table so the UI stays clean; restore re-inserts it from the payload.

export const REGISTER_TABLES = [
  'financial_goal',
  'financial_expense',
  'financial_loan',
  'assets',
  'work_assets',
  'planned_loan',
  'financial_insurance',
]

export const isRegisterEntity = (entityType) => REGISTER_TABLES.includes(entityType)

// Child rows removed together with their parent (and put back with it on restore)
const LINKED_EXPENSE_COLUMN = {
  financial_loan: 'loan_id',
  financial_insurance: 'insurance_id',
}

/**
 * Archive one register row into deleted_items, then delete it from the live table.
 * The caller must already have checked ownership. Returns the deleted_items row, or null when the row is gone.
 */
export async function softDeleteRegisterRow({ table, id, deletedByRole, deletedById, reason = null }, db = pool) {
  if (!isRegisterEntity(table)) throw new Error(`softDeleteRegisterRow: unsupported table ${table}`)
  const snapshot = await db.query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE id = $1 FOR UPDATE`, [id])
  const row = snapshot.rows[0]?.row
  if (!row) return null

  const payload = { ...row }
  const linkedColumn = LINKED_EXPENSE_COLUMN[table]
  if (linkedColumn) {
    // Some schemas predate insurance_id. Only archive expenses belonging to the parent owner.
    const reference = linkedColumn === 'insurance_id' ? "to_jsonb(e)->>'insurance_id'" : 'e.loan_id'
    const linked = await db.query(
      `SELECT to_jsonb(e) AS row FROM financial_expense e WHERE ${reference} = $1 AND e.user_id = $2 FOR UPDATE`,
      [String(id), row.user_id]
    )
    payload._linkedExpenses = linked.rows.map((r) => r.row)
  }

  const item = await softDeleteEntity({
    entityType: table,
    entityId: Number(id),
    payload,
    deletedByRole,
    deletedById,
    reason,
  }, db)

  if (payload._linkedExpenses?.length) {
    await db.query('DELETE FROM financial_expense WHERE id = ANY($1::int[]) AND user_id = $2',
      [payload._linkedExpenses.map(e => e.id), row.user_id])
  }
  await db.query(`DELETE FROM ${table} WHERE id = $1`, [id])
  return item
}

async function insertRegisterJson(db, table, json) {
  const clean = { ...json }
  delete clean._linkedExpenses
  // Drop references that no longer resolve instead of failing the whole restore
  const refs = [
    ['profile_id', 'financial_profile'],
    ['loan_id', 'financial_loan'],
    ['insurance_id', 'financial_insurance'],
  ]
  for (const [column, parent] of refs) {
    if (clean[column] !== undefined && clean[column] !== null) {
      const found = await db.query(`SELECT 1 FROM ${parent} WHERE id = $1 AND user_id = $2`, [clean[column], clean.user_id])
      if (!found.rows[0]) clean[column] = null
    }
  }
  await db.query(
    `INSERT INTO ${table} SELECT * FROM jsonb_populate_record(NULL::${table}, $1::jsonb)`,
    [JSON.stringify(clean)]
  )
}

/**
 * Put a soft-deleted register row (and its linked expenses) back. `db` is a pg client or the pool.
 * Throws an Error with `statusCode` 404/409 when it cannot be restored.
 */
export async function restoreRegisterRow(db, item) {
  const table = item.entity_type
  if (!isRegisterEntity(table)) throw Object.assign(new Error('unsupported'), { statusCode: 400 })
  const payload = typeof item.payload === 'string' ? JSON.parse(item.payload) : item.payload
  const owner = await db.query('SELECT id FROM "user" WHERE id = $1 AND deleted_at IS NULL', [payload.user_id])
  if (!owner.rows[0]) {
    throw Object.assign(new Error('The client who owned this record no longer exists or is deleted. Restore the client first.'), { statusCode: 409 })
  }
  const exists = await db.query(`SELECT 1 FROM ${table} WHERE id = $1`, [payload.id])
  if (exists.rows[0]) {
    throw Object.assign(new Error('A record with this id already exists'), { statusCode: 409 })
  }
  if ((payload._linkedExpenses || []).some(e => e.user_id !== payload.user_id)) {
    throw Object.assign(new Error('The linked expenses do not belong to this client.'), { statusCode: 409 })
  }
  await insertRegisterJson(db, table, payload)
  for (const expense of payload._linkedExpenses || []) {
    const dup = await db.query('SELECT 1 FROM financial_expense WHERE id = $1', [expense.id])
    if (!dup.rows[0]) await insertRegisterJson(db, 'financial_expense', expense)
  }
  return { table, id: payload.id, userId: payload.user_id }
}

export async function purgeExpiredDeletedItems() {
  try {
    // Items under legal hold are never purged automatically
    const result = await pool.query(
      `SELECT id, entity_type, entity_id FROM deleted_items
       WHERE restored_at IS NULL AND purge_after IS NOT NULL AND purge_after < NOW()
         AND COALESCE(legal_hold, FALSE) = FALSE`
    )
    for (const row of result.rows) {
      if (row.entity_type === 'user') {
        await pool.query('DELETE FROM public."user" WHERE id = $1 AND deleted_at IS NOT NULL', [row.entity_id])
        await purgeRegisterItemsForUser(row.entity_id)
      } else if (row.entity_type === 'admin') {
        await pool.query('DELETE FROM admin WHERE id = $1 AND deleted_at IS NOT NULL', [row.entity_id])
      }
      // register rows were already removed from the live table at delete time
      await logActivity({
        action: 'permanent_purge',
        targetType: row.entity_type,
        targetId: row.entity_id,
        meta: { deletedItemId: row.id },
      })
      await pool.query('DELETE FROM deleted_items WHERE id = $1', [row.id])
    }
  } catch (error) {
    console.error('purgeExpiredDeletedItems failed')
  }
}

// When a client is permanently removed, their archived plan rows go with them (unless on legal hold).
export async function purgeRegisterItemsForUser(userId) {
  await pool.query(
    `DELETE FROM deleted_items
     WHERE entity_type = ANY($1::text[])
       AND payload->>'user_id' = $2
       AND COALESCE(legal_hold, FALSE) = FALSE`,
    [REGISTER_TABLES, String(userId)]
  )
}

// plan_view: someone opened a client's plan. De-duplicated so page changes do not flood the log.
export async function logPlanView({ actorRole, actorId, actorLabel, clientId, teamAdminId = null }) {
  try {
    const recent = await pool.query(
      `SELECT 1 FROM activity_log
       WHERE action = 'plan_view' AND actor_role = $1 AND actor_id = $2 AND target_id = $3
         AND created_at > NOW() - INTERVAL '10 minutes'
       LIMIT 1`,
      [actorRole, actorId, clientId]
    )
    if (recent.rows[0]) return false
    await logActivity({
      actorRole,
      actorId,
      actorLabel,
      action: 'plan_view',
      targetType: 'user',
      targetId: clientId,
      teamAdminId,
    })
    return true
  } catch (error) {
    console.error('logPlanView failed')
    return false
  }
}

export function resetLink(token, kind = 'reset') {
  const path = kind === 'invite' ? '/set-password' : '/reset-password'
  return `${APP_BASE_URL}${path}#token=${encodeURIComponent(token)}`
}

export async function sendOtpMail(email, code, purpose) {
  const labels = {
    signup: 'sign-up',
    login: 'sign-in',
    sensitive: 'security',
  }
  const label = labels[purpose] || 'verification'
  await sendMail({
    to: email,
    subject: `Your LifeMap ${label} code`,
    text: `Your LifeMap verification code is ${code}. It expires in 10 minutes.\n\nIf you did not request this, ignore this email.`,
    html: `<p>Your LifeMap verification code is <strong>${code}</strong>.</p><p>It expires in 10 minutes. If you did not request this, ignore this email.</p>`,
  })
}
