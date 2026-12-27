import { isIP } from 'node:net'

// The server runs in UTC, as it does on Render. On a PC ahead of UTC, pg would otherwise send every saved date a day early.
process.env.TZ = 'UTC'

export const isProduction = env => env.NODE_ENV === 'production' || env.RENDER === 'true'

export function assertDeployment(env) {
  if (!isProduction(env)) return
  if (env.NODE_ENV !== 'production') throw new Error('Set NODE_ENV to production on Render')
  for (const name of ['JWT_SECRET', ...(env.TOTP_ENC_KEY !== undefined ? ['TOTP_ENC_KEY'] : [])]) {
    if (Buffer.byteLength((env[name] || '').trim()) < 32) throw new Error(name + ' must have at least 32 bytes')
  }
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('TLS checks must be enabled')
  if (!env.RESEND_API_KEY && !env.SMTP_HOST) throw new Error('Configure secure email delivery')
  if (env.GOOGLE_SIGNIN_TEST === 'true' || env.GOOGLE_SIGNIN_TEST === '1') {
    throw new Error('GOOGLE_SIGNIN_TEST cannot be set in production')
  }
  if (env.GOOGLE_SIGNIN_ENABLED === 'true' || env.GOOGLE_SIGNIN_ENABLED === '1') {
    if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(String(env.GOOGLE_CLIENT_ID_WEB || '').trim())) {
      throw new Error('GOOGLE_CLIENT_ID_WEB is required when Google sign-in is enabled')
    }
  }
}

export function databaseConfig(env) {
  const limits = {
    max: 10, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000,
    idle_in_transaction_session_timeout: 60000, statement_timeout: 30000,
    allowExitOnIdle: true,
  }
  if (!env.DATABASE_URL) {
    const host = env.DB_HOST || 'localhost'
    if (isProduction(env) || !['localhost', '127.0.0.1', '::1'].includes(host)) {
      throw new Error('A PostgreSQL DATABASE_URL is required outside local development')
    }
    return { ...limits, host, port: env.DB_PORT || 5432, database: env.DB_NAME || 'life_sheet',
      user: env.DB_USER || 'postgres', password: env.DB_PASSWORD }
  }

  // pg reparses connectionString and lets URL parameters override supplied TLS options.
  // Pass only the individual connection fields and never include the URL in an error.
  let url, credentials
  try {
    url = new URL(env.DATABASE_URL)
    credentials = { user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.slice(1)) }
  } catch { throw new Error('Invalid PostgreSQL DATABASE_URL') }
  let host = url.hostname
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !host || host.includes('%') ||
      !credentials.database || !credentials.user || !credentials.password || url.hash ||
      isIP(host) || host.startsWith('[')) {
    throw new Error('Use a PostgreSQL URL with a DNS hostname, database and credentials')
  }
  // Opt in only after confirming the service and database share a Render private network.
  // Never forward credentials to a different instance, port, custom hostname or arbitrary override.
  const privateHost = env.LIFEMAP_PRIVATE_DB_HOST
  if (privateHost) {
    if (env.RENDER !== 'true' || !/^dpg-[a-z0-9]+-[a-z]$/.test(privateHost) ||
        (url.port && url.port !== '5432') ||
        (host !== privateHost && host !== privateHost + '.oregon-postgres.render.com')) {
      throw new Error('Private database binding does not match the configured database')
    }
    host = privateHost
  }
  const internal = env.RENDER === 'true' && /^dpg-[a-z0-9]+-[a-z]$/.test(host)
  const permitted = internal ? ['require'] : ['require', 'verify-full']
  for (const [key, value] of url.searchParams) {
    if (key !== 'sslmode' || !permitted.includes(value)) throw new Error('Unsupported database URL option')
  }
  // Render's single-label private-network endpoints present self-signed certificates.
  // TLS is still mandatory. All other hosts require chain and hostname validation.
  const ssl = { minVersion: 'TLSv1.2', rejectUnauthorized: !internal }
  const application_name = internal ? 'lifemap-api-private' : 'lifemap-api'
  return { ...limits, ...credentials, host, port: Number(url.port || 5432), ssl, application_name }
}

/**
 * A connection can drop while a request is using it, not only while idle. The request's own query already fails and answers
 * with an error; without a listener the same event would also stop the whole server. No error text: it can hold client data.
 */
export function guardPool(pool) {
  pool.on('error', () => console.error('[db] idle connection failed'))
  pool.on('connect', client => client.on('error', () => console.error('[db] connection lost during a request')))
  return pool
}

export async function checkSecuritySchema(db) {
  // No DDL or data reads on production boot. Deployment fails if prerequisites are missing.
  for (const statement of [
    'SELECT session_version, locked_until, deleted_at, admin_id FROM public."user" LIMIT 0',
    'SELECT session_version, locked_until, deleted_at, is_active, totp_secret, totp_pending_secret FROM admin LIMIT 0',
    'SELECT session_version, locked_until, totp_secret, totp_pending_secret FROM super_admin LIMIT 0',
    'SELECT jti, role, subject_id, last_seen_at, revoked_at FROM auth_session LIMIT 0',
    'SELECT purpose, code_hash, attempts, expires_at, consumed_at FROM email_otp LIMIT 0',
    'SELECT token_hash, purpose, expires_at, used_at FROM password_reset_token LIMIT 0',
    'SELECT action, meta FROM activity_log LIMIT 0',
    'SELECT day, csv_content FROM activity_log_archive LIMIT 0',
    'SELECT purge_after, legal_hold, restored_at FROM deleted_items LIMIT 0',
    'SELECT user_id, key, request_hash, response FROM plan_change LIMIT 0',
    'SELECT user_id, kind, saved_total, listed_total FROM asset_total_event LIMIT 0',
  ]) await db.query(statement)
  if (process.env.GOOGLE_SIGNIN_ENABLED === 'true' || process.env.GOOGLE_SIGNIN_ENABLED === '1') {
    for (const statement of [
      'SELECT password_login FROM public."user" LIMIT 0',
      'SELECT user_id, provider, subject, email, disconnected_at FROM google_identity LIMIT 0',
      'SELECT nonce_hash, expires_at, consumed_at FROM google_auth_nonce LIMIT 0',
      'SELECT token_hash, expires_at FROM google_token_use LIMIT 0',
    ]) await db.query(statement)
  }
}
