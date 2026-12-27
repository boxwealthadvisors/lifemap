import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import express from 'express'
import { PGlite } from '@electric-sql/pglite'
import { loanRate } from './importRates.js'
import { listedValue, planTotals, replay } from './assetTotals.js'

test('imported loan rates stay yearly percentages and unclear figures are refused', () => {
  for (const [input, rate] of [['8.4', 8.4], ['8.4%', 8.4], ['8.40 % p.a.', 8.4], ['1', 1], ['', 0], ['0', 0], ['0.5%', 0.5], [12, 12]])
    assert.equal(loanRate(input), rate, String(input))
  for (const input of ['0.084', '.5', '-3', '140', 'eight', '8.4.1', '8 to 9']) assert.throws(() => loanRate(input), /Loan rate/, input)
})

test('listed value skips future purchases and separates personal items', () => {
  assert.deepEqual(listedValue({ current_value: '250.5', tag: 'Personal' }), { total: 250.5, personal: 250.5 })
  assert.deepEqual(listedValue({ current_value: 10, tag: 'Investment', start_date: '2999-01-01' }), { total: 0, personal: 0 })
  assert.deepEqual(listedValue({ current_value: 10, custom_data: { startDate: '2001-01-01' } }), { total: 10, personal: 0 })
  assert.equal(planTotals({ total: 10, personal: 0 }, { total: 3, personal: 3 }).total, 10) // not 13
})

test('replay keeps lump sums, honours typed totals and ignores history that no longer matches', () => {
  const at = (total, personal = 0) => ({ total, personal })
  const asset = (from, to, saved) => ({ kind: 'asset', before: at(from), after: at(to), saved: at(saved), at: 1 })
  const total = (from, to, listed) => ({ kind: 'total', before: at(from), after: at(to), listed: at(listed) })
  assert.equal(replay([], at(0)), null)
  const old = [asset(700, 400, 1000), total(1000, 1000, 400)]
  assert.deepEqual([replay(old, at(400)).expected.total, replay(old, at(400)).missed], [700, true])
  const fixed = [asset(700, 400, 1000), total(1000, 700, 400), total(700, 700, 400)]
  assert.equal(replay(fixed, at(400)).missed, false)
  // An earlier miss survives a later reduction that did arrive.
  assert.equal(replay([...old, asset(400, 300, 1000), total(1000, 900, 300)], at(300)).expected.total, 600)
  assert.equal(replay([...old, total(1000, 5000, 400)], at(400)).missed, false) // typed afterwards
  assert.equal(replay([...old, asset(400, 300, 2000), total(2000, 1900, 300)], at(300)).missed, false) // changed outside the API
  assert.equal(replay([asset(500, 0, 500), total(500, 500, 0), total(500, 900, 900)], at(900)).missed, false) // new listing covers it
})

test('saved totals can be checked, confirmed and corrected safely through the API', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(await readFile(new URL('../loans/fixture.sql', import.meta.url), 'utf8'))
  const schema = await readFile(new URL('../scripts/ensure-lifemap-mockup-schema.js', import.meta.url), 'utf8')
  await db.exec(`
    CREATE TABLE deleted_items (id serial primary key, entity_type text, entity_id int, payload jsonb, deleted_by_role text,
      deleted_by_id int, reason text, purge_after timestamp, deleted_at timestamp default now(), restored_at timestamp);
    CREATE TABLE user_tags (id serial primary key, user_id int, tag_name text, tag_order int);
    ALTER TABLE assets ADD COLUMN profile_id int, ADD COLUMN updated_at timestamp;
    ALTER TABLE "user" ADD COLUMN email text, ADD COLUMN name text;
    INSERT INTO "user"(id,admin_id) VALUES (10,1),(11,2);
  `)
  let tail = Promise.resolve()
  const take = async () => { const prior = tail; let free; tail = new Promise(r => { free = r }); await prior; return free }
  const pool = {
    async query(...a) { const free = await take(); try { return await db.query(...a) } finally { free() } },
    async connect() { const free = await take(); return { query: db.query.bind(db), release: free } },
  }
  globalThis.__totalsDb = pool
  const hooks = registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier.endsWith('/config/database.js')) return { url: 'data:text/javascript,export default globalThis.__totalsDb', shortCircuit: true }
      if (specifier === 'pg') throw Error('External database disabled in tests.')
      return next(specifier, ctx)
    },
  })
  const app = express()
  app.use(express.json())
  let security
  try {
    const { default: financial } = await import('../routes/financial.js')
    const { setAdminUserContext } = await import('../middleware/adminUserContext.js')
    security = await import('./security.js')
    app.use('/client/:id', (req, res, next) => { req.user = { id: Number(req.params.id) }; next() }, financial)
    app.use('/staff/:role/:id', (req, res, next) => { req.admin = { id: Number(req.params.id), role: req.params.role }; next() }, setAdminUserContext, financial)
  } finally {
    hooks.deregister()
  }
  const { restoreAssetTotal } = await import('./assetTotals.js')
  const { versionOf } = await import('./planChanges.js')
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  t.mock.method(console, 'error', () => {})
  const call = async (method, path, body) => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
    return { status: res.status, body: await res.json() }
  }
  const api = async (method, path, expected, body) => {
    const r = await call(method, path, body)
    assert.equal(r.status, expected, `${method} ${path} ${JSON.stringify(r.body)}`)
    return r.body
  }
  const one = async (sql, args) => (await db.query(sql, args)).rows[0]
  const totals = async (user = 10) => {
    const p = await one('SELECT total_asset_gross_market_value t, personal_asset_value p FROM financial_profile WHERE user_id=$1', [user])
    return [Number(p.t), Number(p.p)]
  }
  // A plan as it stands in the database today, with no recorded evidence.
  const legacy = async (total, personal, rows = [], user = 10) => {
    await db.query('DELETE FROM assets WHERE user_id=$1', [user]); await db.query('DELETE FROM deleted_items')
    if (await one("SELECT to_regclass('asset_total_event') t WHERE to_regclass('asset_total_event') IS NOT NULL")) await db.query('DELETE FROM asset_total_event WHERE user_id=$1', [user])
    await db.query('DELETE FROM financial_profile WHERE user_id=$1', [user])
    const profile = (await one('INSERT INTO financial_profile(user_id,total_asset_gross_market_value,personal_asset_value) VALUES($1,$2,$3) RETURNING id', [user, total, personal])).id
    const ids = []
    for (const [name, tag, value] of rows) ids.push((await one('INSERT INTO assets(user_id,name,tag,current_value) VALUES($1,$2,$3,$4) RETURNING id', [user, name, tag, value])).id)
    return { profile, ids }
  }
  const del = async (path, id, table = 'assets') => // removals say which version of the row they saw
    [path + '/' + id + '?row_version=' + (await one(`SELECT ${versionOf('r')} v FROM ${table} r WHERE id=$1`, [id]))?.v]
  // What v0.4 and older left behind: the asset changed and was recorded, but the total never followed.
  const missed = async (id, value, user = 10) => {
    const before = await one('SELECT to_jsonb(a) r FROM assets a WHERE id=$1', [id])
    const profile = await one('SELECT * FROM financial_profile WHERE user_id=$1', [user])
    if (value === null) await security.softDeleteRegisterRow({ table: 'assets', id }, db)
    else await db.query('UPDATE assets SET current_value=$1 WHERE id=$2', [value, id])
    const listed = await one("SELECT coalesce(sum(current_value),0) t, coalesce(sum(current_value) FILTER (WHERE tag='Personal'),0) p FROM assets WHERE user_id=$1", [user])
    const was = listedValue(before.r), now = value === null ? { total: 0, personal: 0 } : listedValue({ ...before.r, current_value: value })
    const saved = [profile.total_asset_gross_market_value, profile.personal_asset_value]
    await db.query(`INSERT INTO asset_total_event(user_id,profile_id,kind,asset_id,total_before,personal_before,total_after,personal_after,saved_total,saved_personal,listed_total,listed_personal,actor_role,actor_id)
      VALUES ($1,$2,'asset',$3,$4,$5,$6,$7,$8,$9,$10,$11,'client',$1)`, [user, profile.id, id, was.total, was.personal, now.total, now.personal, ...saved, listed.t, listed.p])
  }
  const age = () => db.query("UPDATE asset_total_event SET created_at = created_at - INTERVAL '10 minutes'")
  const C = '/client/10'
  const A = '/staff/admin/1'
  const Q = '?userId=10'

  await t.test('without the ledger table the total still follows the assets, and only the check is unavailable', async () => {
    const { profile, ids } = await legacy(500, 0, [['Fund', 'Investment', 500]])
    assert.deepEqual(await api('GET', C + '/asset-totals', 200), { status: 'unavailable' })
    await api('POST', C + '/asset-totals/confirm', 503, { basis: 'x', unlisted_financial: 0, unlisted_personal: 0 })
    await api('PUT', C + '/asset/' + ids[0], 200, { current_value: 300 })
    assert.deepEqual(await totals(), [300, 0])
    await api('PUT', C + '/profile/' + profile, 200, { total_asset_gross_market_value: 300 }) // an older app repeating it
    await api('DELETE', ...await del(C + '/asset', ids[0]), 200)
    assert.deepEqual(await totals(), [0, 0])
  })
  await db.exec(schema.match(/CREATE TABLE IF NOT EXISTS asset_total_event[\s\S]*?\n {4}\)/)[0])

  await t.test('ambiguous old plans are only ever described, never changed', async () => {
    const { ids } = await legacy(1000, 200, [['Fund', 'Investment', 300], ['Bike', 'Personal', 50], ['Gold', 'Investment', 250]])
    await db.query(`INSERT INTO deleted_items(entity_type,entity_id,payload) VALUES ('assets',90,'{"id":90,"user_id":10,"name":"Old FD","tag":"Investment","current_value":400}'),
      ('assets',91,'{"id":91,"user_id":11,"name":"Someone else","tag":"Investment","current_value":70}')`)
    const r = await api('GET', C + '/asset-totals', 200)
    assert.equal(r.status, 'review')
    assert.equal(r.suggested, null)
    assert.deepEqual(r.listed, { total: 600, personal: 50, financial: 550 })
    assert.deepEqual(r.plan, { total: 1000, financial: 800, personal: 200, unlisted: { financial: 250, personal: 150 } })
    assert.deepEqual(r.removed.map(x => [x.name, x.value]), [['Old FD', 400]])
    await api('POST', C + '/asset-totals/correct', 409, { basis: r.basis })
    assert.deepEqual(await totals(), [1000, 200])
    assert.equal(ids.length, 3)
  })

  await t.test('confirming keeps a real lump sum, is audited, and repeats without effect', async () => {
    const { basis } = await api('GET', C + '/asset-totals', 200)
    const answer = { basis, unlisted_financial: 100, unlisted_personal: 0 }
    const replies = await Promise.all([1, 2, 3].map(() => api('POST', C + '/asset-totals/confirm', 200, answer)))
    assert.ok(replies.every(r => r.status === 'confirmed' && r.plan.total === 700))
    assert.deepEqual(await totals(), [700, 50])
    await api('POST', C + '/asset-totals/confirm', 200, answer) // retry after a lost reply
    const events = (await db.query("SELECT * FROM asset_total_event WHERE kind='confirmed'")).rows
    assert.equal(events.length, 1)
    assert.deepEqual([events[0].total_before, events[0].total_after, events[0].listed_total, events[0].unlisted_financial].map(Number), [1000, 700, 600, 100])
    assert.deepEqual([events[0].actor_role, events[0].actor_id], ['client', 10])
    const log = (await db.query("SELECT * FROM activity_log WHERE action='asset_total_confirmed'")).rows
    assert.equal(log.length, 1)
    assert.ok(!/700|1000/.test(JSON.stringify(log[0].meta)))
    // The same old screen with a different answer is out of date.
    await api('POST', C + '/asset-totals/confirm', 409, { ...answer, unlisted_financial: 0 })
    assert.deepEqual(await totals(), [700, 50])
  })

  await t.test('zero is a valid answer and bad amounts are refused', async () => {
    await legacy(900, 0)
    const { basis } = await api('GET', C + '/asset-totals', 200)
    for (const bad of [-1, '5', null, undefined, 1e14]) await api('POST', C + '/asset-totals/confirm', 400, { basis, unlisted_financial: bad, unlisted_personal: 0 })
    assert.deepEqual(await totals(), [900, 0])
    const r = await api('POST', C + '/asset-totals/confirm', 200, { basis, unlisted_financial: 0, unlisted_personal: 0 })
    assert.equal(r.status, 'none')
    assert.deepEqual(await totals(), [0, 0])
  })

  await t.test('a confirmation made from old figures is refused', async () => {
    const { ids } = await legacy(900, 0, [['Fund', 'Investment', 100]])
    const { basis } = await api('GET', C + '/asset-totals', 200)
    await missed(ids[0], 150)
    await api('POST', C + '/asset-totals/confirm', 409, { basis, unlisted_financial: 0, unlisted_personal: 0 })
    const fresh = await api('GET', C + '/asset-totals', 200)
    const busy = await api('POST', C + '/asset-totals/confirm', 409, { basis: fresh.basis, unlisted_financial: 0, unlisted_personal: 0 })
    assert.match(busy.error, /still being saved/)
    assert.deepEqual(await totals(), [900, 0])
  })

  await t.test('a reduction that never reached the total is proven and corrected once', async () => {
    const { ids } = await legacy(1000, 100, [['Fund', 'Investment', 700], ['Bike', 'Personal', 100]])
    await missed(ids[0], 400)
    await missed(ids[1], null)
    // Nothing is offered while a save may still be on its way.
    const r = await api('GET', C + '/asset-totals', 200)
    assert.equal(r.status, 'review')
    await api('POST', C + '/asset-totals/correct', 409, { basis: r.basis })
    assert.deepEqual(await totals(), [1000, 100])
  })

  await t.test('correction waits for saves in progress, then applies exactly', async () => {
    await age()
    const r = await api('GET', C + '/asset-totals', 200)
    assert.equal(r.status, 'recorded')
    assert.deepEqual(r.suggested, { total: 600, financial: 600, personal: 0, unlisted: { financial: 200, personal: 0 } })
    await Promise.all([1, 2].map(() => api('POST', C + '/asset-totals/correct', 200, { basis: r.basis })))
    assert.deepEqual(await totals(), [600, 0])
    assert.equal((await one("SELECT count(*)::int n FROM asset_total_event WHERE kind='corrected'")).n, 1)
    assert.equal((await api('GET', C + '/asset-totals', 200)).status, 'confirmed')
  })

  await t.test('two devices cannot overwrite each other', async () => {
    const { profile } = await legacy(1000, 0)
    const put = total => call('PUT', C + '/profile/' + profile, { typed_totals: true, total_asset_gross_market_value: total, expected_total: 1000, expected_personal: 0 })
    assert.deepEqual((await Promise.all([put(800), put(900)])).map(r => r.status).sort(), [200, 409])
    assert.deepEqual(await totals(), [800, 0])
  })

  await t.test('restoring a removed asset returns its value only if the total had dropped', async () => {
    for (const lowered of [true, false]) {
      const { ids } = await legacy(1000, 0, [['Fund', 'Investment', 400]])
      if (lowered) await api('DELETE', ...await del(C + '/asset', ids[0]), 200)
      else await missed(ids[0], null)
      assert.deepEqual(await totals(), [lowered ? 600 : 1000, 0])
      const { row } = await one('SELECT payload AS row FROM deleted_items')
      await security.restoreRegisterRow(db, { entity_type: 'assets', payload: row })
      await restoreAssetTotal(db, { userId: 10, actorId: 1, role: 'super_admin' }, row)
      assert.deepEqual(await totals(), [1000, 0])
      await age()
      assert.equal((await api('GET', C + '/asset-totals', 200)).status, 'review')
    }
  })

  await t.test('only the client, their advisor and super admins reach a plan', async () => {
    const { ids } = await legacy(1000, 0, [['Fund', 'Investment', 400]])
    const other = await legacy(500, 0, [['Private', 'Investment', 100]], 11)
    const { basis } = await api('GET', A + '/asset-totals' + Q, 200)
    const answer = { basis, unlisted_financial: 0, unlisted_personal: 0 }
    for (const [method, path, body] of [['GET', '/asset-totals'], ['POST', '/asset-totals/confirm', answer], ['POST', '/asset-totals/correct', { basis }],
      ['PUT', '/asset/' + ids[0], { current_value: 1 }], ['DELETE', '/asset/' + ids[0]]])
      await api(method, '/staff/admin/2' + path + Q, 403, body)
    await api('GET', '/staff/viewer/1/asset-totals' + Q, 403)
    await api('GET', A + '/asset-totals', 400) // no client named
    await api('POST', C + '/asset-totals/confirm', 403, { ...answer, user_id: 11 })
    await api('POST', A + '/asset-totals/confirm' + Q, 403, { ...answer, userId: 11 })
    await api('PUT', C + '/asset/' + other.ids[0], 404, { current_value: 1 }) // someone else's row
    await api('DELETE', A + '/asset/' + other.ids[0] + Q, 404)
    assert.deepEqual([await totals(10), await totals(11)], [[1000, 0], [500, 0]])
    await api('POST', A + '/asset-totals/confirm' + Q, 200, { ...answer, unlisted_financial: 50 })
    assert.deepEqual([await totals(10), await totals(11)], [[450, 0], [500, 0]])
    const seen = await api('GET', '/staff/super_admin/9/asset-totals' + Q, 200)
    assert.deepEqual([seen.confirmed.by, seen.confirmed.unlisted.financial], ['admin', 50])
    // Reassigned to another advisor: access moves at once.
    await db.query('UPDATE "user" SET admin_id=2 WHERE id=10')
    await api('POST', A + '/asset-totals/confirm' + Q, 403, answer)
    await api('GET', '/staff/admin/2/asset-totals' + Q, 200)
    await db.query('UPDATE "user" SET admin_id=1 WHERE id=10')
  })

  await t.test('a failed write leaves the total, the evidence and the log untouched', async () => {
    await legacy(1000, 0, [['Fund', 'Investment', 400]])
    const { basis } = await api('GET', C + '/asset-totals', 200)
    const logs = (await one('SELECT count(*)::int n FROM activity_log')).n
    await db.exec("ALTER TABLE activity_log ADD CONSTRAINT broken CHECK (action <> 'asset_total_confirmed') NOT VALID")
    const r = await api('POST', C + '/asset-totals/confirm', 500, { basis, unlisted_financial: 0, unlisted_personal: 0 })
    assert.ok(!JSON.stringify(r).includes('broken'))
    await db.exec('ALTER TABLE activity_log DROP CONSTRAINT broken')
    assert.deepEqual(await totals(), [1000, 0])
    assert.equal((await one('SELECT count(*)::int n FROM asset_total_event WHERE user_id=10')).n, 0)
    assert.equal((await one('SELECT count(*)::int n FROM activity_log')).n, logs)
    await api('POST', C + '/asset-totals/confirm', 200, { basis, unlisted_financial: 0, unlisted_personal: 0 })
    assert.deepEqual(await totals(), [400, 0])
  })
})
