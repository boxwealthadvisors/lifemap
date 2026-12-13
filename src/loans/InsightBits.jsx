import { ChevronDown } from 'lucide-react'
import './insights.css'

export function Choice({ label, options, value, onChange, empty, inline, ...props }) {
  return <label className="li-field">
    {!inline && <span>{label}</span>}
    <select aria-label={label} value={value ?? ''} onChange={e => onChange(e.target.value)} {...props}>
      {empty && <option value="">{empty}</option>}
      {options.map(option => {
        const [id, title] = Array.isArray(option) ? option : [option, option]
        return <option key={id} value={id}>{title}</option>
      })}
    </select>
  </label>
}

export function Facts({ items }) {
  return <dl className="li-facts">{items.map(([key, value]) =>
    <div key={key}><dt>{key}</dt><dd>{value}</dd></div>
  )}</dl>
}

export function Segments({ label, value, onChange, options }) {
  return <div className="li-segments" role="group" aria-label={label}>
    {options.map(([v, text]) => <button type="button" key={v} aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>)}
  </div>
}

export function Fold({ title, count, children, ...props }) {
  return <details className="li-fold" {...props}>
    <summary><span>{title}</span>{count != null && <span className="li-chip">{count}</span>}<ChevronDown size={16} /></summary>
    <div className="li-fold-body">{children}</div>
  </details>
}

export function Notes({ lines }) {
  if (!lines?.length) return null
  return <ul className="li-notes">{Array.from(new Set(lines)).map(line => <li key={line}>{line}</li>)}</ul>
}
