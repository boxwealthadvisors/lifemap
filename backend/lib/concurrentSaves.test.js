// Two people, or two devices, working on one plan. The first two tests are the release blockers found in v0.4, run through the
// real API and the app's own load and save code. They also run against v0.4's source, where both fail.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startPlan } from './planHarness.js'

const PAGE = { assets: ['assets', 'ROWS'], work: ['work', 'ROWS'], goals: ['goals', 'ROWS'], loans: ['loans', 'ROWS'], planned: ['loans', 'PLAN'], expenses: ['expenses', 'ROWS'], insurance: [], household: [] }
const TABLE = { assets: 'assets', work: 'work_assets', goals: 'financial_goal', loans: 'financial_loan', planned: 'planned_loan', expenses: 'financial_expense', insurance: 'financial_insurance' }
const AMOUNT = { assets: ['val', 'current_value'], work: ['amt', 'amount'], goals: ['cost', 'target_amount'], loans: ['bal', 'principal_outstanding'], planned: ['bal', 'principal'], expenses: ['amt', 'amount'], insurance: ['cover', 'cover'] }
const TITLE = { assets: ['name', 'name'], work: ['name', 'stream'], goals: ['name', 'name'], loans: ['name', 'name'], planned: ['name', 'name'], expenses: ['sub', 'description'], insurance: ['provider', 'provider'] }
const ALL = Object.keys(TABLE)

test('concurrent saves', async t => {
  const plan = await startPlan(t)
  const { rows, one, add, call, api, client, totals, http, advisors } = plan
  const sync = await import('../../src/lib/mockupSync.js')
  const lib = await import('../../src/lib/planSave.js').catch(() => null)

  // One open app: what it loaded, and its Save button.
  async function open(c, { base = c.C, query = '', net = {} } = {}) {
    const service = http(base, net, query)
    const saver = lib?.createSaver({ send: b => service.savePlanChanges(b), settle: b => service.settlePlanChange(b) })
    const load = async page => { globalThis.__plan.http = service; return sync.loadMockupState(page, c.id, { strict: true }) }
    const row = async (register, id = c.ids[register]) => {
      if (register === 'insurance') {
        const p = (await service.getFinancialInsurance(c.id)).insurance.find(x => x.id === id)
        return { id: p.id, version: p.row_version, policyType: p.policy_type, cover: Number(p.cover), premium: Number(p.premium), frequency: p.frequency, provider: p.provider, policyNumber: p.policy_number || '', startDate: '', endDate: '', notes: '' }
      }
      const [page, key] = PAGE[register]
      return (await load(page))[key].find(x => x.id === id)
    }
    const send = edit => saver(edit)
    return { service, load, row, send,
      edit: (register, opened, form, ctx = { age: 40 }) => send(lib.editOf(register, opened, form, ctx)),
      add: (register, form) => send(lib.editOf(register, null, form, { age: 40 })),
      remove: (register, opened) => send(lib.removalOf(register, opened)),
      // Edit one row on a page that was loaded earlier, the way that version of the app did it.
      async editOnPage(register, state, id, form) {
        const [page, key] = PAGE[register]
        const list = state[key]
        const opened = list.find(x => x.id === id)
        globalThis.__plan.http = service
        if (lib) return send(lib.editOf(register, opened, form, { age: 40 }))
        return sync.saveMockupState(page, c.id, { ...state, [key]: list.map(x => x.id === id ? { ...x, ...form } : x) }, { strict: true })
      } }
  }
  const names = async (c, register) => (await rows(`SELECT ${TITLE[register][1]} n, ${AMOUNT[register][1]} v FROM ${TABLE[register]} WHERE user_id=$1 ORDER BY id`, [c.id])).filter(r => !/^(Loan EMI|Insurance Premium)/.test(r.n)).map(r => [r.n, Number(r.v)])
  const deleted = async c => (await rows("SELECT payload FROM deleted_items WHERE payload->>'user_id'=$1", [String(c.id)])).map(r => r.payload.id)
  const second = (c, register) => add(TABLE[register], { ...c.F, [TITLE[register][1]]: 'Second', [AMOUNT[register][1]]: 100, ...(register === 'work' ? { growth_rate: 0.05, end_age: 60 } : {}), ...(register === 'assets' ? { tag: 'Investment' } : {}), ...(register === 'insurance' ? { policy_type: 'Health', premium: 10 } : {}), ...(register === 'expenses' ? { frequency: 'Monthly' } : {}) })
  const fails = async (promise, status, code) => { const e = await promise.then(() => assert.fail('should have been refused'), x => x); assert.equal(e.status, status, e.message); if (code) assert.equal(e.code, code); return e }
  const snapshot = async c => JSON.stringify(await Promise.all([...Object.values(TABLE), 'financial_profile', 'asset_total_event', 'activity_log', 'deleted_items'].map(x => rows(`SELECT * FROM ${x} t WHERE to_jsonb(t)->>'user_id'=$1 OR to_jsonb(t)->'payload'->>'user_id'=$1 OR to_jsonb(t)->'meta'->>'clientId'=$1 ORDER BY id`, [String(c.id)]))))

  await t.test('BLOCKER A: one reduction seen by two sessions comes off the total once', async () => {
    const c = await client()
    for (let i = 0; i < 2; i++) await call('PUT', `${c.C}/asset/${c.ids.assets}`, { current_value: 400 })
    const write = (total, expected) => call('PUT', `${c.C}/profile/${c.ids.profile}`, { total_asset_gross_market_value: total, personal_asset_value: 0, expected_total: expected, expected_personal: 0 })
    await write(700, 1000)
    await write(400, 700)
    assert.deepEqual(await totals(c), [700, 0])
    assert.equal((await api('GET', c.C + '/asset-totals', 200)).plan.unlisted.financial, 300)
  })

  for (const register of ['assets', 'work', 'goals', 'loans', 'planned', 'expenses']) {
    await t.test(`BLOCKER B: a page loaded before someone added a row keeps that row (${register})`, async () => {
      const c = await client()
      const first = await open(c)
      const page = await first.load(PAGE[register][0])
      await second(c, register)
      await first.editOnPage(register, page, c.ids[register], { [AMOUNT[register][0]]: 600 })
      assert.deepEqual(await names(c, register), [['Original', 600], ['Second', 100]])
      assert.deepEqual(await deleted(c), [])
    })
  }
  if (!lib) return // v0.4 has no versioned saves to test further.

  for (const register of ALL) {
    await t.test(`${register}: explicit edits, conflicts, removals and repeats`, async () => {
      const [form, column] = AMOUNT[register]
      const c = await client()
      const other = await client()
      const [mine, advisor] = [await open(c), await open(c, { base: '/staff/admin/' + advisors[0], query: '?userId=' + c.id })]
      const [seen, seenByAdvisor] = [await mine.row(register), await advisor.row(register)]
      assert.ok(seen.version)
      assert.equal(seen.version, seenByAdvisor.version)
      const twoId = await second(c, register)

      // Same row, different values: the later one is told, and nothing of it is written.
      await advisor.edit(register, seenByAdvisor, { [form]: 650 })
      const before = await snapshot(c)
      const e = await fails(mine.edit(register, seen, { [form]: 600, notes: 'mine' }), 409, 'CONFLICT')
      assert.equal(await snapshot(c), before)
      const shown = e.conflicts[0].fields.find(f => f.field === column)
      assert.deepEqual([shown.yours, Number(shown.theirs)], [600, 650])
      // Saving mine anyway changes what I edited and nothing else.
      await advisor.edit(register, await advisor.row(register), { [TITLE[register][0]]: 'Renamed' })
      const again = await fails(mine.edit(register, seen, { [form]: 600 }), 409, 'CONFLICT')
      await mine.send(lib.onLatest(lib.editOf(register, seen, { [form]: 600 }, { age: 40 }), again.conflicts))
      assert.deepEqual(await names(c, register), [['Renamed', 600], ['Second', 100]])
      // The same value from both sides is not a conflict.
      await mine.edit(register, seen, { [form]: 600 })

      // A stale removal is refused, a fresh one removes only that row.
      await fails(mine.remove(register, seen), 409, 'CONFLICT')
      const fresh = await mine.row(register)
      await mine.remove(register, fresh)
      assert.deepEqual(await names(c, register), [['Second', 100]])
      const gone = await fails(advisor.edit(register, fresh, { [form]: 1 }), 409, 'CONFLICT')
      assert.equal(gone.conflicts[0].gone, true)
      assert.ok((await deleted(c)).includes(c.ids[register]) && !(await deleted(c)).includes(twoId))

      // Another client's row looks exactly like one that does not exist, and stays as it was.
      const theirs = await (await open(other)).row(register)
      assert.equal((await fails(mine.edit(register, theirs, { [form]: 1 }), 409)).conflicts[0].gone, true)
      await fails(mine.remove(register, theirs), 409)
      assert.deepEqual(await names(other, register), [['Original', 700]])
    })

    await t.test(`${register}: a double tap or a lost answer adds one row`, async () => {
      const c = await client()
      let lose = 1
      const mine = await open(c, { net: { after: (m, p) => { if (p === '/plan-changes' && lose-- > 0) throw new TypeError('Failed to fetch') } } })
      const [form] = AMOUNT[register]
      const values = { ...(await mine.row(register)), id: undefined, version: undefined, [TITLE[register][0]]: 'Added', [form]: 50 }
      await mine.add(register, values)
      assert.deepEqual(await names(c, register), [['Original', 700], ['Added', 50]])
      const edit = { key: 'k'.repeat(20), format: 6, ...lib.editOf(register, null, values, { age: 40 }) }
      const replies = await Promise.all([1, 2, 3].map(() => mine.service.savePlanChanges(edit)))
      assert.equal(new Set(replies.map(r => r.ids[0])).size, 1)
      assert.equal(replies.filter(r => r.repeated).length, 2)
      assert.equal((await names(c, register)).length, 3)
      // One reference stands for one save, by one person.
      await fails(mine.service.savePlanChanges({ ...edit, changes: [{ ...edit.changes[0], values: { ...edit.changes[0].values, notes: 'x' } }] }), 409)
      const advisor = await open(c, { base: '/staff/admin/' + advisors[0], query: '?userId=' + c.id })
      await fails(advisor.service.savePlanChanges(edit), 409)
    })
  }

  await t.test('a lost save is settled before a changed form is sent', async () => {
    const c = await client()
    let mode = 'lost'
    const mine = await open(c, { net: {
      before: (m, p) => { if (p.startsWith('/plan-changes') && mode === 'offline') throw new TypeError('Failed to fetch') },
      after: (m, p) => { if (p === '/plan-changes' && mode === 'lost') throw new TypeError('Failed to fetch') },
    } })
    const form = { name: 'New', tag: 'Investment', cat: 'Other', val: 10 }
    await assert.rejects(mine.add('assets', form), /could not confirm/)
    mode = 'ok'
    await assert.rejects(mine.add('assets', { ...form, val: 20 }), e => e.code === 'EARLIER_SAVED')
    assert.deepEqual(await names(c, 'assets'), [['Original', 700], ['New', 10]])
    // Never arrived: the changed form is the only one saved, and the first can no longer turn up late.
    const late = []
    const net = { before: (m, p, b) => { if (p === '/plan-changes' && late.length < 2) { late.push(b); throw new TypeError('Failed to fetch') } } }
    const other = await open(c, { net })
    await assert.rejects(other.add('assets', { ...form, name: 'Second' }), /could not confirm/)
    await other.add('assets', { ...form, name: 'Second', val: 30 })
    await fails(mine.service.savePlanChanges(late[0]), 409)
    assert.deepEqual((await names(c, 'assets')).at(-1), ['Second', 30])
    assert.equal((await names(c, 'assets')).length, 3)
  })

  await t.test('the total moves with the asset in one step', async () => {
    const c = await client({ total: 1500, personal: 200 }) // 700 listed, 600 of savings and 200 of belongings unlisted
    const a = await open(c)
    const step = async (expected, listed) => {
      assert.deepEqual(await totals(c), expected)
      const check = await api('GET', c.C + '/asset-totals', 200)
      assert.deepEqual([check.listed.total, check.suggested], [listed, null])
    }
    await a.edit('assets', await a.row('assets'), { val: 400 }); await step([1200, 200], 400)
    await a.edit('assets', await a.row('assets'), { val: 500 }); await step([1200, 200], 500) // inside the lump sum
    await a.edit('assets', await a.row('assets'), { name: 'Only the name' }); await step([1200, 200], 500)
    const bike = (await a.add('assets', { name: 'Bike', tag: 'Personal', cat: 'Vehicle', val: 900 })).ids[0]; await step([1400, 900], 1400) // beyond it
    await a.edit('assets', await a.row('assets', bike), { tag: 'Investment' }); await step([1400, 0], 1400) // only the purpose moved
    await a.remove('assets', await a.row('assets', bike)); await step([500, 0], 500)
    await a.remove('assets', await a.row('assets')); await step([0, 0], 0)
  })

  await t.test('two sessions reading 700 and saving 400 through the app lower the total once', async () => {
    const c = await client()
    const [a, b] = [await open(c), await open(c)]
    const [ra, rb] = [await a.row('assets'), await b.row('assets')]
    await Promise.all([a.edit('assets', ra, { val: 400 }), b.edit('assets', rb, { val: 400 })])
    assert.deepEqual(await totals(c), [700, 0])
    // Different values at the same moment: one wins, the other is told, the total matches the winner.
    const [na, nb] = [await a.row('assets'), await b.row('assets')]
    const results = await Promise.allSettled([a.edit('assets', na, { val: 300 }), b.edit('assets', nb, { val: 100 })])
    assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected'])
    const value = (await names(c, 'assets'))[0][1]
    assert.deepEqual(await totals(c), [300 + value, 0])
  })

  await t.test('profile fields, family members and assets change side by side', async () => {
    const c = await client()
    const [a, b] = [await open(c), await open(c, { base: '/staff/admin/' + advisors[0], query: '?userId=' + c.id })]
    const [Sa, Sb] = [(await a.load('fp')).S, (await b.load('fp')).S]
    await Promise.all([a.edit('about', Sa, { lifeTo: 90 }), b.edit('assets', await b.row('assets'), { val: 100 }), b.send(lib.ratesOf({ inflation_rate: 0.05 }, Sb.base))])
    await a.edit('household', Sa.household[0], { income: 150 })
    await b.edit('household', Sb.household[1], { age: 6 }) // a different person in the same list
    await fails(b.edit('household', Sb.household[0], { income: 90 }), 409, 'CONFLICT')
    await fails(b.edit('about', Sb, { lifeTo: 95 }), 409, 'CONFLICT')
    await b.add('household', { n: 'Mira', rel: 'Mother', age: 70, income: 0, workTill: 0, g: 0 })
    const p = await one('SELECT * FROM financial_profile WHERE user_id=$1', [c.id])
    assert.deepEqual([p.age, p.lifespan_years, Number(p.inflation_rate), p.work_tenure_years], [40, 90, 0.05, 20])
    assert.deepEqual(p.household.map(m => [m.n, m.income, m.age]), [['Asha', 150, 35], ['Ravi', 0, 6], ['Mira', 0, 70]])
    assert.deepEqual(await totals(c), [400, 0])
    // Salary and family income on the income page write only their own fields.
    const work = await a.load('work')
    await a.edit('work', work.ROWS[0], { amt: 1300 })
    await a.edit('work', work.ROWS[1], { amt: 175 })
    const q = await one('SELECT * FROM financial_profile WHERE user_id=$1', [c.id])
    assert.deepEqual([Number(q.current_annual_gross_income), Number(q.income_growth_rate), q.household[0].income, q.household[0].age, q.household[0].g], [1300, 0.07, 175, 35, 5])
    await a.remove('household', (await a.load('fp')).S.household[1])
    assert.deepEqual((await one('SELECT household h FROM financial_profile WHERE user_id=$1', [c.id])).h.map(m => m.n), ['Asha', 'Mira'])
    // A total a person types is still possible, but only over the one they saw.
    await fails(a.send({ changes: [], profile: { values: { total_asset_gross_market_value: 5000 }, expected: { total_asset_gross_market_value: 1000 } } }), 409, 'CONFLICT')
    await a.send({ changes: [], profile: { values: { total_asset_gross_market_value: 5000 }, expected: { total_asset_gross_market_value: 400 } } })
    assert.deepEqual(await totals(c), [5000, 0])
  })

  await t.test('links between assets and goals follow the row that changed and no other', async () => {
    const c = await client()
    const a = await open(c)
    const two = (await a.add('goals', { name: 'Two', cat: 'Other', cost: 5, at: 50, inf: 0, links: [{ id: c.ids.assets, name: 'Original', pct: 30 }] })).ids[0]
    await a.edit('goals', await a.row('goals'), { links: [{ id: c.ids.assets, name: 'Original', pct: 40 }] })
    const earmarks = async () => (await one('SELECT custom_data d FROM assets WHERE id=$1', [c.ids.assets]))?.d.goalEarmarks.map(e => [e.goalId, e.goalName, e.percent])
    assert.deepEqual(await earmarks(), [[two, 'Two', 30], [c.ids.goals, 'Original', 40]])
    await a.edit('goals', await a.row('goals', two), { name: 'Renamed' })
    assert.deepEqual(await earmarks(), [[two, 'Renamed', 30], [c.ids.goals, 'Original', 40]])
    await a.remove('goals', await a.row('goals', two))
    assert.deepEqual(await earmarks(), [[c.ids.goals, 'Original', 40]])
    await a.remove('assets', await a.row('assets'))
    assert.deepEqual((await one('SELECT custom_data d FROM financial_goal WHERE id=$1', [c.ids.goals])).d.linkedAssets, [])
  })

  await t.test('EMI and premium lines follow their loan or policy and cannot be edited as expenses', async () => {
    const c = await client()
    const a = await open(c)
    const emi = await a.row('expenses', c.ids.emi)
    await a.edit('expenses', emi, { notes: 'checked' })
    assert.match((await fails(a.edit('expenses', await a.row('expenses', c.ids.emi), { amt: 1 }), 409)).message, /Loans/)
    assert.match((await fails(a.remove('expenses', await a.row('expenses', c.ids.emi)), 409)).message, /Loans/)
    await a.edit('loans', await a.row('loans'), { emi: 90 })
    assert.deepEqual(await one('SELECT amount, notes FROM financial_expense WHERE id=$1', [c.ids.emi]), { amount: 90, notes: 'checked' })
    await a.edit('insurance', await a.row('insurance'), { premium: 240 })
    const premium = await one('SELECT id, amount FROM financial_expense WHERE insurance_id=$1', [c.ids.insurance])
    assert.equal(Number(premium.amount), 20)
    await a.remove('insurance', await a.row('insurance'))
    await a.remove('loans', await a.row('loans'))
    assert.deepEqual((await rows('SELECT description FROM financial_expense WHERE user_id=$1', [c.id])).map(r => r.description), ['Original'])
    // Databases without that link still save policies.
    await plan.db.exec('ALTER TABLE financial_expense DROP COLUMN insurance_id')
    const old = await client()
    const b = await open(old)
    await b.edit('insurance', await b.row('insurance'), { premium: 360 })
    await b.remove('insurance', await b.row('insurance'))
    await plan.db.exec('ALTER TABLE financial_expense ADD COLUMN insurance_id INTEGER')
    assert.deepEqual(await names(old, 'insurance'), [])
  })

  await t.test('a save that fails part way leaves nothing behind and can be repeated', async () => {
    const c = await client()
    const a = await open(c)
    const [asset, goal] = [await a.row('assets'), await a.row('goals')]
    const both = { profile: null, changes: [...lib.editOf('assets', asset, { val: 100 }).changes, ...lib.removalOf('goals', goal).changes, ...lib.editOf('work', null, { name: 'Extra', amt: 5 }).changes] }
    const before = await snapshot(c)
    await plan.db.exec("ALTER TABLE work_assets ADD CONSTRAINT stop CHECK (stream <> 'Extra') NOT VALID")
    await assert.rejects(a.send(both))
    assert.equal(await snapshot(c), before)
    await plan.db.exec('ALTER TABLE work_assets DROP CONSTRAINT stop')
    // One conflict in a save holds back all of it.
    await second(c, 'work')
    await call('PUT', `${c.C}/goal/${c.ids.goals}`, { name: 'Changed' })
    await new Promise(r => setTimeout(r, 100)) // that route writes its activity entry after it has answered
    const mid = await snapshot(c)
    await fails(a.send({ ...both, changes: [...both.changes] }), 409, 'CONFLICT')
    assert.equal(await snapshot(c), mid)
    await a.send({ profile: null, changes: [both.changes[0], both.changes[2]] })
    assert.deepEqual(await totals(c), [400, 0])
  })

  await t.test('bad input is refused before anything is written', async () => {
    const c = await client()
    const a = await open(c)
    const row = await a.row('assets')
    const before = await snapshot(c)
    const key = 'x'.repeat(20)
    const edit = values => ({ key, changes: [{ register: 'assets', op: 'edit', id: row.id, version: row.version, values }] })
    for (const body of [{}, { key }, { key: 'short', changes: [] }, { key, changes: 'x' }, edit({ user_id: 1 }), edit({ profile_id: 1 }), edit({ current_value: -1 }), edit({ current_value: '5' }), edit({ current_value: 1e15 }),
      edit({ name: ' ' }), edit({ start_date: 'soon' }), { key, changes: [{ register: 'user', op: 'edit', id: 1, version: 'a', values: {} }] }, { key, changes: [{ register: 'assets', op: 'edit', id: row.id, values: { current_value: 1 } }] },
      { key, changes: [{ register: 'assets', op: 'remove', id: '1; DROP', version: 'a' }] }, { key, changes: [], profile: { values: { age: 30 } } }, { key, changes: [], profile: { values: { user_id: 1 }, expected: { user_id: 1 } } },
      { key, changes: [{ register: 'assets', op: 'add', values: { tag: 'Investment' } }] }, { key, changes: [...edit({ name: 'a' }).changes, ...edit({ name: 'b' }).changes] }]) {
      const r = await call('POST', c.C + '/plan-changes', body)
      assert.equal(r.status, 400, JSON.stringify([body, r.body]))
    }
    await api('POST', c.C + '/plan-changes', 403, { ...edit({ current_value: 1 }), user_id: 1 })
    assert.equal(await snapshot(c), before)
  })

  await t.test('only the client, their advisor and super admins can save, checked again for repeats', async () => {
    const c = await client()
    const row = await (await open(c)).row('assets')
    const body = { key: 'y'.repeat(20), ...lib.editOf('assets', row, { val: 100 }) }
    const at = (role, id) => `/staff/${role}/${id}/plan-changes?userId=${c.id}`
    await api('POST', at('admin', advisors[1]), 403, body)
    await api('POST', at('viewer', advisors[0]), 403, body)
    await api('POST', at('admin', advisors[1]).replace('?', '/settle?'), 403, { key: body.key })
    assert.deepEqual(await totals(c), [1000, 0])
    await api('POST', at('admin', advisors[0]), 200, body)
    await rows('UPDATE "user" SET admin_id=$1 WHERE id=$2', [advisors[1], c.id])
    await api('POST', at('admin', advisors[0]), 403, body)
    const log = await one("SELECT * FROM activity_log WHERE meta->>'clientId'=$1", [String(c.id)])
    assert.deepEqual([log.actor_role, log.actor_id, log.target_type, log.target_id, log.meta.op], ['admin', advisors[0], 'asset', c.ids.assets, 'update'])
    const kept = await one('SELECT * FROM plan_change WHERE user_id=$1', [c.id])
    assert.deepEqual(kept.response, { ids: [c.ids.assets], saved: true })
  })

  await t.test('older apps cannot overwrite, remove or duplicate, and single-field requests still work', async () => {
    const c = await client()
    const id = c.ids.assets
    const whole = { name: 'Original', tag: 'Investment', category: 'Other', sip_amount: 0, expected_return: 0.06, notes: '', custom_data: { cat: 'Other', goalEarmarks: [] } }
    const before = await snapshot(c)
    for (const [method, path, body] of [['PUT', '/asset/' + id, { ...whole, current_value: 400 }], ['POST', '/asset', { ...whole, current_value: 400 }], ['DELETE', '/asset/' + id], ['DELETE', '/work-asset/' + c.ids.work],
      ['DELETE', '/goal/' + c.ids.goals], ['DELETE', '/loan/' + c.ids.loans], ['DELETE', '/planned-loan/' + c.ids.planned], ['DELETE', '/expense/' + c.ids.expenses], ['DELETE', '/insurance/' + c.ids.insurance],
      ['PUT', '/work-asset/' + c.ids.work, { stream: 'a', amount: 1, growthRate: 0.05, endAge: 60, notes: '', color: null }], ['PUT', '/profile/' + c.ids.profile, { age: 41, household: [] }], ['POST', '/profile', { age: 41 }]]) {
      const r = await call(method, c.C + path, body)
      assert.equal(r.status, 409, `${method} ${path} ${JSON.stringify(r.body)}`)
    }
    assert.equal(await snapshot(c), before)
    const { asset } = await api('PUT', c.C + '/asset/' + id, 200, { current_value: 600 })
    await api('PUT', c.C + '/asset/' + id, 200, { ...whole, current_value: 500, row_version: asset.row_version })
    await api('PUT', c.C + '/asset/' + id, 409, { current_value: 1, row_version: asset.row_version })
    assert.deepEqual(await totals(c), [800, 0])
    const fresh = (await api('GET', `${c.C}/asset/${c.id}`, 200)).assets[0]
    await api('DELETE', `${c.C}/asset/${id}?row_version=${fresh.row_version}`, 200)
    assert.deepEqual(await totals(c), [300, 0])
  })

  await t.test('saving stops, rather than running unprotected, until the new table exists', async () => {
    const c = await client()
    const a = await open(c)
    const row = await a.row('assets')
    await plan.db.exec('ALTER TABLE plan_change RENAME TO hidden')
    assert.match((await fails(a.edit('assets', row, { val: 1 }), 503)).message, /Nothing was saved/)
    await plan.db.exec('ALTER TABLE hidden RENAME TO plan_change')
    assert.deepEqual(await totals(c), [1000, 0])
  })

  await t.test('a purpose is remembered with the defaults, and never blocks the asset', async () => {
    const c = await client()
    const a = await open(c)
    await plan.db.exec('ALTER TABLE user_tags DROP CONSTRAINT IF EXISTS user_tags_user_id_key, DROP CONSTRAINT IF EXISTS user_tags_user_id_key1, DROP CONSTRAINT IF EXISTS user_tags_tag_name_key, DROP CONSTRAINT IF EXISTS user_tags_tag_name_key1')
    await a.add('assets', { name: 'Tagged', tag: 'Farm', cat: 'Other', val: 1 })
    await a.add('assets', { name: 'Tagged again', tag: 'Farm', cat: 'Other', val: 1 })
    const tags = async () => (await rows('SELECT tag_name FROM user_tags WHERE user_id=$1 ORDER BY tag_order', [c.id])).map(r => r.tag_name)
    assert.deepEqual(await tags(), ['Investment', 'Personal', 'Emergency', 'Retirement', 'Farm'])
    assert.ok(!plan.warnings.some(w => /tag/i.test(w)), plan.warnings.join('\n'))
    await plan.db.exec('ALTER TABLE user_tags RENAME TO hidden')
    await a.add('assets', { name: 'Still saved', tag: 'Farm', cat: 'Other', val: 1 })
    await plan.db.exec('ALTER TABLE hidden RENAME TO user_tags')
    assert.equal((await names(c, 'assets')).length, 4)
  })
})
