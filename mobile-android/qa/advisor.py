"""Advisor and client settle a client's asset total through the real screens (start backend.mjs first).
   python -X utf8 mobile-android/qa/advisor.py <apk or desktop zip> <width>x<height>[,...] [screenshot folder]"""
import sys, time, urllib.error, urllib.parse
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0, str(__import__('pathlib').Path(__file__).parent))
from common import *
from browser import CHECK
from playwright.sync_api import sync_playwright


def client(**o): return control('/client?o=' + urllib.parse.quote(json.dumps(o)))
def staff_token(a): return control(f"/token?email={a['username']}&mail={a['email']}")['token']
def status(method, path, body=None, tok=None):
    try: api(method, path, body, tok); return 200
    except urllib.error.HTTPError as e: return e.code


def run(job):
    apk, w, h, shots = job
    phone = w < 1000
    done, state = [], {}
    adv, rival, boss = control('/advisor'), control('/advisor'), control('/advisor?super=1')
    tag = f'{w}'
    legacy = client(name='Legacy ' + tag, advisor=adv['id'], total=1000000, personal=150000, assets=[['Index fund', 'Investment', 400000], ['Scooter', 'Personal', 50000]],
                    removed=[['Old deposit', 'Investment', 350000]], loans=[['Imported loan', 0.084], ['Normal loan', 8.4]])
    lump = client(name='Lump ' + tag, advisor=adv['id'], total=2000000, personal=0, assets=[['Shares', 'Investment', 500000]])
    others = client(name='Not yours ' + tag, advisor=rival['id'], total=700000, personal=0, assets=[['Private', 'Investment', 100000]])
    alone = client(name='No advisor ' + tag, total=600000, personal=0, assets=[['Solo', 'Investment', 100000]])
    def saved(c):
        r = next(r for r in control('/rows?table=financial_profile') if r['id'] == c['profile'])
        return float(r['total_asset_gross_market_value'] or 0), float(r['personal_asset_value'] or 0)
    events = lambda c, kind: [e for e in control('/rows?table=asset_total_event') if e['user_id'] == c['id'] and e['kind'] == kind]

    with sync_playwright() as pw:
        b = pw.chromium.launch(channel='chrome')
        def page():
            c = b.new_context(viewport=dict(width=w, height=h), service_workers='block', **(dict(is_mobile=True, has_touch=True, device_scale_factor=2) if phone else {}))
            if phone: c.add_init_script(BRIDGE)
            p = c.new_page(); p.set_default_timeout(9000); p.errors = []
            p.on('pageerror', lambda e: p.errors.append(str(e)[:200])); p.on('dialog', lambda d: d.accept())
            p.route('**/*', handler(apk, state)); return p
        def ok(name, value=True, note=''):
            assert value, f'FAILED {name} {note}'
            done.append(name)
        def shot(p, name):
            if shots: p.screenshot(path=f'{shots}/{tag}-{name}.png')
        def sign_in(p, who, mail):
            p.goto('https://qa.lifemap.local/?signin=1')
            p.fill('#login-identifier' if p.locator('#login-identifier').count() else '.lm-modal input:not([type=password])', who)
            p.locator('.lm-modal input[type=password]').fill(PASSWORD); p.keyboard.press('Enter')
            p.wait_for_selector('#login-otp'); p.fill('#login-otp', control('/otp?email=' + mail)['code']); p.keyboard.press('Enter')
        def nav(p, key):
            # The advisor's client view keeps one address, so move with the menu.
            label = dict(assets='Assets', fp='Plan', loans='Loans')[key]
            if phone:
                if key == 'loans': p.locator('.dock button').last.click(); p.locator('.pocket-sheet .pgroup button').filter(has_text='Loans').click()
                else: p.locator('.dock button').filter(has_text=label).click()
            else: p.locator('aside.side button, aside.side a').filter(has_text='FP Calculator' if key == 'fp' else label).first.click()
            p.wait_for_selector('main .head'); p.wait_for_timeout(250)
        def open_client(p, c):
            p.goto('https://qa.lifemap.local/admin'); p.locator('tr').filter(has_text=c['email']).locator('td').first.click()
            p.wait_for_selector('.lm-admin-plan main .head'); nav(p, 'assets'); p.locator('#tabs button').last.click()
        box = lambda p: p.locator('[data-totals]')
        def is_status(p, s): p.wait_for_selector(f'[data-totals={s}]')
        def row(p, name):
            r = p.locator('tr').filter(has_text=name)
            if phone and not r.locator('.link').first.is_visible(): r.locator('td[data-role=title]').click()
            return r
        def edit(p, name, value):
            row(p, name).locator('.link').first.click(); p.locator('.ov .f').nth(3).locator('input').fill(str(value))
            p.locator('.ov .btn.pri').click(); p.wait_for_selector('.ov', state='detached'); p.wait_for_selector('main .head'); p.wait_for_timeout(300)
        def remove(p, name):
            row(p, name).locator('.link.red').click()
            if phone: p.locator('.pocket-ask .risk').click()
            p.wait_for_function("n => !document.querySelector('#content').innerText.includes(n)", arg=name); p.wait_for_timeout(500)
        confirm = lambda p: p.locator('.ov .btn.pri').click()
        def settled(p): p.wait_for_selector('.ov', state='detached'); p.wait_for_selector('main .head'); p.wait_for_timeout(300)

        p = page(); sign_in(p, adv['username'], adv['email']); p.wait_for_selector('table.lm-tbl tbody tr td')
        text = p.locator('table.lm-tbl').inner_text()
        ok('advisor signs in and sees only assigned clients', legacy['email'] in text and lump['email'] in text and others['email'] not in text and alone['email'] not in text)

        open_client(p, legacy); is_status(p, 'review')
        ok('old plan with removed assets is flagged, not changed', '₹5,50,000' in box(p).inner_text() and 'removed' in box(p).inner_text() and saved(legacy) == (1000000, 150000), box(p).inner_text())
        shot(p, 'flag'); box(p).locator('button').click(); m = p.locator('.modal'); t = m.inner_text()
        ok('it shows listed sum, saved total, difference and what was removed', all(x in t for x in ('₹4,50,000', '₹10,00,000', '₹5,50,000', 'Old deposit (₹3,50,000')), t)
        ok('nothing is preselected and Confirm is off', p.locator('.ov .btn.pri').is_disabled() and not m.locator('input:checked').count())
        if phone: ok('the check fits the screen', not [x for x in p.evaluate(CHECK) if 'dock' not in x], p.evaluate(CHECK))
        m.get_by_text('There is more that isn’t listed').click()
        ok('unlisted amounts start from the current figures', [x.input_value() for x in m.locator('.f input').all()] == ['450000', '100000'])
        m.locator('.f input').nth(0).fill(''); ok('a blank amount cannot be confirmed', p.locator('.ov .btn.pri').is_disabled())
        m.locator('.f input').nth(0).fill('-5'); ok('a negative amount cannot be confirmed', p.locator('.ov .btn.pri').is_disabled())
        m.locator('.f input').nth(0).fill('200000'); m.locator('.f input').nth(1).fill('0')
        ok('the new total is shown before confirming', 'New total: ₹6,50,000' in m.inner_text()); shot(p, 'confirm')
        state['fail'] = {'/asset-totals/confirm'}; confirm(p); m.locator('.err').wait_for()
        ok('a failed save changes nothing and keeps the answers', saved(legacy) == (1000000, 150000) and m.locator('.f input').nth(0).input_value() == '200000' and not events(legacy, 'confirmed'))
        state['fail'] = set(); confirm(p); settled(p)
        ok('retry saves the confirmed total', saved(legacy) == (650000, 50000), saved(legacy))
        e = events(legacy, 'confirmed')
        ok('one record of who confirmed, from what, to what', len(e) == 1 and (e[0]['actor_role'], e[0]['actor_id'], float(e[0]['total_before']), float(e[0]['total_after'])) == ('admin', adv['id'], 1000000, 650000))
        open_client(p, legacy); is_status(p, 'confirmed'); ok('reload shows it settled, by the advisor', 'by the advisor' in box(p).inner_text()); shot(p, 'settled')

        edit(p, 'Index fund', 300000); ok('advisor lowers an asset: total falls by the difference', saved(legacy) == (550000, 50000), saved(legacy))
        edit(p, 'Index fund', 320000); ok('advisor raises it within the lump sum: total stays', saved(legacy) == (550000, 50000), saved(legacy))
        remove(p, 'Scooter'); ok('advisor removes a personal item: both totals fall', saved(legacy) == (500000, 0), saved(legacy))
        nav(p, 'fp'); mine = p.locator('.kpis').inner_text()
        ct = token(legacy['email'])
        prof = api('GET', f"/financial/profile/{legacy['id']}", None, ct)['profile']; ok('client reads the same saved total', float(prof['total_asset_gross_market_value']) == 500000)

        c = page(); c.add_init_script(f"if(!sessionStorage.s){{sessionStorage.s=1;{'LifeMapNative.write' if phone else 'localStorage.setItem'}('authToken','{ct}')}}")
        c.goto('https://qa.lifemap.local/'); c.wait_for_selector('main .kpis'); c.wait_for_function("()=>/Age \\d|Not before/.test(document.querySelector('main .kpis').innerText)")
        ok('client and advisor see the same plan figures', c.locator('.kpis').inner_text() == mine, f"{mine!r} {c.locator('.kpis').inner_text()!r}")

        # An older app lowers the asset and then writes the old total back: the asset's own change already moved the total, and the old one is refused.
        api('PUT', f"/financial/asset/{legacy['assets'][0]}", dict(current_value=300000), ct)
        late = status('PUT', f"/financial/profile/{legacy['profile']}", dict(total_asset_gross_market_value=500000, personal_asset_value=0), ct)
        ok('an older app cannot put a stale total back', late == 409 and saved(legacy) == (480000, 0), (late, saved(legacy)))
        set_totals(legacy['id'], 500000, 0, ct)
        # What v0.4 and older could leave behind: the asset fell to 2,20,000 from 3,20,000 and was recorded, the total never followed.
        control(f"/missed?asset={legacy['assets'][0]}&from=320000&to=220000"); control('/age')
        c.goto('https://qa.lifemap.local/assets'); is_status(c, 'recorded')
        ok('a missed reduction is proven to the rupee', '₹1,00,000 too high' in box(c).inner_text(), box(c).inner_text()); shot(c, 'recorded')
        box(c).locator('button').click(); ok('its correction is preselected', c.locator('.modal input:checked').count() == 1 and 'New total: ₹4,00,000' in c.locator('.modal').inner_text(), c.locator('.modal').inner_text())
        confirm(c); settled(c); ok('client applies the exact correction, lump sum kept', saved(legacy) == (400000, 0) and len(events(legacy, 'corrected')) == 1, saved(legacy))

        open_client(p, lump); is_status(p, 'review'); ok('a plain lump sum is described, not alarmed', 'amber' not in box(p).get_attribute('class'))
        box(p).locator('button').click(); m = p.locator('.modal'); m.get_by_text('Everything is listed').click()
        lt = token(lump['email']); api('PUT', f"/financial/asset/{lump['assets'][0]}", dict(current_value=600000), lt); control('/age')
        confirm(p); m.locator('.err').wait_for(); p.wait_for_function("document.querySelector('.ov .btn.pri')?.disabled")
        ok('a change made meanwhile by the client stops the confirmation', saved(lump) == (2000000, 0) and '₹6,00,000' in m.inner_text() and p.locator('.ov .btn.pri').is_disabled(), m.inner_text())
        m.get_by_text('There is more that isn’t listed').click(); confirm(p); settled(p)
        ok('confirming the real lump sum keeps every rupee', saved(lump) == (2000000, 0) and len(events(lump, 'confirmed')) == 1, saved(lump))

        open_client(p, legacy); nav(p, 'loans'); t = p.locator('#content').inner_text()
        ok('an unclear imported loan rate is flagged, a normal one is not', 'Check the rate on Imported loan.' in t and '0.084% – check' in t and '8.4%' in t); shot(p, 'loans')

        at, rt, bt = staff_token(adv), staff_token(rival), staff_token(boss)
        calls = lambda x: [('GET', '/admin/financial/asset-totals'), ('POST', '/admin/financial/asset-totals/confirm'), ('POST', '/admin/financial/asset-totals/correct'),
                           ('PUT', f"/admin/financial/asset/{x['assets'][0]}"), ('DELETE', f"/admin/financial/asset/{x['assets'][0]}"), ('PUT', f"/admin/financial/profile/{x['profile']}"), ('GET', f"/admin/financial/asset/{x['id']}")]
        body = dict(basis='x', unlisted_financial=0, unlisted_personal=0, current_value=1, total_asset_gross_market_value=1)
        send = lambda x, t: [status(m, f"{u}?userId={x['id']}", None if m == 'GET' else body, t) for m, u in calls(x)]
        ok("another advisor's client is refused on every call", set(send(others, at)) == {403}, send(others, at))
        ok('a client without an advisor is refused on every call', set(send(alone, at)) == {403}, send(alone, at))
        ok('a client cannot use the advisor routes', set(send(legacy, ct)) <= {401, 403}, send(legacy, ct))
        ok('a client cannot reach another client', status('PUT', f"/financial/asset/{others['assets'][0]}", dict(current_value=1), ct) in (403, 404) and status('PUT', f"/financial/profile/{others['profile']}", dict(total_asset_gross_market_value=1), ct) == 404)
        ok('no sign-in, no access', status('GET', '/financial/asset-totals') == 401)
        ok('refused calls left those plans alone', saved(others) == (700000, 0) and saved(alone) == (600000, 0))
        ok('their own advisor and a super admin are allowed', status('GET', f"/admin/financial/asset-totals?userId={others['id']}", None, rt) == 200 and status('GET', f"/admin/financial/asset-totals?userId={alone['id']}", None, bt) == 200)
        # A super admin restores the scooter the advisor removed; the total takes it back.
        item = next(i for i in control('/rows?table=deleted_items') if i['entity_type'] == 'assets' and i['entity_id'] == legacy['assets'][1])
        api('POST', f"/admin/deleted-items/{item['id']}/restore", {}, bt); ok('restoring a removed asset returns its value to the total', saved(legacy) == (450000, 50000), saved(legacy))
        logs = [l for l in control('/rows?table=activity_log') if l['action'].startswith('asset_total') and l['meta'].get('clientId') == legacy['id']]
        ok('activity log names the action and actor, never amounts', [(l['action'], l['actor_role']) for l in logs] == [('asset_total_confirmed', 'admin'), ('asset_total_corrected', 'client')] and not any('000' in json.dumps(l['meta']) for l in logs))
        assert not p.errors + c.errors, p.errors + c.errors
        b.close()
    return done


def safe(job):
    try: return job[1:3], run(job), None
    except Exception as e: return job[1:3], [], str(e)[:1200]


if __name__ == '__main__':
    shots = sys.argv[3] if len(sys.argv) > 3 else ''
    if shots: Path(shots).mkdir(parents=True, exist_ok=True)
    jobs = [(sys.argv[1], *map(int, s.split('x')), shots) for s in sys.argv[2].split(',')]
    bad = 0
    with ProcessPoolExecutor(4) as pool:
        for size, names, error in pool.map(safe, jobs):
            bad += bool(error); print(size, len(names), 'checks', 'FAIL ' + error if error else 'PASS', flush=True)
    if not bad: print(*names, sep='\n  ')
    sys.exit(bool(bad))
