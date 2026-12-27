import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useAuth } from './AuthContext'
import { useAdminUser } from './AdminUserContext'
import ApiService from '../services/api'
import { emptyMockupState, loadMockupState } from '../lib/mockupSync'
import { createSaver, editOf, onLatest, ratesOf, removalOf } from '../lib/planSave'
import { asList } from '../lib/planLinks'
import { recoveredText, saveNotes } from '../lib/pendingSaves'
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
    version: row.row_version,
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
  const { user, admin, isAuthenticated, loading: authLoading } = useAuth()
  const adminUser = useAdminUser()
  const isAdminMode = !!adminUser?.userId
  const userId = isAdminMode ? adminUser.userId : (user?.id || null)
  const owned = Boolean(userId)
  const ownerKey = ownerKeyOf(isAdminMode, userId)
  // Who is saving and whose plan it is. A save left unanswered is only ever settled by the same person on the same plan.
  const saveOwner = isAdminMode ? `${admin?.role || 'admin'}:${admin?.id}:${userId}` : ownerKey
  // One per plan owner, so an unanswered save can never carry over to another person's plan.
  const saver = useMemo(() => {
    const staffFor = isAdminMode ? userId : null
    return { owner: ownerKey, save: createSaver({
      send: (body) => ApiService.savePlanChanges(body, staffFor),
      settle: (body) => ApiService.settlePlanChange(body, staffFor),
      notes: owned ? saveNotes(saveOwner) : null,
    }) }
  }, [isAdminMode, userId, owned, ownerKey, saveOwner])
  const saverRef = useRef(saver)
  saverRef.current = saver
  useEffect(() => () => saver.save.close(), [saver])

  const [data, setData] = useState(emptyPlan)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState(null)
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
  const busyRef = useRef(false)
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
    setConflict(null)
    busyRef.current = false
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
      return true
    }
    setLoading(true)
    setReady(false)
    try {
      const uid = key.slice(key.indexOf(':') + 1)
      const admin = key.startsWith('admin:')
      // Before anything is shown: a save cut off when LifeMap last closed is settled, so what loads next is final.
      const found = recoveredText(await saverRef.current.save.recover() || {})
      if (gen !== genRef.current || ownerRef.current !== key) return false
      if (found) toast.info(found, { duration: 12000 })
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
      if (gen !== genRef.current || ownerRef.current !== key) return false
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
      return true
    } catch (error) {
      if (gen !== genRef.current || ownerRef.current !== key) return false
      setData(emptyPlan())
      setReady(false)
      setLoadError(error.message || 'Could not load your plan')
      toast.error(error.message || 'Could not load your plan')
      return false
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

  // Every edit in the app goes through here. `edit` null means nothing was changed: just show what is saved now.
  const save = useCallback(async (edit) => {
    if (!userId) {
      toast.error('Sign in to save your plan')
      return false
    }
    if (!canWrite) {
      toast.error(loadError || 'Plan is still loading. Nothing was saved.')
      return false
    }
    if (busyRef.current) return false // A second tap while the first save is on its way.
    const key = ownerKey
    const gen = genRef.current
    const current = () => gen === genRef.current && ownerRef.current === key && saver.owner === key
    busyRef.current = true
    setSaving(true)
    setConflict(null)
    try {
      if (edit) await saver.save(edit)
      if (!current()) return false
      const loaded = await loadAll()
      return current() && Boolean(edit || loaded)
    } catch (error) {
      if (!current()) return false
      if (error.code === 'CONFLICT' && error.conflicts?.length) setConflict({ edit, conflicts: error.conflicts })
      else toast.error(error.message || 'Could not save')
      if (error.code === 'EARLIER_SAVED') await loadAll()
      return false
    } finally {
      if (gen === genRef.current) {
        busyRef.current = false
        setSaving(false)
      }
    }
  }, [userId, canWrite, loadError, ownerKey, saver, loadAll])

  const age = Number(data.fp?.S?.age) || 32
  const saveRow = (register, opened, form) => save(editOf(register, opened, form, { age }))
  const removeRow = (register, row) => save(removalOf(register, row))
  const saveAssumptions = async (values) => {
    const ok = await save(ratesOf(values, data.profile))
    if (ok) toast.success('Assumptions saved')
    return ok
  }
  const resolveConflict = async (choice) => {
    const { edit, conflicts } = conflict
    setConflict(null)
    if (choice === 'mine' && await save(onLatest(edit, conflicts))) toast.success('Saved')
    if (choice === 'latest') await loadAll()
  }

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
    save,
    saveRow,
    removeRow,
    conflict,
    resolveConflict,
    saveAssumptions,
    isAuthenticated: isAuthenticated || isAdminMode,
  }

  return <PlanContext.Provider value={value}>{children}</PlanContext.Provider>
}
