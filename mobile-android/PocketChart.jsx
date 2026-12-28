import React, { useEffect, useId, useRef, useState } from 'react'
import { amt } from '../src/lib/boxFormat'

// Round axis steps so labels read "₹5 Cr", not "₹13.66 Cr".
function niceTicks(high) {
  if (!(high > 0)) return [0]
  const raw = high / 3
  const unit = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].find((k) => k * unit >= raw) * unit
  const ticks = []
  for (let v = 0; v < high + step; v += step) ticks.push(v)
  return ticks
}

export default function PocketChart({ ages, series, markers, points, yFmt = amt, xFmt }) {
  const box = useRef(null)
  const id = useId()
  const [size, setSize] = useState({ w: 300, h: 220 })
  const [picked, setPicked] = useState(0)
  useEffect(() => {
    const measure = () => setSize({ w: box.current.clientWidth || 300, h: box.current.clientHeight || 220 })
    const watcher = new ResizeObserver(measure)
    watcher.observe(box.current)
    measure()
    return () => watcher.disconnect()
  }, [])
  const xs = (ages || []).map(Number)
  const lines = series || []
  if (!xs.length) return null
  const at = Math.min(picked, xs.length - 1)
  const { w, h } = size
  const name = (x) => (x > 1900 ? String(x) : xFmt ? xFmt(x) : `Age ${x}`)
  const annotations = (points || []).filter((p) => p && Number.isFinite(p.y) && Number(p.x) >= xs[0] && Number(p.x) <= xs.at(-1))
  const values = [...lines.flatMap((s) => (s.v || []).filter(Number.isFinite)), ...annotations.map((p) => p.y)]
  const ticks = niceTicks(Math.max(0, ...values))
  const high = ticks.at(-1) || 1
  const pins = (markers || []).filter((m) => m && Number(m.x) >= xs[0] && Number(m.x) <= xs.at(-1)).sort((a, b) => a.x - b.x)
  const L = Math.max(...ticks.map((v) => yFmt(v).length)) * 6.4 + 6, R = 10, B = 24
  const X = (i) => (xs.length < 2 ? w / 2 : L + 6 + (i * (w - L - R - 12)) / (xs.length - 1))
  const near = (x) => xs.reduce((best, v, i) => (Math.abs(v - x) < Math.abs(xs[best] - x) ? i : best), 0)
  // Numbered pins share a row until they would touch, then drop to the next one.
  const rows = []
  const placed = pins.map((m, i) => {
    const x = X(near(Number(m.x)))
    let row = rows.findIndex((last) => x - last >= 21)
    if (row < 0) row = rows.length
    rows[row] = x
    return { ...m, n: i + 1, px: x, row }
  })
  const T = rows.length ? rows.length * 21 + 8 : 16
  const Y = (v) => T + (h - T - B) * (1 - (Number(v) || 0) / high)
  const path = (v) => (v || []).map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(Math.max(0, p)).toFixed(1)}`).join('')
  const labels = [0, Math.round((xs.length - 1) / 2), xs.length - 1].filter((v, i, a) => a.indexOf(v) === i)
  const move = (e) => {
    if (e.type === 'pointermove' && !e.buttons && e.pointerType !== 'mouse') return
    const r = e.currentTarget.getBoundingClientRect()
    const t = (e.clientX - r.left - L - 6) / Math.max(1, w - L - R - 12)
    setPicked(Math.max(0, Math.min(xs.length - 1, Math.round(t * (xs.length - 1)))))
  }
  const keys = (e) => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, Home: -xs.length, End: xs.length }[e.key]
    if (!step) return
    e.preventDefault()
    setPicked(Math.max(0, Math.min(xs.length - 1, at + step)))
  }
  const reading = lines.map((s) => `${s.name} ${yFmt(s.v?.[at])}`).join(', ')
  return (
    <div className="pchart">
      <div className="pread" aria-hidden="true">
        <strong>{name(xs[at])}</strong>
        {lines.map((s) => (
          <div key={s.name}><i style={s.dash ? { borderTop: `3px dashed ${s.color}` } : { background: s.color }} className={s.dash ? 'dash' : ''} /><span>{s.name}</span><b>{yFmt(s.v?.[at])}</b></div>
        ))}
      </div>
      {annotations.length > 0 && <ul className="pannotations" aria-label="Key values">{annotations.map((p, i) => <li key={i}><i style={{ background: p.color || '#003C8F' }} /><span>{p.label}</span></li>)}</ul>}
      <div className="pplot" ref={box}>
        <svg width={w} height={h} role="slider" tabIndex={0} aria-label="Explore the chart by year" aria-describedby={id}
          aria-valuemin={xs[0]} aria-valuemax={xs.at(-1)} aria-valuenow={xs[at]} aria-valuetext={`${name(xs[at])}: ${reading}`}
          onPointerDown={move} onPointerMove={move} onKeyDown={keys}>
          {ticks.map((v) => <line key={v} className="pgrid" x1={L} x2={w - R} y1={Y(v)} y2={Y(v)} />)}
          {placed.map((m) => <line key={m.n} x1={m.px} x2={m.px} y1={m.row * 21 + 20} y2={h - B} stroke={m.color} strokeWidth="1.5" strokeDasharray="3 4" opacity=".75" />)}
          {lines.map((s) => (
            <g key={s.name}>
              {s.area ? <path d={`${path(s.v)}L${X(xs.length - 1)} ${Y(0)}L${X(0)} ${Y(0)}Z`} fill={s.color} opacity=".16" /> : null}
              <path d={path(s.v)} fill="none" stroke={s.color} strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round" strokeDasharray={s.dash ? '7 6' : undefined} />
            </g>
          ))}
          {ticks.map((v) => <text key={v} className="paxis" x={L - 6} y={Y(v) + 4} textAnchor="end">{yFmt(v)}</text>)}
          {labels.map((i) => <text key={i} className="paxis" x={X(i)} y={h - 6} textAnchor={i === 0 ? 'start' : i === xs.length - 1 ? 'end' : 'middle'}>{name(xs[i])}</text>)}
          <line className="pcursor" x1={X(at)} x2={X(at)} y1={T - 4} y2={h - B} />
          {lines.map((s) => <circle key={s.name} cx={X(at)} cy={Y(Math.max(0, s.v?.[at]))} r="5" fill={s.color} className="pdot" />)}
          {annotations.map((p, i) => <circle key={i} cx={X(near(Number(p.x)))} cy={Y(p.y)} r="5" fill={p.color || '#003C8F'} className="pdot" />)}
          {placed.map((m) => <g key={m.n}><circle cx={m.px} cy={m.row * 21 + 11} r="9.5" fill={m.tc || m.color} /><text className="ppin" x={m.px} y={m.row * 21 + 15} textAnchor="middle">{m.n}</text></g>)}
        </svg>
      </div>
      <p className="phint" id={id}>Drag across the chart to see each year.</p>
      {placed.length ? <ol className="pkey">{placed.map((m) => <li key={m.n}><i style={{ background: m.tc || m.color }}>{m.n}</i><span>{m.label}</span></li>)}</ol> : null}
    </div>
  )
}
