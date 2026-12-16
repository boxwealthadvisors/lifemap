import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { createApi, finishApi, concurrencyLimit, allowedOrigins } from './http.js'
import { assertDeployment, checkSecuritySchema, databaseConfig } from '../config/runtime.js'
import { csvCell } from './csv.js'
import { sendMail } from './mailer.js'
import { passwordProblem } from '../../src/lib/password.js'

const prod = { NODE_ENV: 'production', RENDER: 'true', CORS_ORIGIN: 'https://lifemap.finance, https://www.lifemap.finance/' }

async function serve(t, env = prod, db) {
  const app = createApi(env, db)
  app.get('/api/fixture', (req, res) => res.json({ ok: true, ip: req.ip }))
  app.post('/api/fixture', (req, res) => res.json(req.body))
  app.get('/api/failure', () => { throw new Error('private-fixture') })
  const server = finishApi(app).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  return (path, init = {}) => fetch('http://127.0.0.1:' + server.address().port + path, init)
}

test('deployed service requires a real signing key, secure transport and email delivery', () => {
  const settings = { ...prod, JWT_SECRET: randomBytes(32).toString('hex'), RESEND_API_KEY: 'test' }
  assert.doesNotThrow(() => assertDeployment(settings))
  for (const invalid of [{ JWT_SECRET: '' }, { JWT_SECRET: 'short' }, { TOTP_ENC_KEY: 'short' },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' }, { NODE_ENV: 'development' }, { RESEND_API_KEY: '' }]) {
    assert.throws(() => assertDeployment({ ...settings, ...invalid }))
  }
  for (const CORS_ORIGIN of ['*','https://*.example.org', 'http://localhost:5174', 'https://example.org/path', 'null']) {
    assert.throws(() => allowedOrigins({ ...settings, CORS_ORIGIN }))
  }
})

test('Postgres verifies remote hosts and confines the self-signed exception to Render internal names', () => {
  const env = { ...prod, DATABASE_URL: 'postgres://test:example%21@db.example.org:5432/test_db?sslmode=require' }
  const config = databaseConfig(env)
  const client = new pg.Client(config)
  assert.equal(client.host, 'db.example.org')
  assert.equal(client.ssl.rejectUnauthorized, true)
  assert.equal(client.ssl.minVersion, 'TLSv1.2')
  assert.equal(config.password, 'example!')
  const internal = { ...prod, DATABASE_URL: 'postgresql://test:example@dpg-example-a/test_db' }
  assert.equal(databaseConfig(internal).ssl.rejectUnauthorized, false)
  assert.equal(databaseConfig({ ...internal, RENDER: undefined }).ssl.rejectUnauthorized, true)
  assert.equal(databaseConfig({ ...prod, DATABASE_URL: 'postgres://test:example@dpg-example-a.oregon-postgres.render.com/test' }).ssl.rejectUnauthorized, true)
  for (const DATABASE_URL of ['', 'private-fixture', env.DATABASE_URL + '&ssl=false', env.DATABASE_URL + '&sslmode=disable',
    env.DATABASE_URL + '&sslmode=no-verify', env.DATABASE_URL + '&host=local', 'postgres://test:secret@127.0.0.1/test']) {
    assert.throws(() => databaseConfig({ ...prod, DATABASE_URL }), e => !e.message.includes('private-fixture'))
  }
})

test('private routing binds the same Render database and cannot redirect credentials', () => {
  const env = { ...prod, LIFEMAP_PRIVATE_DB_HOST: 'dpg-example-a' }
  const config = host => databaseConfig({ ...env, DATABASE_URL: 'postgres://test:example@' + host + '/fixture' })
  for (const host of ['dpg-example-a', 'dpg-example-a.oregon-postgres.render.com']) {
    const db = config(host)
    assert.equal(db.host, 'dpg-example-a')
    assert.equal(db.database, 'fixture')
    assert.equal(db.application_name, 'lifemap-api-private')
    assert.equal(db.ssl.minVersion, 'TLSv1.2')
  }
  for (const host of ['dpg-other-a', 'db.example.org', 'dpg-example-a:9100', 'dpg-example-a.oregon-postgres.render.com.example.org']) {
    assert.throws(() => config(host), /binding/)
  }
})

test('readiness checks connectivity without exposing errors, reading records or writing', async t => {
  const calls = []
  const request = await serve(t, prod, {
    async query({ text }) {
      calls.push(text)
      if (calls.length === 1) throw new Error('private-fixture')
    },
  })
  const failed = await request('/health')
  assert.equal(failed.status, 503)
  assert.deepEqual(await failed.json(), { status: 'Unavailable' })
  for (let i = 0; i < 2; i++) assert.equal((await request('/health')).status, 200)
  assert.deepEqual(calls, ['SELECT 1', 'SELECT 1'])
})

test('schema preflight reads definitions only and propagates missing prerequisites', async () => {
  const queries = []
  await checkSecuritySchema({ query: async sql => queries.push(sql) })
  assert.ok(queries.length >= 9 && queries.every(sql => /^SELECT .* LIMIT 0$/.test(sql)))
  await assert.rejects(checkSecuritySchema({ query: async () => { throw Error('missing') } }), /missing/)
})

test('trusted origins, bearer preflight, private API responses and minimal health status', async t => {
  const request = await serve(t)
  const health = await request('/health')
  assert.deepEqual(await health.json(), { status: 'OK' })
  for (const origin of ['https://lifemap.finance', 'https://www.lifemap.finance']) {
    const res = await request('/api/fixture', { method: 'OPTIONS', headers: { origin,
      'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,authorization' } })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('access-control-allow-origin'), origin)
    assert.equal(res.headers.get('access-control-allow-credentials'), 'true')
    assert.match(res.headers.get('access-control-allow-headers'), /Authorization/)
  }
  const res = await request('/api/fixture', { headers: { origin: 'https://lifemap.finance',
    'x-forwarded-for': '192.0.2.1, 192.0.2.2' } })
  assert.equal((await res.json()).ip, '192.0.2.2')
  assert.equal(res.headers.get('cache-control'), 'private, no-store')
  assert.equal(res.headers.get('x-frame-options'), 'DENY')
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(res.headers.get('x-powered-by'), null)
  assert.equal(res.headers.get('etag'), null)
  assert.equal((await request('/api/fixture')).status, 200)
  for (const origin of ['http://localhost:5174', 'null', 'https://other.example.org']) {
    const rejected = await request('/api/fixture', { headers: { origin } })
    assert.equal(rejected.status, 403)
    assert.equal(rejected.headers.get('access-control-allow-origin'), null)
    assert.match(rejected.headers.get('cache-control'), /no-store/)
  }
})

test('generic errors and logs omit URLs, field values, credentials and exception messages', async t => {
  const request = await serve(t)
  const logs = []
  t.mock.method(console, 'warn', (...data) => logs.push(data))
  const headers = { 'content-type': 'application/json', authorization: 'Bearer private-fixture' }
  for (const [path, status, body] of [['/private-fixture', 404], ['/api/failure?name=private-fixture', 500],
    ['/api/fixture', 400, '{"private-fixture":'], ['/api/fixture', 413, JSON.stringify({ text: 'a'.repeat(1048576) })]]) {
    const res = await request(path, { headers, body, method: body ? 'POST' : 'GET' })
    assert.equal(res.status, status)
    assert.doesNotMatch(await res.text(), /private-fixture|stack|SyntaxError/)
  }
  assert.equal(logs.length, 4)
  assert.doesNotMatch(JSON.stringify(logs), /private-fixture|Bearer/)
})

test('request limits count successes, preflights do not consume the budget', async t => {
  const request = await serve(t, { ...prod, RATE_LIMIT_MAX_REQUESTS: '2' })
  assert.equal((await request('/api/fixture', { method: 'OPTIONS', headers: { origin: 'https://lifemap.finance' } })).status, 200)
  for (const expected of [200, 200, 429]) assert.equal((await request('/api/fixture')).status, expected)
  assert.equal((await request('/health')).status, 200)
})

test('each concurrent request releases capacity only once', () => {
  const middleware = concurrencyLimit(2)
  const open = () => {
    const res = Object.assign(new EventEmitter(), { set() {}, status(code) { this.code = code; return this }, json() {} })
    middleware({ ip: '192.0.2.1' }, res, () => { res.code = 200 })
    return res
  }
  const first = open(), second = open()
  assert.equal(open().code, 429)
  first.emit('finish')
  first.emit('close')
  assert.equal(open().code, 200)
  assert.equal(open().code, 429)
  second.emit('close')
  assert.equal(open().code, 200)
})

test('new exports quote text, preserve numeric amounts and neutralize formula text', () => {
  assert.equal(csvCell('Name, "test"'), '"Name, ""test"""')
  assert.equal(csvCell(-150), '-150')
  assert.equal(csvCell(' =1'), "' =1")
  assert.equal(csvCell('@test'), "'@test")
  assert.equal(csvCell('₹500'), '₹500')
  assert.equal(csvCell(null), '')
})

test('email errors are private, with no redirects or logging the delivered content', async t => {
  process.env.RESEND_API_KEY = 'fake-test-only'
  let seen = false
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    seen = true
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal)
    return { ok: false, text: () => Promise.resolve('private-fixture') }
  })
  await assert.rejects(sendMail({ to: 'test@example.org', subject: 'private-fixture', text: 'private-fixture' }), /Email delivery failed/)
  assert.ok(seen)
})

test('new password rules count UTF-8 bytes consistently', () => {
  assert.equal(passwordProblem('Aa1!' + 'x'.repeat(68)), null)
  assert.match(passwordProblem('Aa1!' + '₹'.repeat(23)), /72/)
})
