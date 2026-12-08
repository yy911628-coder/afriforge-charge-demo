'use strict';

const endedReading=s=>s?.status==='COMPLETED' || s?.status==='INVALID';
const isVehicleSoc=value=>Number.isFinite(value) && value>=0 && value<=100;
function driverMeter(previous,sample){
  if(sample?.state!=='MATCHED' || typeof sample.id!=='string' || previous && previous.id!==sample.id)return previous;
  const sampleAt=Date.parse(sample.updatedAt),previousAt=Date.parse(previous?.updatedAt);
  const stale=sampleAt<previousAt;
  const regresses=endedReading(previous) && !endedReading(sample) ||
    previous?.status==='ACTIVE' && ['PENDING','RESERVATION'].includes(sample.status);
  const next=(stale && !endedReading(sample)) || regresses?{...previous}:{...previous,...sample};
  if(previous?.updatedAt && !(Date.parse(next.updatedAt)>=Date.parse(previous.updatedAt)))next.updatedAt=previous.updatedAt;
  const sampleSocAt=Date.parse(sample.socAt),previousSocAt=Date.parse(previous?.socAt);
  const currentEnvelope=Number.isFinite(sampleAt) && (!Number.isFinite(previousAt) || sampleAt>=previousAt);
  const takeSoc=isVehicleSoc(sample.soc) && (!isVehicleSoc(previous?.soc) ||
    (Number.isFinite(previousSocAt)?sampleSocAt>previousSocAt || (sampleSocAt===previousSocAt && currentEnvelope):
      !Number.isFinite(previousAt) || currentEnvelope));
  const soc=takeSoc?sample.soc:previous?.soc;
  if(isVehicleSoc(soc))next.soc=soc;
  else delete next.soc;
  if(takeSoc && Number.isFinite(sampleSocAt))next.socAt=sample.socAt;
  else if(!takeSoc && Number.isFinite(previousSocAt))next.socAt=previous.socAt;
  else delete next.socAt;
  const values=[previous?.kwh,sample.kwh].filter(n=>Number.isFinite(n) && n>=0);
  if(values.length)next.kwh=Math.max(...values);
  const sameRegister=previous?.kwh===next.kwh,hasRegister=Number.isFinite(sample.kwh) && sample.kwh===next.kwh;
  const meterAt=Date.parse(sample.energyAt),lastMeterAt=Date.parse(previous?.energyAt);
  // A later provider measurement can timestamp a register that AFE first saw with a frozen clock.
  const corroborated=sameRegister && hasRegister && !!previous?.energyObservedAt && !sample.energyObservedAt &&
    Number.isFinite(meterAt) && (!Number.isFinite(lastMeterAt) || meterAt>lastMeterAt);
  if(sameRegister && previous?.energyAt && !corroborated)next.energyAt=previous.energyAt;
  else if(hasRegister && Number.isFinite(meterAt))next.energyAt=sample.energyAt;
  else delete next.energyAt;
  if(sameRegister && previous?.energyObservedAt && !corroborated)next.energyObservedAt=previous.energyObservedAt;
  else if(hasRegister && Number.isFinite(Date.parse(sample.energyObservedAt)) &&
      (!sameRegister || !Number.isFinite(lastMeterAt) || meterAt>=lastMeterAt))next.energyObservedAt=sample.energyObservedAt;
  else delete next.energyObservedAt;
  if(next.meterCost?.kwh!==next.kwh && previous?.meterCost?.kwh===next.kwh)next.meterCost=previous.meterCost;
  const power=sample.power, at=Date.parse(power?.at);
  if(Number.isFinite(at) && at<=Date.now() && Number.isFinite(power.kw) && (power.kw>=0 || power.source==='period')){
    const measured=power.source==='meter';
    if(measured || power.source==='period' || (['estimate','observed_average'].includes(power.source) && power.kw>0)){
      const key=measured?'reportedPower':power.source==='period'?'periodPower':'averagePower';
      const prior=previous?.[key];
      if(!prior || at>Date.parse(prior.at) || (at===Date.parse(prior.at) && (measured || power.source==='period' || prior.source==='observed_average')))next[key]=power;
    }
  }
  return next;
}
const driverSessionError=value=>value?.session_error===true || String(value?.status).toUpperCase()==='SESSION_ERROR' ||
  value?.session?.session_error===true || String(value?.session?.status).toUpperCase()==='SESSION_ERROR' || value?.observedSession?.session_error===true;
function driverStopTargetLabel(limit){
  if(!Number.isSafeInteger(limit?.value) || limit.value<=0)return '';
  if(limit.kind==='amount')return 'R'+(limit.value/100).toFixed(2);
  return limit.kind==='energy'?(limit.value/1000)+' kWh':'';
}
function productionCommands({tr, esc, pair, render, password, getOrder, getPayment, targetValid, acceptsStationStatus, sessionLocation, gunName,onStation,onCancelled,onSettled,onSessionError,onEarlyFailure,toast}) {
  const fields = ['country_code','party_id','location_id','evse_uid','connector_id'];
  const same = (a,b) => targetValid(a) && targetValid(b) && fields.every(key => a[key]===b[key]);
  const isoTime = input => typeof input==='string' && Number.isFinite(Date.parse(input));
  const flag = input => input == null || (typeof input==='string' && /^[A-Z0-9_]{1,48}$/.test(input));
  const when = input => isoTime(input) ? new Date(input).toISOString() : '';
  const sessionStates = ['NOT_STARTED','NOT_CHECKED','MATCHED','NOT_FOUND','AMBIGUOUS','INVALID_RECORD','LOOKUP_UNAVAILABLE'];
  const ocpiStates = ['PENDING','ACTIVE','COMPLETED','INVALID','RESERVATION'];
  let capability = null, data = null, busy = false, checkingAccess = false;
  let error = '', poll, displayTimer, displayRoot=null, lastSession=null, sending='', queuedStop=null, uncertain = false, stopUnconfirmed = false;
  let manualRefresh=false,meterValues=null,networkGeneration=0;
  let progress=null;
  const progressKey='afe.live-display.'+AFE_BASE_URL;
  function saveProgress(){
    if(!progress)return;
    try{sessionStorage.setItem(progressKey,JSON.stringify({id:progress.id,kwh:progress.shown,cents:progress.cents}));}catch{}
  }
  const siteClock=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Johannesburg',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  let cancelFlight=null,statusFlight=null,cancelExpected=false,cancelError=false,chargeWon=false,wait=null,waitTimer,openPrompt=null,lastLookup=0;
  const slowText=()=>tr('The charger is responding slowly. Check that the cable is plugged in. You can keep waiting, or cancel and scan again.','桩端响应较慢，请检查是否已插好枪。您可以继续等待，或取消后重新扫码。');
  const clockKey='afe.start-wait.'+AFE_BASE_URL;
  const submissionKey='afe.start-submission.'+AFE_BASE_URL;
  let submission;
  try{submission=JSON.parse(sessionStorage.getItem(submissionKey));}catch{}
  const checkingStart=()=>!!submission && submission.id===getOrder()?.id;
  function rememberSubmission(value){
    submission=value;
    try{if(value)sessionStorage.setItem(submissionKey,JSON.stringify(value));else sessionStorage.removeItem(submissionKey);}catch{}
  }
  function savedClock(){try{return JSON.parse(sessionStorage.getItem(clockKey));}catch{return null;}}
  function saveClock(){try{sessionStorage.setItem(clockKey,JSON.stringify(wait));}catch{}}
  function clear() {
    saveProgress();progress=null;
    clearTimeout(waitTimer);dismissPrompt();wait=null;cancelFlight=null;cancelExpected=false;cancelError=false;chargeWon=false;lastLookup=0;
    clearTimeout(poll);clearInterval(displayTimer);displayTimer=null;displayRoot=null;meterValues=null;manualRefresh=false;lastSession=null;sending='';queuedStop=null;
    data = null; error = ''; uncertain = false; stopUnconfirmed = false;
  }
  function safeResult(value,order) {
    if (typeof value.canCommand!=='boolean' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.attemptId) ||
        !targetValid(value.target) || (order.id && order.id!==value.attemptId) || (order.target && !same(order.target,value.target)) ||
        !sessionStates.includes(value.session?.state)) return false;
    const s=value.session;
    if(lastSession?.id && s.state==='MATCHED' && lastSession.id!==s.id)return false;
    if(value.observedSession?.state==='MATCHED' &&
       ((s.state==='MATCHED' && s.id!==value.observedSession.id) || (lastSession?.id && lastSession.id!==value.observedSession.id)))return false;
    if(s.state==='MATCHED' && String(s.status).toUpperCase()==='SESSION_ERROR'){
      s.status='COMPLETED';s.session_error=true;
    }
    if (s.state==='MATCHED' && (typeof s.id!=='string' || !s.id.trim() || !ocpiStates.includes(s.status))) return false;
    if (s.kwh!=null && (typeof s.kwh!=='number' || !Number.isFinite(s.kwh) || s.kwh<0)) return false;
    return [value.start,value.stop].every(command => command===null ||
      (command && isoTime(command.requestedAt) && flag(command.ack) && flag(command.callback) &&
        (command.acknowledgedAt==null || isoTime(command.acknowledgedAt)) &&
        (command.callbackAt==null || isoTime(command.callbackAt))));
  }
  function active() { return data?.session.state==='MATCHED' && data.session.status==='ACTIVE'; }
  function finished() { return endedReading(lastSession) || data?.session.state==='MATCHED' && endedReading(data.session); }
  function retainReading(value){
    const previousMeter=lastSession;
    // A status lookup already in flight may finish after the final billing notification.
    if(data?.attemptId===value.attemptId && data.wallet?.earlyStartFailure && finalBill() && value.wallet?.settlement!=='SETTLED')value.wallet=data.wallet;
    if(driverSessionError(value) || data?.session_error===true){
      value.session_error=true;
      if(value.session?.state==='MATCHED')value.session={...value.session,status:'COMPLETED'};
    }
    lastSession=driverMeter(driverMeter(lastSession,value.observedSession),value.session);
    if(value.session_error && lastSession)lastSession={...lastSession,status:'COMPLETED'};
    if(data?.attemptId===value.attemptId && Number.isSafeInteger(data.wallet?.estimatedCents) && value.wallet){
      const incoming=driverMeter(value.observedSession,value.session);
      if(!Number.isSafeInteger(value.wallet.estimatedCents) || (previousMeter && (!incoming || incoming.kwh<previousMeter.kwh || Date.parse(incoming.updatedAt)<Date.parse(previousMeter.updatedAt))))
        value.wallet.estimatedCents=data.wallet.estimatedCents;
    }
  }
  const finalBill=()=>data?.wallet?.settlement==='SETTLED' && Number.isSafeInteger(data.wallet.costCents);
  function freezeEarlyStart(id,reason){
    if(!data || data.attemptId!==id || getOrder()?.id!==id)return;
    clearTimeout(poll);clearTimeout(waitTimer);dismissPrompt();clearInterval(displayTimer);displayTimer=null;
    progress=null;meterValues=null;queuedStop=null;
    try{sessionStorage.removeItem(progressKey);}catch{}
    const changed=!finalBill() || data.wallet.earlyStartFailure!==reason;
    data.wallet={...data.wallet,settlement:'SETTLED',energyKwh:0,costCents:0,estimatedCents:0,earlyStartFailure:reason};
    if(changed && onStation())onSettled?.();
  }
  function reportIncident(value){
    if(value.wallet?.earlyStartFailure && value.wallet.settlement==='SETTLED' && value.wallet.energyKwh===0 && value.wallet.costCents===0){
      onEarlyFailure?.(value.attemptId,value.wallet.earlyStartFailure);
    }else if(value.session_error===true)onSessionError?.();
  }
  const cardDeclined=()=>data?.funding==='card' && data.wallet?.settlement==='PAYMENT_REQUIRED';
  const cardDeclineMessage=()=>tr('Your bank declined the card payment. Open this bill to pay with another card.','银行拒绝了本次扣款。请打开账单，选择另一张银行卡支付。');
  const knownActive=()=>lastSession?.status==='ACTIVE' || active();
  const closedStart=()=>data?.wallet?.settlement==='CLOSED_UNCONFIRMED' && !knownActive();
  const declined=result=>!!result && result!=='ACCEPTED' && result!=='TIMEOUT';
  const refused=c=>declined(c?.ack) || declined(c?.callback);
  const retryStop=()=>['REJECTED','FAILED','NOT_SUPPORTED','UNKNOWN_SESSION','EVSE_INOPERATIVE','EVSE_OCCUPIED'].includes(data?.stop?.callback ?? data?.stop?.ack);
  const canSendStop=()=>active() && !finished() && !finalBill() && (!data.stop || retryStop());
  const isClosed=()=>!!data && (data.cancellation==='CANCELLED' || finalBill() || cardDeclined() || closedStart() || data.wallet?.settlement==='REJECTED' ||
    (refused(data.start) && data.cancellation!=='REQUESTED' && !knownActive() && !finished()));
  function failureText(code) {
    if(code==='OVERDUE_ORDERS')return tr('Settle your unpaid bills in Orders before starting another charge.','请先前往订单中心结清欠款，再开始充电。');
    if(code==='STOP_CONDITION_NOT_CONFIRMED')return tr('The stop target could not be confirmed. Please try again.','后台未确认停充目标，请重试。');
    if(code==='HOSTED_STOP_TARGET_UNAVAILABLE')return tr('Choose wallet or a linked card to use an automatic stop target.','请选钱包或已绑定的银行卡使用自动停充。');
    if(code==='TARGET_RESERVATION_UNVERIFIED')return tr('AFE could not confirm your access to this connector. No start was sent. Ask the site operator to check it.','AFE 尚未确认你的账户可使用这把枪。此次启动指令未发送，请联系场站核对。');
    if(code==='TARGET_RESERVATION_LOOKUP_UNAVAILABLE')return tr('Reservation details are unavailable. Try again.','暂时无法读取桩端预约，请重新查询。');
    if(code==='TARGET_VEHICLE_NOT_CONNECTED')return tr('The station reports the cable is disconnected. Check the plug.','桩端上报尚未连接，请核对所选枪口并插紧。');
    if(code==='TARGET_EVSE_NOT_AVAILABLE')return tr('The station reports this connector is busy or unavailable.','桩端上报此枪正在使用或暂不可用，请核对枪口。');
    return '';
  }
  function mayStart(gun) {
    const p=getPayment();
    return data?.canCommand && !uncertain && !checkingStart() && !data.cancellation && !data.start && data.session.state==='NOT_STARTED' &&
      permitsCheckout(data.target) && ((['wallet','card'].includes(getOrder()?.funding) && data.funding===getOrder().funding) ||
      (p?.status==='AUTHORIZED' && p.attemptId===data.attemptId && same(p.target,data.target))) &&
      same(gun,data.target) && gun.standard==='IEC_62196_T2_COMBO' &&
      ((['AVAILABLE','PREPARING'].includes(gun.status) && gun.vehicle_connection==='CONNECTED') || acceptsStationStatus(gun));
  }
  function pollSoon(began=Date.now()) {
    clearTimeout(poll);
    const waitingForBill=['wallet','card'].includes(data?.funding) && !['SETTLED','REJECTED','PAYMENT_REQUIRED'].includes(data.wallet?.settlement);
    const followSession=data?.start && !finalBill() && !cardDeclined() && !closedStart() && data.cancellation!=='CANCELLED' &&
        (!finished() || waitingForBill) && (!refused(data.start) || knownActive() || data.cancellation==='REQUESTED');
    if (AFEMobile.online() && !document.hidden && (checkingStart() || followSession)) {
      const interval=active() && !data.stop && !uncertain?8000:(onStation() && !uncertain?2000:8000);
      poll=setTimeout(() => {
        if (document.hidden) return;
        if (!onStation() && document.activeElement?.matches('input,select')) {pollSoon();return;}
        void query(undefined,undefined,'live');
      },Math.max(350,interval-(Date.now()-began)));
    }
  }
  async function load() {
    if (!AFE_BASE_URL || checkingAccess) return;
    checkingAccess=true;
    try {
      const value=await AFEApi.commandCapabilities();
      const targets=value.targets===undefined && targetValid(value.target) ? [value.target] : value.targets;
      capability=Array.isArray(targets) && targets.every(targetValid)
        ? {enabled:value.enabled===true,targets,reason:value.reason} : {enabled:false,targets:[]};
    } catch { capability=null; }
    finally {checkingAccess=false;render();}
  }
  function waiting(){
    return !!data?.start && !isClosed() && !data.stop && !finished() && !chargeWon &&
      lastSession?.status!=='ACTIVE' && !(lastSession?.kwh>0) && data.cancellation!=='STARTED' &&
      !['AWAITING_CDR','PAYMENT_PENDING','PAYMENT_REQUIRED'].includes(data.wallet?.settlement);
  }
  function waitClock(){
    const id=getOrder()?.id;
    if(wait?.id===id)return wait;
    const saved=savedClock();
    wait=saved?.id===id && Number.isFinite(saved.at) && saved.at<=Date.now()?saved:{id,at:Date.now(),prompted:false};
    saveClock();
    return wait;
  }
  function dismissPrompt(){
    const dialog=openPrompt;openPrompt=null;
    if(dialog){dialog.close();dialog.remove();}
  }
  function showPrompt(kind){
    if(!onStation() || !waiting() || !data.canCommand || cancelFlight || data.cancellation==='REQUESTED')return;
    const order=getOrder();
    dismissPrompt();
    const dialog=document.createElement('dialog');openPrompt=dialog;
    dialog.className='start-cancel-dialog';dialog.setAttribute('aria-labelledby','start-cancel-question');
    const question=kind==='slow'?slowText():tr('Cancel this start? No fees have been incurred.','确定要取消启动吗？本次未产生费用。');
    dialog.innerHTML='<h2 id="start-cancel-question"></h2><div><button type="button" data-wait autofocus></button><button type="button" data-cancel></button></div>';
    dialog.querySelector('h2').textContent=question;
    const stay=dialog.querySelector('[data-wait]'),cancel=dialog.querySelector('[data-cancel]');
    stay.textContent=tr('Keep waiting','继续等待');cancel.textContent=tr('Cancel start','取消启动');
    stay.onclick=dismissPrompt;
    cancel.onclick=()=>{dismissPrompt();if(getOrder()!==order)return;if(kind==='slow')showPrompt('confirm');else void cancelStart();};
    dialog.oncancel=event=>{event.preventDefault();dismissPrompt();};
    document.body.append(dialog);dialog.showModal();
  }
  function syncWaitView(){
    clearTimeout(waitTimer);
    if(!onStation() || !waiting() || document.hidden || !AFEMobile.online() || !data.canCommand || cancelFlight || data.cancellation==='REQUESTED'){
      dismissPrompt();return;
    }
    const clock=waitClock(),elapsed=Math.max(0,Date.now()-clock.at);
    if(elapsed>=180000 && !clock.prompted){
      clock.prompted=true;
      saveClock();
      if(!openPrompt)showPrompt('slow');
    }else if(elapsed<180000){
      waitTimer=setTimeout(render,(elapsed<90000?90000:180000)-elapsed);
    }
  }
  function observeCancellation(value){
    if(chargeWon)return;
    if(!cancelExpected && value.start){
      const saved=wait || savedClock();
      if(saved && saved.id===getOrder()?.id && saved.requested)cancelExpected=true;
    }
    if(value.cancellation==='REQUESTED')cancelExpected=true;
    if(!cancelExpected && !cancelFlight)return;
    if(finished() && value.cancellation!=='CANCELLED' && value.cancellation!=='REQUESTED'){
      cancelFlight=null;cancelExpected=false;cancelError=false;dismissPrompt();waitClock().requested=false;saveClock();
      toast(tr('Charging has ended. Check this order for the final bill.','本次充电已结束，请查看订单账单。'));return;
    }
    if(active() || value.cancellation==='STARTED' || (value.session.state==='MATCHED' && value.session.kwh>0)){
      chargeWon=true;cancelFlight=null;cancelExpected=false;cancelError=false;dismissPrompt();
      waitClock().requested=false;
      saveClock();
      toast(tr('The station opened a session. Use Stop to end it.','桩端已建立会话。如需结束，请选择停止充电。'));
    }else if(value.cancellation==='CANCELLED'){
      cancelFlight=null;cancelExpected=false;dismissPrompt();waitClock().requested=false;saveClock();
      toast(tr('Start cancelled','已取消启动'));onCancelled();
    }
  }
  async function cancelStart(){
    const order=getOrder();
    if(!AFEMobile.online() || !order || !waiting() || !data.canCommand || cancelFlight || data.cancellation==='REQUESTED')return;
    const ticket={order};cancelFlight=ticket;cancelExpected=true;cancelError=false;render();
    waitClock().requested=true;
    saveClock();
    try{
      const value=await AFEApi.cancelStart(order.pass,data.target);
      if(cancelFlight!==ticket || getOrder()!==order)return;
      if(!safeResult(value,order) || !['REQUESTED','STARTED','CANCELLED'].includes(value.cancellation))throw new Error();
      // Finish any meter read already in flight before accepting a terminal cancellation.
      if(value.cancellation==='CANCELLED' && statusFlight){
        await statusFlight;
        if(cancelFlight!==ticket || getOrder()!==order)return;
      }
      retainReading(value);
      if(checkingStart() && (value.start || (value.session.state==='NOT_STARTED' && Date.now()-submission.at>=120000)))
        rememberSubmission(null);
      data=value;uncertain=false;observeCancellation(value);
      reportIncident(value);
    }catch(e){
      if(e?.code==='ORDER_ALREADY_ENDED' && cancelFlight===ticket){
        cancelExpected=false;waitClock().requested=false;saveClock();
        toast(tr('This order has already ended. Updating its final status.','本单已结束，正在更新最终状态。'));
      }
      if(cancelFlight===ticket && getOrder()===order)cancelError=true;
    }finally{
      if(cancelFlight===ticket)cancelFlight=null;
      if(getOrder()===order){render();if(!busy)void query();}
    }
  }
  async function query(replacement, storeOriginal,mode='normal') {
    const order=getOrder();
    if (!order || !AFE_BASE_URL || !AFEMobile.online()) return;
    if(busy){
      if(!replacement && statusFlight){
        if(mode==='manual'){manualRefresh=true;syncRefresh();}
        return statusFlight;
      }
      return;
    }
    clearTimeout(poll);
    const pass=replacement || order.pass;
    const generation=networkGeneration;
    const began=Date.now();
    let finishRead;
    const flight=new Promise(done=>{finishRead=done;});statusFlight=flight;
    busy=true;manualRefresh=mode==='manual';error='';syncRefresh();
    try {
      const value=await AFEApi.sessionStatus(pass,mode==='live');
      if (getOrder()!==order || generation!==networkGeneration) return;
      if (!safeResult(value,order) || (data && (value.attemptId!==data.attemptId || !same(value.target,data.target)))) {
        throw new ChargeApiError(502,'SESSION_ORDER_MISMATCH');
      }
      if (replacement) {
        if (!value.canCommand) throw new ChargeApiError(403,'ORIGINAL_OPERATOR_PASS_REQUIRED');
        storeOriginal(pass,value);
      }
      const wasSettled=finalBill();
      const wasActive=lastSession?.status==='ACTIVE',previousSettlement=data?.wallet?.settlement;
      retainReading(value);
      if (value.stop?.ack==='ACCEPTED' || value.stop?.callback==='ACCEPTED') stopUnconfirmed=false;
      // A read begun before the cancel POST must not undo an acknowledged cancellation request.
      if(data?.cancellation==='REQUESTED' && !value.cancellation)value.cancellation='REQUESTED';
      data=value; uncertain=false;lastLookup=Date.now();observeCancellation(value);pollSoon(began);
      if(wasActive!==(lastSession?.status==='ACTIVE') || previousSettlement!==data?.wallet?.settlement)window.dispatchEvent(new Event('afe-charge-update'));
      reportIncident(value);
      if((!value.session_error || value.wallet?.earlyStartFailure) && onStation() && ((!wasSettled && finalBill()) || (cardDeclined() && previousSettlement!=='PAYMENT_REQUIRED')))onSettled?.();
      return value;
    } catch(e) {
      if (getOrder()===order && generation===networkGeneration) { error=e instanceof ChargeApiError?e.code:'SESSION_STATUS_UNAVAILABLE'; uncertain=true;pollSoon(); }
    } finally {
      if(statusFlight===flight)statusFlight=null;
      finishRead(getOrder()===order && !uncertain?data:undefined);
      busy=false;manualRefresh=false;
      const stop=queuedStop;queuedStop=null;
      if(generation!==networkGeneration && AFEMobile.online() && getOrder()===order && !document.hidden)void query(undefined,undefined,'live');
      else if(stop===order && getOrder()===order && canSendStop() && !uncertain)void send('stop-charge');
      render();
    }
  }
  async function send(name,gun) {
    const order=getOrder();
    const starting=name==='start-charge';
    if (!order || !data?.canCommand || uncertain || !AFEMobile.online()) return;
    if(busy){
      if(!starting && !sending && canSendStop()){queuedStop=order;render();}
      return;
    }
    if (starting ? !mayStart(gun) : !canSendStop()) return;
    if(starting)rememberSubmission({id:order.id,at:Date.now()});
    clearTimeout(poll); busy=true; sending=name; error=''; render();
    try {
      const value=starting ? await AFEApi.startSession(order.pass,data.target,['wallet','card'].includes(order.funding),order.stopCondition) : await AFEApi.stopSession(order.pass,data.target);
      if (getOrder()!==order) return;
      if (!safeResult(value,order) || value.attemptId!==data.attemptId || !same(value.target,data.target) ||
          !(starting?value.start:value.stop)) throw new ChargeApiError(502,'COMMAND_RESULT_UNVERIFIED');
      retainReading(value);data=value;
      if(starting)rememberSubmission(null);
      reportIncident(value);
    } catch(e) {
      if (getOrder()===order) {
        error=e instanceof ChargeApiError?e.code:'COMMAND_DELIVERY_UNKNOWN'; uncertain=!starting || !failureText(error);
        if(starting && !uncertain)rememberSubmission(null);
        if (!starting) stopUnconfirmed=true;
      }
    } finally {busy=false;sending='';render();}
    if (getOrder()===order && (!uncertain || starting)) void query();
    else if(getOrder()===order)pollSoon();
  }
  function durationText(began) {
    if(!isoTime(began))return '—';
    const sec=Math.max(0,Math.floor((Date.now()-Date.parse(began))/1000));
    return [Math.floor(sec/3600),Math.floor(sec/60)%60,sec%60].map(n=>String(n).padStart(2,'0')).join(':');
  }
  function write(selector,text){
    const node=displayRoot?.querySelector(selector);
    if(node && node.textContent!==text)node.textContent=text;
  }
  function syncRefresh(){
    const button=displayRoot?.querySelector('[data-act="session-status"]');
    if(!button)return;
    button.disabled=manualRefresh || !!sending || !AFEMobile.online();
    button.setAttribute('aria-busy',String(manualRefresh));
    write('[data-act="session-status"]',manualRefresh?tr('Updating…','正在更新…'):tr('Refresh charging status','更新充电状态'));
  }
  // Only the charging monitor consumes this preview. Commands, balances and bills use meter readings.
  function energyTime(s){
    const meter=Date.parse(s?.energyAt),observed=Date.parse(s?.energyObservedAt);
    if(!Number.isFinite(observed))return meter;
    return Number.isFinite(meter)?Math.max(observed,meter):observed;
  }
  function hasMeterReading(s){
    // An ACTIVE Session may repeat its opening zero with a fresh status timestamp.
    if(!Number.isFinite(s?.kwh) || s.kwh<0)return false;
    return s.kwh>0 || endedReading(s) || !!s.reportedPower || !!s.periodPower || Number.isFinite(Date.parse(s.meterPeriodAt));
  }
  function liveNumbers(now,running,point){
    const s=lastSession || {},w=data.wallet || {},kwh=s.kwh,stamp=energyTime(s);
    if(!progress || progress.id!==data.attemptId){
      let saved;
      try{saved=JSON.parse(sessionStorage.getItem(progressKey));}catch{}
      const own=saved?.id===data.attemptId;
      progress={id:data.attemptId,shown:own && Number.isFinite(saved.kwh)?saved.kwh:0,
        cents:own && Number.isSafeInteger(saved.cents)?saved.cents:null,tick:now};
    }
    if(!hasMeterReading(s)){
      return {energy:progress.shown>0?progress.shown.toFixed(3):meterValues.energy,
        price:progress.shown>0 && progress.cents!=null?'R'+(progress.cents/100).toFixed(2):meterValues.price};
    }
    if(progress.anchor!==kwh){
      progress.hold=kwh<progress.shown;
      progress.anchor=kwh;progress.projected=kwh;progress.tick=now;
    }
    const powerAt=Date.parse(point?.at);
    if(running && !progress.hold && point?.kw>0 && (kwh>0 || point.source==='meter') &&
       now>=stamp && now-stamp<=30000 && now>=powerAt && now-powerAt<45000){
      const from=Math.max(progress.tick,stamp,powerAt,now-1500);
      progress.projected+=point.kw*Math.max(0,now-from)/3600000;
    }
    progress.tick=Math.max(progress.tick,now);
    progress.shown=Math.max(progress.shown,progress.projected);
    const base=s.meterCost?.kwh===kwh && Number.isSafeInteger(s.meterCost.cents)?s.meterCost.cents:w.estimatedCents;
    if(Number.isSafeInteger(base) && base>=0){
      const rate=w.ratePerKwh;
      const extra=Number.isFinite(rate) && rate>=0?Math.round((progress.projected-kwh)*rate*100):0;
      if(Number.isSafeInteger(base+extra))progress.cents=Math.max(progress.cents??0,base+extra);
    }
    return {energy:progress.shown.toFixed(3),
      price:progress.cents==null?null:'R'+(progress.cents/100).toFixed(2)};
  }
  function freshPower(point,now){
    const at=Date.parse(point?.at);
    return AFEMobile.online() && now>=at && now-at<45000;
  }
  function updateClock(){
    if(!displayRoot || document.hidden || !meterValues)return;
    write('[data-charge-duration]',durationText(lastSession?.startedAt));
    const now=Date.now(),stamp=energyTime(lastSession);
    if(Number.isFinite(stamp) && displayRoot.querySelector('[data-meter-time]')){
      const observed=stamp===Date.parse(lastSession.energyObservedAt) && stamp!==Date.parse(lastSession.energyAt);
      const label=observed?tr('AFE received the energy change at ','AFE 收到电量变化 '):
        now-stamp>=45000?tr('Waiting for a new meter reading · last reading ','等待新电表读数 · 上次读数 '):tr('Meter reading at ','电表读数时间 ');
      write('[data-meter-time]',label+siteClock.format(stamp));
    }
    let values=meterValues.awaitingBill?liveNumbers(now,false,null):meterValues;
    if(displayRoot.querySelector('[data-power-label]')){
      const sources=[lastSession.reportedPower,lastSession.periodPower,lastSession.averagePower].filter(Boolean);
      let livePoint=sources.find(point=>freshPower(point,now));
      const period=lastSession.periodPower;
      if(livePoint?.source==='meter' && period && Date.parse(period.at)>Date.parse(livePoint.at) &&
         Math.sign(period.kw)!==Math.sign(livePoint.kw) && freshPower(period,now))livePoint=period;
      const point=livePoint || sources.reduce((latest,p)=>!latest || Date.parse(p.at)>Date.parse(latest.at)?p:latest,null);
      let label=tr('Instantaneous power','瞬时功率'),note='';
      if(point){
        if(point.source==='period')label=point.kw<0?tr('Average power from vehicle','车辆回送平均功率'):tr('Reported average power','桩端平均功率');
        else if(point.source!=='meter')label=tr('Estimated average power','区间平均功率（估算）');
        if(!livePoint)label=tr('Last ','上次')+label;
        const decimals=point.source==='meter' || point.source==='period'?2:1;
        const reading=String(Number(point.kw.toFixed(decimals)));
        updateChargeNumber(displayRoot.querySelector('[data-power-number]'),reading);
        const source=point.source==='observed_average'?tr('From changes received by AFE · ','按 AFE 收到的电量变化估算 · '):
          point.source==='estimate'?tr('From meter readings · ','按电量变化估算 · '):tr('Charger reading · ','桩端读数 · ');
        note=source+siteClock.format(Date.parse(point.at));
      }
      write('[data-power-label]',label);
      write('[data-power-note]',note);
      const online=AFEMobile.online();
      const running=online && lastLookup>0 && active() && !uncertain && !data.stop && !queuedStop && sending!=='stop-charge' &&
        !data.wallet?.limitStop && !data.wallet?.lowBalanceStop;
      values=liveNumbers(now,running,livePoint);
      const sync=displayRoot.querySelector('[data-live-sync]');
      if(sync){
        const stale=Number.isFinite(stamp) && now-stamp>=45000;
        const hasReading=hasMeterReading(lastSession);
        const syncing=running && hasReading && !stale;
        sync.classList.toggle('syncing',syncing);
        write('[data-live-sync]',!online?tr('Sync paused · offline','同步已暂停 · 网络中断'):
          !hasReading?tr('Waiting for the first meter reading','等待首笔电表读数'):
          syncing?tr('Syncing live data…','数据实时同步中…'):
          stale?tr('Waiting for a new charger reading','等待桩端新读数'):tr('Checking charger status…','正在确认桩端状态…'));
      }
    }
    updateChargeNumber(displayRoot.querySelector('[data-meter-kwh]'),values.energy,tr('Waiting for energy reading','正在等候电量读数'));
    updateChargeNumber(displayRoot.querySelector('[data-meter-cost]'),values.price,tr('Waiting for cost','正在等候费用'));
  }
  function syncScreen(root){
    displayRoot=onStation()?root.querySelector('.session-view'):null;
    if(displayRoot && meterValues){
      const battery=displayRoot.querySelector('[data-charge-battery]');
      if(battery && isVehicleSoc(lastSession?.soc)){
        const percent=lastSession.soc+'%';
        updateChargeNumber(displayRoot.querySelector('[data-battery-percent]'),percent);
        if(battery.style.getPropertyValue('--soc')!==percent)battery.style.setProperty('--soc',percent);
        const at=Date.parse(lastSession.socAt);
        write('[data-battery-note]',tr('Last reported by the charger','桩端最近上报')+
          (Number.isFinite(at)?' · '+siteClock.format(at):''));
      }
      syncRefresh();updateClock();
    }
    const ticking=displayRoot && !document.hidden && !!displayRoot.querySelector('[data-charge-duration],[data-meter-time]');
    if(ticking && displayTimer==null)displayTimer=setInterval(updateClock,1000);
    if(!ticking && displayTimer!=null){clearInterval(displayTimer);displayTimer=null;}
  }
  function screen() {
    if(!data?.start)return '';
    const w=data.wallet || {}, s=lastSession, settled=finalBill();
    const matched=data.session.state==='MATCHED' && !uncertain;
    const ended=settled || finished() || ['AWAITING_CDR','PAYMENT_PENDING','PAYMENT_REQUIRED'].includes(w.settlement);
    const cancelled=data.cancellation==='CANCELLED';
    const closed=closedStart() || cancelled, failed=!ended && !knownActive() && (refused(data.start) || w.settlement==='REJECTED');
    const stopping=!ended && (queuedStop || sending==='stop-charge' || !!data.stop);
    const stopFailed=stopping && (refused(data.stop) || stopUnconfirmed || data.stop?.callback==='TIMEOUT');
    const receiving=matched && active() && ((Number.isFinite(s?.kwh) && s.kwh>0) ||
      (s?.reportedPower?.kw>0 && freshPower(s.reportedPower,Date.now())));
    const confirmed=matched || data.start.callback==='ACCEPTED';
    const amount=c=>'R'+(c/100).toFixed(2);
    const gun=gunName(data.target) || tr('connector','充电枪');
    const zero=settled && w.energyKwh===0 && w.costCents===0;
    let heading,message='';
    if(cancelled){heading=tr('Start cancelled','已取消启动');}
    else if(closed){heading=tr('Order closed','订单已关闭');message=tr('The charger did not confirm the start in time. No debit.','桩端启动超时，本次未扣款。');}
    else if(ended){
      heading=settled?tr('Charging bill','充电账单'):tr('Charging ended','充电已结束');
      if(zero)message=tr('No energy delivered. You were charged R0.00.','本次未充入电量，已扣 R0.00');
      else if(settled)message=getOrder()?.useTestCredit?tr('Paid with station test credit.','已使用本站试充额度结算。'):tr('Payment settled.','本单已结算。');
      else if(cardDeclined())message=cardDeclineMessage();
      else if(w.settlement==='PAYMENT_PENDING')message=tr('Checking the bank card payment.','正在核实本次银行卡扣款。');
      else if(s?.status==='INVALID')message=tr('The station marked this session invalid. Contact the station.','桩端将本次会话标为无效，请联系场站。');
      else message=tr('Waiting for the final bill from the station.','正在等待桩端最终账单。');
    }else if(retryStop() && active()){heading=tr('Stop declined','桩端拒绝了停充请求');message=tr('The session is still open. Tap Retry stop or use Stop on the charger.','本次会话尚未结束。请点“重新停止充电”，或在桩屏上停止。');}
    else if(stopFailed){heading=tr('Stop unconfirmed','停止结果待确认');message=tr('Check the charger display. If it is still charging, use Stop on the charger.','请核对桩屏。若仍在充电，请在桩屏停止。');}
    else if(stopping){heading=tr('Stopping charging','正在停止充电');message=tr('Waiting for the charger to finish.','正在等待桩端结束');}
    else if(failed){heading=tr('Charging could not start','充电未启动');message=tr('The operator or charger declined the start. Check the charger display.','桩端或运营平台已拒绝启动，请查看桩屏提示。');}
    else if(s?.status==='ACTIVE' || chargeWon || data.cancellation==='STARTED'){
      if(!matched || !AFEMobile.online()){
        heading=tr('Checking charging status','正在核实充电状态');
        message=tr('Check the charger display for the current status.','当前状态请以桩屏为准。');
      }else if(receiving){
        heading=tr('Charging','正在充电');
      }else{
        heading=tr('Waiting for power delivery','等待确认出电');
        message=tr('The station opened a session. Check the charger display while AFE waits for confirmation of power delivery.','桩端已建立会话。AFE 正在等待出电读数，当前进度请看桩屏。');
      }
    }
    else if(uncertain){heading=tr('Checking charging status','正在核实充电状态');message=tr('Waiting for current readings from the charger.','正在核实桩端最新读数。');}
    else if(confirmed){heading=tr('Waiting for meter readings','等待电表读数');message=tr('The charger accepted the start. Waiting for the meter.','桩端已受理，等待电表读数');}
    else{
      heading=tr("Start submitted for {0}", "已提交 {0}启动请求").replace('{0}', () => gun);
      message=data.start.callback==='TIMEOUT'?tr('Charger response timed out. Check this order.','桩端回应超时，请查看本次订单。'):
        data.start.ack==='ACCEPTED'?tr('The operator received your request. Waiting for the charger.','平台已收到请求，正在等待桩端确认。'):
        tr('Waiting for the operator to acknowledge your request.','正在等待平台确认收到请求。');
    }
    const elapsed=Date.now()-Date.parse(data.start.requestedAt);
    const longWait=!closed && !settled && !receiving && (elapsed>=30000 || failed || stopFailed || data.start.callback==='TIMEOUT');
    const mayCancel=data.canCommand && waiting();
    const cancelling=!!cancelFlight || data.cancellation==='REQUESTED';
    if(mayCancel && onStation() && Date.now()-waitClock().at>=90000)message=slowText();
    if(cancelling && !active())message=tr('Cancellation requested. Waiting for the charger to confirm the result.','已申请取消，正在核对桩端是否已启动。');
    if(cancelError && mayCancel && !cancelling)message=tr('Could not confirm cancellation. Refresh or try cancelling again.','暂时无法确认取消结果，请刷新状态或重试。');
    const metric=(label,key,unit='')=>'<div><span>'+label+'</span><strong><b data-meter-'+key+'></b>'+(unit?'<small>'+unit+'</small>':'')+'</strong></div>';
    const energy=ended && Number.isFinite(w.energyKwh)?w.energyKwh:s?.kwh;
    const haveReading=(ended && Number.isFinite(w.energyKwh)) || hasMeterReading(s);
    const finalCost=Number.isSafeInteger(w.costCents) && w.costCents>=0;
    const covered=settled?Math.max(0,w.costCents-(w.shortfallCents || 0)-(w.operatorReviewCents || 0)):null;
    const unknown=ended?tr('Unavailable','未提供'):null;
    const price=settled?amount(covered):finalCost?amount(w.costCents):haveReading && Number.isSafeInteger(w.estimatedCents)?amount(w.estimatedCents):unknown;
    const awaitingBill=ended && !finalCost;
    meterValues={energy:haveReading && Number.isFinite(energy)?(energy===0?'0.00':String(Number(energy.toFixed(3)))):unknown,price,awaitingBill};
    const liveEstimate=(s?.status==='ACTIVE' && !ended) || awaitingBill;
    const energyLabel=finalCost && Number.isFinite(w.energyKwh)?tr('Billed energy','账单电量'):liveEstimate?
      tr('Estimated energy','预估电量'):tr('Metered energy','已计量电量');
    let body=closed || failed?'':'<div class="session-meters">'+metric(energyLabel,'kwh','kWh')+
      metric(settled?tr('Amount charged','实扣金额'):finalCost?tr('Final cost','最终费用'):tr('Estimated cost','预估费用'),'cost')+'</div>';
    if(s?.status==='ACTIVE' && !ended){
      body+='<p class="session-live-sync" role="status" data-live-sync></p>';
      const power=s.reportedPower || s.periodPower || s.averagePower;
      const powerValue=power?'<b data-power-number></b> kW':tr('Waiting for station data','等待场站读数');
      body+='<div class="session-live-details"><div><span data-power-label></span><strong data-power-value>'+powerValue+'</strong><small data-power-note></small></div><div><span>'+tr('Elapsed time','充电时长')+'</span><strong data-charge-duration></strong></div></div>';
      if(s.kwh>0 && Number.isFinite(energyTime(s)))body+='<p class="session-sample" data-meter-time></p>';
    }
    if(!closed && !failed && !ended){
      const label='<span>'+tr('Vehicle battery (SOC)','车辆电量（SOC）')+'</span>';
      if(isVehicleSoc(s?.soc)){
        body+='<div class="session-soc"><div class="session-battery" aria-hidden="true"><i data-charge-battery></i></div><div>'+label+
          '<strong><b data-battery-percent></b></strong><small data-battery-note></small></div></div>';
      }else{
        body+='<div class="session-soc"><div>'+label+(haveReading?'':'<b class="meter-skeleton" aria-hidden="true"></b>')+
          '<small>'+tr('Waiting for station data','等待场站读数')+'</small></div></div>';
      }
    }
    if(w.shortfallCents>0)body+='<p>'+tr('Outstanding balance','本单待补金额')+' '+amount(w.shortfallCents)+'</p>';
    if(w.operatorReviewCents>0)body+='<p>'+tr('Pending operator review','待运营核对差额')+' '+amount(w.operatorReviewCents)+'</p>';
    if(w.lowBalanceStop && !stopFailed && !ended && !closed)message=tr('The wallet is running low. AFE requested a stop.','钱包余额接近用尽，AFE 已申请停充。');
    const limit=driverStopTargetLabel(getOrder()?.stopCondition);
    if(limit)body+='<p>'+tr('Automatic stop target','自动停充目标')+' · '+limit+'</p>';
    if(w.limitStop && stopping && !stopFailed)message=tr('Your target was reached. Waiting for the charger to stop.','已达到自动停充目标，正在等待桩端停止。');
    const place=sessionLocation(data.target);
    const stationPhone=data.target.location_id==='ZA41020001000001'?'<a class="text-action" href="tel:+27687259103">'+tr('Contact station','联系场站')+'</a>':'';
    const help=longWait?'<div class="session-help"><button class="text-action" type="button" data-page="order-info">'+tr('View this order','查看本次订单')+'</button>'+stationPhone+'</div>':'';
    return '<section class="app-card rec-card session-view"><h1>'+heading+'</h1>'+
      (place?'<p class="session-place">'+esc(place)+'</p>':'')+body+
      (message?(cardDeclined()?'<p class="payment-alert" role="alert">':'<p class="session-message" role="status">')+(!ended && !closed && !failed && !stopFailed?'<i class="session-spinner" aria-hidden="true"></i>':'')+message+'</p>':'')+help+
      (cardDeclined()?'<button type="button" class="rec-refresh" data-page="order-info">'+tr('View unpaid bill','查看待支付账单')+'</button>':
        isClosed()?'<button type="button" class="rec-refresh" data-act="rescan-closed">'+tr('Scan again','重新扫码')+'</button>':'')+
      (ended || closed || failed?'<button type="button" class="text-action" data-act="close-payment">'+tr('Done','完成')+'</button>':'')+
      (!isClosed()?'<button class="rec-refresh" type="button" data-act="session-status">'+tr('Refresh charging status','更新充电状态')+'</button>':'')+
      (mayCancel?'<button type="button" class="text-action cancel-start" data-act="cancel-start"'+(cancelling?' disabled aria-busy="true"':!AFEMobile.online()?' disabled':'')+'>'+(cancelling?tr('Cancelling...','正在取消...'):tr('Cancel start','取消启动'))+'</button>':'')+
      (!data.canCommand && !ended && !closed && !failed?'<button class="rec-refresh" type="button" data-account="order" data-id="'+esc(getOrder().id)+'">'+tr('Resume charge controls','恢复本次充电操作')+'</button>':'')+'</section>';
  }
  function sessionFooter() {
    if(!data?.start || isClosed() || finished() || ['AWAITING_CDR','PAYMENT_PENDING','PAYMENT_REQUIRED'].includes(data.wallet?.settlement) || lastSession?.status!=='ACTIVE' || !data.canCommand)return '';
    const stopping=queuedStop || sending==='stop-charge' || (data.stop && !retryStop());
    return '<button type="button" class="station-primary session-stop" data-act="stop-charge"'+(stopping || uncertain || !active() || !AFEMobile.online()?' disabled':'')+'>'+
      (stopping ? tr('Stop requested','已申请停止充电') : retryStop()?tr('Retry stop','重新停止充电'):tr('Stop charging','停止充电'))+'</button>';
  }
  function button(action,label) {
    return '<button class="rec-refresh" type="button" data-act="'+action+'"'+(busy?' disabled':'')+'>'+label+'</button>';
  }
  function detail(label,c,stationView) {
    if (!c) return '';
    const timestamp=(en,zh,value)=>stationView?'':pair(tr(en,zh),when(value));
    return '<h3>'+label+'</h3><dl class="rec-details">'+timestamp('Requested UTC','请求时间 UTC',c.requestedAt)+
      pair(tr('CPO response','CPO 受理结果'),c.ack)+timestamp('Acknowledged UTC','受理时间 UTC',c.acknowledgedAt)+
      pair(tr('Command result','指令回调结果'),c.callback)+timestamp('Callback UTC','回调时间 UTC',c.callbackAt)+'</dl>';
  }
  function card(gun,stationView=false) {
    const order=getOrder();
    const readiness = permitsCheckout(gun) ? tr('Remote commands are enabled for this connector.','此枪口已开通远程启停。')
      : capability?.reason==='PRODUCTION_APP_USER_NOT_CONFIGURED' && listed(gun)
        ? tr('Connector configured. Remote charging awaits AFE’s operator identity.','此枪口已配置，远程启停待确认 AFE 的服务商身份。')
        : tr('Remote charging is unavailable for this connector.','此枪口的远程启停暂不可用。');
    if (!order) return '<p>'+readiness+'</p>';
    let body='';
    if (data) {
      const s=data.session;
      if (s.state==='MATCHED') body+='<dl class="rec-details">'+(stationView?'':pair(tr('CPO session','CPO 会话'),s.id))+
        pair(tr('Session status','会话状态'),s.status)+pair(tr('Metered energy','已计量电量'),s.kwh!=null ? s.kwh+' kWh' : '')+'</dl>';
      else if (data.start) body+='<p>'+tr('Session verification','会话核验')+' · '+esc(s.state)+'</p>';
      if(['wallet','card'].includes(data.funding) && data.wallet){
        const w=data.wallet,amount=c=>'R'+(c/100).toFixed(2);
        if(cardDeclined())body+='<p class="payment-alert" role="alert">'+cardDeclineMessage()+'</p><button type="button" class="rec-refresh" data-page="order-info">'+tr('View unpaid bill','查看待支付账单')+'</button>';
        if(data.funding==='card' && w.settlement==='PAYMENT_PENDING')body+='<p role="status">'+tr('Checking the card payment with Peach…','正在向 Peach 核实扣款。')+'</p>';
        if(w.lowBalanceStop)body+='<p role="status">'+tr('AFE requested a stop because the wallet balance is running low.','余额接近用尽，AFE 已请求停充。')+'</p>';
        if(Number.isSafeInteger(w.costCents))body+='<dl class="rec-details">'+pair(tr('Final charging cost','最终充电费'),amount(w.costCents))+
          (w.shortfallCents?pair(tr('Shortfall on this order','本单待补差额'),amount(w.shortfallCents)):'')+'</dl>';
        else if(finished())body+='<p>'+tr('Waiting for the final charging bill.','正在等待海汇德的最终账单。')+'</p>';
        else if(Number.isSafeInteger(w.estimatedCents))body+='<dl class="rec-details">'+pair(tr('Estimated metered cost','按已计量电量估算'),amount(w.estimatedCents))+'</dl>';
      }
      body+=detail('START_SESSION',data.start,stationView)+detail('STOP_SESSION',data.stop,stationView);
      const stopFailed=[data.stop?.ack,data.stop?.callback].some(v=>v && v!=='ACCEPTED');
      if (active() && (stopUnconfirmed || stopFailed || (data.stop && (uncertain || !data.stop.ack)))) {
        body+='<p role="alert">'+tr('The session is still active. Use Stop on the charger or ask the site operator to end the session.','会话仍在充电。请在桩屏选择“停止充电”，或联系现场运营人员结束本次会话。')+'</p>';
      }
      if (!data.canCommand && ((capability?.enabled && getPayment()?.status==='AUTHORIZED') || (data.start && !finished()))) {
        body+='<button type="button" class="rec-refresh" data-account="order" data-id="'+esc(order.id)+'">'+tr('Resume charge controls','恢复本次充电操作')+'</button>';
      } else if (!stationView && mayStart(gun)) {
        body+=button('start-charge',tr('Start charging','启动充电'));
      } else if (canSendStop() && data.canCommand && !uncertain) {
        body+=button('stop-charge',tr('Stop charging','停止充电'));
      }
    }
    if (error) body+='<p role="alert">'+(failureText(error) || tr('Status unavailable','暂无状态')+' <small>('+esc(error)+')</small>')+'</p>';
    if (AFE_BASE_URL) body+=button('session-status',tr('Check charging status','查询充电状态'));
    if (!permitsCheckout(gun) && !data?.start) body+='<p>'+readiness+'</p>';
    return '<section class="rec-card"><h3>'+tr('Remote charging','远程充电')+'</h3>'+body+'</section>';
  }
  document.addEventListener('visibilitychange',()=>{
    if(progress)progress.tick=Date.now();
    if(document.hidden){saveProgress();clearInterval(displayTimer);displayTimer=null;clearTimeout(poll);return;}
    if(getOrder() && (data?.start || checkingStart())){if(onStation())render();void query(undefined,undefined,'live');}
  });
  window.addEventListener('pagehide',saveProgress);
  window.addEventListener('afe-connectivity',()=>{
    if(progress)progress.tick=Date.now();
    lastLookup=0;
    networkGeneration++;clearTimeout(poll);queuedStop=null;
    if(!AFEMobile.online()){dismissPrompt();clearTimeout(waitTimer);}
    else if(getOrder() && !document.hidden && !isClosed())void query(undefined,undefined,'live');
    render();
  });
  function listed(gun) { return capability?.targets.some(t=>same(t,gun))===true; }
  function permitsCheckout(gun) { return capability?.enabled===true && listed(gun); }
  return {load,query,send,card,screen,syncScreen,sessionFooter,failureText,syncWaitView,freezeEarlyStart,
    earlyCandidate:()=>data?.start && !isClosed() && !(lastSession?.kwh>0) && !data.stop?{id:data.attemptId,startedAt:data.start.requestedAt}:null,
    showCancel:()=>showPrompt('confirm'),
    acceptIncident(value){
      const order=getOrder();
      if(!order || !driverSessionError(value) || !safeResult(value,order))return false;
      retainReading(value);data=value;uncertain=false;lastLookup=Date.now();pollSoon();reportIncident(value);return true;
    },
    settlementView:id=>data?.attemptId===id && id?{...data.wallet,energyKwh:data.wallet?.energyKwh??lastSession?.kwh,
      session_error:data.session_error===true,stopCondition:getOrder()?.stopCondition}:null,
    pendingRead:()=>statusFlight,recentStatus:id=>!uncertain && data?.attemptId===id && Date.now()-lastLookup<3000?data:null,
    lastProblem:()=>checkingStart()?tr('Checking whether the charger received your start request…','正在核实桩端是否收到启动请求…'):failureText(error),clear,permitsCheckout,mayStart,isClosed,hasEvidence:()=>!!data,isBusy:()=>busy,hasStart:()=>!!data?.start};
}
