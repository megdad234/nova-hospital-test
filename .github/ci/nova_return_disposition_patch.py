"""Pharmacy returns: direct resale only after explicit authorized assessment.
Existing return money, invoice, allocation, and permission logic is preserved.
Old quarantined returns are transferred, never added or refunded again.
"""
from pathlib import Path
import ast

def one(s,a,b):
    if s.count(a)!=1:raise RuntimeError("NOVA return anchor differs: "+a[:120])
    return s.replace(a,b,1)

RELEASE=r'''
def nova_release_return_lot(c,p,uid):
    """Release one fully assessed return lot, atomic stock and ledger transfer."""
    if p.get('confirmed_safe') is not True:
        raise ValueError('يلزم تأكيد سلامة كامل الكمية وصلاحيتها للبيع')
    lid=posint(p.get('lot_id'),'التشغيلة')
    begin(c)
    try:
        q=one(c,"SELECT * FROM lots WHERE id=? AND status='quarantine'",(lid,))
        if not q or q['qty_base']<=0:raise ValueError('لا توجد كمية معزولة متاحة للنقل')
        if not q['expiry'] or q['expiry']<today():
            raise ValueError('لا يمكن إعادة دواء منتهي أو مجهول الصلاحية للبيع')
        # Do not release non-return quarantine or a mixture with unrelated movements.
        moves=query(c,'SELECT kind,document,qty_base FROM stock_moves WHERE lot_id=?',(lid,))
        if any(x['kind'] not in ('return_quarantine','return_release_out') for x in moves):
            raise ValueError('التشغيلة تشمل حركات أخرى؛ تحتاج مراجعة مستقلة')
        if sum(x['qty_base'] for x in moves)!=q['qty_base']:
            raise ValueError('رصيد العزل لا يطابق حركات المرتجعات')
        inbound={x['document'] for x in moves if x['kind']=='return_quarantine'}
        outbound={x['document'] for x in moves if x['kind']=='return_release_out'}
        if not inbound or any(not d.startswith('SRET-') or not d[5:].isdigit() for d in inbound):
            raise ValueError('مراجع المرتجع غير مكتملة')
        amount=0; inbound_qty=0
        for d in sorted(inbound):
            a=one(c,"""SELECT COALESCE(SUM(ra.qty_base),0) AS q,COALESCE(SUM(ra.cost),0) AS cost
                   FROM return_allocations ra JOIN sale_allocations sa ON sa.id=ra.sale_allocation_id
                   JOIN lots l ON l.id=sa.lot_id WHERE ra.return_id=? AND
                   l.product_id=? AND l.batch=? AND l.expiry=?""",
                   (int(d[5:]),q['product_id'],q['batch'],q['expiry']))
            expected=sum(x['qty_base'] for x in moves if x['kind']=='return_quarantine' and x['document']==d)
            if a['q']!=expected:raise ValueError('تعذر مطابقة تكلفة المرتجع الأصلية')
            inbound_qty+=a['q'];amount+=a['cost']
        for d in outbound:
            a=one(c,"SELECT COALESCE(SUM(credit-debit),0) AS cost FROM journals WHERE doc=? AND account='INVENTORY_QUARANTINE'",(d,))
            amount-=a['cost']
        if amount<0 or inbound_qty+sum(x['qty_base'] for x in moves if x['kind']=='return_release_out')!=q['qty_base']:
            raise ValueError('قيمة العزل لا تطابق سجل المرتجعات')
        qty=q['qty_base']
        target=one(c,"SELECT * FROM lots WHERE product_id=? AND batch=? AND expiry=? AND status='sellable'",
                   (q['product_id'],q['batch'],q['expiry']))
        if target:
            tid=target['id']
            total=target['qty_base']*target['unit_cost_milli']+qty*q['unit_cost_milli']
            c.execute('UPDATE lots SET qty_base=qty_base+?,unit_cost_milli=? WHERE id=?',
                      (qty,total//(target['qty_base']+qty),tid))
        else:
            tid=c.execute("INSERT INTO lots(product_id,batch,expiry,status,qty_base,unit_cost_milli) VALUES(?,?,?,'sellable',?,?)",
                          (q['product_id'],q['batch'],q['expiry'],qty,q['unit_cost_milli'])).lastrowid
        c.execute("UPDATE lots SET qty_base=0 WHERE id=? AND qty_base=?",(lid,qty))
        if c.execute('SELECT changes()').fetchone()[0]!=1:raise RuntimeError('تغير رصيد العزل')
        doc='REL-'+uuid.uuid4().hex
        for lot,delta,kind in ((lid,-qty,'return_release_out'),(tid,qty,'return_release_in')):
            c.execute('INSERT INTO stock_moves(product_id,lot_id,qty_base,kind,document,created_at,user_id) VALUES(?,?,?,?,?,?,?)',
                      (q['product_id'],lot,delta,kind,doc,now(),uid))
        if amount:journal(c,doc,[('INVENTORY',amount,0),('INVENTORY_QUARANTINE',0,amount)])
        audit(c,uid,'return_release',{'lot_id':lid,'target_lot_id':tid,'qty':qty,'cost':amount,'document':doc,'confirmed_safe':True})
        finish(c)
    except Exception:
        rollback(c);raise
    return {'document':doc,'qty':qty,'released':True}
'''

def patch_backend(s):
    start=s.index('def sale_return(c,p,uid):')
    end=s.index('\ndef ',start+1)
    block=s[start:end]
    block=one(block,"    begin(c)\n    try:",
        """    direct=p.get('return_to_sale') is True
    if direct:
        actor=one(c,'SELECT permissions FROM users WHERE id=? AND active=1',(uid,))
        rights=set(json.loads(actor['permissions'])) if actor else set()
        if not rights.intersection({'rx_verify','stock_adjust'}):
            raise ValueError('إعادة الدواء للبيع تتطلب صلاحية مراجعة الصيدلي')
    disposition='sellable' if direct else 'quarantine'
    begin(c)
    try:""")
    block=one(block,"                lot=one(c,'SELECT * FROM lots WHERE product_id=? AND batch=? AND expiry=? AND status=?',(row['product_id'],a['batch'],a['expiry'],'quarantine'))",
        """                if direct and (not a['expiry'] or a['expiry']<today()):
                    raise ValueError('الدواء منتهي أو مجهول الصلاحية؛ سجل المرتجع في العزل')
                lot=one(c,'SELECT * FROM lots WHERE product_id=? AND batch=? AND expiry=? AND status=?',(row['product_id'],a['batch'],a['expiry'],disposition))""")
    block=one(block,"(row['product_id'],a['batch'],a['expiry'],'quarantine',take,cost*1000//take)",
              "(row['product_id'],a['batch'],a['expiry'],disposition,take,cost*1000//take)")
    block=one(block,"lid,take,'return_quarantine',f'SRET-{rid}'","lid,take,'return_sellable' if direct else 'return_quarantine',f'SRET-{rid}'")
    block=one(block,"('INVENTORY_QUARANTINE',returned_cost,0)","('INVENTORY' if direct else 'INVENTORY_QUARANTINE',returned_cost,0)")
    block=one(block,"'quarantine':True","'quarantine':not direct")
    block=one(block,"'quarantined':True","'quarantined':not direct")
    s=s[:start]+block+s[end:]
    s=one(s,"def stock_adjust(c,p,uid):",RELEASE+"\ndef stock_adjust(c,p,uid):")
    return one(s,"'/api/v1/stock-adjust':('stock_adjust',lambda:stock_adjust(c,data,u['id'])),",
               "'/api/v1/return-release':('stock_adjust',lambda:nova_release_return_lot(c,data,u['id'])),\n                    '/api/v1/stock-adjust':('stock_adjust',lambda:stock_adjust(c,data,u['id'])),")

def patch_ui(s):
    start=s.index('function returnModal(id)')
    end=s.index('\n',s.index('async function saveReturn(',start))
    block=s[start:end]
    block=one(block,'الأدوية المرتجعة تُحوّل تلقائياً إلى مخزون عزل، ولا تعود متاحة للبيع بدون تقييم صيدلي.',
        'أعد الدواء للبيع فقط بعد التأكد من سلامته وصلاحيته وظروف حفظه.')
    block=one(block,'<button class="btn section" onclick="saveReturn(${id})">تسجيل المرتجع</button>',
        '${(can("rx_verify")||can("stock_adjust"))?~<button class="btn section" onclick="saveReturn(${id},true)">تسجيل المرتجع وإعادته للبيع (تم الفحص)</button>~:""}<button class="btn outline section" onclick="saveReturn(${id},false)">تسجيل المرتجع في العزل</button>'.replace('~',chr(96)))
    block=one(block,'async function saveReturn(saleid)','async function saveReturn(saleid,direct=false)')
    block=one(block,"sale_id:saleid,items:","sale_id:saleid,return_to_sale:direct===true,items:")
    block=one(block,"+' · مخزون معزول'","+(r.quarantined?' · مخزون معزول':' · عاد للبيع')")
    return s[:start]+block+s[end:]

def patch_inventory(s):
    # Add explicit disposition to the existing balance row, only for quarantine.
    a="safe(r.cost)"  # use the actual cost rendering anchor below
    s=one(s,"moneySafe(r.cost)+'</td><td>'+(typeof can", "moneySafe(r.cost)+'</td><td>'+(r.l.status==='quarantine'?'عزل':'للبيع')+'</td><td>'+(r.l.status==='quarantine'&&r.qty>0&&!r.expired&&typeof can==='function'&&can('stock_adjust')?'<button class=\"btn outline\" onclick=\"novaReleaseReturn('+Number(r.l.id)+')\">إعادة للبيع بعد الفحص</button> ' :'')+(typeof can")
    s=one(s,"['الصنف','التشغيلة','الصلاحية','الرصيد','التكلفة','إجراء']","['الصنف','التشغيلة','الصلاحية','الرصيد','التكلفة','الحالة','إجراء']")
    return one(s,"  window.novaInventoryAdjust=function(pid,lid){",
        """  window.novaReleaseReturn=async function(lid){
    if(!can('stock_adjust'))return;
    if(!confirm('هل تم فحص كامل الكمية والتأكد من سلامتها وصلاحيتها وظروف حفظها؟ ستُنقل الكمية فقط دون استرجاع مالي جديد.'))return;
    try{await api('return-release',{lot_id:lid,confirmed_safe:true});await refresh();redraw();toast('تم نقل المرتجع الصالح للبيع دون تكرار الكمية')}
    catch(e){toast(e.message,true)}
  };
  window.novaInventoryAdjust=function(pid,lid){""")

def apply(root):
    root=Path(root)
    paths={'pharmacy/app.py':patch_backend,'pharmacy/static/app.js':patch_ui,
           'pharmacy/static/nova_inventory_dashboard.js':patch_inventory}
    changed={}
    for name,patch in paths.items():
        path=root/name
        changed[path]=patch(path.read_text(encoding='utf-8'))
        if path.suffix=='.py':ast.parse(changed[path])
    for path,value in changed.items():path.write_text(value,encoding='utf-8')
    print('NOVA_RETURN_DISPOSITION_AND_RELEASE_APPLIED')

if __name__=='__main__':apply(Path(__file__).resolve().parents[2])
