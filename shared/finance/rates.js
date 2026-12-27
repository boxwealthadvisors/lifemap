// One place that says how each rate is stored. Screens always show and take percent.
//
//   Stored as a fraction (0.06 = 6%)   financial_profile *_rate, assets.expected_return, work_assets.growth_rate,
//                                      financial_expense.personal_inflation
//   Stored as percent    (6 = 6%)      financial_goal.inflation_pct, financial_loan.rate, planned_loan.rate,
//                                      a family member's `g`
//
// Converting never guesses from the size of what a person typed: 0.5 on screen is 0.5% and is stored as 0.005 or 0.5
// depending on the field. Up to v0.5 the app did guess, so some saved figures can be read two ways. Those are shown and
// used exactly as saved, marked with `unclear...`, and changed only when a person edits them. A fraction field holding
// more than 1 is not in doubt: nothing here ever writes more than 100% there, so it is an older percentage.

const tidy = n => Number(n.toFixed(6))
const number = v => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
const same = (a, b) => Math.abs(a - b) < 1e-9

/** Fraction field to percent for the screen. Null when nothing is saved. */
export function percentOf(stored) {
  const n = number(stored)
  return n === null ? null : tidy(Math.abs(n) > 1 ? n : n * 100)
}
/** Fraction field as a fraction, for calculations. */
export function fractionOf(stored) {
  const pct = percentOf(stored)
  return pct === null ? null : pct / 100
}
/** Percent from the screen to a fraction field. Blank stays null. */
export function toFraction(percent) {
  const n = number(percent)
  return n === null ? null : tidy(n / 100)
}
/** Percent field to percent. */
export function percentSaved(stored) {
  const n = number(stored)
  return n === null ? null : tidy(n)
}

/**
 * True when a fraction above 0.2 could be an old 0.2 to 1 percent saved without converting. `typed` is the percentage the person
 * entered, where the record keeps a copy of it: a matching copy settles the question.
 */
export function unclearFraction(stored, typed) {
  const n = number(stored)
  const copy = number(typed)
  if (!n || Math.abs(n) > 1) return false
  if (copy !== null && copy !== 0) return same(n, copy) || (!same(n, copy / 100) && Math.abs(n) > 0.2)
  return Math.abs(n) > 0.2
}
/** True when a percent could be an old fraction: 0.06 may have meant 6%. */
export function unclearPercent(stored, typed) {
  const n = number(stored)
  const copy = number(typed)
  return Boolean(n) && Math.abs(n) < 1 && !(copy !== null && same(n, copy))
}
/** What a person typed in a percent box: a number, null when blank, or NaN when it cannot be saved exactly. */
export function percentInput(text, { min = -100, max = 100 } = {}) {
  if (text === null || text === undefined || String(text).trim() === '') return null
  const n = Number(text)
  return n >= min && n <= max && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 ? n : NaN
}
export const RATE_HELP = 'Enter each rate as a yearly percentage from −100 to 100, with up to two decimals. For half a percent, enter 0.5.'
