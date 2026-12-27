import React, { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { PlanProvider } from '../../contexts/PlanContext'
import { usePlan } from '../../contexts/planStore'
import { pageFromPath, visibleTabs } from '../../lib/boxNav'
import BoxShell from './BoxShell'
import SaveConflict from './SaveConflict'
import { FpPage, AssetsPage, WorkPage, GoalsPage, LoansPage, ExpensesPage } from '../../pages/box/BoxPlanPages'
import { InsuranceBoxPage, ProfileBoxPage, AssumptionsBoxPage, PrivacyBoxPage } from '../../pages/box/BoxSettingsPages'

function BoxRoutes({ pageKey, tab }) {
  const { loading, loadError, reload } = usePlan()
  if (loading) return <div className="empty">Loading your plan…</div>
  if (loadError) {
    return (
      <div className="empty">
        {loadError}
        <div style={{ marginTop: 10 }}>
          <button type="button" className="btn pri" onClick={() => reload()}>Try again</button>
        </div>
      </div>
    )
  }
  if (pageKey === 'fp') return <FpPage tab={tab} />
  if (pageKey === 'assets') return <AssetsPage tab={tab} />
  if (pageKey === 'work') return <WorkPage tab={tab} />
  if (pageKey === 'goals') return <GoalsPage tab={tab} />
  if (pageKey === 'loans') return <LoansPage tab={tab} />
  if (pageKey === 'expenses') return <ExpensesPage tab={tab} />
  if (pageKey === 'insurance') return <InsuranceBoxPage tab={tab} />
  if (pageKey === 'profile') return <ProfileBoxPage />
  if (pageKey === 'assumptions') return <AssumptionsBoxPage />
  if (pageKey === 'privacy') return <PrivacyBoxPage />
  return <FpPage tab={tab} />
}

function BoxInner({ pageKey: forcedPage, onNavigate, onExit, accountLabel }) {
  const location = useLocation()
  const { view } = usePlan()
  const pageKey = forcedPage || pageFromPath(location.pathname)
  const tabs = visibleTabs(pageKey, view)
  const [tab, setTab] = useState(tabs[0]?.k || null)

  useEffect(() => {
    const next = visibleTabs(pageKey, view)
    setTab((cur) => (next.some((t) => t.k === cur) ? cur : (next[0]?.k || null)))
  }, [pageKey, view])

  return (
    <BoxShell tab={tab} onTab={setTab} onNavigate={onNavigate} onExit={onExit} accountLabel={accountLabel} pageKey={pageKey}>
      <BoxRoutes pageKey={pageKey} tab={tab} />
      <SaveConflict />
    </BoxShell>
  )
}

export default function BoxApp(props) {
  return (
    <PlanProvider>
      <BoxInner {...props} />
    </PlanProvider>
  )
}
