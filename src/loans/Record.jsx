import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Expand, Minimize2, Plus, Trash2, X } from 'lucide-react'
import {
  sections,
  classifications,
  links,
  numericKinds,
  tabs,
  validateLoan,
  revolving,
} from '../../shared/loanFields'
import { project } from '../../shared/finance/index.js'
import { date, money, exportCsv, percent } from './insights'
import Documents from './Documents'

const allTypes = Object.values(classifications).flat()
const documentsTab = 4
const sectionNotes = {
  'Ownership & allocation':
    'Shares describe your planning allocation. Portfolio totals show the full recorded debt. A guarantor is not counted as a borrower.',
  'Recorded payments':
    'Enter actual principal, interest and any extra principal separately. History does not reduce the entered statement balance a second time. Update that balance and its date in Overview.',
  Disbursements: 'Past draws are already part of the balance. Future draws affect the projection.',
  Reminders: 'Open reminders appear in the register. Set the notice period under Saved views. No email or phone alerts are sent.',
  'Fees & charges': 'Record each occurrence separately. Flag charges already financed in the balance.',
  'LifeMap connections':
    'Link an existing expense only if it already represents this instalment. Otherwise the register maintains a repayment entry when the terms support one.',
  'Credit facility':
    'Utilised credit is the outstanding balance. Minimum due is separate from a regular instalment.',
}
function display(v) {
  return String(v)
    .replace(/^./, (c) => c.toUpperCase())
    .replace(/^Emi$/, 'EMI')
}
function Amount({ value, change, label }) {
  const [draft, setDraft] = useState(null)
  const n = value == null ? '' : value.toLocaleString('en-IN', { maximumFractionDigits: 2 })
  return (
    <input
      aria-label={label}
      type="text"
      inputMode="decimal"
      value={draft ?? n}
      onBlur={() => setDraft(null)}
      onChange={(e) => {
        const raw = e.target.value.replaceAll(',', '').replace('₹', '').trim()
        if (!/^\d{0,13}(\.\d{0,2})?$/.test(raw)) return
        const index = e.target.selectionStart
        const after = e.target.value.slice(index).replaceAll(',', '').length
        const [whole, part] = raw.split('.')
        const grouped =
          (whole ? Number(whole).toLocaleString('en-IN') : '') + (part == null ? '' : '.' + part)
        setDraft(grouped)
        change(raw && raw !== '.' ? Number(raw) : null)
        const input = e.target
        requestAnimationFrame(() => {
          if (document.activeElement === input)
            input.setSelectionRange(grouped.length - after, grouped.length - after)
        })
      }}
    />
  )
}
function Input({ spec, record, update, context, loan }) {
  const { key, kind } = spec
  const label = key === 'balance' && loan.status === 'planned' ? 'Expected borrowing' : spec.label
  const value = record[key] ?? '',
    change = (v) => update(key, v)
  const base = { value, 'aria-label': label, onChange: (e) => change(e.target.value || null) }
  let input
  if (kind === 'money') input = <Amount {...{ value: record[key], change, label }} />
  else if (kind === 'note') input = <textarea {...base} rows={3} />
  else if (kind === 'boolean')
    input = (
      <select
        {...base}
        value={String(value)}
        onChange={(e) => change(e.target.value === '' ? null : e.target.value === 'true')}
      >
        <option value="">Unknown</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    )
  else if (links.includes(kind))
    input = (
      <select {...base}>
        <option value="">No link</option>
        {context[kind].map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
    )
  else if (Array.isArray(kind))
    input = (
      <select {...base}>
        <option value="">Unspecified</option>
        {kind.map((v) => (
          <option key={v} value={v}>
            {display(v)}
          </option>
        ))}
      </select>
    )
  else if (numericKinds.includes(kind))
    input = (
      <input
        {...base}
        type="number"
        step="any"
        inputMode="decimal"
        onChange={(e) => change(e.target.value === '' ? null : e.target.valueAsNumber)}
      />
    )
  else
    input = (
      <input
        {...base}
        type={kind === 'date' ? 'date' : 'text'}
        maxLength={kind === 'suffix' ? 4 : 255}
        inputMode={kind === 'suffix' ? 'numeric' : undefined}
        list={kind === 'loanType' ? 'loan-types' : undefined}
      />
    )
  return (
    <label className={'lr-field ' + kindName(kind)} data-field={key}>
      <span>
        {label}
        {kind === 'money' ? ' ₹' : ''}
      </span>
      {input}
    </label>
  )
}
const kindName = (k) => (Array.isArray(k) ? 'choice' : k)
function editorTab(field) {
  return sections.find((s) => s.rows === field || s.fields.some((f) => f.key === field))?.tab ?? 0
}
function FormGroup({ s, loan, context, set, initial }) {
  const rows = s.rows,
    list = loan[rows] || []
  const [open, setOpen] = useState(
    !!(
      s === sections[0] ||
      (s.rows && list.length > 0) ||
      (initial && (rows === initial || s.fields.some((f) => f.key === initial)))
    ),
  )
  const visible = s.fields.filter((f) => !f.when || f.when(loan))
  const fields = (item, idx) => (
    <div className="lr-fields">
      {visible.map((f) => (
        <Input
          key={f.key}
          spec={f}
          record={item}
          context={context}
          loan={loan}
          update={(key, v) =>
            rows
              ? set(
                  rows,
                  list.map((r, i) => (i === idx ? { ...r, [key]: v } : r)),
                )
              : set(key, v)
          }
        />
      ))}
    </div>
  )
  return (
    <details className="lr-section" open={!!open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {s.title}
        {rows && <small> {list.length}</small>}
      </summary>
      {open && (
        <>
          {sectionNotes[s.title] && <p className="lr-note">{sectionNotes[s.title]}</p>}
          {rows ? (
            <>
              {list.map((r, i) => (
                <div key={i} className="lr-child">
                  {fields(r, i)}
                  <button
                    className="lr-icon"
                    aria-label={'Remove entry ' + (i + 1)}
                    onClick={() =>
                      set(
                        rows,
                        list.filter((_, j) => i !== j),
                      )
                    }
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
              <button className="lr-btn" onClick={() => set(rows, [...list, {}])}>
                <Plus size={15} />
                Add entry
              </button>
            </>
          ) : (
            fields(loan)
          )}
        </>
      )}
    </details>
  )
}
function Details({ loan, p, tab, context }) {
  const [limit, setLimit] = useState(20)
  const goal = context.goals.find((g) => g.id == loan.goalId)
  const asset = context.assets.find((a) => a.id == loan.assetId)
  const events = (loan.payments || []).slice().sort((a, b) => b.date?.localeCompare(a.date))
  const paid = events.reduce(
    (s, r) => s + (r.principal || 0) + (r.prepayment || 0) + (r.interest || 0) + (r.fees || 0),
    0,
  )
  const cols = [
    'date',
    'opening',
    'disbursement',
    'instalment',
    'principal',
    'interest',
    'capitalised',
    'prepayment',
    'fees',
    'financedFees',
    'payment',
    'closing',
  ]
  const items =
    tab === 2
      ? [
          ['Principal paid', money(p.paidPrincipal)],
          ['Interest paid', money(p.paidInterest)],
          ['Extra principal', money(p.paidPrepayments)],
          ['Payments logged', events.length],
          ['Recorded total', money(events.length ? paid : null)],
          ['Last payment', date(events[0]?.date)],
          ['Last amount', money(p.lastPaymentAmount)],
          ['Principal repaid', percent(p.principalRepaidPct)],
          ['Term elapsed', percent(p.tenureCompletedPct)],
          ['Payments left', p.instalmentsRemaining ?? '—'],
        ]
      : [
          ['Monthly equivalent', money(p.monthly)],
          ['Annual equivalent', money(p.annual)],
          ['Interest ahead', money(p.interest)],
          ['Projected repayments', money(p.repayment)],
          ['Future fees', money(p.fees)],
          ['Lifetime interest', money(p.lifetimeInterest)],
          ['Lifetime cost', money(p.lifetimeCost)],
          ['Next 12m principal', money(p.nextPrincipal)],
          ['Next 12m interest', money(p.nextInterest)],
          ['Debt at retirement', money(p.debtAtRetirement)],
          ['Principal remaining', percent(p.principalRemainingPct)],
          ['Credit used', percent(p.utilisation)],
          ['Original LTV', percent(p.originalLtv)],
          ['LTV', percent(p.ltv)],
          ['Margin shortfall', money(p.marginShortfall)],
          [
            'Instalment / income',
            percent(
              context.annualIncome > 0 && p.annual != null ? (100 * p.annual) / context.annualIncome : null,
            ),
          ],
          [
            'Undisbursed',
            money(
              loan.sanctioned != null && loan.disbursed != null ? loan.sanctioned - loan.disbursed : null,
            ),
          ],
          [
            'Available limit',
            money(loan.creditLimit != null && loan.balance != null ? loan.creditLimit - loan.balance : null),
          ],
        ]
  if (tab === 3 && goal)
    items.push(
      ['Goal cost', money(goal.amount)],
      [
        'Your contribution',
        money(goal.amount != null && loan.goalFunding != null ? goal.amount - loan.goalFunding : null),
      ],
    )
  if (tab === 3 && asset)
    items.push([
      'Asset equity · this loan',
      money(asset.value != null && loan.balance != null ? asset.value - loan.balance : null),
    ])
  return (
    <div className="lr-details">
      <h3>{tab === 2 ? 'Recorded payments' : 'Loan estimates'}</h3>
      <div className="lr-facts">
        {items.map(([k, v]) => (
          <div key={k}>
            {k}
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      {tab === 2 && p.schedule.length > 0 && (
        <details className="lr-section">
          <summary>Projected schedule · {p.schedule.length} periods</summary>
          <button
            className="lr-btn"
            onClick={() => exportCsv('Repayments', [cols, ...p.schedule.map((r) => cols.map((k) => r[k]))])}
          >
            Download full CSV
          </button>
          {p.schedule.slice(0, limit).map((row, i) => (
            <details className="lr-payment" key={i}>
              <summary>
                {date(row.date)} · {money(row.payment)} · {money(row.closing)} left
              </summary>
              <div className="lr-facts">
                {cols.slice(1).map((k) => (
                  <div key={k}>
                    {display(k)}
                    <strong>{money(row[k])}</strong>
                  </div>
                ))}
              </div>
            </details>
          ))}
          {limit < p.schedule.length && (
            <button className="lr-btn" onClick={() => setLimit(limit + 30)}>
              Show more dates
            </button>
          )}
        </details>
      )}
      {[...p.warnings, ...p.assumptions].map((s, i) => (
        <p className="lr-note" key={i}>
          {s}
        </p>
      ))}
    </div>
  )
}
export default function Record({ initial, dismiss, navigate, api, context, refresh, notify, documentsEnabled }) {
  const ref = useRef(null),
    loaded = useRef(false)
  const [requestId] = useState(() => (initial.id ? undefined : crypto.randomUUID()))
  const [loan, setLoan] = useState(initial.id ? null : { name: '', currency: 'INR', status: initial.status })
  const [selectedTab, setTab] = useState(editorTab(initial.field)),
    [expanded, expand] = useState(false)
  // Keep the section IDs used by the field definitions and both navigation controls.
  const visibleTabs = [...tabs.entries()].filter(([id]) => documentsEnabled === true || id !== documentsTab)
  const tab = selectedTab === documentsTab && documentsEnabled !== true ? 0 : selectedTab
  const [dirty, mark] = useState(false),
    [error, fail] = useState(''),
    [busy, setBusy] = useState(false)
  const [closure, setClosure] = useState(context.today)
  const projection = useMemo(() => loan && project(loan, context), [loan, context])
  useEffect(() => {
    const el = ref.current,
      previous = document.body.style.overflow
    el.showModal()
    document.body.style.overflow = 'hidden'
    return () => {
      el.close()
      document.body.style.overflow = previous
    }
  }, [])
  useEffect(() => {
    let active = true
    if (initial.id)
      api('/loans/' + initial.id)
        .then((data) => {
          if (active) setLoan(data)
        })
        .catch((e) => {
          if (active) fail(e.message)
        })
    return () => {
      active = false
    }
  }, [initial, api])
  useEffect(() => {
    if (!loan || loaded.current) return
    loaded.current = true
    const key = initial.field || (!initial.id ? 'name' : null)
    if (key)
      ref.current?.querySelector('[data-field="' + CSS.escape(key) + '"] :is(input,select,textarea)')?.focus()
  }, [loan, initial])
  const leave = () => !busy && (!dirty || window.confirm('Discard unsaved loan changes?'))
  const set = (k, v) => {
    mark(true)
    setLoan((prev) => {
      const next = { ...prev, [k]: v }
      if (k === 'balance' && v !== prev.balance && prev.verified) {
        next.verified = false
        next.verifiedAt = null
      }
      if (k === 'type') {
        const group = Object.keys(classifications).find((c) => classifications[c].includes(v))
        if (group) next.category = group
        if (revolving({ type: v })) next.structure = 'revolving'
        else if (prev.structure === 'revolving' && revolving({ type: prev.type })) next.structure = null
      }
      return next
    })
  }
  const save = async (patch = {}, question) => {
    if (busy || (question && !window.confirm(question))) return
    setBusy(true)
    fail('')
    try {
      const draft = { ...loan, ...patch }
      const payload = { ...validateLoan(draft), version: loan.version, confirm: patch.confirm, requestId }
      await api(loan.id ? '/loans/' + loan.id : '/loans', loan.id ? 'PUT' : 'POST', payload)
      await refresh()
      notify('Loan saved')
      dismiss()
    } catch (e) {
      fail(e.message)
    } finally {
      setBusy(false)
    }
  }
  const switchTab = (i) => {
    setTab(i)
    ref.current.querySelector('.lr-content').scrollTop = 0
  }
  return (
    <dialog
      ref={ref}
      className={'lr-dialog' + (expanded ? ' full' : '')}
      aria-label="Loan record"
      onCancel={(e) => {
        e.preventDefault()
        if (leave()) dismiss()
      }}
    >
      <header>
        <div className="lr-title">
          <h2>{loan?.name || (!initial.id ? 'Add loan' : 'Loan details')}</h2>
          <button
            className="lr-icon lr-expand"
            aria-label={expanded ? 'Side panel' : 'Full page'}
            onClick={() => expand(!expanded)}
          >
            {expanded ? <Minimize2 size={18} /> : <Expand size={18} />}
          </button>
          <button
            className="lr-icon"
            aria-label="Close details"
            onClick={() => {
              if (leave()) dismiss()
            }}
          >
            <X size={19} />
          </button>
        </div>
        {loan && (
          <>
            <div className="lr-line">
              {[loan.type, loan.lender, display(loan.status), loan.archived ? 'Archived' : null]
                .filter(Boolean)
                .join(' · ')}
            </div>
            <div className="lr-facts">
              {[
                [loan.status === 'planned' ? 'Planned amount' : loan.status==='closed' ? 'Last recorded balance' : 'Principal', money(loan.balance)],
                ['Annual rate', percent(loan.annualRate)],
                ['Payment · ' + (loan.frequency || '—'), money(loan.instalment)],
                [loan.status==='closed'?'Closed on':'Est. closure', date(loan.closedDate||projection.closureDate)],
              ].map(([k, v]) => (
                <div key={k}>
                  {k}
                  <strong>{v}</strong>
                </div>
              ))}
            </div>
            <nav className="lr-record-tabs">
              {visibleTabs.map(([i, s]) => (
                <button key={s} aria-pressed={i === tab} onClick={() => switchTab(i)}>
                  {s}
                </button>
              ))}
            </nav>
            <select
              className="lr-tab-select"
              aria-label="Record section"
              value={tab}
              onChange={(e) => switchTab(+e.target.value)}
            >
              {visibleTabs.map(([i, s]) => (
                <option key={s} value={i}>
                  {s}
                </option>
              ))}
            </select>
          </>
        )}
      </header>
      <div className="lr-content">
        {!loan && !error && <p role="status">Loading…</p>}
        {loan && (
          <>
            {tab === 0 && (
              <>
                {!loan.id && (
                  <div className="lr-choice">
                    {['current', 'planned'].map((s) => (
                      <button key={s} aria-pressed={s === loan.status} onClick={() => set('status', s)}>
                        {display(s)} loan
                      </button>
                    ))}
                  </div>
                )}
                {loan.legacyRate != null && loan.annualRate == null && (
                  <p className="lr-callout">
                    Saved rate {loan.legacyRate} has unclear units. Confirm the annual percentage before
                    projecting.
                  </p>
                )}
                {loan.plannedYear && !loan.startDate && (
                  <p className="lr-note">
                    Originally planned for {loan.plannedYear}. Enter a date to calculate repayments.
                  </p>
                )}
                {(loan.id || loan.balance != null) && projection.warnings.length > 0 && (
                  <p className="lr-callout">
                    {projection.status === 'ok' ? projection.warnings[0] : projection.warnings.at(-1)}
                  </p>
                )}
                <datalist id="loan-types">
                  {allTypes.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </datalist>
              </>
            )}
            {tab === documentsTab ? (
              loan.id && !loan.archived ? (
                <Documents id={loan.id} api={api} refresh={refresh} />
              ) : (
                <p>Save or restore this loan to manage its documents.</p>
              )
            ) : (
              <fieldset disabled={loan.archived || busy}>
                {sections
                  .filter((s) => s.tab === tab && (!s.when || s.when(loan)))
                  .map((s) => (
                    <FormGroup
                      key={s.title}
                      s={s}
                      loan={loan}
                      set={set}
                      context={context}
                      initial={initial.field}
                    />
                  ))}
              </fieldset>
            )}
            {[2, 3].includes(tab) && <Details {...{ loan, context, tab, p: projection }} />}
            {tab === 3 && loan.id && (
              <div className="lr-buttons">
                {['Analytics', 'Improvement'].map((s) => (
                  <button
                    className="lr-btn"
                    key={s}
                    onClick={() => {
                      if (leave()) navigate(s)
                    }}
                  >
                    {s}
                    <ArrowRight size={14} />
                  </button>
                ))}
              </div>
            )}
            {tab === 5 && (
              <>
                <details className="lr-section">
                  <summary>Balance history</summary>
                  {loan.balanceHistory?.length ? (
                    loan.balanceHistory.map((h) => (
                      <p className="lr-note" key={h.version}>
                        {date(h.asOf || h.recordedAt)} · {money(h.balance)} · {h.source || 'Source unknown'} ·{' '}
                        {h.verified ? 'Verified' : 'Unverified'} · v{h.version}
                      </p>
                    ))
                  ) : (
                    <p className="lr-note">No dated snapshots yet.</p>
                  )}
                </details>
                <h3>Activity</h3>
                <p className="lr-note">
                  Created {date(loan.createdAt)} · Updated {date(loan.updatedAt)}
                  {loan.activity?.[0] && ' by '+loan.activity[0].role+' #'+loan.activity[0].actorId}
                  {loan.closedDate ? ' · Closed ' + date(loan.closedDate) : ''}
                </p>
                {loan.activity?.length ? (
                  loan.activity.map((a, i) => (
                    <p className="lr-note" key={i}>
                      {date(a.at)} · {a.role} · {a.action} {a.fields?.join(', ')}
                    </p>
                  ))
                ) : (
                  <p className="lr-note">No changes logged yet.</p>
                )}
              </>
            )}
            {tab === 0 && loan.id && !loan.archived && (
              <details
                className="lr-section"
                open={loan.status === 'planned' && !!loan.startDate && loan.startDate <= context.today}
              >
                <summary>Manage loan</summary>
                <div className="lr-buttons">
                  {loan.status === 'planned' && (
                    <>
                      <button
                        className="lr-btn"
                        onClick={() =>
                          save(
                            { status: 'current', confirm: true },
                            'Confirm that this borrowing was actually taken? This adds a current liability.',
                          )
                        }
                      >
                        Confirm borrowing
                      </button>
                      <button
                        className="lr-btn"
                        onClick={() => save({ status: 'cancelled' }, 'Cancel this borrowing plan?')}
                      >
                        Cancel borrowing
                      </button>
                      <p className="lr-note">To defer, change the expected date and save.</p>
                    </>
                  )}
                  {loan.status === 'current' && (
                    <>
                      <label>
                        Closed on{' '}
                        <input
                          type="date"
                          value={closure}
                          max={context.today}
                          onChange={(e) => setClosure(e.target.value)}
                        />
                      </label>
                      <button
                        className="lr-btn"
                        onClick={() =>
                          save(
                            { status: 'closed', closedDate: closure },
                            'Mark fully repaid? This removes the loan from current obligations.',
                          )
                        }
                      >
                        Mark repaid
                      </button>
                    </>
                  )}
                  {['closed', 'cancelled'].includes(loan.status) && (
                    <button
                      className="lr-btn"
                      onClick={() =>
                        save(
                          { status: loan.status === 'closed' ? 'current' : 'planned' },
                          'Reopen this loan? Check the balance first.',
                        )
                      }
                    >
                      Reopen loan
                    </button>
                  )}
                  <button
                    className="lr-btn"
                    onClick={() =>
                      save(
                        { archived: true },
                        'Remove this record from the plan? You can restore it from Archive.',
                      )
                    }
                  >
                    Move to archive
                  </button>
                </div>
              </details>
            )}
          </>
        )}
      </div>
      {error && (
        <p className="lr-error" role="alert">
          {error}
        </p>
      )}
      {loan && (
        <footer>
          <span>
            {busy ? 'Saving…' : dirty ? 'Unsaved changes' : loan.id ? 'Saved' : 'Only the name is required'}
          </span>
          <button
            className="lr-btn"
            onClick={() => {
              if (leave()) dismiss()
            }}
          >
            Cancel
          </button>
          {loan.archived ? (
            <button className="lr-btn primary" onClick={() => save({ archived: false })} disabled={busy}>
              Restore
            </button>
          ) : (
            <button className="lr-btn primary" disabled={busy || !dirty} onClick={() => save()}>
              Save loan
            </button>
          )}
        </footer>
      )}
    </dialog>
  )
}
