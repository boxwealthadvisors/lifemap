"""Shared helpers: serve a built APK's web assets to Chrome and send its API calls to the local QA backend."""
import json, time, urllib.request, uuid, zipfile
from pathlib import Path
from urllib.parse import urlparse

OUT = Path.home() / 'Downloads/LifeMap-Android-QA'
API = 'lifemaps-backend-yzb6.onrender.com'
import os
LOCAL = os.environ.get('LIFEMAP_QA_API', 'http://127.0.0.1:4410')
CONTROL = os.environ.get('LIFEMAP_QA_CONTROL', 'http://127.0.0.1:4411')
PASSWORD = 'Synthetic-Pass-42'
MIME = {'js': 'application/javascript', 'css': 'text/css', 'html': 'text/html', 'png': 'image/png', 'svg': 'image/svg+xml'}
ROUTES = ['/', '/assets', '/work-assets', '/goals', '/loans', '/expenses', '/insurance', '/profile', '/growth-assumptions', '/privacy-data']
# Stands in for the Keystore bridge that MainActivity exposes.
BRIDGE = """(() => { const k='__fake_keystore'; const all=()=>JSON.parse(sessionStorage.getItem(k)||'{}');
 window.LifeMapNative={read:()=>JSON.stringify(all()),write:(n,v)=>{const a=all();if(v===null||v==='')delete a[n];else a[n]=v;sessionStorage.setItem(k,JSON.stringify(a));return true},
 saveFile:(n,t,b)=>{(window.__saved??=[]).push([n,t,b])}} })()"""


def control(path):
    return json.load(urllib.request.urlopen(CONTROL + path, timeout=10))


def api(method, path, body=None, token=None):
    headers = {'Content-Type': 'application/json', **({'Authorization': 'Bearer ' + token} if token else {})}
    r = urllib.request.Request(LOCAL + '/api' + path, json.dumps(body).encode() if body is not None else None, headers, method=method)
    return json.load(urllib.request.urlopen(r, timeout=10))


def save(changes, token, query='', profile=None):
    """One save as the app sends it, from another session."""
    return api('POST', ('/admin' if query else '') + '/financial/plan-changes' + query, dict(key=uuid.uuid4().hex, format=6, changes=changes, profile=profile), token)


def set_totals(user, total, personal, token):
    """A person types a new plan total over the one they see."""
    r = next(r for r in control('/rows?table=financial_profile') if r['user_id'] == user)
    names = ('total_asset_gross_market_value', 'personal_asset_value')
    save([], token, profile=dict(values=dict(zip(names, (total, personal))), expected={n: r[n] and float(r[n]) for n in names}))


def token(email):
    return control('/token?email=' + email)['token']


def handler(apk, state):
    """state: fail=set of path parts to abort, lose=number of saves whose answer is lost, slow=seconds per save, writes=list of non-GET calls."""
    z = zipfile.ZipFile(apk)
    names = set(z.namelist())
    files = {n: z.read(n) for n in names if n.startswith('assets/')}

    def handle(route):
        req = route.request
        u = urlparse(req.url)
        if u.hostname == API or (u.hostname in ('127.0.0.1', 'qa.lifemap.local') and u.path.startswith('/api/')):
            if any(part in u.path for part in state.get('fail', ())): return route.abort()
            if req.method not in ('GET', 'OPTIONS'): state.setdefault('writes', []).append((req.method, u.path))
            if req.method == 'POST' and u.path.endswith('/plan-changes'):
                if state.get('slow'): time.sleep(state['slow'])
                if state.get('lose', 0) > 0:
                    state['lose'] -= 1; route.fetch(url=LOCAL + u.path + ('?' + u.query if u.query else '')); return route.abort()
            return route.fulfill(response=route.fetch(url=LOCAL + u.path + ('?' + u.query if u.query else ''), max_retries=2 if req.method == 'GET' else 0))
        if u.hostname != 'qa.lifemap.local': return route.abort()
        name = 'assets/' + (u.path[1:] if u.path.startswith('/assets/') and '.' in u.path else 'index.html')
        if name not in files: return route.abort()
        route.fulfill(body=files[name], content_type=MIME[name.rsplit('.', 1)[1]])
    return handle


def sheet(paths, out, height=700, cols=6):
    from PIL import Image
    ims = [Image.open(p).convert('RGB') for p in paths]
    ims = [i.resize((round(i.width * height / i.height), height)) for i in ims]
    w = max(i.width for i in ims) + 8
    rows = -(-len(ims) // cols)
    big = Image.new('RGB', (w * min(cols, len(ims)), (height + 8) * rows), '#888')
    for n, i in enumerate(ims): big.paste(i, (w * (n % cols), (height + 8) * (n // cols)))
    big.save(out)
