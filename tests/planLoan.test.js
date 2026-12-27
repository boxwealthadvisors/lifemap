// When a loan's money moves: day by day interest, and which 12 months a payment belongs to.
import test from 'node:test'
import assert from 'node:assert/strict'
import { planLoan, yearlyEmi } from '../shared/finance/planLoan.js'
import { project } from '../shared/finance/project.js'

const today = new Date(2026, 11, 27)
const near = (a, b, note = '') => assert.ok(Math.abs(a - b) < 0.006, `${note} ${a} is not ${b}`)
const run = (loan, on = today) => planLoan(loan, { today: on })
const paid = r => r.years.map(y => Math.round(y.paid * 100) / 100)
const once = { v: 1000, rate: 12, emi: 0, freq: 'One-time' }

test('a bullet is charged for the days it has left, in the 12 months it falls in', () => {
  for (const [end, interest, year] of [
    ['2026-12-27', 0, 0], ['2026-12-28', 0.33, 0], ['2027-01-02', 1.97, 0], ['2027-12-26', 119.67, 0],
    ['2027-12-27', 120, 0], ['2027-12-28', 120.33, 1], ['2028-12-27', 240.33, 1], ['2028-12-28', 240.66, 2],
  ]) {
    const r = run({ ...once, end })
    near(r.interest, interest, end)
    near(r.due, 1000 + interest, end)
    assert.equal(r.years.length, year + 1, end)
    near(r.years[year].paid, 1000 + interest, end)
    near(r.years.slice(0, year).reduce((s, y) => s + y.paid, 0), 0, end)
    assert.equal(r.years.at(-1).owed, 0)
    assert.equal(r.lastYear, Number(end.slice(0, 4)))
  }
})

test('a debt whose date has passed is due now, unless its EMI is clearing it', () => {
  for (const loan of [once, { ...once, freq: 'Monthly' }, { ...once, freq: 'Monthly', emi: 10 }]) {
    const r = run({ ...loan, end: '2026-11-01' })
    assert.deepEqual([paid(r), r.interest, r.due, r.overdue, r.status], [[1000], 0, 1000, true, 'matures'])
  }
  const paying = run({ v: 1000, rate: 12, emi: 100, freq: 'Monthly', end: '2026-11-01' })
  assert.deepEqual([paying.overdue, paying.due, paying.status, paying.periods], [true, 0, 'repaid', 11])
})

test('a part period is charged by the day, and a whole one is not changed', () => {
  // Monthly from 27 December: payments fall on the 27th. Ends 6 days, one month, and one month and 5 of 31 days away.
  const monthly = end => run({ v: 1000, rate: 12, emi: 0, freq: 'Monthly', end })
  near(monthly('2027-01-02').interest, 10 * 6 / 31)
  near(monthly('2027-01-27').interest, 10)
  near(monthly('2027-02-01').interest, 10 + 10.1 * 5 / 31)
  // Interest only: the principal, no more and no less, is left at the end.
  for (const end of ['2031-12-27', '2031-12-31', '2032-01-15']) near(run({ v: 1000000, rate: 12, emi: 10000, freq: 'Monthly', end }).due, 1000000, end)
  assert.equal(run({ v: 1000000, rate: 12, emi: 10000, freq: 'Monthly', end: '2026-12-27' }).due, 1000000)
})

test('month ends and leap days', () => {
  const jan31 = new Date(2027, 0, 31)
  // 31 January, then 28 February, 31 March: one whole period each.
  near(run({ v: 1000, rate: 12, emi: 0, freq: 'Monthly', end: '2027-02-28' }, jan31).interest, 10)
  near(run({ v: 1000, rate: 12, emi: 10, freq: 'Monthly', end: '2027-03-31' }, jan31).interest, 20)
  near(run({ v: 1000, rate: 12, emi: 10, freq: 'Monthly', end: '2027-03-01' }, jan31).interest, 10 + 10 / 31)
  // From 29 February the year ends on 28 February.
  const leap = new Date(2028, 1, 29)
  assert.equal(run({ ...once, end: '2029-02-28' }, leap).years.length, 1)
  assert.equal(run({ ...once, end: '2029-03-01' }, leap).years.length, 2)
  near(run({ ...once, rate: 0, end: '2028-02-29' }, new Date(2028, 1, 28)).due, 1000)
})

test('every frequency: no interest, interest only, and early payoff', () => {
  for (const [freq, p] of [['Monthly', 12], ['Quarterly', 4], ['Half-yearly', 2], ['Yearly', 1], ['Weekly', 52], ['Fortnightly', 26], ['Daily', 365]]) {
    const free = run({ v: 1000, rate: 0, emi: 400, freq })
    assert.deepEqual([free.periods, free.interest, free.paid], [3, 0, 1000], freq)
    const flat = run({ v: 100000, rate: 12, emi: 12000 / p, freq })
    assert.equal(flat.status, 'open', freq)
    near(flat.years[0].paid, 12000, freq)
    near(flat.years[0].owed, 100000, freq)
    const early = run({ v: 1000, rate: 0, emi: 100000, freq })
    assert.deepEqual([paid(early), yearlyEmi({ v: 1000, emi: 100000, freq })], [[1000], 100000 * p], freq)
    for (const loan of [{ v: 50000, rate: 9, emi: 9000, freq }, { v: 50000, rate: 9, emi: 200, freq, end: '2029-05-05' }]) {
      const r = run(loan)
      near(r.paid, 50000 + r.interest, freq) // everything borrowed comes back once
      near(r.years.reduce((s, y) => s + y.principal, 0), 50000, freq)
      assert.equal(r.years.at(-1).owed, 0)
    }
  }
  // An EMI that ends exactly on the anniversary stays in year 0.
  assert.deepEqual(paid(run({ v: 1200, rate: 0, emi: 100, freq: 'Monthly', end: '2027-12-27' })), [1200])
  assert.deepEqual(paid(run({ v: 1300, rate: 0, emi: 100, freq: 'Monthly' })), [1200, 100])
})

test('the detailed register charges a last part period the same way', () => {
  const base = { id: 'c-1', status: 'current', balance: 100000, annualRate: 12, method: 'reducing', asOf: '2026-12-27' }
  for (const maturity of ['2027-01-02', '2027-03-27', '2027-04-05']) {
    const full = project({ ...base, structure: 'interest-only', frequency: 'monthly', maturity }, { today: '2026-12-27' })
    assert.equal(full.status, 'ok')
    near(full.interest, run({ v: 100000, rate: 12, emi: 1000, freq: 'Monthly', end: maturity }).interest, maturity)
  }
  const bullet = project({ ...base, structure: 'bullet', frequency: 'once', maturity: '2027-01-02' }, { today: '2026-12-27' })
  near(bullet.interest, run({ v: 100000, rate: 12, freq: 'One-time', end: '2027-01-02' }).interest)
})
