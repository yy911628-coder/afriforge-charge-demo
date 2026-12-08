/* Production Hardhitter station catalog for Safari and installed iPhone web apps. */
(() => {
  'use strict';
  const root = document.getElementById('live-charge');
  const homeView = document.getElementById('driver-home-view');
  const pageView = document.getElementById('driver-page-view');
  const navRoot = document.getElementById('driver-navigation');
  const idFields = ['country_code','party_id','location_id','evse_uid','connector_id'];
  const rivoniaSite = {country_code:'ZA', party_id:'AFE', id:'ZA41020001000001'};
  const rivoniaGuns = [
    ['A','ZA41020001000001000100','ZA4102000100000100010001'],
    ['B','ZA41020001000001000101','ZA4102000100000100010101']
  ];
  let locations = [], sourceTime = '', stationKey = '', connectorKey = '';
  let loading = false, catalogError = '', manuallySelected = false;
  let pendingScan = null, autoPick = false, launchAtStation = true;
  let pendingPaymentReturn=null;
  let billingCheck=null,scanAfterLogin=null,dialogOwner='';
  const admissionDialog=document.getElementById('charge-admission');
  let scanIssue = null, checkedGun = '', scannedSiteKey = '';
  let plugTimer, catalogRequest;
  const tr = AFELanguage.translate;
  document.documentElement.lang = AFELanguage.current().locale;

  // Old payment returns and stored attempts belong to their original environment.
  // Preserve the local record for reconciliation, without opening it or sending its credentials.
  function hasPriorSession() {
    const url = new URL(location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    const returnKeys = ['afe_return', 'attempt'];
    const paymentReturn = returnKeys.some(key => fragment.has(key) || url.searchParams.has(key));
    if (paymentReturn) {
      url.hash = '';
      for (const key of returnKeys) url.searchParams.delete(key);
      history.replaceState(null, '', url.pathname + url.search);
      return true;
    }
    try {
      for (let i = 0; i < localStorage.length; i++) {
        if (localStorage.key(i)?.startsWith('afe.sandbox.peach.v1.')) return true;
      }
    } catch {}
    return false;
  }
  const payments = productionPayments({tr, esc, pair, render, getAccount:()=>account,getGun:()=>selectedGun(),onStation:()=>page==='station',sessionLocation,gunName,navigate});
  const account=driverAccount({root:pageView,tr,esc,navigate,render,getPage:()=>page,getPayments:()=>payments,
    getChargeConnector:()=>page==='station' ? connectorKey : '',sessionLocation});
  function showAdmission(cents){
    const hasBill=Number.isSafeInteger(cents) && cents>0;
    dialogOwner=account.owner();
    admissionDialog.querySelector('h2').textContent=hasBill?tr('Payment restricted','支付受限'):tr('Could not check your bills','暂时无法核对账单');
    const message=hasBill?tr("You have R{0} in unpaid bills. Please settle them before charging.", "您有 R{0} 的历史账单尚未支付。请结清欠款后继续充电。").replace('{0}', () => (cents/100).toFixed(2)):
      tr('Check your connection and try again.','请检查网络后重试。');
    admissionDialog.querySelector('p').textContent=message;
    admissionDialog.querySelector('[data-dismiss]').textContent=tr('Close','关闭');
    const pay=admissionDialog.querySelector('[data-pay]');
    pay.textContent=tr('Pay now','去支付');pay.hidden=!hasBill;
    if(!admissionDialog.open)admissionDialog.showModal();
  }
  admissionDialog.querySelector('[data-dismiss]').onclick=()=>admissionDialog.close();
  admissionDialog.querySelector('[data-pay]').onclick=()=>{
    admissionDialog.close();
    if(dialogOwner && dialogOwner===account.owner())account.openUnpaidOrders();
  };
  window.addEventListener('afe-overdue-orders',event=>{
    if(account.owner())showAdmission(event.detail?.totalOverdueCents);
  });
  async function afterBillingCheck(proceed,key=''){
    const owner=account.owner();
    if(!owner){navigate('login');return;}
    if(admissionDialog.open || billingCheck?.key===key)return;
    const selection=page==='station'?payments.selectionKey():null;
    const ticket=billingCheck={key};
    const valid=()=>billingCheck===ticket && account.owner()===owner && !document.hidden &&
      (selection===null || selection===payments.selectionKey());
    render();
    try{
      const summary=await AFEApi.account('/me/overdue');
      if(!valid())return;
      const cents=summary.totalOverdueCents;
      if(summary.currency!=='ZAR' || !Number.isSafeInteger(cents) || cents<0 || summary.has_overdue_orders!==(cents>0)){
        showAdmission(null);return;
      }
      if(cents>0){showAdmission(cents);return;}
    }catch{
      if(valid())showAdmission(null);
      return;
    }finally{
      if(billingCheck===ticket){billingCheck=null;render();}
    }
    proceed();
  }
  function afterScan(raw,fromCamera,proceed){
    if(!account.owner()){
      scanAfterLogin={raw,fromCamera};
      navigate('login');return;
    }
    return afterBillingCheck(proceed,raw);
  }
  function stationAction(action){
    const gun=selectedGun();
    if(action==='plug-first'){
      account.toastText(tr('Plug in first.','请先插枪。'));
      if(!document.hidden && AFEMobile.online())void refreshSites();
      return;
    }
    if(action==='station-start' || action==='start-charge'){
      return void afterBillingCheck(()=>payments.action(action,selectedGun()));
    }
    payments.action(action,gun);
  }
  const priorSession = hasPriorSession();
  let page = 'account-loading';
  let renderedPage = '', lastContent = '', lastNav = '', lastFooter = '', homeOwner = '';
  let homeScroll=0;
  const tabPages = new Set(['home','wallet','scan','orders','profile']);
  function esc(input) {
    return String(input ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function pair(label, value) {
    if (value == null || value === '') return '';
    return '<div class="rec-pair"><dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>';
  }
  const keyFor = driverStationKey;
  const selectedSite = () => locations.find(s => keyFor(s) === stationKey);
  const catalogIsFresh = () => !!AFE_BASE_URL && AFEMobile.online() && !catalogError && !!sourceTime && Date.now()-Date.parse(sourceTime)<=60000;
  const stationSheet = driverStationSheet({
    tr, findSite:key=>page==='home' && locations.find(site=>keyFor(site)===key),
    isFresh:catalogIsFresh,
    viewConnectors:openStation
  });
  const nearbyStations = driverNearbyStations({
    tr, esc, getSites:()=>locations, isLoading:()=>loading,
    isFresh:catalogIsFresh,
    hasPlugged:site=>pluggedOptions(site).length>0, viewConnectors:openStation, render
  });
  function connectors(site) {
    if (!site) return [];
    const rivonia = keyFor(site) === keyFor(rivoniaSite);
    const fresh=catalogIsFresh();
    return site.evses.flatMap(e => e.connectors.map(c => ({
      country_code:site.country_code, party_id:site.party_id, location_id:site.id, evse_uid:e.uid,
      connector_id:c.id, standard:c.standard, status:fresh?String(c.status || e.status || 'UNKNOWN').toUpperCase():'UNKNOWN', tariff:catalogError?null:c.tariff,
      vehicle_connection:fresh?(c.vehicle_connection || 'UNKNOWN'):'UNKNOWN',statusUpdatedAt:e.last_updated,
      reportsPlugOnReserved:rivonia && e.connectors.length===1 && c.standard==='IEC_62196_T2_COMBO' &&
        rivoniaGuns.some(([,uid,id])=>e.uid===uid && c.id===id)
    })));
  }
  const keyForGun = (gun) => JSON.stringify(idFields.map(k=>gun[k]));
  const selectedGun = () => connectors(selectedSite()).find(g=>keyForGun(g)===connectorKey);
  function forgetScan() {
    clearTimeout(plugTimer);
  }
  function rememberScan(gun) {
    forgetScan();
    const scannedKey=keyForGun(gun);
    plugTimer = setTimeout(() => {
      if (page==='station' && connectorKey===scannedKey && !document.hidden && AFEMobile.online()) void refreshSites();
    },5000);
  }
  function chooseSite(site) {
    stationKey = site ? keyFor(site) : '';
    const guns = connectors(site);
    if (!guns.some(g=>keyForGun(g) === connectorKey)) {
      connectorKey = '';
    }
  }
  function pluggedOptions(site) {
    if(!catalogIsFresh())return [];
    const guns=connectors(site);
    if(guns.some(g=>g.status==='UNKNOWN') || (site?.id===rivoniaSite.id && !rivoniaGuns.every(([,uid,id])=>guns.some(g=>g.evse_uid===uid && g.connector_id===id))))return [];
    return guns.filter(g=>payments.station.usable(g) && payments.station.connected(g));
  }
  function recommend(site) {
    if(!autoPick || payments.isStarting() || payments.hasOrder())return;
    const plugged=pluggedOptions(site);
    connectorKey=plugged.length===1 ? keyForGun(plugged[0]) : '';
  }
  function openStation(site,fromStationQr=false) {
    payments.releaseClosed();
    manuallySelected=true;
    autoPick=!fromStationQr;
    scannedSiteKey=fromStationQr ? keyFor(site) : '';
    connectorKey='';
    chooseSite(site);
    recommend(site);
    navigate('station');
  }
  function restoreCheckout(){
    pendingPaymentReturn ||= account.takeCheckoutReturn();
    const saved=pendingPaymentReturn;
    if(!saved || saved.owner!==account.owner())return false;
    const site=locations.find(s=>connectors(s).some(g=>keyForGun(g)===saved.connector));
    if(!site || catalogError)return false;
    pendingPaymentReturn=null;
    chooseSite(site);connectorKey=saved.connector;manuallySelected=true;autoPick=false;
    payments.returned(saved);
    navigate('station',false);
    history.replaceState({afeView:'station',stationKey,connectorKey},'');
    if(saved.reference)void account.reconcileReturn(saved.reference);
    return true;
  }
  function homeOrder(){
    if(!account.active())return null;
    return payments.ongoingOrder() || account.ongoingOrder(payments.closedOrderId());
  }
  async function returnToCharge(id) {
    const order=page==='orders' && account.dashboardCurrent()?.id===id?account.dashboardCurrent():homeOrder();
    if(!order || order.id!==id)return;
    if(payments.ongoingOrder()?.id!==id){
      await account.act('order',id);
      if(payments.orderId()!==id)return;
    }
    if(payments.settlementView(id)?.session_error){navigate('order-info');return;}
    const target=payments.target();
    if(!target)return;
    autoPick=false;manuallySelected=false;resumeConnector(target);
    navigate('station');
    if(!payments.recentStatus(id))void payments.checkStatus();
  }
  function resumeConnector(target) {
    if (manuallySelected) return selectedGun();
    const site=locations.find(s=>s.id===target.location_id && s.country_code===target.country_code && s.party_id===target.party_id);
    const gun=connectors(site).find(g=>keyForGun(g)===keyForGun(target));
    if (!gun) return null;
    stationKey=keyFor(site); connectorKey=keyForGun(gun); render();
    return gun;
  }

  function refreshSites() {
    if (!AFE_BASE_URL || !AFEMobile.online()) return Promise.resolve();
    if (!catalogRequest) catalogRequest=updateSites().finally(()=>{catalogRequest=null;});
    return catalogRequest;
  }
  async function checkSelectedOrder(force=false){
    if(page!=='station' || payments.hasDispatch() || document.hidden || !AFEMobile.online())return;
    await payments.station.checkOccupied(selectedGun(),force);
    if(page==='station')render();
  }
  async function refreshStation(force=false){
    await refreshSites();
    await checkSelectedOrder(force);
  }
  async function updateSites() {
    loading = true; render();
    try {
      const data = await AFEApi.stations();
      if (data?.source !== 'cpo' || !Array.isArray(data.locations) || !Number.isFinite(Date.parse(data.checkedAt))) {
        throw new ChargeApiError(502, 'INVALID_CPO_CATALOG');
      }
      const id = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 36;
      for (const site of data.locations) {
        if (!id(site?.id) || !id(site.country_code) || !id(site.party_id) || !Array.isArray(site.evses) ||
            site.evses.some(evse => !id(evse?.uid) || !Array.isArray(evse.connectors) ||
              evse.connectors.some(connector => !id(connector?.id)))) {
          throw new ChargeApiError(502, 'INVALID_CPO_CATALOG');
        }
      }
      locations = data.locations;
      catalogError = '';
      sourceTime = new Date(data.checkedAt).toISOString();
      const rivonia = locations.find(site => [site.name, site.address].some(
        value => typeof value === 'string' && /\b382\s+rivonia\b/i.test(value)));
      const previous = selectedSite();
      if (page === 'station' && !previous) navigate('home', false);
      chooseSite(previous || rivonia || locations[0]);
      if(page==='wallet' && pendingPaymentReturn)restoreCheckout();
      if(page==='station')recommend(selectedSite());
      if (!manuallySelected && payments.target()) resumeConnector(payments.target());
    } catch (error) {
      sourceTime = '';
      catalogError = error instanceof ChargeApiError ? error.code : 'FEED_UNREACHABLE';
    } finally {
      loading = false;
      render();
      const scan = pendingScan;
      pendingScan = null;
      if (scan && page==='scan') {
        showCode(scan.raw,root.querySelector(scan.fromCamera?'[data-camera-status]':'[data-scan-message]'),scan.fromCamera);
      }
    }
  }
  function statusLabel(raw) {
    if(raw==='PREPARING')return tr('Preparing','准备中');
    switch (raw) {
      case 'UNKNOWN': return tr('Standby / unknown','待机/未知');
      case 'AVAILABLE': return tr('Available','可用');
      case 'CHARGING': return tr('Reported occupied','场站上报占用');
      case 'INOPERATIVE': return tr('Inoperative','不可用');
      case 'OUTOFORDER': return tr('Out of order','故障');
      case 'RESERVED': return tr('Reported reserved','平台报已预约');
      default: return raw || tr('Not reported','未上报');
    }
  }
  function backButton() {
    return '<button class="app-back" type="button" data-page="home"><span aria-hidden="true">‹</span>' +
      tr('Charging stations','充电场站') + '</button>';
  }
  function gunName(t) {
    if(!t)return '';
    const slot=t.location_id===rivoniaSite.id && rivoniaGuns.find(([,uid,id])=>uid===t.evse_uid && id===t.connector_id);
    if(slot)return tr("Connector {0}", "{0} 枪").replace('{0}', () => slot[0]);
    const site=locations.find(s=>s.id===t.location_id && s.country_code===t.country_code && s.party_id===t.party_id);
    const index=connectors(site).findIndex(g=>keyForGun(g)===keyForGun(t));
    return index<0 ? '' : tr("Connector {0}", "枪口 {0}").replace('{0}', () => index+1);
  }
  function sessionLocation(t) {
    if(!t)return '';
    const site=locations.find(s=>s.id===t.location_id && s.country_code===t.country_code && s.party_id===t.party_id);
    return [site?.name || (t.location_id===rivoniaSite.id?'382 Rivonia':''),gunName(t)].filter(Boolean).join(' · ');
  }
  function gunPicker(site, guns) {
    // Keep the physical left/right labels even if the CPO reorders or omits a connector.
    const knownSite = site.id === rivoniaSite.id && (keyFor(site) === keyFor(rivoniaSite) ||
      (site.country_code === 'CN' && site.party_id === 'HHD'));
    const slots = knownSite ? rivoniaGuns.map(([letter, uid, id],index) => ({
      label: tr("Connector {0}", "{0} 枪").replace('{0}', () => letter),
      physicalLabel:'#01-'+(index+1),
      gun: guns.find(g => g.evse_uid === uid && g.connector_id === id)
    })) : [];
    for (const gun of guns) {
      if (!slots.some(slot => slot.gun === gun)) {
        const number = slots.length + 1;
        slots.push({label:tr("Connector {0}", "枪口 {0}").replace('{0}', () => number),gun});
      }
    }
    if (!slots.length) return '<p>' + tr('No connectors published for this station.','该场站尚未发布枪口。') + '</p>';
    const tiles = slots.map(({label,gun,physicalLabel}) => {
      const value = gun && keyForGun(gun);
      const attrs = gun ? ' value="' + esc(value) + '"' + (value === connectorKey ? ' checked' : '') : ' disabled';
      const standard = gun?.standard === 'IEC_62196_T2_COMBO' ? 'CCS2' : gun?.standard;
      const connected=payments.station.connected(gun);
      const available=payments.station.usable(gun);
      const connection=connected?tr('Plugged in','已插枪'):gun?.vehicle_connection==='DISCONNECTED'?tr('Not connected','未连接'):tr('Awaiting confirmation','待桩端确认');
      const state=available?connection:gun?statusLabel(gun.status):tr('Status unavailable','暂无状态');
      return '<label class="gun-option"><input type="radio" name="charge-connector"' + attrs + '>' +
        '<span class="gun-tile"><strong>' + label + '</strong><span class="gun-mark" aria-hidden="true"></span>' +
        (standard ? '<span class="gun-type">' + esc([standard,physicalLabel].filter(Boolean).join(' · ')) + '</span>' : '') +
        '<span class="gun-status" data-status="' + (available?(connected?'AVAILABLE':'WAITING'):esc(gun?.status || '')) + '">' + esc(state) +'</span></span></label>';
    }).join('');
    const instruction=!connectorKey && pluggedOptions(site).length>1 ? '<p class="gun-choice-hint">'+tr('Both cables are plugged in. Choose yours.','两把枪均已插上，请选择你车上的那把。')+'</p>' :
      scannedSiteKey===keyFor(site) && !connectorKey ?
      '<p class="gun-choice-hint">'+tr('Match the connector label on the charger.','请按桩身标识选择你要使用的枪口。')+'</p>':'';
    return '<fieldset class="gun-picker"><legend>' + tr('Select a connector','选择充电枪') +
      '</legend>'+instruction+'<div class="gun-grid">' + tiles + '</div></fieldset>';
  }
  function reportDetail() {
    return backButton() + '<h1>382 Rivonia</h1><p class="app-muted">Edenburg, Sandton</p>' +
      '<section class="app-card rec-card">' + gunPicker(rivoniaSite, []) +
      '<p>' + tr('Live connector status is unavailable.','暂时无法读取枪口实时状态。') + '</p></section>';
  }
  function tariffDetails(rate) {
    if (rate?.status !== 'verified') return '<p class="rec-time">' + tr('The current charging rate is unavailable.','当前充电单价暂无法核实。') + '</p>';
    const currency = rate.currency === 'ZAR' ? 'R' : esc(rate.currency) + ' ';
    return '<section class="rec-tariff"><div class="rec-tariff-heading"><h3>' + tr('Charging fee','充电费用') + '</h3>' +
      (rate.all_day ? '<span>' + tr('All day','全天') + '</span>' : '') + '</div>' +
      '<p class="rec-tariff-total"><strong>' + currency + esc(rate.total_per_kwh) + '</strong><span>/kWh</span></p></section>';
  }
  function stationDetail() {
    const session=payments.sessionScreen();
    if(session)return backButton()+session;
    const site = selectedSite();
    if (!site) return backButton() + '<p class="app-card" role="status">' +
      tr('Station details are temporarily unavailable.','暂时无法获取场站详情。') + '</p>';
    const gun = selectedGun(), guns = connectors(site);
    const connected=payments.station.usable(gun) && payments.station.connected(gun);
    const needsPlug=needsPlugPrompt(gun,site);
    const guide=needsPlug?'<div class="checkout-plug-guide" id="checkout-plug-guide">'+driverIcon('plug',26)+'<div><strong>'+
      tr('Plug the charging cable into your vehicle','请将充电枪插入您的车辆')+'</strong><small>'+
      tr('Once the station confirms the connection, check how you’ll pay and tap Start charging.','桩端确认已插枪后，核对支付方式，再点「开始充电」。')+'</small></div></div>':'';
    const plug=connected ? '<p class="checkout-connected" role="status">✓ '+esc(gunName(gun))+
      tr(' · plugged in, ready to start',' · 已插枪，待启动')+'</p>' :
      payments.station.banner(gun,{loading,refreshed:!!gun && !catalogError && checkedGun===keyForGun(gun)});
    return '<div class="station-checkout"><header>'+backButton()+'<h1>'+esc(site.name || tr('Charging station','充电场站'))+'</h1></header>'+
      '<section class="app-card rec-card station-connectors">'+guide+gunPicker(site,guns)+plug+
      (gun ? tariffDetails(gun.tariff) : '')+'</section>'+payments.card(gun,true)+'</div>';
  }
  function needsPlugPrompt(gun,site) {
    if(gun)return payments.station.usable(gun) && !payments.station.connected(gun);
    return connectors(site).some(payments.station.usable) && !pluggedOptions(site).length;
  }
  function scanRecovery() {
    if(!scanIssue)return {};
    const {kind,label}=scanIssue;
    const choices=!catalogError && sourceTime ? locations.filter(site=>site.evses.some(e=>e.connectors.length)).map(site=>
      '<button type="button" class="rec-refresh" data-scan-site="'+esc(keyFor(site))+'">'+
      esc(tr("Choose connector at {0}", "手选 {0} 的枪口").replace('{0}', () => site.name || site.id))+'</button>').join('') : '';
    const message=catalogError || !sourceTime ?
      tr('Code received. The station list is unavailable. Refresh to try again.','已读到编号，场站目录暂不可用。请刷新后重试。') :
      !choices ? tr('The station list has no published connectors. Refresh to try again.','当前目录没有可选枪口，请刷新后重试。') :
      kind==='ambiguous' ? tr('This code has multiple matches. Choose the connector shown on the charger.','此编号有多个匹配，请按充电桩上的枪号手选。') :
      tr("Code read{0}. Connector unconfirmed. Scan the QR beside the connector label, or choose your station and connector below.", "已读到编号{0}，枪口待核实。请扫标有枪号的二维码，或按桩身标识手动选枪。").replace('{0}', () => label);
    return {scanFeedback:esc(message),scanChoices:'<div class="scan-recovery">'+(choices ||
      '<button type="button" class="rec-refresh" data-act="refresh-scan"'+(loading?' disabled':'')+'>'+
      tr(loading?'Updating…':'Refresh station list',loading?'正在刷新…':'刷新场站目录')+'</button>')+'</div>'};
  }
  function browse() {
    if (page === 'home') {
      const order=homeOrder();
      return driverHome({tr,esc,locations,site:selectedSite(),loading,catalogError,configured:!!AFE_BASE_URL,fresh:catalogIsFresh(),
        driver:account.homeSummary(),returnOrder:order ? {id:order.id,gun:gunName(order.target),location:sessionLocation(order.target)} : null,
        plugged:pluggedOptions(selectedSite()).map(gunName)});
    }
    if (page === 'report') return reportDetail();
    if (page === 'station') return stationDetail();
    if (account.handles(page)) return account.screen(page);
    const hasOrder = payments.hasOrder();
    const paymentCard = ['wallet','orders'].includes(page) ? payments.card(hasOrder ? selectedGun() : null) : '';
    let screen = driverTab({page,tr,paymentCard,hasOrder,...(page==='scan' && scanRecovery())});
    if (page === 'orders' && priorSession) screen += '<p class="app-notice" role="status">' +
      tr('For an earlier test payment or charging session, contact the test operator with the original reference.',
        '如需查询之前的测试支付或充电会话，请凭原订单号联系测试负责人。') + '</p>';
    return screen;
  }
  function render() {
    payments.station.syncOwner();
    account.paintVerification?.();
    const banner=document.getElementById('connection-banner');
    const incident=document.getElementById('session-error-banner');
    incident.hidden=!payments.incidentVisible();
    if(!incident.hidden){
      const message=tr('Charging was interrupted at the charger. Check this order’s bill.','桩端异常断开，充电已中断。请查看本次结算账单。');
      if(incident.firstElementChild.textContent!==message)incident.firstElementChild.textContent=message;
      incident.lastElementChild.setAttribute('aria-label',tr('Dismiss warning','关闭警告'));
    }
    banner.hidden=AFEMobile.online();
    if(!banner.hidden)banner.textContent=tr('Network disconnected · Updates will resume when you reconnect.','网络中断 · 恢复连接后将自动更新');
    root.setAttribute('aria-busy',String(page === 'home' && loading));
    const owner=account.owner();
    if(homeOwner && owner!==homeOwner){
      homeView.replaceChildren();homeScroll=0;homeView.scrollTop=0;lastContent='';
      nearbyStations.close();resetHomeView();homeMapInteractive=false;syncDriverMap(null,tr,locations,stationSheet.open);
    }
    homeOwner=owner;
    const onHome=page==='home',view=onHome?homeView:pageView;
    const content = browse(), samePage = page === renderedPage;
    if (!samePage || content !== lastContent) {
      const scroll = samePage ? view.scrollTop : onHome ? homeScroll : 0;
      const openPanels = samePage ? Array.from(view.querySelectorAll('details'), item => item.open) : [];
      if (renderedPage === 'scan') driverStopCamera();
      if(!samePage){
        if(renderedPage==='home')homeScroll=homeView.scrollTop;
        homeView.inert=!onHome;
        pageView.hidden=onHome;
        if(renderedPage==='home')parkHomeMap(homeView);
        if(onHome)pageView.replaceChildren();
      }
      if(!(onHome && updateHomeAroundMap(view,content)))view.innerHTML = content;
      account.syncBillSelection(view);
      view.querySelectorAll('details').forEach((item,i) => { if (openPanels[i]) item.open = true; });
      view.scrollTop = scroll;
      lastContent = content; renderedPage = page;
    }
    payments.syncScreen(view);
    const earlyOrder=page==='station'?(payments.earlyCandidate() || payments.station.earlyCandidate(selectedGun())):
      page==='order-info'?payments.earlyCandidate():
      page==='orders'?account.dashboardCurrent():null;
    account.earlyAlerts.sync(earlyOrder);
    if(page==='orders')account.syncOrderMeter(view);
    if(onHome)syncHomeMap(homeView,tr,locations,stationSheet.open,!samePage);
    stationSheet.update();
    nearbyStations.update();
    const walletTab=page==='wallet' || page==='wallet-refunds';
    const nav = driverNav(tr,walletTab?'wallet':['history-detail','order-info','invoice'].includes(page)?'orders':account.handles(page) && page!=='orders'?'profile':page);
    if (lastNav !== nav) { navRoot.innerHTML = nav; lastNav = nav; }
    const gun=selectedGun();
    const dock=document.getElementById('station-action');
    if(page==='scan'){
      const note=view.querySelector('[data-scan-message]');
      if(billingCheck && note){note.dataset.billing='true';note.textContent=tr('Checking your bills…','正在核对账单…');}
      else if(note?.dataset.billing){delete note.dataset.billing;note.textContent='';}
    }
    const footer=page!=='station'?'':payments.hasDispatch()?payments.sessionFooter():billingCheck?
      '<button type="button" class="station-primary" disabled aria-busy="true">'+tr('Checking bills…','正在核对账单…')+'</button>':
      account.wallet()?.has_overdue_orders && payments.station.usable(gun) && payments.station.connected(gun)?
      '<span class="dock-hint">'+tr('Outstanding charging bill','有待支付的充电账单')+'</span><button type="button" class="station-primary" data-act="overdue-check">'+tr('Start charging','开始充电')+'</button>':
      payments.footer(gun,needsPlugPrompt(gun,selectedSite()));
    if(lastFooter!==footer){dock.innerHTML=footer;lastFooter=footer;}
    dock.hidden=!footer;
    const overlay=document.getElementById('charge-progress');
    overlay.hidden=!(page==='station' && payments.isStarting());
    if(!overlay.hidden)overlay.querySelector('strong').textContent=tr("Submitting start for {0}…", "正在提交 {0} 启动请求…").replace('{0}', () => gunName(gun));
    root.closest('.app-root').inert=!overlay.hidden;
    payments.syncWaitView();
  }
  function navigate(next, push = true) {
    if (!tabPages.has(next) && !account.handles(next) && !['station','report'].includes(next)) return;
    next=account.target(next);
    const resumeScan=scanAfterLogin && account.owner() && ['login','register'].includes(page) && ['home','station','profile'].includes(next)?scanAfterLogin:null;
    if(resumeScan)next='scan';
    if(next==='wallet' && account.active() && restoreCheckout())return;
    if (next !== page && push) history.pushState({afeView:next,stationKey,connectorKey},'');
    const changed=page!==next;
    if(changed){
      billingCheck=null;
      if(admissionDialog.open)admissionDialog.close();
      if(!['login','register','forgot','reset'].includes(next))scanAfterLogin=null;
    }
    if(changed && page==='home'){nearbyStations.close();resetHomeView();}
    if(changed)launchAtStation=false;
    if(changed && page==='scan'){scanIssue=null;pendingScan=null;}
    if(changed)checkedGun='';
    if(changed && page==='station'){scannedSiteKey='';forgetScan();payments.resetCredit();payments.station.closeSheet();payments.station.resetLookup();}
    page = next;
    if(changed) account.enter(next);
    render();
    if(resumeScan)showCode(resumeScan.raw,root.querySelector('[data-scan-message]'),resumeScan.fromCamera);
    if(changed && next==='station' && !payments.hasDispatch()){
      if(!sourceTime || Date.now()-Date.parse(sourceTime)>8000)void refreshStation();
      else void checkSelectedOrder();
    }
  }
  function showCode(raw, feedback = root.querySelector('[data-scan-message]'), fromCamera=false) {
    if (!feedback) return;
    pendingScan = null;
    if(billingCheck && billingCheck.key!==raw)billingCheck=null;
    if (loading && !sourceTime) {
      pendingScan = {raw,fromCamera};
      feedback.textContent = tr('Code received. Looking up the connector…','已读到编号，正在查询枪口…');
      return;
    }
    const match = driverResolveCode(raw,locations);
    if (match.kind === 'report' && !AFE_BASE_URL) return navigate('report');
    if (match.kind === 'station' && sourceTime && !catalogError){
      const site=locations[match.siteIndex];
      return afterScan(raw,fromCamera,()=>openStation(site,true));
    }
    if (match.kind === 'connector' && sourceTime && !catalogError) {
      const site = locations[match.siteIndex];
      const gun = connectors(site).find(g => g.evse_uid === match.evseUid && g.connector_id === match.connectorId);
      if (gun) {
        return afterScan(raw,fromCamera,()=>{
          payments.releaseClosed(); autoPick=false; manuallySelected = true; chooseSite(site); connectorKey = keyForGun(gun);
          if (fromCamera) rememberScan(gun); else forgetScan();
          navigate('station');
        });
      }
    }
    const id = raw.trim();
    const label = /^[A-Za-z0-9_-]{1,36}$/.test(id) ? ` (${id})` : '';
    scanIssue={kind:match.kind,label};
    if(catalogError || !sourceTime)scanIssue.retry={raw:id.slice(0,1024),fromCamera};
    render();
    if(!fromCamera)root.querySelector('#driver-code').value=id.slice(0,1024);
  }
  function refreshLanguage() {
    document.documentElement.lang = AFELanguage.current().locale;
    render();
  }
  document.querySelector('#session-error-banner button').addEventListener('click',()=>payments.dismissIncident());
  root.addEventListener('change', event => {
    if (event.target.matches('[data-driver-language]')) {
      AFELanguage.choose(event.target.value);
      refreshLanguage();
      pageView.querySelector('[data-driver-language]')?.focus({preventScroll:true});
      return;
    }
    if(event.target.matches('[data-stop-target]')){payments.chooseStopTarget(event.target.value,selectedGun());return;}
    if(event.target.matches('[data-station-credit]')){payments.selectCredit(event.target.checked,selectedGun());return;}
    if(event.target.matches('[data-station-vehicle]')){payments.chooseVehicle(event.target.value);return;}
    if (event.target.matches('select[data-charge-card]')) { payments.chooseCard(event.target.value); return; }
    if (page !== 'station' || !event.target.matches('input[name="charge-connector"]:checked')) return;
    const gun = connectors(selectedSite()).find(g => keyForGun(g) === event.target.value);
    if (gun) {
      forgetScan();
      checkedGun='';
      autoPick=false; manuallySelected = true; connectorKey = keyForGun(gun);
      if(scannedSiteKey===stationKey && ['AVAILABLE','PREPARING'].includes(gun.status))rememberScan(gun);
      history.replaceState({afeView:page,stationKey,connectorKey},'');
      render();
      void checkSelectedOrder();
      root.querySelector('input[name="charge-connector"]:checked')?.focus({preventScroll:true});
    }
  });
  root.addEventListener('submit', event => {
    if (event.target.matches('form[data-account-form]')) { void account.submit(event); return; }
    if (event.target.matches('form[data-driver-code]')) {
      event.preventDefault();
      driverStopCamera();
      showCode(event.target.elements.code.value);
    } else if(['checkout','wallet-start','card-start'].includes(event.target.dataset.form)){
      event.preventDefault();void afterBillingCheck(()=>payments.submitForm(event,selectedGun()));
    } else payments.submitForm(event,selectedGun());
  });
  root.addEventListener('click', event => {
    const control = event.target.closest('button');
    if (!control || control.disabled) return;
    if(control.dataset.account) return void account.act(control.dataset.account,control.dataset.id);
    if (control.dataset.page) return navigate(control.dataset.page);
    if (control.dataset.scanSite && page==='scan') {
      const site=locations.find(s=>keyFor(s)===control.dataset.scanSite);
      if(site && !catalogError)afterScan(site.id,false,()=>openStation(site,true));
      return;
    }
    if (control.dataset.mapInfo) return stationSheet.open(control.dataset.mapInfo,control);
    if (control.dataset.directions) return chooseStationNavigation(locations.find(s=>keyFor(s)===control.dataset.directions),tr);
    if (control.dataset.site !== undefined) {
      const site = locations[Number(control.dataset.site)];
      if (site) openStation(site);
      return;
    }
    switch (control.dataset.act) {
      case 'home-map-mode': homeMapInteractive=!homeMapInteractive;render();root.querySelector('[data-act="home-map-mode"]')?.focus({preventScroll:true});return;
      case 'nearby-stations': return nearbyStations.open(control);
      case 'home-distance': return requestHomeDistance(render);
      case 'return-charge': return void returnToCharge(control.dataset.id);
      case 'rescan-closed':
        if(payments.releaseClosed())navigate('scan');
        return;
      case 'report-site': return navigate('report');
      case 'scan': return navigate('scan');
      case 'scan-camera':
        pendingScan = null;
        if(scanIssue){scanIssue=null;render();}
        root.querySelector('[data-scan-message]').textContent = '';
        return void driverScanCamera({root,tr,onCode:(raw,feedback)=>showCode(raw,feedback,true)});
      case 'refresh-gun': {
        const gun=selectedGun();
        if(page==='station' && gun){checkedGun=keyForGun(gun);void refreshStation(true);}
        return;
      }
      case 'connector-bill': {
        const bill=page==='station' && payments.station.endedOrder(selectedGun());
        if(bill)account.act('connector-bill',bill.id);
        return;
      }
      case 'refresh-scan':
        if(scanIssue?.retry)pendingScan=scanIssue.retry;
        return void refreshSites();
      case 'stop-camera': return driverStopCamera();
      case 'refresh':
        void refreshSites(); void payments.loadCapability(); void payments.loadCommands(); return;
      default: stationAction(control.dataset.act);
    }
  });
  document.getElementById('station-action').addEventListener('click',e=>{
    const b=e.target.closest('button[data-act]');
    if(!b || b.disabled || page!=='station')return;
    if(b.dataset.act==='overdue-check'){
      const selection=payments.selectionKey();
      void afterBillingCheck(async()=>{
        await account.loadWallet();
        if(page==='station' && !document.hidden && selection===payments.selectionKey())payments.action('station-start',selectedGun());
      });return;
    }
    stationAction(b.dataset.act);
  });
  navRoot.addEventListener('click', event => {
    const tab = event.target.closest('button[data-page]');
    if (tab) navigate(tab.dataset.page);
  });
  window.addEventListener('popstate', event => {
    let next = event.state?.afeView || 'home';
    if (next === 'station') {
      const site = locations.find(s => keyFor(s) === event.state.stationKey);
      if (site) { autoPick=false; connectorKey = event.state.connectorKey; chooseSite(site); manuallySelected = true; }
      else next = 'home';
    }
    navigate(next,false);
  });
  window.addEventListener('languagechange', () => {
    if (AFELanguage.preference() === 'system') refreshLanguage();
  });
  window.addEventListener('storage', event => {
    if (event.key === AFELanguage.storageKey || event.key === null) {
      AFELanguage.sync();
      refreshLanguage();
    }
  });
  history.replaceState({afeView:page},'');
  render();
  const sitesReady=refreshSites();
  const ready=account.start().then(async next=>{
    if(next==='wallet' && (page==='home' || page==='account-loading')){
      await sitesReady;
      if(restoreCheckout())return;
    }
    if(page==='home' && next==='home' && account.active())void account.loadWallet();
    if(page==='home' || page==='account-loading') navigate(next,false);
    else if (page==='station' && account.active()) { render(); void account.loadWallet(); }
  });
  const currentOrderReady=ready.then(()=>{
    if(account.active())return Promise.all([payments.checkStatus(),account.loadOrders()]);
  });
  void Promise.all([sitesReady,payments.loadCapability(),payments.loadCommands(),currentOrderReady])
    .then(async()=>{
      if(account.active())await payments.finishReturn(resumeConnector);
      if(launchAtStation && page==='home' && payments.closedOrderId())payments.releaseClosed();
      render();
    });
  function pollCatalog(){
    if(document.hidden || !AFEMobile.online())return;
    if(page==='station' && !payments.hasDispatch()){void refreshStation();return;}
    if((page==='wallet' && pendingPaymentReturn) || (page==='home' && (!sourceTime || Date.now()-Date.parse(sourceTime)>=30000)))void refreshSites();
  }
  setInterval(pollCatalog,8000);
  window.addEventListener('afe-connectivity',()=>{
    if(AFEMobile.online() && !document.hidden){pollCatalog();if(page==='home' && account.active())void account.loadOrders();}
    render();
  });
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){billingCheck=null;account.earlyAlerts.sync(null);}
    else {
      render();
      pollCatalog();
      if(page==='home' && account.active())void account.loadOrders();
    }
  });
})();
