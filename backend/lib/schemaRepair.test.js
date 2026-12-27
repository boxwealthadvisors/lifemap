// The repair of the asset-tag rules, starting from the wrong ones. Runs in memory, or on PostgreSQL with LIFEMAP_TEST_PG.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startPlan } from './planHarness.js'

test('schema repair', async t => {
  const { db, rows, one, client, http, api } = await startPlan(t)
  const { ensureLifemapMockupSchema, missingFromSchema } = await import('../scripts/ensure-lifemap-mockup-schema.js')
  const pool = globalThis.__plan.pool
  // As the generated set-up script made them up to v0.5.
  const breakIt = async () => {
    await db.exec(`DROP INDEX IF EXISTS uq_user_tags_user_tag; DROP INDEX IF EXISTS uq_user_asset_columns_user_key; DELETE FROM user_tags; DELETE FROM user_asset_columns;`)
    for (const [table, name] of [['user_tags', 'tag_name'], ['user_asset_columns', 'column_key']]) {
      for (const { conname } of await rows("SELECT conname FROM pg_constraint WHERE conrelid=$1::regclass AND contype='u'", [table])) await db.exec(`ALTER TABLE ${table} DROP CONSTRAINT "${conname}"`)
      await db.exec(`ALTER TABLE ${table} ADD UNIQUE (user_id); ALTER TABLE ${table} ADD CONSTRAINT "odd Name ${table}" UNIQUE (user_id); ALTER TABLE ${table} ADD UNIQUE (${name}); CREATE UNIQUE INDEX loose_${table} ON ${table}(${name});`)
    }
  }
  const evidence = () => rows('SELECT * FROM user_tags ORDER BY id')

  await t.test('the old rules are found and replaced, every row stays, and running it again changes nothing', async () => {
    const c = await client()
    await breakIt()
    assert.equal((await missingFromSchema(pool)).length, 4)
    await rows("INSERT INTO user_tags(user_id, tag_name, tag_order) VALUES($1,'Education',4)", [c.id])
    const before = await evidence()
    await ensureLifemapMockupSchema(pool)
    assert.deepEqual(await evidence(), before)
    const rules = () => rows("SELECT indexrelid::regclass::text n FROM pg_index WHERE indrelid IN ('user_tags'::regclass,'user_asset_columns'::regclass) ORDER BY 1")
    const after = await rules()
    await ensureLifemapMockupSchema(pool)
    assert.deepEqual([await rules(), await evidence(), await missingFromSchema(pool)], [after, before, []])
    for (const tag of ['Wedding', 'Education', 'Travel']) await http(c.C).savePlanChanges({ key: 'tag-' + tag.padEnd(20, '0'), changes: [{ register: 'assets', op: 'add', values: { name: tag, tag, current_value: 1 } }] })
    assert.deepEqual((await api('GET', `${c.C}/user-tags/${c.id}`, 200)).tags.map(x => x.tag_name), ['Education', 'Wedding', 'Travel'])
  })

  await t.test('with duplicate rows it stops and says so, deletes nothing, and works once they are settled', async () => {
    const c = await client()
    await breakIt()
    for (const { conname } of await rows("SELECT conname FROM pg_constraint WHERE conrelid='user_tags'::regclass AND contype='u'")) await db.exec(`ALTER TABLE user_tags DROP CONSTRAINT "${conname}"`)
    await db.exec('DROP INDEX loose_user_tags')
    for (let i = 0; i < 2; i++) await rows("INSERT INTO user_tags(user_id, tag_name) VALUES($1,'Twice')", [c.id])
    const before = await evidence()
    await assert.rejects(ensureLifemapMockupSchema(pool), /user_tags has no unique rule/)
    assert.deepEqual(await evidence(), before)
    await rows('DELETE FROM user_tags WHERE id=$1', [before[1].id])
    await ensureLifemapMockupSchema(pool)
    assert.equal((await one('SELECT count(*)::int n FROM user_tags')).n, 1)
  })
})
