import React, { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTheme } from 'next-themes'
import { toast } from 'sonner'
import { useAuth } from '../../contexts/AuthContext'
import { useAdminUser } from '../../contexts/AdminUserContext'
import { usePlan } from '../../contexts/planStore'
import { BOX_NAV, BOX_PAGES, pageFromPath, visibleTabs } from '../../lib/boxNav'
import { initials } from '../../lib/boxFormat'
import logoFull from '../../assets/box-logo-full.png'
import logoMark from '../../assets/box-logo-mark.png'
import BoxIcon from './BoxIcons'

export default function BoxShell({ children, tab, onTab, onNavigate, onExit, accountLabel, pageKey: forcedPageKey }) {
  const location = useLocation()
  const navigate = useNavigate()
  const { user, logout } = useAuth()
  const adminUser = useAdminUser()
  const { view, setViewMode, save, data, saving, owned, isAdminMode, canWrite, loadError } = usePlan()
  const { theme, setTheme, resolvedTheme } = useTheme()
  const pageKey = forcedPageKey || pageFromPath(location.pathname)
  const page = BOX_PAGES[pageKey] || BOX_PAGES.fp
  const tabs = visibleTabs(pageKey, view)
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('lifemap_side') === '1' } catch { return false }
  })
  const [menuOpen, setMenuOpen] = useState(false)

  const displayName = accountLabel
    || adminUser?.clientName
    || user?.name
    || user?.email
    || null

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === '[' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '') && !document.querySelector('.ov')) {
        setCollapsed((c) => {
          const next = !c
          try { localStorage.setItem('lifemap_side', next ? '1' : '0') } catch { /* ignore */ }
          return next
        })
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const close = () => setMenuOpen(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [])

  const insGaps = useMemo(() => {
    const rows = data.insurance || []
    const life = rows.some((r) => /term|life/i.test(r.policyType || ''))
    const health = rows.some((r) => /health|mediclaim|floater/i.test(r.policyType || ''))
    return (!life ? 1 : 0) + (!health ? 1 : 0)
  }, [data.insurance])

  const go = (path) => {
    if (onNavigate) onNavigate(path)
    else navigate(path)
  }

  const toggleSide = () => {
    setCollapsed((c) => {
      const next = !c
      try { localStorage.setItem('lifemap_side', next ? '1' : '0') } catch { /* ignore */ }
      return next
    })
  }

  const savePlan = async () => {
    if (!owned) {
      navigate(`${location.pathname}?signin=1`)
      return
    }
    if (!canWrite) {
      toast.error(loadError || 'Plan is still loading. Nothing was saved.')
      return
    }
    // Every edit is saved as it is made, so this only confirms what the server holds.
    const ok = await save(null)
    if (ok) toast.success('Your plan is saved')
  }

  const dark = (resolvedTheme || theme) === 'dark'

  return (
    <div className={`box-root ${view === 'simple' ? 'simple' : ''} ${dark ? 'dark' : ''}`}>
      <div className={`app ${collapsed ? 'collapsed' : ''}`}>
        <aside className="side">
          <div className="brand">
            <img className="logo-full" src={logoFull} alt="BOX Wealth Advisors" />
            <img className="logo-mark" src={logoMark} alt="BOX Wealth Advisors" />
            <div className="prod"><span>LifeMap</span><em>Financial planner</em></div>
          </div>
          <nav className="nav" id="nav">
            {BOX_NAV.map(([heading, items]) => (
              <React.Fragment key={heading}>
                <h6>{heading}</h6>
                {items.map(([key, label, icon, path]) => (
                  <a
                    key={key}
                    href={path}
                    className={pageKey === key ? 'on' : ''}
                    title={label}
                    onClick={(e) => { e.preventDefault(); go(path) }}
                  >
                    <BoxIcon name={icon} />
                    <span>{label}</span>
                    {key === 'insurance' && owned && insGaps ? <span className="pill">{insGaps}</span> : null}
                  </a>
                ))}
              </React.Fragment>
            ))}
          </nav>
          <div className="side-foot" title="LifeMap is an educational planning tool from BOX Wealth Advisors. Figures are illustrations based on the details and rates entered, not a forecast or a recommendation.">
            <b>Invest with Intent.</b> Educational planning tool – figures are illustrations, not advice.
          </div>
        </aside>
        <div className="main">
          <header className="top">
            <button type="button" className="iconbtn" id="sbt" aria-label="Show or hide the menu" title="Show / hide menu  ( [ )" onClick={toggleSide}>
              <BoxIcon name="side" />
            </button>
            {onExit ? <button type="button" className="btn sm" onClick={onExit}>← All clients</button> : null}
            <h2 id="ttl" className={tabs.length ? 'hastabs' : ''}>{page.title}</h2>
            {tabs.length ? (
              <div className="subtabs" id="tabs" role="tablist">
                {tabs.map((t) => (
                  <button key={t.k} type="button" role="tab" className={tab === t.k ? 'on' : ''} onClick={() => onTab(t.k)}>
                    {t.n}{t.adv ? <span className="adv">ADVISOR</span> : null}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="sp" />
            <div className="seg" id="viewseg">
              <button type="button" className={view === 'simple' ? 'on' : ''} onClick={() => setViewMode('simple')}>Simple view</button>
              <button type="button" className={view === 'advisor' ? 'on' : ''} onClick={() => setViewMode('advisor')}>Advisor view</button>
            </div>
            <div className="user" id="user">
              <span className="av">{displayName ? initials(displayName) : '?'}</span>
              <span className="nm">{displayName || (owned ? 'Signed in' : 'Sign in')}</span>
              <button type="button" className="link" id="umenu" aria-label="Account menu" onClick={(e) => { e.stopPropagation(); setMenuOpen((o) => !o) }}>▾</button>
              {menuOpen ? (
                <div className="menu open" id="menu">
                  <button type="button" onClick={() => go('/profile')}>Your profile</button>
                  <button type="button" onClick={() => go('/growth-assumptions')}>Growth assumptions</button>
                  <button type="button" onClick={() => go('/privacy-data')}>Privacy & Data</button>
                  <button type="button" onClick={() => setTheme(dark ? 'light' : 'dark')}>{dark ? 'Light mode' : 'Dark mode'}</button>
                  {!owned ? (
                    <button type="button" onClick={() => navigate(`${location.pathname}?signin=1`)}>Sign in</button>
                  ) : !isAdminMode ? (
                    <button type="button" onClick={async () => { await logout(); navigate('/') }}>Log out</button>
                  ) : null}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              className="btn pri"
              id="saveplan"
              onClick={savePlan}
              disabled={saving || (owned && !canWrite)}
              title={owned && !canWrite ? (loadError || 'Plan is still loading. Nothing can be saved.') : undefined}
            >
              <BoxIcon name="check" />
              {saving ? 'Saving…' : 'Save my plan'}
            </button>
          </header>
          <main className="content" id="content">
            <div className="screen">{children}</div>
          </main>
        </div>
      </div>
    </div>
  )
}
