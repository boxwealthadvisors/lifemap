// The eleven defects found in the independent review of v0.5, each through the real API, the app's own load and save code
// and the plan calculation. The same file runs against v0.5's source, where every numbered test fails.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startPlan } from './planHarness.js'

const now = new Date().getFullYear()
const near = (a, b, by = 0.01, note) => assert.ok(Math.abs(a - b) <= by, `${note || ''} ${a} is not ${b}`)

test('independent review of v0.5', async t => {
  const plan = await startPlan(t)
  const { rows, one, add, call, api, totals, http, advisors } = plan
  const sync = await import('../../src/lib/mockupSync.js')
  const lib = await import('../../src/lib/planSave.js')
  const engine = await import('../../src/lib/planEngine.js')
  let made = 0

  /** A client with a profile and nothing else. */
  async function client(profile = {}) {
    const id = await add('"user"', { email: `r${++made}@example.test`, name: 'Review', password_hash: 'x', admin_id: advisors[0] })
    const F = { user_id: id }
    F.profile_id = await add('financial_profile', { ...F, age: 40, work_tenure_years: 20, current_annual_gross_income: 0, lifespan_years: 85, income_growth_rate: 0.08, asset_growth_rate: 0.1, inflation_rate: 0.06, total_asset_gross_market_value: 0, personal_asset_value: 0, ...profile })
    const c = { id, F, C: '/client/' + id, S: '/staff/admin/' + advisors[0], q: '?userId=' + id }
    const service = http(c.C)
    const saver = lib.createSaver({ send: b => service.savePlanChanges(b), settle: b => service.settlePlanChange(b) })
    c.load = page => { globalThis.__plan.http = service; return sync.loadMockupState(page, id, { strict: true }) }
    c.save = (register, opened, form) => saver(lib.editOf(register, opened, form, { age: 40 }))
    c.remove = (register, row) => saver(lib.removalOf(register, row))
    c.S6 = async () => (await c.load('fp')).S
    c.put = (table, row) => add(table, { ...F, ...row })
    c.raw = async changes => call('POST', c.C + '/plan-changes', { key: 'r' + String(++made).padStart(20, '0'), format: 6, changes })
    return c
  }
  const version = async (c, page, key, id) => (await c.load(page))[key].find(r => r.id === id).version

  await t.test('1. a total that is 0 because the last asset was removed cannot be brought back by an older app', async () => {
    for (const staff of [false, true]) {
      const c = await client({ total_asset_gross_market_value: 700 })
      await c.put('assets', { name: 'Only', tag: 'Investment', current_value: 700 })
      await c.remove('assets', (await c.load('assets')).ROWS[0])
      assert.deepEqual(await totals(c), [0, 0])
      const [base, q] = staff ? [c.S, c.q] : [c.C, '']
      const old = { total_asset_gross_market_value: 700, personal_asset_value: 0, expected_total: 700, expected_personal: 0 }
      const answers = [
        await call('PUT', `${base}/profile/${c.F.profile_id}${q}`, old),
        await call('PUT', `${base}/profile/${c.F.profile_id}${q}`, { total_asset_gross_market_value: 700 }),
        await call('PUT', `${base}/profile/${c.F.profile_id}${q}`, { ...old, typed_totals: true }),
      ]
      assert.deepEqual(await totals(c), [0, 0], 'the removed 700 came back')
      for (const a of answers) assert.equal(a.status, 409)
      // A person who sees 0 and types a new total still can.
      await api('PUT', `${base}/profile/${c.F.profile_id}${q}`, 200, { total_asset_gross_market_value: 900, personal_asset_value: 0, expected_total: 0, expected_personal: 0, typed_totals: true })
      assert.deepEqual(await totals(c), [900, 0])
    }
    // A plan that never had assets or a total still takes its first figure, and only once.
    const fresh = await client()
    await api('PUT', `${fresh.C}/profile/${fresh.F.profile_id}`, 200, { total_asset_gross_market_value: 500, personal_asset_value: 0 })
    assert.equal((await call('PUT', `${fresh.C}/profile/${fresh.F.profile_id}`, { total_asset_gross_market_value: 600 })).status, 409)
    assert.deepEqual(await totals(fresh), [500, 0])
  })

  await t.test('2. loans follow their rate, frequency and end date, and the register agrees with the plan', async () => {
    const c = await client()
    const loan = { name: 'L', lender: 'B', type: 'Home loan', principal_outstanding: 1000000, amount: 1000000, rate: 12, emi: 20000, frequency: 'Monthly' }
    await c.put('financial_loan', loan)
    let row = (await c.load('loans')).ROWS[0]
    let E = engine.runPlan(await c.S6())
    const paid = E.emi.reduce((s, v) => s + v, 0)
    near(paid, 1393236.63, 0.01, 'paid over the plan')
    assert.equal(E.emi.filter(v => v > 0).length, 6)
    near(E.emi[5], 193236.63, 0.01, 'last year')
    const s = engine.loanSchedule(row)
    assert.equal(s.periods, 70)
    near(s.interest, 393236.63)
    near(s.interest + 1000000, paid)
    // Interest only, with nothing saying when it ends: it never clears.
    await call('PUT', `${c.C}/loan/${row.id}`, { emi: 10000 })
    E = engine.runPlan(await c.S6())
    assert.ok(E.emi.every(v => Math.abs(v - 120000) < 0.01), 'interest-only payments must not stop')
    row = (await c.load('loans')).ROWS[0]
    assert.equal(engine.loanSchedule(row).status, 'open')
    // The same loan with an end date is repaid then, in one amount.
    await call('PUT', `${c.C}/loan/${row.id}`, { end_date: `${now + 5}-12-31` })
    E = engine.runPlan(await c.S6())
    near(E.emi[4], 120000)
    assert.ok(E.emi[5] >= 1000000 && E.emi[6] === 0)
    // Quarterly without interest: 1,000,000 at 60,000 is 17 payments.
    await rows("UPDATE financial_loan SET end_date=NULL, rate=0, emi=60000, frequency='Quarterly' WHERE id=$1", [row.id])
    E = engine.runPlan(await c.S6())
    assert.deepEqual(E.emi.slice(0, 6).map(Math.round), [240000, 240000, 240000, 240000, 40000, 0])
    assert.equal(engine.currentPosition(await c.S6()).emiYear, 240000)
    // Planned loans are a separate list and cost nothing until taken.
    await c.put('planned_loan', { name: 'P', principal: 500000, rate: 9, emi: 9000, frequency: 'Monthly', start_year: now + 1 })
    assert.deepEqual(engine.runPlan(await c.S6()).emi, E.emi)
  })

  await t.test('3. a yearly rate means the same on screen, in storage and in the projection', async () => {
    const c = await client()
    const wrong = []
    const check = (what, value, got, want = value) => { if (got === null || Math.abs(got - want) > 1e-9) wrong.push(`${what} ${value}%: ${got}`) }
    for (const v of [0, 0.5, 1, 6, -2.5]) {
      if (v < 0) assert.deepEqual(wrong, [])
      await c.save('assets', null, { name: 'A' + v, tag: 'Investment', cat: 'Other', val: 100, ret: v })
      await c.save('work', null, { name: 'W' + v, amt: 100, g: v, end: 65 })
      await c.save('expenses', null, { sub: 'E' + v, cat: 'Living', amt: 100, freq: 'Annually', inf: v, from: 40, to: 85 })
      const named = (list) => list.find(r => String(r.name || r.sub || r.n).slice(1) === String(v))
      const last = async (page) => named((await c.load(page)).ROWS)
      check('asset', v, (await last('assets')).ret)
      check('income', v, (await last('work')).g)
      check('expense', v, (await last('expenses')).inf)
      for (const [table, column] of [['assets', 'expected_return'], ['work_assets', 'growth_rate'], ['financial_expense', 'personal_inflation']]) {
        check(table, v, Number((await one(`SELECT ${column} v FROM ${table} WHERE user_id=$1 ORDER BY id DESC LIMIT 1`, [c.id])).v), v / 100)
      }
      // Opening the form and saving another field leaves the rate alone.
      const opened = await last('assets')
      await c.save('assets', opened, { val: 200 })
      check('asset after another edit', v, (await last('assets')).ret)
      const S = await c.S6()
      check('expense in the plan', v, named(S.exp).inf)
      check('income in the plan', v, named(S.work).g)
      if (v < 0) continue
      await c.save('goals', null, { name: 'G' + v, cat: 'Other', cost: 100, at: 50, inf: v })
      await c.save('loans', null, { name: 'L' + v, prov: 'B', cat: 'Other', bal: 100, rate: v, emi: 10 })
      await c.save('household', null, { n: 'H' + v, rel: 'Spouse', age: 30, income: 100, g: v, workTill: 60 })
      check('goal', v, (await last('goals')).inf)
      check('loan', v, (await last('loans')).rate)
      check('family member', v, named((await c.S6()).household).g)
      await c.save('work', (await c.load('work')).ROWS[0], { g: v })
      check('salary growth', v, (await c.S6()).gSal)
      const profile = async () => (await api('GET', `${c.C}/profile/${c.id}`, 200)).profile
      const { createSaver, ratesOf } = lib
      const service = http(c.C)
      await createSaver({ send: b => service.savePlanChanges(b), settle: b => service.settlePlanChange(b) })(ratesOf({ inflation_rate: v / 100, asset_growth_rate: v / 100 }, await profile()))
      check('plan inflation', v, (await c.S6()).gInf)
      check('plan return', v, (await c.S6()).gRet)
    }
    assert.deepEqual(wrong, [])
  })

  await t.test('3b. older saved rates are read one way, marked when unclear, and never rewritten', async () => {
    const c = await client()
    const saved = [
      ['old blank', 0, { expectedReturn: 0 }, 0, true], ['old 0.5', 0.5, { expectedReturn: 0.5 }, 50, true], ['old 1', 1, { expectedReturn: 1 }, 100, true],
      ['old 6', 0.06, { expectedReturn: 6 }, 6, false], ['percent', 12, {}, 12, false], ['old 25', 0.25, { expectedReturn: 25 }, 25, false], ['none', null, {}, null, false],
    ]
    for (const [name, rate, custom_data] of saved) await c.put('assets', { name, tag: 'Investment', category: 'Other', current_value: 1, expected_return: rate, custom_data: JSON.stringify(custom_data) })
    const before = await rows('SELECT id, expected_return FROM assets WHERE user_id=$1 ORDER BY id', [c.id])
    const load = async () => { const { ROWS } = await c.load('assets'); return before.map(r => ROWS.find(x => x.id === r.id)) }
    const list = await load()
    assert.deepEqual(list.map(r => [r.name, r.ret, r.check]), saved.map(([name, , , shown, unclear]) => [name, shown, unclear]))
    await c.save('assets', list[1], { name: 'renamed' })
    assert.deepEqual(await rows('SELECT id, expected_return FROM assets WHERE user_id=$1 ORDER BY id', [c.id]), before)
    assert.equal((await load())[1].check, true, 'a rename does not settle it')
    // Saying it is right, or correcting it, settles it.
    await c.save('assets', (await load())[1], { sure: true })
    await c.save('assets', (await load())[2], { ret: 1 })
    assert.deepEqual((await load()).slice(1, 3).map(r => [r.ret, r.check]), [[50, false], [1, false]])
    // An app that cannot say which unit it uses is refused, and the single-row routes refuse a figure that could be either.
    const edit = [{ register: 'expenses', op: 'add', values: { description: 'X', amount: 1, frequency: 'Monthly', personal_inflation: 0.5 } }]
    assert.equal((await call('POST', c.C + '/plan-changes', { key: 'older-app-000000000001', changes: edit })).body.code, 'OUTDATED_APP')
    for (const growthRate of [0.5, 1]) assert.equal((await call('POST', c.C + '/work-asset', { stream: 'X', amount: 1, growthRate, endAge: 60, row_version: null })).status, 400)
    assert.equal((await rows('SELECT id FROM work_assets WHERE user_id=$1', [c.id])).length, 0)
  })

  await t.test('4. a goal rises at its own rate, for as many years as it runs', async () => {
    const c = await client()
    const id = await c.put('financial_goal', { name: 'G', target_amount: 100000, target_year: now + 5, target_age: 45, inflation_pct: 20, span_years: 1 })
    const goal = async () => { const E = engine.runPlan(await c.S6()); return E.goal.map(v => Math.round(v)) }
    assert.equal((await goal())[5], 248832)
    await rows('UPDATE financial_goal SET inflation_pct=0 WHERE id=$1', [id])
    assert.equal((await goal())[5], 100000)
    await rows('UPDATE financial_goal SET inflation_pct=NULL WHERE id=$1', [id])
    assert.equal((await goal())[5], 133823) // the plan's 6%
    // A cost spread over four years is paid a quarter a year, each at that year's prices.
    await rows('UPDATE financial_goal SET inflation_pct=20, span_years=4 WHERE id=$1', [id])
    assert.deepEqual((await goal()).slice(4, 10), [0, 62208, 74650, 89580, 107495, 0])
    // Only an age saved: the plan and the goals page count the same years.
    await rows('UPDATE financial_goal SET target_year=NULL, target_age=50, span_years=1 WHERE id=$1', [id])
    assert.equal((await c.S6()).goals[0].yrs, 10)
    assert.equal((await c.load('goals')).ROWS[0].at, 50)
  })

  await t.test('5. cash that starts later is not today’s money and is not counted twice', async () => {
    const c = await client()
    await c.put('assets', { name: 'Now', tag: 'Investment', category: 'Cash', current_value: 100000 })
    const later = await c.put('assets', { name: 'Later', tag: 'Investment', category: 'Cash', current_value: 500000, start_date: `${now + 4}-06-01` })
    let S = await c.S6()
    let E = engine.runPlan(S)
    assert.equal(S.cashNow, 100000)
    assert.equal(engine.currentPosition(S).finAssets, 100000)
    assert.deepEqual([...new Set(E.pool.map(Math.round))], [100000], 'the plan never gains the planned 500,000')
    // Personal cash, and cash with a maturity date, follow the same rules.
    await c.put('assets', { name: 'Own', tag: 'Personal', category: 'Cash', current_value: 7000 })
    await rows('UPDATE assets SET start_date=NULL, maturity_date=$2 WHERE id=$1', [later, `${now + 2}-01-01`])
    S = await c.S6()
    assert.deepEqual([S.cashNow, S.personalAssets, S.finAssets], [600000, 7000, 600000])
    E = engine.runPlan(S)
    assert.deepEqual([...new Set(E.pool.map(Math.round))], [600000])
    // A deposit bought later: paid for out of cash when it starts, and counted once.
    await rows("UPDATE assets SET category='FD', start_date=$2, maturity_date=$3, maturity_value=600000 WHERE id=$1", [later, `${now + 2}-01-01`, `${now + 5}-01-01`])
    await rows("UPDATE assets SET current_value=500000 WHERE user_id=$1 AND name='Now'", [c.id])
    S = await c.S6()
    assert.equal(S.cashNow, 500000)
    E = engine.runPlan(S)
    assert.deepEqual(E.pool.slice(0, 7).map(Math.round), [500000, 500000, 500000, 550000, 605000, 600000, 600000])
  })

  await t.test('6. a family member’s income counts until their own working age', async () => {
    const c = await client()
    await c.save('household', null, { n: 'Asha', rel: 'Spouse', age: 35, income: 100000, g: 0, workTill: 38 })
    const income = async () => { const S = await c.S6(); return [0, 1, 2, 3, 4, 5, 25, 26].map(y => engine.incomeAt(S, y, 0)) }
    assert.deepEqual(await income(), [100000, 100000, 100000, 100000, 0, 0, 0, 0])
    // Saved by an older app with no working age: 60 is assumed, and the screen says so.
    await rows('UPDATE financial_profile SET household=$2 WHERE user_id=$1', [c.id, JSON.stringify([{ id: 'hh-1', n: 'Asha', rel: 'Spouse', age: 35, income: 100000, g: 0, workTill: 0 }])])
    assert.deepEqual(await income(), [100000, 100000, 100000, 100000, 100000, 100000, 100000, 0])
    const [m] = (await c.S6()).household
    assert.deepEqual([m.workTill, m.assumed], [60, true])
    assert.equal(engine.currentPosition(await c.S6()).salary, 100000)
    // Editing the income from the income page stores the age that was shown.
    const row = (await c.load('work')).ROWS[1]
    assert.equal(row.end, 60)
    await c.save('work', row, { amt: 120000, end: 60 })
    assert.equal((await one('SELECT household FROM financial_profile WHERE user_id=$1', [c.id])).household[0].workTill, 60)
    for (const values of [{ n: 'B', rel: 'Other', age: 50, income: 10, workTill: 0 }, { n: 'B', rel: 'Other', age: 50, income: 10, workTill: 45 }])
      assert.equal((await c.raw([{ register: 'household', op: 'add', values }])).status, 400)
  })

  await t.test('7. the EMI in the expense list keeps the loan’s frequency when it is added, edited and removed', async () => {
    const c = await client()
    const mirror = id => rows('SELECT amount::float AS amount, frequency FROM financial_expense WHERE loan_id=$1', [id])
    await c.save('loans', null, { name: 'Q', prov: 'B', cat: 'Other', bal: 1000000, rate: 0, emi: 30000, freq: 'Quarterly', end: now + 9 })
    let row = (await c.load('loans')).ROWS[0]
    assert.deepEqual(await mirror(row.id), [{ amount: 30000, frequency: 'Quarterly' }])
    await c.save('loans', row, { emi: 60000, freq: 'Annually' })
    row = (await c.load('loans')).ROWS[0]
    assert.deepEqual(await mirror(row.id), [{ amount: 60000, frequency: 'Yearly' }])
    const E = engine.runPlan(await c.S6())
    assert.equal(Math.round(E.emi[0]), 60000)
    assert.equal(engine.currentPosition(await c.S6()).expenses, 0, 'the EMI is not also a living cost')
    await c.remove('loans', row)
    assert.deepEqual(await mirror(row.id), [])
    // The single-row routes keep the same copy.
    const { loan } = await api('POST', c.C + '/loan', 200, { lender: 'B', name: 'H', type: 'Other', principal_outstanding: 1000000, rate: 0, emi: 30000, frequency: 'Half-yearly', end_date: `${now + 9}-12-31`, notes: '', row_version: null })
      .catch(() => api('POST', c.C + '/loan', 201, { lender: 'B', name: 'H', type: 'Other', principal_outstanding: 1000000, rate: 0, emi: 30000, frequency: 'Half-yearly', end_date: `${now + 9}-12-31`, notes: '', row_version: null }))
    assert.deepEqual(await mirror(loan.id), [{ amount: 30000, frequency: 'Half-yearly' }])
    await call('PUT', `${c.C}/loan/${loan.id}`, { frequency: 'Quarterly' })
    assert.deepEqual(await mirror(loan.id), [{ amount: 30000, frequency: 'Quarterly' }])
  })

  await t.test('8. links that are not a proper list are refused whole, and old ones never break an unrelated save', async () => {
    const c = await client()
    const other = await client()
    const [asset, goal, theirs] = [await c.put('assets', { name: 'A', tag: 'Investment', current_value: 100 }), await c.put('financial_goal', { name: 'G', target_amount: 100, target_age: 50 }), await other.put('financial_goal', { name: 'T', target_amount: 1, target_age: 50 })]
    const state = async () => JSON.stringify([await rows('SELECT name, custom_data FROM assets WHERE user_id=$1', [c.id]), await rows('SELECT name, custom_data FROM financial_goal WHERE user_id = ANY($1::int[])', [[c.id, other.id]]), await rows("SELECT count(*)::int n FROM activity_log WHERE (meta->>'clientId')=$1", [String(c.id)])])
    const before = await state()
    const link = { goalId: goal, goalName: 'G', percent: 50 }
    const bad = ['broken', { goalId: goal }, [5], [null], [{ goalId: 'x', percent: 5 }], [{ percent: 5 }], [{ ...link, percent: '50' }], [{ ...link, percent: 0 }], [{ ...link, percent: -5 }], [link, link], [{ ...link, goalId: theirs }], [{ ...link, goalId: 99999999 }], Array(201).fill(link)]
    for (const goalEarmarks of bad) {
      const v = await version(c, 'assets', 'ROWS', asset)
      const r = await c.raw([{ register: 'assets', op: 'edit', id: asset, version: v, values: { name: 'Renamed', custom_data: { goalEarmarks } } }])
      assert.equal(r.status, 400, JSON.stringify(goalEarmarks).slice(0, 80))
      assert.equal((await call('PUT', `${c.C}/asset/${asset}`, { custom_data: { goalEarmarks } })).status, 400)
      assert.equal((await c.raw([{ register: 'assets', op: 'add', values: { name: 'New', tag: 'Investment', current_value: 1, custom_data: { goalEarmarks } } }])).status, 400)
    }
    const gv = await version(c, 'goals', 'ROWS', goal)
    for (const custom_data of [{ linkedAssets: 'x' }, { linkedIncomes: 'x' }, { linkedIncomes: [{ incomeId: 'nobody', percent: 5 }] }])
      assert.equal((await c.raw([{ register: 'goals', op: 'edit', id: goal, version: gv, values: { custom_data } }])).status, 400)
    assert.equal(await state(), before)

    // Already saved that way by an older app: every screen opens, and renaming works on both sides.
    for (const junk of ['"broken"', '{"goalEarmarks":"broken","cat":"Other","kept":1}', '{"goalEarmarks":[null,7,{"goalId":' + goal + ',"goalName":"G","percent":40}],"kept":1}', '[1]']) {
      await rows('UPDATE assets SET custom_data=$2::jsonb WHERE id=$1', [asset, junk])
      await rows('UPDATE financial_goal SET custom_data=$2::jsonb WHERE id=$1', [goal, '{"linkedAssets":"broken"}'])
      for (const page of ['fp', 'assets', 'work', 'goals', 'loans', 'expenses']) await c.load(page)
      await c.save('assets', (await c.load('assets')).ROWS[0], { name: 'A' + junk.length })
      await c.save('goals', (await c.load('goals')).ROWS[0], { name: 'G' + junk.length })
      assert.deepEqual((await one('SELECT name FROM assets WHERE id=$1', [asset])).name, 'A' + junk.length)
      const kept = (await one('SELECT custom_data d FROM assets WHERE id=$1', [asset])).d
      if (junk.includes('kept')) assert.equal(kept.kept, 1)
    }
  })

  await t.test('9. today’s budget leaves out costs that start later or have ended, like year 0 of the plan', async () => {
    const c = await client()
    const cost = (description, amount, start_age, end_age) => c.put('financial_expense', { description, amount, frequency: 'Yearly', start_age, end_age, personal_inflation: 0 })
    await cost('Now', 50000, 40, 85)
    await cost('From 45', 120000, 45, 85)
    await cost('Ended', 9000, 30, 39)
    const S = await c.S6()
    const E = engine.runPlan(S)
    assert.equal(engine.currentPosition(S).expenses, 50000)
    assert.equal(E.exp[0], 50000)
    assert.equal(Math.round(E.exp[5]), 170000)
  })

  await t.test('10. no asset is set aside beyond 100%, from either side', async () => {
    const c = await client()
    const asset = await c.put('assets', { name: 'A', tag: 'Investment', current_value: 100 })
    const goals = [await c.put('financial_goal', { name: 'G1', target_amount: 1, target_age: 50 }), await c.put('financial_goal', { name: 'G2', target_amount: 1, target_age: 50 })]
    const marks = async () => ((await one('SELECT custom_data d FROM assets WHERE id=$1', [asset])).d?.goalEarmarks || []).map(e => e.percent)
    const fromAsset = async list => (await c.raw([{ register: 'assets', op: 'edit', id: asset, version: await version(c, 'assets', 'ROWS', asset), values: { custom_data: { goalEarmarks: list.map(([i, percent]) => ({ goalId: goals[i], goalName: '', percent })) } } }])).status
    const fromGoal = async (i, percent) => (await c.raw([{ register: 'goals', op: 'edit', id: goals[i], version: await version(c, 'goals', 'ROWS', goals[i]), values: { custom_data: { linkedAssets: [{ assetId: asset, assetName: '', percent }] } } }])).status
    assert.equal(await fromAsset([[0, 150]]), 400)
    assert.equal(await fromAsset([[0, 60], [1, 60]]), 400)
    assert.deepEqual(await marks(), [])
    assert.equal(await fromAsset([[0, 60]]), 200)
    assert.equal(await fromGoal(1, 50), 400)
    const goal2 = (await one('SELECT custom_data d FROM financial_goal WHERE id=$1', [goals[1]])).d
    assert.deepEqual([await marks(), goal2?.linkedAssets || []], [[60], []], 'nothing of a refused save is kept')
    assert.equal(await fromGoal(1, 40), 200)
    assert.deepEqual(await marks(), [60, 40])
    assert.equal(await fromGoal(0, 60.5), 400)
    // Two saves at once that fit alone but not together: one is refused.
    assert.equal(await fromAsset([]), 200)
    const both = await Promise.all([fromGoal(0, 70), fromGoal(1, 70)])
    assert.deepEqual(both.sort(), [200, 400])
    assert.deepEqual(await marks(), [70])
    // An asset over 100% from before can still be renamed and brought down.
    await rows('UPDATE assets SET custom_data=$2::jsonb WHERE id=$1', [asset, JSON.stringify({ goalEarmarks: [{ goalId: goals[0], goalName: 'G1', percent: 150 }] })])
    await c.save('assets', (await c.load('assets')).ROWS[0], { name: 'Renamed' })
    assert.equal(await fromAsset([[0, 90]]), 200)
    // The same rule for a family member's or your own income.
    const income = await c.put('work_assets', { stream: 'W', amount: 1, growth_rate: 0.05, end_age: 60 })
    const link = async (i, incomeId, percent) => (await c.raw([{ register: 'goals', op: 'edit', id: goals[i], version: await version(c, 'goals', 'ROWS', goals[i]), values: { custom_data: { linkedIncomes: [{ incomeId, incomeName: '', percent }] } } }])).status
    assert.deepEqual([await link(0, income, 80), await link(1, income, 30), await link(1, 'salary', 100), await link(1, income, 20)], [200, 400, 200, 200])
  })

  await t.test('11. each person keeps any number of their own asset purposes, once each', async () => {
    const [a, b] = [await client(), await client()]
    for (const c of [a, b]) for (const tag of ['Education', 'Wedding', 'Education']) await c.save('assets', null, { name: tag, tag, cat: 'Other', val: 1, ret: 6 })
    for (const c of [a, b]) {
      const tags = (await rows('SELECT tag_name n FROM user_tags WHERE user_id=$1 ORDER BY tag_order, id', [c.id])).map(r => r.n)
      assert.deepEqual(tags, ['Investment', 'Personal', 'Emergency', 'Retirement', 'Education', 'Wedding'])
      assert.deepEqual((await api('GET', `${c.C}/user-tags/${c.id}`, 200)).tags.map(x => x.tag_name), tags)
    }
    await assert.rejects(rows("INSERT INTO user_tags(user_id, tag_name) VALUES($1,'Education')", [a.id]), /unique|duplicate/i)
  })

  await t.test('an income fund pays out only what it holds, unless the payout is guaranteed', async () => {
    const c = await client()
    const id = await c.put('assets', { name: 'Fund', tag: 'Investment', category: 'Income fund', current_value: 300, expected_return: 0, income_amount: 100, income_start_date: `${now + 1}-01-01`, income_end_date: `${now + 10}-12-31`, maturity_date: `${now + 12}-01-01`, maturity_value: 5000 })
    const pool = async () => engine.runPlan(await c.S6()).pool.map(Math.round)
    assert.ok((await pool()).every(v => v === 300), 'withdrawals only move money')
    await c.save('assets', (await c.load('assets')).ROWS[0], { guar: true })
    const guaranteed = await pool()
    assert.deepEqual([guaranteed[0], guaranteed[3], guaranteed[10], guaranteed[12]], [300, 300, 1000, 6000])
    await c.save('assets', (await c.load('assets')).ROWS[0], { guar: false })
    assert.ok((await pool()).every(v => v === 300))
    await rows('UPDATE assets SET income_amount=NULL WHERE id=$1', [id])
    assert.equal((await pool())[12], 5000, 'a contracted maturity value with no withdrawals is paid')
  })
})
