import crypto from 'node:crypto'
import { requireLoan } from '../loans/access.js'

// financial_profile keeps a saved total that may include wealth never listed as an asset, so
// "saved is more than listed" alone never proves an error. asset_total_event records each change in
// listed value and each write of the saved totals from now on, so a reduction that never reached the
// total can be replayed exactly. Anything older needs a person to confirm it.
const PAUSE_MS = 60_000 // Up to v0.4 the app wrote the asset first and the total moments later.
const MAX = 9_999_999_999_999
const KEYS = ['total', 'personal']
const money = v => Math.round((Number(v) || 0) * 100) / 100
const same = (a, b) => Math.abs(a - b) < 0.005
const samePair = (a, b) => KEYS.every(k => same(a[k], b[k]))
const savedOf = p => ({ total: money(p?.total_asset_gross_market_value), personal: money(p?.personal_asset_value) })

function startsLater(row) {
  const raw = row.start_date ?? row.custom_data?.startDate
  if (raw == null || raw === '') return false
  const text = String(raw)
  const day = /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null
  const at = day ?? (Number.isFinite(Date.parse(text)) ? new Date(text).toISOString().slice(0, 10) : null)
  return Boolean(at) && at > new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

// What one asset row adds to the listed totals. Matches splitAssets() in the web app.
export function listedValue(row) {
  if (!row || startsLater(row)) return { total: 0, personal: 0 }
  const value = money(row.current_value)
  return { total: value, personal: row.tag === 'Personal' ? value : 0 }
}

// How the plan reads the saved totals: per class, whichever is larger of saved and listed.
export function planTotals(saved, listed) {
  const personal = Math.max(saved.personal, listed.personal)
  const financial = Math.max(saved.total - personal, listed.total - listed.personal)
  return {
    total: money(financial + personal), financial: money(financial), personal: money(personal),
    unlisted: { financial: money(financial - (listed.total - listed.personal)), personal: money(personal - listed.personal) },
  }
}

export async function ledgerReady(db) {
  return Boolean((await db.query("SELECT to_regclass('asset_total_event')::text AS t")).rows[0]?.t)
}

export async function latestProfile(db, userId, lock = false) {
  return (await db.query(`SELECT * FROM financial_profile WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1 ${lock ? 'FOR UPDATE' : ''}`, [userId])).rows[0]
}

/**
 * True once anything shows that this plan's assets or total were ever saved. A total of 0 is then the answer, for example
 * after the last asset was removed, and not a blank waiting for a first figure.
 */
export async function totalsEstablished(db, userId) {
  const { rows } = await db.query(
    `SELECT EXISTS (SELECT 1 FROM assets WHERE user_id=$1)
       OR EXISTS (SELECT 1 FROM financial_profile WHERE user_id=$1 AND (total_asset_gross_market_value <> 0 OR personal_asset_value <> 0))
       OR EXISTS (SELECT 1 FROM deleted_items d WHERE d.entity_type='assets' AND d.payload->>'user_id'=$1::text) AS yes`, [userId])
  return rows[0].yes || (await ledgerReady(db) && (await db.query('SELECT 1 FROM asset_total_event WHERE user_id=$1 LIMIT 1', [userId])).rows.length > 0)
}

async function assetsOf(db, userId) {
  return (await db.query('SELECT to_jsonb(a) AS row FROM assets a WHERE user_id=$1 ORDER BY id', [userId])).rows.map(r => r.row)
}

function sumListed(rows) {
  return rows.map(listedValue).reduce((s, v) => ({ total: money(s.total + v.total), personal: money(s.personal + v.personal) }), { total: 0, personal: 0 })
}

async function addEvent(db, actor, profile, kind, { assetId = null, before, after, saved, listed, unlisted = {} }) {
  await db.query(
    `INSERT INTO asset_total_event (user_id, profile_id, kind, asset_id, total_before, personal_before, total_after, personal_after,
       saved_total, saved_personal, listed_total, listed_personal, unlisted_financial, unlisted_personal, actor_role, actor_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [actor.userId, profile.id, kind, assetId, before.total, before.personal, after.total, after.personal, saved.total, saved.personal,
      listed.total, listed.personal, unlisted.financial ?? null, unlisted.personal ?? null, actor.role, actor.actorId])
}

const eventsOf = async (db, userId) => (await db.query('SELECT * FROM asset_total_event WHERE user_id=$1 ORDER BY id', [userId])).rows.map(e => ({
  id: e.id, kind: e.kind, assetId: e.asset_id, profileId: e.profile_id, at: new Date(e.created_at).getTime(), role: e.actor_role,
  before: { total: money(e.total_before), personal: money(e.personal_before) },
  after: { total: money(e.total_after), personal: money(e.personal_after) },
  saved: { total: money(e.saved_total), personal: money(e.saved_personal) },
  listed: { total: money(e.listed_total), personal: money(e.listed_personal) },
  unlisted: { financial: money(e.unlisted_financial), personal: money(e.unlisted_personal) },
}))

/**
 * Move the saved totals with one asset change: `before` null for a new asset, `after` null for a removal.
 * Call inside the transaction that wrote the row, under the client's lock, so the two can never disagree.
 * A lowered value takes the same amount off the total. A raised one only counts once it passes what is already saved.
 */
export async function applyAssetChange(db, actor, before, after) {
  const was = listedValue(before)
  const now = listedValue(after)
  if (samePair(was, now)) return
  const profile = await latestProfile(db, actor.userId, true)
  if (!profile) return
  const saved = savedOf(profile)
  const listed = sumListed(await assetsOf(db, actor.userId))
  const next = Object.fromEntries(KEYS.map(k => [k, money(Math.max(saved[k] - Math.max(0, was[k] - now[k]), listed[k], 0))]))
  const recorded = await ledgerReady(db)
  if (recorded) await addEvent(db, actor, profile, 'asset', { assetId: (after ?? before).id, before: was, after: now, saved, listed })
  if (!samePair(saved, next)) {
    await db.query('UPDATE financial_profile SET total_asset_gross_market_value=$1, personal_asset_value=$2, updated_at=NOW() WHERE id=$3', [next.total, next.personal, profile.id])
  }
  if (recorded) await addEvent(db, actor, profile, 'total', { before: saved, after: next, saved: next, listed })
}

/** Record a write of the saved totals. An unchanged total matters only when it follows an asset change. */
export async function recordTotalWrite(db, actor, before, after) {
  if (!(await ledgerReady(db)) || (await latestProfile(db, actor.userId))?.id !== after.id) return
  const [from, to] = [savedOf(before), savedOf(after)]
  if (samePair(from, to)) {
    const last = (await db.query('SELECT kind FROM asset_total_event WHERE user_id=$1 ORDER BY id DESC LIMIT 1', [actor.userId])).rows[0]
    if (last?.kind !== 'asset') return
  }
  await addEvent(db, actor, after, 'total', { before: from, after: to, saved: to, listed: sumListed(await assetsOf(db, actor.userId)) })
}

/** What the saved totals should be, had every recorded reduction reached them. */
export function replay(events, listedNow) {
  let expected = null
  let saved = null
  let drop = { total: 0, personal: 0 }
  let openSince = null
  const start = at => { expected = { ...at }; saved = { ...at }; drop = { total: 0, personal: 0 }; openSince = null }
  const settle = (k, listed) => Math.max(expected[k] - Math.max(0, drop[k]), listed[k])
  for (const e of events) {
    if (e.kind === 'confirmed' || e.kind === 'corrected') { start(e.after); continue }
    const from = e.kind === 'asset' ? e.saved : e.before
    if (!saved || !samePair(saved, from)) start(from) // First record, or changed outside the API: no earlier evidence applies.
    if (e.kind === 'asset') {
      for (const k of KEYS) drop[k] += e.before[k] - e.after[k]
      openSince = e.at
    } else if (e.kind === 'restored') {
      // The row came back: `listed` holds its value here, and the total already includes it if it was never lowered.
      // A removal still waiting for its total is settled first, or it would be taken off again after the row is back.
      for (const k of KEYS) {
        const due = Math.max(0, expected[k] - Math.max(0, drop[k]))
        expected[k] = Math.min(due + e.listed[k], Math.max(e.after[k], due))
      }
      saved = { ...e.after }
      drop = { total: 0, personal: 0 }
      openSince = null
    } else {
      for (const k of KEYS) {
        const lowered = drop[k] > 0 && same(e.after[k], Math.max(0, e.before[k] - drop[k]))
        if (lowered) expected[k] = Math.max(0, expected[k] - drop[k])
        else if (same(e.after[k], Math.max(e.before[k], e.listed[k]))) expected[k] = settle(k, e.listed)
        else expected[k] = e.after[k] // Someone typed a new total. That is their figure, not an error.
      }
      saved = { ...e.after }
      drop = { total: 0, personal: 0 }
      openSince = null
    }
  }
  if (!expected) return null
  if (openSince != null) for (const k of KEYS) expected[k] = settle(k, listedNow)
  expected = { total: money(Math.max(expected.total, expected.personal)), personal: money(expected.personal) }
  return { expected, saved, openSince, missed: KEYS.some(k => expected[k] < saved[k] - 0.005) }
}

async function stateOf(db, userId, lock = false) {
  const profile = await latestProfile(db, userId, lock)
  const rows = await assetsOf(db, userId)
  const saved = savedOf(profile)
  const listed = sumListed(rows)
  const events = profile ? (await eventsOf(db, userId)).filter(e => e.profileId === profile.id) : []
  const basis = crypto.createHash('sha256').update(JSON.stringify([profile?.id, saved, rows.map(r => [r.id, listedValue(r)])])).digest('hex').slice(0, 32)
  return { profile, rows, saved, listed, events, basis, replayed: replay(events, listed) }
}

const settledBy = events => events.findLast(e => e.kind === 'confirmed' || e.kind === 'corrected')
const busy = s => s.replayed?.openSince != null && Date.now() - s.replayed.openSince < PAUSE_MS

async function describe(db, userId, s) {
  const plan = planTotals(s.saved, s.listed)
  const settled = settledBy(s.events)
  const view = {
    basis: s.basis, saved: s.saved, plan,
    listed: { ...s.listed, financial: money(s.listed.total - s.listed.personal) },
    confirmed: settled ? { at: new Date(settled.at).toISOString(), by: settled.role, unlisted: settled.unlisted } : null,
    removed: [], suggested: null,
  }
  const provable = s.replayed?.missed && samePair(s.replayed.saved, s.saved)
  if (provable && !busy(s)) return { ...view, status: 'recorded', suggested: planTotals(s.replayed.expected, s.listed) }
  if (plan.unlisted.financial + plan.unlisted.personal < 1) return { ...view, status: 'none' }
  if (settled && ['financial', 'personal'].every(k => plan.unlisted[k] <= settled.unlisted[k] + 0.005)) return { ...view, status: 'confirmed' }
  const { rows } = await db.query("SELECT to_jsonb(d) AS d FROM deleted_items d WHERE entity_type='assets' AND payload->>'user_id'=$1", [String(userId)])
  view.removed = rows.map(r => r.d)
    .filter(d => !d.restored_at && (!settled || !d.deleted_at || Date.parse(d.deleted_at + 'Z') > settled.at))
    .map(d => ({ name: d.payload.name || 'Asset', value: listedValue(d.payload).total, at: d.deleted_at || null }))
    .filter(d => d.value > 0).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 20)
  return { ...view, status: 'review' }
}

export async function reviewTotals(db, userId) {
  if (!(await ledgerReady(db))) return { status: 'unavailable' }
  return describe(db, userId, await stateOf(db, userId))
}

async function apply(db, scope, s, kind, target, unlisted) {
  const { rows } = await db.query(
    `UPDATE financial_profile SET total_asset_gross_market_value=$1, personal_asset_value=$2, updated_at=NOW()
     WHERE id=$3 AND user_id=$4 RETURNING *`, [target.total, target.personal, s.profile.id, scope.userId])
  requireLoan(rows.length, 'Financial profile not found', 404)
  await addEvent(db, scope, s.profile, kind, { before: s.saved, after: target, saved: target, listed: s.listed, unlisted })
  // Amounts stay in asset_total_event. activity_log is exported and archived, so it only says that this happened.
  await db.query(
    `INSERT INTO activity_log (actor_role, actor_id, action, target_type, target_id, team_admin_id, meta)
     VALUES ($1,$2,$3,'profile',$4,$5,$6::jsonb)`,
    [scope.role, scope.actorId, 'asset_total_' + kind, s.profile.id, scope.adminId, JSON.stringify({ clientId: scope.userId, by: scope.role })])
  return describe(db, scope.userId, await stateOf(db, scope.userId))
}

async function lockedState(db, scope) {
  requireLoan(await ledgerReady(db), 'Checking the asset total is not available yet.', 503)
  const s = await stateOf(db, scope.userId, true)
  requireLoan(s.profile, 'Financial profile not found', 404)
  return s
}
const CHANGED = 'The plan changed since you opened this. Check the new figures and try again.'
const SAVING = 'An asset change is still being saved. Try again in a minute.'

/** A person states how much of the total is not listed as an asset. Runs under the client's row lock. */
export async function confirmTotals(db, scope, { basis, financial, personal }) {
  for (const v of [financial, personal]) requireLoan(typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX, 'Enter an amount of zero or more.')
  const unlisted = { financial: money(financial), personal: money(personal) }
  const s = await lockedState(db, scope)
  const target = { total: money(s.listed.total + unlisted.financial + unlisted.personal), personal: money(s.listed.personal + unlisted.personal) }
  requireLoan(target.total <= MAX, 'That total is too large to save.')
  const last = s.events.at(-1)
  // The same answer again (a double tap, or a retry after a lost reply) changes nothing.
  if (last?.kind === 'confirmed' && samePair(s.saved, target) && same(last.unlisted.financial, unlisted.financial) && same(last.unlisted.personal, unlisted.personal))
    return describe(db, scope.userId, s)
  requireLoan(s.basis === basis, CHANGED, 409)
  requireLoan(!busy(s), SAVING, 409)
  return apply(db, scope, s, 'confirmed', target, unlisted)
}

/** Apply reductions the records prove were missed. */
export async function correctTotals(db, scope, { basis }) {
  const s = await lockedState(db, scope)
  if (s.events.at(-1)?.kind === 'corrected' && samePair(s.saved, s.events.at(-1).after)) return describe(db, scope.userId, s)
  requireLoan(s.basis === basis, CHANGED, 409)
  const view = await describe(db, scope.userId, s)
  requireLoan(view.status === 'recorded', CHANGED, 409)
  return apply(db, scope, s, 'corrected', { total: view.suggested.total, personal: view.suggested.personal }, view.suggested.unlisted)
}

/** After a deleted asset is put back: return its value to the total, but only if its removal had lowered it. */
export async function restoreAssetTotal(db, actor, row) {
  if (!(await ledgerReady(db))) return
  const profile = await latestProfile(db, actor.userId, true)
  if (!profile) return
  const events = (await eventsOf(db, actor.userId)).filter(e => e.profileId === profile.id)
  const removedAt = events.findLastIndex(e => e.kind === 'asset' && e.assetId === row.id)
  const value = listedValue(row)
  if (removedAt < 0 || !value.total) return
  const saved = savedOf(profile)
  const all = await assetsOf(db, actor.userId)
  const before = replay(events, sumListed(all.filter(a => a.id !== row.id)))
  const lowered = before && !before.missed && samePair(before.saved, saved)
  const after = lowered ? { total: money(saved.total + value.total), personal: money(saved.personal + value.personal) } : saved
  if (lowered) await db.query('UPDATE financial_profile SET total_asset_gross_market_value=$1, personal_asset_value=$2, updated_at=NOW() WHERE id=$3', [after.total, after.personal, profile.id])
  await addEvent(db, actor, profile, 'restored', { assetId: row.id, before: saved, after, saved: after, listed: value })
}
