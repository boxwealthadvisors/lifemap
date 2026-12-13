// Standalone development executable. Does not import start-render, auth, mail, pg or dotenv.
import process from 'node:process'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { syntheticPool } from './database.js'
import { createLoanRouter } from '../loans/router.js'
import { inWorkspace } from '../loans/access.js'
import { saveLoan } from '../loans/register.js'
import { todayInIndia } from '../loans/context.js'

if (process.env.NODE_ENV === 'production') throw new Error('Local synthetic preview only.')
const port = Number(process.argv[2] || 4318)
const origin = 'http://127.0.0.1:' + port
const pool = await syntheticPool()
await pool.db.exec(`
 INSERT INTO "user"(id) VALUES(1);
 INSERT INTO financial_profile(user_id,age,work_tenure_years,current_annual_gross_income) VALUES(1,39,19,2860000);
 INSERT INTO financial_goal(user_id,name,target_amount) VALUES(1,'Postgraduate study',2000000);
 INSERT INTO assets(user_id,name,current_value,tag,category) VALUES(1,'Apartment',9200000,'Personal','Property'),(1,'Cash reserve',625000,'Emergency','Cash');
 INSERT INTO work_assets(user_id,stream,amount,end_age) VALUES(1,'Workshop fees',200000,54);
 INSERT INTO financial_insurance(user_id,policy_type,provider) VALUES(1,'Home cover','Demo Insurance');
 INSERT INTO financial_expense(user_id,profile_id,description,category,amount,frequency) VALUES(1,1,'Household costs','Living',54000,'Monthly');
`)
const today = todayInIndia(),
  future = Number(today.slice(0, 4)) + 2
const scope = { userId: 1, actorId: 1, role: 'client' }
const base = {
  frequency: 'monthly',
  structure: 'emi',
  method: 'reducing',
  rateType: 'fixed',
  verified: true,
  borrower: 'Asha Rao',
  entity: 'individual',
  status: 'current',
  asOf: today,
  currency: 'INR',
  secured: false,
}
for (const row of [
  {
    name: 'Flat, Sector 62',
    type: 'Home purchase loan',
    lender: 'Harbour Bank',
    rateType: 'floating',
    annualRate: 8.5,
    balance: 4200000,
    instalment: 38000,
    disbursed: 5050000,
    assetId: 1,
    insuranceId: 1,
    secured: true,
    canPrepay: true,
    prepaymentFee: 0,
    collateral: [{ type: 'Apartment', assetId: 1, value: 9200000, limit: 80 }],
    payments: [{ date: today, principal: 8250, interest: 29750 }],
  },
  {
    name: 'Solar installation',
    type: 'Home improvement loan',
    lender: 'Valley Credit',
    annualRate: 8.9,
    balance: 165000,
    instalment: 8400,
  },
  {
    name: 'Family car',
    type: 'New car loan',
    lender: 'Summit Bank',
    borrower: 'Dev Rao',
    annualRate: 9.2,
    balance: 648000,
    instalment: 17200,
    secured: true,
  },
  {
    name: 'Studio renovation',
    type: 'Personal loan',
    lender: 'Valley Credit',
    annualRate: 13.5,
    balance: 285000,
    instalment: 12750,
    canPrepay: true,
    prepaymentFee: 1500,
    verified: false,
  },
  {
    name: 'Study abroad',
    type: 'Overseas education loan',
    lender: 'Harbour Bank',
    status: 'planned',
    balance: 1200000,
    startDate: future + '-07-01',
    asOf: null,
    tenure: 72,
    instalment: 22000,
    annualRate: 10.2,
    goalId: 1,
    goalFunding: 1200000,
    verified: false,
  },
  {
    name: 'Two-wheeler',
    type: 'Two-wheeler loan',
    lender: 'Harbour Bank',
    status: 'closed',
    balance: 0,
    annualRate: 8,
    instalment: 2700,
    closedDate: today,
  },
])
  await inWorkspace(pool, scope, true, (db) => saveLoan(db, scope, { ...base, ...row }))
const app = express(),
  session = randomBytes(32).toString('hex')
app.disable('x-powered-by')
app.use((req, res, next) => {
  if (req.get('host') !== new URL(origin).host || (req.get('origin') && req.get('origin') !== origin))
    return res.sendStatus(403)
  if (req.method !== 'GET' && req.get('origin') !== origin) return res.sendStatus(403)
  res.set({
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; base-uri 'none'",
    'Referrer-Policy': 'no-referrer',
  })
  if (req.path === '/') res.cookie('synthetic', session, { httpOnly: true, sameSite: 'strict' })
  next()
})
app.use(
  '/api/loan-workspace',
  (req, res, next) => {
    if (!req.headers.cookie?.split('; ').includes('synthetic=' + session)) return res.sendStatus(401)
    req.user = { id: 1 }
    next()
  },
  express.json({ limit: '1mb' }),
  createLoanRouter({ pool, localVault: { local: true, keyHex: randomBytes(32).toString('hex') } }),
)
app.use(express.static(fileURLToPath(new URL('./dist', import.meta.url)), { dotfiles: 'deny' }))
app.listen(port, '127.0.0.1', () => console.log('Synthetic LifeMap on ' + origin))
