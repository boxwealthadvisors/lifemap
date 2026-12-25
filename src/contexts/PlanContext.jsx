import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useAuth } from './AuthContext'
import { useAdminUser } from './AdminUserContext'
import ApiService from '../services/api'
import { emptyMockupState, loadMockupState, saveMockupState } from '../lib/mockupSync'
import { asList } from '../lib/planLinks'
import { runPlan, currentPosition, yearRows } from '../lib/planEngine'
import { PlanContext } from './planStore'

const emptyPlan = () => ({
  fp: emptyMockupState('fp'),
  assets: emptyMockupState('assets'),
  work: emptyMockupState('work'),
  goals: emptyMockupState('goals'),
  loans: emptyMockupState('loans'),
  expenses: emptyMockupState('expenses'),
  insurance: [],
  profile: null,
})

function ownerKeyOf(isAdminMode, userId) {
  if (!userId) return 'guest'
  return `${isAdminMode ? 'admin' : 'user'}:${userId}`
}

function mapInsurance(insRes) {
  return asList(insRes, 'insurance', 'policies', 'data').map((row) => ({
    id: row.id,
    policyType: row.policy_type || row.policyType || '',
    cover: Number(row.cover ?? row.cover_amount ?? 0),
    premium: Number(row.premium ?? 0),
    frequency: row.frequency || 'Yearly',
    provider: row.provider || '',
    policyNumber: row.policy_number || row.policyNumber || '',
    startDate: row.start_date || row.startDate || '',
    endDate: row.end_date || row.endDate || '',
    notes: row.notes || '',
  }))
}

export function PlanProvider({ children }) {
  const { user, isAuthenticated, loading: authLoading } = useAuth()
  const adminUser = useAdminUser()
  const isAdminMode = !!adminUser?.userId
  const userId = isAdminMode ? adminUser.userId : (user?.id || null)
  const owned = Boolean(userId)
  const ownerKey = ownerKeyOf(isAdminMode, userId)
  const syncOpts = useMemo(
    () => ({ admin: isAdminMode, skipLocalCache: true, strict: true }),
    [isAdminMode],
  )

  const [data, setData] = useState(emptyPlan)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [ready, setReady] = useState(false)
  const [loadError, setLoadError] = useState(null)
  const [boundOwner, setBoundOwner] = useState('guest')
  const [view, setView] = useState(() => {
    try {
      return localStorage.getItem('lifemap_view') === 'advisor' ? 'advisor' : 'simple'
    } catch {
      return 'simple'
    }
  })

  const genRef = useRef(0)
  const ownerRef = useRef(ownerKey)
  ownerRef.current = ownerKey

  const setViewMode = (next) => {
    setView(next)
    try { localStorage.setItem('lifemap_view', next) } catch { /* ignore */ }
  }

  const resetForOwner = useCallback((nextOwner) => {
    genRef.current += 1
    setData(emptyPlan())
    setReady(false)
    setLoadError(null)
    setSaving(false)
    setBoundOwner(nextOwner)
    setLoading(nextOwner !== 'guest')
  }, [])

  const loadAll = useCallback(async () => {
    const key = ownerRef.current
    const gen = genRef.current
    if (key === 'guest') {
      setData(emptyPlan())
      setReady(true)
      setLoadError(null)
      setLoading(false)
      setBoundOwner('guest')
      return
    }
    setLoading(true)
    setReady(false)
    try {
      const uid = key.slice(key.indexOf(':') + 1)
      const admin = key.startsWith('admin:')
      const opts = { admin, skipLocalCache: true, strict: true }
      const [fp, assets, work, goals, loans, expenses, profileRes, insRes] = await Promise.all([
        loadMockupState('fp', uid, opts),
        loadMockupState('assets', uid, opts),
        loadMockupState('work', uid, opts),
        loadMockupState('goals', uid, opts),
        loadMockupState('loans', uid, opts),
        loadMockupState('expenses', uid, opts),
        admin
          ? ApiService.getFinancialProfileForUser(uid)
          : ApiService.getFinancialProfile(uid),
        admin
          ? ApiService.getFinancialInsuranceForUser(uid)
          : ApiService.getFinancialInsurance(uid),
      ])
      if (!fp || !assets || !work || !goals || !loans || !expenses) {
        throw new Error('Could not load your plan')
      }
      if (gen !== genRef.current || ownerRef.current !== key) return
      setData({
        fp: fp || emptyMockupState('fp'),
        assets: assets || emptyMockupState('assets'),
        work: work || emptyMockupState('work'),
        goals: goals || emptyMockupState('goals'),
        loans: loans || emptyMockupState('loans'),
        expenses: expenses || emptyMockupState('expenses'),
        insurance: mapInsurance(insRes),
        profile: profileRes?.profile || null,
      })
      setLoadError(null)
      setReady(true)
      setBoundOwner(key)
    } catch (error) {
      if (gen !== genRef.current || ownerRef.current !== key) return
      setData(emptyPlan())
      setReady(false)
      setLoadError(error.message || 'Could not load your plan')
      toast.error(error.message || 'Could not load your plan')
    } finally {
      if (gen === genRef.current && ownerRef.current === key) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (authLoading) return
    resetForOwner(ownerKey)
    loadAll()
  }, [authLoading, ownerKey, resetForOwner, loadAll])

  const canWrite = Boolean(userId) && ready && !loadError && boundOwner === ownerKey && !loading

  const persist = useCallback(async (page, state) => {
    if (!userId) {
      toast.error('Sign in to save your plan')
      return false
    }
    if (!canWrite) {
      toast.error(loadError || 'Plan is still loading. Nothing was saved.')
      return false
    }
    if (page !== 'fp' && page !== 'insurance' && !Array.isArray(state?.ROWS) && page !== 'loans') {
      toast.error('Nothing to save')
      return false
    }
    if (page === 'loans' && !Array.isArray(state?.ROWS) && !Array.isArray(state?.PLAN)) {
      toast.error('Nothing to save')
      return false
    }
    const key = ownerKey
    const gen = genRef.current
    setSaving(true)
    try {
      await saveMockupState(page, userId, state, syncOpts)
      if (gen !== genRef.current || ownerRef.current !== key) return false
      await loadAll()
      return gen === genRef.current && ownerRef.current === key
    } catch (error) {
      toast.error(error.message || 'Could not save')
      return false
    } finally {
      if (gen === genRef.current) setSaving(false)
    }
  }, [userId, canWrite, loadError, ownerKey, syncOpts, loadAll])

  const saveInsurance = useCallback(async (rows) => {
    if (!userId) {
      toast.error('Sign in to save your plan')
      return false
    }
    if (!canWrite) {
      toast.error(loadError || 'Plan is still loading. Nothing was saved.')
      return false
    }
    if (!Array.isArray(rows)) {
      toast.error('Nothing to save')
      return false
    }
    const key = ownerKey
    const gen = genRef.current
    setSaving(true)
    try {
      const existing = data.insurance || []
      const nextIds = new Set(rows.filter((r) => r.id && !String(r.id).startsWith('temp_')).map((r) => String(r.id)))
      for (const row of existing) {
        if (!nextIds.has(String(row.id))) {
          if (isAdminMode) await ApiService.deleteFinancialInsuranceForUser(row.id, userId)
          else await ApiService.deleteFinancialInsurance(row.id)
        }
      }
      for (const row of rows) {
        const payload = {
          policy_type: row.policyType || 'Other',
          cover: Number(row.cover) || 0,
          premium: Number(row.premium) || 0,
          frequency: row.frequency || 'Yearly',
          provider: row.provider || null,
          policy_number: row.policyNumber || null,
          start_date: row.startDate || null,
          end_date: row.endDate || null,
          notes: row.notes || null,
        }
        if (row.id && !String(row.id).startsWith('temp_')) {
          if (isAdminMode) await ApiService.updateFinancialInsuranceForUser(row.id, payload, userId)
          else await ApiService.updateFinancialInsurance(row.id, payload)
        } else if (isAdminMode) {
          await ApiService.createFinancialInsuranceForUser(payload, userId)
        } else {
          await ApiService.createFinancialInsurance(payload)
        }
      }
      if (gen !== genRef.current || ownerRef.current !== key) return false
      await loadAll()
      return true
    } catch (error) {
      toast.error(error.message || 'Could not save insurance')
      return false
    } finally {
      if (gen === genRef.current) setSaving(false)
    }
  }, [userId, canWrite, loadError, ownerKey, data.insurance, isAdminMode, loadAll])

  const saveAssumptions = useCallback(async (values) => {
    if (!userId) {
      toast.error('Sign in to save your plan')
      return false
    }
    if (!canWrite) {
      toast.error(loadError || 'Plan is still loading. Nothing was saved.')
      return false
    }
    const key = ownerKey
    const gen = genRef.current
    setSaving(true)
    try {
      const body = {
        asset_growth_rate: values.assetGrowthRate,
        income_growth_rate: values.incomeGrowthRate,
        inflation_rate: values.inflationRate,
        equity_growth_rate: values.equityGrowthRate,
        debt_growth_rate: values.debtGrowthRate,
        lifespan_years: values.lifespanYears,
      }
      const profile = data.profile
      if (isAdminMode) {
        if (profile?.id) await ApiService.updateFinancialProfileForUser(profile.id, body, userId)
        else await ApiService.createFinancialProfileForUser(body, userId)
      } else if (profile?.id) {
        await ApiService.updateFinancialProfile(profile.id, body)
      } else {
        await ApiService.createFinancialProfile(body)
      }
      if (gen !== genRef.current || ownerRef.current !== key) return false
      await loadAll()
      toast.success('Assumptions saved')
      return true
    } catch (error) {
      toast.error(error.message || 'Could not save assumptions')
      return false
    } finally {
      if (gen === genRef.current) setSaving(false)
    }
  }, [userId, canWrite, loadError, ownerKey, data.profile, isAdminMode, loadAll])

  const isolated = boundOwner === ownerKey ? data : emptyPlan()
  const S = isolated.fp?.S || emptyMockupState('fp').S
  const hasAge = Boolean(isolated.profile?.age)
  const engine = useMemo(() => (hasAge ? runPlan(S) : null), [S, hasAge])
  const position = useMemo(() => currentPosition(S), [S])
  const years = useMemo(() => yearRows(S, engine), [S, engine])

  const value = {
    owned,
    isAdminMode,
    userId,
    ownerKey,
    loading: loading || authLoading || boundOwner !== ownerKey,
    saving,
    ready: ready && boundOwner === ownerKey && !loadError,
    loadError,
    canWrite,
    view,
    setViewMode,
    data: isolated,
    setData,
    S,
    hasAge,
    engine,
    position,
    years,
    reload: loadAll,
    persist,
    saveInsurance,
    saveAssumptions,
    isAuthenticated: isAuthenticated || isAdminMode,
  }

  return <PlanContext.Provider value={value}>{children}</PlanContext.Provider>
}
