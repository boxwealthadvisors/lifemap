import React, { useEffect } from 'react'
import { usePlan } from '../../contexts/planStore'
import { inr } from '../../lib/boxFormat'
import { percentOf } from '../../../shared/finance/rates.js'
import { Modal } from './BoxBits'

const RECORD = { assets: 'asset', work: 'income', goals: 'goal', loans: 'loan', planned: 'planned loan', expenses: 'expense', insurance: 'policy', household: 'family member', profile: 'plan details' }
const MONEY = { current_value: 'Value', sip_amount: 'SIP amount', amount: 'Amount', target_amount: 'Cost today', principal_outstanding: 'Balance', principal: 'Principal', emi: 'EMI', cover: 'Cover', premium: 'Premium', income: 'Income a year', current_annual_gross_income: 'Salary a year' }
const RATE = { expected_return: 'Expected return', growth_rate: 'Growth', personal_inflation: 'Price rise', income_growth_rate: 'Salary growth', asset_growth_rate: 'Return on investments', inflation_rate: 'Inflation', equity_growth_rate: 'Equity growth', debt_growth_rate: 'Debt growth' }
const OTHER = { name: 'Name', stream: 'Name', description: 'Name', n: 'Name', tag: 'Purpose', category: 'Type', type: 'Type', policy_type: 'Type', notes: 'Notes', lender: 'Lender', provider: 'Insurer', rate: 'Rate %', frequency: 'How often', sip_frequency: 'SIP frequency', end_age: 'Until age', start_age: 'From age', target_age: 'At age', age: 'Age', work_tenure_years: 'Years left working', lifespan_years: 'Plan till age', end_date: 'End date', start_date: 'Start date', start_year: 'Start year', inflation_pct: 'Price rise %', flexibility: 'Flexibility', policy_number: 'Policy number', rel: 'Relation', need_type: 'Type', workTill: 'Works till', g: 'Growth %' }

function show(field, value) {
  if (value === null || value === undefined || value === '') return 'blank'
  if (MONEY[field]) return inr(value)
  if (RATE[field]) return `${percentOf(value)}%`
  return /_date$/.test(field) ? String(value).slice(0, 10) : String(value)
}

/** Shown when someone else saved the same record after this person opened it. Nothing has been written at this point. */
export default function SaveConflict() {
  const { conflict, resolveConflict, saving } = usePlan()
  // The form underneath also listens for Escape. Close only this and keep what was typed.
  useEffect(() => {
    if (!conflict) return undefined
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      resolveConflict('back')
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [conflict, resolveConflict])
  if (!conflict) return null
  const { conflicts } = conflict
  const gone = conflicts.some((c) => c.gone)
  const removing = conflicts.some((c) => c.remove)
  const close = () => resolveConflict('back')
  return (
    <Modal title={gone ? 'Already removed' : 'Changed somewhere else'} onClose={close} foot={(
      <>
        <span className="sp" />
        {!gone ? <button type="button" className="btn" disabled={saving} onClick={() => resolveConflict('mine')}>{removing ? 'Remove anyway' : 'Save mine anyway'}</button> : null}
        <button type="button" className="btn pri" disabled={saving} onClick={() => resolveConflict('latest')}>Show the latest</button>
      </>
    )}
    >
      <div data-conflict={gone ? 'gone' : removing ? 'remove' : 'edit'}>
        {conflicts.map((c) => {
          const seen = new Set()
          const rows = c.fields.filter((f) => {
            const label = MONEY[f.field] || RATE[f.field] || OTHER[f.field]
            return label && !seen.has(label) && seen.add(label)
          })
          return (
            <div key={`${c.register}-${c.id}`}>
              <p style={{ marginTop: 0 }}>
                {c.gone
                  ? <>This {RECORD[c.register]} was removed on another device or by someone else working on this plan. <b>Nothing was saved.</b></>
                  : <><b>{c.name || `The ${RECORD[c.register]}`}</b> was changed on another device or by someone else working on this plan after you opened it. <b>{removing ? 'It was not removed.' : 'Your change was not saved.'}</b></>}
              </p>
              {rows.length ? (
                <div className="dl">
                  {rows.map((f) => (
                    <React.Fragment key={f.field}>
                      <div>{MONEY[f.field] || RATE[f.field] || OTHER[f.field]} saved now</div><div style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{show(f.field, f.theirs)}</div>
                      <div>Yours</div><div style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{show(f.field, f.yours)}</div>
                    </React.Fragment>
                  ))}
                </div>
              ) : null}
            </div>
          )
        })}
        {!gone && !removing ? <p className="note">Saving yours changes only the details you edited. Everything else keeps its latest value.</p> : null}
      </div>
    </Modal>
  )
}
