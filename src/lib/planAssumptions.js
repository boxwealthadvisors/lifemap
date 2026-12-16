// Hold only the latest signed-in plan in this tab. A staff view of a client
// has a separate scope from that client's personal session.
let activeScope = null
let activeValues = {}

export function planScope(userId, admin = false) {
  if (!/^[1-9]\d*$/.test(String(userId))) return null
  return (admin ? 'staff:' : 'client:') + userId
}

export function readPlanAssumptions(userId, admin) {
  const scope = planScope(userId, admin)
  return scope && scope === activeScope ? { ...activeValues } : {}
}

export function setPlanAssumptions(userId, admin, values) {
  const scope = planScope(userId, admin)
  if (!scope) return
  activeScope = scope
  activeValues = { ...values }
}

export function profileAge(profile) {
  const age = parseFloat(profile?.age)
  return age >= 16 && age <= 100 ? age : 32
}

function rate(value, fallback) {
  const n = parseFloat(value)
  if (!Number.isFinite(n)) return fallback
  return n > 1 ? n / 100 : n
}

// Always rebuild from this response, even when the server has no profile.
export function profileAssumptions(profile, defaults = {}) {
  return {
    inflationRate: rate(profile?.inflation_rate, 0.06),
    assetGrowthRate: rate(profile?.asset_growth_rate, defaults.assetGrowthRate ?? 0.11),
    incomeGrowthRate: rate(profile?.income_growth_rate, defaults.incomeGrowthRate ?? 0.08),
    assetEquityGrowthRate: rate(profile?.equity_growth_rate, 0.15),
    assetDebtGrowthRate: rate(profile?.debt_growth_rate, 0.07),
    assetEquitySplit: 0.6,
    lifespanYears: parseFloat(profile?.lifespan_years) || 85,
    age: profileAge(profile),
  }
}
