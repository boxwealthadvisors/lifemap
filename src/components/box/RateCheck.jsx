import React from 'react'

/** Lists saved yearly rates that could mean two things. They are used as shown; only the person who knows can settle them. */
export function RateNote({ rows, nameOf, confirm }) {
  const unclear = (rows || []).filter((r) => r.check)
  if (!unclear.length) return null
  const names = unclear.map(nameOf)
  return (
    <div className="callout amber" role="status" data-rates="check" style={{ flex: 'none' }}>
      <b>Check the yearly rate on {names.slice(0, 4).join(', ')}{names.length > 4 ? ` and ${names.length - 4} more` : ''}.</b> Older versions of LifeMap could save a blank rate as 0%, or 0.5% as 50%. Your plan uses the rate shown here. {confirm ? 'Edit it to correct it, or to say it is right.' : 'Edit it if it is wrong.'}
    </div>
  )
}

/** In an edit form: settles an unclear rate without changing it. */
export function RateSure({ row, rate, sure, onChange }) {
  if (!row?.check || rate === '' || rate === null) return null
  return (
    <label className="full" style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, fontWeight: 600 }}>
      <input type="checkbox" style={{ width: 20, height: 20, flex: 'none' }} checked={sure} onChange={(e) => onChange(e.target.checked)} /> {rate}% a year is right
    </label>
  )
}
