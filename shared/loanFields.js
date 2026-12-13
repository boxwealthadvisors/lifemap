// The same allowlist drives browser forms, server validation and the field inventory.
// Amounts are rupees. Nominal rates and APR use percentage points.
export const classifications = {
  'Housing and property': [
    'Home purchase loan',
    'Home construction loan',
    'Plot loan',
    'Home improvement loan',
    'Home extension loan',
    'Home loan top-up',
    'Loan against property',
  ],
  Vehicle: ['New car loan', 'Used car loan', 'Two-wheeler loan', 'Commercial vehicle loan'],
  Education: ['Domestic education loan', 'Overseas education loan', 'Skill development loan'],
  'Personal and consumption': [
    'Personal loan',
    'Consumer durable loan',
    'Medical loan',
    'Travel loan',
    'Marriage loan',
    'Other personal borrowing',
  ],
  'Credit facilities': [
    'Credit card outstanding balance',
    'Credit card EMI',
    'Buy Now Pay Later',
    'Personal overdraft',
    'Line of credit',
  ],
  'Asset-backed borrowing': [
    'Loan against mutual funds',
    'Loan against shares',
    'Loan against bonds',
    'Loan against fixed deposits',
    'Loan against insurance policies',
    'Gold loan',
    'Other asset-backed borrowing',
  ],
  'Informal and employment-related borrowing': [
    'Loan from family',
    'Loan from friends',
    'Employer loan',
    'Salary advance',
    'Other informal borrowing',
  ],
  'Business and agricultural borrowing': [
    'Business term loan',
    'Working capital loan',
    'Cash credit',
    'Business overdraft',
    'Crop loan',
    'Kisan Credit Card',
    'Agricultural equipment loan',
    'Agricultural term loan',
  ],
  'Other borrowing': [
    'Microfinance loan',
    'Cooperative society loan',
    'Reverse mortgage',
    'Other secured borrowing',
    'Other unsecured borrowing',
  ],
}
export const frequencies = [
  'weekly',
  'fortnightly',
  'monthly',
  'quarterly',
  'half-yearly',
  'annual',
  'once',
  'custom',
]
export const structures = [
  'emi',
  'equal',
  'interest-only',
  'bullet',
  'balloon',
  'revolving',
  'step-up',
  'step-down',
  'deferred',
  'pre-emi',
  'flexible',
  'custom',
  'reverse',
]
export const tabs = ['Overview', 'Loan Terms', 'Repayments', 'Planning & Analytics', 'Documents', 'Activity']
export const revolving = (l) =>
  l.structure === 'revolving' ||
  /overdraft|credit card outstanding|line of credit|cash credit|kisan credit/i.test(l.type || '')
export const floating = (l) => l.rateType === 'floating' || l.rateType === 'hybrid'
export const planned = (l) => l.status === 'planned'
const interest = (l) => l.method !== 'free'
const secured = (l) => l.secured === true
const field = (key, label, kind = 'text', when) => ({ key, label, kind, when })
const date = (key, label, when) => field(key, label, 'date', when)
const money = (key, label, when) => field(key, label, 'money', when)
const rate = (key, label, when) => field(key, label, 'rate', when)
const yes = (key, label, when) => field(key, label, 'boolean', when)
const count = (key, label, when) => field(key, label, 'count', when)
const section = (tab, title, fields, when, rows) => ({ tab, title, fields, when, rows })
const amount = money('amount', 'Amount'),
  day = date('date', 'Date')
export const sections = [
  section(0, 'Loan details', [
    field('name', 'Loan name'),
    field('type', 'Loan type', 'loanType'),
    field('lender', 'Lender'),
    money('balance', 'Principal outstanding'),
    rate('annualRate', 'Interest % p.a.', (l) => interest(l) || l.annualRate > 0),
    money('instalment', 'Instalment', (l) => !revolving(l)),
    field('frequency', 'Frequency', frequencies, (l) => !revolving(l)),
    field('structure', 'Repayment structure', structures),
    field('method', 'Interest calculation', ['reducing', 'flat', 'free']),
    date('startDate', 'Expected borrowing date', planned),
  ]),
  section(0, 'Balance & payment dates', [
    date('asOf', 'Balance as of', (l) => !planned(l)),
    date('nextDue', 'Next payment', (l) => !revolving(l)),
    date('maturity', 'Current maturity'),
  ]),
  section(0, 'Classification & source', [
    field('category', 'Category', Object.keys(classifications)),
    field('subtype', 'Subtype'),
    field('purpose', 'Purpose'),
    field('lenderType', 'Lender type'),
    field('branch', 'Lender branch'),
    field('accountSuffix', 'Account · last 4 digits', 'suffix'),
    field('currency', 'Currency', ['INR']),
    yes('secured', 'Secured'),
    field('repaymentStatus', 'Repayment status', [
      'regular',
      'overdue',
      'restructured',
      'deferred',
      'disputed',
    ]),
    field('source', 'Balance source', ['statement', 'manual estimate', 'lender', 'import']),
    yes('verified', 'Lender verified'),
    date('verifiedAt', 'Last verified'),
  ]),
  section(0, 'Ownership & allocation', [
    field('borrower', 'Primary borrower'),
    field('entity', 'Borrowing entity', [
      'individual',
      'family',
      'HUF',
      'proprietorship',
      'company',
      'other',
    ]),
    yes('joint', 'Joint arrangement'),
    field('allocation', 'Liability share %', 'percent'),
    field('contribution', 'Repayment share %', 'percent'),
    field('payer', 'Person making payments'),
    yes('includeInPlan', 'Include in personal plan'),
  ]),
  section(
    0,
    'Other participants',
    [
      field('name', 'Name'),
      field('role', 'Role', ['co-borrower', 'guarantor']),
      field('allocation', 'Liability share %', 'percent'),
      field('contribution', 'Payment share %', 'percent'),
    ],
    null,
    'participants',
  ),
  section(
    0,
    'Outstanding charges & arrears',
    [
      money('accruedInterest', 'Unpaid interest'),
      money('outstandingFees', 'Outstanding charges'),
      money('overdue', 'Overdue amount'),
      count('daysPastDue', 'Days past due'),
      count('missed', 'Missed instalments'),
      money('settlement', 'Foreclosure quote'),
      date('quoteExpiry', 'Quote expires'),
    ],
    (l) => !planned(l),
  ),
  section(
    0,
    'Credit facility',
    [
      money('creditLimit', 'Approved limit'),
      date('statementDate', 'Statement date'),
      money('statementBalance', 'Statement outstanding'),
      money('minimumDue', 'Minimum due'),
      money('totalDue', 'Total due'),
      date('dueDate', 'Payment due'),
      count('graceDays', 'Interest-free days'),
      date('renewalDate', 'Renewal date'),
      money('intendedPayment', 'Intended payment'),
      date('targetDate', 'Target payoff'),
    ],
    revolving,
  ),
  section(1, 'Sanction & drawdown', [
    date('sanctionDate', 'Sanctioned on'),
    money('sanctioned', 'Sanctioned amount'),
    money('disbursed', 'Disbursed total'),
    money('netReceived', 'Net received'),
    date('firstDisbursed', 'First draw'),
    date('lastDisbursed', 'Final draw'),
    field('disbursementMethod', 'Drawdown method'),
    count('originalTenure', 'Original months'),
    date('sanctionExpiry', 'Offer expiry'),
    date('startDate', 'Loan start', (l) => !planned(l)),
  ]),
  section(1, 'Disbursements', [day, amount], null, 'disbursements'),
  section(1, 'Interest terms', [
    field('rateType', 'Rate type', ['fixed', 'floating', 'hybrid'], interest),
    rate('originalRate', 'Original rate %', interest),
    rate('apr', 'APR %'),
    field('basis', 'Interest accrual basis', 'text', interest),
    date('fixedExpiry', 'Fixed period ends', (l) => l.rateType === 'hybrid'),
  ]),
  section(
    1,
    'Benchmark & reset',
    [
      field('benchmark', 'Benchmark'),
      rate('benchmarkRate', 'Benchmark %'),
      field('spread', 'Spread in points', 'signedRate'),
      date('revisedAt', 'Last reset'),
      field('resetFrequency', 'Reset interval'),
      date('nextReset', 'Next reset'),
      rate('floor', 'Floor %'),
      rate('cap', 'Cap %'),
    ],
    (l) => interest(l) && floating(l),
  ),
  section(1, 'Rate revisions', [day, rate('rate', 'New annual %')], interest, 'rates'),
  section(
    1,
    'Fees & charges',
    [
      day,
      field('type', 'Charge', [
        'processing',
        'documentation',
        'legal',
        'valuation',
        'stamp duty',
        'insurance',
        'tax',
        'other upfront',
        'annual',
        'penalty',
        'bounce',
        'conversion',
        'other',
      ]),
      amount,
      yes('financed', 'Financed in principal'),
    ],
    null,
    'charges',
  ),
  section(1, 'Security arrangement', [field('security', 'Security terms')], secured),
  section(
    1,
    'Collateral',
    [
      field('type', 'Collateral type'),
      field('assetId', 'Linked asset', 'assets'),
      money('originalValue', 'Original value'),
      money('value', 'Current value'),
      day,
      field('limit', 'Lender LTV limit %', 'percent'),
      yes('released', 'Released'),
      field('insuranceId', 'Linked cover', 'insurance'),
    ],
    secured,
    'collateral',
  ),
  section(2, 'Payment instructions', [
    money('originalInstalment', 'Original instalment'),
    date('repaymentStart', 'Payments start'),
    field('dueDay', 'Due day', 'day'),
    money('nextAmount', 'Next payment amount'),
    count('originalCount', 'Contracted payments'),
    count('tenure', 'Remaining months'),
    date('originalMaturity', 'Original maturity'),
    field('mode', 'Payment mode'),
    field('bankSuffix', 'Bank account · last 4 digits', 'suffix'),
    yes('autoDebit', 'Auto-debit'),
  ]),
  section(
    2,
    'Recorded payments',
    [
      day,
      money('principal', 'Principal'),
      money('interest', 'Interest'),
      money('prepayment', 'Extra principal'),
      money('fees', 'Charges'),
      field('reference', 'Reference'),
    ],
    (l) => !planned(l),
    'payments',
  ),
  section(
    2,
    'Moratorium & balloon',
    [
      date('moratoriumStart', 'Moratorium starts'),
      date('moratoriumEnd', 'Moratorium ends'),
      field(
        'moratoriumTreatment',
        'Interest treatment',
        ['capitalise', 'pay', 'waive'],
        (l) => l.moratoriumEnd || l.structure === 'deferred',
      ),
      money('preEmi', 'Pre-EMI', (l) => l.structure === 'pre-emi'),
      money('balloonAmount', 'Balloon payment', (l) => l.structure === 'balloon'),
      date('balloonDate', 'Balloon date', (l) => l.structure === 'balloon'),
    ],
    (l) => !revolving(l),
  ),
  section(2, 'Prepayment terms', [
    yes('canPrepay', 'Partial payment allowed'),
    yes('canForeclose', 'Foreclosure allowed'),
    date('lockUntil', 'Lock-in ends'),
    money('minPrepayment', 'Minimum extra'),
    money('maxPrepayment', 'Maximum extra'),
    money('prepaymentFee', 'Partial payment fee'),
    money('foreclosureFee', 'Foreclosure fee'),
    field('prepaymentTreatment', 'Application', ['reduce tenure', 'reduce instalment']),
  ]),
  section(2, 'Planned extra payments', [day, amount], null, 'prepayments'),
  section(
    2,
    'Custom schedule',
    [day, amount],
    (l) => ['custom', 'step-up', 'step-down', 'flexible'].includes(l.structure) || l.frequency === 'custom',
    'schedule',
  ),
  section(3, 'LifeMap connections', [
    field('goalId', 'Goal', 'goals'),
    money('goalFunding', 'Loan-funded portion', (l) => l.goalId),
    field('assetId', 'Purchased asset', 'assets'),
    field('insuranceId', 'Loan protection', 'insurance'),
    field('workAssetId', 'Income stream', 'workAssets'),
    field('expenseId', 'Existing expense', 'expenses'),
    field('fundingSource', 'Repayment source'),
    yes('netWorth', 'Include in net worth'),
    yes('cashFlow', 'Include in cash flow'),
    field('taxCategory', 'Potential tax category'),
    yes('taxVerified', 'Deductibility checked'),
  ]),
  section(
    3,
    'Borrowing plan',
    [
      money('downPayment', 'Down payment'),
      count('tenure', 'Expected months'),
      field('planName', 'Scenario name'),
      field('planStatus', 'Confirmation', ['proposed', 'deferred', 'approved by lender']),
    ],
    planned,
  ),
  section(5, 'Notes & labels', [field('notes', 'Notes', 'note'), field('tags', 'Tags')]),
  section(
    5,
    'Reminders',
    [
      day,
      field('type', 'Reminder', [
        'instalment',
        'rate reset',
        'facility renewal',
        'moratorium expiry',
        'planned borrowing',
        'loan closure',
        'custom',
      ]),
      field('note', 'Reminder text'),
      yes('done', 'Completed'),
    ],
    null,
    'reminders',
  ),
  section(5, 'Comments', [day, field('note', 'Comment', 'note')], null, 'comments'),
]
const lifecycle = [
  field('status', 'Status', ['current', 'planned', 'closed', 'cancelled']),
  yes('archived', 'Archived'),
  date('closedDate', 'Closure date'),
]
export const fields = [
  ...new Map(
    [...sections.filter((s) => !s.rows).flatMap((s) => s.fields), ...lifecycle].map((f) => [f.key, f]),
  ).values(),
]
export const links = ['assets', 'goals', 'workAssets', 'insurance', 'expenses']
export const numericKinds = ['rate', 'signedRate', 'percent', 'day', 'money', 'count']
function validateField({ label, kind }, value) {
  if (value == null || value === '') return null
  const fail = () => {
    throw new Error('Check ' + label + '.')
  }
  if (Array.isArray(kind)) {
    if (!kind.includes(value)) fail()
    return value
  }
  if (kind === 'boolean') {
    if (typeof value !== 'boolean') fail()
    return value
  }
  if (links.includes(kind)) {
    if (
      !/^[1-9]\d{0,9}$/.test(String(value)) ||
      !['string', 'number'].includes(typeof value) ||
      +value > 2147483647
    )
      fail()
    return Number(value)
  }
  if (numericKinds.includes(kind)) {
    const max = { money: 1000000000000, percent: 100, day: 31, count: 10000 }[kind] ?? 999
    const min = kind === 'signedRate' ? -999 : kind === 'day' ? 1 : 0
    const decimals = ['day', 'count'].includes(kind) ? 0 : kind === 'money' ? 2 : 4
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < min ||
      value > max ||
      Number(value.toFixed(decimals)) !== value
    )
      fail()
    return value
  }
  if (typeof value !== 'string' || value.length > (kind === 'note' ? 5000 : 255) || value.includes('\u0000'))
    fail()
  if (kind === 'suffix' && !/^\d{4}$/.test(value)) fail()
  if (
    kind === 'date' &&
    (!/^(19|20|21)\d\d-\d\d-\d\d$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value)
  )
    fail()
  return value.trim() || null
}
function clean(raw, spec) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Expected a record.')
  return Object.fromEntries(
    spec.filter((f) => Object.hasOwn(raw, f.key)).map((f) => [f.key, validateField(f, raw[f.key])]),
  )
}
export function validateLoan(raw) {
  const l = clean(raw, fields)
  if (!l.name) throw new Error('Enter a loan name.')
  l.status ||= 'current'
  l.archived ??= false
  if (l.method === 'free' && l.annualRate > 0)
    throw new Error('Set the rate to zero before selecting interest-free.')
  for (const { rows, title, fields: spec } of sections.filter((s) => s.rows)) {
    const records = raw[rows] ?? []
    if (!Array.isArray(records) || records.length > 1000)
      throw new Error('Check ' + title + ' (maximum 1,000 entries).')
    const seen = new Set()
    l[rows] = records.map((r) => {
      const item = clean(r, spec)
      if (
        !item[spec[0].key] ||
        (['payments', 'participants', 'charges', 'comments', 'rates', 'reminders'].includes(rows) &&
          (rows === 'payments'
            ? !['principal', 'prepayment', 'interest', 'fees'].some((k) => item[k] > 0)
            : item[spec[1].key] == null)) ||
        (spec.some((f) => f.key === 'amount') && !(item.amount > 0))
      )
        throw new Error('Complete the dated amount or required details in ' + title + '.')
      const key =
        rows === 'rates' || rows === 'schedule'
          ? item.date
          : JSON.stringify(spec.map((f) => item[f.key] ?? (f.kind === 'money' ? 0 : null)))
      if (seen.has(key)) throw new Error('Duplicate entry in ' + title + '.')
      seen.add(key)
      return item
    })
  }
  for (const [start, end] of [
    ['moratoriumStart', 'moratoriumEnd'],
    ['minPrepayment', 'maxPrepayment'],
    ['floor', 'cap'],
    ['sanctionDate', 'sanctionExpiry'],
  ]) {
    if (l[start] != null && l[end] != null && l[start] > l[end])
      throw new Error(
        'Check ' +
          fields.find((f) => f.key === start).label +
          ' and ' +
          fields.find((f) => f.key === end).label +
          '.',
      )
  }
  return l
}
