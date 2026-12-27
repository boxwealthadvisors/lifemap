// A family member's own working life. Their income stops at their age, not at the planner's.
//
// `workTill` is the last age at which they earn, as "Until age" is for every other income. When it was never entered (0 or
// blank in plans saved up to v0.5, which then left the income out altogether) 60 is assumed, or the next five years for
// someone already 60. Screens say so with `assumed`. Without their age, the planner's own age is used, as it always was.
export const WORK_TILL = 60
const num = v => v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v)

export function defaultWorkTill(age) {
  return num(age) >= WORK_TILL ? Math.floor(num(age)) + 5 : WORK_TILL
}

/** `planner` is { age, workTill } of the person whose plan it is. */
export function memberWorkEnd(member, planner = {}) {
  const own = num(member?.age) > 0 ? num(member.age) : null
  const saved = num(member?.workTill ?? member?.work_till)
  const till = saved > 0 ? saved : own !== null ? defaultWorkTill(own) : num(planner.workTill) ?? WORK_TILL
  return { age: own ?? num(planner.age), till, ownAge: own !== null, assumed: !(saved > 0) }
}
