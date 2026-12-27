import { isDeepStrictEqual } from 'node:util'
import { sections, validateLoan, revolving } from '../../shared/loanFields.js'
import { createHash } from 'node:crypto'
import { project } from '../../shared/finance/project.js'
import { cash, months, periods } from '../../shared/finance/common.js'
import { audit, loanKey, loanRow, LoanError, requireLoan } from './access.js'
import { checkLinks, frequencies, frequency, numberOrNull, todayInIndia } from './context.js'

const collections = sections.filter(s => s.rows).map(s => s.rows)
const currentFields = {
  name: 'name', type: 'type', lender: 'lender', notes: 'notes', balance: 'principal_outstanding',
  annualRate: 'rate', instalment: 'emi', frequency: 'frequency', startDate: 'start_date',
  maturity: 'end_date', dueDay: 'emi_day', canPrepay: 'prepay_allowed',
}
const plannedFields = {
  name: 'name', type: 'type', lender: 'lender', notes: 'notes', balance: 'principal',
  annualRate: 'rate', instalment: 'emi', frequency: 'frequency',
}
const isPlanned = status => status === 'planned' || status === 'cancelled'
const legacyRate = row => !row.rai_fields.rateInPoints && row.rate > 0 && row.rate < 1
export const personalPlan = l => l?.includeInPlan !== false &&
  (!['company','other'].includes(l?.entity) || l.includeInPlan === true)

// The original FP calculator accepts only a liability and a monthly equivalent. Keep these
// derived amounts separate from contractual principal and frequency used by register editors.
export function planAmounts(row, fields) {
  if (!fields || !Object.hasOwn(fields, 'rateInPoints')) return {}
  const balance = numberOrNull(row.principal_outstanding)
  const plan_principal = fields.netWorth === false ? 0 :
    (balance == null ? null : cash(balance * (fields.allocation ?? 100) / 100))
  const count = periods[frequency(row.frequency)]
  const recurring = count && !revolving({ ...fields,type:row.type }) &&
    !['custom','flexible','bullet'].includes(fields.structure)
  const plan_emi = fields.cashFlow === false || balance === 0 || !recurring ? 0 :
    (row.emi == null ? null : cash(Number(row.emi) * count * (fields.contribution ?? 100) / 1200))
  return { plan_principal, plan_emi }
}

/**
 * Yearly cash flow of loans kept in the detailed register, from its own dated schedule, for the freedom plan. Same shape as
 * planLoan() in shared/finance/planLoan.js. A loan that cannot be scheduled is left out and the plan uses its saved EMI.
 */
export async function planSchedules(db, userId, rows) {
  const managed = rows.filter(r => r.rai_fields && Object.hasOwn(r.rai_fields, 'rateInPoints'))
  const out = new Map()
  if (!managed.length) return out
  const today = todayInIndia()
  const raw = (await db.query('SELECT to_jsonb(t) AS row FROM financial_loan t WHERE t.user_id=$1 AND t.id=ANY($2::int[])', [userId, managed.map(r => r.id)])).rows.map(r => r.row)
  const loans = await completeLoans(db, userId, raw.map(fromRow))
  raw.forEach((row, i) => {
    const plan = project(loans[i], { today })
    if (plan.status !== 'ok' || !plan.schedule.length) return
    const share = row.rai_fields.cashFlow === false ? 0 : (row.rai_fields.contribution ?? 100) / 100
    const mine = row.rai_fields.netWorth === false ? 0 : (row.rai_fields.allocation ?? 100) / 100
    const years = []
    let t = 0
    let owed = loans[i].balance
    const at = n => (years[n] ??= { paid: 0, interest: 0, principal: 0, owed: cash(owed * mine) })
    at(0)
    for (const e of plan.schedule) {
      while (e.date > months(today, 12 * (t + 1))) at(++t)
      const year = at(t)
      owed = e.closing
      year.paid = cash(year.paid + e.payment * share)
      year.interest = cash(year.interest + e.interest * share)
      year.principal = cash(year.principal + (e.principal + e.prepayment) * share)
      year.owed = cash(owed * mine)
    }
    // What the last payment adds to an ordinary one. Only these structures end with more than an instalment.
    const { structure, frequency: often } = loans[i]
    const ends = ['bullet', 'balloon', 'interest-only'].includes(structure) || often === 'once'
    const due = ends ? cash(Math.max(0, plan.finalPayment - (plan.priorInstalment ?? 0)) * share) : 0
    out.set(row.id, { status: due ? 'matures' : 'repaid', years, periods: plan.instalmentsRemaining, interest: cash(plan.interest * share), paid: cash(plan.repayment * share),
      due, lastYear: Number(plan.closureDate.slice(0, 4)), growing: false, overdue: false })
  })
  return out
}

// Keep all existing money, lender, rate and term fields in the original register tables.
function fromRow(row) {
  const planned = isPlanned(row.rai_status)
  const { rateInPoints: _internal, ...fields } = row.rai_fields
  const columns = planned ? plannedFields : currentFields
  const loan = { ...fields, id: loanKey(row), status: row.rai_status, archived: row.rai_archived,
    version: row.rai_version, createdAt: row.created_at, updatedAt: row.updated_at }
  for (const [key, column] of Object.entries(columns)) loan[key] = row[column] ?? null
  if (planned) loan.plannedYear = row.start_year
  loan.balance = numberOrNull(loan.balance ?? (Object.hasOwn(row.rai_fields,'rateInPoints') ? null : row.amount))
  loan.instalment = numberOrNull(loan.instalment)
  loan.frequency = frequency(row.frequency)
  loan.annualRate = legacyRate(row) ? null : numberOrNull(row.rate)
  if (legacyRate(row)) loan.legacyRate = Number(row.rate)
  for (const key of collections) loan[key] = []
  return loan
}

async function completeLoans(db, userId, loans, { detail = false, documents = false } = {}) {
  const map = new Map(loans.map(l => [l.id, l]))
  if (!map.size) return loans
  const keys = [...map.keys()]
  // The portfolio needs transactions for modelling, but free-form comments and reminders are detail-only.
  const kinds = detail ? collections : collections.filter(k => !['comments','reminders'].includes(k))
  const entries = await db.query(
    `SELECT loan_key,kind,data FROM loan_entry WHERE user_id=$1 AND loan_key=ANY($2::text[])
     AND kind=ANY($3::varchar[]) ORDER BY loan_key,kind,position`, [userId, keys, kinds])
  for (const e of entries.rows) map.get(e.loan_key)[e.kind].push(e.data)
  if (!detail) {
    for (const loan of loans) {
      for (const key of ['notes','comments','reminders','accountSuffix','bankSuffix']) delete loan[key]
    }
  }
  if (documents) {
    // Only the next open date goes to the register. Private notes stay in the record.
    const due = await db.query(`SELECT loan_key,MIN(data->>'date') AS due FROM loan_entry
      WHERE user_id=$1 AND loan_key=ANY($2::text[]) AND kind='reminders'
      AND data->>'done' IS DISTINCT FROM 'true' GROUP BY loan_key`, [userId,keys])
    for (const row of due.rows) map.get(row.loan_key).reminderDue = row.due
  }
  if (documents && (await db.query("SELECT to_regclass('loan_vault_entry') AS vault")).rows[0].vault) {
    const counts = await db.query(`SELECT loan_key,COUNT(*)::int AS count FROM loan_vault_entry
      WHERE owner_id=$1 AND loan_key=ANY($2::text[]) AND kind='file' AND deleted_at IS NULL GROUP BY loan_key`, [userId, keys])
    for (const l of loans) l.documentCount = 0
    for (const row of counts.rows) map.get(row.loan_key).documentCount = row.count
  }
  return loans
}

export async function listLoans(db, userId, documents = false) {
  const { rows } = await db.query(
    `SELECT to_jsonb(t) AS row FROM financial_loan t WHERE t.user_id=$1
     UNION ALL SELECT to_jsonb(t) FROM planned_loan t WHERE t.user_id=$1 AND t.rai_status <> 'converted'`, [userId])
  return completeLoans(db, userId, rows.map(r => fromRow(r.row)).sort((a,b) => a.id.localeCompare(b.id)), { documents })
}

export async function getLoan(db, userId, id) {
  const row = await loanRow(db, userId, id)
  requireLoan(row, 'Loan not found.', 404)
  const [loan] = await completeLoans(db, userId, [fromRow(row)], { detail: true, documents: true })
  const history = await db.query(
    `SELECT meta->>'op' AS action,actor_role AS role,actor_id AS "actorId",created_at AS at,
       meta->'fields' AS fields FROM activity_log
     WHERE target_type='loan_workspace' AND meta->>'clientId'=$1 AND meta->>'loanKey'=$2
     ORDER BY id DESC LIMIT 100`, [String(userId), id])
  const balances = await db.query(
    `SELECT data FROM loan_entry WHERE user_id=$1 AND loan_key=$2 AND kind='balanceHistory'
     ORDER BY position DESC LIMIT 100`, [userId,id])
  return { ...loan, activity: history.rows, balanceHistory: balances.rows.map(r => r.data) }
}

function validateTransition(previous, loan, confirm) {
  const from = previous?.status
  const to = loan.status
  const today = todayInIndia()
  const converting = from === 'planned' && to === 'current'
  if (converting) requireLoan(confirm === true, 'Confirm this planned borrowing was actually taken.')
  else if (from) {
    const transitions = { planned: ['planned','cancelled'], cancelled: ['cancelled','planned'],
      current: ['current','closed'], closed: ['closed','current'] }
    requireLoan(transitions[from].includes(to), 'This loan status change is unavailable.')
  }
  if (previous?.archived) requireLoan(to === from, 'Restore this loan before changing its status.')
  if (to === 'closed') requireLoan(loan.closedDate && loan.closedDate <= today, 'Enter the actual closure date.')
  else loan.closedDate = null
  if (!isPlanned(to)) {
    requireLoan(!loan.startDate || loan.startDate <= today, 'Use Planned for borrowing in the future.')
    requireLoan(!loan.asOf || loan.asOf <= today, 'Balance date cannot be in the future.')
  }
  requireLoan(!loan.startDate || !loan.maturity || loan.startDate <= loan.maturity, 'Maturity precedes the loan start.')
  requireLoan(!loan.startDate || !loan.closedDate || loan.startDate <= loan.closedDate, 'Closure precedes the loan start.')
  requireLoan(!loan.payments.some(p => p.date > today), 'Use the projected schedule for future payments.')
  const references = loan.payments.filter(p => p.reference).map(p => p.reference.toLowerCase())
  requireLoan(new Set(references).size === references.length, 'Duplicate payment reference.')
  requireLoan(!isPlanned(to) || !loan.payments.length, 'Record actual payments after borrowing.')
  requireLoan(!isPlanned(to) || !loan.expenseId, 'Link existing repayments after borrowing.')
  return converting
}

async function persistLoan(db, userId, profileId, loan, row, converting) {
  const planned = isPlanned(loan.status)
  const table = planned ? 'planned_loan' : 'financial_loan'
  const columns = planned ? plannedFields : currentFields
  const extra = Object.fromEntries(Object.entries(loan).filter(([k]) =>
    !Object.hasOwn(columns, k) && !collections.includes(k) && !['status','archived'].includes(k)))
  const preserveRate = row && legacyRate(row) && loan.annualRate == null && loan.method !== 'free'
  extra.rateInPoints = !preserveRate
  const data = { rai_status: loan.status, rai_archived: loan.archived, rai_fields: JSON.stringify(extra) }
  for (const [key, column] of Object.entries(columns)) data[column] = loan[key] ?? null
  data.frequency = frequencies[loan.frequency] ?? null
  if (preserveRate) data.rate = row.rate
  if (planned) data.start_year = loan.startDate ? Number(loan.startDate.slice(0,4)) :
    (row?.rai_fields.startDate ? null : row?.start_year ?? null)
  if (converting) {
    // Retain the original planned terms for provenance. Hide them from both registers.
    await db.query("UPDATE planned_loan SET rai_status='converted', rai_archived=true,updated_at=now() WHERE user_id=$1 AND id=$2",
      [userId, row.id])
    data.rai_origin = row.id
    data.rai_version = row.rai_version + 1
  }
  const names = Object.keys(data)
  const values = [userId, profileId, ...Object.values(data)]
  const params = names.map((_,i) => '$' + (i+3))
  let result
  if (!row || converting) {
    result = await db.query(
      `INSERT INTO ${table} (user_id,profile_id,${names.join(',')},created_at,updated_at)
       VALUES ($1,$2,${params.join(',')},now(),now()) RETURNING id`, values)
  } else {
    values[1] = row.id
    result = await db.query(
      `UPDATE ${table} SET ${names.map((n,i) => n + '=' + params[i]).join(',')},updated_at=now()
       WHERE user_id=$1 AND id=$2 RETURNING id`, values)
  }
  return result.rows[0].id
}

// At most one expense projection per actual loan. Suppress duplicate legacy links, retaining their data.
// A user-selected manual expense retains its amount, date and category and replaces the generated row.
async function syncExpense(db, userId, profileId, id, loan) {
  const active = loan.status === 'current' && !loan.archived && personalPlan(loan) && loan.cashFlow !== false
  const manual = loan.expenseId ?? null
  const linked = await db.query(`SELECT id,rai_manual FROM financial_expense
    WHERE user_id=$1 AND loan_id=$2 ORDER BY rai_generated DESC,id FOR UPDATE`, [userId,id])
  if (linked.rows.length) {
    await db.query(`UPDATE financial_expense SET rai_inactive=true
      WHERE user_id=$1 AND loan_id=$2 AND NOT rai_manual`, [userId, id])
    await db.query(`UPDATE financial_expense SET loan_id=NULL,rai_manual=false,rai_inactive=false
      WHERE user_id=$1 AND loan_id=$2 AND rai_manual AND id IS DISTINCT FROM $3`, [userId,id,manual])
  }
  if (manual) {
    const result = await db.query(`UPDATE financial_expense SET loan_id=$2,rai_manual=true,rai_inactive=$4
      WHERE user_id=$1 AND id=$3 AND (to_jsonb(financial_expense)->>'insurance_id') IS NULL AND NOT rai_generated
      AND (loan_id IS NULL OR (rai_manual AND loan_id=$2)) RETURNING id`, [userId,id,manual,!active])
    requireLoan(result.rows.length, 'That expense already has a link. Select a different expense.', 409)
    return
  }
  if (!active || !loan.instalment || loan.balance === 0 || revolving(loan) || !loan.frequency ||
      ['custom','once'].includes(loan.frequency) || ['custom','flexible','bullet'].includes(loan.structure)) return
  const amount = cash(loan.instalment * ((loan.contribution ?? 100) / 100))
  if (!amount) return
  const due = loan.maturity || project(loan, { today: todayInIndia() }).closureDate
  const values = [userId,id,('Loan EMI - ' + loan.name).slice(0,255), amount, frequencies[loan.frequency],due]
  const existing = linked.rows.find(e => !e.rai_manual)
  if (existing) {
    await db.query(`UPDATE financial_expense SET description=$3,amount=$4,frequency=$5,expiry=$6,
      rai_inactive=false,rai_generated=true,updated_at=now() WHERE user_id=$1 AND loan_id=$2 AND id=$7`,
    [...values,existing.id])
  } else {
    await db.query(`INSERT INTO financial_expense
      (user_id,loan_id,description,amount,frequency,expiry,profile_id,category,subcategory,rai_generated,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'Debt','Loan EMI',true,now(),now())`, [...values,profileId])
  }
}

export async function saveLoan(db, scope, body, id = null) {
  const { userId } = scope
  const row = id ? await loanRow(db, userId, id, true) : null
  if (id) {
    requireLoan(row, 'Loan not found.', 404)
    requireLoan(body?.version === row.rai_version, 'This loan changed. Reload before saving.', 409)
    requireLoan(body.id == null || body.id === id, 'Loan ID mismatch.')
  } else requireLoan(!body?.id, 'Use the edit route for existing loans.')
  const previous = row ? (await completeLoans(db, userId, [fromRow(row)], { detail: true }))[0] : null
  let loan
  try {
    // Omitted and hidden fields survive an edit. Explicit null or [] clears a value or collection.
    loan = validateLoan({ ...previous, ...body })
  } catch (error) {
    throw new LoanError(400, error.message)
  }
  // One browser editor keeps its key until the create request is acknowledged.
  // The per-owner lock protects retries even if the first response was lost.
  const requestId = !id && body.requestId
  let digest
  if (requestId) {
    requireLoan(typeof requestId === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(requestId), 'Invalid request key.')
    digest = createHash('sha256').update(JSON.stringify(loan)).digest('hex')
    const retry = await db.query(
      "SELECT loan_key, data FROM loan_entry WHERE user_id=$1 AND kind='creation' AND data->>'requestId'=$2",
      [userId,requestId])
    if (retry.rows[0]) {
      requireLoan(retry.rows[0].data.digest === digest, 'A previous save succeeded. Reopen the loan before editing it.', 409)
      return getLoan(db,userId,retry.rows[0].loan_key)
    }
  }
  const converting = validateTransition(previous, loan, body.confirm)
  await checkLinks(db, userId, id, loan)
  const profile = await db.query(
    'SELECT id FROM financial_profile WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1 FOR SHARE', [userId])
  const profileId = profile.rows[0]?.id
  requireLoan(profileId, 'Set up a financial profile before saving a loan.', 409)
  const rowId = await persistLoan(db, userId, profileId, loan, row, converting)
  const key = id ?? (isPlanned(loan.status) ? 'p-' : 'c-') + rowId
  const changed = Object.keys(loan).filter(k => !isDeepStrictEqual(loan[k], previous?.[k]))
  if (requestId) {
    await db.query("INSERT INTO loan_entry(user_id,loan_key,kind,position,data) VALUES ($1,$2,'creation',0,$3)",
      [userId,key,JSON.stringify({requestId,digest})])
  }
  if (loan.balance != null || previous?.balance != null) {
    const balanceChanged = ['balance','asOf','verified','source'].some(k => changed.includes(k))
    if (balanceChanged || converting) {
      // History is server-owned, separate from the collections replaced on an ordinary edit.
      const version = (row?.rai_version ?? 0) + 1
      const observation = { version, status:loan.status, balance:loan.balance ?? null, asOf:loan.asOf ?? null,
        source:loan.source ?? null, verified:loan.verified ?? null, recordedAt:new Date().toISOString() }
      await db.query(
        `INSERT INTO loan_entry(user_id,loan_key,kind,position,data)
         VALUES ($1,$2,'balanceHistory',$3,$4::jsonb)`, [userId,key,version,JSON.stringify(observation)])
    }
  }
  const entries = changed.filter(k => collections.includes(k))
  if (entries.length) {
    if (previous) await db.query(
      'DELETE FROM loan_entry WHERE user_id=$1 AND loan_key=$2 AND kind=ANY($3::varchar[])', [userId, key, entries])
    const records = entries.flatMap(kind => loan[kind].map((data, position) => ({ kind, position, data })))
    if (records.length) await db.query(
      `INSERT INTO loan_entry(user_id,loan_key,kind,position,data)
       SELECT $1,$2,kind,position,data FROM jsonb_to_recordset($3::jsonb) AS r(kind text,position integer,data jsonb)`,
      [userId, key, JSON.stringify(records)])
  }
  if (!isPlanned(loan.status)) await syncExpense(db, userId, profileId, rowId, loan)
  const op = !previous ? 'created' : converting ? 'confirmed' : previous.archived !== loan.archived
    ? (loan.archived ? 'archived' : 'restored') : previous.status !== loan.status ? loan.status : 'edited'
  await audit(db, scope, op, { loanId: key, fields: changed })
  return getLoan(db, userId, key)
}
