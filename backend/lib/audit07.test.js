// The release blocker found in the independent review of v0.6: the dashboard, the loan register and the plan must agree on
// what loans take in the next 12 months. Through the real API and the app's own load and calculation code.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startPlan } from './planHarness.js'

const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const inDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d) }
const near = (a, b, note) => assert.ok(Math.abs(a - b) < 0.01, `${note} ${a} is not ${b}`)

test('loans in the next 12 months', async t => {
  const plan = await startPlan(t)
  const { add, rows, http, advisors, api } = plan
  const sync = await import('../../src/lib/mockupSync.js')
  const engine = await import('../../src/lib/planEngine.js')
  let made = 0
  async function client(...loans) {
    const id = await add('"user"', { email: `n${++made}@example.test`, name: 'Review', password_hash: 'x', admin_id: advisors[0] })
    const F = { user_id: id }
    F.profile_id = await add('financial_profile', { ...F, age: 40, work_tenure_years: 20, current_annual_gross_income: 1200000, lifespan_years: 85, income_growth_rate: 0.08, asset_growth_rate: 0.1, inflation_rate: 0.06, total_asset_gross_market_value: 0, personal_asset_value: 0 })
    for (const l of loans) await add('financial_loan', { ...F, name: 'L', lender: 'B', type: 'Other', amount: l.bal, principal_outstanding: l.bal, rate: l.rate ?? 0, emi: l.emi ?? 0, frequency: l.freq ?? 'Monthly', end_date: l.end ?? null })
    const load = async page => { globalThis.__plan.http = http('/client/' + id); return sync.loadMockupState(page, id, { strict: true }) }
    return { id, F, C: '/client/' + id, load, S: async () => (await load('fp')).S }
  }
  /** Every screen's source for the figure, side by side. */
  async function figures(c) {
    const S = await c.S()
    const E = engine.runPlan(S)
    const P = engine.currentPosition(S)
    const cards = (await c.load('loans')).ROWS.map(r => engine.loanSchedule(r).years ? engine.loanSchedule(r) : null)
    const register = cards.reduce((s, r) => s + (r.byYear[0]?.paid || 0), 0)
    near(P.emiYear, E.emi[0], 'dashboard and plan')
    near(P.emiYear, register, 'dashboard and register')
    near(P.surplus, E.sal(0) - E.exp[0] - E.emi[0], 'left to save and the plan')
    near(P.outgo, engine.yearRows(S, E)[0].sp, 'spending and the year-by-year table')
    return { P, E }
  }

  await t.test('₹1,000 left with a ₹1,00,000 EMI takes ₹1,000, not all of a ₹12 lakh income', async () => {
    const { P, E } = await figures(await client({ bal: 1000, emi: 100000 }))
    assert.deepEqual([P.salary, P.emiYear, P.surplus, E.emi[0], E.emi[1]], [1200000, 1000, 1199000, 1000, 0])
    assert.deepEqual([P.emiContract, P.emiUneven], [1200000, true])
  })

  await t.test('balloons, last part payments and overdue debt', async () => {
    for (const [loan, year0] of [
      [{ bal: 1000, rate: 12, freq: 'One-time', end: inDays(0) }, 1000],
      [{ bal: 1000, rate: 12, freq: 'One-time', end: inDays(6) }, 1000 + 1000 * 0.12 * 6 / 365],
      [{ bal: 1000, rate: 12, freq: 'One-time', end: inDays(-20) }, 1000],
      [{ bal: 500000, rate: 0, emi: 10000, end: inDays(20) }, 500000],
      [{ bal: 150000, rate: 0, emi: 100000, freq: 'Quarterly' }, 150000],
      [{ bal: 1000000, rate: 12, emi: 10000 }, 120000],
      [{ bal: 1000, rate: 12, freq: 'One-time', end: inDays(500) }, 0],
    ]) near((await figures(await client(loan))).P.emiYear, year0, JSON.stringify(loan))
    const mixed = await figures(await client({ bal: 1000, emi: 100000 }, { bal: 1000000, rate: 12, emi: 20000 }))
    near(mixed.P.emiYear, 241000, 'two loans')
  })

  await t.test('an ordinary loan is unchanged', async () => {
    const { P } = await figures(await client({ bal: 1000000, rate: 12, emi: 20000 }))
    assert.equal(P.emiYear, 240000)
    assert.ok(!P.emiUneven)
  })

  await t.test('the EMI kept with the expenses stays the contract amount and is never added to the budget', async () => {
    const c = await client()
    await api('POST', c.C + '/plan-changes', 200, { key: 'mirror'.padEnd(20, '0'), format: 6, changes: [{ register: 'loans', op: 'add', values: { lender: 'B', name: 'H', type: 'Other', principal_outstanding: 1000, rate: 0, emi: 100000, frequency: 'Monthly' } }] })
    assert.deepEqual(await rows('SELECT amount::float a, frequency f FROM financial_expense WHERE user_id=$1', [c.id]), [{ a: 100000, f: 'Monthly' }])
    const { P } = await figures(c)
    assert.deepEqual([P.expenses, P.outgo], [0, 1000])
  })
})
