import tempfile,subprocess,os,time,sys,urllib.request,pathlib,socket,sqlite3,json,shutil
from playwright.sync_api import sync_playwright
from pathlib import Path
import secrets, re
work=tempfile.TemporaryDirectory()
copy=Path(work.name)/'pharmacy'
shutil.copytree(Path(__file__).resolve().parents[1]/'pharmacy',copy)
sys.path.insert(0,str(copy))
import nova_license as nl
code=secrets.token_hex(12)
v=copy/'nova_license.py'
v.write_text(re.sub(r"VERIFIER = '[0-9a-f]{64}'", "VERIFIER = '"+nl.digest(nl.proof(code))+"'", v.read_text(encoding='utf-8')),encoding='utf-8')
nl.VERIFIER=nl.digest(nl.proof(code))
assert nl.digest(nl.proof(code))==nl.VERIFIER
def post(a,path,data,expected=200):
    r=a.post(url+path,data=data,headers={'X-Nova-Edition':'30'})
    assert r.status==expected,(path,r.status,r.text()[:150])
    return r.json()
def start(data):
    proc=subprocess.Popen([sys.executable,str(copy/'server_host.py')],env=dict(os.environ,NOVA30_COMMERCIAL_DATA_DIR=data,NOVA30_COMMERCIAL_PORT=str(port)))
    for _ in range(150):
        if proc.poll()!=None: raise RuntimeError('exited')
        try:
            if urllib.request.urlopen(url+'/nova30/health',timeout=1).status==200:return proc
        except Exception:time.sleep(.1)
    raise TimeoutError()
def stop(proc):
    proc.terminate()
    proc.wait(10)
with sync_playwright() as pw:
    b=pw.chromium.launch(headless=True)
    for early in (True,False):
        with tempfile.TemporaryDirectory() as data:
            with socket.socket() as sk:
                sk.bind(('127.0.0.1',0));port=sk.getsockname()[1]
            url=f'http://127.0.0.1:{port}'
            proc=start(data)
            try:
                assert not (Path(data)/'license30').exists()
                page=b.new_page(viewport={'width':1280,'height':800})
                page.set_default_timeout(15000)
                page.on('pageerror',lambda e:print('error',str(e)[:150]))
                page.goto(url)
                page.wait_for_selector('#setup-user')
                page.wait_for_selector('#auth .n30-trigger')
                api=page.request
                state=nl.License(data)
                now=int(time.time())
                assert 2591970<state.status()['left']<=2592000
                print('health check does not start trial, first visit starts trial')
                if early:
                    page.screenshot(path='first.png')
                    page.click('#auth .n30-trigger')
                    page.fill('#n30-code','wrong')
                    page.click('#n30-dialog [type=submit]')
                    page.wait_for_selector('#n30-error:not(:empty)')
                    assert state.status()['mode']=='trial'
                    page.screenshot(path='wrong.png')
                else:
                    owner={'username':'test_owner','password':'test-12345-abc','full_name':'Test'}
                    post(api,'/api/v1/bootstrap',owner)
                    post(api,'/api/v1/login',owner)
                    dbfile=Path(data)/'commercial_pharmacy.sqlite3'
                    assert dbfile.exists()
                    with sqlite3.connect(dbfile) as c:
                        pid=c.execute("insert into products (sku,name,created_at) values('DEMO-30','Demo',datetime('now'))").lastrowid
                        pk=c.execute("insert into packages(product_id,unit_name,factor,sale_price,is_default) values(?,'box',1,25,1)",(pid,)).lastrowid
                        c.execute("insert into lots(product_id,batch,expiry,qty_base,unit_cost_milli) values(?,'DEMO','2099-10-31',5,10000)",(pid,))
                    c.close()
                    item=dict(package_id=pk,qty=1)
                    state.write(dict(start=now-nl.TERM+1200,last=now,token=''))
                    page.reload()
                    page.wait_for_selector('#shell .n30-trigger')
                    page.screenshot(path='inside.png')
                    page.evaluate("(item)=>{state.saleRows=[item];state.idempotency='demo-key-123456'}",item)
                    page.wait_for_timeout(2100)
                    state.write(dict(start=now-nl.TERM,last=now,token=''))
                    assert api.get(url+'/nova30/status').json()['mode']=='expired'
                    sale={'items':[item],'payments':[{'method':'cash','amount':25}],'idempotency':'demo-key-123456'}
                    post(api,'/api/v1/sale',dict(sale,idempotency='new'),423)
                    post(api,'/api/v1/sale',dict(sale,items=[dict(item,qty=2)]),423)
                    saved=post(api,'/api/v1/sale',sale)
                    assert saved['id']
                    assert post(api,'/api/v1/sale',sale)['duplicate']
                    print('expired rejects new and modified sale, completes existing cart exactly once')
                    post(api,'/api/v1/purchase',{},423)
                    post(api,'/api/v1/products',{},423)
                    post(api,'/api/v1/backup',{})
                    assert api.get(url+'/api/v1/sales').status==200
                    with sqlite3.connect(dbfile) as c:
                        assert c.execute('select count(*) from sales').fetchone()[0]==1
                        assert c.execute('select qty_base from lots where product_id=?',(pid,)).fetchone()[0]==4
                    c.close()
                    page.reload()
                    page.wait_for_selector('#n30-dialog[open]')
                    page.screenshot(path='expired.png')
                    print('read, backup and inventory persisted, no forced logout')
                page.fill('#n30-code',code.lower().replace('-',' '))
                page.click('#n30-dialog [type=submit]')
                page.wait_for_selector('#n30-dialog h2:has-text("بنجاح")')
                page.screenshot(path='success.png')
                page.click('#n30-dialog [type=button]')
                assert not page.locator('.n30-trigger:visible').count()
                stop(proc)
                proc=start(data)
                assert api.get(url+'/nova30/status').json()==dict(mode='active')
                assert nl.License(data,lambda:now+86400*4000).status()['mode']=='active'
                assert code.encode() not in state.record.read_bytes()
                page.reload()
                page.wait_for_timeout(400)
                assert not page.locator('.n30-trigger:visible,#n30-dialog[open]').count()
                print('early' if early else 'late','permanent activation with actual code persisted after restart')
                page.close()
            finally:stop(proc)
    b.close()
