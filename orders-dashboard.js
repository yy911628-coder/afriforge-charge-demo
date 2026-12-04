'use strict';

function ordersDashboard({root,tr,esc,render,api,owner,getPage,sessionLocation,getPayments,recentFailure}){
  const ranges=[['7d','Last 7 days','近 7 天'],['30d','Last 30 days','近 30 天'],['year','This year','今年'],['all','All time','全部时间']];
  const views=[['summary','Overview','总览'],['spend','Spend','花费'],['energy','Energy','电量']];
  const dayMs=86400000;
  const dayKey=ms=>new Date(ms).toISOString().slice(0,10);
  const today=()=>dayKey(Date.now()+7200000);
  const calendarIcon='<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="16" rx="3"/><path d="M7.5 3v5m9-5v5m-13 3.5h17"/></svg>';
  const labels={COMPLETED:['Completed','已完成'],CANCELLED:['Cancelled','已取消'],NO_ENERGY:['No energy delivered','未充入'],
    REJECTED:['Start declined','启动失败'],CLOSED_UNCONFIRMED:['Start timed out','启动超时已关闭'],CANCEL_PENDING:['Cancelling start','正在取消启动'],
    IN_PROGRESS:['Starting or charging','启动或充电中'],AWAITING_CDR:['Awaiting bill','待出账'],PAYMENT_PENDING:['Confirming payment','扣款待确认'],
    PAYMENT_REQUIRED:['Payment due','待支付'],NOT_STARTED:['Not started','待启动'],UNVERIFIED:['Awaiting verification','待核对']};
  let uid='',range='7d',from='',to='',sort='latest',metric='summary',revision=0,liveRevision=0,timer;
  let report=null,rows=[],cursor=null,more=false,failed=false,moreError=false,dateDialog=null;
  let unpaidOwner='',unpaidTotal=null,walletOverdue=0,unpaidPages=1;
  let current=null,live=null,liveError=false,grant=null,selectedDetail=null;
  const money=n=>Number.isSafeInteger(n)?'R '+(n/100).toFixed(2):'—';
  const energy=n=>Number.isFinite(n)?String(Number(n.toFixed(3)))+' kWh':'—';
  const unpaid=o=>o.payment_status==='UNPAID' || ((o.settlement || o.status)==='PAYMENT_REQUIRED' && o.outstandingCents>0);
  const label=o=>unpaid(o)?tr('Unpaid','待支付'):o.earlyStartFailure && confirmedEarlyStart(o)?tr('Start failed','启动失败'):tr(...(labels[o.status] || labels.UNVERIFIED));
  const badge=o=>'<span'+(unpaid(o)?' class="order-unpaid-badge"':'')+'>'+label(o)+'</span>';
  const station=o=>esc(sessionLocation(o.target) || tr('Charging station','充电站'));
  const datetime=o=>esc(new Date(o.createdAt).toLocaleString(tr('en-ZA','zh-CN'),{dateStyle:'medium',timeStyle:'short',timeZone:'Africa/Johannesburg'}));
  const act=(name,text,id='')=>'<button type="button" class="text-action" data-account="'+name+'" data-id="'+esc(id)+'">'+text+'</button>';
  const visible=()=>!!uid && uid===owner() && getPage()==='orders';
  const unpaidView=()=>!!owner() && owner()===unpaidOwner;
  function showUnpaid(){unpaidOwner=owner();if(visible())enter();}
  function leave(){++revision;++liveRevision;clearTimeout(timer);grant=null;dateDialog?.close();}
  function enter(){
    leave();
    if(uid!==owner()){uid=owner();range='7d';from='';to='';sort='latest';metric='summary';selectedDetail=null;}
    rows=[];report=null;current=null;live=null;liveError=false;unpaidTotal=null;walletOverdue=0;unpaidPages=1;cursor=null;failed=false;more=false;moreError=false;
    if(visible()){
      if(unpaidView())void loadUnpaid();
      else {void load(range);void pollCurrent();}
    }
  }
  async function loadUnpaid(append=false){
    if(!visible() || !unpaidView() || (append && (!cursor || more)))return;
    const version=++revision;
    clearTimeout(timer);more=append;moreError=false;failed=false;render();
    try{
      const keep=new Map((append?rows:[]).map(order=>[order.id,order]));
      let after=append?cursor:null,read=0,page;
      // Refresh previously expanded pages together so the list does not shrink mid-scroll.
      do{
        page=await api('/me/orders/unpaid'+(after?'?after='+encodeURIComponent(after):''));
        if(version!==revision || !visible() || !unpaidView())return;
        if(!Array.isArray(page.orders) || page.currency!=='ZAR' || !Number.isSafeInteger(page.totalOverdueCents) || page.totalOverdueCents<0)throw Error();
        for(const order of page.orders)if(unpaid(order))keep.set(order.id,order);
        after=page.next;read++;
      }while(!append && after && read<unpaidPages);
      rows=[...keep.values()];unpaidPages=append?unpaidPages+1:read;
      unpaidTotal=page.totalOverdueCents;walletOverdue=page.walletOverdueCents || 0;cursor=after;
    }catch{
      if(version!==revision)return;
      if(append)moreError=true;else {failed=true;rows=[];cursor=null;unpaidTotal=null;walletOverdue=0;}
    }finally{
      if(version===revision && visible() && unpaidView()){
        more=false;render();
        if(!document.hidden && AFEMobile.online() && rows.some(o=>o.settlement==='PAYMENT_PENDING'))timer=setTimeout(()=>loadUnpaid(),15000);
      }
    }
  }
  function query(){
    const params=new URLSearchParams({range});
    if(range==='custom'){params.set('from',from);params.set('to',to);}
    return '?'+params.toString();
  }
  async function load(next,background=false){
    if(!(next==='custom' || ranges.some(([key])=>key===next)) || !visible())return;
    range=next;
    const version=++revision,period=query();
    more=false;moreError=false;
    if(!background){rows=[];report=null;cursor=null;failed=false;render();}
    try{
      const [summary,history]=await Promise.all([api('/me/orders/insights'+period+'&series=1'),api('/me/orders/history'+period+'&sort='+sort)]);
      if(version!==revision || !visible())return;
      if(!summary.totals || !summary.period || !Array.isArray(summary.days) || !Array.isArray(history.orders))throw new Error();
      const last=background && history.next?rows.findIndex(o=>o.id===history.next):-1;
      if(last>=0 && last<rows.length-1){
        const known=new Set(history.orders.map(o=>o.id));rows=history.orders.concat(rows.slice(last+1).filter(o=>!known.has(o.id)));
      }else{rows=history.orders;cursor=history.next;}
      recentFailure?.(history.orders.find(o=>o.earlyStartFailure));
      report=summary;failed=false;
    }catch{if(version===revision && visible() && (!background || !report))failed=true;}
    finally{if(version===revision && visible())render();}
  }
  async function loadMore(){
    if(!cursor || more || !visible())return;
    const version=revision;more=true;moreError=false;render();
    try{
      const page=await api('/me/orders/history'+query()+'&sort='+sort+'&after='+encodeURIComponent(cursor));
      if(version!==revision || !visible())return;
      const known=new Set(rows.map(o=>o.id));
      rows=rows.concat(page.orders.filter(o=>!known.has(o.id)));cursor=page.next;
    }catch{if(version===revision)moreError=true;}
    finally{if(version===revision){more=false;render();}}
  }
  async function pollCurrent(){
    clearTimeout(timer);
    if(!visible() || document.hidden || !AFEMobile.online())return;
    if(unpaidView())return loadUnpaid();
    const version=++liveRevision,valid=()=>version===liveRevision && visible();
    let refreshHistory=false;
    try{
      const response=await api('/me/orders/current');
      if(!valid())return;
      const former=current?.id;
      current=response.current;liveError=false;
      if(former!==current?.id){live=null;grant=null;refreshHistory=!!former;}
      if(current){
        const id=current.id;
        if(grant?.attemptId!==id){
          const recovered=await api('/me/orders/'+encodeURIComponent(id)+'/resume','POST',{});
          if(!valid())return;
          grant=recovered;
        }
        if(!valid() || grant?.attemptId!==id)return;
        const value=getPayments().recentStatus(id) || await AFEApi.sessionStatus(grant.pass,true);
        if(!valid())return;
        if(value.attemptId!==id || !['country_code','party_id','location_id','evse_uid','connector_id'].every(k=>current.target?.[k]===value.target?.[k]))throw new Error();
        if(value.wallet?.earlyStartFailure)recentFailure?.({...value.wallet,id});
        if(driverSessionError(value)){
          await getPayments().resume(grant,value);
          if(!valid())return;
        }
        if(['SETTLED','CANCELLED','REJECTED','CLOSED_UNCONFIRMED','AWAITING_CDR','PAYMENT_PENDING','PAYMENT_REQUIRED'].includes(value.wallet?.settlement) ||
           value.cancellation==='CANCELLED' || (value.session?.state==='MATCHED' && ['COMPLETED','INVALID'].includes(value.session.status))){
          current=null;live=null;refreshHistory=true;
        }else{
          const meter=driverMeter(driverMeter(live?.meter,value.observedSession),value.session);
          const estimate=Math.max(live?.estimate??-1,value.wallet?.estimatedCents??-1);
          live={...value,meter,estimate:estimate<0?null:estimate};liveError=['LOOKUP_UNAVAILABLE','AMBIGUOUS','INVALID_RECORD'].includes(value.session?.state);
        }
      }
    }catch{if(valid())liveError=true;}
    finally{
      if(valid()){
        if(!more && (refreshHistory || (!current && rows.some(o=>['IN_PROGRESS','AWAITING_CDR','PAYMENT_PENDING'].includes(o.status)))))void load(range,true);else render();
        if(!document.hidden && AFEMobile.online())timer=setTimeout(pollCurrent,current?3500:15000);
      }
    }
  }
  document.addEventListener('visibilitychange',()=>{if(visible()){if(document.hidden){++liveRevision;clearTimeout(timer);}else void pollCurrent();}});
  window.addEventListener('afe-connectivity',()=>{
    if(!visible())return;
    ++liveRevision;clearTimeout(timer);
    if(AFEMobile.online() && !document.hidden){void pollCurrent();if(!unpaidView())void load(range,true);}
  });
  const facts=o=>'<dl class="order-facts"><div><dt>'+tr('Energy delivered','充入电量')+'</dt><dd>'+energy(o.energyKwh)+'</dd></div><div><dt>'+
    tr('Amount charged','实际扣费')+'</dt><dd>'+money(o.paidCents)+'</dd></div></dl>';
  function historyRow(o){
    return '<article class="app-card history-order"><header><h3>'+station(o)+'</h3>'+badge(o)+'</header><time>'+datetime(o)+'</time>'+facts(o)+
      (unpaid(o)?'<p class="order-unpaid-amount">'+tr('Outstanding','待支付金额')+' <strong>'+money(o.outstandingCents)+'</strong></p>':'')+
      (o.useTestCredit && Number.isSafeInteger(o.fundedCents)?'<small>'+tr('Paid from test credit','试充额度抵扣')+' '+money(o.fundedCents)+'</small>':'')+
      act('history-order',tr('View order','查看订单'),o.id)+'</article>';
  }
  function pinned(){
    if(!current)return liveError?'<p role="status">'+tr('Current charging status unavailable.','暂时无法获取当前充电状态。')+'</p>':'';
    const matched=live?.meter?.status==='ACTIVE';
    const heading=matched?tr('Currently charging','当前充电中'):liveError?tr('Checking current order','正在核实本次充电'):tr('Current order · waiting for charger','当前订单 · 等待桩端');
    return '<button class="orders-current" type="button" data-act="return-charge" data-id="'+esc(current.id)+'"><span class="orders-current-title"><strong>'+heading+'</strong> '+station(current)+' <b aria-hidden="true">›</b></span>'+
      '<span>'+tr('Energy delivered','已充电量')+' <b data-order-energy></b> · '+tr('Estimated cost','预估费用')+' <b data-order-estimate></b></span></button>';
  }
  function syncOrderMeter(root){
    const meters=root.querySelector('[data-order-energy]');if(!meters || !current)return;
    const kwh=live?.meter?.kwh??current.energyKwh,price=root.querySelector('[data-order-estimate]');
    updateChargeNumber(meters,kwh>0?energy(kwh):null,tr('Waiting for energy reading','正在等候电量读数'));
    updateChargeNumber(price,kwh>0 && Number.isSafeInteger(live?.estimate)?money(live.estimate):null,tr('Waiting for cost','正在等候费用'));
  }
  const locale=()=>tr('en-ZA','zh-CN');
  const dateLabel=(iso,options={year:'numeric',month:'short',day:'numeric'})=>
    new Intl.DateTimeFormat(locale(),{...options,timeZone:'UTC'}).format(new Date(iso+'T00:00:00Z'));
  function rangeText(start,end){
    if(!start)return tr('All time','全部时间');
    if(start===end)return dateLabel(start);
    const short={month:'short',day:'numeric'};
    return dateLabel(start,start.slice(0,4)===end.slice(0,4)?short:undefined)+' – '+dateLabel(end);
  }
  function setDates(start,end){
    if(!start || !end || start>end || end>today())return;
    from=start;to=end;void load('custom');
  }
  function openDates(mode){
    if(dateDialog || !visible())return;
    const dialog=document.createElement('dialog'),last=today();
    let single=mode==='day' || (mode!=='interval' && (!from || from===to || range!=='custom'));
    const initialFrom=range==='custom'?from:single?last:(report?.period.from || last);
    const initialTo=range==='custom'?to:last;
    dialog.className='orders-date-sheet';dialog.setAttribute('aria-labelledby','orders-date-title');
    dialog.innerHTML='<form><header><h2 id="orders-date-title" tabindex="-1">'+tr('Choose dates','选择日期')+'</h2><button type="button" data-close aria-label="'+tr('Close','关闭')+'">×</button></header>'+
      '<div class="oi-switch" role="group" aria-label="'+tr('Selection mode','选择方式')+'"><button type="button" data-mode="day">'+tr('One day','指定某天')+'</button><button type="button" data-mode="interval">'+tr('Date range','日期区间')+'</button></div>'+
      '<div class="oi-date-inputs"><label><span data-start-label></span><input name="from" type="date" required max="'+last+'" value="'+initialFrom+'"></label>'+
      '<label data-end-label>'+tr('End date','结束日期')+'<input name="to" type="date" max="'+last+'" value="'+initialTo+'"></label></div>'+
      '<div class="oi-quick-days"><button type="button" data-shortcut="0">'+tr('Today','今天')+'</button><button type="button" data-shortcut="1">'+tr('Yesterday','昨天')+'</button></div>'+
      '<p class="oi-zone">'+tr('Dates use South African time (UTC+2).','日期按南非当地时间（UTC+2）。')+'</p><button type="submit" class="oi-apply">'+tr('Show orders','查看订单')+'</button></form>';
    document.body.append(dialog);dateDialog=dialog;
    const form=dialog.querySelector('form'),start=form.elements.namedItem('from'),end=form.elements.namedItem('to');
    function display(){
      dialog.querySelector('[data-mode="day"]').setAttribute('aria-pressed',String(single));
      dialog.querySelector('[data-mode="interval"]').setAttribute('aria-pressed',String(!single));
      dialog.querySelector('[data-start-label]').textContent=single?tr('Date','日期'):tr('Start date','开始日期');
      dialog.querySelector('[data-end-label]').hidden=single;end.disabled=single;end.required=!single;end.min=start.value;
    }
    function apply(startDate,endDate){dialog.close();setDates(startDate,endDate);}
    dialog.addEventListener('click',e=>{
      const control=e.target.closest('button');
      if(control?.hasAttribute('data-close'))dialog.close();
      else if(control?.dataset.mode){single=control.dataset.mode==='day';display();}
      else if(control?.hasAttribute('data-shortcut')){
        const date=dayKey(Date.parse(last+'T00:00:00Z')-Number(control.dataset.shortcut)*dayMs);apply(date,date);
      }
    });
    start.addEventListener('input',()=>{end.min=start.value;});
    form.addEventListener('submit',e=>{e.preventDefault();if(form.reportValidity())apply(start.value,single?start.value:end.value);});
    dialog.addEventListener('close',()=>{dialog.remove();if(dateDialog===dialog)dateDialog=null;
      if(visible())root.querySelector('[data-account="orders-dates"]')?.focus({preventScroll:true});
    },{once:true});
    display();dialog.showModal();dialog.querySelector('h2').focus();
  }
  function selectMetric(next,focus=false){
    if(!views.some(([key])=>key===next) || !visible())return;
    metric=next;render();
    if(focus)root.querySelector('[data-account="orders-metric"][data-id="'+next+'"]')?.focus({preventScroll:true});
  }
  function action(op,id){
    if(!visible())return;
    if(op==='orders-unpaid')return showUnpaid();
    if(op==='orders-all'){unpaidOwner='';return enter();}
    if(op==='orders-unpaid-refresh')return loadUnpaid();
    if(op==='orders-unpaid-more')return loadUnpaid(true);
    if(op==='orders-more')return loadMore();
    if(op==='orders-range')return load(range);
    if(op==='orders-dates')return openDates();
    if(op==='orders-metric')return selectMetric(id,true);
    if(op==='orders-bucket'){
      const [start,end]=id.split('/');setDates(start,end);
    }
  }
  root.addEventListener('change',event=>{
    const field=event.target;
    if(!visible())return;
    if(field.matches('[data-oi-range]')){
      const choice=field.value;
      if(choice==='day' || choice==='interval'){field.value=range;openDates(choice);}
      else void load(choice);
    }
    if(field.matches('[data-oi-sort]') && ['latest','oldest'].includes(field.value)){sort=field.value;void load(range);}
  });
  let touch=null;
  root.addEventListener('touchstart',e=>{
    touch=visible() && e.touches.length===1 && e.target.closest('.oi-panel') && !e.target.closest('.oi-plot')?e.touches[0]:null;
  },{passive:true});
  root.addEventListener('touchcancel',()=>{touch=null;},{passive:true});
  root.addEventListener('touchend',e=>{
    if(!touch)return;
    const dx=e.changedTouches[0].clientX-touch.clientX,dy=e.changedTouches[0].clientY-touch.clientY;touch=null;
    if(Math.abs(dx)<45 || Math.abs(dx)<Math.abs(dy)*1.4)return;
    const index=views.findIndex(([key])=>key===metric)+(dx<0?1:-1);
    if(views[index])selectMetric(views[index][0]);
  },{passive:true});
  function metricRow(icon,title,value,extra=''){
    return '<div class="oi-stat"><i aria-hidden="true">'+driverIcon(icon,17)+'</i><div><dt>'+title+'</dt><dd>'+value+'</dd>'+extra+'</div></div>';
  }
  function overview(){
    const {totals,durationSeconds,timedSessions}=report;
    const quantity=new Intl.NumberFormat(locale(),{maximumFractionDigits:3}).format(totals.energyKwh);
    const duration=!timedSessions && totals.sessions?tr('Unreported','未上报'):
      durationSeconds>0 && durationSeconds<60?tr('<1 min','不足 1 分钟').replace('<','&lt;'):Math.round(durationSeconds/60)+tr(' min',' 分钟');
    const partial=timedSessions>0 && timedSessions<totals.sessions?'<small>'+tr('Reported for ','有时长的订单 ')+timedSessions+' / '+totals.sessions+'</small>':'';
    const avg=totals.energyKwh>0?'R '+(totals.spendCents/100/totals.energyKwh).toFixed(2):'—';
    return '<div class="oi-summary"><section class="oi-energy"><span class="oi-energy-icon">'+driverIcon('bolt',21)+'</span><div><h2>'+tr('Energy charged','累计充入电量')+'</h2>'+
      '<strong>'+quantity+' <small>kWh</small></strong><p>'+totals.sessions+' '+tr(totals.sessions===1?'session':'sessions','次充电')+'</p></div></section>'+
      '<dl class="oi-stats">'+metricRow('wallet',tr('Amount paid','实际花费'),money(totals.spendCents))+
      metricRow('clock',tr('Charging time','充电时长'),duration,partial)+metricRow('bolt',tr('Avg paid / kWh','平均实付 / kWh'),avg)+'</dl></div>';
  }
  // Keep short periods daily and make wider totals readable on a phone.
  function chartBuckets(){
    const {from:start,to:end}=report.period;
    if(!start)return {unit:'day',items:[]};
    const stamp=d=>Date.parse(d+'T00:00:00Z'),span=(stamp(end)-stamp(start))/dayMs+1;
    const unit=span<=31?'day':span<=731?'month':'year',length={day:10,month:7,year:4}[unit];
    const values=new Map();
    for(const day of report.days){
      const key=day.date.slice(0,length),n=metric==='spend'?day.spendCents:day.energyKwh;
      values.set(key,(values.get(key) || 0)+n);
    }
    const items=[];
    for(let ms=stamp(start);ms<=stamp(end);){
      const date=new Date(ms),key=dayKey(ms).slice(0,length);
      const next=new Date(ms);
      if(unit==='day')next.setUTCDate(date.getUTCDate()+1);
      else if(unit==='month')next.setUTCMonth(date.getUTCMonth()+1,1);
      else next.setUTCFullYear(date.getUTCFullYear()+1,0,1);
      const until=Math.min(stamp(end),next.getTime()-dayMs);
      const options=unit==='day'?{month:'short',day:'numeric'}:unit==='month'?{month:'short',year:'numeric'}:{year:'numeric'};
      const short=unit==='day'?{day:'numeric'}:unit==='month'?{month:'short'}:{year:'numeric'};
      const from=dayKey(ms),to=dayKey(until);
      items.push({from,to,label:dateLabel(from,options),tick:dateLabel(from,short),value:values.get(key) || 0});
      ms=next.getTime();
    }
    return {unit,items};
  }
  function trend(){
    const cash=metric==='spend',title=cash?tr('Spend','花费'):tr('Energy','电量');
    const {items,unit}=chartBuckets(),value=cash?money:energy;
    const unitName=unit==='day'?tr('Per day','按日'):unit==='month'?tr('Per month','按月'):tr('Per year','按年');
    const heading='<header class="oi-chart-head"><span class="oi-chart-icon">'+driverIcon(cash?'wallet':'bolt')+'</span><div><h2>'+title+'</h2><small>'+unitName+' · '+(cash?'ZAR':'kWh')+'</small></div>'+
      '<strong>'+value(cash?report.totals.spendCents:report.totals.energyKwh)+'</strong></header>';
    const max=Math.max(0,...items.map(item=>item.value));
    if(!max)return heading+'<div class="oi-empty-chart">'+(cash?tr('No spending in this period yet','这段时间暂无实际花费'):tr('No energy delivered in this period yet','这段时间暂无充入电量'))+'</div>';
    const bars=items.map((item,i)=>{
      const name=item.label+' · '+value(item.value);
      const showTick=items.length<=8 || i%Math.ceil(items.length/7)===0 || i===items.length-1;
      return '<button type="button" data-account="orders-bucket" data-id="'+item.from+'/'+item.to+'" aria-label="'+esc(name)+'" title="'+esc(name)+'">'+
        '<span class="oi-bar-track"><i style="height:'+(item.value/max*100).toFixed(3)+'%"'+(item.value?' class="positive"':'')+'></i></span><small aria-hidden="true">'+(showTick?esc(item.tick):'&nbsp;')+'</small></button>';
    }).join('');
    return heading+'<div class="oi-chart"><div class="oi-scale"><small>'+value(max)+'</small><small>0</small></div><div class="oi-plot" role="group" aria-label="'+tr('Select a period to see its orders','选择图中的日期查看订单')+'">'+bars+'</div></div>';
  }
  function screen(){
    if(unpaidView()){
      const balances=unpaidTotal!==null?'<p class="order-unpaid-amount">'+tr('Total outstanding','总欠费')+' <strong>'+money(unpaidTotal)+'</strong></p>':'';
      const listing=failed?'<p class="oi-message" role="alert">'+tr('Could not load unpaid bills.','暂时无法读取待支付账单。')+act('orders-unpaid-refresh',tr('Retry','重试'))+'</p>':
        unpaidTotal===null?'<p class="oi-message" role="status">'+tr('Loading unpaid bills…','正在读取待支付账单…')+'</p>':
        rows.length?'<div class="oi-records">'+rows.map(historyRow).join('')+'</div>':unpaidTotal===0?'<p class="oi-no-orders">'+tr('No unpaid bills.','目前没有待支付账单。')+'</p>':'';
      return '<div class="orders-dashboard">'+act('orders-all','‹ '+tr('All orders','全部订单'))+'<h1>'+tr('Unpaid orders','待支付订单')+'</h1>'+balances+listing+
        (walletOverdue>0?'<button type="button" class="rec-refresh" data-page="wallet">'+tr('Top up wallet to cover','前往钱包充值以补缴')+' '+money(walletOverdue)+'</button>':'')+
        (moreError?'<p role="alert">'+tr('Could not load the next page.','暂时无法读取下一页。')+'</p>':'')+
        (cursor?'<button type="button" class="rec-refresh" data-account="orders-unpaid-more"'+(more?' disabled':'')+'>'+tr('Load more','加载更多')+'</button>':'')+'</div>';
    }
    const options=ranges.map(([key,en,zh])=>'<option value="'+key+'"'+(range===key?' selected':'')+'>'+tr(en,zh)+'</option>').join('');
    const selected=range==='custom'?'<option value="custom" selected>'+esc(rangeText(from,to))+'</option>':'';
    const rangeFilter='<label class="oi-pill oi-period"><select data-oi-range aria-label="'+tr('Statistics period','统计时段')+'">'+options+selected+
      '<option value="day">'+tr('Choose a day…','指定某天…')+'</option><option value="interval">'+tr('Date range…','自定义区间…')+'</option></select></label>';
    const tabs='<div class="oi-switch" role="group" aria-label="'+tr('Chart view','统计视图')+'">'+views.map(([key,en,zh])=>
      '<button type="button" data-account="orders-metric" data-id="'+key+'" aria-pressed="'+(metric===key)+'">'+tr(en,zh)+'</button>').join('')+'</div>';
    const dateText=range==='custom'?rangeText(from,to):report?.period.from?rangeText(report.period.from,report.period.to):
      range==='all'?tr('All dates','所有日期'):tr('Choose dates','选择日期');
    const historyControls='<div class="oi-history-controls"><button class="oi-pill oi-date" type="button" data-account="orders-dates">'+calendarIcon+'<span>'+esc(dateText)+'</span></button>'+
      '<label class="oi-pill"><select data-oi-sort aria-label="'+tr('Order sort','订单排序')+'"><option value="latest"'+(sort==='latest'?' selected':'')+'>'+tr('Latest first','最新在前')+'</option><option value="oldest"'+(sort==='oldest'?' selected':'')+'>'+tr('Oldest first','最早在前')+'</option></select></label></div>';
    const history=rows.filter(o=>o.id!==current?.id);
    let records=history.map(historyRow).join('');
    if(report && !records)records='<div class="oi-no-orders">'+driverIcon('plug',28)+'<p>'+tr('No orders in this period','这段时间没有订单')+'</p></div>';
    const panel=failed?'<div class="oi-message" role="alert">'+tr('Could not load orders.','暂时无法读取订单。')+act('orders-range',tr('Retry','重试'))+'</div>':
      !report?'<div class="oi-message" role="status">'+tr('Loading orders…','正在读取订单…')+'</div>':metric==='summary'?overview():trend();
    return '<div class="orders-dashboard"><h1>'+tr('Charging insights','充电统计')+'</h1>'+pinned()+'<div class="oi-period-row">'+rangeFilter+act('orders-unpaid',tr('Unpaid orders','待支付订单'))+'</div>'+
      '<section class="oi-panel" aria-label="'+tr('Charging statistics','充电数据')+'">'+panel+'</section>'+tabs+
      '<section class="oi-history"><h2>'+driverIcon('clock',21)+tr('Charge history','充电记录')+'</h2>'+historyControls+
      '<p class="oi-zone">'+tr('By order start date · South African time (UTC+2)','按订单发起日统计 · 南非时间（UTC+2）')+'</p>'+
      (records?'<div class="oi-records">'+records+'</div>':'')+(moreError?'<p role="alert">'+tr('Could not load the next page.','暂时无法读取下一页。')+'</p>':'')+
      (cursor?'<button type="button" class="rec-refresh" data-account="orders-more"'+(more?' disabled':'')+'>'+tr(more?'Loading…':'Load more',more?'正在读取…':'加载更多')+'</button>':'')+'</section></div>';
  }
  return {enter,leave,showUnpaid,action,screen,syncOrderMeter,current:()=>current,
    select(id){selectedDetail=uid===owner()?rows.find(o=>o.id===id):null;return !!selectedDetail;},
    selected:()=>uid===owner()?selectedDetail:null,
    detail:(detail=(uid===owner()?selectedDetail:null),paymentPanel='')=>detail && '<button class="text-action" data-page="orders">‹ '+tr('Orders','订单')+'</button><h1>'+tr('Order details','订单详情')+'</h1><section class="app-card rec-card">'+
      '<h2>'+station(detail)+'</h2><p>'+datetime(detail)+' · '+badge(detail)+'</p>'+facts(detail)+(Number.isSafeInteger(detail.costCents)?'<p>'+tr('Final bill','最终账单')+' '+money(detail.costCents)+'</p>':'')+(detail.useTestCredit && Number.isSafeInteger(detail.fundedCents)?
      '<p>'+tr('Paid from test credit','试充额度抵扣')+' '+money(detail.fundedCents)+'</p>':'')+
      ((detail.outstandingCents??detail.shortfallCents)>0?'<p>'+tr('Outstanding balance','本单待补金额')+' '+money(detail.outstandingCents??detail.shortfallCents)+'</p>':'')+
      (detail.operatorReviewCents?'<p>'+tr('Pending operator review','待运营核对差额')+' '+money(detail.operatorReviewCents)+'</p>':'')+
      (detail.earlyStartFailure && confirmedEarlyStart(detail)?'<p class="order-incident">'+earlyStartMessage(detail.earlyStartFailure,tr)+'</p>':
        detail.session_error?'<p class="order-incident">'+tr('Charging was interrupted at the charger.','桩端异常断开，充电已中断。')+'</p>':'')+
      (detail.stopCondition?'<p>'+tr('Automatic stop target','自动停充目标')+' · '+
        driverStopTargetLabel(detail.stopCondition)+
        (detail.limitStop?' · '+tr('Stop requested at target','达到目标后已请求停充'):'')+'</p>':'')+
      (detail.lowBalanceStop?'<p>'+tr('Low-balance stop requested','已请求低余额停充')+'</p>':'')+
      (detail.preauthAmount?'<p>'+tr('Card preauthorisation','银行卡预授权')+' R '+esc(detail.preauthAmount)+'</p>':'')+paymentPanel+invoiceAction(detail,tr,esc)+'</section>'};
}
