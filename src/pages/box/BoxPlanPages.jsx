import React, { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { usePlan } from '../../contexts/planStore'
import { amt, inr, pct, sipMonthly, monthlyOf, COLORS, thisYear } from '../../lib/boxFormat'
import { assetGroupName, ASSET_GROUPS, GOAL_TYPES, LOAN_TYPES, FREQS, EXPENSE_TYPES } from '../../lib/boxNav'
import { goalPayments, loanSchedule, nextYearPaid, paidAtAge, unclearRate } from '../../lib/planEngine'
import { frequencyName, yearlyEmi } from '../../../shared/finance/planLoan.js'
import { percentInput, RATE_HELP } from '../../../shared/finance/rates.js'
import { Head, Kpis, Empty, Modal, Field, LineChart, Donut } from '../../components/box/BoxBits'
import BoxIcon from '../../components/box/BoxIcons'
import AssetTotals from '../../components/box/AssetTotals'
import { RateNote, RateSure } from '../../components/box/RateCheck'

const rateText = (v, planRate) => (v == null ? `${pct(planRate, 2)} (plan)` : pct(v, 2))
/** Reads the percent box of a form. Undefined, after telling the person, when it cannot be saved. */
function readRate(text, limits) {
  const n = percentInput(text, limits)
  if (!Number.isNaN(n)) return n
  toast.error(limits?.min === 0 ? 'Enter the yearly rate as a percentage from 0 to 100, with up to two decimals. For half a percent, enter 0.5.' : RATE_HELP)
  return undefined
}
function useSignGate() {
  const { owned, canWrite, loadError } = usePlan()
  const navigate = useNavigate()
  return (fn) => {
    if (!owned) {
      navigate('?signin=1')
      return
    }
    if (!canWrite) {
      toast.error(loadError || 'Plan is still loading. Nothing was saved.')
      return
    }
    fn()
  }
}

function AdvisorModal({ topic, onClose }) {
  const [text, setText] = useState(topic || '')
  return (
    <Modal
      title="Talk to my advisor"
      onClose={onClose}
      foot={(
        <>
          <span className="sp" />
          <button type="button" className="btn" onClick={onClose}>Close</button>
        </>
      )}
    >
      <p className="muted" style={{ marginTop: 0 }}>A verified advisor email is not available on this account, so LifeMap cannot send this question. Your note stays on this screen only.</p>
      <div className="f">
        <label htmlFor="am">What would you like to ask?</label>
        <textarea id="am" rows={4} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
    </Modal>
  )
}

export function FpPage({ tab }) {
  const { S, engine, position, years, hasAge, owned, saveRow, data, view } = usePlan()
  const gate = useSignGate()
  const navigate = useNavigate()
  const [edit, setEdit] = useState(false)
  const [advisor, setAdvisor] = useState(false)
  const [moneyMode, setMoneyMode] = useState('real')
  const [form, setForm] = useState({ age: '', workTill: '', lifeTo: '' })

  const th = (position.salary || 0) / 12
  const left = th - (position.outgo || 0) / 12
  const averaged = position.emiUneven ? ' · 12-month average' : ''
  const optTxt = !hasAge ? 'Add your age' : (engine?.opt ? `Age ${engine.opt.age}` : `Not before ${S.workTill || '–'}`)
  const atWorkW = engine ? engine.real(engine.atWork.W, engine.atWork.y) : 0
  const atWorkNeed = engine ? engine.real(engine.atWork.need, engine.atWork.y) : 0

  const kpis = [
    { label: 'Take-home a month', value: owned ? inr(th) : '–', sub: 'from Work Assets' },
    { label: 'Left to save a month', value: owned ? inr(left) : '–', sub: th ? `${pct((left / th) * 100)} of take-home${averaged || ' · from Expenses'}` : 'from Expenses', cls: left > 0 ? '' : 'warn' },
    { label: 'Work optional from', value: optTxt, sub: 'savings could cover the rest of life', cls: 'hl' },
    { label: hasAge ? `Savings at ${S.workTill}` : 'Savings at work end', value: engine ? amt(atWorkW) : '–', sub: engine ? `needed: ${amt(atWorkNeed)} · today’s money` : 'complete your profile' },
  ]

  if (tab === 'years') {
    return (
      <>
        <Head
          title="Year by year"
          sub="Every year of the plan – income, spending, goals and savings. Future rupees, as the plan calculates them."
          acts={<button type="button" className="btn" onClick={() => {
            const header = 'Year,Age,Work income,Spending + EMIs,Goals paid,Savings,Needed\n'
            const body = years.map((r) => [r.y, r.age, Math.round(r.inc), Math.round(r.sp), Math.round(r.go), Math.round(r.W), Math.round(r.need)].join(',')).join('\n')
            const a = document.createElement('a')
            a.href = URL.createObjectURL(new Blob([header + body], { type: 'text/csv' }))
            a.download = 'lifemap_year_by_year.csv'
            a.click()
          }}><BoxIcon name="down" />Export CSV</button>}
        />
        <Kpis items={kpis} />
        <div className="body">
          <div className="card fill">
            {!years.length ? <Empty>Sign in and add your age to see the year-by-year plan.</Empty> : (
              <div className="tw">
                <table className="t">
                  <thead>
                    <tr>
                      <th>Year</th><th>Age</th><th className="num">Work income</th><th className="num">Spending + EMIs</th>
                      <th className="num">Goals paid</th><th className="num">Savings at year end</th>
                      <th className="num">Needed to stop work</th><th className="num">Savings in today’s money</th>
                    </tr>
                  </thead>
                  <tbody>
                    {years.map((r) => (
                      <tr key={r.y}>
                        <td>{r.y}</td><td>{r.age}</td>
                        <td className="num">{amt(r.inc)}</td>
                        <td className="num">{amt(r.sp)}</td>
                        <td className="num">{r.go ? amt(r.go) : <span className="muted">–</span>}</td>
                        <td className="num"><b>{amt(r.W)}</b></td>
                        <td className="num">{amt(r.need)}</td>
                        <td className="num">{amt(r.realW)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </>
    )
  }

  const ages = years.map((r) => r.age)
  const conv = (v, t) => (moneyMode === 'real' && engine ? engine.real(v, t) : v)

  return (
    <>
      <Head title="Am I on track for financial freedom?" sub="Your whole plan in one picture: what you save, what goals take out, and when work becomes a choice." />
      <Kpis items={kpis} />
      <div className="body" style={{ gridTemplateColumns: 'minmax(0,1fr) 310px' }}>
        <div className="card fill">
          <div className="ch">
            <div>
              <h3>Your savings over your life</h3>
              <p className="sub">{moneyMode === 'real' ? 'In today’s money – so ₹1 lakh means what ₹1 lakh buys today.' : 'In future rupees – the actual amounts in each year.'}</p>
            </div>
            <div className="r">
              {view === 'advisor' ? (
                <div className="seg">
                  <button type="button" className={moneyMode === 'real' ? 'on' : ''} onClick={() => setMoneyMode('real')}>Today’s money</button>
                  <button type="button" className={moneyMode === 'nom' ? 'on' : ''} onClick={() => setMoneyMode('nom')}>Future rupees</button>
                </div>
              ) : null}
            </div>
          </div>
          {!engine ? <Empty>{owned ? 'Add your age on Your profile to draw this chart.' : 'Sign in to see your freedom plan.'}</Empty> : (
            <LineChart
              ages={ages}
              xFmt={(age) => `Age ${age}`}
              series={[
                { name: 'Savings', color: '#2A9D8F', area: true, op: 0.22, v: years.map((r, i) => Math.max(0, conv(r.W, i))) },
                { name: 'Needed to stop working', type: 'line', color: '#D64545', dash: true, w: 2, v: years.map((r, i) => conv(r.need, i)) },
              ]}
              markers={[
                ...(data.goals?.ROWS || []).map((g) => ({
                  x: g.at,
                  label: `${String(g.name || 'Goal').split(' – ')[0]} ${thisYear() + g.yrs}`,
                  color: '#E9A23B',
                  tc: '#7A5200',
                })),
                S.workTill ? { x: S.workTill, label: `Work stops · ${S.workTill}`, color: '#5F6B7A' } : null,
                engine.opt ? { x: engine.opt.age, label: `Work optional · ${engine.opt.age}`, color: '#2A9D8F' } : null,
              ].filter(Boolean)}
              points={[
                years[0] ? { x: S.age, y: Math.max(0, conv(years[0].W, 0)), label: `${amt(Math.max(0, conv(years[0].W, 0)))} today`, anchor: 'start' } : null,
                engine.atWork ? { x: engine.atWork.age, y: Math.max(0, moneyMode === 'real' ? atWorkW : engine.atWork.W), label: `${amt(Math.max(0, moneyMode === 'real' ? atWorkW : engine.atWork.W))} at ${S.workTill}`, anchor: 'end' } : null,
              ].filter(Boolean)}
            />
          )}
          <div className="legend">
            <span><i style={{ background: '#2A9D8F' }} />Your savings and investments</span>
            <span style={{ color: '#D64545' }}><i className="dash" /><span style={{ color: '#3B475C' }}>Needed to stop working that year</span></span>
            <span><i style={{ background: '#E9A23B' }} />Goal paid</span>
          </div>
        </div>
        <div className="card fill">
          <div className="ch">
            <h3>About you</h3>
            <div className="r">
              <button type="button" className="btn sm" onClick={() => gate(() => {
                setForm({ age: S.age || '', workTill: S.workTill || '', lifeTo: S.lifeTo || '' })
                setEdit(S)
              })}>Change</button>
            </div>
          </div>
          <div className="dl">
            <div>Age</div><div>{hasAge ? S.age : 'Not set'} {hasAge ? <span className="tag grey">from your profile</span> : null}</div>
            <div>Working till</div><div>{hasAge ? (S.workTill || '–') : '–'}</div>
            <div>Plan till</div><div>{hasAge ? (S.lifeTo || '–') : '–'}</div>
            <div>Your savings grow</div><div>{owned && hasAge && S.gRet != null ? `${pct(S.gRet, 2)} a year` : '–'}</div>
            <div>Prices rise</div><div>{owned && hasAge && S.gInf != null ? `${pct(S.gInf, 2)} a year` : '–'}</div>
          </div>
          {engine?.endless.length ? <p className="note" data-endless style={{ margin: '4px 0 0' }}><b>{engine.endless.map((l) => l.name).join(', ')}</b> would not be repaid within this plan at the saved EMI, so its payments run to the end.</p> : null}
          <p className="note" style={{ margin: '4px 0 10px' }}>Rates come from your saved growth assumptions. <button type="button" className="link adv-only" onClick={() => navigate('/growth-assumptions')}>Edit rates</button></p>
          <div className={`callout ${engine?.opt && engine.opt.age <= S.workTill ? 'green' : 'amber'}`} style={{ marginTop: 'auto' }}>
            {engine?.opt
              ? <><b>Work becomes a choice at {engine.opt.age}.</b> From then, your savings could pay for your spending until {S.lifeTo}, if you keep to this plan.</>
              : <><b>{hasAge ? 'Not yet on track.' : 'Add your details.'}</b> {hasAge ? `At ${S.workTill} your savings would not cover your spending till ${S.lifeTo}.` : 'Sign in and complete Your profile to run the plan.'}</>}
          </div>
          <div style={{ marginTop: 10 }}>
            <button type="button" className="btn" onClick={() => setAdvisor(true)}><BoxIcon name="msg" />Talk to my advisor</button>
          </div>
        </div>
      </div>
      {edit ? (
        <Modal title="About you" onClose={() => setEdit(false)} foot={(
          <>
            <span className="sp" />
            <button type="button" className="btn" onClick={() => setEdit(false)}>Cancel</button>
            <button type="button" className="btn pri" onClick={async () => {
              const age = Number(form.age)
              const workTill = Number(form.workTill)
              const lifeTo = Number(form.lifeTo)
              if (!(age >= 18 && age <= 90) || !(workTill > age) || !(lifeTo > workTill && lifeTo <= 105)) {
                toast.error('Check age, working till and plan till')
                return
              }
              const ok = await saveRow('about', edit, { age, workTill, lifeTo })
              if (ok) { toast.success('Profile updated'); setEdit(false) }
            }}>Save</button>
          </>
        )}
        >
          <div className="fgrid">
            <Field label="Age"><input type="number" value={form.age} onChange={(e) => setForm({ ...form, age: e.target.value })} /></Field>
            <Field label="Working till age"><input type="number" value={form.workTill} onChange={(e) => setForm({ ...form, workTill: e.target.value })} /></Field>
            <Field label="Plan till age" full hint="Life expectancy used for the plan"><input type="number" value={form.lifeTo} onChange={(e) => setForm({ ...form, lifeTo: e.target.value })} /></Field>
          </div>
        </Modal>
      ) : null}
      {advisor ? <AdvisorModal topic="I'd like to talk about my financial freedom plan" onClose={() => setAdvisor(false)} /> : null}
    </>
  )
}

const PURPOSES = ['Personal', 'Emergency', 'Investment', 'Retirement']

function assetValueAt(row, years, planRet) {
  const ret = Number(row.ret ?? planRet ?? 0) / 100
  let v = Number(row.val) || 0
  const sip = sipMonthly(row.sip, row.freq)
  for (let y = 0; y < years; y++) {
    v = v * (1 + ret) + sip * 12
  }
  return v
}

export function AssetsPage({ tab }) {
  const { data, saveRow, removeRow, S, owned } = usePlan()
  const gate = useSignGate()
  const all = useMemo(() => data.assets?.ROWS || [], [data.assets])
  // An asset with a later start date is a plan, not something owned today. It stays on the list and out of today's figures.
  const rows = useMemo(() => all.filter((r) => !r.planned), [all])
  const [invOnly, setInvOnly] = useState(false)
  const [years, setYears] = useState(10)
  const [home, setHome] = useState(false)
  const [q, setQ] = useState('')
  const [modal, setModal] = useState(null)
  const tot = rows.reduce((s, r) => s + (Number(r.val) || 0), 0)
  const inv = rows.filter((r) => r.tag !== 'Personal').reduce((s, r) => s + (Number(r.val) || 0), 0)
  const sip = rows.reduce((s, r) => s + sipMonthly(r.sip, r.freq), 0)
  const linked = rows.reduce((s, r) => {
    const pctLinked = Math.min(100, (r.earmarks || []).reduce((a, e) => a + (Number(e.pct) || 0), 0))
    return s + (Number(r.val) || 0) * pctLinked / 100
  }, 0)
  const kpis = [
    { label: 'Total assets', value: owned ? amt(tot) : '–', sub: 'everything, including your home' },
    { label: 'Investable assets', value: owned ? amt(inv) : '–', sub: 'home & personal items left out', cls: 'hl' },
    { label: 'Adding each month', value: owned ? inr(sip) : '–', sub: 'SIPs and regular investments' },
    { label: 'Set aside for goals', value: owned ? amt(linked) : '–', sub: `${pct(inv ? linked / inv * 100 : 0)} of investable assets` },
  ]

  const done = (ok) => { if (ok) { toast.success('Saved'); setModal(null) } }
  const saveModal = async (form) => done(await saveRow('assets', modal.id ? modal : null, form))
  const remove = async (row) => done(await removeRow('assets', row))

  const grouped = useMemo(() => {
    const list = rows.filter((r) => !invOnly || r.tag !== 'Personal')
    const map = {}
    list.forEach((r) => {
      const name = assetGroupName(r.cat, r.tag)
      map[name] = (map[name] || 0) + (Number(r.val) || 0)
    })
    return Object.entries(map).map(([name, v], i) => ({ name, v, color: COLORS[i % COLORS.length] })).sort((a, b) => b.v - a.v)
  }, [rows, invOnly])

  const tags = [...new Set([...PURPOSES, ...all.map((r) => r.tag)])].filter(Boolean)
  const purposes = tags.map((p, i) => ({
    p,
    v: rows.filter((r) => (r.tag || 'Investment') === p).reduce((s, r) => s + (Number(r.val) || 0), 0),
    c: ['#8A97A8', '#E9A23B', '#2F6FDE', '#7C5CD6'][i] || COLORS[i % COLORS.length],
  }))
  const PT = purposes.reduce((s, x) => s + x.v, 0) || 1

  if (tab === 'grow') {
    const seriesRows = rows.filter((r) => home || r.tag !== 'Personal')
    const ages = Array.from({ length: years + 1 }, (_, i) => (S.age || 0) + i)
    const series = seriesRows.map((r, i) => ({
      name: r.name,
      color: COLORS[i % COLORS.length],
      v: ages.map((_, y) => assetValueAt(r, y, S.gRet)),
    }))
    const end = seriesRows.reduce((s, r) => s + assetValueAt(r, years, S.gRet), 0)
    return (
      <>
        <Head title="How it grows" sub="What your assets could be worth later, at the rates set for each type." />
        <div className="body" style={{ gridTemplateRows: 'minmax(0,1fr) auto' }}>
          <div className="card fill">
            <div className="ch">
              <div>
                <h3>{home ? 'Everything' : 'Investable assets'}: {amt(seriesRows.reduce((s, r) => s + (Number(r.val) || 0), 0))} today → {amt(end)} in {thisYear() + years}</h3>
                <p className="sub">{sip ? `${inr(sip)} a month going in` : 'No monthly SIPs entered'}</p>
              </div>
              <div className="r">
                <div className="seg">
                  <button type="button" className={!home ? 'on' : ''} onClick={() => setHome(false)}>Investable only</button>
                  <button type="button" className={home ? 'on' : ''} onClick={() => setHome(true)}>Include home & personal</button>
                </div>
                <div className="seg">
                  {[10, 20, 30].map((y) => (
                    <button key={y} type="button" className={years === y ? 'on' : ''} onClick={() => setYears(y)}>{y} yrs</button>
                  ))}
                </div>
              </div>
            </div>
            {!seriesRows.length ? <Empty>No assets to project yet.</Empty> : <LineChart ages={ages} series={series} />}
            <div className="legend">{seriesRows.map((r, i) => <span key={r.id || r.name}><i style={{ background: COLORS[i % COLORS.length] }} />{r.name} <b>{amt(assetValueAt(r, years, S.gRet))}</b></span>)}</div>
            <div className="note">Each colour is one asset. Growth uses that holding’s saved expected return and SIP.{all.length > rows.length ? ' Assets that start in a later year are left out, because they will be bought with this money.' : ''}</div>
          </div>
          <Kpis items={[
            { label: `Everything together in ${thisYear() + years}`, value: amt(end), sub: 'using saved returns' },
          ]} />
        </div>
      </>
    )
  }

  if (tab === 'list') {
    const vis = all.filter((r) => !q || String(r.name).toLowerCase().includes(q.toLowerCase()))
    return (
      <>
        <Head title="My assets" sub="Every holding in one register." acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add asset</button>} />
        <Kpis items={kpis} />
        <AssetTotals />
        <RateNote rows={all} nameOf={(r) => r.name} confirm />
        <div className="body">
          <div className="card fill">
            <div className="toolbar">
              <input className="inp" placeholder="Search asset…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 200 }} />
            </div>
            {!vis.length ? <Empty>No assets yet. Add one to start the register.</Empty> : (
              <div className="tw">
                <table className="t">
                  <thead><tr><th>Name</th><th>Type</th><th>Purpose</th><th className="num">Value</th><th className="num">SIP</th><th className="num">Return</th><th>Actions</th></tr></thead>
                  <tbody>
                    {vis.map((r) => (
                      <tr key={r.id}>
                        <td className="nm">{r.name}{r.planned ? <span className="ss">Planned from {String(r.start).slice(0, 4)}, not counted today</span> : null}</td>
                        <td>{r.cat}</td>
                        <td>{r.tag}</td>
                        <td className="num">{amt(r.val)}</td>
                        <td className="num">{r.sip ? inr(r.sip) : '–'}</td>
                        <td className="num">{rateText(r.ret, S.gRet)}</td>
                        <td>
                          <button type="button" className="link" onClick={() => gate(() => setModal(r))}>Edit</button>
                          <button type="button" className="link red" onClick={() => gate(() => remove(r))}>Remove</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
        {modal ? <AssetModal row={modal.id ? modal : null} tags={tags} planRet={S.gRet} onClose={() => setModal(null)} onSave={saveModal} /> : null}
      </>
    )
  }

  return (
    <>
      <Head title="What I own" sub="Everything you own, and how much of it can actually pay for your goals." acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add asset</button>} />
      <Kpis items={kpis} />
      <AssetTotals />
      <div className="body" style={{ gridTemplateColumns: 'minmax(0,1.25fr) minmax(0,1fr)' }}>
        <div className="card fill">
          <div className="ch">
            <h3>By type of asset</h3>
            <div className="r">
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, fontWeight: 600 }}>
                <input type="checkbox" checked={invOnly} onChange={(e) => setInvOnly(e.target.checked)} /> Show investable assets only
              </label>
            </div>
          </div>
          {!grouped.length ? <Empty>No assets yet.</Empty> : (
            <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(150px,1fr) 1.2fr', gap: 16, alignItems: 'center' }}>
              <Donut items={grouped} center={{ big: amt(grouped.reduce((s, i) => s + i.v, 0)), small: invOnly ? 'investable' : 'total assets' }} />
              <div>
                {grouped.map((i) => (
                  <div className="check" key={i.name}>
                    <i className="dot" style={{ background: i.color, borderRadius: 3 }} />
                    <span style={{ flex: 1 }}>{i.name}</span>
                    <b>{amt(i.v)}</b>
                    <span className="muted" style={{ width: 44, textAlign: 'right' }}>{pct(i.v / (grouped.reduce((s, x) => s + x.v, 0) || 1) * 100)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="card fill">
          <div className="ch"><h3>By purpose</h3><span className="sub">What each asset is for</span></div>
          <div className="bar" style={{ height: 14 }}>{purposes.map((x) => <i key={x.p} style={{ width: `${x.v / PT * 100}%`, background: x.c }} />)}</div>
          <div style={{ marginTop: 8, flex: 1, overflow: 'auto' }}>
            {purposes.map((x) => (
              <div className="check" key={x.p}>
                <i className="dot" style={{ background: x.c, borderRadius: 3 }} />
                <span style={{ flex: 1 }}><b>{x.p}</b></span>
                <b>{amt(x.v)}</b>
                <span className="muted" style={{ width: 44, textAlign: 'right' }}>{pct(x.v / PT * 100)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
      {modal ? <AssetModal row={modal.id ? modal : null} tags={tags} planRet={S.gRet} onClose={() => setModal(null)} onSave={saveModal} /> : null}
    </>
  )
}

function AssetModal({ row, tags = PURPOSES, planRet, onClose, onSave }) {
  const [step, setStep] = useState(row ? 1 : 0)
  const [form, setForm] = useState({
    name: row?.name || '',
    cat: row?.cat || '',
    tag: row?.tag || 'Investment',
    val: row?.val || '',
    sip: row?.sip || '',
    freq: row?.freq || 'Monthly',
    ret: row?.ret ?? '',
    sure: false,
    guar: row?.guar || false,
    earmarks: row?.earmarks || [],
    notes: row?.notes || '',
  })
  const setAside = form.earmarks.reduce((s, e) => s + (Number(e.pct) || 0), 0)
  return (
    <Modal title={row ? 'Edit asset' : 'Add asset'} onClose={onClose} foot={step === 0 ? null : (
      <>
        <span className="sp" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn pri" onClick={() => {
          if (!form.name || !(Number(form.val) >= 0)) { toast.error('Enter a name and value'); return }
          const ret = readRate(form.ret)
          if (ret === undefined) return
          const earmarks = form.earmarks.map((e) => ({ ...e, pct: Number(e.pct) || 0 }))
          if (JSON.stringify(earmarks) !== JSON.stringify(row?.earmarks || []) && (setAside > 100 || earmarks.some((e) => e.pct < 0))) { toast.error('Set aside no more than 100% of this asset for goals'); return }
          onSave({ ...form, val: Number(form.val) || 0, sip: Number(form.sip) || 0, ret, earmarks })
        }}>Save</button>
      </>
    )}
    >
      {step === 0 ? (
        <>
          <p className="stepq">What kind of asset is it?</p>
          <div className="tiles">
            {ASSET_GROUPS.map((g) => (
              <button key={g.id} type="button" className="tile" onClick={() => { setForm({ ...form, cat: g.cats[0], tag: g.id === 'personal' ? 'Personal' : form.tag }); setStep(1) }}>
                <b>{g.n}</b>
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="fgrid">
          <Field label="Name" full><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Type"><input value={form.cat} onChange={(e) => setForm({ ...form, cat: e.target.value })} /></Field>
          <Field label="Purpose">
            <select value={form.tag} onChange={(e) => setForm({ ...form, tag: e.target.value })}>
              {tags.map((p) => <option key={p}>{p}</option>)}
            </select>
          </Field>
          <Field label="Current value"><input type="number" value={form.val} onChange={(e) => setForm({ ...form, val: e.target.value })} /></Field>
          <Field label="SIP amount"><input type="number" value={form.sip} onChange={(e) => setForm({ ...form, sip: e.target.value })} /></Field>
          <Field label="SIP frequency">
            <select value={form.freq} onChange={(e) => setForm({ ...form, freq: e.target.value })}>{FREQS.map((f) => <option key={f}>{f}</option>)}</select>
          </Field>
          <Field label="Expected return %" hint={`Leave blank to use your plan’s ${pct(planRet, 2)}`}><input type="number" step="any" value={form.ret} onChange={(e) => setForm({ ...form, ret: e.target.value, sure: false })} /></Field>
          <RateSure row={row} rate={form.ret} sure={form.sure} onChange={(sure) => setForm({ ...form, sure })} />
          {row?.inc > 0 ? (
            <label className="full" style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, fontWeight: 600 }}>
              <input type="checkbox" style={{ width: 20, height: 20, flex: 'none' }} checked={form.guar} onChange={(e) => setForm({ ...form, guar: e.target.checked })} /> The {inr(row.inc)} yearly payout is guaranteed, even after this money runs out
            </label>
          ) : null}
          {form.earmarks.map((mark, i) => (
            <Field key={mark.id} label={`Set aside for ${mark.name || 'a goal'} %`} hint={i === form.earmarks.length - 1 ? `${pct(setAside, 2)} of this asset is set aside${setAside > 100 ? '. It cannot be more than 100%.' : ''}` : ''}>
              <input type="number" step="any" min="0" max="100" value={mark.pct} onChange={(e) => setForm({ ...form, earmarks: form.earmarks.map((x, k) => (k === i ? { ...x, pct: e.target.value } : x)) })} />
            </Field>
          ))}
          <Field label="Notes" full><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
        </div>
      )}
    </Modal>
  )
}

export function WorkPage({ tab }) {
  const { data, saveRow, removeRow, S, owned, engine, position } = usePlan()
  const gate = useSignGate()
  const navigate = useNavigate()
  const rows = data.work?.ROWS || []
  const [modal, setModal] = useState(null)
  // The plan's own rule for who still earns this year, so this page and the FP Calculator always agree.
  const year = position.salary || 0
  const month = year / 12
  const left = (S.workTill || 0) - (S.age || 0)

  const done = (ok) => { if (ok) { toast.success('Saved'); setModal(null) } }
  const saveModal = async (form) => done(await saveRow('work', modal.id ? modal : null, form))
  const remove = async (row) => done(await removeRow('work', row))

  if (tab === 'years') {
    const ages = []
    const start = S.age || 0
    const end = Math.max(start + 1, S.workTill || start + 1)
    for (let a = start; a <= end; a++) ages.push(a)
    const series = rows.filter((r) => Number(r.amt) > 0).map((r, i) => ({
      name: r.name,
      color: r.c || COLORS[i % COLORS.length],
      v: ages.map((age) => {
        const t = age - start
        const at = (r.age ?? start) + t // A family member's income follows their own age.
        if (r.kind === 'salary' ? at >= Number(r.end) : at > Number(r.end || 65)) return 0
        return (Number(r.amt) || 0) * Math.pow(1 + (Number(r.g) || 0) / 100, t)
      }),
    }))
    return (
      <>
        <Head title="Income over the years" sub="How take-home income changes until each source stops." />
        <Kpis items={[{ label: 'All work income', value: owned ? amt(year) : '–', sub: 'this year, before growth', cls: 'hl' }]} />
        <div className="body"><div className="card fill">{!series.length ? <Empty>No income entered yet.</Empty> : <LineChart ages={ages} series={series} />}</div></div>
      </>
    )
  }

  if (tab === 'table') {
    return (
      <>
        <Head title="Income table" sub="Every work-income source." acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add income</button>} />
        <RateNote rows={rows} nameOf={(r) => r.name} />
        <div className="body"><div className="card fill">
          <div className="tw">
            <table className="t">
              <thead><tr><th>Source</th><th className="num">A year</th><th className="num">Grows</th><th className="num">Until age</th><th>Notes</th><th>Actions</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="nm">{r.name}{r.locked ? <span className="ss">Linked to profile</span> : null}</td>
                    <td className="num">{amt(r.amt)}</td>
                    <td className="num">{pct(r.g, 2)}</td>
                    <td className="num">{r.end}{r.kind === 'household' ? <span className="ss">{r.assumed ? 'their age, assumed' : 'their age'}</span> : null}</td>
                    <td>{r.notes}</td>
                    <td>
                      <button type="button" className="link" onClick={() => gate(() => setModal(r))}>Edit</button>
                      {!r.locked ? <button type="button" className="link red" onClick={() => gate(() => remove(r))}>Remove</button> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div></div>
        {modal ? <IncomeModal row={modal.id ? modal : null} onClose={() => setModal(null)} onSave={saveModal} /> : null}
      </>
    )
  }

  const tot = year || 1
  return (
    <>
      <Head title="What I earn" sub="Money you earn from your work. Rent, interest and dividends go in Assets." acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add income</button>} />
      <div className="body" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.35fr)' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0 }}>
          <div className="card">
            <div className="l muted" style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.8px' }}>MONEY IN YOUR HAND</div>
            <div className="big" style={{ fontSize: 34, color: 'var(--teal)' }}>{owned ? inr(month) : '–'}<span style={{ fontSize: 15, color: 'var(--muted)', fontWeight: 600 }}> a month</span></div>
            <div style={{ fontWeight: 700, color: '#3B475C' }}>{owned ? amt(year) : '–'} a year · after work costs and tax</div>
            <div className="bar" style={{ height: 12, marginTop: 12 }}>{rows.map((s, i) => <i key={s.id} style={{ width: `${(Number(s.amt) || 0) / tot * 100}%`, background: s.c || COLORS[i % COLORS.length] }} />)}</div>
            <div className="legend">{rows.filter((s) => Number(s.amt) > 0).map((s, i) => <span key={s.id}><i style={{ background: s.c || COLORS[i % COLORS.length] }} />{s.name} <b>{pct((Number(s.amt) || 0) / tot * 100)}</b></span>)}</div>
            <div className="dl" style={{ marginTop: 10 }}>
              <div>Your age</div><div>{S.age || '–'} {S.age ? <span className="tag grey">from your profile</span> : null}</div>
              <div>Working until</div><div>{S.workTill ? `age ${S.workTill} · ${left} more years` : '–'}</div>
            </div>
          </div>
          <div className="card fill">
            <h3>Used in your plan</h3>
            <p className="sub" style={{ marginBottom: 6 }}>Income is entered only here. This one number feeds:</p>
            <button type="button" className="check" style={{ width: '100%', border: 0, background: 'none', textAlign: 'left' }} onClick={() => navigate('/')}><span style={{ flex: 1 }}><b>FP Calculator</b><span className="muted" style={{ display: 'block', fontSize: 12 }}>{engine?.opt ? `Work optional from age ${engine.opt.age}` : 'Work optional from –'}</span></span></button>
            <button type="button" className="check" style={{ width: '100%', border: 0, background: 'none', textAlign: 'left' }} onClick={() => navigate('/goals')}><span style={{ flex: 1 }}><b>Can I afford all my goals?</b></span></button>
            <button type="button" className="check" style={{ width: '100%', border: 0, background: 'none', textAlign: 'left' }} onClick={() => navigate('/loans')}><span style={{ flex: 1 }}><b>EMI check on Loans</b></span></button>
            <button type="button" className="check" style={{ width: '100%', border: 0, background: 'none', textAlign: 'left' }} onClick={() => navigate('/expenses')}><span style={{ flex: 1 }}><b>My budget on Expenses</b></span></button>
          </div>
        </div>
        <div className="card fill">
          <div className="ch"><h3>Where it comes from</h3><span className="sub">{rows.length} source{rows.length === 1 ? '' : 's'}</span></div>
          <div style={{ flex: 1, overflow: 'auto', display: 'grid', gap: 12, alignContent: 'start' }}>
            {rows.map((r) => (
              <div className="card" key={r.id}>
                <div className="row">
                  <div style={{ flex: 1 }}><b>{r.name}</b><div className="muted" style={{ fontSize: 12.5 }}>{amt(r.amt)} a year · grows {pct(r.g, 2)} · until {r.kind === 'household' ? `they are ${r.end}${r.assumed ? ' (assumed)' : ''}` : r.end}</div></div>
                  <button type="button" className="link" onClick={() => gate(() => setModal(r))}>Edit</button>
                </div>
              </div>
            ))}
            <button type="button" className="btn" style={{ borderStyle: 'dashed', minHeight: 46 }} onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add another income source</button>
          </div>
        </div>
      </div>
      {modal ? <IncomeModal row={modal.id ? modal : null} onClose={() => setModal(null)} onSave={saveModal} /> : null}
    </>
  )
}

function IncomeModal({ row, onClose, onSave }) {
  const [form, setForm] = useState({ name: row?.name || '', amt: row?.amt || '', g: row?.g ?? '', end: row?.end || '', notes: row?.notes || '' })
  return (
    <Modal title={row ? 'Edit income' : 'Add income'} onClose={onClose} foot={(
      <>
        <span className="sp" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn pri" onClick={() => {
          if (!form.name) { toast.error('Enter a name'); return }
          const g = readRate(form.g, row?.kind === 'salary' ? { min: 0 } : undefined)
          if (g === undefined) return
          const amt = Number(form.amt) || 0
          const end = Number(form.end) || (row?.kind === 'household' ? 0 : 65)
          if (row?.kind === 'household' && amt > 0 && !(end > (row.age || 0) && end <= 120)) { toast.error('Enter the age they will work until, above their age now'); return }
          onSave({ ...form, amt, g: g ?? 0, end })
        }}>Save</button>
      </>
    )}
    >
      <div className="fgrid">
        <Field label="Name" full><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} disabled={row?.locked && row?.kind === 'salary'} /></Field>
        <Field label="Amount a year"><input type="number" value={form.amt} onChange={(e) => setForm({ ...form, amt: e.target.value })} /></Field>
        <Field label="Grows a year %"><input type="number" step="any" value={form.g} onChange={(e) => setForm({ ...form, g: e.target.value })} /></Field>
        <Field label={row?.kind === 'household' ? 'Works till (their age)' : 'Until age'}><input type="number" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></Field>
        <Field label="Notes" full><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  )
}

export function GoalsPage({ tab }) {
  const { data, saveRow, removeRow, S, owned, position } = usePlan()
  const gate = useSignGate()
  const rows = data.goals?.ROWS || []
  const [idx, setIdx] = useState(0)
  const [modal, setModal] = useState(null)
  const age = S.age || data.goals?.AGE || 0
  const leftMonth = ((position.salary || 0) - (position.outgo || 0)) / 12

  const done = (ok) => { if (ok) { toast.success('Saved'); setModal(null) } }
  const saveModal = async (form) => done(await saveRow('goals', modal.id ? modal : null, form))
  const remove = async (row) => done(await removeRow('goals', row))

  // The same payments, prices and years as the freedom plan.
  const paidFor = (g) => goalPayments(g, S.gInf)
  const willNeed = (g) => paidFor(g).reduce((s, p) => s + p.v, 0)
  const monthlyNeed = (g) => paidFor(g).reduce((s, { t, v }) => {
    const r = Number(data.goals?.RET ?? S.gRet ?? 0) / 100 / 12
    const n = Math.max(1, t) * 12
    return s + (r === 0 ? v / n : v * r / (Math.pow(1 + r, n) - 1))
  }, 0)

  if (tab === 'afford') {
    const need = rows.reduce((s, g) => s + monthlyNeed(g), 0)
    return (
      <>
        <Head title="Can I afford all my goals?" sub="Money left after spending and EMIs, shared out in order of importance." />
        <Kpis items={[
          { label: 'Left to save a month', value: owned ? inr(leftMonth) : '–', sub: `take-home ${inr((position.salary || 0) / 12)} − spending and loan payments${position.emiUneven ? ', average of the next 12 months' : ''}` },
          { label: 'Needed for all goals', value: owned ? inr(need) : '–', sub: 'a month, from now' },
          { label: need <= leftMonth ? 'Spare each month' : 'Short each month', value: owned ? inr(Math.abs(leftMonth - need)) : '–', sub: need <= leftMonth ? 'could go to retirement or a new goal' : 'some goals will be late', cls: need <= leftMonth ? 'hl' : 'warn' },
        ]} />
        <div className="body"><div className="card fill">
          {!rows.length ? <Empty>No goals yet.</Empty> : rows.map((g) => (
            <div className="check" key={g.id}><span style={{ flex: 1 }}><b>{g.name}</b><span className="ss">{g.flex} · age {g.at}</span></span><b>{inr(monthlyNeed(g))} / month</b></div>
          ))}
        </div></div>
      </>
    )
  }

  if (tab === 'timeline') {
    return (
      <>
        <Head title="Timeline" sub="When each goal needs money." />
        <div className="body"><div className="card fill">
          {!rows.length ? <Empty>No goals yet.</Empty> : [...rows].sort((a, b) => a.at - b.at).map((g) => (
            <div className="check" key={g.id}><span className="tag">{thisYear() + g.yrs}</span><span style={{ flex: 1 }}>{g.name}</span><b>{amt(g.cost)}</b></div>
          ))}
        </div></div>
      </>
    )
  }

  if (tab === 'table') {
    return (
      <>
        <Head title="Goals table" acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add goal</button>} />
        <RateNote rows={rows} nameOf={(g) => g.name} confirm />
        <div className="body"><div className="card fill"><div className="tw">
          <table className="t">
            <thead><tr><th>Goal</th><th>Type</th><th>Flexibility</th><th className="num">Cost today</th><th className="num">Price rise</th><th className="num">At age</th><th>Actions</th></tr></thead>
            <tbody>
              {rows.map((g) => (
                <tr key={g.id}>
                  <td className="nm">{g.name}</td><td>{g.cat}</td><td>{g.flex}</td>
                  <td className="num">{amt(g.cost)}</td><td className="num">{rateText(g.inf, S.gInf)}</td><td className="num">{g.at}</td>
                  <td>
                    <button type="button" className="link" onClick={() => gate(() => setModal(g))}>Edit</button>
                    <button type="button" className="link red" onClick={() => gate(() => remove(g))}>Remove</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div></div></div>
        {modal ? <GoalModal row={modal.id ? modal : null} age={age} planInf={S.gInf} onClose={() => setModal(null)} onSave={saveModal} /> : null}
      </>
    )
  }

  const g = rows[idx]
  return (
    <>
      <Head title="My goals" sub="What you are saving towards." acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add goal</button>} />
      <RateNote rows={rows} nameOf={(x) => x.name} confirm />
      <div className="body">
        {!g ? <Empty>No goals yet. Add one to see what it will cost.</Empty> : (
          <div className="card fill gcard">
            <div className="gh">
              <div>
                <b>{g.name}</b>
                <span className="muted">{g.cat} · {g.flex}</span>
              </div>
              <div className="r" style={{ marginLeft: 'auto' }}>
                <button type="button" className="link" onClick={() => gate(() => setModal(g))}>Edit</button>
              </div>
            </div>
            <div className="gnum">
              <div><small>You will need</small><b>{amt(willNeed(g))}</b></div>
              <div><small>Cost today</small><b>{amt(g.cost)}</b></div>
              <div><small>Put aside each month</small><b>{inr(monthlyNeed(g))}</b></div>
              <div><small>At age</small><b>{g.at}{g.span > 1 ? `–${g.at + g.span - 1}` : ''}</b></div>
              <div><small>Prices rise</small><b>{rateText(g.inf, S.gInf)}</b></div>
            </div>
            <div className="pager">
              <button type="button" className="btn sm" disabled={idx === 0} onClick={() => setIdx(idx - 1)}>Previous</button>
              <div className="dots">{rows.map((row, i) => <i key={row.id} className={i === idx ? 'on' : ''} />)}</div>
              <button type="button" className="btn sm" disabled={idx >= rows.length - 1} onClick={() => setIdx(idx + 1)}>Next</button>
            </div>
          </div>
        )}
      </div>
      {modal ? <GoalModal row={modal.id ? modal : null} age={age} planInf={S.gInf} onClose={() => setModal(null)} onSave={saveModal} /> : null}
    </>
  )
}

function GoalModal({ row, age, planInf, onClose, onSave }) {
  const [step, setStep] = useState(row ? 1 : 0)
  const [form, setForm] = useState({
    name: row?.name || '',
    cat: row?.cat || 'Other',
    flex: row?.flex || 'Committed',
    cost: row?.cost || '',
    at: row?.at || '',
    span: row?.span || 1,
    inf: row?.inf ?? '',
    sure: false,
    notes: row?.notes || '',
  })
  return (
    <Modal title={row ? 'Edit goal' : 'Add goal'} onClose={onClose} foot={step === 0 ? null : (
      <>
        <span className="sp" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn pri" onClick={() => {
          if (!form.name || !(Number(form.cost) > 0)) { toast.error('Enter a name and cost'); return }
          const inf = readRate(form.inf, { min: 0 })
          if (inf === undefined) return
          const span = Number(form.span) || 1
          if (!(Number.isInteger(span) && span >= 1 && span <= 50)) { toast.error('Enter how many years the cost is spread over, from 1 to 50'); return }
          onSave({ ...form, cost: Number(form.cost) || 0, at: Number(form.at) || age, span, inf })
        }}>Save</button>
      </>
    )}
    >
      {step === 0 ? (
        <>
          <p className="stepq">What are you saving for?</p>
          <div className="tiles">
            {GOAL_TYPES.map((t) => (
              <button key={t} type="button" className="tile" onClick={() => { setForm({ ...form, cat: t, name: form.name || t }); setStep(1) }}>{t}</button>
            ))}
          </div>
        </>
      ) : (
        <div className="fgrid">
          <Field label="Name" full><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Cost today"><input type="number" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} /></Field>
          <Field label="At age"><input type="number" value={form.at} onChange={(e) => setForm({ ...form, at: e.target.value })} /></Field>
          <Field label="Flexibility">
            <select value={form.flex} onChange={(e) => setForm({ ...form, flex: e.target.value })}>
              {['Non-negotiable', 'Committed', 'Deferrable', 'Aspirational'].map((f) => <option key={f}>{f}</option>)}
            </select>
          </Field>
          <Field label="Price rise %" hint={`Leave blank to use your plan’s ${pct(planInf, 2)}`}><input type="number" step="any" value={form.inf} onChange={(e) => setForm({ ...form, inf: e.target.value, sure: false })} /></Field>
          <Field label="Spread over years" hint="1 if it is paid in one go"><input type="number" value={form.span} onChange={(e) => setForm({ ...form, span: e.target.value })} /></Field>
          <RateSure row={row} rate={form.inf} sure={form.sure} onChange={(sure) => setForm({ ...form, sure })} />
          <Field label="Notes" full><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
        </div>
      )}
    </Modal>
  )
}

const loanRateText = (l) => (unclearRate(l.rate) ? `${pct(l.rate, 4)} – check` : pct(l.rate, 1))

// Imports used to save 8.4% as 0.084. The app cannot know which was meant, so it asks and changes nothing.
function RateCheck({ rows }) {
  const unclear = rows.filter((l) => unclearRate(l.rate))
  if (!unclear.length) return null
  return (
    <div className="callout amber" role="status" style={{ flex: 'none' }}>
      <b>Check the rate on {unclear.map((l) => l.name || l.cat).join(', ')}.</b> It is saved as under 1% a year, which is unusual for a loan. If that is wrong, edit the loan and enter the yearly rate, such as 8.4. Until then, its interest and end date may be too low.
    </div>
  )
}

export function LoansPage({ tab }) {
  const { data, saveRow, removeRow, position, owned } = usePlan()
  const gate = useSignGate()
  const rows = data.loans?.ROWS || []
  const plan = data.loans?.PLAN || []
  const [modal, setModal] = useState(null)
  const [planModal, setPlanModal] = useState(null)
  const schedules = rows.map((l) => ({ l, s: loanSchedule(l) }))
  const owe = rows.reduce((s, l) => s + (Number(l.bal) || 0), 0)
  // Your share, as in the freedom plan. The same as the balances unless a loan is shared.
  const owedAt = (i) => (i === 0 ? schedules.reduce((s, { l }) => s + l.plan.v, 0) : schedules.reduce((s, { s: plan }) => s + (plan.lastYear && thisYear() + i >= plan.lastYear ? 0 : plan.byYear[i - 1]?.owed || 0), 0))
  const due = schedules.reduce((s, x) => s + x.s.due, 0)
  // The next 12 months as they will really be paid, as on the dashboard and in year 0 of the plan.
  const emi = (position.emiYear || 0) / 12
  const endless = schedules.filter((x) => x.s.status === 'open')
  const ended = schedules.map((x) => x.s.lastYear).filter(Boolean)
  const last = ended.length && !endless.length ? Math.max(...ended) : null
  const span = endless.length ? 30 : Math.max(1, (last || thisYear()) - thisYear() + 1)
  const interest = schedules.reduce((s, x) => s + x.s.interest, 0)
  const th = (position.salary || 0) / 12
  const p = th ? emi / th * 100 : 0

  const done = (ok) => { if (ok) { toast.success('Saved'); setModal(null); setPlanModal(null) } }
  const saveModal = async (form) => done(await saveRow('loans', modal.id ? modal : null, form))
  const savePlanned = async (form) => done(await saveRow('planned', planModal.id ? planModal : null, form))
  const remove = async (row) => done(await removeRow('loans', row))
  const removePlanned = async (row) => done(await removeRow('planned', row))

  if (tab === 'plan') {
    return (
      <>
        <Head title="Loans I plan to take" sub="Future borrowing, kept separate from loans you already have. It is not part of your freedom plan: when you take the loan, add it to Loans I have now." acts={<button type="button" className="btn pri" onClick={() => gate(() => setPlanModal({}))}><BoxIcon name="plus" />Add planned loan</button>} />
        <RateCheck rows={plan} />
        <div className="body">
          {!plan.length ? <Empty>No planned loans.</Empty> : plan.map((l) => (
            <div className="card" key={l.id}>
              <div className="row"><b style={{ flex: 1 }}>{l.name || l.cat}</b><span>{l.start}</span></div>
              <div className="dl"><div>Amount</div><div>{amt(l.bal)}</div><div>EMI</div><div>{inr(l.emi)} {String(l.freq).toLowerCase()}</div></div>
              <button type="button" className="link" onClick={() => gate(() => setPlanModal(l))}>Edit</button>
              <button type="button" className="link red" onClick={() => gate(() => removePlanned(l))}>Remove</button>
            </div>
          ))}
        </div>
        {planModal ? <LoanModal planned row={planModal.id ? planModal : null} onClose={() => setPlanModal(null)} onSave={savePlanned} /> : null}
      </>
    )
  }

  if (tab === 'path') {
    return (
      <>
        <Head title="Debt-free path" sub={due ? 'When current loans finish if you keep paying the saved EMIs, and pay what is left on each end date.' : 'When current loans finish if you keep paying the saved EMIs.'} />
        <Kpis items={[
          { label: 'Only the loans you have now', value: endless.length ? 'Not at these EMIs' : last ? `Loan-free by ${last}` : '–', sub: endless.length ? `${endless.map(({ l }) => l.name || l.cat).join(', ')} would not be repaid` : due ? `if you also pay ${amt(due)} the EMIs do not cover · ${amt(interest)} interest` : `${amt(interest)} interest on ${amt(owe)}`, cls: endless.length ? 'warn' : 'hl' },
        ]} />
        <RateCheck rows={rows} />
        <div className="body"><div className="card fill">
          {!rows.length ? <Empty>No loans to chart.</Empty> : (
            <LineChart
              ages={Array.from({ length: span }, (_, i) => thisYear() + i)}
              series={[{ name: 'Balance', color: '#D64545', v: Array.from({ length: span }, (_, i) => owedAt(i)) }]}
            />
          )}
        </div></div>
      </>
    )
  }

  if (tab === 'table') {
    return (
      <>
        <Head title="Loans table" acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add a loan</button>} />
        <RateCheck rows={rows} />
        <div className="body"><div className="card fill"><div className="tw">
          <table className="t">
            <thead><tr><th>Lender</th><th>Name</th><th>Type</th><th className="num">Balance</th><th className="num">Rate</th><th className="num">EMI</th><th>Actions</th></tr></thead>
            <tbody>
              {rows.map((l) => (
                <tr key={l.id}>
                  <td>{l.prov}</td><td className="nm">{l.name}</td><td>{l.cat}</td>
                  <td className="num">{amt(l.bal)}</td><td className="num">{loanRateText(l)}</td><td className="num">{inr(l.emi)}{frequencyName(l.freq) === 'Monthly' ? null : <span className="ss">{l.freq}</span>}</td>
                  <td>
                    <button type="button" className="link" onClick={() => gate(() => setModal(l))}>Edit</button>
                    <button type="button" className="link red" onClick={() => gate(() => remove(l))}>Remove</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div></div></div>
        {modal ? <LoanModal row={modal.id ? modal : null} onClose={() => setModal(null)} onSave={saveModal} /> : null}
      </>
    )
  }

  return (
    <>
      <Head title="Loans I have now" sub={`Loans you are paying EMIs on today.${plan.length ? ` You also have ${plan.length} planned loan${plan.length > 1 ? 's' : ''}.` : ''}`} acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add a loan</button>} />
      <Kpis items={[
        { label: 'You still owe', value: owned ? amt(owe) : '–', sub: `${rows.length} loans` },
        { label: 'You pay a month', value: owned ? inr(emi) : '–', sub: position.emiUneven ? 'average of the next 12 months' : 'in EMIs' },
        { label: 'All these loans end by', value: last || (endless.length ? 'Not on track' : '–'), sub: last ? (last > thisYear() ? `${last - thisYear()} year${last - thisYear() > 1 ? 's' : ''}` : 'this year') : endless.length ? 'an EMI is too low to repay its loan' : '' },
        { label: 'Interest still to pay', value: owned ? (endless.length ? '–' : amt(interest)) : '–', sub: endless.length ? 'no end date to work it out to' : 'the banks’ charge, from today' },
      ]} />
      <RateCheck rows={rows} />
      <div className="card" style={{ flex: 'none', padding: '12px 18px' }}>
        <div className="ch" style={{ margin: 0 }}><h3>How much of your income goes to loans?</h3></div>
        <p style={{ margin: '2px 0 0' }}>Out of every <b>₹100</b> you take home, <b>{owned ? `₹${Math.round(p)}` : '–'}</b> goes to loan payments.</p>
        {owned && position.emiUneven ? <p className="note" data-loan-flow>{position.emiContract > 0 ? <>Your EMIs come to <b>{inr(position.emiContract / 12)}</b> a month while they run. </> : null}Over the next 12 months you will pay <b>{inr(position.emiYear)}</b> in all, because a loan {position.emiYear < position.emiContract ? 'ends' : 'falls due'} in that time. LifeMap uses that amount.</p> : null}
        <p className="note">Take-home {owned ? inr(th) : '–'} a month, from Work Assets. Bands: comfortable up to 30%, be careful 30–45%, too high above 45%.</p>
        <div className="scale" style={{ marginTop: 8 }}>
          <i style={{ width: '30%', background: '#1F9D63' }} />
          <i style={{ width: '15%', background: '#C98204' }} />
          <i style={{ width: '55%', background: '#D64545' }} />
        </div>
      </div>
      <div className="body">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(330px,1fr))', gap: 12, overflow: 'auto', alignContent: 'start' }}>
          {rows.map((l) => {
            const s = loanSchedule(l)
            const next = nextYearPaid(l)
            return (
              <div className="card" key={l.id}>
                <b>{l.name || l.cat}</b>
                <div className="muted">{l.prov} · {l.cat}</div>
                <div className="dl" style={{ marginTop: 8 }}>
                  <div>Still owe</div><div>{amt(l.bal)}</div>
                  <div>EMI a month</div><div>{inr(monthlyOf(l.emi, l.freq))}</div>
                  {Math.abs(next - yearlyEmi(l.plan)) >= 1 ? <><div>To pay in the next 12 months</div><div>{inr(next)}</div></> : null}
                  <div>Rate</div><div>{loanRateText(l)}</div>
                  <div>Ends</div><div>{s.lastYear || (s.status === 'open' ? 'Not at this EMI' : '–')}</div>
                  {s.due > 0 ? <><div>Due at the end</div><div>{amt(s.due)}</div></> : null}
                </div>
                {s.status === 'open' || s.overdue ? <p className="note" data-loan-note>{s.overdue ? (s.due ? 'Its end date has passed, so your plan pays what is left now. ' : 'Its end date has passed, so your plan keeps paying the EMI until it is cleared. ') : ''}{s.status === 'open' ? (s.growing ? 'The EMI is less than the interest, so the loan grows.' : 'The EMI does not repay this loan.') + ' Check the EMI, or enter the end year.' : ''}</p> : null}
                {s.due > 0 && !s.overdue ? <p className="note" data-loan-note>The EMI does not clear the loan by its end date, so your plan pays the rest then.</p> : null}
                <button type="button" className="link" onClick={() => gate(() => setModal(l))}>Edit</button>
                <button type="button" className="link red" onClick={() => gate(() => remove(l))}>Remove</button>
              </div>
            )
          })}
          {!rows.length ? <div className="empty">No loans yet. Add one to see when you will be loan-free.</div> : null}
        </div>
      </div>
      {modal ? <LoanModal row={modal.id ? modal : null} onClose={() => setModal(null)} onSave={saveModal} /> : null}
    </>
  )
}

function LoanModal({ row, planned, onClose, onSave }) {
  const [form, setForm] = useState({
    prov: row?.prov || '',
    name: row?.name || '',
    cat: row?.cat || 'Home loan',
    bal: row?.bal || '',
    rate: row?.rate || '',
    emi: row?.emi || '',
    freq: row?.freq || 'Monthly',
    end: row?.end || '',
    start: row?.start || thisYear() + 1,
    notes: row?.notes || '',
  })
  return (
    <Modal title={row ? 'Edit loan' : (planned ? 'Add planned loan' : 'Add a loan')} onClose={onClose} foot={(
      <>
        <span className="sp" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn pri" onClick={() => {
          const rate = readRate(form.rate, { min: 0 })
          if (rate === undefined) return
          onSave({ ...form, bal: Number(form.bal) || 0, rate: rate ?? 0, emi: Number(form.emi) || 0, start: Number(form.start) || thisYear() + 1 })
        }}>Save</button>
      </>
    )}
    >
      <div className="fgrid">
        <Field label="Lender"><input value={form.prov} onChange={(e) => setForm({ ...form, prov: e.target.value })} /></Field>
        <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Type"><select value={form.cat} onChange={(e) => setForm({ ...form, cat: e.target.value })}>{LOAN_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="Balance / principal"><input type="number" value={form.bal} onChange={(e) => setForm({ ...form, bal: e.target.value })} /></Field>
        <Field label="Rate %"><input type="number" step="any" value={form.rate} onChange={(e) => setForm({ ...form, rate: e.target.value })} /></Field>
        <Field label="EMI"><input type="number" value={form.emi} onChange={(e) => setForm({ ...form, emi: e.target.value })} /></Field>
        <Field label="EMI paid"><select value={form.freq} onChange={(e) => setForm({ ...form, freq: e.target.value })}>{[...new Set([...FREQS, form.freq])].map((f) => <option key={f}>{f}</option>)}</select></Field>
        {planned ? <Field label="Start year"><input type="number" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} /></Field> : <Field label="End year" hint="When the bank says it ends. Leave blank to work it out from the EMI."><input type="number" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></Field>}
        <Field label="Notes" full><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  )
}

export function ExpensesPage({ tab }) {
  const { data, saveRow, removeRow, position, S, owned, engine, years } = usePlan()
  const gate = useSignGate()
  const rows = data.expenses?.ROWS || []
  const loans = data.loans?.ROWS || []
  const [q, setQ] = useState('')
  const [type, setType] = useState('')
  const [modal, setModal] = useState(null)
  const loanLinked = (row) => Boolean(row?.loanId || row?.loan_id)
  const th = (position.salary || 0) / 12
  const emi = (position.emiYear || 0) / 12
  // Only what is being paid at today's age, as in the freedom plan. Later costs stay on the list with the age they start.
  const now = rows.filter((r) => !loanLinked(r) && paidAtAge(r, S.age || 0))
  const spend = now.reduce((s, r) => s + monthlyOf(r.amt, r.freq), 0)
  const planned = spend + emi
  const left = th - planned
  const needs = now.filter((r) => r.type !== 'Want').reduce((s, r) => s + monthlyOf(r.amt, r.freq), 0)
  const wants = now.filter((r) => r.type === 'Want').reduce((s, r) => s + monthlyOf(r.amt, r.freq), 0)
  const T = th || 1

  const done = (ok) => { if (ok) { toast.success('Saved'); setModal(null) } }
  const saveModal = async (form) => done(await saveRow('expenses', modal.id ? modal : null, form))
  const remove = async (row) => done(await removeRow('expenses', row))

  if (tab === 'track') {
    return (
      <>
        <Head title="Track my spending" sub="Compare planned spend with what you actually spent." />
        <Kpis items={[
          { label: 'Planned', value: owned ? inr(planned) : '–', sub: 'same as My budget' },
          { label: 'Actually spent', value: '–', sub: 'actuals are not stored in LifeMap yet' },
          { label: 'Under / over plan', value: '–', sub: 'add actuals when tracking is available' },
        ]} />
        <div className="body"><div className="card fill"><Empty>LifeMap does not yet keep a monthly actual-spend register. Planned amounts come from your saved expenses and loan EMIs.</Empty></div></div>
      </>
    )
  }

  if (tab === 'future') {
    const today = (planned) * 12
    const real = years.map((r, i) => engine.real(r.sp, i))
    const at60 = real[60 - S.age]
    return (
      <>
        <Head title="Spending in future" sub={`What your life will cost each year, from now to age ${S.lifeTo || '–'}.`} />
        <Kpis items={[
          { label: 'Spend today', value: owned ? amt(today) : '–', sub: 'a year, incl. loan payments' },
          { label: 'At age 60', value: at60 == null ? '–' : amt(at60), sub: 'in today’s money' },
          { label: 'Prices rise', value: S.gInf != null ? `${pct(S.gInf, 2)} a year` : '–', sub: 'from growth assumptions' },
        ]} />
        <div className="body"><div className="card fill">
          {!real.length ? <Empty>Sign in and add your age to see spending in future years.</Empty> : <LineChart ages={years.map((r) => r.age)} series={[{ name: 'Spend', color: '#2F6FDE', v: real }]} />}
        </div></div>
      </>
    )
  }

  const vis = rows.filter((r) => !loanLinked(r) && (!q || String(r.sub || r.cat).toLowerCase().includes(q.toLowerCase())) && (!type || r.type === type))
  return (
    <>
      <Head title="My budget" sub="What you expect to spend each month. EMIs come from Loans and premiums from Insurance." acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add expense</button>} />
      <div className="kpis" style={{ gridTemplateColumns: 'repeat(3,minmax(0,1fr)) minmax(0,2.1fr)' }}>
        <div className="kpi"><div className="l">Take-home a month</div><div className="v">{owned ? inr(th) : '–'}</div><div className="s">from Work Assets</div></div>
        <div className="kpi"><div className="l">Planned spend a month</div><div className="v">{owned ? inr(planned) : '–'}</div><div className="s">{owned && position.emiUneven ? `loans ${inr(emi)}, 12-month average` : `incl. ${owned ? inr(emi) : '–'} for loans`}</div></div>
        <div className={`kpi ${owned && left < 0 ? 'warn' : 'hl'}`}><div className="l">Left to save</div><div className="v">{owned ? inr(left) : '–'}</div><div className="s">{owned ? `${pct(left / T * 100)} of take-home – worked out` : 'sign in to see this'}</div></div>
        <div className="kpi">
          <div className="l">Where each ₹100 you take home goes</div>
          <div className="bar" style={{ height: 14, margin: '8px 0 6px' }}>
            <i style={{ width: `${owned ? needs / T * 100 : 0}%`, background: '#2F6FDE' }} />
            <i style={{ width: `${owned ? emi / T * 100 : 0}%`, background: '#D64545' }} />
            <i style={{ width: `${owned ? wants / T * 100 : 0}%`, background: '#E9A23B' }} />
            <i style={{ width: `${owned ? Math.max(0, left) / T * 100 : 0}%`, background: '#2A9D8F' }} />
          </div>
          <div className="legend" style={{ margin: 0, gap: '4px 12px', fontSize: 12 }}>
            <span><i style={{ background: '#2F6FDE' }} />Needs <b>{owned ? `₹${Math.round(needs / T * 100)}` : '–'}</b></span>
            <span><i style={{ background: '#D64545' }} />Loans <b>{owned ? `₹${Math.round(emi / T * 100)}` : '–'}</b></span>
            <span><i style={{ background: '#E9A23B' }} />Wants <b>{owned ? `₹${Math.round(wants / T * 100)}` : '–'}</b></span>
            <span><i style={{ background: '#2A9D8F' }} />Savings <b>{owned ? `₹${Math.round(Math.max(0, left) / T * 100)}` : '–'}</b></span>
          </div>
          <div className="s">BOX guide: needs + EMIs under ₹60 · savings ₹20+</div>
        </div>
      </div>
      <RateNote rows={rows.filter((r) => !loanLinked(r))} nameOf={(r) => r.sub || r.cat} />
      <div className="body"><div className="card fill">
        <div className="toolbar">
          <input className="inp" placeholder="Search expense…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 200 }} />
          <select className="sel" aria-label="Type of expense" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All types</option>
            {EXPENSE_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
        </div>
        {!vis.length && !loans.length ? <Empty>No expenses yet.</Empty> : (
          <div className="tw">
            <table className="t">
              <thead><tr><th>Expense</th><th>Type</th><th className="num">Amount</th><th>How often</th><th className="num">A month</th><th>When</th><th className="num">Grows a year</th><th>Notes</th><th>Actions</th></tr></thead>
              <tbody>
                {vis.map((r) => (
                  <tr key={r.id}>
                    <td className="nm">{r.sub || r.cat}</td>
                    <td><span className={`tag ${r.type === 'Want' ? 'amber' : ''}`}>{r.type || 'Need'}</span></td>
                    <td className="num">{inr(r.amt)}</td>
                    <td>{r.freq}</td>
                    <td className="num"><b>{inr(monthlyOf(r.amt, r.freq))}</b></td>
                    <td>age {r.from}–{r.to}{r.from > S.age ? <span className="ss">Not in today’s total</span> : null}</td>
                    <td className="num">{rateText(r.inf, S.gInf)}</td>
                    <td>{r.notes}</td>
                    <td>
                      <button type="button" className="link" onClick={() => gate(() => setModal(r))}>Edit</button>
                      <button type="button" className="link red" onClick={() => gate(() => remove(r))}>Remove</button>
                    </td>
                  </tr>
                ))}
                {loans.map((l) => (
                  <tr key={`loan-${l.id}`}>
                    <td className="nm">{l.name || l.cat} EMI</td>
                    <td><span className="tag red">EMI</span></td>
                    <td className="num">{inr(l.emi)}</td>
                    <td>{l.freq}</td>
                    <td className="num"><b>{inr(nextYearPaid(l) / 12)}</b>{Math.abs(nextYearPaid(l) - yearlyEmi(l.plan)) >= 1 ? <span className="ss">{inr(nextYearPaid(l))} in the next 12 months</span> : null}</td>
                    <td>{l.end || '–'}</td>
                    <td className="num">0%</td>
                    <td />
                    <td><span className="muted">Open in Loans</span></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td>Total</td><td /><td /><td /><td className="num">{inr(planned)}</td><td colSpan={4} /></tr></tfoot>
            </table>
          </div>
        )}
      </div></div>
      {modal ? <ExpenseModal row={modal.id ? modal : null} age={S.age} life={S.lifeTo} planInf={S.gInf} onClose={() => setModal(null)} onSave={saveModal} /> : null}
    </>
  )
}

function ExpenseModal({ row, age, life, planInf, onClose, onSave }) {
  const [form, setForm] = useState({
    sub: row?.sub || '',
    cat: row?.cat || 'Other',
    type: row?.type || 'Need',
    amt: row?.amt || '',
    freq: row?.freq || 'Monthly',
    inf: row?.inf ?? '',
    from: row?.from || age || '',
    to: row?.to || life || '',
    notes: row?.notes || '',
  })
  return (
    <Modal title={row ? 'Edit expense' : 'Add expense'} onClose={onClose} foot={(
      <>
        <span className="sp" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn pri" onClick={() => {
          if (!form.sub) { toast.error('Enter a name'); return }
          const inf = readRate(form.inf)
          if (inf === undefined) return
          onSave({ ...form, amt: Number(form.amt) || 0, inf, from: Number(form.from) || age, to: Number(form.to) || life })
        }}>Save</button>
      </>
    )}
    >
      <div className="fgrid">
        <Field label="Expense" full><input value={form.sub} onChange={(e) => setForm({ ...form, sub: e.target.value })} /></Field>
        <Field label="Type"><select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{EXPENSE_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="Amount"><input type="number" value={form.amt} onChange={(e) => setForm({ ...form, amt: e.target.value })} /></Field>
        <Field label="How often"><select value={form.freq} onChange={(e) => setForm({ ...form, freq: e.target.value })}>{FREQS.map((f) => <option key={f}>{f}</option>)}</select></Field>
        <Field label="Grows a year %" hint={`Leave blank to use your plan’s ${pct(planInf, 2)}`}><input type="number" step="any" value={form.inf} onChange={(e) => setForm({ ...form, inf: e.target.value })} /></Field>
        <Field label="From age"><input type="number" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} /></Field>
        <Field label="To age"><input type="number" value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} /></Field>
        <Field label="Notes" full><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  )
}
