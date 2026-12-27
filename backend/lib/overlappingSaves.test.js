// Saves that really overlap: many connections to a PostgreSQL server on this computer. Skipped unless LIFEMAP_TEST_PG names one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { realPostgres, startPlan } from './planHarness.js'

test('saves that overlap on separate connections', { skip: realPostgres ? false : 'needs LIFEMAP_TEST_PG' }, async t => {
  const { db, rows, one, client, http, call, totals, advisors } = await startPlan(t)
  let n = 0
  const key = () => 'c' + String(++n).padStart(20, '0')
  const body = (changes, k = key()) => ({ key: k, format: 6, changes })
  const addAsset = (name, value = 10) => ({ register: 'assets', op: 'add', values: { name, tag: 'Investment', current_value: value } })
  const count = async c => (await one('SELECT count(*)::int n FROM assets WHERE user_id=$1', [c.id])).n
  const asset = async c => (await http(c.C).getFinancialAssets(c.id)).assets.find(a => a.id === c.ids.assets)
  assert.equal((await one('SELECT version() v')).v.split(' ')[0], 'PostgreSQL')

  await t.test('thirty copies of one save add one row', async () => {
    const c = await client()
    const same = body([addAsset('Once', 400)])
    const got = await Promise.all(Array.from({ length: 30 }, () => http(c.C).savePlanChanges(same)))
    assert.equal(new Set(got.map(r => r.ids[0])).size, 1)
    assert.deepEqual([await count(c), await totals(c)], [2, [1100, 0]])
  })

  await t.test('twenty different saves by the client and the advisor all land, and the total is exact', async () => {
    const c = await client()
    await Promise.all(Array.from({ length: 20 }, (_, i) => http(i % 2 ? c.C : '/staff/admin/' + advisors[0], {}, i % 2 ? '' : '?userId=' + c.id).savePlanChanges(body([addAsset('A' + i, 100)]))))
    assert.deepEqual([await count(c), await totals(c)], [21, [2700, 0]])
  })

  await t.test('ten edits made from one version: one is saved, nine are told', async () => {
    const c = await client()
    const { row_version: version } = await asset(c)
    const got = await Promise.all(Array.from({ length: 10 }, (_, i) => call('POST', c.C + '/plan-changes', body([{ register: 'assets', op: 'edit', id: c.ids.assets, version, values: { current_value: 600 - i } }]))))
    assert.deepEqual(got.map(r => r.status).sort(), [200, ...Array(9).fill(409)])
    assert.equal(await count(c), 1)
    const value = Number((await asset(c)).current_value)
    assert.deepEqual(await totals(c), [1000 - (700 - value), 0])
  })

  await t.test('removing and an old whole-profile write at once never bring the total back', async () => {
    for (let i = 0; i < 8; i++) {
      const c = await client({ total: 700 })
      const { row_version: version } = await asset(c)
      await Promise.all([
        call('POST', c.C + '/plan-changes', body([{ register: 'assets', op: 'remove', id: c.ids.assets, version, values: {} }])),
        call('PUT', `${c.C}/profile/${c.ids.profile}`, { total_asset_gross_market_value: 700, personal_asset_value: 0, expected_total: 700, expected_personal: 0 }),
      ])
      assert.deepEqual(await totals(c), [0, 0])
    }
  })

  await t.test('a save and the question "was it saved?" at once agree on one answer', async () => {
    for (let i = 0; i < 12; i++) {
      const c = await client()
      const b = body([addAsset('Maybe')])
      const [saved, settled] = await Promise.all([call('POST', c.C + '/plan-changes', b), call('POST', c.C + '/plan-changes/settle', { key: b.key })])
      assert.equal(settled.body.applied, saved.status === 200)
      assert.equal(await count(c), saved.status === 200 ? 2 : 1)
    }
  })

  await t.test('losing the database connection half way leaves nothing behind, and the same save then works', async () => {
    const c = await client()
    const before = JSON.stringify([await rows('SELECT * FROM assets WHERE user_id=$1', [c.id]), await totals(c), await rows('SELECT * FROM plan_change WHERE user_id=$1', [c.id])])
    // Stops the second insert, so the first one is already written inside the transaction when its connection is cut.
    await db.exec(`CREATE FUNCTION hold() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.name='Second' THEN PERFORM pg_sleep(20); END IF; RETURN NEW; END $$; CREATE TRIGGER hold BEFORE INSERT ON assets FOR EACH ROW EXECUTE FUNCTION hold()`)
    const b = body([addAsset('First', 900), addAsset('Second')])
    const sent = call('POST', c.C + '/plan-changes', b)
    let pid
    for (let i = 0; i < 200 && !pid; i++) { pid = (await one("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND wait_event='PgSleep'"))?.pid; await new Promise(r => setTimeout(r, 20)) }
    assert.equal(await count(c), 1, 'nothing is visible before it is complete')
    await rows('SELECT pg_terminate_backend($1)', [pid])
    assert.ok((await sent).status >= 500)
    assert.equal(JSON.stringify([await rows('SELECT * FROM assets WHERE user_id=$1', [c.id]), await totals(c), await rows('SELECT * FROM plan_change WHERE user_id=$1', [c.id])]), before)
    await db.exec('DROP TRIGGER hold ON assets; DROP FUNCTION hold()')
    assert.equal((await call('POST', c.C + '/plan-changes', b)).status, 200)
    assert.equal(await count(c), 3)
  })

  await t.test('two clients never wait for each other', async () => {
    const [a, b] = [await client(), await client()]
    const holder = await globalThis.__plan.pool.connect()
    await holder.query('BEGIN')
    await holder.query('SELECT 1 FROM "user" WHERE id=$1 FOR UPDATE', [a.id])
    let done = false
    const waiting = http(a.C).savePlanChanges(body([addAsset('A')])).then(() => { done = true })
    await http(b.C).savePlanChanges(body([addAsset('B')]))
    assert.equal(done, false)
    await holder.query('COMMIT')
    holder.release()
    await waiting
    assert.deepEqual([await count(a), await count(b)], [2, 2])
  })
})
