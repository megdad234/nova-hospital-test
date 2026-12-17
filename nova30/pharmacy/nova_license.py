"""Offline 30-day commercial edition. No pharmacy tables or patient records."""
import hashlib
import hmac
import io
import json
import os
import secrets
import threading
import time
from collections import deque
from pathlib import Path
from urllib.parse import urlsplit

VERIFIER = 'b877ddae5c4a7a06ee181640dfbb02981c29ca0067e00b05851d1fe241b530cc'
TERM = 30 * 86400
GRACE = 600
READ_ONLY = {'/api/v1/' + name for name in (
    'login','logout','backup','shift-close','shift-close-all',
    'finance-statements','reorder-suggestions')}
LOCKED = 'انتهت فترة التجربة. فعّل النسخة لمتابعة العمليات الجديدة. بياناتك محفوظة.'

def digest(value):
    return hashlib.sha256(value.encode('utf-8')).hexdigest()

def proof(code):
    return digest('NOVA-30:' + ''.join(code.split()).replace('-', '').upper())

def atomic(path, data):
    tmp = path.with_name('.' + secrets.token_hex(12) + '.tmp')
    try:
        with tmp.open('xb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)

class License:
    def __init__(self, directory, clock=time.time):
        self.directory = Path(directory) / 'license30'
        self.clock = clock
        self.lock = threading.RLock()
        self.failures = deque(maxlen=8)
        self.carts = {}
        self.record = self.directory / 'status.dat'
        self.key = self.directory / 'local.key'
        self.started = self.directory.parent / 'nova30.started'

    def write(self, state):
        raw = json.dumps(state,sort_keys=True,separators=(',',':')).encode()
        mac = hmac.digest(self.key.read_bytes(),raw,'sha256')
        atomic(self.record,mac+raw)

    def read(self, now):
        if not self.directory.exists():
            if self.started.exists():
                raise ValueError('missing local license')
            self.directory.mkdir(parents=True,exist_ok=False)
            atomic(self.started, b'NOVA30')
            atomic(self.key,secrets.token_bytes(32))
            self.write(dict(start=now,last=now,token=''))
        data = self.record.read_bytes()
        if not hmac.compare_digest(data[:32],hmac.digest(self.key.read_bytes(),data[32:],'sha256')):
            raise ValueError('bad local state')
        return json.loads(data[32:])

    def status(self):
        with self.lock:
            now = int(self.clock())
            try:
                item = self.read(now)
                if item['token']:
                    if not hmac.compare_digest(digest(item['token']),VERIFIER):
                        raise ValueError('bad activation')
                    return {'mode':'active'}
                if now + 300 < item['last']:
                    return {'mode':'clock'}
                end = item['start']+TERM
                if now >= item['last'] + 60 or item['last'] < end <= now:
                    item['last'] = now
                    self.write(item)
                left = end-max(now,item['last'])
                return dict(mode='trial' if left>0 else 'expired',left=left)
            except (OSError,ValueError,TypeError,KeyError,AttributeError):
                return {'mode':'repair'}

    def activate(self, code):
        with self.lock:
            if self.status()['mode']=='active':
                return {'mode':'active'},200
            t=time.monotonic()
            if len(self.failures)==8 and t-self.failures[0]<60:
                return {'error':'محاولات كثيرة. انتظر دقيقة ثم حاول مجدداً.'},429
            token = proof(code)
            if not hmac.compare_digest(digest(token),VERIFIER):
                self.failures.append(t)
                return {'error':'الرمز غير صحيح. راجع الحروف والأرقام.'},400
            self.directory.mkdir(parents=True,exist_ok=True)
            if not self.key.is_file() or self.key.stat().st_size!=32:
                atomic(self.key,secrets.token_bytes(32))
            now=int(self.clock())
            atomic(self.started, b'NOVA30')
            self.write(dict(start=now,last=now,token=token))
            self.failures.clear()
            return {'mode':'active'},200

    def cart(self, session, body):
        # Only the same pre-expiry basket and idempotency key may finish.
        if not session or not body.get('items') or not body.get('idempotency'):
            return False
        items=[(int(i['package_id']),int(i['qty'])) for i in body['items']]
        fingerprint=digest(json.dumps([body['idempotency'],items]))
        with self.lock:
            s=self.status()
            if s['mode']=='trial':
                if len(self.carts)>=512 and session not in self.carts:
                    return False
                self.carts[session]=fingerprint
                return True
            return (s['mode']=='expired' and s['left']>=-GRACE
                    and self.carts.get(session)==fingerprint)

def guarded(base, license):
    class LicensedHandler(base):
        def do_GET(self):
            path=self.get_path()
            if path=='/nova30/health':
                return self.reply({'edition':'nova30'})
            if path=='/nova30/status':
                return self.reply(license.status())
            if path in ('/','/index.html'):
                license.status()
            return super().do_GET()

        def read_small(self, limit):
            n=int(self.headers.get('Content-Length',0))
            if not 0<n<=limit or self.headers.get('Transfer-Encoding'):
                raise ValueError()
            raw=self.rfile.read(n)
            data=json.loads(raw)
            if not isinstance(data,dict):
                raise ValueError()
            return raw,data

        def do_POST(self):
            path=self.get_path()
            if path in ('/nova30/activate','/nova30/cart'):
                try:
                    origin=self.headers.get('Origin')
                    if ((origin and urlsplit(origin).netloc!=self.headers.get('Host'))
                        or self.headers.get('X-Nova-Edition')!='30'
                        or self.headers.get_content_type()!='application/json'):
                        return self.reply({'error':'طلب غير مسموح'},403)
                    _,data=self.read_small(1024 if path.endswith('activate') else 262144)
                    if path.endswith('activate'):
                        code=data.get('code')
                        if not isinstance(code,str):
                            raise ValueError()
                        result,status=license.activate(code)
                        return self.reply(result,status)
                    session=self.session_key()
                    if session and license.status()['mode']=='trial':
                        license.cart(session,data)
                    return self.reply({'ok':True})
                except (ValueError,KeyError,TypeError,OverflowError,AttributeError):
                    return self.reply({'error':'بيانات غير صالحة'},400)
                except OSError:
                    return self.reply({'error':'تعذر حفظ التفعيل. راجع صلاحيات مجلد البيانات.'},503)
            status=license.status()
            if status['mode'] in ('active','trial') or path in READ_ONLY:
                return super().do_POST()
            if path=='/api/v1/sale' and status['mode']=='expired':
                try:
                    raw,data=self.read_small(262144)
                    if license.cart(self.session_key(),data):
                        self.rfile=io.BytesIO(raw)
                        return super().do_POST()
                except (ValueError,KeyError,TypeError,OverflowError,AttributeError):
                    pass
            self.close_connection=True
            reason={'clock':'راجع ساعة السيرفر أو فعّل النسخة.','repair':'تعذّر التحقق من الترخيص. أدخل الرمز أو تواصل مع الدعم.'}.get(status['mode'],LOCKED)
            return self.reply({'error':reason,'license':status['mode']},423)

        def session_key(self):
            from http.cookies import SimpleCookie
            try:
                value=SimpleCookie(self.headers.get('Cookie',''))['nova30_session'].value
                return digest(value) if value else ''
            except Exception:
                return ''
    return LicensedHandler
