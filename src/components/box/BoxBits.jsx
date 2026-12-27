import React, { useEffect, useRef, useState } from 'react'
import { amt } from '../../lib/boxFormat'
import BoxIcon from './BoxIcons'

export function Head({ title, sub, acts }) {
  return (
    <div className="head">
      <div>
        <h1>{title}</h1>
        {sub ? <p>{sub}</p> : null}
      </div>
      {acts ? <div className="acts">{acts}</div> : null}
    </div>
  )
}

export function Kpi({ label, value, sub, cls }) {
  return (
    <div className={`kpi ${cls || ''}`}>
      <div className="l">{label}</div>
      <div className="v" title={String(value)}>{value}</div>
      {sub ? <div className="s" title={String(sub)}>{sub}</div> : null}
    </div>
  )
}

export function Kpis({ items }) {
  return (
    <div className="kpis">
      {items.map((item) => (
        <Kpi key={item.label} {...item} />
      ))}
    </div>
  )
}

export function Empty({ children }) {
  return <div className="empty">{children}</div>
}

export function Modal({ title, children, foot, wide, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="ov" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="mh">
          <h3>{title}</h3>
          <button type="button" className="x" aria-label="Close" onClick={onClose}>×</button>
        </div>
        <div className="mb">{children}</div>
        {foot != null ? <div className="mf">{foot}</div> : null}
      </div>
    </div>
  )
}

export function Field({ label, hint, error, children, full }) {
  return (
    <div className={`f ${full ? 'full' : ''}`}>
      {label ? <label>{label}</label> : null}
      {children}
      {hint ? <div className="hint">{hint}</div> : null}
      {error ? <div className="err">{error}</div> : null}
    </div>
  )
}

function textWidth(text, size = 11.5, bold = false) {
  return String(text || '').length * size * (bold ? 0.62 : 0.56)
}

function nearestIndex(xs, value) {
  if (!xs.length) return -1
  let best = 0
  let dist = Infinity
  xs.forEach((x, i) => {
    const d = Math.abs(Number(x) - Number(value))
    if (d < dist) {
      dist = d
      best = i
    }
  })
  return best
}

export function LineChart({ ages, series, markers, points, yFmt = amt, xFmt }) {
  const ref = useRef(null)
  const [box, setBox] = useState({ w: 720, h: 280 })
  const [tip, setTip] = useState(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      setBox({ w: el.clientWidth || 720, h: el.clientHeight || 280 })
    })
    ro.observe(el)
    setBox({ w: el.clientWidth || 720, h: el.clientHeight || 280 })
    return () => ro.disconnect()
  }, [])
  const W = Math.max(box.w, 260)
  const H = Math.max(box.h, 180)
  const xs = ages || []
  const n = xs.length
  const mobile = W < 520
  const ser = series || []
  const vals = ser.flatMap((s) => (s.v || []).filter((v) => v != null && Number.isFinite(v)))
  ;(points || []).forEach((p) => {
    if (p?.y != null && Number.isFinite(p.y)) vals.push(p.y)
  })
  const hi = Math.max(1, ...vals, 0)
  const top = hi * 1.08
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((k) => top * k)
  const PL = Math.max(52, ...yTicks.map((v) => textWidth(yFmt(v), 11) + 12))
  const PR = 14
  const x0 = n ? Number(xs[0]) : 0
  const x1 = n ? Number(xs[n - 1]) : 1
  const plotW = W - PL - PR
  const xAt = (i) => (n <= 1 ? PL : PL + i * plotW / (n - 1))

  const mk = (markers || []).filter(Boolean).slice().sort((a, b) => a.x - b.x)
  const placed = []
  const rowUsed = []
  mk.forEach((m) => {
    const txt = m.label
    const bw = textWidth(txt, mobile ? 10.5 : 11.5, true) + 14
    const i = nearestIndex(xs, m.x)
    if (i < 0) return
    const px = xAt(i)
    let left = px - 8
    if (left + bw > W - 4) left = px + 8 - bw
    left = Math.max(4, left)
    let ok = false
    for (const strict of [true, false]) {
      for (let r = 0; r < (mobile ? 8 : 6) && !ok; r += 1) {
        const boxM = { l: left, r: left + bw, row: r, px, m, txt, bw }
        const clash = placed.some((p) => (p.row === r && !(boxM.r + 6 < p.l || boxM.l > p.r + 6))
          || (strict && ((p.row > r && p.px > boxM.l - 2 && p.px < boxM.r + 2) || (p.row < r && px > p.l - 2 && px < p.r + 2))))
        if (!clash) {
          placed.push(boxM)
          rowUsed[r] = 1
          ok = true
        }
      }
      if (ok) break
    }
  })
  const rh = mobile ? 20 : 22
  const nRows = rowUsed.length
  const PT = (nRows ? nRows * rh + 8 : 14)
  const PB = mobile ? 28 : 24
  const plotH = Math.max(40, H - PT - PB)
  const sy = (v) => PT + plotH - ((Number(v) || 0) / (top || 1)) * plotH
  const linePath = (arr) => (arr || []).map((v, i) => `${i ? 'L' : 'M'}${xAt(i).toFixed(1)},${sy(v || 0).toFixed(1)}`).join(' ')
  const areaPath = (arr) => {
    if (!arr?.length) return ''
    const topLine = arr.map((v, i) => `${i ? 'L' : 'M'}${xAt(i).toFixed(1)},${sy(v || 0).toFixed(1)}`).join(' ')
    return `${topLine}L${xAt(arr.length - 1).toFixed(1)},${sy(0).toFixed(1)}L${xAt(0).toFixed(1)},${sy(0).toFixed(1)}Z`
  }
  const tickGap = mobile ? 72 : 56
  const xTicks = []
  xs.forEach((age, i) => {
    if (i !== 0 && i !== n - 1 && i % Math.max(1, Math.round(n / (mobile ? 4 : 6))) !== 0) return
    const x = xAt(i)
    if (xTicks.some((t) => Math.abs(t.x - x) < tickGap)) return
    xTicks.push({ age, x, i })
  })
  const fmtX = xFmt || ((age) => (mobile || age > 1900 ? String(age) : `Age ${age}`))

  const onMove = (ev) => {
    const svg = ev.currentTarget
    const r = svg.getBoundingClientRect()
    const mx = (ev.clientX - r.left) * (W / r.width)
    if (!n || mx < PL || mx > W - PR) {
      setTip(null)
      return
    }
    const xv = x0 + (mx - PL) / plotW * (x1 - x0)
    const i = nearestIndex(xs, xv)
    setTip({
      i,
      x: xAt(i),
      left: (xAt(i) / W) * r.width,
      width: r.width,
    })
  }

  return (
    <div className="chart" ref={ref}>
      <svg viewBox={`0 0 ${W} ${H}`} onMouseMove={onMove} onMouseLeave={() => setTip(null)}>
        {yTicks.map((v) => {
          const yy = sy(v)
          return (
            <g key={v}>
              <line x1={PL} y1={yy} x2={W - PR} y2={yy} stroke={v === 0 ? '#CBD3DE' : '#EDF1F6'} />
              <text x={PL - 8} y={yy + 4} textAnchor="end" fontSize="11" fill="#7A8699">{yFmt(v)}</text>
            </g>
          )
        })}
        {xTicks.map((t) => (
          <text key={`${t.age}-${t.i}`} x={t.x} y={H - 6} textAnchor="middle" fontSize="11" fill="#7A8699">{fmtX(t.age)}</text>
        ))}
        {ser.map((s) => {
          const asLine = s.type === 'line' || s.dash
          if (!asLine && (s.area || s.op != null)) {
            return (
              <g key={s.name}>
                <path d={areaPath(s.v)} fill={s.color} fillOpacity={s.op ?? 0.22} stroke="none" />
                <path d={linePath(s.v)} fill="none" stroke={s.color} strokeWidth="1.6" strokeOpacity="0.9" />
              </g>
            )
          }
          return (
            <path
              key={s.name}
              d={linePath(s.v)}
              fill="none"
              stroke={s.color}
              strokeWidth={s.w || 2.4}
              strokeDasharray={s.dash ? '6 5' : undefined}
              strokeLinejoin="round"
            />
          )
        })}
        {placed.map((p) => {
          const c = p.m.color || '#2A9D8F'
          const by = PT - 8 - (p.row + 1) * rh + 4
          return (
            <line key={`g-${p.txt}`} x1={p.px} x2={p.px} y1={by + rh - 4} y2={PT + plotH} stroke={c} strokeWidth="1.5" strokeDasharray="4 4" />
          )
        })}
        {placed.slice().sort((a, b) => a.row - b.row).map((p) => {
          const c = p.m.color || '#2A9D8F'
          const by = PT - 8 - (p.row + 1) * rh + 4
          return (
            <g key={`b-${p.txt}`}>
              <rect x={p.l} y={by} width={p.bw} height={rh - 4} rx="6" fill="#fff" stroke={c} strokeWidth="1.3" />
              <text x={p.l + 7} y={by + 13} fontSize={mobile ? 10.5 : 11.5} fontWeight="700" fill={p.m.tc || '#1F2B44'}>{p.txt}</text>
            </g>
          )
        })}
        {(points || []).map((p) => {
          const i = nearestIndex(xs, p.x)
          if (i < 0) return null
          const x = xAt(i)
          const y = sy(p.y)
          const anc = p.anchor || (x > PL + plotW * 0.75 ? 'end' : 'start')
          const dx = anc === 'end' ? -8 : 8
          const ty = Math.max(PT + 12, y - 10)
          const color = p.color || '#003C8F'
          return (
            <g key={p.label}>
              <circle cx={x} cy={y} r="5" fill={color} stroke="#fff" strokeWidth="2" />
              <text x={x + dx} y={ty} textAnchor={anc} fontSize={mobile ? 11 : 12.5} fontWeight="700" fill={color} stroke="#fff" strokeWidth="4" paintOrder="stroke">{p.label}</text>
            </g>
          )
        })}
        {tip ? <line x1={tip.x} x2={tip.x} y1={PT} y2={PT + plotH} stroke="#9AA6B8" /> : null}
      </svg>
      {tip ? (
        <div className="tip" style={{ display: 'block', left: Math.min(tip.width - 160, tip.left + 14), top: 8 }}>
          <b>{fmtX(xs[tip.i])}</b>
          {ser.map((s) => (
            <div className="row" key={s.name}>
              <span><i style={{ background: s.color }} />{s.name}</span>
              <b style={{ display: 'inline', margin: 0 }}>{yFmt(s.v?.[tip.i])}</b>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function Donut({ items, center }) {
  const size = 180
  const r = 62
  const c = 2 * Math.PI * r
  const total = items.reduce((s, i) => s + i.v, 0) || 1
  let offset = 0
  return (
    <div className="chart" style={{ minHeight: 180 }}>
      <svg viewBox={`0 0 ${size} ${size}`}>
        <g transform={`translate(${size / 2} ${size / 2}) rotate(-90)`}>
          {items.map((item) => {
            const len = (item.v / total) * c
            const el = (
              <circle
                key={item.name}
                r={r}
                fill="none"
                stroke={item.color}
                strokeWidth="22"
                strokeDasharray={`${len} ${c - len}`}
                strokeDashoffset={-offset}
              />
            )
            offset += len
            return el
          })}
        </g>
        <text x={size / 2} y={size / 2 - 4} textAnchor="middle" fontSize="16" fontWeight="700" fill="#0A1F4D">{center?.big}</text>
        <text x={size / 2} y={size / 2 + 14} textAnchor="middle" fontSize="11" fill="#5D6879">{center?.small}</text>
      </svg>
    </div>
  )
}

export function AdvisorTalk({ onOpen }) {
  return (
    <button type="button" className="btn" onClick={onOpen}>
      <BoxIcon name="msg" />
      Talk to my advisor
    </button>
  )
}
