'use strict';

function stationExperience({tr,getAccount}) {
  let owner='',sheet;
  function syncOwner() {
    const current=getAccount().owner();
    if(current!==owner){closeSheet();owner=current;}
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
    const reserved=busy && gun.status==='RESERVED', inUse=gun.status==='CHARGING';
    const message=reserved ? tr('Station reports a reservation','桩端上报此枪已预约') :
      inUse ? tr('This connector is charging','此枪正在充电') :
      busy ? tr('Connector unavailable','此枪暂不可用') :
      ok ? tr('✓ Vehicle connected','✓ 已连接车辆') :
      tr('Waiting for plug confirmation','等待桩端确认插枪');
    let detail='';
    if(reserved)detail=tr('We could not confirm a reservation for your account. You can refresh this connector or choose another available one.',
      '尚未确认这笔预约属于你的账户。可刷新此枪状态，或选择现场空闲的另一把枪。');
    else if(inUse)detail=tr('If you started this session in AFE, open Orders to check it.','如果是你通过 AFE 启动的充电，可到「订单」查看。');
    else if(gun.status==='UNKNOWN')detail=tr('The station has not confirmed this connector’s status.','暂未取得桩端状态，可重新查询。');
    if(refreshed && !loading)detail+=(detail?' ':'')+tr('Status checked.','已重新查询。');
    const panelState=busy ? 'busy' : ok ? 'connected' : 'waiting';
    return '<div class="plug-panel" role="status" data-plug-state="'+panelState+'"><strong>'+message+'</strong>'+
      (detail?'<small>'+detail+'</small>':'')+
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
  return {syncOwner,connected,usable,stationPlugged,banner,showBinding,closeSheet};
}
