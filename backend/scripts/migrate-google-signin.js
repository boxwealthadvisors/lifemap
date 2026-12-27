// Additive Google sign-in schema only. Idempotent and transactional.
// Does not run the broad LifeMap schema-maintenance script.
//   DATABASE_URL=... node backend/scripts/migrate-google-signin.js
import path from 'path'
import { fileURLToPath } from 'url'

const STATEMENTS = [
  `ALTER TABLE public."user" ADD COLUMN IF NOT EXISTS password_login BOOLEAN DEFAULT TRUE`,
  `CREATE TABLE IF NOT EXISTS google_identity (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES public."user"(id) ON DELETE CASCADE,
      provider VARCHAR(20) NOT NULL DEFAULT 'google',
      subject VARCHAR(255) NOT NULL,
      email VARCHAR(255) NOT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      disconnected_at TIMESTAMP,
      UNIQUE (provider, subject),
      UNIQUE (user_id, provider)
    )`,
  `ALTER TABLE google_identity ADD COLUMN IF NOT EXISTS disconnected_at TIMESTAMP`,
  `CREATE TABLE IF NOT EXISTS google_auth_nonce (
      nonce_hash VARCHAR(64) PRIMARY KEY,
      expires_at TIMESTAMP NOT NULL,
      consumed_at TIMESTAMP
    )`,
  `CREATE TABLE IF NOT EXISTS google_token_use (
      token_hash VARCHAR(64) PRIMARY KEY,
      expires_at TIMESTAMP NOT NULL
    )`,
]

export async function migrateGoogleSignIn(pool) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    for (const sql of STATEMENTS) await client.query(sql)
    const missing = await missingGoogleSchema(client)
    if (missing.length) throw new Error('Google schema is not ready: ' + missing.join('; '))
    await client.query('COMMIT')
    return { ok: true, statements: STATEMENTS.length }
  } catch (error) {
    try { await client.query('ROLLBACK') } catch { /* connection may already be closed */ }
    throw error
  } finally {
    client.release()
  }
}

export async function missingGoogleSchema(db) {
  const missing = []
  const checks = [
    ['password_login', `SELECT password_login FROM public."user" LIMIT 0`],
    ['google_identity', `SELECT user_id, provider, subject, email, disconnected_at FROM google_identity LIMIT 0`],
    ['google_auth_nonce', `SELECT nonce_hash, expires_at, consumed_at FROM google_auth_nonce LIMIT 0`],
    ['google_token_use', `SELECT token_hash, expires_at FROM google_token_use LIMIT 0`],
  ]
  for (const [name, sql] of checks) {
    try { await db.query(sql) } catch (error) { missing.push(name + ': ' + error.message) }
  }
  return missing
}

async function runStandalone() {
  const { default: pool } = await import('../config/database.js')
  try {
    const result = await migrateGoogleSignIn(pool)
    console.log('[google-migrate] ready', result.statements, 'statements')
  } finally {
    await pool.end()
  }
}

const self = fileURLToPath(import.meta.url)
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(self)) {
  runStandalone().catch((error) => {
    console.error('[google-migrate] failed', error.message)
    process.exit(1)
  })
}

export default migrateGoogleSignIn
