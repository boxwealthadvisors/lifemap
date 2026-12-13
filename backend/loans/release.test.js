import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { prepareLoanSchema, schemaCheck } from './release.js'

test('pinned Render release rejects wrong revisions, rolls back failures and applies once without enabling documents', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(await readFile(new URL('fixture.sql',import.meta.url),'utf8'))
  await db.exec(`
    ALTER TABLE financial_expense DROP COLUMN insurance_id;
    INSERT INTO "user"(id) VALUES (11);
    INSERT INTO financial_profile(id,user_id,age) VALUES (1,11,36);
    INSERT INTO financial_loan(user_id,profile_id,amount) VALUES (11,1,3150.5);
    INSERT INTO planned_loan(user_id,profile_id,principal) VALUES (11,1,2200.33);
    INSERT INTO financial_expense(user_id,profile_id,amount) VALUES (11,1,540.5);
  `)
  const env = { RENDER_GIT_BRANCH:'main', LOANS_V2:'true', DATABASE_URL:'unused',
    LOANS_MIGRATE_COMMIT:'a'.repeat(40), RENDER_GIT_COMMIT:'a'.repeat(40) }
  let mode = 'fail'
  const client = { async query(sql) {
    if (sql.includes('ALTER TABLE financial_loan')) {
      await db.exec(sql)
      if (mode === 'fail') throw new Error('Injected failure')
      if (mode === 'mismatch') await db.exec('UPDATE planned_loan SET principal=10')
      return
    }
    return db.query(sql)
  } }
  const initial = (await db.query(schemaCheck)).rows
  for (const override of [{LOANS_MIGRATE_COMMIT:''},{RENDER_GIT_COMMIT:'b'.repeat(40)},{RENDER_GIT_BRANCH:'dev'}])
    await assert.rejects(prepareLoanSchema(client,{...env,...override}),/approval required/)
  await assert.rejects(prepareLoanSchema(client,env),/Injected failure/)
  assert.deepEqual((await db.query(schemaCheck)).rows,initial)
  mode = 'mismatch'
  await assert.rejects(prepareLoanSchema(client,env),/reconciliation failed/)
  assert.deepEqual((await db.query(schemaCheck)).rows,initial)
  mode = 'apply'
  assert.equal(await prepareLoanSchema(client,env),'migrated and reconciled')
  assert.equal(await prepareLoanSchema(client,{}),'ready')
  assert.equal(await prepareLoanSchema(client,env),'ready')
  const row = (await db.query("SELECT principal, rai_version, to_regclass('loan_vault_entry') AS vault FROM planned_loan")).rows[0]
  assert.deepEqual(row,{principal:'2200.33',rai_version:1,vault:null})
})
