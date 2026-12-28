"""The packaged app shows one figure for loans in the next 12 months: dashboard, goals, loans, budget and year-by-year table.
   python -X utf8 mobile-android/qa/loans.py <apk or desktop zip> <width>x<height>[,...] [screenshot folder]"""
import datetime, sys, urllib.parse
sys.path.insert(0, str(__import__('pathlib').Path(__file__).parent))
from common import *
from browser import CHECK
from playwright.sync_api import sync_playwright

soon = lambda n: (datetime.date.today() + datetime.timedelta(n)).isoformat()
# name, loan row, paid in the next 12 months, does it differ from 12 months of EMI
CASES = [
    ('ends-soon', dict(principal_outstanding=1000, rate=0, emi=100000, frequency='Monthly'), 1000, True),
    ('balloon-6-days', dict(principal_outstanding=600000, rate=0, emi=0, frequency='One-time', end_date=soon(6)), 600000, True),
    ('ordinary', dict(principal_outstanding=1000000, rate=12, emi=20000, frequency='Monthly'), 240000, False),
]
inr = lambda n: '₹' + (lambda s: s if len(s) <= 3 else ','.join(([s[:-3][:len(s[:-3]) % 2]] if len(s[:-3]) % 2 else []) + [s[:-3][i:i + 2] for i in range(len(s[:-3]) % 2, len(s[:-3]), 2)] + [s[-3:]]))(str(int(n + .5)))


def run(apk, w, h, shots):
    bad, n = [], 0
    with sync_playwright() as pw:
        b = pw.chromium.launch(channel='chrome')
        for name, loan, year, uneven in CASES:
            c = control('/client?o=' + urllib.parse.quote(json.dumps(dict(name='Loans', total=0, personal=0, assets=[]))))
            t = token(c['email'])
            save([dict(register='loans', op='add', values=dict(name='Test loan', lender='B', type='Other', **loan))], t)
            x = b.new_context(viewport=dict(width=w, height=h), is_mobile=w < 1000, has_touch=w < 1000, service_workers='block')
            x.add_init_script(BRIDGE); x.add_init_script(f"if(!sessionStorage.started){{sessionStorage.started=1;localStorage.setItem('lifemap_view','advisor');" + (f"LifeMapNative.write('authToken','{t}')" if w < 1000 else f"localStorage.setItem('authToken','{t}')") + '}')
            p = x.new_page(); p.set_default_timeout(8000); p.route('**/*', handler(apk, {}))
            def text(path, tab=0):
                p.goto('https://qa.lifemap.local' + path); p.wait_for_selector('main .head', state='attached')
                p.evaluate("i=>document.querySelectorAll('#tabs button')[i]?.click()", tab); p.wait_for_timeout(350)
                if shots and tab == 0: p.screenshot(path=str(Path(shots) / f'{w}-{name}-{path.strip("/") or "plan"}.png'))
                if w < 1000: bad.extend(f'{name} {path} {e}' for e in p.evaluate(CHECK))
                return p.locator('#content').inner_text()
            def ok(what, value):
                nonlocal n
                n += 1
                if not value: bad.append(f'{name}: {what}')
            left, month = inr(100000 - year / 12) if year <= 1200000 else None, inr(year / 12)
            plan, goals, loans, budget = text('/'), text('/goals', 1), text('/loans'), text('/expenses')
            ok(f'dashboard says {left} is left', left in plan); ok(f'goals say {left}', left in goals); ok(f'budget says {left}', left in budget)
            ok(f'loans page says {month} a month', month in loans); ok(f'budget says {month}', month in budget)
            ok('share of income', f'₹{round(year / 12000)} goes to loan' in loans.replace('\n', ' '))
            ok('the difference from the EMI is explained only when there is one', (p.goto('https://qa.lifemap.local/loans'), p.wait_for_selector('main .head', state='attached'), p.wait_for_timeout(300), p.locator('[data-loan-flow]').count())[-1] == int(uneven))
            if uneven: ok('12-month total on the loan card', inr(year) in loans)
            rows = p.goto('https://qa.lifemap.local/') and (p.wait_for_selector('main .head', state='attached'), p.evaluate("[...document.querySelectorAll('#tabs button')].find(b=>/year/i.test(b.textContent))?.click()"), p.wait_for_timeout(300), p.evaluate("[...document.querySelectorAll('table.t tbody tr')].slice(0,1).map(r=>r.innerText)"))[-1]
            print(' ', w, name, 'left', left, 'loans', month, 'first year row', repr(rows[0]) if rows else 'none')
            ok('year-by-year table', rows and (w < 1000 or {1000: '₹1,000', 600000: '₹6 lakh', 240000: '₹2.4 lakh'}[year] == rows[0].split('\t')[3]))
            x.close()
        b.close()
    print((w, h), n, 'checks', 'FAIL' if bad else 'PASS'); [print('  ', e) for e in bad]
    return not bad


if __name__ == '__main__':
    shots = sys.argv[3] if len(sys.argv) > 3 else None
    if shots: Path(shots).mkdir(parents=True, exist_ok=True)
    sys.exit(not all([run(sys.argv[1], *map(int, s.split('x')), shots) for s in sys.argv[2].split(',')]))
