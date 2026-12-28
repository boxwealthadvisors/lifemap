"""Packaged web UI in Chrome against the local synthetic backend (start backend.mjs first).
   python -X utf8 mobile-android/qa/browser.py [apk] [layout|flows]"""
import sys, time
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0, str(__import__('pathlib').Path(__file__).parent))
from common import *
from playwright.sync_api import sync_playwright

SIZES = [(280, 653), (320, 640), (360, 740), (390, 844), (430, 932), (640, 360), (844, 390), (768, 1024), (841, 701), (1280, 800)]
CHECK = """()=>{const bad=[];const w=innerWidth;const vis=e=>{const r=e.getBoundingClientRect();return r.width>2&&r.height>2&&r};
 for(const e of document.querySelectorAll('.box-root *')){const r=vis(e);if(r&&(r.right>w+1||r.left<-1))bad.push('off-screen '+e.tagName+'.'+(e.className.baseVal??e.className));}
 for(const t of document.querySelectorAll('#tabs button')){const r=vis(t);if(r&&(r.left<-1||r.right>w+1||t.scrollWidth>t.clientWidth+1))bad.push('tab cut '+t.textContent)}
 const d=[...document.querySelectorAll('.dock button')];if(d.length!==5)bad.push('dock '+d.length);
 for(const b of [...d,...document.querySelectorAll('#tabs button,main .btn,main .link,#saveplan,#umenu')]){const r=vis(b);if(r&&(r.height<39.5||r.width<39.5))bad.push('small target '+b.textContent+' '+r.width+'x'+r.height)}
 if(document.documentElement.scrollWidth>w+1)bad.push('page scrolls sideways');
 return [...new Set(bad)].slice(0,5)}"""


def page_for(browser, apk, size, tok='', view='simple', state=None, extra=''):
    c = browser.new_context(viewport=dict(width=size[0], height=size[1]), is_mobile=True, has_touch=True, device_scale_factor=2, service_workers='block')
    c.add_init_script(BRIDGE)
    c.add_init_script(f"if(!sessionStorage.started){{sessionStorage.started=1;localStorage.setItem('lifemap_view','{view}');{extra};if('{tok}')LifeMapNative.write('authToken','{tok}')}}")
    p = c.new_page()
    p.set_default_timeout(8000)
    p.errors = []
    p.on('pageerror', lambda e: p.errors.append(str(e)[:200]))
    p.route('**/*', handler(apk, state if state is not None else {}))
    return p


def go(p, path='/'):
    p.goto('https://qa.lifemap.local' + path)
    p.wait_for_selector('main .head', state='attached')


def layout(job):
    apk, size, tok, edge = job
    failures, checks = [], 0
    with sync_playwright() as pw:
        b = pw.chromium.launch(channel='chrome')
        for who, t in (('planner', tok), ('extreme values', edge)):
            p = page_for(b, apk, size, t, 'advisor')
            for path in ROUTES:
                go(p, path)
                for i in range(max(1, p.locator('#tabs button').count())):
                    if p.locator('#tabs button').count() > 1: p.locator('#tabs button').nth(i).tap()
                    p.wait_for_timeout(40)
                    checks += 1
                    failures += [f'{size} {who} {path} tab {i}: {x}' for x in p.evaluate(CHECK)]
            failures += p.errors
        b.close()
    return size, checks, failures


def flows(job):
    apk, size, _, _ = job
    done, state = [], {}
    api_rows = lambda table: control('/rows?table=' + table)
    with sync_playwright() as pw:
        b = pw.chromium.launch(channel='chrome')
        p = page_for(b, apk, size, state=state)
        def ok(name, value=True):
            assert value, f'{size} FAILED {name}'
            done.append(name)
        back = lambda: p.evaluate('window.lifemapBack()')
        go(p)
        p.locator('.welcome .btn').tap()
        # A dedicated new account per window size, so runs do not share rows.
        mail = f'flow{size[0]}-{int(time.time())}@example.test'
        p.get_by_role('button', name='Sign up').last.tap()
        for field, value in (('name', 'Flow Tester'), ('email', mail), ('password', PASSWORD), ('confirm', PASSWORD)): p.fill('#signup-' + field, value)
        p.locator('#signup-consent').tap()
        p.get_by_role('button', name='Email me a code').tap()
        p.wait_for_selector('#signup-otp')
        code = control('/otp?email=' + mail)['code']
        p.fill('#signup-otp', '000000' if code != '000000' else '111111')
        p.get_by_role('button', name='Create account').tap()
        p.wait_for_timeout(400)
        ok('wrong email code is refused', p.locator('#signup-otp').is_visible() and p.evaluate("LifeMapNative.read()") == '{}')
        p.fill('#signup-otp', code)
        p.get_by_role('button', name='Create account').tap()
        p.wait_for_selector('.lm-modal', state='detached')
        p.wait_for_selector('.welcome', state='detached')
        ok('sign up with emailed code')
        ok('token is in the vault', 'authToken' in p.evaluate('JSON.parse(LifeMapNative.read())'))
        ok('no token in web storage', p.evaluate("!/eyJ|Token/.test(JSON.stringify({...localStorage}))"))
        for path in ROUTES:
            go(p, path); assert not p.evaluate(CHECK), (path, p.evaluate(CHECK))
        ok('empty account: every screen renders cleanly')

        go(p); p.get_by_text('Change', exact=True).tap()
        nums = p.locator('.ov input')
        for i, v in enumerate(('40', '30', '85')): nums.nth(i).fill(v)
        p.locator('.ov .btn.pri').tap(); p.wait_for_timeout(200)
        ok('impossible ages are refused', p.locator('.ov').count() == 1)
        nums.nth(1).fill('60'); p.locator('.ov .btn.pri').tap(); p.wait_for_selector('.ov', state='detached')
        p.wait_for_selector('.pchart')
        ok('valid ages save and draw the chart')

        go(p, '/assets'); p.locator('#tabs button').last.tap(); p.locator('.head .acts .btn').tap(); p.locator('.tile').first.tap()
        f = p.locator('.ov .f')
        p.locator('.ov .btn.pri').tap(); p.wait_for_timeout(150)
        ok('blank name is refused', p.locator('.ov').count() == 1)
        f.nth(0).locator('input').fill('Index fund'); f.nth(3).locator('input').fill('1250000')
        ok('amount is echoed in words', f.nth(3).get_attribute('data-money') == '₹12.5 lakh')
        back(); p.wait_for_selector('.pocket-ask[open]')
        p.get_by_text('Keep editing', exact=True).tap()
        ok('Android back does not drop a half-filled form', f.nth(0).locator('input').input_value() == 'Index fund')
        w, h = size
        p.set_viewport_size(dict(width=w, height=max(260, h - 300)))
        f.nth(3).locator('input').focus(); p.wait_for_timeout(150)
        r = p.locator('.ov .btn.pri').bounding_box()
        ok('Save stays reachable above the keyboard', r['y'] + r['height'] <= max(260, h - 300) + 1)
        p.set_viewport_size(dict(width=w, height=h))
        state['fail'] = {'/financial/plan-changes'}
        p.locator('.ov .btn.pri').tap(); p.wait_for_timeout(500)
        ok('failed save keeps the form open with its values', p.locator('.ov').count() == 1 and f.nth(0).locator('input').input_value() == 'Index fund')
        state['fail'] = set()
        p.locator('.ov .btn.pri').tap(); p.wait_for_selector('.ov', state='detached')
        mine = lambda: [a for a in api_rows('assets') if a['name'].startswith('Index fund') and a['user_id'] == uid]
        uid = next(u['id'] for u in api_rows('"user"') if u['email'] == mail)
        ok('retry saves exactly one asset in the database', len(mine()) == 1 and float(mine()[0]['current_value']) == 1250000)
        row = p.locator('td[data-role=title]').first
        ok('row starts closed', not p.locator('td[data-role=acts]').first.is_visible())
        row.tap(); ok('row opens on tap', row.get_attribute('aria-expanded') == 'true' and p.locator('td[data-role=acts]').first.is_visible())
        p.locator('td .link').first.tap(); p.locator('.ov .f').nth(0).locator('input').fill('Index fund edited'); p.locator('.ov .btn.pri').tap(); p.wait_for_selector('.ov', state='detached')
        ok('edit reaches the database', mine()[0]['name'] == 'Index fund edited')
        p.reload(); p.wait_for_selector('main .head', state='attached'); p.locator('#tabs button').last.tap()
        ok('edit survives restart', 'Index fund edited' in p.locator('#content').inner_text() and not p.locator('#lifemap-session-cover').is_visible())
        p.locator('td[data-role=title]').first.tap(); p.locator('td .link.red').first.tap(); p.get_by_text('Keep it', exact=True).tap(); p.wait_for_timeout(150)
        ok('Remove asks first and can be declined', len(mine()) == 1)
        p.locator('td .link.red').first.tap(); p.locator('.pocket-ask .risk').tap(); p.wait_for_timeout(600)
        ok('confirmed Remove deletes the row', not mine())
        prof = lambda: next(r for r in api_rows('financial_profile') if r['user_id'] == uid)
        total = lambda: (float(prof()['total_asset_gross_market_value'] or 0), float(prof()['personal_asset_value'] or 0))
        ok('removed asset leaves the saved plan total', total() == (0, 0))
        # A client whose wealth was entered as one lump, with only part of it listed.
        set_totals(uid, 5000000, 1000000, p.evaluate('JSON.parse(LifeMapNative.read()).authToken'))
        def add(name, value, purpose):
            p.locator('.head .acts .btn').tap(); p.locator('.tile').first.tap(); q = p.locator('.ov .f')
            q.nth(0).locator('input').fill(name); q.nth(2).locator('select').select_option(purpose); q.nth(3).locator('input').fill(str(value))
            p.locator('.ov .btn.pri').tap(); p.wait_for_selector('.ov', state='detached')
        def drop(name):
            p.locator('td[data-role=title]').filter(has_text=name).tap()
            p.locator('tr').filter(has_text=name).locator('.link.red').tap(); p.locator('.pocket-ask .risk').tap()
            p.wait_for_function("n => !document.querySelector('#content').innerText.includes(n)", arg=name); p.wait_for_timeout(500)
        go(p, '/assets'); p.locator('#tabs button').last.tap()
        add('Fund A', 1250000, 'Investment'); add('Bike B', 200000, 'Personal')
        ok('listing part of a lump sum does not change it', total() == (5000000, 1000000))
        def edit(name, value=None, purpose=None, rename=None):
            p.locator('td[data-role=title]').filter(has_text=name).tap(); p.locator('tr').filter(has_text=name).locator('.link').first.tap(); q = p.locator('.ov .f')
            if rename: q.nth(0).locator('input').fill(rename)
            if purpose: q.nth(2).locator('select').select_option(purpose)
            if value is not None: q.nth(3).locator('input').fill(str(value))
            p.locator('.ov .btn.pri').tap(); p.wait_for_selector('.ov', state='detached'); p.wait_for_timeout(300)
        edit('Fund A', 1000000); ok('lowering a value lowers the total by the difference', total() == (4750000, 1000000))
        edit('Fund A', 1250000); ok('raising it within the lump sum leaves the total', total() == (4750000, 1000000))
        edit('Fund A', rename='Fund A2'); ok('an edit that keeps the value keeps the total', total() == (4750000, 1000000))
        edit('Bike B', purpose='Investment'); ok('changing purpose moves only the personal total', total() == (4750000, 800000))
        edit('Bike B', purpose='Personal'); edit('Bike B', 150000); ok('lowering a personal item lowers both totals', total() == (4700000, 750000))
        drop('Fund A'); ok('removing an investment lowers only the total', total() == (3450000, 750000))
        drop('Bike B'); ok('removing a personal item lowers both totals', total() == (3300000, 600000))
        add('Big C', 9000000, 'Investment'); add('Small D', 100, 'Investment'); p.wait_for_timeout(700)  # let the refresh finish
        state['fail'] = {'/financial/plan-changes'}; was = total()
        p.locator('td[data-role=title]').filter(has_text='Big C').tap(); p.locator('tr').filter(has_text='Big C').locator('.link.red').tap(); p.locator('.pocket-ask .risk').tap(); p.wait_for_timeout(900)
        ok('a removal that fails changes neither the asset nor the total', total() == was and any(a['name'] == 'Big C' and a['user_id'] == uid for a in api_rows('assets')))
        p.locator('td[data-role=title]').filter(has_text='Big C').tap()  # close the row again
        state['fail'] = set(); state['lose'] = 1; drop('Big C')
        ok('a removal whose answer is lost is applied once', total()[0] == 100)
        p.reload(); p.wait_for_selector('main .head', state='attached'); p.locator('#tabs button').last.tap(); drop('Small D')
        set_totals(uid, 0, 0, p.evaluate('JSON.parse(LifeMapNative.read()).authToken'))

        go(p, '/expenses'); p.locator('.head .acts .btn').tap(); f = p.locator('.ov .f')
        f.nth(0).locator('input').fill('Rent'); f.nth(2).locator('input').fill('30000'); p.locator('.ov .btn.pri').tap(); p.wait_for_selector('.ov', state='detached')
        ok('expense total updates', '₹30,000' in p.locator('#content .kpis').inner_text())

        p.locator('.dock button').last.tap(); ok('back closes More', back() and p.locator('dialog[open]').count() == 0)
        p.locator('.dock button').last.tap(); p.locator('.modes button').last.tap()
        go(p); p.locator('#tabs button').nth(1).tap(); p.get_by_text('Export CSV').tap(); p.wait_for_function('window.__saved?.length')
        name, kind, text = p.evaluate('window.__saved[0]')
        ok('CSV export reaches Android with every year', name.endswith('.csv') and kind == 'text/csv' and text.count('\n') > 40)
        p.locator('#tabs button').first.tap()
        svg = p.locator('.pplot svg'); svg.scroll_into_view_if_needed(); before = p.locator('.pread strong').inner_text(); box = svg.bounding_box()
        p.touchscreen.tap(box['x'] + box['width'] * .8, box['y'] + box['height'] * .5)
        ok('chart responds to touch', p.locator('.pread strong').inner_text() != before)

        p.context.set_offline(True); p.wait_for_selector('.no-net'); ok('offline notice'); p.context.set_offline(False); p.wait_for_selector('.no-net', state='detached'); ok('reconnect clears it')
        state['fail'] = {'/financial/assets'}; state['writes'] = []
        p.reload(); p.get_by_text('Try again').wait_for()
        ok('incomplete load blocks saving', p.locator('#saveplan').is_disabled() and not state['writes'])
        state['fail'] = set(); p.get_by_text('Try again').tap(); p.wait_for_selector('main .head', state='attached'); ok('Try again recovers')
        p.locator('#umenu').tap(); p.get_by_text('Log out').tap(); p.wait_for_selector('.welcome')
        ok('log out empties the vault', p.evaluate('LifeMapNative.read()') == '{}')

        old = token('new@example.test')
        q = page_for(b, apk, size, state=state, extra=f"localStorage.setItem('authToken','{old}')")
        go(q); q.wait_for_selector('.welcome', state='detached')
        ok('v0.2 session moves into the vault', q.evaluate("localStorage.getItem('authToken')===null && JSON.parse(LifeMapNative.read()).authToken===%r" % old))
        assert not p.errors + q.errors, p.errors + q.errors
        b.close()
    return size, len(done), done


def safe_flows(job):
    try: return flows(job)
    except Exception as e: return job[1], -1, [str(e)[:700]]


if __name__ == '__main__':
    apk = sys.argv[1] if len(sys.argv) > 1 else str(OUT / 'LifeMap-0.7-debug.apk')
    mode = sys.argv[2] if len(sys.argv) > 2 else 'layout'
    t, e = token('planner@example.test'), token('edge@example.test')
    sizes = SIZES if mode == 'layout' else [(280, 653), (390, 844), (841, 701)]
    failed = 0
    with ProcessPoolExecutor(5) as pool:
        for size, n, notes in pool.map(layout if mode == 'layout' else safe_flows, [(apk, s, t, e) for s in sizes]):
            bad = notes if mode == 'layout' or n < 0 else []
            failed += len(bad)
            print(size, n, 'checks', 'FAIL' if bad else 'PASS', *bad[:12], sep='\n  ' if bad else ' ', flush=True)
        if mode == 'flows': print(*notes, sep='\n  ')
    sys.exit(bool(failed))
