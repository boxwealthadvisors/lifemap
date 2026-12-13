import test from 'node:test'
import assert from 'node:assert/strict'
import { opportunities, simulate, validateScenario, project } from '../shared/finance/index.js'

const ctx = { today:'2026-03-20', age:60, retirementAge:61, annualIncome:600000, annualExpenses:300000, liquidAssets:20000, emergencyReserve:10000 }
const l = Object.freeze({id:'a',status:'current',verified:true,asOf:ctx.today,type:'Personal loan',structure:'emi',method:'reducing',
  frequency:'monthly',annualRate:12, balance:100000, instalment:5000, prepaymentFee:0, foreclosureFee:0,canPrepay:true})
const b = Object.freeze({...l,id:'b',balance:30000,annualRate:8,instalment:2000})
const run = (type, params, list = [l]) => {
  const r = simulate(list, ctx, { type, loanIds:list.map(item => item.id), ...params })
  assert.equal(r.valid,true, r.errors.join(' '))
  assert.ok(Math.abs(r.netSavings + r.delta.cost) < .001)
  return r
}

test('prepayment, fee and reserve reconcile and leave records untouched', () => {
  const a = run('prepay',{amount:20000,fees:500})
  assert.equal(a.proposed.upfront,20500)
  assert.equal(a.proposed.liquidity,-500)
  assert.ok(a.warnings.some(w => w.includes('reserve')))
  assert.equal(a.proposed.principal,80000)
  assert.ok(a.monthsSaved>0)
  assert.equal(a.proposed.repayment,100500+a.proposed.interest)
  assert.equal(run('prepay',{amount:100000}).proposed.debtFreeDate,ctx.today)
  const lower = run('prepay',{amount:20000,reduceInstalment:true})
  assert.ok(lower.proposed.monthly < a.proposed.monthly)
  assert.equal(lower.monthsSaved,0)
  assert.equal(l.balance,100000)
  assert.equal(simulate([{...l,lockUntil:'2028-01-01'}],ctx,{type:'prepay',loanIds:['a'],amount:1000}).valid,false)
})
test('refinance and consolidation use all costs and never combine independent savings', () => {
  const r = run('refinance',{tenure:60, rate:9, fees:4000})
  assert.ok(r.delta.monthly < 0)
  assert.ok(r.netSavings < 0)
  assert.equal(r.breakEvenMonths,null)
  const c = run('consolidate',{tenure:20,rate:5,fees:900},[l,b])
  assert.equal(c.proposed.activeCount,1)
  assert.equal(c.base.principal,c.proposed.principal)
  assert.equal(c.proposed.cost,c.proposed.interest+900)
  assert.ok(c.netSavings>0)
  assert.ok(c.breakEvenMonths>0)
  assert.throws(()=>validateScenario({type:'refinance',loanIds:['a'],rate:3,tenure:3}), RangeError)
  assert.throws(()=>validateScenario({type:'consolidate',loanIds:['a','a'],rate:3,tenure:3,fees:0}), RangeError)
})
test('additional borrowing starts in future, cash and debt stay distinct', () => {
  const terms = {amount:50000,tenure:12,rate:10,fees:500,downPayment:5000,startDate:'2028-01-01',loanIds:[]}
  const r = run('borrow',terms,[l])
  assert.equal(r.delta.principal,0)
  assert.equal(r.delta.plannedPrincipal,50000)
  assert.equal(r.delta.monthly,0)
  assert.equal(r.delta.liquidity,-5500)
  assert.equal(r.proposed.debtFreeDate,'2029-01-01')
  const short = {...l,tenure:15,status:'planned',startDate:'2028-01-01'}
  assert.equal(simulate([short],ctx,{type:'borrow',loanIds:['a']}).valid,false)
  assert.equal(run('borrow',{tenure:15},[short]).proposed.plannedPrincipal,100000)
})
test('recurring extras, terms, rates, target date, custom repayment and revolving behaviour', () => {
  const r = run('recurring',{amount:1000})
  assert.ok(r.netSavings>0 && r.monthsSaved>0)
  assert.equal(run('target',{targetDate:'2027-03-20'}).proposed.debtFreeDate,'2027-03-20')
  assert.ok(run('term',{tenure:12}).proposed.monthly>5000)
  assert.ok(run('rate',{rateDelta:-1}).netSavings>0)
  // A tiny last payment is spread over the whole remaining term on recast.
  const recast = run('rate',{rateDelta:0.5,reduceInstalment:true})
  assert.equal(recast.monthsSaved,0)
  assert.ok(recast.delta.interest > 0 && recast.delta.monthly < 0)
  assert.equal(run('custom',{schedule:[{date:'2026-05-20',amount:110000}]}).proposed.debtFreeDate,'2026-05-20')
  assert.ok(run('instalment',{amount:8000,noFurtherDraws:true},[{...l,structure:'revolving',intendedPayment:5000}]).netSavings>0)
})
test('rollover strategies use each budget once and pay fees', () => {
  for (const strategy of ['avalanche','cashflow','custom','snowball']) {
    const r = run('strategy',{amount:3000,strategy,fees:10},[l,b])
    assert.ok(r.monthsSaved>0 && r.netSavings>0)
    assert.ok(r.proposed.fees>0)
    assert.ok(r.proposed.annual<=120000)
  }
})
test('rules prioritise actual risk, separate data checks, withhold unpriced benefits', () => {
  const security = {...l,type:'Loan against shares',collateral:[{value:120000,limit:60}],overdue:100}
  const o = opportunities([security,{...b,annualRate:null}],ctx)
  assert.equal(o[0].priority,'High priority')
  assert.ok(o.some(a => a.field === 'collateral'))
  assert.ok(o.some(a => a.priority === 'Information required' && a.field === 'annualRate'))
  assert.ok(o.every(a => a.reason && a.action && a.netSavings == null))
  assert.equal(new Set(o.map(item=>item.id)).size,o.length)
  assert.deepEqual(opportunities([{...l,status:'closed'}],ctx),[])
  assert.ok(!opportunities([{...l,asOf:'2024-03-20'}],ctx).some(a=>a.scenarioType==='prepay'))
  assert.ok(project({...l,prepayments:[{date:'2026-04-20',amount:30000}]},ctx).closureDate<project(l,ctx).closureDate)
})

test('a planned loan with a known payment needs no invented term', () => {
  const planned = { ...l, status:'planned', startDate:'2027-04-01' }
  const projected = project(planned,ctx)
  const adjusted = run('borrow',{},[planned])
  assert.equal(adjusted.proposed.debtFreeDate,projected.closureDate)
  assert.equal(projected.priorInstalment,l.instalment)
  assert.equal(projected.peakPayment,l.instalment)
  assert.equal(projected.peakDate,'2027-05-01')
  assert.ok(projected.finalPayment<=l.instalment)
})

test('rollover reserves the actual foreclosure fee and treats partial limits separately', () => {
  const small = { ...l, annualRate:0, balance:2000, instalment:1000, foreclosureFee:300 }
  const other = { ...small, id:'b' }
  const below = run('strategy',{amount:1000,strategy:'custom'},[small,other])
  assert.equal(below.proposed.fees,0)
  assert.equal(below.proposed.repayment,4000)
  const exact = run('strategy',{amount:1300,strategy:'custom'},[{...small,maxPrepayment:500},other])
  assert.equal(exact.proposed.fees,300)
  assert.equal(exact.proposed.repayment,4300)
  const full = run('prepay',{amount:2000},[{...small,maxPrepayment:500,canPrepay:false,canForeclose:true}])
  assert.equal(full.proposed.upfront,2300)
})
test('personal net worth deducts upfront cash and avoids assuming a new joint allocation', () => {
  const inputs = {...ctx,assetsValue:400000}
  const params = {type:'prepay',amount:10000,fees:20,loanIds:['a']}
  const own = simulate([l],inputs,params)
  assert.equal(own.delta.personalNetWorth,-20)
  const joint = simulate([{...l,allocation:50}],inputs,params)
  assert.equal(joint.delta.personalNetWorth,null)
  assert.equal(joint.delta.netWorth,-20)
  assert.ok(joint.warnings.some(w=>w.includes('ownership')))
})
