import test from 'node:test'
import assert from 'node:assert/strict'
import { project, analyse } from '../shared/finance/index.js'

const today = '2026-01-31'
const ctx = { today, annualIncome: 240000, annualExpenses: 60000, assetsValue: 300000, age: 59, retirementAge: 60 }
const home = { id: '1', name: 'Home', type: 'Home loan', balance: 120000, annualRate: 10, method: 'reducing', rateType: 'fixed',
  frequency: 'monthly', tenure: 12, status: 'current', structure: 'emi', asOf: today }
function run(opts) {
  const r = project({ ...home, ...opts }, ctx)
  assert.equal(r.status, 'ok', r.warnings.join(' '))
  for (const s of r.schedule) {
    assert.ok(s.closing >= 0)
    assert.ok(Math.abs(s.opening + s.disbursement + s.capitalised + s.financedFees - s.principal - s.prepayment - s.closing) < 0.001)
    assert.ok(Math.abs(s.payment - s.principal - s.interest - s.prepayment - s.fees) < 0.001)
  }
  return r
}

test('EMI fixture, leap day clamping and final partial payment', () => {
  const r = run({})
  assert.equal(r.schedule[0].payment, 10549.91)
  assert.equal(r.schedule[0].date, '2026-02-28')
  assert.equal(r.schedule[1].date, '2026-03-31')
  assert.equal(r.interest, 6598.89)
  assert.equal(r.annual, r.repayment)
  assert.equal(r.schedule.at(-1).closing, 0)
  assert.equal(run({ annualRate: 0, instalment: 11000 }).schedule.at(-1).payment, 10000)
})
test('zero, equal principal, flat, interest-only and irregular schedules', () => {
  assert.equal(run({ type:'Family', method:'free', annualRate:null }).interest, 0)
  assert.equal(run({ type:'Car', structure:'equal', frequency:'quarterly' }).interest, 7500)
  assert.equal(run({ method:'flat', disbursed:120000 }).interest, 12000)
  assert.equal(run({ structure:'interest-only' }).schedule.at(-1).payment, 121000)
  assert.equal(run({ type:'Gold', structure:'bullet' }).interest, 12000)
  assert.equal(run({ structure:'balloon', annualRate:0, instalment:5000, balloonAmount:60000, balloonDate:'2027-01-31' }).repayment, 120000)
  for (const frequency of ['weekly', 'fortnightly', 'monthly', 'quarterly', 'half-yearly', 'annual']) {
    assert.equal(run({ frequency }).closureDate, '2027-01-31')
  }
  for (const structure of ['step-up', 'step-down', 'flexible', 'custom']) {
    assert.equal(run({ structure, annualRate:0, schedule:[{date:'2026-02-23',amount:20000},{date:'2026-05-05',amount:100000}] }).closureDate, '2026-05-05')
  }
})
test('education draws, moratorium accrual, pre-EMI, floating resets and fees', () => {
  const education = { type:'Education', structure:'deferred', status:'planned', startDate:today,
    disbursements:[{date:today,amount:60000},{date:'2026-02-28',amount:60000}],
    moratoriumEnd:'2026-03-31',moratoriumTreatment:'capitalise' }
  const r = run(education)
  assert.equal(r.schedule[1].capitalised, 500)
  assert.equal(r.schedule[2].capitalised, 1004.17)
  assert.equal(r.repayment, 120000 + r.interest)
  assert.equal(run({ ...education,structure:'pre-emi' }).schedule[1].payment, 500)
  const f = run({ rateType:'floating',structure:'equal',rates:[{date:'2026-02-28',rate:12}],
    charges:[{date:'2026-03-31',amount:50,financed:false}],payments:[{date:today,interest:200,principal:1500}] })
  assert.equal(f.schedule[1].interest, 1100)
  assert.equal(f.fees, 50)
  assert.equal(f.lifetimeInterest, f.interest + 200)
})
test('incomplete, stale, insufficient and unsupported cases do not invent a payoff', () => {
  for (const attrs of [{annualRate:null},{balance:null},{tenure:null},{frequency:null},{instalment:400},
    {structure:'reverse'}, {type:'Overdraft',structure:'revolving'}, {type:'Card',structure:'revolving',minimumDue:12000}]) {
    const r = project({...home,...attrs},ctx)
    assert.notEqual(r.status,'ok')
    assert.equal(r.closureDate,null)
    assert.equal(r.interest,null)
  }
  assert.equal(run({balance:0}).repayment,0)
  assert.ok(run({asOf:'2024-01-01'}).warnings.length)
  const noDraw = project({...home,structure:'revolving',intendedPayment:12000},{...ctx,noFurtherDraws:true})
  assert.equal(noDraw.status,'ok')
})
test('portfolio composition, planned scope, payments and FY totals reconcile', () => {
  const loans = [home,{...home,id:'p',status:'planned',startDate:'2027-04-10'}, {...home,status:'closed'},
    {...home,status:'cancelled'}, {...home,archived:true}]
  const r = analyse(loans,ctx)
  assert.equal(r.summary.principal,120000)
  assert.equal(r.summary.plannedPrincipal,120000)
  assert.equal(r.summary.debtFreeDate,'2027-01-31')
  assert.equal(r.summary.debtFreeAge,60)
  assert.equal(r.summary.debtAtRetirement,0)
  assert.equal(r.summary.netWorth,180000)
  assert.equal(r.summary.repaymentToIncome,52.75)
  const combined = analyse(loans,{...ctx,includePlanned:true})
  assert.equal(combined.summary.principal,120000)
  assert.equal(combined.summary.debtFreeDate,'2028-04-10')
  assert.equal(combined.financialYears[0].period,'2025-26')
  assert.equal(combined.monthly[13].closing,0)
  for (const list of [combined.monthly,combined.annual,combined.financialYears]) {
    assert.ok(Math.abs(list.reduce((n,s)=>n+s.payment,0)-combined.summary.repayment)<0.001)
    assert.equal(list.at(-1).closing,0)
  }
})
test('absent data remains unknown, foreign currency and guarantors excluded from funded principal', () => {
  const r = analyse([{...home,allocation:50,participants:[{role:'guarantor',allocation:100}]},{...home,currency:'USD'}],{today,annualIncome:0})
  assert.equal(r.summary.principal,120000)
  assert.equal(r.summary.repaymentToIncome,null)
  assert.equal(analyse([home],{today}).summary.surplus,null)
  const unknown = analyse([home,{...home,balance:null}],ctx)
  assert.equal(unknown.summary.principal,null)
  assert.equal(unknown.summary.debtFreeDate,null)
  assert.deepEqual(unknown.monthly,[])
})

test('released assets, joint shares, separate entities and plan exclusions', () => {
  const c = { ...home, allocation:40, contribution:30, collateral:[{ value:10000, released:true }, {value:200000}] }
  assert.equal(project(c,ctx).ltv,60)
  const report = analyse([c,{...home,id:'company',entity:'company'},{...home,id:'omitted',includeInPlan:false}],ctx)
  assert.equal(report.summary.principal,360000)
  assert.equal(report.summary.personalOutstanding,48000)
  assert.equal(report.summary.personalAnnual,37979.67)
  assert.equal(report.summary.personalNetWorth,252000)
  assert.equal(project({...home,instalment:0},ctx).status,'insufficient')
  assert.equal(project({...home,type:'Personal overdraft'},ctx).status,'unsupported')
})

test('in-progress dated edits with missing dates do not break the record preview', () => {
  for (const key of ['rates','charges','prepayments','disbursements']) {
    const r=project({...home,[key]:[{date:today,amount:5,rate:12},{}]},ctx)
    assert.equal(r.status,'incomplete')
  }
  const r=run({disbursed:150000,originalTenure:24,startDate:'2025-01-31',
    collateral:[{value:150000,originalValue:300000,limit:70}], payments:[{date:today,principal:25000,prepayment:5000,fees:120}]})
  assert.equal(r.lastPaymentAmount,30120)
  assert.equal(r.principalRepaidPct,20)
  assert.equal(r.tenureCompletedPct,50)
  assert.equal(r.originalLtv,50)
  assert.equal(r.marginShortfall,15000)
  assert.equal(r.instalmentsRemaining,12)
})
