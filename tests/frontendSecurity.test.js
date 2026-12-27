import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { frontendHeaders } from '../frontendSecurity.js'
import { planMessage } from '../src/lib/frameMessages.js'
import { csvCell } from '../src/loans/insights.js'

test('loan and insurance CSV text stays literal while financial numbers remain numeric', () => {
  assert.equal(csvCell('=SUM(A1)'), '"\'=SUM(A1)"')
  assert.equal(csvCell('  +123'), '"\'  +123"')
  assert.equal(csvCell('Household, "annual"'), '"Household, ""annual"""')
  assert.equal(csvCell(-200), '-200')
})

const directory = join(import.meta.dirname, '..', 'public')
const frames = join(directory, 'lifemap')
const headers = frontendHeaders(directory, 'https://api.example.invalid/api')

test('the shell has no inline scripts, accepts only the configured API and cannot be framed', () => {
  const shell = headers('index.html')
  const csp = shell['Content-Security-Policy']
  assert.match(csp, /script-src 'self' https:\/\/accounts\.google\.com\/gsi\/client;/)
  assert.match(csp, /connect-src https:\/\/api\.example\.invalid https:\/\/accounts\.google\.com\/gsi\/;/)
  assert.match(csp, /frame-ancestors 'none'$/)
  assert.match(csp, /frame-src 'self' https:\/\/accounts\.google\.com\/gsi\/;/)
  assert.match(csp, /form-action 'none';/)
  assert.equal(shell['X-Frame-Options'], 'DENY')
  assert.equal(shell['Referrer-Policy'], 'strict-origin-when-cross-origin')
  assert.equal(shell['Cache-Control'], 'no-store')
  assert.equal(shell['X-Content-Type-Options'], 'nosniff')
  assert.match(shell['Strict-Transport-Security'], /max-age=31536000/)
  assert.equal(shell['Cross-Origin-Opener-Policy'], 'same-origin-allow-popups')
})

test('the API origin accepts relative deployments and local development but no insecure remote hosts or wildcards', () => {
  for (const url of ['/api', undefined]) {
    assert.match(frontendHeaders(directory, url)('index.html')['Content-Security-Policy'], /connect-src 'self' https:\/\/accounts\.google\.com\/gsi\/;/)
  }
  assert.match(frontendHeaders(directory, 'http://127.0.0.1:1234/api')('index.html')['Content-Security-Policy'],
    /connect-src http:\/\/127\.0\.0\.1:1234 https:\/\/accounts\.google\.com\/gsi\/;/)
  for (const bad of ['http://example.invalid', 'https://*.example.invalid', '//example.invalid', 'https://data@example.invalid']) {
    assert.throws(() => frontendHeaders(directory, bad))
  }
})

test('each generated calculator permits only its own script and same-origin embedding', () => {
  const files = readdirSync(frames).filter(file => file.endsWith('.html'))
  assert.equal(files.length, 6)
  for (const name of files) {
    const path = join(frames, name)
    const html = readFileSync(path, 'utf8').replace(/\r\n?/g, '\n')
    const script = html.split('<script>')[1].split('</script>')[0]
    const digest = createHash('sha256').update(script).digest('base64')
    const frame = headers(path)
    const csp = frame['Content-Security-Policy']
    assert.ok(csp.includes("script-src 'sha256-" + digest + "';"), name)
    assert.match(csp, /frame-ancestors 'self'$/)
    assert.match(csp, /connect-src 'none';/)
    assert.equal(frame['X-Frame-Options'], 'SAMEORIGIN')
    assert.equal(frame['Cache-Control'], 'no-store')
    const posts = script.split('\n').filter(line => line.includes('parent.postMessage('))
    assert.ok(posts.length && posts.every(line => line.includes(', location.origin);')), name)
  }
})

test('only the current calculator can ask the parent to switch to a known route', t => {
  const origin = 'https://app.example.invalid'
  globalThis.window = { location: { origin } }
  t.after(() => { delete globalThis.window })
  const frame = { contentWindow: {} }
  const data = { source: 'lifemap-mockup', page: 'fp', type: 'navigate', payload: { path: '/loans' } }
  const message = { source: frame.contentWindow, origin, data }
  assert.equal(planMessage(message, frame, 'fp'), data)
  assert.equal(planMessage(message, null, 'fp'), null)
  assert.equal(planMessage(message, frame, 'expenses'), null)
  assert.equal(planMessage({ ...message, origin: 'null' }, frame, 'fp'), null)
  assert.equal(planMessage({ ...message, source: {} }, frame, 'fp'), null)
  for (const path of ['/unknown', '//other.example.invalid', 'https://other.example.invalid']) {
    const unknown = { ...data, payload: { path } }
    assert.equal(planMessage({ ...message, data: unknown }, frame, 'fp'), null)
  }
})
