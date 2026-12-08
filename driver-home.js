/* The local map is rendered from OSM data. Its bounds use the same projection as the live tiles. */
const rivoniaBounds=[[-26.088,28.022],[-26.022,28.102]];
const rivoniaCenter=[-26.0533333,28.0594444];
const driverStationKey=site=>JSON.stringify([site.country_code,site.party_id,site.id]);

function stationCoordinates(site) {
  const {latitude,longitude}=site?.coordinates || {};
  const valid=(value,limit)=>(typeof value==='number' || (typeof value==='string' && value.trim()!=='')) &&
    Number.isFinite(Number(value)) && Math.abs(Number(value))<=limit;
  return valid(latitude,90) && valid(longitude,180) ? [Number(latitude),Number(longitude)] : null;
}

function stationDirections(site,provider) {
  const point=stationCoordinates(site);
  if (!point) return '';
  const destination=point.join(',');
  const services={
    apple:['https://maps.apple.com/',{daddr:destination,dirflg:'d'}],
    google:['https://www.google.com/maps/dir/',{api:'1',destination,travelmode:'driving',dir_action:'navigate'}],
    waze:['https://www.waze.com/ul',{ll:destination,navigate:'yes',utm_source:'afe_charge'}]
  };
  if(!Object.hasOwn(services,provider))return '';
  const [base,params]=services[provider],url=new URL(base);
  url.search=new URLSearchParams(params);
  return url.href;
}

function chooseStationNavigation(site,tr){
  const point=stationCoordinates(site);
  if(!point)return;
  const sheet=document.getElementById('directions-sheet');
  sheet.querySelector('h2').textContent=tr('Choose a maps app','选择导航软件');
  sheet.querySelector('[data-destination]').textContent=site.name || site.address;
  for(const a of sheet.querySelectorAll('[data-provider]'))a.href=stationDirections(site,a.dataset.provider);
  const copy=sheet.querySelector('[data-copy-coordinates]');
  copy.textContent=tr('Copy coordinates','复制场站坐标');
  copy.onclick=async()=>{
    try{await navigator.clipboard.writeText(point.join(', '));copy.textContent=tr('Coordinates copied','坐标已复制');}
    catch{copy.textContent=point.join(', ');}
  };
  sheet.querySelector('[data-close]').setAttribute('aria-label',tr('Close','关闭'));
  if(!sheet.open)sheet.showModal();
}

function driverStationFacts(site,fresh,tr) {
  const guns=site?.evses.flatMap(evse=>evse.connectors.map(c=>({...c,status:c.status || evse.status}))) || [];
  const count=guns.length;
  const known=fresh && site && guns.every(gun=>gun.status && gun.status!=='UNKNOWN');
  const available=guns.filter(gun=>gun.status==='AVAILABLE').length;
  const availability=known ? tr("{0} / {1} available", "{0} / {1} 枪可用").replace(/\{(\d+)\}/g, (_, i) => [available, count][i]) :
    site ? tr("{0} connectors · availability pending", "共 {0} 枪 · 可用数待确认").replace('{0}', () => count) : tr('Availability pending','可用枪数待确认');
  const powerKnown=count>0 && guns.every(gun=>Number.isSafeInteger(gun.max_electric_power) && gun.max_electric_power>0);
  const power=powerKnown ? guns.reduce((max,gun)=>Math.max(max,gun.max_electric_power),0)/1000+' kW' : tr('Not published','待公布');
  let price=tr('Rate pending','费率待确认');
  if (fresh && count>0 && guns.every(gun=>gun.tariff?.status==='verified' && gun.tariff.currency && gun.tariff.total_per_kwh!=null)) {
    const rate=guns[0].tariff;
    price=guns.every(gun=>gun.tariff.currency===rate.currency && gun.tariff.total_per_kwh===rate.total_per_kwh) ?
      (rate.currency==='ZAR'?'R':rate.currency+' ')+rate.total_per_kwh+'/kWh' : tr('Varies by connector','按枪口计价');
  }
  return {availability,available,power,price};
}

function driverStationSheet({tr,findSite,isFresh,viewConnectors}) {
  const sheet=document.getElementById('map-station-sheet');
  const field=name=>sheet.querySelector('[data-map-field="'+name+'"]');
  const closeButton=sheet.querySelector('[data-map-close]'),connectors=sheet.querySelector('[data-map-connectors]');
  const directions=sheet.querySelector('[data-map-directions]');
  let key='',opener=null;
  function update() {
    if (!key) return;
    const site=findSite(key);
    if (!site || !stationCoordinates(site)) {sheet.close();return;}
    const facts=driverStationFacts(site,isFresh(),tr);
    field('name').textContent=site.name || tr('Charging station','充电场站');
    field('address').textContent=site.address || site.city || '';
    field('power-label').textContent=tr('Max per connector','单枪最高功率');
    field('power').textContent=facts.power;
    field('guns-label').textContent=tr('Connectors','充电枪');
    field('guns').textContent=facts.availability;
    field('price-label').textContent=tr('Charging rate','充电费率');
    field('price').textContent=facts.price;
    field('navigate').textContent=tr('Directions','导航');
    directions.href=stationDirections(site,'google');
    directions.setAttribute('aria-label',tr('Directions in Google Maps','用 Google Maps 导航'));
    connectors.textContent=tr('Charge here / Choose connector','去这里充电 / 选枪');
    closeButton.setAttribute('aria-label',tr('Close station details','关闭场站信息'));
  }
  closeButton.addEventListener('click',()=>sheet.close());
  sheet.addEventListener('click',event=>{
    if(event.target!==sheet)return;
    const box=sheet.getBoundingClientRect();
    if(event.clientX<box.left || event.clientX>box.right || event.clientY<box.top || event.clientY>box.bottom)sheet.close();
  });
  sheet.addEventListener('close',()=>{
    if(sheet.open)return;
    key='';
    if(opener?.isConnected)opener.focus({preventScroll:true});
    opener=null;
  });
  connectors.addEventListener('click',()=>{
    const site=findSite(key);
    sheet.close();
    if(site)viewConnectors(site);
  });
  return {update,open(stationKey,element){
    if(!stationCoordinates(findSite(stationKey)))return;
    key=stationKey;opener=element;update();
    if(!sheet.open)sheet.showModal();
  }};
}

let mountedDriverMap=null;
function syncDriverMap(host,tr,sites,onSelect){
  if(mountedDriverMap && mountedDriverMap.host===host){
    mountedDriverMap.syncPins(sites);
    return;
  }
  if(mountedDriverMap){mountedDriverMap.map.remove();mountedDriverMap=null;}
  if(!host || !window.L)return;
  const map=L.map(host,{zoomControl:false,attributionControl:false,scrollWheelZoom:false,
    touchZoom:'center',doubleClickZoom:'center',minZoom:2,maxZoom:19});
  const lat=Number(host.dataset.lat),lon=Number(host.dataset.lon),pin=host.dataset.pin==='yes';
  map.setView([lat,lon],Number(host.dataset.zoom) || (pin?16:14));
  const bounds=L.latLngBounds(rivoniaBounds);
  map.createPane('regionalBase').style.zIndex='190';
  L.imageOverlay('./rivonia-map.png',bounds,{pane:'regionalBase',interactive:false,alt:''}).addTo(map);
  const tiles=L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
    maxZoom:19,referrerPolicy:'origin',keepBuffer:1,updateWhenIdle:true}).addTo(map);
  L.control.zoom({position:'topleft',zoomInTitle:tr('Zoom in','放大'),zoomOutTitle:tr('Zoom out','缩小')}).addTo(map);
  const pins=new Map();
  let focusedKey=null;
  const icon=L.divIcon({className:'station-pin',iconSize:[48,56],iconAnchor:[24,53],
    html:'<span class="station-pin-halo"></span><span class="station-pin-drop"><svg aria-hidden="true" viewBox="0 0 24 24"><path fill="currentColor" d="M14.4 1.5 3.9 13.9h6.8L9.4 22.5l10.8-13.2h-6.9z"/></svg></span>'});
  function syncPins(locations) {
    const seen=new Set();
    for(const site of locations){
      const point=stationCoordinates(site);
      if(!point || Math.abs(point[0])>85.05)continue;
      const key=driverStationKey(site);
      seen.add(key);
      let marker=pins.get(key);
      if(!marker){
        marker=L.marker(point,{icon,keyboard:true}).addTo(map);
        const element=marker.getElement();
        element.setAttribute('aria-haspopup','dialog');
        element.setAttribute('aria-controls','map-station-sheet');
        const select=()=>{focusedKey=key;onSelect(key,element);};
        marker.on('click',select);
        element.addEventListener('keydown',event=>{
          if(event.key!=='Enter' && event.key!==' ')return;
          event.preventDefault();event.stopPropagation();
          if(!event.repeat)select();
        });
        pins.set(key,marker);
      } else if(!marker.getLatLng().equals(point))marker.setLatLng(point);
      const label=tr('Station details: ','场站信息：')+(site.name || tr('Charging station','充电场站'));
      marker.getElement().setAttribute('aria-label',label);
      marker.getElement().title=label;
    }
    for(const [key,marker] of pins)if(!seen.has(key)){marker.remove();pins.delete(key);}
  }
  syncPins(sites);
  map.on('zoomend',()=>{
    const point=pins.get(focusedKey)?.getLatLng() || (pin && L.latLng(lat,lon));
    if(point && !map.getCenter().equals(point))map.panTo(point,{animate:false});
  });
  let frameId=0;
  const update=()=>{
    frameId=0;
    if(!host.isConnected || host.closest('#driver-home-view[inert],.home-map-live[inert]'))return;
    const status=host.parentElement?.querySelector('[data-map-status]');
    if(!status)return;
    if(bounds.contains(map.getCenter())){status.hidden=true;return;}
    const view=host.getBoundingClientRect();
    const visible=Array.from(host.querySelectorAll('img.leaflet-tile-loaded')).some(img=>{
      const box=img.getBoundingClientRect();
      return box.right>view.left && box.left<view.right && box.bottom>view.top && box.top<view.bottom;
    });
    status.hidden=visible;
    status.textContent=tr('Street map unavailable here. Open the map below.','此区域的在线街道地图暂不可用，可点下方打开地图。');
  };
  const schedule=()=>{if(!frameId)frameId=requestAnimationFrame(update);};
  mountedDriverMap={host,map,update:schedule,syncPins};
  tiles.on('tileload load tileerror',schedule);
  map.on('moveend zoomend',schedule);
  map.once('unload',()=>cancelAnimationFrame(frameId));
  schedule();
}

let homeMapInteractive=false;
let homePosition=null;
let homeLocationState='idle';
let homeLocationRequest=0;

function resetHomeView(){
  homeLocationRequest++;
  homePosition=null;
  homeLocationState='idle';
}

function requestHomeDistance(render){
  if(homeLocationState==='locating')return;
  const request=++homeLocationRequest;
  let timer;
  const finish=point=>{
    clearTimeout(timer);
    if(request!==homeLocationRequest)return;
    homeLocationRequest++;
    homePosition=point;
    homeLocationState=point?'ready':'unavailable';
    render();
  };
  if(!navigator.geolocation){finish(null);return;}
  homeLocationState='locating';
  render();
  timer=setTimeout(()=>finish(null),10000);
  try{
    navigator.geolocation.getCurrentPosition(position=>finish([position.coords.latitude,position.coords.longitude]),
      ()=>finish(null),{enableHighAccuracy:false,maximumAge:120000,timeout:8500});
  }catch{finish(null);}
}

function homeDistance(site){
  const point=stationCoordinates(site);
  if(!homePosition || !point)return null;
  const radians=n=>n*Math.PI/180;
  const [a,b]=homePosition.map(radians),[c,d]=point.map(radians);
  const h=Math.sin((c-a)/2)**2+Math.cos(a)*Math.cos(c)*Math.sin((d-b)/2)**2;
  return 12742*Math.asin(Math.sqrt(Math.min(1,h)));
}

function driverNearbyStations({tr,esc,getSites,isFresh,isLoading,hasPlugged,viewConnectors,render}){
  let sheet,previousContent='',opener=null;
  function update(){
    if(!sheet?.open)return;
    const fresh=isFresh();
    const rows=getSites().map(site=>{
      const facts=driverStationFacts(site,fresh,tr);
      const plugged=fresh && !!hasPlugged?.(site);
      return {site,facts,plugged,km:homeDistance(site),available:fresh && (facts.available>0 || plugged)};
    });
    rows.sort((a,b)=>{
      if(a.km!==b.km)return a.km===null?1:b.km===null?-1:a.km-b.km;
      return String(a.site.name || a.site.id).localeCompare(String(b.site.name || b.site.id),tr('en-ZA','zh-CN'));
    });
    const locationText=homeLocationState==='locating'?tr('Finding your location…','正在获取位置…'):
      homePosition?tr('Sorted by straight-line distance','按直线距离排序'):
      homeLocationState==='unavailable'?tr('Location unavailable. Choose a station below.','暂时无法定位，可直接选择场站。'):'';
    sheet.querySelector('h2').textContent=tr('Nearby stations','附近场站');
    sheet.querySelector('[data-nearby-status]').textContent=locationText;
    const locate=sheet.querySelector('[data-nearby-locate]');
    locate.textContent=tr('Use my location','使用我的位置');
    locate.hidden=!!homePosition || homeLocationState==='locating';
    sheet.querySelector('[data-nearby-close]').setAttribute('aria-label',tr('Close','关闭'));
    function stationRow({site,facts,plugged,km}){
      const key=esc(driverStationKey(site)),url=stationDirections(site,'google');
      const distance=km===null?'':km.toLocaleString(tr('en-ZA','zh-CN'),{maximumFractionDigits:1})+' km';
      return '<li class="nearby-row"><button type="button" class="nearby-pick" data-nearby-pick="'+key+'">'+
        '<strong>'+esc(site.name || site.id)+'</strong><span>'+esc([distance,plugged?tr('Plug connected','已插枪'):facts.availability].filter(Boolean).join(' · '))+'</span>'+
        '<span class="nearby-pick-label">'+tr('Choose connector','选枪')+driverIcon('arrow',15)+'</span></button>'+
        (url?'<a class="nearby-directions" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer" aria-label="'+esc(tr('Directions to ','导航到 ')+(site.name || site.id))+'">'+driverIcon('navigate',16)+tr('Directions','导航')+'</a>':'')+'</li>';
    }
    const available=rows.filter(row=>row.available),other=rows.filter(row=>!row.available);
    const empty=isLoading()?tr('Updating station availability…','正在获取场站状态…'):
      !fresh?tr('Live availability is unavailable.','暂时无法确认场站可用状态。'):
      tr('No available connectors at the moment.','目前暂无可用枪口。');
    const content=(available.length?'<ul class="nearby-list">'+available.map(stationRow).join('')+'</ul>':'<p class="nearby-empty">'+empty+'</p>')+
      (other.length?'<details class="nearby-other"><summary>'+tr('Other stations','其他场站')+' ('+other.length+')</summary><ul class="nearby-list">'+other.map(stationRow).join('')+'</ul></details>':'');
    if(content!==previousContent){
      const list=sheet.querySelector('[data-nearby-list]'),expanded=list.querySelector('details')?.open;
      const focused=document.activeElement,focusKey=focused?.closest('.nearby-row')?.querySelector('[data-nearby-pick]')?.dataset.nearbyPick;
      const focusLink=focused?.matches('a'),focusSummary=focused?.matches('summary');
      previousContent=content;
      list.innerHTML=content;
      const details=list.querySelector('details');
      if(details && expanded)details.open=true;
      if(focusKey){
        const row=Array.from(list.querySelectorAll('[data-nearby-pick]')).find(button=>button.dataset.nearbyPick===focusKey);
        (focusLink?row?.parentElement.querySelector('a'):row)?.focus({preventScroll:true});
      }else if(focusSummary)details?.querySelector('summary').focus({preventScroll:true});
    }
  }
  function createSheet(){
    sheet=document.createElement('dialog');
    sheet.id='nearby-stations';sheet.className='bind-sheet nearby-stations';
    sheet.setAttribute('aria-labelledby','nearby-stations-title');
    sheet.innerHTML='<div class="sheet-handle" aria-hidden="true"></div><div class="sheet-heading"><h2 id="nearby-stations-title"></h2>'+
      '<button type="button" data-nearby-close autofocus>×</button></div><div class="nearby-location"><span role="status" data-nearby-status></span>'+
      '<button type="button" data-nearby-locate></button></div><div data-nearby-list></div>';
    document.body.append(sheet);
    sheet.querySelector('[data-nearby-close]').onclick=()=>sheet.close();
    sheet.querySelector('[data-nearby-locate]').onclick=()=>requestHomeDistance(render);
    sheet.addEventListener('click',event=>{
      const pick=event.target.closest?.('[data-nearby-pick]');
      if(!pick)return;
      const site=getSites().find(item=>driverStationKey(item)===pick.dataset.nearbyPick);
      if(!site){update();return;}
      opener=null;
      sheet.close();
      viewConnectors(site);
    });
    sheet.addEventListener('close',()=>{
      if(sheet.open)return;
      if(opener)(opener.isConnected?opener:document.querySelector('.home-start'))?.focus({preventScroll:true});
      opener=null;
    });
  }
  return {update,close(){if(sheet?.open)sheet.close();},open(button){
    if(!sheet)createSheet();
    if(sheet.open)return;
    opener=button;
    sheet.showModal();
    update();
    if(homeLocationState==='idle')requestHomeDistance(render);
  }};
}

function homeMapPreview(site,tr,esc){
  const point=stationCoordinates(site);
  if(!point)return '<div class="home-no-map">'+driverIcon('pin',24)+tr('Map location not published','场站坐标待公布')+'</div>';
  const key=esc(driverStationKey(site)),coords=point.join(',');
  const googleKey=window.AFE_CONFIG?.AFE_GOOGLE_STATIC_MAPS_KEY;
  let snapshot='';
  if(googleKey && navigator.onLine!==false){
    const url=new URL('https://maps.googleapis.com/maps/api/staticmap');
    url.search=new URLSearchParams({center:coords,zoom:'16',size:'480x206',scale:'2',maptype:'roadmap',
      markers:'color:red|'+coords,language:tr('en','zh-CN'),key:googleKey});
    snapshot='<img class="home-map-image" alt="" referrerpolicy="origin" src="'+esc(url.href)+'">';
  }
  // Public Google Maps share for this exact OCPI location and coordinates.
  const share=!snapshot && navigator.onLine!==false && site.id==='ZA41020001000001' &&
    point[0]===-26.043889 && point[1]===28.06029;
  const shareUrl='https://www.google.com/maps/embed?pb=!1m17!1m12!1m3!1d3584.684136710539!2d28.06029!3d-26.043889!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m2!1m1!2zMjbCsDAyJzM4LjAiUyAyOMKwMDMnMzcuMCJF!5e0!3m2!1sen!2sza!4v1796110210002!5m2!1sen!2sza';
  const embed=share?'<iframe class="home-map-embed" title="'+tr('Google map of 382 Rivonia','382 Rivonia 的 Google 地图')+'" src="'+shareUrl+'" referrerpolicy="origin" loading="lazy"></iframe>':'';
  const zoom=snapshot || share?16:14;
  const mapId=esc([point[0],point[1],zoom,tr('en','zh')].join('/'));
  const live='<div class="driver-live-map" role="region" aria-label="'+tr('Station map','场站地图')+'" data-map-id="'+mapId+'" data-zoom="'+zoom+'" data-lat="'+point[0]+'" data-lon="'+point[1]+'" data-pin="yes"'+(homeMapInteractive?'':' inert')+'></div>'+
    '<span class="driver-map-status" data-map-status role="status" hidden></span><a class="driver-map-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>';
  const view=esc([driverStationKey(site),mapId,share?'embed':snapshot?'static':'local'].join('/'));
  return '<div class="home-map'+(homeMapInteractive?' is-interactive':'')+(share?' has-share':'')+'" data-home-map data-map-view="'+view+'">'+
    '<div class="home-map-live"'+((snapshot || share) && !homeMapInteractive?' inert':'')+'>'+live+'</div>'+snapshot+embed+
    '<button class="home-map-hit" type="button" data-map-info="'+key+'" aria-haspopup="dialog" aria-controls="map-station-sheet" aria-label="'+tr('Station details: ','场站信息：')+esc(site.name || site.id)+'"'+(homeMapInteractive?' hidden':'')+'></button></div>';
}

function removeHomeSiblings(keep){
  while(keep.previousSibling)keep.previousSibling.remove();
  while(keep.nextSibling)keep.nextSibling.remove();
}

// Keep the map in its original DOM ancestry. Moving an iframe reloads its document.
function parkHomeMap(root){
  const map=root.querySelector('[data-map-view]');
  if(!map){root.replaceChildren();return;}
  for(let keep=map;keep!==root;keep=keep.parentElement)removeHomeSiblings(keep);
}

function updateHomeAroundMap(root,html){
  const current=root.querySelector('[data-map-view]');
  if(!current)return false;
  const template=document.createElement('template');
  template.innerHTML=html;
  const next=template.content.querySelector('[data-map-view]');
  if(!next || current.dataset.mapView!==next.dataset.mapView)return false;
  function replaceSiblings(keep,source){
    removeHomeSiblings(keep);
    while(source.previousSibling)keep.parentNode.insertBefore(source.parentNode.firstChild,keep);
    while(source.nextSibling)keep.parentNode.append(source.nextSibling);
  }
  replaceSiblings(current,next);
  replaceSiblings(current.parentElement,next.parentElement);
  return true;
}

function syncHomeMap(root,tr,sites,onSelect,returning=false){
  const frame=root.querySelector('[data-home-map]');
  const host=frame?.querySelector('[data-map-id]');
  if(mountedDriverMap && mountedDriverMap.host!==host)syncDriverMap(null,tr,sites,onSelect);
  if(!host)return;
  const live=host.parentElement,preview=frame.querySelector('.home-map-image,.home-map-embed');
  if(preview && !frame.dataset.previewFailed){
    preview.onerror=()=>{
      frame.dataset.previewFailed='yes';
      if(frame.isConnected && !root.inert)syncHomeMap(root,tr,sites,onSelect);
    };
    if(preview.tagName==='IMG' && preview.complete && !preview.naturalWidth)frame.dataset.previewFailed='yes';
  }
  const showLive=homeMapInteractive || !preview || !!frame.dataset.previewFailed;
  const wasCovered=live.inert;
  live.inert=!showLive;
  if(preview)preview.inert=showLive;
  frame.classList.toggle('is-interactive',homeMapInteractive);
  frame.querySelector('.home-map-hit').hidden=homeMapInteractive;
  host.inert=!homeMapInteractive;
  if(showLive){
    host.dataset.driverMap=host.dataset.mapId;
    syncDriverMap(host,tr,sites,onSelect);
    if(mountedDriverMap && (returning || wasCovered)){
      mountedDriverMap.map.invalidateSize({pan:false,animate:false});
      mountedDriverMap.update();
    }
  }
}

function driverHome({tr,esc,locations,site,loading,catalogError,configured,fresh,returnOrder,driver={}}){
  let selected=site || locations[0];
  if(homePosition && locations.length){
    const ranked=locations.map(item=>({item,km:homeDistance(item)})).filter(entry=>entry.km!==null).sort((a,b)=>a.km-b.km);
    if(ranked.length)selected=ranked[0].item;
  }
  const reportOnly=!selected && !fresh;
  const name=typeof driver.name==='string'?driver.name.trim():'';
  const initial=Array.from(name.split(/\s+/)[0] || '')[0] || '';
  const greeting=name?tr('Hi, ','你好，')+esc(name):tr('Hi there','你好');
  const greetingRow='<header class="home-greeting"><button class="home-avatar" type="button" data-page="profile" aria-label="'+tr('My profile','我的资料')+'">'+
    (initial?esc(initial.toLocaleUpperCase()):driverIcon('profile',23))+'</button><h1>'+greeting+'</h1></header>';
  const resume=returnOrder?'<button type="button" class="home-resume" data-act="return-charge" data-id="'+esc(returnOrder.id)+'">'+driverIcon('plug',18)+
    '<span>'+tr('Return to this charge','返回本次充电')+(returnOrder.gun?' · '+esc(returnOrder.gun):'')+'</span>'+driverIcon('arrow',17)+'</button>':'';
  const siteAction=item=>item?'data-site="'+locations.indexOf(item)+'"':'data-act="report-site"';
  function stationCard(item){
    const title=esc(item?.name || item?.id || '382 Rivonia');
    const address=esc(item ? item.address || item.city || '' : 'Edenburg, Sandton');
    const point=stationCoordinates(item),km=homeDistance(item);
    const {power,availability,price}=driverStationFacts(item,fresh,tr);
    const chip=(icon,label,attr='')=>attr?'<button type="button" class="home-chip" '+attr+'>'+driverIcon(icon,14)+label+'</button>':
      '<span class="home-chip">'+driverIcon(icon,14)+label+'</span>';
    const directions=point?'data-directions="'+esc(driverStationKey(item))+'"':'';
    let distance=tr('Distance','距我多远'),distanceAction=directions?'data-act="home-distance"':'';
    if(km!==null){distance=tr('Direct ','直线 ')+km.toLocaleString(tr('en-ZA','zh-CN'),{maximumFractionDigits:1})+' km';distanceAction=directions;}
    else if(homeLocationState==='locating'){distance=tr('Locating…','定位中…');distanceAction='disabled';}
    else if(homeLocationState==='unavailable'){distance=tr('Map distance','地图查距离');distanceAction=directions;}
    const minutes=km===null?null:Math.max(1,Math.round(km/30*60));
    const eta=minutes===null?tr('Check ETA','查看车程'):tr("Est. {0} min", "粗估 {0} 分钟").replace('{0}', () => minutes);
    const estimateNote=tr('Rough estimate at 30 km/h using straight-line distance. Open navigation for the road route.',
      '按直线距离和平均 30 km/h 粗估，点击导航查看实际路线。');
    const etaAction=minutes===null?directions:directions+' title="'+estimateNote+'" aria-label="'+eta+' · '+estimateNote+'"';
    const explore=tr('Explore station map','浏览场站地图'),navigate=tr('Directions','导航');
    const mapMode='<button type="button" class="home-map-mode" data-act="home-map-mode" aria-pressed="'+homeMapInteractive+'" aria-label="'+explore+'" title="'+explore+'">'+driverIcon('layers',17)+'</button>';
    const mapDirections=point?'<a class="home-map-directions" href="'+esc(stationDirections(item,'google'))+'" target="_blank" rel="noopener noreferrer" aria-label="'+tr('Directions in Google Maps','用 Google Maps 导航')+'">'+driverIcon('navigate',17)+'<span>'+navigate+'</span></a>':'';
    const travel=point?chip('route',distance,distanceAction)+chip('clock',eta,etaAction)+mapMode:'';
    const browseText=item?tr('Charge here','去这里充电<span class="home-select-suffix"> / 选枪</span>'):tr('Station details','场站详情');
    const browseLabel=item?tr('Charge here / Choose connector','去这里充电 / 选枪'):tr('Station details','场站详情');
    const tag=homePosition && point?tr('Nearest station','最近场站'):tr('Charging station','充电场站');
    return '<article class="home-station"><div class="home-station-head"><div class="home-station-top"><span>'+tag+'</span><span class="home-availability">'+driverIcon('plug',13)+esc(availability)+'</span></div>'+
      '<h2><button type="button" '+siteAction(item)+'>'+title+'</button></h2>'+
      (address?'<p class="home-address">'+driverIcon('pin',15)+'<span>'+address+'</span></p>':'')+
      '<div class="home-chips">'+chip('bolt',esc(power))+travel+'</div></div>'+
      homeMapPreview(item,tr,esc)+'<div class="home-station-footer"><div class="home-rate"><small>'+tr('Charging rate','充电费率')+'</small>'+
      '<strong>'+esc(price).replace('/kWh','<small>/kWh</small>')+'</strong></div>'+mapDirections+
      '<button type="button" class="home-charge" aria-label="'+browseLabel+'" '+siteAction(item)+'><span>'+browseText+'</span>'+driverIcon('arrow',16)+'</button></div></article>';
  }
  const directory=selected || reportOnly?stationCard(selected):'<section class="home-empty">'+driverIcon('pin',24)+'<p>'+tr('No public charging stations are listed yet.','暂时没有公开充电场站。')+'</p></section>';
  const shortcuts='<button type="button" class="home-start" data-act="nearby-stations" aria-haspopup="dialog" aria-controls="nearby-stations">'+driverIcon('bolt',24)+
    '<span>'+tr('Start Charging','立即充电')+'</span>'+driverIcon('arrow',20)+'</button>'+
    '<button type="button" data-page="vehicles" class="home-pill home-vehicles">'+driverIcon('car',20)+tr('My vehicles','我的车辆')+'</button>';
  const wallet=Number.isSafeInteger(driver.balance);
  const amount=wallet?'<strong class="home-balance"><small>R</small>'+esc((driver.balance/100).toLocaleString(tr('en-ZA','zh-CN'),{minimumFractionDigits:2,maximumFractionDigits:2}))+'</strong>':
    '<strong class="home-tile-copy">'+(driver.signedIn?tr('View balance','查看余额'):tr('Sign in to view','登录查看'))+'</strong>';
  const orderLabel=returnOrder?tr('Current charge','当前充电'):tr('Recent order','最近订单');
  const orderTitle=returnOrder?(returnOrder.location || returnOrder.gun || tr('View charge','查看充电')):
    driver.recent || (driver.signedIn?(driver.ordersReady?tr('No charges yet','暂无充电订单'):tr('View orders','查看订单')):tr('Sign in to view','登录查看'));
  const tile=(icon,label,body,klass,attrs)=>'<button type="button" class="home-tile '+klass+'" '+attrs+'><span class="home-tile-top">'+driverIcon(icon,21)+driverIcon('diagonal',16)+
    '</span><span class="home-tile-label">'+label+'</span>'+body+'</button>';
  const assets='<div class="home-assets">'+tile('orders',orderLabel,'<strong class="home-tile-copy">'+esc(orderTitle)+'</strong>','home-order',
    returnOrder?'data-act="return-charge" data-id="'+esc(returnOrder.id)+'"':'data-page="orders"')+
    tile('wallet',tr('Wallet balance','钱包余额'),amount,'home-wallet','data-page="wallet"')+'</div>';
  const note=catalogError || reportOnly ? tr('Live station status unavailable','场站实时状态暂不可用'):'';
  const refresh=tr('Refresh station status','刷新场站状态');
  return '<section class="driver-home home-v64" aria-label="'+tr('Home','首页')+'">'+greetingRow+resume+directory+shortcuts+assets+
    (configured?'<div class="home-sync"><span role="status">'+(loading?tr('Updating…','正在更新…'):note)+'</span><button type="button" data-act="refresh" '+(loading?'disabled':'')+'>'+
      driverIcon('refresh',15)+refresh+'</button></div>':'')+'</section>';
}
