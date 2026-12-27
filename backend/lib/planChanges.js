import crypto from 'node:crypto'
import { LoanError, requireLoan } from '../loans/access.js'
import { softDeleteRegisterRow } from './security.js'
import { frequencyName, paymentsPerYear } from '../../shared/finance/planLoan.js'
import { applyAssetChange, latestProfile, recordTotalWrite } from './assetTotals.js'

// One save from the app: the rows the person added, edited or removed and the profile fields they changed, each with
// the version they were looking at. Everything is checked first and then written in one transaction under the client's
// row lock, so a save applies completely, exactly once, or not at all. Rows the app does not mention are never touched.

export const OUTDATED = 'This copy of LifeMap is out of date, so nothing was saved. Reload the page or install the latest app, then try again.'
const conflict = (message, details) => Object.assign(new LoanError(409, message), { details })
export const outdated = () => conflict(OUTDATED, { code: 'OUTDATED_APP' })

/** SQL for the version of a row: a digest of everything saved in it. Needs no new column. */
export const versionOf = alias => `md5((to_jsonb(${alias}) - 'updated_at' - 'created_at')::text)`

const stable = v => Array.isArray(v) ? `[${v.map(stable).join()}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join()}}` : JSON.stringify(v ?? null)
const digest = v => crypto.createHash('sha256').update(stable(v)).digest('hex')
const isObject = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

const BAD = Symbol('bad')
const text = (max, required) => v => {
  if (v === null && !required) return null
  if (typeof v !== 'string') return BAD
  const clean = v.trim()
  return clean.length > max || (required && !clean) ? BAD : clean
}
const number = (min, max, whole) => v => v === null ? null
  : typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max && (!whole || Number.isInteger(v)) ? v : BAD
const money = number(0, 9_999_999_999_999)
// Stored as a fraction: 0.06 is 6%. Two decimals of a percent is what every such column can hold. See shared/finance/rates.js.
const fraction = (min = -1) => v => v === null || (number(min, 1)(v) !== BAD && Math.abs(v * 1e4 - Math.round(v * 1e4)) < 1e-6) ? v : BAD
const age = number(0, 120, true)
const year = number(1900, 2200, true)
const date = v => v === null ? null : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) ? v : BAD
const patch = v => isObject(v) && JSON.stringify(v).length < 50_000 ? v : BAD
const FREQUENCIES = ['Monthly', 'Quarterly', 'Yearly', 'Annually', 'Annual', 'Half-yearly', 'Semi-Annually', 'Weekly', 'Fortnightly', 'Daily', 'One-time']
const frequency = v => FREQUENCIES.includes(v) ? v : BAD
const FRACTIONS = new Set(['expected_return', 'growth_rate', 'personal_inflation', 'income_growth_rate', 'asset_growth_rate', 'inflation_rate', 'equity_growth_rate', 'debt_growth_rate'])

const REGISTERS = {
  assets: { table: 'assets', log: 'asset', fields: {
    name: text(255, true), tag: text(100, true), current_value: money, category: text(255), sip_amount: money, sip_frequency: text(40),
    sip_expiry_date: date, expected_return: fraction(), start_date: date, maturity_date: date, maturity_value: money, income_amount: money,
    income_start_date: date, income_end_date: date, notes: text(5000), custom_data: patch } },
  work: { table: 'work_assets', log: 'work_asset', fields: {
    stream: text(255, true), amount: money, growth_rate: fraction(), end_age: age, notes: text(5000), color: text(40) } },
  goals: { table: 'financial_goal', log: 'goal', defaults: { term: 'LT', on_track: false }, fields: {
    name: text(255, true), target_amount: money, target_year: year, target_age: age, category: text(100), flexibility: text(40),
    span_years: number(0, 100, true), inflation_pct: number(0, 100), notes: text(5000), custom_data: patch } },
  loans: { table: 'financial_loan', log: 'loan', fields: {
    lender: text(255), name: text(255), type: text(255), principal_outstanding: money, rate: number(0, 100), emi: money, frequency,
    end_date: date, notes: text(5000) } },
  planned: { table: 'planned_loan', log: 'planned_loan', fields: {
    lender: text(255), name: text(255), type: text(255), principal: money, rate: number(0, 100), emi: money, frequency,
    start_year: year, notes: text(5000) } },
  expenses: { table: 'financial_expense', log: 'expense', fields: {
    description: text(255), category: text(255), subcategory: text(255), amount: money, frequency, personal_inflation: fraction(),
    need_type: text(100), tag_for: text(100), payment_from: text(255), start_age: age, end_age: age, notes: text(5000) } },
  insurance: { table: 'financial_insurance', log: 'insurance', fields: {
    policy_type: text(100, true), cover: money, premium: money, frequency, provider: text(255), policy_number: text(100),
    start_date: date, end_date: date, notes: text(5000) } },
  // Family members live in one JSON list on the profile. Each is versioned on its own, so two people can edit different members.
  household: { log: 'profile', fields: {
    n: text(255, true), rel: text(60), age: number(0, 120), income: money, g: number(-100, 100), gSet: v => typeof v === 'boolean' ? v : BAD, workTill: number(0, 120) } },
}
const PROFILE = {
  age: number(16, 100, true), current_annual_gross_income: money, work_tenure_years: number(0, 80, true), lifespan_years: number(40, 120, true),
  income_growth_rate: fraction(0), asset_growth_rate: fraction(0), inflation_rate: fraction(0), equity_growth_rate: fraction(0), debt_growth_rate: fraction(0),
  total_asset_gross_market_value: money, personal_asset_value: money,
}
const TOTALS = ['total_asset_gross_market_value', 'personal_asset_value']
// An EMI or premium belongs to its loan or policy. The expense register may only annotate it.
const LINKED_EXPENSE_FIELDS = new Set(['notes', 'payment_from', 'personal_inflation', 'start_age', 'end_age'])

export const parseHousehold = raw => {
  let list = raw
  if (typeof list === 'string') try { list = JSON.parse(list) } catch { return [] }
  return Array.isArray(list) ? list : []
}
export const householdVersions = raw => parseHousehold(raw).map(m => digest(m).slice(0, 32))
const memberId = (m, i) => String(m?.id || `hh-${i}`)

const blank = v => v === null || v === undefined || v === ''
function same(a, b) {
  if (blank(a) || blank(b)) return blank(a) && blank(b)
  if (isObject(a) || Array.isArray(a)) return stable(a) === stable(b)
  if (typeof a === 'number' || typeof b === 'number') return Math.abs(Number(a) - Number(b)) < 1e-6
  return String(a) === String(b)
}
// What an edit would change that is not already saved that way.
function differences(row, values) {
  return Object.entries(values).flatMap(([field, yours]) => {
    if (field === 'custom_data') return Object.entries(yours).filter(([k, v]) => !same(row.custom_data?.[k], v)).map(() => ({ field, yours: null, theirs: null })).slice(0, 1)
    return same(row[field], yours) ? [] : [{ field, yours, theirs: row[field] ?? null }]
  })
}

function check(fields, values) {
  requireLoan(isObject(values), 'Expected a record.')
  return Object.fromEntries(Object.entries(values).map(([key, value]) => {
    requireLoan(Object.hasOwn(fields, key), 'This field cannot be saved here.')
    const clean = fields[key](value)
    requireLoan(clean !== BAD, `Check the ${key.replaceAll('_', ' ')} and try again.`)
    return [key, clean]
  }))
}

function parse(body) {
  const { key, changes = [], profile } = body
  requireLoan(typeof key === 'string' && /^[\w-]{16,64}$/.test(key), 'This save is missing its reference.')
  requireLoan(Array.isArray(changes) && changes.length <= 200, 'Too many changes in one save.')
  const seen = new Set()
  const parsed = changes.map(c => {
    requireLoan(isObject(c) && Object.hasOwn(REGISTERS, c.register) && ['add', 'edit', 'remove'].includes(c.op), 'Unknown change.')
    const register = REGISTERS[c.register]
    const change = { register: c.register, op: c.op, ...register, values: c.op === 'remove' ? {} : check(register.fields, c.values) }
    if (c.op === 'add') {
      const missing = Object.entries(register.fields).find(([k, v]) => v(null) === BAD && k !== 'custom_data' && k !== 'frequency' && change.values[k] === undefined)
      requireLoan(!missing, `Enter the ${missing?.[0].replaceAll('_', ' ')}.`)
      return change
    }
    requireLoan(typeof c.version === 'string' && c.version.length <= 64, 'This change does not say which version it was made from.')
    requireLoan(register.table ? /^[1-9]\d{0,9}$/.test(c.id) && Number(c.id) <= 2147483647 : typeof c.id === 'string', 'Invalid record ID.')
    requireLoan(!seen.has(c.register + c.id), 'A record appears twice in this save.')
    seen.add(c.register + c.id)
    return { ...change, id: register.table ? Number(c.id) : c.id, version: c.version }
  })
  const values = profile ? check(PROFILE, profile.values) : {}
  for (const field of Object.keys(values)) {
    requireLoan(isObject(profile.expected) && Object.hasOwn(profile.expected, field), 'This change does not say which version it was made from.')
    requireLoan(values[field] !== null, `Check the ${field.replaceAll('_', ' ')} and try again.`)
  }
  requireLoan(parsed.length || Object.keys(values).length, 'Nothing to save.')
  // Up to v0.5 the app sent 0.5% as 0.5, which here means 50%. Without this mark a rate could be either, so it is refused.
  if (body.format !== 6 && [values, ...parsed.map(c => c.values)].some(v => Object.keys(v).some(k => FRACTIONS.has(k)))) throw outdated()
  return { key, changes: parsed, profile: { values, expected: profile?.expected ?? {} } }
}

/** Refuse rows owned by the newer Loans register, which has its own versions. */
export async function lockLegacyRow(db, userId, table, id, { remove, values = {} }) {
  const row = (await db.query(`SELECT to_jsonb(r) AS row FROM ${table} r WHERE id=$1 AND user_id=$2 FOR UPDATE`, [id, userId])).rows[0]?.row
  requireLoan(row, 'Record unavailable.', 403)
  if (table === 'financial_expense') {
    requireLoan(!row.rai_inactive, 'This repayment is inactive. Reload your expenses.', 409)
    if (row.rai_generated || row.rai_manual) {
      // The expense screen may annotate repayments but must not overwrite their cash flow.
      const { amount, frequency: often, expiry } = values
      requireLoan(!remove && (amount === undefined || Number(amount) === Number(row.amount)) && (often === undefined || often === row.frequency) &&
        (expiry === undefined || expiry === row.expiry), 'Manage this repayment in Loans.', 409)
    }
  } else {
    requireLoan(!row.rai_archived && !Object.keys(row.rai_fields || {}).length &&
      (!row.rai_status || row.rai_status === (table === 'planned_loan' ? 'planned' : 'current')),
    'Open this loan in the updated Loans register.', 409)
  }
  return row
}

// Don't expose a new legacy loan until its EMI is saved. Otherwise a concurrent
// register edit could generate a repayment just before the legacy insert.
export async function syncLegacyRepayment(db, loan) {
  const { user_id, profile_id, id, emi, end_date, lender, principal_outstanding: owed } = loan
  const often = paymentsPerYear(loan.frequency) ? frequencyName(loan.frequency) ?? 'Monthly' : null
  if (!Number(emi) || !often || (owed != null && Number(owed) === 0)) {
    await db.query('DELETE FROM financial_expense WHERE user_id=$1 AND loan_id=$2', [user_id, id])
    return
  }
  const values = [user_id, id, `Loan EMI - ${lender || 'Loan'}`.slice(0, 255), emi, end_date ?? null, often]
  const result = await db.query(
    `UPDATE financial_expense SET description=$3, amount=$4, expiry=$5, frequency=$6, updated_at=now()
     WHERE user_id=$1 AND loan_id=$2 RETURNING id`, values)
  if (!result.rows.length && profile_id) {
    await db.query(
      `INSERT INTO financial_expense
       (user_id, loan_id, description, amount, expiry, frequency, profile_id, category, subcategory)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'Debt', 'Loan EMI')`, [...values, profile_id])
  }
}

/** Keep a policy's premium in the expense register, in the same transaction as the policy. */
export async function syncPremium(db, policy) {
  // Some databases predate the link between an expense and its policy. There the policy is saved without a premium line,
  // as it always was. (Checked first: a failed statement would undo the whole save.)
  const linked = await db.query("SELECT 1 FROM pg_attribute WHERE attrelid='financial_expense'::regclass AND attname='insurance_id' AND NOT attisdropped")
  if (!linked.rows.length) return
  const { id, user_id, profile_id, premium, policy_type, end_date } = policy
  if (!(Number(premium) > 0)) {
    await db.query('DELETE FROM financial_expense WHERE insurance_id=$1 AND user_id=$2', [id, user_id])
    return
  }
  const values = [id, user_id, Number(premium) * (paymentsPerYear(policy.frequency || 'Yearly') || 1) / 12, end_date || null, `Insurance Premium - ${policy_type || 'Insurance'}`]
  const { rows } = await db.query(
    "UPDATE financial_expense SET amount=$3, expiry=$4, description=$5, frequency='Monthly', updated_at=now() WHERE insurance_id=$1 AND user_id=$2 RETURNING id", values)
  const profile = profile_id ?? (await latestProfile(db, user_id))?.id
  if (!rows.length && profile) {
    await db.query(
      `INSERT INTO financial_expense (insurance_id, user_id, amount, expiry, description, profile_id, frequency, category, subcategory)
       VALUES ($1,$2,$3,$4,$5,$6,'Monthly','Insurance','Premium')`, [...values, profile])
  }
}

/** Remember the purpose for suggestions. Never worth failing an asset save, so it cannot abort the transaction. */
export async function ensureAssetTag(db, userId, tag) {
  if (!tag) return
  await db.query('SAVEPOINT tag')
  try {
    // The caller holds the client's lock, so checking first is enough. A constraint that still refuses the tag is reported
    // instead of being skipped: some databases were created allowing one tag per person. See ensure-lifemap-mockup-schema.js.
    const any = (await db.query('SELECT 1 FROM user_tags WHERE user_id=$1 LIMIT 1', [userId])).rows.length
    // Written before the defaults exist, a single tag would hide them from the tag list.
    const names = any ? [tag] : [...new Set(['Investment', 'Personal', 'Emergency', 'Retirement', tag])]
    await db.query(
      `INSERT INTO user_tags (user_id, tag_name, tag_order)
       SELECT $1::int, t.name, ((SELECT COALESCE(max(o.tag_order) + 1, 0) FROM user_tags o WHERE o.user_id = $1::int) + t.n - 1)::int FROM unnest($2::varchar[]) WITH ORDINALITY AS t(name, n)
       WHERE NOT EXISTS (SELECT 1 FROM user_tags u WHERE u.user_id = $1::int AND u.tag_name = t.name)`, [userId, names])
    await db.query('RELEASE SAVEPOINT tag')
  } catch (error) {
    await db.query('ROLLBACK TO SAVEPOINT tag')
    console.warn('Asset tag not saved:', error.code || 'ERROR')
  }
}

const LINKS = {
  assets: { other: 'financial_goal', mine: 'goalEarmarks', theirs: 'linkedAssets', otherId: 'goalId', id: 'assetId', name: 'assetName' },
  goals: { other: 'assets', mine: 'linkedAssets', theirs: 'goalEarmarks', otherId: 'assetId', id: 'goalId', name: 'goalName' },
}
const INCOMES = { mine: 'linkedIncomes', otherId: 'incomeId', name: 'incomeName' }
const entries = list => Array.isArray(list) ? list.filter(isObject) : []
const total = list => entries(list).reduce((s, e) => s + (Number(e.percent) > 0 ? Number(e.percent) : 0), 0)
const OVER = 100 + 1e-6
/** The saved extras as an object. Anything else an old import left there is kept beside the new values, never lost. */
const extras = column => `CASE COALESCE(jsonb_typeof(${column}::jsonb), 'null') WHEN 'object' THEN ${column}::jsonb WHEN 'null' THEN '{}'::jsonb ELSE jsonb_build_object('unreadable', ${column}::jsonb) END`
export const mergeExtras = (column, param) => `${extras(column)} || ${param}::jsonb`

/**
 * Check the links between assets, goals and incomes in `data` before anything is written, and return them in one shape.
 * A list that is the same as the saved one is left alone, so an old mistake never blocks an unrelated edit.
 */
export async function checkLinks(db, userId, register, data, before = null) {
  if (!LINKS[register] || !isObject(data)) return data
  const out = { ...data }
  for (const L of register === 'goals' ? [LINKS.goals, INCOMES] : [LINKS.assets]) {
    const list = data[L.mine]
    if (list === undefined || (before && stable(list) === stable(before.custom_data?.[L.mine]))) continue
    requireLoan(Array.isArray(list) && list.length <= 200 && list.every(isObject), 'The linked goals or assets are not in a form LifeMap can save.')
    const seen = new Set()
    const clean = list.map(e => {
      const id = e[L.otherId]
      const valid = L === INCOMES ? /^(salary|hh-[\w-]{1,60}|[1-9]\d{0,9})$/.test(String(id)) : ['string', 'number'].includes(typeof id) && /^[1-9]\d{0,9}$/.test(String(id)) && Number(id) <= 2147483647
      requireLoan(valid, 'A linked record has an invalid ID.')
      requireLoan(!seen.has(String(id)), 'The same record is linked twice.')
      seen.add(String(id))
      requireLoan(typeof e.percent === 'number' && Number.isFinite(e.percent) && e.percent > 0 && e.percent <= 100, 'Each linked percentage must be above 0 and no more than 100.')
      requireLoan(e[L.name] == null || (typeof e[L.name] === 'string' && e[L.name].length <= 255), 'A linked record has an invalid name.')
      return { [L.otherId]: /^\d+$/.test(String(id)) ? Number(id) : id, [L.name]: e[L.name] ?? '', percent: e.percent }
    })
    if (L === INCOMES) {
      const own = clean.map(e => e.incomeId).filter(Number.isInteger)
      const { rows } = await db.query('SELECT id FROM work_assets WHERE user_id=$1 AND id = ANY($2::int[])', [userId, own])
      const people = clean.some(e => /^hh-/.test(e.incomeId)) ? parseHousehold((await latestProfile(db, userId))?.household).map(memberId) : []
      requireLoan(rows.length === own.length && clean.every(e => !/^hh-/.test(e.incomeId) || people.includes(e.incomeId)), 'A linked income is unavailable.')
      const others = (await db.query('SELECT custom_data AS data FROM financial_goal WHERE user_id=$1 AND id IS DISTINCT FROM $2 FOR UPDATE', [userId, before?.id ?? null])).rows
      for (const e of clean) {
        const used = total(others.flatMap(o => entries(o.data?.linkedIncomes)).filter(x => String(x.incomeId) === String(e.incomeId)))
        const was = entries(before?.custom_data?.linkedIncomes).find(x => String(x.incomeId) === String(e.incomeId))
        requireLoan(used + e.percent <= OVER || e.percent <= Number(was?.percent), 'That would set aside more than 100% of one income across your goals.')
      }
    } else {
      const { rows } = await db.query(`SELECT id, name, to_jsonb(t)->>'tag' AS tag FROM ${L.other} t WHERE user_id=$1 AND id = ANY($2::int[]) FOR UPDATE`, [userId, clean.map(e => e[L.otherId])])
      requireLoan(rows.length === clean.length, 'A linked record is unavailable.')
      requireLoan(rows.every(r => r.tag !== 'Personal'), 'A personal item cannot be set aside for a goal.')
      for (const e of clean) e[L.name] = rows.find(r => r.id === e[L.otherId]).name ?? ''
      if (register === 'assets') requireLoan(total(clean) <= OVER, 'That would set aside more than 100% of this asset for goals.')
    }
    out[L.mine] = clean
  }
  return out
}

/**
 * Assets and goals each hold a copy of the link between them. Update only the entries that name this row. When a goal would
 * take an asset past 100%, the save is refused; with `restoring` that link is left out and its asset's id is returned.
 */
export async function mirrorLinks(db, userId, register, row, after, restoring = false) {
  const L = LINKS[register]
  if (!L) return []
  const raw = after?.custom_data?.[L.mine]
  // An unreadable list says nothing about the links the other side still holds, so those only follow a new name.
  const unreadable = Boolean(after) && raw != null && !Array.isArray(raw)
  const mine = after && after.tag !== 'Personal' ? entries(raw) : []
  const dropped = []
  const { rows } = await db.query(`SELECT t.id, to_jsonb(t)->'custom_data' AS data FROM ${L.other} t WHERE user_id=$1 ORDER BY id FOR UPDATE`, [userId])
  for (const other of rows) {
    const list = Array.isArray(other.data?.[L.theirs]) ? other.data[L.theirs] : []
    const at = list.findIndex(e => String(e?.[L.id]) === String(row.id))
    const link = unreadable && after.tag !== 'Personal' ? list[at] : mine.find(e => String(e[L.otherId]) === String(other.id) && Number(e.percent) > 0)
    let entry = link && { [L.id]: row.id, [L.name]: after.name, percent: Number(link.percent) }
    const next = list.filter((e, i) => i === at || String(e?.[L.id]) !== String(row.id))
    if (entry && register === 'goals' && entry.percent > (Number(list[at]?.percent) || 0) && total(next) - (Number(list[at]?.percent) || 0) + entry.percent > OVER) {
      requireLoan(restoring, 'That would set aside more than 100% of one asset across your goals.')
      dropped.push(other.id)
      entry = undefined
    }
    if (entry) next.splice(at < 0 ? next.length : at, at < 0 ? 0 : 1, entry)
    else if (at >= 0) next.splice(at, 1)
    if (stable(next) !== stable(list)) {
      await db.query(`UPDATE ${L.other} SET custom_data = ${mergeExtras('custom_data', '$1')}, updated_at=now() WHERE id=$2`,
        [JSON.stringify({ [L.theirs]: next }), other.id])
    }
  }
  return dropped
}

/** After a deleted asset or goal is put back: relink what still exists and still fits, and forget the rest. */
export async function restoreLinks(db, userId, register, row) {
  const L = LINKS[register]
  const dropped = new Set((await mirrorLinks(db, userId, register, row, row, true)).map(String))
  const list = row.custom_data?.[L.mine]
  if (!Array.isArray(list)) return
  const there = new Set((await db.query(`SELECT id FROM ${L.other} WHERE user_id=$1`, [userId])).rows.map(r => String(r.id)))
  const next = list.filter(e => there.has(String(e?.[L.otherId])) && !dropped.has(String(e[L.otherId])))
  if (next.length !== list.length) await db.query(`UPDATE ${register === 'goals' ? 'financial_goal' : 'assets'} SET custom_data = ${mergeExtras('custom_data', '$1')} WHERE id=$2`, [JSON.stringify({ [L.mine]: next }), row.id])
}

/** Everything that must follow a change to one row, in the same transaction. `before` or `after` is null for an add or a removal. */
export async function afterRowChange(db, actor, register, before, after) {
  const row = after ?? before
  if (register === 'assets') await applyAssetChange(db, actor, before, after)
  if (register === 'loans' && after) await syncLegacyRepayment(db, after)
  if (register === 'insurance' && after) await syncPremium(db, after)
  if (LINKS[register]) {
    const L = LINKS[register]
    const key = r => r && stable([r.name, r.tag === 'Personal', r.custom_data?.[L.mine] || []])
    if (key(before) !== key(after) && (before || after.custom_data?.[L.mine]?.length)) await mirrorLinks(db, actor.userId, register, row, after)
  }
}

export async function defaultProfile(db, userId) {
  return (await db.query(
    'INSERT INTO financial_profile (user_id, age, lifespan_years, income_growth_rate, asset_growth_rate) VALUES ($1, 32, 85, 0.08, 0.11) RETURNING *', [userId])).rows[0]
}

async function lockRows(db, scope, changes) {
  const conflicts = []
  const members = parseHousehold((await latestProfile(db, scope.userId, true))?.household)
  const versions = householdVersions(members)
  for (const c of changes) {
    if (c.op === 'add') continue
    let version
    if (c.table) {
      const found = (await db.query(`SELECT to_jsonb(r) AS row, ${versionOf('r')} AS version FROM ${c.table} r WHERE id=$1 AND user_id=$2 FOR UPDATE`, [c.id, scope.userId])).rows[0]
      c.before = found?.row
      version = found?.version
    } else {
      const at = members.findIndex((m, i) => memberId(m, i) === c.id)
      c.before = members[at]
      version = versions[at]
    }
    const { register, id } = c
    if (!c.before) { conflicts.push({ register, id, gone: true, name: null, fields: [] }); continue }
    const changed = c.op === 'edit' ? differences(c.before, c.values) : []
    // The same edit from two places is not a conflict: there is nothing left to overwrite.
    if (version !== c.version && (c.op === 'remove' || changed.length)) {
      conflicts.push({ register, id, version, name: c.before.name || c.before.stream || c.before.description || c.before.policy_type || c.before.n || c.before.lender || null,
        remove: c.op === 'remove', fields: changed })
      continue
    }
    if (['financial_loan', 'planned_loan', 'financial_expense'].includes(c.table)) await lockLegacyRow(db, scope.userId, c.table, c.id, { remove: c.op === 'remove', values: c.values })
    if (c.register === 'expenses' && (c.before.loan_id || c.before.insurance_id)) {
      requireLoan(c.op === 'edit' && differences(c.before, c.values).every(d => LINKED_EXPENSE_FIELDS.has(d.field)),
        `Change this in ${c.before.loan_id ? 'Loans' : 'Insurance'}. It is part of a saved ${c.before.loan_id ? 'loan' : 'policy'}.`, 409)
    }
  }
  return conflicts
}

async function saveRow(db, scope, c, profileId) {
  if (c.op === 'remove') {
    await softDeleteRegisterRow({ table: c.table, id: c.id, deletedByRole: scope.role, deletedById: scope.actorId,
      reason: scope.role === 'client' ? 'Deleted by client' : 'Deleted by staff from the client plan' }, db)
    await afterRowChange(db, scope, c.register, c.before, null)
    return c.id
  }
  if (c.values.custom_data) c.values.custom_data = await checkLinks(db, scope.userId, c.register, c.values.custom_data, c.op === 'add' ? null : c.before)
  const values = c.op === 'add' ? { ...c.defaults, ...c.values, user_id: scope.userId, profile_id: profileId } : c.values
  const columns = Object.keys(values)
  if (!columns.length) return c.id
  const args = columns.map(k => k === 'custom_data' ? JSON.stringify(values[k]) : values[k])
  const { rows } = c.op === 'add'
    ? await db.query(`INSERT INTO ${c.table} AS r (${columns.join()}) VALUES (${columns.map((_, i) => '$' + (i + 1)).join()}) RETURNING r.id, to_jsonb(r) AS row`, args)
    : await db.query(
      `UPDATE ${c.table} r SET ${columns.map((k, i) => k === 'custom_data' ? `custom_data = ${mergeExtras('r.custom_data', '$' + (i + 1))}` : `${k} = $${i + 1}`).join(', ')}, updated_at=now()
       WHERE id=$${columns.length + 1} AND user_id=$${columns.length + 2} RETURNING r.id, to_jsonb(r) AS row`, [...args, c.id, scope.userId])
  if (c.register === 'assets') await ensureAssetTag(db, scope.userId, c.values.tag)
  await afterRowChange(db, scope, c.register, c.op === 'add' ? null : c.before, rows[0].row)
  return rows[0].id
}

// An income with no last working age would never be counted, so it cannot be saved that way.
function checkMember(member, values) {
  if (!['income', 'age', 'workTill'].some(k => values[k] !== undefined) || !(Number(member.income) > 0)) return
  requireLoan(Number(member.workTill) > 0, 'Enter the age this family member will work until.')
  requireLoan(!(Number(member.age) > 0) || Number(member.workTill) > Number(member.age), 'The age they work until must be above their age now.')
}

async function saveHousehold(db, changes, profile) {
  // Older members have no id of their own and are known by position, so fix that before the list can shift.
  let members = parseHousehold(profile.household).map((m, i) => ({ ...m, id: memberId(m, i) }))
  for (const c of changes) {
    if (c.op !== 'remove') checkMember({ ...members.find(m => m.id === c.id), ...c.values }, c.values)
    if (c.op === 'add') {
      c.id = 'hh-' + crypto.randomUUID()
      members.push({ ...c.values, id: c.id })
    } else members = c.op === 'remove' ? members.filter(m => m.id !== c.id) : members.map(m => m.id === c.id ? { ...m, ...c.values } : m)
  }
  await db.query('UPDATE financial_profile SET household=$1, updated_at=now() WHERE id=$2', [JSON.stringify(members), profile.id])
}

const missingTable = error => {
  if (error.code === '42P01') throw new LoanError(503, 'Saving is paused while LifeMap is being updated. Nothing was saved.')
  throw error
}
const earlier = async (db, userId, key) => (await db.query('SELECT request_hash, response FROM plan_change WHERE user_id=$1 AND key=$2', [userId, key]).catch(missingTable)).rows[0]
const remember = (db, scope, key, hash, response) => db.query(
  'INSERT INTO plan_change (user_id, key, actor_role, actor_id, request_hash, response) VALUES ($1,$2,$3,$4,$5,$6::jsonb)',
  [scope.userId, key, scope.role, scope.actorId, hash, JSON.stringify(response)])

/** Runs inside inWorkspace(), which has rechecked access and locked the client. */
export async function savePlanChanges(db, scope, body) {
  const { key, changes, profile: wanted } = parse(body)
  const hash = digest([scope.role, scope.actorId, body.changes, body.profile])
  const prior = await earlier(db, scope.userId, key)
  if (prior) {
    requireLoan(prior.request_hash === hash, 'This save was replaced by a newer one. Reload and try again.', 409)
    return { ...prior.response, repeated: true }
  }

  // 1. Check everything. Nothing has been written yet.
  const conflicts = await lockRows(db, scope, changes)
  let profile = await latestProfile(db, scope.userId, true)
  const fields = Object.keys(wanted.values)
  const stale = fields.filter(f => !same(profile?.[f], wanted.expected[f]) && !same(profile?.[f], wanted.values[f]))
  if (stale.length) conflicts.push({ register: 'profile', id: null, name: null,
    fields: stale.map(field => ({ field, yours: wanted.values[field], theirs: profile?.[field] ?? null })) })
  if (conflicts.length) throw conflict('This was changed somewhere else after you opened it. Nothing was saved.', { code: 'CONFLICT', conflicts })

  // 2. Write everything.
  profile ??= await defaultProfile(db, scope.userId)
  if (fields.length) {
    const args = fields.map(f => wanted.values[f])
    const { rows } = await db.query(
      `UPDATE financial_profile SET ${fields.map((f, i) => `${f} = $${i + 1}`).join(', ')}, updated_at=now() WHERE id=$${fields.length + 1} RETURNING *`, [...args, profile.id])
    if (fields.some(f => TOTALS.includes(f))) await recordTotalWrite(db, scope, profile, rows[0])
    profile = rows[0]
  }
  const household = changes.filter(c => c.register === 'household')
  if (household.length) await saveHousehold(db, household, profile)
  const ids = []
  for (const c of changes) ids.push(c.table ? await saveRow(db, scope, c, profile.id) : c.id)

  const edits = changes.map((c, i) => [c.log, { add: 'create', edit: 'update', remove: 'delete' }[c.op], c.table ? ids[i] : profile.id])
  if (fields.length) edits.push(['profile', 'update', profile.id])
  for (const [target, op, id] of edits) {
    await db.query(
      `INSERT INTO activity_log (actor_role, actor_id, actor_label, action, target_type, target_id, team_admin_id, meta) VALUES ($1,$2,$3,'plan_edit',$4,$5,$6,$7::jsonb)`,
      [scope.role, scope.actorId, scope.label ?? null, target, id, scope.adminId, JSON.stringify({ op, clientId: scope.userId, by: scope.role })])
  }
  await db.query("DELETE FROM plan_change WHERE user_id=$1 AND created_at < now() - INTERVAL '30 days'", [scope.userId])
  const response = { saved: true, ids }
  await remember(db, scope, key, hash, response)
  return response
}

/** After an unanswered save: say whether it was applied and, if not, make sure it never is. */
export async function settlePlanChange(db, scope, { key }) {
  requireLoan(typeof key === 'string' && /^[\w-]{16,64}$/.test(key), 'This save is missing its reference.')
  const prior = await earlier(db, scope.userId, key)
  if (prior) return { applied: Boolean(prior.response.saved) }
  await remember(db, scope, key, 'cancelled', { saved: false })
  return { applied: false }
}

// ---------- Older apps ----------
// Up to v0.4 the app sent every row of a register as a whole form, removed any row its old copy did not know, and worked
// out totals itself. Those requests carry no version, so they could undo newer changes. They are recognised by sending the
// whole form without a row_version, and refused before anything is written. A request that names single fields is still applied.
const WHOLE_FORM = {
  assets: ['name', 'category', 'sip_amount', 'expected_return', 'custom_data'],
  work_assets: ['stream', 'amount', 'growthRate', 'endAge', 'color'],
  financial_goal: ['name', 'target_amount', 'target_year', 'category', 'flexibility', 'custom_data'],
  financial_loan: ['lender', 'name', 'type', 'principal_outstanding', 'rate', 'emi', 'frequency', 'notes'],
  planned_loan: ['lender', 'name', 'type', 'principal', 'rate', 'emi', 'frequency', 'start_year', 'notes'],
  financial_expense: ['payment_from', 'personal_inflation', 'notes', 'start_age', 'end_age'],
  financial_insurance: ['policy_type', 'cover', 'premium', 'frequency', 'provider', 'policy_number'],
}
const givenVersion = req => req.body?.row_version !== undefined ? req.body.row_version : req.query?.row_version
export function refuseWholeForm(req, table) {
  if (givenVersion(req) === undefined && WHOLE_FORM[table].every(k => req.body?.[k] !== undefined)) throw outdated()
}
/** For the single-row routes: call once the row is locked and known to belong to this client. */
export async function requireCurrentRow(db, req, table, id) {
  const version = givenVersion(req)
  if (version == null) {
    if (req.method === 'DELETE') throw outdated() // Older apps delete rows they have simply never seen.
    refuseWholeForm(req, table)
    return
  }
  const { rows } = await db.query(`SELECT ${versionOf('r')} AS version FROM ${table} r WHERE id=$1`, [id])
  if (rows[0]?.version !== version) throw conflict('This was changed somewhere else after you opened it. Nothing was saved.', { code: 'CONFLICT' })
}
