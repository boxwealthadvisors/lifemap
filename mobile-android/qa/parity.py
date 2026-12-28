"""Release gate: compares the real web dist and a packaged APK on an isolated, authenticated backend.
   python -X utf8 mobile-android/qa/parity.py <dist-dir> <apk>
   Set LIFEMAP_QA_API / LIFEMAP_QA_CONTROL for a non-default isolated QA port.
   No real accounts, real traffic or writes to live services. Test failures exit nonzero.
"""
import sys, json, re, urllib.parse
from collections import Counter
from pathlib import Path
from playwright.sync_api import sync_playwright
from common import *
from browser import CHECK, page_for

ORIGIN = 'https://qa.lifemap.local'
SIZES = [(280,653), (360,740), (390,844), (430,932), (640,360), (841,701), (1280,800)]
SNAP = r"""()=>{
  const visible=e=>e.checkVisibility?.()!==false&&e.getBoundingClientRect().width>1&&e.getBoundingClientRect().height>1;
  const all=s=>[...document.querySelectorAll(s)].filter(visible);
  const txt=e=>(e.getAttribute('aria-label')||e.textContent||'').trim().replace(/\s+/g,' ');
  return {actions:all('main button, main a, main input[type=button], main select').map(txt).filter(Boolean).sort(),
    kpi:all('main .kpi').map(e=>[e.querySelector('.l')?.textContent?.trim(),e.querySelector('.v')?.textContent?.trim()]).sort(),
    legend:all('main .legend').map(e=>e.textContent.trim().replace(/\s+/g,' ')).sort(),
    points:all('main .chart svg text, main .pannotations li').map(txt).filter(x=>/ today$| at \d+$/.test(x)).sort()};
}"""
EXPAND = """()=>{for(const row of document.querySelectorAll('main tr[data-kind=row]'))if(row.dataset.open!=='1')row.querySelector('[data-role=title]')?.click()}"""
TAB_NAMES = """()=>[...document.querySelectorAll('#tabs button')].map(x=>(x.getAttribute('aria-label')||x.textContent).replace(/ADVISOR$/,'').trim())"""
DIALOG = """()=>{let d=document.querySelector('.ov .modal,.lm-modal,[role=dialog]:not(dialog)');if(!d)return null;
 return {title:d.querySelector('h2,h3,.mh b,.mh strong')?.textContent.trim()||'',
 fields:[...d.querySelectorAll('input,select,textarea')].map(e=>[e.tagName,e.type||'',e.closest('.f')?.querySelector('label')?.textContent.trim()||e.getAttribute('aria-label')||e.id||'', e.tagName==='SELECT'?[...e.options].map(o=>o.textContent.trim()):[]]),
 actions:[...d.querySelectorAll('button')].filter(e=>e.checkVisibility()).map(e=>(e.getAttribute('aria-label')||e.textContent).trim()).sort()}}"""
STAFF_LAYOUT = """()=>{
 const w=innerWidth,bad=[];
 if(document.documentElement.scrollWidth>w+1)bad.push('page scroll '+document.documentElement.scrollWidth+' > '+w);
 for(const e of document.querySelectorAll('[data-pocket-staff] button,[data-pocket-staff] select,[data-pocket-staff] input:not([type=checkbox],[type=radio]),[data-pocket-staff] .lm-tbl td')){
   let r=e.getBoundingClientRect();if(!e.checkVisibility()||r.width<1||r.height<1)continue;
   if(r.left<-1||r.right>w+1)bad.push('off-screen '+(e.getAttribute('aria-label')||e.textContent||e.tagName).slice(0,100));
   if(e.matches('button')&&(r.width<39.5||r.height<39.5))bad.push('small button '+(e.getAttribute('aria-label')||e.textContent));
 }
 for(const q of document.querySelectorAll('[data-pocket-staff] .lm-tblwrap'))if(q.scrollWidth>q.clientWidth+1)bad.push('table horizontal overflow');
 return [...new Set(bad)].slice(0,10)
}"""
counts=Counter()

def ck(condition, label, detail=None):
    assert condition, f"{label}: {detail!r}"
    counts[label.split(':')[0]]+=1

def web_handler(dist):
    # Serve only built files; every API URL maps to the isolated local backend.
    files={str(p.relative_to(dist)).replace('\\','/'):p.read_bytes() for p in dist.rglob('*') if p.is_file()}
    def routeit(route):
        u=urlparse(route.request.url)
        if u.path.startswith('/api/') and u.hostname in (API,'localhost','127.0.0.1','qa.lifemap.local'):
            return route.fulfill(response=route.fetch(url=LOCAL+u.path+('?' + u.query if u.query else ''),max_retries=0))
        if u.hostname!='qa.lifemap.local':return route.abort()
        key=u.path.lstrip('/') if '.' in u.path.split('/')[-1] else 'index.html'
        if key not in files:return route.abort()
        route.fulfill(body=files[key],content_type=MIME.get(key.rsplit('.',1)[-1],'application/octet-stream'))
    return routeit

def page(b, dist, apk, view='simple', size=(1440,900), tok='', staff=False):
    mobile=apk is not None
    c=b.new_context(viewport=dict(width=size[0],height=size[1]),service_workers='block',
        **(dict(is_mobile=True,has_touch=True,device_scale_factor=2) if mobile else {}))
    if mobile:c.add_init_script(BRIDGE)
    key='adminToken' if staff else 'authToken'
    init='LifeMapNative.write' if mobile else 'localStorage.setItem'
    c.add_init_script("if(!sessionStorage.started){sessionStorage.started=1;localStorage.setItem('lifemap_view',"+json.dumps(view)+");"+init+"("+json.dumps(key)+","+json.dumps(tok)+")}")
    p=c.new_page(); p.set_default_timeout(10000); p.errors=[]
    p.on('pageerror',lambda error:p.errors.append(str(error)))
    p.route('**/*',handler(apk,{}) if mobile else web_handler(dist))
    return p

def loaded(p,path,user=None):
    p.goto(ORIGIN+path)
    p.wait_for_selector('main .head',state='attached')
    if user:
        p.wait_for_function("name=>document.querySelector('#user .nm')?.textContent.includes(name)",arg=user)
        p.wait_for_function("()=>document.querySelector('#saveplan')&&!document.querySelector('#saveplan').disabled")
    settle(p)

def settle(p):
    p.wait_for_load_state('networkidle',timeout=10000)
    p.wait_for_timeout(50)

def choose(p,i, mobile=False):
    tabs=p.locator('#tabs button')
    if tabs.count()>1:
        (tabs.nth(i).tap if mobile else tabs.nth(i).click)()
    settle(p)

def compare_form(w,m,name,path,i):
    # Only entry actions that open forms, not save/delete/submit.
    # Keep one representative for repeating rows with identical action labels.
    for label in ('Edit','Change','Add','Add asset','Add goal','Add loan','Add policy','Add expense','Add income','Add stream','Add planned loan'):
        candidates=lambda p: p.locator('main button').filter(has_text=re.compile('^'+re.escape(label)+'$',re.I))
        # Filter visible dynamically; after table expansion repeated rows remain available.
        ws=[x for x in candidates(w).all() if x.is_visible() and x.is_enabled()]
        ms=[x for x in candidates(m).all() if x.is_visible() and x.is_enabled()]
        if not ws or not ms:continue
        ws[0].click();ms[0].click()
        settle(w);settle(m)
        a,z=w.evaluate(DIALOG),m.evaluate(DIALOG)
        ck(bool(a)==bool(z),f'form:{name}/{path}/{i}/{label}',[a,z])
        if a:
            # Compare form structure including every field and option, not layout.
            ck(a['fields']==z['fields'],f'form fields:{name}/{path}/{i}/{label}',[a,z])
            for p in (w,m):
                cancel=p.locator('.ov .x,.lm-modal button[aria-label=Close]')
                if not cancel.count():cancel=p.get_by_role('button',name='Cancel',exact=True)
                cancel.first.click()
                settle(p)
                if p is m:p.evaluate(EXPAND)

def account_check(b,dist,apk):
    for mobile in (False,True):
        p=page(b,dist,apk if mobile else None,size=(390,844) if mobile else (1440,900))
        loaded(p,'/')
        def open_signin():
            p.locator('#umenu').click()
            p.locator('#menu').get_by_role('button',name='Sign in',exact=True).click()
            p.locator('#login-password').wait_for()
        open_signin()
        p.get_by_role('button',name='Close',exact=True).click()
        p.locator('.lm-modal').wait_for(state='detached')
        open_signin()
        p.locator('#login-password').fill('Synthetic-selection-test')
        r=p.locator('#login-password').bounding_box()
        p.mouse.move(r['x']+10,r['y']+r['height']/2);p.mouse.down()
        p.mouse.move(4,4,steps=10);p.mouse.up()
        ck(p.locator('#login-password').is_visible(),'auth:selection drag remains open',mobile)
        p.get_by_role('button',name='Close',exact=True).click()
        open_signin()
        ck(p.locator('#login-password').is_visible(),'auth:repeat reopen',mobile)
        ck(not p.errors,'auth:page errors',p.errors)
        p.context.close()

def check_planner(b,dist,apk,tok,user,view,forms=False):
    w=page(b,dist,None,view,tok=tok)
    m=page(b,dist,apk,view,(390,844),tok)
    for path in ROUTES:
        loaded(w,path,user);loaded(m,path,user)
        tabs=w.evaluate(TAB_NAMES)
        ck(tabs==m.evaluate(TAB_NAMES),f'tabs:{view}/{path}',[tabs,m.evaluate(TAB_NAMES)])
        for i in range(max(1,len(tabs))):
            choose(w,i);choose(m,i,True);m.evaluate(EXPAND)
            a,z=w.evaluate(SNAP),m.evaluate(SNAP)
            for key in ('actions','kpi','legend','points'):
                ck(a[key]==z[key],f'{key}:{view}/{path}/{i}',{'web only':list((Counter(str(x) for x in a[key])-Counter(str(x) for x in z[key])).elements()),'apk only':list((Counter(str(x) for x in z[key])-Counter(str(x) for x in a[key])).elements())})
            if forms:compare_form(w,m,view,path,i)
    ck(not w.errors and not m.errors,'planner JS errors',w.errors+m.errors)
    ck('Expenses' in m.locator('.dock').inner_text() and 'Budget' not in m.locator('.dock').inner_text(),'nav:Expenses label')
    # Use actual navigation UI, not direct addresses only.
    for label,path in [('Plan','/'),('Assets','/assets'),('Goals','/goals'),('Expenses','/expenses')]:
        m.locator('.dock').get_by_role('button',name=label,exact=True).tap()
        ck(urlparse(m.url).path==path,'nav:primary '+label,m.url)
    for label,path in [('Work Assets','/work-assets'),('Loans','/loans'),('Insurance','/insurance'),('Your profile','/profile'),('Growth assumptions','/growth-assumptions'),('Privacy & Data','/privacy-data')]:
        m.locator('.dock button').last.tap()
        m.locator('.pocket-sheet').get_by_role('button',name=label,exact=True).tap()
        ck(urlparse(m.url).path==path,'nav:More '+label,m.url)
    w.context.close();m.context.close()

def badge_check(b,dist,apk):
    t=token('new@example.test')
    w=page(b,dist,None,tok=t);m=page(b,dist,apk,size=(280,653),tok=t)
    loaded(w,'/insurance','New Person');loaded(m,'/insurance','New Person')
    expected=w.locator('aside.side a[href="/insurance"] .pill').inner_text()
    m.locator('.dock button').last.tap()
    ck(m.locator('.pocket-sheet .insurance-gap').inner_text()==expected=='2','insurance badge:count matches')
    ck(m.locator('.dock-gap').inner_text()==expected,'insurance badge:More cue')
    m.locator('.pocket-sheet').get_by_role('button',name='Done',exact=True).tap()
    m.locator('#tabs button').last.tap()
    ck(m.locator('button.card.empty').is_visible(),'insurance shortcut:visible on narrow phone')
    m.locator('button.card.empty').click()
    ck(m.locator('.ov .modal').is_visible(),'insurance shortcut:opens form')
    w.context.close();m.context.close()

def layout_check(b,dist,apk,tok,edge):
    for size,t,user in [(s,tok,'Test Planner') for s in SIZES]+[(SIZES[0],edge,'Venkatanarasimharajuvaripeta'),(SIZES[5],edge,'Venkatanarasimharajuvaripeta')]:
        m=page(b,dist,apk,'advisor',size,t)
        for path in ROUTES:
            loaded(m,path,user)
            for i in range(max(1,len(m.evaluate(TAB_NAMES)))):
                choose(m,i,True)
                ck(not m.evaluate(CHECK),f'layout:{size}/{path}/{i}',m.evaluate(CHECK))
        ck(not m.errors,'layout errors',m.errors)
        print('Planner layout passed',size,user,flush=True)
        m.context.close()

def staff_token(account):
    return control('/token?email='+urllib.parse.quote(account['username'])+'&mail='+urllib.parse.quote(account['email']))['token']

def staff_checks(b,dist,apk):
    adv=control('/advisor');boss=control('/advisor?super=1')
    client=control('/client?o='+urllib.parse.quote(json.dumps(dict(name='Synthetic QA client',advisor=adv['id'],total=1000000,personal=0,assets=[['Index fund','Investment',400000]]))))
    # Staff tabs must all be accessible by physical clicks/taps, not forced JS clicks.
    for role,path,t in [('advisor','/admin',staff_token(adv)),('superadmin','/super-admin',staff_token(boss))]:
        w=page(b,dist,None,tok=t,staff=True)
        w.goto(ORIGIN+path);w.locator('.lm-tabs').wait_for();settle(w)
        names=w.locator('.lm-tabs button').all_text_contents()
        baseline=[]
        for i,name in enumerate(names):
            w.locator('.lm-tabs button').nth(i).click();settle(w)
            baseline.append(w.evaluate(SNAP)['actions'])
        ck(not w.errors,'staff errors:web',w.errors)
        w.context.close()
        for size in [(280,653),(390,844),(640,360),(841,701),(1280,800)]:
            m=page(b,dist,apk,size=size,tok=t,staff=True)
            m.goto(ORIGIN+path);m.locator('.lm-tabs').wait_for();settle(m)
            ck(m.locator('.lm-tabs button').all_text_contents()==names,'staff tabs:'+role)
            for i,name in enumerate(names):
                m.locator('.lm-tabs button').nth(i).tap();settle(m)
                ck(m.locator('.lm-tabs button').nth(i).get_attribute('aria-selected')=='true','staff tap:'+role+'/'+name)
                actual=m.evaluate(SNAP)['actions']
                ck(actual==baseline[i],'staff actions:'+role+'/'+name,[baseline[i],actual])
                issues=m.evaluate(STAFF_LAYOUT)
                ck(not issues,f'staff layout:{role}/{size}/{name}',issues)
            # Open the account settings without changing it. Verify close returns to console.
            m.get_by_role('button',name='Account',exact=True).tap();m.locator('.lm-modal').wait_for()
            ck(not m.evaluate(STAFF_LAYOUT),'staff account form:'+role,m.evaluate(STAFF_LAYOUT))
            close=m.locator('.lm-modal button[aria-label=Close]')
            if not close.count(): close=m.locator('.lm-modal button').filter(has_text=re.compile('^Cancel$|^Done$|^Close$'))
            if close.count(): close.first.tap()
            else: m.goto(ORIGIN+path);m.locator('.lm-tabs').wait_for()
            if role=='advisor':
                m.locator('.lm-tabs button').first.tap();settle(m)
                m.get_by_text('Synthetic QA client',exact=True).first.tap()
                m.locator('.lm-admin-plan main .head').wait_for();settle(m)
                ck(m.locator('.dock button').count()==5,'staff client plan nav:'+str(size))
            ck(not m.errors,'staff errors:'+role,m.errors)
            print('Staff layout/actions passed',role,size,flush=True)
            m.context.close()

def main():
    dist=Path(sys.argv[1]).resolve();apk=Path(sys.argv[2]).resolve()
    assert dist.joinpath('index.html').is_file() and apk.is_file()
    assert urlparse(LOCAL).hostname=='127.0.0.1' and urlparse(CONTROL).hostname=='127.0.0.1','QA backend must be loopback'
    t=token('planner@example.test');edge=token('edge@example.test')
    assert t and edge,'No synthetic authentication token'
    with sync_playwright() as pw:
        b=pw.chromium.launch(channel='chrome',headless=True)
        account_check(b,dist,apk)
        check_planner(b,dist,apk,t,'Test Planner','simple')
        print('Simple parity passed',flush=True)
        check_planner(b,dist,apk,t,'Test Planner','advisor',forms=True)
        print('Advisor parity and forms passed',flush=True)
        badge_check(b,dist,apk)
        staff_checks(b,dist,apk)
        layout_check(b,dist,apk,t,edge)
        b.close()
    print('PASS',dict(counts),'total',sum(counts.values()),flush=True)
if __name__=='__main__':main()

