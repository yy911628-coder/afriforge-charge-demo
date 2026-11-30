'use strict';

function invoiceAction(order,tr,esc){
  if(!order)return '';
  const label=tr('Download invoice','下载发票');
  if(['ISSUED','RECIPIENT_REQUIRED'].includes(order.invoiceState))return '<button type="button" class="rec-refresh" data-account="invoice-open" data-id="'+esc(order.id)+'">'+label+'</button>';
  const reason=order.useTestCredit?tr('Station test-credit orders are recorded in your charging statement.','本站试充订单可在充电账单中查看。'):
    Number.isSafeInteger(order.costCents)?tr('This order has no tax invoice.','本单无可下载的税务发票。'):tr('Invoices are available for eligible sales after the final bill.','正式收费订单在最终账单出具后可开票。');
  return '<div class="invoice-unavailable"><button class="rec-refresh" disabled>'+label+'</button><small>'+reason+'</small></div>';
}

function invoicePaper(invoice,sample=false,copy=false){
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money=c=>'R '+(c/100).toFixed(2);
  const format=new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Africa/Johannesburg'});
  const date=s=>esc(format.format(new Date(s)));
  const {supplier:s,recipient:r}=invoice;
  return '<article class="tax-paper" lang="en" aria-label="Tax invoice"><header class="tax-heading"><div><b class="tax-brand">AFE Charge</b><h1>Tax Invoice</h1></div>'+
    '<strong class="tax-copy">'+(sample?'SAMPLE':copy?'COPY':'ORIGINAL')+'</strong></header><div class="tax-identity"><div><small>Invoice number / Order ID</small><b>'+esc(invoice.number)+'</b></div><div><small>Issued · SAST</small><b>'+date(invoice.issuedAt)+'</b></div></div>'+
    '<div class="tax-parties"><section><h2>Supplier</h2><strong>'+esc(s.name)+'</strong><p>'+esc(s.address)+'</p><p>VAT No. '+esc(s.vat)+'<br>Company Reg. '+esc(s.registration)+'</p></section>'+
    (r?'<section><h2>Bill to</h2><strong>'+esc(r.name)+'</strong><p>'+esc(r.address)+'</p>'+(r.vat?'<p>VAT No. '+esc(r.vat)+'</p>':'')+'</section>':'')+'</div>'+
    '<section class="tax-supply"><h2>Charging session</h2><h3>'+esc(invoice.station)+'</h3><dl><div><dt>Started · SAST</dt><dd>'+date(invoice.startedAt)+'</dd></div><div><dt>Ended · SAST</dt><dd>'+date(invoice.endedAt)+'</dd></div></dl></section>'+
    '<table><thead><tr><th>Service</th><th>Quantity</th><th>Unit rate<br><small>incl. VAT</small></th></tr></thead><tbody><tr><td>EV charging</td><td>'+esc(invoice.energyKwh)+' kWh</td><td>R '+esc(invoice.unitRate)+'/kWh</td></tr></tbody></table>'+
    '<dl class="tax-totals"><div><dt>Subtotal <small>excl. VAT</small></dt><dd>'+money(invoice.subtotalCents)+'</dd></div><div><dt>VAT ('+esc(invoice.ratePercent)+'%)</dt><dd>'+money(invoice.vatCents)+'</dd></div>'+
    '<div class="tax-total"><dt>Total <small>ZAR</small></dt><dd>'+money(invoice.totalCents)+'</dd></div></dl></article>';
}

function invoiceDocument(invoice,css,sample=false,copy=false){
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AFE Charge · '+(sample?'Sample invoice':'Tax Invoice')+'</title><style>'+css+'</style><body class="invoice-file">'+
    '<div class="invoice-tools"><button type="button" onclick="window.print()">Print / Save PDF</button></div>'+invoicePaper(invoice,sample,copy)+'</body></html>';
}

function driverInvoices({tr,esc,api,owner,navigate,getPage,render}){
  let ticket=null,paper=null,state='',error='',busy=false,draft={},copy=false,due='';
  function leave(){ticket=null;paper=null;state='';error='';busy=false;draft={};copy=false;due='';}
  function valid(t){return ticket===t && owner()===t.uid && getPage()==='invoice';}
  async function fetchInvoice(t,recipient){
    if(!t || !valid(t) || busy)return;
    busy=true;error='';const submit=document.querySelector('[data-account-form="invoice-recipient"] button[type="submit"]');
    if(submit)submit.disabled=true;
    try{
      const result=await api('/me/orders/'+encodeURIComponent(t.id)+'/invoice','POST',{deliveryId:t.delivery,...(recipient && {recipient})});
      if(!valid(t))return;
      if(result.invoice?.number===t.id && result.invoice.state==='ISSUED'){paper=result.invoice;copy=result.copy===true;state='ready';}
      else if(result.invoiceState==='RECIPIENT_REQUIRED'){
        state='recipient';const when=Date.parse(result.recipientDueAt);
        if(Number.isFinite(when))due=new Date(when).toLocaleDateString(tr('en-ZA','zh-CN'),{timeZone:'Africa/Johannesburg'});
      }
      else throw new Error();
    }catch(e){if(valid(t)){error=e.publicCode==='INVALID_INVOICE_RECIPIENT' || e.code==='INVALID_INVOICE_RECIPIENT'?tr('Check the billing name, address and VAT details.','请核对抬头、地址和 VAT 资料。'):tr('Could not retrieve this invoice. Please try again.','暂时无法读取发票，请重试。');}}
    finally{if(valid(t)){busy=false;if(submit)submit.disabled=false;render();}}
  }
  function open(id){
    const t={id,uid:owner(),from:getPage(),delivery:crypto.randomUUID()};leave();ticket=t;state='loading';navigate('invoice');void fetchInvoice(t);
  }
  async function save(){
    const t=ticket;if(!t || !paper || !valid(t))return;
    try{
      const style=await fetch(document.querySelector('link[data-invoice-style]').href);
      if(!style.ok)throw new Error();
      const css=await style.text();if(!valid(t))return;
      const name='AFE-Invoice-'+t.id+'.html',file=new File([invoiceDocument(paper,css,false,copy)],name,{type:'text/html'});
      if(AFEMobile.native && await AFEMobile.shareFile(name,await file.text()))return;
      const a=document.createElement('a');a.href=URL.createObjectURL(file);a.download=name;
      document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    }catch(e){if(valid(t) && e.name!=='AbortError'){error=tr('Could not save the document. Use Print / Save PDF.','文件保存失败，可选择打印或保存 PDF。');render();}}
  }
  function screen(){
    if(!ticket)return '';
    const back='<button type="button" class="text-action" data-account="invoice-back">‹ '+tr('Order details','订单详情')+'</button>';
    const note=error?'<p role="alert">'+esc(error)+'</p>':'';
    if(paper)return '<div class="invoice-tools">'+back+(AFEMobile.native?'':'<button data-account="invoice-print">'+tr('Print / Save PDF','打印 / 保存 PDF')+'</button>')+'<button data-account="invoice-html">'+(AFEMobile.native?tr('Export printable invoice','导出可打印发票'):tr('Save HTML','保存 HTML'))+'</button></div>'+note+invoicePaper(paper,false,copy);
    if(state==='recipient')return back+'<section class="app-card rec-card"><h1>'+tr('Invoice details','发票抬头')+'</h1><p>'+tr('A full tax invoice is required for this order.','本单需出具完整税务发票，请填写购方资料。')+(due?' '+tr('Issuance deadline ','开票期限 ')+esc(due):'')+'</p><form class="acct-form" data-account-form="invoice-recipient">'+
      '<label class="acct-field">'+tr('Billing name','购方名称')+'<input class="app-input" name="name" value="'+esc(draft.name || '')+'" required maxlength="120" autocomplete="organization"></label>'+
      '<label class="acct-field">'+tr('Billing address','购方地址')+'<input class="app-input" name="address" value="'+esc(draft.address || '')+'" required maxlength="240" autocomplete="street-address"></label>'+
      '<label class="acct-check"><input type="checkbox" name="vatVendor" '+(draft.vatVendor?'checked':'')+'> '+tr('The recipient is VAT-registered','购方已登记 VAT')+'</label><label class="acct-field invoice-vat-input">'+tr('Recipient VAT number','购方 VAT 税号')+'<input class="app-input" name="vat" inputmode="numeric" maxlength="10" pattern="4[0-9]{9}" value="'+esc(draft.vat || '')+'" '+(draft.vatVendor?'required':'disabled')+'></label>'+
      '<button type="submit" class="rec-refresh">'+tr('Issue invoice','确认开票')+'</button></form>'+note+'</section>';
    return back+(error?note+'<button class="rec-refresh" data-account="invoice-retry">'+tr('Retry','重试')+'</button>':'<p role="status">'+tr('Loading invoice…','正在读取发票…')+'</p>');
  }
  return {open,leave,screen,save,retry:()=>fetchInvoice(ticket),back:()=>navigate(ticket?.from || 'orders'),
    async submit(v){draft={name:v.name,address:v.address,vatVendor:v.vatVendor==='on',vat:v.vat || ''};await fetchInvoice(ticket,draft);}};
}
