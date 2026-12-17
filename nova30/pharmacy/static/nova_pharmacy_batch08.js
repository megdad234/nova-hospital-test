'use strict';
/* NOVA Batch08 — additive pharmacy improvements.
   Preserves the existing purchase screen, pay flows, imports and receipts.
   No browser-local database. Every draft is stored on the central server. */

(function(){
  const toMoney=n=>Number.isFinite(Number(n))?fmt(Math.round(Number(n))):'0';
  const textSafe=x=>esc(String(x??''));
  const maxMargin=1000;
  if(!Number.isFinite(Number(state.novaPurchaseMarkup)))state.novaPurchaseMarkup=0;

  window.novaPurchaseSuggestedPrice=function(row){
    if(row.nova_manual_sale_price===true&&Number.isSafeInteger(Number(row.nova_sale_price))&&Number(row.nova_sale_price)>0){
      return Number(row.nova_sale_price);
    }
    const pk=skuPack(row.package_id);
    const qty=Math.max(1,Number(row.qty)||1);
    const bonus=Math.max(0,Number(row.bonus)||0);
    const discount=Math.max(0,Number(row.discount)||0);
    const original=Math.max(0,Number(row.unit_cost)||0);
    // Estimate average acquisition cost per package, factoring in free bonus/discount.
    const avgCost=Math.max(0,(qty*original-discount)/(qty+bonus));
    const percent=Math.min(maxMargin,Math.max(0,Number(state.novaPurchaseMarkup)||0));
    let price=Math.round(avgCost*(1+percent/100));
    if(price<=0&&pk&&Number(pk.sale_price)>0)price=Number(pk.sale_price);
    return Math.max(0,price);
  };
  window.novaPurchasePricePayload=function(rows){
    return rows.map((row,i)=>{
      const price=novaPurchaseSuggestedPrice(row);
      if(!Number.isSafeInteger(price)||price<1){
        throw Error('سعر البيع غير محدد للصنف رقم '+(i+1)+'؛ أدخل سعر الشراء أو سعر البيع قبل الحفظ');
      }
      return {package_id:Number(row.package_id),price};
    });
  };
  window.novaManualPurchasePrice=function(index,value){
    const row=state.purchaseRows[index];if(!row)return;
    const p=Number(value);
    if(!Number.isSafeInteger(p)||p<=0){toast('أدخل سعر بيع صحيح أكبر من صفر',true);return;}
    row.nova_manual_sale_price=true;row.nova_sale_price=p;
  };
  window.novaSetPurchaseMarkup=function(value){
    const number=Number(value);
    if(!Number.isFinite(number)||number<0||number>maxMargin){
      toast('النسبة يجب أن تكون بين 0 و1000%',true);return;
    }
    state.novaPurchaseMarkup=number;
    // Explicit "apply to all" action resets per-line overrides, then user may edit a line.
    for(const item of state.purchaseRows)item.nova_manual_sale_price=false;
    redraw();
  };

  const originalNav=nav;
  nav=function(page){
    originalNav(page);
    if(page==='purchase')novaEnhancePurchase();
    if(page==='pos')novaFixPosScreen();
    if(page==='reports')novaLoadPharmacyReport();
  };

  function novaEnhancePurchase(){
    const header=document.querySelector('.madar-buy-header');
    if(!header)return;
    const controls=document.createElement('div');
    controls.className='nova-purchase-controls';
    controls.innerHTML=
      '<label class="field">نسبة الزيادة على تكلفة الشراء (%)'+
      '<input type="number" id="nova-purchase-markup" min="0" max="1000" step="0.5" value="'+
        textSafe(state.novaPurchaseMarkup)+'"></label>'+
      '<button type="button" class="btn outline small" id="nova-apply-markup">تطبيق النسبة على كل الأصناف</button>'+
      '<button type="button" class="btn outline small" id="nova-save-purchase-draft">حفظ كمسودة</button>'+
      '<button type="button" class="btn outline small" id="nova-open-purchase-drafts">المسودات المحفوظة</button>';
    header.insertAdjacentElement('afterend',controls);
    const marginInput=$('nova-purchase-markup');
    marginInput.onchange=()=>{
      const margin=Number(marginInput.value);
      if(!Number.isFinite(margin)||margin<0||margin>maxMargin){toast('نسبة غير صحيحة',true);return;}
      state.novaPurchaseMarkup=margin;
      // Keep manually edited prices until "تطبيق النسبة" is explicitly pressed.
      novaSyncPriceInputs();
    };
    $('nova-apply-markup').onclick=()=>novaSetPurchaseMarkup(marginInput.value);
    $('nova-save-purchase-draft').onclick=novaSavePurchaseDraft;
    $('nova-open-purchase-drafts').onclick=novaShowPurchaseDrafts;
    const rows=document.querySelectorAll('.madar-buy-line[data-buy-line]');
    rows.forEach(line=>{
      const index=Number(line.dataset.buyLine),row=state.purchaseRows[index];
      const container=line.querySelector('.madar-buy-line-fields');
      if(!container||!row)return;
      const field=document.createElement('div');
      field.className='field nova-purchase-price-field';
      field.innerHTML='<label>سعر البيع (ج.س) — قابل للتعديل</label>'+
        '<input type="number" min="1" step="1" data-nova-purchase-price="'+index+
        '" value="'+textSafe(novaPurchaseSuggestedPrice(row))+'">'+
        '<small class="muted">يُحفظ مع الفاتورة ويظهر في البيع</small>';
      container.appendChild(field);
      field.querySelector('input').addEventListener('change',event=>novaManualPurchasePrice(index,event.target.value));
    });
  }
  function novaSyncPriceInputs(){
    document.querySelectorAll('[data-nova-purchase-price]').forEach(el=>{
      const item=state.purchaseRows[Number(el.dataset.novaPurchasePrice)];
      if(item&&!item.nova_manual_sale_price)el.value=String(novaPurchaseSuggestedPrice(item));
    });
  }
  function novaDraftFields(){
    return {
      items:state.purchaseRows.map(r=>({...r})),
      supplier_id:Number(v('buy-supplier')||state.purchaseSupplier||0),
      invoice_ref:state.purchaseRef||'',
      invoice_date:state.purchaseDate||today(),
      note:state.purchaseNote||'',payment_method:state.purchasePay||'credit',
      paid:state.purchasePaid||'',bank_ref:state.purchaseBankRef||'',
      partial:Boolean(state.madarPartialPurchase),
      markup:state.novaPurchaseMarkup
    };
  }
  async function novaSavePurchaseDraft(){
    try{
      if(!state.purchaseRows.length)throw Error('أضف صنفاً واحداً على الأقل قبل حفظ المسودة');
      const label=prompt('اسم مسودة المشتريات','مسودة فاتورة مشتريات');
      if(label===null)return;
      await api('nova-purchase-draft-save',{label,draft:novaDraftFields()});
      toast('تم حفظ مسودة المشتريات على السيرفر، دون زيادة المخزون أو تسجيل مديونية');
    }catch(e){toast(e.message,true)}
  }
  async function novaShowPurchaseDrafts(){
    try{
      const drafts=await api('nova-purchase-drafts');
      modal('مسودات المشتريات المحفوظة',
        '<div class="nova-drafts-list">'+
        (drafts.length?drafts.map(d=>'<div class="nova-draft-item"><b>'+textSafe(d.label)+'</b><small>'+
          textSafe(d.updated_at)+'</small><button class="btn small" data-nova-draft-restore="'+d.id+
          '">استرجاع</button><button class="btn outline small" data-nova-draft-delete="'+d.id+
          '">حذف</button></div>').join(''):'لا توجد مسودات مشتريات محفوظة')+'</div>');
      document.querySelectorAll('[data-nova-draft-restore]').forEach(btn=>btn.onclick=()=>{
        const d=drafts.find(x=>x.id===Number(btn.dataset.novaDraftRestore));if(!d)return;
        if(state.purchaseRows.length&&!confirm('استرجاع المسودة سيستبدل بنود الفاتورة الحالية. هل تتابع؟'))return;
        const src=d.draft;
        state.purchaseRows=(src.items||[]).map(x=>({...x}));
        state.purchaseSupplier=String(src.supplier_id||'');
        state.purchaseRef=src.invoice_ref||'';state.purchaseDate=src.invoice_date||today();
        state.purchaseNote=src.note||'';state.purchasePay=src.payment_method||'credit';
        state.purchasePaid=src.paid??'';state.purchaseBankRef=src.bank_ref||'';
        state.madarPartialPurchase=!!src.partial;
        state.madarShowPurchaseDetails=!!(src.invoice_ref||src.note);
        state.novaPurchaseMarkup=Number(src.markup)||0;
        closeModal();nav('purchase');toast('تم استرجاع المسودة للمراجعة قبل الحفظ');
      });
      document.querySelectorAll('[data-nova-draft-delete]').forEach(btn=>btn.onclick=async()=>{
        if(!confirm('حذف المسودة المحفوظة دون أي تأثير على فواتير المشتريات؟'))return;
        try{
          await api('nova-purchase-draft-delete',{draft_id:Number(btn.dataset.novaDraftDelete)});
          await novaShowPurchaseDrafts();
        }catch(e){toast(e.message,true)}
      });
    }catch(e){toast(e.message,true)}
  }

  // This layer must show *why* stocked medication is not saleable. Do not hide
  // a stocked product merely because its price has not yet been entered.
  filterCards=function(){
    const holder=$('sale-tiles');if(!holder)return;
    const input=String(v('pos-scan')||'').trim().toLocaleLowerCase();
    const matched=state.products.filter(product=>{
      if(!product.active||Number(product.available)<=0)return false;
      const hay=[product.name,product.generic_name,product.sku,product.strength,product.manufacturer,
        ...product.packages.map(x=>x.barcode||'')].join(' ').toLocaleLowerCase();
      return !input||hay.includes(input);
    });
    const tiles=matched.slice(0,55).flatMap(product=>
      product.packages.map(pk=>{
        if(Number(pk.factor)>Number(product.available))return '';
        if(Number(pk.sale_price)<=0){
          return '<div class="product-card nova-not-priced"><span class="tag warn">بانتظار تحديد سعر البيع</span><b>'+
            textSafe(product.name)+' · '+textSafe(pk.unit_name)+'</b><small>الرصيد '+
            textSafe(product.available)+' '+textSafe(product.base_uom)+
            ' — الصنف مسجل بالمخزون</small></div>';
        }
        return pkgTile(product,pk);
      })
    ).filter(Boolean).slice(0,70);
    holder.innerHTML=tiles.join('')||
      '<div class="empty">'+(matched.length?'عبوات الصنف لا تتناسب مع الرصيد المتاح؛ راجع وحدات التعبئة.':
        input?'الصنف غير موجود برصيد صالح للبيع؛ راجع الدليل والمخزون.':'لا يوجد مخزون صالح للبيع حالياً.')+'</div>';
  };
  function novaFixPosScreen(){
    filterCards();
    const cart=$('content')?.querySelector('.sale-cart-list');if(!cart)return;
    const choose=cart.closest('.panel');
    if(!choose)return;
    if(!state.saleRows.length){
      const note=document.createElement('div');
      note.className='nova-payment-placeholder';
      note.innerHTML='<b>طرق الدفع المتاحة</b> <span>كاش · بنكك / تحويل بنكي · مختلط · آجل</span>'+
        '<small>أضف دواءً للسلة لتفعيل اختيار طريقة الدفع وإصدار الفاتورة.</small>';
      cart.insertAdjacentElement('afterend',note);
      for(const el of choose.querySelectorAll('.help.section')){
        if(el.textContent.includes('تغطية 100%'))el.textContent='السلة فارغة؛ أضف دواءً من البحث أو الباركود.';
      }
    }
    // Batch05 hold controls must be visible; no changes to the saved server drafts.
    const holdbar=$('content')?.querySelector('.nova-holdbar');
    if(holdbar)holdbar.setAttribute('aria-label','تعليق الفواتير واسترجاعها');
  }

  function novaExpiryItems(){
    const out=[],stamp=today();
    const start=new Date(stamp+'T00:00:00');
    for(const p of state.products||[])for(const l of p.lots||[]){
      if(l.status!=='sellable'||Number(l.qty_base)<=0||!l.expiry)continue;
      const expiry=new Date(l.expiry+'T00:00:00');
      const days=Math.round((expiry-start)/86400000);
      if(Number.isFinite(days)){
        out.push({name:p.name,batch:l.batch,qty:l.qty_base,unit:p.base_uom,expiry:l.expiry,days});
      }
    }
    return out.sort((a,b)=>a.days-b.days);
  }
  const originalDashboard=dashboard;
  dashboard=function(){
    const items=novaExpiryItems();
    const cards=[
      ['منتهية الصلاحية',items.filter(x=>x.days<0).length,'expired'],
      ['تنتهي خلال 7 أيام',items.filter(x=>x.days>=0&&x.days<=7).length,'7'],
      ['تنتهي خلال 30 يوماً',items.filter(x=>x.days>=0&&x.days<=30).length,'30'],
      ['تنتهي خلال 90 يوماً',items.filter(x=>x.days>=0&&x.days<=90).length,'90']
    ];
    const unpriced=state.products.filter(p=>p.active&&Number(p.available)>0&&p.packages.some(pk=>Number(pk.sale_price)<=0)).length;
    const fix=unpriced&&can('prices')?
      '<div class="panel nova-old-prices"><b>'+unpriced+' صنف بالمخزون من فواتير قديمة يحتاج سعر بيع.</b> '+
      '<button class="btn outline small" onclick="novaRepriceUnpriced()">تسعير الأصناف القديمة دفعة واحدة</button></div>':'';
    return originalDashboard()+fix+
      '<div class="panel nova-expiry-panel"><div class="panel-head"><h2>متابعة صلاحية الأدوية</h2>'+
      '<span class="muted">من أرصدة التشغيلات المستلمة</span></div><div class="nova-expiry-grid">'+
      cards.map(([label,count,kind])=>'<button class="nova-expiry-tile" type="button" onclick="novaShowExpiry(\''+
        kind+'\')"><strong>'+count+'</strong><span>'+label+'</span></button>').join('')+
      '</div><p class="muted-note">كل مربع يفتح قائمة الأدوية والتشغيلات والكميات. الأصناف المنتهية لا تُتاح للبيع.</p></div>';
  };
  window.novaRepriceUnpriced=async function(){
    try{
      const chosen=prompt('نسبة الزيادة للأدوية القديمة غير المسعّرة (%)',
                          String(state.novaPurchaseMarkup||0));
      if(chosen===null)return;
      const pct=Number(chosen);
      if(!Number.isFinite(pct)||pct<0||pct>1000)throw Error('نسبة غير صحيحة');
      const preview=await api('nova-reprice-unpriced',{markup_percent:pct,preview:true});
      if(!preview.count)return toast('لا توجد أصناف قديمة قابلة للتسعير من فواتير الشراء');
      const sample=(preview.sample||[]).slice(0,5)
        .map(x=>x.name+': '+fmt(x.price)).join('\n');
      if(!confirm('سيتم تسعير '+preview.count+' عبوة غير مسعّرة فقط.\n'+
                  'النسبة: '+pct+'% — المعاينة:\n'+sample+
                  '\n\nلن تتغير الأسعار المسجلة سابقاً ولا الفواتير القديمة. اعتماد؟'))return;
      const result=await api('nova-reprice-unpriced',{markup_percent:pct,preview:false});
      await refresh();nav('dashboard');
      toast('تم تسعير '+result.updated+' عبوة قديمة من آخر تكلفتها المسجلة');
    }catch(e){toast(e.message,true)}
  };
  window.novaShowExpiry=function(kind){
    const records=novaExpiryItems().filter(x=>kind==='expired'?x.days<0: x.days>=0&&x.days<=Number(kind));
    modal('تنبيهات الصلاحية — '+(kind==='expired'?'منتهية':kind+' يوم'),
      table(['الصنف','التشغيلة','تاريخ الصلاحية','الرصيد','المتبقي'],
        records.map(x=>'<tr><td>'+textSafe(x.name)+'</td><td>'+textSafe(x.batch.startsWith('UNRECORDED-')?'غير مدخل':x.batch)+
          '</td><td>'+textSafe(x.expiry)+'</td><td>'+textSafe(x.qty)+' '+textSafe(x.unit)+'</td><td>'+
          (x.days<0?'منتهي منذ '+Math.abs(x.days)+' يوم':x.days+' يوم')+'</td></tr>'))+
      '<div class="help section">تُحسب التنبيهات من المخزون الفعلي ولا تحذف التشغيلات أو تغير رصيدها.</div>');
  };

  const oldReports=reports;
  reports=function(){
    const first=today().slice(0,8)+'01';
    return '<section id="nova-business-report" class="panel nova-business-report">'+
      '<div class="panel-head"><div><h2>التقرير الشامل للمبيعات والمشتريات والأرباح</h2>'+
      '<p class="muted-note">تقرير مالي للفترة المختارة — المصروفات المسجلة فقط</p></div></div>'+
      '<div class="nova-business-tools">'+
      '<label>من تاريخ <input type="date" id="nova-report-from" value="'+first+'"></label>'+
      '<label>إلى تاريخ <input type="date" id="nova-report-to" value="'+today()+'"></label>'+
      '<button class="btn" onclick="novaLoadPharmacyReport()">عرض التقرير</button>'+
      '<button class="btn outline" onclick="novaPrintBusinessReport()">طباعة / PDF</button>'+
      '<button class="btn outline" onclick="novaExportBusinessCsv()">Excel (CSV)</button>'+
      '</div><div id="nova-business-data" class="nova-business-data">اختر الفترة واضغط عرض التقرير</div></section>'+
      oldReports();
  };
  let lastReport=null;
  window.novaLoadPharmacyReport=async function(){
    const dest=$('nova-business-data');if(!dest)return;
    try{
      const a=v('nova-report-from'),b=v('nova-report-to');
      if(!a||!b||a>b)throw Error('اختر فترة صحيحة');
      dest.textContent='جارٍ تحميل التقرير من السيرفر...';
      const report=await api('nova-pharmacy-finance?from='+encodeURIComponent(a)+'&to='+encodeURIComponent(b));
      lastReport=report;
      const sections=[
        ['المشتريات',[
          ['إجمالي المشتريات',report.purchases_gross],
          ['مردود المشتريات',report.purchase_returns],
          ['صافي مشتريات الموردين',report.purchases_net],
          ['المدفوع للموردين خلال الفترة',report.supplier_payments]]],
        ['المبيعات والأرباح',[
          ['إجمالي المبيعات',report.sales_gross],
          ['مردود المبيعات',report.sales_returns],
          ['صافي المبيعات',report.sales_net],
          ['تكلفة البضاعة المباعة',report.sold_cost],
          ['تكلفة البضاعة المرتجعة',report.returned_cost],
          ['صافي تكلفة المبيعات',report.net_cogs],
          ['مجمل الربح',report.gross_profit],
          ['المصروفات المسجلة',report.expenses],
          ['صافي النتيجة التشغيلية',report.operating_result]]],
        ['التحصيلات النقدية والبنكية',[
          ['تحصيلات المرضى كاش',report.patient_cash_collected],
          ['تحصيلات المرضى بنكي',report.patient_bank_collected],
          ['المبالغ المستردة كاش',report.cash_refunds],
          ['المبالغ المستردة بنكي',report.bank_refunds],
          ['صافي كاش المرضى',report.patient_cash_net],
          ['صافي بنكي المرضى',report.patient_bank_net]]]
      ];
      const sectionHTML=sections.map(([heading,items])=>'<div class="nova-report-section"><h3>'+heading+'</h3>'+
        table(['البيان','القيمة (ج.س)'],items.map(([label,amount])=>'<tr><td>'+textSafe(label)+
          '</td><td><b>'+toMoney(amount)+'</b></td></tr>'))+'</div>').join('');
      const pct=report.gross_margin_pct===null?'—':report.gross_margin_pct+'%';
      const exp=report.expenses_by_category||[];
      dest.innerHTML='<div class="nova-report-kpis">'+
        '<div><small>صافي المبيعات</small><b>'+toMoney(report.sales_net)+'</b></div>'+
        '<div><small>مجمل الربح</small><b>'+toMoney(report.gross_profit)+'</b></div>'+
        '<div><small>هامش مجمل الربح</small><b>'+pct+'</b></div>'+
        '<div><small>النتيجة بعد المصروفات</small><b>'+toMoney(report.operating_result)+'</b></div></div>'+
        '<div class="nova-report-sections">'+sectionHTML+'</div>'+
        '<div class="nova-report-section"><h3>تفصيل المصروفات</h3>'+
        table(['البند','عدد الحركات','القيمة'],exp.map(x=>'<tr><td>'+
          textSafe(x.category)+'</td><td>'+textSafe(x.count)+'</td><td>'+
          toMoney(x.amount)+'</td></tr>'))+'</div>'+
        '<p class="muted-note">القيمة الحالية للمخزون الصالح: '+toMoney(report.stock_current_sellable_value)+
        ' ج.س | مخزون منتهي: '+toMoney(report.stock_current_expired_value)+' ج.س</p>'+
        '<div class="nova-report-notes">'+(report.notes||[]).map(x=>'<p>'+textSafe(x)+'</p>').join('')+'</div>';
    }catch(e){lastReport=null;dest.textContent='تعذر تحميل التقرير: '+e.message;toast(e.message,true)}
  };
  window.novaPrintBusinessReport=function(){
    if(!lastReport)return toast('اعرض التقرير أولاً',true);
    document.body.classList.add('nova-print-business');
    const cleanup=()=>document.body.classList.remove('nova-print-business');
    window.addEventListener('afterprint',cleanup,{once:true});
    window.print();setTimeout(cleanup,12000);
  };
  window.novaExportBusinessCsv=function(){
    if(!lastReport)return toast('اعرض التقرير أولاً',true);
    const r=lastReport,rows=[['البيان','القيمة بالجنيه السوداني'],
      ['من تاريخ',r.from],['إلى تاريخ',r.to],
      ...[['المشتريات',r.purchases_gross],['مردود المشتريات',r.purchase_returns],
         ['صافي المشتريات',r.purchases_net],['المدفوع للموردين',r.supplier_payments],
         ['إجمالي المبيعات',r.sales_gross],['مردود المبيعات',r.sales_returns],
         ['صافي المبيعات',r.sales_net],['تكلفة البضاعة المباعة',r.sold_cost],
         ['تكلفة البضاعة المرتجعة',r.returned_cost],['صافي تكلفة المبيعات',r.net_cogs],
         ['مجمل الربح',r.gross_profit],['المصروفات',r.expenses],
         ['النتيجة التشغيلية',r.operating_result],
         ['صافي تحصيل المرضى كاش',r.patient_cash_net],
         ['صافي تحصيل المرضى بنك',r.patient_bank_net],
         ['القيمة الحالية للمخزون الصالح',r.stock_current_sellable_value]].map(x=>x),
      ['تصنيف المصروف','القيمة']];
    for(const item of r.expenses_by_category||[])rows.push([item.category,item.amount]);
    const csv='\ufeff'+rows.map(row=>row.map(v=>{
      let text=String(v??'');
      if(/^[=+\-@\t\r]/.test(text)&&!/^-[0-9]+$/.test(text))text="'"+text;
      return '"'+text.replace(/"/g,'""')+'"';
    }).join(',')).join('\r\n');
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download='NOVA_Pharmacy_Statement_'+r.from+'_'+r.to+'.csv';
    document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2500);
  };
})();


/* NOVA Batch09: compact POS + reliable held-invoice dialog.
   Adds no new POS database or divergent business logic. */
'use strict';
(function(){
  const safe=x=>esc(String(x??''));
  function holdBarStatus(n){
    const bar=document.querySelector('.salearea>.nova-holdbar');
    if(!bar)return;
    bar.classList.add('nova-holdbar-compact');
    let el=bar.querySelector('.nova-held-count');
    if(!el){el=document.createElement('span');el.className='nova-held-count';bar.appendChild(el)}
    el.textContent=n===undefined?'':n+' فاتورة معلقة';
    const inline=bar.querySelector('#nova-holdlist');
    if(inline)inline.hidden=true;
  }
  async function held(){
    const list=await api('held-sales');
    if(!Array.isArray(list))throw Error('تعذر تحميل قائمة الفواتير المعلقة');
    return list;
  }
  async function refreshHoldCount(){
    try{holdBarStatus((await held()).length)}
    catch(e){holdBarStatus();toast('تعذر تحديث عدد الفواتير المعلقة: '+e.message,true)}
  }
  window.novaShowHeld=async function(){
    try{
      const records=await held();
      holdBarStatus(records.length);
      const rows=records.map(x=>
        '<div class="nova-hold-entry"><div><strong>'+safe(x.label)+'</strong>'+
        '<small>عدد الأصناف: '+safe(x.item_count)+' · '+safe(x.updated_at)+'</small></div>'+
        '<div class="actions"><button class="btn" type="button" data-resume-held="'+Number(x.id)+'">استرجاع للسلة</button>'+
        '<button class="btn outline" type="button" data-delete-held="'+Number(x.id)+'">حذف</button></div></div>').join('');
      modal('الفواتير المعلقة',records.length?rows:
        '<div class="help">لا توجد فواتير معلقة في حساب الموظف الحالي. الفواتير المعلقة محفوظة على السيرفر، ولا تُنقل تلقائياً بين حسابات الموظفين.</div>');
      document.querySelectorAll('[data-resume-held]').forEach(btn=>btn.onclick=()=>novaResumeHeld(Number(btn.dataset.resumeHeld)));
      document.querySelectorAll('[data-delete-held]').forEach(btn=>btn.onclick=()=>novaRemoveHeld(Number(btn.dataset.deleteHeld)));
    }catch(e){toast('فشل عرض الفواتير المعلقة: '+e.message,true)}
  };
  let resumedHeldId=null;
  let checkoutPending=false;
  let holdPending=false;
  let resumePending=false;
  async function saveCurrentAsHeld(label){
    const items=state.saleRows.map(r=>({package_id:Number(r.package_id),qty:Number(r.qty)}));
    if(!items.length)return null;
    const result=await api('hold-sale',{
      label,items,partner_id:state.customerId||null,
      authority_id:state.authorityId||null,coverage:state.coverage||0,
      pay_mode:state.payMode,insurance_contract_id:state.insuranceContractId||null
    });
    if(!result?.held_id)throw Error('لم يؤكد السيرفر حفظ الفاتورة المعلقة');
    return Number(result.held_id);
  }
  window.novaHoldNow=async function(){
    if(holdPending||resumePending||checkoutPending)return;
    if(!state.saleRows.length){toast('أضف دواءً للسلة قبل التعليق',true);return}
    const label=prompt('اسم الفاتورة المعلقة','فاتورة معلقة');
    if(label===null)return;
    holdPending=true;
    try{
      const id=await saveCurrentAsHeld(label);
      state.saleRows=[];resumedHeldId=null;state.idempotency=token();
      state.customerId='';state.authorityId='';state.insuranceContractId='';state.coverage=0;
      state.novaInsuredMember=null;state.novaInsuranceVerified=false;
      nav('pos');
      toast('تم تعليق الفاتورة وحفظها برقم '+id+' دون خصم المخزون');
      await novaShowHeld();
    }catch(e){toast('تعذر تعليق الفاتورة: '+e.message,true)}finally{holdPending=false}
  };
  window.novaResumeHeld=async function(id){
    if(resumePending||holdPending||checkoutPending)return;
    resumePending=true;
    try{
      const row=(await held()).find(r=>Number(r.id)===Number(id));
      if(!row||!Array.isArray(row.cart?.items)||!row.cart.items.length)throw Error('الفاتورة غير موجودة أو بلا أصناف');
      const products=row.cart.items.map(r=>({package_id:Number(r.package_id),qty:Number(r.qty)}));
      const bad=products.find(p=>!Number.isSafeInteger(p.package_id)||!Number.isSafeInteger(p.qty)||p.qty<1);
      if(bad)throw Error('محتوى فاتورة معلقة غير صالح');
      if(state.saleRows.length){
        if(!confirm('سيتم تعليق الفاتورة المفتوحة تلقائياً ثم استرجاع الفاتورة المختارة. متابعة؟'))return;
        const saved=await saveCurrentAsHeld('فاتورة معلقة تلقائياً قبل استرجاع #'+id);
        if(!saved)throw Error('تعذر حفظ الفاتورة المفتوحة');
      }
      // A held cart is not proof of current insurance eligibility: reselect and verify the beneficiary.
      state.novaInsuredMember=null;state.novaInsuranceVerified=false;
      state.saleRows=products;
      state.customerId=row.cart.partner_id||'';
      state.authorityId=row.cart.authority_id||'';
      state.coverage=Number(row.cart.coverage||0);
      state.insuranceContractId=String(row.cart.insurance_contract_id||'');
      state.payMode=['cash','bank','mixed','credit'].includes(row.cart.pay_mode)?row.cart.pay_mode:'cash';
      state.idempotency=token();
      resumedHeldId=Number(id);
      closeModal();nav('pos');
      toast('تم استرجاع '+products.length+' صنف. راجع الأسعار والرصيد قبل تأكيد البيع.');
      const basket=document.querySelector('.salearea .sale-cart-list');
      if(basket)basket.setAttribute('aria-label','السلة المسترجعة: '+row.label);
    }catch(e){toast('فشل استرجاع الفاتورة: '+e.message,true)}finally{resumePending=false}
  };
  // Keep the original checkout, insurance validations, and invoice printing.
  // Only act after its idempotency token confirms the server accepted the sale.
  const confirmSaleBeforeHeldCleanup=confirmSale;
  confirmSale=async function(){
    if(checkoutPending||holdPending||resumePending)return;
    checkoutPending=true;
    const before=state.idempotency;
    const heldId=resumedHeldId;
    try{
      await confirmSaleBeforeHeldCleanup();
      if(before!==state.idempotency){
        state.saleRows=[];
        resumedHeldId=null;
        if(heldId!==null){
          try{
            const removed=await api('held-sale-delete',{held_id:heldId});
            if(!removed?.deleted)throw Error('لم يؤكد السيرفر حذف المعلقة');
          }catch(e){
            toast('تم البيع بنجاح لكن تعذر إزالة الفاتورة من المعلقات: '+e.message,true);
          }
        }
        nav('pos');
      }
    }finally{checkoutPending=false}
  };
  window.novaRemoveHeld=async function(id){
    if(checkoutPending||holdPending||resumePending)return;
    if(Number(id)===resumedHeldId){toast('هذه الفاتورة مفتوحة حالياً؛ أكمل البيع أو علّق السلة قبل حذفها',true);return}
    if(!confirm('حذف الفاتورة المعلقة من السيرفر؟ لن تُخصم أي كمية من المخزون.'))return;
    try{const result=await api('held-sale-delete',{held_id:Number(id)});
      if(!result?.deleted)throw Error('لم يؤكد السيرفر الحذف');
      toast('تم حذف الفاتورة المعلقة');await novaShowHeld();
    }catch(e){toast('تعذر الحذف: '+e.message,true)}
  };
  // Hook the existing nav, without replacing the existing POS/payment logic.
  const previousNav=nav;
  nav=function(page){
    previousNav(page);
    if(page==='pos'){
      const area=document.querySelector('.salearea');
      if(area){
        area.querySelectorAll(':scope > .panel').forEach((panel,i)=>panel.classList.add(i===0?'nova-pos-search':'nova-pos-checkout'));
        holdBarStatus();
        refreshHoldCount();
        // Keep the sale basket usable on short screens and assist keyboard/barcode users.
        const basket=area.querySelector('.sale-cart-list');
        if(basket){
          basket.setAttribute('role','region');
          basket.setAttribute('aria-label','أصناف فاتورة البيع — قائمة قابلة للتمرير');
          basket.setAttribute('tabindex','0');
        }
        const scan=area.querySelector('#pos-scan');
        if(scan){
          scan.setAttribute('autocomplete','off');
          scan.setAttribute('aria-label','البحث عن الدواء بالاسم أو الباركود');
        }
      }
    }
  };
})();


/* NOVA_BATCH11_UNIFIED */
/* NOVA UNIFIED THERMAL ENGINE — used identically by Pharmacy and Hospital.
   Self-contained print document prevents all main-app @page / A4 / dashboard rules
   from leaking into 80mm receipts. Real printer remains user-selected by browser. */
function novaUnifiedThermalPrint(markup, requestedPaper) {
  const paper=requestedPaper==='thermal58'?'thermal58':'thermal80';
  const mm=paper==='thermal58'?58:80;
  const contentMM=paper==='thermal58'?48:72;
  const padMM=paper==='thermal58'?5:4;
  let frame=document.getElementById('nova-unified-thermal-frame');
  if(frame)frame.remove();
  frame=document.createElement('iframe');
  frame.id='nova-unified-thermal-frame';
  frame.title='NOVA thermal '+mm+'mm';
  frame.setAttribute('aria-hidden','true');
  // Offscreen but with a real viewport: 1px iframes have caused truncated
  // measurements and non-deterministic CSS pagination in print previews.
  frame.style.cssText='position:fixed;left:-15000px;top:0;width:100mm;height:550px;border:0;opacity:0;pointer-events:none';
  const css=[
    '*{box-sizing:border-box}',
    'html{padding:0!important;margin:0!important;background:white!important;overflow:visible!important}',
    'body{width:'+mm+'mm!important;max-width:'+mm+'mm!important;min-width:'+mm+'mm!important;margin:0!important;padding:'+padMM+'mm!important;color:#101010!important;background:white!important;direction:rtl;font:10pt/1.5 Tahoma,Arial,sans-serif!important;overflow:visible!important}',
    '#printable,.thermal-receipt,.nova-thermal,.nova-thermal-v2{width:'+contentMM+'mm!important;max-width:'+contentMM+'mm!important;min-width:0!important;margin:0!important;padding:0!important;border:0!important;box-shadow:none!important;font:inherit!important;line-height:1.5!important;color:#101010!important;direction:rtl!important;overflow:visible!important}',
    'h1,h2,h3,p{margin-top:0}',
    '.receipt-center,.nova-receipt-head{text-align:center}',
    '.receipt-center h2,.nova-receipt-head h2{font-size:17pt!important;font-weight:800!important;line-height:1.3!important;margin:0 0 1mm!important}',
    '.receipt-center p,.nova-receipt-head p{font-size:10pt;margin:1mm 0}',
    '.receipt-divider{border:0;border-bottom:1px dashed #444;margin:2.5mm 0}',
    '.receipt-line{padding:1.4mm 0;border-bottom:1px dotted #bbb;break-inside:avoid}',
    '.receipt-line-name{font-weight:700;overflow-wrap:anywhere}',
    '.receipt-line-nums,.receipt-sum{display:flex;justify-content:space-between;align-items:baseline;gap:3mm;break-inside:avoid}',
    '.receipt-grand{font-size:12pt;font-weight:800;border-top:1px solid #777;margin-top:1mm;padding-top:1.5mm;break-inside:avoid}',
    '.nova-receipt-divider{border-top:1px dashed #444;margin:2.5mm 0}',
    '.nova-receipt-row{display:flex;justify-content:space-between;align-items:baseline;gap:3mm;padding:1.2mm 0;break-inside:avoid}',
    '.nova-receipt-row span{flex:0 1 auto}',
    '.nova-receipt-row strong{flex:0 1 auto;text-align:left;overflow-wrap:anywhere}',
    '.nova-receipt-ltr,bdi[dir=ltr],[dir=ltr]{direction:ltr!important;unicode-bidi:isolate;font-variant-numeric:tabular-nums}',
    '.nova-receipt-service-title{font-weight:800;margin-bottom:1mm}',
    '.nova-receipt-service{display:flex;justify-content:space-between;align-items:baseline;gap:2mm;padding:1mm 0;border-bottom:1px dotted #aaa;break-inside:avoid}',
    '.nova-receipt-service span:first-child{flex:1;min-width:0}',
    '.nova-receipt-service span:last-child{flex:0 0 auto;font-weight:700}',
    '.nova-receipt-total{font-size:12pt;font-weight:800;border-top:1px solid #777;border-bottom:1px solid #777;padding:1mm 0;margin:1mm 0;break-inside:avoid}',
    '.nova-receipt-foot{display:flex;flex-direction:column;align-items:center;gap:1mm;text-align:center;font-size:9pt;margin-top:2mm}',
    'table{width:100%;border-collapse:collapse}th,td{font-size:9pt;padding:1mm;overflow-wrap:anywhere;border:1px solid #aaa}',
    '@media print{html,body{margin:0!important;padding-right:'+padMM+'mm!important;padding-left:'+padMM+'mm!important}#printable,.thermal-receipt,.nova-thermal-v2{break-inside:auto}}'
  ].join('\n');
  const source='<!doctype html><html lang="ar" dir="rtl"><head>'+
    '<meta charset="utf-8"><title>NOVA Thermal '+mm+'mm</title><style>'+css+'</style>'+
    '</head><body><main id="nova-ticket">'+markup+'</main></body></html>';
  let ready=false,done=false;
  const cleanup=()=>{if(done)return;done=true;frame.remove()};
  frame.onload=async function(){
    if(ready)return;ready=true;
    try{
      const doc=frame.contentDocument;
      if(!doc)throw Error('المستند الحراري غير متاح');
      if(doc.fonts?.ready)await doc.fonts.ready;
      const ticket=doc.getElementById('nova-ticket');
      if(!ticket||!ticket.textContent.trim())throw Error('الإيصال فارغ');
      // Fit the WHOLE ticket into ONE continuous roll segment. Measure only
      // the actual content; body.scrollHeight includes iframe viewport height.
      const cssHeight=Math.max(ticket.getBoundingClientRect().height,ticket.scrollHeight);
      const measuredMM=cssHeight*25.4/96;
      const length=Math.max(65,Math.ceil(measuredMM+2*padMM+12));
      if(!Number.isFinite(length)||length>1500)throw Error('الإيصال أطول من مقاس الطباعة المدعوم');
      const rule=doc.createElement('style');
      rule.textContent='@page{size:'+mm+'mm '+length+'mm;margin:0}';
      doc.head.appendChild(rule);
      // Driver paper selection still takes precedence if the user chooses A4.
      const win=frame.contentWindow;
      win.addEventListener('afterprint',cleanup,{once:true});
      win.focus();win.print();
      setTimeout(cleanup,120000);
    }catch(err){
      cleanup();
      if(typeof toast==='function')toast('خطأ طباعة الإيصال: '+err.message,true);
      else if(typeof notice==='function')notice('خطأ طباعة الإيصال: '+err.message,true);
    }
  };
  frame.srcdoc=source;
  document.body.appendChild(frame);
}



printReceipt=async function(){
  const printable=document.getElementById('printable');
  if(!printable){toast('لا توجد فاتورة قابلة للطباعة',true);return}
  let paper=window.MADAR_PRINT_PAPER||'thermal80';
  const bridge=typeof nativeBridge==='function'?nativeBridge():null;
  if(bridge){
    try{
      const devices=await bridge.get_devices();
      paper=devices?.settings?.paper||paper;
    }catch(e){/* preserve user printer selection, default 80mm */}
  }
  if(printable.classList.contains('thermal-receipt')&&paper!=='a4'){
    novaUnifiedThermalPrint(printable.outerHTML,paper);
    return;
  }
  // A4 supplier purchase invoice or deliberately chosen A4 sales copy:
  // retain existing print behavior, no global changes to purchase/finance.
  document.body.classList.remove('paper-thermal80','paper-thermal58','paper-a4');
  document.body.classList.add('paper-'+(paper==='a4'?'a4':'thermal80'),'printing-receipt');
  let cleaned=false;
  const clean=()=>{
    if(cleaned)return;cleaned=true;
    document.body.classList.remove('printing-receipt','paper-thermal80','paper-thermal58','paper-a4');
  };
  window.addEventListener('afterprint',clean,{once:true});
  window.print();setTimeout(clean,120000);
};

/* NOVA_BATCH12_INSURANCE_UI */
'use strict';
/* NOVA Batch12 — insurance at the pharmacy counter.
   No change to cash sales, invoice calculation or the original claims engine. */
(function(){
  state.novaInsuredMember=null;
  state.novaInsuranceVerified=false;
  let insuranceSearchRows=[];
  let hospitalSearchRows=[];
  let insuredSearchVersion=0;
  let patientSearchVersion=0;
  let selectedHospitalPatient=null;
  let lastMonthlyStatement=null;
  const safe=value=>esc(String(value??''));
  const escapeCSV=value=>{
    let v=String(value??'');
    if(/^[=+\-@\t\r]/.test(v)&&!/^-[0-9]+$/.test(v))v="'"+v;
    return '"'+v.replace(/"/g,'""')+'"';
  };
  function contractChoice(){
    return (state.insurance||[]).find(x=>String(x.id)===String(state.insuranceContractId));
  }
  function currentInsured(){
    const r=state.novaInsuredMember;
    if(!r)return null;
    if(String(r.contract_id)!==String(state.insuranceContractId)
       ||String(r.authority_id)!==String(state.authorityId)){
      state.novaInsuredMember=null;state.novaInsuranceVerified=false;
      return null;
    }
    return r;
  }
  const oldConfirmSale=confirmSale;
  confirmSale=async function(){
    if(insuranceModeOpen&&!state.authorityId&&!state.insuranceContractId)return toast('اختر جهة التأمين وعقدها أو ارجع إلى البيع المباشر',true);
    if((state.authorityId&&Number(state.coverage)>0) || state.insuranceContractId){
      if(!contractChoice())return toast('اختر عقد التأمين أولاً',true);
      if(!currentInsured())return toast('اختر اسم المستفيد ورقم بطاقته قبل إتمام البيع',true);
      if(state.novaInsuranceVerified!==true)return toast('أكد مراجعة بطاقة المستفيد وأهلية العلاج قبل الحفظ',true);
    }
    const beforeSaleToken=state.idempotency;
    const wasInsured=Boolean(state.authorityId||state.insuranceContractId);
    await oldConfirmSale();
    // The original checkout changes the idempotency token ONLY on success.
    // Never carry a previous patient's card, payer or authorisation to the next sale.
    if(wasInsured&&beforeSaleToken!==state.idempotency){
      state.novaInsuredMember=null;
      state.novaInsuranceVerified=false;
      state.customerId='';
      state.authorityId='';
      state.insuranceContractId='';
      state.coverage=0;
      insuranceModeOpen=false;
      nav('pos');
    }
  };

  let insuranceModeOpen=false;
  function insuredPanel(){
    const area=document.querySelector('.salearea');
    if(!area)return;
    const panel=area.querySelector('.nova-pos-checkout')||area.querySelector('.sale-cart-list')?.closest('.panel');
    if(!panel)return;
    const head=panel.querySelector('.panel-head')||panel.firstElementChild;
    if(!head)return;
    panel.querySelectorAll('.nova-insured-panel,.nova-sale-mode-switch').forEach(el=>el.remove());
    const mode=document.createElement('div');
    mode.className='nova-sale-mode-switch';
    const isInsurance=insuranceModeOpen||Boolean(state.authorityId||state.insuranceContractId);
    mode.innerHTML='<button type="button" class="btn '+(!isInsurance?'':'outline')+'" id="nova-direct-mode">بيع مباشر</button>'+
      '<button type="button" class="btn '+(isInsurance?'':'outline')+'" id="nova-insurance-mode">بيع بالتأمين</button>';
    head.insertAdjacentElement('afterend',mode);
    mode.querySelector('#nova-direct-mode').onclick=()=>{
      state.authorityId='';state.insuranceContractId='';state.coverage=0;
      state.novaInsuredMember=null;state.novaInsuranceVerified=false;insuranceModeOpen=false;nav('pos');
    };
    mode.querySelector('#nova-insurance-mode').onclick=()=>{
      insuranceModeOpen=true;
      nav('pos');
      const fields=document.querySelector('.salearea #pos-authority')||document.querySelector('.salearea #pos-insurance');
      if(fields){fields.focus();fields.scrollIntoView({block:'nearest'});}
      else toast('اختر جهة التأمين وعقدها من بيانات الفاتورة',true);
    };
    // Keep the direct-sale counter uncluttered; preserve existing inputs and their handlers.
    // Credit customers remain selectable because an account is required for credit sales.
    const fieldWrap=input=>input?.closest('label,.field,.form-field')||input?.parentElement;
    const directCredit=state.payMode==='credit';
    const customerInput=area.querySelector('#pos-customer');
    const customerWrap=fieldWrap(customerInput);
    // Insurance member search already determines the linked customer account.
    // Hide the duplicate manual customer selector in insurance mode too.
    if(customerWrap)customerWrap.hidden=isInsurance||!directCredit;
    for(const selector of ['#pos-authority','#pos-insurance','#pos-coverage']){
      const input=area.querySelector(selector);
      const wrapper=fieldWrap(input);
      if(wrapper)wrapper.hidden=!isInsurance || selector==='#pos-coverage';
    }
    const customer=currentInsured();
    const authorized=!!state.authorityId;
    const node=document.createElement('div');
    node.className='nova-insured-panel';
    node.hidden=!isInsurance;
    node.innerHTML='<div class="nova-insured-title"><b>صرف الأدوية بالتأمين</b>'+
      '<small>رقم البطاقة وملف المريض محفوظان في فاتورة البيع</small></div>'+
      (!authorized?'<p class="muted-note">للبيع العادي ما مطلوب تسجيل المريض. اختر جهة تأمين أسفل السلة لتفعيل بيانات المستفيد.</p>':
       !contractChoice()?'<div class="warnbox">اختر عقد التأمين من حقل «العقد التأميني» الموجود أسفل السلة، ثم ابحث عن المستفيد. لا يمكن اعتماد تغطية بدون عقد وبطاقة.</div>':
       '<div class="nova-insured-search"><input type="text" id="nova-insured-search" placeholder="ابحث باسم المريض أو رقم البطاقة" autocomplete="off" maxlength="100">'+
       '<button class="btn outline small" type="button" id="nova-insured-find">بحث</button>'+
       '<button class="btn outline small" type="button" id="nova-insured-new">تسجيل مستفيد</button></div>'+
       '<div id="nova-insured-results"></div>'+
       (customer?'<div class="nova-insured-selected"><b>'+safe(customer.patient_name)+'</b>'+
       '<span>ملف المريض: <b dir="ltr">'+safe(customer.patient_no)+'</b></span>'+
       '<span>رقم البطاقة: <b dir="ltr">'+safe(customer.card_no)+'</b></span>'+
       '<span>الجهة: '+safe(customer.insurer_name)+'</span>'+
       '<span>التغطية المعتمدة بالعقد: <b>'+safe(customer.coverage)+'%</b></span></div>'+
       '<label class="nova-insured-verify"><input type="checkbox" id="nova-insured-verify" '+(state.novaInsuranceVerified?'checked':'')+
       '> راجعت البطاقة والأهلية والوصفة والأدوية المشمولة في العقد قبل الصرف</label>':
       '<p class="muted-note">اختر بطاقة من نتائج البحث. لا تكفي كتابة نسبة تغطية يدوياً.</p>'));
    head.insertAdjacentElement('afterend',node);
    // Consolidate original insurer and contract controls in this one panel.
    // Move, never duplicate: event listeners and state bindings stay intact.
    const contractFields=document.createElement('div');
    contractFields.className='nova-insurance-contract-fields';
    for(const id of ['pos-authority','pos-insurance']){
      const field=area.querySelector('#'+id);
      const wrapper=fieldWrap(field);
      if(wrapper&&wrapper!==area&&wrapper!==panel){
        wrapper.hidden=!isInsurance;
        contractFields.appendChild(wrapper);
      }
    }
    node.insertBefore(contractFields,node.children[1]||null);
    const search=$('nova-insured-search');
    if(search){search.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();novaSearchInsured()}};
      $('nova-insured-find').onclick=novaSearchInsured;
      $('nova-insured-new').onclick=novaOpenInsuredEnrollment;}
    $('nova-insured-verify')?.addEventListener('change',e=>{state.novaInsuranceVerified=e.target.checked});
    $('pos-insurance')?.addEventListener('change',()=>{
       insuredSearchVersion++;
       state.novaInsuredMember=null;state.novaInsuranceVerified=false;
       nav('pos');
    });
    $('pos-authority')?.addEventListener('change',()=>{
       insuredSearchVersion++;
       state.novaInsuredMember=null;state.novaInsuranceVerified=false;
    });
  }
  async function novaSearchInsured(){
    try{
      const q=$('nova-insured-search')?.value.trim()||'';
      if(!q)throw Error('أدخل اسم المستفيد أو رقم بطاقته');
      if(!state.insuranceContractId)throw Error('اختر عقد التأمين');
      const version=++insuredSearchVersion;
      const contractId=String(state.insuranceContractId);
      const data=await api('nova-insured-search?contract_id='+
           encodeURIComponent(contractId)+'&q='+encodeURIComponent(q));
      if(version!==insuredSearchVersion||String(state.insuranceContractId)!==contractId)return;
      insuranceSearchRows=Array.isArray(data)?data:[];
      const holder=$('nova-insured-results');
      if(!holder)return;
      holder.innerHTML=insuranceSearchRows.length?insuranceSearchRows.map((r,i)=>
        '<button type="button" class="nova-insured-result" data-insured-index="'+i+'"><b>'+
        safe(r.patient_name)+'</b><span dir="ltr">'+safe(r.card_no)+'</span>'+
        '<small>ملف '+safe(r.patient_no)+' | التغطية '+safe(r.coverage)+'%</small></button>').join(''):
        '<p class="warnbox">لم نجد مستفيداً مسجلاً بهذه البيانات. تأكد من البطاقة أو سجّله من زر «تسجيل مستفيد».</p>';
      holder.querySelectorAll('[data-insured-index]').forEach(button=>{
        button.onclick=()=>novaSelectInsured(insuranceSearchRows[Number(button.dataset.insuredIndex)]);
      });
    }catch(e){toast('بحث التأمين: '+e.message,true)}
  }
  function novaSelectInsured(item){
    if(!item||!contractChoice())return;
    state.novaInsuredMember={...item};
    state.novaInsuranceVerified=false;
    state.customerId=String(item.partner_id);
    state.authorityId=String(item.authority_id);
    state.insuranceContractId=String(item.contract_id);
    state.coverage=Number(item.coverage);
    // Coverage is contract-derived; no editable manual coverage input.
    nav('pos');
    toast('تم اختيار المستفيد؛ راجع البطاقة ثم أكد أهلية الصرف');
  }
  function novaOpenInsuredEnrollment(){
    if(!contractChoice())return toast('اختر عقد التأمين أولاً',true);
    selectedHospitalPatient=null;
    patientSearchVersion++;
    hospitalSearchRows=[];
    modal('تسجيل مستفيد تأمين مرتبط بملف عميل الصيدلية',
      '<div class="nova-insured-enroll"><p class="help">ابحث عن ملف المريض الموجود أولاً. لو ماف ملف، أدخل الاسم وسينشئ NOVA ملفاً واحداً في قاعدة بيانات الصيدلية المستقلة.</p>'+
      '<label>بحث عن مريض مسجل بالاسم أو رقم الملف أو الهاتف</label>'+
      '<div class="nova-insured-search"><input id="nova-hospital-patient-q" placeholder="اسم المريض أو رقم الملف" maxlength="80">'+
      '<button type="button" class="btn outline" id="nova-hospital-find">بحث</button></div>'+
      '<div id="nova-hospital-patient-results"></div>'+
      '<div id="nova-selected-hospital-patient" class="nova-insured-selected" hidden></div>'+
      '<div class="formgrid"><label>اسم مريض جديد (فقط إن لم يكن مسجلاً)<input id="nova-new-patient-name" maxlength="160"></label>'+
      '<label>الهاتف<input id="nova-new-patient-phone" maxlength="35"></label>'+
      '<label>رقم بطاقة التأمين<input id="nova-new-insured-card" maxlength="100" required></label>'+
      '<label>نوع المستفيد<select id="nova-new-insured-relation">'+
      [['primary','مشترك أساسي'],['spouse','زوج / زوجة'],['child','ابن / ابنة'],['father','أب'],['mother','أم']].
      map(([key,label])=>'<option value="'+key+'">'+label+'</option>').join('')+
      '</select></label></div>'+
      '<label class="nova-insured-verify"><input type="checkbox" id="nova-new-insured-confirm"> تأكدت من هوية المريض والبطاقة وسريان تغطيته</label>'+
      '<button class="btn section" type="button" id="nova-insured-save">حفظ المستفيد وربطه بالتأمين</button></div>');
    $('nova-hospital-find').onclick=novaFindHospitalPatient;
    $('nova-hospital-patient-q').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();novaFindHospitalPatient()}};
    $('nova-insured-save').onclick=novaSaveInsuredEnrollment;
  }
  async function novaFindHospitalPatient(){
    try{
      const term=$('nova-hospital-patient-q')?.value.trim()||'';
      if(!term)throw Error('اكتب الاسم أو رقم الملف');
      const version=++patientSearchVersion;
      const result=await api('nova-pharmacy-customer-search?q='+encodeURIComponent(term));
      if(version!==patientSearchVersion)return;
      hospitalSearchRows=Array.isArray(result)?result:[];
      const host=$('nova-hospital-patient-results');
      if(!host)return;
      host.innerHTML=hospitalSearchRows.length?hospitalSearchRows.map((p,i)=>
        '<button class="nova-insured-result" type="button" data-patient-index="'+i+'"><b>'+
        safe(p.full_name)+'</b><small dir="ltr">'+safe(p.patient_no)+'</small>'+
        '<small>'+safe(p.phone||'')+'</small></button>').join(''):
        '<p class="muted-note">لا يوجد ملف مطابق؛ يمكنك تسجيل مريض جديد أدناه.</p>';
      host.querySelectorAll('[data-patient-index]').forEach(b=>b.onclick=()=>{
        selectedHospitalPatient=hospitalSearchRows[Number(b.dataset.patientIndex)];
        $('nova-selected-hospital-patient').hidden=false;
        $('nova-selected-hospital-patient').innerHTML='المريض المختار: <b>'+
          safe(selectedHospitalPatient.full_name)+'</b> — <span dir="ltr">'+
          safe(selectedHospitalPatient.patient_no)+'</span>'+
          '<button type="button" class="btn outline small" id="nova-unpick-patient">إلغاء</button>';
        $('nova-unpick-patient').onclick=()=>{
          selectedHospitalPatient=null;$('nova-selected-hospital-patient').hidden=true;
          $('nova-new-patient-name').disabled=false;$('nova-new-patient-phone').disabled=false;
        };
        $('nova-new-patient-name').value=selectedHospitalPatient.full_name;
        $('nova-new-patient-phone').value=selectedHospitalPatient.phone||'';
        $('nova-new-patient-name').disabled=true;$('nova-new-patient-phone').disabled=true;
      });
    }catch(e){toast('بحث ملفات المرضى: '+e.message,true)}
  }
  async function novaSaveInsuredEnrollment(){
    try{
      const card=$('nova-new-insured-card')?.value.trim()||'';
      if(!card)throw Error('رقم بطاقة التأمين مطلوب');
      if(!$('nova-new-insured-confirm')?.checked)throw Error('أكد التحقق من البطاقة والأهلية أولاً');
      const row=await api('nova-insured-enroll',{
        contract_id:Number(state.insuranceContractId),
        patient_id:selectedHospitalPatient?.id||null,
        full_name:selectedHospitalPatient?.full_name||$('nova-new-patient-name')?.value||'',
        phone:selectedHospitalPatient?.phone||$('nova-new-patient-phone')?.value||'',
        card_no:card,relation:$('nova-new-insured-relation').value,
        eligibility_confirmed:true
      });
      await refresh();
      closeModal();
      novaSelectInsured(row);
      toast('تم حفظ البطاقة وربط المستفيد بملف المستشفى');
    }catch(e){toast('لم يتم تسجيل المستفيد: '+e.message,true)}
  }
  const existingNav=nav;
  nav=function(page){
    existingNav(page);
    if(page==='pos')insuredPanel();
  };

  const previousReceipt=receipt;
  receipt=function(s){
    const html=previousReceipt(s);
    const card=s?.insurance_details;
    if(!card)return html;
    const details='<div class="receipt-insured-identity"><b>بيانات التأمين</b>'+
      '<div>المستفيد: '+safe(card.patient_name)+'</div>'+
      '<div>رقم الملف: <b dir="ltr">'+safe(card.patient_no)+'</b></div>'+
      '<div>رقم البطاقة: <b dir="ltr">'+safe(card.card_no)+'</b></div>'+
      '<div>جهة التأمين: '+safe(card.insurer_name)+'</div></div>';
    return html.replace('<div class="receipt-divider"></div>',
      details+'<div class="receipt-divider"></div>');
  };

  const novaRelationNames={primary:'المشترك الأساسي',spouse:'الزوج / الزوجة',child:'الأبناء',father:'الأب',mother:'الأم'};
  const novaClaimsWithRelations=claims;
  claims=function(){return novaClaimsWithRelations()+
    '<details class="panel nova-pharmacy-relation-settings"><summary><b>نسب تغطية المستفيدين حسب صلة القرابة — عقود الصيدلية</b></summary>'+
    '<p class="help">لكل عقد نسب مستقلة. الأولوية للنسبة الخاصة بالمستفيد، ثم نسبة القرابة، ثم نسبة العقد الأساسية. إعدادات المستشفى منفصلة، والفواتير السابقة لا تتغير.</p>'+
    '<div class="formgrid"><label>العقد<select id="nova-relation-contract"><option value="">اختر العقد</option>'+
    (state.insurance||[]).map(x=>'<option value="'+Number(x.id)+'">'+safe(x.code||x.name||x.contract_no||('عقد '+x.id))+'</option>').join('')+
    '</select></label><label>صلة القرابة<select id="nova-relation-kind">'+
    Object.entries(novaRelationNames).map(([k,v])=>'<option value="'+k+'">'+v+'</option>').join('')+
    '</select></label><label>نسبة التغطية %<input id="nova-relation-coverage" type="number" min="0" max="100" step="1"></label></div>'+
    '<p id="nova-relation-default" class="help"></p><div class="actions">'+
    '<button type="button" class="btn" id="nova-relation-save">حفظ نسبة القرابة</button> '+
    '<button type="button" class="btn outline" id="nova-relation-inherit">إلغاء الاستثناء والعودة لنسبة العقد</button></div>'+
    '<div id="nova-relation-list" aria-live="polite"></div></details>'};
  let novaRelationRows=[];
  async function novaRefreshRelations(){
    const contractId=$('nova-relation-contract')?.value;
    const out=$('nova-relation-list');
    if(!contractId||!out)return;
    const rows=await api('nova-pharmacy-relation-rates?contract_id='+encodeURIComponent(contractId));
    if($('nova-relation-contract')?.value!==contractId)return;
    novaRelationRows=Array.isArray(rows)?rows:[];
    out.innerHTML='<p class="help">النسب الخاصة بهذا العقد:</p>'+
      Object.entries(novaRelationNames).map(([kind,name])=>{
        const found=novaRelationRows.find(x=>x.relation===kind);
        return '<div class="nova-relation-row"><span>'+name+'</span><b>'+
          (found?safe(found.coverage)+'%':'تغطية العقد الأساسية')+'</b></div>';
      }).join('');
    novaUpdateRelationChoice();
  }
  function novaUpdateRelationChoice(){
    const id=$('nova-relation-contract')?.value;
    const contract=(state.insurance||[]).find(x=>String(x.id)===id);
    const kind=$('nova-relation-kind')?.value;
    const found=novaRelationRows.find(x=>x.relation===kind);
    const input=$('nova-relation-coverage');
    if(input)input.value=found?String(found.coverage):'';
    const note=$('nova-relation-default');
    if(note)note.textContent=contract?'نسبة العقد الأساسية: '+contract.coverage_default+'%. اترك الاستثناء غير محدد ليتم اعتمادها.':'اختر عقد التأمين أولاً';
  }
  const novaRelationNav=nav;
  nav=function(page){
    novaRelationNav(page);
    if(page!=='claims'||!$('nova-relation-contract'))return;
    const contract=$('nova-relation-contract');
    contract.onchange=()=>novaRefreshRelations().catch(e=>toast(e.message,true));
    $('nova-relation-kind').onchange=novaUpdateRelationChoice;
    $('nova-relation-save').onclick=async()=>{
      try{
        if(!contract.value)throw Error('اختر عقد التأمين');
        const value=$('nova-relation-coverage').value.trim();
        if(!/^(100|[1-9]?\\d)$/.test(value))throw Error('أدخل نسبة صحيحة بين 0 و100');
        await api('nova-pharmacy-relation-rate',{contract_id:Number(contract.value),relation:$('nova-relation-kind').value,coverage:Number(value)});
        toast('تم حفظ نسبة صلة القرابة');await novaRefreshRelations();
      }catch(e){toast(e.message,true)}
    };
    $('nova-relation-inherit').onclick=async()=>{
      try{
        if(!contract.value)throw Error('اختر عقد التأمين');
        if(!confirm('إلغاء النسبة الخاصة بهذه القرابة والعودة لنسبة العقد؟'))return;
        await api('nova-pharmacy-relation-rate',{contract_id:Number(contract.value),relation:$('nova-relation-kind').value,inherit:true});
        toast('تمت العودة لنسبة العقد');await novaRefreshRelations();
      }catch(e){toast(e.message,true)}
    };
  };

  const oldClaims=claims;
  claims=function(){
    return oldClaims()+
      '<div class="panel nova-insurance-statement"><div class="panel-head"><h2>كشف أدوية التأمين التفصيلي</h2>'+
      '<span class="tag">مراجعة المطالبات الشهرية</span></div>'+
      '<p class="help">يعرض أسماء المستفيدين وأرقام البطاقات والأدوية والكميات والمرتجعات وحصة الشركة لكل فاتورة مرة واحدة، بما فيها الفواتير القديمة غير الموثقة بعلامة واضحة.</p>'+
      '<div class="nova-insurance-statement-toolbar">'+
      '<label>الشركة<select id="nova-claim-detail-authority">'+
      state.partners.filter(p=>p.kind==='authority').map(p=>
      '<option value="'+Number(p.id)+'">'+safe(p.name)+'</option>').join('')+'</select></label>'+
      '<label>الشهر<input type="month" id="nova-claim-detail-month" value="'+today().slice(0,7)+'"></label>'+
      '<button type="button" class="btn" id="nova-claim-detail-show">عرض الكشف</button>'+
      '<button type="button" class="btn outline" id="nova-claim-detail-excel">Excel (CSV)</button>'+
      '<button type="button" class="btn outline" id="nova-claim-detail-pdf">طباعة / PDF</button>'+
      '</div><div id="nova-claim-detail-results"></div></div>';
  };
  const oldClaimsNav=nav;
  nav=function(page){
    oldClaimsNav(page);
    if(page==='claims'){
      $('nova-claim-detail-show')?.addEventListener('click',novaLoadMonthly);
      $('nova-claim-detail-excel')?.addEventListener('click',novaExportMonthly);
      $('nova-claim-detail-pdf')?.addEventListener('click',novaPrintMonthly);
    }
  };
  async function novaLoadMonthly(){
    try{
      const authority=$('nova-claim-detail-authority')?.value;
      const period=$('nova-claim-detail-month')?.value;
      if(!authority||!period)throw Error('حدد الشركة والشهر');
      const data=await api('nova-insurance-monthly-detail?authority_id='+
        encodeURIComponent(authority)+'&period='+encodeURIComponent(period));
      // Never export a statement for a different insurer/month after changing filters.
      lastMonthlyStatement={...data,authority_id:String(authority),period:String(period),authority_name:(state.partners||[]).find(p=>String(p.id)===String(authority))?.name||''};
      const root=$('nova-claim-detail-results');if(!root)return;
      const names=['الفاتورة','التاريخ','المريض','رقم البطاقة','الدواء','الوحدة',
        'الكمية','مرتجع','السعر','الإجمالي','حصة التأمين (مرة واحدة)','حالة المطالبة'];
      root.innerHTML='<p><b>شركة التأمين: '+safe(lastMonthlyStatement.authority_name)+' · الفترة: '+safe(period)+'</b></p>'+
        '<p><b>عدد الفواتير: '+safe(data.invoice_count)+
        '</b> · حصة التأمين: <b>'+fmt(data.covered_invoices_total)+' ج.س</b></p>'+
        '<div class="nova-claim-table">'+table(names,data.rows.map(row=>
          '<tr><td dir="ltr">'+safe(row.ref)+'</td>'+
          '<td dir="ltr">'+safe(row.created_at)+'</td><td>'+safe(row.patient_name||'بيانات تاريخية ناقصة')+
          '</td><td dir="ltr">'+safe(row.card_no||'غير مسجل')+
          '</td><td>'+safe(row.medicine)+'</td><td>'+safe(row.unit_name)+'</td>'+
          '<td>'+safe(row.qty)+'</td><td>'+safe(row.returned_qty)+'</td>'+
          '<td>'+fmt(row.unit_price)+'</td><td>'+fmt(row.line_total)+'</td>'+
          '<td>'+fmt(row.covered_invoice_once)+'</td><td>'+
          (row.claim_id?'مُدرج بمطالبة رقم '+safe(row.claim_id):'لم يجمع في مطالبة بعد')+
          '</td></tr>'))+'</div><p class="muted-note">'+safe(data.note)+'</p>';
    }catch(e){lastMonthlyStatement=null;toast('تعذر تحميل كشف التأمين: '+e.message,true)}
  }
  function novaMonthlyRows(){
    if(!lastMonthlyStatement || String($('nova-claim-detail-authority')?.value)!==String(lastMonthlyStatement.authority_id) || String($('nova-claim-detail-month')?.value)!==String(lastMonthlyStatement.period))throw Error('اضغط عرض الكشف بعد تحديد الشركة والفترة، قبل التصدير أو الطباعة');
    const cols=['رقم الفاتورة','التاريخ','اسم المريض','رقم الملف','رقم البطاقة',
      'الدواء','وحدة التعبئة','الكمية','المرتجع','سعر الوحدة',
      'قيمة السطر','حصة التأمين للفاتورة','رقم المطالبة'];
    const rows=lastMonthlyStatement.rows.map(r=>[
      r.ref,r.created_at,r.patient_name||'غير موثق تاريخياً',r.patient_no||'',
      r.card_no||'غير مسجل',r.medicine,r.unit_name,r.qty,r.returned_qty,
      r.unit_price,r.line_total,r.covered_invoice_once,r.claim_id||'']);
    return [cols,...rows, ['الإجمالي','','','','','','','','','','',lastMonthlyStatement.covered_invoices_total,'']];
  }
  function novaExportMonthly(){
    try{
      const rows=novaMonthlyRows();
      const metadata=[['شركة التأمين',lastMonthlyStatement.authority_name],['الفترة',lastMonthlyStatement.period],['عدد الفواتير',lastMonthlyStatement.invoice_count],['إجمالي حصة التأمين',lastMonthlyStatement.covered_invoices_total]];
      const csv='\ufeff'+[...metadata,[],...rows].map(row=>row.map(escapeCSV).join(',')).join('\r\n');
      const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
      const a=document.createElement('a');a.href=url;
      a.download='NOVA_Pharmacy_Insurance_'+lastMonthlyStatement.period+'.csv';
      document.body.appendChild(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),8000);
    }catch(e){toast(e.message,true)}
  }
  function novaPrintMonthly(){
    try{
      const rows=novaMonthlyRows();
      const existing=document.getElementById('nova-claim-print-frame');if(existing)existing.remove();
      const frame=document.createElement('iframe');frame.id='nova-claim-print-frame';
      frame.style.cssText='position:fixed;left:-15000px;top:0;width:1100px;height:900px;border:0';
      const body='<h2>NOVA — كشف مطالبة أدوية التأمين '+safe(lastMonthlyStatement.period)+'</h2>'+
        '<p>شركة التأمين: '+safe(lastMonthlyStatement.authority_name)+'</p>'+
        '<p>عدد الفواتير '+safe(lastMonthlyStatement.invoice_count)+
        ' — حصة التأمين '+fmt(lastMonthlyStatement.covered_invoices_total)+' ج.س</p>'+
        '<table><thead><tr>'+rows[0].map(x=>'<th>'+safe(x)+'</th>').join('')+
        '</tr></thead><tbody>'+rows.slice(1).map(row=>
        '<tr>'+row.map(x=>'<td>'+safe(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
      frame.srcdoc='<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">'+
       '<style>@page{size:A4 landscape;margin:10mm}body{font:9pt Tahoma,Arial;direction:rtl}'+
       'table{width:100%;border-collapse:collapse}th,td{border:1px solid #bbb;padding:4px;font-size:7pt;overflow-wrap:anywhere}'+
       'thead{display:table-header-group}tr{break-inside:avoid}</style></head><body>'+body+'</body></html>';
      frame.onload=()=>{const win=frame.contentWindow;
        win.addEventListener('afterprint',()=>frame.remove(),{once:true});
        win.focus();win.print();setTimeout(()=>frame.remove(),120000)};
      document.body.appendChild(frame);
    }catch(e){toast(e.message,true)}
  }
  // Administration-only beneficiary enrollment. Reuses the same validated
  // backend enrollment as the POS, without touching checkout state or invoices.
  function novaAdminEnrollPanel(page){
    // This form belongs ONLY to the insurance administration page.
    // Never attach it to <main>: that leaked it into every unrelated page.
    if(page!=='claims')return;
    const host=document.querySelector('.nova-insurance-statement')?.parentElement;
    if(!host||host.querySelector('.nova-admin-insured-enrollment'))return;
    // Read the same live contract collection as the working POS, but do not
    // exclude records just because the API uses a different active encoding.
    const contracts=(state.insurance||[]).filter(x=>x.active!==0&&x.active!==false&&x.active!=='0');
    const panel=document.createElement('section');
    panel.className='panel nova-admin-insured-enrollment';
    panel.innerHTML='<div class="panel-head"><h2>تسجيل مستفيد تأمين مسبقاً</h2></div>'+
      '<p class="help">تسجيل المستفيد وربطه بملف المريض والبطاقة قبل البيع، بدون إنشاء فاتورة.</p>'+
      '<label>عقد التأمين<select class="nova-admin-contract">'+
      '<option value="">اختر العقد</option>'+
      contracts.map(x=>'<option value="'+Number(x.id)+'">'+safe(x.name||x.contract_no||x.id)+'</option>').join('')+
      '</select></label>'+
      '<label>البحث عن ملف مريض موجود<input class="nova-admin-patient-query" maxlength="80"></label>'+
      '<button type="button" class="btn outline nova-admin-find">بحث عن المريض</button>'+
      '<div class="nova-admin-patient-results"></div>'+
      '<div class="nova-admin-selected"></div>'+
      '<div class="formgrid"><label>اسم المريض<input class="nova-admin-name" maxlength="160"></label>'+
      '<label>الهاتف<input class="nova-admin-phone" maxlength="35"></label>'+
      '<label>رقم بطاقة التأمين<input class="nova-admin-card" maxlength="100"></label>'+
      '<label>نوع المستفيد<select class="nova-admin-relation">'+
      [['primary','مشترك أساسي'],['spouse','زوج / زوجة'],['child','ابن / ابنة'],['father','أب'],['mother','أم']].map(([v,t])=>'<option value="'+v+'">'+t+'</option>').join('')+
      '</select></label></div>'+
      '<p class="help nova-admin-coverage-note" role="status" aria-live="polite"></p>'+
      '<label><input type="checkbox" class="nova-admin-eligibility"> تم التحقق من هوية المستفيد والبطاقة وأهلية التأمين</label>'+
      '<button type="button" class="btn nova-admin-save">حفظ المستفيد</button>';
    // Keep advance enrollment closed by default; do not overwhelm claims reports.
    const details=document.createElement('details');
    details.className='nova-admin-insured-enrollment';
    const summary=document.createElement('summary');
    summary.textContent='إضافة مستفيد تأمين مسبقاً';
    details.appendChild(summary);
    panel.classList.remove('nova-admin-insured-enrollment');
    details.appendChild(panel);
    host.appendChild(details);
    const field=sel=>panel.querySelector(sel);
    const contractSelect=field('.nova-admin-contract');
    const syncContracts=()=>{
      const previous=contractSelect.value;
      const todayLocal=today().slice(0,10);
      const all=state.insurance||[];
      const list=all.filter(x=>x.active!==0&&x.active!==false&&x.active!=='0'&&
        (!x.starts||x.starts<=todayLocal)&&(!x.ends||x.ends>=todayLocal));
      contractSelect.replaceChildren(new Option('اختر العقد',''));
      list.forEach(x=>{
        const insurer=(state.partners||[]).find(p=>String(p.id)===String(x.authority_id));
        const title=[insurer?.name,x.name||x.code||x.contract_no||('عقد '+x.id),
          x.coverage_default==null?'':('التغطية الأساسية '+x.coverage_default+'%')].filter(Boolean).join(' — ');
        contractSelect.add(new Option(title,String(x.id)));
      });
      if(list.some(x=>String(x.id)===previous))contractSelect.value=previous;
      if(!list.length){
        const note=new Option(all.length?'لا توجد عقود سارية متاحة للتسجيل':'لا توجد عقود محمّلة — أعد فتح إدارة التأمين','');
        note.disabled=true;contractSelect.add(note);
      }
    };
    const explainCoverage=()=>{
      const contract=(state.insurance||[]).find(x=>String(x.id)===contractSelect.value);
      const note=field('.nova-admin-coverage-note');
      if(!contract){note.textContent='اختر عقداً لعرض التغطية الأساسية. صلة القرابة هنا لا تغيّر النسبة تلقائياً في صيدلية NOVA.';return;}
      const relation=field('.nova-admin-relation').selectedOptions[0]?.textContent||'';
      const base=contract.coverage_default==null?'غير محددة':contract.coverage_default+'%';
      note.textContent='المستفيد: '+relation+' — تغطية العقد الأساسية: '+base+
        '. قد توجد نسبة خاصة محفوظة للمستفيد؛ لا يتم تغيير التغطية لمجرد اختيار صلة القرابة.';
    };
    contractSelect.addEventListener('change',explainCoverage);
    field('.nova-admin-relation').addEventListener('change',explainCoverage);
    details.addEventListener('toggle',()=>{if(details.open){syncContracts();explainCoverage()}});
    let selected=null;
    let searchVersion=0;
    field('.nova-admin-find').onclick=async()=>{
      try{
        const q=field('.nova-admin-patient-query').value.trim();
        if(!q)throw Error('أدخل اسم المريض أو رقم الملف');
        const version=++searchVersion;
        const data=await api('nova-admin-patient-search?q='+encodeURIComponent(q));
        if(version!==searchVersion||!panel.isConnected)return;
        const rows=Array.isArray(data)?data:[];
        const results=field('.nova-admin-patient-results');
        results.replaceChildren();
        if(!rows.length){results.textContent='لا يوجد ملف مطابق؛ يمكن تسجيل مريض جديد.';return;}
        rows.forEach(p=>{
          const button=document.createElement('button');
          button.type='button';button.className='btn outline small';
          button.textContent=p.full_name+' — '+p.patient_no;
          button.onclick=()=>{
            selected=p;
            field('.nova-admin-selected').textContent='الملف المختار: '+p.full_name+' — '+p.patient_no;
            field('.nova-admin-name').value=p.full_name;
            field('.nova-admin-phone').value=p.phone||'';
          };
          results.appendChild(button);
        });
      }catch(e){toast('بحث المرضى: '+e.message,true);}
    };
    field('.nova-admin-patient-query').addEventListener('input',()=>{
      searchVersion++;selected=null;field('.nova-admin-selected').textContent='';
    });
    field('.nova-admin-save').onclick=async()=>{
      const button=field('.nova-admin-save');
      if(button.disabled)return;
      try{
        const contractId=Number(field('.nova-admin-contract').value);
        const card=field('.nova-admin-card').value.trim();
        if(!contractId)throw Error('اختر عقد التأمين');
        if(!card)throw Error('أدخل رقم بطاقة التأمين');
        if(!field('.nova-admin-eligibility').checked)throw Error('أكد مراجعة البطاقة والأهلية');
        const fullName=field('.nova-admin-name').value.trim();
        if(!selected&&!fullName)throw Error('أدخل اسم المريض أو اختر ملفاً موجوداً');
        button.disabled=true;
        await api('nova-admin-insured-enroll',{
          contract_id:contractId,patient_id:selected?.id||null,
          full_name:selected?.full_name||fullName,
          phone:selected?.phone||field('.nova-admin-phone').value.trim(),
          card_no:card,relation:field('.nova-admin-relation').value,
          eligibility_confirmed:true
        });
        toast('تم تسجيل المستفيد وربطه بالتأمين؛ يمكن البحث عنه أثناء البيع');
        field('.nova-admin-card').value='';
        field('.nova-admin-eligibility').checked=false;
        selected=null;
        field('.nova-admin-selected').textContent='';
        await refresh();
        // Refresh the administrative view without affecting the POS.
        nav('claims');
      }catch(e){toast('تعذر حفظ المستفيد: '+e.message,true)}
      finally{button.disabled=false;}
    };
  }
  const novaAdminOriginalNav=nav;
  nav=function(page){
    novaAdminOriginalNav(page);
    // Remove stale panels created by earlier navigation or other page renderers.
    if(page!=='claims'){
      document.querySelectorAll('.nova-admin-insured-enrollment').forEach(el=>el.remove());
      return;
    }
    novaAdminEnrollPanel(page);
  };

})();



/* NOVA_BATCH13_APPROVED_PURCHASES */
'use strict';
/* NOVA Batch13: approved premium purchase layout. Keeps legacy transaction routines.
   Search results use stock-first ordering, barcode is optional, and all changes
   to prices/barcodes/unit packages are submitted with the original invoice. */
(function(){
 const clean=x=>esc(String(x??''));
 const num=x=>Number(x);
 const norm=x=>String(x??'').trim().toLocaleLowerCase().replace(/[أإآ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه');
 const all=()=>state.products.filter(p=>p.active).flatMap(p=>(p.packages||[]).map(pk=>({product:p,pk})));
 const foundPack=id=>{const x=skuPack(Number(id));return x&&x.product?.active!==false?x:null;};
 const current=()=>state.nova13Selected||0;
 const money=x=>fmt(Number(x)||0);
 const priceFor=row=>{
   const explicit=row.nova_manual_sale_price===true?Number(row.nova_sale_price):0;
   return explicit>0?explicit:Number(novaPurchaseSuggestedPrice(row))||0;
 };
 function selectedDetails(){
   const pk=foundPack(current());
   if(!pk)return '<div class="nova13-selection-empty">اختر الدواء من نتائج البحث لإضافة الكمية والباركود.</div>';
   const p=pk.product,entry=state.nova13Entry||{},barcode=entry.barcode===undefined?(pk.barcode||''):entry.barcode;
   const mode=entry.mode||'Package',qty=entry.qty===undefined?1:entry.qty;
   return '<div class="nova13-selected-head"><div><b>'+clean(p.name)+'</b><small>'+clean([p.generic_name,p.strength,p.manufacturer].filter(Boolean).join(' · '))+'</small></div>'+
     '<span class="tag good">'+(Number(p.available)>0?'متوفر بالمخزون':'من دليل الأدوية')+'</span></div>'+
     '<div class="nova13-stockline">الرصيد الحالي: <strong>'+Number(p.available||0)+' '+clean(p.base_uom)+'</strong> · عبوة الشراء: '+clean(pk.unit_name)+'</div>'+
     '<div class="nova13-entry-grid">'+
     '<label class="nova13-field nova13-wide">باركود هذه العبوة (اختياري)<input id="nova13-barcode" type="text" maxlength="80" value="'+clean(barcode)+'" autocomplete="off" placeholder="اضغط هنا وامسح الباركود"></label>'+
     '<div class="nova13-field nova13-wide"><span>طريقة البيع بعد الشراء</span><div class="nova13-unit-toggle">'+
     '<label><input type="radio" name="nova13-mode" value="Package" '+(mode==='Package'?'checked':'')+' onchange="nova13Mode(this.value)"> Package — علبة كاملة</label>'+
     '<label><input type="radio" name="nova13-mode" value="Unit" '+(mode==='Unit'?'checked':'')+' onchange="nova13Mode(this.value)"> Unit — شريط</label></div></div>'+
     (mode==='Unit'?'<label class="nova13-field">عدد الشرائط في العبوة<input id="nova13-strips" type="number" min="2" max="100" step="1" value="'+clean(entry.strips||3)+'"></label>':'')+
     '<label class="nova13-field">الكمية المشتراة<input id="nova13-qty" type="number" min="1" step="1" value="'+clean(qty)+'"></label>'+
     '<label class="nova13-field">سعر شراء '+clean(pk.unit_name)+' (ج.س)<input id="nova13-cost" type="number" min="0" step="1" value="'+clean(entry.cost===undefined?'':entry.cost)+'" placeholder="أدخل التكلفة"></label>'+
     '<label class="nova13-field">تاريخ الصلاحية<input id="nova13-expiry" type="date" value="'+clean(entry.expiry||'')+'"></label></div>'+
     '<div class="nova13-entry-actions"><button type="button" class="btn nova13-add" onclick="nova13AddSelected()">+ إضافة للفاتورة</button>'+
     '<button type="button" class="btn outline" onclick="nova13ShowQuickAdd()">+ صنف جديد</button></div>';
 }
 function totals(){
   const total=state.purchaseRows.reduce((a,r)=>a+Number(r.qty||0)*Number(r.unit_cost||0)-Number(r.discount||0),0);
   return '<div class="nova13-totals"><span>عدد الأصناف <b>'+state.purchaseRows.length+'</b></span><span>إجمالي المشتريات <b>'+money(total)+' ج.س</b></span></div>';
 }
 function line(row,i){
   const pk=foundPack(row.package_id),name=pk?.product?.name||'صنف غير معروف';
   const sale=priceFor(row),sub=Number(row.qty||0)*Number(row.unit_cost||0)-Number(row.discount||0);
   const unitCount=Number(row.nova13_unit_count||0);
   let unitInfo='';
   if(unitCount>1){
     const per=row.nova13_unit_manual?Number(row.nova13_unit_sale_price):Math.round(sale/unitCount);
     unitInfo='<div class="nova13-subprice"><span>سعر الشريط المحسوب: '+money(per)+' ج.س</span>'+
       '<label>تعديل سعر الشريط <input type="number" min="1" step="1" value="'+clean(per||'')+
       '" oninput="nova13LiveUnitPrice('+i+',this)" onchange="nova13SetUnitPrice('+i+',this.value)"></label></div>';
   }
   return '<tr class="nova13-row"><td><strong>'+clean(name)+'</strong><small>'+clean(pk?.unit_name||'')+
     (unitCount>1?' · Unit ('+unitCount+' شرائط)':' · Package')+'</small>'+
     '<button type="button" class="nova13-detail-button" onclick="togglePurchaseLineDetails('+i+')">'+(row.madarShowDetail?'إخفاء التفاصيل':'تفاصيل')+'</button></td>'+
     '<td><input type="number" min="1" step="1" value="'+clean(row.qty)+'" onchange="editBuy('+i+',\'qty\',this.value)"></td>'+
     '<td><input type="number" min="0" step="1" value="'+clean(row.unit_cost)+'" onchange="editBuy('+i+',\'unit_cost\',this.value)"></td>'+
     '<td><input type="number" min="1" step="1" value="'+clean(sale||'')+'" oninput="nova13LivePackPrice('+i+',this)" onchange="nova13SetPrice('+i+',this.value)">'+unitInfo+'</td>'+
     '<td class="nova13-money">'+money(sub)+'</td><td><button type="button" class="nova13-delete" onclick="removeBuy('+i+')" aria-label="حذف السطر">×</button></td></tr>'+
     '<tr class="nova13-subrow"><td colspan="6"><div class="nova13-row-details">'+
     '<label>الصلاحية <input type="date" value="'+clean(row.expiry||'')+'" onchange="editBuy('+i+',\'expiry\',this.value)"></label>'+
     (state.madarPartialPurchase?'<label>المستلم فعلياً <input type="number" min="0" max="'+clean(row.qty)+'" value="'+clean(row.received)+'" onchange="editBuy('+i+',\'received\',this.value)"></label>':'')+
     (row.madarShowDetail?'<label>بونص <input type="number" min="0" value="'+clean(row.bonus)+'" onchange="editBuy('+i+',\'bonus\',this.value)"></label>'+
       '<label>خصم السطر <input type="number" min="0" value="'+clean(row.discount)+'" onchange="editBuy('+i+',\'discount\',this.value)"></label>'+
       '<label>رقم التشغيلة <input type="text" value="'+clean(row.batch||'')+'" onchange="editBuy('+i+',\'batch\',this.value)"></label>':'')+
     '</div></td></tr>';
 }
 purchase=function(){
   const rows=state.purchaseRows.map(line).join('');
   const dateValue=state.purchaseDate||today();
   return '<div class="nova13-purchase">'+
     '<div class="panel nova13-header"><div class="madar-buy-header">'+
       sel('المورد','buy-supplier',state.suppliers.map(x=>[x.id,x.name]),state.purchaseSupplier,'onchange="state.purchaseSupplier=this.value"')+
       f('التاريخ','buy-date','date',dateValue,'onchange="state.purchaseDate=this.value"')+
       f('رقم فاتورة المورد (اختياري)','buy-ref','text',state.purchaseRef||'','oninput="state.purchaseRef=this.value"')+
       '</div><button type="button" class="btn outline small" onclick="addSupplier()">+ مورد جديد</button></div>'+
     '<div class="nova13-columns">'+
     '<section class="panel nova13-invoice"><div class="panel-head"><h2>أصناف الفاتورة <span class="tag">'+state.purchaseRows.length+'</span></h2>'+
       '<button type="button" class="btn outline small" onclick="if(confirm(\'حذف سطور الفاتورة؟\')){state.purchaseRows=[];redraw()}">مسح السطور</button></div>'+
       '<div class="nova13-table-scroll"><table><thead><tr><th>اسم الدواء</th><th>الكمية</th><th>سعر الشراء</th><th>سعر البيع</th><th>الإجمالي</th><th></th></tr></thead>'+
       '<tbody>'+rows+'</tbody></table>'+(rows?'':'<div class="empty">ابحث عن دواء في الجهة اليمنى وأضفه للفاتورة.</div>')+'</div>'+
       '<div class="nova13-options-slot"></div>'+
       '<details class="nova13-more"><summary>خيارات الفاتورة والاستلام والدفع</summary>'+
         '<div class="nova13-more-fields">'+
           '<label class="nova13-check"><input type="checkbox" '+(state.madarPartialPurchase?'checked':'')+' onchange="togglePurchasePartial(this.checked)"> استلام جزئي</label>'+
           f('ملاحظات الفاتورة','buy-note','text',state.purchaseNote||'','oninput="state.purchaseNote=this.value"')+
           sel('طريقة السداد','buy-method',[['credit','آجل'],['cash','كاش'],['bank','بنكي']],state.purchasePay,'onchange="state.purchasePay=this.value;redraw()"')+
           (state.purchasePay==='credit'?'':f('المدفوع الآن','buy-paid','number',state.purchasePaid,'min="0" oninput="state.purchasePaid=this.value"'))+
           (state.purchasePay==='bank'?f('رقم العملية البنكية','buy-bankref','text',state.purchaseBankRef,'oninput="state.purchaseBankRef=this.value"'):'')+
         '</div></details>'+
       totals()+
     '</section>'+
     '<section class="panel nova13-finder"><div class="panel-head"><h2>البحث وإضافة صنف</h2><button type="button" class="btn outline small" onclick="nova13ShowQuickAdd()">+ صنف جديد</button></div>'+
       '<div class="nova13-search"><input type="search" id="buy-search" value="'+clean(state.madarBuySearch||'')+
       '" placeholder="ابحث بالاسم أو امسح الباركود..." autocomplete="off" oninput="filterBuyChoices()"'+
       ' onkeydown="if(event.key===\'Enter\'){event.preventDefault();nova13ChooseFirst()}"><span>⌕</span></div>'+
       '<select id="buy-pkg" hidden aria-label="الصنف المختار"></select>'+
       '<div id="buy-count" class="muted-note">البحث واحد: الموجود بالمخزون أولاً ثم دليل الأدوية.</div>'+
       '<div id="buy-suggestions" class="nova13-results"></div>'+
       '<div id="nova13-selected" class="nova13-selected">'+selectedDetails()+'</div>'+
       '<div id="nova13-quick-form" class="nova13-quick" hidden></div>'+
     '</section></div>'+
     '<div class="panel nova13-footer"><div class="nova13-footer-actions">'+
       '<button type="button" class="btn" id="madar-purchase-submit" onclick="confirmPurchase()">✓ اعتماد واستلام الفاتورة</button>'+
       '<button type="button" class="btn outline" onclick="nova13SaveDraft()">حفظ كمسودة</button>'+
       '<button type="button" class="btn outline" onclick="importDialog()">استيراد Excel</button>'+
       '<button type="button" class="btn outline" onclick="nav(\'purchases\')">سجل المشتريات</button>'+
       '<button type="button" class="btn outline" onclick="nav(\'purchases\')">مرتجع مشتريات</button>'+
       '</div></div></div>';
 };
 window.nova13SaveDraft=function(){document.getElementById('nova-save-purchase-draft')?.click()};
 // NOVA13: native number input 'change' fires only on blur/spinner.
 // Keep both linked prices in sync on typing, without redrawing the focused input.
 window.nova13LivePackPrice=function(i,el){
   const row=state.purchaseRows[i],n=Number(el.value),count=Number(row?.nova13_unit_count);
   if(!row||!Number.isSafeInteger(n)||n<=0)return;
   row.nova_sale_price=n;row.nova_manual_sale_price=true;
   if(count>1){
     row.nova13_unit_manual=false;
     row.nova13_unit_sale_price=Math.round(n/count);
     const cell=el.closest('td'),strip=cell?.querySelector('.nova13-subprice input');
     if(strip)strip.value=String(row.nova13_unit_sale_price);
     const label=cell?.querySelector('.nova13-subprice span');
     if(label)label.textContent='سعر الشريط المحسوب: '+money(row.nova13_unit_sale_price)+' ج.س';
   }
 };
 window.nova13LiveUnitPrice=function(i,el){
   const row=state.purchaseRows[i],n=Number(el.value),count=Number(row?.nova13_unit_count);
   if(!row||!Number.isSafeInteger(n)||n<=0||!Number.isSafeInteger(count)||count<2)return;
   row.nova13_unit_sale_price=n;row.nova13_unit_manual=true;
   row.nova_sale_price=n*count;row.nova_manual_sale_price=true;
   const cell=el.closest('td'),pack=cell?.querySelector('input[type=number]');
   if(pack)pack.value=String(row.nova_sale_price);
   const label=cell?.querySelector('.nova13-subprice span');
   if(label)label.textContent='سعر الشريط المحسوب: '+money(n)+' ج.س';
 };
 window.nova13SetPrice=function(i,value){
   const row=state.purchaseRows[i],n=Number(value);
   if(!row||!Number.isSafeInteger(n)||n<=0)return toast('سعر البيع يجب أن يكون موجباً بالجنيه الصحيح',true);
   window.nova13LivePackPrice(i,{value:String(n),closest:()=>null});redraw();
 };
 window.nova13SetUnitPrice=function(i,value){
   const row=state.purchaseRows[i],n=Number(value);
   if(!row||!Number.isSafeInteger(n)||n<=0)return toast('سعر الشريط يجب أن يكون موجباً بالجنيه الصحيح',true);
   window.nova13LiveUnitPrice(i,{value:String(n),closest:()=>null});redraw();
 };
 window.nova13UnitRules=function(rows){
   return rows.filter(r=>Number(r.nova13_unit_count)>1).map(r=>{
     const count=Number(r.nova13_unit_count),packPrice=priceFor(r);
     const unitPrice=r.nova13_unit_manual?Number(r.nova13_unit_sale_price):Math.round(packPrice/count);
     if(!Number.isSafeInteger(count)||count<2||count>100||!Number.isSafeInteger(unitPrice)||unitPrice<1)
       throw Error('راجع عدد الشرائط وسعر الشريط قبل اعتماد المشتريات');
     return {package_id:Number(r.package_id),strips:count,unit_price:unitPrice};
   });
 };
 window.nova13Barcodes=function(rows){
   return rows.filter(r=>r.nova13_barcode_dirty===true).map(r=>({
     package_id:Number(r.package_id),barcode:String(r.nova13_barcode||'').trim()
   }));
 };
 window.nova13Mode=function(mode){
   const prev=state.nova13Entry||{};
   prev.barcode=$('nova13-barcode')?.value??prev.barcode;
   prev.qty=$('nova13-qty')?.value??prev.qty;
   prev.cost=$('nova13-cost')?.value??prev.cost;
   prev.expiry=$('nova13-expiry')?.value??prev.expiry;
   prev.mode=mode==='Unit'?'Unit':'Package';
   state.nova13Entry=prev;
   $('nova13-selected').innerHTML=selectedDetails();
 };
 window.nova13SelectPack=function(id){
   const pk=foundPack(id);
   if(!pk)return toast('العبوة غير متاحة',true);
   state.nova13Selected=Number(id);
   state.nova13Entry={barcode:pk.barcode||'',mode:'Package',qty:1,cost:'',expiry:''};
   $('buy-pkg').value=String(id);
   $('nova13-selected').innerHTML=selectedDetails();
 };
 window.nova13ChooseFirst=function(){
   const first=$('buy-suggestions')?.querySelector('[data-nova13-choice]');
   if(first)nova13SelectPack(Number(first.dataset.nova13Choice));
 };
 filterBuyChoices=function(){
   const el=$('buy-suggestions');if(!el)return;
   const query=norm(v('buy-search')),sel=$('buy-pkg');state.madarBuySearch=v('buy-search');
   if(!query){el.innerHTML='';$('buy-count').textContent='ابدأ بالاسم أو الباركود؛ نتائج المخزون أولاً.';return}
   const matches=all().filter(({product:p,pk})=>{
     return norm([p.name,p.generic_name,p.strength,p.sku,p.manufacturer,pk.barcode,pk.unit_name].join(' ')).includes(query);
   }).sort((a,b)=>{
     const ae=norm(a.pk.barcode)===query?1:0,be=norm(b.pk.barcode)===query?1:0;
     if(ae!==be)return be-ae;
     return (Number(b.product.available)>0?1:0)-(Number(a.product.available)>0?1:0);
   }).slice(0,45);
   el.innerHTML=matches.map(({product:p,pk})=>'<button type="button" class="nova13-hit" data-nova13-choice="'+pk.id+
     '" onclick="nova13SelectPack('+pk.id+')"><span><strong>'+clean(p.name)+'</strong><small>'+
     clean([p.strength,p.generic_name,pk.unit_name,pk.barcode].filter(Boolean).join(' · '))+
     '</small></span><span class="tag '+(Number(p.available)>0?'good':'')+'">'+(Number(p.available)>0?'في المخزون':'في الدليل')+'</span></button>').join('');
   sel.replaceChildren(new Option('اختر الصنف',''));
   matches.forEach(({product:p,pk})=>sel.add(new Option(p.name,String(pk.id))));
   $('buy-count').textContent=matches.length?matches.length+' نتيجة — الأولوية لأصناف المخزون':'لم يتم العثور على الصنف؛ يمكنك إضافته هنا.';
   if(!matches.length)nova13ShowQuickAdd();
 };
 window.nova13AddSelected=function(){
   const pk=foundPack(current());
   if(!pk)return toast('اختر صنفاً أولاً',true);
   const qty=Number(v('nova13-qty')),cost=Number(v('nova13-cost')),expiry=v('nova13-expiry');
   const mode=document.querySelector('input[name="nova13-mode"]:checked')?.value||'Package';
   const strips=mode==='Unit'?Number(v('nova13-strips')):0;
   const barcode=String(v('nova13-barcode')||'').trim();
   if(!Number.isSafeInteger(qty)||qty<1) return toast('أدخل كمية شراء صحيحة',true);
   if(!Number.isSafeInteger(cost)||cost<0) return toast('أدخل سعر شراء صحيح',true);
   if(!/^\d{4}-\d{2}-\d{2}$/.test(expiry))return toast('حدد تاريخ صلاحية صحيح',true);
   if(mode==='Unit'&&(!Number.isSafeInteger(strips)||strips<2||strips>100))
     return toast('أدخل عدد الشرائط الصحيح',true);
   if(mode==='Unit'&&(!Number.isInteger(Number(pk.factor)/strips))&&!(Number(pk.factor)===1&&pk.unit_name==='علبة'&&Number(pk.product?.available||0)===0))
     return toast('تعريف العبوة الحالي لا يطابق عدد الشرائط؛ الأصناف ذات الحركات القديمة تحتاج تحويل مخزون معتمد',true);
   if(barcode&&state.products.some(p=>p.packages.some(b=>b.barcode===barcode&&Number(b.id)!==Number(pk.id))))
     return toast('الباركود مسجل بالفعل لعبوة أخرى؛ لا يمكن تكراره',true);
   if(barcode!==String(pk.barcode||'')&&pk.barcode&&!confirm('تغيير الباركود المسجل لهذه العبوة؟'))return;
   addBuyRow(Number(pk.id));
   const row=state.purchaseRows[state.purchaseRows.length-1];
   if(!row)return toast('تعذر إضافة الدواء',true);
   row.qty=qty;row.received=qty;row.unit_cost=cost;row.expiry=expiry;
   row.nova13_unit_count=mode==='Unit'?strips:0;
   row.nova13_barcode=barcode;row.nova13_barcode_dirty=barcode!==String(pk.barcode||'');
   row.nova_manual_sale_price=false;
   if(state.nova13Entry)state.nova13Entry.qty=1;
   state.madarBuySearch='';
   redraw();
 };
 window.nova13ShowQuickAdd=function(open=true){
   const host=$('nova13-quick-form');if(!host)return;
   host.hidden=!open;
   if(!open)return;
   host.innerHTML='<div class="nova13-quick-head"><b>إضافة صنف جديد داخل الفاتورة</b><button type="button" class="btn outline small" onclick="document.getElementById(\'nova13-quick-form\').hidden=true">إغلاق</button></div>'+
     '<div class="nova13-entry-grid">'+
       '<label class="nova13-field">الاسم التجاري *<input id="nova13-new-name" maxlength="140" value="'+clean(v('buy-search'))+'"></label>'+
       '<label class="nova13-field">الاسم العلمي<input id="nova13-new-generic" maxlength="160"></label>'+
       '<label class="nova13-field">التركيز<input id="nova13-new-strength" maxlength="80"></label>'+
       '<label class="nova13-field">الشركة المصنعة<input id="nova13-new-maker" maxlength="160"></label>'+
       '<label class="nova13-field">الباركود (اختياري)<input id="nova13-new-barcode" maxlength="80"></label>'+
       '<label class="nova13-field">عدد الشرائط في العلبة (اختياري)<input id="nova13-new-strips" type="number" min="2" max="100" placeholder="إذا سيباع بالشريط"></label>'+
     '</div><button type="button" class="btn section" onclick="nova13CreateQuick()">حفظ الصنف واختياره</button>';
 };
 window.nova13CreateQuick=async function(){
   const name=String(v('nova13-new-name')||'').trim(),strips=String(v('nova13-new-strips')||'').trim();
   if(!name)return toast('اكتب الاسم التجاري',true);
   const payload={name,generic_name:v('nova13-new-generic'),strength:v('nova13-new-strength'),
     manufacturer:v('nova13-new-maker'),barcode:v('nova13-new-barcode'),strips:strips||null};
   try{
     const result=await api('nova-purchase-quick-product',payload);
     await refresh();
     state.nova13Selected=Number(result.package_id);
     state.nova13Entry={barcode:payload.barcode||'',mode:strips?'Unit':'Package',strips:strips||3,qty:1,cost:'',expiry:''};
     state.madarBuySearch=name;
     nav('purchase');
     toast('تمت إضافة الصنف إلى الدليل؛ أدخل الكمية والسعر والصلاحية لإضافته للفاتورة');
   }catch(e){toast('تعذر إضافة الصنف: '+e.message,true)}
 };
 const oldNav=nav;
 nav=function(page){
   oldNav(page);
   if(page!=='purchase')return;
   const controls=document.querySelector('.nova-purchase-controls');
   const slot=document.querySelector('.nova13-options-slot');
   if(controls&&slot)slot.appendChild(controls);
   filterBuyChoices();
 };
})();


