import concurrent.futures as cf
from pathlib import Path
import sys
import tempfile
import unittest
import secrets
import shutil
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'pharmacy'))
import nova_license as nl

class Licensing(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.now=1900000000
        self.l=nl.License(self.tmp.name,lambda:self.now)
        self.key=secrets.token_hex(12)
        self.addCleanup(setattr,nl,'VERIFIER',nl.VERIFIER)
        nl.VERIFIER=nl.digest(nl.proof(self.key))

    def test_exact_duration(self):
        self.assertFalse(self.l.directory.exists())
        self.assertEqual(self.l.status()['left'],2592000)
        self.now+=2591999
        self.assertEqual(self.l.status()['left'],1)
        self.now+=1
        self.assertEqual(self.l.status()['mode'],'expired')
        self.assertEqual(self.l.activate(self.key)[1],200)
        self.assertEqual(self.l.status()['mode'],'active')

    def test_early(self):
        self.l.status()
        self.now+=5*86400
        self.assertEqual(self.l.activate('oops')[1],400)
        self.assertEqual(self.l.status()['left'],25*86400)
        self.assertEqual(self.l.activate(self.key)[1],200)
        self.assertNotIn(self.key.encode(),self.l.record.read_bytes())
        self.assertEqual(nl.License(self.tmp.name,lambda:self.now+10*nl.TERM).status()['mode'],'active')

    def test_clock(self):
        self.l.status()
        self.now-=3600
        self.assertEqual(self.l.status()['mode'],'clock')
        self.now+=3600
        self.assertEqual(self.l.status()['left'],nl.TERM)
        self.now+=nl.TERM
        self.l.status()
        self.now-=120
        self.assertEqual(self.l.status()['mode'],'expired')

    def test_bad_state_keeps_data(self):
        self.l.status()
        self.l.record.write_bytes(b'invalid')
        self.assertEqual(self.l.status()['mode'],'repair')
        shutil.rmtree(self.l.directory)
        self.assertEqual(self.l.status()['mode'],'repair')
        self.assertEqual(self.l.activate(self.key)[1],200)
        self.assertEqual(self.l.status()['mode'],'active')

    def test_brute_force_limit(self):
        for i in range(8):
            self.assertEqual(self.l.activate('bad')[1],400)
        self.assertEqual(self.l.activate('bad')[1],429)
        self.assertEqual(self.l.status()['mode'],'trial')

    def test_grace_only_registered_sale(self):
        item={'idempotency':'invoice','items':[{'package_id':15,'qty':2}]}
        self.assertTrue(self.l.cart('a',item))
        self.now+=nl.TERM
        self.assertTrue(self.l.cart('a',item))
        self.assertFalse(self.l.cart('b',item))
        self.assertFalse(self.l.cart('a',dict(item,idempotency='next')))
        self.now+=nl.GRACE+1
        self.assertFalse(self.l.cart('a',item))

    def test_concurrent(self):
        with cf.ThreadPoolExecutor(8) as pool:
            self.assertEqual({s['left'] for s in pool.map(lambda x:self.l.status(),range(40))},{nl.TERM})
            self.assertEqual({v[1] for v in pool.map(lambda x:self.l.activate(self.key),range(12))},{200})
        self.assertEqual(self.l.status()['mode'],'active')

if __name__=='__main__':unittest.main()
