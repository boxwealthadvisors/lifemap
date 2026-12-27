/** Freedom engine ported from the live LifeMap FP calculator. No prototype demo data. */
import { memberWorkEnd } from '../../shared/finance/household.js'
import { paymentsPerYear, planLoan, yearlyEmi } from '../../shared/finance/planLoan.js'

const n = (v, fallback = 0) => {
  const x = parseFloat(v)
  return Number.isFinite(x) ? x : fallback
}

export function incomeAt(S, t, gS) {
  const ageAt = n(S.age) + t
  let y = 0
  if (ageAt < n(S.workTill)) y += n(S.salary) * Math.pow(1 + gS, t)
  ;(S.work || []).forEach((w) => {
    if (n(w.amt) > 0 && ageAt <= n(w.end, 65)) {
      y += n(w.amt) * Math.pow(1 + n(w.g) / 100, t)
    }
  })
  ;(S.household || []).forEach((m) => {
    const { age: own, till } = memberWorkEnd(m, S)
    if (n(m.income) > 0 && own + t <= till) {
      y += n(m.income) * Math.pow(1 + n(m.g, S.gSal) / 100, t)
    }
  })
  return y
}

function hasRegister(S) {
  const reg = S.expRegister || []
  return reg.some((e) => n(e.v) > 0 || (e.n && String(e.n).trim()))
}

function livingSource(S) {
  return hasRegister(S) ? S.expRegister : (S.exp || [])
}

function expFrom(e) {
  return e.from == null || e.from === '' ? -1e9 : n(e.from)
}

function expTo(e) {
  return e.to == null || e.to === '' ? 1e9 : n(e.to)
}

function livingAt(S, t, gI) {
  const ageAt = n(S.age) + t
  return livingSource(S).reduce((s, e) => {
    if (ageAt < expFrom(e) || ageAt > expTo(e)) return s
    const gi = e.inf != null && e.inf !== '' ? n(e.inf) / 100 : gI
    return s + n(e.v) * Math.pow(1 + gi, t)
  }, 0)
}

/** Is this cost part of the budget at `age`? The current position and year 0 of the plan use the same rule. */
export const paidAtAge = (e, age) => age >= expFrom(e) && age <= expTo(e)

/**
 * When a goal takes money, in the rupees of each year. Its cost is the whole cost at today's prices. A goal that runs for
 * `span` years is paid in equal parts, one a year from its first year. Prices rise at the goal's own rate; without one, at
 * the plan's general rate. 0 is a rate: a cost that does not rise.
 */
export function goalPayments(goal, planInf) {
  const cost = n(goal.v ?? goal.cost)
  if (!(cost > 0)) return []
  const span = Math.max(1, Math.round(n(goal.span, 1)))
  const inf = (goal.inf == null || goal.inf === '' ? n(planInf) : n(goal.inf)) / 100
  const first = Math.max(0, Math.round(n(goal.yrs)))
  return Array.from({ length: span }, (_, k) => ({ t: first + k, v: cost / span * Math.pow(1 + inf, first + k) }))
}

function maturityList(S, N) {
  return (S.assetMaturities || [])
    .map((m) => ({
      y: Math.round(n(m.y)),
      startY: Math.max(0, Math.round(n(m.startY))),
      v: Math.max(0, n(m.v)),
      buy: Math.max(0, n(m.buy)),
      mval: n(m.mval),
    }))
    .filter((m) => m.y >= 0 && m.y <= N)
}

function principalOf(m) {
  return n(m.buy) > 0 ? n(m.buy) : n(m.v)
}

function maturityPayoutAt(m, gR) {
  const p = principalOf(m)
  return m.mval > 0 ? m.mval : p * Math.pow(1 + gR, Math.max(0, m.y - m.startY))
}

function ringAt(mats, t, gR) {
  return mats
    .filter((m) => m.startY <= t && m.y > t)
    .reduce((s, m) => s + principalOf(m) * Math.pow(1 + gR, t - m.startY), 0)
}

function cashInAt(mats, t, gR) {
  return mats
    .filter((m) => m.y === t && m.startY <= t)
    .reduce((s, m) => s + maturityPayoutAt(m, gR), 0)
}

function buyAt(S, t) {
  return (S.plannedDraws || []).reduce((s, d) => s + (Math.round(n(d.y)) === t ? n(d.v) : 0), 0)
}

function projectPlannedGrows(S, N, gR) {
  const pts = new Array(N + 1).fill(0)
  ;(S.plannedGrows || []).forEach((p) => {
    const startY = Math.round(n(p.y))
    const g = p.ret == null ? gR : n(p.ret) / 100
    let v = 0
    for (let y = 0; y <= N; y++) {
      if (y < startY) continue
      v = y === startY ? n(p.v) : v * (1 + g)
      pts[y] += v
    }
  })
  return pts
}

/* A payout is a withdrawal from the fund, so it stops when the fund is empty. Only a payout saved as guaranteed (an annuity,
   for example) carries on. A contracted maturity value is paid in full when it is guaranteed or nothing was withdrawn. */
function projectIncomeFunds(S, N) {
  const residual = new Array(N + 1).fill(0)
  const cashAdd = new Array(N + 1).fill(0)
  ;(S.incomeFunds || []).forEach((f) => {
    const g = n(f.ret) / 100
    const annual = n(f.sip) * n(f.per)
    const sipRun = f.sipRun == null || f.sipRun === '' ? null : n(f.sipRun)
    const inc = n(f.inc)
    const incFrom = f.incFrom == null ? 999 : n(f.incFrom)
    const incTo = f.incTo == null ? -1 : n(f.incTo)
    const matY = isFinite(Number(f.matY)) ? Number(f.matY) : Infinity
    const startY = Math.max(0, Math.round(n(f.startY)))
    const owned = n(f.v)
    const buy = n(f.buy)
    let v = 0
    let drawn = false
    for (let y = 0; y <= N; y++) {
      if (y < startY || y > matY) continue
      v = y === startY ? (buy > 0 ? buy : owned) : v * (1 + g)
      if (annual > 0 && sipRun != null && y >= startY && y <= sipRun && y < matY) v += annual
      if (inc > 0 && y >= incFrom && y <= incTo && y < matY) {
        const paid = f.guaranteed ? inc : Math.min(inc, v)
        cashAdd[y] += paid
        v = Math.max(0, v - paid)
        drawn = true
      }
      if (y === matY) {
        cashAdd[y] += n(f.mval) > 0 && (f.guaranteed || !drawn) ? n(f.mval) : v
        v = 0
      }
      residual[y] += v
    }
  })
  return { residual, cashAdd }
}

/** What one loan takes in the next 12 months. */
export const nextYearPaid = (loan) => planLoan(loan.plan || loan).years[0]?.paid || 0

export function currentPosition(S) {
  const salary = incomeAt(S, 0, (S.gSal || 0) / 100)
  const ageAt = n(S.age)
  const expenses = livingSource(S).reduce((s, e) => s + (paidAtAge(e, ageAt) ? n(e.v) : 0), 0)
  // What loans really take in the next 12 months, the same figure as year 0 of the plan: a loan about to end takes less than
  // its EMI suggests, one that falls due takes more. The contract EMI is kept beside it for the screens to explain.
  const emiYear = (S.loans || []).reduce((s, l) => s + nextYearPaid(l), 0)
  const emiContract = (S.loans || []).reduce((s, l) => s + yearlyEmi(l), 0)
  const surplus = salary - expenses - emiYear
  const finAssets = n(S.finAssets)
  const personalAssets = n(S.personalAssets)
  const assets = finAssets + personalAssets
  const owed = (S.loans || []).reduce((s, l) => s + n(l.v), 0)
  return {
    salary,
    expenses,
    emiYear,
    emiContract,
    emiUneven: Math.abs(emiYear - emiContract) >= 1,
    surplus,
    ratio: salary > 0 ? (surplus / salary) * 100 : 0,
    finAssets,
    personalAssets,
    assets,
    owed,
    netWorth: assets - owed,
    outgo: expenses + emiYear,
  }
}

export function runPlan(S, o = {}) {
  if (!S) return null
  const age = n(S.age)
  const lifeTo = Math.max(age + 1, n(S.lifeTo, 85))
  const gS = (o.gSal ?? S.gSal) / 100
  const gR = (o.gRet ?? S.gRet) / 100
  const gI = (o.gInf ?? S.gInf) / 100
  const N = Math.max(1, Math.round(lifeTo - age))
  const selectedWorkAge = Math.round(o.workTill ?? S.workTill)
  const workAge = Math.min(lifeTo, Math.max(age, selectedWorkAge))
  const workStop = Math.min(N, Math.max(0, workAge - age))
  // Loans already taken only. Planned loans are a separate list and stay out of the plan until they are real.
  const loans = (S.loans || []).map((l) => ({ l, plan: planLoan(l, { horizon: N + 1 }) }))

  const exp = []
  const emi = []
  const goal = []
  const salFull = []
  const goalNames = []
  for (let t = 0; t <= N; t++) {
    exp.push(livingAt(S, t, gI))
    emi.push(loans.reduce((s, { plan }) => s + (plan.years[t]?.paid || 0), 0))
    goal.push(0)
    goalNames.push([])
    salFull.push(incomeAt(S, t, gS))
  }
  ;(S.goals || []).forEach((gl) => goalPayments(gl, gI * 100).forEach(({ t, v }) => {
    if (t > N) return
    goal[t] += v
    goalNames[t].push(gl.n || 'Goal')
  }))
  const cost = (t) => exp[t] + emi[t] + goal[t]

  const req = new Array(N + 1).fill(0)
  req[N] = cost(N)
  for (let t = N - 1; t >= 0; t--) req[t] = cost(t) + req[t + 1] / (1 + gR)

  const mats = maturityList(S, N)
  const ifunds = projectIncomeFunds(S, N)
  const grows = projectPlannedGrows(S, N, gR)
  const cashNow = Math.max(0, n(S.cashNow))
  const reserved =
    mats.reduce((s, m) => s + m.v, 0) +
    (S.incomeFunds || []).reduce((s, f) => s + Math.max(0, n(f.v)), 0)
  const growing0 = Math.max(0, n(S.finAssets) - cashNow - reserved)
  const growing = [growing0]
  const cash = [cashNow + cashInAt(mats, 0, gR) + ifunds.cashAdd[0] - buyAt(S, 0)]
  const pool = [growing[0] + cash[0] + ringAt(mats, 0, gR) + ifunds.residual[0] + grows[0]]
  for (let t = 0; t < N; t++) {
    const nextG = (growing[t] + salFull[t] - cost(t)) * (1 + gR)
    const nextC = cash[t] + cashInAt(mats, t + 1, gR) + ifunds.cashAdd[t + 1] - buyAt(S, t + 1)
    growing.push(nextG)
    cash.push(nextC)
    pool.push(nextG + nextC + ringAt(mats, t + 1, gR) + ifunds.residual[t + 1] + grows[t + 1])
  }

  const survivesWithoutSalary = (t0) => {
    let g = growing[t0]
    let c = cash[t0]
    for (let k = t0; k < N; k++) {
      g = (g - cost(k)) * (1 + gR)
      c = c + cashInAt(mats, k + 1, gR) + ifunds.cashAdd[k + 1] - buyAt(S, k + 1)
      if (g + c + ringAt(mats, k + 1, gR) + ifunds.residual[k + 1] + grows[k + 1] < -1) return false
    }
    return g + c + ringAt(mats, N, gR) + ifunds.residual[N] + grows[N] >= -1
  }

  let ff = -1
  for (let t = 0; t <= N; t++) {
    if (pool[t] >= req[t] - 1 && survivesWithoutSalary(t)) {
      ff = t
      break
    }
  }

  const real = (v, t) => v / Math.pow(1 + gI, t)
  const workT = Math.min(N, Math.max(0, workAge - age))
  return {
    N,
    ff,
    req,
    pool,
    cash,
    exp,
    emi,
    goal,
    goalNames,
    endless: loans.filter(({ plan }) => plan.status === 'open').map(({ l, plan }) => ({ name: l.n || 'Loan', owed: plan.years.at(-1)?.owed || 0 })),
    real,
    workAge,
    workStop,
    sal: (t) => salFull[t] || 0,
    atWork: {
      age: workAge,
      y: workT,
      W: pool[workT],
      need: req[workT],
    },
    opt: ff >= 0 ? { age: age + ff, y: ff } : null,
  }
}

export function yearRows(S, E) {
  if (!S || !E) return []
  const y0 = new Date().getFullYear()
  const rows = []
  for (let t = 0; t <= E.N; t++) {
    rows.push({
      y: y0 + t,
      age: n(S.age) + t,
      inc: E.sal(t),
      sp: E.exp[t] + E.emi[t],
      go: E.goal[t],
      W: E.pool[t],
      need: E.req[t],
      realW: E.real(E.pool[t], t),
    })
  }
  return rows
}

// Loan rates are saved as yearly percentages. A figure between 0 and 1 may be a decimal saved by an old import.
export function unclearRate(rate) {
  const r = n(rate)
  return r > 0 && r < 1
}

/** The register's view of a loan: the same schedule the plan uses, run until the loan ends. */
export function loanSchedule(loan) {
  const plan = planLoan(loan.plan || loan)
  return { ...plan, byYear: plan.years, years: plan.periods / (paymentsPerYear(loan.schedule || loan.plan?.schedule ? 'Monthly' : (loan.plan || loan).freq) || 12) }
}
