// Authentication is upstream. Identity and the advisor's assignment are always checked here.
export class LoanError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
export function requireLoan(condition, message, status = 400) {
  if (!condition) throw new LoanError(status, message)
}

export function positiveId(value) {
  const valid = ['number', 'string'].includes(typeof value) && /^[1-9]\d{0,9}$/.test(value)
  requireLoan(valid && Number(value) <= 2147483647, 'Invalid record ID.')
  return Number(value)
}

export function handleLoanError(error, res) {
  if (error instanceof LoanError) return res.status(error.status).json({ error: error.message, ...error.details })
  if (['40001', '40P01', '23505'].includes(error.code)) {
    return res.status(409).json({ error: 'The record changed. Reload and try again.' })
  }
  // Keep database errors and financial details out of HTTP responses and application logs.
  console.error('Loan workspace request failed', error.code || error.name)
  return res.status(500).json({ error: 'Unable to complete your request. Please try again.' })
}

async function verifyOwner(db, scope, lock = false) {
  const { rows } = await db.query(
    `SELECT admin_id FROM "user" WHERE id=$1 AND deleted_at IS NULL ${lock ? 'FOR UPDATE' : ''}`,
    [scope.userId])
  requireLoan(rows.length && (scope.role !== 'admin' || rows[0].admin_id === scope.actorId),
    'Client access unavailable.', 403)
  scope.adminId = rows[0].admin_id
}

export function loanScope(pool) {
  return async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store')
    let db
    try {
      requireLoan(req.admin || req.user?.id, 'Please sign in.', 401)
      const role = req.admin ? req.admin.role : 'client'
      if (req.admin) requireLoan(['admin', 'super_admin'].includes(role), 'Access denied.', 403)
      const actorId = positiveId(req.admin ? req.admin.id : req.user.id)
      const userId = req.admin ? positiveId(req.query.userId) : actorId
      if (req.query.userId != null) requireLoan(userId === positiveId(req.query.userId), 'Access denied.', 403)
      for (const key of ['userId', 'user_id', 'owner_id', 'ownerId']) {
        if (req.body?.[key] != null) requireLoan(userId === positiveId(req.body[key]), 'Access denied.', 403)
      }
      db = await pool.connect()
      req.loanScope = { userId, actorId, role }
      await verifyOwner(db, req.loanScope)
    } catch (error) {
      return handleLoanError(error, res)
    } finally {
      db?.release()
    }
    next()
  }
}

// The client row serializes writes to this person's loans, linked expenses and goal allocations.
export async function inWorkspace(pool, scope, write, work) {
  const db = await pool.connect()
  try {
    await db.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await db.query("SET LOCAL TIME ZONE 'UTC'")
    await verifyOwner(db, scope, write)
    const result = await work(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {}) // The connection itself may be gone. Report what went wrong first.
    throw error
  } finally {
    db.release()
  }
}

export function loanKey(row) {
  return row.rai_origin ? 'p-' + row.rai_origin : (row.rai_status === 'planned' || row.rai_status === 'cancelled' ? 'p-' : 'c-') + row.id
}

// c-N and p-N cannot collide. A confirmed draw preserves p-N, even after it moves to financial_loan.
export async function loanRow(db, userId, id, lock = false) {
  requireLoan(typeof id === 'string' && /^[cp]-[1-9]\d*$/.test(id), 'Invalid loan ID.')
  const values = [userId, positiveId(id.slice(2))]
  const planned = id.startsWith('p-')
  const condition = planned ? 't.rai_origin=$2' : 't.id=$2 AND t.rai_origin IS NULL'
  const suffix = lock ? ' FOR UPDATE' : ''
  const current = await db.query(
    `SELECT to_jsonb(t) AS row FROM financial_loan t WHERE t.user_id=$1 AND ${condition}${suffix}`, values)
  if (current.rows[0] || !planned) return current.rows[0]?.row || null
  const original = await db.query(
    `SELECT to_jsonb(t) AS row FROM planned_loan t WHERE t.user_id=$1 AND t.id=$2 AND t.rai_status <> 'converted'${suffix}`, values)
  return original.rows[0]?.row || null
}

export async function ownedLoan(db, userId, id) {
  const row = await loanRow(db, userId, id)
  return row ? { id, archived: row.rai_archived, status: row.rai_status, version: row.rai_version } : null
}

export async function audit(db, scope, op, { loanId, id, fields = [] } = {}) {
  const { userId, actorId, role, adminId } = scope
  const meta = { op, clientId: userId, loanKey: loanId, entity: id, fields }
  await db.query(
    `INSERT INTO activity_log (actor_role, actor_id, action, target_type, target_id, team_admin_id, meta)
     VALUES ($1,$2,'plan_edit','loan_workspace',$3,$4,$5::jsonb)`,
    [role, actorId, loanId ? Number(loanId.slice(2)) : null, adminId, JSON.stringify(meta)])
}
