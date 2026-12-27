// Runs the real LifeMap API routes against a throwaway in-memory Postgres (PGlite).
// QA only. Never reads .env, never opens a database or mail connection, listens on 127.0.0.1 only.
//   node mobile-android/qa/backend.mjs <folder containing installed backend node_modules> [port]
import { registerHooks, createRequire } from 'node:module'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const deps = resolve(process.argv[2] || 'backend')
const port = Number(process.argv[3] || 4410)
const repo = new URL('../../', import.meta.url)
const depsParent = pathToFileURL(resolve(deps, 'package.json')).href
for (const key of ['DATABASE_URL', 'DB_HOST', 'RESEND_API_KEY', 'SMTP_HOST', 'OPENAI_API_KEY', 'RENDER', 'LOG_ARCHIVE_WEBHOOK_URL', 'CLASSIFIER_SERVICE_URL']) delete process.env[key]
Object.assign(process.env, {
  NODE_ENV: 'test', PORT: String(port), CORS_ORIGIN: 'https://qa.lifemap.local',
  JWT_SECRET: 'synthetic-qa-only-' + 'x'.repeat(32), ENABLE_EXTERNAL_CLASSIFICATION: 'false', RATE_LIMIT_MAX_REQUESTS: '1000000',
})

const { PGlite } = await import(createRequire(depsParent).resolve('@electric-sql/pglite').replace(/^([A-Za-z]:)/, 'file:///$1').replaceAll('\\', '/'))
const db = new PGlite()
const text = q => typeof q === 'string' ? q : q.text
// One embedded connection: hand it out one transaction at a time so BEGIN blocks cannot interleave.
let tail = Promise.resolve()
async function lock() {
  const prior = tail
  let release
  tail = new Promise(r => { release = r })
  await prior
  return release
}
const run = async (q, args) => {
  const r = await db.query(text(q), args ?? q.values)
  return { ...r, rowCount: r.rows.length || r.affectedRows || 0 }
}
class Pool {
  on() {}
  async query(q, args) { const free = await lock(); try { return await run(q, args) } finally { free() } }
  async connect() { const free = await lock(); return { query: run, release: free } }
  async end() {}
}
const mails = []
globalThis.__qa = { pg: { Pool }, sendMail: async mail => { mails.push(mail) } }

const inline = source => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true })
registerHooks({
  resolve(specifier, ctx, next) {
    if (specifier === 'pg') return inline('export default globalThis.__qa.pg')
    if (specifier === 'dotenv') return inline('export default { config() {} }')
    if (specifier.endsWith('/mailer.js')) return inline('export const sendMail = globalThis.__qa.sendMail')
    // Sign-in limits are per IP and every emulator shares one. The real limiter has its own unit tests.
    if (specifier === 'express-rate-limit') return inline('export const rateLimit = () => (q, s, n) => n(); export default rateLimit')
    if (!/^(\.|\/|node:|file:|data:)/.test(specifier) && ctx.parentURL?.startsWith(repo.href + 'backend/')) return next(specifier, { ...ctx, parentURL: depsParent })
    return next(specifier, ctx)
  },
})

const sql = name => readFile(new URL('backend/scripts/' + name, repo), 'utf8')
// Table shapes come from the generated copy of the deployed schema. Only its CREATE TABLE text is used; that script is never run.
for (const [, table, body] of (await sql('init-render-db-generated.js')).replaceAll('\r', '').matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\)\n/g)) {
  await db.exec(`CREATE TABLE "${table}" (${body
    .replace(/id INTEGER NOT NULL DEFAULT nextval\([^)]*\)/, 'id SERIAL')
    .replace(/REFERENCES user\(/g, 'REFERENCES "user"(')})`)
}
await import(new URL('backend/server.js', repo).href)

const bcrypt = createRequire(depsParent)('bcryptjs')
const people = {
  full: { email: 'planner@example.test', name: 'Test Planner' },
  empty: { email: 'new@example.test', name: 'New Person' },
  edge: { email: 'edge@example.test', name: 'Venkatanarasimharajuvaripeta Subramaniam-Krishnamurthy' },
}
export const PASSWORD = 'Synthetic-Pass-42'
async function seed() {
  // Every table: these copies of the live tables do not all point at "user", so clearing users alone leaves their plans
  // behind for whoever gets the same number next.
  const tables = (await db.query("SELECT quote_ident(tablename) AS t FROM pg_tables WHERE schemaname='public'")).rows.map(r => r.t)
  await db.exec(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE`)
  mails.length = 0
  const hash = await bcrypt.hash(PASSWORD, 4)
  const id = {}
  for (const [k, p] of Object.entries(people)) {
    id[k] = (await db.query('INSERT INTO "user"(email,password_hash,name) VALUES($1,$2,$3) RETURNING id', [p.email, hash, p.name])).rows[0].id
  }
  const add = async (table, row) => {
    const keys = Object.keys(row)
    return (await db.query(`INSERT INTO ${table}(${keys}) VALUES(${keys.map((_, i) => '$' + (i + 1))}) RETURNING id`, Object.values(row))).rows[0].id
  }
  const profile = (user, extra) => add('financial_profile', { user_id: user, lifespan_years: 88, income_growth_rate: 0.07, asset_growth_rate: 0.1, inflation_rate: 0.06, ...extra })
  const F = { user_id: id.full }
  F.profile_id = await profile(id.full, { age: 34, work_tenure_years: 24, current_annual_gross_income: 1800000 })
  for (const [name, category, tag, current_value, sip_amount, expected_return] of [
    ['Nifty 50 index fund', 'Equity mutual funds', 'Investment', 1450000, 25000, 0.12],
    ['Fixed deposit – SBI', 'Fixed deposits', 'Emergency', 400000, 0, 0.07],
    ['PPF account', 'PPF / EPF', 'Retirement', 820000, 12500, 0.071],
    ['Sovereign gold bonds', 'Gold / SGB', 'Investment', 260000, 0, 0.08],
    ['Flat in Pune', 'Real estate', 'Personal', 8500000, 0, 0.05],
  ]) await add('assets', { ...F, name, category, tag, current_value, sip_amount, expected_return })
  await add('work_assets', { ...F, stream: 'Freelance design', amount: 240000, growth_rate: 0.05, end_age: 55 })
  for (const [name, category, flexibility, target_amount, target_age] of [
    ['Child’s college', 'Higher education', 'Non-negotiable', 2500000, 48], ['New car', 'Vehicle', 'Deferrable', 1200000, 38],
    ['Family trip to Japan', 'Holiday / trip', 'Aspirational', 600000, 36],
  ]) await add('financial_goal', { ...F, name, description: name, category, flexibility, target_amount, amount: target_amount, target_age, inflation_pct: 6 })
  const loan = await add('financial_loan', { ...F, name: 'Home loan', lender: 'HDFC Bank', type: 'Home loan', amount: 4200000, principal_outstanding: 4200000, emi: 38000, rate: 8.5, frequency: 'Monthly', end_date: '2042-06-01' })
  await add('financial_loan', { ...F, name: 'Car loan', lender: 'ICICI Bank', type: 'Car loan', amount: 380000, principal_outstanding: 380000, emi: 11200, rate: 9.2, frequency: 'Monthly', end_date: '2029-12-01' })
  await add('planned_loan', { ...F, name: 'Education loan', lender: 'SBI', type: 'Education loan', principal: 1000000, rate: 10, emi: 15000, frequency: 'Monthly', start_year: 2032 })
  await add('financial_expense', { ...F, category: 'Loan EMI', description: 'Home loan EMI', amount: 38000, frequency: 'Monthly', loan_id: loan })
  for (const [description, need_type, amount, frequency] of [
    ['Groceries', 'Need', 14000, 'Monthly'], ['Electricity and water', 'Need', 4200, 'Monthly'], ['School fees', 'Need', 45000, 'Quarterly'],
    ['Eating out', 'Want', 6500, 'Monthly'], ['Annual holiday', 'Want', 120000, 'Annually'],
  ]) await add('financial_expense', { ...F, category: 'Living', description, amount, frequency, need_type, personal_inflation: 0.06, start_age: 34, end_age: 88 })
  await add('financial_insurance', { ...F, policy_type: 'Term life', provider: 'LIC', policy_number: 'TEST-0001', cover: 10000000, premium: 14500, frequency: 'Yearly', end_date: '2052-03-31' })
  await add('financial_insurance', { ...F, policy_type: 'Health', provider: 'Star Health', policy_number: 'TEST-0002', cover: 1000000, premium: 22000, frequency: 'Yearly', end_date: '2027-03-31' })

  const E = { user_id: id.edge }
  E.profile_id = await profile(id.edge, { age: 59, work_tenure_years: 1, current_annual_gross_income: 9999999999, lifespan_years: 105 })
  await add('assets', { ...E, name: 'AVeryLongUnbrokenHoldingNameWithoutSpaces' + 'X'.repeat(60), category: 'Real estate', tag: 'Investment', current_value: 999999999999, sip_amount: 9999999, expected_return: 0.3 })
  await add('assets', { ...E, name: 'Zero value', category: 'Cash', tag: 'Emergency', current_value: 0, sip_amount: 0, expected_return: 0 })
  for (let i = 0; i < 40; i++) await add('financial_expense', { ...E, category: 'Living', description: `Expense ${i} with a long description that wraps`, amount: i ? 1234567.89 : 0, frequency: 'Monthly', need_type: i % 2 ? 'Need' : 'Want', personal_inflation: 0.06, start_age: 59, end_age: 105 })
  await add('financial_loan', { ...E, name: 'Loan above income', lender: 'Bank', type: 'Personal loan', amount: 999999999, principal_outstanding: 999999999, emi: 99999999, rate: 36, frequency: 'Monthly', end_date: '2027-01-01' })
  await add('financial_goal', { ...E, name: 'Goal ' + 'long name '.repeat(9), description: 'x', category: 'Other', flexibility: 'Committed', target_amount: 999999999, amount: 999999999, target_age: 60, inflation_pct: 25 })
}
try { await seed() } catch (e) { console.error('Seed failed:', e.message); process.exit(1) }

const insert = async (table, row) => {
  const keys = Object.keys(row)
  return (await db.query(`INSERT INTO ${table}(${keys}) VALUES(${keys.map((_, i) => '$' + (i + 1))}) RETURNING id`, Object.values(row))).rows[0].id
}
let made = 0
let signing = Promise.resolve()
// Test-only control surface. Lives in this file, never in the API or in either APK.
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const send = body => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)) }
  try {
    if (url.pathname === '/otp') {
      const mail = mails.findLast(m => m.to === url.searchParams.get('email'))
      return send({ code: mail && `${mail.text} ${mail.html}`.match(/\b\d{6}\b/)?.[0], sent: mails.length })
    }
    // A full password + code sign-in, one at a time because the real API limits codes per account.
    if (url.pathname === '/token') {
      signing = signing.catch(() => {}).then(async () => {
        const email = url.searchParams.get('email')
        await db.query('DELETE FROM email_otp')
        const post = async (path, body) => (await fetch(`http://127.0.0.1:${port}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()
        const { pendingToken } = await post('/login', { identifier: email, password: PASSWORD })
        const mail = mails.findLast(m => m.to === (url.searchParams.get('mail') || email))
        return post('/login/verify', { pendingToken, otp: `${mail.text} ${mail.html}`.match(/\b\d{6}\b/)[0] })
      })
      return send(await signing)
    }
    // A new advisor, or a new client with a plan as an older app version would have left it (nothing recorded).
    if (url.pathname === '/advisor') {
      const n = ++made
      const row = { username: `advisor${n}`, email: `advisor${n}@example.test`, name: `Advisor ${n}` }
      const table = url.searchParams.get('super') ? 'super_admin' : 'admin'
      if (table === 'super_admin') delete row.name
      return send({ ...row, id: await insert(table, { ...row, password_hash: await bcrypt.hash(PASSWORD, 4) }) })
    }
    if (url.pathname === '/client') {
      const o = JSON.parse(url.searchParams.get('o'))
      const email = `client${++made}@example.test`
      const user = await insert('"user"', { email, name: o.name, password_hash: await bcrypt.hash(PASSWORD, 4), admin_id: o.advisor ?? null })
      const profile = await insert('financial_profile', { user_id: user, age: 40, work_tenure_years: 20, current_annual_gross_income: 1200000, lifespan_years: 85, income_growth_rate: 0.07, asset_growth_rate: 0.1, inflation_rate: 0.06, total_asset_gross_market_value: o.total, personal_asset_value: o.personal })
      const assets = []
      for (const [name, tag, current_value] of o.assets) assets.push(await insert('assets', { user_id: user, profile_id: profile, name, tag, category: 'Other', current_value }))
      for (const [name, tag, current_value] of o.removed ?? []) await insert('deleted_items', { entity_type: 'assets', entity_id: 900000 + ++made, payload: JSON.stringify({ user_id: user, name, tag, current_value }) })
      for (const [name, rate] of o.loans ?? []) await insert('financial_loan', { user_id: user, profile_id: profile, name, lender: 'Bank', type: 'Home loan', amount: 1000000, principal_outstanding: 1000000, emi: 12000, rate, frequency: 'Monthly' })
      return send({ id: user, email, name: o.name, profile, assets })
    }
    // An asset change recorded by an older version whose total never followed.
    if (url.pathname === '/missed') {
      const [asset, from, to] = ['asset', 'from', 'to'].map(k => Number(url.searchParams.get(k)))
      const { user_id, profile_id } = (await db.query('UPDATE assets SET current_value=$2 WHERE id=$1 RETURNING user_id, profile_id', [asset, to])).rows[0]
      const { t, p } = (await db.query('SELECT total_asset_gross_market_value t, personal_asset_value p FROM financial_profile WHERE id=$1', [profile_id])).rows[0]
      const { l } = (await db.query('SELECT sum(current_value) l FROM assets WHERE user_id=$1', [user_id])).rows[0]
      await insert('asset_total_event', { user_id, profile_id, kind: 'asset', asset_id: asset, total_before: from, personal_before: 0, total_after: to, personal_after: 0, saved_total: t, saved_personal: p, listed_total: l, listed_personal: 0, actor_role: 'client', actor_id: user_id })
      return send({ ok: true })
    }
    if (url.pathname === '/age') { await db.exec("UPDATE asset_total_event SET created_at = created_at - INTERVAL '10 minutes'"); return send({ ok: true }) }
    if (url.pathname === '/reset') { await seed(); return send({ ok: true }) }
    if (url.pathname === '/rows') return send((await db.query('SELECT * FROM ' + url.searchParams.get('table').replace(/[^a-z_"]/g, '') + ' ORDER BY id')).rows)
    res.statusCode = 404; send({})
  } catch (e) { res.statusCode = 500; send({ error: e.message }) }
}).listen(port + 1, '127.0.0.1', () => console.log('QA API', port, 'control', port + 1, fileURLToPath(repo)))
