import { profileAssumptions, setPlanAssumptions } from './planAssumptions.js'
import ApiService from '../services/api'
import { memberWorkEnd } from '../../shared/finance/household.js'
import { percentOf, percentSaved, unclearFraction, unclearPercent } from '../../shared/finance/rates.js'
import {
  annualAmount,
  asList,
  assetMaturityRows,
  cashHoldings,
  combinedAssets,
  incomeFundRows,
  isCashCategory,
  isIncomeFundCategory,
  plannedCashDraws,
  plannedGrowRows,
  fpEditableExpenses,
  fpLivingExpenses,
  goalYears,
  isFutureStart,
  num,
  parseHousehold,
  planLoanOf,
  publishPlanToStore,
} from './planLinks'

const PAGES = {
  fp: '/lifemap/fp-calculator.html',
  assets: '/lifemap/assets.html',
  work: '/lifemap/work-assets.html',
  goals: '/lifemap/goals.html',
  loans: '/lifemap/loans.html',
  expenses: '/lifemap/expenses.html',
}

export function mockupSrc(page) {
  return PAGES[page] || PAGES.fp
}

export function emptyMockupState(page) {
  if (page === 'assets') return { ROWS: [], UNASSIGNED: 0, GOALS: [] }
  if (page === 'work') return { ROWS: [], UNASSIGNED: 0 }
  if (page === 'goals') return { ROWS: [], ASSETS: [], INCOMES: [] }
  if (page === 'loans') return { ROWS: [], PLAN: [] }
  if (page === 'expenses') return { ROWS: [], SOURCES: [] }
  if (page === 'fp') {
    return {
      S: {
        age: 0,
        salary: 0,
        gSal: 8,
        workTill: 60,
        finAssets: 0,
        personalAssets: 0,
        assetMaturities: [],
        incomeFunds: [],
        plannedGrows: [],
        plannedDraws: [],
        cashNow: 0,
        loans: [],
        goals: [],
        exp: [],
        expRegister: [],
        gRet: 12,
        gInf: 6,
        lifeTo: 90,
        work: [],
        household: [],
      },
    }
  }
  return {}
}

const thisYear = () => new Date().getFullYear()

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
// Old records can hold anything where a list of links belongs. Keep what can be read and never fail on the rest.
const linkRows = (list) => (Array.isArray(list) ? list.filter(isObject) : [])
const extrasOf = (row) => (isObject(row.custom_data) ? row.custom_data : {})

// <input type="date"> only accepts YYYY-MM-DD, so trim anything timestamp-shaped.
const asDateInput = (v) => {
  if (v == null || v === '') return ''
  const s = String(v)
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10)
}

function bindFinancialApi(userId, admin) {
  if (admin) {
    return {
      getFinancialProfile: () => ApiService.getFinancialProfileForUser(userId),
      getFinancialAssets: () => ApiService.getFinancialAssetsForUser(userId),
      getWorkAssets: () => ApiService.getWorkAssetsForUser(userId),
      getFinancialGoals: () => ApiService.getFinancialGoalsForUser(userId),
      getFinancialLoans: () => ApiService.getFinancialLoansForUser(userId),
      getPlannedLoans: () => ApiService.getPlannedLoansForUser(userId),
      getFinancialExpenses: () => ApiService.getFinancialExpensesForUser(userId),
    }
  }
  return {
    getFinancialProfile: () => ApiService.getFinancialProfile(userId),
    getFinancialAssets: () => ApiService.getFinancialAssets(userId),
    getWorkAssets: () => ApiService.getWorkAssets(userId),
    getFinancialGoals: () => ApiService.getFinancialGoals(userId),
    getFinancialLoans: () => ApiService.getFinancialLoans(userId),
    getPlannedLoans: () => ApiService.getPlannedLoans(userId),
    getFinancialExpenses: () => ApiService.getFinancialExpenses(userId),
  }
}

const yearOf = (value) => {
  if (!value) return ''
  if (typeof value === 'number') return value
  if (value instanceof Date) return value.getFullYear()
  const text = String(value)
  const match = text.match(/^(\d{4})/)
  return match ? Number(match[1]) : ''
}

function toFpExpense(e, age, life) {
  const once = /^one.?time$/i.test(e.frequency || '')
  return {
    id: e.id,
    n: e.description || e.subcategory || e.category || 'Expense',
    v: annualAmount(e),
    from: num(e.start_age ?? e.from, age),
    to: once ? num(e.start_age ?? e.from, age) : num(e.end_age ?? e.to, life),
    inf: percentOf(e.personal_inflation),
    loanId: e.loan_id || e.loanId || null,
    insId: e.insurance_id || e.insId || null,
    saved: true,
  }
}

function linkedLoanId(row) {
  return row?.loan_id || row?.loanId || null
}

function toExpenseRow(e, age, life) {
  const freq = e.frequency === 'Semi-Annually' ? 'Half-yearly' : (e.frequency === 'Yearly' ? 'Annually' : (e.frequency || 'Monthly'))
  const fromRaw = e.start_age ?? e.from
  const fromN = fromRaw == null || fromRaw === '' ? 0 : num(fromRaw)
  return {
    id: e.id,
    version: e.row_version,
    cat: e.category || 'Other',
    sub: e.description || e.subcategory || '',
    type: e.need_type || e.tag_for || e.type || 'Need',
    amt: num(e.amount ?? e.amt),
    freq: e.freq || freq,
    inf: percentOf(e.personal_inflation),
    check: unclearFraction(e.personal_inflation),
    from: fromN > 0 ? fromN : (age || 32),
    to: num(e.end_age ?? e.to, life || 90),
    src: e.payment_from || e.src || '',
    notes: e.notes || '',
    loanId: linkedLoanId(e),
    insId: e.insurance_id || e.insId || null,
    saved: true,
  }
}

export async function loadMockupState(page, userId, options = {}) {
  const api = bindFinancialApi(userId, options.admin)
  try {
  const profileRes = await api.getFinancialProfile()
  const profile = profileRes?.profile || null
  const assumptions = profileAssumptions(profile)
  setPlanAssumptions(userId, options.admin, assumptions)
  const age = assumptions.age

  if (page === 'fp') {
    const [assetsRes, loansRes, goalsRes, expensesRes, workRes] = await Promise.all([
      api.getFinancialAssets(),
      api.getFinancialLoans(),
      api.getFinancialGoals(),
      api.getFinancialExpenses(),
      api.getWorkAssets(),
    ])
    const assetsCombined = combinedAssets(profile, assetsRes)
    const salary = num(profile?.current_annual_gross_income)
    const workList = asList(workRes, 'workAssets', 'assets', 'data')
    const planner = { age, workTill: age + num(profile?.work_tenure_years, 28) }
    const household = parseHousehold(profile?.household).filter(isObject).map((m, i) => ({
      id: m.id || `hh-${i}`,
      version: profile?.household_versions?.[i],
      n: m.n || m.name || '',
      rel: m.rel || m.relation || 'Spouse',
      age: num(m.age),
      income: num(m.income),
      g: percentSaved(m.g ?? m.growth) ?? percentOf(assumptions.incomeGrowthRate),
      workTill: memberWorkEnd(m, planner).till,
      assumed: memberWorkEnd(m, planner).assumed,
      check: m.gSet !== true && unclearPercent(m.g ?? m.growth),
      rateSet: m.gSet === true || undefined,
      asSaved: { workTill: num(m.workTill ?? m.work_till) },
      saved: true,
    }))

    return {
      S: {
        age,
        salary,
        gSal: percentOf(assumptions.incomeGrowthRate),
        workTill: age + num(profile?.work_tenure_years, 28),
        finAssets: assetsCombined.financial,
        personalAssets: assetsCombined.personal,
        base: profile, // as saved, so an edit can say what it was made from
        assetMaturities: assetMaturityRows(assetsRes),
        incomeFunds: incomeFundRows(assetsRes),
        plannedGrows: plannedGrowRows(assetsRes),
        plannedDraws: plannedCashDraws(assetsRes),
        cashNow: cashHoldings(assetsRes),
        loans: asList(loansRes, 'loans').map((l) => ({ ...planLoanOf(l), saved: true })),
        goals: asList(goalsRes, 'goals').map((g) => ({
          id: g.id,
          n: g.description || g.name || '',
          v: num(g.target_amount ?? g.amount),
          yrs: goalYears(g, age),
          span: num(g.span_years, 1),
          inf: percentSaved(g.inflation_pct),
          saved: true,
        })),
        exp: fpEditableExpenses(expensesRes).map((e) => toFpExpense(e, age, assumptions.lifespanYears)),
        expRegister: fpLivingExpenses(expensesRes).map((e) => toFpExpense(e, age, assumptions.lifespanYears)),
        gRet: percentOf(assumptions.assetGrowthRate),
        gInf: percentOf(assumptions.inflationRate),
        lifeTo: assumptions.lifespanYears || 85,
        work: workList.map((r, i) => ({
          id: r.id,
          name: r.stream || r.name || `Income ${i + 1}`,
          amt: num(r.amount ?? r.amt),
          g: percentOf(r.growthRate) ?? 5,
          end: num(r.endAge ?? r.end, 65),
        })),
        household,
      },
    }
  }

  if (page === 'assets') {
    const [res, goalsRes] = await Promise.all([
      api.getFinancialAssets(),
      api.getFinancialGoals(),
    ])
    const ROWS = asList(res, 'assets').map((a) => {
      const cd = extrasOf(a)
      const held = a.category || cd.cat || cd.subType
      const typed = cd.expectedReturn
      return {
        id: a.id,
        version: a.row_version,
        name: a.name || '',
        cat: (() => {
          const raw = a.category || cd.cat || cd.subType || 'Other'
          if (isCashCategory(raw)) return 'Cash'
          if (isIncomeFundCategory(raw)) return 'Income fund'
          return raw
        })(),
        tag: a.tag || 'Investment',
        val: num(a.current_value),
        sip: num(a.sip_amount ?? cd.sipAmount),
        freq: a.sip_frequency || cd.sipFrequency || 'Monthly',
        exp: a.sip_expiry_date || cd.sipExpiryDate || '',
        ret: isCashCategory(held) ? 0 : percentOf(a.expected_return) ?? (isIncomeFundCategory(held) ? 4.4 : null),
        // Up to v0.5 a blank return was saved as 0, and a figure up to 1% without converting it.
        check: !isCashCategory(held) && cd.retSet !== true && (unclearFraction(a.expected_return, typed) || (num(a.expected_return, 1) === 0 && a.tag !== 'Personal')),
        planned: isFutureStart(a.start_date ?? cd.startDate),
        guar: cd.incomeGuaranteed === true,
        rateSet: cd.retSet === true || undefined,
        start: asDateInput(a.start_date ?? cd.startDate),
        mat: asDateInput(a.maturity_date ?? cd.maturityDate),
        mval: num(a.maturity_value ?? cd.maturityValue),
        inc: num(a.income_amount ?? cd.incomeAmount),
        incFrom: asDateInput(a.income_start_date ?? cd.incomeStartDate),
        incTo: asDateInput(a.income_end_date ?? cd.incomeEndDate),
        notes: a.notes || cd.notes || '',
        earmarks: linkRows(cd.goalEarmarks).map((e) => ({
          id: e.goalId || e.id,
          name: e.goalName || e.name || '',
          pct: num(e.percent ?? e.pct),
        })),
        saved: true,
      }
    })
    return {
      ROWS,
      UNASSIGNED: combinedAssets(profile, res).unassigned,
      GOALS: asList(goalsRes, 'goals').map((g) => ({
        id: g.id,
        name: g.description || g.name || 'Goal',
      })),
    }
  }

  if (page === 'work') {
    const res = await api.getWorkAssets()
    const list = asList(res, 'workAssets', 'assets', 'data')
    const colors = [
      '#2f6fd0', '#0d8a78', '#e9a23b', '#c94f70', '#7b61c9',
      '#2a9dce', '#d65a31', '#5a9e3d', '#b35c9c', '#8c6d31',
    ]
    const gSal = percentOf(assumptions.incomeGrowthRate)
    const workTill = age + Math.max(1, num(profile?.work_tenure_years, 28))
    const household = parseHousehold(profile?.household).filter(isObject)
    const locked = [{
      id: 'lock-salary',
      locked: true,
      kind: 'salary',
      base: profile,
      c: '#003c8f',
      name: 'Salary (take-home)',
      amt: num(profile?.current_annual_gross_income),
      g: gSal,
      check: unclearFraction(profile?.income_growth_rate),
      end: workTill,
      notes: 'Linked to FP Calculator',
      saved: true,
    }]
    household.forEach((m, i) => {
      const work = memberWorkEnd(m, { age, workTill })
      locked.push({
        id: `lock-hh-${m.id || i}`,
        locked: true,
        kind: 'household',
        hhIndex: i,
        hhId: m.id || `hh-${i}`,
        version: profile?.household_versions?.[i],
        c: colors[(i + 1) % colors.length],
        name: `${m.n || 'Family member'} · ${m.rel || 'family'}`,
        amt: num(m.income),
        g: percentSaved(m.g ?? m.growth) ?? gSal,
        check: m.gSet !== true && unclearPercent(m.g ?? m.growth),
        age: work.age, // Their own age now: `end` is theirs too.
        end: work.till,
        rateSet: m.gSet === true || undefined,
        assumed: work.assumed,
        asSaved: { end: num(m.workTill ?? m.work_till) },
        notes: 'Linked to Family members on FP Calculator',
        saved: true,
      })
    })
    const ROWS = locked.concat(list.map((r, i) => ({
      id: r.id,
      version: r.row_version,
      c: r.color || colors[i % colors.length],
      name: r.stream || r.name || '',
      amt: num(r.amount),
      g: percentOf(r.growthRate) ?? 5,
      check: unclearFraction(r.growthRate),
      end: num(r.endAge, 65),
      notes: r.notes || '',
      saved: true,
    })))
    return {
      ROWS,
      AGE: age,
      UNASSIGNED: 0,
    }
  }

  if (page === 'goals') {
    const [res, assetsRes, workRes] = await Promise.all([
      api.getFinancialGoals(),
      api.getFinancialAssets(),
      api.getWorkAssets(),
    ])
    const lm = (g) => (isObject(extrasOf(g).lifemap) ? extrasOf(g).lifemap : {})
    const ROWS = asList(res, 'goals').map((g) => {
      const extra = lm(g)
      const yrs = goalYears(g, age)
      const at = age ? age + yrs : num(g.target_age ?? extra.at, 40)
      return {
        id: g.id,
        version: g.row_version,
        name: g.description || g.name || '',
        cat: g.category || extra.cat || 'Other',
        flex: g.flexibility || extra.flex || 'Committed',
        cost: num(g.target_amount ?? g.amount),
        at,
        yrs,
        span: num(g.span_years ?? extra.span, 1),
        inf: percentSaved(g.inflation_pct),
        typed: extra.inf,
        rateSet: extra.infSet === true || undefined,
        check: extra.infSet !== true && (unclearPercent(g.inflation_pct, extra.inf) || num(g.inflation_pct, 1) === 0),
        notes: g.notes || extra.notes || '',
        links: linkRows(extrasOf(g).linkedAssets ?? extra.linkedAssets).map((a) => ({
          id: a.assetId || a.id,
          name: a.assetName || a.name || '',
          pct: num(a.percent ?? a.pct),
        })),
        incomeLinks: linkRows(extrasOf(g).linkedIncomes ?? extra.linkedIncomes).map((a) => ({
          id: a.incomeId || a.id,
          name: a.incomeName || a.name || '',
          pct: num(a.percent ?? a.pct),
        })),
        saved: true,
      }
    })
    const INCOMES = []
    if (num(profile?.current_annual_gross_income) > 0) {
      INCOMES.push({ id: 'salary', name: 'Your salary' })
    }
    asList(workRes, 'workAssets', 'assets', 'data').forEach((r) => {
      INCOMES.push({
        id: r.id,
        name: r.stream || r.name || 'Income stream',
      })
    })
    parseHousehold(profile?.household).filter(isObject).forEach((m, i) => {
      const name = m.n || m.name || `Family member ${i + 1}`
      if (num(m.income) > 0) {
        INCOMES.push({ id: m.id || `hh-${i}`, name: `${name} · ${m.rel || 'family'}` })
      }
    })
    return {
      ROWS,
      AGE: age,
      RET: percentOf(assumptions.assetGrowthRate),
      GINF: percentOf(assumptions.inflationRate),
      ASSETS: asList(assetsRes, 'assets')
        .filter((a) => (a.tag || '') !== 'Personal')
        .map((a) => ({
          id: a.id,
          name: a.name || 'Asset',
        })),
      INCOMES,
    }
  }

  if (page === 'loans') {
    const [res, plannedRes] = await Promise.all([
      api.getFinancialLoans(),
      api.getPlannedLoans(),
    ])
    const ROWS = asList(res, 'loans').map((l) => ({
      id: l.id,
      version: l.row_version,
      prov: l.lender || l.provider || '',
      name: l.loanName || l.name || '',
      cat: l.type || l.cat || 'Other',
      bal: num(l.principal_outstanding ?? l.amount),
      rate: num(l.rate ?? l.interestRate),
      emi: num(l.emi),
      freq: l.frequency || l.freq || 'Monthly',
      notes: l.notes || '',
      end: yearOf(l.end_date) || '',
      plan: planLoanOf(l),
      saved: true,
    }))
    const PLAN = asList(plannedRes, 'plannedLoans', 'loans').map((l) => ({
      id: l.id,
      version: l.row_version,
      prov: l.lender || '',
      name: l.name || '',
      cat: l.type || 'Other',
      bal: num(l.principal),
      rate: num(l.rate),
      emi: num(l.emi),
      freq: l.frequency || 'Monthly',
      start: num(l.start_year, thisYear() + 1),
      notes: l.notes || '',
      saved: true,
    }))
    return { ROWS, PLAN }
  }

  if (page === 'expenses') {
    const [res, assetsRes] = await Promise.all([
      api.getFinancialExpenses(),
      api.getFinancialAssets(),
      api.getFinancialLoans(),
    ])
    const life = assumptions.lifespanYears || 90
    const ROWS = asList(res, 'expenses').map((e) => toExpenseRow(e, age, life))
    const SOURCES = asList(assetsRes, 'assets')
      .map((a) => a.name)
      .filter(Boolean)
    return { ROWS, AGE: age, LIFE: life, GINF: percentOf(assumptions.inflationRate), SOURCES }
  }

  return null
  } finally {
    refreshPlanStore(userId, options).catch(() => {})
  }
}

export async function refreshPlanStore(userId, options = {}) {
  if (!userId) return
  // Isolated BOX loads must not push one owner's plan into the shared life-sheet store.
  if (options.skipLocalCache || options.strict || options.skipPublish) return
  const api = bindFinancialApi(userId, options.admin)
  const [profileRes, assets, work, expenses, loans, goals] = await Promise.all([
    api.getFinancialProfile(),
    api.getFinancialAssets(),
    api.getWorkAssets(),
    api.getFinancialExpenses(),
    api.getFinancialLoans(),
    api.getFinancialGoals(),
  ])
  const profile = profileRes?.profile || null
  const assumptions = profileAssumptions(profile)
  setPlanAssumptions(userId, options.admin, assumptions)
  publishPlanToStore({
    profile,
    assets,
    work,
    expenses,
    loans,
    goals,
    assumptions,
  })
  options.onPublished?.()
}
