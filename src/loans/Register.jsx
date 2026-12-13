import { createElement, useMemo, useState } from 'react'
import {
  Search,
  ArrowUpDown,
  SlidersHorizontal,
  Download,
  ListFilter,
  Check,
  X,
  Pencil,
  ChevronRight,
  Paperclip,
  Plus,
  ArrowUp,
  ArrowDown,
  Bookmark,
  RotateCcw,
} from 'lucide-react'
import { money, date, exportCsv } from './insights'
import { project } from '../../shared/finance'

const quick = [
  'name',
  'lender',
  'borrower',
  'balance',
  'annualRate',
  'instalment',
  'frequency',
  'closureDate',
]
const headings = {
  name: 'Loan name & type',
  lender: 'Lender',
  borrower: 'Borrower',
  balance: 'Outstanding',
  annualRate: 'Rate p.a.',
  instalment: 'Instalment',
  frequency: 'Frequency',
  closureDate: 'Est. closure',
  nextDue: 'Next due',
  overdue: 'Overdue',
  tenure: 'Months left',
  apr: 'APR',
  interest: 'Future interest',
  fees: 'Future fees',
  entity: 'Entity',
  jointNames: 'Co-borrowers',
  allocation: 'Share',
  pledged: 'Collateral',
  ltv: 'LTV',
  goal: 'Goal',
  monthly: 'Monthly equivalent',
  debtAtRetirement: 'At retirement',
  documentCount: 'Documents',
  verification: 'Source',
  asOf: 'Balance date',
  startDate: 'Starts',
  closedDate: 'Closed',
  type: 'Type',
  status: 'Status',
}
const views = {
  'Quick view': quick,
  Repayment: ['name', 'nextDue', 'instalment', 'frequency', 'overdue', 'tenure', 'closureDate'],
  'Borrowing cost': ['name', 'lender', 'annualRate', 'apr', 'interest', 'fees'],
  Ownership: ['name', 'borrower', 'entity', 'jointNames', 'allocation', 'balance'],
  Collateral: ['name', 'lender', 'pledged', 'balance', 'ltv'],
  'Financial planning': ['name', 'goal', 'balance', 'monthly', 'debtAtRetirement', 'closureDate'],
  Documentation: ['name', 'lender', 'documentCount', 'verification', 'asOf'],
  'Planned loans': ['name', 'lender', 'startDate', 'balance', 'instalment', 'annualRate', 'closureDate'],
  'Closed loans': ['name', 'lender', 'borrower', 'closedDate', 'documentCount'],
}
const defaults = {
  view: 'Quick view',
  cols: quick,
  scope: 'current',
  sort: 'name',
  reverse: false,
  group: '',
  query: '',
  filter: '',
  value: '',
}
const currency = [
  'balance',
  'instalment',
  'overdue',
  'interest',
  'fees',
  'pledged',
  'monthly',
  'debtAtRetirement',
]
const rates = ['annualRate', 'ltv', 'apr', 'allocation']
const statuses = ['current', 'planned', 'closed', 'cancelled', 'archive']
const editable = ['lender', 'borrower', 'balance', 'annualRate', 'instalment']
function format(k, v) {
  if (v == null || v === '') return '—'
  if (currency.includes(k)) return money(v)
  if (rates.includes(k)) return Number(v).toFixed(2) + '%'
  if (['nextDue', 'asOf', 'closureDate', 'startDate', 'closedDate'].includes(k)) return date(v)
  return String(v)
}
function Flag({ l, documentsEnabled }) {
  const text = l.archived
    ? 'Archived'
    : l.overdue > 0
      ? 'Overdue'
      : l.status !== 'current'
        ? l.status
        : l.incomplete
          ? 'Incomplete'
          : !l.verified
            ? 'Estimate'
            : ''
  return (
    <>
      {text && <span className={'lr-flag ' + text.toLowerCase()}>{text}</span>}
      {documentsEnabled === true && l.documentCount > 0 && <Paperclip size={12} aria-label="Has documents" />}
    </>
  )
}
function buildRows(all, snapshot, context) {
  const projections = new Map(snapshot.loans.map((p) => [p.id, p]))
  return all.map((l) => {
    const p = projections.get(l.id) ?? (!l.archived && l.status === 'planned' ? project(l, context) : null)
    return {
      ...l,
      closureDate: p?.closureDate,
      interest: p?.interest,
      fees: p?.fees,
      monthly: p?.monthly,
      ltv: p?.ltv,
      debtAtRetirement: p?.debtAtRetirement,
      incomplete: ['incomplete', 'unsupported', 'insufficient'].includes(p?.status) || l.balance == null,
      verification: l.verified ? 'Verified' : 'Unverified',
      jointNames: l.participants
        ?.filter((v) => v.role === 'co-borrower')
        .map((v) => v.name)
        .join(', '),
      pledged: l.collateral?.some((v) => v.value != null && !v.released)
        ? l.collateral.reduce((a, v) => a + (v.released ? 0 : (v.value ?? 0)), 0)
        : null,
      goal: context.goals.find((g) => g.id == l.goalId)?.name,
    }
  })
}
const propsForSort = [
  'name',
  'type',
  'lender',
  'borrower',
  'balance',
  'annualRate',
  'instalment',
  'frequency',
  'closureDate',
  'nextDue',
  'overdue',
]
function validConfig(c) {
  return (
    c &&
    Array.isArray(c.cols) &&
    c.cols[0] === 'name' &&
    c.cols.length <= 8 &&
    c.cols.every((k) => Object.hasOwn(headings, k)) &&
    statuses.includes(c.scope)
  )
}
export default function Register({
  all,
  snapshot,
  context,
  openLoan,
  preferences,
  savePrefs,
  api,
  notify,
  refresh,
  add,
  documentsEnabled,
}) {
  const saved = Array.isArray(preferences?.views) ? preferences.views.filter(validConfig) : []
  const [config, setConfig] = useState(
    () => saved.find((c) => c.label === preferences?.preferred) ?? defaults,
  )
  const [panel, setPanel] = useState(''),
    [label, setLabel] = useState(''),
    [edit, setEdit] = useState(null),
    [error, setError] = useState(''),
    [saving, setSaving] = useState(false)
  const [landing, setLanding] = useState(preferences?.landing || 'Register')
  const [windowDays, setWindowDays] = useState(preferences?.windowDays || '7')
  const noticeWindow = preferences?.windowDays ?? '7'
  const noticeLimit = Date.parse(context.today) + Number(noticeWindow) * 86400000
  const { scope, sort, reverse, group, query, filter, value } = config
  // Restrict the displayed and exported columns without rewriting saved preferences.
  const canShow = (key) => documentsEnabled === true || key !== 'documentCount'
  const cols = config.cols.filter(canShow)
  const columnOptions = [...cols, ...Object.keys(headings).filter((k) => canShow(k) && !cols.includes(k))]
  const presets = Object.keys(views).filter((v) => documentsEnabled === true || v !== 'Documentation')
  const view = presets.includes(config.view) ? config.view : 'Custom'
  const summary = snapshot.summary
  const rows = useMemo(() => buildRows(all, snapshot, context), [all, snapshot, context])
  const active = rows.filter((l) => (scope === 'archive' ? l.archived : !l.archived && l.status === scope))
  const filtered = active.filter(
    (l) =>
      (!filter || !value || String(l[filter]) === value) &&
      [l.name, l.type, l.borrower, l.lender, l.tags].some((v) =>
        String(v ?? '')
          .toLowerCase()
          .includes(query.toLowerCase()),
      ),
  )
  const compare = (a, b) =>
    String(a ?? '').localeCompare(String(b ?? ''), 'en-IN', { numeric: true, sensitivity: 'base' })
  const sorted = filtered.sort(
    (a, b) =>
      (group && compare(a[group], b[group])) ||
      (reverse ? -1 : 1) *
        (typeof a[sort] === 'number' && typeof b[sort] === 'number'
          ? a[sort] - b[sort]
          : compare(a[sort], b[sort])),
  )
  const groups = Object.groupBy(sorted, (l) => (group ? l[group] || 'Unspecified' : 'All'))
  const update = (changes) => {
    setConfig((prev) => ({ ...prev, ...changes, label: undefined }))
    setEdit(null)
  }
  const toggle = (p) => setPanel(panel === p ? '' : p)
  const save = async (fn) => {
    setSaving(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }
  function choose(name) {
    const found = saved.find((v) => 'saved-' + v.label === name)
    if (found) {
      setConfig(found)
      return
    }
    update({
      view: name,
      cols: views[name],
      scope: name === 'Planned loans' ? 'planned' : name === 'Closed loans' ? 'closed' : 'current',
      filter: '',
      value: '',
    })
  }
  const store = (data) =>
    save(async () => {
      await savePrefs(data)
      setPanel('')
      setLabel('')
    })
  const saveView = () => {
    const name = label.trim()
    if (!name) return
    const views = [...saved.filter((v) => v.label !== name), { ...config, label: name }]
    store({ views, preferred: name, landing, windowDays })
    setConfig({ ...config, label: name })
  }
  const rearrange = (k, delta) => {
    const copy = cols.slice(),
      i = copy.indexOf(k)
    copy.splice(i, 1)
    copy.splice(i + delta, 0, k)
    update({ cols: copy, view: 'Custom' })
  }
  const quickSave = () =>
    save(async () => {
      const { id, key, raw, version } = edit
      const loan = await api('/loans/' + id)
      if (loan.version !== version) throw new Error('This loan changed. Refresh to edit it.')
      const value =
        currency.includes(key) || key === 'annualRate'
          ? raw.trim()
            ? Number(raw.replaceAll(',', ''))
            : null
          : raw
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Enter a number.')
      const unverified = key==='balance' && value!==loan.balance ? {verified:false,verifiedAt:null} : {}
      await api('/loans/' + id, 'PUT', { ...loan, ...unverified, [key]: value })
      await refresh()
      setEdit(null)
      notify('Loan updated')
    })
  const tools = [
    ['Filter', ListFilter],
    ['Sort & group', ArrowUpDown],
    ['Columns', SlidersHorizontal],
    ['Saved views', Bookmark],
  ]
  const pending = rows.filter(
    (l) =>
      l.status === 'planned' &&
      !l.archived &&
      (l.startDate
        ? l.startDate <= context.today
        : l.plannedYear && l.plannedYear <= Number(context.today.slice(0, 4))),
  )
  const numeric = (k) => currency.includes(k) || rates.includes(k)
  const total = (key) =>
    sorted.length && sorted.every((l) => Number.isFinite(l[key]))
      ? money(sorted.reduce((n, l) => n + l[key], 0))
      : '—'
  const cell = (l, k) => {
    const val = format(k, l[k])
    if (k === 'name')
      return (
        <button
          className="lr-name"
          onClick={(e) => {
            e.stopPropagation()
            openLoan(l.id)
          }}
        >
          <strong>{l.name || 'Unnamed loan'}</strong>
          <span>
            {l.type || 'Type missing'} <Flag l={l} documentsEnabled={documentsEnabled} />
          </span>
        </button>
      )
    if (edit?.id === l.id && edit.key === k)
      return (
        <form
          className="lr-inline"
          onClick={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault()
            quickSave()
          }}
        >
          <input
            aria-label={'Edit ' + headings[k]}
            autoFocus
            value={edit.raw}
            onChange={(e) => setEdit({ ...edit, raw: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEdit(null)
            }}
          />
          <button aria-label="Save cell" disabled={saving}>
            <Check size={16} />
          </button>
          <button type="button" aria-label="Cancel" onClick={() => setEdit(null)}>
            <X size={15} />
          </button>
        </form>
      )
    if (editable.includes(k) && !l.archived && ['current', 'planned'].includes(l.status))
      return (
        <button
          className="lr-cell"
          title={'Edit ' + headings[k]}
          onClick={(e) => {
            e.stopPropagation()
            setEdit({ id: l.id, key: k, raw: String(l[k] ?? ''), version: l.version })
          }}
        >
          {val}
          <Pencil size={11} />
        </button>
      )
    return val
  }
  return (
    <section className="lr-register" aria-label="Loan register">
      <div className="lr-strip">
        {[
          ['Outstanding liabilities', money(summary.outstanding)],
          ['Monthly equivalent', money(summary.monthly)],
          ['Active loans', String(summary.activeCount)],
          ['Planned borrowing', money(summary.plannedPrincipal)],
        ].map(([label, v]) => (
          <div key={label}>
            <span>{label}</span>
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      {rows.filter(l=>!l.archived && l.status!=='cancelled' && l.reminderDue && Date.parse(l.reminderDue)<=noticeLimit)
        .map(l=><button key={'reminder-'+l.id} className="lr-callout" onClick={()=>openLoan(l.id,'reminders')}>
          Reminder · {l.name} · {date(l.reminderDue)} <ChevronRight size={15}/>
        </button>)}
      {pending.map((l) => (
        <button key={l.id} className="lr-callout" onClick={() => openLoan(l.id)}>
          Did you take out {l.name}? Review, confirm or defer this loan <ChevronRight size={15} />
        </button>
      ))}
      <div className="lr-surface">
        <div className="lr-scopes">
          {statuses.map((s) => (
            <button
              key={s}
              aria-pressed={scope === s}
              onClick={() => update({ scope: s, filter: '', value: '', view: 'Quick view', cols: quick })}
            >
              {s}{' '}
              <span>
                {rows.filter((l) => (s === 'archive' ? l.archived : !l.archived && l.status === s)).length}
              </span>
            </button>
          ))}
        </div>
        <div className="lr-tools">
          <label className="lr-search">
            <Search size={15} />
            <input
              aria-label="Search loans"
              placeholder="Search loans"
              value={query}
              onChange={(e) => update({ query: e.target.value })}
            />
          </label>
          <select
            aria-label="Register view"
            value={config.label ? 'saved-' + config.label : view}
            onChange={(e) => choose(e.target.value)}
          >
            {presets.map((v) => (
              <option key={v}>{v}</option>
            ))}
            {!config.label && view === 'Custom' && <option>Custom</option>}
            {saved.map((v) => (
              <option key={v.label} value={'saved-' + v.label}>
                {v.label}
              </option>
            ))}
          </select>
          {tools.map(([key, Icon]) => (
            <button
              className="lr-btn"
              key={key}
              title={key}
              aria-label={key}
              aria-expanded={panel === key}
              onClick={() => toggle(key)}
            >
              {createElement(Icon, { size: 15 })}
              <span>
                {key}
                {key === 'Filter' && filter && value ? ' •' : ''}
              </span>
            </button>
          ))}
          <button
            className="lr-icon"
            aria-label="Reset register"
            title="Reset register"
            onClick={() => {
              setConfig(defaults)
              setEdit(null)
              setPanel('')
              setError('')
            }}
          >
            <RotateCcw size={15} />
          </button>
          <button
            className="lr-icon"
            aria-label="Export CSV"
            title="Export CSV"
            onClick={() =>
              exportCsv('LifeMap-' + scope, [
                cols.map((k) => headings[k]),
                ...sorted.map((l) => cols.map((k) => l[k])),
              ])
            }
          >
            <Download size={16} />
          </button>
        </div>
        {panel && (
          <div className="lr-options">
            {panel === 'Filter' && (
              <>
                <label>
                  Filter by{' '}
                  <select value={filter} onChange={(e) => update({ filter: e.target.value, value: '' })}>
                    <option value="">Any property</option>
                    {['lender', 'borrower', 'type', 'frequency', 'verification', 'entity'].map((k) => (
                      <option key={k} value={k}>
                        {headings[k]}
                      </option>
                    ))}
                  </select>
                </label>
                {filter && (
                  <select
                    aria-label="Filter value"
                    value={value}
                    onChange={(e) => update({ value: e.target.value })}
                  >
                    <option value="">All</option>
                    {[...new Set(active.map((l) => l[filter]).filter(Boolean))].map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                )}
              </>
            )}
            {panel === 'Sort & group' && (
              <>
                <label>
                  Sort{' '}
                  <select value={sort} onChange={(e) => update({ sort: e.target.value })}>
                    {propsForSort.map((k) => (
                      <option key={k} value={k}>
                        {headings[k]}
                      </option>
                    ))}
                  </select>
                </label>
                <button className="lr-btn" onClick={() => update({ reverse: !reverse })}>
                  {reverse ? 'Descending' : 'Ascending'}
                </button>
                <label>
                  Group by{' '}
                  <select value={group} onChange={(e) => update({ group: e.target.value })}>
                    <option value="">None</option>
                    {['type', 'lender', 'borrower', 'status', 'entity'].map((k) => (
                      <option key={k} value={k}>
                        {headings[k]}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {panel === 'Columns' && (
              <>
                <small>Up to eight columns</small>
                {columnOptions.map((k, i) => (
                  <span key={k}>
                    <label>
                      <input
                        type="checkbox"
                        checked={cols.includes(k)}
                        disabled={k === 'name' || (!cols.includes(k) && cols.length >= 8)}
                        onChange={() =>
                          update({
                            cols: cols.includes(k) ? cols.filter((c) => k !== c) : [...cols, k],
                            view: 'Custom',
                          })
                        }
                      />
                      {headings[k]}
                    </label>
                    {i > 1 && i < cols.length && (
                      <button aria-label={'Move ' + headings[k] + ' left'} onClick={() => rearrange(k, -1)}>
                        <ArrowUp size={13} />
                      </button>
                    )}
                    {i >= 1 && i < cols.length - 1 && (
                      <button aria-label={'Move ' + headings[k] + ' right'} onClick={() => rearrange(k, 1)}>
                        <ArrowDown size={13} />
                      </button>
                    )}
                  </span>
                ))}
              </>
            )}
            {panel === 'Saved views' && (
              <>
                <input
                  aria-label="View name"
                  placeholder="Name this view"
                  maxLength={50}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                />
                <label>
                  Open Loans on{' '}
                  <select value={landing} onChange={(e) => setLanding(e.target.value)}>
                    {['Register', 'Analytics', 'Improvement'].map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                </label>
                <label>Show reminders
                  <select aria-label="Show reminders" value={windowDays} onChange={e=>setWindowDays(e.target.value)}>
                    <option value="off">Off</option><option value="0">When due</option>
                    <option value="7">7 days ahead</option><option value="30">30 days ahead</option>
                  </select>
                </label>
                <button className="lr-btn" disabled={saving} onClick={()=>store({landing,windowDays})}>Save preferences</button>
                <button className="lr-btn primary" disabled={!label.trim() || saving} onClick={saveView}>
                  Save as default
                </button>
                <button
                  className="lr-btn"
                  onClick={() => {
                    setConfig(defaults)
                    setLanding('Register')
                    setWindowDays('7')
                    store({ landing: 'Register', preferred: null, windowDays:'7' })
                  }}
                >
                  Restore defaults
                </button>
                {config.label && (
                  <button
                    className="lr-btn"
                    onClick={() => {
                      store({ views: saved.filter((v) => v.label !== config.label), preferred: null })
                      setConfig(defaults)
                    }}
                  >
                    Remove view
                  </button>
                )}
              </>
            )}
          </div>
        )}
        {error && (
          <p className="lr-error" role="alert">
            {error}
          </p>
        )}
        {sorted.length === 0 ? (
          <div className="lr-empty">
            <strong>{active.length ? 'No matching loans' : 'No records in this view'}</strong>
            {['current', 'planned'].includes(scope) && !active.length && (
              <button className="lr-btn" onClick={() => add(scope)}>
                <Plus size={15} />
                Add {scope} loan
              </button>
            )}
          </div>
        ) : (
          <>
            <table className="lr-grid">
              <thead>
                <tr>
                  {cols.map((k) => (
                    <th
                      key={k}
                      className={numeric(k) ? 'num' : ''}
                      aria-sort={sort === k ? (reverse ? 'descending' : 'ascending') : undefined}
                    >
                      <button onClick={() => update({ sort: k, reverse: k === sort && !reverse })}>
                        {k === 'balance' && scope === 'planned' ? 'Planned amount' : headings[k]}
                        {sort === k ? (reverse ? ' ↓' : ' ↑') : ''}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              {Object.entries(groups).map(([name, list]) => (
                <tbody key={name}>
                  {group && (
                    <tr className="lr-group">
                      <th colSpan={cols.length}>
                        {name} · {list.length}
                      </th>
                    </tr>
                  )}
                  {list.map((l) => (
                    <tr key={l.id} onClick={() => openLoan(l.id)}>
                      {cols.map((k) => (
                        <td key={k} className={(numeric(k) ? 'num ' : '') + k}>
                          {cell(l, k)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              ))}
              <tfoot>
                <tr>
                  {cols.map((k) => (
                    <td key={k} className={numeric(k) ? 'num' : ''}>
                      {k === 'name'
                        ? sorted.length + ' ' + (sorted.length === 1 ? 'loan' : 'loans')
                        : ['balance', 'monthly', 'interest', 'fees', 'overdue'].includes(k) &&
                            scope !== 'archive'
                          ? total(k)
                          : ''}
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
            <div className="lr-list">
              {Object.entries(groups).map(([key, list]) => (
                <div key={key}>
                  {group && <strong>{key}</strong>}
                  {list.map((l) => (
                    <button className="lr-mobile" key={l.id} onClick={() => openLoan(l.id)}>
                      <b>{l.name}</b>
                      <span className="lr-tags">
                        <Flag l={l} documentsEnabled={documentsEnabled} />
                      </span>
                      <ChevronRight size={16} />
                      <small>{[l.lender, l.type].filter(Boolean).join(' · ')}</small>
                      <strong>{money(l.balance)}</strong>
                      <span>
                        {money(l.instalment)} {l.frequency} · {format('annualRate', l.annualRate)} p.a.
                      </span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      <p className="lr-note">
        Current totals exclude planned borrowing. Monthly equivalent averages projected payments over the next
        12 months. A dash means the value is unavailable.
      </p>
    </section>
  )
}
