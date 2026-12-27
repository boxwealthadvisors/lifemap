"""Runs the packaged web UI with synthetic data only. Requires Python Playwright and Chrome."""
import zipfile,sys
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
out=Path.home()/'Downloads/LifeMap-Android-QA'
apk=zipfile.ZipFile(out/'LifeMap-0.2-debug.apk')
routes=['/','/assets','/work-assets','/goals','/loans','/expenses','/insurance','/profile','/growth-assumptions','/privacy-data']
def route(r):
    u=urlparse(r.request.url)
    if u.hostname=='lifemaps-backend-yzb6.onrender.com':
        if r.request.method not in ('GET','OPTIONS'): writes.append(r.request.method)
        if fail and '/financial/assets/' in u.path:return r.abort()
        return r.fulfill(json=dict(user=dict(id=7,name='Test Planner',role='user'),profile=dict(id=7,age=34,current_annual_gross_income=1200000),expenses=[dict(id=1,amount=12000,description='Home'),dict(id=2,loan_id=9,amount=3000,description='Old EMI')],loans=[dict(id=9,emi=3000,amount=90000,name='Test loan')] if active else [],assets=[],workAssets=[],goals=[],data=[],policies=[],success=True),headers={'Access-Control-Allow-Origin':'https://lifemap.finance','Access-Control-Allow-Credentials':'true'})
    if u.hostname!='lifemap.finance':return r.abort()
    f='assets/'+(u.path[1:] if u.path.startswith('/assets/') else 'index.html')
    mime={'js':'application/javascript','css':'text/css','html':'text/html','png':'image/png'}
    if f not in apk.namelist():return r.abort()
    r.fulfill(body=apk.read(f),content_type=mime[f.split('.')[-1]])
def shot(name):
    page.screenshot(path=out/(str(w)+'-'+name+'.png'))
def main():
    return page.locator('main').first.inner_text()
with sync_playwright() as p:
 b=p.chromium.launch(channel='chrome')
 for w,h in [(280,650),(320,640),(390,844),(430,932),(844,390),(768,1024),(841,701)]:
  page=b.new_page(viewport=dict(width=w,height=h),is_mobile=True,has_touch=True,service_workers='block')
  page.set_default_timeout(3500)
  page.route('**/*',route)
  errors=[];writes=[];fail=False;active=True
  page.on('pageerror',lambda e:errors.append(str(e)[:110]))
  page.goto('https://lifemap.finance/')
  page.locator('#saveplan').tap()
  page.get_by_text('Forgot password?',exact=True).first.wait_for()
  page.add_init_script("localStorage.setItem('authToken','fixture')")
  page.goto('https://lifemap.finance/')
  page.get_by_text('₹85,000',exact=True).first.wait_for()
  for i,path in enumerate(routes):
   if i in [0,1,3,5]: page.locator('.dock button').nth([0,1,3,5].index(i)).tap()
   else:
    page.locator('.dock button').last.tap()
    if i==2: shot('more')
    page.locator('.pocket-sheet section>button').nth([2,4,6,7,8,9].index(i)).tap()
   page.wait_for_url('**'+path)
   page.wait_for_timeout(200)
   assert main().strip()
   assert page.locator(".dock button").evaluate_all("bs=>bs.length===5 && bs.every(b=>{let r=b.getBoundingClientRect();return r.left>=-1 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1 && r.height>=44 && r.width>=44})"), (w,path)
   if i==2:assert '₹1,00,000' in main()
   if i==5:assert '₹15,000' in main() and 'Old EMI' not in main()
   shot(str(i))
   if i==0:
    assert page.locator('#umenu svg').count()==1
    page.locator('#umenu').tap()
    page.locator('#user .menu').wait_for()
    page.locator('#umenu').tap()
    page.locator('main .chart').first.scroll_into_view_if_needed()
    page.wait_for_timeout(250)
    shot('chart')
   if i==5:
    page.get_by_text('Add expense',exact=True).first.tap()
    page.locator('.ov input').first.tap()
    page.set_viewport_size(dict(width=w,height=max(290,h-300)))
    page.wait_for_timeout(200)
    shot('form')
    page.locator('.ov .x').first.tap()
    page.set_viewport_size(dict(width=w,height=h))
   issues=page.evaluate("""()=>[...document.querySelectorAll('html,.app,.main,.content,.screen,.body,.card,.kpi,.dock,.top')].filter(x=>x.scrollWidth>x.clientWidth+2).map(x=>x.className+':'+(x.scrollWidth-x.clientWidth))""")
   if issues:print(w,path,issues)
  page.locator('.dock button').first.tap()
  page.locator('.dock button').last.tap()
  page.locator('.modes button').last.tap()
  page.locator('#tabs button').nth(1).tap()
  page.wait_for_timeout(300)
  assert '₹1.8 lakh' in main()
  shot('years')
  active=False
  page.goto('https://lifemap.finance/')
  page.locator('#tabs button').nth(1).tap()
  page.get_by_text('₹1.44 lakh',exact=True).first.wait_for()
  page.goto('https://lifemap.finance/expenses')
  page.get_by_text('₹88,000',exact=True).first.wait_for()
  assert '₹12,000' in main() and 'Old EMI' not in main()
  page.locator('#saveplan').tap()
  page.wait_for_timeout(500)
  assert 'PUT' in writes
  page.reload()
  page.get_by_text('₹88,000',exact=True).first.wait_for()
  fail=True;writes.clear()
  page.reload()
  page.get_by_text('Try again',exact=True).first.wait_for()
  assert page.locator('#saveplan').is_disabled() and not writes
  fail=False
  page.get_by_text('Try again',exact=True).first.tap()
  page.get_by_text('₹88,000',exact=True).first.wait_for()
  page.context.set_offline(True)
  page.get_by_text('Offline',exact=False).first.wait_for()
  shot('offline')
  assert not errors,errors
  print(w,'PASS',len(routes),'routes',errors,flush=True)
  page.close()
 b.close()



