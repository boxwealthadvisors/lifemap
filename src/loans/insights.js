const currency = new Intl.NumberFormat('en-IN', {
  maximumFractionDigits: 2, minimumFractionDigits: 0, style: 'currency', currency: 'INR',
})

export const money = n => Number.isFinite(n) ? currency.format(n) : '—'
export const percent = n => Number.isFinite(n) ? Number(n.toFixed(2)) + '%' : '—'
export const age = n => Number.isFinite(n) ? Number(n.toFixed(1)) + ' yrs' : '—'

export function date(value, format = { day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!value) return '—'
  const d = new Date(value)
  if (!Number.isFinite(d.valueOf())) return '—'
  return d.toLocaleDateString('en-IN', { ...format, timeZone: 'Asia/Kolkata' })
}

export function shortMoney(value) {
  const scales = [[1e7, 'Cr'], [1e5, 'L'], [1e3, 'k']]
  const scale = scales.find(([amount]) => Math.abs(value) >= amount)
  return scale ? money(value / scale[0]) + scale[1] : money(value)
}

export function periodName(period, interval) {
  if (interval === 'monthly') return date(period + '-01', { month: 'short', year: '2-digit' })
  return (interval === 'financialYears' ? 'FY ' : '') + period
}

export function recordName(loan) {
  return loan?.name || loan?.type || 'Unnamed loan'
}

// Escape spreadsheet formulas in names and labels without coercing negative numbers to text.
export function csvCell(value) {
  if (value == null) return ''
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  let s = String(value)
  if (/^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(s)) s = "'" + s
  return '"' + s.replaceAll('"', '""') + '"'
}

export function exportCsv(filename, rows) {
  const data = rows.map(row => row.map(csvCell).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob(['\uFEFF', data], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename + '.csv'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
