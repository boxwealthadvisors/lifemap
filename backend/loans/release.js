import { readFile } from 'node:fs/promises'

// The owner must approve a backup and pin the migration to exactly one deployed commit.
// A subsequent boot just checks readiness. No customer values leave the database.
export const schemaCheck = `SELECT
  (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND (
    (table_name IN ('financial_loan','planned_loan') AND column_name IN ('rai_fields','rai_version','rai_status','rai_archived'))
    OR (table_name='financial_loan' AND column_name='rai_origin')
    OR (table_name='financial_expense' AND column_name IN ('rai_inactive','rai_generated','rai_manual'))))::int AS fields,
  (SELECT count(*) FROM information_schema.tables WHERE table_schema='public'
    AND table_name IN ('loan_entry','loan_preference','loan_improvement'))::int AS relations,
  (SELECT count(*) FROM pg_trigger WHERE tgname='loan_bump_version' AND tgenabled='O'
    AND tgrelid IN ('public.financial_loan'::regclass,'public.planned_loan'::regclass))::int AS triggers,
  (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND indexname IN
    ('loan_conversion_once','loan_one_generated_emi','loan_linked_expenses','financial_loan_owner_identity',
     'planned_loan_owner_identity','loan_create_once','loan_improvement_by_user','loan_history_by_user'))::int AS indexes,
  to_regprocedure('public.loan_bump_version()') IS NOT NULL AS versioned`

const complete = s => s.fields === 12 && s.relations === 3 && s.triggers === 2 && s.indexes === 8 && s.versioned
const inspect = async db => (await db.query(schemaCheck)).rows[0]
const totals = `SELECT
  (SELECT count(*) FROM financial_loan) AS current_count,
  (SELECT sum(coalesce(principal_outstanding,amount::numeric)) FROM financial_loan) AS current_total,
  (SELECT count(*) FROM planned_loan) AS planned_count,
  (SELECT sum(principal) FROM planned_loan) AS planned_total,
  (SELECT count(*) FROM financial_expense) AS expense_count,
  (SELECT sum(amount::numeric) FROM financial_expense) AS expense_total`

export async function prepareLoanSchema(db, env) {
  if (complete(await inspect(db))) return 'ready'
  if (!/^[a-f0-9]{40}$/.test(env.LOANS_MIGRATE_COMMIT || '') ||
      env.LOANS_MIGRATE_COMMIT !== env.RENDER_GIT_COMMIT || env.RENDER_GIT_BRANCH !== 'main' ||
      env.LOANS_V2 !== 'true' || !env.DATABASE_URL) throw new Error('Migration approval required')
  const sql = await readFile(new URL('./migration.sql', import.meta.url), 'utf8')
  const body = sql.match(/^BEGIN;\s*([\s\S]+)\s*COMMIT;\s*$/m)?.[1]
  if (!body || /^\s*(BEGIN|COMMIT|ROLLBACK);/im.test(body)) throw new Error('Unexpected migration boundaries')
  await db.query('BEGIN')
  try {
    await db.query("SET LOCAL lock_timeout = '3s'")
    await db.query("SET LOCAL statement_timeout = '20s'")
    await db.query('SET LOCAL search_path = public')
    await db.query('SELECT pg_advisory_xact_lock(12026, 3)')
    const state = await inspect(db)
    if (complete(state)) {
      await db.query('COMMIT')
      return 'ready'
    }
    if (Object.values(state).some(Boolean)) throw new Error('Partial loan schema')
    await db.query('LOCK TABLE financial_loan, planned_loan, financial_expense IN SHARE ROW EXCLUSIVE MODE')
    await db.query('CREATE TEMP TABLE loan_before ON COMMIT DROP AS ' + totals)
    await db.query(body)
    if (!complete(await inspect(db))) throw new Error('Incomplete loan schema')
    const changed = await db.query('SELECT EXISTS (SELECT * FROM pg_temp.loan_before EXCEPT ' + totals + ') AS changed')
    if (changed.rows[0].changed) throw new Error('Loan reconciliation failed')
    await db.query('COMMIT')
    return 'migrated and reconciled'
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}
