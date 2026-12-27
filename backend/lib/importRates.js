import { unclearFraction } from '../../shared/finance/rates.js'

/**
 * Annual loan rate for financial_loan / planned_loan, stored in percent: 8.4 means 8.4% a year.
 * (Growth, inflation and return columns are decimals. Loans are not.)
 * A bare figure between 0 and 1 could mean 0.084% or 8.4%, so it is refused, never guessed.
 */
export function loanRate(value) {
  const text = String(value ?? '').trim()
  if (!text) return 0
  const match = /^(\d+(?:\.\d+)?|\.\d+)\s*(%?)(?:\s*p\.?\s*a\.?)?$/i.exec(text)
  const n = match ? Number(match[1]) : NaN
  if (!(n >= 0 && n <= 100)) throw new Error(`Loan rate "${text}" is not a yearly percentage between 0 and 100`)
  if (n > 0 && n < 1 && !match[2]) throw new Error(`Loan rate "${text}" is unclear. Write it as a percentage, for example 8.4 for 8.4% a year`)
  return n
}

/**
 * Growth, inflation and return for the columns stored as a fraction (6% is 0.06). Accepts 6, 6% or 0.06. A bare figure from
 * 0.2 to 1 could mean 0.5% or 50%, so it is refused. "0.5%" is clear and is taken as written.
 */
export function growthRate(value, fallback = 0) {
  const text = String(value ?? '').trim()
  if (!text) return fallback
  const match = /^(-?(?:\d+(?:\.\d+)?|\.\d+))\s*(%?)(?:\s*p\.?\s*a\.?)?$/i.exec(text)
  const n = match ? Number(match[1]) : NaN
  if (!(Math.abs(n) <= 100)) throw new Error(`Rate "${text}" is not a yearly percentage`)
  if (match[2]) return Number((n / 100).toFixed(6))
  if (unclearFraction(n)) throw new Error(`Rate "${text}" is unclear. Write it with a percent sign, for example 0.5% or 50%`)
  return Math.abs(n) > 1 ? Number((n / 100).toFixed(6)) : n
}
