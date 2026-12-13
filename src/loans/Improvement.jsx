import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, ArrowUpRight, CalendarClock, CheckCircle2, ChevronDown, Plus, SlidersHorizontal, Trash2 } from 'lucide-react'
import { opportunities, simulate } from '../../shared/finance/index.js'
import { Choice, Fold, Notes, Segments } from './InsightBits'
import { date, money, recordName } from './insights'
import ScenarioLab from './ScenarioLab'

const priorities = ['High priority','Worth exploring','Monitor','Information required']
const statuses = ['To consider','Planned','In progress','Completed','Deferred','Dismissed']
const paused = ['Deferred','Dismissed','Completed']
const tone = p => p === priorities[0] ? 'li-warn' : p === priorities[1] ? 'li-green' : ''
const pairs = rows => rows.map(r => [r.id,recordName(r)])
const unique = (items, key) => [...new Set(items.map(x => x[key]).filter(Boolean))].sort()
const actionFields = ['name','opportunityId','loanId','scenarioId','status','priority','dueDate','reminderDate','notes','owner','actualImpact']

function actionPayload(row) {
  const payload = {}
  for (const key of actionFields) {
    const value = row[key]
    if (value != null && String(value).trim()) payload[key] = key === 'actualImpact' ? Number(value) : String(value).trim()
  }
  return payload
}

function EditAction({ draft, setDraft, loans, scenarios, busy, save, remove }) {
  const update = key => value => setDraft(prev => ({...prev,[key]:value}))
  const field = key => ({value:draft[key] ?? '',onChange:e => update(key)(e.target.value)})
  const submit = async e => {
    e.preventDefault()
    if (await save('/actions',actionPayload(draft),draft)) setDraft(null)
  }
  return <form className="li-panel li-stack" onSubmit={submit}>
    <h3>{draft.id ? 'Edit action' : 'New action'}</h3>
    <label className="li-field"><span>Action title</span><input required maxLength={120} {...field('name')} /></label>
    <div className="li-fields">
      <Choice label="Priority" options={priorities} value={draft.priority} onChange={update('priority')} required />
      <Choice label="Status" options={statuses} value={draft.status} onChange={update('status')} required />
      <Choice label="Linked loan" options={pairs(loans)} empty="No loan" value={draft.loanId} onChange={update('loanId')} />
      <Choice label="Linked scenario" options={pairs(scenarios)} empty="No scenario" value={draft.scenarioId} onChange={update('scenarioId')} />
      <label className="li-field"><span>Due date</span><input type="date" {...field('dueDate')} /></label>
      <label className="li-field"><span>Reminder in this list</span><input type="date" {...field('reminderDate')} /></label>
      <label className="li-field"><span>Responsible person</span><input maxLength={80} {...field('owner')} /></label>
      <label className="li-field"><span>Recorded gain or loss (₹)</span>
        <input type="number" step=".01" min="-1000000000000" max="1000000000000" {...field('actualImpact')} /></label>
    </div>
    <label className="li-field"><span>Notes</span><textarea rows={2} maxLength={1000} {...field('notes')} /></label>
    <div className="li-flex">
      <div className="li-flex li-inline">
        <button type="submit" disabled={busy || !draft.name?.trim()} className="li-btn li-primary">Save action</button>
        <button type="button" disabled={busy} className="li-btn" onClick={() => setDraft(null)}>Cancel</button>
      </div>
      {draft.id && <button className="li-btn" type="button" disabled={busy} onClick={async () => {
        if (await remove('/actions',draft)) setDraft(null)
      }}><Trash2 size={14} /> Delete action</button>}
    </div>
  </form>
}

function LinkedImpact({ scenario, loans, context }) {
  const [show,setShow] = useState(false)
  const estimate = useMemo(() => show && simulate(loans,context,scenario.assumptions),[show,scenario,loans,context])
  return <details onToggle={e => setShow(e.currentTarget.open)}>
    <summary className="li-link">Review scenario · {scenario.name}<ChevronDown size={13} /></summary>
    {estimate && (estimate.valid
      ? <div><p>Estimated change in cost · {money(estimate.delta.cost)}</p><Notes lines={estimate.warnings} /></div>
      : <Notes lines={estimate.errors} />)}
  </details>
}

function ActionPlan(props) {
  const { actions, draft, setDraft, makeAction, loans, scenarios, openLoan, context, busy, save, items } = props
  const [view,setView] = useState('')
  const visible = actions.filter(a => !view || a.status === view)
    .sort((a,b) => Number(paused.includes(a.status))-Number(paused.includes(b.status)) ||
      (a.dueDate || 'z').localeCompare(b.dueDate || 'z'))
  const done = actions.filter(a => a.status === 'Completed').length
  return <div className="li-stack">
    <div className="li-flex">
      <div><h3>Action plan</h3><span className="li-note">{done} of {actions.length} completed · Reminders appear here only.</span></div>
      <div className="li-flex li-inline">
        <Choice label="Filter action status" inline empty="All statuses" value={view} onChange={setView} options={statuses} />
        <button disabled={busy || !!draft} className="li-btn li-primary" onClick={() => makeAction({})}><Plus size={15} /> Add action</button>
      </div>
    </div>
    {draft && <EditAction {...props} />}
    {!visible.length && !draft && <p className="li-empty li-panel">No actions here. Add your own or choose an opportunity to track.</p>}
    {visible.map(row => {
      const loan = loans.find(l => l.id === row.loanId)
      const scenario = scenarios.find(s => s.id === row.scenarioId)
      const op = items.find(item => item.id === row.opportunityId)
      const active = !paused.includes(row.status)
      const late = active && row.dueDate && row.dueDate < context.today
      const remind = (active || row.status === 'Deferred') && row.reminderDate && row.reminderDate <= context.today
      return <article className="li-panel li-action" key={row.id}>
        <div className="li-stack">
          <div className="li-flex li-inline">
            <span className={'li-chip ' + tone(row.priority)}>{row.priority}</span>
            {row.status === 'Completed' && <span className="li-chip li-green"><CheckCircle2 size={13} /> {date(row.completedAt)}</span>}
            {row.dueDate && <span className={'li-chip ' + (late ? 'li-warn' : '')}>{late ? 'Overdue' : 'Due'} {date(row.dueDate)}</span>}
            {remind && <span className="li-chip li-warn"><CalendarClock size={12} />Reminder · {date(row.reminderDate)}</span>}
          </div>
          <strong>{row.name}</strong>
          {op && <p className="li-note">{op.title}</p>}
          {row.notes && <p className="li-pre">{row.notes}</p>}
          <div className="li-flex li-inline">
            {loan && <button className="li-link" onClick={() => openLoan(loan.id)}>{recordName(loan)} <ArrowUpRight size={13}/></button>}
            {scenario && <LinkedImpact {...{scenario,loans,context}} />}
            {row.actualImpact != null && <b>Recorded impact · {money(row.actualImpact)}</b>}
            {row.owner && <span>{row.owner}</span>}
            {row.createdAt && <span className="li-note">Added {date(row.createdAt)}</span>}
          </div>
        </div>
        <div className="li-flex li-inline">
          <Choice inline label={'Status of ' + row.name} options={statuses} value={row.status} disabled={busy || !!draft}
            onChange={status => save('/actions',actionPayload({...row,status}),row)} />
          <button disabled={busy || !!draft} className="li-btn" onClick={() => setDraft(row)}>Edit</button>
        </div>
      </article>
    })}
  </div>
}

function Opportunity({ item, loans, action, busy, save, begin, makeAction, openLoan, impact }) {
  const fields = {
    name:item.action || item.title, status:'To consider', priority:item.priority,
    opportunityId:item.id, loanId:item.loanIds[0],
  }
  const change = status => save('/actions',actionPayload({...fields,...action,status}),action)
  const linked = loans.filter(l => item.loanIds.includes(l.id))
  const view = id => openLoan(id,item.field)
  return <details className="li-opportunity">
    <summary>
      <div className="li-stack">
        <div className="li-flex li-inline">
          <span className={'li-chip ' + tone(item.priority)}>{item.priority}</span>
          {action && <span className="li-chip">{action.status}</span>}
          <small>{item.category}{linked.length > 1 && ' · ' + linked.length + ' loans'}</small>
        </div>
        <strong>{item.title}</strong>
        <p>{item.observation}</p>
        {impact != null && <span className="li-note">Selected scenario · {impact < 0 ? 'extra cost ' : 'net savings '}{money(Math.abs(impact))}</span>}
      </div>
      <span className="li-open">Review <ChevronDown size={15} /></span>
    </summary>
    <div className="li-explain">
      <div><h4>{item.reason === item.explanation ? 'Why this priority' : 'Why this matters'}</h4><p>{item.explanation}</p></div>
      <div><h4>What to consider</h4><p>{item.action}</p></div>
      <div><h4>Trade-offs</h4><p>{item.tradeOff}</p></div>
      {item.reason !== item.explanation && <div><h4>Why this priority</h4><p>{item.reason}</p></div>}
      <div className={item.reason === item.explanation ? '' : 'li-wide'}><h4>Evidence · {item.quality}</h4><Notes lines={item.assumptions} /></div>
      <div className="li-wide li-flex li-inline">
        {item.scenarioType && <button className="li-btn li-primary" onClick={() => begin(item)}>Run simulation <ArrowRight size={14}/></button>}
        {linked.map(l => <button className="li-btn" key={l.id} onClick={() => view(l.id)}>{recordName(l)} <ArrowUpRight size={14}/></button>)}
        <button className="li-btn" disabled={busy} onClick={() => makeAction(action || fields)}>{action ? 'Edit action' : 'Add to action plan'}</button>
        {paused.includes(action?.status) ? <button className="li-link" disabled={busy} onClick={() => change('To consider')}>Reopen</button> :
          <>
            <button className="li-link" disabled={busy} onClick={() => change('Deferred')}>Defer</button>
            <button className="li-link" disabled={busy} onClick={() => change('Dismissed')}>Dismiss</button>
          </>}
      </div>
    </div>
  </details>
}

function Opportunities(props) {
  const {context,items,loans,actions,scenarios,focusId} = props
  const [filters,setFilters] = useState({loan:focusId || '', status:'Open'})
  const [scenarioId,setScenarioId] = useState('')
  useEffect(() => {
    if (focusId) setFilters({loan:focusId, status:'Open'})
  },[focusId])
  const selected = scenarios.find(s => s.id === scenarioId)
  const simulation = useMemo(() => selected && simulate(loans,context,selected.assumptions),[loans,context,selected])
  const saved = simulation?.valid ? simulation.netSavings : null
  const statusMap = new Map([...actions].reverse().map(a => [a.opportunityId,a]))
  const visible = items.map(item => {
    const action = statusMap.get(item.id)
    const impact = item.id === selected?.opportunityId ? saved : null
    return {item,action,impact}
  }).filter(({item,action,impact}) => {
    if (filters.loan && !item.loanIds.includes(filters.loan)) return false
    if (filters.status === 'Open' ? paused.includes(action?.status) : filters.status && (action?.status || 'New') !== filters.status) return false
    if (filters.impact && filters.impact !== (impact == null ? 'Unquantified' : impact > 0 ? 'Savings' : 'No savings')) return false
    return ['priority','category','quality'].every(k => !filters[k] || item[k] === filters[k])
  })
  const field = key => ({value:filters[key], onChange:v => setFilters(prev => ({...prev,[key]:v}))})
  const active = items.filter(o => !paused.includes(statusMap.get(o.id)?.status))
  const high = active.filter(o => o.priority === priorities[0]).length
  const info = active.filter(o => o.priority === priorities[3]).length
  const sections = [
    ['Review first',visible.filter(x => x.item.priority === priorities[0])],
    ['Decisions to explore',visible.filter(x => x.item.priority === priorities[1])],
    ['Keep in view',visible.filter(x => x.item.priority === priorities[2])],
    ['Complete your records',visible.filter(x => x.item.priority === priorities[3])],
  ]
  return <div className="li-stack">
    <div className="li-ophead">
      <div>
        <h3>{active.length} open {active.length === 1 ? 'opportunity' : 'opportunities'}</h3>
        <p>{high} high priority · {info} need information · {date(context.today)}</p>
      </div>
      {scenarios.length > 0 && <Choice label="Evaluate one saved scenario" empty="Select scenario" value={scenarioId} onChange={setScenarioId} options={pairs(scenarios)} />}
      {selected && <div><h3>{saved == null ? 'Check assumptions' : money(Math.abs(saved))}</h3>
        <p>{saved == null ? 'Unable to quantify' : saved < 0 ? 'Extra cost' : 'Net cost savings'} · Current data</p></div>}
    </div>
    {selected && <Fold title={'Basis for ' + selected.name} open={!simulation.valid}>
      <Notes lines={simulation.valid ? [...simulation.warnings,...simulation.assumptions] : simulation.errors} />
    </Fold>}
    <div className="li-flex">
      <details className="li-filter" open={!!filters.loan || undefined}>
        <summary><SlidersHorizontal size={14}/> Filter opportunities · {visible.length} shown</summary>
        <div className="li-fields">
          <Choice label="Priority" empty="Any priority" {...field('priority')} options={priorities} />
          <Choice label="Type" empty="All categories" {...field('category')} options={unique(items,'category')} />
          <Choice label="Loan" empty="Entire portfolio" {...field('loan')} options={pairs(loans)} />
          <Choice label="Status" empty="All statuses" {...field('status')} options={['Open','New',...statuses]} />
          <Choice label="Data quality" empty="Any quality" {...field('quality')} options={unique(items,'quality')} />
          <Choice label="Selected scenario impact" empty="Any impact" {...field('impact')} options={['Savings','No savings','Unquantified']} />
          <button className="li-link" onClick={() => setFilters({status:'Open'})}>Reset filters</button>
        </div>
      </details>
    </div>
    {!visible.length && <p className="li-empty li-panel">{!loans.length ? 'Add a loan to the Register for a personalised review.' :
      items.length ? 'No opportunities match these filters. Open the filters to include deferred or dismissed items.' :
        'No opportunities surfaced from the recorded terms. Review your balances and repayment dates periodically.'}</p>}
    {sections.filter(([,group]) => group.length).map(([title,group]) => <section className="li-group" key={title}>
      <h3>{title} <span>{group.length}</span></h3>
      <div>{group.map(entry => <Opportunity key={entry.item.id} {...props} {...entry} />)}</div>
    </section>)}
    <Fold title="How priorities work">
      <p>High priority indicates an immediate repayment, cash flow or collateral concern. Worth exploring indicates an alternative to compare. Monitor means conditions or constraints may change. Information required flags missing or inconsistent details.</p>
      <p>Rules use the loan terms and information in your plan. Expand each item for its trigger, evidence and trade-offs. The open list excludes completed, deferred and dismissed actions.</p>
      <p>Financial impact comes from one selected scenario, recalculated with current inputs. Only the opportunity linked to it receives that value. Separate alternatives may overlap.</p>
    </Fold>
  </div>
}

export default function Improvement(props) {
  const { loans, context, api, notify, refresh } = props
  const [page,setPage] = useState('review')
  const [start,setStart] = useState(null)
  const [draft,setDraft] = useState(null)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const top = useRef(null)
  useEffect(() => { if (props.focusId) setPage('review') },[props.focusId])
  const items = useMemo(() => opportunities(loans,context),[loans,context])
  const changePage = p => {
    setPage(p)
    if (p === 'lab' && !start) setStart({key:0, ids:props.focusId ? [props.focusId] : []})
    requestAnimationFrame(() => top.current?.scrollIntoView({block:'nearest'}))
  }
  const begin = item => {
    if (start && !window.confirm('Replace the current comparison with this opportunity? Saved scenarios will remain available.')) return
    setStart({key:(start?.key || 0)+1,type:item.scenarioType,ids:item.loanIds,opportunityId:item.id})
    setPage('lab')
    top.current?.scrollIntoView({block:'start'})
  }
  const makeAction = row => {
    if (draft && !window.confirm('Discard unsaved action edits?')) return
    setDraft({status:'To consider', priority:'Worth exploring', ...row})
    setPage('plan')
    top.current?.scrollIntoView({block:'start'})
  }
  async function persist(path, data, previous, deleting) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const url = path + (previous?.id ? '/' + encodeURIComponent(previous.id) : '')
      const result = deleting ? await api(url + '?version=' + previous.version,'DELETE')
        : previous?.id ? await api(url,'PUT',{...data,version:previous.version})
          : await api(url,'POST',data)
      await refresh()
      notify(deleting ? 'Removed from your list' : path === '/scenarios' ? 'Scenario saved' : 'Action saved')
      return deleting || result
    } catch (e) {
      setError(e.message || 'Unable to save changes. Try again.')
      notify(e.message || 'Unable to save changes.')
      return null
    } finally { setBusy(false) }
  }
  const remove = (path,previous) => window.confirm('Delete “' + previous.name + '” from this list? Loan records will stay unchanged.')
    ? persist(path,null,previous,true) : false
  const common = {...props,items,save:persist,remove,busy,begin,makeAction}
  return <div className="li-insights">
    <div className="li-flex li-anchor" ref={top}>
      <Segments label="Improvement view" options={[[ 'review','Opportunities'],['lab','Scenario Lab'],['plan','Action plan']]} value={page} onChange={changePage}/>
      <span className="li-note">For planning only. No payments or lender requests are made.</span>
    </div>
    {error && <div className="li-alert" role="alert">{error}</div>}
    <div hidden={page !== 'review'}><Opportunities {...common} /></div>
    {start && <div hidden={page !== 'lab'}><ScenarioLab {...common} start={start} key={start.key} /></div>}
    <div hidden={page !== 'plan'}><ActionPlan {...common} draft={draft} setDraft={setDraft} /></div>
  </div>
}
