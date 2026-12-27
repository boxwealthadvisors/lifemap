// Google-only migration on throwaway PostgreSQL. Never port 5432.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { migrateGoogleSignIn, missingGoogleSchema } from '../scripts/migrate-google-signin.js'

const urlText = process.env.LIFEMAP_TEST_PG
const enabled = Boolean(urlText)
let adminUrl, pg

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

async function googleShape(db) {
  const passwordLogin = await db.query(`
    SELECT column_name, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'user' AND column_name = 'password_login'`)
  const tables = await db.query(`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name IN ('google_identity', 'google_auth_nonce', 'google_token_use')
    ORDER BY 1`)
  const disconnected = await db.query(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'google_identity' AND column_name = 'disconnected_at'`)
  return {
    passwordLogin: passwordLogin.rows.length === 1,
    tables: tables.rows.map(row => row.table_name),
    disconnected: disconnected.rows.length === 1,
  }
}

before(async () => {
  if (!enabled) return
  adminUrl = new URL(urlText)
  assertThrowaway(adminUrl)
  pg = (await import('pg')).default
})

async function withDatabase(name, fn) {
  const admin = new pg.Client({ connectionString: adminUrl.href })
  await admin.connect()
  await admin.query('CREATE DATABASE ' + name)
  await admin.end()
  const dbUrl = new URL(adminUrl.href)
  dbUrl.pathname = '/' + name
  const pool = new pg.Pool({ connectionString: dbUrl.href, max: 2 })
  try {
    await fn(pool)
  } finally {
    await pool.end()
    const drop = new pg.Client({ connectionString: adminUrl.href })
    await drop.connect()
    await drop.query('DROP DATABASE IF EXISTS ' + name)
    await drop.end()
  }
}

test('Google-only migration is additive, transactional and idempotent on fresh PostgreSQL', { skip: !enabled }, async () => {
  const name = 'lifemap_google_fresh_' + process.pid
  await withDatabase(name, async (pool) => {
    await pool.query(`
      CREATE TABLE public."user" (
        id SERIAL PRIMARY KEY,
        email VARCHAR(255) UNIQUE NOT NULL,
        name VARCHAR(255),
        password_hash VARCHAR(255),
        consent_version VARCHAR(40)
      )`)
    await pool.query(`INSERT INTO public."user" (email, name, password_hash, consent_version)
      VALUES ('keep@example.org', 'Keep', 'hash', 'v1.1-2026-11-18')`)
    assert.ok((await missingGoogleSchema(pool)).length > 0)
    await migrateGoogleSignIn(pool)
    await migrateGoogleSignIn(pool)
    const shape = await googleShape(pool)
    assert.equal(shape.passwordLogin, true)
    assert.deepEqual(shape.tables, ['google_auth_nonce', 'google_identity', 'google_token_use'])
    assert.equal(shape.disconnected, true)
    assert.deepEqual(await missingGoogleSchema(pool), [])
    const kept = await pool.query(`SELECT email, consent_version, password_login FROM public."user"`)
    assert.equal(kept.rows[0].email, 'keep@example.org')
    assert.equal(kept.rows[0].consent_version, 'v1.1-2026-11-18')
    assert.equal(kept.rows[0].password_login, true)
    const other = await pool.query(`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN ('assets', 'financial_goal', 'admin')`)
    assert.equal(other.rows.length, 0)
  })
})

test('Google-only migration upgrades a previous-version LifeMap schema without rewriting rows', { skip: !enabled }, async () => {
  const name = 'lifemap_google_prev_' + process.pid
  await withDatabase(name, async (pool) => {
    await applyGeneratedSchema(pool)
    const before = await pool.query(`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'user' AND column_name = 'password_login'`)
    assert.equal(before.rows.length, 0)
    await pool.query(`INSERT INTO public."user" (email, name, password_hash) VALUES ('prev@example.org', 'Prev', 'hash')`)
    const usersBefore = await pool.query(`SELECT id, email, name, password_hash FROM public."user" ORDER BY id`)
    await migrateGoogleSignIn(pool)
    await migrateGoogleSignIn(pool)
    const shape = await googleShape(pool)
    assert.equal(shape.passwordLogin, true)
    assert.deepEqual(shape.tables, ['google_auth_nonce', 'google_identity', 'google_token_use'])
    assert.equal(shape.disconnected, true)
    const usersAfter = await pool.query(`SELECT id, email, name, password_hash FROM public."user" ORDER BY id`)
    assert.deepEqual(usersAfter.rows, usersBefore.rows)
    const planTables = await pool.query(`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN ('assets', 'financial_goal')
      ORDER BY 1`)
    assert.deepEqual(planTables.rows.map(row => row.table_name), ['assets', 'financial_goal'])
  })
})

after(async () => {})
