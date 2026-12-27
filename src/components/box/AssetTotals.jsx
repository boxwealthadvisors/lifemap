import React, { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import ApiService from '../../services/api'
import { usePlan } from '../../contexts/planStore'
import { inr } from '../../lib/boxFormat'
import { Field, Modal } from './BoxBits'

const day = (at) => new Date(at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
const WHO = { client: 'the client', admin: 'the advisor', super_admin: 'an administrator' }

/** Shows when the plan's saved total holds more than the listed assets, and lets the client or their advisor settle it. */
export default function AssetTotals() {
  const { owned, userId, isAdminMode, canWrite, reload, data } = usePlan()
  const staffFor = isAdminMode ? userId : null
  const [review, setReview] = useState(null)
  const [open, setOpen] = useState(false)

  const load = useCallback(async () => {
    try {
      return await ApiService.getAssetTotals(staffFor)
    } catch {
      return null // An API without this check leaves the page as it was.
    }
  }, [staffFor])

  useEffect(() => {
    if (!owned || !userId) return undefined
    let current = true
    load().then((next) => { if (current) setReview(next) })
    return () => { current = false }
  }, [load, owned, userId, data.assets])

  if (!owned || !['recorded', 'review', 'confirmed'].includes(review?.status)) return null
  const extra = review.plan.unlisted.financial + review.plan.unlisted.personal
  const removed = review.removed || []
  const alert = review.status === 'recorded' || removed.length > 0
  const mine = isAdminMode ? 'this client’s' : 'your'
  const text = {
    recorded: <><b>The plan’s total is {inr(review.saved.total - (review.suggested?.total ?? 0))} too high.</b> An asset was lowered or removed, but the change didn’t reach the total.</>,
    review: <><b>{inr(extra)} in {mine} plan isn’t listed as an asset.</b> {removed.length ? 'Assets were removed from this plan, so the total may be too high.' : 'That’s fine if it is money entered as one amount.'}</>,
    confirmed: <><b>{inr(extra)} is included without being listed.</b> Confirmed on {day(review.confirmed?.at)} by {WHO[review.confirmed?.by] || 'the client'}.</>,
  }[review.status]

  return (
    <>
      <div className={`callout ${alert ? 'amber' : ''}`} role={alert ? 'status' : undefined} data-totals={review.status}
        style={{ flex: 'none', display: 'flex', flexWrap: 'wrap', gap: '8px 14px', alignItems: 'center' }}>
        <span style={{ flex: '1 1 240px' }}>{text}</span>
        <button type="button" className="btn" disabled={!canWrite} onClick={() => setOpen(true)}>{review.status === 'confirmed' ? 'Change' : 'Check total'}</button>
      </div>
      {open ? <TotalsModal review={review} staffFor={staffFor} refresh={async () => { const next = await load() || review; setReview(next); return next }}
        onClose={() => setOpen(false)} onDone={async () => { setOpen(false); toast.success('Total updated'); await reload() }} /> : null}
    </>
  )
}

function TotalsModal({ review, staffFor, refresh, onClose, onDone }) {
  const { listed, plan, suggested, removed = [] } = review
  const proven = review.status === 'recorded'
  const [answer, setAnswer] = useState(proven ? 'fix' : '')
  const [money, setMoney] = useState({ financial: String(plan.unlisted.financial), personal: String(plan.unlisted.personal) })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const unlisted = answer === 'keep'
    ? { financial: money.financial === '' ? NaN : Number(money.financial), personal: money.personal === '' ? NaN : Number(money.personal) }
    : answer === 'fix' && suggested ? suggested.unlisted : { financial: 0, personal: 0 }
  const valid = answer && [unlisted.financial, unlisted.personal].every((v) => Number.isFinite(v) && v >= 0)
  const next = valid ? listed.total + unlisted.financial + unlisted.personal : null

  const save = async () => {
    setBusy(true)
    setError('')
    try {
      const body = { basis: review.basis }
      if (answer !== 'fix') Object.assign(body, { unlisted_financial: unlisted.financial, unlisted_personal: unlisted.personal })
      await ApiService.settleAssetTotals(answer === 'fix' ? 'correct' : 'confirm', body, staffFor)
      await onDone()
    } catch (problem) {
      setError(problem.status ? problem.message : 'Couldn’t reach LifeMap. Nothing was changed on this screen. Try again.')
      if (problem.status === 409) {
        // Show the new figures and ask again: the earlier answer was about different ones.
        const latest = await refresh()
        if (latest.status === 'none') toast.message('The total already matches the listed assets')
        else setMoney({ financial: String(latest.plan.unlisted.financial), personal: String(latest.plan.unlisted.personal) })
        setAnswer('')
      }
      setBusy(false)
    }
  }
  const choice = (value, title, detail) => (
    <label className="total-choice">
      <input type="radio" name="asset-total" checked={answer === value} onChange={() => setAnswer(value)} />
      <span><b>{title}</b>{detail ? <span className="muted">{detail}</span> : null}</span>
    </label>
  )

  return (
    <Modal title="Check the asset total" onClose={onClose} foot={(
      <>
        <span className="sp" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn pri" disabled={!valid || busy} onClick={save}>{busy ? 'Saving…' : 'Confirm total'}</button>
      </>
    )}
    >
      <div className="dl">
        <div>Listed savings and investments</div><div>{inr(listed.financial)}</div>
        <div>Listed home and personal items</div><div>{inr(listed.personal)}</div>
        <div><b>All listed assets</b></div><div><b>{inr(listed.total)}</b></div>
        <div>Total the plan uses now</div><div>{inr(plan.total)}</div>
        <div><b>Difference, not listed</b></div><div><b>{inr(plan.total - listed.total)}</b></div>
      </div>
      {removed.length ? (
        <p className="note" style={{ margin: '8px 0' }}>Removed from this plan: {removed.map((r) => `${r.name} (${inr(r.value)}${r.at ? `, ${day(r.at)}` : ''})`).join('; ')}. If these are still inside the difference, the total is too high.</p>
      ) : null}
      <div role="radiogroup" aria-label="Is the difference real?" style={{ margin: '10px 0' }}>
        {proven ? choice('fix', `Lower the total to ${inr(suggested.total)}`, `Applies the reductions that were missed. ${suggested.unlisted.financial + suggested.unlisted.personal ? `Keeps ${inr(suggested.unlisted.financial + suggested.unlisted.personal)} that isn’t listed.` : ''}`) : null}
        {choice('none', 'Everything is listed', `The total becomes ${inr(listed.total)}.`)}
        {choice('keep', 'There is more that isn’t listed', 'Enter only money that is not already in the list.')}
      </div>
      {answer === 'keep' ? (
        <div className="fgrid">
          <Field label="Unlisted savings and investments, amount"><input type="number" min="0" value={money.financial} onChange={(e) => setMoney({ ...money, financial: e.target.value })} /></Field>
          <Field label="Unlisted home and personal items, amount"><input type="number" min="0" value={money.personal} onChange={(e) => setMoney({ ...money, personal: e.target.value })} /></Field>
        </div>
      ) : null}
      {next != null ? <p aria-live="polite" style={{ margin: '10px 0 0' }}>New total: <b>{inr(next)}</b></p> : null}
      {error ? <div className="err" role="alert">{error}</div> : null}
      <p className="note" style={{ marginBottom: 0 }}>LifeMap records who confirmed this and when. An asset you list later is taken from the unlisted amount first.</p>
    </Modal>
  )
}
