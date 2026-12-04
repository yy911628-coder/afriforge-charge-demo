'use strict';

const AFEMobile=(()=>{
  const bridge=window.AFE_NATIVE,cap=bridge?.Capacitor || window.Capacitor,native=cap?.isNativePlatform?.()===true;
  const plugin=name=>native && cap.isPluginAvailable?.(name)?bridge?.[name] || cap.Plugins?.[name]:null;
  let connected=navigator.onLine!==false,networkRevision=0;
  function connection(value){
    networkRevision++;
    if(connected===value)return;
    connected=value;
    window.dispatchEvent(new Event('afe-connectivity'));
  }
  window.addEventListener('offline',()=>connection(false));
  window.addEventListener('online',()=>connection(true));
  const network=plugin('Network');
  if(network){
    void network.addListener('networkStatusChange',s=>connection(s.connected)).catch(()=>{});
    const revision=networkRevision;
    void network.getStatus().then(s=>{if(networkRevision===revision)connection(s.connected);}).catch(()=>{});
  }
  async function openLink(url){
    const launcher=plugin('AppLauncher'),browser=plugin('Browser');
    if(launcher){
      try{if((await launcher.openUrl({url})).completed)return;}catch{}
    }
    if(url.startsWith('https:') && browser){await browser.open({url});return;}
    location.assign(url);
  }
  // The caller validates the specific checkout or binding URL before handing it to the OS.
  async function checkout(url){
    const browser=plugin('Browser');
    if(!browser){location.assign(url);return;}
    await browser.open({url:String(url)});
  }
  async function shareFile(name,content,title='AFE Charge Tax Invoice'){
    const files=plugin('Filesystem'),share=plugin('Share');
    if(!files || !share)return false;
    const {uri}=await files.writeFile({path:name,directory:'CACHE',data:content,encoding:'utf8'});
    await share.share({title,files:[uri]});
    return true;
  }
  const app=plugin('App');
  if(app){
    const resume=()=>window.dispatchEvent(new Event('afe-app-resume'));
    let returning=false;
    const handleReturn=async (raw,cold=false)=>{
      if(returning)return;
      const route=afeReturnRoute(raw,window.AFE_CONFIG?.AFE_PUBLIC_APP_URL);
      if(!route)return;
      // getLaunchUrl can return the same intent again after a WebView reload.
      const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))),n=>n.toString(16).padStart(2,'0')).join('');
      if(returning || (cold && sessionStorage.getItem('afe.native.last-return')===fingerprint))return;
      returning=true;sessionStorage.setItem('afe.native.last-return',fingerprint);
      try{await plugin('Browser')?.close();}catch{}
      location.replace(new URL('index.html'+route,location.href).href);
    };
    void app.addListener('appUrlOpen',e=>{void handleReturn(e.url).catch(()=>{});}).catch(()=>{});
    void app.getLaunchUrl().then(e=>e && handleReturn(e.url,true)).catch(()=>{});
    void app.addListener('appStateChange',s=>{if(s.isActive)resume();}).catch(()=>{});
    void plugin('Browser')?.addListener('browserFinished',resume).catch(()=>{});
  }
  document.addEventListener('click',e=>{
    const link=e.target.closest?.('a[href]');
    if(!native || !link || e.defaultPrevented || e.button!==0 || e.ctrlKey || e.metaKey)return;
    const url=new URL(link.href);
    const external=['maps.apple.com','www.google.com','www.waze.com','www.openstreetmap.org'].includes(url.hostname) &&
      url.protocol==='https:' && !url.port && !url.username && !url.password;
    const privacy=url.href==='mailto:evan@afecharge.co.za' || url.href==='https://eservices.inforegulator.org.za/services.aspx';
    if(!external && !privacy && !/^tel:\+\d{8,15}$/.test(url.href))return;
    e.preventDefault();void openLink(url.href).catch(()=>location.assign(url.href));
  });
  return {online:()=>connected,native,plugin,checkout,shareFile};
})();

function afeReturnRoute(raw,publicEntry){
  let link,base;
  try{link=new URL(raw);base=new URL(publicEntry);}catch{return null;}
  if(link.protocol!=='https:' || link.origin!==base.origin || link.username || link.password ||
     ![base.pathname,base.pathname.replace(/\/$/,'')+'/index.html'].includes(link.pathname))return null;
  const fragment=new URLSearchParams(link.hash.slice(1)),pass=fragment.get('afe_payment_return'),id=fragment.get('attempt');
  if(/^[\w-]{43}$/.test(pass || '') && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id || ''))
    return '#'+new URLSearchParams({afe_payment_return:pass,attempt:id});
  const reset=fragment.get('reset');
  if(/^[\w-]{16,160}$/.test(reset || ''))return '#'+new URLSearchParams({reset});
  if(link.searchParams.get('account')!=='wallet')return null;
  const status=link.searchParams.get('card_link'),card=fragment.get('linked_card');
  const bill=link.searchParams.get('bill_return');
  if(!status && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(bill || ''))return '?account=wallet&bill_return='+bill;
  if(!status)return '?account=wallet';
  const binding=fragment.get('binding'),ids=new URLSearchParams();
  if(/^[0-9a-f]{64}$/.test(binding || ''))ids.set('binding',binding);
  if(status==='verified' && /^[0-9a-f]{64}$/.test(card || ''))ids.set('linked_card',card);
  if(status==='unconfirmed' || (status==='verified' && ids.has('linked_card'))){
    const hash=ids.toString();
    return '?account=wallet&card_link='+status+(hash?'#'+hash:'');
  }
  return null;
}

function updateChargeNumber(node,text,waitingLabel){
  if(!node)return;
  if(text==null){
    if(!node.classList.contains('meter-skeleton')){node.replaceChildren();node.className='meter-skeleton';delete node.dataset.reading;}
    node.setAttribute('role','img');node.setAttribute('aria-label',waitingLabel);return;
  }
  if(node.dataset.reading===text)return;
  const previous=node.dataset.reading;
  node.dataset.reading=text;node.setAttribute('role','img');node.setAttribute('aria-label',text);
  node.className='meter-number';
  const characters=Array.from(text);
  if(!previous || node.children.length!==characters.length){
    node.replaceChildren(...characters.map(character=>{
      const digit=document.createElement('i');
      digit.textContent=character;digit.setAttribute('aria-hidden','true');
      return digit;
    }));
    return;
  }
  const animate=!document.hidden && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  characters.forEach((character,index)=>{
    if(character===previous[index])return;
    const digit=node.children[index];
    digit.textContent=character;
    if(!animate || !/\d/.test(character))return;
    const before=document.createElement('i'),after=document.createElement('i');
    before.textContent=previous[index];before.className='meter-old';
    after.textContent=character;after.className='meter-new';
    digit.replaceChildren(before,after);
    after.addEventListener('animationend',()=>{if(after.parentNode===digit)digit.textContent=character;},{once:true});
  });
}
