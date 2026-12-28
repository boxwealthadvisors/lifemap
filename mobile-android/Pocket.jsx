import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { BOX_NAV } from '../src/lib/boxNav'
import { amt } from '../src/lib/boxFormat'
import BoxIcon from '../src/components/box/BoxIcons'
import './pocket.css'

const pages = BOX_NAV.flatMap(([, entries]) => entries)
const primary = { fp: 'Plan', assets: 'Assets', goals: 'Goals', expenses: 'Expenses' }
const groups = [['Your plan', ['work', 'loans', 'insurance']], ['You', ['profile', 'assumptions', 'privacy']]]
// Section names short enough to show every tab at once on a cover screen. Full names stay in aria-label and the page heading.
const SHORT = {
  fp: { plan: 'Freedom plan', years: 'By year' },
  assets: { own: 'Overview', grow: 'Growth', list: 'Holdings' },
  work: { earn: 'Earnings', years: 'Over time', table: 'Table' },
  goals: { cards: 'Goals', afford: 'Afford', timeline: 'Timeline', table: 'Table' },
  loans: { now: 'Current', plan: 'Planned', path: 'Payoff', table: 'Table' },
  expenses: { budget: 'Budget', track: 'Track', future: 'Future' },
  insurance: { covered: 'Coverage', policies: 'Policies' },
}
export const shortTab = (page, tab) => SHORT[page]?.[tab.k] || tab.n

// The one figure each register row leads with. Everything else opens on tap.
const KEY = ['Value', 'A year', 'Cost today', 'Balance', 'A month', 'Savings at year end', 'Income', 'Status']
const has = (cell) => cell.textContent.trim() && cell.textContent.trim() !== '–'

function dressTables() {
  for (const table of document.querySelectorAll('.box-root main table')) {
    const heads = Array.from(table.querySelectorAll('thead th'), (h) => h.textContent.trim())
    if (!heads.length) continue
    table.classList.add('pocket-list')
    const key = heads.findIndex((h) => KEY.includes(h))
    for (const row of table.querySelectorAll('tbody tr, tfoot tr')) {
      const cells = Array.from(row.cells)
      if (cells.length === 1) { row.dataset.kind = 'message'; continue }
      const title = Math.max(0, cells.findIndex((c) => c.classList.contains('nm')), heads.indexOf('What'))
      const foot = row.parentElement.tagName === 'TFOOT'
      let more = 0
      cells.forEach((cell, i) => {
        const label = foot ? '' : heads[i] || ''
        const role = i === title ? 'title' : i === key ? 'key' : label === 'Actions' || cell.querySelector('.link') ? 'acts' : !has(cell) ? 'none' : 'more'
        if (cell.dataset.label !== label) cell.dataset.label = label
        if (cell.dataset.role !== role) cell.dataset.role = role
        if (role === 'more' || role === 'acts') more += 1
      })
      row.dataset.kind = foot ? 'total' : key < 0 ? 'plain' : 'row'
      if (row.dataset.kind === 'row' && more) {
        const t = cells[title]
        t.tabIndex = 0
        t.setAttribute('role', 'button')
        t.setAttribute('aria-expanded', String(row.dataset.open === '1'))
      }
    }
  }
  for (const field of document.querySelectorAll('.box-root .f')) {
    const label = field.querySelector('label')
    const input = field.querySelector('input,select,textarea')
    if (!label || !input) continue
    if (!input.id && !input.getAttribute('aria-label')) input.setAttribute('aria-label', label.textContent)
    if (input.type === 'number' && !input.inputMode) input.inputMode = 'decimal'
    if (input.type === 'number' && /value|amount|cost|balance|premium|emi|income|cover/i.test(label.textContent)) {
      const n = Number(input.value)
      const words = n >= 1000 ? amt(n) : ''
      if ((field.dataset.money || '') !== words) field.dataset.money = words
    }
  }
}

function toggleRow(row) {
  const open = row.dataset.open !== '1'
  row.dataset.open = open ? '1' : ''
  row.querySelector('[data-role=title]')?.setAttribute('aria-expanded', String(open))
}

export default function Pocket({ current, go, view, switchView, owned, loading, insuranceGaps = 0 }) {
  const [online, setOnline] = useState(navigator.onLine)
  const [ask, setAsk] = useState(null)
  const sheet = useRef(null)
  const confirm = useRef(null)
  const dirty = useRef(false)
  const passed = useRef(null)
  const navigate = useNavigate()
  const { pathname } = useLocation()

  const question = useCallback((next) => {
    setAsk(next)
    confirm.current.showModal()
  }, [])
  // Press the original control again once the person has agreed.
  const proceed = () => {
    const { target } = ask
    confirm.current.close()
    if (!target.isConnected) return
    passed.current = target
    target.click()
    passed.current = null
  }

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine)
    const root = document.querySelector('.box-root')
    const watcher = new MutationObserver(dressTables)
    watcher.observe(root, { childList: true, subtree: true, characterData: true })
    dressTables()

    const onInput = (e) => {
      if (e.target.closest('.ov')) dirty.current = true
      dressTables()
    }
    // The "changed somewhere else" message lies over the form. Closing it goes back to the form, so nothing is lost.
    const conflict = () => document.querySelector('[data-conflict]')?.closest('.ov')
    const leaving = (target) => !conflict()?.contains(target) && (target.matches('.ov .x') || (target.closest('.ov .mf') && target.textContent.trim() === 'Cancel'))
    const guard = (e, target, next) => {
      e.preventDefault()
      e.stopPropagation()
      question({ target, ...next })
    }
    // Capture phase: runs before React, so a mistaken tap can be stopped.
    const onClick = (e) => {
      const button = e.target.closest?.('button')
      if (button && button !== passed.current) {
        if (button.matches('.box-root main .link.red') && button.textContent.trim() === 'Remove') {
          const holder = button.closest('tr,.card')
          const what = holder?.querySelector('[data-role=title],b')?.textContent.trim() || 'this item'
          return guard(e, button, { title: `Remove ${what}?`, body: 'It will be taken out of your plan and your totals will change.', yes: 'Remove', no: 'Keep it' })
        }
        if (dirty.current && leaving(button)) {
          return guard(e, button, { title: 'Discard your changes?', body: 'What you typed has not been saved.', yes: 'Discard', no: 'Keep editing' })
        }
      }
      if (button && leaving(button)) dirty.current = false
      const label = e.target.closest?.('.f > label:not([for])')
      if (label) label.parentElement.querySelector('input,select,textarea')?.focus()
      const row = e.target.closest?.('tr[data-kind=row]')
      if (row && !e.target.closest('button,a,input')) toggleRow(row)
    }
    // A tap on the dimmed area closes a web dialog. Do not lose a half-filled form that way.
    const onDown = (e) => {
      if (dirty.current && e.target.classList?.contains('ov') && e.target !== conflict()) guard(e, e.target.querySelector('.x'), { title: 'Discard your changes?', body: 'What you typed has not been saved.', yes: 'Discard', no: 'Keep editing' })
    }
    const onKey = (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('td[data-role=title]')) {
        e.preventDefault()
        toggleRow(e.target.parentElement)
      }
    }
    // Forms unmount on save as well as on close.
    const reset = new MutationObserver(() => { if (!document.querySelector('.ov')) dirty.current = false })
    reset.observe(root, { childList: true, subtree: true })
    const onText = () => {
      const scale = Number(window.LifeMapNative?.fontScale?.()) || 1
      document.documentElement.dataset.text = scale >= 1.5 ? 'xl' : scale >= 1.2 ? 'l' : 'm'
    }
    onText()
    // Answered from MainActivity: true when something on screen was closed.
    window.lifemapBack = () => {
      const open = document.querySelector('dialog[open]')
      if (open) { open.close(); return true }
      const close = conflict()?.querySelector('.x') || document.querySelector('.lm-modal-overlay button[aria-label=Close], .ov .x, [role=dialog] button[aria-label=Close]')
      if (close) { close.click(); return true }
      if (document.querySelector('#user .menu')) { document.body.click(); return true }
      return false
    }
    window.addEventListener('lifemap-text', onText)
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    window.addEventListener('input', onInput, true)
    window.addEventListener('click', onClick, true)
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      watcher.disconnect()
      reset.disconnect()
      delete window.lifemapBack
      window.removeEventListener('lifemap-text', onText)
      window.removeEventListener('online', sync)
      window.removeEventListener('offline', sync)
      window.removeEventListener('input', onInput, true)
      window.removeEventListener('click', onClick, true)
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [question])

  useEffect(() => {
    document.querySelector('.box-root main')?.scrollTo(0, 0)
    sheet.current?.close()
  }, [current])
  useEffect(() => {
    document.querySelector('#tabs .on')?.scrollIntoView({ block: 'nearest', inline: 'center' })
  })

  const item = ([key, label, icon, path], short) => (
    <button type="button" key={key} aria-current={key === current ? 'page' : undefined} onClick={() => { sheet.current.close(); go(path) }}>
      <BoxIcon name={icon} /><span>{short ? primary[key] : label}</span>
      {key === 'insurance' && owned && insuranceGaps > 0 ? <span className="insurance-gap" aria-label={insuranceGaps + ' coverage gaps'}>{insuranceGaps}</span> : null}
    </button>
  )
  return <>
    {!online && <div className="no-net" role="status">You’re offline. Reconnect to save changes.</div>}
    <nav className="dock" aria-label="LifeMap">
      {pages.filter(([key]) => primary[key]).map((p) => item(p, true))}
      <button type="button" aria-haspopup="dialog" aria-current={!primary[current] ? 'page' : undefined} onClick={() => sheet.current.showModal()}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">{[5, 12, 19].map((x) => <circle key={x} cx={x} cy="12" r="2" />)}</svg><span>More</span>
        {owned && insuranceGaps > 0 ? <span className="dock-gap" aria-label={insuranceGaps + ' insurance coverage gaps'}>{insuranceGaps}</span> : null}
      </button>
    </nav>
    {!owned && !loading ? (
      <aside className="welcome">
        <div><strong>See when work becomes a choice</strong><p>Sign in to load your plan, or create a free account.</p></div>
        <button type="button" className="btn pri" onClick={() => navigate(`${pathname}?signin=1`)}>Sign in</button>
      </aside>
    ) : null}
    <dialog className="pocket-sheet" ref={sheet} aria-label="More options" onClick={(e) => { if (e.target === sheet.current) sheet.current.close() }}>
      <section>
        <header><strong>More</strong><button type="button" onClick={() => sheet.current.close()}>Done</button></header>
        {groups.map(([title, keys]) => (
          <div className="pgroup" key={title}><h2>{title}</h2>{keys.map((k) => item(pages.find(([key]) => key === k), false))}</div>
        ))}
        <h2>Level of detail</h2>
        <div className="modes">{['simple', 'advisor'].map((mode) => (
          <button type="button" key={mode} aria-pressed={view === mode} onClick={() => { switchView(mode); sheet.current.close() }}>{mode === 'simple' ? 'Simple' : 'Advisor'}</button>
        ))}</div>
        <p>Educational illustrations only. Not financial advice.</p>
      </section>
    </dialog>
    <dialog className="pocket-ask" ref={confirm} aria-labelledby="pocket-ask-title">
      <strong id="pocket-ask-title">{ask?.title}</strong>
      <p>{ask?.body}</p>
      <div><button type="button" className="btn" onClick={() => confirm.current.close()}>{ask?.no}</button><button type="button" className="btn risk" onClick={proceed}>{ask?.yes}</button></div>
    </dialog>
  </>
}
