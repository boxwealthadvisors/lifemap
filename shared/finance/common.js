// Currency is INR. Carry fractions only for unposted interest. Round every posting to paise.
export const cash = n => Math.round((n + Number.EPSILON * n) * 100) / 100
export const amount = n => typeof n === 'number' && n >= 0 && n <= 1e12
export const rate = n => amount(n) && n <= 1000
export const sum = (list, fn) => cash(list.reduce((total, item) => total + fn(item), 0))
export const ratio = (a, b) => a != null && b > 0 ? cash(100 * a / b) : null
export const iso = s => typeof s === 'string' && /^(19|20|21)\d\d-\d\d-\d\d$/.test(s)
  && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s
const datePart = d => d.toISOString().slice(0, 10)
export const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000
export const monthDiff = (a, b) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12
  + Number(b.slice(5, 7)) - Number(a.slice(5, 7))
export function months(date, n) {
  const d = new Date(date)
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0))
  d.setUTCMonth(d.getUTCMonth() + n, Math.min(d.getUTCDate(), last.getUTCDate()))
  return datePart(d)
}

export function retirement(ctx) {
  return amount(ctx.age) && amount(ctx.retirementAge) && ctx.retirementAge <= 130 && iso(ctx.today)
    ? months(ctx.today, Math.max(0, Math.round((ctx.retirementAge - ctx.age) * 12))) : null
}

export const periods = { monthly: 12, quarterly: 4, 'half-yearly': 2, annual: 1, weekly: 52, fortnightly: 26 }
export function step(start, n, p) {
  return p > 12 ? datePart(new Date(Date.parse(start) + n * (p === 52 ? 7 : 14) * 86400000))
    : months(start, n * 12 / p)
}
export function regularPayment(principal, ratePct, count, p, method, flatBase) {
  const i = ratePct / (p * 100)
  if (!i) return cash(principal / count)
  if (method === 'flat') return cash(principal / count + i * flatBase)
  return cash(principal * i / -Math.expm1(-count * Math.log1p(i)))
}
export const annualRate = l => l.method === 'free' ? 0 : l.annualRate
export const isActive = loan => !loan.archived && ['current', 'planned'].includes(loan.status)
export const unique = list => [...new Set(list)]
export const recordDate = list => [...(list || [])].sort((a, b) => a.date.localeCompare(b.date))

