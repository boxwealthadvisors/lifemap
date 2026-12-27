// Turns one edit on screen into the exact change to send: the row the person opened, what they changed in it and the
// version they were looking at. Rows and fields they did not touch are never sent, so newer changes elsewhere survive.
import { isCashCategory, isIncomeFundCategory, num } from './planLinks.js'
import { percentSaved, toFraction } from '../../shared/finance/rates.js'

// This app sends rates in the units each field is stored in. Older copies guessed, so the server asks which one is saving.
export const FORMAT = 6
const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null)
const positive = (v) => (num(v) > 0 ? num(v) : null)
const links = (list, id, nameKey, own) => (list || [])
  .map((e) => ({ [id]: e.id || e[id], [nameKey]: e.name || e[nameKey] || '', percent: num(e.pct ?? e.percent) }))
  .filter((e) => own && e[id] && e.percent > 0)
const thisYear = () => new Date().getFullYear()

const BODY = {
  assets: (row) => ({
    name: row.name || 'Asset',
    tag: row.tag || 'Investment',
    current_value: num(row.val),
    category: isCashCategory(row.cat) ? 'Cash' : (isIncomeFundCategory(row.cat) ? 'Income fund' : (row.cat || 'Other')),
    sip_amount: num(row.sip),
    sip_frequency: row.freq || 'Monthly',
    sip_expiry_date: day(row.exp),
    expected_return: isCashCategory(row.cat) ? 0 : toFraction(row.ret),
    start_date: day(row.start),
    maturity_date: day(row.mat),
    maturity_value: positive(row.mval),
    income_amount: positive(row.inc),
    income_start_date: day(row.incFrom),
    income_end_date: day(row.incTo),
    notes: row.notes || '',
    custom_data: {
      sipAmount: num(row.sip),
      sipFrequency: row.freq || 'Monthly',
      sipExpiryDate: row.exp || '',
      expectedReturn: percentSaved(row.ret),
      retSet: row.rateSet || undefined,
      incomeGuaranteed: Boolean(row.guar),
      startDate: row.start || '',
      maturityDate: row.mat || '',
      maturityValue: num(row.mval),
      incomeAmount: num(row.inc),
      incomeStartDate: row.incFrom || '',
      incomeEndDate: row.incTo || '',
      notes: row.notes || '',
      cat: row.cat || 'Other',
      goalEarmarks: links(row.earmarks, 'goalId', 'goalName', row.tag !== 'Personal'),
    },
  }),
  work: (row) => ({
    stream: row.name || 'Income stream',
    amount: num(row.amt),
    growth_rate: toFraction(row.g) ?? 0.05,
    end_age: num(row.end, 65) || 65,
    notes: row.notes || '',
    color: row.c || null,
  }),
  goals: (row, { age }) => ({
    name: row.name || 'Goal',
    target_amount: num(row.cost),
    target_year: thisYear() + Math.max(0, num(row.at, age) - age),
    target_age: num(row.at),
    category: row.cat || 'Other',
    flexibility: row.flex || 'Committed',
    span_years: num(row.span, 1),
    inflation_pct: percentSaved(row.inf),
    notes: row.notes || '',
    custom_data: {
      lifemap: { cat: row.cat, flex: row.flex, span: row.span, inf: row.rateSet ? percentSaved(row.inf) : row.typed, infSet: row.rateSet || undefined, notes: row.notes, at: row.at },
      linkedAssets: links(row.links, 'assetId', 'assetName', true),
      linkedIncomes: links(row.incomeLinks, 'incomeId', 'incomeName', true),
    },
  }),
  loans: (row) => ({
    lender: row.prov || 'Lender',
    name: row.name || '',
    type: row.cat || 'Other',
    principal_outstanding: num(row.bal),
    rate: num(row.rate),
    emi: num(row.emi),
    frequency: row.freq || 'Monthly',
    notes: row.notes || '',
    end_date: row.end ? `${num(row.end)}-12-31` : null,
  }),
  planned: (row) => ({
    lender: row.prov || '',
    name: row.name || '',
    type: row.cat || 'Other',
    principal: num(row.bal),
    rate: num(row.rate),
    emi: num(row.emi),
    frequency: row.freq || 'Monthly',
    start_year: num(row.start, thisYear() + 1),
    notes: row.notes || '',
  }),
  expenses: (row) => ({
    description: row.sub || row.cat || 'Expense',
    amount: num(row.amt),
    frequency: row.freq || 'Monthly',
    category: row.cat || 'Other',
    tag_for: row.type || 'Need',
    need_type: row.type || 'Need',
    payment_from: row.src || '',
    personal_inflation: toFraction(row.inf),
    notes: row.notes || '',
    start_age: num(row.from),
    end_age: num(row.to),
  }),
  insurance: (row) => ({
    policy_type: row.policyType || 'Other',
    cover: num(row.cover),
    premium: num(row.premium),
    frequency: row.frequency || 'Yearly',
    provider: row.provider || null,
    policy_number: row.policyNumber || null,
    start_date: day(row.startDate),
    end_date: day(row.endDate),
    notes: row.notes || null,
  }),
  household: (row) => ({
    n: row.n || '',
    rel: row.rel || 'Spouse',
    age: num(row.age),
    income: num(row.income),
    g: num(row.g),
    gSet: row.rateSet || undefined,
    workTill: num(row.workTill),
  }),
  // Salary and family income are shown among the income rows but belong to the profile.
  salary: (row, { age }) => ({
    current_annual_gross_income: num(row.amt),
    income_growth_rate: toFraction(row.g) ?? 0.08,
    work_tenure_years: Math.max(1, num(row.end, age + 28) - age),
  }),
  familyIncome: (row) => ({ income: num(row.amt), g: num(row.g), gSet: row.rateSet || undefined, workTill: num(row.end) }),
  about: (S) => ({ age: num(S.age), work_tenure_years: Math.max(0, num(S.workTill) - num(S.age)), lifespan_years: num(S.lifeTo, 85) }),
}

function changed(before, after) {
  const out = {}
  for (const [key, value] of Object.entries(after)) {
    if (value === undefined || JSON.stringify(before[key]) === JSON.stringify(value)) continue
    if (key !== 'custom_data') out[key] = value
    else out[key] = changed(before[key], value)
  }
  return out
}

const profileEdit = (values, base) => (Object.keys(values).length
  ? { changes: [], profile: { values, expected: Object.fromEntries(Object.keys(values).map((k) => [k, base?.[k] ?? null])) } }
  : null)

/**
 * `opened` is the row as it was when its form opened (null for a new one), so a form left open still says which version
 * it was filled in from. Returns null when nothing was changed.
 */
export function editOf(register, opened, form, context = {}) {
  if (!opened) {
    const rateSet = [form.ret, form.inf, form.g].some((v) => percentSaved(v) !== null) || undefined
    const values = BODY[register]({ ...form, rateSet }, context)
    return { changes: [{ register, op: 'add', values: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)) }], profile: null }
  }
  // `asSaved` holds what is stored where the screen shows an assumed value instead, so accepting it is a change.
  const before = { ...opened, ...opened.asSaved }
  const newRate = ['ret', 'inf', 'g'].some((k) => k in form && percentSaved(form[k]) !== percentSaved(opened[k]))
  const row = { ...opened, ...form, rateSet: opened.rateSet || newRate || Boolean(form.sure) || undefined }
  const kind = { salary: 'salary', household: 'familyIncome' }[opened.kind] || register
  const values = changed(BODY[kind](before, context), BODY[kind](row, context))
  if (kind === 'salary' || kind === 'about') return profileEdit(values, opened.base)
  if (!Object.keys(values).length) return null
  return kind === 'familyIncome'
    ? { changes: [{ register: 'household', op: 'edit', id: opened.hhId, version: opened.version, values }], profile: null }
    : { changes: [{ register, op: 'edit', id: opened.id, version: opened.version, values }], profile: null }
}

export const removalOf = (register, row) => ({ changes: [{ register, op: 'remove', id: row.id, version: row.version }], profile: null })

/** Changed rates on the assumptions screen. */
export const ratesOf = (values, profile) => profileEdit(values, profile)

/** The same edit again, now made on top of what the server says is saved. */
export function onLatest(edit, conflicts) {
  const now = (c) => conflicts.find((x) => x.register === c.register && String(x.id) === String(c.id))
  const profile = conflicts.find((x) => x.register === 'profile')
  return {
    changes: edit.changes.map((c) => ({ ...c, ...(now(c) ? { version: now(c).version } : {}) })),
    profile: edit.profile && profile
      ? { ...edit.profile, expected: { ...edit.profile.expected, ...Object.fromEntries(profile.fields.map((f) => [f.field, f.theirs])) } }
      : edit.profile,
  }
}

/**
 * Sends saves with a reference the server remembers. If an answer is lost, the same save is sent again under the same
 * reference and cannot be applied twice. If the person changes the form instead, the lost save is settled first.
 */
export function createSaver({ send, settle, notes = null, newKey = () => crypto.randomUUID() }) {
  let waiting = null
  const forget = async () => {
    const { key } = waiting
    waiting = null
    await notes?.end(key)
  }
  let last = Promise.resolve()
  const unsure = (error) => (error?.status ? error : Object.assign(
    new Error(/session/i.test(error?.message || '') ? error.message : 'LifeMap could not confirm this save. Check your connection and press Save again. It will not be saved twice.'), { cause: error }))
  const run = async (edit) => {
    const text = JSON.stringify(edit)
    if (waiting && waiting.text !== text) {
      let result
      try { result = await settle({ key: waiting.key }) } catch (error) { throw unsure(error) }
      await forget()
      if (result.applied) throw Object.assign(new Error('Your earlier save did go through. Check it before you change it again.'), { code: 'EARLIER_SAVED' })
    }
    if (!waiting) {
      waiting = { text, key: newKey() }
      await notes?.begin(waiting.key) // On disk before anything is sent.
    }
    for (let again = true; ; again = false) {
      try {
        const body = { key: waiting.key, format: FORMAT, ...edit }
        const result = await (notes ? notes.during(waiting.key, () => send(body)) : send(body))
        await forget()
        return result
      } catch (error) {
        if (error?.status && error.status < 500) {
          await forget()
          if (error.status === 404 && !/user not found/i.test(error.message)) {
            throw Object.assign(new Error('This version of LifeMap needs a server update that is not live yet. Nothing was saved.'), { status: 404 })
          }
          throw error
        }
        if (!again) throw unsure(error)
      }
    }
  }
  // One at a time, so a save still on its way is never mistaken for a lost one.
  const save = (edit) => {
    const result = last.then(() => run(edit))
    last = result.catch(() => {})
    return result
  }
  save.recover = async () => (notes ? notes.recover(settle) : null)
  save.close = () => { if (waiting) notes?.release(waiting.key) }
  return save
}
