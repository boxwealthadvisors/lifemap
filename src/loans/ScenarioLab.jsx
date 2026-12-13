import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Copy, Download, Plus, Trash2 } from 'lucide-react'
import { simulate } from '../../shared/finance/index.js'
import { Choice, Fold, Notes } from './InsightBits'
import { age, date, exportCsv, money, percent, recordName } from './insights'

const types = [
  ['prepay', 'One-time prepayment'], ['recurring', 'Recurring prepayment'],
  ['instalment', 'Change instalment'], ['term', 'Change tenure'],
  ['rate', 'Change interest rate'], ['refinance', 'Refinance'],
  ['consolidate', 'Consolidate loans'], ['strategy', 'Prioritise repayments'],
  ['borrow', 'Consider new borrowing'], ['target', 'Target a payoff date'],
  ['custom', 'Custom repayment schedule'],
]
const strategies = [
  ['avalanche', 'Highest rate first'], ['snowball', 'Smallest balance first'],
  ['cashflow', 'Free up cash flow'], ['custom', 'My own order'],
]
const metrics = [
  ['principal','Current principal'], ['plannedPrincipal','Planned principal'],  ['monthly','Monthly average'], ['annual','Payments over 12 months'],
  ['interest','Interest ahead'], ['fees','Charges'], ['cost','Total borrowing cost'],
  ['repayment','Total payments'], ['debtFreeDate','Debt-free date',date], ['debtFreeAge','Debt-free age',age],
  ['repaymentToIncome','Repayments / income',percent], ['afterDebt','Monthly income after debt'], ['surplus','Monthly surplus'],
  ['upfront','Upfront outflow'], ['liquidity','Liquid assets left'], ['debtAtRetirement','Debt at retirement'],
]
const many = type => ['strategy','consolidate'].includes(type)
const hasProposal = type => ['refinance','consolidate','borrow'].includes(type)

function Amount({ label, value, change, min = 0, max = 1e12, step = 0.01, required = true }) {
  return <label className="li-field"><span>{label}</span>
    <input value={value ?? ''} inputMode={step === 1 ? 'numeric' : 'decimal'} type="number" min={min} max={max}
      step={step} required={required} onChange={e => change(e.target.value)} />
  </label>
}

function ScheduleEditor({ items, update, today }) {
  const updateItem = (index, newValues) => update(items.map((x,i) => i === index ? {...x,...newValues} : x))
  return <div className="li-stack">
    {items.map((item, i) => <div key={i} className="li-schedule">
      <label className="li-field"><span>Payment date</span>
        <input type="date" value={item.date || ''} required min={today} onChange={e => updateItem(i,{date:e.target.value})} /></label>
      <Amount label="Amount (₹)" min={0.01} value={item.amount} change={amount => updateItem(i,{amount})} />
      <button type="button" className="li-btn" aria-label={'Remove payment ' + (i + 1)} disabled={items.length === 1}
        onClick={() => update(items.filter((_,k) => k !== i))}><Trash2 size={14} /></button>
    </div>)}
    <button type="button" className="li-link" onClick={() => update([...items,{}])}>+ Add payment</button>
  </div>
}

function MultiLoanPicker({ loans, ids, change, ordered }) {
  function move(i, j) {
    const next = ids.slice()
    next.splice(j, 0, ...next.splice(i,1))
    change(next)
  }
  const selected = ids.map(id => loans.find(l => l.id === id)).filter(Boolean)
  return <div className="li-picker">
    <strong>{ordered ? 'Repayment order' : 'Include loans'}</strong>
    {selected.length < ids.length && <button type="button" className="li-link" onClick={() => change(selected.map(l => l.id))}>Remove unavailable loans</button>}
    {[...selected, ...loans.filter(l => !ids.includes(l.id))].map((loan,i) => <div className="li-flex" key={loan.id}>
      <label className="li-check"><input type="checkbox" checked={ids.includes(loan.id)}
        onChange={e => change(e.target.checked ? [...ids,loan.id] : ids.filter(id => id !== loan.id))} />
        {ordered && i < ids.length && (i+1) + '. '}{recordName(loan)} · {money(loan.balance)}</label>
      {ordered && i < ids.length && <div className="li-flex li-inline">
        <button className="li-btn" type="button" aria-label={'Move up ' + loan.name} disabled={!i} onClick={() => move(i,i-1)}><ArrowUp size={14} /></button>
        <button className="li-btn" type="button" aria-label={'Move down ' + loan.name} disabled={i === ids.length-1} onClick={() => move(i,i+1)}><ArrowDown size={14} /></button>
      </div>}
    </div>)}
  </div>
}

function initial(type, loans, ids = []) {
  const pool = loans.filter(l => l.status === (type === 'borrow' ? 'planned' : 'current'))
  const matching = pool.filter(l => ids.includes(l.id))
  const first = matching[0] || (type === 'borrow' ? null : pool[0])
  const loanIds = many(type) ? (matching.length > 1 ? matching : pool).map(l => l.id) : first ? [first.id] : []
  const a = { type, loanIds }
  if (type === 'custom') a.schedule = [{}]
  if (type === 'strategy') a.strategy = 'avalanche'
  return a
}

function normalized(form) {
  const a = { ...form }
  for (const field of ['amount','tenure','rate','rateDelta','downPayment','fees','emergencyReserve']) {
    if (a[field] === '' || a[field] == null) delete a[field]
    else a[field] = Number(a[field])
  }
  if (!a.startDate) delete a.startDate
  if (a.schedule) a.schedule = a.schedule.map(row => ({date:row.date,amount:Number(row.amount)}))
  return a
}

function Inputs({ loans, context, draft, update }) {
  const { type, loanIds } = draft
  const pool = loans.filter(l => l.status === (type === 'borrow' ? 'planned' : 'current'))
  const loan = pool.find(l => l.id === loanIds[0])
  const set = key => value => update({...draft, [key]:value})
  const props = key => ({value:draft[key], change:set(key)})
  const plan = type === 'borrow' && loan
  const goal = context.goals?.find(g => g.id === loan?.goalId)
  return <>
    <Choice label="What would you like to test?" value={type} options={types}
      onChange={v => update(initial(v,loans,loanIds))} />
    {many(type) ? <MultiLoanPicker loans={pool} ids={loanIds} change={set('loanIds')} ordered={draft.strategy === 'custom'} /> :
      <Choice label={type === 'borrow' ? 'Borrowing proposal' : 'Loan'} value={loan?.id}
        options={pool.map(l => [l.id,recordName(l)])} required={type !== 'borrow'}
        empty={type === 'borrow' ? 'New proposal' : 'Select a current loan'} onChange={id => set('loanIds')(id ? [id] : [])} />}
    {!many(type) && loan && <p className="li-note">{money(loan.balance)} · {percent(loan.annualRate)} p.a. · {money(loan.instalment)} {loan.frequency}</p>}
    {type === 'strategy' && <>
      <Choice label="Pay extra towards" options={strategies} value={draft.strategy} onChange={set('strategy')} />
      <p className="li-note">Highest rate targets interest. Smallest balance targets earlier closures. Cash flow prioritises releasing instalments. Compare each using the same budget.</p>
    </>}
    {['prepay','recurring','instalment','strategy'].includes(type) && <>
      <Amount label={({ prepay:'Prepayment today (₹)', recurring:'Extra per instalment (₹)', instalment:'Proposed instalment (₹)', strategy:'Extra per month (₹)' })[type]} min={type === 'strategy' ? 0 : 0.01} {...props('amount')} />
      {type !== 'instalment' && <Amount label="Charge per prepayment (₹, optional override)" required={false} {...props('fees')} />}
    </>}
    {type === 'rate' && <>
      <Amount label="Rate change in percentage points" min={-100} max={100} {...props('rateDelta')} />
      <div className="li-flex li-inline">{[-2,-1,-0.5,0.5,1,2].map(v =>
        <button className="li-btn" type="button" key={v} aria-pressed={Number(draft.rateDelta) === v} onClick={() => set('rateDelta')(v)}>
          {v > 0 && '+'}{v}</button>)}</div>
    </>}
    {['prepay','rate'].includes(type) && <Choice label="Repayment adjustment" value={draft.reduceInstalment ? 'payment' : 'duration'}
      options={[[ 'duration','Keep instalment and adjust tenure'], ['payment','Keep tenure and recalculate instalment']]}
      onChange={v => set('reduceInstalment')(v === 'payment')} />}
    {type === 'borrow' && <>
      {plan && <p className="li-note">Planned for {date(loan.startDate)}{loan.tenure && ' · ' + loan.tenure + ' months'}{loan.downPayment != null && ' · Down payment ' + money(loan.downPayment)}</p>}
      {goal && <p className="li-note">Linked to {goal.name} · Goal {money(goal.amount)} · Loan funding {money(loan.goalFunding)}. Changes here leave the goal allocation unchanged.</p>}
      <p className="li-note">{plan ? 'Leave optional fields blank to keep the planned terms. ' : ''}Compare with no additional borrowing. Enter principal after deducting the down payment.</p>
      <Amount label="Loan amount (₹)" min={0.01} required={!plan} {...props('amount')} />
      <Amount label="Down payment (₹)" required={!plan} {...props('downPayment')} />
      <label className="li-field"><span>Borrowing date</span>
        <input type="date" required={!plan} min={context.today} value={draft.startDate || ''} onChange={e => set('startDate')(e.target.value)} /></label>
    </>}
    {hasProposal(type) && <Amount label="Proposed annual rate (%)" required={!plan} step={0.0001} max={1000} {...props('rate')} />}
    {(hasProposal(type) || type === 'term') && <Amount label="Proposed tenure (months)" min={1} max={720} required={!plan} step={1} {...props('tenure')} />}
    {hasProposal(type) && <>
      <Amount label={type === 'borrow' ? 'Upfront fees (₹)' : 'All switching costs (₹)'} required={!plan} {...props('fees')} />
      <p className="li-note">{type === 'borrow' ? 'Include processing and documentation charges.' : 'Include processing, foreclosure, documentation and other costs. Use a quote from your lender.'}</p>
    </>}
    {type === 'target' && <label className="li-field"><span>Pay off by</span>
      <input type="date" required min={context.today} value={draft.targetDate || ''} onChange={e => set('targetDate')(e.target.value)} /></label>}
    {type === 'custom' && <ScheduleEditor today={context.today} items={draft.schedule} update={set('schedule')} />}
    {loans.some(l => l.status === 'current' && l.structure === 'revolving') && <label className="li-check">
      <input type="checkbox" checked={!!draft.noFurtherDraws} onChange={e => set('noFurtherDraws')(e.target.checked)} />
      Assume no further draws on revolving credit. Record an intended payment to project the balance.
    </label>}
    <Amount label="Emergency reserve to protect (₹, optional)" required={false} {...props('emergencyReserve')} />
  </>
}

function labelFor(key,value) {
  if (value == null) return '—'
  const fmt = metrics.find(([k]) => key === k)?.[2] || money
  return fmt(value)
}

function compareCsv(result, draft, title, other, context, loans) {
  const exportRows = (r, a, name) => [
    [name, 'Projection date', context.today], ['Assumptions', JSON.stringify(a)],
    ['Loans', ...a.loanIds.map(id => recordName(loans.find(l => l.id === id)))],
    ['Net savings', r.netSavings], ['Break-even months',r.breakEvenMonths],
    ['INR unless noted', 'Baseline', 'Alternative', 'Change'],
    ...metrics.map(([k,title]) => [title,r.base[k],r.proposed[k],r.delta?.[k]]),
    ['Assumptions'], ...r.assumptions.map(text => [text]), ...r.warnings.map(text => [text]),
  ]
  const rows = exportRows(result,draft,title)
  if (other?.result.valid) rows.push([], ...exportRows(other.result,other.assumptions,other.name))
  exportCsv('LifeMap-comparison-' + context.today,rows)
}

function Results({ evaluation, other }) {
  const {base,proposed,delta,netSavings,monthsSaved,breakEvenMonths,assumptions,warnings} = evaluation
  if (!evaluation.valid) return <div className="li-alert" role="alert">
    <strong>Review the assumptions</strong><Notes lines={evaluation.errors} /><Notes lines={warnings} />
  </div>
  const change = k => {
    if (k === 'debtFreeDate') return monthsSaved == null ? '—' : Math.abs(monthsSaved) + ' mo ' + (monthsSaved < 0 ? 'later' : monthsSaved === 0 ? 'change' : 'earlier')
    const d = delta?.[k]
    if (d == null) return '—'
    return (d > 0 ? '+' : '') + (k === 'repaymentToIncome' ? d + ' pp' : labelFor(k,d))
  }
  return <>
    <div className="li-impact" role="status">
      <div><span>{netSavings < 0 ? 'Additional cost' : 'Net cost savings'}</span><strong>{netSavings == null ? '—' : money(Math.abs(netSavings))}</strong></div>
      <div><span>Monthly change</span><strong>{change('monthly')}</strong></div>
      {breakEvenMonths != null && <div><span>Break-even</span><strong>{breakEvenMonths} months</strong></div>}
    </div>
    {warnings?.length > 0 && <div className="li-alert"><Notes lines={warnings} /></div>}
    <div className="li-results">
      <div className="li-header"><span>Measure</span><span>Base</span><span>Proposed</span><span>Change</span></div>
      {metrics.filter(([k]) => k !== 'plannedPrincipal' || proposed.plannedPrincipal > 0).map(([k,title]) => <div key={k}>
        <b>{title}</b><span data-label="Base">{labelFor(k,base[k])}</span>
        <span data-label="Proposed">{labelFor(k,proposed[k])}</span><span data-label="Change">{change(k)}</span>
      </div>)}
    </div>
    <p className="li-note">Monthly figures average the next 12 months. A lower instalment can increase total cost. Consider reserve needs and upcoming goals before committing money.</p>
    <Fold title="Assumptions behind this comparison"><Notes lines={assumptions} /></Fold>
    {other && <Fold title={'Compare with ' + other.name} open>
      {other.result.valid ? <>
        <p className="li-note">Both alternatives use current source records. Read each against its own baseline. Savings are mutually exclusive.</p>
        <div className="li-results li-alternatives">
          <div className="li-header"><span>Measure</span><span>This proposal</span><span>{other.name}</span></div>
          <div><b>Net cost savings</b><span data-label="This proposal">{money(netSavings)}</span>
            <span data-label={other.name}>{money(other.result.netSavings)}</span></div>
          {metrics.map(([k,title]) => <div key={k}><b>{title}</b>
            <span data-label="This proposal">{labelFor(k,proposed[k])}</span>
            <span data-label={other.name}>{labelFor(k,other.result.proposed[k])}</span></div>)}
        </div>
        <Notes lines={[...other.result.warnings,...other.result.assumptions]} />
      </> : <Notes lines={other.result.errors} />}
    </Fold>}
  </>
}

export default function ScenarioLab({ loans, context, scenarios, actions, start, save, remove, busy, makeAction }) {
  const baseType = loans.some(l => l.status === 'current') ? 'prepay' : 'borrow'
  const focusType = loans.some(l => start.ids?.includes(l.id) && l.status === 'planned') ? 'borrow' : baseType
  const [origin,setOrigin] = useState(start.opportunityId)
  const [draft,setDraft] = useState(() => initial(types.some(([k]) => k === start.type) ? start.type : focusType, loans,start.ids))
  const [tested,setTested] = useState(null)
  const [saved,setSaved] = useState(null)
  const [name,setName] = useState('')
  const [notes,setNotes] = useState('')
  const [compareId,setCompareId] = useState('')
  const evaluation = useMemo(() => tested && simulate(loans,context,tested),[loans,context,tested])
  const other = useMemo(() => {
    const sc = scenarios.find(s => s.id === compareId)
    return sc ? {...sc,result:simulate(loans,context,sc.assumptions)} : null
  },[scenarios,compareId,loans,context])
  const pick = (s,copy = false) => {
    setSaved(copy ? null : s)
    setOrigin(s?.opportunityId)
    setName(s ? (copy ? 'Copy of ' : '') + s.name : '')
    setNotes(s?.notes || '')
    setCompareId('')
    setDraft(s ? s.assumptions : initial(baseType,loans))
    setTested(s?.assumptions || null)
  }
  const write = async e => {
    e.preventDefault()
    const next = await save('/scenarios',{name:name.trim(), notes:notes.trim(), opportunityId:origin, assumptions:tested},saved)
    if (next) pick(next)
  }
  const action = actions.find(a => saved && (a.scenarioId === saved.id || origin && a.opportunityId === origin))
  const compareChoices = scenarios.filter(s => s.id !== saved?.id).map(s => [s.id,s.name + (s.stale ? ' · recalculated' : '')])
  return <div className="li-stack">
    <div className="li-flex">
      <div><h3>Scenario Lab</h3><p className="li-note">Test one decision at a time. Simulations leave the Register and your plan unchanged.</p></div>
      <button type="button" className="li-btn" onClick={() => pick(null)}><Plus size={16} /> New scenario</button>
    </div>
    {scenarios.length > 0 && <div className="li-saved">
      {scenarios.map(s => <div key={s.id} className="li-flex">
        <button className="li-link" type="button" onClick={() => pick(s)}>{s.name}</button>
        {s.stale && <span className="li-chip li-warn">Inputs changed</span>}
        <button type="button" className="li-btn" disabled={busy} aria-label={'Duplicate ' + s.name} title="Duplicate as draft" onClick={() => pick(s,true)}><Copy size={14} /></button>
        <button type="button" className="li-btn" disabled={busy} aria-label={'Delete ' + s.name} onClick={async () => {
          if (await remove('/scenarios',s) && saved?.id === s.id) pick(null)
        }}><Trash2 size={14} /></button>
      </div>)}
    </div>}
    <div className="li-lab">
      <form className="li-panel li-stack" onSubmit={e => {e.preventDefault(); setTested(normalized(draft))}}>
        <h3>{saved ? 'Edit ' + saved.name : 'New comparison'}</h3>
        <Inputs {...{loans,context,draft}} update={a => {
          if (a.type !== draft.type || a.loanIds !== draft.loanIds) setOrigin(null)
          setDraft(a)
          setTested(null)
        }} />
        <button type="submit" className="li-btn li-primary">Run comparison</button>
      </form>
      <section className="li-panel li-stack">
        <div className="li-flex">
          <h3>Projected impact</h3>
          <span className="li-note">As of {date(context.today)}</span>
          {evaluation?.valid && <button className="li-btn" type="button" onClick={() => compareCsv(evaluation,tested,name || 'Scenario',other,context,loans)}><Download size={14}/> Export CSV</button>}
        </div>
        {scenarios.find(s => s.id === saved?.id)?.stale && <p className="li-alert">Your records have changed. Values here use the latest inputs. Save again to update the reference.</p>}
        {!evaluation ? <div className="li-empty"><b>Enter the proposed terms and run a comparison.</b><p>Review cost, cash flow and the projected payoff date side by side.</p></div> :
          <>
            {evaluation.valid && compareChoices.length > 0 &&
              <Choice label="Compare a second alternative" value={compareId} empty="Base vs this proposal" options={compareChoices} onChange={setCompareId} />}
            <Results evaluation={evaluation} other={other} />
            {evaluation.valid && <form className="li-stack" onSubmit={write}>
              <label className="li-field"><span>Scenario name</span><input required maxLength={100} value={name} onChange={e => setName(e.target.value)} /></label>
              <label className="li-field"><span>Notes</span><textarea rows={2} maxLength={1000} value={notes} onChange={e => setNotes(e.target.value)} /></label>
              <div className="li-flex li-inline">
                <button className="li-btn li-primary" disabled={busy || !name.trim()}>{saved ? 'Update scenario' : 'Save scenario'}</button>
                {saved && tested === saved.assumptions && saved.name === name.trim() && <button className="li-btn" type="button" disabled={busy}
                  onClick={() => makeAction({loanId:tested.loanIds?.[0],name:'Review ' + saved.name,opportunityId:origin,...action,scenarioId:saved.id})}>
                  {action ? 'Edit linked action' : 'Add to action plan'}</button>}
              </div>
            </form>}
          </>}
      </section>
    </div>
  </div>
}
