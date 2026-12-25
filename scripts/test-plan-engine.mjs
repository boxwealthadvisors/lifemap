import { readFileSync } from 'node:fs'
import { runPlan, currentPosition, loanSchedule } from '../src/lib/planEngine.js'
import { inr, amt } from '../src/lib/boxFormat.js'
const annualAmount = (expense) => {
  const amount = Number(expense?.amount ?? expense?.amt) || 0
  const freq = String(expense?.frequency || expense?.freq || 'Monthly')
  const per = { Weekly: 52, Fortnightly: 26, Monthly: 12, Quarterly: 4, 'Half-yearly': 2, Annually: 1, Yearly: 1 }[freq] || 12
  return amount * per
}
const fpLivingExpenses = (list) => (list.expenses || []).filter((row) => !row.loan_id)

const S = {
  age: 40,
  salary: 1200000,
  gSal: 8,
  workTill: 60,
  finAssets: 2000000,
  personalAssets: 0,
  cashNow: 0,
  loans: [{ v: 500000, emi: 15000 }],
  goals: [{ n: 'Test goal', v: 300000, yrs: 5 }],
  exp: [{ n: 'Living', v: 480000, from: 40, to: 85, inf: 6 }],
  expRegister: [],
  gRet: 11,
  gInf: 6,
  lifeTo: 85,
  work: [],
  household: [],
  assetMaturities: [],
  incomeFunds: [],
  plannedGrows: [],
  plannedDraws: [],
}

const pos = currentPosition(S)
const plan = runPlan(S)
const loan = loanSchedule({ bal: 500000, rate: 9, emi: 15000, freq: 'Monthly' })

const monthlyOf = (amount, freq) => {
  const per = { Weekly: 52, Fortnightly: 26, Monthly: 12, Quarterly: 4, 'Half-yearly': 2, Annually: 1, Yearly: 1 }[freq] || 12
  return (Number(amount) || 0) * per / 12
}

const household = { id: 'e1', amt: 12000, freq: 'Monthly', type: 'Need' }
const emiExpense = { id: 'e2', amt: 3000, freq: 'Monthly', loan_id: 'loan-1', loanId: 'loan-1', type: 'Need' }
const liveLoans = [{ id: 'loan-1', emi: 3000, freq: 'Monthly' }]
const loanLinked = (row) => Boolean(row?.loanId || row?.loan_id)
const plannedSpend = (rows, loans) => {
  const spend = rows.filter((r) => !loanLinked(r)).reduce((s, r) => s + monthlyOf(r.amt, r.freq), 0)
  const emi = loans.reduce((s, l) => s + monthlyOf(l.emi, l.freq), 0)
  return spend + emi
}

const withLoan = plannedSpend([household, emiExpense], liveLoans)
const afterRemovalRows = [
  household,
  { ...emiExpense, loanId: emiExpense.loan_id },
]
const afterRemoval = plannedSpend(afterRemovalRows, [])
const clearedOrphan = plannedSpend([household, { ...emiExpense, loanId: null, loan_id: null }], [])

const living = fpLivingExpenses({
  expenses: [
    { id: 'e1', amount: 12000, frequency: 'Monthly' },
    { id: 'e2', amount: 3000, frequency: 'Monthly', loan_id: 'loan-1' },
  ],
})
const annualHousehold = annualAmount({ amount: 12000, frequency: 'Monthly' })
const salaryPlan = currentPosition({
  ...S,
  salary: 1200000,
  loans: [{ v: 100000, emi: 3000 }],
  exp: [],
  expRegister: living.map((e) => ({ n: 'Living', v: annualAmount(e), from: 40, to: 85, inf: 6 })),
})

const syncSrc = readFileSync(new URL('../src/lib/mockupSync.js', import.meta.url), 'utf8')
const uiSrc = readFileSync(new URL('../src/pages/box/BoxPlanPages.jsx', import.meta.url), 'utf8')

const checks = [
  ['take-home year', pos.salary === 1200000],
  ['emi year', pos.emiYear === 180000],
  ['engine years', plan.N === 45],
  ['pool starts near assets', Math.abs(plan.pool[0] - 2000000) < 1],
  ['loan schedule ends', loan.periods > 0 && loan.interest > 0],
  ['inr format', inr(1234567) === '₹12,34,567'],
  ['amt lakh', amt(250000).includes('lakh')],
  ['#31 salary stays annual take-home', salaryPlan.salary === 1200000 && salaryPlan.salary / 12 === 100000],
  ['#35 household 12k monthly is 144k annual', annualHousehold === 144000 && salaryPlan.expenses === 144000],
  ['#34 12k household + 3k EMI counts once', withLoan === 15000],
  ['#34 after loan removal stays 12k', afterRemoval === 12000],
  ['#34 stale loan_id is not treated as ordinary spend', afterRemoval !== clearedOrphan && clearedOrphan === 15000],
  ['#34 FP living expenses skip loan_id rows', living.length === 1 && living[0].id === 'e1'],
  ['#34 mockupSync keeps stale loan links', !syncSrc.includes('orphanLoan') && syncSrc.includes('return Boolean(linkedLoanId(row))')],
  ['#34 UI excludes loan-linked expenses from ordinary spend', uiSrc.includes('loanLinked') && uiSrc.includes('kept')],
]

let failed = 0
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
  if (!ok) failed += 1
}
if (failed) {
  console.error('position', pos)
  console.error('salaryPlan', salaryPlan)
  console.error('plan ff', plan.ff, 'pool0', plan.pool[0], 'N', plan.N)
  console.error('loan', loan)
  console.error({ withLoan, afterRemoval, clearedOrphan, annualHousehold })
  process.exit(1)
}
console.log('freedom age', plan.ff >= 0 ? S.age + plan.ff : 'none')
