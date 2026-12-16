// Build with VITE_LOANS_V2=true and VITE_API_URL=http://127.0.0.1:4318/api.
// Run with node tests/sharedBrowser.mjs and Playwright (optionally set CHROME_BIN).
// Two fresh contexts, simulated accounts and intercepted requests. No API or mail server.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { frontendHeaders } from '../frontendSecurity.js'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = 'http://127.0.0.1:4318'
const dist = resolve(import.meta.dirname, '..', 'dist')
const headersFor = frontendHeaders(dist, origin + '/api')
const accounts = [
  { id: 11, key: 'Alpha', age: 51, salary: 3411222, inflation: 9.8, life: 93 },
  { id: 22, key: 'Beta', age: 27, salary: 765432, inflation: 5.3, life: 87 },
  { id: 33, key: 'Gamma', blank: true, age: 32, salary: 0, inflation: 6, life: 85 },
].map(a => ({
  ...a, name: 'Test ' + a.key, email: a.key.toLowerCase() + '@example.invalid',
  loan: a.key + '-synthetic-debt', asset: a.key + '-synthetic-asset',
}))

const legacy = {
  lifeSheetData: JSON.stringify({ loans: [{ name: 'Prior unsynced draft', emi: 5412 }] }),
  quickCalcAssumptions: JSON.stringify({ age: 64, inflationRate: 0.123, lifespanYears: 99 }),
}

async function exercise(browser, seeded) {
  const initial = Object.entries(legacy).map(([name, value]) => ({ name, value }))
  const ctx = await browser.newContext({
    serviceWorkers: 'block',
    viewport: { width: 1440, height: 980 },
    storageState: { cookies: [], origins: seeded ? [{ origin, localStorage: initial }] : [] },
  })
  ctx.setDefaultTimeout(8000)
  const errors = []
  const signedOut = []
  const sessions = new Set()
  const issued = new Map()
  let interruptLoad = false
  ctx.on('page', page => page.on('pageerror', e => errors.push(e.message)))

  await ctx.route('**/*', route => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    if (interruptLoad && url.origin === origin && path === '/api/financial/assets/11') {
      return route.fulfill({ status: 503, json: { error: 'Temporary fixture outage' } })
    }
    if (url.origin !== origin) {
      if (['xhr', 'fetch'].includes(req.resourceType())) errors.push('Nonlocal API attempted')
      if (['font', 'stylesheet'].includes(req.resourceType())) return route.fulfill({ body: '' })
      return route.abort()
    }
    if (!path.startsWith('/api/')) {
      const file = resolve(dist, path === '/' ? 'index.html' : path.slice(1))
      if (!file.startsWith(dist + sep) || !existsSync(file)) return route.abort()
      return route.fulfill({ path: file, headers: headersFor(file) })
    }

    const json = body => route.fulfill({ json: body, headers: { 'Cache-Control': 'no-store' } })
    const unexpected = () => {
      errors.push(req.method() + ' ' + path)
      return route.fulfill({ status: 400, json: { error: 'Unexpected test request' } })
    }
    if (path === '/api/login') {
      const a = accounts.find(a => req.postDataJSON().identifier === a.email)
      if (!a) return unexpected()
      return json({ role: 'client', requiresOtp: true, pendingToken: 'test-step-' + a.id, challengeEmail: a.email })
    }
    if (path === '/api/login/verify') {
      const a = accounts.find(a => req.postDataJSON().pendingToken === 'test-step-' + a.id)
      if (!a) return unexpected()
      sessions.add(a.id)
      const token = 'synthetic-' + a.id + '-' + issued.size
      issued.set(token, a.id)
      return json({ user: { id: a.id, name: a.name, email: a.email }, role: 'client', token })
    }

    const a = accounts.find(a => issued.get(req.headers().authorization?.slice(7)) === a.id)
    if (!a || !sessions.has(a.id)) return unexpected()
    const { id, name, email, age, salary, inflation, life, loan, asset, blank } = a
    if (path === '/api/logout' && req.method() === 'POST') {
      sessions.delete(id)
      signedOut.push(a.key)
      return json({ message: 'Logout successful' })
    }
    if (path === '/api/profile') return json({ user: { id, name, email } })
    if (path === '/api/activity/plan-view') return json({ logged: true })
    // A client can only read their own fixtures. No financial writes are expected.
    if (req.method() !== 'GET' || !path.endsWith('/' + id)) return unexpected()
    if (path === '/api/financial/profile/' + id) return json({
      profile: blank ? null : {
        id, user_id: id, age, current_annual_gross_income: salary,
        inflation_rate: inflation / 100, lifespan_years: life, work_tenure_years: 12,
      },
    })
    if (path === '/api/financial/loans/' + id) return json({
      loans: blank ? [] : [{ id, name: loan, principal_outstanding: 50000 + id, emi: 1000, frequency: 'Monthly', rate: 8 }],
    })
    if (path === '/api/financial/assets/' + id) return json({
      assets: blank ? [] : [{ id, name: asset, current_value: 70000 + id }],
    })
    if (path === '/api/financial/work-assets/' + id) return json([])
    if (path === '/api/financial/goals/' + id) return json({ goals: [] })
    if (path === '/api/financial/expense/' + id) return json({ expenses: [] })
    return unexpected()
  })

  const page = await ctx.newPage()
  const home = page.frameLocator('iframe.lm-mockup-frame')
  const guest = home.locator('.tier0 a.tlink[href="#signin"]').first()

  async function checkCaches() {
    const values = await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), Object.keys(legacy))
    assert.deepEqual(values, seeded ? Object.values(legacy) : [null, null],
      'Shared browser storage must not collect client data or overwrite legacy drafts')
  }

  async function openAccount(a) {
    await guest.click()
    await page.locator('#login-identifier').fill(a.email)
    await page.locator('#login-password').fill('mock-input')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.locator('#login-otp').fill('000000')
    await page.getByRole('button', { name: 'Verify and sign in', exact: true }).click()
    await home.locator('.tier0 .lm-acct').getByText(a.name).first().waitFor()
    // Wait past the store's one-second delayed autosave.
    await page.waitForTimeout(1600)
    const summary = await home.locator('body').evaluate(body => {
      const s = body.ownerDocument.defaultView.__LIFEMAP__.getState().S
      return { loans: s.loans.map(row => row.n), salary: s.salary, age: s.age, inflation: s.gInf, life: s.lifeTo }
    })
    assert.deepEqual(summary, {
      loans: a.blank ? [] : [a.loan], salary: a.salary, age: a.age, inflation: a.inflation, life: a.life,
    }, a.key + ' must see its own plan or neutral defaults')
    await checkCaches()
  }

  async function signOut(a) {
    await home.locator('.tier0 .lm-acct .tlink').first().click()
    await home.locator('button[data-act="logout"]').click()
    await guest.waitFor()
    await page.waitForFunction(() => !document.querySelector('iframe.lm-mockup-frame[src*="owned=1"]'))
    await page.waitForTimeout(350)
    assert.ok(signedOut.includes(a.key), 'Sign out must notify the API')
    assert.equal(await page.evaluate(() =>
      ['authToken', 'adminToken'].some(key => sessionStorage.getItem(key) || localStorage.getItem(key))
    ), false)
    await guest.waitFor()
    assert.equal(await home.getByText(a.name).isVisible(), false)
    assert.equal(await home.locator('#rows-loans input').evaluateAll(
      (inputs, name) => inputs.some(input => input.value === name), a.loan
    ), false)
    await checkCaches()
  }

  try {
    await page.goto(origin + '/')
    await openAccount(accounts[0])
    const second = await ctx.newPage()
    interruptLoad = true
    await second.goto(origin + '/')
    await second.getByText(/Saving is paused/).waitFor()
    assert.equal(await second.locator('iframe.lm-mockup-frame').isVisible(), false)
    interruptLoad = false
    await second.getByRole('button', { name: 'Try again' }).click()
    await second.frameLocator('iframe').getByText(accounts[0].name).first().waitFor()
    await second.waitForTimeout(1550)
    await page.bringToFront()
    await signOut(accounts[0])
    await second.bringToFront()
    // A locked tab may keep unsaved work in an invisible or covered iframe.
    // Inspect its presentation only, never the retained document's contents.
    await second.waitForFunction(() => {
      const frame = document.querySelector('iframe.lm-mockup-frame[src*="owned=1"]')
      if (!frame || !frame.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return true
      if (!frame.closest('[inert]')) return false
      const r = frame.getBoundingClientRect()
      return [0.1, 0.5, 0.9].every(x => [0.1, 0.5, 0.9].every(y => {
        const front = document.elementFromPoint(r.x + r.width * x, r.y + r.height * y)
        return front && !front.contains(frame)
      }))
    }, null, { timeout: 3000 })
    await checkCaches()
    const resume = second.getByRole('button', { name: 'Verify and reopen this tab' })
    await resume.waitFor()
    await page.bringToFront()
    await openAccount(accounts[1])
    await second.bringToFront()
    await resume.click()
    await second.getByText(/Unable to reopen this tab/).waitFor()
    assert.equal(await second.locator('iframe.lm-mockup-frame').isVisible(), false)
    await page.bringToFront()
    await signOut(accounts[1])
    await openAccount(accounts[0])
    await second.bringToFront()
    await resume.click()
    await second.frameLocator('iframe').getByText(accounts[0].name).first().waitFor()
    assert.equal(await resume.isVisible(), false)
    await second.close()
    await page.bringToFront()
    await signOut(accounts[0])
    await openAccount(accounts[2])
    await signOut(accounts[2])
    assert.deepEqual(signedOut, ['Alpha', 'Beta', 'Alpha', 'Gamma'])
    assert.deepEqual(errors, [])
    console.log('Shared-browser isolation passed with ' + (seeded ? 'legacy drafts' : 'empty storage'))
  } finally {
    await ctx.close()
  }
}

const browser = await chromium.launch({
  headless: true, executablePath: process.env.CHROME_BIN,
  args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
})
try {
  await exercise(browser, false)
  await exercise(browser, true)
} finally {
  await browser.close()
}
