/** Freedom engine ported from the live LifeMap FP calculator. No prototype demo data. */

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
    const till = n(m.workTill, S.workTill)
    if (n(m.income) > 0 && ageAt <= till) {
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

function loanYears(S) {
  return (S.loans || []).map((l) => {
    const a = n(l.emi) * 12
    return a > 0 ? Math.ceil(n(l.v) / a) : 0
  })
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

function projectPlannedGrows(S, N) {
  const pts = new Array(N + 1).fill(0)
  ;(S.plannedGrows || []).forEach((p) => {
    const startY = Math.round(n(p.y))
    const g = n(p.ret) / 100
    let v = 0
    for (let y = 0; y <= N; y++) {
      if (y < startY) continue
      v = y === startY ? n(p.v) : v * (1 + g)
      pts[y] += v
    }
  })
  return pts
}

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
    for (let y = 0; y <= N; y++) {
      if (y < startY || y > matY) continue
      v = y === startY ? (buy > 0 ? buy : owned) : v * (1 + g)
      if (annual > 0 && sipRun != null && y >= startY && y <= sipRun && y < matY) v += annual
      if (inc > 0 && y >= incFrom && y <= incTo && y < matY) {
        cashAdd[y] += inc
        v = Math.max(0, v - inc)
      }
      if (y === matY) {
        cashAdd[y] += n(f.mval) > 0 ? n(f.mval) : v
        v = 0
      }
      residual[y] += v
    }
  })
  return { residual, cashAdd }
}

export function currentPosition(S) {
  const salary = incomeAt(S, 0, (S.gSal || 0) / 100)
  const ageAt = n(S.age)
  const expenses = livingSource(S).reduce((s, e) => {
    const to = expTo(e)
    if (ageAt > to) return s
    return s + n(e.v)
  }, 0)
  const emiYear = (S.loans || []).reduce((s, l) => s + n(l.emi) * 12, 0)
  const surplus = salary - expenses - emiYear
  const finAssets = n(S.finAssets)
  const personalAssets = n(S.personalAssets)
  const assets = finAssets + personalAssets
  const owed = (S.loans || []).reduce((s, l) => s + n(l.v), 0)
  return {
    salary,
    expenses,
    emiYear,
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
  const LY = loanYears(S)

  const exp = []
  const emi = []
  const goal = []
  const salFull = []
  const goalNames = []
  for (let t = 0; t <= N; t++) {
    exp.push(livingAt(S, t, gI))
    emi.push((S.loans || []).reduce((s, l, i) => s + (t < LY[i] ? n(l.emi) * 12 : 0), 0))
    let g = 0
    const names = []
    ;(S.goals || []).forEach((gl) => {
      if (Math.round(n(gl.yrs)) === t && n(gl.v) > 0) {
        g += n(gl.v) * Math.pow(1 + gI, t)
        names.push(gl.n || 'Goal')
      }
    })
    goal.push(g)
    goalNames.push(names)
    salFull.push(incomeAt(S, t, gS))
  }
  const cost = (t) => exp[t] + emi[t] + goal[t]

  const req = new Array(N + 1).fill(0)
  req[N] = cost(N)
  for (let t = N - 1; t >= 0; t--) req[t] = cost(t) + req[t + 1] / (1 + gR)

  const mats = maturityList(S, N)
  const ifunds = projectIncomeFunds(S, N)
  const grows = projectPlannedGrows(S, N)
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

export function loanSchedule(loan) {
  const P = n(loan.bal ?? loan.v)
  const rate = n(loan.rate) / 100
  const emi = n(loan.emi)
  const freq = String(loan.freq || 'Monthly').toLowerCase()
  const perYear = freq === 'quarterly' ? 4 : freq === 'half-yearly' || freq === 'semi-annually' ? 2 : freq === 'annually' || freq === 'yearly' ? 1 : 12
  const r = rate / perYear
  let bal = P
  let interest = 0
  let periods = 0
  const max = perYear * 50
  if (emi <= 0 || P <= 0) {
    return { interest: 0, periods: 0, years: 0, lastYear: new Date().getFullYear() }
  }
  while (bal > 0.5 && periods < max) {
    const int = bal * r
    const prin = Math.min(bal, emi - int)
    if (prin <= 0) {
      interest += int
      periods += 1
      break
    }
    interest += int
    bal -= prin
    periods += 1
  }
  const years = periods / perYear
  return {
    interest,
    periods,
    years,
    lastYear: new Date().getFullYear() + Math.ceil(years),
    emiMonthly: emi * (perYear / 12),
  }
}
