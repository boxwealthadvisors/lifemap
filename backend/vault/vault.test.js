import { Buffer } from 'node:buffer'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import express from 'express'
import sharp from 'sharp'
import { syntheticPool } from '../preview/database.js'
import { loanScope } from '../loans/access.js'
import { documentRouter } from './router.js'

test('Private document lifecycle on isolated Postgres', async (t) => {
  const pool = await syntheticPool()
  await pool.db.exec(`INSERT INTO "user"(id,admin_id) VALUES(1,4),(2,5);
 INSERT INTO financial_profile(id,user_id) VALUES(1,1),(2,2);
 INSERT INTO financial_loan(user_id,profile_id) VALUES(1,1),(2,2),(1,1)`)
  const app = express()
  app.use(express.json())
  app.use((req, res, next) => {
    req.user = { id: +req.get('X-Synthetic-User') }
    next()
  })
  app.use(
    '/loans/:id',
    loanScope(pool),
    documentRouter(pool, { local: true, keyHex: randomBytes(32).toString('hex') }),
  )
  app.use('/locked/:id', loanScope(pool), documentRouter(pool, { keyHex: '' }))
  const svr = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => svr.once('listening', resolve))
  t.after(async () => {
    svr.close()
    await pool.db.close()
  })
  const base = 'http://127.0.0.1:' + svr.address().port
  const send = (path = '', method = 'GET', data, user = 1, prefix = '/loans/c-1', headers = {}) =>
    fetch(base + prefix + path, {
      headers: { 'Content-Type': 'application/json', 'X-Synthetic-User': String(user), ...headers },
      method,
      body: Buffer.isBuffer(data) ? data : JSON.stringify(data),
    })
  const folder = async (label, parentId) =>
    (await send('', 'POST', { kind: 'folder', label, parentId })).json()
  const a = await folder('Statements'),
    b = await folder('2026', a.id)
  assert.ok(b.id)
  const edit = (entry, props) => send('/' + entry.id, 'PUT', { version: 1, ...props })
  assert.equal((await edit(a, { parentId: b.id })).status, 400)
  assert.equal((await edit(a, { deleted: true })).status, 400)
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } })
    .png()
    .toBuffer()
  const upload = (data, label = 'June.png') =>
    send('', 'POST', data, 1, '/loans/c-1', {
      'Content-Type': 'image/png',
      'X-File-Metadata': Buffer.from(JSON.stringify({ label, parentId: b.id })).toString('base64'),
    })
  const file = await (await upload(png)).json()
  assert.ok(file.id)
  const list = await (await send()).json()
  assert.equal(list.entries.length, 3)
  const path = '/' + file.id
  assert.deepEqual(
    await (await send(path)).bytes().then((x) => sharp(x).raw().toBuffer()),
    await sharp(png).raw().toBuffer(),
  )
  assert.equal((await send(path + '?download=1')).headers.get('Content-Disposition'), 'attachment')
  assert.equal((await send(path, 'GET', undefined, 2)).status, 404)
  assert.equal((await send(path, 'GET', undefined, 2, '/loans/c-2')).status, 404)
  assert.equal((await send(path, 'GET', undefined, 1, '/loans/c-3')).status, 404)
  assert.equal((await send('', 'GET', undefined, 1, '/locked/c-1')).status, 503)
  assert.equal((await upload(png, 'test.exe')).status, 400)
  assert.equal((await upload(Buffer.from('bad image'))).status, 400)
  assert.equal((await upload(Buffer.alloc(5242881))).status, 413)
  assert.equal((await edit(file, { label: 'July.png', parentId: a.id })).status, 200)
  assert.equal((await edit(file, { deleted: true })).status, 409)
  assert.equal((await edit(file, { version: 2, deleted: true })).status, 200)
  assert.equal((await send(path)).status, 404)
  assert.equal((await edit(file, { version: 3, deleted: false })).status, 200)
  assert.equal((await send(path)).status, 200)
  const bytes = Buffer.from((await pool.db.query('SELECT ciphertext FROM vault_content')).rows[0].ciphertext)
  assert.equal(bytes.includes(png.subarray(0, 8)), false)
})
