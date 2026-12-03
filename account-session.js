'use strict';
const AFEAuth = (() => {
  const key='afe.driver.v1.'+AFE_BASE_URL, signedOut=key+'.signed-out', payKey='afe.production.payment.v2.'+AFE_BASE_URL;
  let timer, session;
  function read(store) { try {return JSON.parse(store.getItem(key));} catch {return null;} }
  function clearPrivate() { try {sessionStorage.removeItem('afe.email-verification.v2.'+AFE_BASE_URL);sessionStorage.removeItem(payKey);sessionStorage.removeItem('afe.start-submission.'+AFE_BASE_URL);sessionStorage.removeItem('afe.start-wait.'+AFE_BASE_URL);sessionStorage.removeItem('afe.intent.'+AFE_BASE_URL);sessionStorage.removeItem('afe.production.payment.v1.'+AFE_BASE_URL);} catch {} }
  const previewToken=/^preview\.[a-f0-9]{32}\.driver$/;
  function valid(s) {return typeof s?.token==='string' && !previewToken.test(s.token) && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(s.token) && Number.isFinite(s.expiresAt) && s.expiresAt>Date.now();}
  // The retired preview used a temporary identity keyed to the web origin, separately from the live backend.
  function discardPreviewSession(){
    sessionStorage.removeItem('afe-preview-plug');
    const origin=location.origin,previewKey='afe.driver.v1.'+origin;
    for(const store of [sessionStorage,localStorage]){
      let old;
      try{old=JSON.parse(store.getItem(previewKey));}catch{continue;}
      if(!previewToken.test(old?.token))continue;
      store.removeItem(previewKey);
      if(store===sessionStorage){
        for(const prefix of ['afe.production.payment.v2.','afe.start-wait.','afe.intent.'])store.removeItem(prefix+origin);
      }
    }
    localStorage.removeItem('afe.charge.preference.'+origin+'.v68-test-driver');
  }
  function showSignedOut() {
    const url=new URL(location.href);
    url.searchParams.set('account','login');url.searchParams.delete('bill_return');url.searchParams.delete('card_link');url.hash='';
    if(navigator.onLine && AFEMobile.online()){location.replace(url.href);return;}
    // A first visit can go offline before a service worker controls this tab.
    // Remove all account views before waiting to load a fresh app document.
    const chinese=document.documentElement.lang.startsWith('zh');
    const panel=document.createElement('main');
    panel.className='app-card';panel.dataset.signedOut='true';
    const heading=document.createElement('h1'),message=document.createElement('p');
    heading.textContent=chinese?'已退出本机登录':'Signed out on this device';
    message.textContent=chinese?'网络恢复后会自动打开登录页。':'Sign-in will open when your connection returns.';
    panel.append(heading,message);
    document.body.replaceChildren(panel);
    history.replaceState(null,'',url.href);
    function reconnect(){
      if(navigator.onLine===false || !AFEMobile.online())return;
      window.removeEventListener('online',reconnect);
      window.removeEventListener('afe-connectivity',reconnect);
      location.replace(url.href);
    }
    window.addEventListener('online',reconnect);
    window.addEventListener('afe-connectivity',reconnect);
  }
  function end() {
    clearTimeout(timer);session=null;clearPrivate();
    localStorage.removeItem(key);sessionStorage.removeItem(key);localStorage.setItem(signedOut,'yes');
    showSignedOut();
  }
  function schedule() {clearTimeout(timer); if(session) timer=setTimeout(end,Math.max(0,session.expiresAt-Date.now()));}
  function begin(data,remember) {
    if (!valid(data)) throw new ChargeApiError(502,'INVALID_SESSION');
    const next={token:data.token,expiresAt:data.expiresAt};
    clearPrivate();localStorage.removeItem(key);sessionStorage.removeItem(key);
    (remember?localStorage:sessionStorage).setItem(key,JSON.stringify(next));
    localStorage.removeItem(signedOut);session=next;schedule();
  }
  discardPreviewSession();
  const saved=read(sessionStorage) || read(localStorage);
  if(valid(saved)){session=saved;schedule();}
  else if(saved){clearPrivate();localStorage.removeItem(key);sessionStorage.removeItem(key);localStorage.setItem(signedOut,'yes');}
  window.addEventListener('storage',e=>{if(e.storageArea===localStorage &&
    ((e.key===key && !read(sessionStorage)) || (e.key===signedOut && e.newValue==='yes'))) {
      clearPrivate();
      if(e.key===signedOut || (e.key===key && !e.newValue)){
        clearTimeout(timer);session=null;sessionStorage.removeItem(key);showSignedOut();
      }else location.reload();
    }});
  window.addEventListener('pageshow',e=>{if(e.persisted) location.reload();});
  return {token:()=>valid(session)?session.token:null,begin,end,wasSignedOut:()=>localStorage.getItem(signedOut)==='yes'};
})();
