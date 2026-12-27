import { cash, periods } from '../../shared/finance/common.js'
import { memberWorkEnd } from '../../shared/finance/household.js'
import { requireLoan } from './access.js'

export const todayInIndia = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(new Date())
export const numberOrNull = n => n == null || n === '' || !Number.isFinite(Number(n)) ? null : Number(n)
export const frequencies = {
  monthly: 'Monthly', quarterly: 'Quarterly', 'half-yearly': 'Half-yearly', annual: 'Yearly',
  weekly: 'Weekly', fortnightly: 'Fortnightly', once: 'One-time', custom: 'Custom',
}
export function frequency(value) {
  const f = String(value || '').trim().toLowerCase()
  if (Object.hasOwn(frequencies, f)) return f
  if (['semi-annually', 'half yearly'].includes(f)) return 'half-yearly'
  if (['annually', 'yearly', 'year'].includes(f)) return 'annual'
  if (['one-time', 'one time'].includes(f)) return 'once'
  return null
}

function sumKnown(items) {
  return items.length ? cash(items.reduce((sum, n) => sum + n, 0)) : null
}

// Register rows are selected by owner, never by a client-supplied profile or advisory team ID.
export async function profileContext(db, userId) {
  const rows = async sql => (await db.query(sql, [userId])).rows
  const [profile] = await rows(`SELECT age, work_tenure_years, current_annual_gross_income, household,
    total_asset_gross_market_value, personal_asset_value FROM financial_profile
    WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1`)
  const age = profile?.age ?? null
  const retirementAge = age != null && profile.work_tenure_years != null ? age + profile.work_tenure_years : null
  const today = todayInIndia()
  const work = await rows('SELECT id, stream, amount, end_age FROM work_assets WHERE user_id=$1 ORDER BY id')
  const household = Array.isArray(profile?.household) ? profile.household : []
  const active = end => age == null || end == null || Number(end) >= age
  const annualIncome = sumKnown([
    profile?.current_annual_gross_income,
    ...work.filter(w => active(w.end_age)).map(w => w.amount),
    ...household.filter(h => { const { age: own, till } = memberWorkEnd(h, { age, workTill: retirementAge }); return own == null || own <= till }).map(h => h?.income),
  ].map(numberOrNull).filter(n => n != null))
  const costs = await rows(`SELECT id, COALESCE(description,subcategory,category) AS name,
    amount, frequency, expiry::text, start_age, end_age, loan_id,
    to_jsonb(financial_expense)->>'insurance_id' AS insurance_id, rai_manual, rai_inactive
    FROM financial_expense WHERE user_id=$1 AND (loan_id IS NULL OR rai_manual) ORDER BY id`)
  const living = costs.filter(c => !c.loan_id && !c.rai_inactive && (!c.expiry || c.expiry >= today)
    && active(c.end_age) && (age == null || c.start_age == null || c.start_age <= age))
  const expenses = living.map(c => {
    const f = frequency(c.frequency)
    const count = f === 'once' ? 1 : periods[f]
    return count && c.amount != null ? count * Number(c.amount) : null
  })
  const assets = await rows(`SELECT id,name,current_value AS value,tag,start_date::text,
    COALESCE(category,custom_data->>'cat') AS category FROM assets WHERE user_id=$1 ORDER BY id`)
  const owned = assets.filter(a => (!a.start_date || a.start_date <= today) && a.value != null)
  const personal = numberOrNull(profile?.personal_asset_value)
  const gross = numberOrNull(profile?.total_asset_gross_market_value)
  const total = pred => sumKnown(owned.filter(pred).map(a => Number(a.value)))
  const liquidAssets = total(a => a.tag !== 'Personal' && /cash/i.test(a.category))
  const assetsValue = !owned.length && gross == null && personal == null ? null : cash(
    Math.max((gross || 0) - (personal || 0), total(a => a.tag !== 'Personal') || 0)
      + Math.max(personal || 0, total(a => a.tag === 'Personal') || 0))
  const goals = await rows(`SELECT id,COALESCE(name,description) AS name,COALESCE(target_amount,amount) AS amount
    FROM financial_goal WHERE user_id=$1 ORDER BY id`)
  return {
    today, age, retirementAge, annualIncome, annualExpenses: expenses.some(n => n == null) ? null : sumKnown(expenses),
    assetsValue, liquidAssets,
    goals: goals.map(g => ({ ...g, amount: numberOrNull(g.amount) })),
    assets: assets.map(a => ({ id: a.id, name: a.name, value: numberOrNull(a.value) })),
    workAssets: work.map(w => ({ id: w.id, name: w.stream })),
    insurance: await rows(`SELECT id,concat_ws(' · ',policy_type,provider) AS name
      FROM financial_insurance WHERE user_id=$1 ORDER BY id`),
    expenses: costs.filter(c => !c.insurance_id).map(c => ({ id: c.id, name: c.name })),
  }
}

// Re-check every reference inside the transaction, including nested collateral and cross-loan goal totals.
export async function checkLinks(db, userId, id, loan) {
  const refs = [
    ['work_assets', [loan.workAssetId]],
    ['assets', [loan.assetId, ...loan.collateral.map(c => c.assetId)]],
    ['financial_insurance', [loan.insuranceId, ...loan.collateral.map(c => c.insuranceId)]],
    ['financial_expense', [loan.expenseId]],
  ]
  for (const [table, links] of refs) {
    const ids = [...new Set(links.filter(Boolean))]
    if (!ids.length) continue
    const found = await db.query(`SELECT id FROM ${table} WHERE user_id=$1 AND id=ANY($2::int[]) FOR SHARE`, [userId, ids])
    requireLoan(found.rows.length === ids.length, 'A linked record is unavailable.')
  }
  requireLoan(!loan.goalFunding || loan.goalId, 'Select a goal for the funded amount.')
  if (!loan.goalId) return
  const goal = await db.query('SELECT COALESCE(target_amount,amount) AS amount FROM financial_goal WHERE user_id=$1 AND id=$2 FOR SHARE', [userId, loan.goalId])
  requireLoan(goal.rows.length, 'The linked goal is unavailable.')
  if (!loan.goalFunding || loan.archived || !['current','planned'].includes(loan.status) || loan.includeInPlan === false) return
  const existing = await db.query(
    `SELECT COALESCE(sum((fields->>'goalFunding')::numeric),0) AS funded FROM (
       SELECT rai_fields AS fields, COALESCE('p-'||rai_origin,'c-'||id) AS key FROM financial_loan
         WHERE user_id=$1 AND NOT rai_archived AND rai_status='current'
       UNION ALL
       SELECT rai_fields,'p-'||id FROM planned_loan WHERE user_id=$1 AND NOT rai_archived AND rai_status='planned'
     ) t WHERE fields->>'goalId'=$2 AND key IS DISTINCT FROM $3 AND fields->>'includeInPlan' IS DISTINCT FROM 'false'`,
    [userId, String(loan.goalId), id])
  const cost = numberOrNull(goal.rows[0].amount)
  requireLoan(cost == null || cash(Number(existing.rows[0].funded) + loan.goalFunding) <= cost,
    'Total loan funding exceeds the linked goal amount.')
}
