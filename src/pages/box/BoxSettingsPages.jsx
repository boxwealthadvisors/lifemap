import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { usePlan } from '../../contexts/planStore'
import { useAuth } from '../../contexts/AuthContext'
import { useAdminUser } from '../../contexts/AdminUserContext'
import ApiService from '../../services/api'
import { amt, inr } from '../../lib/boxFormat'
import { POLICY_TYPES } from '../../lib/boxNav'
import { Head, Kpis, Modal, Field } from '../../components/box/BoxBits'
import { RateNote } from '../../components/box/RateCheck'
import { defaultWorkTill } from '../../../shared/finance/household.js'
import { paymentsPerYear } from '../../../shared/finance/planLoan.js'
import { percentInput, percentOf, RATE_HELP, toFraction, unclearFraction } from '../../../shared/finance/rates.js'
import BoxIcon from '../../components/box/BoxIcons'
import ProfilePage from '../ProfilePage'
import GoogleAccountLink from '../../components/GoogleAccountLink'
import {
  PRIVACY_CONTACT_FALLBACK,
  PRIVACY_CONTACT_NAME_FALLBACK,
  PRIVACY_NOTICE_VERSION_FALLBACK,
  formatDate,
  formatDateTime,
} from '../../lib/password'

const REQUEST_TYPES = [
  { value: 'data_summary', label: 'Ask for a data summary', help: 'Ask for a summary of the personal data we hold, how we use it, and who we have shared it with.', detailsRequired: false },
  { value: 'correction', label: 'Correct my data', help: 'Tell us what is wrong and what it should say.', detailsRequired: true },
  { value: 'withdraw_consent', label: 'Withdraw consent / close account', help: 'We will stop processing your data and close your account, except records we must keep by law.', detailsRequired: false },
  { value: 'complaint', label: 'Raise a complaint', help: 'Describe your concern about how your personal data is handled.', detailsRequired: true },
  { value: 'nomination', label: 'Nominate a person', help: 'Name someone who may exercise your privacy rights if you die or are unable to. Include their name, email and relationship.', detailsRequired: true },
]
const TYPE_LABEL = Object.fromEntries(REQUEST_TYPES.map((t) => [t.value, t.label]))

function activityLabel(action) {
  return String(action || '').replace(/_/g, ' ')
}

function activityDetail(entry) {
  const meta = entry.meta && typeof entry.meta === 'object' ? entry.meta : {}
  const bits = []
  if (meta.ip) bits.push(`IP ${meta.ip}`)
  if (meta.op) bits.push(meta.op)
  if (meta.ref) bits.push(meta.ref)
  if (meta.stage) bits.push(`${meta.stage} step`)
  const target = entry.target_type
    ? `${String(entry.target_type).replace(/_/g, ' ')}${entry.target_id ? ` #${entry.target_id}` : ''}`
    : ''
  return [target, ...bits].filter(Boolean).join(' · ') || '—'
}

function statusTone(status) {
  const s = String(status || '').toLowerCase()
  if (s === 'completed') return 'green'
  if (s === 'rejected') return 'grey'
  return 'amber'
}

function splitName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  return { first: parts[0] || '', last: parts.slice(1).join(' ') }
}

function uniqueSavedRates(rows, nameOf, rateOf) {
  const map = new Map()
  ;(rows || []).forEach((row) => {
    const name = nameOf(row)
    if (!name || map.has(name)) return
    const rate = rateOf(row)
    map.set(name, rate ?? 'plan')
  })
  return [...map.entries()]
}

function coverBucket(type) {
  const t = String(type || '').toLowerCase()
  if (/health|mediclaim|floater|top-?up/.test(t)) return 'health'
  if (/motor|car|two.?wheeler|travel|home|house|fire|property/.test(t)) return 'other'
  if (/term|life|ulip|endow|whole|pension/.test(t)) return 'life'
  return 'other'
}

function annualPremium(row) {
  return (Number(row.premium) || 0) * (paymentsPerYear(row.frequency || 'Yearly') || 1)
}

export function InsuranceBoxPage({ tab }) {
  const { data, saveRow, removeRow, owned, position, S } = usePlan()
  const rows = data.insurance || []
  const [modal, setModal] = useState(null)
  const life = rows.filter((r) => coverBucket(r.policyType) === 'life').reduce((s, r) => s + (Number(r.cover) || 0), 0)
  const health = rows.filter((r) => coverBucket(r.policyType) === 'health').reduce((s, r) => s + (Number(r.cover) || 0), 0)
  const premiums = rows.reduce((s, r) => s + annualPremium(r), 0)
  const owe = (data.loans?.ROWS || []).reduce((s, l) => s + (Number(l.bal) || 0), 0)
  const inv = (data.assets?.ROWS || []).filter((r) => r.tag !== 'Personal' && !r.planned).reduce((s, r) => s + (Number(r.val) || 0), 0)
  const remaining = Math.max(0, (S.lifeTo || 0) - (S.age || 0))
  const spendNeed = remaining * (position.expenses || 0)
  const lifeNeed = Math.max(0, owe + spendNeed - inv)
  const short = Math.max(0, lifeNeed - life)

  const done = (ok) => { if (ok) { toast.success('Saved'); setModal(null) } }

  if (tab === 'policies') {
    return (
      <>
        <Head title="My policies" sub="Every policy in one place, with renewal dates." acts={(
          <>
            <button type="button" className="btn pri" onClick={() => { if (!owned) { toast.error('Sign in to save your plan'); return } setModal({}) }}><BoxIcon name="plus" />Add policy</button>
          </>
        )} />
        <div className="body" style={{ gridTemplateColumns: 'repeat(auto-fill,minmax(320px,1fr))', overflow: 'auto', alignContent: 'start' }}>
          {rows.map((p) => (
            <div className="card" key={p.id}>
              <b style={{ fontSize: 15 }}>{p.policyType || 'Policy'}</b>
              <div className="muted" style={{ fontSize: 12.5 }}>{p.provider || 'Provider not added'}</div>
              <div className="dl" style={{ marginTop: 8 }}>
                <div>Cover</div><div>{amt(p.cover)}</div>
                <div>Premium</div><div>{p.premium ? `${inr(p.premium)} ${p.frequency || 'yearly'}` : '–'}</div>
                <div>Ends</div><div>{String(p.endDate || '–').slice(0, 10)}</div>
                <div>Policy no.</div><div>{p.policyNumber || '–'}</div>
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <span style={{ flex: 1 }} />
                <button type="button" className="link" onClick={() => setModal(p)}>Edit</button>
                <button type="button" className="link red" onClick={() => removeRow('insurance', p).then(done)}>Remove</button>
              </div>
            </div>
          ))}
          <button type="button" className="card empty" style={{ cursor: 'pointer', minHeight: 220 }} onClick={() => { if (!owned) { toast.error('Sign in to save your plan'); return } setModal({}) }}>
            <BoxIcon name="plus" /><b>Add policy</b><span>Term life, health, accident…</span>
          </button>
        </div>
        {modal ? <PolicyModal row={modal.id ? modal : null} onClose={() => setModal(null)} onSave={(form) => saveRow('insurance', modal.id ? modal : null, form).then(done)} /> : null}
      </>
    )
  }

  const ci = rows.some((r) => /critical/i.test(r.policyType || ''))
  const pa = rows.some((r) => /accident/i.test(r.policyType || ''))
  return (
    <>
      <Head title="Am I covered?" sub="Checks use the policies, loans, savings and spending saved on your plan." />
      <Kpis items={[
        { label: 'Life cover', value: owned ? amt(life) : '–', sub: !owned ? 'sign in to see saved cover' : (life ? 'life / term plans' : 'no term plan yet'), cls: owned && !life ? 'warn' : '' },
        { label: 'Health cover', value: owned ? amt(health) : '–', sub: 'your saved health policies' },
        { label: 'Annual premiums', value: owned ? inr(premiums) : '–', sub: 'from saved policies' },
      ]} />
      <div className="body" style={{ gridTemplateColumns: 'repeat(3,minmax(0,1fr))' }}>
        <div className="card fill">
          <div className="row"><b style={{ fontSize: 16, flex: 1 }}>Life cover</b><span className={`tag ${!owned ? 'red' : short <= 0 && life ? 'green' : life ? 'amber' : 'red'}`}>{!owned ? 'Sign in' : short <= 0 && life ? 'Covered' : life ? 'Partly covered' : 'Not covered'}</span></div>
          {!owned ? <p>Sign in to check life cover against your saved loans, savings and spending.</p> : <p>Loans still owed: <b>{amt(owe)}</b>. Investable savings: <b>{amt(inv)}</b>. Remaining living costs in the plan: <b>{amt(spendNeed)}</b>. Cover: <b>{amt(life)}</b>. {short > 0 ? <b className="red">Short by {amt(short)} on this check.</b> : (life || inv || owe ? <b className="green">Cover plus savings meet this check.</b> : <b>Add policies and plan details to run this check.</b>)}</p>}
        </div>
        <div className="card fill">
          <div className="row"><b style={{ fontSize: 16, flex: 1 }}>Health cover</b><span className={`tag ${owned && health ? 'green' : 'red'}`}>{owned ? (health ? 'Have a policy' : 'Not covered') : 'Sign in'}</span></div>
          {!owned ? <p>Sign in to see saved health cover. LifeMap does not invent a recommended amount.</p> : <p>Your saved health cover: <b>{amt(health)}</b>. A recommended health amount is not stored on the live plan, so LifeMap does not invent one.</p>}
        </div>
        <div className="card fill">
          <div className="row"><b style={{ fontSize: 16, flex: 1 }}>Other cover</b><span className={`tag ${owned && ci && pa ? 'green' : owned && (ci || pa) ? 'amber' : 'red'}`}>{owned ? (ci && pa ? 'Covered' : ci || pa ? 'Partly covered' : 'Not covered') : 'Sign in'}</span></div>
          {!owned ? <p>Sign in to check critical illness and personal accident cover from your saved policies.</p> : <p>Critical illness: {ci ? 'found on a saved policy' : 'not found'}. Personal accident: {pa ? 'found on a saved policy' : 'not found'}.</p>}
        </div>
      </div>
    </>
  )
}

function PolicyModal({ row, onClose, onSave }) {
  const [form, setForm] = useState({
    policyType: row?.policyType || 'Term life',
    cover: row?.cover || '',
    premium: row?.premium || '',
    frequency: row?.frequency || 'Yearly',
    provider: row?.provider || '',
    policyNumber: row?.policyNumber || '',
    startDate: row?.startDate || '',
    endDate: row?.endDate || '',
    notes: row?.notes || '',
  })
  return (
    <Modal title={row ? 'Edit policy' : 'Add policy'} onClose={onClose} foot={(
      <>
        <span className="sp" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn pri" onClick={() => {
          if (!(Number(form.cover) > 0)) { toast.error('Enter the cover amount'); return }
          onSave({ ...form, cover: Number(form.cover) || 0, premium: Number(form.premium) || 0 })
        }}>Save</button>
      </>
    )}
    >
      <div className="fgrid">
        <Field label="Type"><select value={form.policyType} onChange={(e) => setForm({ ...form, policyType: e.target.value })}>{POLICY_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="Insurer"><input value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} /></Field>
        <Field label="Cover amount"><input type="number" value={form.cover} onChange={(e) => setForm({ ...form, cover: e.target.value })} /></Field>
        <Field label="Premium"><input type="number" value={form.premium} onChange={(e) => setForm({ ...form, premium: e.target.value })} /></Field>
        <Field label="Frequency">
          <select value={form.frequency} onChange={(e) => setForm({ ...form, frequency: e.target.value })}>
            {['Monthly', 'Quarterly', 'Half-yearly', 'Yearly'].map((f) => <option key={f}>{f}</option>)}
          </select>
        </Field>
        <Field label="Policy number"><input value={form.policyNumber} onChange={(e) => setForm({ ...form, policyNumber: e.target.value })} /></Field>
        <Field label="Start date"><input type="date" value={String(form.startDate).slice(0, 10)} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></Field>
        <Field label="End date"><input type="date" value={String(form.endDate).slice(0, 10)} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></Field>
        <Field label="Notes" full><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  )
}

export function ProfileBoxPage() {
  const { saveRow, removeRow, S, owned, data, reload, canWrite, loadError, isAdminMode } = usePlan()
  const { user } = useAuth()
  const adminUser = useAdminUser()
  const navigate = useNavigate()
  const household = S.household || []
  const [member, setMember] = useState(null)
  const [editing, setEditing] = useState(false)
  const names = splitName(adminUser?.clientName || user?.name)
  const email = isAdminMode ? '' : (user?.email || '')
  const age = data.profile?.age || S.age || ''
  const workTill = S.workTill || (age && data.profile?.work_tenure_years != null ? Number(age) + Number(data.profile.work_tenure_years) : '')
  const planTill = data.profile?.lifespan_years || S.lifeTo || ''
  const openEdit = () => {
    if (!owned) {
      navigate('?signin=1')
      return
    }
    if (!canWrite) {
      toast.error(loadError || 'Plan is still loading. Nothing was saved.')
      return
    }
    setEditing(true)
  }
  return (
    <>
      <Head
        title="Your profile"
        sub="Used across LifeMap. Age and working years here are the same as on the FP Calculator."
        acts={<button type="button" className="btn pri" onClick={openEdit}>Edit details</button>}
      />
      <div className="body" style={{ gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr)' }}>
        <div className="card fill">
          <div className="ch">
            <h3>Account details</h3>
            <div className="r">
              <button type="button" className="btn sm" onClick={openEdit}>Edit</button>
            </div>
          </div>
          <div className="dl">
            <div>First name</div><div>{owned ? (names.first || '–') : '–'}</div>
            <div>Last name</div><div>{owned ? (names.last || '–') : '–'}</div>
            <div>Email</div><div>{owned ? (email || '–') : '–'}</div>
            <div>Age</div><div>{owned && age ? age : '–'}</div>
            <div>Working till</div><div>{owned && workTill ? workTill : '–'}</div>
            <div>Plan till</div><div>{owned && planTill ? planTill : '–'}</div>
          </div>
          <p className="note">Income is entered once, on Work Assets, so it is not asked here. Email and password changes stay behind the existing security-code checks.</p>
          {!owned ? <p className="muted">Sign in to see and edit the details saved on your account.</p> : null}
        </div>
        <div className="card fill">
          <div className="ch">
            <h3>Family members</h3>
            <div className="r">
              <button type="button" className="btn sm pri" onClick={() => {
                if (!owned) { navigate('?signin=1'); return }
                if (!canWrite) { toast.error(loadError || 'Plan is still loading. Nothing was saved.'); return }
                setMember({})
              }}><BoxIcon name="plus" />Add a family member</button>
            </div>
          </div>
          <div className="tw">
            <table className="t">
              <thead><tr><th>Name</th><th>Relation</th><th className="num">Age</th><th className="num">Income</th><th className="num">Works till</th><th /></tr></thead>
              <tbody>
                {household.length ? household.map((m) => (
                  <tr key={m.id}>
                    <td className="nm">{m.n}</td>
                    <td>{m.rel}</td>
                    <td className="num">{m.age || '–'}</td>
                    <td className="num">{amt(m.income)}</td>
                    <td className="num">{m.income > 0 ? m.workTill : '–'}{m.income > 0 && m.assumed ? <span className="ss">assumed</span> : null}</td>
                    <td>
                      <button type="button" className="link" onClick={() => {
                        if (!owned) { navigate('?signin=1'); return }
                        setMember(m)
                      }}>Edit</button>
                      <button type="button" className="link red" onClick={async () => {
                        if (!owned) { navigate('?signin=1'); return }
                        if (await removeRow('household', m)) toast.success('Saved')
                      }}>Remove</button>
                    </td>
                  </tr>
                )) : (
                  <tr><td colSpan={6} className="muted" style={{ padding: 18 }}>{owned ? 'None added. Family members feed Work Assets and the life-cover check.' : 'Sign in to add family members saved on your plan.'}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      {editing ? (
        <Modal title="Edit account details" wide onClose={() => { setEditing(false); reload() }} foot={(
          <>
            <span className="sp" />
            <button type="button" className="btn pri" onClick={() => { setEditing(false); reload() }}>Done</button>
          </>
        )}
        >
          <div className="box-legacy box-profile-edit">
            <ProfilePage />
          </div>
        </Modal>
      ) : null}
      {member ? <FamilyModal row={member.id ? member : null} onClose={() => setMember(null)} onSave={async (row) => {
        const ok = await saveRow('household', member.id ? member : null, member.id ? row : { g: S.gSal, ...row })
        if (ok) { toast.success('Saved'); setMember(null) }
      }} /> : null}
    </>
  )
}

function FamilyModal({ row, onClose, onSave }) {
  const [form, setForm] = useState({ n: row?.n || '', rel: row?.rel || 'Spouse', age: row?.age || '', income: row?.income || '', workTill: row && !row.assumed ? row.workTill : '' })
  const till = Number(form.workTill) || defaultWorkTill(form.age)
  return (
    <Modal title={row ? 'Edit family member' : 'Add a family member'} onClose={onClose} foot={(
      <>
        <span className="sp" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn pri" onClick={() => {
          if (!form.n) { toast.error('Enter a name'); return }
          const [age, income] = [Number(form.age) || 0, Number(form.income) || 0]
          if (!(age >= 0 && age <= 120)) { toast.error('Check their age'); return }
          if (income > 0 && !(till > age && till <= 120)) { toast.error('The age they work till must be above their age now'); return }
          onSave({ ...form, age, income, workTill: income > 0 ? till : Number(form.workTill) || 0 })
        }}>Save</button>
      </>
    )}
    >
      <div className="fgrid">
        <Field label="Name"><input value={form.n} onChange={(e) => setForm({ ...form, n: e.target.value })} /></Field>
        <Field label="Relation">
          <select value={form.rel} onChange={(e) => setForm({ ...form, rel: e.target.value })}>
            {['Spouse', 'Child', 'Father', 'Mother', 'Other'].map((r) => <option key={r}>{r}</option>)}
          </select>
        </Field>
        <Field label="Age"><input type="number" value={form.age} onChange={(e) => setForm({ ...form, age: e.target.value })} /></Field>
        <Field label="Income a year"><input type="number" value={form.income} onChange={(e) => setForm({ ...form, income: e.target.value })} /></Field>
        {Number(form.income) > 0 ? <Field label="Works till age" full hint={`Their own age when this income stops. ${form.workTill ? '' : `${till} is used if you leave it blank.`}`}><input type="number" placeholder={String(defaultWorkTill(form.age))} value={form.workTill} onChange={(e) => setForm({ ...form, workTill: e.target.value })} /></Field> : null}
      </div>
    </Modal>
  )
}

const EMPTY_PROFILE = Object.freeze({})
const RATE_FIELDS = {
  assetGrowthRate: 'asset_growth_rate',
  incomeGrowthRate: 'income_growth_rate',
  inflationRate: 'inflation_rate',
  equityGrowthRate: 'equity_growth_rate',
  debtGrowthRate: 'debt_growth_rate',
  lifespanYears: 'lifespan_years',
}

export function AssumptionsBoxPage() {
  const { data, saveAssumptions, view, owned, canWrite, loadError } = usePlan()
  const profile = data.profile || EMPTY_PROFILE
  const profileStamp = data.profile
    ? [data.profile.id, data.profile.asset_growth_rate, data.profile.income_growth_rate, data.profile.inflation_rate, data.profile.equity_growth_rate, data.profile.debt_growth_rate, data.profile.lifespan_years].join('|')
    : 'guest'
  const profileRef = useRef(profile)
  profileRef.current = profile
  const shown = useRef({})

  const [values, setValues] = useState({
    assetGrowthRate: '',
    incomeGrowthRate: '',
    inflationRate: '',
    equityGrowthRate: '',
    debtGrowthRate: '',
    lifespanYears: '',
  })
  useEffect(() => {
    const next = profileRef.current
    shown.current = Object.fromEntries(Object.entries(RATE_FIELDS).map(([key, field]) => [key, key === 'lifespanYears' ? next[field] || '' : percentOf(next[field]) ?? '']))
    setValues(shown.current)
  }, [profileStamp])
  const adv = view === 'advisor'
  const row = (label, key, unit = '%') => (
    <div className="check" key={key}>
      <span style={{ flex: 1 }}>{label}</span>
      {adv ? (
        <>
          <input className="cellin" value={values[key]} onChange={(e) => setValues({ ...values, [key]: e.target.value })} />
          {unit === '%' ? ' %' : ` ${unit}`}
        </>
      ) : (
        <b>{values[key] === '' ? '–' : `${values[key]}${unit === '%' ? '%' : ` ${unit}`}`}</b>
      )}
    </div>
  )
  const savedRow = (label, value) => (
    <div className="check" key={label}>
      <span style={{ flex: 1 }}>{label}</span>
      <b>{value === 'plan' ? 'Plan rate' : value == null || value === '' ? '–' : `${value}%`}</b>
    </div>
  )
  const assetRates = uniqueSavedRates(data.assets?.ROWS, (r) => r.cat || r.name, (r) => r.ret)
  const goalRates = uniqueSavedRates(data.goals?.ROWS, (r) => r.cat || r.name, (r) => r.inf)
  const expRates = uniqueSavedRates(data.expenses?.ROWS, (r) => r.sub || r.cat, (r) => r.inf)
  const emptyNote = owned ? 'No saved rates of this kind yet.' : 'Sign in to see rates saved on your plan.'
  return (
    <>
      <Head title="Growth assumptions" sub="One set of rates used on every page." acts={adv ? <button type="button" className="btn pri" onClick={() => {
        if (!owned) { toast.error('Sign in to save your plan'); return }
        if (!canWrite) { toast.error(loadError || 'Plan is still loading. Nothing was saved.'); return }
        // Only what was changed here, so a rate someone else has just updated is left alone.
        const edited = {}
        for (const [key, field] of Object.entries(RATE_FIELDS)) {
          if (String(values[key]) === String(shown.current[key])) continue
          const n = Number(values[key])
          if (key !== 'lifespanYears' && !Number.isFinite(percentInput(values[key] === '' ? NaN : values[key], { min: 0 }))) { toast.error(RATE_HELP.replace('−100', '0')); return }
          if (values[key] === '' || !Number.isFinite(n) || n < 0) { toast.error('Check the rates and try again'); return }
          edited[field] = key === 'lifespanYears' ? n : toFraction(n)
        }
        saveAssumptions(edited)
      }}>Save assumptions</button> : null} />
      <div className={`callout ${adv ? 'adv' : ''}`}>
        {adv ? <><b>Advisor view:</b> general rates save to this plan. Category rates stay on each saved holding, goal and expense.</> : 'These rates come from the saved profile and from rates stored on each holding, goal and expense.'}
      </div>
      <RateNote rows={Object.entries(RATE_FIELDS).map(([key, field]) => ({ key, check: key !== 'lifespanYears' && unclearFraction(profile[field]) }))} nameOf={(r) => ({ assetGrowthRate: 'investments', incomeGrowthRate: 'salary', inflationRate: 'inflation', equityGrowthRate: 'equity', debtGrowthRate: 'debt' })[r.key]} />
      <RateNote rows={[...(data.assets?.ROWS || []), ...(data.goals?.ROWS || [])]} nameOf={(r) => r.name} confirm />
      <div className="body box-asm-grid">
        <div className="card fill asm">
          <h3 style={{ marginBottom: 4 }}>General</h3>
          <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
            {row('Expected return on investments', 'assetGrowthRate')}
            {row('Salary grows a year', 'incomeGrowthRate')}
            {row('General price rise (inflation)', 'inflationRate')}
            {row('Equity growth rate', 'equityGrowthRate')}
            {row('Debt growth rate', 'debtGrowthRate')}
            {row('Life expectancy', 'lifespanYears', 'years')}
          </div>
        </div>
        <div className="card fill asm">
          <h3 style={{ marginBottom: 4 }}>Expected return by asset type</h3>
          <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
            {assetRates.length ? assetRates.map(([label, value]) => savedRow(label, value)) : <p className="muted">{emptyNote}</p>}
          </div>
        </div>
        <div className="card fill asm">
          <h3 style={{ marginBottom: 4 }}>Price rise by goal type</h3>
          <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
            {goalRates.length ? goalRates.map(([label, value]) => savedRow(label, value)) : <p className="muted">{emptyNote}</p>}
          </div>
        </div>
        <div className="card fill asm">
          <h3 style={{ marginBottom: 4 }}>Price rise by expense type</h3>
          <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
            {expRates.length ? expRates.map(([label, value]) => savedRow(label, value)) : <p className="muted">{emptyNote}</p>}
            <div className="check"><span style={{ flex: 1 }}>Loan EMIs</span><b>0%</b></div>
          </div>
        </div>
      </div>
    </>
  )
}

export function PrivacyBoxPage() {
  const { owned, isAdminMode } = usePlan()
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const [meta, setMeta] = useState({
    version: PRIVACY_NOTICE_VERSION_FALLBACK,
    contactName: PRIVACY_CONTACT_NAME_FALLBACK,
    contactEmail: PRIVACY_CONTACT_FALLBACK,
  })
  const [requests, setRequests] = useState([])
  const [activity, setActivity] = useState([])
  const [loadingRequests, setLoadingRequests] = useState(false)
  const [loadingActivity, setLoadingActivity] = useState(false)
  const [form, setForm] = useState({ type: 'correction', details: '' })
  const [submitting, setSubmitting] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const selected = REQUEST_TYPES.find((t) => t.value === form.type) || REQUEST_TYPES[0]
  const canUseAccount = Boolean(user) && !isAdminMode

  const loadRequests = useCallback(async () => {
    if (!canUseAccount) return
    setLoadingRequests(true)
    try {
      const res = await ApiService.listPrivacyRequests()
      setRequests(res.requests || [])
    } catch (error) {
      toast.error(error.message || 'Could not load your requests')
    } finally {
      setLoadingRequests(false)
    }
  }, [canUseAccount])

  const loadActivity = useCallback(async () => {
    if (!canUseAccount) return
    setLoadingActivity(true)
    try {
      const res = await ApiService.getMyActivity({ limit: 50 })
      setActivity(res.entries || [])
    } catch (error) {
      toast.error(error.message || 'Could not load your account activity')
    } finally {
      setLoadingActivity(false)
    }
  }, [canUseAccount])

  useEffect(() => {
    ApiService.getPrivacyMeta().then((res) => setMeta((prev) => ({ ...prev, ...res }))).catch(() => {})
  }, [])

  useEffect(() => {
    loadRequests()
    loadActivity()
  }, [loadRequests, loadActivity])

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!canUseAccount) {
      navigate('?signin=1')
      return
    }
    const details = form.details.trim()
    if (selected.detailsRequired && details.length < 3) {
      toast.error('Please describe your request')
      return
    }
    try {
      setSubmitting(true)
      const res = await ApiService.createPrivacyRequest({ type: form.type, details })
      toast.success(`Request received${res?.request?.ref ? ` (${res.request.ref})` : ''}`)
      setForm((prev) => ({ ...prev, details: '' }))
      loadRequests()
    } catch (error) {
      toast.error(error.message || 'Could not submit your request')
    } finally {
      setSubmitting(false)
    }
  }

  const handleRevokeAll = async () => {
    if (!canUseAccount) {
      navigate('?signin=1')
      return
    }
    if (!window.confirm('Sign out of all devices? You will need to sign in again everywhere, including here.')) return
    try {
      setRevoking(true)
      await ApiService.revokeAllSessions()
      toast.success('Signed out of all devices')
      await logout()
      window.location.assign('/')
    } catch (error) {
      toast.error(error.message || 'Could not sign you out of other devices')
      setRevoking(false)
    }
  }

  return (
    <>
      <Head title="Privacy & Data" sub="Your data, your requests, and everything that changed in your account." />
      <div className="body box-privacy-grid">
        <div className="stack" style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0, overflow: 'auto' }}>
          <div className="card">
            <h3>Your privacy</h3>
            <p style={{ margin: '8px 0 4px' }}>
              {user?.consent_version
                ? <>You accepted Privacy Notice <b>{user.consent_version}</b>. </>
                : <>Privacy Notice {String(meta.version || PRIVACY_NOTICE_VERSION_FALLBACK).replace(/^v/i, '')}. </>}
              <Link to="/privacy">Read the Privacy Notice</Link> · <Link to="/terms">Terms of Use</Link>
            </p>
            <p style={{ margin: 0 }}>
              Grievance officer: <b>{meta.contactName || PRIVACY_CONTACT_NAME_FALLBACK}</b>
              {' '}
              <a href={`mailto:${meta.contactEmail || meta.contact || PRIVACY_CONTACT_FALLBACK}`}>{meta.contactEmail || meta.contact || PRIVACY_CONTACT_FALLBACK}</a>
            </p>
          </div>
          <div className="card">
            <h3 style={{ marginBottom: 8 }}>Make a request</h3>
            {!canUseAccount ? (
              <p className="muted">{owned && isAdminMode ? 'Privacy requests stay on the client account. Open Privacy & Data while signed in as that client.' : 'Sign in to make a privacy request.'}</p>
            ) : (
              <form onSubmit={handleSubmit}>
                <div className="f">
                  <label htmlFor="rt">Request type</label>
                  <select id="rt" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                    {REQUEST_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                  <div className="hint">{selected.help}</div>
                </div>
                <div className="f" style={{ marginTop: 10 }}>
                  <label htmlFor="rd">Details{selected.detailsRequired ? ' *' : ' (optional)'}</label>
                  <textarea id="rd" rows={3} maxLength={2000} value={form.details} onChange={(e) => setForm({ ...form, details: e.target.value })} placeholder="What would you like us to know?" />
                  <div className="hint">{form.details.length}/2000</div>
                </div>
                <div className="row" style={{ marginTop: 10 }}>
                  <button type="submit" className="btn pri" disabled={submitting}>{submitting ? 'Sending…' : 'Submit request'}</button>
                </div>
              </form>
            )}
          </div>
          <div className="card">
            <h3>Google sign-in</h3>
            <GoogleAccountLink canUseAccount={canUseAccount} email={user?.email || ''} />
          </div>
          <div className="card">
            <h3>Sessions</h3>
            <p style={{ margin: '6px 0 8px' }}>Lost a device or used a shared computer?</p>
            <button type="button" className="btn" onClick={handleRevokeAll} disabled={revoking}>
              {revoking ? 'Signing out…' : 'Sign out of all devices'}
            </button>
          </div>
        </div>
        <div className="box-privacy-side">
          <div className="card">
            <h3 style={{ marginBottom: 8 }}>Your requests</h3>
            <div className="tw" style={{ maxHeight: 170 }}>
              <table className="t">
                <thead><tr><th>Reference</th><th>Type</th><th>Status</th><th>Submitted</th><th>We respond by</th><th>Details</th></tr></thead>
                <tbody>
                  {!canUseAccount ? (
                    <tr><td className="muted" colSpan={6} style={{ padding: 18 }}>Sign in to see your requests.</td></tr>
                  ) : loadingRequests && requests.length === 0 ? (
                    <tr><td className="muted" colSpan={6} style={{ padding: 18 }}>Loading…</td></tr>
                  ) : requests.length === 0 ? (
                    <tr><td className="muted" colSpan={6} style={{ padding: 18 }}>You have not made any requests</td></tr>
                  ) : requests.map((r) => (
                    <tr key={r.id}>
                      <td style={{ fontSize: 12 }}>{r.ref}</td>
                      <td>{TYPE_LABEL[r.type] || r.type}</td>
                      <td><span className={`tag ${statusTone(r.status)}`}>{r.status}</span></td>
                      <td>{formatDate(r.created_at)}</td>
                      <td>{r.closed_at ? `Closed ${formatDate(r.closed_at)}` : formatDate(r.due_at)}</td>
                      <td>{r.details || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="card fill">
            <h3>Your account activity</h3>
            <p className="sub" style={{ marginBottom: 8 }}>Sign-ins and changes, in plain words. If you see something you don’t recognise, sign out everywhere and change your password.</p>
            <div className="tw">
              <table className="t">
                <thead><tr><th>When</th><th>What</th><th>Details</th></tr></thead>
                <tbody>
                  {!canUseAccount ? (
                    <tr><td className="muted" colSpan={3} style={{ padding: 18 }}>Sign in to see account activity.</td></tr>
                  ) : loadingActivity && activity.length === 0 ? (
                    <tr><td className="muted" colSpan={3} style={{ padding: 18 }}>Loading…</td></tr>
                  ) : activity.length === 0 ? (
                    <tr><td className="muted" colSpan={3} style={{ padding: 18 }}>No activity recorded yet</td></tr>
                  ) : activity.map((entry) => (
                    <tr key={entry.id}>
                      <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(entry.created_at)}</td>
                      <td style={{ textTransform: 'capitalize' }}>{activityLabel(entry.action)}</td>
                      <td>{activityDetail(entry)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
