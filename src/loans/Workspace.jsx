import { createElement, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { List, ChartNoAxesCombined, Waypoints, Plus, RefreshCw } from 'lucide-react'
import { analyse } from '../../shared/finance/index.js'
import Register from './Register'
import './loans.css'

const Record = lazy(() => import('./Record'))
const Analytics = lazy(() => import('./Analytics'))
const Improvement = lazy(() => import('./Improvement'))
const tabs = [
  ['Register', List],
  ['Analytics', ChartNoAxesCombined],
  ['Improvement', Waypoints],
]

export default function Workspace({ api }) {
  const [data, setData] = useState(null),
    [issue, setIssue] = useState('')
  const [tab, setTab] = useState('Register'),
    [visited, setVisited] = useState(['Register'])
  const [record, setRecord] = useState(null),
    [focusId, setFocusId] = useState(null)
  const [msg, notify] = useState(''),
    [busy, setBusy] = useState(false)
  const generation = useRef(0),
    first = useRef(true)
  const navigate = useCallback((key, id = null) => {
    setVisited((v) => (v.includes(key) ? v : [...v, key]))
    setTab(key)
    setFocusId(id)
  }, [])
  const refresh = useCallback(async () => {
    const ticket = ++generation.current
    setIssue('')
    setBusy(true)
    try {
      const result = await api('')
      if (generation.current !== ticket) return
      if (first.current && tabs.some(([t]) => t === result.preferences?.landing))
        navigate(result.preferences.landing)
      first.current = false
      setData(result)
    } catch (e) {
      if (generation.current === ticket) setIssue(e.message)
    } finally {
      if (generation.current === ticket) setBusy(false)
    }
  }, [api, navigate])
  useEffect(() => {
    refresh()
  }, [refresh])
  useEffect(() => {
    if (msg) {
      const t = setTimeout(() => notify(''), 4000)
      return () => clearTimeout(t)
    }
  }, [msg])
  const loans = useMemo(() => data?.loans.filter((l) => !l.archived) ?? [], [data])
  const snapshot = useMemo(() => data && analyse(loans, data.context), [loans, data])
  const openLoan = (id, field) => setRecord({ id, field })
  const savePrefs = async (patch) => {
    const preferences = await api('/preferences', 'PUT', { ...data.preferences, ...patch })
    setData((d) => ({ ...d, preferences }))
    notify('Preferences saved')
  }
  const props = { ...data, api, refresh, notify, loans, openLoan, focusId }
  return (
    <div className="lm-loans">
      <div className="lr-heading">
        <h1>Loans</h1>
        <button className="lr-icon" aria-label="Refresh loans" onClick={refresh} disabled={busy}>
          <RefreshCw size={16} />
        </button>
        {tab === 'Register' && data && (
          <button className="lr-btn primary" onClick={() => setRecord({ status: 'current' })}>
            <Plus size={17} />
            Add loan
          </button>
        )}
      </div>
      <nav className="lr-tabs" aria-label="Loans">
        {tabs.map(([title, Icon]) => (
          <button
            key={title}
            aria-current={tab === title ? 'page' : undefined}
            onClick={() => navigate(title)}
          >
            {createElement(Icon, { size: 17 })}
            {title}
          </button>
        ))}
      </nav>
      {issue && (
        <p role="alert" className="lr-error">
          {issue} <button onClick={refresh}>Retry</button>
        </p>
      )}
      {!data && !issue && <p role="status">Reading your loan records…</p>}
      {data && (
        <>
          <div hidden={tab !== 'Register'}>
            <Register
              {...props}
              all={data.loans}
              snapshot={snapshot}
              savePrefs={savePrefs}
              add={(status) => setRecord({ status })}
            />
          </div>
          <Suspense fallback={<p role="status">Loading…</p>}>
            {visited.includes('Analytics') && (
              <div hidden={tab !== 'Analytics'}>
                <Analytics {...props} focusId={tab === 'Analytics' ? focusId : null} />
              </div>
            )}
            {visited.includes('Improvement') && (
              <div hidden={tab !== 'Improvement'}>
                <Improvement {...props} focusId={tab === 'Improvement' ? focusId : null} />
              </div>
            )}
          </Suspense>
          {record && (
            <Suspense fallback={<p role="status">Opening record…</p>}>
              <Record
                {...props}
                initial={record}
                dismiss={() => setRecord(null)}
                navigate={(key) => {
                  setRecord(null)
                  navigate(key, record.id)
                }}
              />
            </Suspense>
          )}
        </>
      )}
      {msg && (
        <div className="lr-toast" role="status">
          {msg}
        </div>
      )}
    </div>
  )
}
