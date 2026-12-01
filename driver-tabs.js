'use strict';

const driverIcons = {
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  wallet: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 1 4 15.5z"/><path d="M4 7h14a2 2 0 0 1 2 2v8M15 12h5M6.5 21H20"/><circle cx="16.5" cy="12" r=".7"/>',
  orders: '<path d="M6 3h9l4 4v14H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M14 3v5h5M8 12h8M8 16h8"/>',
  profile: '<circle cx="12" cy="8" r="3.6"/><path d="M4.7 20a7.4 7.4 0 0 1 14.6 0"/>',
  bolt: '<path d="m13.5 2-9 12h6.7l-.8 8 9.1-12h-6.7z"/>',
  pin: '<path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2.4"/>',
  route: '<circle cx="5" cy="17" r="2"/><circle cx="19" cy="6" r="2"/><path d="M7 17h7a3 3 0 0 0 0-6h-4a2.5 2.5 0 0 1 0-5h7"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.2 2"/>',
  arrow: '<path d="M4.5 12h14M13 6.5l5.5 5.5-5.5 5.5"/>',
  next: '<path d="m9 5 7 7-7 7"/>',
  diagonal: '<path d="M6 18 18 6M8 6h10v10"/>',
  navigate: '<path d="m20 4-6.1 16-3.2-6.7L4 10.1z"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  refresh: '<path d="M20 5v5h-5M4 19v-5h5"/><path d="M5.1 8a7.4 7.4 0 0 1 12.7-2L20 10M4 14l2.2 4a7.4 7.4 0 0 0 12.7-2"/>',
  car: '<path d="m5 10 1.5-4.1A2 2 0 0 1 8.4 4.6h7.2a2 2 0 0 1 1.9 1.3L19 10m-14 0h14l1 2.6V18H4v-5.4zM6 18v2m12-2v2M7 14h2m6 0h2"/>',
  support: '<path d="M4 13v-2a8 8 0 0 1 16 0v4c0 3-2 5-6 5"/><rect x="3" y="10" width="4.5" height="7" rx="2"/><rect x="16.5" y="10" width="4.5" height="7" rx="2"/><path d="M12 20h2"/>',
  plug: '<path d="M8 3v5m8-5v5M6 8h12v2a6 6 0 0 1-12 0zM12 16v5"/>',
  scan: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 7h4v4H7zM14 7h3v3h-3zM14 14h3v3h-3zM7 14h2v3H7z"/>'
};

function driverIcon(name,size=20){
  return '<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="'+size+'" height="'+size+'" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+driverIcons[name]+'</svg>';
}

function driverNav(tr, page) {
  const tabs = [
    ['home', tr('Home','首页')], ['wallet', tr('Wallet','钱包')],
    ['scan', tr('Scan','扫码')], ['orders', tr('Orders','订单')], ['profile', tr('Profile','我的')]
  ];
  const active = tabs.some(([key]) => key === page) ? page : 'home';
  const buttons = tabs.map(([key, label]) => {
    return `<button type="button" data-page="${key}" aria-label="${label}" class="${active === key ? 'active' : ''}"
      ${active === key ? 'aria-current="page"' : ''}>
      <span class="nav-icon">${driverIcon(key,22)}</span>
      <span class="nav-label">${label}</span></button>`;
  }).join('');
  return `<nav class="app-nav" aria-label="${tr('Main navigation','主导航')}">${buttons}</nav>`;
}

function driverTab({page, tr, paymentCard = '', hasOrder = false, scanFeedback = '', scanChoices = ''}) {
  function tabLink(to, label) {
    return `<button type="button" class="app-button secondary full" data-page="${to}">${label}</button>`;
  }
  if (page === 'wallet') {
    return `<div class="wallet-page"><div class="wallet-title-row"><h1>${tr('Wallet','钱包')}</h1></div>
      ${paymentCard}</div>`;
  }
  if (page === 'orders') {
    return `<div class="wallet-title-row"><h1>${tr('Orders','订单')}</h1></div>
      ${hasOrder ? '' : `<div class="wallet-empty order-empty"><span class="wallet-empty-icon" aria-hidden="true">${driverIcon('orders',30)}</span>
        <b>${tr('No order open on this device','此设备上暂无已打开的订单')}</b></div>`}
      ${paymentCard}`;
  }
  if (page === 'profile') {
    return `<h1>${tr('Profile','我的')}</h1><section class="app-card rec-card">
      <h2>${tr('Language','语言')}</h2>
      <button type="button" class="rec-refresh" data-act="language">${tr('切换到中文','Switch to English')}</button></section>
      ${tabLink('orders',tr('Charging orders','充电订单'))}`;
  }
  if (page === 'scan') {
    return `<h1>${tr('Scan a charger','扫码找桩')}</h1><section class="app-card rec-card">
      <div class="scan-camera${scanFeedback ? ' scan-received' : ''}"><video data-scan-video playsinline muted hidden></video>
        <i aria-hidden="true" class="scanner-corner tl"></i><i aria-hidden="true" class="scanner-corner tr"></i>
        <i aria-hidden="true" class="scanner-corner bl"></i><i aria-hidden="true" class="scanner-corner br"></i>
        <span class="scan-camera-status" data-camera-status role="status">${scanFeedback || tr('Scan the QR code on the charger','请扫描桩屏上的二维码')}</span></div>
      ${scanChoices}
      <div class="scan-camera-actions"><button type="button" class="app-button" data-act="scan-camera">${tr('Open camera','打开相机')}</button>
        <button type="button" class="app-button secondary" data-act="stop-camera" hidden>${tr('Close camera','关闭相机')}</button></div>
      <form data-driver-code class="rec-picker"><label for="driver-code">${tr('Or enter the charger code','也可以输入充电桩编号')}</label>
        <input class="app-input" id="driver-code" name="code" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="1024" required>
        <button type="submit" class="rec-refresh">${tr('Find charger','查找充电桩')}</button></form>
      <p role="status" data-scan-message></p></section>`;
  }
  return '';
}

// Treat QR payloads as data. Use exact matches and never navigate to the scanned text.
function driverResolveCode(raw, locations) {
  const code = typeof raw === 'string' ? raw.trim() : '';
  if (!code || code.length > 1024) return {kind:'unmatched'};
  const matches = [], stations = [];
  locations.forEach((site,siteIndex) => {
    const rivoniaCabinet=site.id==='ZA41020001000001' &&
      ((site.country_code==='ZA' && site.party_id==='AFE') || (site.country_code==='CN' && site.party_id==='HHD')) &&
      code==='ZA410200010000010001';
    if(code===site.id || rivoniaCabinet)stations.push({kind:'station',siteIndex});
    for (const evse of site.evses) {
      for (const connector of evse.connectors) {
        const identity = [site.country_code,site.party_id,site.id,evse.uid,connector.id];
        const qualified = identity.map(encodeURIComponent).join('/');
        if (code === qualified || (connector.id.length >= 8 && code === connector.id) || (evse.uid.length >= 8 && code === evse.uid)) {
          matches.push({kind:'connector',siteIndex,evseUid:evse.uid,connectorId:connector.id});
        }
      }
    }
  });
  if (matches.length+stations.length > 1) return {kind:'ambiguous'};
  return matches[0] || stations[0] || {kind:code === 'ZA41020001000001000100' ? 'report' : 'unmatched'};
}

let driverCamera = null;
let driverQrDecoder = null;

function driverStopCamera() {
  const capture = driverCamera;
  driverCamera = null;
  if (!capture) return;
  clearTimeout(capture.timer);
  capture.stream?.getTracks().forEach(track => track.stop());
  capture.video.pause();
  capture.video.srcObject = null;
  capture.video.hidden = true;
  capture.open.disabled = false;
  capture.close.hidden = true;
  capture.status.textContent = capture.idleText;
}

function loadDriverQrDecoder() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  if (!driverQrDecoder) {
    driverQrDecoder = new Promise((resolve,reject) => {
      const script = document.createElement('script');
      // Packaged locally from jsqr 1.4.0 (Apache 2.0). Frames stay on the device.
      script.src = new URL('./jsQR.js',document.baseURI).href;
      script.async = true;
      script.onload = () => window.jsQR ? resolve(window.jsQR) : reject(new Error('QR_DECODER_UNAVAILABLE'));
      script.onerror = () => reject(new Error('QR_DECODER_UNAVAILABLE'));
      document.head.appendChild(script);
    }).catch(error => { driverQrDecoder = null; throw error; });
  }
  return driverQrDecoder;
}

function readDriverQrFrame(video, context, decode, centerOnly) {
  // Decode the same part of the camera image that the driver sees with object-fit: cover.
  const cover = Math.max(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight);
  if (!cover) return;
  let width = Math.min(video.videoWidth, video.clientWidth / cover);
  let height = Math.min(video.videoHeight, video.clientHeight / cover);
  if (centerOnly) {
    // Isolate the screen code from reflections and surrounding text without losing its white border.
    width = height = Math.min(width, height) * 0.55;
  }
  const scale = Math.min(1, (centerOnly ? 360 : 840) / Math.max(width, height));
  const outWidth = Math.max(1, Math.round(width * scale));
  const outHeight = Math.max(1, Math.round(height * scale));
  const canvas = context.canvas;
  if (canvas.width !== outWidth) canvas.width = outWidth;
  if (canvas.height !== outHeight) canvas.height = outHeight;
  context.drawImage(video, (video.videoWidth - width) / 2, (video.videoHeight - height) / 2,
    width, height, 0, 0, outWidth, outHeight);
  return decode(context.getImageData(0, 0, outWidth, outHeight).data, outWidth, outHeight)?.data;
}

async function driverScanCamera({root,tr,onCode}) {
  if (driverCamera) return;
  const video = root.querySelector('[data-scan-video]');
  if (!video) return;
  const status = root.querySelector('[data-camera-status]');
  const open = root.querySelector('[data-act="scan-camera"]');
  const close = root.querySelector('[data-act="stop-camera"]');
  const idleText = tr('Scan the QR code on the charger','请扫描桩屏上的二维码');
  const aimHint = tr('Still looking. Centre the whole QR code and tilt the phone to avoid glare. You can also enter the charger code below.',
    '还没读到二维码。请把完整二维码对准中央，稍微调整角度避开反光，也可以在下方输入枪口编号。');
  const unavailable = tr('Camera unavailable. Enter the charger code below.','相机暂不可用，请在下方输入充电桩编号。');
  if (!navigator.mediaDevices?.getUserMedia) { status.textContent = unavailable; return; }
  const capture = {video,status,open,close,idleText,stream:null,timer:null};
  driverCamera = capture;
  open.disabled = true;
  close.hidden = false;
  status.textContent = tr('Opening camera…','正在打开相机…');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'}}});
    if (driverCamera !== capture || !video.isConnected) {
      stream.getTracks().forEach(track => track.stop());
      if (driverCamera === capture) driverStopCamera();
      return;
    }
    capture.stream = stream;
    video.srcObject = stream;
    video.hidden = false;
    await video.play();
    const decode = await loadDriverQrDecoder();
    if (driverCamera !== capture) return;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d',{willReadFrequently:true});
    if (!context) throw new Error('CANVAS_UNAVAILABLE');
    status.textContent = idleText;
    const started = performance.now();
    let centerOnly = true;
    function frame() {
      if (driverCamera !== capture) return;
      if (!video.isConnected || document.hidden) { driverStopCamera(); return; }
      try {
        if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
          const value = readDriverQrFrame(video, context, decode, centerOnly);
          if (value) { driverStopCamera(); onCode(value, status); return; }
          centerOnly = !centerOnly;
        }
      } catch { driverStopCamera(); status.textContent = unavailable; return; }
      if (performance.now() - started >= 4000 && status.textContent === idleText) status.textContent = aimHint;
      capture.timer = setTimeout(frame,250);
    }
    frame();
  } catch (error) {
    if (driverCamera !== capture) return;
    driverStopCamera();
    status.textContent = error.name === 'NotAllowedError' ? tr('Camera access was declined. Enter the charger code below.','未获得相机权限，请在下方输入充电桩编号。') : unavailable;
  }
}

window.addEventListener('pagehide',driverStopCamera);
document.addEventListener('visibilitychange',() => { if (document.hidden) driverStopCamera(); });
