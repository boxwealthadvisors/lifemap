import { amount, annualRate, cash, days, iso, monthDiff, months, periods, rate, ratio, recordDate, regularPayment, retirement, step, sum } from './common.js'

const structures = ['emi', 'equal', 'bullet', 'balloon', 'interest-only', 'revolving', 'deferred', 'pre-emi', 'step-up', 'step-down', 'custom', 'flexible']
const empty = {
  monthly: null, annual: null, interest: null, repayment: null, fees: null, cost: null, closureDate: null,
  debtAtRetirement: null, nextPrincipal: null, nextInterest: null, lifetimeInterest: null, lifetimeCost: null,
}
const rowFor = (date, opening) => ({
  date, opening, disbursement: 0, instalment: 0, principal: 0, interest: 0, capitalised: 0,
  prepayment: 0, fees: 0, financedFees: 0, closing: opening, payment: 0,
})

function history(l, ctx) {
  const paid = (l.payments || []).filter(e => iso(e.date) && e.date <= ctx.today)
  const paidSum = key => paid.some(e => amount(e[key])) ? sum(paid, e => e[key] ?? 0) : null
  const pledges = (l.collateral || []).filter(c => !c.released)
  const collateral = pledges.map(c => c.value ?? ctx.assets?.find(a => a.id === c.assetId)?.value)
  const value = collateral.every(amount) ? sum(collateral, x => x) : null
  const original = pledges.every(c => amount(c.originalValue)) ? sum(pledges, c => c.originalValue) : null
  const last = recordDate(paid).at(-1)
  const paidPrincipal = paidSum('principal')
  const paidPrepayments = paidSum('prepayment')
  const limit = pledges.length === 1 ? pledges[0].limit : null
  const elapsed = iso(l.startDate) && iso(ctx.today) && l.startDate <= ctx.today ? monthDiff(l.startDate, ctx.today) : null
  return {
    lastPaymentAmount: last ? cash((last.principal||0)+(last.prepayment||0)+(last.interest||0)+(last.fees||0)) : null,
    principalRepaidPct: paidPrincipal != null || paidPrepayments != null ? ratio((paidPrincipal || 0) + (paidPrepayments || 0), l.disbursed) : null,
    tenureCompletedPct: elapsed != null ? ratio(elapsed, l.originalTenure) : null,
    originalLtv: ratio(l.disbursed, original),
    marginShortfall: amount(limit) && value != null && amount(l.balance) ? Math.max(0, cash(l.balance - value * limit/100)) : null,
    paidInterest: paidSum('interest'), paidPrincipal, paidFees: paidSum('fees'),
    paidPrepayments, collateralValue: collateral.length ? value : null,
    ltv: ratio(l.balance, value), utilisation: ratio(l.balance, l.creditLimit),
    principalRemainingPct: ratio(l.balance, l.disbursed),
  }
}

// Schedule date generation is independent from accrual. No local time or system clock is read.
function calendar(l, start, p, end, irregular) {
  if (irregular) return recordDate(l.schedule).map(e => ({ date: e.date, amount: e.amount }))
  if (l.structure === 'bullet' || l.frequency === 'once') return [{ date: end }]
  const first = l.nextDue || step(start, 1, p)
  const anchor = first === step(start, 1, p) ? start : first
  const result = []
  for (let i = 0; i < 60 * p; i++) {
    const date = step(anchor, i + (anchor === start && first !== start ? 1 : 0), p)
    if (end && date >= end) {
      result.push({ date: end, full: date })
      break
    }
    result.push({ date })
  }
  return result
}

export function project(loan, context = {}) {
  const l = loan
  const { today } = context
  const planned = l.status === 'planned'
  const warnings = [], assumptions = []
  const base = { ...empty, ...history(l, context), id: l.id, name: l.name, lender: l.lender, type: l.type,
    borrower: l.borrower, loanStatus: l.status, annualRate: annualRate(l) ?? null, apr: l.apr ?? null,
    principal: amount(l.balance) ? cash(l.balance) : null, warnings, assumptions, schedule: [] }
  const fail = (message, status = 'incomplete') => ({ ...base, status, warnings: [...warnings, message] })
  if (l.archived || ['closed', 'cancelled'].includes(l.status)) return { ...base, status: l.archived ? 'cancelled' : l.status }
  if (!iso(today)) return fail('Supply a calculation date.')
  if (l.currency && l.currency !== 'INR') return fail('Only INR is supported. No currency conversion was applied.', 'unsupported')
  if (!amount(l.balance)) return fail('Enter the principal outstanding or expected borrowing amount.')
  if (planned && (!iso(l.startDate) || l.startDate < today)) return fail('Confirm or update the planned borrowing date.')
  if (l.asOf && (!iso(l.asOf) || (!planned && l.asOf > today))) return fail('Check the balance date.')
  if (!planned && !l.asOf) warnings.push('Balance date missing. Verify the outstanding amount.')
  if (!planned && l.asOf && days(l.asOf, today) > 90) warnings.push('Balance is over 90 days old. Refresh it before relying on this estimate.')
  if (!planned && l.asOf !== today) assumptions.push('Recorded balance held unchanged to the calculation date.')
  if (l.overdue > 0) warnings.push('Overdue amount may overlap principal or interest. Confirm arrears separately.')
  if (['disbursements','charges','prepayments','rates'].some(k => l[k]?.some(e => !iso(e.date) || !amount(k === 'rates' ? e.rate : e.amount)))) {
    return fail('Complete the dated amount or rate before calculating.')
  }
  const start = planned ? l.startDate : today
  const drawdowns = recordDate(l.disbursements).filter(e => planned || e.date > today)
  if (drawdowns.some(e => !iso(e.date) || e.date < start || !amount(e.amount))) return fail('Check disbursement dates and amounts.')
  if (planned && drawdowns.length && sum(drawdowns, e => e.amount) !== cash(l.balance)) return fail('Planned tranches must match the expected loan amount.')
  if (planned && !drawdowns.length && l.balance) drawdowns.push({ date: start, amount: l.balance })
  const fees = recordDate(l.charges).filter(e => planned || e.date > today)
  const extras = recordDate(l.prepayments).filter(e => e.date >= today)
  if ([...fees, ...extras].some(e => !iso(e.date) || e.date < start || !amount(e.amount))) return fail('Check future charge and prepayment dates.')
  if (!l.balance && !drawdowns.length && !fees.length && !l.accruedInterest && !l.outstandingFees) {
    return { ...base, status: 'ok', annual: 0, monthly: 0, interest: 0, repayment: 0, fees: 0, cost: 0,
      nextPrincipal: 0, nextInterest: 0, debtAtRetirement: retirement(context) ? 0 : null }
  }
  if (!structures.includes(l.structure)) return fail('Select a supported repayment structure. Reverse mortgages require a lender schedule.', 'unsupported')
  if (!['free', 'flat', 'reducing'].includes(l.method)) return fail('Specify how interest is calculated.')
  if (!rate(annualRate(l))) return fail('Enter an annual interest rate, including zero where applicable.')
  if (l.method === 'free' && l.annualRate > 0) return fail('Resolve the conflicting interest-free terms and positive rate.')
  const irregular = ['step-up', 'step-down', 'flexible', 'custom'].includes(l.structure) || l.frequency === 'custom'
  const bullet = l.structure === 'bullet' || l.frequency === 'once'
  const revolving = l.structure === 'revolving'
  if (/overdraft|credit card outstanding|line of credit|cash credit|kisan credit/i.test(l.type || '') && !revolving) {
    return fail('Select a revolving structure and enter the intended repayment.', 'unsupported')
  }
  if (/reverse mortgage/i.test(l.type || '')) return fail('A reverse mortgage needs contractual disbursement and settlement terms.', 'unsupported')
  if (revolving && (!(l.intendedPayment > 0) || context.noFurtherDraws !== true)) {
    return fail('A revolving balance needs an intended payment and an explicit assumption of no more draws. Minimum due is not an EMI.', 'unsupported')
  }
  if (irregular && (!l.schedule?.length || l.schedule.some(e => !iso(e.date) || e.date < start || !amount(e.amount)))) {
    return fail('Enter dated payments for this repayment structure.')
  }
  const p = revolving && !l.frequency ? 12 : periods[l.frequency]
  if (revolving && !l.frequency) assumptions.push('Scenario uses monthly intended payments.')
  if (!irregular && !bullet && !(Number.isInteger(p) && p > 0)) return fail('Enter the repayment frequency.')
  if (l.tenure != null && (!Number.isInteger(l.tenure) || l.tenure <= 0 || l.tenure > 720)) return fail('Check remaining tenure in months.')
  const end = l.maturity || (l.tenure ? months(start, l.tenure) : bullet ? l.nextDue : null)
  if (end && (!iso(end) || end <= start || end > months(start, 720))) return fail('Check maturity date. Projection limit is 60 years.')
  if (l.nextDue && (!iso(l.nextDue) || l.nextDue < start || (!irregular && end && l.nextDue > end))) return fail('Check the next payment date.')
  if (!end && (bullet || ['equal', 'interest-only'].includes(l.structure))) return fail('Enter maturity or remaining tenure.')
  if (l.structure === 'balloon' && (!(l.balloonAmount > 0) || !iso(l.balloonDate) || l.balloonDate < start)) return fail('Enter the balloon amount and date.')
  const deferred = ['deferred', 'pre-emi'].includes(l.structure)
  if ((l.moratoriumStart || deferred) && !l.moratoriumEnd) return fail('Enter the moratorium end date.')
  const treatment = l.structure === 'pre-emi' ? 'pay' : l.moratoriumTreatment
  if (l.moratoriumEnd && (!iso(l.moratoriumEnd) || !['pay', 'waive', 'capitalise'].includes(treatment)
     || (l.moratoriumStart && (!iso(l.moratoriumStart) || l.moratoriumStart > l.moratoriumEnd)))) return fail('Check moratorium dates and interest treatment.')
  if (!irregular && !bullet && !l.nextDue) assumptions.push('First due date estimated one repayment period from the opening date.')
  if (l.rateType === 'floating' || l.rateType === 'hybrid') assumptions.push('Future rates held at the last known value except for dated revisions.')
  if (revolving) assumptions.push('Fixed intended payments and no new discretionary draws.')
  if (irregular || bullet) assumptions.push('Simple interest between dates on an actual/365 basis.')
  else assumptions.push('Annual nominal rate divided by payment frequency. Partial periods are prorated.')
  if (!l.charges?.length && l.outstandingFees == null) assumptions.push('No charges supplied. Estimates exclude unrecorded fees.')
  if (extras.length && l.prepaymentFee == null) warnings.push('Prepayment charges not supplied. Estimates exclude these charges.')
  const flatBase = planned ? l.balance : l.disbursed
  if (l.method === 'flat' && (!(flatBase > 0) || drawdowns.length > 1 || (!planned && drawdowns.length))) return fail('Flat-rate loans require the original principal and a single draw.')
  const due = calendar(l, start, p, end, irregular)
  const holiday = d => l.moratoriumEnd && d <= l.moratoriumEnd && d >= (l.moratoriumStart || start)
  const regular = due.filter(e => !holiday(e.date))
  if (!regular.length) return fail('No repayment dates remain after the moratorium.')
  const rateChanges = recordDate(l.rates).filter(e => e.date > start)
  if (rateChanges.some(e => !iso(e.date) || !rate(e.rate)) || (rateChanges.length && l.method === 'free')) return fail('Check future rate revisions.')
  const fixedPrincipal = l.structure === 'equal'
  let payment = revolving ? l.intendedPayment : l.instalment
  const derive = payment == null && !irregular && !bullet && !fixedPrincipal && l.structure !== 'interest-only'
  if (derive && (!end || !['emi', 'deferred', 'pre-emi'].includes(l.structure))) return fail('Enter an instalment or a supported remaining tenure.')
  if ((derive || fixedPrincipal) && drawdowns.some(e => e.date > regular[0].date)) return fail('Enter a lender schedule for draws after amortisation begins.')
  if (l.basis) assumptions.push('The recorded accrual-basis note does not override the standard calculation.')
  if (l.structure === 'pre-emi') assumptions.push('Pre-EMI services interest only. Verify against the lender amount.')
  if (derive) assumptions.push('Instalment estimated from the remaining term and rate at the first regular payment.')
  if (!irregular && !bullet && !derive && !fixedPrincipal && l.structure !== 'interest-only' && !amount(payment)) return fail('Check the repayment amount.')
  if (irregular && new Set(due.map(e => e.date)).size !== due.length) return fail('Combine custom payments on each date.')
  const events = new Map()
  function event(date) {
    if (!events.has(date)) events.set(date, rowFor(date, 0))
    return events.get(date)
  }
  for (const e of due) event(e.date).due = e
  for (const e of drawdowns) event(e.date).disbursement += e.amount
  for (const e of rateChanges) event(e.date).revision = e.rate
  for (const e of fees) event(e.date)[e.financed ? 'financedFees' : 'fees'] += e.amount
  for (const e of extras) event(e.date).prepayment += e.amount
  if (l.structure === 'balloon') event(l.balloonDate).balloon = l.balloonAmount
  let currentRate = annualRate(l), balance = planned ? 0 : cash(l.balance)
  let last = start, previousDue = start, index = 0, principalSlice = null
  let accrued = l.accruedInterest || 0
  const schedule = []
  const finalDraw = drawdowns.at(-1)?.date || start
  for (const date of [...events.keys()].sort()) {
    const row = events.get(date)
    const { due: coupon, revision, balloon = 0 } = row
    delete row.due
    delete row.revision
    delete row.balloon
    row.opening = balance
    if (date > last && balance > 0) {
      const basis = l.method === 'flat' ? flatBase : balance
      const next = due[index]?.date
      const full = due[index]?.full // When this payment would have fallen, had the loan not ended first.
      if (!next) return fail('Repayments end before the remaining obligations are covered.', 'insufficient')
      const previous = index ? previousDue : step(next, -1, p || 12)
      const span = days(previous, next)
      const fraction = irregular || bullet ? days(last, date) / 365
        : full ? days(last, date) / (p * days(index ? previousDue : start, full))
        : days(last, date) / (p * (index || start === previous || next !== step(start, 1, p) ? span : days(start, next)))
      accrued += basis * currentRate / 100 * fraction
    }
    last = date
    if (revision != null) currentRate = revision
    balance = cash(balance + row.disbursement + row.financedFees)
    if (coupon || balloon || row.prepayment >= balance && balance > 0) {
      const interest = cash(accrued)
      accrued = 0
      if (coupon && holiday(date)) {
        if (treatment === 'capitalise') row.capitalised = interest
        if (treatment === 'pay') row.interest = interest
      } else {
        row.interest = interest
        if (coupon) {
          if (derive && !payment) payment = regularPayment(balance, currentRate, regular.length, p, l.method, flatBase)
          if (fixedPrincipal && principalSlice == null) principalSlice = cash(balance / regular.length)
          let scheduled = irregular ? coupon.amount : payment
          if (fixedPrincipal) scheduled = principalSlice + interest
          if (l.structure === 'interest-only') scheduled = interest
          if (bullet || (l.structure === 'interest-only' && date === end)) scheduled = balance + interest
          if (scheduled < interest || (scheduled === interest && balance > 0 && !irregular &&
              !['interest-only', 'balloon'].includes(l.structure) && !extras.length)) {
            return fail('Instalment does not reduce the balance at this rate.', 'insufficient')
          }
          row.principal = cash(Math.min(balance, scheduled - interest))
          if ((derive || fixedPrincipal) && date === end) {
            if (balance - row.principal > regular.length * 0.1) warnings.push('The final estimated payment includes the outstanding residual at maturity.')
            row.principal = balance
          }
        }
        row.principal = cash(Math.min(balance, row.principal + balloon))
      }
      if (coupon) { previousDue = date; index++ }
    }
    balance = cash(balance + row.capitalised - row.principal)
    row.prepayment = cash(Math.min(row.prepayment, balance))
    if (row.prepayment) {
      const full = row.prepayment === balance
      if ((full ? l.canForeclose : l.canPrepay) === false || (l.lockUntil && date < l.lockUntil) ||
         (!full && (row.prepayment < (l.minPrepayment ?? 0) || row.prepayment > (l.maxPrepayment ?? Infinity)))) {
        return fail('Scheduled additional payment conflicts with the recorded prepayment conditions.')
      }
      row.fees = cash(row.fees + (full ? l.foreclosureFee ?? l.prepaymentFee ?? 0 : l.prepaymentFee || 0))
    }
    if (coupon && index === 1) row.fees = cash(row.fees + (l.outstandingFees || 0))
    row.instalment = cash(row.principal + row.interest)
    row.payment = cash(row.instalment + row.prepayment + row.fees)
    row.closing = balance = cash(balance - row.prepayment)
    if (!amount(balance) || !amount(row.payment)) return fail('Amounts exceed the supported calculation range.', 'unsupported')
    schedule.push(row)
    if (balance === 0 && date >= finalDraw && !accrued) break
  }
  if (balance > 0 || accrued > 0) return fail(end || irregular ? 'Payments do not cover the balance by the stated end date.' : 'No payoff within 60 years.', 'insufficient')
  const closureDate = schedule.at(-1)?.date ?? null
  const annualWindow = months(today, 12)
  const year = schedule.filter(e => e.date < annualWindow || (e.date === annualWindow && due[0].date !== today))
  const annual = sum(year, e => e.payment)
  const interest = sum(schedule, e => e.interest + e.capitalised)
  const totalFees = sum(schedule, e => e.fees + e.financedFees)
  const retire = retirement(context)
  const atRetirement = retire && schedule.filter(e => e.date <= retire).at(-1)
  const peak = schedule.reduce((largest, row) => row.payment > largest.payment ? row : largest)
  const prior = schedule.slice(0, -1).filter(r => r.instalment > 0).at(-1)
  const lifetimeInterest = base.paidInterest == null ? null : cash(interest + base.paidInterest)
  return { ...base, schedule, status: 'ok', finalPayment: schedule.at(-1).payment,
    peakPayment: peak.payment, peakDate: peak.date, priorInstalment: prior?.instalment ?? null,
    frequency: l.frequency ?? null, instalmentsRemaining: schedule.filter(r => r.instalment > 0).length, closureDate, annual, monthly: cash(annual / 12), interest,
    repayment: sum(schedule, e => e.payment), fees: totalFees, cost: cash(interest + totalFees),
    nextPrincipal: sum(year, e => e.principal + e.prepayment), nextInterest: sum(year, e => e.interest),
    lifetimeInterest, lifetimeCost: lifetimeInterest != null && base.paidFees != null ? cash(lifetimeInterest + base.paidFees + totalFees) : null,
    debtAtRetirement: retire ? atRetirement?.closing ?? (planned ? 0 : cash(l.balance)) : null }
}
