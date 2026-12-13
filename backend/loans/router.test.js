import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import express from 'express'
import { PGlite } from '@electric-sql/pglite'
import { createLoanRouter } from './router.js'

const db = new PGlite()
const sql = file => readFile(new URL(file,import.meta.url),'utf8')
const rows = async (query, values = []) => (await db.query(query,values)).rows
let server, origin
before(async () => {
  await db.exec(await sql('fixture.sql'))
  // Some existing installations have only loan_id on expenses.
  await db.exec('ALTER TABLE financial_expense DROP COLUMN insurance_id')
  await db.exec(`
    INSERT INTO "user"(id,admin_id) VALUES (10,1),(11,2);
    INSERT INTO financial_profile (user_id,age,work_tenure_years,current_annual_gross_income,household)
      VALUES (10,35,25,1200000,'[{"income":120000}]'),(11,32,28,900000,'[]');
    INSERT INTO financial_loan(user_id,profile_id,name,rate,principal_outstanding,emi,frequency)
      VALUES (10,1,'Old loan',0.085,45000,5000,'Monthly'),(11,2,'Other loan',6.5,90000,4000,'Monthly');
    INSERT INTO planned_loan(user_id,profile_id,name,start_year,principal) VALUES (10,1,'Possible purchase',2030,600000);
    INSERT INTO financial_expense(user_id,profile_id,description,amount,frequency) VALUES (10,1,'Rent',8000,'Monthly'),(11,2,'Food',1000,'Monthly');
    INSERT INTO financial_goal(user_id,name,target_amount) VALUES (10,'Transport',200000),(11,'Moving',300000);
    INSERT INTO assets(user_id,name,category,current_value) VALUES (10,'Deposit','Cash',90000),(11,'Other asset','Car',20000);
    INSERT INTO work_assets(user_id,stream,amount) VALUES (10,'Consulting',180000);
    INSERT INTO financial_insurance(user_id,policy_type) VALUES(10,'Property'),(11,'Other cover');`)
  const migration = await sql('migration.sql')
  await db.exec(migration)
  await db.exec(migration)
  await db.exec(await sql('../vault/migration.sql'))
  // PGlite holds one connection. Serialize leases, including parallel requests.
  let ready = Promise.resolve()
  const pool = { async connect() {
    const prior = ready
    let release
    ready = new Promise(resolve => { release = resolve })
    await prior
    return { query: db.query.bind(db), release }
  } }
  const app = express()
  app.use(express.json())
  app.use((req,res,next) => {
    const actor = req.get('X-Synthetic')
    if (actor === 'advisor') req.admin = { role:'admin', id:1 }
    if (actor === 'supervisor') req.admin = { role:'super_admin', id:99 }
    if (actor === 'client' || actor === 'second') req.user = { id: actor === 'client' ? 10 : 11 }
    next()
  })
  app.use(createLoanRouter({pool,localVault:{ keyHex:'' }}))
  server = app.listen(0,'127.0.0.1')
  await once(server,'listening')
  origin = 'http://127.0.0.1:' + server.address().port
})
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve))
  await db.close()
})

async function request(path, method = 'GET', body, status = 200, actor = 'client') {
  const res = await fetch(origin+path, { method, body: JSON.stringify(body),
    headers: { 'content-type':'application/json', 'X-Synthetic':actor } })
  const result = await res.json()
  assert.equal(res.status,status,method + ' ' + path + ': ' + JSON.stringify(result).slice(0,200))
  assert.match(res.headers.get('cache-control'),/no-store/)
  return result
}
const loan = { name:'Car', balance:100000.25, annualRate:8.25, instalment:6000, structure:'emi', frequency:'monthly', method:'reducing' }

test('migration retains old records and distinguishes uncertain rate units, missing values and zero', async () => {
  const data = await request('/')
  assert.deepEqual(data.loans.map(l=>l.id),['c-1','p-1'])
  const old = data.loans[0]
  assert.equal(old.legacyRate,0.085)
  assert.equal(old.annualRate,null)
  const edited = await request('/loans/c-1','PUT',{version:old.version,notes:'Review statement'})
  assert.equal(edited.legacyRate,0.085)
  const corrected = await request('/loans/c-1','PUT',{version:edited.version,annualRate:0.25})
  assert.equal(corrected.annualRate,0.25)
  assert.equal(data.loans[1].plannedYear,2030)
  assert.equal(data.loans[1].annualRate,null)
  assert.equal(data.context.annualIncome,1500000)
  assert.equal(data.context.annualExpenses,96000)
  assert.equal(data.context.retirementAge,60)
  assert.equal(data.context.liquidAssets,90000)
  const empty = await request('/loans','POST',{name:'Just a name',balance:0})
  assert.equal(empty.instalment,null)
  assert.equal(empty.balance,0)
})

test('authenticated scope resists ID changes and checks nested references and reassignment', async () => {
  await assert.rejects(db.query(
    "INSERT INTO loan_entry(user_id,loan_key,kind,position,data) VALUES (10,'c-2','comments',1,'{}')"),
  {code:'23503'})
  await request('/','GET',undefined,401,'guest')
  await request('/?userId=11','GET',undefined,403)
  await request('/loans/c-2','GET',undefined,404)
  await request('/loans/c-2/projection','GET',undefined,404)
  await request('/loans/c-2','PUT',{version:1,name:'Overwrite'},404)
  await request('/loans/c-2?userId=10','GET',undefined,404,'advisor')
  await request('/loans/c-2?userId=11','GET',undefined,403,'advisor')
  assert.equal((await request('/loans/c-2?userId=11','GET',undefined,200,'supervisor')).name,'Other loan')
  for(const link of [{goalId:2},{assetId:2},{expenseId:2},{insuranceId:2},{workAssetId:77},{collateral:[{type:'Car',assetId:2}]}]){
    await request('/loans','POST',{...loan,...link},400)
  }
  await request('/loans','POST',{...loan,userId:11},403)
  await request('/loans?userId=10','POST',{...loan,name:'Advisor entry'},200,'advisor')
  await db.exec('UPDATE "user" SET admin_id=2 WHERE id=10')
  await request('/?userId=10','GET',undefined,403,'advisor')
  await db.exec('UPDATE "user" SET admin_id=1 WHERE id=10')
})

test('transactions preserve private details, reconcile repayments and reject duplicate entries', async () => {
  const payment = {date:'2025-01-01',principal:900,interest:100,reference:'Bank 41'}
  const inputs = { ...loan,goalId:1,goalFunding:90000,notes:'Statement',accountSuffix:'1234',
    payments:[payment],participants:[{name:'Partner',role:'co-borrower'}],rates:[{date:'2025-02-05',rate:8.25}],
    reminders:[{type:'custom',date:'2026-12-01',done:true},{type:'instalment',date:'2026-12-19',note:'Check payment'}],
    collateral:[{type:'Car',assetId:1,insuranceId:1}],comments:[{date:'2025-01-01',note:'Verify'}] }
  await request('/loans','POST',{...inputs,payments:[payment,payment]},400)
  await request('/loans','POST',{...inputs,payments:[payment,{...payment,principal:950}]},400)
  await request('/loans','POST',{...loan,balance:1.123},400)
  const saved = await request('/loans','POST',inputs)
  assert.deepEqual(saved.payments,[payment])
  assert.equal(saved.activity[0].action,'created')
  assert.equal(saved.documentCount,0)
  const list = (await request('/')).loans.find(l=>l.id===saved.id)
  assert.equal(list.notes,undefined)
  assert.equal(list.reminderDue,'2026-12-19')
  assert.equal(list.reminders,undefined)
  const updated = await request('/loans/'+saved.id,'PUT',{...list,instalment:6500})
  assert.equal(updated.reminders.length,2)
  assert.equal(updated.comments.length,1)
  assert.equal(updated.notes,'Statement')
  assert.equal(updated.accountSuffix,'1234')
  assert.deepEqual(updated.balanceHistory,saved.balanceHistory)
  assert.ok(!updated.activity[0].fields.includes('payments'))
  const expenses = () => rows('SELECT * FROM financial_expense WHERE loan_id=$1 AND NOT rai_inactive',[+saved.id.slice(2)])
  assert.deepEqual((await expenses()).map(e=>e.amount),[6500])
  await request('/loans','POST',{...loan,goalId:1,goalFunding:120000},400)
  const closed = await request('/loans/'+saved.id,'PUT',{version:updated.version,status:'closed',closedDate:'2025-11-30'})
  assert.equal((await expenses()).length,0)
  const archived = await request('/loans/'+saved.id,'PUT',{version:closed.version,archived:true})
  assert.equal(archived.status,'closed')
  const restored = await request('/loans/'+saved.id,'PUT',{version:archived.version,archived:false})
  assert.equal(restored.status,'closed')
  assert.equal(restored.activity[0].action,'restored')
  assert.equal(restored.payments.length,1)
})

test('server owns balance observations, keeps zero and unknown distinct and rejects forged history', async () => {
  const l = await request('/loans','POST',{...loan,asOf:'2025-01-31',verified:false})
  const zero = await request('/loans/'+l.id,'PUT',{version:l.version,balance:0,source:'statement',verified:true,
    asOf:'2025-02-15', balanceHistory:[{ balance:999 }]})
  assert.deepEqual(zero.balanceHistory.map(b=>[b.version,b.balance,b.source,b.verified]),
    [[2,0,'statement',true],[1,100000.25,null,false]])
  const unknown = await request('/loans/'+l.id,'PUT',{version:zero.version,balance:null,verified:null})
  assert.equal(unknown.balance,null)
  assert.equal(unknown.balanceHistory[0].balance,null)
  await request('/loans/'+l.id,'PUT',{version:unknown.version,archived:true})
})

test('planned cancellation, explicit drawing, stable links and competing versions', async () => {
  const p = await request('/loans','POST',{...loan,status:'planned',startDate:'2025-01-01',reminders:[{type:'custom',date:'2025-01-01'}]})
  const path = '/loans/'+p.id
  const cancel = await request(path,'PUT',{version:p.version,status:'cancelled'})
  await request(path,'PUT',{version:cancel.version,status:'current',confirm:true},400)
  const reopened = await request(path,'PUT',{version:cancel.version,status:'planned'})
  await request(path,'PUT',{version:reopened.version,status:'current'},400)
  const drawn = await request(path,'PUT',{version:reopened.version,status:'current',confirm:true})
  assert.equal(drawn.id,p.id)
  assert.equal(drawn.reminders.length,1)
  assert.equal((await request('/')).loans.filter(l=>l.id===p.id).length,1)
  await request(path,'PUT',{version:reopened.version,status:'current',confirm:true},409)
  const write = name => fetch(origin+path,{method:'PUT',headers:{'Content-Type':'application/json','X-Synthetic':'client'},
    body:JSON.stringify({name,version:drawn.version})})
  const statuses = (await Promise.all([write('A'),write('B')])).map(r=>r.status)
  assert.deepEqual(statuses.sort(),[200,409])
})

test('manual cash flow supersedes automatic EMI and conflicts roll back all changes', async () => {
  let a = await request('/loans','POST',{...loan,expenseId:1})
  const b = await request('/loans','POST',{...loan})
  const expense = async () => (await rows('SELECT * FROM financial_expense WHERE id=1'))[0]
  assert.equal((await expense()).loan_id,+a.id.slice(2))
  a = await request('/loans/'+a.id,'PUT',{version:a.version,archived:true})
  assert.equal((await expense()).rai_inactive,true)
  a = await request('/loans/'+a.id,'PUT',{version:a.version,archived:false})
  assert.equal((await expense()).rai_inactive,false)
  assert.equal((await expense()).loan_id,+a.id.slice(2))
  assert.equal((await expense()).amount,8000)
  await request('/loans/'+b.id,'PUT',{version:b.version,name:'Rolled back',expenseId:1},409)
  assert.equal((await request('/loans/'+b.id)).name,loan.name)
  await request('/loans/'+a.id,'PUT',{version:a.version,expenseId:null})
  assert.equal((await expense()).loan_id,null)
  assert.equal((await expense()).description,'Rent')
})

test('a recurring loan without dates reuses its original linked expense after archive and restore', async () => {
  const l = await request('/loans','POST',{name:'Undated', balance:35000,instalment:3000,frequency:'monthly'})
  const linked = () => rows('SELECT id,amount,expiry,rai_inactive FROM financial_expense WHERE loan_id=$1',[Number(l.id.slice(2))])
  const initial = await linked()
  assert.equal(initial.length,1)
  assert.equal(initial[0].expiry,null)
  assert.equal(initial[0].rai_inactive,false)
  const archived = await request('/loans/'+l.id,'PUT',{version:l.version,archived:true})
  assert.equal((await linked())[0].rai_inactive,true)
  await request('/loans/'+l.id,'PUT',{version:archived.version,archived:false})
  assert.deepEqual(await linked(),initial)
})

test('actor-specific views and signed-in scenario/action lifecycle', async () => {
  await request('/preferences','PUT',{windowDays:'-5'},400)
  const settings = await request('/preferences','PUT',{landing:'Analytics',windowDays:'7',views:[{name:'Active'}]})
  assert.deepEqual((await request('/')).preferences,settings)
  assert.deepEqual((await request('/?userId=10','GET',undefined,200,'advisor')).preferences,{})
  await request('/preferences','PUT',{landing:'Register'},409)
  const l = await request('/loans','POST',{...loan,prepaymentFee:0})
  const assumptions = {type:'prepay',loanIds:[l.id],amount:2500}
  await request('/simulate','POST',{assumptions:{...assumptions,loanIds:['c-2']}},400)
  const before = await request('/loans/'+l.id)
  const sim = await request('/simulate','POST',{assumptions})
  assert.equal(sim.valid,true)
  assert.deepEqual(await request('/loans/'+l.id),before)
  const scenario = await request('/scenarios','POST',{name:'Extra payment',assumptions})
  assert.ok(scenario.source.loans.some(r=>r.id===l.id && r.balance===l.balance))
  assert.ok(scenario.source.today)
  assert.equal((await request('/')).scenarios[0].stale,false)
  await request('/loans/'+l.id,'PUT',{version:l.version,instalment:7000})
  assert.equal((await request('/')).scenarios[0].stale,true)
  await request('/actions','POST',{name:'Call',status:'Planned',scenarioId:scenario.id},400,'second')
  const action = await request('/actions','POST',{name:'Call',status:'Planned',scenarioId:scenario.id,loanId:l.id})
  await request('/actions/'+action.id+'?version=1','DELETE',undefined,404,'second')
  const done = await request('/actions/'+action.id,'PUT',{...action,status:'Completed',actualImpact:-100})
  assert.ok(done.completedAt)
  await request('/scenarios/'+scenario.id+'?version=1','DELETE',undefined,409)
  await request('/actions/'+action.id+'?version='+done.version,'DELETE')
  await request('/scenarios/'+scenario.id+'?version=1','DELETE')
  assert.equal((await request('/')).scenarios.length,0)
  const analytics = await request('/analytics')
  assert.equal(analytics.summary.principal,(await request('/')).loans.filter(l=>l.status==='current').reduce((s,l)=>s+l.balance,0))
  await request('/opportunities')
})

test('a retried editor save creates one loan, one snapshot and one linked expense', async () => {
 const payload={...loan,name:'Retry example',requestId:'40ad7581-ffce-4559-9225-aeac78e07192'}
 const first=await request('/loans','POST',payload)
 const repeat=await request('/loans','POST',payload)
 assert.equal(first.id,repeat.id)
 assert.equal(repeat.balanceHistory.length,1)
 assert.equal((await rows('SELECT id FROM financial_expense WHERE loan_id=$1',[Number(first.id.slice(2))])).length,1)
 await request('/loans','POST',{...payload,balance:1},409)
})
