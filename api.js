'use strict';
const AFE_API_MOCK_MODE = false;
const AFE_BASE_URL = window.AFE_CONFIG?.AFE_PRODUCTION_BASE_URL;

class ChargeApiError extends Error {
  constructor(status, code, retryAfter) {
    super(code);
    this.status = status;
    this.code = code;
    if (Number.isSafeInteger(retryAfter) && retryAfter > 0) this.retryAfter = retryAfter;
  }
}

const AFEApi = (() => {
  const statusReads=new Map();
  function sessionStatus(pass,live=false){
    const path='/api/ocpi/session-status'+(live?'?view=live':'');
    const key=JSON.stringify([pass,path,AFEAuth.token()]);
    if(!statusReads.has(key))statusReads.set(key,request(path,pass).finally(()=>statusReads.delete(key)));
    return statusReads.get(key);
  }
  function endpoint(path) {
    if (!AFE_BASE_URL) throw new ChargeApiError(0, 'PRODUCTION_BACKEND_NOT_CONFIGURED');
    let base;
    try { base = new URL(AFE_BASE_URL); } catch { throw new ChargeApiError(0, 'INVALID_PRODUCTION_BACKEND'); }
    const localPreview=location.hostname==='127.0.0.1' && base.origin===location.origin;
    if ((!localPreview && base.protocol !== 'https:') || base.username || base.password || base.search || base.hash ||
        base.pathname !== '/' || base.hostname.toLowerCase().includes('sandbox')) {
      throw new ChargeApiError(0, 'INVALID_PRODUCTION_BACKEND');
    }
    return new URL(path, base.origin);
  }

  async function request(path, pass, body, method, needsAccount=false, signal) {
    if(!AFEMobile.online())throw new ChargeApiError(0,'NETWORK_OFFLINE');
    const url = endpoint(path);
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), path==='/me/data-export'?120000:35000);
    const readOnly=(method || (body===undefined?'GET':'POST'))==='GET';
    const onNetwork=()=>{if(!AFEMobile.online())controller.abort();};
    const cancel=()=>controller.abort();
    if(signal?.aborted)cancel();
    else signal?.addEventListener('abort',cancel,{once:true});
    if(readOnly)window.addEventListener('afe-connectivity',onNetwork);
    try {
      const headers = {Accept: 'application/json'};
      const token=needsAccount || pass!==undefined ? AFEAuth.token() : null;
      if ((needsAccount || pass!==undefined) && !token) throw new ChargeApiError(401,'LOGIN_REQUIRED');
      if(token) headers.Authorization='Bearer '+token;
      if (pass !== undefined) {
        if (!/^[A-Za-z0-9_-]{43}$/.test(pass)) throw new ChargeApiError(0, 'INVALID_OPERATOR_PASS');
        headers['X-AFE-Order-Pass'] = pass;
      }
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch(url, {
        headers, method: method || (body === undefined ? 'GET' : 'POST'),
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        signal: controller.signal, keepalive: path==='/auth/logout'
      });
      let data;
      try { data = await response.json(); } catch { throw new ChargeApiError(response.status, 'INVALID_BACKEND_RESPONSE'); }
      if (data?.environment !== 'production' || data.fixture==='v68-preview') throw new ChargeApiError(response.status, 'PRODUCTION_FEED_UNCONFIRMED');
      if (!response.ok) {
        if (response.status===401 && token && AFEAuth.token()===token && ['SESSION_EXPIRED','LOGIN_REQUIRED'].includes(data.error)) AFEAuth.end();
        if(response.status===409 && data.error==='OVERDUE_ORDERS' && token && AFEAuth.token()===token){
          window.dispatchEvent(new CustomEvent('afe-overdue-orders',{detail:{totalOverdueCents:data.totalOverdueCents}}));
        }
        throw new ChargeApiError(response.status, typeof data.error === 'string' && /^[A-Z0-9_]{1,90}$/.test(data.error)
          ? data.error : 'BACKEND_ERROR', data.retryAfter);
      }
      return data;
    } finally { clearTimeout(deadline);signal?.removeEventListener('abort',cancel);if(readOnly)window.removeEventListener('afe-connectivity',onNetwork); }
  }
  return Object.freeze({
    watchEarlyOrder:(id,signal)=>request('/me/orders/'+encodeURIComponent(id)+'/early-status',undefined,undefined,'GET',true,signal),
    account: (path,method='GET',body) => request(path,undefined,body,method,path==='/auth/logout' || path==='/me' || path.startsWith('/me/')),
    stations: () => request('/api/ocpi/stations'),
    paymentCapabilities: () => request('/api/payments/capabilities'),
    createCheckout: (pass, body) => request('/api/payments/checkout', pass, body),
    paymentStatus: pass => request('/api/payments/status', pass),
    commandCapabilities: () => request('/api/ocpi/command-capabilities'),
    sessionStatus,
    cancelStart: (pass,target) => request('/api/charge/cancel-start',pass,{target}),
    startSession: (pass,target,funded=false,stopCondition) => request(funded?'/api/charge/start':'/api/ocpi/start-session',pass,
      {target,...(stopCondition && {stopCondition})}),
    stopSession: (pass,target) => request('/api/ocpi/stop-session',pass,{target})
  });
})();
