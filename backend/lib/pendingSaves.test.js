// A save whose answer never came, because the app was closed or lost power, against the real API and with a store that
// survives the "restart" the way the phone's disk does.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startPlan } from './planHarness.js'

test('a save cut off by the app closing', async t => {
  const { api, client, http, advisors, rows, totals } = await startPlan(t)
  const lib = await import('../../src/lib/planSave.js')
  const { saveNotes, recoveredText } = await import('../../src/lib/pendingSaves.js')
  // The browser's locks. A lock ends with the page that holds it, so `closeAll` is what closing the app does.
  const held = new Set()
  const closeAll = () => held.clear()
  const locks = { async request(name, options, work) {
    if (!work) { held.add(name); try { return await options() } finally { held.delete(name) } }
    return work(held.has(name) ? null : { name })
  } }
  const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true })
  t.after(() => real ? Object.defineProperty(globalThis, 'navigator', real) : delete globalThis.navigator)
  const disk = () => {
    const kept = new Map()
    return { kept, put: async e => { kept.set(e.key, JSON.parse(JSON.stringify(e))) }, remove: async k => { kept.delete(k) }, list: async () => [...kept.values()] }
  }
  // Every call stands for a new page: nothing but `store` is shared. `net` can hold a request for ever, as a killed app does.
  const app = async (c, store, { owner = 'user:' + c.id, net = {}, staff } = {}) => {
    const { saveNotes: fresh } = await import('../../src/lib/pendingSaves.js?' + Math.random())
    const service = staff ? http('/staff/admin/' + staff, net, '?userId=' + c.id) : http(c.C, net)
    return lib.createSaver({ send: b => service.savePlanChanges(b), settle: b => service.settlePlanChange(b), notes: fresh(owner, store) })
  }
  const added = name => ({ changes: [{ register: 'assets', op: 'add', values: { name, tag: 'Investment', current_value: 1234567 } }], profile: null })
  const names = async c => (await rows('SELECT name FROM assets WHERE user_id=$1 ORDER BY id', [c.id])).map(r => r.name)
  const never = new Promise(() => {})
  const until = async f => { for (let i = 0; i < 400 && !(await f()); i++) await new Promise(r => setTimeout(r, 5)) }

  await t.test('closed before the server had it: reported as not saved, and it can never arrive later', async () => {
    const [c, store, seen] = [await client(), disk(), []]
    ;(await app(c, store, { net: { before: (m, p, b) => { seen.push(b); return never } } }))(added('Lost'))
    await until(() => seen.length)
    assert.equal(store.kept.size, 1)
    assert.deepEqual(Object.keys([...store.kept.values()][0]).sort(), ['at', 'key', 'owner'])
    assert.ok(!/Lost|1234567/.test(JSON.stringify([...store.kept.values()])), 'nothing from the plan is kept')
    // While that page is still open, for example in another tab, its save is not touched.
    assert.deepEqual(await (await app(c, store)).recover(), { applied: 0, dropped: 0, old: 0 })
    assert.equal(store.kept.size, 1)
    closeAll()
    const found = await (await app(c, store)).recover()
    assert.deepEqual(found, { applied: 0, dropped: 1, old: 0 })
    assert.match(recoveredText(found), /was not saved/)
    assert.equal(store.kept.size, 0)
    await assert.rejects(http(c.C).savePlanChanges(seen[0]), e => e.status === 409)
    assert.deepEqual(await names(c), ['Original'])
  })

  await t.test('closed after the server had it: reported as saved, once', async () => {
    const [c, store] = [await client(), disk()]
    ;(await app(c, store, { net: { after: () => never } }))(added('Arrived'))
    await until(async () => (await names(c)).length === 2)
    closeAll()
    const next = await app(c, store)
    const found = await next.recover()
    assert.deepEqual(found, { applied: 1, dropped: 0, old: 0 })
    assert.match(recoveredText(found), /It was saved/)
    assert.deepEqual(await names(c), ['Original', 'Arrived'])
    assert.deepEqual(await next.recover(), { applied: 0, dropped: 0, old: 0 })
    assert.deepEqual(await totals(c), [1234567 + 700, 0])
    await next(added('After'))
    assert.deepEqual(await names(c), ['Original', 'Arrived', 'After'])
    assert.equal(store.kept.size, 0, 'an answered save leaves no note')
  })

  await t.test('another sign-in on the same device neither settles nor sees it', async () => {
    const [a, b, store] = [await client(), await client(), disk()]
    ;(await app(a, store, { net: { before: () => never } }))(added('A'))
    ;(await app(a, store, { owner: `admin:${advisors[0]}:${a.id}`, staff: advisors[0], net: { before: () => never } }))(added('By advisor'))
    await until(() => store.kept.size === 2)
    closeAll()
    const asked = []
    const other = await app(b, store, { net: { before: (m, p) => { asked.push(p) } } })
    assert.deepEqual(await other.recover(), { applied: 0, dropped: 0, old: 0 })
    await other(added('B'))
    assert.deepEqual([asked, store.kept.size], [['/plan-changes'], 2])
    assert.deepEqual(await (await app(a, store, { owner: `admin:${advisors[1]}:${a.id}`, staff: advisors[1] })).recover(), { applied: 0, dropped: 0, old: 0 })
    assert.equal((await (await app(a, store)).recover()).dropped, 1)
    assert.equal([...store.kept.values()][0].owner, `admin:${advisors[0]}:${a.id}`)
  })

  await t.test('no connection at the next start: the note stays until it can be asked', async () => {
    const [c, store] = [await client(), disk()]
    ;(await app(c, store, { net: { before: () => never } }))(added('X'))
    await until(() => store.kept.size)
    closeAll()
    await assert.rejects((await app(c, store, { net: { before: () => { throw new TypeError('Failed to fetch') } } })).recover())
    assert.equal(store.kept.size, 1)
    assert.equal((await (await app(c, store)).recover()).dropped, 1)
  })

  await t.test('a page leaves its own unanswered save alone, and a very old note is only mentioned', async () => {
    const [c, store] = [await client(), disk()]
    let lose = 2
    const page = await app(c, store, { net: { before: (m, p) => { if (p === '/plan-changes' && lose-- > 0) throw new TypeError('Failed to fetch') } } })
    await assert.rejects(page(added('Again')), /could not confirm/)
    assert.deepEqual(await page.recover(), { applied: 0, dropped: 0, old: 0 })
    await page(added('Again'))
    assert.deepEqual(await names(c), ['Original', 'Again'])
    await saveNotes('user:' + c.id, store, () => Date.now() - 25 * 86400000).begin('o'.repeat(20))
    const found = await (await app(c, store)).recover()
    assert.deepEqual(found, { applied: 0, dropped: 0, old: 1 })
    assert.match(recoveredText(found), /check your plan/)
    await api('GET', c.C + '/asset-totals', 200)
  })
})
