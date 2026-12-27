import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { classifyExpense } from '../lib/expenseClassification.js';

test('suggestions stay local by default and only send unrecognized descriptions with explicit opt-in', async () => {
  const calls = [];
  const send = async (url, options) => {
    calls.push({ url: String(url), ...options });
    return { ok: true, json: async () => ({ category: 'Education', extra: 'not returned' }) };
  };
  const settings = {
    CLASSIFIER_SERVICE_URL: 'https://classifier.invalid',
    CLASSIFIER_SERVICE_TOKEN: 'a'.repeat(32),
    OPENAI_API_KEY: 'test-only',
  };
  assert.equal((await classifyExpense('Bus fare', settings, send)).category, 'Transport & fuel');
  assert.equal((await classifyExpense('Chess lessons', settings, send)).category, 'Other');
  settings.ENABLE_EXTERNAL_CLASSIFICATION = 'true';
  for (const text of ['Electricity bill', 'Example 1234', 'sample@bank', 'https://example.invalid'])
    await classifyExpense(text, settings, send);
  for (const override of [{ CLASSIFIER_SERVICE_TOKEN: '' }, { CLASSIFIER_SERVICE_URL: 'http://classifier.invalid' }])
    await classifyExpense('Chess lessons', { ...settings, ...override }, send);
  assert.equal(calls.length, 0);
  assert.deepEqual(await classifyExpense('Chess lessons', settings, send),
    { category: 'Education', subcategory: 'Chess lessons' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://classifier.invalid/classify');
  assert.equal(calls[0].headers.Authorization, 'Bearer ' + settings.CLASSIFIER_SERVICE_TOKEN);
  assert.equal(calls[0].redirect, 'error');
  assert.deepEqual(JSON.parse(calls[0].body), { description: 'Chess lessons' });
  const direct = async (url, options) => {
    calls.push({ url: String(url), ...options });
    const message = { content: JSON.stringify({ category: 'Education' }) };
    return { ok: true, json: async () => ({ choices: [{ message }] }) };
  };
  const directEnv = { ENABLE_EXTERNAL_CLASSIFICATION: 'true', OPENAI_API_KEY: 'test-only' };
  assert.equal((await classifyExpense('Chess lessons', directEnv, direct)).category, 'Education');
  assert.equal(calls[1].redirect, 'error');
  assert.equal(JSON.parse(calls[1].body).store, false);
  assert.deepEqual(JSON.parse(JSON.parse(calls[1].body).messages[1].content), { description: 'Chess lessons' });
  const untrusted = async () => ({ ok: true, json: async () => ({ category: 'Unrecognized value' }) });
  assert.equal((await classifyExpense('Chess lessons', settings, untrusted)).category, 'Other');
});

test('financial routes keep plan writes, profile links, deletes and logs scoped to the active client', async t => {
  const original = process.env.ENABLE_EXTERNAL_CLASSIFICATION;
  process.env.ENABLE_EXTERNAL_CLASSIFICATION = 'false';
  t.after(() => {
    if (original == null) delete process.env.ENABLE_EXTERNAL_CLASSIFICATION;
    else process.env.ENABLE_EXTERNAL_CLASSIFICATION = original;
  });
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(new URL('../loans/fixture.sql', import.meta.url), 'utf8'));
  await db.exec(`
    CREATE TABLE deleted_items (entity_type text, entity_id int, payload jsonb, deleted_by_role text,
      deleted_by_id int, reason text, purge_after timestamp);
    CREATE TABLE user_tags (id serial primary key, user_id int, tag_name text, tag_order int);
    ALTER TABLE financial_goal ADD COLUMN profile_id int, ADD COLUMN term text, ADD COLUMN on_track boolean,
      ADD COLUMN updated_at timestamp, ADD COLUMN custom_data jsonb;
    ALTER TABLE assets ADD COLUMN profile_id int, ADD COLUMN updated_at timestamp;
    ALTER TABLE financial_expense ADD COLUMN personal_inflation numeric;
    ALTER TABLE financial_insurance ADD COLUMN premium numeric, ADD COLUMN frequency text, ADD COLUMN created_at timestamp;
    INSERT INTO "user"(id,admin_id) VALUES (10,1),(11,2);
    INSERT INTO financial_profile(user_id) VALUES (10),(11);
    INSERT INTO financial_insurance(user_id,policy_type,frequency) VALUES (10,'Sample','Monthly'), (11,'Sample','Monthly');
    INSERT INTO financial_expense(user_id,profile_id,amount,insurance_id) VALUES (10,1,200,1),(11,2,300,1);
  `);
  const pool = { query: db.query.bind(db), async connect() { return { query: pool.query, release() {} }; } };
  globalThis.__testFinancialDb = pool;
  const hooks = registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier === '../config/database.js')
        return { url: 'data:text/javascript,export default globalThis.__testFinancialDb', shortCircuit: true };
      if (specifier === 'pg') throw Error('External database disabled in tests.');
      return next(specifier, ctx);
    },
  });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: 10 }; next(); });
  try {
    const { default: financial } = await import('./financial.js');
    app.use(financial);
  } finally {
    hooks.deregister();
    delete globalThis.__testFinancialDb;
  }
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function api(method, path, expected, body) {
    const result = await fetch('http://127.0.0.1:' + server.address().port + path, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(result.status, expected, method + ' ' + path);
    assert.match(result.headers.get('Cache-Control'), /no-store/);
    return result.json();
  }
  const rows = async sql => (await db.query(sql)).rows;
  const logs = [];
  for (const method of ['log', 'warn', 'error'])
    t.mock.method(console, method, (...args) => logs.push(args.join(' ')));

  const name = 'private-fixture';
  for (const [route, body] of [
    ['/goals', { name }], ['/expenses', { description: name }], ['/assets', { name, tag: 'Investment' }],
  ]) {
    await api('POST', route, 403, { ...body, profile_id: 2 });
    await api('POST', route, 403, { ...body, profileId: 2 });
    await api('POST', route, 400, { ...body, profile_id: 1, profileId: 2 });
    await api('POST', route, 403, { ...body, user_id: 11 });
    await api('GET', route + '/11', 403);
  }
  assert.deepEqual(await rows('SELECT * FROM user_tags'), []);
  const { goal } = await api('POST', '/goal', 201, { name, profile_id: 1 });
  assert.equal(goal.profile_id, 1);
  const { asset } = await api('POST', '/assets', 201, { name, tag: 'Investment' });
  assert.equal(asset.profile_id, 1);
  const { expense } = await api('POST', '/expenses', 201, { description: name, profileId: 1 });
  assert.equal(expense.profile_id, 1);
  const updated = await api('PUT', '/goals/' + goal.id, 200, { name, profile_id: 2, custom_data: { name } });
  assert.equal(updated.goal.profile_id, 1);
  await api('PUT', '/asset/' + asset.id, 200, { name, custom_data: { name } });
  await api('PUT', '/profile/2', 404, { age: 48 });
  await api('PUT', '/insurance/2', 404, { premium: 30 });
  await api('PUT', '/insurance/1', 200, { premium: 40 });
  assert.deepEqual(await rows('SELECT amount FROM financial_expense WHERE insurance_id=1 ORDER BY id'),
    [{ amount: 40 }, { amount: 300 }]);
  await api('DELETE', '/insurance/2', 404);
  await api('DELETE', '/insurance/1', 409); // an older app that does not say which version it saw
  const [policy] = (await api('GET', '/insurance/10', 200)).insurance;
  await api('DELETE', '/insurance/1', 200, { row_version: policy.row_version });
  assert.deepEqual(await rows('SELECT user_id FROM financial_expense WHERE insurance_id=1'), [{ user_id: 11 }]);
  assert.deepEqual(await rows('SELECT entity_id FROM deleted_items'), [{ entity_id: 1 }]);
  await api('POST', '/expense/classify', 403, { description: name, user_id: 11 });
  const errors = await api('POST', '/expense/classify', 400, { description: name.repeat(40) });
  assert.ok(!JSON.stringify(errors).includes(name));
  const classified = await api('POST', '/expense/classify', 200, { description: 'School fees', user_id: 10 });
  assert.equal(classified.category, 'Education');
  await db.exec("ALTER TABLE financial_goal ADD CONSTRAINT fixture CHECK (name <> 'private-fixture-failure')");
  const failed = await api('PUT', '/goal/' + goal.id, 500, { name: name + '-failure' });
  assert.deepEqual(failed, { error: 'Internal server error' });
  assert.ok(!logs.join(' ').includes(name));

  process.env.ENABLE_EXTERNAL_CLASSIFICATION = 'true';
  // A recognized category never needs an external service.
  for (let i = 0; i < 30; i++)
    await api('POST', '/expense/classify', 200, { description: 'School fees' });
  await api('POST', '/expense/classify', 429, { description: 'School fees' });
});
