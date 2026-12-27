import { paymentsPerYear } from '../../shared/finance/planLoan.js'

export function inr(n) {
  n = Math.round(Number(n) || 0)
  const neg = n < 0
  n = Math.abs(n)
  let s = String(n)
  if (s.length > 3) {
    const last = s.slice(-3)
    let rest = s.slice(0, -3)
    rest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')
    s = rest + ',' + last
  }
  return (neg ? '−' : '') + '₹' + s
}

function trim(x, d) {
  return (+Number(x).toFixed(d)).toString()
}

export function amt(n) {
  n = Number(n) || 0
  const neg = n < 0
  const a = Math.abs(n)
  let s
  // The next unit starts where rounding would reach it, so 99.99 lakh reads as 1 Cr, never "100 lakh".
  if (a >= 99.95e5) s = a >= 1e9 ? inr(a / 1e7) + ' Cr' : '₹' + trim(a / 1e7, 2) + ' Cr'
  else if (a >= 99999.5) s = '₹' + trim(a / 1e5, a >= 1e6 ? 1 : 2) + ' lakh'
  else s = inr(a)
  return (neg ? '−' : '') + s
}

export function pct(x, d = 0) {
  return trim(Number(x) || 0, d) + '%'
}

export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  return (parts[0][0] + (parts[1] ? parts[1][0] : '')).toUpperCase()
}

export function thisYear() {
  return new Date().getFullYear()
}

export function sipMonthly(sip, freq) {
  return (Number(sip) || 0) * paymentsPerYear(freq) / 12 // A one-time purchase is not a monthly habit.
}

export function monthlyOf(amount, freq) {
  return (Number(amount) || 0) * (paymentsPerYear(freq) || 1) / 12
}

export const COLORS = ['#2F6FDE', '#2A9D8F', '#E9A23B', '#D64545', '#7C5CD6', '#2A9DCE', '#D65A31', '#5A9E3D']
