'use strict';

function stationExperience({tr,getAccount}) {
  let owner='',sheet;
  let lookup=null;
  const fields=['country_code','party_id','location_id','evse_uid','connector_id'];
  const sameGun=(a,b)=>fields.every(k=>typeof a?.[k]==='string' && a[k]===b?.[k]);
  const billId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const recentEnd=at=>Date.now()-Date.parse(at)>=0 && Date.now()-Date.parse(at)<=10*60*1000;
  function syncOwner() {
    const current=getAccount().owner();
    if(current!==owner){closeSheet();lookup=null;owner=current;}
  }
  function resetLookup(){lookup=null;}
  function endedOrder(gun){
    const bill=lookup?.bill;
    return bill && recentEnd(bill.endedAt) && owner===getAccount().owner() && gun?.status==='CHARGING' && sameGun(gun,lookup.gun)?bill:null;
  }
  async function checkOccupied(gun,force=false){
    syncOwner();
    if(!owner || gun?.status!=='CHARGING'){resetLookup();return;}
    if(!lookup || !sameGun(lookup.gun,gun))lookup={gun,bill:null,checkedAt:0};
    const slot=lookup;
    if(slot.flight)return slot.flight;
    if(!force && !slot.following && Date.now()-slot.checkedAt<30000)return;
    const valid=()=>lookup===slot && owner===getAccount().owner();
    slot.flight=(async()=>{
      try{
        if(force || !slot.listAt || Date.now()-slot.listAt>=30000){
          const {orders}=await AFEApi.account('/me/orders');
          if(!valid())return;
          slot.order=orders.find(o=>sameGun(o.target,gun));
          slot.listAt=Date.now();
        }
        const order=slot.order;
        slot.bill=null;slot.following=false;
        if(!order || !billId.test(order.id))return;
        let endedAt=order.endedAt, settlement=order;
        if(!endedAt && ['IN_PROGRESS','AWAITING_CDR'].includes(order.settlement)){
          slot.following=true;
          const grant=slot.grant?.attemptId===order.id?slot.grant:await AFEApi.account('/me/orders/'+order.id+'/resume','POST',{});
          if(!valid() || grant.attemptId!==order.id || !sameGun(grant.target,gun) || !/^[\w-]{43}$/.test(grant.pass))return;
          slot.grant=grant;
          const live=await AFEApi.sessionStatus(grant.pass,true);
          if(!valid() || live.attemptId!==order.id || !sameGun(live.target,gun) || live.session?.state!=='MATCHED')return;
          endedAt=live.session.endedAt;
          if(live.wallet?.settlement==='SETTLED')settlement=live.wallet;
        }
        if(!recentEnd(endedAt))return;
        slot.following=false;
        slot.bill={id:order.id,endedAt,zero:settlement.settlement==='SETTLED' && settlement.energyKwh===0 && settlement.costCents===0};
        if(settlement.earlyStartFailure)getAccount().recentFailure?.({...settlement,id:order.id,endedAt});
      }catch{if(valid()){slot.bill=null;slot.listAt=0;slot.grant=null;}}
      finally{slot.checkedAt=Date.now();slot.flight=null;}
    })();
    return slot.flight;
  }
  function stationPlugged(gun) {
    return !!gun && gun.reportsPlugOnReserved===true && gun.status==='RESERVED' && gun.vehicle_connection!=='DISCONNECTED';
  }
  function connected(gun) {
    return !!gun && (gun.vehicle_connection==='CONNECTED' || stationPlugged(gun));
  }
  function usable(gun) {
    return !!gun && gun.standard==='IEC_62196_T2_COMBO' && (['AVAILABLE','PREPARING'].includes(gun.status) ||
      (gun.reportsPlugOnReserved===true && gun.status==='RESERVED'));
  }
  function banner(gun,{loading=false,refreshed=false}={}) {
    if(!gun)return '';
    const ok=connected(gun), busy=!usable(gun);
    const reserved=busy && gun.status==='RESERVED', inUse=gun.status==='CHARGING', bill=endedOrder(gun);
    const message=reserved ? tr('Station reports a reservation','桩端上报此枪已预约') :
      bill ? tr('Your last session on this connector has ended','你在此枪的上一笔充电已结束') :
      inUse ? tr('Station reports this connector occupied','场站上报此枪被占用') :
      busy ? tr('Connector unavailable','此枪暂不可用') :
      ok ? tr('✓ Vehicle connected','✓ 已连接车辆') :
      tr('Waiting for plug confirmation','等待桩端确认插枪');
    let detail='';
    if(reserved)detail=tr('We could not confirm a reservation for your account. You can refresh this connector or choose another available one.',
      '尚未确认这笔预约属于你的账户。可刷新此枪状态，或选择现场空闲的另一把枪。');
    else if(bill)detail=(bill.zero?tr('No energy delivered. Charge R0.00. ','本单未充入电量，费用 R0.00。'):'')+
      tr('The station still reports this connector occupied. Wait for it to become available.','场站仍上报占用，请等待枪口恢复可用。');
    else if(inUse)detail=tr('The station has not released this connector. Check the charger display for the current session.','场站尚未释放此枪，请以桩屏确认是否正在供电。');
    else if(gun.status==='UNKNOWN')detail=tr('The station has not confirmed this connector’s status.','暂未取得桩端状态，可重新查询。');
    if(inUse && Number.isFinite(Date.parse(gun.statusUpdatedAt))){
      detail+=' '+tr('Station status updated at ','场站状态更新时间 ')+new Date(gun.statusUpdatedAt).toLocaleTimeString('en-GB',{timeZone:'Africa/Johannesburg'});
    }else if(refreshed && !loading)detail+=(detail?' ':'')+tr('Status checked.','已重新查询。');
    const panelState=busy ? 'busy' : ok ? 'connected' : 'waiting';
    return '<div class="plug-panel" role="status" data-plug-state="'+panelState+'"><strong>'+message+'</strong>'+
      (detail?'<small>'+detail+'</small>':'')+
      (bill?'<button type="button" data-act="connector-bill">'+tr('View this order','查看本次订单')+'</button>':'')+
        ((busy || !ok) ? '<button type="button" data-act="refresh-gun"'+(loading?' disabled':'')+'>'+
          tr(loading?'Checking…':'Refresh connector status',loading?'正在查询…':'刷新枪口状态')+'</button>' : '')+'</div>';
  }
  function closeSheet(){if(sheet?.open)sheet.close();}
  function showBinding() {
    const account=getAccount();
    if(sheet?.open || !account.active())return;
    const dialog=document.createElement('dialog'),opener=document.activeElement;
    sheet=dialog;
    dialog.className='bind-sheet';dialog.setAttribute('aria-labelledby','bind-heading');
    dialog.innerHTML='<div class="sheet-handle"></div><div class="sheet-heading"><h2 id="bind-heading">'+tr('Link a bank card','绑定银行卡')+'</h2>'+
      '<button type="button" data-close aria-label="'+tr('Close','关闭')+'">×</button></div>'+account.cardBinding();
    document.body.append(dialog);
    dialog.querySelector('[data-close]').onclick=()=>dialog.close();
    dialog.addEventListener('click',event=>{
      if(event.target!==dialog)return;
      const b=dialog.getBoundingClientRect();
      if(event.clientY<b.top || event.clientY>b.bottom || event.clientX<b.left || event.clientX>b.right)dialog.close();
    });
    dialog.addEventListener('close',()=>{
      dialog.remove();if(sheet===dialog)sheet=null;
      if(opener?.isConnected)opener.focus({preventScroll:true});
      else document.querySelector('[data-charge-card]')?.focus({preventScroll:true});
    },{once:true});
    dialog.addEventListener('submit',event=>void account.submit(event));
    dialog.showModal();
  }
  function earlyCandidate(gun){
    const order=lookup?.order;
    return order && owner===getAccount().owner() && sameGun(gun,order.target) && !lookup.bill &&
      ['IN_PROGRESS','AWAITING_CDR'].includes(order.settlement) && !(order.energyKwh>0)?order:null;
  }
  return {syncOwner,connected,usable,stationPlugged,banner,showBinding,closeSheet,checkOccupied,resetLookup,endedOrder,earlyCandidate};
}
