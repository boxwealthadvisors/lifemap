// The real API routes on a throwaway in-memory Postgres with the full schema, plus the app's own load and save code.
// Works against older versions too, so the same scenarios can show what they did. With LIFEMAP_TEST_PG set to a throwaway
// PostgreSQL server on this computer, each test file gets its own new database there and requests really do overlap.
import { registerHooks } from 'node:module'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import express from 'express'
import { PGlite } from '@electric-sql/pglite'

const read = path => readFile(new URL('../../' + path, import.meta.url), 'utf8')
const inline = source => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true })

export const realPostgres = Boolean(process.env.LIFEMAP_TEST_PG)
async function newDatabase(t) {
  if (!realPostgres) {
    const db = new PGlite()
    t.after(() => db.close())
    return { db }
  }
  const url = new URL(process.env.LIFEMAP_TEST_PG)
  assert.ok(url.hostname === '127.0.0.1' && url.port && url.port !== '5432', 'Tests only use a separate local server, never the usual port')
  const { default: pg } = await import('pg')
  const name = 'lifemap_test_' + process.pid + '_' + Math.random().toString(36).slice(2, 8)
  const first = new pg.Client({ connectionString: url.href })
  await first.connect()
  await first.query('CREATE DATABASE ' + name)
  await first.end()
  url.pathname = '/' + name
  const { guardPool } = await import('../config/runtime.js')
  const pool = guardPool(new pg.Pool({ connectionString: url.href, max: 12 }))
  t.after(() => pool.end())
  return { db: { query: pool.query.bind(pool), exec: q => pool.query(q) }, pool }
}

export async function startPlan(t) {
  const { db, pool: real } = await newDatabase(t)
  const sql = (await read('backend/scripts/init-render-db-generated.js')).replaceAll('\r', '')
  for (const [, table, body] of sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\)\n/g)) {
    await db.exec(`CREATE TABLE "${table}" (${body.replace(/id INTEGER NOT NULL DEFAULT nextval\([^)]*\)/, 'id SERIAL').replace(/REFERENCES user\(/g, 'REFERENCES "user"(')})`)
  }
  // One connection, handed out a transaction at a time, as a row lock on the client would.
  let tail = Promise.resolve()
  const take = async () => { const prior = tail; let free; tail = new Promise(r => { free = r }); await prior; return free }
  const pool = real ?? {
    async query(...a) { const free = await take(); try { return await db.query(...a) } finally { free() } },
    async connect() { const free = await take(); return { query: db.query.bind(db), release: free } },
  }
  const warnings = []
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...a) => { if (method !== 'log') warnings.push(a.map(x => x?.message ? `${x.message} ${x.code || ''} ${x.detail || ''} ${x.where || ''} ${String(x.query || '').slice(0, 200)}` : x).join(' ')) })
  globalThis.__plan = { pool, http: null }
  globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} }
  const hooks = registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier.endsWith('/config/database.js')) return inline('export default globalThis.__plan.pool')
      if (specifier === '../services/api') return inline('export default new Proxy({}, { get: (_, k) => globalThis.__plan.http[k] })')
      if (specifier === '../store/enhanced-store') return inline('export const useLifeSheetStore = { getState: () => ({}) }')
      if (specifier === 'pg') throw Error('External database disabled in tests.')
      if (specifier === './planLinks') return next('./planLinks.js', ctx)
      return next(specifier, ctx)
    },
  })
  t.after(() => hooks.deregister())
  const { ensureLifemapMockupSchema } = await import('../scripts/ensure-lifemap-mockup-schema.js')
  await ensureLifemapMockupSchema(pool)
  await db.exec('ALTER TABLE financial_expense ADD COLUMN IF NOT EXISTS insurance_id INTEGER') // most databases have it
  const { default: financial } = await import('../routes/financial.js')
  const { setAdminUserContext } = await import('../middleware/adminUserContext.js')
  const app = express()
  app.use(express.json())
  app.use('/client/:id', (req, res, next) => { req.user = { id: Number(req.params.id), email: 'c@example.test' }; next() }, financial)
  app.use('/staff/:role/:id', (req, res, next) => { req.admin = { id: Number(req.params.id), role: req.params.role, username: 'advisor' }; next() }, setAdminUserContext, financial)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))

  const call = async (method, path, body) => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
    return { status: res.status, body: await res.json() }
  }
  const api = async (method, path, expected, body) => {
    const r = await call(method, path, body)
    assert.equal(r.status, expected, `${method} ${path} ${JSON.stringify(r.body)}`)
    return r.body
  }
  const rows = async (q, args) => (await db.query(q, args)).rows
  const one = async (q, args) => (await rows(q, args))[0]
  const add = async (table, row) => {
    const keys = Object.keys(row)
    return (await one(`INSERT INTO ${table}(${keys}) VALUES(${keys.map((_, i) => '$' + (i + 1))}) RETURNING id`, Object.values(row))).id
  }
  let made = 0
  await add('super_admin', { username: 's', email: 's@example.test', password_hash: 'x' })
  const advisors = []
  for (const n of ['a', 'b']) advisors.push(await add('admin', { username: n, email: n + '@example.test', password_hash: 'x' }))

  /** A client with one row in every register. */
  async function client({ total = 1000, personal = 0, advisor = advisors[0], asset = 700 } = {}) {
    const id = await add('"user"', { email: `p${++made}@example.test`, name: 'Plan', password_hash: 'x', admin_id: advisor })
    const household = JSON.stringify([{ n: 'Asha', rel: 'Spouse', age: 35, income: 100, g: 5, workTill: 60 }, { id: 'hh-9', n: 'Ravi', rel: 'Child', age: 5, income: 0, g: 0, workTill: 0 }])
    const F = { user_id: id }
    F.profile_id = await add('financial_profile', { ...F, age: 40, work_tenure_years: 20, current_annual_gross_income: 1200, lifespan_years: 85, income_growth_rate: 0.07, asset_growth_rate: 0.1, inflation_rate: 0.06, total_asset_gross_market_value: total, personal_asset_value: personal, household })
    const ids = { profile: F.profile_id }
    ids.assets = await add('assets', { ...F, name: 'Original', tag: 'Investment', category: 'Other', current_value: asset, expected_return: 0.06 })
    ids.work = await add('work_assets', { ...F, stream: 'Original', amount: 700, growth_rate: 0.05, end_age: 60 })
    ids.goals = await add('financial_goal', { ...F, name: 'Original', target_amount: 700, target_age: 50, inflation_pct: 6, category: 'Other', flexibility: 'Committed', span_years: 1 })
    ids.loans = await add('financial_loan', { ...F, name: 'Original', lender: 'Bank', type: 'Home loan', amount: 700, principal_outstanding: 700, emi: 70, rate: 8.4, frequency: 'Monthly', end_date: '2040-06-01' })
    ids.emi = await add('financial_expense', { ...F, loan_id: ids.loans, description: 'Loan EMI - Bank', category: 'Debt', amount: 70, frequency: 'Monthly' })
    ids.planned = await add('planned_loan', { ...F, name: 'Original', lender: 'Bank', type: 'Home loan', principal: 700, rate: 9, emi: 70, frequency: 'Monthly', start_year: 2035 })
    ids.expenses = await add('financial_expense', { ...F, description: 'Original', category: 'Living', amount: 700, frequency: 'Monthly', need_type: 'Need', personal_inflation: 0.06, start_age: 40, end_age: 85 })
    ids.insurance = await add('financial_insurance', { ...F, policy_type: 'Term life', cover: 700, premium: 120, frequency: 'Yearly', provider: 'Original' })
    return { id, ids, C: '/client/' + id, F }
  }
  const totals = async c => {
    const p = await one('SELECT total_asset_gross_market_value t, personal_asset_value p FROM financial_profile WHERE user_id=$1', [c.id])
    return [Number(p.t), Number(p.p)]
  }

  // The browser's ApiService, for one signed-in session. Failures can be injected between the app and the server.
  function http(base, net = {}, query = '') {
    const send = async (method, path, body) => {
      if (net.before) await net.before(method, path, body)
      const r = await call(method, base + path + query, body)
      if (net.after) await net.after(method, path, r)
      if (r.status >= 400) throw Object.assign(new Error(r.body.error), { status: r.status, code: r.body.code, conflicts: r.body.conflicts })
      return r.body
    }
    const names = { FinancialAsset: 'asset', WorkAsset: 'work-asset', FinancialGoal: 'goal', FinancialLoan: 'loan', PlannedLoan: 'planned-loan', FinancialExpense: 'expense', FinancialInsurance: 'insurance', FinancialProfile: 'profile' }
    return new Proxy({}, { get: (_, key) => (...a) => {
      if (key === 'savePlanChanges') return send('POST', '/plan-changes', a[0])
      if (key === 'settlePlanChange') return send('POST', '/plan-changes/settle', a[0])
      const [, verb, name] = key.match(/^(get|create|update|delete)(\w+?)s?(?:ForUser)?$/)
      const path = names[name]
      if (verb === 'get') return send('GET', `/${path}${['work-asset', 'planned-loan'].includes(path) ? 's' : ''}/${a[0]}`)
      if (verb === 'create') return send('POST', '/' + path, a[0])
      return send(verb === 'update' ? 'PUT' : 'DELETE', `/${path}/${a[0]}`, verb === 'update' ? a[1] : undefined)
    } })
  }
  return { db, rows, one, add, call, api, client, totals, http, advisors, warnings }
}
