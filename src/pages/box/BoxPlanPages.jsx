import React, { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { usePlan } from '../../contexts/planStore'
import { amt, inr, pct, sipMonthly, monthlyOf, COLORS, thisYear } from '../../lib/boxFormat'
import { assetGroupName, ASSET_GROUPS, GOAL_TYPES, LOAN_TYPES, FREQS, EXPENSE_TYPES } from '../../lib/boxNav'
import { loanSchedule } from '../../lib/planEngine'
import { Head, Kpis, Empty, Modal, Field, LineChart, Donut } from '../../components/box/BoxBits'
import BoxIcon from '../../components/box/BoxIcons'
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
  const { S, engine, position, years, hasAge, owned, persist, data, view } = usePlan()
  const gate = useSignGate()
  const navigate = useNavigate()
  const [edit, setEdit] = useState(false)
  const [advisor, setAdvisor] = useState(false)
  const [moneyMode, setMoneyMode] = useState('real')
  const [form, setForm] = useState({ age: '', workTill: '', lifeTo: '' })

  const th = (position.salary || 0) / 12
  const left = th - (position.outgo || 0) / 12
  const optTxt = !hasAge ? 'Add your age' : (engine?.opt ? `Age ${engine.opt.age}` : `Not before ${S.workTill || '–'}`)
  const atWorkW = engine ? engine.real(engine.atWork.W, engine.atWork.y) : 0
  const atWorkNeed = engine ? engine.real(engine.atWork.need, engine.atWork.y) : 0

  const kpis = [
    { label: 'Take-home a month', value: owned ? inr(th) : '–', sub: 'from Work Assets' },
    { label: 'Left to save a month', value: owned ? inr(left) : '–', sub: th ? `${pct((left / th) * 100)} of take-home · from Expenses` : 'from Expenses', cls: left > 0 ? '' : 'warn' },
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
                  label: `${String(g.name || 'Goal').split(' – ')[0]} ${thisYear() + Math.max(0, (Number(g.at) || 0) - (Number(S.age) || 0))}`,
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
                setEdit(true)
              })}>Change</button>
            </div>
          </div>
          <div className="dl">
            <div>Age</div><div>{hasAge ? S.age : 'Not set'} {hasAge ? <span className="tag grey">from your profile</span> : null}</div>
            <div>Working till</div><div>{hasAge ? (S.workTill || '–') : '–'}</div>
            <div>Plan till</div><div>{hasAge ? (S.lifeTo || '–') : '–'}</div>
            <div>Your savings grow</div><div>{owned && hasAge && S.gRet != null ? `${pct(S.gRet, 1)} a year` : '–'}</div>
            <div>Prices rise</div><div>{owned && hasAge && S.gInf != null ? `${pct(S.gInf, 1)} a year` : '–'}</div>
          </div>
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
              const next = { ...data.fp, S: { ...S, age, workTill, lifeTo } }
              const ok = await persist('fp', next)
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

function assetValueAt(row, years, planRet) {
  const ret = (Number(row.ret) || planRet || 0) / 100
  let v = Number(row.val) || 0
  const sip = sipMonthly(row.sip, row.freq)
  for (let y = 0; y < years; y++) {
    v = v * (1 + ret) + sip * 12
  }
  return v
}

export function AssetsPage({ tab }) {
  const { data, persist, S, owned } = usePlan()
  const gate = useSignGate()
  const rows = useMemo(() => data.assets?.ROWS || [], [data.assets])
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

  const saveRows = async (next) => {
    const ok = await persist('assets', { ...data.assets, ROWS: next })
    if (ok) { toast.success('Saved'); setModal(null) }
  }

  const grouped = useMemo(() => {
    const list = rows.filter((r) => !invOnly || r.tag !== 'Personal')
    const map = {}
    list.forEach((r) => {
      const name = assetGroupName(r.cat, r.tag)
      map[name] = (map[name] || 0) + (Number(r.val) || 0)
    })
    return Object.entries(map).map(([name, v], i) => ({ name, v, color: COLORS[i % COLORS.length] })).sort((a, b) => b.v - a.v)
  }, [rows, invOnly])

  const purposes = ['Personal', 'Emergency', 'Investment', 'Retirement'].map((p, i) => ({
    p,
    v: rows.filter((r) => (r.tag || 'Investment') === p).reduce((s, r) => s + (Number(r.val) || 0), 0),
    c: ['#8A97A8', '#E9A23B', '#2F6FDE', '#7C5CD6'][i],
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
            <div className="note">Each colour is one asset. Growth uses that holding’s saved expected return and SIP.</div>
          </div>
          <Kpis items={[
            { label: `Everything together in ${thisYear() + years}`, value: amt(end), sub: 'using saved returns' },
          ]} />
        </div>
      </>
    )
  }

  if (tab === 'list') {
    const vis = rows.filter((r) => !q || String(r.name).toLowerCase().includes(q.toLowerCase()))
    return (
      <>
        <Head title="My assets" sub="Every holding in one register." acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add asset</button>} />
        <Kpis items={kpis} />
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
                        <td className="nm">{r.name}</td>
                        <td>{r.cat}</td>
                        <td>{r.tag}</td>
                        <td className="num">{amt(r.val)}</td>
                        <td className="num">{r.sip ? inr(r.sip) : '–'}</td>
                        <td className="num">{pct(r.ret, 1)}</td>
                        <td>
                          <button type="button" className="link" onClick={() => gate(() => setModal(r))}>Edit</button>
                          <button type="button" className="link red" onClick={() => gate(() => saveRows(rows.filter((x) => x.id !== r.id)))}>Remove</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
        {modal ? <AssetModal row={modal.id ? modal : null} onClose={() => setModal(null)} onSave={(row) => {
          const next = modal.id ? rows.map((r) => (r.id === modal.id ? { ...r, ...row } : r)) : [...rows, { ...row, id: `temp_${Date.now()}` }]
          saveRows(next)
        }} /> : null}
      </>
    )
  }

  return (
    <>
      <Head title="What I own" sub="Everything you own, and how much of it can actually pay for your goals." acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add asset</button>} />
      <Kpis items={kpis} />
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
      {modal ? <AssetModal row={modal.id ? modal : null} onClose={() => setModal(null)} onSave={(row) => {
        const next = modal.id ? rows.map((r) => (r.id === modal.id ? { ...r, ...row } : r)) : [...rows, { ...row, id: `temp_${Date.now()}` }]
        saveRows(next)
      }} /> : null}
    </>
  )
}

function AssetModal({ row, onClose, onSave }) {
  const [step, setStep] = useState(row ? 1 : 0)
  const [form, setForm] = useState({
    name: row?.name || '',
    cat: row?.cat || '',
    tag: row?.tag || 'Investment',
    val: row?.val || '',
    sip: row?.sip || '',
    freq: row?.freq || 'Monthly',
    ret: row?.ret ?? '',
    notes: row?.notes || '',
  })
  return (
    <Modal title={row ? 'Edit asset' : 'Add asset'} onClose={onClose} foot={step === 0 ? null : (
      <>
        <span className="sp" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn pri" onClick={() => {
          if (!form.name || !(Number(form.val) >= 0)) { toast.error('Enter a name and value'); return }
          onSave({ ...form, val: Number(form.val) || 0, sip: Number(form.sip) || 0, ret: Number(form.ret) || 0 })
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
              {['Personal', 'Emergency', 'Investment', 'Retirement'].map((p) => <option key={p}>{p}</option>)}
            </select>
          </Field>
          <Field label="Current value"><input type="number" value={form.val} onChange={(e) => setForm({ ...form, val: e.target.value })} /></Field>
          <Field label="SIP amount"><input type="number" value={form.sip} onChange={(e) => setForm({ ...form, sip: e.target.value })} /></Field>
          <Field label="SIP frequency">
            <select value={form.freq} onChange={(e) => setForm({ ...form, freq: e.target.value })}>{FREQS.map((f) => <option key={f}>{f}</option>)}</select>
          </Field>
          <Field label="Expected return %"><input type="number" value={form.ret} onChange={(e) => setForm({ ...form, ret: e.target.value })} /></Field>
          <Field label="Notes" full><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
        </div>
      )}
    </Modal>
  )
}

export function WorkPage({ tab }) {
  const { data, persist, S, owned, engine } = usePlan()
  const gate = useSignGate()
  const navigate = useNavigate()
  const rows = data.work?.ROWS || []
  const [modal, setModal] = useState(null)
  const year = rows.reduce((s, r) => s + (Number(r.amt) || 0), 0)
  const month = year / 12
  const left = (S.workTill || 0) - (S.age || 0)

  const saveRows = async (next) => {
    const ok = await persist('work', { ...data.work, ROWS: next, AGE: data.work?.AGE || S.age })
    if (ok) { toast.success('Saved'); setModal(null) }
  }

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
        if (age > Number(r.end || 65)) return 0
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
        <div className="body"><div className="card fill">
          <div className="tw">
            <table className="t">
              <thead><tr><th>Source</th><th className="num">A year</th><th className="num">Grows</th><th className="num">Until age</th><th>Notes</th><th>Actions</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="nm">{r.name}{r.locked ? <span className="ss">Linked to profile</span> : null}</td>
                    <td className="num">{amt(r.amt)}</td>
                    <td className="num">{pct(r.g, 1)}</td>
                    <td className="num">{r.end}</td>
                    <td>{r.notes}</td>
                    <td>
                      <button type="button" className="link" onClick={() => gate(() => setModal(r))}>Edit</button>
                      {!r.locked ? <button type="button" className="link red" onClick={() => gate(() => saveRows(rows.filter((x) => x.id !== r.id)))}>Remove</button> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div></div>
        {modal ? <IncomeModal row={modal.id ? modal : null} onClose={() => setModal(null)} onSave={(row) => {
          const next = modal.id ? rows.map((r) => (r.id === modal.id ? { ...r, ...row } : r)) : [...rows, { ...row, id: `temp_${Date.now()}`, locked: false }]
          saveRows(next)
        }} /> : null}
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
                  <div style={{ flex: 1 }}><b>{r.name}</b><div className="muted" style={{ fontSize: 12.5 }}>{amt(r.amt)} a year · grows {pct(r.g, 1)} · until {r.end}</div></div>
                  <button type="button" className="link" onClick={() => gate(() => setModal(r))}>Edit</button>
                </div>
              </div>
            ))}
            <button type="button" className="btn" style={{ borderStyle: 'dashed', minHeight: 46 }} onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add another income source</button>
          </div>
        </div>
      </div>
      {modal ? <IncomeModal row={modal.id ? modal : null} onClose={() => setModal(null)} onSave={(row) => {
        const next = modal.id ? rows.map((r) => (r.id === modal.id ? { ...r, ...row } : r)) : [...rows, { ...row, id: `temp_${Date.now()}`, locked: false }]
        saveRows(next)
      }} /> : null}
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
          onSave({ ...form, amt: Number(form.amt) || 0, g: Number(form.g) || 0, end: Number(form.end) || 65 })
        }}>Save</button>
      </>
    )}
    >
      <div className="fgrid">
        <Field label="Name" full><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} disabled={row?.locked && row?.kind === 'salary'} /></Field>
        <Field label="Amount a year"><input type="number" value={form.amt} onChange={(e) => setForm({ ...form, amt: e.target.value })} /></Field>
        <Field label="Grows a year %"><input type="number" value={form.g} onChange={(e) => setForm({ ...form, g: e.target.value })} /></Field>
        <Field label="Until age"><input type="number" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></Field>
        <Field label="Notes" full><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  )
}

export function GoalsPage({ tab }) {
  const { data, persist, S, owned, position } = usePlan()
  const gate = useSignGate()
  const rows = data.goals?.ROWS || []
  const [idx, setIdx] = useState(0)
  const [modal, setModal] = useState(null)
  const age = S.age || data.goals?.AGE || 0
  const leftMonth = ((position.salary || 0) - (position.outgo || 0)) / 12

  const saveRows = async (next) => {
    const ok = await persist('goals', { ...data.goals, ROWS: next, AGE: age, RET: data.goals?.RET || S.gRet })
    if (ok) { toast.success('Saved'); setModal(null) }
  }

  const monthlyNeed = (g) => {
    const yrs = Math.max(1, (Number(g.at) || age) - age)
    const future = (Number(g.cost) || 0) * Math.pow(1 + (Number(g.inf) || 0) / 100, yrs)
    const r = ((Number(data.goals?.RET) || S.gRet || 0) / 100) / 12
    const n = yrs * 12
    if (r === 0) return future / n
    return future * r / (Math.pow(1 + r, n) - 1)
  }

  if (tab === 'afford') {
    const need = rows.reduce((s, g) => s + monthlyNeed(g), 0)
    return (
      <>
        <Head title="Can I afford all my goals?" sub="Money left after spending and EMIs, shared out in order of importance." />
        <Kpis items={[
          { label: 'Left to save a month', value: owned ? inr(leftMonth) : '–', sub: `take-home ${inr((position.salary || 0) / 12)} − spending and EMIs` },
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
            <div className="check" key={g.id}><span className="tag">{thisYear() + Math.max(0, (g.at || age) - age)}</span><span style={{ flex: 1 }}>{g.name}</span><b>{amt(g.cost)}</b></div>
          ))}
        </div></div>
      </>
    )
  }

  if (tab === 'table') {
    return (
      <>
        <Head title="Goals table" acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add goal</button>} />
        <div className="body"><div className="card fill"><div className="tw">
          <table className="t">
            <thead><tr><th>Goal</th><th>Type</th><th>Flexibility</th><th className="num">Cost today</th><th className="num">At age</th><th>Actions</th></tr></thead>
            <tbody>
              {rows.map((g) => (
                <tr key={g.id}>
                  <td className="nm">{g.name}</td><td>{g.cat}</td><td>{g.flex}</td>
                  <td className="num">{amt(g.cost)}</td><td className="num">{g.at}</td>
                  <td>
                    <button type="button" className="link" onClick={() => gate(() => setModal(g))}>Edit</button>
                    <button type="button" className="link red" onClick={() => gate(() => saveRows(rows.filter((x) => x.id !== g.id)))}>Remove</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div></div></div>
        {modal ? <GoalModal row={modal.id ? modal : null} age={age} onClose={() => setModal(null)} onSave={(row) => {
          const next = modal.id ? rows.map((r) => (r.id === modal.id ? { ...r, ...row } : r)) : [...rows, { ...row, id: `temp_${Date.now()}` }]
          saveRows(next)
        }} /> : null}
      </>
    )
  }

  const g = rows[idx]
  return (
    <>
      <Head title="My goals" sub="What you are saving towards." acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add goal</button>} />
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
              <div><small>You will need</small><b>{amt((Number(g.cost) || 0) * Math.pow(1 + (Number(g.inf) || 0) / 100, Math.max(0, (g.at || age) - age)))}</b></div>
              <div><small>Cost today</small><b>{amt(g.cost)}</b></div>
              <div><small>Put aside each month</small><b>{inr(monthlyNeed(g))}</b></div>
              <div><small>At age</small><b>{g.at}</b></div>
            </div>
            <div className="pager">
              <button type="button" className="btn sm" disabled={idx === 0} onClick={() => setIdx(idx - 1)}>Previous</button>
              <div className="dots">{rows.map((row, i) => <i key={row.id} className={i === idx ? 'on' : ''} />)}</div>
              <button type="button" className="btn sm" disabled={idx >= rows.length - 1} onClick={() => setIdx(idx + 1)}>Next</button>
            </div>
          </div>
        )}
      </div>
      {modal ? <GoalModal row={modal.id ? modal : null} age={age} onClose={() => setModal(null)} onSave={(row) => {
        const next = modal.id ? rows.map((r) => (r.id === modal.id ? { ...r, ...row } : r)) : [...rows, { ...row, id: `temp_${Date.now()}` }]
        saveRows(next)
      }} /> : null}
    </>
  )
}

function GoalModal({ row, age, onClose, onSave }) {
  const [step, setStep] = useState(row ? 1 : 0)
  const [form, setForm] = useState({
    name: row?.name || '',
    cat: row?.cat || 'Other',
    flex: row?.flex || 'Committed',
    cost: row?.cost || '',
    at: row?.at || '',
    span: row?.span || 1,
    inf: row?.inf ?? '',
    notes: row?.notes || '',
  })
  return (
    <Modal title={row ? 'Edit goal' : 'Add goal'} onClose={onClose} foot={step === 0 ? null : (
      <>
        <span className="sp" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn pri" onClick={() => {
          if (!form.name || !(Number(form.cost) > 0)) { toast.error('Enter a name and cost'); return }
          onSave({ ...form, cost: Number(form.cost) || 0, at: Number(form.at) || age, span: Number(form.span) || 1, inf: Number(form.inf) || 0 })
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
          <Field label="Price rise %"><input type="number" value={form.inf} onChange={(e) => setForm({ ...form, inf: e.target.value })} /></Field>
          <Field label="Notes" full><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
        </div>
      )}
    </Modal>
  )
}

export function LoansPage({ tab }) {
  const { data, persist, position, owned } = usePlan()
  const gate = useSignGate()
  const rows = data.loans?.ROWS || []
  const plan = data.loans?.PLAN || []
  const [modal, setModal] = useState(null)
  const [planModal, setPlanModal] = useState(null)
  const schedules = rows.map((l) => ({ l, s: loanSchedule(l) }))
  const owe = rows.reduce((s, l) => s + (Number(l.bal) || 0), 0)
  const emi = rows.reduce((s, l) => s + monthlyOf(l.emi, l.freq), 0)
  const last = schedules.length ? Math.max(...schedules.map((x) => x.s.lastYear)) : null
  const interest = schedules.reduce((s, x) => s + x.s.interest, 0)
  const th = (position.salary || 0) / 12
  const p = th ? emi / th * 100 : 0

  const saveNow = async (next) => {
    const ok = await persist('loans', { ...data.loans, ROWS: next, PLAN: plan })
    if (ok) { toast.success('Saved'); setModal(null) }
  }
  const savePlanRows = async (next) => {
    const ok = await persist('loans', { ...data.loans, ROWS: rows, PLAN: next })
    if (ok) { toast.success('Saved'); setPlanModal(null) }
  }

  if (tab === 'plan') {
    return (
      <>
        <Head title="Loans I plan to take" sub="Future borrowing, kept separate from loans you already have." acts={<button type="button" className="btn pri" onClick={() => gate(() => setPlanModal({}))}><BoxIcon name="plus" />Add planned loan</button>} />
        <div className="body">
          {!plan.length ? <Empty>No planned loans.</Empty> : plan.map((l) => (
            <div className="card" key={l.id}>
              <div className="row"><b style={{ flex: 1 }}>{l.name || l.cat}</b><span>{l.start}</span></div>
              <div className="dl"><div>Amount</div><div>{amt(l.bal)}</div><div>EMI</div><div>{inr(l.emi)}</div></div>
              <button type="button" className="link" onClick={() => gate(() => setPlanModal(l))}>Edit</button>
              <button type="button" className="link red" onClick={() => gate(() => savePlanRows(plan.filter((x) => x.id !== l.id)))}>Remove</button>
            </div>
          ))}
        </div>
        {planModal ? <LoanModal planned row={planModal.id ? planModal : null} onClose={() => setPlanModal(null)} onSave={(row) => {
          const next = planModal.id ? plan.map((r) => (r.id === planModal.id ? { ...r, ...row } : r)) : [...plan, { ...row, id: `temp_${Date.now()}` }]
          savePlanRows(next)
        }} /> : null}
      </>
    )
  }

  if (tab === 'path') {
    return (
      <>
        <Head title="Debt-free path" sub="When current loans finish if you keep paying the saved EMIs." />
        <Kpis items={[
          { label: 'Only the loans you have now', value: last ? `Loan-free by ${last}` : '–', sub: `${amt(interest)} interest on ${amt(owe)}`, cls: 'hl' },
        ]} />
        <div className="body"><div className="card fill">
          {!rows.length ? <Empty>No loans to chart.</Empty> : (
            <LineChart
              ages={Array.from({ length: Math.max(1, (last || thisYear()) - thisYear() + 1) }, (_, i) => thisYear() + i)}
              series={[{ name: 'Balance', color: '#D64545', v: Array.from({ length: Math.max(1, (last || thisYear()) - thisYear() + 1) }, (_, i) => Math.max(0, owe * (1 - i / Math.max(1, (last || thisYear()) - thisYear())))) }]}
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
        <div className="body"><div className="card fill"><div className="tw">
          <table className="t">
            <thead><tr><th>Lender</th><th>Name</th><th>Type</th><th className="num">Balance</th><th className="num">Rate</th><th className="num">EMI</th><th>Actions</th></tr></thead>
            <tbody>
              {rows.map((l) => (
                <tr key={l.id}>
                  <td>{l.prov}</td><td className="nm">{l.name}</td><td>{l.cat}</td>
                  <td className="num">{amt(l.bal)}</td><td className="num">{pct(l.rate, 1)}</td><td className="num">{inr(l.emi)}</td>
                  <td>
                    <button type="button" className="link" onClick={() => gate(() => setModal(l))}>Edit</button>
                    <button type="button" className="link red" onClick={() => gate(() => saveNow(rows.filter((x) => x.id !== l.id)))}>Remove</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div></div></div>
        {modal ? <LoanModal row={modal.id ? modal : null} onClose={() => setModal(null)} onSave={(row) => {
          const next = modal.id ? rows.map((r) => (r.id === modal.id ? { ...r, ...row } : r)) : [...rows, { ...row, id: `temp_${Date.now()}` }]
          saveNow(next)
        }} /> : null}
      </>
    )
  }

  return (
    <>
      <Head title="Loans I have now" sub={`Loans you are paying EMIs on today.${plan.length ? ` You also have ${plan.length} planned loan${plan.length > 1 ? 's' : ''}.` : ''}`} acts={<button type="button" className="btn pri" onClick={() => gate(() => setModal({}))}><BoxIcon name="plus" />Add a loan</button>} />
      <Kpis items={[
        { label: 'You still owe', value: owned ? amt(owe) : '–', sub: `${rows.length} loans` },
        { label: 'You pay every month', value: owned ? inr(emi) : '–', sub: 'in EMIs' },
        { label: 'All these loans end by', value: last || '–', sub: last ? `${last - thisYear()} years` : '' },
        { label: 'Interest still to pay', value: owned ? amt(interest) : '–', sub: 'the banks’ charge, from today' },
      ]} />
      <div className="card" style={{ flex: 'none', padding: '12px 18px' }}>
        <div className="ch" style={{ margin: 0 }}><h3>How much of your income goes to EMIs?</h3></div>
        <p style={{ margin: '2px 0 0' }}>Out of every <b>₹100</b> you take home, <b>{owned ? `₹${Math.round(p)}` : '–'}</b> goes to EMIs.</p>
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
            return (
              <div className="card" key={l.id}>
                <b>{l.name || l.cat}</b>
                <div className="muted">{l.prov} · {l.cat}</div>
                <div className="dl" style={{ marginTop: 8 }}>
                  <div>Still owe</div><div>{amt(l.bal)}</div>
                  <div>EMI</div><div>{inr(monthlyOf(l.emi, l.freq))}</div>
                  <div>Rate</div><div>{pct(l.rate, 1)}</div>
                  <div>Ends</div><div>{s.lastYear}</div>
                </div>
                <button type="button" className="link" onClick={() => gate(() => setModal(l))}>Edit</button>
                <button type="button" className="link red" onClick={() => gate(() => saveNow(rows.filter((x) => x.id !== l.id)))}>Remove</button>
              </div>
            )
          })}
          {!rows.length ? <div className="empty">No loans yet. Add one to see when you will be loan-free.</div> : null}
        </div>
      </div>
      {modal ? <LoanModal row={modal.id ? modal : null} onClose={() => setModal(null)} onSave={(row) => {
        const next = modal.id ? rows.map((r) => (r.id === modal.id ? { ...r, ...row } : r)) : [...rows, { ...row, id: `temp_${Date.now()}` }]
        saveNow(next)
      }} /> : null}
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
        <button type="button" className="btn pri" onClick={() => onSave({ ...form, bal: Number(form.bal) || 0, rate: Number(form.rate) || 0, emi: Number(form.emi) || 0, start: Number(form.start) || thisYear() + 1 })}>Save</button>
      </>
    )}
    >
      <div className="fgrid">
        <Field label="Lender"><input value={form.prov} onChange={(e) => setForm({ ...form, prov: e.target.value })} /></Field>
        <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Type"><select value={form.cat} onChange={(e) => setForm({ ...form, cat: e.target.value })}>{LOAN_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="Balance / principal"><input type="number" value={form.bal} onChange={(e) => setForm({ ...form, bal: e.target.value })} /></Field>
        <Field label="Rate %"><input type="number" value={form.rate} onChange={(e) => setForm({ ...form, rate: e.target.value })} /></Field>
        <Field label="EMI"><input type="number" value={form.emi} onChange={(e) => setForm({ ...form, emi: e.target.value })} /></Field>
        {planned ? <Field label="Start year"><input type="number" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} /></Field> : <Field label="End year"><input type="number" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></Field>}
        <Field label="Notes" full><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  )
}

export function ExpensesPage({ tab }) {
  const { data, persist, position, S, owned } = usePlan()
  const gate = useSignGate()
  const rows = data.expenses?.ROWS || []
  const loans = data.loans?.ROWS || []
  const [q, setQ] = useState('')
  const [type, setType] = useState('')
  const [modal, setModal] = useState(null)
  const loanLinked = (row) => Boolean(row?.loanId || row?.loan_id)
  const th = (position.salary || 0) / 12
  const emi = loans.reduce((s, l) => s + monthlyOf(l.emi, l.freq), 0)
  const spend = rows.filter((r) => !loanLinked(r)).reduce((s, r) => s + monthlyOf(r.amt, r.freq), 0)
  const planned = spend + emi
  const left = th - planned
  const needs = rows.filter((r) => (r.type || 'Need') === 'Need' && !loanLinked(r)).reduce((s, r) => s + monthlyOf(r.amt, r.freq), 0)
  const wants = rows.filter((r) => r.type === 'Want' && !loanLinked(r)).reduce((s, r) => s + monthlyOf(r.amt, r.freq), 0)
  const T = th || 1

  const saveRows = async (next) => {
    const kept = rows.filter((row) => loanLinked(row) && !next.some((item) => String(item.id) === String(row.id)))
    const ok = await persist('expenses', { ...data.expenses, ROWS: [...next, ...kept], AGE: data.expenses?.AGE || S.age, LIFE: data.expenses?.LIFE || S.lifeTo, GINF: data.expenses?.GINF || S.gInf })
    if (ok) { toast.success('Saved'); setModal(null) }
  }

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
    const y60 = Math.max(0, 60 - (S.age || 0))
    const infl = (S.gInf || 0) / 100
    const at60 = today * Math.pow(1 + infl, y60) / Math.pow(1 + infl, y60)
    return (
      <>
        <Head title="Spending in future" sub={`What your life will cost each year, from now to age ${S.lifeTo || '–'}.`} />
        <Kpis items={[
          { label: 'Spend today', value: owned ? amt(today) : '–', sub: 'a year, incl. EMIs' },
          { label: 'At age 60', value: owned && S.age ? amt(at60) : '–', sub: 'in today’s money' },
          { label: 'Prices rise', value: S.gInf != null ? `${pct(S.gInf, 1)} a year` : '–', sub: 'from growth assumptions' },
        ]} />
        <div className="body"><div className="card fill">
          <LineChart
            ages={Array.from({ length: Math.max(1, (S.lifeTo || 0) - (S.age || 0) + 1) }, (_, i) => (S.age || 0) + i)}
            series={[{ name: 'Spend', color: '#2F6FDE', v: Array.from({ length: Math.max(1, (S.lifeTo || 0) - (S.age || 0) + 1) }, (_, i) => today * Math.pow(1 + infl, i) / Math.pow(1 + infl, i)) }]}
          />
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
        <div className="kpi"><div className="l">Planned spend a month</div><div className="v">{owned ? inr(planned) : '–'}</div><div className="s">incl. {owned ? inr(emi) : '–'} EMIs</div></div>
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
            <span><i style={{ background: '#D64545' }} />Loan EMIs <b>{owned ? `₹${Math.round(emi / T * 100)}` : '–'}</b></span>
            <span><i style={{ background: '#E9A23B' }} />Wants <b>{owned ? `₹${Math.round(wants / T * 100)}` : '–'}</b></span>
            <span><i style={{ background: '#2A9D8F' }} />Savings <b>{owned ? `₹${Math.round(Math.max(0, left) / T * 100)}` : '–'}</b></span>
          </div>
          <div className="s">BOX guide: needs + EMIs under ₹60 · savings ₹20+</div>
        </div>
      </div>
      <div className="body"><div className="card fill">
        <div className="toolbar">
          <input className="inp" placeholder="Search expense…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 200 }} />
          <select className="sel" value={type} onChange={(e) => setType(e.target.value)}>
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
                    <td>age {r.from}–{r.to}</td>
                    <td className="num">{pct(r.inf, 1)}</td>
                    <td>{r.notes}</td>
                    <td>
                      <button type="button" className="link" onClick={() => gate(() => setModal(r))}>Edit</button>
                      <button type="button" className="link red" onClick={() => gate(() => saveRows(rows.filter((x) => x.id !== r.id)))}>Remove</button>
                    </td>
                  </tr>
                ))}
                {loans.map((l) => (
                  <tr key={`loan-${l.id}`}>
                    <td className="nm">{l.name || l.cat} EMI</td>
                    <td><span className="tag red">EMI</span></td>
                    <td className="num">{inr(l.emi)}</td>
                    <td>{l.freq}</td>
                    <td className="num"><b>{inr(monthlyOf(l.emi, l.freq))}</b></td>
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
      {modal ? <ExpenseModal row={modal.id ? modal : null} age={S.age} life={S.lifeTo} onClose={() => setModal(null)} onSave={(row) => {
        const next = modal.id ? rows.map((r) => (r.id === modal.id ? { ...r, ...row } : r)) : [...rows, { ...row, id: `temp_${Date.now()}` }]
        saveRows(next)
      }} /> : null}
    </>
  )
}

function ExpenseModal({ row, age, life, onClose, onSave }) {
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
          onSave({ ...form, amt: Number(form.amt) || 0, inf: Number(form.inf) || 0, from: Number(form.from) || age, to: Number(form.to) || life })
        }}>Save</button>
      </>
    )}
    >
      <div className="fgrid">
        <Field label="Expense" full><input value={form.sub} onChange={(e) => setForm({ ...form, sub: e.target.value })} /></Field>
        <Field label="Type"><select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{EXPENSE_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="Amount"><input type="number" value={form.amt} onChange={(e) => setForm({ ...form, amt: e.target.value })} /></Field>
        <Field label="How often"><select value={form.freq} onChange={(e) => setForm({ ...form, freq: e.target.value })}>{FREQS.map((f) => <option key={f}>{f}</option>)}</select></Field>
        <Field label="Grows a year %"><input type="number" value={form.inf} onChange={(e) => setForm({ ...form, inf: e.target.value })} /></Field>
        <Field label="From age"><input type="number" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} /></Field>
        <Field label="To age"><input type="number" value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} /></Field>
        <Field label="Notes" full><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  )
}
