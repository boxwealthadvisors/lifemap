import { amount, annualRate, cash, isActive, iso, monthDiff, months, ratio, retirement, sum } from './common.js'
import { project } from './project.js'

const flows = ['disbursement', 'instalment', 'principal', 'interest', 'fees', 'financedFees', 'capitalised', 'prepayment', 'payment']
function group(list, key) {
  const groups = new Map()
  for (const row of list) {
    const period = key(row)
    if (!groups.has(period)) groups.set(period, { period, opening: row.opening })
    const output = groups.get(period)
    for (const k of flows) output[k] = cash((output[k] || 0) + row[k])
    output.closing = row.closing
  }
  return [...groups.values()]
}

function series(projects, today, opening) {
  const byMonth = new Map()
  let last = today
  for (const projection of projects) {
    for (const row of projection.schedule) {
      const period = row.date.slice(0, 7)
      if (!byMonth.has(period)) byMonth.set(period, {})
      const out = byMonth.get(period)
      for (const k of flows) out[k] = cash((out[k] || 0) + row[k])
      if (row.date > last) last = row.date
    }
  }
  const monthly = []
  if (byMonth.size) {
    for (let i = 0; i <= monthDiff(today, last); i++) {
      const period = months(today, i).slice(0, 7)
      const row = byMonth.get(period) || {}
      for (const k of flows) row[k] ??= 0
      const closing = cash(opening + row.disbursement + row.capitalised + row.financedFees - row.principal - row.prepayment)
      monthly.push({ period, opening, ...row, closing })
      opening = closing
    }
  }
  const financialYears = group(monthly, r => {
    const year = Number(r.period.slice(0, 4)) - Number(Number(r.period.slice(5)) < 4)
    return year + '-' + String(year + 1).slice(2)
  })
  return { monthly, annual: group(monthly, r => r.period.slice(0, 4)), financialYears }
}

function composition(list) {
  const result = {}
  for (const field of ['type', 'category', 'borrower', 'entity', 'lender', 'rateType', 'status', 'secured']) {
    const groups = new Map()
    for (const loan of list) {
      const label = field === 'secured' && loan.secured != null ? loan.secured ? 'Secured' : 'Unsecured'
        : loan[field] || 'Unspecified'
      if (!groups.has(label)) groups.set(label, { label, value: 0, ids: [] })
      const item = groups.get(label)
      item.ids.push(loan.id)
      item.value = item.value != null && amount(loan.balance) ? cash(item.value + loan.balance) : null
    }
    result[field] = [...groups.values()]
  }
  return result
}

export function analyse(loans, context = {}) {
  const { today, age, annualIncome, annualExpenses, assetsValue } = context
  const warnings = []
  const active = loans.filter(isActive)
  const inr = active.filter(l => !l.currency || l.currency === 'INR')
  const current = inr.filter(l => l.status === 'current')
  const planned = inr.filter(l => l.status === 'planned')
  const included = context.includePlanned ? inr : current
  const projections = included.map(l => project(l, context))
  const complete = iso(today) && projections.every(p => p.status === 'ok')
  const principalOf = list => list.every(l => amount(l.balance)) ? sum(list, l => l.balance) : null
  const principal = principalOf(current)
  const outstanding = principal == null ? null : cash(principal + sum(current, l => (l.accruedInterest || 0) + (l.outstandingFees || 0)))
  const weightedRate = principal > 0 && current.every(l => !l.balance || amount(annualRate(l)))
    ? cash(sum(current, l => l.balance * (annualRate(l) || 0)) / principal) : null
  const total = k => complete ? sum(projections, p => p[k]) : null
  const annual = total('annual')
  const debtFreeDate = complete ? projections.map(p => p.closureDate).filter(Boolean).sort().at(-1) || null : null
  const afterDebt = amount(annualIncome) && complete ? cash((annualIncome - annual) / 12) : null
  const debtFreeAge = amount(age) && debtFreeDate ? cash(age + monthDiff(today, debtFreeDate) / 12) : null
  if (inr.length !== active.length) warnings.push('Foreign currency balances excluded from INR totals.')
  if (!complete) warnings.push('Combined repayment estimates are withheld until every selected loan can be projected.')
  if (!amount(annualIncome) || !annualIncome) warnings.push('Repayment ratios require positive income.')
  if (current.some(l => l.secured == null)) warnings.push('Unclassified security is excluded from secured and unsecured subtotals.')
  const includedById = new Map(included.map(l => [l.id, l]))
  const personal = l => l.includeInPlan !== false && !(['company','other'].includes(l.entity) && l.includeInPlan !== true)
  const liability = current.filter(l => personal(l) && l.netWorth !== false)
  const apportioned = liability.every(l => amount(l.balance))
    ? sum(liability, l => (l.balance + (l.accruedInterest || 0) + (l.outstandingFees || 0)) * (l.allocation ?? 100) / 100) : null
  const personalAnnual = complete ? sum(projections, p => {
    const l = includedById.get(p.id)
    return personal(l) && l.cashFlow !== false ? p.annual * (l.contribution ?? 100) / 100 : 0
  }) : null
  const allocationDiffers = included.some(l => !personal(l) || l.netWorth === false || l.cashFlow === false
    || l.allocation != null && l.allocation !== 100 || l.contribution != null && l.contribution !== 100)
  if (allocationDiffers) {
    warnings.push('This view uses the full selected obligations, including any business loans. Personal allocations and exclusions apply separately.')
  }
  const recorded = key => projections.some(p => p[key] != null) ? sum(projections, p => p[key] || 0) : null
  const summary = {
    complete, principal, outstanding, weightedRate, personalOutstanding: apportioned, personalAnnual,
    personalNetWorth: amount(assetsValue) && apportioned != null ? cash(assetsValue - apportioned) : null,
    personalRepaymentToIncome: ratio(personalAnnual, annualIncome), activeCount: current.length, plannedCount: planned.length,
    plannedPrincipal: principalOf(planned), annual, monthly: complete ? cash(annual / 12) : null,
    interest: total('interest'), repayment: total('repayment'), fees: total('fees'), cost: total('cost'),
    nextInterest: total('nextInterest'), nextPrincipal: total('nextPrincipal'),
    lifetimeInterest: projections.length && projections.every(p => p.lifetimeInterest != null) ? total('lifetimeInterest') : null,
    lifetimeCost: projections.length && projections.every(p => p.lifetimeCost != null) ? total('lifetimeCost') : null,
    debtFreeDate, debtFreeAge, paidInterest: recorded('paidInterest'),
    repaymentToIncome: ratio(annual, annualIncome), afterDebt,
    surplus: afterDebt == null || !amount(annualExpenses) ? null : cash((annualIncome - annual - annualExpenses) / 12),
    debtToAssets: ratio(outstanding, assetsValue),
    secured: principalOf(current.filter(l => l.secured === true)), unsecured: principalOf(current.filter(l => l.secured === false)),
    floating: principalOf(current.filter(l => l.rateType === 'floating')),
    overdue: current.some(l => l.overdue != null) ? sum(current, l => l.overdue || 0) : null,
    retirementDate: retirement(context), debtAtRetirement: retirement(context) ? total('debtAtRetirement') : null,
    netWorth: amount(assetsValue) && outstanding != null ? cash(assetsValue - outstanding) : null,
  }
  const timeline = series(complete ? projections : [], today, principal)
  return { today, summary, ...timeline, composition: composition(included), warnings,
    loans: projections.map(p => { const loan = { ...p }; delete loan.schedule; return loan }),
    assumptions: [
      'Monthly means the next 12 months of projected payments divided by 12. Income and expenses are held constant.',
      'Debt today includes recorded outstanding fees and unpaid interest. Historical totals include recorded transactions only.',
      'Future borrowing is counted only in projections that include planned loans. No tax relief or future investment returns assumed.',
    ] }
}
