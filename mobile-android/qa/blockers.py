"""The two release blockers found by the independent audit of v0.4, exactly as reported. Needs backend.mjs running.
   python -X utf8 mobile-android/qa/blockers.py <apk>      exits 1 when either blocker is present"""
import sys, urllib.error, urllib.parse
sys.path.insert(0, str(__import__('pathlib').Path(__file__).parent))
from common import *
from playwright.sync_api import sync_playwright

client = lambda **o: control('/client?o=' + urllib.parse.quote(json.dumps(o)))
profile = lambda c: next(r for r in control('/rows?table=financial_profile') if r['id'] == c['profile'])
total = lambda c: float(profile(c)['total_asset_gross_market_value'] or 0)
active = lambda c: {a['name']: float(a['current_value']) for a in control('/rows?table=assets') if a['user_id'] == c['id']}


def call(method, path, body, tok):
    try: return 200, api(method, path, body, tok)
    except urllib.error.HTTPError as e: return e.code, json.load(e)


def two_sessions_one_drop(tok_of):
    """A: both sessions read 700, both save 400, both write the total they worked out. Correct total: 700."""
    c = client(name='Audit A', total=1000, personal=0, assets=[['Original', 'Investment', 700]])
    t = tok_of(c)
    row = api('GET', f"/financial/asset/{c['id']}", None, t)['assets'][0]
    edit = dict(current_value=400, **({'row_version': row['row_version']} if 'row_version' in row else {}))
    codes = [call('PUT', f"/financial/asset/{c['assets'][0]}", edit, t)[0] for _ in range(2)]
    for before, after in ((1000, 700), (700, 400)):
        codes.append(call('PUT', f"/financial/profile/{c['profile']}", dict(total_asset_gross_market_value=after, personal_asset_value=0, expected_total=before, expected_personal=0), t)[0])
    control('/age')
    print('A statuses', codes, 'total', total(c), 'assets', active(c), 'check says', api('GET', '/financial/asset-totals', None, t)['status'])
    return total(c) == 700 and active(c) == {'Original': 400}


def new_asset_survives_stale_edit(apk, tok_of):
    """B: the app is open on Holdings, another session adds an asset, then the app saves an edit to the old one."""
    c = client(name='Audit B', total=700, personal=0, assets=[['Original', 'Investment', 700]])
    t = tok_of(c)
    with sync_playwright() as pw:
        b = pw.chromium.launch(channel='chrome')
        x = b.new_context(viewport=dict(width=390, height=844), is_mobile=True, has_touch=True, service_workers='block')
        x.add_init_script(BRIDGE); x.add_init_script(f"LifeMapNative.write('authToken','{t}')")
        p = x.new_page(); p.set_default_timeout(8000); p.route('**/*', handler(apk, {}))
        p.goto('https://qa.lifemap.local/assets'); p.wait_for_selector('main .head'); p.locator('#tabs button').last.tap()
        code, _ = call('POST', '/financial/asset', dict(name='Second', tag='Investment', current_value=100), t)
        p.locator('td[data-role=title]').first.tap(); p.locator('td .link').first.tap()
        p.locator('.ov .f').nth(3).locator('input').fill('600'); p.locator('.ov .btn.pri').tap()
        p.wait_for_selector('.ov', state='detached'); p.wait_for_timeout(600); b.close()
    gone = [d['payload']['name'] for d in control('/rows?table=deleted_items') if d['payload'].get('user_id') == c['id']]
    print('B second session', code, 'active', active(c), 'moved to deleted', gone, 'total', total(c))
    return active(c) == {'Original': 600, 'Second': 100} and not gone


if __name__ == '__main__':
    tok = lambda c: token(c['email'])
    a, b = two_sessions_one_drop(tok), new_asset_survives_stale_edit(sys.argv[1], tok)
    print('A', 'PASS' if a else 'BLOCKER PRESENT', '| B', 'PASS' if b else 'BLOCKER PRESENT')
    sys.exit(not (a and b))
