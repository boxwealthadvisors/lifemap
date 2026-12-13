import process from 'node:process'
import { Buffer } from 'node:buffer'
import express from 'express'
import { randomUUID, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { ownedLoan, inWorkspace, requireLoan as check, handleLoanError, audit } from '../loans/access.js'

const maxSize = 5 * 1024 * 1024
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const enc = 'aes-256-gcm'
function seal(key, data, context) {
  const iv = randomBytes(12),
    cipher = createCipheriv(enc, key, iv)
  cipher.setAAD(Buffer.from(context))
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted])
}
function open(key, value, context) {
  const cipher = createDecipheriv(enc, key, value.subarray(0, 12))
  cipher.setAAD(Buffer.from(context))
  cipher.setAuthTag(value.subarray(12, 28))
  return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()])
}
function label(value) {
  check(
    typeof value === 'string' &&
      value.trim().length > 0 &&
      value.length <= 150 &&
      !/[/\\<>:"|?*\p{Cc}\p{Cf}]/u.test(value) &&
      !/^\.+$/.test(value.trim()),
    'Enter a valid name.',
  )
  return value.trim()
}
function documentDate(value) {
  if (!value) return null
  check(
    typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
    'Check document date.',
  )
  return value
}
function extension(name, mime) {
  check(
    (mime === 'image/jpeg' && /\.jpe?g$/i.test(name)) || (mime === 'image/png' && /\.png$/i.test(name)),
    'Only PNG or JPEG images are enabled.',
  )
}
async function image(req, name) {
  const mime = req.get('Content-Type')
  extension(name, mime)
  check(
    Buffer.isBuffer(req.body) && req.body.length > 0 && req.body.length <= maxSize,
    'Choose a JPEG or PNG up to 5 MB.',
  )
  let data
  try {
    const { default: sharp } = await import('sharp')
    const img = sharp(req.body, { limitInputPixels: 20e6, failOn: 'warning' })
    const info = await img.metadata()
    if (info.format === mime.slice(6) && !(info.pages > 1)) {
      // Only the freshly encoded, single-frame pixels enter storage. Discard source metadata.
      const rotated = img.rotate()
      data = await (info.format === 'png' ? rotated.png() : rotated.jpeg({ quality: 94 })).toBuffer()
    }
  } catch {
    /* no decoder diagnostics to clients */
  }
  check(data && data.length <= maxSize, 'Invalid image or decoded file too large.')
  return { data, mime }
}
export function documentRouter(pool, { keyHex = process.env.LOAN_VAULT_KEY, local = false } = {}) {
  const router = express.Router({ mergeParams: true })
  const key = /^[a-f0-9]{64}$/i.test(keyHex || '') ? Buffer.from(keyHex, 'hex') : null
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
    if (!key || (!req.secure && !local))
      return res.status(503).json({ error: 'Private storage is disabled in this environment.' })
    next()
  })
  const run = (handler) => async (req, res) => {
    try {
      const s = req.loanScope,
        id = req.params.id,
        actor = s.role + '-' + s.actorId
      const result = await inWorkspace(pool, s, req.method !== 'GET', async (db) => {
        const loan = await ownedLoan(db, s.userId, id)
        check(loan && !loan.archived, 'Loan unavailable.', 404)
        const find = async (key) => {
          check(uuid.test(key), 'Invalid document ID.')
          const { rows } = await db.query(
            'SELECT e.*,c.mime FROM loan_vault_entry e LEFT JOIN vault_content c ON c.id=e.id WHERE owner_id=$1 AND loan_key=$2 AND e.id=$3',
            [s.userId, id, key],
          )
          check(rows[0], 'Document unavailable.', 404)
          return rows[0]
        }
        const parent = async (pid, child) => {
          let n = 0
          while (pid) {
            check(pid !== child && ++n <= 24, 'Invalid folder hierarchy.')
            const p = await find(pid)
            check(p.kind === 'folder' && !p.deleted_at, 'Select an active folder.')
            pid = p.parent_id
          }
        }
        const event = async (key, op) => {
          await db.query('INSERT INTO vault_event(entry_id,action,actor) VALUES($1,$2,$3)', [key, op, actor])
          await audit(db, s, 'document.' + op, { loanId: id, id: key })
        }
        return handler({ db, s, id, actor, req, find, parent, event })
      })
      if (result.data) {
        res.set({
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Content-Disposition': req.query.download === '1' ? 'attachment' : 'inline',
        })
        return res.type(result.mime).send(result.data)
      }
      res.json(result)
    } catch (err) {
      handleLoanError(err, res)
    }
  }
  router.get(
    '/',
    run(async ({ db, s, id }) => {
      const { rows } = await db.query(
        `SELECT e.id,e.label,e.kind,e.parent_id AS "parentId",e.version,e.category,e.actor,e.verified,
  e.document_date::text AS date,e.created_at AS "createdAt",e.updated_at AS "updatedAt",e.deleted_at IS NOT NULL AS deleted,
  c.mime,c.bytes FROM loan_vault_entry e LEFT JOIN vault_content c ON e.id=c.id WHERE e.owner_id=$1 AND e.loan_key=$2 ORDER BY e.created_at DESC`,
        [s.userId, id],
      )
      return { entries: rows }
    }),
  )
  router.get(
    '/:entry',
    run(async ({ db, s, id, req, find }) => {
      const file = await find(req.params.entry)
      check(!file.deleted_at && file.kind === 'file', 'Document unavailable.', 404)
      const { rows } = await db.query('SELECT ciphertext FROM vault_content WHERE id=$1', [file.id])
      return {
        mime: file.mime,
        data: open(key, Buffer.from(rows[0].ciphertext), [s.userId, id, file.id, file.mime].join('/')),
      }
    }),
  )
  router.post(
    '/',
    express.raw({ type: ['image/jpeg', 'image/png'], limit: maxSize, inflate: false }),
    run(async ({ db, s, id, req, actor, parent, event }) => {
      const file = Buffer.isBuffer(req.body)
      let meta = req.body
      if (file) {
        // Keep names, categories and dates out of URLs and access logs.
        try {
          meta = JSON.parse(Buffer.from(req.get('X-File-Metadata'), 'base64').toString('utf8'))
        } catch {
          check(false, 'Check file information.')
        }
        check(meta && typeof meta === 'object', 'Check file information.')
      }
      check(file || meta?.kind === 'folder', 'Check the upload type.')
      const name = label(meta.label),
        pid = meta.parentId || null,
        entry = randomUUID()
      await parent(pid, entry)
      const attachment = file ? await image(req, name) : null
      await db.query(
        `INSERT INTO loan_vault_entry(id,owner_id,loan_key,parent_id,kind,label,category,document_date,actor)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          entry,
          s.userId,
          id,
          pid,
          file ? 'file' : 'folder',
          name,
          meta.category ? label(meta.category) : null,
          documentDate(meta.date),
          actor,
        ],
      )
      if (attachment) {
        const { data, mime } = attachment
        await db.query('INSERT INTO vault_content(id,mime,bytes,ciphertext) VALUES ($1,$2,$3,$4)', [
          entry,
          mime,
          data.length,
          seal(key, data, [s.userId, id, entry, mime].join('/')),
        ])
      }
      await event(entry, 'create')
      return { id: entry }
    }),
  )
  router.put(
    '/:entry',
    run(async ({ db, s, id, req, find, parent, event }) => {
      const old = await find(req.params.entry),
        body = req.body
      check(old.version === body?.version, 'Document changed. Reload before editing.', 409)
      const name = label(body.label ?? old.label),
        pid = body.parentId === undefined ? old.parent_id : body.parentId || null
      const deleting = body.deleted === true,
        restoring = !!old.deleted_at && body.deleted === false
      check(!old.deleted_at || restoring, 'Restore before editing.')
      await parent(pid, old.id)
      if (old.kind === 'file') extension(name, old.mime)
      if (deleting && old.kind === 'folder') {
        const { rows } = await db.query(
          'SELECT 1 FROM loan_vault_entry WHERE owner_id=$1 AND loan_key=$2 AND parent_id=$3 AND deleted_at IS NULL LIMIT 1',
          [s.userId, id, old.id],
        )
        check(!rows.length, 'Empty the folder before removing it.')
      }
      const category =
        body.category === undefined ? old.category : body.category ? label(body.category) : null
      const date = body.date === undefined ? old.document_date : documentDate(body.date)
      check(body.verified === undefined || typeof body.verified === 'boolean', 'Check verification.')
      await db.query(
        `UPDATE loan_vault_entry SET label=$4,parent_id=$5,category=$6,document_date=$7,verified=$8,
    version=version+1, updated_at=now(),deleted_at=CASE WHEN $9 THEN now() ELSE NULL END
    WHERE owner_id=$1 AND loan_key=$2 AND id=$3`,
        [s.userId, id, old.id, name, pid, category, date, body.verified ?? old.verified, deleting],
      )
      await event(old.id, deleting ? 'remove' : restoring ? 'restore' : 'edit')
      return { id: old.id }
    }),
  )
  router.use((err, req, res, next) =>
    err?.type === 'entity.too.large'
      ? res.status(413).json({ error: 'Choose an image up to 5 MB.' })
      : next(err),
  )
  return router
}
