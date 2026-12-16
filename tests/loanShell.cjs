// Run after building Vite with VITE_LOANS_V2=true and VITE_API_URL=http://127.0.0.1:4318/api.
// Requires Playwright and Chromium (or set CHROME_BIN). All page requests are intercepted
// and served in memory. No HTTP server, production configuration or database required.
const { chromium } = require('playwright')
const { existsSync } = require('node:fs')
const { resolve, sep } = require('node:path')
const assert = require('node:assert/strict')
const { frontendHeaders } = require('../frontendSecurity.js')

const dist = resolve(__dirname,'..','dist')
const origin = 'http://127.0.0.1:4318'
const profile = { id:1, user_id:1, age:38, current_annual_gross_income:1200000, work_tenure_years:22,
  total_loan_outstanding_value:100000, lifespan_years:83 }
const name = 'Demo car "repayment" & <balance>'
const context = { today:'2026-12-13', age:38, retirementAge:60, annualIncome:1200000, annualExpenses:400000,
  assetsValue:800000, liquidAssets:200000, assets:[], goals:[], insurance:[], expenses:[], workAssets:[] }
const loan = { id:'c-1', version:1, name, type:'New car loan', borrower:'Test Person', lender:'Local test',
  balance:100000, asOf:context.today, status:'current', instalment:5000, frequency:'monthly', structure:'emi',
  method:'reducing', annualRate:9, rateType:'fixed', verified:true, secured:true, currency:'INR', prepaymentFee:0 }
const priorView = {label:'Prior view',view:'Documentation',scope:'current',cols:['name','balance','documentCount'],
  sort:'name',query:'',reverse:false,group:'',filter:'',value:''}
const fixture = {
  '/api/profile':{ user:{ id:1, name:'Test Person', email:'demo@example.invalid' } },
  '/api/financial/profile/1':{profile},
  '/api/financial/loans/1':{ loans:[{id:1,name,type:loan.type,principal_outstanding:loan.balance,emi:5000,frequency:'Monthly',rate:9}] },
  '/api/financial/assets/1':{ assets:[] },
  '/api/financial/work-assets/1':[],
  '/api/financial/goals/1':{ goals:[] },
  '/api/financial/expense/1':{ expenses:[] },
  '/api/financial/insurance/1':{ insurance:[], insurances:[] },
  '/api/loan-workspace':{context, loans:[{...loan,documentCount:2}], actions:[], scenarios:[],
    preferences:{views:[priorView],preferred:priorView.label}},
  '/api/loan-workspace/loans/c-1':loan,
}
const routes = ['/', '/assets', '/work-assets', '/goals', '/expenses', '/insurance', '/loans', '/reset-password', '/set-password']

async function main() {
  assert.ok(existsSync(resolve(dist,'index.html')), 'Run the Vite build first')
  const headersFor = frontendHeaders(dist, origin + '/api')
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN,
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']})
  const errors = []
  try {
    const ctx = await browser.newContext({ serviceWorkers:'block', viewport:{width:1370,height:940} })
    const apiCalls = []
    await ctx.route('**/*',route => {
      const req = route.request()
      const url = new URL(req.url())
      const path = url.pathname
      if (url.origin !== origin) {
        if (req.resourceType() === 'stylesheet' || req.resourceType() === 'font') return route.fulfill({body:''})
        if (['fetch','xhr'].includes(req.resourceType())) errors.push('Non-local API blocked')
        return route.abort()
      }
      if (path.startsWith('/api/')) {
        apiCalls.push(path)
        if (path === '/api/activity/plan-view' && req.method() === 'POST') return route.fulfill({json:{ok:true}})
        // The existing signed-in calculator saves the profile summary on navigation.
        if (path === '/api/financial/profile/1' && req.method() === 'PUT') {
          if (req.postDataJSON().total_loan_outstanding_value !== loan.balance) errors.push('Incorrect FP total')
          return route.fulfill({json:{profile}})
        }
        if (req.method() !== 'GET' || !fixture[path]) {
          errors.push('Unexpected API request ' + req.method() + ' ' + path)
          return route.fulfill({status:404,json:{error:'Unknown fixture'}})
        }
        if (req.headers().authorization !== 'Bearer synthetic-session') errors.push('Missing synthetic client session')
        return route.fulfill({json:fixture[path]})
      }
      const file = resolve(dist,routes.includes(path) ? 'index.html' : path.slice(1))
      if (!file.startsWith(dist+sep) || !existsSync(file)) return route.fulfill({status:404,body:''})
      return route.fulfill({path:file,headers:headersFor(file)})
    })
    const p = await ctx.newPage()
    p.on('pageerror',e=>errors.push(e.message))
    p.on('console',msg=>{
      if (/Content Security Policy|ChartContext sees|Store:|AuthContext/.test(msg.text())) {
        errors.push('Browser security or diagnostic warning: '+msg.text().slice(0,100))
      }
    })
    p.setDefaultTimeout(5000)
    const goto = async path => {
      await p.goto(origin+path)
      await p.waitForSelector('#root .App',{state:'attached'})
    }
    const guest = p.frameLocator('iframe')
    const openLoans = async () => {
      const heading = guest.locator('summary').filter({hasText:'Outstanding loans'})
      await heading.waitFor()
      if (!await heading.evaluate(s=>s.parentElement.open)) await heading.click()
    }
    for (const path of ['/reset-password', '/set-password']) {
      for (const separator of ['#','?']) {
        await goto(path+separator+'token=synthetic')
        await p.waitForURL(origin+path)
        await p.locator('#rp-password').waitFor()
      }
    }
    console.log('Reset and invitation links open and clear URL tokens')
    await goto('/')
    await openLoans()
    const total = guest.locator('#loan-total')
    await total.fill('1250000')
    assert.match(await guest.locator('#loan-total-words').textContent(),/lakh/i)
    await total.press('Enter')
    assert.equal(await total.inputValue(),'12,50,000')
    assert.match(await guest.locator('#loan-pending').textContent(),/12,50,000/)
    const label = 'My "loan" & <balance>'
    await guest.locator('#loan-name').fill(label)
    const principal = guest.locator('#loan-principal')
    await principal.fill('250000')
    assert.equal(await principal.inputValue(),'2,50,000')
    assert.match(await guest.locator('#loan-principal-words').textContent(),/lakh/i)
    await principal.press('Enter')
    assert.match(await guest.locator('#loan-pending').textContent(),/10,00,000/)
    assert.ok((await guest.locator('#leg-nw').textContent()).includes(label))
    assert.deepEqual(apiCalls,[])
    console.log('Guest estimate and balancing row passed')
    await goto('/loans')
    await guest.locator('body').waitFor()
    assert.ok(!apiCalls.includes('/api/loan-workspace'))
    assert.equal(await p.locator('.lm-loans').count(),0)
    await p.evaluate(()=>localStorage.setItem('authToken','synthetic-session'))
    await goto('/')
    await guest.getByText(/Test Person/).first().waitFor()
    await openLoans()
    assert.equal(await guest.locator('#guest-loans').count(),0)
    await guest.locator('#account-loans').waitFor()
    assert.ok((await guest.locator('#rows-loans input').evaluateAll(nodes=>nodes.map(n=>n.value))).includes(name))
    assert.ok((await guest.locator('#leg-nw').textContent()).includes(name))
    await guest.getByText('Open Loans to add or edit',{exact:true}).click()
    await p.waitForURL(origin+'/loans')
    const workspace = p.locator('.lm-loans')
    await workspace.getByText(name,{exact:true}).first().waitFor()
    assert.equal(await p.locator('iframe').count(),0)
    assert.equal(await p.locator('nav[aria-label="Main areas"] a').count(),7)
    assert.equal(await p.locator('nav[aria-label="Sections on this page"]').count(),0)
    assert.ok(apiCalls.includes('/api/loan-workspace'))
    console.log('Signed-in FP summary and transition to Loans passed')

    const checkDocuments = async enabled => {
      const view = workspace.getByLabel('Register view')
      assert.equal(await view.inputValue(), 'saved-Prior view')
      assert.equal(await view.locator('option').filter({hasText:'Documentation'}).count(),Number(enabled))
      assert.equal(await workspace.locator('th').filter({hasText:'Documents'}).count(),Number(enabled))
      assert.equal(await workspace.locator('[aria-label="Has documents"]').count() > 0,enabled)
      const columns = workspace.getByRole('button',{name:'Columns',exact:true})
      await columns.click()
      assert.equal(await workspace.locator('.lr-options label').filter({hasText:'Documents'}).count(),Number(enabled))
      await columns.click()
      await workspace.locator('button.lr-name').first().click()
      const tabs = workspace.locator('.lr-record-tabs')
      await tabs.waitFor()
      assert.equal(await tabs.getByText('Documents',{exact:true}).count(),Number(enabled))
      assert.equal(await workspace.locator('.lr-tab-select option[value="4"]').count(),Number(enabled))
      assert.equal(await workspace.locator('.lr-tab-select option[value="5"]').innerText(),'Activity')
      await tabs.getByText('Activity',{exact:true}).click()
      await workspace.getByText('Balance history',{exact:true}).waitFor()
      await workspace.getByRole('button',{name:'Close details'}).click()
    }
    await checkDocuments(false)

    const shape = async (width,label) => {
      await p.setViewportSize({width,height:900})
      const diff = await p.evaluate(()=>new Promise(resolve=>{
        requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(document.documentElement.scrollWidth - innerWidth)))
      }))
      if (diff > 1) errors.push(label + ' overflow by ' + diff + 'px at ' + width)
    }
    const tab = title=>workspace.getByRole('button',{name:title,exact:true}).first().click()
    for (const title of ['Register','Analytics','Improvement']) {
      await tab(title)
      if (title==='Analytics') {
        await p.locator('.li-plot .recharts-surface').waitFor()
        assert.match(await p.locator('.li-kpis').innerText(),/1,00,000/)
      }
      if (title==='Improvement') await p.locator('.li-ophead').waitFor()
      await shape(320,title)
      await shape(390,title)
      await shape(1350,title)
      console.log(title+' passed')
    }

    await tab('Scenario Lab')
    await workspace.locator('.li-lab form input[type=number]').first().fill('10000')
    await tab('Run comparison')
    const impact = workspace.locator('.li-impact')
    await impact.waitFor()
    assert.match(await impact.innerText(),/Net cost savings/)
    await shape(360,'Scenario Lab')
    await shape(1350,'Scenario Lab')
    await tab('Register')
    await workspace.getByText(name,{exact:true}).first().waitFor()
    assert.match(await workspace.innerText(),/1,00,000/)
    console.log('What-if comparison leaves Register unchanged')

    fixture['/api/loan-workspace'].documentsEnabled = true
    await goto('/loans')
    await workspace.getByText(name,{exact:true}).first().waitFor()
    assert.equal(await p.locator('iframe').count(),0)
    await checkDocuments(true)
    fixture['/api/loan-workspace'].documentsEnabled = false
    console.log('Document controls require enabled storage, preserving saved views and Activity')
    const checks = [['/assets','Asset register'],['/work-assets','Work asset register'],['/goals','Goal register'],['/expenses','Expense register']]
    for(const [path,title] of checks){
      await goto(path)
      await guest.getByText(/Test Person/).first().waitFor()
      assert.match(await guest.locator('body').innerText(),new RegExp(title,'i'))
      console.log(path+' passed')
    }
    await goto('/insurance')
    await p.getByText('Insurance register',{exact:true}).first().waitFor()
    await p.getByRole('link',{name:'Loans',exact:true}).first().click()
    await workspace.getByText(name,{exact:true}).first().waitFor()
    await p.getByRole('link',{name:'Expenses',exact:true}).first().click()
    await guest.getByText(/Test Person/).first().waitFor()
    await p.waitForURL(origin+'/expenses')
    console.log('Insurance → Loans → Expenses passed')
    assert.deepEqual(errors,[])
  } finally { await browser.close() }
}
main().catch(error=>{ console.error(error); process.exitCode=1 })
