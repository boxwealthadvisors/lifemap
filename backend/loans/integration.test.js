// Node 22.15+ module hooks let us exercise the real auth and API middleware without loading
// dotenv or opening a socket to any database. All records and signing material are synthetic.
import { registerHooks } from 'node:module'
import process from 'node:process'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import express from 'express'
import { PGlite } from '@electric-sql/pglite'
import { createLoanRouter } from './router.js'

test('JWT clients and assigned advisors see only active loans, one EMI and the correct planning shares', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(await readFile(new URL('fixture.sql',import.meta.url),'utf8'))
  await db.exec(`
    ALTER TABLE "user" ADD COLUMN name text, ADD COLUMN email text, ADD COLUMN session_version int DEFAULT 1;
    CREATE TABLE admin (id int primary key, is_active bool, deleted_at timestamp, name text, username text, email text, session_version int);
    CREATE TABLE auth_session (id serial primary key,jti text,role text,subject_id int,revoked_at timestamp,last_seen_at timestamp DEFAULT NOW());
    INSERT INTO admin(id,is_active) VALUES (1,true);
    INSERT INTO "user"(id,admin_id) VALUES (10,1),(11,2);
    INSERT INTO auth_session(jti,role,subject_id) VALUES ('c','client',10),('a','admin',1);
    INSERT INTO financial_profile(user_id,age) VALUES (10,38),(11,42);`)
  await db.exec(await readFile(new URL('migration.sql',import.meta.url),'utf8'))
  const pool = { query:db.query.bind(db), async connect(){ return { query:this.query,release(){} } } }
  globalThis.__loanDb = pool
  process.env.JWT_SECRET = randomBytes(32).toString('hex')
  process.env.JWT_EXPIRES_IN = '5m'
  const hooks = registerHooks({
    resolve(specifier,ctx,next) {
      if (specifier === '../config/database.js') return {
        url:'data:text/javascript,export default globalThis.__loanDb',shortCircuit:true }
      if (specifier === 'pg') throw Error('No external PostgreSQL in these tests.')
      return next(specifier,ctx)
    },
  })
  const { authenticateToken,generateToken } = await import('../middleware/auth.js')
  const { authenticateAdmin,generateAdminToken } = await import('../middleware/adminAuth.js')
  const { default: financial } = await import('../routes/financial.js')
  const { default: advisorFinancial } = await import('../routes/adminFinancial.js')
  hooks.deregister()
  delete globalThis.__loanDb
  const client = generateToken(10,'c')
  const admin = generateAdminToken(1,'admin','a')
  const app = express()
  app.use(express.json())
  const workspace = createLoanRouter({pool})
  app.use('/api/loan-workspace',authenticateToken,workspace)
  app.use('/api/admin/loan-workspace',authenticateAdmin,workspace)
  app.use('/api/financial',authenticateToken,financial)
  app.use('/api/admin/financial',advisorFinancial)
  const server = app.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const api = async (token,path,expected=200,method='GET',data) => {
    const url = 'http://127.0.0.1:'+server.address().port+'/api/'+path
    const result = await fetch(url,{ method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(data) })
    assert.equal(result.status,expected,path)
    return result.json()
  }
  await api(client,'admin/loan-workspace?userId=10',403)
  await api(admin,'loan-workspace',403)
  await api(admin,'admin/loan-workspace?userId=11',403)
  await api(admin,'admin/financial/loan/11?userId=10',403)
  await api(client,'financial/loans',403,'POST',{profile_id:2})
  const l = await api(admin,'admin/loan-workspace/loans?userId=10',200,'POST',{
    name:'Synthetic quarterly loan',balance:60000,allocation:25,contribution:50,instalment:9000,
    annualRate:9,frequency:'quarterly',structure:'emi',method:'reducing',
  })
  assert.equal((await api(client,'loan-workspace')).documentsEnabled,false)
  await api(client,'loan-workspace/loans/'+l.id+'/documents',503)
  const legacy = await api(client,'financial/loans/10')
  assert.equal(legacy.loans.length,1)
  assert.deepEqual((await api(admin,'admin/financial/loan/10?userId=10')).loans, legacy.loans)
  const [full] = legacy.loans
  assert.equal(Number(full.principal_outstanding),60000)
  assert.equal(Number(full.emi),9000)
  assert.equal(full.plan_principal,15000)
  assert.equal(full.plan_emi,1500)
  assert.equal(full.rai_fields,undefined)
  // The plan gets this loan's own schedule at your share: 60,000 at 9% in quarters of 9,000, half of it yours.
  assert.equal(full.plan_schedule.status,'repaid')
  assert.equal(full.plan_schedule.periods,8)
  assert.equal(full.plan_schedule.years[0].paid,18000)
  const { expenses } = await api(client,'financial/expenses/10')
  assert.deepEqual(expenses.map(e=>[e.amount,e.frequency]),[[4500,'Quarterly']])
  await api(client,'financial/expense/'+expenses[0].id,409,'DELETE')
  await api(client,'financial/loans/'+full.id,409,'PUT',{emi:123})
  await api(client,'loan-workspace/loans/'+l.id,200,'PUT',{version:l.version,archived:true})
  await api(client,'loan-workspace/loans',200,'POST',{
    name:'Company only',balance:12000,instalment:2000,entity:'company',frequency:'monthly',
  })
  assert.deepEqual((await api(client,'financial/loans/10')).loans,[])
  assert.deepEqual((await api(client,'financial/expenses/10')).expenses,[])
  // A bullet loan has no EMI. Its single payment reaches the plan, at your share, as an amount due at the end.
  const soon = new Date(Date.now()+20*86400000).toISOString().slice(0,10)
  await api(client,'loan-workspace/loans',200,'POST',{ name:'Bullet',balance:8000,contribution:50,
    structure:'bullet',method:'free',frequency:'once',maturity:soon })
  const [bullet] = (await api(client,'financial/loans/10')).loans
  assert.equal(bullet.plan_emi,0)
  assert.deepEqual([bullet.plan_schedule.status,bullet.plan_schedule.due,bullet.plan_schedule.years[0].paid],['matures',4000,4000])
  await db.exec("UPDATE auth_session SET revoked_at=now() WHERE jti='c'")
  await api(client,'loan-workspace',401)
  await db.exec('UPDATE admin SET is_active=false')
  await api(admin,'admin/loan-workspace?userId=10',403)
})

test('signed-in FP and advisor hydration use derived values, and an unedited plan sends nothing',async () => {
  const calls = []
  const results = {}
  const contractual = Object.freeze({ id:1,principal_outstanding:60000,emi:9000,plan_principal:15000,plan_emi:1500 })
  const excluded = Object.freeze({ id:2,principal_outstanding:25000,emi:3000,plan_principal:0,plan_emi:0 })
  const legacy = Object.freeze({ id:3,principal_outstanding:3000,emi:200 })
  const api = new Proxy({}, {get:(_,key) => async (...args) => {
    calls.push([key,...args])
    if (key.startsWith('getFinancialProfile')) return {profile:{id:99,age:35}}
    if (key.startsWith('getFinancialLoans')) return {loans:[contractual,excluded,legacy]}
    if (key.startsWith('getFinancialExpenses')) return {expenses:[{loan_id:1,amount:4500,frequency:'Quarterly'}]}
    return {}
  }})
  const store = new Proxy({}, {get:(_,key) => value => {results[key]=value}})
  globalThis.__mockFp = {api,store:{getState:()=>store}}
  globalThis.localStorage = {getItem:()=>null,setItem:()=>{}}
  const hooks = registerHooks({
    resolve(specifier,ctx,next) {
      if (specifier === '../services/api') return { url:'data:text/javascript,export default globalThis.__mockFp.api',shortCircuit:true }
      if (specifier === '../store/enhanced-store') return { url:'data:text/javascript,export const useLifeSheetStore=globalThis.__mockFp.store',shortCircuit:true }
      if (specifier === './planLinks') return next('./planLinks.js',ctx)
      return next(specifier,ctx)
    },
  })
  const {editOf} = await import('../../src/lib/planSave.js')
  const {loadMockupState,refreshPlanStore} = await import('../../src/lib/mockupSync.js')
  hooks.deregister()
  delete globalThis.__mockFp
  for (const admin of [false,true]) {
    calls.length=0
    const fp = await loadMockupState('fp',10,{admin})
    assert.deepEqual(fp.S.loans.map(l=>[l.v,l.emi]),[[15000,1500],[0,0],[3000,200]])
    assert.deepEqual(fp.S.expRegister,[])
    assert.equal(editOf('about',fp.S,{age:fp.S.age,workTill:fp.S.workTill,lifeTo:fp.S.lifeTo}),null)
    assert.deepEqual(editOf('about',fp.S,{lifeTo:90}).profile,{values:{lifespan_years:90},expected:{lifespan_years:null}})
    await refreshPlanStore(10,{admin})
    const writes = calls.filter(([method])=>!method.startsWith('get'))
    assert.equal(writes.length,0)
    // 15,000 at 1,500 a month is repaid after ten payments; the other loan pays 200 twelve times.
    assert.equal(results.setDetailEmi[new Date().getFullYear()],17400)
    assert.equal(results.setLoans[0].principalOutstanding,15000)
    assert.equal(results.setLoans[0].emi,1500)
    assert.equal(contractual.emi,9000)
    assert.equal(contractual.principal_outstanding,60000)
  }
  delete globalThis.localStorage
})
