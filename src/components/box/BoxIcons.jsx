import React from 'react'

const PATHS = {
  calc: 'M6 3h12v18H6zM9 7h6M9 11h2M13 11h2M9 15h2M13 15h2',
  wallet: 'M3 8h18v11H3zM3 8l3-4h12l3 4M16 13h2',
  brief: 'M3 8h18v11H3zM8 8V6h8v2',
  flag: 'M6 21V4m0 0h11l-2 4 2 4H6',
  loan: 'M4 19h16M6 19V9l6-5 6 5v10M10 19v-5h4v5',
  receipt: 'M7 3h10v18l-2-1-2 1-2-1-2 1-2-1V3zM9 8h6M9 12h6',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 20a8 8 0 0116 0',
  sliders: 'M4 7h16M4 12h16M4 17h16M9 5v4M15 10v4M11 15v4',
  lock: 'M7 11V8a5 5 0 0110 0v3M6 11h12v10H6z',
  side: 'M4 6h16M4 12h10M4 18h16',
  check: 'M5 12l5 5 9-10',
  plus: 'M12 5v14M5 12h14',
  down: 'M12 4v12m0 0l-5-5m5 5l5-5M5 20h14',
  msg: 'M4 5h16v11H8l-4 4z',
  info: 'M12 17v-6M12 8h.01M12 21a9 9 0 100-18 9 9 0 000 18z',
  chev: 'M9 6l6 6-6 6',
}

export default function BoxIcon({ name, className }) {
  const d = PATHS[name] || PATHS.info
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  )
}
