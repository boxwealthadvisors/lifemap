import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { project } from '../shared/finance/index.js'

// Exercise the actual pre-redesign function still shipped when V2 is off.
const html = readFileSync(new URL('../src/mockups/lifemap-loans.html',import.meta.url),'utf8')
const source = html.slice(html.indexOf('function schedule('),html.indexOf('function payoffLabel('))
const original=runInNewContext(source+';schedule',{num:Number,MAX_PERIODS:480,PER_YEAR:{Monthly:12,Quarterly:4}})
const cases = [
  [4200000,8.5,38000,'Monthly',217,4022924.6154544284,4022924.55],
  [100000,0,9000,'Monthly',12,0,0],
  [300000,10,25000,'Quarterly',45,61191.28345132197,61191.29],
  [100000,12,500,'Monthly',0,6122386.255125744,null],
]
for (const [bal,rate,emi,freq,months,interest,expected] of cases){
  test('Legacy comparison '+freq+' '+bal+' at '+rate+'%',()=>{
    const baseline=original({bal,rate,emi,freq})
    const result=project({balance:bal,annualRate:rate,instalment:emi,frequency:freq.toLowerCase(),
      status:'current',structure:'emi',method:'reducing'},{today:'2026-12-13'})
    assert.ok(Math.abs(baseline.interest-interest)<0.00001)
    assert.equal(baseline.months,months)
    assert.equal(result.interest,expected)
    if(baseline.never){
      assert.equal(result.status,'insufficient')
      assert.equal(result.closureDate,null)
      assert.equal(result.repayment,null)
    }else{
      assert.equal(result.schedule.length * (freq==='Quarterly'?3:1),months)
      assert.ok(Math.abs(baseline.paid-result.repayment)<0.1)
    }
  })
}
