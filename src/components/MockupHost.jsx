import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTheme } from 'next-themes'
import { toast } from 'sonner'
import AuthModal from './AuthModal'
import { useAuth } from '../contexts/AuthContext'
import { useAdminUser } from '../contexts/AdminUserContext'
import { loadMockupState, mockupSrc, saveMockupState } from '../lib/mockupSync'
import { planMessage } from '../lib/frameMessages'
import ApiService from '../services/api'

const SignedInLoans = import.meta.env.VITE_LOANS_V2 === 'true'
  ? React.lazy(() => import('../loans/SignedInLoans'))
  : null

export default function MockupHost(props) {
  const { isAuthenticated, user, admin, loading } = useAuth()
  const client = useAdminUser()
  const staff = !!(client?.userId && admin)
  if (props.page === 'loans' && SignedInLoans) {
    if (loading) return <p role="status">Opening loans…</p>
    if (staff || (!client?.userId && isAuthenticated && user?.id)) {
      return <React.Suspense fallback={<p role="status">Opening loans…</p>}>
        <SignedInLoans key={staff ? 'staff-' + admin.id + '-' + client.userId : 'client-' + user.id}
          client={staff ? client : null} {...props} />
      </React.Suspense>
    }
  }
  return <LegacyMockup {...props} />
}

function LegacyMockup({ page, accountLabel, onNavigate, onExit }) {
  const navigate = useNavigate()
  const { theme, resolvedTheme, setTheme } = useTheme()
  const { user, isAuthenticated, logout, loading: authLoading, admin } = useAuth()
  const adminUser = useAdminUser()
  const isAdminMode = !!adminUser?.userId
  const effectiveUserId = isAdminMode ? adminUser.userId : (user?.id || null)
  const owned = isAuthenticated || isAdminMode
  const iframeRef = useRef(null)
  const pendingSaveRef = useRef(null)
  const hydratedRef = useRef(false)
  const appliedRef = useRef(false)
  const statePromiseRef = useRef(null)
  const hydrateGenRef = useRef(0)
  const persistChainRef = useRef(Promise.resolve())
  const pageRef = useRef(page)
  const [authOpen, setAuthOpen] = useState(false)
  const [authMode, setAuthMode] = useState('signin')
  const [planReady, setPlanReady] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const baseSrc = mockupSrc(page)
  const src = owned ? `${baseSrc}?owned=1` : baseSrc
  const displayName = accountLabel || user?.name || user?.email || null
  const [themeReady, setThemeReady] = useState(false)
  const loggingOutRef = useRef(false)
  pageRef.current = page

  useEffect(() => {
    setThemeReady(true)
  }, [])

  const activeTheme = !themeReady
    ? null
    : ((resolvedTheme || theme || 'light') === 'dark' ? 'dark' : 'light')

  const api = () => iframeRef.current?.contentWindow?.__LIFEMAP__
  const syncOpts = isAdminMode ? { admin: true } : {}
  const hydrateRef = useRef(null)

  const pushTheme = useCallback((mode) => {
    const next = mode === 'dark' ? 'dark' : 'light'
    try {
      api()?.setTheme?.(next)
    } catch {
      /* iframe may not be ready */
    }
  }, [])

  const applyBridgeChrome = useCallback((bridge, themeMode = activeTheme) => {
    if (!bridge) return
    if (loggingOutRef.current || (!isAuthenticated && !isAdminMode)) {
      bridge.setAccount(null)
    } else if (displayName) {
      bridge.setAccount(displayName)
    } else if (isAdminMode) {
      bridge.setAccount(accountLabel || 'Client')
    } else {
      // Signed in but name/email not loaded yet — keep Sign in until we have a real label
      bridge.setAccount(null)
    }
    if (themeMode) bridge.setTheme?.(themeMode)
  }, [displayName, activeTheme, isAuthenticated, isAdminMode, accountLabel])

  const hydrate = useCallback(async (userId) => {
    const bridge = api()
    if (!bridge) return
    if (loggingOutRef.current) {
      bridge.setAccount(null)
      return
    }
    const id = userId || effectiveUserId
    const gen = hydrateGenRef.current
    if (!id) {
      hydratedRef.current = true
      appliedRef.current = true
      bridge.setAccount(null)
      if (themeReady && activeTheme) bridge.setTheme?.(activeTheme)
      if (gen === hydrateGenRef.current) setPlanReady(true)
      return
    }
    if (appliedRef.current) {
      applyBridgeChrome(bridge)
      if (gen === hydrateGenRef.current && hydratedRef.current) setPlanReady(true)
      return
    }
    appliedRef.current = true
    try {
      const pending = statePromiseRef.current
      const state = pending ? await pending : await loadMockupState(page, id, syncOpts)
      if (gen !== hydrateGenRef.current) {
        appliedRef.current = false
        return
      }
      if (loggingOutRef.current) {
        bridge.setAccount(null)
        return
      }
      if (!state) throw new Error('Plan data unavailable')
      bridge.setState(state)
      applyBridgeChrome(bridge)
      hydratedRef.current = true
      setLoadFailed(false)
      setPlanReady(true)
    } catch {
      if (gen !== hydrateGenRef.current) return
      // An incomplete plan must never be saved as an empty one on navigation.
      appliedRef.current = false
      hydratedRef.current = false
      setPlanReady(false)
      setLoadFailed(true)
    }
  }, [page, effectiveUserId, isAdminMode, applyBridgeChrome, themeReady, activeTheme])
  hydrateRef.current = hydrate

  useEffect(() => {
    if (!planReady || !activeTheme) return
    pushTheme(activeTheme)
  }, [activeTheme, planReady, page, pushTheme])

  const persist = useCallback((state, quiet, userId) => {
    const pageAtCall = pageRef.current
    const job = persistChainRef.current.then(async () => {
      if (pageRef.current !== pageAtCall) return
      const snapshot = api()?.getState() || state
      const id = userId || effectiveUserId
      if (!id) {
        pendingSaveRef.current = snapshot
        setAuthMode('signin')
        setAuthOpen(true)
        return
      }
      if (!hydratedRef.current) {
        if (!quiet) toast.message('Still loading your plan')
        return
      }
      try {
        await saveMockupState(pageAtCall, id, snapshot, syncOpts)
        applyBridgeChrome(api())
        if (!quiet) toast.success('Plan saved')
      } catch (error) {
        console.error('Failed to save mockup', error)
        toast.error(error.message || 'Could not save your plan')
      }
    })
    persistChainRef.current = job.catch(() => {})
    return job
  }, [effectiveUserId, isAdminMode, applyBridgeChrome])

  // Audit trail: a signed-in client opened their plan. Staff views are logged by ClientPlanView
  // (the server de-duplicates repeats, so page changes do not flood the log).
  useEffect(() => {
    if (isAdminMode || !isAuthenticated || !user?.id) return
    ApiService.logPlanView().catch(() => { /* logging must never block the plan */ })
  }, [isAdminMode, isAuthenticated, user?.id])

  useEffect(() => {
    hydrateGenRef.current += 1
    hydratedRef.current = false
    appliedRef.current = false
    persistChainRef.current = Promise.resolve()
    setLoadFailed(false)
    setPlanReady(false)
    if (effectiveUserId) {
      statePromiseRef.current = loadMockupState(page, effectiveUserId, syncOpts).catch(() => null)
    } else {
      statePromiseRef.current = null
      if (!authLoading) setPlanReady(true)
    }
  }, [page, effectiveUserId, isAdminMode])

  useEffect(() => {
    if (effectiveUserId || authLoading) return
    setPlanReady(true)
  }, [authLoading, effectiveUserId])

  useEffect(() => {
    const recover = () => {
      if (document.hidden || loggingOutRef.current) return
      const frame = iframeRef.current
      if (!frame) return
      try {
        if (frame.contentWindow?.__LIFEMAP__) {
          hydrateRef.current?.()
          return
        }
        const doc = frame.contentDocument
        if (!doc || doc.readyState !== 'complete') return
      } catch {
        return
      }
      appliedRef.current = false
      hydratedRef.current = false
      setPlanReady(false)
      const current = frame.getAttribute('src')
      if (current) frame.setAttribute('src', current)
    }
    document.addEventListener('visibilitychange', recover)
    window.addEventListener('pageshow', recover)
    return () => {
      document.removeEventListener('visibilitychange', recover)
      window.removeEventListener('pageshow', recover)
    }
  }, [])

  useEffect(() => {
    if (loggingOutRef.current || (!isAuthenticated && !isAdminMode)) {
      api()?.setAccount(null)
    } else if (displayName) {
      api()?.setAccount(displayName)
    }
  }, [isAuthenticated, isAdminMode, displayName])

  useEffect(() => {
    if (authLoading || isAdminMode) return
    if (admin?.role === 'super_admin') {
      navigate('/super-admin', { replace: true })
      return
    }
    if (admin) {
      navigate('/admin', { replace: true })
      return
    }
  }, [authLoading, admin, isAdminMode, navigate])

  useEffect(() => {
    if (authOpen) return
    if (pendingSaveRef.current) return
    if (effectiveUserId) hydrate(effectiveUserId)
  }, [authOpen, hydrate, effectiveUserId])

  const onAuthenticated = useCallback(async ({ mode, user: authed } = {}) => {
    const id = authed?.id
    const pending = pendingSaveRef.current
    if (mode === 'register' && pending && id) {
      try {
        await saveMockupState(page, id, pending)
        pendingSaveRef.current = null
        hydratedRef.current = true
        appliedRef.current = true
        setAuthOpen(false)
        const bridge = api()
        if (bridge && pending) bridge.setState(pending)
        if (bridge) bridge.setAccount(authed?.name || authed?.email || 'Account')
        setPlanReady(true)
        toast.success('Plan saved')
      } catch (error) {
        pendingSaveRef.current = null
        setAuthOpen(false)
        setPlanReady(true)
        console.error('Failed to save mockup after register', error)
        toast.error(error.message || 'Could not save your plan')
      }
      return
    }
    pendingSaveRef.current = null
    setAuthOpen(false)
    if (id) await hydrate(id)
  }, [hydrate, page])

  useEffect(() => {
    const onMessage = (event) => {
      const data = planMessage(event, iframeRef.current, page)
      if (!data || loggingOutRef.current) return

      if (data.type === 'ready') {
        appliedRef.current = false
        const mode = (resolvedTheme || theme || localStorage.getItem('theme') || 'light') === 'dark'
          ? 'dark'
          : 'light'
        pushTheme(mode)
        if (!pendingSaveRef.current) hydrate()
        return
      }
      if (data.type === 'navigate' && data.payload?.path) {
        const path = data.payload.path
        const snapshot = owned && hydratedRef.current ? (api()?.getState() || null) : null
        const leaving = page
        const id = effectiveUserId
        const go = () => {
          if (onNavigate) onNavigate(path)
          else navigate(path)
        }
        go()
        if (snapshot && id) {
          saveMockupState(leaving, id, snapshot, syncOpts).catch((error) => {
            console.error('Failed to save before leaving page', error)
          })
        }
        return
      }
      if (data.type === 'logout') {
        if (onExit) {
          onExit()
          return
        }
        loggingOutRef.current = true
        try { api()?.setAccount(null) } catch { /* ignore */ }
        logout()
          .catch(() => { /* local clear already done */ })
          .finally(() => {
            try { api()?.setAccount(null) } catch { /* ignore */ }
            window.location.replace('/')
          })
        return
      }
      if (data.type === 'theme') {
        const next = data.payload?.theme === 'dark' ? 'dark' : 'light'
        setTheme(next)
        return
      }
      if (data.type === 'auth') {
        if (isAdminMode) {
          if (onNavigate) onNavigate('/profile')
          return
        }
        if (isAuthenticated) {
          navigate('/profile')
          return
        }
        const action = data.payload?.action
        setAuthMode(action === 'signup' || action === 'register' ? 'signup' : 'signin')
        setAuthOpen(true)
        return
      }
      if (data.type === 'save') {
        persist(data.payload, false)
        return
      }
      if (data.type === 'row-save' || data.type === 'row-delete') {
        persist(null, true)
        return
      }
      if (data.type === 'classify') {
        const description = String(data.payload?.description || '').trim()
        const rowId = data.payload?.id
        if (!description || !effectiveUserId) return
        const classify = isAdminMode
          ? ApiService.classifyExpenseForUser(description, effectiveUserId)
          : ApiService.classifyExpense(description, effectiveUserId)
        classify
          .then((result) => {
            api()?.applyClassify?.({
              id: rowId,
              category: result?.category || result?.subcategory || '',
              subcategory: result?.subcategory || '',
            })
          })
          .catch(() => { console.warn('Expense classification unavailable') })
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [hydrate, isAuthenticated, isAdminMode, logout, navigate, onNavigate, onExit, owned, page, persist, effectiveUserId, setTheme, pushTheme, resolvedTheme, theme])

  return (
    <div className={`lm-mockup-host${isAdminMode ? ' is-admin' : ''}`}>
      {loadFailed && owned ? (
        <div className="lm-mockup-loading" role="alert">
          <span>We couldn’t load the full plan. Saving is paused.</span>
          <button type="button" className="lm-btn" onClick={() => {
            setLoadFailed(false)
            statePromiseRef.current = null
            appliedRef.current = false
            hydrate()
          }}>Try again</button>
          <a href="/">Return home</a>
        </div>
      ) : planReady ? null : (
        <div className="lm-mockup-loading" role="status">Loading your plan…</div>
      )}
      <iframe
        key={src}
        ref={iframeRef}
        className="lm-mockup-frame"
        data-page={page}
        title="LifeMap"
        src={src}
        style={{ visibility: planReady ? 'visible' : 'hidden' }}
        onLoad={() => {
          appliedRef.current = false
          if (!pendingSaveRef.current) hydrate()
        }}
      />
      {isAdminMode ? null : (
        <AuthModal
          isOpen={authOpen}
          initialMode={authMode}
          onClose={() => {
            setAuthOpen(false)
            pendingSaveRef.current = null
          }}
          onAuthenticated={onAuthenticated}
        />
      )}
    </div>
  )
}
