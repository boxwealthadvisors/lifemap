import { amount, annualRate, cash, iso, isActive, monthDiff, months, rate, sum, unique } from './common.js'
import { analyse } from './analyse.js'
import { project } from './project.js'

const types = ['prepay', 'recurring', 'instalment', 'term', 'rate', 'refinance', 'consolidate', 'strategy', 'borrow', 'target', 'custom']
function check(ok, message) {
  if (!ok) throw new RangeError(message)
}

export function validateScenario(raw) {
  check(raw && types.includes(raw.type), 'Select a supported scenario.')
  const { type } = raw
  const ids = raw.loanIds ?? []
  check(Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.length && id.length <= 100)
    && unique(ids).length === ids.length && ids.length <= 100, 'Select each loan only once.')
  const multiple = ['strategy', 'consolidate'].includes(type)
  check(multiple ? ids.length >= 2 : type === 'borrow' ? ids.length <= 1 : ids.length === 1,
    multiple ? 'Select at least two loans.' : 'Select one loan.')
  const a = { type, loanIds: [...ids] }
  for (const key of ['amount', 'rate', 'tenure', 'fees', 'rateDelta', 'downPayment', 'emergencyReserve', 'startDate', 'targetDate', 'strategy', 'reduceInstalment', 'noFurtherDraws']) {
    if (raw[key] == null || raw[key] === '') continue
    const v = raw[key]
    if (key === 'strategy') check(['avalanche', 'snowball', 'cashflow', 'custom'].includes(v), 'Select a repayment strategy.')
    else if (key === 'tenure') check(Number.isInteger(v) && v > 0 && v <= 720, 'Term must be 1 to 720 whole months.')
    else if (key.endsWith('Date')) check(iso(v), 'Enter a valid date.')
    else if (key === 'rate') check(rate(v), 'Enter a valid annual rate.')
    else if (key === 'rateDelta') check(typeof v === 'number' && Math.abs(v) <= 1000, 'Enter the rate change in percentage points.')
    else if (['reduceInstalment', 'noFurtherDraws'].includes(key)) check(typeof v === 'boolean', 'Invalid scenario option.')
    else check(amount(v), 'Enter a non-negative amount for ' + key + '.')
    a[key] = v
  }
  if (['prepay', 'recurring', 'instalment'].includes(type)) check(a.amount > 0, 'Enter a positive payment.')
  if (type === 'strategy') check(a.strategy && amount(a.amount), 'Enter a strategy and a monthly extra budget, including zero.')
  if (type === 'target') check(a.targetDate, 'Specify the target date.')
  if (type === 'rate') check(a.rateDelta, 'Specify a non-zero rate change.')
  if (type === 'term') check(a.tenure, 'Enter the revised term in months.')
  if (type === 'custom') {
    const list = raw.schedule
    check(Array.isArray(list) && list.length && list.length <= 720 && list.every(e => e && iso(e.date) && amount(e.amount)), 'Provide up to 720 dated payments.')
    a.schedule = list.map(({ date, amount }) => ({ date, amount }))
  }
  if (['refinance', 'consolidate'].includes(type)) {
    check(rate(a.rate) && a.tenure && amount(a.fees), 'Enter the offer rate, months and total switching costs, including any foreclosure fee. Enter zero only if confirmed.')
  }
  if (type === 'borrow' && !ids.length) {
    check(a.amount > 0 && rate(a.rate) && a.tenure && a.startDate && amount(a.downPayment) && amount(a.fees),
      'Enter principal after down payment, rate, term, start date, down payment and fees. Use zero where appropriate.')
  }
  return a
}

function extraFee(l, a, date, extra) {
  check((extra === l.balance ? l.canForeclose !== false : l.canPrepay !== false) && (!l.lockUntil || date >= l.lockUntil), 'Prepayment is restricted for the selected date.')
  if (extra !== l.balance) check(extra >= (l.minPrepayment || 0) && extra <= (l.maxPrepayment ?? Infinity), 'Amount outside the recorded prepayment limits.')
  const fee = a.fees ?? (extra === l.balance ? l.foreclosureFee : l.prepaymentFee)
  check(amount(fee), 'Confirm the charge per additional payment. Enter zero only if there is no fee.')
  return fee
}

// Construct a proposed list of extras, then price those events through the ordinary projection.
// Only synchronous monthly loans are eligible. Do not spend a future released EMI early.
function strategy(list, a, ctx) {
  const states = list.map(l => {
    check(l.structure === 'emi' && l.method !== 'flat' && l.frequency === 'monthly'
      && !l.moratoriumEnd && !l.accruedInterest && !l.outstandingFees
      && !['rates', 'disbursements', 'charges', 'prepayments'].some(key => l[key]?.some(e => e.date >= ctx.today)),
    'Strategies require monthly reducing or free EMIs without other scheduled events or arrears.')
    const rows = project(l, ctx).schedule
    check(rows.length && rows[0].date === months(ctx.today, 1)
      && rows.every((row, i) => row.date === months(ctx.today, i + 1)),
    'For rollover, align due dates one month from today and monthly thereafter.')
    return { l, balance: l.balance, emi: l.instalment || rows[0].instalment, extras: [], fee: a.fees ?? l.prepaymentFee }
  })
  for (let t = 1; t <= 720 && states.some(s => s.balance); t++) {
    let budget = cash(a.amount + sum(states.filter(s => !s.balance), s => s.emi))
    const date = months(ctx.today, t)
    for (const s of states) {
      if (s.balance) s.balance = Math.max(0, cash(s.balance + cash(s.balance * annualRate(s.l) / 1200) - s.emi))
    }
    const order = states.filter(s => s.balance > 0)
    if (a.strategy === 'snowball') order.sort((x, y) => x.balance - y.balance)
    if (a.strategy === 'avalanche') order.sort((x, y) => annualRate(y.l) - annualRate(x.l))
    if (a.strategy === 'cashflow') order.sort((x, y) => y.emi / y.balance - x.emi / x.balance)
    for (const s of order) {
      if (budget <= 0) break
      check(amount(s.fee), 'Confirm the prepayment charge for each selected loan.')
      const settlementFee = a.fees ?? s.l.foreclosureFee ?? s.fee
      const settle = s.l.canForeclose !== false && cash(s.balance + settlementFee) <= budget
      const charge = settle ? settlementFee : s.fee
      const extra = settle ? s.balance : cash(Math.min(budget - charge, s.l.maxPrepayment ?? Infinity))
      // If closing costs more than the budget, skip the payoff instead of overspending.
      if (extra <= 0 || (!settle && (extra >= s.balance || extra < (s.l.minPrepayment || 0)))) continue
      extraFee({ ...s.l, balance:s.balance }, { fees:charge }, date, extra)
      s.extras.push({ date, amount:extra })
      s.balance = cash(s.balance - extra)
      budget = cash(budget - extra - charge)
    }
  }
  return states.map(s => ({ ...s.l, prepayments: s.extras, prepaymentFee: s.fee, foreclosureFee: a.fees ?? s.l.foreclosureFee }))
}

function exchange(list, a, ctx, warnings, assumptions) {
  const { type, amount: value } = a
  const l = list[0]
  const out = { loans: [], principalPaid: 0, fees: 0, down: 0 }
  if (type === 'borrow') {
    const startDate = a.startDate || l?.startDate
    const balance = value ?? l?.balance
    const annual = a.rate ?? (l && annualRate(l))
    const tenure = a.tenure ?? l?.tenure
    check(startDate >= ctx.today && balance > 0 && (tenure || l?.instalment > 0 || l?.maturity) && rate(annual), 'Check expected date, principal, rate and term or payment.')
    if (l && !a.tenure && l.instalment > 0) assumptions.push('Uses the planned instalment and frequency. Enter an alternative term to recalculate the instalment.')
    check(!l || l.structure === 'emi' && l.method !== 'flat' && !l.disbursements?.length, 'Enter a separate offer for a complex planned facility.')
    out.down = a.downPayment ?? l?.downPayment ?? 0
    if (a.downPayment == null && l?.downPayment == null) warnings.push('No down payment supplied. Liquidity excludes any unrecorded contribution.')
    if (a.fees == null && !l?.charges?.length) warnings.push('Borrowing fees are unknown. Confirm the total cost.')
    out.fees = a.fees || 0
    assumptions.push('Compares no new borrowing with a reducing loan. Enter principal net of down payment. Upfront outlay is reserved today.')
    out.loans.push({ id:l?.id || 'new', status:'planned', name:l?.name || 'New borrowing', structure:'emi',
      frequency: l?.frequency || 'monthly', instalment: a.tenure ? null : l?.instalment,
      maturity: !a.tenure && !a.startDate ? l?.maturity : null, nextDue: !a.startDate ? l?.nextDue : null,
      method:'reducing', annualRate:annual, balance, tenure, startDate, charges:a.fees == null ? l?.charges : [] })
  } else if (['refinance', 'consolidate'].includes(type)) {
    for (const loan of list) {
      check(loan.canForeclose !== false && (!loan.lockUntil || loan.lockUntil <= ctx.today), 'Check foreclosure permission and the lock-in date before switching.')
      check(!loan.disbursements?.some(d => d.date > ctx.today), 'A future draw cannot be replaced by this offer.')
    }
    const known = sum(list, loan => (loan.foreclosureFee || 0) + (loan.outstandingFees || 0))
    check(a.fees >= known, 'Total switching charges must cover the recorded foreclosure and outstanding fees.')
    out.fees = a.fees
    out.loans.push({ id:l.id, name:'Replacement', status:'current', asOf:ctx.today, structure:'emi', frequency:'monthly',
      method:'reducing', rateType:'fixed', annualRate:a.rate, balance:sum(list, loan => loan.balance + (loan.accruedInterest || 0)), tenure:a.tenure })
    assumptions.push('One replacement monthly reducing loan today, including unpaid interest. Switching costs are paid once in cash and include settlement charges.')
  } else if (type === 'strategy') {
    out.loans = strategy(list, a, ctx)
    assumptions.push('Extra monthly budget includes charges. Full released instalments roll over from the following month. Custom order follows selection order.')
  } else {
    const revised = { ...l }
    out.loans.push(revised)
    const projection = project(l, ctx)
    const regular = l.structure === 'emi' && l.method !== 'flat' && !l.moratoriumEnd
    const recast = () => {
      check(regular, 'Recalculating payments requires an ordinary reducing or interest-free EMI.')
      revised.instalment = null
      revised.tenure = null
      revised.maturity = projection.closureDate
    }
    const keepPayment = () => {
      if (regular) {
        revised.instalment = l.instalment || projection.schedule.find(r => r.instalment)?.instalment
        revised.maturity = null
        revised.tenure = null
      }
    }
    if (type === 'prepay') {
      check(value <= l.balance, 'Prepayment exceeds current principal.')
      check(!l.accruedInterest && !l.outstandingFees, 'Confirm arrears before prepaying.')
      out.fees = extraFee(l, a, ctx.today, value)
      out.principalPaid = value
      revised.balance = cash(l.balance - value)
      if (revised.balance > 0) {
        if (a.reduceInstalment) recast()
        else keepPayment()
      }
      assumptions.push('Payment applied to principal today. Interest starts on the reduced balance.')
    } else if (type === 'recurring') {
      check(!l.prepayments?.some(e => e.date >= ctx.today), 'Existing extra payments overlap this scenario.')
      const dates = projection.schedule.filter(r => r.instalment > 0)
      check(dates.length > 0, 'No remaining instalments.')
      revised.prepaymentFee = extraFee(l, a, dates[0].date, value)
      revised.foreclosureFee = a.fees ?? l.foreclosureFee
      revised.prepayments = dates.map(r => ({ date:r.date, amount:value }))
      assumptions.push('Extra principal follows each instalment. The entered charge applies to each extra payment.')
    } else if (type === 'instalment') {
      check(regular || l.structure === 'revolving', 'A revised instalment needs a regular EMI or explicit revolving plan.')
      keepPayment()
      if (l.structure === 'revolving') revised.intendedPayment = value
      else revised.instalment = value
    } else if (type === 'term' || type === 'target') {
      recast()
      revised.maturity = type === 'term' ? months(ctx.today, a.tenure) : a.targetDate
    } else if (type === 'rate') {
      if (a.reduceInstalment) recast()
      else keepPayment()
      revised.annualRate = Number((annualRate(l) + a.rateDelta).toFixed(4))
      check(rate(revised.annualRate) && l.method !== 'free', 'Check the proposed annual rate and interest method.')
      check(revised.annualRate >= (l.floor ?? 0) && revised.annualRate <= (l.cap ?? Infinity), 'Rate outside contractual floor or cap.')
      revised.rates = []
      assumptions.push('The revised rate applies from today and replaces future revisions.')
    } else if (type === 'custom') {
      revised.structure = 'custom'
      revised.frequency = 'custom'
      revised.schedule = a.schedule
      revised.tenure = null
      revised.maturity = null
      revised.nextDue = null
      revised.prepayments = []
      assumptions.push('Dated payments replace the existing schedule and planned extras.')
    }
  }
  return out
}

function comparison(report, ctx, proposal = {}) {
  const { principalPaid = 0, fees = 0, down = 0 } = proposal
  const s = report.summary
  const upfront = cash(principalPaid + fees + down)
  const liquidity = amount(ctx.liquidAssets) ? cash(ctx.liquidAssets - upfront) : null
  return { ...s, personalNetWorth:s.personalNetWorth == null ? null : cash(s.personalNetWorth - upfront), liquidity, upfront, fees:cash(s.fees + fees), cost:cash(s.cost + fees),
    repayment:cash(s.repayment + fees + principalPaid), netWorth:s.netWorth == null ? null : cash(s.netWorth - upfront) }
}

// First month after which cumulative payment relief never falls below switching costs again.
function breakEven(base, proposed, fees) {
  const a = base.monthly, b = proposed.monthly
  let balance = -fees, lastNegative = fees > 0 ? 0 : -1
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    balance = cash(balance + (a[i]?.payment ?? 0) - (b[i]?.payment ?? 0))
    if (balance < 0) lastNegative = i
  }
  return balance > 0 ? lastNegative + 1 : null
}

export function simulate(loans, context, assumptions) {
  const warnings = [], notes = []
  try {
    const a = validateScenario(assumptions)
    const ctx = { ...context, noFurtherDraws: a.noFurtherDraws === true, includePlanned: false }
    check(iso(ctx.today), 'Supply a calculation date.')
    const active = loans.filter(isActive)
    const selected = a.loanIds.map(id => active.find(l => l.id === id))
    check(selected.every(l => l && l.status === (a.type === 'borrow' ? 'planned' : 'current')
      && (!l.currency || l.currency === 'INR')), 'Check the selected records and loan statuses.')
    if (a.type !== 'borrow') check(selected.every(l => l.balance > 0), 'Select loans with a known positive balance.')
    let others = active.filter(l => l.status === 'current' && !a.loanIds.includes(l.id))
    if (!analyse(others, ctx).summary.complete) {
      others = []
      ctx.annualIncome = ctx.annualExpenses = ctx.assetsValue = null
      warnings.push('Other loans lack repayment details. Comparing the selection only. Household metrics are withheld.')
    }
    const baseline = analyse(a.type === 'borrow' ? others : [...others, ...selected], ctx)
    check(baseline.summary.complete, 'Resolve the current repayment schedule before comparing alternatives.')
    const replacement = exchange(selected, a, ctx, warnings, notes)
    const after = analyse([...others, ...replacement.loans], { ...ctx, includePlanned:true })
    check(after.summary.complete, after.loans.find(l => l.status !== 'ok')?.warnings.at(-1) || 'Check proposed terms.')
    const base = comparison(baseline, ctx)
    const proposed = comparison(after, ctx, replacement)
    if (replacement.principalPaid && !proposed.debtFreeDate && !proposed.principal) {
      proposed.debtFreeDate = ctx.today
      proposed.debtFreeAge = ctx.age ?? null
    }
    // Proposed shared liability and payment splits need fresh agreement on replacement loans.
    if (selected.some(l => l.joint || l.entity === 'company' || l.entity === 'other'
      || l.includeInPlan === false || l.cashFlow === false || l.netWorth === false
      || (l.allocation ?? 100) !== 100 || (l.contribution ?? 100) !== 100)) {
      for (const key of ['personalOutstanding','personalAnnual','personalNetWorth','personalRepaymentToIncome']) {
        base[key] = proposed[key] = null
      }
      warnings.push('Comparing full loan obligations. Confirm ownership, contribution shares and personal plan exclusions before using these figures.')
    }
    const delta = {}
    for (const key of Object.keys(base)) {
      delta[key] = Number.isFinite(base[key]) && Number.isFinite(proposed[key]) ? cash(proposed[key] - base[key]) : null
    }
    const netSavings = cash(base.cost - proposed.cost)
    const monthsSaved = proposed.debtFreeDate && base.debtFreeDate ? monthDiff(proposed.debtFreeDate, base.debtFreeDate) : null
    const breakEvenMonths = ['refinance','consolidate'].includes(a.type) ? breakEven(baseline, after, replacement.fees) : null
    const reserve = a.emergencyReserve ?? ctx.emergencyReserve
    if (proposed.liquidity == null || !amount(reserve)) warnings.push('Check liquid funds and an emergency reserve before committing.')
    if (proposed.liquidity != null && proposed.liquidity < (reserve ?? 0)) warnings.push('Upfront cash would leave less than the available reserve requirement.')
    if (proposed.surplus == null) warnings.push('Monthly affordability is uncertain without complete income and spending.')
    else if (proposed.surplus < 0) warnings.push('Proposed payments and expenses exceed recorded income.')
    if (delta.monthly < 0 && netSavings <= 0) warnings.push('Lower monthly payments do not reduce total borrowing costs here.')
    if (selected.some(l => l.canPrepay == null) && ['prepay','strategy','recurring'].includes(a.type)) warnings.push('Confirm prepayment permission with each lender.')
    const records = [...baseline.loans, ...after.loans]
    return { valid:true, errors:[], base, proposed, delta, netSavings, monthsSaved, breakEvenMonths,
      warnings:unique([...warnings, ...records.flatMap(l => l.warnings)]),
      assumptions:unique([...notes, 'Nominal cost difference excludes principal, down payments and investment returns. Upfront cash is separate from monthly payments.', ...records.flatMap(l => l.assumptions)]) }
  } catch (e) {
    if (!(e instanceof RangeError)) throw e
    return { valid:false, errors:[e.message], warnings, assumptions:notes }
  }
}
