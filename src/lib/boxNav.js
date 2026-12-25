export const BOX_NAV = [
  ['Overview', [['fp', 'FP Calculator', 'calc', '/']]],
  ['What I have', [['assets', 'Assets', 'wallet', '/assets'], ['work', 'Work Assets', 'brief', '/work-assets']]],
  ['What I want', [['goals', 'Goals', 'flag', '/goals']]],
  ['What I owe & spend', [['loans', 'Loans', 'loan', '/loans'], ['expenses', 'Expenses', 'receipt', '/expenses']]],
  ['Protect', [['insurance', 'Insurance', 'shield', '/insurance']]],
  ['Settings', [['profile', 'Your profile', 'user', '/profile'], ['assumptions', 'Growth assumptions', 'sliders', '/growth-assumptions'], ['privacy', 'Privacy & Data', 'lock', '/privacy-data']]],
]

export const BOX_PAGES = {
  fp: { title: 'FP Calculator', path: '/', tabs: [{ k: 'plan', n: 'My freedom plan' }, { k: 'years', n: 'Year by year', adv: true }] },
  assets: { title: 'Assets', path: '/assets', tabs: [{ k: 'own', n: 'What I own' }, { k: 'grow', n: 'How it grows' }, { k: 'list', n: 'My assets' }] },
  work: { title: 'Work Assets', path: '/work-assets', tabs: [{ k: 'earn', n: 'What I earn' }, { k: 'years', n: 'Income over the years' }, { k: 'table', n: 'Table', adv: true }] },
  goals: { title: 'Goals', path: '/goals', tabs: [{ k: 'cards', n: 'My goals' }, { k: 'afford', n: 'Can I afford all my goals?' }, { k: 'timeline', n: 'Timeline' }, { k: 'table', n: 'Table', adv: true }] },
  loans: { title: 'Loans', path: '/loans', tabs: [{ k: 'now', n: 'Loans I have now' }, { k: 'plan', n: 'Loans I plan to take' }, { k: 'path', n: 'Debt-free path' }, { k: 'table', n: 'Table', adv: true }] },
  expenses: { title: 'Expenses', path: '/expenses', tabs: [{ k: 'budget', n: 'My budget' }, { k: 'track', n: 'Track my spending' }, { k: 'future', n: 'Spending in future' }] },
  insurance: { title: 'Insurance', path: '/insurance', tabs: [{ k: 'covered', n: 'Am I covered?' }, { k: 'policies', n: 'My policies' }] },
  profile: { title: 'Your profile', path: '/profile', tabs: [] },
  assumptions: { title: 'Growth assumptions', path: '/growth-assumptions', tabs: [] },
  privacy: { title: 'Privacy & Data', path: '/privacy-data', tabs: [] },
}

export const PATH_TO_PAGE = {
  '/': 'fp',
  '/assets': 'assets',
  '/work-assets': 'work',
  '/goals': 'goals',
  '/loans': 'loans',
  '/expenses': 'expenses',
  '/insurance': 'insurance',
  '/profile': 'profile',
  '/growth-assumptions': 'assumptions',
  '/privacy-data': 'privacy',
}

export function pageFromPath(path) {
  const clean = String(path || '').split('?')[0]
  return PATH_TO_PAGE[clean] || 'fp'
}

export function visibleTabs(pageKey, view) {
  const tabs = BOX_PAGES[pageKey]?.tabs || []
  return tabs.filter((t) => !t.adv || view === 'advisor')
}

export const ASSET_GROUPS = [
  { id: 'mf', n: 'Mutual funds & stocks', cats: ['Equity mutual funds', 'Debt mutual funds', 'Hybrid / balanced funds', 'Direct equity / stocks', 'Equity', 'Debt', 'Mutual fund'] },
  { id: 'fixed', n: 'Fixed income', cats: ['Fixed deposits', 'FD', 'Government securities', 'Insurance-linked'] },
  { id: 'ret', n: 'Retirement', cats: ['PPF / EPF', 'PPF', 'EPF', 'NPS'] },
  { id: 'prop', n: 'Property', cats: ['Real estate', 'Home', 'Property'] },
  { id: 'gold', n: 'Gold & REITs', cats: ['Gold / SGB', 'Gold', 'REITs / InvITs', 'Other investment', 'Other'] },
  { id: 'cash', n: 'Cash & income', cats: ['Cash & savings', 'Cash', 'Income fund'] },
  { id: 'personal', n: 'Other / personal', cats: ['Jewellery', 'Art & collectibles', 'Vehicle', 'Other personal asset'] },
]

export function assetGroupName(cat, tag) {
  if (tag === 'Personal') return 'Other / personal'
  const raw = String(cat || '')
  const hit = ASSET_GROUPS.find((g) => g.cats.some((c) => raw.toLowerCase().includes(c.toLowerCase()) || c.toLowerCase().includes(raw.toLowerCase())))
  return hit ? hit.n : (raw || 'Other')
}

export const GOAL_TYPES = [
  'Home purchase', 'Vehicle', 'Higher education', 'Education abroad', 'Wedding',
  'Parental care', 'Medical corpus', 'Holiday / trip', 'Pilgrimage', 'Emergency fund',
  "Child's school fees", 'Home renovation', 'Business capital', 'Gadgets & appliances', 'Other',
]

export const LOAN_TYPES = ['Home loan', 'Car loan', 'Personal loan', 'Education loan', 'Gold loan', 'Credit card', 'Other']
export const POLICY_TYPES = ['Term life', 'Whole life', 'ULIP', 'Endowment', 'Health', 'Super top-up', 'Personal accident', 'Motor', 'Home', 'Travel', 'Other']
export const EXPENSE_TYPES = ['Need', 'Want']
export const FREQS = ['Monthly', 'Quarterly', 'Half-yearly', 'Annually']
