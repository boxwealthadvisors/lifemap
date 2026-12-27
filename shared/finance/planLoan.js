// What a saved loan costs in each year of the plan. The loan register, the current position and the freedom plan all use
// this one calculation, so the register's interest and end date always agree with the yearly cash flow.
//
// - Payments are counted from today: the first is due one period from now. Year 0 is the 12 months from today, up to and
//   including the same date next year, as everywhere else in the plan. Each payment, and a final balance, goes in the
//   12 months its own date falls in.
// - Interest per period is the yearly rate divided by the number of payments a year. The last payment is only what is owed.
// - The end date is the last payment. Interest for a part period is charged by the day: nothing for a loan that ends today.
//   What is left beyond the last EMI (the same part of it) is `due`. That covers interest-only and bullet loans.
// - A one-time or custom loan has no regular payments. It carries simple interest by the day (365 a year), like the
//   detailed register, and is paid on its end date.
// - Without an end date, a payment that only covers the interest never clears the loan. It is paid for as long as the plan
//   runs and the loan is reported as `open`. A payment below the interest adds the shortfall to the balance.
// - An end date already in the past is reported as `overdue`. If the EMI still clears the loan, the EMI carries on.
//   Otherwise everything owed is due today, with no further interest.

const PER_YEAR = { daily: 365, weekly: 52, fortnightly: 26, monthly: 12, quarterly: 4, 'half-yearly': 2, yearly: 1, 'one-time': 0, custom: 0 }
const ALIAS = { 'half yearly': 'half-yearly', 'semi-annually': 'half-yearly', 'semi annually': 'half-yearly', annually: 'yearly', annual: 'yearly', year: 'yearly', 'one time': 'one-time', once: 'one-time' }
const LABEL = { daily: 'Daily', weekly: 'Weekly', fortnightly: 'Fortnightly', monthly: 'Monthly', quarterly: 'Quarterly', 'half-yearly': 'Half-yearly', yearly: 'Yearly', 'one-time': 'One-time', custom: 'Custom' }
const key = value => {
  const k = String(value || 'Monthly').trim().toLowerCase()
  return ALIAS[k] ?? k
}
/** The spelling every register uses. Null when it is not a frequency LifeMap knows. */
export const frequencyName = value => LABEL[key(value)] ?? null
/** Payments a year. 0 for one-time and custom schedules. */
export const paymentsPerYear = value => PER_YEAR[key(value)] ?? 12

const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0 }
const DAY = 86400000
const dayOf = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
function endOf(raw) {
  if (raw === null || raw === undefined || raw === '') return null
  if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? dayOf(raw) : null
  const text = String(raw)
  if (/^\d{4}$/.test(text)) return Date.UTC(Number(text), 11, 31)
  const at = /^\d{4}-\d{2}-\d{2}/.test(text) ? Date.parse(text.slice(0, 10)) : NaN
  return Number.isFinite(at) ? at : null
}
function addMonths(from, n) {
  const d = new Date(from)
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0)).getUTCDate()
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, Math.min(d.getUTCDate(), last))
}
const step = (from, n, p) => p > 12 ? from + n * DAY * (p === 365 ? 1 : p === 52 ? 7 : 14) : addMonths(from, n * 12 / p)

/** What the EMI would come to over a full year: the contract, not what is left to pay. See `years[0].paid` for that. */
export function yearlyEmi(loan) {
  return loan.schedule || num(loan.bal ?? loan.v) > 0 ? num(loan.emi) * paymentsPerYear(loan.freq) : 0
}

/**
 * `loan`: { v or bal, rate (yearly percent), emi, freq, end (year or date) }. `today` is a Date or YYYY-MM-DD. A loan kept in the detailed register carries
 * its own `schedule` from the server instead.
 */
export function planLoan(loan, { today = new Date(), horizon = 60 } = {}) {
  if (loan.schedule) return loan.schedule
  const start = typeof today === 'string' ? endOf(today) : dayOf(today)
  const stop = addMonths(start, 12 * horizon)
  const years = []
  const result = { status: 'none', years, periods: 0, interest: 0, paid: 0, due: 0, lastYear: null, growing: false, overdue: false }
  let bal = num(loan.v ?? loan.bal)
  if (!(bal > 0)) return result

  const p = paymentsPerYear(loan.freq)
  const emi = p ? Math.max(0, num(loan.emi)) : 0
  const rate = Math.max(0, num(loan.rate)) / 100
  let end = endOf(loan.end)
  result.overdue = end !== null && end < start
  if (result.overdue) end = emi > bal * rate / (p || 1) ? null : start

  // The 12 months a date belongs to. Years passed over on the way keep the balance owed through them.
  let t = 0
  let limit = addMonths(start, 12)
  const open = () => (years[t] ??= { paid: 0, interest: 0, principal: 0, owed: bal })
  const yearOf = date => {
    open()
    while (date > limit) { t++; limit = addMonths(start, 12 * (t + 1)); open() }
    return years[t]
  }
  const post = (year, interest, paid) => {
    bal = bal + interest - paid
    if (bal < 0.005) bal = 0
    year.interest += interest
    year.paid += paid
    year.principal += paid - interest
    year.owed = bal
  }
  const close = (date, due) => {
    Object.assign(result, { status: due > 0.005 ? 'matures' : 'repaid', due: due > 0.005 ? due : 0, lastYear: new Date(date).getUTCFullYear() })
  }

  if (!p) {
    const perDay = bal * rate / 365
    result.growing = perDay > 0
    for (let from = start; ;) {
      const to = Math.min(limit, end ?? stop, stop)
      const year = yearOf(to)
      const interest = perDay * (to - from) / DAY
      if (to === end) {
        close(end, bal + interest)
        result.periods = 1
        post(year, interest, bal + interest)
        break
      }
      post(year, interest, 0)
      if (to >= stop) break
      from = to
      yearOf(to + DAY)
    }
  } else {
    let previous = start
    for (let n = 1; ; n++) {
      const next = step(start, n, p)
      const final = end !== null && next >= end
      const date = final ? end : next
      if (date > stop) break
      const year = yearOf(date)
      const part = final ? (end - previous) / (next - previous) : 1
      const interest = bal * rate / p * part
      const owed = bal + interest
      const paid = Math.min(emi, owed)
      if (!final && paid < interest - 0.005) result.growing = true
      result.periods = n
      post(year, interest, final ? owed : paid)
      if (final || !bal) {
        close(date, owed > emi ? owed - emi * part : 0)
        break
      }
      previous = next
    }
  }
  if (bal) result.status = 'open'
  result.interest = years.reduce((s, y) => s + y.interest, 0)
  result.paid = years.reduce((s, y) => s + y.paid, 0)
  return result
}
