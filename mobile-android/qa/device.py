"""Drives the QA APK on an emulator with real taps, typing and system events.
   python -X utf8 mobile-android/qa/device.py <serial> <label> <parts,comma separated> [shots folder]
   Needs backend.mjs running. Parts: signin sweep fonts state form keyboard offline death crash migrate export reader fold small tablet"""
import base64, re, subprocess, sys, time
sys.path.insert(0, str(__import__('pathlib').Path(__file__).parent))
from common import *
from browser import CHECK
import websocket

SERIAL, LABEL, PARTS = sys.argv[1], sys.argv[2], sys.argv[3].split(',')
SHOTS = Path(sys.argv[4] if len(sys.argv) > 4 else OUT / 'v0.7' / 'device'); SHOTS.mkdir(parents=True, exist_ok=True)
PKG, ACT = 'finance.lifemap.pocket.qa', 'finance.lifemap.pocket.MainActivity'
CDP = 9000 + int(SERIAL.split('-')[1]) % 1000
results = []


def adb(*a, raw=False):
    r = subprocess.run([str(OUT / 'sdk/platform-tools/adb.exe'), '-s', SERIAL, *a], capture_output=True, timeout=60)
    return r.stdout if raw else (r.stdout + r.stderr).decode('utf8', 'replace').strip()


def sh(c): return adb('shell', c)


def ok(name, value, note=''):
    results.append(bool(value))
    print('PASS' if value else 'FAIL', LABEL, name, note if not value or note else '', flush=True)
    if not value: shot('FAIL-' + re.sub(r'\W+', '-', name)[:40])


def shot(name):
    # A foldable has two panels; the one that is switched off captures as a tiny, all-black PNG.
    ids = re.findall(r'^Display (\d+)', sh('dumpsys SurfaceFlinger --display-id'), re.M) if LABEL == 'fold' else []
    shots = [adb('exec-out', 'screencap', '-p', *a, raw=True) for a in ([['-d', i] for i in ids] or [[]])]
    (SHOTS / f'{LABEL}-{name}.png').write_bytes(max((x[max(0, x.find(b'\x89PNG')):] for x in shots), key=len))


class Page:
    ws = None
    def attach(self, wait=20):
        end = time.time() + wait
        while time.time() < end:
            try:
                pid = sh(f'pidof {PKG}').split()[0]
                adb('forward', f'tcp:{CDP}', f'localabstract:webview_devtools_remote_{pid}')
                tabs = json.load(urllib.request.urlopen(f'http://127.0.0.1:{CDP}/json', timeout=3))
                t = next(t for t in tabs if t['type'] == 'page' and '/privacy' not in t['url'].replace('/privacy-data', ''))
                self.ws = websocket.create_connection(t['webSocketDebuggerUrl'], suppress_origin=True, timeout=15)
                if self.js("!!document.querySelector('.box-root .dock, .lm-unreachable')",retry=False): return self
            except Exception: pass
            time.sleep(.4)
        raise RuntimeError('page did not come up')
    n = 0
    def js(self, code, retry=True):
        try:
            self.n += 1
            self.ws.send(json.dumps(dict(id=self.n, method='Runtime.evaluate', params=dict(expression=code, awaitPromise=True, returnByValue=True))))
            while True:
                m = json.loads(self.ws.recv())
                if m.get('id') == self.n:
                    if 'exceptionDetails' in m['result']: raise RuntimeError(str(m['result']['exceptionDetails'])[:400])
                    return m['result']['result'].get('value')
        except (OSError,AttributeError,websocket.WebSocketConnectionClosedException):
            if not retry: raise
            self.attach()
            return self.js(code,retry=False)
    def wait(self, code, secs=12):
        end = time.time() + secs
        while time.time() < end:
            try:
                v = self.js(code)
                if v: return v
            except (RuntimeError, OSError, websocket.WebSocketException): pass
            time.sleep(.15)
        raise RuntimeError('timed out: ' + code[:160])
    def tap(self, find):
        """find: a JS expression for the element. Scrolls it into view and taps the screen where it is."""
        self.wait(f"!!({find})")
        self.js(f"({find}).scrollIntoView({{block:'center',behavior:'instant'}})"); time.sleep(.25)
        x, y = self.js(f"(()=>{{const r=({find}).getBoundingClientRect();return [(r.x+r.width/2)*devicePixelRatio,(r.y+r.height/2)*devicePixelRatio]}})()")
        ox, oy = web_origin()
        sh(f'input tap {round(x + ox)} {round(y + oy)}'); time.sleep(.35)


origin_cache = {}
def web_origin():
    """Top-left of the WebView on screen, read from the view hierarchy."""
    key = sh('dumpsys window displays | grep -E "cur=" | head -1; settings get system font_scale') 
    if key not in origin_cache:
        d = sh(f'dumpsys activity {PKG}/{ACT}')
        m = [tuple(map(int, g)) for g in re.findall(r'WebView\{[^}]*? (\d+),(\d+)-\d+,\d+', d)]
        pad = re.findall(r'(?:FrameLayout|LinearLayout)\{[^}]*? (\d+),(\d+)-\d+,\d+ #1020002', d)
        a, b = (m or [(0, 0)])[0], tuple(map(int, pad[0])) if pad else (0, 0)
        origin_cache[key] = (a[0] + b[0], a[1] + b[1])
    return origin_cache[key]


p = Page()
TXT = lambda t, sel='button,a': f"[...document.querySelectorAll('{sel}')].filter(e=>e.textContent.trim()==={t!r}&&e.getBoundingClientRect().width).pop()"
Q = lambda s: f"document.querySelector({s!r})"
def type_(find, text):
    p.tap(find); sh("input text '" + text.replace(' ', '%s') + "'"); time.sleep(.3)
def start(): sh('input keyevent WAKEUP; wm dismiss-keyguard; svc power stayon true'); sh(f'am start -W -n {PKG}/{ACT}'); p.attach(); time.sleep(.6)
def key(k): sh(f'input keyevent {k}'); time.sleep(.6)
def goto(path): p.js(f"location.href='https://qa.lifemap.local{path}'"); time.sleep(.3); p.wait("document.readyState==='complete'&&location.pathname===%r&&!!document.querySelector('.box-root main .head')" % path); time.sleep(.35)
def view(v): p.js(f"localStorage.setItem('lifemap_view','{v}')")
def focused(): return sh('dumpsys window | grep mCurrentFocus')
def signed_in(): return p.js("!!document.querySelector('.box-root .dock')&&!document.querySelector('.welcome,.lm-unreachable,.lm-modal')")
def network(on):  # Android 8 has no airplane-mode command
    if int(sh('getprop ro.build.version.sdk') or 35) >= 30: return sh(f"cmd connectivity airplane-mode {'disable' if on else 'enable'}")
    sh('; '.join(f"svc {n} {'enable' if on else 'disable'}" for n in ('wifi', 'data')))
def rotate(n): sh(f'settings put system accelerometer_rotation 0; settings put system user_rotation {n}'); time.sleep(1.8)
def size(): return p.js('innerWidth+"x"+innerHeight+"@"+devicePixelRatio.toFixed(3)')
def fill_form():
    goto('/assets'); p.tap("[...document.querySelectorAll('#tabs button')].pop()"); p.tap(Q('main .head .acts .btn')); p.tap(Q('.tile'))
    type_(Q('.ov .f input'), 'Half typed'); type_("document.querySelectorAll('.ov .f')[3].querySelector('input')", '1250000')
kept = lambda: p.js("document.querySelector('.ov .f input')?.value==='Half typed' && document.querySelectorAll('.ov .f')[3].querySelector('input').value==='1250000'")


def sweep(tag, shots=(), paths=ROUTES):
    bad, n = [], 0
    for path in paths:
        goto(path)
        for i in range(max(1, p.js("document.querySelectorAll('#tabs button').length"))):
            p.js(f"document.querySelectorAll('#tabs button')[{i}]?.click()"); time.sleep(.12); n += 1
            bad += [f'{path}#{i} {x}' for x in p.js(f'({CHECK})()')]
        if path in shots:
            p.js("document.querySelectorAll('#tabs button')[0]?.click()"); time.sleep(.5); shot(tag + (path.replace('/', '-') if path != '/' else '-plan'))
    ok(f'{tag}: {n} screens fit, {size()}', not bad, ' | '.join(bad[:6]))


def signin(email='planner@example.test'):
    sh(f'pm clear {PKG}'); adb('reverse', 'tcp:4410', 'tcp:'+str(urlparse(LOCAL).port)); start()
    shot('guest')
    p.tap(Q('.welcome .btn')); type_(Q('#login-identifier'), email); type_(Q('#login-password'), PASSWORD)
    shot('signin-keyboard'); key('ENTER'); p.wait("!!document.querySelector('#login-otp')")
    code = control('/otp?email=' + email)['code']
    type_(Q('#login-otp'), code); key('ENTER'); p.wait("!document.querySelector('.welcome')&&!document.querySelector('.lm-modal')")
    ok('sign in with typed password and mocked code', True)
    ok('no token in web storage', p.js("!/eyJ/.test(JSON.stringify({...localStorage})+JSON.stringify({...sessionStorage}))"))


def quick():
    """Reuse a session without typing it, for matrix devices where sign-in was already covered."""
    sh(f'pm clear {PKG}'); adb('reverse', 'tcp:4410', 'tcp:'+str(urlparse(LOCAL).port)); start()
    p.js("LifeMapNative.write('authToken','%s')" % token('planner@example.test')); p.js('location.reload()'); time.sleep(1); p.wait("!!document.querySelector('.box-root .dock')&&!document.querySelector('.welcome')")


def run(part):
    if part == 'signin': signin()
    elif part == 'quick': quick()
    elif part == 'disk':
        t = p.js("JSON.parse(LifeMapNative.read()).authToken"); sh('sync'); adb('root'); time.sleep(1.5); adb('wait-for-device'); adb('reverse', 'tcp:4410', 'tcp:'+str(urlparse(LOCAL).port))
        ok('root can see the app files', 'shared_prefs' in sh(f'ls /data/data/{PKG}'))
        ok('no readable token anywhere in app files', not sh(f"grep -rlE '{t[:30]}|{t[-30:]}' /data/data/{PKG} 2>/dev/null"))
        ok('encrypted session file exists', 'authToken' in sh(f'cat /data/data/{PKG}/shared_prefs/session.xml')); p.attach()
    elif part == 'parity':
        goto('/')
        p.wait("document.querySelectorAll('.pannotations li').length===2")
        ok('Freedom Plan value markers are visible', p.js("document.querySelectorAll('.pannotations li').length===2"))
        ok('Freedom Plan legend is visible', p.js("document.querySelector('main .legend').checkVisibility()"))
        ok('Expense dock label matches web', p.js("[...document.querySelectorAll('.dock button')].some(b=>b.textContent.trim()==='Expenses')"))
        p.js("LifeMapNative.write('authToken','%s')" % token('new@example.test'))
        goto('/insurance');p.wait("document.querySelector('#user .nm')?.textContent.includes('New Person') && !document.querySelector('#saveplan')?.disabled")
        p.tap("document.querySelector('.dock button:last-child')")
        p.wait("!!document.querySelector('.pocket-sheet[open] .insurance-gap')")
        ok('Insurance badge shows two actual gaps', p.js("document.querySelector('.pocket-sheet .insurance-gap').textContent.trim()==='2'"))
        p.tap(TXT('Done'));p.tap("document.querySelector('#tabs button:last-child')")
        p.tap(Q('button.card.empty'));p.wait("!!document.querySelector('.ov .modal')")
        ok('Add policy empty card opens its form by tap', True);p.tap(Q('.ov .x'))
        p.js("LifeMapNative.write('authToken','')");goto('/')
        p.wait("!!document.querySelector('.welcome')")
        for n in range(2):
            p.tap(Q('#umenu'));p.tap(TXT('Sign in','#menu button'));p.wait("!!document.querySelector('#login-password')")
            p.tap(Q('.lm-modal button[aria-label=Close]'))
            p.wait("!document.querySelector('.lm-modal')")
        ok('Sign-in modal reopens after two closes', True)
        p.js("LifeMapNative.write('authToken','%s')" % token('planner@example.test'));goto('/')
    elif part == 'sweep': sweep(f'portrait', ('/', '/assets', '/goals', '/loans', '/expenses'))
    elif part == 'land': rotate(1); sweep('landscape', ('/', '/assets', '/expenses')); rotate(0)
    elif part == 'fonts':
        for f in ('1.3', '2.0'):
            sh(f'settings put system font_scale {f}'); time.sleep(1.5); ok(f'font {f} reaches the app without restart', p.js('document.documentElement.dataset.text') == ('l' if f == '1.3' else 'xl'))
            sweep(f'font{f}', ('/', '/assets', '/loans', '/expenses'))
        sh('settings put system font_scale 1.0'); time.sleep(1)
    elif part == 'state':
        fill_form(); key('BACK')  # hides the keyboard
        for name, on, off in (('rotation', lambda: rotate(1), lambda: rotate(0)), ('dark mode', lambda: sh('cmd uimode night yes'), lambda: sh('cmd uimode night no')), ('font size', lambda: sh('settings put system font_scale 1.3'), lambda: sh('settings put system font_scale 1.0'))):
            on(); time.sleep(1.2); a = kept(); shot('kept-' + name.replace(' ', '-')); off(); time.sleep(1.2); ok(f'half-filled form survives {name}', a and kept())
        key('HOME'); start(); ok('half-filled form survives leaving and returning', kept())
        if 'mInputShown=true' in sh('dumpsys input_method'):
            key('BACK'); ok('first Back only hides the keyboard', kept() and 'mInputShown=true' not in sh('dumpsys input_method'))
        key('BACK'); ok('Back asks before discarding', p.js("!!document.querySelector('.pocket-ask[open]')")); shot('discard')
        p.tap(TXT('Discard')); ok('Discard closes the form', p.js("!document.querySelector('.ov')"))
    elif part == 'back':
        goto('/'); p.tap("[...document.querySelectorAll('.dock button')].pop()"); shot('more'); key('BACK'); ok('Back closes the More sheet', p.js("!document.querySelector('dialog[open]')") and PKG in focused())
        p.tap("document.querySelectorAll('.dock button')[1]"); key('BACK'); ok('Back returns to the previous screen', p.js("location.pathname==='/'") and PKG in focused())
        for _ in range(40):
            if PKG not in focused(): break
            key('BACK')
        ok('Back at the start leaves to the home screen', PKG not in focused()); start(); ok('reopening keeps the session', signed_in())
    elif part == 'keyboard':
        fill_form(); time.sleep(.6); up = 'mInputShown=true' in sh('dumpsys input_method')
        r = p.js("(()=>{const s=document.querySelector('.ov .btn.pri').getBoundingClientRect(),f=document.activeElement.getBoundingClientRect(),h=visualViewport.height;return [s.bottom<=h+1&&s.top>=0,f.bottom<=h+1&&f.top>=0,h,s.bottom,f.bottom]})()")
        shot('keyboard'); ok('field and Save both stay above the keyboard', up and r[0] and r[1], f'keyboard={up} {r[2:]}')
        p.tap(Q('.ov .btn.pri')); p.wait("!document.querySelector('.ov')"); row = [a for a in control('/rows?table=assets') if a['name'] == 'Half typed']
        ok('asset saved through the app is in the database', len(row) >= 1)
        p.wait("document.querySelector('#content').innerText.includes('Half typed')")
        p.tap("[...document.querySelectorAll('td[data-role=title]')].find(e=>e.textContent.includes('Half typed'))"); p.tap("[...document.querySelectorAll('td[data-role=title]')].find(e=>e.textContent.includes('Half typed')).closest('tr').querySelector('.link.red')"); shot('remove')
        p.tap(Q('.pocket-ask .risk')); time.sleep(.8); ok('confirmed Remove deletes it', len([a for a in control('/rows?table=assets') if a['name'] == 'Half typed']) == len(row) - 1)
        me = next(r for r in control('/rows?table=financial_profile') if r['user_id'] == 1); held = sum(float(a['current_value']) for a in control('/rows?table=assets') if a['user_id'] == 1)
        ok('saved plan total matches the assets still listed', float(me['total_asset_gross_market_value'] or 0) == held, f"{me['total_asset_gross_market_value']} vs {held}")
    elif part == 'totals':  # an old plan is confirmed, then an asset is lowered and one removed, all by touch
        import urllib.parse
        c = control('/client?o=' + urllib.parse.quote(json.dumps(dict(name='Legacy', total=1000000, personal=150000, assets=[['Index fund', 'Investment', 400000], ['Scooter', 'Personal', 50000]], removed=[['Old deposit', 'Investment', 350000]]))))
        total = lambda: next((float(r['total_asset_gross_market_value'] or 0), float(r['personal_asset_value'] or 0)) for r in control('/rows?table=financial_profile') if r['id'] == c['profile'])
        holdings = lambda: (goto('/assets'), p.tap("[...document.querySelectorAll('#tabs button')].pop()"))
        title = lambda n: f"[...document.querySelectorAll('td[data-role=title]')].find(e=>e.textContent.includes('{n}'))"
        p.js("LifeMapNative.write('authToken','%s')" % token(c['email'])); holdings()
        p.wait("!!document.querySelector('[data-totals=review]')"); shot('totals-flag'); ok('old plan is flagged and not changed', total() == (1000000, 150000), str(total()))
        p.tap(Q('[data-totals] button')); p.tap("document.querySelectorAll('.modal input[type=radio]')[1]")
        box = lambda i: f"document.querySelectorAll('.modal .f input')[{i}]"
        for i, v in ((0, '200000'), (1, '0')):
            p.tap(box(i)); p.js(f"{box(i)}.select()"); sh('input keyevent DEL'); type_(box(i), v)
        r = p.js("(()=>{const s=document.querySelector('.ov .btn.pri').getBoundingClientRect();return [s.top>=0&&s.bottom<=visualViewport.height+1,document.querySelector('.modal').innerText.includes('6,50,000')]})()")
        shot('totals-confirm'); ok('Confirm stays above the keyboard and shows the new total', r[0] and r[1], str(r))
        p.tap(Q('.ov .btn.pri')); p.wait("!document.querySelector('.ov')"); time.sleep(.5); ok('confirmed total is saved', total() == (650000, 50000), str(total()))
        sh(f'am force-stop {PKG}'); start(); holdings(); p.wait("!!document.querySelector('[data-totals=confirmed]')"); shot('totals-settled'); ok('still settled after a restart', True)
        p.tap(title('Index fund')); p.tap(title('Index fund') + ".closest('tr').querySelector('.link')")
        f = "document.querySelectorAll('.ov .f')[3].querySelector('input')"; p.tap(f); p.js(f"{f}.select()"); sh('input keyevent DEL'); type_(f, '300000'); p.tap(Q('.ov .btn.pri')); p.wait("!document.querySelector('.ov')"); time.sleep(.6)
        ok('lowering an asset by 1 lakh lowers the total by 1 lakh', total() == (550000, 50000), str(total()))
        p.tap(title('Scooter')); p.tap(title('Scooter') + ".closest('tr').querySelector('.link.red')"); p.tap(Q('.pocket-ask .risk')); time.sleep(1)
        ok('removing a personal item lowers both totals', total() == (500000, 0), str(total()))
    elif part == 'together':  # the app is open while someone else works on the same plan
        import urllib.parse
        c = control('/client?o=' + urllib.parse.quote(json.dumps(dict(name='Together', total=1000000, personal=0, assets=[['Original', 'Investment', 700000]]))))
        ct = token(c['email']); have = lambda: {a['name']: float(a['current_value']) for a in control('/rows?table=assets') if a['user_id'] == c['id']}
        total = lambda: next(float(r['total_asset_gross_market_value']) for r in control('/rows?table=financial_profile') if r['id'] == c['profile'])
        title = lambda n: f"[...document.querySelectorAll('td[data-role=title]')].find(e=>e.textContent.includes('{n}'))"
        f = "document.querySelectorAll('.ov .f')[3].querySelector('input')"
        def fill(v):
            p.tap(title('Original')); p.tap(title('Original') + ".closest('tr').querySelector('.link')"); p.tap(f); p.js(f"{f}.select()"); sh('input keyevent DEL'); type_(f, v)
        p.js("LifeMapNative.write('authToken','%s')" % ct); goto('/assets'); p.tap("[...document.querySelectorAll('#tabs button')].pop()"); p.wait(f"!!({title('Original')})")
        save([dict(register='assets', op='add', values=dict(name='Second', tag='Investment', current_value=100000))], ct)
        fill('600000'); p.tap(Q('.ov .btn.pri')); p.wait("!document.querySelector('.ov')"); time.sleep(.6)
        ok('an asset added elsewhere survives an edit here', have() == {'Original': 600000, 'Second': 100000} and total() == 900000, f'{have()} {total()}')
        fill('500000')
        row = next(a for a in api('GET', f"/financial/asset/{c['id']}", None, ct)['assets'] if a['name'] == 'Original')
        save([dict(register='assets', op='edit', id=row['id'], version=row['row_version'], values=dict(current_value=400000))], ct)
        p.tap(Q('.ov .btn.pri')); p.wait("!!document.querySelector('[data-conflict]')"); shot('together-conflict')
        ok('a change to the same asset is shown and nothing is written', have()['Original'] == 400000 and total() == 700000, f'{have()} {total()}')
        key('KEYCODE_BACK'); p.wait("!document.querySelector('[data-conflict]')")
        ok('Android back returns to the form with what was typed', p.js(f"{f}.value") == '500000')
        p.tap("[...document.querySelectorAll('.ov .btn.pri')].pop()"); p.wait("!!document.querySelector('[data-conflict]')")
        p.tap("[...document.querySelectorAll('.ov .btn')].find(b=>b.textContent==='Save mine anyway')"); p.wait("!document.querySelector('.ov')"); time.sleep(.6)
        ok('saving mine anyway applies once', have() == {'Original': 500000, 'Second': 100000} and total() == 700000, f'{have()} {total()}')
    elif part == 'cutoff':  # the app is killed while a save waits for its answer, once before and once after the server had it
        import urllib.parse
        c = control('/client?o=' + urllib.parse.quote(json.dumps(dict(name='Cutoff', total=100, personal=0, assets=[['Original', 'Investment', 100]]))))
        have = lambda: sorted(a['name'] for a in control('/rows?table=assets') if a['user_id'] == c['id'])
        notes = "new Promise(done=>{const r=indexedDB.open('lifemap-saves');r.onsuccess=()=>{const d=r.result;if(!d.objectStoreNames.length){d.close();return done([])}const q=d.transaction(d.objectStoreNames[0]).objectStore(d.objectStoreNames[0]).getAll();q.onsuccess=()=>{d.close();done(q.result)}}})"
        p.js("LifeMapNative.write('authToken','%s')" % token(c['email']))
        for name, sent, said, there in (('Lost', 'false', 'It was not saved', ['Original']), ('Arrived', 'true', 'It was saved', ['Arrived', 'Original'])):
            goto('/assets'); p.js("(()=>{const f=window.fetch;window.fetch=async(u,o)=>{if(!String(u?.url||u).endsWith('/plan-changes'))return f(u,o);if(%s)await f(u,o);window.__held=1;return new Promise(()=>{})}})()" % sent)
            p.tap("[...document.querySelectorAll('#tabs button')].pop()"); p.tap(Q('main .head .acts .btn')); p.tap(Q('.tile'))
            type_(Q('.ov .f input'), name); type_("document.querySelectorAll('.ov .f')[3].querySelector('input')", '5000'); p.tap(Q('.ov .btn.pri')); p.wait('window.__held===1')
            kept_ = p.js(notes); ok(f'{name}: the phone keeps only a reference to the save', len(kept_) == 1 and sorted(kept_[0]) == ['at', 'key', 'owner'] and name not in json.dumps(kept_), str(kept_))
            sh(f'am force-stop {PKG}'); sh('input keyevent WAKEUP'); start()
            p.wait(f"document.body.innerText.includes('{said}')", 15); shot('cutoff-' + name.lower())
            ok(f'{name}: after a restart the app says what happened, and it happened once', have() == there and p.js(notes) == [], f'{have()} {p.js(notes)}')
    elif part == 'offline':
        goto('/'); network(False); p.wait("!!document.querySelector('.no-net')"); shot('offline'); ok('airplane mode shows the offline notice', True)
        network(True); p.wait("!document.querySelector('.no-net')", 40); ok('notice clears on reconnect', True)
        # Kept-alive sockets outlive the removed tunnel, so restart the app with the server gone.
        sh(f'am force-stop {PKG}'); adb('reverse', '--remove', 'tcp:4410'); start(); p.wait("!!document.querySelector('.lm-unreachable')"); shot('noserver')
        ok('server unreachable at start: signed in, plan not shown as empty', p.js("JSON.parse(LifeMapNative.read()).authToken?.length>20 && !document.querySelector('#saveplan')"))
        adb('reverse', 'tcp:4410', 'tcp:'+str(urlparse(LOCAL).port)); p.tap(TXT('Try again')); p.wait("!!document.querySelector('.box-root .dock')"); time.sleep(.5); ok('Try again reopens the plan without signing in', signed_in())
    elif part == 'death':
        goto('/goals'); key('HOME'); time.sleep(1); old = sh(f'pidof {PKG}'); sh(f'am kill {PKG}'); time.sleep(1); gone = sh(f'pidof {PKG}'); start()
        ok('Android killing the app in the background keeps session and screen', old and not gone and signed_in() and p.js("location.pathname") == '/goals', f'before={old} after={gone!r}')
        sh(f'am force-stop {PKG}'); start(); ok('cold start after force stop keeps the session', signed_in())
    elif part == 'crash':
        p.js("1"); pid = sh("ps -A | grep -i sandboxed_process | awk '{print $2}' | head -1"); sh(f'kill -9 {pid}'); time.sleep(2.5)
        p.attach(); ok('app recovers when the web renderer dies', PKG in focused() and signed_in(), f'renderer {pid}')
    elif part == 'migrate':
        t = token('planner@example.test'); p.js(f"LifeMapNative.write('authToken','');localStorage.setItem('authToken','{t}')"); time.sleep(1.5); sh(f'am force-stop {PKG}'); start()
        ok('v0.2 token moves into the Keystore vault and is erased from web storage', p.js(f"localStorage.getItem('authToken')===null&&JSON.parse(LifeMapNative.read()).authToken==='{t}'") and signed_in())
    elif part == 'export':
        view('advisor'); goto('/'); p.tap("document.querySelectorAll('#tabs button')[1]"); p.tap(TXT('Export CSV')); time.sleep(2.5); shot('export'); ok('Export opens the Android save screen', 'documentsui' in focused().lower())
        key('BACK'); key('BACK') if 'documentsui' in focused().lower() else None; p.attach(); ok('cancelling export returns to the plan', PKG in focused())
        p.tap(TXT('Export CSV')); time.sleep(2.5); sh('uiautomator dump /sdcard/u.xml'); x = sh('cat /sdcard/u.xml'); m = re.search(r'text="SAVE"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', x, re.I)
        if m: a = list(map(int, m.groups())); sh(f'input tap {(a[0]+a[2])//2} {(a[1]+a[3])//2}'); time.sleep(2)
        f = sh('ls /sdcard/Download/*.csv'); ok('CSV file is written to Downloads', f.endswith('.csv') and int(sh('wc -l < /sdcard/Download/lifemap_year_by_year.csv') or 0) > 40, f + ' lines ' + sh('wc -l < /sdcard/Download/lifemap_year_by_year.csv')); sh('rm -f /sdcard/Download/*.csv /sdcard/u.xml'); p.attach(); view('simple')
    elif part == 'reader':
        p.js("LifeMapNative.write('authToken','')"); goto('/'); p.tap(Q('.welcome .btn')); p.tap("[...document.querySelectorAll('.lm-modal button')].find(b=>b.textContent.trim()==='Sign up')"); type_(Q('#signup-name'), 'Kept'); key('BACK')
        p.tap("[...document.querySelectorAll('.lm-modal a')].find(a=>/privacy/i.test(a.href))"); time.sleep(2); shot('reader'); key('BACK'); time.sleep(.5)
        ok('reading the privacy notice keeps the sign-up form', p.js("document.querySelector('#signup-name')?.value") == 'Kept')
        key('BACK'); quick()
    elif part == 'fold':
        fill_form(); key('BACK')
        for state, name in (('fold', 'folded'), ('unfold', 'unfolded')):
            adb('emu', state); time.sleep(3); sh('input keyevent SLEEP; sleep 2; input keyevent WAKEUP; wm dismiss-keyguard'); time.sleep(2); start() if PKG not in focused() else None
            ok(f'{name} keeps the half-filled form, {size()}', kept()); shot('form-' + name)
        for state, name in (('fold', 'folded'), ('unfold', 'unfolded')):
            adb('emu', state); time.sleep(3); sh('input keyevent SLEEP; sleep 2; input keyevent WAKEUP; wm dismiss-keyguard'); time.sleep(2); start() if PKG not in focused() else None
            sweep(name, ('/', '/assets', '/goals', '/loans', '/expenses'))
    elif part.startswith('wm'):  # wm720x1600x320 or, with a font scale, wm720x1600x320x2.0
        w, h, d, *f = part[2:].split('x'); sh(f'wm size {w}x{h}; wm density {d}; settings put system font_scale {f[0] if f else 1.0}'); time.sleep(3); start(); sweep(part, ('/', '/assets', '/expenses'))
        sh('wm size reset; wm density reset; settings put system font_scale 1.0'); time.sleep(2.5); start()


print(LABEL, 'API', sh('getprop ro.build.version.sdk'), sh('wm size'), sh('wm density'), re.findall(r'\(com.*?\)', sh('dumpsys webviewupdate | grep "Current WebView package"')))
if LABEL == 'fold': sh('input keyevent SLEEP; sleep 2; input keyevent WAKEUP'); time.sleep(2)  # the fold emulator can leave both panels off
if not {'signin', 'quick'} & set(PARTS): adb('reverse', 'tcp:4410', 'tcp:'+str(urlparse(LOCAL).port)); start()
for part in PARTS:
    try: run(part)
    except Exception as e:
        ok(f'{part} finished', False, repr(e)[:400])
        try: p.attach(8)
        except Exception: pass
print(f'{LABEL}: {sum(results)}/{len(results)} passed')
sys.exit(not all(results))
