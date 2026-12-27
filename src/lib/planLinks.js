import { useLifeSheetStore } from '../store/enhanced-store'
import { paymentsPerYear, planLoan } from '../../shared/finance/planLoan.js'
import { memberWorkEnd } from '../../shared/finance/household.js'
import { fractionOf, percentOf } from '../../shared/finance/rates.js'

export const FREQ_PER_YEAR = {
  Weekly: 52,
  Fortnightly: 26,
  Monthly: 12,
  Quarterly: 4,
  'Semi-Annually': 2,
  'Half-yearly': 2,
  Annually: 1,
  Annual: 1,
  Yearly: 1,
  Year: 1,
  'One-time': 1,
  'One time': 1,
}

export function num(v, fallback = 0) {
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : fallback
}

export function annualAmount(expense) {
  const amount = num(expense?.amount ?? expense?.amt)
  return amount * (paymentsPerYear(expense?.frequency || expense?.freq) || 1)
}

export function asList(data, ...keys) {
  if (Array.isArray(data)) return data
  if (!data || typeof data !== 'object') return []
  for (const key of keys) {
    if (Array.isArray(data[key])) return data[key]
  }
  return []
}

export function livingExpensesPresentValue(list, age, lifespan, inflation) {
  const years = Math.max(0, Math.round(num(lifespan, 85) - num(age, 32)))
  const inf = fractionOf(inflation) ?? 0.06
  let pv = 0
  fpLivingExpenses(list).forEach((expense) => {
    const start = num(expense.start_age ?? expense.from, age)
    const end = num(expense.end_age ?? expense.to, lifespan)
    const annual = annualAmount(expense)
    const growth = fractionOf(expense.personal_inflation) ?? inf
    for (let t = 0; t < years; t++) {
      const at = num(age) + t
      if (at < start || at > end) continue
      pv += annual * Math.pow(1 + growth, t) / Math.pow(1 + inf, t)
    }
  })
  return pv
}

export function isLoanLinked(row) {
  return Boolean(row?.loan_id)
}

export function isInsuranceLinked(row) {
  return Boolean(row?.insurance_id)
}

export function unassignedOf(lump, itemised) {
  return Math.max(0, num(lump) - num(itemised))
}

export function floorLump(lump, itemised) {
  return Math.max(num(lump), num(itemised))
}

export function fpLivingExpenses(list) {
  return asList(list, 'expenses').filter((row) => !isLoanLinked(row))
}

export function fpEditableExpenses(list) {
  return asList(list, 'expenses').filter((row) => !isLoanLinked(row) && !isInsuranceLinked(row))
}

/** A loan as the server sends it, in the shape planLoan() takes. Detailed-register loans bring their own share and schedule. */
export function planLoanOf(l) {
  const own = Object.hasOwn(l, 'plan_principal')
  return {
    id: l.id,
    n: l.loanName || l.name || l.type || 'Loan',
    v: num(own ? l.plan_principal : l.principal_outstanding ?? l.amount),
    emi: num(own ? l.plan_emi : l.emi),
    freq: own ? 'Monthly' : l.frequency || l.freq || 'Monthly',
    rate: num(l.rate ?? l.interestRate),
    end: l.end_date || null,
    schedule: l.plan_schedule || null,
  }
}

/** Years from now until a goal's money is needed: its calendar year when saved, otherwise its age. */
export function goalYears(g, age) {
  const now = new Date().getFullYear()
  const year = num(g.target_year ?? g.targetYear) || num(String(g.target_date || '').slice(0, 4))
  if (year) return Math.max(0, Math.round(year - now))
  const at = num(g.target_age ?? g.custom_data?.lifemap?.at)
  return at && age ? Math.max(0, Math.round(at - age)) : 5
}

export function splitAssets(assets) {
  const rows = asList(assets, 'assets').filter((a) => !isFutureStart(assetStartRaw(a)))
  const financial = rows
    .filter((a) => (a.tag || '') !== 'Personal')
    .reduce((s, a) => s + num(a.current_value ?? a.val), 0)
  const personal = rows
    .filter((a) => (a.tag || '') === 'Personal')
    .reduce((s, a) => s + num(a.current_value ?? a.val), 0)
  return { financial, personal, total: financial + personal }
}


export function isCashCategory(cat) {
  return /cash/i.test(String(cat || ''))
}

export function isIncomeFundCategory(cat) {
  return /income\s*fund/i.test(String(cat || ''))
}

function assetCat(a) {
  return a?.category || a?.custom_data?.cat || a?.cat
}

/* Income payouts apply from the schedule fields, not only the Income fund label. */
export function hasIncomeSchedule(a) {
  const cd = a?.custom_data || {}
  const inc = num(a?.income_amount ?? cd.incomeAmount ?? a?.inc)
  const start = a?.income_start_date ?? cd.incomeStartDate ?? a?.incFrom
  return inc > 0 && start != null && String(start).trim() !== ''
}

export function isIncomeLikeAsset(a) {
  return isIncomeFundCategory(assetCat(a))
}

export function calendarYearsFromNow(raw) {
  if (raw == null || raw === '') return null
  const y = new Date(raw).getFullYear()
  if (!Number.isFinite(y)) return null
  return y - new Date().getFullYear()
}

export function assetStartYear(raw) {
  const y = calendarYearsFromNow(raw)
  if (y == null) return 0
  return Math.max(0, y)
}

function assetStartRaw(a) {
  const cd = a?.custom_data || {}
  return a?.start_date ?? cd.startDate ?? a?.start
}

export function isFutureStart(raw) {
  if (raw == null || raw === '') return false
  const d = new Date(raw)
  if (!Number.isFinite(d.getTime())) return false
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  d.setHours(0, 0, 0, 0)
  return d.getTime() > today.getTime()
}

/* Cash on the register is one shared 0% pool, including every Cash-category row held today. Cash with a later start date is
   savings to be moved then: it is not in today's total, and moving it from this pool to itself changes nothing. */
export function cashHoldings(assets) {
  return asList(assets, 'assets')
    .filter((a) => isCashCategory(a.category || a.custom_data?.cat || a.cat))
    .filter((a) => (a.tag || '') !== 'Personal' && !isFutureStart(assetStartRaw(a)))
    .reduce((s, a) => s + num(a.current_value ?? a.val), 0)
}

/* Dated holdings leave the growing pool on the maturity date and land in cash.
   A contracted maturity value is the amount that moves; otherwise the engine
   compounds today's value at the plan return until that date. */
export function assetMaturityRows(assets) {
  const now = new Date().getFullYear()
  return asList(assets, 'assets')
    .filter((a) => (a.tag || '') !== 'Personal')
    .filter((a) => !isCashCategory(a.category || a.custom_data?.cat || a.cat))
    .filter((a) => !isIncomeLikeAsset(a))
    .map((a) => {
      const cd = a.custom_data || {}
      const raw = a.maturity_date ?? cd.maturityDate
      if (!raw) return null
      const iso = String(raw).match(/^(\d{4})-\d{2}-\d{2}/)
      const year = iso ? Number(iso[1]) : new Date(raw).getFullYear()
      if (!Number.isFinite(year)) return null
      const startRaw = assetStartRaw(a)
      const startY = assetStartYear(startRaw)
      const amount = num(a.current_value ?? a.val)
      const future = isFutureStart(startRaw)
      return {
        y: year - now,
        startY,
        v: future ? 0 : amount,
        buy: future ? amount : 0,
        mval: num(a.maturity_value ?? cd.maturityValue),
      }
    })
    .filter(Boolean)
}

export function incomeFundRows(assets) {
  return asList(assets, 'assets')
    .filter((a) => (a.tag || '') !== 'Personal')
    .filter((a) => isIncomeLikeAsset(a))
    .map((a) => {
      const cd = a.custom_data || {}
      const matY = calendarYearsFromNow(a.maturity_date ?? cd.maturityDate)
      const incFrom = calendarYearsFromNow(a.income_start_date ?? cd.incomeStartDate)
      const incTo = calendarYearsFromNow(a.income_end_date ?? cd.incomeEndDate)
      const expY = calendarYearsFromNow(a.sip_expiry_date ?? cd.sipExpiryDate)
      const ret = percentOf(a.expected_return) ?? 4.4
      const startRaw = assetStartRaw(a)
      const startY = assetStartYear(startRaw)
      const amount = num(a.current_value ?? a.val)
      const future = isFutureStart(startRaw)
      return {
        startY,
        v: future ? 0 : amount,
        buy: future ? amount : 0,
        ret,
        sip: num(a.sip_amount ?? cd.sipAmount ?? a.sip),
        per: paymentsPerYear(a.sip_frequency || cd.sipFrequency || a.freq || 'One-time'),
        sipRun: expY == null ? null : Math.max(0, expY),
        inc: num(a.income_amount ?? cd.incomeAmount ?? a.inc),
        guaranteed: cd.incomeGuaranteed === true,
        incFrom: incFrom == null ? 999 : incFrom,
        incTo: incTo == null ? -1 : incTo,
        matY: matY == null ? Infinity : matY,
        mval: num(a.maturity_value ?? cd.maturityValue ?? a.mval),
      }
    })
}

/* Future holdings that are not dated and not income funds: they leave cash
   on the start year and then grow at their own expected return. */
export function plannedGrowRows(assets) {
  return asList(assets, 'assets')
    .filter((a) => (a.tag || '') !== 'Personal')
    .filter((a) => !isCashCategory(a.category || a.custom_data?.cat || a.cat))
    .filter((a) => !isIncomeLikeAsset(a))
    .filter((a) => !(a.maturity_date || a.custom_data?.maturityDate))
    .map((a) => {
      const startRaw = assetStartRaw(a)
      const startY = assetStartYear(startRaw)
      const v = num(a.current_value ?? a.val)
      if (!isFutureStart(startRaw) || v <= 0) return null
      return { y: startY, v, ret: percentOf(a.expected_return) } // no rate of its own: the plan's
    })
    .filter(Boolean)
}

/* Every future non-cash row draws this amount from cash on its start year,
   including personal purchases that never enter the freedom pool. */
export function plannedCashDraws(assets) {
  return asList(assets, 'assets')
    .filter((a) => !isCashCategory(a.category || a.custom_data?.cat || a.cat))
    .map((a) => {
      const startRaw = assetStartRaw(a)
      const startY = assetStartYear(startRaw)
      const v = num(a.current_value ?? a.val)
      if (!isFutureStart(startRaw) || v <= 0) return null
      return { y: startY, v }
    })
    .filter(Boolean)
}

export function workAnnual(list) {
  return asList(list, 'workAssets', 'assets', 'data')
    .reduce((s, row) => s + num(row.amount ?? row.amt), 0)
}

export function combinedSalary(profile, workRows) {
  return floorLump(profile?.current_annual_gross_income, workAnnual(workRows))
}

export function combinedAssets(profile, assetRows) {
  const split = splitAssets(assetRows)
  const lumpTotal = num(profile?.total_asset_gross_market_value)
  const lumpPersonal = num(profile?.personal_asset_value)
  // The total includes personal items, so a listed one must not also stay inside the financial part.
  const personal = floorLump(lumpPersonal, split.personal)
  return {
    financial: floorLump(unassignedOf(lumpTotal, personal), split.financial),
    personal,
    unassigned: unassignedOf(lumpTotal, split.total),
    itemised: split.total,
  }
}

export function horizonYears(age, lifespan) {
  return Math.max(1, Math.round(num(lifespan, 85) - num(age, 32)))
}

export function parseHousehold(raw) {
  let list = raw
  if (typeof list === 'string') {
    try { list = JSON.parse(list) } catch { return [] }
  }
  return Array.isArray(list) ? list : []
}

export function householdAnnual(list) {
  return parseHousehold(list).reduce((s, row) => s + num(row.income), 0)
}

export function combinedWorkUnassigned(profile, workRows) {
  const salary = num(profile?.current_annual_gross_income)
  const itemised = workAnnual(workRows)
  const tenure = Math.max(1, num(profile?.work_tenure_years, 28))
  return unassignedOf(salary, itemised) * tenure
}

function projectSip({ initial, sip, freq, rate, years, expiry }) {
  const growth = 1 + num(rate)
  const per = FREQ_PER_YEAR[freq] || 0
  const annualSip = num(sip) * per
  let remainingSipYears = years
  if (expiry) {
    const left = (new Date(expiry) - new Date()) / (365.25 * 24 * 3600 * 1000)
    remainingSipYears = Math.max(0, Math.min(years, left))
  }
  let value = num(initial)
  for (let t = 0; t < years; t++) {
    value = value * growth + (t < remainingSipYears ? annualSip : 0)
  }
  return value
}

export function publishPlanToStore({
  profile,
  assets,
  work,
  expenses,
  loans,
  goals,
  assumptions,
}) {
  const store = useLifeSheetStore.getState()
  const age = num(profile?.age ?? assumptions?.age, 32)
  const assetsCombined = combinedAssets(profile, assets)
  const inflation = num(assumptions?.inflationRate ?? profile?.inflation_rate, 0.06)
  const incomeGrowth = num(assumptions?.incomeGrowthRate ?? profile?.income_growth_rate, 0.08)
  const assetGrowth = num(assumptions?.assetGrowthRate ?? profile?.asset_growth_rate, 0.11)
  const equitySplit = num(assumptions?.assetEquitySplit, 0.6)
  const equityGrowth = num(assumptions?.equityGrowthRate ?? assumptions?.assetEquityGrowthRate ?? profile?.equity_growth_rate, 0.15)
  const debtGrowth = num(assumptions?.debtGrowthRate ?? assumptions?.assetDebtGrowthRate ?? profile?.debt_growth_rate, 0.07)
  const tenure = num(profile?.work_tenure_years, 28)
  const lifespan = num(profile?.lifespan_years ?? assumptions?.lifespanYears, 85)
  const years = horizonYears(age, lifespan)
  const workTillAge = age + tenure
  const currentYear = new Date().getFullYear()
  const assetRows = asList(assets, 'assets')
  const workRows = asList(work, 'workAssets', 'assets', 'data')
  const expenseRows = asList(expenses, 'expenses')
  // Never write personal plan shares or monthly equivalents back into the loan register.
  const loanRows = asList(loans, 'loans').map(loan => {
    if (!Object.hasOwn(loan, 'plan_principal')) return loan
    return { ...loan, principalOutstanding: num(loan.plan_principal), emi: num(loan.plan_emi) }
  })
  const household = parseHousehold(profile?.household)

  const loanCosts = asList(loans, 'loans').map((loan) => planLoan(planLoanOf(loan), { horizon: years + 1 }))
  const portfolioSeries = {}
  const incomeSeries = {}
  const expenseSeries = {}
  const emiSeries = {}
  const unassignedAssets = assetsCombined.unassigned
  const salaryLump = num(profile?.current_annual_gross_income)

  for (let yearOffset = 0; yearOffset <= years; yearOffset++) {
    const year = currentYear + yearOffset
    let portfolio = 0
    assetRows.forEach((asset) => {
      const extra = asset.custom_data || {}
      portfolio += projectSip({
        initial: num(asset.current_value),
        sip: num(asset.sip_amount ?? extra.sipAmount),
        freq: asset.sip_frequency || extra.sipFrequency || '',
        rate: fractionOf(asset.expected_return) ?? assetGrowth,
        years: yearOffset,
        expiry: asset.sip_expiry_date || extra.sipExpiryDate || '',
      })
    })
    if (unassignedAssets > 0) {
      portfolio += unassignedAssets * equitySplit * Math.pow(1 + equityGrowth, yearOffset)
      portfolio += unassignedAssets * (1 - equitySplit) * Math.pow(1 + debtGrowth, yearOffset)
    }
    portfolioSeries[year] = Math.round(portfolio)

    let income = 0
    const at = age + yearOffset
    if (at < workTillAge) {
      income += salaryLump * Math.pow(1 + incomeGrowth, yearOffset)
    }
    workRows.forEach((row) => {
      const endAge = num(row.endAge ?? row.end, 65)
      if (at <= endAge) {
        const rate = fractionOf(row.growthRate) ?? 0.05
        income += num(row.amount ?? row.amt) * Math.pow(1 + rate, yearOffset)
      }
    })
    household.forEach((row) => {
      const { age: own, till } = memberWorkEnd(row, { age, workTill: workTillAge })
      const amt = num(row.income)
      if (amt > 0 && own + yearOffset <= till) {
        income += amt * Math.pow(1 + num(row.g ?? row.growth, incomeGrowth * 100) / 100, yearOffset)
      }
    })
    incomeSeries[year] = Math.round(income)

    let living = 0
    fpLivingExpenses(expenseRows).forEach((expense) => {
      const start = num(expense.start_age, age)
      const end = num(expense.end_age, lifespan)
      const at = age + yearOffset
      if (at < start || at > end) return
      const rate = fractionOf(expense.personal_inflation) ?? inflation
      living += annualAmount(expense) * Math.pow(1 + rate, yearOffset)
    })
    expenseSeries[year] = Math.round(living)

    emiSeries[year] = Math.round(loanCosts.reduce((sum, plan) => sum + (plan.years[yearOffset]?.paid || 0), 0))
  }

  store.setDetailAssets(portfolioSeries)
  store.setDetailIncome(incomeSeries)
  store.setDetailExpenses(expenseSeries)
  store.setDetailEmi(emiSeries)
  store.hydrateMainInputs({
    age,
    income0: salaryLump + workAnnual(work) + householdAnnual(household),
    workTenureYears: tenure,
    assets0: assetsCombined.financial + assetsCombined.personal,
    expenses0: fpLivingExpenses(expenseRows).reduce((s, e) => s + annualAmount(e), 0),
    g_income: incomeGrowth,
    r_assets: assetGrowth,
    i_expenses: inflation,
    lifespanYears: lifespan,
  })
  store.setLoans(loanRows)
  store.setExpenses(expenseRows)
  store.setGoals(asList(goals, 'goals'))
}
