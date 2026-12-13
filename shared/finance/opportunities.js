import { amount, days, isActive, iso } from './common.js'
import { analyse } from './analyse.js'

const high = 'High priority', explore = 'Worth exploring', monitor = 'Monitor', info = 'Information required'
const priorities = [high, explore, monitor, info]

export function opportunities(loans, ctx) {
  const active = loans.filter(l => isActive(l) && (!l.currency || l.currency === 'INR'))
  const { summary, loans: results } = analyse(active, { ...ctx, includePlanned:false })
  const current = active.filter(l => l.status === 'current' && l.balance > 0)
  const byId = new Map(results.map(r => [r.id, r]))
  const opportunities = []
  const cashTight = summary.surplus != null && summary.surplus < 0
  const constrained = cashTight || summary.surplus == null || !(ctx.liquidAssets > (ctx.emergencyReserve || 0))
  function add(rule, affected, priority, category, title, observation, explanation, action, tradeOff, scenarioType, field, reason) {
    const one = affected.length === 1 && rule !== 'cash'
    const reliable = affected.every(l => l.verified && l.asOf && days(l.asOf, ctx.today) <= 90)
    opportunities.push({
      id: rule + ':' + (one ? affected[0].id : 'portfolio'), loanIds: affected.map(l => l.id),
      title, priority, category, observation, explanation, action, tradeOff, scenarioType, field,
      quality: priority === info ? 'Incomplete' : reliable ? 'Verified inputs' : 'Check inputs',
      reason: reason || explanation, assumptions: ['Recorded terms as of ' + ctx.today + '. No market offer or saving assumed.'],
    })
  }
  if (cashTight) add('cash', current, high, 'Cash flow', 'Review a projected cash shortfall',
    'Average monthly outgo exceeds recorded income by ₹' + Math.abs(summary.surplus).toLocaleString('en-IN') + '.',
    'Recorded expenses and scheduled payments exceed income over the next 12 months.',
    'Review income, essential expenses and repayment dates together.', 'Extending terms can raise borrowing costs.', null, 'instalment')
  const rates = current.map(l => byId.get(l.id)?.annualRate).filter(amount)
  for (const l of active) {
    const name = l.name || l.type || 'Loan'
    const r = byId.get(l.id)
    const note = (rule, priority, category, title, ...args) => add(rule, [l], priority, category, title + ' · ' + name, ...args)
    if (l.status === 'planned') {
      const due = !iso(l.startDate) || l.startDate <= ctx.today
      note('planned', due ? info : explore, 'Planned borrowing', due ? 'Check borrowing status' : 'Compare planned borrowing',
        due ? 'The planned date is due or missing.' : 'Borrowing is planned for ' + l.startDate + '.',
        'A planned loan changes future commitments only if taken.', 'Confirm, defer or compare with no borrowing.',
        'A larger down payment reduces available cash.', due ? null : 'borrow', 'startDate')
      continue
    }
    if (l.overdue > 0) note('arrears', high, 'Repayment risk', 'Check overdue dues',
      'The register shows ₹' + l.overdue.toLocaleString('en-IN') + ' overdue.', 'An overdue payment needs prompt reconciliation.',
      'Verify the latest statement and payment status.', 'Arrears may already be included in the balance.', null, 'overdue')
    if (l.balance === 0) continue
    if (r.status === 'insufficient') note('short', high, 'Repayment risk', 'Check the repayment amount',
      r.warnings.at(-1), 'The schedule does not clear this debt.', 'Review the instalment and maturity with the lender.',
      'Increasing instalments can reduce monthly surplus.', null, 'instalment')
    const stale = !iso(l.asOf) || days(l.asOf, ctx.today) > 90
    const mismatch = l.sanctioned != null && l.disbursed > l.sanctioned
    const missing = ['incomplete','unsupported'].includes(r.status)
    const field = l.balance == null ? 'balance' : r.annualRate == null ? 'annualRate' : !l.frequency ? 'frequency'
      : !l.structure ? 'structure' : !l.method ? 'method' : l.structure === 'revolving' ? 'intendedPayment' : 'instalment'
    if (missing || stale || mismatch) note('data', info, 'Information', 'Review loan details',
      [missing && r.warnings.at(-1), stale && 'Update the balance date.', mismatch && 'Disbursed amount exceeds sanction.'].filter(Boolean).join(' '),
      'These inputs affect projected costs and dates.', 'Check the record against the latest statement.',
      'Use confirmed values before comparing alternatives.', null, missing ? field : stale ? 'asOf' : 'disbursed')
    const pledged = (l.collateral || []).filter(c => !c.released)
    if (pledged.length === 1 && r.ltv != null && pledged[0].limit != null && r.ltv > pledged[0].limit) {
      note('margin', high, 'Collateral risk', 'Check collateral cover',
        'Current LTV of ' + r.ltv + '% exceeds the recorded ' + pledged[0].limit + '% limit.',
        'The reported collateral value may no longer cover lender requirements.',
        'Verify valuations and the current lender limit.', 'Pledging additional assets reduces flexibility.', null, 'collateral')
    }
    if (l.structure === 'revolving' && l.balance > 0) {
      note('revolve', monitor, 'Borrowing cost', 'Review revolving repayments',
        r.utilisation == null ? 'An outstanding revolving balance is recorded.' : 'Recorded utilisation is ' + r.utilisation + '%.',
        'Minimum dues alone do not predict payoff.', 'Enter intended payments and compare assuming no new draws.',
        'New spending or daily interest could increase costs.', l.intendedPayment > 0 ? 'instalment' : null, 'intendedPayment')
      continue
    }
    if (r.status !== 'ok' || stale) continue
    if (r.debtAtRetirement > 0) note('retire', monitor, 'Retirement', 'Review debt at retirement',
      'Estimated balance at retirement is ₹' + r.debtAtRetirement.toLocaleString('en-IN') + '.',
      'Repayments could continue after employment income changes.', 'Compare an earlier payoff date.',
      'Faster repayment leaves less money for goals today.', l.structure === 'emi' ? 'target' : null, 'tenure')
    if (['floating', 'hybrid'].includes(l.rateType)) note('reset', monitor, 'Rate exposure', 'Stress-test a rate reset',
      'The recorded rate is ' + r.annualRate + '%.', 'Rates can change and extend the repayment period.',
      'Compare higher and lower rates.', 'Actual resets depend on the contract.', 'rate', 'annualRate')
    const highest = rates.length > 1 && r.annualRate === Math.max(...rates) && Math.min(...rates) < r.annualRate
    if (highest || l.apr > r.annualRate || r.interest > 0 && l.canPrepay !== false && l.structure === 'emi') {
      const can = l.canPrepay !== false && (!l.lockUntil || l.lockUntil <= ctx.today)
      const priority = !l.verified || constrained || !can ? monitor : explore
      note('cost', priority, 'Borrowing cost', highest ? 'Review the highest nominal rate' : 'Compare borrowing costs',
        highest ? 'At ' + r.annualRate + '% this rate is highest among recorded current loans.'
          : 'Estimated interest remaining is ₹' + r.interest.toLocaleString('en-IN') + '.',
        'Compare total cost over the remaining term, including charges.',
        can ? 'Confirm charges and compare a prepayment with the existing schedule.' : 'Check restrictions and obtain a quote before comparing.',
        'Protect emergency cash. A lower instalment can cost more overall.', can ? 'prepay' : 'refinance', 'prepaymentFee',
        priority === monitor ? 'Check liquidity, verification and contractual restrictions first.' : 'Verified inputs and positive cash flow support exploring alternatives.')
    }
  }
  if (current.length > 1 && summary.complete) add('portfolio', current, constrained ? monitor : explore, 'Portfolio',
    'Compare repayment order', current.length + ' funded loans are open.', 'Different orders can release cash or reduce interest at different times.',
    'Compare equal budgets and check consolidation costs.', 'A longer combined term may offset payment relief.',
    'strategy', null, constrained ? 'Confirm monthly surplus and liquid reserves before allocating funds.' : 'Multiple projected schedules can be compared.')
  return opportunities.sort((a,b) => priorities.indexOf(a.priority) - priorities.indexOf(b.priority))
}
