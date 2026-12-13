"""Real pharmacy functions on a disposable DB; no clinical stock touched."""
import unittest
import uuid
import app
from pharmacy.tests.test_nova_batch08 import NovaPurchaseWorkflowRecovery as Fixture

class ReturnDispositionTests(unittest.TestCase):
    setUp=Fixture.setUp
    tearDown=Fixture.tearDown
    purchase=Fixture.purchase

    def available(self):
        return next(p['available'] for p in app.catalog(self.c) if p['id']==self.product)

    def test_direct_return_old_release_and_resell_without_duplicate_refund(self):
        self.purchase('NOVA-RETURN-TEST')
        sale=app.sell(self.c,{'idempotency':uuid.uuid4().hex,
            'items':[{'package_id':self.box,'qty':2}],
            'payments':[{'method':'cash','amount':2500}]},self.uid)
        self.assertEqual(self.available(),0)
        line=app.one(self.c,'SELECT id FROM sale_lines WHERE sale_id=?',(sale['id'],))['id']
        p={'sale_id':sale['id'],'items':[{'sale_line_id':line,'qty':1}],
           'reason':'Synthetic correction','refund_method':'cash'}
        direct=app.sale_return(self.c,{**p,'return_to_sale':True},self.uid)
        self.assertFalse(direct['quarantined'])
        self.assertEqual(self.available(),10)
        held=app.sale_return(self.c,p,self.uid)
        self.assertTrue(held['quarantined'])
        self.assertEqual(self.available(),10)
        q=app.one(self.c,"SELECT * FROM lots WHERE product_id=? AND status='quarantine'",(self.product,))
        self.assertEqual(q['qty_base'],10)
        returns=app.query(self.c,'SELECT * FROM sale_returns ORDER BY id')
        lines=app.query(self.c,'SELECT * FROM return_lines ORDER BY id')
        payments=app.query(self.c,'SELECT * FROM payments ORDER BY id')
        oldjournal=app.query(self.c,'SELECT * FROM journals ORDER BY id')
        with self.assertRaises(ValueError):
            app.nova_release_return_lot(self.c,{'lot_id':q['id']},self.uid)
        release=app.nova_release_return_lot(self.c,{'lot_id':q['id'],'confirmed_safe':True},self.uid)
        self.assertEqual(release['qty'],10)
        self.assertEqual(self.available(),20)
        self.assertEqual(app.query(self.c,'SELECT * FROM sale_returns ORDER BY id'),returns)
        self.assertEqual(app.query(self.c,'SELECT * FROM return_lines ORDER BY id'),lines)
        self.assertEqual(app.query(self.c,'SELECT * FROM payments ORDER BY id'),payments)
        self.assertEqual(app.query(self.c,'SELECT * FROM journals ORDER BY id')[:len(oldjournal)],oldjournal)
        journal=app.query(self.c,'SELECT account,debit,credit FROM journals WHERE doc=?',(release['document'],))
        self.assertEqual(journal,[{'account':'INVENTORY','debit':1000,'credit':0},
                                  {'account':'INVENTORY_QUARANTINE','debit':0,'credit':1000}])
        with self.assertRaises(ValueError):
            app.nova_release_return_lot(self.c,{'lot_id':q['id'],'confirmed_safe':True},self.uid)
        self.assertEqual(self.available(),20)
        resale=app.sell(self.c,{'idempotency':uuid.uuid4().hex,
            'items':[{'package_id':self.box,'qty':1}],
            'payments':[{'method':'cash','amount':1250}]},self.uid)
        self.assertEqual(resale['total'],1250)
        self.assertEqual(self.available(),10)

if __name__=='__main__':unittest.main()
