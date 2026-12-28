"""Two people editing one plan, through the real screens (start backend.mjs first).
   python -X utf8 mobile-android/qa/conflicts.py <apk or desktop zip> <width>x<height>[,...] [screenshot folder]"""
import sys, traceback, urllib.parse
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0, str(__import__('pathlib').Path(__file__).parent))
from common import *
from browser import CHECK
from playwright.sync_api import sync_playwright

# register: page, table, name column, amount column, a row for it
REG = {
    'assets': ('/assets', 'assets', 'name', 'current_value', dict(tag='Investment', category='Other', expected_return=0.06)),
    'work': ('/work-assets', 'work_assets', 'stream', 'amount', dict(growth_rate=0.05, end_age=60)),
    'goals': ('/goals', 'financial_goal', 'name', 'target_amount', dict(target_age=50, target_year=2036, category='Other', flexibility='Committed', span_years=1, inflation_pct=6)),
    'loans': ('/loans', 'financial_loan', 'name', 'principal_outstanding', dict(lender='Bank', type='Home loan', rate=8.4, emi=700, frequency='Monthly', end_date='2040-12-31')),
    'planned': ('/loans', 'planned_loan', 'name', 'principal', dict(lender='Bank', type='Home loan', rate=9, emi=700, frequency='Monthly', start_year=2035)),
    'expenses': ('/expenses', 'financial_expense', 'description', 'amount', dict(category='Living', frequency='Monthly', need_type='Need', personal_inflation=0.06, start_age=40, end_age=85)),
    'insurance': ('/insurance', 'financial_insurance', 'provider', 'cover', dict(policy_type='Term life', premium=1200, frequency='Yearly')),
}
# Presses a button on the smallest card or table row that holds the named record.
PRESS = """([name, label]) => { const root = document.querySelector('#content') || document.querySelector('main');
 const leaf = [...root.querySelectorAll('*')].filter(e => !e.children.length && e.textContent.trim().includes(name)).concat([...root.querySelectorAll('td,h3,h4,b,div')].filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.includes(name))))[0];
 for (let e = leaf; e && e !== root.parentElement; e = e.parentElement) { const b = [...e.querySelectorAll('button')].find(b => b.textContent.trim() === label); if (b) { b.click(); return true } } return false }"""


def run(job):
    apk, w, h, shots, part = job  # part: the registers to go through, or none for everything else
    phone, done, state, other = w < 1000, [], {}, {}
    adv = control('/advisor')
    c = control('/client?o=' + urllib.parse.quote(json.dumps(dict(name=f'Conflict {w} {"-".join(part)}', advisor=adv['id'], total=100000, personal=0, assets=[['Original', 'Investment', 70000]]))))
    ct = token(c['email'])
    staff = control(f"/token?email={adv['username']}&mail={adv['email']}")['token']
    Q = f"?userId={c['id']}"
    rows = lambda reg: [r for r in control('/rows?table=' + REG[reg][1]) if r['user_id'] == c['id'] and not r.get('loan_id') and not r.get('insurance_id')]
    have = lambda reg: {r[REG[reg][2]]: float(r[REG[reg][3]]) for r in rows(reg)}
    prof = lambda: next(r for r in control('/rows?table=financial_profile') if r['id'] == c['profile'])
    total = lambda: float(prof()['total_asset_gross_market_value'])
    add = lambda reg, name, value: save([dict(register=reg, op='add', values={**REG[reg][4], REG[reg][2]: name, REG[reg][3]: value})], staff, Q)
    def advisor_edit(reg, was, /, **values):
        paths = dict(assets='asset', work='work-assets', goals='goals', loans='loans', planned='planned-loans', expenses='expenses', insurance='insurance')
        got = api('GET', f"/admin/financial/{paths[reg]}/{c['id']}{Q}", None, staff)
        r = next(r for r in (got if isinstance(got, list) else next(v for v in got.values() if isinstance(v, list))) if r[REG[reg][2]] == was)
        return save([dict(register=reg, op='edit', id=r['id'], version=r['row_version'], values=values)], staff, Q)
    for reg in REG:
        if reg != 'assets': add(reg, 'Original', 70000)

    with sync_playwright() as pw:
        b = pw.chromium.launch(channel='chrome')
        x = b.new_context(viewport=dict(width=w, height=h), service_workers='block', **(dict(is_mobile=True, has_touch=True) if phone else {}))
        if phone: x.add_init_script(BRIDGE)
        x.add_init_script(f"{'LifeMapNative.write' if phone else 'localStorage.setItem'}('authToken','{ct}')")
        p = x.new_page(); p.set_default_timeout(8000); errors = []
        p.on('pageerror', lambda e: errors.append(str(e)[:200])); p.on('dialog', lambda d: d.accept())
        p.route('**/*', handler(apk, state))
        def ok(name, value=True, note=''):
            if not value and shots: p.screenshot(path=f'{shots}/{w}-FAILED.png')
            assert value, f'after {len(done)}: FAILED {name} {note}'
            done.append(name)
        def show(reg):
            p.goto('https://qa.lifemap.local' + REG[reg][0]); p.wait_for_selector('main .head')
            # Only the detailed view lists every income and goal with Remove.
            if p.evaluate("v => { const was = localStorage.lifemap_view || 'simple'; localStorage.lifemap_view = v; return was !== v }", 'advisor' if reg in ('work', 'goals') else 'simple'):
                p.reload(); p.wait_for_selector('main .head')
            p.wait_for_timeout(250)
            tabs = p.locator('#tabs button')
            for i in reversed(range(max(1, tabs.count()))):
                if tabs.count(): tabs.nth(i).click(); p.wait_for_timeout(150)
                text = p.locator('#content').inner_text()
                if any(n in text for n in ('Original', 'Renamed', 'Second')) and p.evaluate("()=>[...document.querySelectorAll('main button')].some(b=>b.textContent.trim()==='Edit')"):
                    if reg not in ('loans', 'planned') or tabs.nth(i).inner_text() != 'Table' and ('plan' in tabs.nth(i).inner_text().lower()) == (reg == 'planned'): return
            raise AssertionError('no list for ' + reg)
        def press(name, label):
            for _ in range(20):  # the list may still be refreshing
                if p.evaluate(PRESS, [name, label]): return True
                p.wait_for_timeout(100)
            if shots: p.screenshot(path=f'{shots}/{w}-FAILED.png')
        def edit(reg, value, name='Original', old=70000):
            assert press(name, 'Edit'), 'no Edit for ' + reg
            p.wait_for_selector('.ov .btn.pri')
            i = p.evaluate("v=>[...document.querySelectorAll('.ov input')].findIndex(i=>Number(i.value)===v)", old)
            assert i >= 0, 'no amount in ' + reg
            p.locator('.ov input').nth(i).fill(str(value))
        put = lambda: p.locator('.ov .btn.pri').last.click()
        def closed(): p.wait_for_selector('.ov', state='detached'); p.wait_for_timeout(350)
        def remove(name):
            assert press(name, 'Remove'), (done[-1:], p.locator('#content').inner_text()[:900])
            if phone: p.locator('.pocket-ask .risk').click()
        clash = lambda kind='edit': p.wait_for_selector(f'[data-conflict={kind}]')
        pick = lambda label: p.locator('.ov').last.get_by_text(label, exact=True).click()

        for reg in part:
            show(reg)                                   # this screen has loaded one row
            add(reg, 'Second', 100)                     # the advisor adds another
            edit(reg, 60000); put(); closed()           # and the client saves an edit to the first
            ok(f'{reg}: a row added elsewhere survives a save from an older screen', have(reg) == {'Original': 60000, 'Second': 100}, have(reg))
            edit(reg, 50000, old=60000)                 # the form is open while the advisor changes the same row
            amount, name = REG[reg][3], REG[reg][2]
            advisor_edit(reg, 'Original', **{amount: 65000, name: 'Renamed'})
            before = have(reg); put(); clash()
            text = p.locator('[data-conflict]').inner_text()
            ok(f'{reg}: a change to the same row is shown, nothing written', have(reg) == before and '65,000' in text and '50,000' in text, text)
            if phone: ok(f'{reg}: the message fits the screen', p.evaluate("()=>{const r=document.querySelector('[data-conflict]').closest('.modal').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1}"))
            if shots and reg in ('assets', 'loans'): p.screenshot(path=f'{shots}/{w}-conflict-{reg}.png')
            if reg in ('assets', 'goals', 'insurance'):
                p.keyboard.press('Escape'); p.wait_for_selector('[data-conflict]', state='detached')
                ok(f'{reg}: going back keeps what was typed', p.evaluate("()=>[...document.querySelectorAll('.ov input')].some(i=>Number(i.value)===50000)"))
                put(); clash()
                p.locator('.ov').last.locator('.x').click(); p.wait_for_selector('[data-conflict]', state='detached')
                ok(f'{reg}: so does its close button, without asking to discard', not p.locator('dialog[open]').count() and p.locator('.ov').count() == 1)
                put(); clash()
            pick('Save mine anyway'); closed()
            ok(f'{reg}: saving mine changes only what I edited', have(reg) == {'Renamed': 50000, 'Second': 100}, have(reg))
            show(reg); advisor_edit(reg, 'Renamed', **{amount: 45000}); remove('Renamed'); clash('remove')
            ok(f'{reg}: a stale Remove is held back', have(reg) == {'Renamed': 45000, 'Second': 100}, have(reg))
            pick('Show the latest'); p.wait_for_selector('[data-conflict]', state='detached'); p.wait_for_timeout(500); show(reg)
            ok(f'{reg}: Show the latest loads it', '45,000' in p.locator('#content').inner_text())
            remove('Renamed'); p.wait_for_function("()=>!document.querySelector('#content').innerText.includes('Renamed')"); p.wait_for_timeout(300)
            ok(f'{reg}: Remove takes only that row', have(reg) == {'Second': 100}, have(reg))
        if 'assets' in part: ok('the total followed the asset exactly', total() == 100000 - 10000 - 15000 - 5000 - 45000, total())
        if part:
            assert not errors, errors
            b.close(); return done

        # Double tap, lost answer, no connection.
        show('assets'); state['slow'] = 0.5; was = total()
        edit('assets', 60000); p.evaluate("()=>{const b=[...document.querySelectorAll('.ov .btn.pri')].at(-1);b.click();b.click();b.click()}"); closed(); state['slow'] = 0
        ok('three quick taps on Save count once', total() == was - 10000, (was, total()))
        state['lose'] = 1; edit('assets', 50000, old=60000); put(); closed()
        ok('a lost answer is recovered without a second reduction', total() == was - 20000 and have('assets')['Original'] == 50000, total())
        state['lose'] = 2; edit('assets', 40000, old=50000); put(); p.wait_for_timeout(900)
        ok('an unanswered save says so and keeps the form', p.locator('.ov').count() == 1 and 'could not confirm' in p.locator('body').inner_text())
        ok('the message is on screen and does not cover Save', p.evaluate("()=>{const b=[...document.querySelectorAll('.ov .btn.pri')].at(-1),r=b.getBoundingClientRect(),t=document.querySelector('[data-sonner-toast]').getBoundingClientRect();return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))&&t.top>=0&&t.bottom<=innerHeight}"))
        if shots: p.screenshot(path=f'{shots}/{w}-unconfirmed.png')
        put(); closed(); ok('pressing Save again does not repeat it', total() == was - 30000 and have('assets')['Original'] == 40000, total())
        state['fail'] = {'/plan-changes'}; edit('assets', 30000, old=40000); put(); p.wait_for_timeout(900)
        ok('no connection: nothing changes', total() == was - 30000 and p.locator('.ov').count() == 1)
        state['fail'] = set(); put(); closed(); ok('and the same form saves once it is back', total() == was - 40000, total())

        # The Save button on an old screen writes nothing over newer work.
        show('goals'); set_totals(c['id'], 900000, 0, ct); add('goals', 'Third', 5); state['writes'] = []
        p.locator('#saveplan').click(); p.wait_for_timeout(700)
        ok('Save my plan on an old screen overwrites nothing', not state['writes'] and total() == 900000 and 'Third' in have('goals') and 'Third' in p.locator('#content').inner_text(), state['writes'])

        # Plan details and assumptions: different fields merge, the same field is shown.
        p.goto('https://qa.lifemap.local/growth-assumptions'); p.wait_for_selector('main input'); p.wait_for_timeout(300)
        save([], staff, Q, profile=dict(values=dict(inflation_rate=0.05), expected=dict(inflation_rate=0.06)))
        i = p.evaluate("()=>[...document.querySelectorAll('main input')].findIndex(i=>Number(i.value)===10)"); p.locator('main input').nth(i).fill('11')
        p.locator('main .btn.pri').last.click(); p.wait_for_timeout(700); r = prof()
        ok('assumptions: my rate and the advisor’s rate are both kept', (float(r['asset_growth_rate']), float(r['inflation_rate'])) == (0.11, 0.05), (r['asset_growth_rate'], r['inflation_rate']))
        p.goto('https://qa.lifemap.local/'); p.wait_for_selector('main .kpis'); p.get_by_text('Change', exact=True).first.click(); p.wait_for_selector('.ov input')
        save([], staff, Q, profile=dict(values=dict(lifespan_years=80), expected=dict(lifespan_years=85)))
        p.locator('.ov input').nth(2).fill('90'); put(); clash()
        ok('plan details: the same field changed twice is shown', prof()['lifespan_years'] == 80 and '80' in p.locator('[data-conflict]').inner_text())
        pick('Save mine anyway'); closed(); ok('plan details: mine is saved when I choose it', prof()['lifespan_years'] == 90 and total() == 900000)
        p.goto('https://qa.lifemap.local/goals-original'); p.wait_for_selector('main .head'); ok('the old goals grid now opens Goals', p.url.endswith('/goals'))
        assert not errors, errors
        b.close()
    return done


def safe(job):
    try: return job[1:3], run(job), None
    except Exception as e: return job[1:3], [], traceback.format_exc()[-3000:]


if __name__ == '__main__':
    shots = sys.argv[3] if len(sys.argv) > 3 else ''
    if shots: Path(shots).mkdir(parents=True, exist_ok=True)
    parts = (('assets', 'work'), ('goals', 'loans', 'planned'), ('expenses', 'insurance'), ())
    jobs = [(sys.argv[1], *map(int, s.split('x')), shots, part) for s in sys.argv[2].split(',') for part in parts]
    every = []
    bad = 0
    with ProcessPoolExecutor(4) as pool:
        for size, names, error in pool.map(safe, jobs):
            bad += bool(error); every += names; print(size, len(names), 'checks', 'FAIL ' + error if error else 'PASS', flush=True)
    if not bad: print(*dict.fromkeys(every), sep='\n  ')
    sys.exit(bool(bad))
