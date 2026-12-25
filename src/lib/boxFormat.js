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
  if (a >= 1e7) s = '₹' + trim(a / 1e7, a >= 1e9 ? 0 : 2) + ' Cr'
  else if (a >= 1e5) s = '₹' + trim(a / 1e5, a >= 1e6 ? 1 : 2) + ' lakh'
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
  const amount = Number(sip) || 0
  const k = String(freq || 'Monthly').toLowerCase()
  if (k === 'weekly') return (amount * 52) / 12
  if (k === 'fortnightly') return (amount * 26) / 12
  if (k === 'quarterly') return amount / 3
  if (k === 'half-yearly' || k === 'semi-annually') return amount / 6
  if (k === 'annually' || k === 'yearly' || k === 'annual') return amount / 12
  return amount
}

export function monthlyOf(amount, freq) {
  const n = Number(amount) || 0
  const k = String(freq || 'Monthly').toLowerCase()
  if (k === 'weekly') return (n * 52) / 12
  if (k === 'fortnightly') return (n * 26) / 12
  if (k === 'quarterly') return n / 3
  if (k === 'half-yearly' || k === 'semi-annually') return n / 6
  if (k === 'annually' || k === 'yearly' || k === 'annual') return n / 12
  return n
}

export const COLORS = ['#2F6FDE', '#2A9D8F', '#E9A23B', '#D64545', '#7C5CD6', '#2A9DCE', '#D65A31', '#5A9E3D']
