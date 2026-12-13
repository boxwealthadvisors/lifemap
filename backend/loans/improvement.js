import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import * as finance from '../../shared/finance/index.js'
import { iso } from '../../shared/finance/common.js'
import { audit, ownedLoan, LoanError, requireLoan } from './access.js'

const stages = ['To consider','Planned','In progress','Completed','Deferred','Dismissed']
const priorities = ['High priority','Worth exploring','Monitor','Information required']
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const text = (value, max = 255) => {
  if (value == null || value === '') return null
  requireLoan(typeof value === 'string' && value.length <= max && !value.includes('\0'), 'Invalid or overlong text.')
  return value.trim() || null
}

// Save assumptions and the source versions used for review. Always recompute against fresh inputs.
function fingerprint({ loans, context }) {
  return createHash('sha256').update(JSON.stringify([loans.map(l => [l.id,l.version]),context])).digest('hex')
}

export function scenarioAssumptions(raw, loans) {
  let assumptions
  try {
    assumptions = finance.validateScenario(raw)
  } catch (error) {
    throw new LoanError(400, error instanceof RangeError ? error.message : 'Check scenario inputs.')
  }
  const expected = assumptions.type === 'borrow' ? 'planned' : 'current'
  requireLoan((assumptions.loanIds || []).every(id => loans.some(l => l.id === id && !l.archived && l.status === expected)),
    'A selected loan is unavailable.')
  return assumptions
}

function output(row, hash) {
  const result = { ...row.data, id: row.id, version: row.version, createdAt: row.created_at, updatedAt: row.updated_at }
  if (row.kind === 'scenarios') result.stale = row.fingerprint !== hash
  return result
}

export async function savedWork(db, scope, portfolio) {
  const { userId, role, actorId } = scope
  const views = await db.query(
    'SELECT settings,version FROM loan_preference WHERE user_id=$1 AND actor_role=$2 AND actor_id=$3', [userId,role,actorId])
  const preferences = views.rows.length ? { ...views.rows[0].settings, version: views.rows[0].version } : {}
  const { rows } = await db.query(
    'SELECT * FROM loan_improvement WHERE user_id=$1 AND deleted_at IS NULL ORDER BY updated_at DESC,id', [userId])
  const hash = fingerprint(portfolio)
  const records = kind => rows.filter(r => r.kind === kind).map(r => output(r,hash))
  return { preferences, actions: records('actions'), scenarios: records('scenarios') }
}

async function actionData(db, userId, body, old) {
  requireLoan(stages.includes(body.status), 'Choose a valid action status.')
  requireLoan(!body.priority || priorities.includes(body.priority), 'Choose a valid priority.')
  const { actualImpact, loanId, scenarioId, dueDate, reminderDate } = body
  if (loanId) requireLoan(await ownedLoan(db,userId,loanId), 'Linked loan unavailable.')
  if (scenarioId) {
    const result = uuid(scenarioId) && await db.query(
      "SELECT 1 FROM loan_improvement WHERE user_id=$1 AND id=$2 AND kind='scenarios' AND deleted_at IS NULL",
      [userId,scenarioId])
    requireLoan(result?.rows?.length, 'Linked scenario unavailable.')
  }
  requireLoan((!dueDate || iso(dueDate)) && (!reminderDate || iso(reminderDate)), 'Check action dates.')
  requireLoan(actualImpact == null || (Number.isFinite(actualImpact) && Math.abs(actualImpact) < 1e13
    && Number(actualImpact.toFixed(2)) === actualImpact), 'Check the recorded impact.')
  return {
    status: body.status, priority: body.priority || null, owner: text(body.owner),
    loanId: loanId || null, scenarioId: scenarioId || null, dueDate: dueDate || null,
    reminderDate: reminderDate || null, actualImpact: actualImpact ?? null,
    completedAt: body.status === 'Completed' ? (old?.data.completedAt || new Date().toISOString()) : null,
  }
}

export async function saveImprovement(db, scope, kind, body, id, remove, portfolio) {
  const { userId } = scope
  let previous
  if (id) {
    requireLoan(uuid(id), 'Invalid ID.')
    const result = await db.query(
      'SELECT * FROM loan_improvement WHERE user_id=$1 AND kind=$2 AND id=$3 AND deleted_at IS NULL FOR UPDATE', [userId,kind,id])
    previous = result.rows[0]
    requireLoan(previous, 'Record unavailable.', 404)
    requireLoan(previous.version === body?.version, 'This record changed. Reload before editing.', 409)
    if (remove) {
      if (kind === 'scenarios') {
        const links = await db.query(`SELECT 1 FROM loan_improvement WHERE user_id=$1 AND kind='actions'
          AND data->>'scenarioId'=$2 AND deleted_at IS NULL LIMIT 1`, [userId,id])
        requireLoan(!links.rows.length, 'Unlink this scenario from the action plan first.', 409)
      }
      await db.query('UPDATE loan_improvement SET deleted_at=now(),version=version+1 WHERE user_id=$1 AND id=$2', [userId,id])
      await audit(db,scope,kind + '.deleted',{ id })
      return { id, deleted: true, version: previous.version + 1 }
    }
  }
  const data = { name: text(body?.name), notes: text(body?.notes,5000), opportunityId: text(body?.opportunityId) }
  requireLoan(data.name, 'Enter a name.')
  let hash = null
  if (kind === 'actions') Object.assign(data, await actionData(db,userId,body,previous))
  else {
    data.assumptions = scenarioAssumptions(body.assumptions,portfolio.loans)
    const {today,annualIncome,annualExpenses,assetsValue,liquidAssets,retirementAge,age}=portfolio.context
    data.source = {
      today,annualIncome,annualExpenses,assetsValue,liquidAssets,retirementAge,age,
      loans: portfolio.loans.filter(l=>!l.archived && ['current','planned'].includes(l.status))
        .map(({id,version,status,balance,annualRate,instalment,frequency}) =>
          ({id,version,status,balance,annualRate,instalment,frequency})),
    }
    hash = fingerprint(portfolio)
  }
  const values = [userId,kind,JSON.stringify(data),hash]
  const result = id ? await db.query(
    `UPDATE loan_improvement SET data=$3::jsonb,fingerprint=$4,version=version+1,updated_at=now()
      WHERE user_id=$1 AND kind=$2 AND id=$5 RETURNING *`, [...values,id])
    : await db.query('INSERT INTO loan_improvement (user_id,kind,data,fingerprint) VALUES ($1,$2,$3::jsonb,$4) RETURNING *', values)
  const saved = output(result.rows[0],hash)
  await audit(db,scope,kind + (id ? '.edited' : '.created'),{ id: saved.id, loanId: saved.loanId })
  return saved
}

function validSettings(node, depth = 0) {
  if (depth > 6) return false
  if (node == null || typeof node === 'boolean' || Number.isFinite(node)) return true
  if (typeof node === 'string') return node.length <= 512 && !node.includes('\0')
  if (typeof node !== 'object') return false
  return Object.entries(node).every(([key,value]) => /^[\w .-]{1,80}$/.test(key)
    && !['prototype','constructor','__proto__'].includes(key) && validSettings(value,depth+1))
}

export async function savePreferences(db, scope, body) {
  const { userId, role, actorId } = scope
  requireLoan(body && typeof body === 'object' && !Array.isArray(body) && validSettings(body)
    && Buffer.byteLength(JSON.stringify(body)) <= 49152, 'Invalid or oversized view preferences.')
  const { version, ...settings } = body
  requireLoan(settings.landing == null || ['Register','Analytics','Improvement'].includes(settings.landing), 'Choose a Loans section.')
  requireLoan(settings.windowDays == null || ['off','0','7','30'].includes(settings.windowDays), 'Choose a reminder window.')
  requireLoan(settings.views == null || (Array.isArray(settings.views) && settings.views.every(v =>
    v && typeof v === 'object' && ['label','query','sort','group','scope','filter','value','view'].every(k =>
      v[k] == null || typeof v[k] === 'string') &&
    (!v.cols || (Array.isArray(v.cols) && v.cols.length <= 8 && v.cols.every(k => typeof k === 'string'))))), 'Check your saved views.')
  requireLoan(version == null || Number.isInteger(version), 'Check the view version.')
  const { rows } = await db.query(
    `INSERT INTO loan_preference(user_id,actor_role,actor_id,settings) VALUES ($1,$2,$3,$4::jsonb)
     ON CONFLICT (user_id,actor_role,actor_id) DO UPDATE SET settings=EXCLUDED.settings,
        updated_at=now(),version=loan_preference.version+1 WHERE loan_preference.version=$5
     RETURNING version`, [userId,role,actorId,JSON.stringify(settings),version ?? 0])
  requireLoan(rows.length, 'The view changed. Reload before editing.', 409)
  await audit(db,scope,'preferences.edited')
  return { ...settings, version: rows[0].version }
}
