import { useEffect, useId, useMemo, useState } from 'react'
import { ArrowUpRight, CalendarDays, Download, SlidersHorizontal } from 'lucide-react'
import {
  Area, Bar, CartesianGrid, ComposedChart, Line, ReferenceDot, ReferenceLine, ResponsiveContainer,
  Tooltip, XAxis, YAxis,
} from 'recharts'
import { analyse } from '../../shared/finance/index.js'
import { cash } from '../../shared/finance/common.js'
import { Choice, Facts, Fold, Notes, Segments } from './InsightBits'
import { age, date, exportCsv, money, percent, periodName, recordName, shortMoney } from './insights'

const fields = [['borrower', 'Borrower'], ['type', 'Loan type'], ['lender', 'Lender']]
const categories = [...fields, ['category','Category'], ['entity', 'Borrowing entity'], ['secured', 'Security'], ['rateType', 'Rate type'], ['status', 'Loan status']]
const periods = [['monthly', 'Months'], ['annual', 'Years'], ['financialYears', 'Financial years']]
const payouts = [
  ['principal', 'Principal', '#3466c5'], ['interest', 'Interest', '#f1ac47'],
  ['fees', 'Fees', '#965aab'], ['prepayment', 'Prepayment', '#10947f'],
]
const lines = {
  balance: [['closing', 'Balance', '#3065ca']],
  repayment: payouts,
  interest: [['running', 'Cumulative interest', '#088572']],
}
const nameOf = (record, key) => record[key] || 'Unspecified'

function lookupPeriod(dateString, interval) {
  if (!dateString) return ''
  if (interval === 'monthly') return dateString.slice(0, 7)
  const year = Number(dateString.slice(0, 4))
  if (interval === 'annual') return String(year)
  const fy = year - (Number(dateString.slice(5, 7)) < 4 ? 1 : 0)
  return fy + '-' + String(fy + 1).slice(-2)
}

function PlotTip({ active, payload, interval, markers, overlay }) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload
  return <div className="li-tip">
    <b>{periodName(row.period, interval)}</b>
    <Facts items={[['Opening', money(row.opening)], ['New borrowing', money(row.disbursement)],
      ['Financed fees', money(row.financedFees)], ['Capitalised interest', money(row.capitalised)],
      ...payouts.map(([k, title]) => [title, money(row[k])]),
      ['Payments', money(row.payment)], ['Closing', money(row.closing)], ...(overlay ? [[recordName(overlay),money(row.overlay)]] : []),
      ['Interest to date¹', money(row.running)]]} />
    <small>¹ Since projection start</small>
    {markers[row.period]?.map(loan => <div key={loan.id}>{loan.name} ends</div>)}
  </div>
}

function Projection({ report, selected, inputs, interval, setInterval, rows, horizon, setHorizon }) {
  const [mode, setMode] = useState('balance')
  const [highlight,setHighlight] = useState('')
  const overlay = mode === 'balance' && report.loans.some(l => l.id === highlight)
    ? selected.find(l => l.id === highlight) : null
  const plotted = useMemo(() => {
    if (!overlay) return rows
    const series = analyse([overlay],inputs)[interval]
    const values = new Map(series.map(r => [r.period,r.closing]))
    return rows.map(r => ({...r,overlay:values.get(r.period) ?? 0}))
  },[rows,overlay,inputs,interval])
  const gradient = useId().replace(/:/g, '')
  const markers = {}
  for (const loan of report.loans) {
    if (loan.closureDate && loan.status === 'ok') {
      const p = lookupPeriod(loan.closureDate, interval)
      if (!markers[p]) markers[p] = []
      markers[p].push(loan)
    }
  }
  const retirement = lookupPeriod(report.summary.retirementDate, interval)
  const peak = rows.reduce((a, r) => !a || r.payment > a.payment ? r : a, null)
  return <section className="li-panel li-journey" id="sec-schedule">
    <div className="li-flex">
      <h3>Repayment outlook</h3>
      <div className="li-flex li-inline">
        <Choice label="Period" options={periods} value={interval} onChange={setInterval} inline />
        <Choice label="Horizon" options={[[0, 'Full term'], [1, '1 year'], [3, '3 years'], [5, '5 years'], [10, '10 years']]}
          value={horizon} onChange={v => setHorizon(Number(v))} inline />
      </div>
    </div>
    <div className="li-flex">
      <Segments label="Projection" options={[[ 'balance','Balance'],['repayment','Payments'],['interest','Interest']]} value={mode} onChange={setMode} />
      {mode === 'balance' && rows.length > 0 && report.loans.length > 1 &&
        <Choice label="Compare a loan balance" inline empty="Highlight a loan" options={report.loans.map(l => [l.id,recordName(l)])}
          value={overlay?.id} onChange={setHighlight} />}
    </div>
    {!rows.length ? <p className="li-empty">No schedule to display. Check the selected loans and their repayment details.</p> :
      <>
        <div className="li-plot">
          <ResponsiveContainer width="100%" height="100%" minWidth={0} debounce={60}>
            <ComposedChart data={plotted} margin={{ top: 20, right: 18, bottom: 0, left: -5 }} accessibilityLayer>
              <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#558be7" stopOpacity=".3" /><stop offset="100%" stopColor="#558be7" stopOpacity=".02" />
              </linearGradient></defs>
              <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 4" />
              <XAxis dataKey="period" tickFormatter={v => periodName(v, interval)} minTickGap={14}
                fontSize={11} tickLine={false} axisLine={false} stroke="var(--muted)" />
              <YAxis tickFormatter={shortMoney} width={68} fontSize={11} tickLine={false} axisLine={false} stroke="var(--muted)" />
              <Tooltip cursor={{ fill: '#8c9cbb1f', stroke: '#8c9cbb' }} content={<PlotTip interval={interval} markers={markers} overlay={overlay} />} />
              {retirement && <ReferenceLine x={retirement} stroke="#c87914" strokeDasharray="4 4"
                label={{ value:'Retirement', position:'insideTopRight', fill:'var(--muted)', fontSize:11 }} />}
              {mode === 'repayment' && payouts.map(([key, title, color]) =>
                <Bar key={key} dataKey={key} name={title} fill={color} stackId="payments" maxBarSize={42} isAnimationActive={false} />)}
              {mode === 'interest' && <Line dataKey="running" stroke="#088572" strokeWidth={2.5} dot={rows.length === 1} isAnimationActive={false} />}
              {mode === 'balance' && <Area dataKey="closing" stroke="#3065ca" fill={'url(#' + gradient + ')'} strokeWidth={2.5} dot={rows.length === 1} isAnimationActive={false} />}
              {overlay && <Line dataKey="overlay" stroke="#a550bd" strokeDasharray="6 3" strokeWidth={2.5}
                dot={rows.length === 1} isAnimationActive={false} />}
              {mode === 'balance' && rows.filter(r => markers[r.period]).map(r =>
                <ReferenceDot key={r.period} r={4} x={r.period} y={r.closing} stroke="#fff" fill="#09897a" />)}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div className="li-key">
          {lines[mode].map(([key, title, color]) => <span key={key}><i style={{background:color}} />{title}</span>)}
          {overlay && <span><i style={{background:'#a550bd'}} />{recordName(overlay)}</span>}
          {mode === 'balance' && rows.some(r => markers[r.period]) && <span><i style={{background:'#09897a'}} />Loan ends</span>}
        </div>
        <p className="li-note">{mode === 'balance' ? 'Period-end principal. ' : ''}
          {interval === 'financialYears' ? 'April to March. ' : ''}
          {interval !== 'monthly' ? 'The first year starts today. ' : ''}
          Largest payment total in view · <strong>{money(peak.payment)}</strong> in {periodName(peak.period, interval)}.</p>
      </>}
  </section>
}

function Mix({ report, openLoan }) {
  const [group, setGroup] = useState('type')
  const data = [...(report.composition[group] || [])].sort((a,b) => b.value - a.value)
  const sum = data.every(r => r.value != null) ? data.reduce((s, r) => s + r.value, 0) : null
  return <section className="li-panel" id="sec-mix">
    <div className="li-flex"><h3>Principal mix</h3>
      <Choice inline label="Group by" options={categories} value={group} onChange={setGroup} />
    </div>
    <p className="li-note">{report.summary.plannedCount > 0 && 'Includes planned principal. '}Expand a group to inspect its records.</p>
    <div className="li-mix">
      {!data.length && <p className="li-empty">No breakdown available.</p>}
      {data.map(({ label, ids, value }, i) => <details key={label}>
        <summary>
          <span className="li-flex"><b>{label}</b><span>{money(value)} <small>{sum > 0 && value != null && percent(Math.round(value / sum * 1000) / 10)}</small></span></span>
          <span className="li-track"><i style={{ width: (sum > 0 ? 100 * value / sum : 0) + '%', background: ['#386ac9','#129681','#e6a442','#856bb8','#7893b8'][i%5] }} /></span>
        </summary>
        {ids.map(id => <button className="li-link" key={id} onClick={() => openLoan(id)}>
          {recordName(report.loans.find(l => l.id === id))} <ArrowUpRight size={14} /></button>)}
      </details>)}
    </div>
  </section>
}

function LoanCosts({ report, openLoan }) {
  const [sort, setSort] = useState('interest')
  const loans = [...report.loans].sort((a,b) => sort === 'closureDate'
    ? (a.closureDate || 'z').localeCompare(b.closureDate || 'z')
    : (b[sort] ?? -1) - (a[sort] ?? -1))
  const max = Math.max(...loans.map(l => l.interest || 0))
  return <section className="li-panel">
    <div className="li-flex"><h3>Loan costs &amp; completion</h3>
      <Choice label="Rank by" inline value={sort} onChange={setSort} options={[
        ['interest', 'Highest interest'], ['annualRate', 'Highest rate'], ['apr','Highest APR'], ['closureDate', 'First to end']]} />
    </div>
    <p className="li-note">Interest ahead is projected. APR is shown only when recorded. Open a loan for the full schedule.</p>
    <div className="li-loans">
      <div className="li-loan li-header">{['Loan', 'Nominal rate', 'APR', 'Interest paid', 'Interest ahead', 'Avg. / month', 'Projected end'].map(s => <span key={s}>{s}</span>)}</div>
      {loans.map(l => <button type="button" key={l.id} className="li-loan" onClick={() => openLoan(l.id)}>
        <span><b>{l.name || l.type}</b><small>{l.lender}{l.loanStatus === 'planned' && ' · Planned'}</small></span>
        <span data-label="Nominal rate">{percent(l.annualRate)}</span>
        <span data-label="APR">{percent(l.apr)}</span>
        <span data-label="Interest paid">{money(l.paidInterest)}</span>
        <span data-label="Interest ahead">{money(l.interest)}
          {max > 0 && l.interest != null && <span className="li-track"><i style={{ width: 100 * l.interest / max + '%' }} /></span>}</span>
        <span data-label="Avg. / month">{money(l.monthly)}</span>
        <span data-label="Projected end">{l.closureDate ? date(l.closureDate) : l.status === 'ok' ? 'No balance' : 'Check terms'}</span>
      </button>)}
    </div>
  </section>
}

function Milestones({ report, selected, inputs, openLoan }) {
  const complete = report.loans.filter(l => l.status === 'ok' && l.closureDate)
    .sort((a,b) => a.closureDate.localeCompare(b.closureDate))
  if (!complete.length) return null
  const records = new Map(selected.map(l => [l.id,l]))
  return <Fold title="Payoff timeline & large payments" count={complete.length}>
    <p>Ordered by estimated closure. The previous instalment shows how much cash a regular payment usually absorbs before the loan ends. One-off payments can differ.</p>
    {complete.map(l => {
      const loan = records.get(l.id)
      const goal = inputs.goals?.find(g => g.id === loan.goalId)
      return <div className="li-row" key={l.id}>
        <div className="li-flex">
          <button className="li-link" onClick={() => openLoan(l.id)}>{recordName(l)} <ArrowUpRight size={13}/></button>
          <b>{date(l.closureDate)}</b>
        </div>
        <Facts items={[
          ['Largest payment',money(l.peakPayment)],['Peak date',date(l.peakDate)],
          ['Final payment',money(l.finalPayment)],['Previous instalment',money(l.priorInstalment)],
          ['Payment frequency',loan.frequency || '—'],['Structure',loan.structure === 'emi' ? 'EMI' : loan.structure || '—'],
          ...(goal ? [['Linked goal',goal.name],['Borrowing for goal',money(loan.goalFunding)]] : []),
        ]} />
      </div>
    })}
  </Fold>
}

function download(report, rows, interval) {
  exportCsv('LifeMap-debt-' + report.today, [
    ['As of', report.today, 'INR', interval], ['Projection', ...Object.keys(report.summary).filter(k => typeof report.summary[k] !== 'object')],
    ['Selected loans', ...Object.values(report.summary).filter(v => typeof v !== 'object')], [],
    ['Loan', 'Type', 'Status', 'Lender', 'Nominal %', 'APR %', 'Principal', 'Recorded interest', 'Projected interest', 'Projected end', 'Final payment', 'Peak date', 'Peak payment', 'Notes'],
    ...report.loans.map(l => [l.name,l.type,l.loanStatus,l.lender,l.annualRate,l.apr,l.principal,l.paidInterest,l.interest,l.closureDate,l.finalPayment,l.peakDate,l.peakPayment,l.warnings?.join(' ')]),
    [], ['Period', 'Opening', 'Disbursed', 'Principal', 'Interest', 'Fees', 'Prepayment', 'Capitalised interest', 'Financed fees', 'Payments', 'Closing', 'Cumulative interest'],
    ...rows.map(r => [r.period,r.opening,r.disbursement,r.principal,r.interest,r.fees,r.prepayment,r.capitalised,r.financedFees,r.payment,r.closing,r.running]),
    [], ['Assumptions'], ...report.assumptions.map(a => [a]), ...report.warnings.map(a => [a]),
  ])
}

export default function Analytics({ loans, context, openLoan, focusId }) {
  const [scope, setScope] = useState(() => loans.find(l => l.id === focusId)?.status === 'planned' ? 'planned' : 'current')
  const [filters, setFilters] = useState(() => loans.some(l => l.id === focusId && ['current','planned'].includes(l.status)) ? { id: focusId } : {})
  const [completeOnly,setCompleteOnly] = useState(false)
  const [noFurtherDraws, setNoFurtherDraws] = useState(false)
  const focusedStatus = loans.find(l => l.id === focusId)?.status
  useEffect(() => {
    if (focusId && ['planned','current'].includes(focusedStatus)) {
      setCompleteOnly(false)
      setScope(focusedStatus)
      setFilters({ id:focusId })
    }
  }, [focusId,focusedStatus])
  const [interval, setInterval] = useState('annual')
  const [horizon, setHorizon] = useState(0)
  const pool = useMemo(() => loans.filter(l => ['current','planned'].includes(l.status)), [loans])
  const selected = useMemo(() => pool.filter(l => (scope === 'combined' || scope === l.status)
    && Object.entries(filters).every(([key, v]) => !v || nameOf(l,key) === v)), [pool, scope, filters])
  const inputs = useMemo(() => ({ ...context, noFurtherDraws, includePlanned: scope !== 'current' }), [context, scope, noFurtherDraws])
  const all = useMemo(() => analyse(selected,inputs),[selected,inputs])
  const projectable = all.loans.filter(l => l.status === 'ok').length
  const partial = completeOnly && !all.summary.complete && projectable > 0
  const report = useMemo(() => {
    if (!partial) return all
    const ids = new Set(all.loans.filter(l => l.status === 'ok').map(l => l.id))
    const result = analyse(selected.filter(l => ids.has(l.id)),inputs)
    result.warnings.push('Partial view. Only loans with repayment schedules are included.')
    return result
  },[partial,selected,all,inputs])
  const s = report.summary
  const rows = useMemo(() => {
    let running = 0
    const count = horizon ? horizon * (interval === 'monthly' ? 12 : 1) : undefined
    return report[interval].slice(0,count).map(r => ({...r, running: running = cash(running + r.interest + r.capitalised)}))
  }, [report, interval, horizon])
  const filtered = Object.values(filters).some(Boolean)
  const issues = report.loans.filter(l => l.warnings?.length || l.status !== 'ok')
  const filter = field => value => setFilters(prev => ({ ...prev, [field]:value }))
  const planned = pool.filter(l => l.status === 'planned').length
  return <div className="li-insights">
    <div className="li-flex">
      <Segments label="Loan scope" value={scope} onChange={v => { setScope(v); setFilters({}); setCompleteOnly(false) }} options={[
        ['current', 'Current'], ['planned', 'Planned'], ['combined', 'Combined']]} />
      <div className="li-flex li-inline">
        <span className="li-note"><CalendarDays size={14} /> {date(report.today)}</span>
        <button className="li-btn" disabled={!selected.length} onClick={() => download(report,rows,interval)}><Download size={15} /> Export CSV</button>
      </div>
    </div>
    <details className="li-filter" open={filtered || undefined}>
      <summary><SlidersHorizontal size={14} /> Filter loans · {selected.length} selected</summary>
      <div className="li-fields">
        {fields.map(([k,title]) => <Choice key={k} label={title} value={filters[k]} empty="All" onChange={filter(k)}
          options={[...new Set(pool.map(l => nameOf(l,k)))].sort()} />)}
        <Choice label="Loan" empty="All loans" value={filters.id} options={pool.map(l => [l.id,recordName(l)])} onChange={filter('id')} />
        <button className="li-link" onClick={() => {setFilters({});setCompleteOnly(false)}}>Reset filters</button>
      </div>
    </details>
    {selected.some(l => l.structure === 'revolving') && <label className="li-check">
      <input type="checkbox" checked={noFurtherDraws} onChange={e => setNoFurtherDraws(e.target.checked)} />
      Assume no further draws on revolving credit. Projections also require an intended payment.
    </label>}
    {!selected.length ? <p className="li-empty li-panel">{filtered ? 'No loans match these filters.' : 'There are no loans in this view. Add loans to the Register to begin.'}</p> :
      !report.loans.length ? <div className="li-empty li-panel"><Notes lines={report.warnings} /></div> :
      <>
        {all.loans.length !== selected.length && <p className="li-alert">Only INR loans are included in this analysis.</p>}
        {!all.summary.complete && projectable > 0 && <div className="li-flex li-alert">
          <span>{partial
            ? 'Showing only ' + projectable + ' of ' + selected.length + ' loans. All figures exclude loans without a schedule.'
            : 'Some loans lack a complete schedule. You can view a partial projection.'}</span>
          <button className="li-btn" onClick={() => setCompleteOnly(!completeOnly)}>
            {partial ? 'Show all selected loans' : 'Show ' + projectable + (projectable === 1 ? ' loan' : ' loans') + ' with schedules'}
          </button>
        </div>}
        <div className="li-kpis">
          {[
            [scope === 'planned' ? 'Planned principal' : 'Principal today', money(scope === 'planned' ? s.plannedPrincipal : s.principal), scope === 'planned' ? 'Future borrowing only' : s.activeCount + ' active · ' + planned + ' planned overall'],
            ['Monthly average', money(s.monthly), 'Next 12 months'],
            ['Interest ahead', money(s.interest), 'Over the remaining term'],
            ['Debt-free estimate', date(s.debtFreeDate), s.debtFreeAge != null ? 'Age ' + age(s.debtFreeAge) : 'If repayment terms hold'],
            ['Repayments / income', percent(s.repaymentToIncome), 'Next 12 months'],
          ].map(([title, value, label]) => <div key={title}><small>{title}</small><strong>{value}</strong><small>{label}</small></div>)}
        </div>
        {scope !== 'current' && <p className="li-note">Planned amounts are future borrowing. Current principal excludes them.</p>}
        {(filtered || partial || scope === 'planned') && <p className="li-note">Only selected loans are counted. Income, assets and expenses still refer to the whole plan.</p>}
        {(issues.length > 0 || report.warnings.length > (partial ? 1 : 0)) &&
          <Fold title={s.complete ? 'Review the inputs behind these estimates' : 'Some projections need more information'} count={issues.length} open={!s.complete}>
            {issues.map(l => <div className="li-row" key={l.id}>
              <button className="li-link" onClick={() => openLoan(l.id)}>{l.name}<ArrowUpRight size={14} /></button>
              <Notes lines={l.warnings} />
            </div>)}
            <Notes lines={report.warnings} />
          </Fold>}
        <div className="li-duo">
          <Projection {...{report,selected,inputs,interval,setInterval,rows,horizon,setHorizon}} />
          <Mix report={report} openLoan={openLoan} />
        </div>
        <div className="li-three">
          <section className="li-panel">
            <h3>Borrowing costs</h3>
            <Facts items={[['Weighted nominal rate',percent(s.weightedRate)],['Recorded interest paid',money(s.paidInterest)],
              ['Projected interest',money(s.interest)],['Fees ahead',money(s.fees)],['Remaining cost',money(s.cost)],
              ['Remaining payments',money(s.repayment)], ['Lifetime interest',money(s.lifetimeInterest)], ['Lifetime cost',money(s.lifetimeCost)]]} />
          </section>
          <section className="li-panel">
            <h3>Cash flow &amp; milestones</h3>
            <Facts items={[['Next 12 months',money(s.annual)],['Principal over 12 months',money(s.nextPrincipal)],
              ['Interest over 12 months',money(s.nextInterest)],['Monthly after debt',money(s.afterDebt)],
              ['After expenses, monthly',money(s.surplus)],['Liquid assets',money(context.liquidAssets)],
              ['Debt at retirement',money(s.debtAtRetirement)],['Retirement',date(s.retirementDate)]]} />
          </section>
          <section className="li-panel">
            <h3>Exposure today</h3>
            <Facts items={[['Outstanding incl. dues',money(s.outstanding)],['Debt / assets',percent(s.debtToAssets)],
              ['Secured',money(s.secured)],['Unsecured',money(s.unsecured)],['Floating rate',money(s.floating)],['Overdue',money(s.overdue)]]} />
          </section>
        </div>
        <LoanCosts report={report} openLoan={openLoan} />
        <Milestones {...{report,selected,inputs,openLoan}} />
        <Fold title="Credit use, collateral and net worth">
          <Facts items={[['Recorded assets',money(context.assetsValue)],['Net worth after selected liabilities',money(s.netWorth)],
            ...(scope !== 'current' ? [['Selected planned borrowing',money(s.plannedPrincipal)]] : [])]} />
          <h4>Your share</h4>
          <p className="li-note">These figures apply your loan allocations, contributions and plan exclusions. The overview above shows the full selected obligations.</p>
          <Facts items={[['Personal liabilities',money(s.personalOutstanding)],['Personal net worth',money(s.personalNetWorth)],
            ['Your payments over 12 months',money(s.personalAnnual)],['Your repayments / income',percent(s.personalRepaymentToIncome)]]} />
          {report.loans.map(l => <div className="li-row" key={l.id}>
            <button className="li-link" onClick={() => openLoan(l.id)}>{l.name}<ArrowUpRight size={14} /></button>
            <Facts items={[['Loan / collateral',percent(l.ltv)],['Credit utilisation',percent(l.utilisation)],['Debt at retirement',money(l.debtAtRetirement)]]} />
          </div>)}
        </Fold>
        <Fold title="Data sources & assumptions">
          <p>Loan Register and LifeMap profile as of {date(report.today)}. A dash indicates an unavailable or inapplicable value. Figures are in INR. Lifetime estimates add recorded history to the projection. Missing transactions can understate these totals. The ratios describe this plan and do not establish lending eligibility.</p>
          <Notes lines={[...report.assumptions, ...report.loans.flatMap(l => l.assumptions || [])]} />
        </Fold>
      </>}
  </div>
}
