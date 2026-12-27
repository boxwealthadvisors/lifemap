import { registerHooks } from 'node:module'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { PGlite } from '@electric-sql/pglite'
import { createLoanRouter } from './router.js'

// Session middleware has separate JWT coverage in integration.test.js. This fixture uses
// the same client for both routers and tests writes on either side of the migration.
test('legacy loan and expense writers share the workspace transaction boundary', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(await readFile(new URL('fixture.sql', import.meta.url), 'utf8'))
  await db.exec(`
    ALTER TABLE financial_expense DROP COLUMN insurance_id, ADD COLUMN notes text;
    CREATE TABLE deleted_items (entity_type text, entity_id int, payload jsonb, deleted_by_role text,
      deleted_by_id int, reason text, purge_after timestamp);
    INSERT INTO "user"(id,admin_id) VALUES (10,1),(11,2);
    INSERT INTO financial_profile(user_id) VALUES (10),(11);
    INSERT INTO financial_expense(user_id,profile_id,amount) VALUES (10,1,200),(11,2,300);
  `)
  const statements = []
  const pool = {
    query: db.query.bind(db),
    async connect() {
      return {
        query(sql, values) {
          statements.push(sql)
          return db.query(sql, values)
        },
        release() {},
      }
    },
  }
  globalThis.__legacyLoanDb = pool
  const hooks = registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier === '../config/database.js')
        return { url: 'data:text/javascript,export default globalThis.__legacyLoanDb', shortCircuit: true }
      if (specifier === 'pg') throw Error('No external database in these tests.')
      return next(specifier, ctx)
    },
  })
  const app = express()
  app.use(express.json())
  app.use((req, res, next) => { req.user = { id: 10 }; next() })
  try {
    const { default: financial } = await import('../routes/financial.js')
    app.use('/old', financial)
  } finally {
    hooks.deregister()
    delete globalThis.__legacyLoanDb
  }
  app.use('/new', createLoanRouter({ pool, localVault: { keyHex: '' } }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  async function api(method, path, expected, body) {
    statements.length = 0
    const result = await fetch('http://127.0.0.1:' + server.address().port + path, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const data = await result.json()
    assert.equal(result.status, expected, method + ' ' + path + ' ' + JSON.stringify(data))
    return data
  }
  const rows = async sql => (await db.query(sql)).rows
  const terms = { name: 'Sample', principal_outstanding: 45000, emi: 500, end_date: '2034-01-31' }

  await t.test('pre-migration writes work, with owner checks for both profile aliases', async () => {
    await api('POST', '/old/loans', 403, { profile_id: 2 })
    await api('POST', '/old/planned-loan', 403, { profileId: 2 })
    await api('PUT', '/old/expense/2', 403, { amount: 5 })
    await api('PUT', '/old/expenses/1', 200, { amount: 220 })
    await api('POST', '/old/loan', 201, terms)
    await api('PUT', '/old/loans/1', 200, { emi: 700 })
    assert.deepEqual(await rows('SELECT amount FROM financial_expense WHERE loan_id=1'), [{ amount: 700 }])
    await api('POST', '/old/planned-loans', 201, { name: 'Future', principal: 50000 })
    await api('PUT', '/old/planned-loan/1', 200, { principal: 60000 })
  })

  await db.exec(await readFile(new URL('migration.sql', import.meta.url), 'utf8'))
  await t.test('an earlier legacy edit invalidates the register version, a later one sees the managed row', async () => {
    await api('PUT', '/old/loan/1', 200, { emi: 750 })
    assert.equal(statements[0], 'BEGIN')
    assert.match(statements[2], /FROM "user".*FOR UPDATE/)
    assert.match(statements[3], /FROM financial_loan.*FOR UPDATE/)
    assert.ok(statements.some(sql => sql.startsWith('UPDATE financial_expense')))
    assert.equal(statements.at(-1), 'COMMIT')
    await api('PUT', '/new/loans/c-1', 409, { version: 1, instalment: 800 })
    await api('PUT', '/new/loans/c-1', 200, { version: 2, instalment: 800 })
    await api('PUT', '/old/loans/1', 409, { emi: 10 })
    await api('DELETE', '/old/loans/1', 409)
    await api('DELETE', '/old/loan/1', 409)
    await db.exec("UPDATE planned_loan SET rai_status='converted' WHERE id=1")
    await api('PUT', '/old/planned-loans/1', 409, { principal: 300 })
    await api('DELETE', '/old/planned-loan/1', 409)
    assert.deepEqual(await rows('SELECT emi FROM financial_loan WHERE id=1'), [{ emi: 800 }])
  })

  await t.test('linked EMI terms cannot be changed through Expenses, notes and ordinary expenses still save', async () => {
    const path = '/old/expenses/3'
    for (const change of [{ amount: 1 }, { frequency: 'Yearly' }, { expiry: '2032-12-31' }])
      await api('PUT', path, 409, change)
    await api('DELETE', path, 409)
    await api('PUT', path, 200, { notes: 'Reviewed', amount: 800, frequency: 'Monthly' })
    assert.deepEqual(await rows('SELECT amount, notes FROM financial_expense WHERE loan_id=1'),
      [{ amount: 800, notes: 'Reviewed' }])
    await api('PUT', '/old/expense/1', 200, { amount: 850 })
    await api('PUT', '/new/loans/c-1', 200, { version: 3, expenseId: 1 })
    await api('PUT', path, 409, { notes: 'Stale' })
    await api('DELETE', '/old/expense/1', 409)
    await api('PUT', '/old/expense/1', 200, { notes: 'Manual' })
    assert.deepEqual(await rows('SELECT amount FROM financial_expense WHERE rai_manual'), [{ amount: 850 }])
  })

  await t.test('a failed delete rolls back the archive and repayment, a retry persists both together', async () => {
    await api('POST', '/old/loans', 201, terms)
    const { loans } = await api('GET', '/old/loans/10', 200)
    const seen = { row_version: loans.find(l => l.id === 2).row_version }
    await api('DELETE', '/old/loans/2', 409) // no version: an older app
    await db.exec(`CREATE FUNCTION stop_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic conflict' USING ERRCODE='40001'; END $$;
      CREATE TRIGGER stop_delete BEFORE DELETE ON financial_loan FOR EACH ROW EXECUTE FUNCTION stop_delete();`)
    await api('DELETE', '/old/loans/2', 409, seen)
    assert.equal(statements.at(-1), 'ROLLBACK')
    assert.deepEqual(await rows('SELECT amount FROM financial_expense WHERE loan_id=2'), [{ amount: 500 }])
    assert.deepEqual(await rows('SELECT * FROM deleted_items'), [])
    await db.exec('DROP TRIGGER stop_delete ON financial_loan')
    await api('DELETE', '/old/loan/2', 200, seen)
    assert.deepEqual(await rows('SELECT id FROM financial_expense WHERE loan_id=2'), [])
    const [archive] = await rows('SELECT payload FROM deleted_items')
    assert.equal(archive.payload._linkedExpenses[0].amount, 500)
    assert.equal(archive.payload.id, 2)
  })
})
