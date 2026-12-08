'use strict';

const earlyStartReason=value=>['NO_ENERGY','COMMUNICATION_TIMEOUT'].includes(value)?value:null;
function confirmedEarlyStart(order){
  return (order?.settlement==='SETTLED' || order?.status==='NO_ENERGY') && order.energyKwh===0 && order.costCents===0 ? earlyStartReason(order.earlyStartFailure) : null;
}
function earlyStartMessage(reason,tr){
  return reason==='COMMUNICATION_TIMEOUT'?
    tr('Communication between your vehicle and the charger timed out. No energy was delivered and you were not charged. Unplug and reconnect to try again.','车辆与充电桩通信超时。本次未充电，未产生扣费，请重新插枪重试。'):
    tr('The session ended before energy was delivered. You were not charged. Unplug and reconnect to try again.','本次启动在出电前结束，未产生扣费。请重新插枪重试。');
}
function driverEarlyAlerts({owner,tr,openBill,freeze,refreshBill}){
  let watch=null,dialog=null,dialogOwner='';
  const shown=new Set();
  function show(id,reason){
    const uid=owner();
    if(document.hidden || !uid || !id || !earlyStartReason(reason))return;
    freeze(id,reason);
    const key='afe.early-start.'+AFE_BASE_URL+'.'+uid;
    let prior=[];
    try{const saved=JSON.parse(localStorage.getItem(key));if(Array.isArray(saved))prior=saved;}catch{}
    if(dialog?.open || shown.has(uid+'/'+id) || prior.includes(id))return;
    const alert=document.createElement('dialog');
    dialog=alert;dialogOwner=uid;alert.className='start-cancel-dialog early-start-dialog';
    alert.setAttribute('role','alertdialog');alert.setAttribute('aria-labelledby','early-start-title');
    alert.setAttribute('aria-describedby','early-start-message');
    alert.innerHTML='<h2 id="early-start-title"></h2><p id="early-start-message"></p><div><button type="button" autofocus></button><button type="button" data-wait></button></div>';
    alert.querySelector('h2').textContent=tr('Charging failed to start','启动失败');
    alert.querySelector('p').textContent=earlyStartMessage(reason,tr);
    const [close,view]=alert.querySelectorAll('button');
    close.textContent=tr('Got it','知道了');view.textContent=tr('View bill','查看账单');
    close.onclick=()=>alert.close();
    view.onclick=()=>{alert.close();if(owner()===uid)openBill(id);};
    alert.addEventListener('close',()=>{alert.remove();if(dialog===alert){dialog=null;dialogOwner='';}},{once:true});
    document.body.append(alert);alert.showModal();
    shown.add(uid+'/'+id);
    try{localStorage.setItem(key,JSON.stringify([...prior.slice(-31),id]));}catch{}
  }
  function stop(){if(watch){clearTimeout(watch.timer);watch.controller.abort();watch=null;}}
  function sync(order){
    const uid=owner();
    if(dialog?.open && dialogOwner!==uid)dialog.close();
    const age=Date.now()-Date.parse(order?.startedAt || order?.createdAt);
    if(!uid || !order?.id || !Number.isFinite(age) || age>=300000 || document.hidden || !AFEMobile.online() || !AFEApi.watchEarlyOrder){
      stop();return;
    }
    if(watch?.uid===uid && watch.id===order.id)return;
    stop();
    const state=watch={id:order.id,uid,controller:new AbortController(),timer:null};
    const deadline=Date.now()+300000-age;
    async function next(){
      if(state!==watch || document.hidden || owner()!==uid || !AFEMobile.online() || Date.now()>=deadline)return;
      let delay=250;
      try{
        const result=await AFEApi.watchEarlyOrder(state.id,state.controller.signal);
        if(state!==watch || owner()!==uid || document.hidden || !AFEMobile.online())return;
        if(result.state==='FAILED' && earlyStartReason(result.earlyStartFailure)){
          show(state.id,result.earlyStartFailure);void refreshBill(state.id,uid);return;
        }
        if(result.state==='CLOSED')return;
        if(result.state!=='WAITING')delay=8000;
      }catch{delay=8000;}
      if(state===watch)state.timer=setTimeout(next,delay);
    }
    void next();
  }
  return {sync,show};
}

function driverAccount({root,tr,esc,navigate,render,getPage,getPayments,getChargeConnector,sessionLocation}) {
  const protectedPages=new Set(['profile','profile-edit','vehicles','vehicle-new','security','email-verify','password','delete','settings','wallet','wallet-refunds','orders','order-info','history-detail','invoice','notifications']);
  const publicPages=new Set(['login','register','forgot','reset','information-officer','guest-settings']);
  let exporting=false,openOrder=null,detailRequest=0;
  let historyId='',billForm=null,billTimer,billDeadline,detailError=false,boundBill=null;
  const billIds=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const cardIds=/^[0-9a-f]{64}$/;
  const retryMemory=new Map();
  let profile=null,orders=[],ordersOwner='',ordersState='',willVisit='',emailHint='',notice='',working=false,ordersLoad=0;
  const earlyAlerts=driverEarlyAlerts({owner:()=>profile?.user.uid,tr,
    freeze:(id,reason)=>getPayments().freezeEarlyStart?.(id,reason),
    refreshBill:async(id,uid)=>{
      if(uid!==profile?.user.uid)return;
      if(detailId()===id){await loadOrderDetail();return;}
      await loadOrders();
      if(uid===profile?.user.uid && getPayments().orderId()===id)await getPayments().checkStatus();
    },
    openBill:id=>{historyId=id;navigate('history-detail');}});
  function recentFailure(order){
    const reason=confirmedEarlyStart(order),elapsed=Date.now()-Date.parse(order?.endedAt);
    if(reason && elapsed>=0 && elapsed<10*60*1000)earlyAlerts.show(order.id,reason);
  }
  let wallet=null,walletState='',walletRequest=0;
  const money=cents=>'R'+(cents/100).toFixed(2);
  const topupKey=()=> 'afe.wallet.topup.'+AFE_BASE_URL+'.'+profile.user.uid;
  let validating=!!AFEAuth.token();
  let waitingForAccount=false;
  const orderTime=value=>new Date(value).toLocaleString(tr('en-ZA','zh-CN'),{
    timeZone:'Africa/Johannesburg',timeZoneName:'short'
  });
  const codeKey='afe.email-verification.v2.'+AFE_BASE_URL;
  let mailStatus='loading',statusRequest=0,resendTimer;
  function pendingCode(purpose) {
    try {
      const value=JSON.parse(sessionStorage.getItem(codeKey));
      if(value?.expiresAt>Date.now() && value.purpose===purpose && value.owner===(purpose==='existing'?profile?.user.uid:null))return value;
    } catch {}
    return null;
  }
  const entry=new URL(location.href), resetParams=new URLSearchParams(entry.hash.slice(1));
  let resetCode=resetParams.get('reset');
  if(resetCode){entry.hash='';history.replaceState(null,'',entry.pathname+entry.search);}
  window.addEventListener('hashchange',()=>{
    const url=new URL(location.href),code=new URLSearchParams(url.hash.slice(1)).get('reset');
    if(!code)return;
    resetCode=code;url.hash='';history.replaceState(null,'',url.pathname+url.search);navigate('reset',false);
  });
  const requested=entry.searchParams.get('account');
  let initial=resetCode?'reset':['delete','login','wallet','register','forgot','information-officer'].includes(requested)?requested:null;
  const billReturn=requested==='wallet' && entry.searchParams.get('bill_return');
  if(billReturn){
    if(!resetCode && billIds.test(billReturn)){historyId=billReturn;initial='history-detail';}
    entry.searchParams.delete('bill_return');
  }
  const cardReturnKey='afe.card-link.connector.'+AFE_BASE_URL;
  const topupReturnKey='afe.topup.connector.'+AFE_BASE_URL;
  const cardLinkReturn=requested==='wallet' && entry.searchParams.has('card_link');
  const cardLinkVerified=cardLinkReturn && entry.searchParams.get('card_link')==='verified';
  const returnedCardId=cardLinkVerified ? resetParams.get('linked_card') : null;
  const returnedBinding=cardLinkReturn && /^[a-f0-9]{64}$/.test(resetParams.get('binding') || '')?resetParams.get('binding'):null;
  if(cardLinkReturn){
    entry.searchParams.delete('card_link');
    resetParams.delete('linked_card');resetParams.delete('binding');entry.hash=resetParams.toString();
  }
  if(requested){entry.searchParams.delete('account');history.replaceState(null,'',entry.pathname+entry.search+entry.hash);}
  const api=(path,method,body)=>AFEApi.account(path,method,body);
  const bindingStatus=cardVerification({owner:()=>profile?.user.uid,api,tr,navigate,linked:async(owner,id)=>{
    if(profile?.user.uid!==owner)return;
    if(!profile.cards.some(card=>card.id===id)){
      const updated=await api('/me');
      if(profile?.user.uid!==owner || updated?.user?.uid!==owner)return;
      profile=updated;
    }
    restoreBillBinding(id);render();
  }});
  const invoices=driverInvoices({tr,esc,api,owner:()=>profile?.user.uid,getPage,navigate,render});
  root.addEventListener('change',e=>{
    const input=e.target;
    if(input.name==='cardId' && input.form?.dataset.accountForm==='pay-bill' && billForm?.id===detailId() && billForm.owner===profile?.user.uid){
      billForm.cardId=input.value;return;
    }
    if(input.name!=='vatVendor' || input.form?.dataset.accountForm!=='invoice-recipient')return;
    const vat=input.form.elements.vat;
    vat.required=input.checked;vat.disabled=!input.checked;
    if(!input.checked)vat.value='';
  });
  const dashboard=ordersDashboard({root,tr,esc,render,api,owner:()=>profile?.user.uid,getPage,sessionLocation,getPayments,recentFailure});
  let returnHandled=false;
  function checkoutContext(){
    return {owner:profile?.user.uid,connector:getPage()==='wallet' && walletBill()?null:getChargeConnector(),vehicleId:getPayments().vehicle(),
      until:Date.now()+60*60000};
  }
  function returnContexts(key){
    try{
      const all=JSON.parse(localStorage.getItem(key+'.'+profile.user.uid));
      return Array.isArray(all)?all.filter(v=>v?.owner===profile.user.uid && v.until>Date.now()):[];
    }catch{return [];}
  }
  function rememberCheckout(key,context,fields) {
    if(!context.owner || context.owner!==profile?.user.uid)return;
    const saved={...context,...fields};
    // Prefer the originating tab. An installed app can return from Peach in a new tab.
    const pending=returnContexts(key).filter(v=>v.flow!==saved.flow);
    try {sessionStorage.setItem(key,JSON.stringify(saved));}catch{}
    try {localStorage.setItem(key+'.'+context.owner,JSON.stringify([...pending,saved].slice(-8)));}catch{}
  }
  function openUnpaidOrders(){dashboard.showUnpaid();navigate('orders');}
  function restoreBillBinding(linkedId){
    const owner=profile?.user.uid;
    if(!owner)return;
    const contexts=returnContexts(cardReturnKey);
    try{
      const tab=JSON.parse(sessionStorage.getItem(cardReturnKey));
      if(tab?.owner===owner && tab.until>Date.now() && !contexts.some(c=>c.flow===tab.flow))contexts.push(tab);
    }catch{}
    const bills=contexts.filter(c=>billIds.test(c.billId) && cardIds.test(c.flow));
    const returning=c=>cardLinkReturn && c.flow===returnedBinding &&
      (validating || ['login','wallet'].includes(getPage()) || detailId()===c.billId);
    const flow=linkedId?bills.find(c=>bindingStatus.verified(c.flow,linkedId) &&
      (returning(c) || detailId()===c.billId)):bills.find(returning);
    if(!flow)return;
    const card=profile.cards.find(c=>c.direct && bindingStatus.verified(flow.flow,c.id));
    // A return URL can identify an attempt. Only its authenticated status can select a card.
    if(card){
      boundBill={owner,id:flow.billId,cardId:card.id,choose:true};
      try{localStorage.setItem(cardReturnKey+'.'+owner,JSON.stringify(contexts.filter(c=>c.flow!==flow.flow)));}catch{}
      try{if(JSON.parse(sessionStorage.getItem(cardReturnKey))?.flow===flow.flow)sessionStorage.removeItem(cardReturnKey);}catch{}
    }
    if(cardLinkReturn && returnedBinding===flow.flow){
      dashboard.showUnpaid();
      historyId=flow.billId;
      if(validating)initial='history-detail';
      else if(getPage()==='login')willVisit='history-detail';
      else if(getPage()==='wallet')navigate('history-detail');
    }
    if(boundBill && detailId()===boundBill.id && !billForm?.busy){billForm=boundBill;boundBill=null;}
  }
  function takeCheckoutReturn() {
    if(returnHandled || billReturn || requested!=='wallet' || !profile?.user.uid)return null;
    const key=cardLinkReturn?cardReturnKey:topupReturnKey,owner=profile.user.uid;
    const pending=returnContexts(key);
    let saved;
    try {saved=JSON.parse(sessionStorage.getItem(key));}catch{}
    if(saved?.owner!==owner || !(saved.until>Date.now()))saved=pending.length===1?pending[0]:null;
    if(cardLinkReturn && returnedBinding && saved?.flow!==returnedBinding)saved=pending.find(v=>v.flow===returnedBinding);
    returnHandled=true;
    if(!saved || saved.billId)return null;
    try {sessionStorage.removeItem(key);localStorage.setItem(key+'.'+owner,JSON.stringify(pending.filter(v=>v.flow!==saved.flow)));}catch{}
    if(typeof saved.connector!=='string' || !saved.connector)return null;
    if(cardLinkReturn){
      const matched=returnedBinding?bindingStatus.verified(returnedBinding,returnedCardId):!cardIds.test(saved.flow);
      const card=matched && cardLinkVerified && profile.cards.find(c=>c.direct && c.id===returnedCardId);
      return card?{...saved,funding:'card',cardId:card.id}:null;
    }
    return /^[a-f0-9]{16}$/.test(saved.reference)?{...saved,funding:'wallet'}:null;
  }
  const button=(page,en,zh)=>'<button type="button" class="acct-row" data-page="'+page+'">'+tr(en,zh)+'<span aria-hidden="true">›</span></button>';
  const action=(op,text,id='')=>'<button type="button" class="rec-refresh" data-account="'+op+'" data-id="'+esc(id)+'">'+text+'</button>';
  const field=(name,label,type='text',attrs='',value='')=>'<label class="acct-field">'+label+'<input class="app-input" name="'+name+'" type="'+type+'" '+attrs+' value="'+esc(value)+'"></label>';
  const form=(name,contents,submit)=>'<form class="acct-form" data-account-form="'+name+'">'+contents+
    '<button class="acct-primary" type="submit">'+submit+'</button></form>';
  const feedback=()=>'<p class="acct-message" role="status" data-account-message>'+esc(notice)+'</p>';
  const back=(page,label)=>'<button type="button" class="app-back" data-page="'+page+'"><span aria-hidden="true">‹</span> '+label+'</button>';
  const title=label=>'<h1>'+label+'</h1>';
  const card=html=>'<section class="app-card rec-card">'+html+'</section>';
  const refunds=walletRefundPage({tr,esc,api,owner:()=>profile?.user.uid,render,getPage,announce,describe,loadWallet,card,action,form,field,money});
  const pwHint=()=>tr('Use at least 8 characters, including a letter and a number.','至少 8 位，包含字母和数字。');
  const email=()=>field('email',tr('Email address','邮箱地址'),'email','autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" maxlength="254" placeholder="name@example.com" required',emailHint);
  const pw=(name,label,fresh)=>field(name,label,'password','autocomplete="'+(fresh?'new-password':'current-password')+'" '+(fresh?'minlength="8" ':'')+'maxlength="256" required');
  const newPw=()=>pw('password',tr('New password','新密码'),true)+'<small>'+pwHint()+'</small>'+pw('confirm',tr('Confirm password','确认密码'),true);
  const legal=(section,en,zh)=>{
    const language=tr('en','zh');
    const edition=language==='zh'?'zh':'en';
    return '<a href="./legal.html?lang='+edition+'#'+section+'" data-legal="true">'+tr(en,zh)+
      (language===edition?'':' <small lang="en">(English)</small>')+'</a>';
  };
  function target(page) {
    if(protectedPages.has(page) && !profile){willVisit=page;return validating?'account-loading':'login';}
    return page;
  }
  function announce(message,bad=false,payment=false) {
    notice=message;
    const node=document.querySelector('dialog.bind-sheet[open] [data-account-message]') || root.querySelector('[data-account-message]');
    if(node){node.textContent=message;node.setAttribute('role',bad?'alert':'status');node.classList.toggle('payment-alert',bad && payment);}
  }
  function describe(e){
    const errors={
      WALLET_SETTLEMENT_BEFORE_DELETION:['Settle charging, top-ups and refunds first. Request any remaining refundable balance in Wallet.','请先结清充电、充值和退款。如有可退余额，可前往钱包办理原路退款。'],
      REFUND_CHARGE_UNSETTLED:['Wait for your charging order to settle.','请等本次充电订单结清后再申请退款。'],
      REFUND_BALANCE_CHANGED:['Your refundable balance changed. Review the updated amount.','可退余额已变动，请核对最新金额。'],
      REFUND_RECEIPT_UNAVAILABLE:['We could not verify the original payment. Contact the station to check this top-up.','暂时无法核实原充值，请联系场站核对这笔付款。'],
      REFUND_TOPUP_NOT_FOUND:['The original top-up could not be found.','未找到这笔已付款充值。'],
      REFUND_PENDING:['This top-up already has a refund in progress.','该笔充值已有退款在处理中。'],
      REFUND_REQUEST_CHANGED:['Review the updated refund details.','请核对最新退款信息。'],
      WALLET_REVIEW_REQUIRED:['Contact the station to reconcile your wallet.','请联系场站核对钱包流水。'],
      WALLET_TOPUP_PENDING:['You already have a pending top-up. Check it below.','已有一笔待确认充值，请查看该笔付款。'],
      TOPUP_STATUS_UNCONFIRMED:['Peach has not confirmed the payment yet. You can check again.','Peach 尚未确认这笔付款，可稍后刷新。'],
      TOPUP_DELIVERY_UNCONFIRMED:['Check your pending top-up before paying again.','请先查看待确认的充值记录。'],
      TOPUP_NOT_STARTED:['The top-up could not be started. Please try again.','本次充值未能启动，请重试。'],
      CARD_IN_USE:['This card is used by a session awaiting settlement.','此卡有一笔充电订单正在结算，结清后可解绑。'],
      CARD_DIRECT_NOT_CONFIGURED:['Peach card payments are awaiting activation.','Peach 正式绑卡扣款待开通。'],
      CARD_VERIFICATION_UNAVAILABLE:['Card verification is unavailable. Try again shortly or open Wallet to top up.','银行验证服务暂时不可用。请稍后再试，或前往钱包充值。'],
      WALLET_TOPUP_NOT_CONFIGURED:['Peach top-ups are not available yet.','Peach 正式充值尚未开通。'],
      INVALID_WALLET_AMOUNT:['Enter a positive rand amount with up to two decimals.','请输入大于零的兰特金额，最多两位小数。'],
      INVALID_LOGIN:['Email or password is incorrect.','邮箱或密码不正确。'],PASSWORD_INCORRECT:['Check your current password.','当前密码不正确。'],
      INVALID_PASSWORD:['Use at least 8 characters with letters and numbers.','密码至少 8 位，并包含字母和数字。'],
      INVALID_EMAIL:['Enter a valid email address.','请输入有效邮箱。'],PASSWORD_CONFIRM:['The passwords must match.','两次输入的密码需一致。'],
      CONSENT_REQUIRED:['Read and accept both policies to register.','注册前请阅读并同意两份协议。'],
      REGISTRATION_EMAIL_NOT_CONFIGURED:['Email verification is not available yet.','邮箱验证服务尚未开通。'],
      EMAIL_CODE_REQUIRED:['Enter the six-digit code sent to your email.','请输入邮件中的六位验证码。'],
      INVALID_EMAIL_CODE:['Check the six digits in your latest email. If the code has expired, request another.','请核对最新邮件里的六位数字。验证码过期后可重新获取。'],
      VERIFICATION_COOLDOWN:['Wait one minute before requesting another code.','请等一分钟再重新获取验证码。'],
      EMAIL_CODE_LOCKED:['Three incorrect codes. Try again in 10 minutes.','连续三次验证码错误，请在 10 分钟后重试。'],
      INVALID_REGISTER_TOKEN:['Email verification has expired. Request a new code.','本次邮箱验证已过期，请重新获取验证码。'],
      CLIENT_UPDATE_REQUIRED:['Refresh the app to continue.','请刷新应用后继续。'],
      EMAIL_ALREADY_VERIFIED:['This email has already been verified.','此邮箱已完成验证。'],
      REGISTRATION_UNAVAILABLE:['This email cannot be registered. Try signing in.','该邮箱无法再次注册，请尝试登录。'],
      INVALID_SA_PHONE:['Enter a South African mobile number, such as 082 000 0000.','请输入南非手机号，例如 082 000 0000。'],
      INVALID_VIN:['A VIN has 17 letters and numbers and excludes I, O and Q.','VIN 为 17 位，不含 I、O、Q。'],
      INVALID_RESET:['The reset link has expired or was used. Request another email.','链接已过期或已使用，请重新申请。'],
      RESET_EMAIL_NOT_CONFIGURED:['Password recovery email is not available yet.','密码重置邮件服务尚未开通。'],
      EMAIL_DELIVERY_UNAVAILABLE:['We could not confirm that your email was sent. Please try again shortly.','暂时无法确认邮件已发出，请稍后再试。'],
      END_CHARGE_BEFORE_DELETION:['Finish your charging session and refresh its status before deleting the account.','请先结束充电并刷新订单状态，再注销账户。'],
      TRY_LATER:['Too many attempts. Please try again later.','操作次数过多，请稍后再试。'],
      ACCOUNT_DATABASE_NOT_FOUND:['The account database is being set up. Please try again later.','账户数据库正在配置，请稍后重试。'],
      ACCOUNT_DATABASE_PERMISSION_DENIED:['The account service is waiting for database access. Please try again later.','账户服务正在等待数据库授权，请稍后重试。'],
      ACCOUNT_SERVICE_UNAVAILABLE:['The account service is temporarily unavailable. Please try again.','账户服务暂时无法连接，请重试。'],
      DELETION_PENDING:['Deletion is in progress. Re-enter your password to finish.','账户正在删除，请重新输入密码以完成注销。']};
    return errors[e.code]?tr(...errors[e.code]):tr('The request did not complete. Try again.','请求未完成，请重试。');
  }
  let notifications=[],notificationOwner='',notifying=false,notificationError=false;
  function notificationText(n){
    const amount=money(n.costCents || 0).replace(/^R\s*/,'');
    if(Number.isFinite(n.energyKwh) && ['TEST_CREDIT_SETTLED','WALLET_SETTLED','CARD_PAID'].includes(n.kind) && !n.shortfallCents && !n.operatorReviewCents){
      const source=n.kind==='TEST_CREDIT_SETTLED'?tr('station test credit','本站试充额度'):n.kind==='CARD_PAID'?tr('bank card','银行卡'):tr('wallet','钱包');
      return tr("Charging ended. {0} kWh delivered, R{1} paid from {2}.", "您的充电已结束，共充 {0} 度，{2}扣费 R{1}。").replace(/\{(\d+)\}/g, (_, i) => [n.energyKwh, amount, source][i]);
    }
    switch(n.kind){
      case 'STARTED':return tr('The charger has started. Meter readings will appear as they arrive.','桩端已启动，电表读数将在上报后显示。');
      case 'TEST_CREDIT_SETTLED':return tr('Internal charging test completed. Test credit used: ','内部试充结束，本次使用运营额度 ')+money(n.fundedCents)+(n.operatorReviewCents?' · '+tr('AFE to reconcile','AFE 待核对差额')+' '+money(n.operatorReviewCents):'');
      case 'CARD_PAID':return tr("[AFE Charge] Charging ended. Your card ending {0} was charged R {1}.", "【AFE Charge】充电结束，已从您尾号 {0} 的银行卡扣款 R {1}。").replace(/\{(\d+)\}/g, (_, i) => [n.last4, amount][i]);
      case 'CARD_UNPAID':return tr("R{0} is still due. Open the order to pay.", "仍有 R{0} 待支付，请打开订单补缴。").replace('{0}', () => amount);
      case 'WALLET_SETTLED':return n.shortfallCents?tr("[AFE Charge] Charging ended. Wallet payment applied. Outstanding: {0}.", "【AFE Charge】充电结束，钱包已抵扣，剩余待补 {0}。").replace('{0}', () => money(n.shortfallCents)):
        tr("[AFE Charge] Charging ended. Your wallet was charged R {0}.", "【AFE Charge】充电结束，已从钱包扣款 R {0}。").replace('{0}', () => amount);
      case 'CARD_DECLINED':return tr("Your bank declined the card payment of R{0}. Open your charging order to choose another card.", "银行未通过本次 R{0} 扣款。请打开充电订单，选择另一张银行卡支付。").replace('{0}', () => amount);
      case 'NO_CHARGE':return tr('[AFE Charge] Charging ended. The final bill is R0.00.','【AFE Charge】充电结束，本次应付 R0.00。');
      default:return '';
    }
  }
  function toastText(text,isPaymentError=false){
    const message=document.createElement('aside');message.className='charge-toast'+(isPaymentError?' payment-failure-toast':'');message.setAttribute('role',isPaymentError?'alert':'status');
    message.textContent=text;document.body.append(message);setTimeout(()=>message.remove(),6500);
  }
  async function loadNotifications(){
    const uid=profile?.user?.uid;if(!uid || notifying || document.hidden || !AFEMobile.online())return;
    notifying=true;
    try{
      const {notifications:items}=await api('/me/notifications');
      if(profile?.user.uid!==uid || !Array.isArray(items))return;
      const key='afe.notifications.'+AFE_BASE_URL+'.'+uid;
      let seen;try{seen=JSON.parse(localStorage.getItem(key));}catch{}
      const fresh=Array.isArray(seen)?items.filter(x=>!seen.includes(x.id)).reverse():[];
      const payments=getPayments(),activeId=payments.ongoingOrder()?.id;
      const visible=fresh.filter(n=>!(n.kind==='STARTED' && n.orderId===activeId && getPage()==='station' && payments.hasDispatch()));
      if(visible.length)toastText(visible.map(n=>(activeId && n.orderId && n.orderId!==activeId?tr('Earlier order · ','此前订单 · '):'')+notificationText(n)).join('\n'),visible.some(n=>n.kind==='CARD_DECLINED'));
      localStorage.setItem(key,JSON.stringify(items.map(x=>x.id)));
      notifications=items;notificationOwner=uid;notificationError=false;
      if(activeId && fresh.some(n=>n.orderId===activeId)){
        void payments.checkStatus();
        if(getPage()==='home')void loadOrders();
      }
    }catch{notificationError=true;}finally{notifying=false;if(getPage()==='notifications')render();}
  }
  setInterval(loadNotifications,12000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void loadNotifications();});
  window.addEventListener('afe-connectivity',()=>{if(AFEMobile.online())void loadNotifications();});
  let resuming=false;
  window.addEventListener('afe-app-resume',async ()=>{
    const uid=profile?.user.uid;
    if(resuming || !uid || !AFEMobile.online())return;
    resuming=true;
    try{
      const fresh=await api('/me');
      if(profile?.user.uid!==uid || fresh.user?.uid!==uid)return;
      profile=fresh;
      const ref=returnContexts(topupReturnKey).at(-1)?.reference;
      if(ref)await reconcileReturn(ref);else await loadWallet();
      if(profile?.user.uid===uid){void getPayments().checkStatus();render();}
    }catch{}finally{resuming=false;}
  });
  window.addEventListener('afe-charge-update',()=>{
    void loadNotifications();
    if(detailId())void loadOrderDetail();
  });
  function detailId(){
    return getPage()==='history-detail'?historyId:getPage()==='order-info'?getPayments().orderId():'';
  }
  function refreshVisibleBill(){
    if(detailId() && !document.hidden && AFEMobile.online())void loadOrderDetail();
  }
  document.addEventListener('visibilitychange',refreshVisibleBill);
  for(const event of ['afe-connectivity','afe-app-resume','pageshow'])window.addEventListener(event,refreshVisibleBill);
  const billKey=(owner,id)=>'afe.bill.'+AFE_BASE_URL+'.'+owner+'.'+id;
  function rememberedRetry(owner,id){
    const key=billKey(owner,id);
    let saved=retryMemory.get(key);
    try{saved=saved || JSON.parse(sessionStorage.getItem(key));}catch{}
    return saved && cardIds.test(saved.cardId) && billIds.test(saved.requestId)?saved:null;
  }
  function rememberRetry(owner,id,attempt){
    const key=billKey(owner,id);
    if(attempt)retryMemory.set(key,attempt);else retryMemory.delete(key);
    try{if(attempt)sessionStorage.setItem(key,JSON.stringify(attempt));else sessionStorage.removeItem(key);}catch{}
  }
  function walletBill(id){
    const owner=profile?.user.uid;
    if(!owner)return '';
    const key=billKey(owner,'wallet-return');
    try{
      if(id)localStorage.setItem(key,JSON.stringify({id,until:Date.now()+3600000}));
      const saved=JSON.parse(localStorage.getItem(key));
      return saved?.until>Date.now() && billIds.test(saved.id)?saved.id:'';
    }catch{return '';}
  }
  function detailOrder(){
    const id=detailId(),owner=profile?.user.uid;
    if(!id || !owner)return null;
    if(openOrder?.owner===owner && openOrder?.order.id===id)return openOrder.order;
    if(getPage()==='history-detail'){const selected=dashboard.selected();return selected?.id===id?selected:null;}
    return owner===ordersOwner?orders.find(o=>o.id===id):null;
  }
  function showBill(result,owner,id){
    if(profile?.user.uid!==owner || detailId()!==id || result?.order?.id!==id)return false;
    recentFailure(result.order);
    const prior=openOrder?.owner===owner && openOrder.order.id===id?openOrder:null;
    const knownStart=prior?.verificationStart;
    const action=result.paymentAction?.status==='requires_customer_action'?result.paymentAction:null;
    const verificationStart=action?.startedAt || (result.order.settlement==='PAYMENT_PENDING'?knownStart:null);
    openOrder={owner,order:result.order,paymentAction:action,verificationStart};detailError=false;
    const settled=result.order.settlement || result.order.status;
    const saved=rememberedRetry(owner,id);
    if(saved && saved.requestId===result.order.cardPaymentRetry?.lastRequestId)rememberRetry(owner,id,null);
    if((settled==='SETTLED' || settled==='COMPLETED') && result.order.payment_status!=='UNPAID'){
      rememberRetry(owner,id,null);
      if(walletBill()===id){try{localStorage.removeItem(billKey(owner,'wallet-return'));}catch{}}
    }
    clearTimeout(billTimer);clearTimeout(billDeadline);
    if(settled==='PAYMENT_PENDING' || result.paymentAction){
      if(!document.hidden && AFEMobile.online())billTimer=setTimeout(refreshVisibleBill,7000);
      const remaining=Date.parse(verificationStart)+60000-Date.now();
      if(remaining>0)billDeadline=setTimeout(()=>{if(profile?.user.uid===owner && detailId()===id)render();},remaining);
    }
    render();return true;
  }
  async function loadOrderDetail(){
    const id=detailId(),owner=profile?.user.uid,ticket=++detailRequest;
    if(!billIds.test(id) || !owner)return false;
    try{
      const result=await api('/me/orders/'+encodeURIComponent(id));
      return ticket===detailRequest && showBill(result,owner,id);
    }catch{
      if(ticket===detailRequest && profile?.user.uid===owner && detailId()===id){
        detailError=true;render();
        clearTimeout(billTimer);
        if(openOrder?.order?.settlement==='PAYMENT_PENDING' && !document.hidden && AFEMobile.online())billTimer=setTimeout(refreshVisibleBill,10000);
      }
      return false;
    }
  }
  function billCards(order){
    return (profile?.cards || []).filter(c=>c.direct && cardIds.test(c.id) && c.id!==order.cardPaymentRetry?.excludedCardId);
  }
  function syncBillSelection(view){
    if(!billForm?.choose || billForm.owner!==profile?.user.uid || billForm.id!==detailId())return;
    const input=view.querySelector('form[data-account-form="pay-bill"] select[name="cardId"]');
    if(input && billForm.cardId && Array.from(input.options).some(o=>o.value===billForm.cardId))input.value=billForm.cardId;
  }
  function billPanel(order){
    if(order?.funding==='wallet' && order.payment_status==='UNPAID' && order.outstandingCents>0)
      return '<section class="payment-alert"><strong>'+tr('Unpaid wallet balance','待支付钱包欠款')+' '+money(order.outstandingCents)+'</strong><p>'+
        tr('Your next wallet top-up will go towards your outstanding wallet balance.','下次钱包充值将优先抵扣钱包欠款。')+'</p>'+action('bill-wallet',tr('Top up wallet','前往钱包充值'),order.id)+'</section>';
    if(!order || order.funding!=='card')return '';
    const id=order.id,status=order.settlement || order.status;
    const same=openOrder?.owner===profile?.user.uid && openOrder?.order===order;
    const verification=same && openOrder.paymentAction;
    const mayVerify=verification && (!verification.expiresAt || Date.parse(verification.expiresAt)>Date.now());
    const state=billForm?.id===id && billForm.owner===profile?.user.uid?billForm:null;
    const message=state?.message?'<p role="status">'+esc(state.message)+'</p>':'';
    const check=action('bill-check',tr('Check payment status','查询付款状态'),id);
    if(status==='PAYMENT_PENDING' || verification){
      const late=same && Date.now()-Date.parse(openOrder.verificationStart)>=60000;
      const text=order.underReview?tr('AFE is checking this payment with Peach. We will update this order once confirmed.','AFE 正在与 Peach 核对这笔扣款，确认后会更新订单。'):
        late?tr('Verification timed out. Your bank has not confirmed the payment yet.','验证超时，银行尚未确认扣款结果。'):
        verification?tr('Complete the verification with your bank.','请完成银行验证。'):tr('Waiting for your bank to confirm payment.','正在等待银行确认付款。');
      return '<section class="'+(late?'payment-alert':'acct-item')+'" role="'+(late?'alert':'status')+'"><p>'+text+'</p>'+
        (mayVerify && !state?.busy?action('bill-verify',tr('Resume bank verification','继续银行验证'),id):'')+check+message+'</section>';
    }
    if(status!=='PAYMENT_REQUIRED' || !Number.isSafeInteger(order.outstandingCents) || order.outstandingCents<=0)return message;
    const canRetry=same && order.cardPaymentRetry?.enabled===true;
    const prior=rememberedRetry(profile.user.uid,id);
    const unknown=!!prior;
    const outcome=order.cardPaymentRetry?.lastStatus;
    const alert=unknown?tr('We are confirming your last payment request. Check its status before trying again.','上次付款请求的结果待确认，请先查询付款状态。'):
      outcome==='expired'?tr('Verification timed out. You were not charged for this attempt.','验证超时，本次未扣款。'):
      outcome==='cancelled'?tr('Verification was cancelled. You were not charged for this attempt.','验证已取消，本次未扣款。'):
      outcome==='unavailable'?tr('Payment could not be started. Please try again.','暂时未能发起付款，请重试。'):
      tr('Your bank declined the card payment. Choose another card to pay this bill.','银行未通过本次扣款，请更换银行卡支付此账单。');
    let controls='';
    if(state?.busy)controls='<p role="status">'+tr('Checking payment…','正在确认付款…')+'</p>';
    else if(unknown && canRetry){
      const masked=profile.cards.find(c=>c.id===prior.cardId)?.last4;
      controls=check+action('bill-continue',tr('Continue the original payment','继续确认原付款')+(masked?' · '+esc(masked):''),id);
    }else if(canRetry && state?.choose){
      const cards=billCards(order);
      if(cards.length)controls='<form class="acct-form" data-account-form="pay-bill" data-order="'+esc(id)+'"><label class="acct-field">'+tr('Choose a different card','选择另一张银行卡')+
        '<select class="app-select" name="cardId" required><option value="">'+tr('Select card','请选择银行卡')+'</option>'+
        cards.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.brand)+' ···· '+esc(c.last4)+'</option>').join('')+
        '</select></label><button type="submit" class="acct-primary">'+tr('Pay ','确认支付 ')+money(order.outstandingCents)+'</button></form>';
      else controls='<p>'+tr('Add a bank card to pay this bill.','请新增一张银行卡支付此账单。')+'</p>';
    }else if(canRetry)controls=action('bill-choose',tr('Retry payment for this bill','重新支付此账单'),id);
    else if(detailError || unknown)controls=check;
    else if(same)controls='<p>'+tr('Card repayment is currently unavailable.','银行卡补付服务暂未开放。')+'</p>';
    if(canRetry && !unknown && !state?.busy)controls+=state?.adding
      ?bindingConsentForm()+action('bill-cancel-add',tr('Cancel adding a card','取消新增银行卡'),id)
      :action('bill-add-card',tr('Add a bank card','新增银行卡'),id);
    const walletLink=state?.busy || state?.adding?'':action('bill-wallet',tr('Manage cards in Wallet','前往钱包管理银行卡'),id);
    return '<section class="payment-alert" role="alert"><strong>'+tr(unknown?'Payment status':'Payment failed',unknown?'付款状态':'支付失败')+'</strong><p>'+alert+'</p><p>'+
      tr('Outstanding','待支付金额')+' <strong>'+money(order.outstandingCents)+'</strong></p>'+controls+walletLink+message+'</section>';
  }
  async function openBillVerification(result){
    const address=new URL(result.paymentAction.url);
    if(address.origin!==new URL(AFE_BASE_URL).origin || address.username || address.password || address.hash ||
       address.pathname!=='/api/cards/repay/page' || !/^[\w-]{43}$/.test(address.searchParams.get('state') || '') ||
       Array.from(address.searchParams).length!==1)throw Error('Invalid verification URL');
    await AFEMobile.checkout(address.href);
  }
  async function billPay(id,cardId,resume=false){
    const order=detailOrder(),owner=profile?.user.uid;
    if(!owner || id!==detailId() || !billIds.test(id) || billForm?.busy || order?.cardPaymentRetry?.enabled!==true ||
       order.funding!=='card' || (order.settlement || order.status)!=='PAYMENT_REQUIRED')return;
    const saved=rememberedRetry(owner,id);
    if(resume?!saved:saved || !billCards(order).some(c=>c.id===cardId))return;
    const attempt=saved || {cardId,requestId:crypto.randomUUID()};
    const state=billForm={id,owner,busy:true,choose:false};
    rememberRetry(owner,id,attempt);render();
    try{
      const result=await api('/me/orders/'+encodeURIComponent(id)+'/retry-payment','POST',attempt);
      if(result?.order?.id!==id || !['SETTLED','PAYMENT_REQUIRED','PAYMENT_PENDING'].includes(result.order.settlement))throw Error('Unconfirmed order');
      rememberRetry(owner,id,null);
      if(profile?.user.uid!==owner || detailId()!==id)return;
      ++detailRequest;
      showBill(result,owner,id);
      if(result.paymentAction)await openBillVerification(result);
      else if(result.order.settlement==='SETTLED')toastText(tr('Your bill has been paid.','本账单已支付。'));
    }catch(e){
      if(['CARD_RETRY_NOT_AVAILABLE','CARD_RETRY_PENDING','CHOOSE_ANOTHER_CARD','CARD_RETRY_REQUEST_CHANGED','LINK_CARD_FIRST','CARD_DIRECT_NOT_CONFIGURED'].includes(e.code))rememberRetry(owner,id,null);
      if(profile?.user.uid!==owner || detailId()!==id)return;
      state.message=['CHOOSE_ANOTHER_CARD','LINK_CARD_FIRST'].includes(e.code)?tr('Choose another linked card.','请选择另一张已绑定的银行卡。'):
        tr('We could not confirm this payment. Check its status.','暂时无法确认本次付款，请查询付款状态。');
      await loadOrderDetail();
    }finally{
      state.busy=false;
      if(profile?.user.uid===owner && detailId()===id)render();
    }
  }
  async function exportData(){
    if(exporting || !profile)return;
    const owner=profile.user.uid;
    exporting=true;render();
    try{
      const {data}=await api('/me/data-export');
      if(owner!==profile?.user.uid || getPage()!=='settings')return;
      if(data?.profile?.uid!==owner || data.formatVersion!==1)throw new Error('Invalid export');
      const name='AFE-Charge-Data-'+new Date().toISOString().slice(0,10)+'-'+crypto.randomUUID().slice(0,8)+'.json';
      const json=JSON.stringify(data,null,2);
      if(AFEMobile.native && await AFEMobile.shareFile(name,json,tr('My AFE Charge data','我的 AFE Charge 数据')))return;
      const url=URL.createObjectURL(new Blob([json],{type:'application/json;charset=utf-8'}));
      const download=document.createElement('a');download.href=url;download.download=name;
      document.body.append(download);download.click();download.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
      announce(tr('Your JSON download is ready.','你的 JSON 数据文件已准备好。'));
    }catch(e){
      if(owner===profile?.user.uid && getPage()==='settings' && e.name!=='AbortError')
        announce(tr('Could not export your data. Please try again.','导出未完成，请重试。'),true);
    }finally{exporting=false;if(getPage()==='settings')render();}
  }
  async function refresh(){
    const token=AFEAuth.token(),result=await api('/me');
    if(token!==AFEAuth.token())throw new ChargeApiError(401,'SESSION_EXPIRED');
    profile=result;void loadNotifications();
    if(cardLinkReturn)await bindingStatus.restore(returnedBinding,true);
    else void bindingStatus.restore(null,false);
    if(cardLinkReturn)restoreBillBinding();
    if(billReturn && billIds.test(billReturn))dashboard.showUnpaid();
    return profile;
  }
  async function loadOrders(){
    const owner=profile?.user.uid;
    if(!owner)return;
    if(ordersOwner!==owner){ordersOwner=owner;orders=[];}
    const n=++ordersLoad;ordersState='loading';render();
    try{const value=await api('/me/orders');if(n!==ordersLoad || owner!==profile?.user.uid)return;orders=value.orders;ordersState='ready';recentFailure(orders[0]);}
    catch{if(n===ordersLoad && owner===profile?.user.uid)ordersState='error';}
    finally{if(n===ordersLoad && owner===profile?.user.uid && ['home','orders','order-info'].includes(getPage()))render();}
  }
  function ongoingOrder(exclude){
    return ordersOwner===profile?.user.uid?orders.find(o=>o.id!==exclude && o.target && ['IN_PROGRESS','AWAITING_CDR'].includes(o.settlement)):null;
  }
  async function loadWallet(){
    const uid=profile?.user.uid,n=++walletRequest;
    if(!uid)return;
    walletState='loading';
    try{
      const value=await api('/me/wallet');
      if(profile?.user.uid!==uid || n!==walletRequest)return;
      if(value.currency!=='ZAR' || ![value.balanceCents,value.dueCents,value.minimumCents].every(x=>Number.isSafeInteger(x) && x>=0) ||
        !Array.isArray(value.entries))throw new Error('Invalid wallet');
      wallet=value;walletState='ready';
    }catch{if(n===walletRequest){wallet=null;walletState='error';}}
    finally{if(n===walletRequest && ['home','wallet','station'].includes(getPage()))render();}
  }
  function walletPanel(){
    if(!wallet)return card('<h2>'+tr('Available balance','可用余额')+'</h2>'+(walletState==='error'?
      action('reload-wallet',tr('Retry loading balance','重新读取余额')):'<p>'+tr('Loading balance…','正在读取余额…')+'</p>'));
    const pending=wallet.pendingTopup;
    let main='<h2>'+tr('Available balance','可用余额')+'</h2><p class="wallet-balance">'+money(wallet.balanceCents)+'</p>';
    if(wallet.testCredit)main+='<h3>'+tr('Internal test credit','内部试充额度')+'</h3><p><strong>'+money(wallet.testCredit.remainingCents)+'</strong> · '+esc(wallet.testCredit.stationName)+'</p>';
    if(wallet.dueCents)main+='<p class="rec-alert">'+tr('Outstanding charging cost','待补充电费')+' · '+money(wallet.dueCents)+'</p>';
    main+='<p>'+tr('To start charging, your balance must be above ','启动充电时，钱包余额须大于 ')+money(wallet.minimumCents)+tr('.','。')+'</p>';
    if(pending){
      main+='<p>'+tr('Pending top-up','待确认充值')+' · R'+esc(pending.amount)+'</p>'+action('check-topup',tr('Check payment','查询付款结果'),pending.id);
      if(pending.underReview)main+='<p>'+tr('AFE is checking this top-up with Peach.','AFE 正在与 Peach 核对这笔充值。')+'</p>';
      if(pending.redirect_url)main+=action('continue-topup',tr('Continue to Peach','继续前往 Peach'));
    }else if(wallet.topupEnabled)main+=form('topup',field('amount',tr('Top-up amount (ZAR)','充值金额（兰特）'),'number','min="0.01" max="99999999.99" step="0.01" inputmode="decimal" required'),tr('Top up with Peach','使用 Peach 充值'));
    else main+='<p>'+tr('Top-ups will open when Peach activates live payments.','Peach 正式支付开通后即可充值。')+'</p>';
    main+=button('wallet-refunds','Refund to original card','原路退款')+action('reload-wallet',tr('Refresh balance','刷新余额'));
    const rows=wallet.entries.map(item=>{
      if(item.kind==='TEST_CREDIT' || item.kind==='TEST_CREDIT_CHARGE'){
        const issued=item.kind==='TEST_CREDIT';
        return '<article class="acct-item"><strong>'+tr(issued?'Test credit issued':'Test credit used',issued?'试充额度入账':'试充额度使用')+
          ' · '+(issued?'+':'−')+money(Math.abs(item.creditDeltaCents))+'</strong><p>'+esc(item.note)+' · '+esc(orderTime(item.createdAt))+
          (item.operatorReviewCents?' · '+tr('AFE to reconcile','AFE 待核对差额')+' '+money(item.operatorReviewCents):'')+'</p></article>';
      }
      const ledgerLabels={TOPUP:['Top-up','钱包充值'],CHARGE:['Charging','充电消费'],REFUND:['Refund','原路退款'],REFUND_RELEASE:['Refund returned to wallet','退款金额退回钱包']};
      return '<article class="acct-item"><strong>'+tr(...(ledgerLabels[item.kind] || ['Wallet activity','钱包流水']))+
      ' · '+(item.deltaCents>=0?'+':'−')+money(Math.abs(item.deltaCents))+'</strong><p>'+esc(orderTime(item.createdAt))+
      (item.kind==='REFUND'?' · '+refunds.label(item.status):'')+
      (item.shortfallCents?' · '+tr('Shortfall','本单差额')+' '+money(item.shortfallCents):'')+
      (item.repaidCents?' · '+tr('Applied to outstanding cost','已抵扣欠费')+' '+money(item.repaidCents):'')+'</p></article>';
    }).join('');
    return card(main)+card('<h2>'+tr('Wallet activity','钱包流水')+'</h2>'+(rows || '<p>'+tr('No transactions yet.','暂无交易记录。')+'</p>'));
  }
  function cardBinding() {
    if (!wallet) return (walletState==='error' ? action('reload-wallet',tr('Retry loading card services','重新读取绑卡服务')) :
      '<p role="status">'+tr('Checking card services…','正在读取绑卡服务…')+'</p>') + feedback();
    if (!wallet.cardDirectEnabled) return '<p>'+tr('Peach card linking is awaiting activation.','Peach 正式绑卡待开通。')+'</p>'+feedback();
    return bindingConsentForm();
  }
  function bindingConsentForm(){
    return form('bind-card','<label class="acct-check"><input type="checkbox" name="consent" required> '+
      tr('I authorise AFE to debit this card for the final bill of each charging session I start with it. I can unlink it after settlement.',
        '我授权 AFE 按我选择此卡启动的每次充电最终账单扣款，结清后可解绑。')+'</label>',tr('Link a bank card','绑定银行卡'))+feedback();
  }
  function openTopup(url){
    let dest;
    try{dest=new URL(url);}catch{}
    const local=location.hostname==='127.0.0.1' && dest?.origin===location.origin && dest.pathname==='/local/topup';
    if((!local && dest?.origin!=='https://secure.peachpayments.com') || dest.username || dest.password || dest.hash)throw new ChargeApiError(502,'INVALID_CHECKOUT_URL');
    return AFEMobile.checkout(dest.href);
  }
  async function checkMail(){
    const request=++statusRequest;
    mailStatus='loading';
    try {
      const result=await api('/auth/registration-status');
      if(request===statusRequest)mailStatus=result.emailVerificationAvailable?'ready':'off';
    } catch {if(request===statusRequest)mailStatus='error';}
    if(request===statusRequest && ['register','email-verify','forgot'].includes(getPage()))render();
  }
  function enter(page){
    if(page!=='invoice')invoices.leave();
    notice='';
    ++detailRequest;clearTimeout(billTimer);clearTimeout(billDeadline);detailError=false;
    if(!billForm?.busy)billForm=null;
    if(boundBill && boundBill.owner===profile?.user.uid && boundBill.id===detailId()){billForm=boundBill;boundBill=null;}
    clearTimeout(resendTimer);
    if(page==='orders' && profile)dashboard.enter();else dashboard.leave();
    if(['home','wallet','station'].includes(page) && profile)void loadWallet();
    if(page==='wallet-refunds' && profile)refunds.enter();
    if(page==='notifications' && profile)void loadNotifications();
    if(page==='home' && profile)void loadOrders();
    if((page==='order-info' || page==='history-detail') && profile)void loadOrderDetail();
    if(['register','email-verify','forgot'].includes(page))void checkMail();
  }
  function purposeForPage(){
    return getPage()==='email-verify'?'existing':getPage()==='forgot'?'reset':'register';
  }
  async function sendCode(address,purpose){
    const page=getPage();
    const path={existing:'/me/email/code',register:'/auth/send-code',reset:'/auth/forgot-password'}[purpose];
    const data=await api(path,'POST',purpose==='existing'?{}:{email:address});
    if(page!==getPage())return;
    emailHint=address.trim().toLowerCase();
    sessionStorage.setItem(codeKey,JSON.stringify({email:address.trim().toLowerCase(),purpose,
      owner:purpose==='existing'?profile.user.uid:null,expiresAt:Date.now()+data.expiresIn*1000,resendAt:Date.now()+data.retryAfter*1000}));
    notice='';render();root.querySelector('input[autocomplete="one-time-code"]')?.focus();
  }
  function mailProgress(labels,step){
    return '<ol class="mail-progress" aria-label="'+tr('Verification steps','邮箱验证步骤')+'">'+labels.map((label,i)=>
      '<li'+(i===step?' aria-current="step"':'')+' class="'+(i<=step?'reached':'')+'">'+label+'</li>').join('')+'</ol>';
  }
  function updateMailTimer(purpose,pending){
    clearTimeout(resendTimer);
    const panel=root.querySelector('[data-mail-stage]');
    if(!panel || panel.dataset.mailStage!==purpose)return;
    const now=Date.now();
    if(now>=pending.expiresAt){
      emailHint=pending.email;notice=tr('Your verification expired. Request a new code.','本次验证已过期，请重新获取验证码。');render();return;
    }
    const lock=Math.max(0,Math.ceil(((pending.lockedUntil || 0)-now)/1000));
    const remaining=Math.max(lock,0,Math.ceil((pending.resendAt-now)/1000));
    const resend=panel.querySelector('[data-account="resend-code"]');
    if(resend){
      resend.disabled=remaining>0;
      resend.textContent=remaining?tr("Resend in {0}s", "{0} 秒后可重发").replace('{0}', () => remaining):tr('Resend code','重新发送验证码');
      if(!working)panel.querySelector('button[type="submit"]').disabled=lock>0;
    }
    resendTimer=setTimeout(()=>updateMailTimer(purpose,pending),remaining?1000:Math.max(1,pending.expiresAt-now));
  }
  function mailError(error,purpose){
    const pending=pendingCode(purpose);
    const wait=error.retryAfter;
    if(!wait || !['EMAIL_CODE_LOCKED','VERIFICATION_COOLDOWN'].includes(error.code))return describe(error);
    if(pending){
      pending.resendAt=Date.now()+wait*1000;
      if(error.code==='EMAIL_CODE_LOCKED')pending.lockedUntil=pending.resendAt;
      sessionStorage.setItem(codeKey,JSON.stringify(pending));
      updateMailTimer(purpose,pending);
    }
    return error.code==='EMAIL_CODE_LOCKED'
      ?tr("Too many incorrect codes. Try again in {0} min.", "连续输错验证码，请在 {0} 分钟后再试。").replace('{0}', () => Math.ceil(wait/60))
      :tr("Please wait {0}s before requesting another code.", "请在 {0} 秒后重新获取验证码。").replace('{0}', () => wait);
  }
  root.addEventListener('paste',event=>{
    const input=event.target;
    if(!input.matches('input[autocomplete="one-time-code"]'))return;
    const pasted=event.clipboardData?.getData('text') || '';
    const digits=pasted.replace(/[\s-]/g,'');
    if(/^\d{6}$/.test(digits)){event.preventDefault();input.value=digits;input.dispatchEvent(new Event('input',{bubbles:true}));}
  });
  function verificationScreen(purpose){
    clearTimeout(resendTimer);
    const existing=purpose==='existing',reset=purpose==='reset';
    const heading=existing?tr('Verify email','验证邮箱'):reset?tr('Forgot password','忘记密码'):tr('Create an account','注册账户');
    const head=back(existing?'security':'login',existing?tr('Account security','账户安全'):tr('Sign in','登录'))+title(heading);
    const pending=pendingCode(purpose);
    const steps=[tr('Email','邮箱'),reset?tr('New password','重置密码'):tr('Code','验证码')];
    if(!existing && !reset)steps.push(tr('Password','设置密码'));
    const shell=(content,step=0)=>head+'<section class="app-card rec-card mail-panel" data-mail-stage="'+purpose+'">'+
      mailProgress(steps,step)+content+'</section>';
    if(!pending && mailStatus!=='ready'){
      if(mailStatus==='loading')return shell('<p role="status">'+tr('Checking email service…','正在连接邮箱验证服务…')+'</p>');
      const reason=mailStatus==='error'?tr('Could not reach the account service. Check your connection and try again.','暂时无法连接账户服务，请检查网络后重试。'):
        tr('Verification emails are awaiting activation. Existing drivers can still sign in with their password.','验证码邮件服务待开通，已有账户可继续使用密码登录。');
      return shell('<p role="status">'+reason+'</p>'+action('retry-mail',tr('Check again','重新检查')));
    }
    if(!pending){
      const instruction=reset?tr('Enter the email used for your AFE Charge account.','请输入注册 AFE Charge 时使用的邮箱。'):
        tr('We’ll send a six-digit code to this address.','我们会向这个邮箱发送六位验证码。');
      return shell('<h2>'+tr('Your email address','你的邮箱')+'</h2><p>'+instruction+'</p>'+
        form('send-code',existing?'<p class="mail-address">'+esc(profile.user.email)+'</p>':email(),reset?tr('Send reset code','发送重置验证码'):tr('Send verification code','发送验证码'))+feedback());
    }
    resendTimer=setTimeout(()=>updateMailTimer(purpose,pending),0);
    const address='<strong class="mail-address">'+esc(pending.email)+'</strong>';
    if(pending.registerToken){
      const consent='<label class="acct-check"><input type="checkbox" name="consent" required><span>'+tr('I agree to the ','我已阅读并同意')+
        legal('privacy','Privacy Policy','《隐私政策》')+tr(' and ','和')+legal('terms','Terms of Service','《服务条款》')+'</span></label>';
      return shell('<h2>'+tr('Set your password','设置登录密码')+'</h2><p class="mail-verified">'+tr('Verified email','已验证邮箱')+'<br>'+address+'</p>'+
        form('register',newPw()+consent,tr('Create account','创建账户'))+feedback(),2);
    }
    const code=field('code',tr('Six-digit code','六位验证码'),'text','inputmode="numeric" autocomplete="one-time-code" dir="ltr" spellcheck="false" aria-describedby="mail-code-hint" pattern="[0-9]{6}" maxlength="6" required');
    const instruction=reset?tr('If an account exists, check this inbox for your reset code.','如果该邮箱已注册，请在收件箱查找重置验证码。'):
      tr('Check this inbox for the latest code.','请在以下邮箱查收最新验证码。');
    const content=reset?form('reset',code+newPw(),tr('Reset password','重置密码')):form(existing?'verify-email':'verify-code',code,tr('Verify email','验证邮箱'));
    return shell('<h2>'+tr('Check your email','查收验证码')+'</h2><p>'+instruction+'<br>'+address+'</p><p id="mail-code-hint">'+
      tr('Valid for 15 minutes. If needed, check your spam folder.','验证码 15 分钟内有效。找不到邮件时，可查看垃圾邮件。')+'</p>'+
      content+feedback()+'<div class="mail-actions"><button data-account="resend-code" type="button" class="rec-refresh" disabled>'+tr('Resend code','重新发送验证码')+'</button>'+
      (existing?'':action('change-email',tr('Change email','更换邮箱')))+'</div>',1);
  }
  function authScreen(page){
    if(page==='login')return title(tr('Sign in','登录'))+card(form('login',email()+pw('password',tr('Password','密码'),false)+
      '<label class="acct-check"><input type="checkbox" name="remember"> '+tr('Remember me on this device','在此设备记住我')+'</label>',tr('Sign in','登录'))+
      feedback()+button('forgot','Forgot password?','忘记密码？')+button('register','Create an account','注册新账户')+
      button('guest-settings','Settings','设置'));
    if(page==='register')return verificationScreen('register');
    if(page==='forgot')return verificationScreen('reset');
    return back('forgot',tr('Request a new link','重新申请链接'))+title(tr('Set a new password','重置密码'))+
      card(form('reset',newPw(),tr('Reset password','重置密码'))+feedback());
  }
  function screen(page){
    if(page==='account-loading'){
      const message=waitingForAccount?tr('Waiting for a connection to restore your account.','正在等待连接，恢复后会自动打开您的账户。'):tr('Checking your sign-in…','正在验证登录状态…');
      return card('<p role="status">'+message+'</p>'+(waitingForAccount?action('logout',tr('Sign out on this device','退出本机登录')):''));
    }
    if(page==='information-officer')return officerPage();
    if(page==='guest-settings')return back('login',tr('Sign in','登录'))+title(tr('Settings','设置'))+card(AFELanguage.control());
    if(publicPages.has(page))return authScreen(page);
    if(!profile && (page==='history-detail' || page==='order-info'))return validating?screen('account-loading'):authScreen('login');
    if(!profile)return '';
    if(page==='invoice')return invoices.screen();
    const {user,vehicles,cards}=profile;
    if(page==='profile'){
      const name=user.name || user.email.split('@')[0];
      return title(tr('Profile','我的'))+card('<div class="acct-person"><div class="acct-avatar" aria-hidden="true">'+esc(Array.from(name)[0]?.toUpperCase())+
        '</div><div><h2>'+esc(name)+'</h2><p>'+esc(user.email)+'</p></div></div>'+
        button('profile-edit','Edit profile','编辑个人资料')+button('vehicles','My vehicles','车辆管理')+
        button('wallet','Wallet and cards','钱包与银行卡')+button('notifications','Notifications','通知中心')+button('security','Account security','账户安全')+button('settings','Settings and legal','设置与法律信息'))+
        card(action('logout',tr('Sign out','退出登录'))+feedback());
    }
    const toProfile=back('profile',tr('Profile','我的'));
    if(page==='profile-edit')return toProfile+title(tr('Edit profile','编辑个人资料'))+card(form('profile',
      field('name',tr('Name','姓名'),'text','autocomplete="name" maxlength="100"',user.name)+
      field('phone',tr('South African mobile','南非手机号'),'tel','autocomplete="tel" maxlength="30" placeholder="082 000 0000"',user.phone)+
      field('email',tr('Email','邮箱'),'email','readonly',user.email)+
      '<label class="acct-field">'+tr('Account type','账户类型')+'<select name="accountType" class="app-select"><option value="personal">'+tr('Personal','个人')+
      '</option><option value="fleet" '+(user.accountType==='fleet'?'selected':'')+'>'+tr('Fleet','车队')+'</option></select></label>',tr('Save changes','保存资料'))+feedback());
    if(page==='vehicles')return toProfile+title(tr('My vehicles','车辆管理'))+card((vehicles.length?vehicles.map(car=>
      '<article class="acct-item"><h2>'+esc(car.nickname)+(car.isDefault?' <small class="acct-badge">'+tr('Default','默认')+'</small>':'')+'</h2><p>'+
      esc([car.brand,car.model,car.plate].join(' · '))+'</p>'+(car.vin?'<p>VIN '+esc(car.vin)+'</p>':'')+
      (!car.isDefault?action('default',tr('Set as default','设为默认'),car.id):'')+action('remove-vehicle',tr('Remove','移除车辆'),car.id)+'</article>').join(''):
      '<p>'+tr('Add the vehicle you normally charge.','添加你平时充电使用的车辆。')+'</p>')+button('vehicle-new','Add a vehicle','添加车辆')+feedback());
    if(page==='vehicle-new')return back('vehicles',tr('My vehicles','车辆管理'))+title(tr('Add vehicle','添加车辆'))+
      card(form('vehicle',['nickname','brand','model','plate','vin'].map((k,i)=>field(k,
        tr(...[['Nickname','昵称'],['Make','品牌'],['Model','型号'],['Registration plate','车牌号'],['VIN (optional)','VIN（选填）']][i]),
        'text',['maxlength="50" required','maxlength="60" required','maxlength="60" required','maxlength="24" required','maxlength="17" autocapitalize="characters"'][i])).join('')+
        '<label class="acct-check"><input name="isDefault" type="checkbox" '+(!vehicles.length?'checked disabled':'')+'> '+tr('Default for charging','充电时默认选中')+'</label>',tr('Save vehicle','保存车辆'))+feedback());
    if(page==='email-verify')return verificationScreen('existing');
    if(page==='security')return toProfile+title(tr('Account security','账户安全'))+card((user.emailVerifiedAt?
      '<p>'+tr('Email verified','邮箱已验证')+'</p>':button('email-verify','Verify my email','验证我的邮箱'))+button('password','Change password','修改密码')+
      '<div class="acct-danger">'+button('delete','Delete account','注销账户')+'</div>');
    if(page==='settings')return toProfile+title(tr('Settings and legal','设置与法律信息'))+card(AFELanguage.control())+card(
      '<button type="button" class="acct-row" data-account="export-data"'+(exporting?' disabled aria-busy="true"':'')+'>'+
      (exporting?tr('Preparing your data…','正在准备数据…'):tr('Export my data (JSON)','导出我的数据（JSON）'))+'</button>'+
      button('information-officer','Contact / complaints · Information Officer','联系我们／投诉（Information Officer）')+feedback()+'<div class="acct-legal">'+
      legal('privacy','Privacy Policy','隐私政策')+legal('terms','Terms of Service','服务条款')+
      legal('deletion','Account and data deletion','账户与数据删除说明')+'</div>'+button('delete','Delete account','注销账户'));
    if(page==='password')return back('security',tr('Account security','账户安全'))+title(tr('Change password','修改密码'))+
      card(form('password',pw('currentPassword',tr('Current password','当前密码'),false)+newPw(),tr('Change password and sign out','修改密码并退出'))+feedback());
    if(page==='delete')return back('security',tr('Account security','账户安全'))+title(tr('Delete account','注销账户'))+card(
      '<p>'+tr('Your sign-in, profile, vehicles, saved payment methods and personal order list will be deleted. Financial and charging records required for reconciliation or by law may be retained.',
      '注销将删除登录信息、个人资料、车辆、已保存的支付方式和个人订单列表。依法或为结算需要保留的支付和充电记录可能继续保存。')+'</p>'+
      form('delete',pw('password',tr('Confirm your password','输入当前密码'),false),tr('Delete my account','注销我的账户'))+feedback());
    if(page==='notifications'){
      const list=notificationOwner===user.uid?notifications:[];
      return toProfile+title(tr('Notifications','通知中心'))+card((list.map(n=>'<article class="acct-item"><p>'+esc(notificationText(n))+'</p><small>'+esc(orderTime(n.createdAt))+'</small></article>').join('') || '<p>'+tr('No charging notifications yet.','暂无充电通知。')+'</p>')+
        (notificationError?'<p>'+tr('Notifications could not be loaded.','暂时无法读取通知。')+'</p>':'')+action('reload-notifications',tr('Refresh','刷新')));
    }
    if(page==='wallet-refunds')return back('wallet',tr('Wallet','钱包'))+title(tr('Refund to original card','原路退款'))+feedback()+refunds.screen();
    if(page==='wallet')return title(tr('Wallet','钱包'))+(walletBill()?action('bill-return',tr('Return to unpaid bill','返回待支付账单'),walletBill()):'')+walletPanel()+card('<h2>'+tr('Payment methods','支付方式')+'</h2>'+
      (cards.length?cards.map(c=>'<article class="acct-item"><p>'+esc(c.brand)+' ···· '+esc(c.last4)+'</p>'+action('unlink',tr('Unlink card','解绑银行卡'),c.id)+'</article>').join(''):
      '<p>'+tr('No linked cards.','尚未绑定银行卡。')+'</p>')+
      cardBinding())+(getPayments().hasOrder()?getPayments().card(null):'');
    if(page==='order-info'){
      const id=getPayments().orderId(),target=getPayments().target();
      const order=detailOrder();
      const live=getPayments().settlementView(id),incident=order?.session_error===true || live?.session_error===true;
      const finalEnergy=Number.isSafeInteger(order?.costCents)?order.energyKwh:Number.isSafeInteger(live?.costCents)?live.energyKwh:null;
      const readings=[order?.energyKwh,live?.energyKwh].filter(n=>Number.isFinite(n) && n>=0);
      const energy=finalEnergy??(readings.length?Math.max(...readings):null),cost=order?.costCents??live?.costCents;
      const stop=order?.stopCondition??live?.stopCondition;
      const vehicle=vehicles.find(v=>v.id===order?.vehicleId);
      const funding=order?.useTestCredit?tr('Station test credit','本站试充额度'):order?.funding==='card'?tr('Bank card','银行卡'):order?.funding==='wallet'?tr('Wallet','钱包'):'';
      return back('station',tr('Return to charge','返回本次充电'))+title(incident?tr('Charging settlement','充电结算账单'):tr('This charging order','本次充电订单'))+card('<h2>'+esc(sessionLocation(target))+'</h2>'+
        (incident?'<p class="order-incident">'+tr('Charging was interrupted at the charger.','桩端异常断开，充电已中断。')+'</p>':'')+
        (order?'<p>'+esc(orderTime(order.createdAt))+'</p>'+[vehicle?.nickname,funding].filter(Boolean).map(v=>'<p>'+esc(v)+'</p>').join(''):
        '<p>'+tr('Retrieving order details…','正在读取订单资料…')+'</p>')+
        (order?.endedAt?'<p>'+tr('Charging ended','充电已结束')+' · '+esc(orderTime(order.endedAt))+'</p>':'')+
        (Number.isFinite(energy)?'<p>'+tr('Energy delivered','已充电量')+' <strong>'+esc(String(energy))+' kWh</strong></p>':'')+
        (Number.isSafeInteger(cost)?'<p>'+tr('Final cost','最终费用')+' <strong>'+money(cost)+'</strong></p>':
          incident || order?.settlement==='AWAITING_CDR'?'<p>'+tr('Waiting for the final bill.','正在等待桩端最终账单。')+'</p>':'')+
        (stop?'<p>'+tr('Automatic stop target','自动停充目标')+' · '+driverStopTargetLabel(stop)+
          (order?.limitStop?' · '+tr('Stop requested at target','达到目标后已请求停充'):'')+'</p>':'')+
        (Number.isSafeInteger(order?.fundedCents)?'<p>'+tr('Paid from station test credit','本站试充额度抵扣')+' '+money(order.fundedCents)+'</p>':'')+
        billPanel(order)+(order?invoiceAction(order,tr,esc):'')+
        (target?.location_id==='ZA41020001000001'?'<a class="text-action" href="tel:+27687259103">'+tr('Contact station','联系场站')+' · +27 68 725 9103</a>':'')+feedback());
    }
    if(page==='orders')return dashboard.screen()+feedback();
    if(page==='history-detail'){
      const order=detailOrder();
      return dashboard.detail(order,billPanel(order)) || back('orders',tr('Orders','订单'))+
        (detailError?'<p role="alert">'+tr('Could not load this bill.','暂时无法读取本账单。')+'</p>'+action('bill-check',tr('Try again','重试'),historyId):
          '<p role="status">'+tr('Loading your bill…','正在读取本账单…')+'</p>');
    }
    return '';
  }
  function officerPage(){
    return back(profile?'settings':'home',profile?tr('Settings','设置'):tr('Home','首页'))+
      title(tr('Contact the Information Officer','联系我们／投诉'))+card('<h2>'+tr('Information Officer','信息官（Information Officer）')+'</h2>'+
      '<p>'+tr('For privacy questions, data access or corrections, and complaints, email the AFE Charge Information Officer.',
        '如需咨询隐私问题、申请查阅或更正个人信息，或提出投诉，请联系 AFE Charge 信息官。')+'</p>'+
      '<p><a href="mailto:evan@afecharge.co.za" class="text-action">evan@afecharge.co.za</a></p>'+
      '<p>AFE CHARGE PTY LTD<br>382 Rivonia Rd, Edenburg, Sandton, Johannesburg, 2196, South Africa</p>'+
      '<a class="text-action" target="_blank" rel="noopener noreferrer" href="https://eservices.inforegulator.org.za/services.aspx">'+
      tr('Lodge a complaint with the South African Information Regulator','向南非信息监管机构投诉')+'</a>');
  }
  function chargeControls(walletOnly=false){
    if(!profile)return button('login','Sign in to charge','登录后充电');
    if(!profile.vehicles.length){return button('vehicle-new','Add a vehicle to charge','添加充电车辆');}
    const vehicle='<label class="acct-field">'+tr('Charging vehicle','本次充电车辆')+'<select name="vehicleId" class="app-select">'+profile.vehicles.map(v=>
      '<option value="'+esc(v.id)+'" '+(v.isDefault?'selected':'')+'>'+esc(v.nickname+' · '+v.plate)+(v.isDefault?' · '+tr('Default','默认'):'')+'</option>').join('')+'</select></label>';
    if(walletOnly)return vehicle;
    return vehicle+(profile.cards.length?'<label class="acct-field">'+tr('Payment method','支付方式')+'<select name="cardId" class="app-select"><option value="">'+tr('New card','使用新卡')+'</option>'+
      profile.cards.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.brand+' ···· '+c.last4)+'</option>').join('')+'</select></label>':'')+
      '<label class="acct-check"><input type="checkbox" name="saveCard"> '+tr('Save a new card for future charging','授权保存新卡，以供下次充电使用')+'</label>';
  }
  root.addEventListener('click',event=>{
    const link=event.target.closest('a[data-legal]');
    if(!link || typeof HTMLDialogElement==='undefined')return;
    event.preventDefault();
    const dialog=document.createElement('dialog');dialog.className='acct-policy-dialog';
    const close=document.createElement('button');close.type='button';close.className='rec-refresh';close.textContent=tr('Close','关闭');
    close.onclick=()=>dialog.close();
    const frame=document.createElement('iframe');frame.src=link.href;frame.title=link.textContent;
    dialog.append(close,frame);document.body.append(dialog);dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
  });
  async function submit(event){
    const f=event.target,op=f.dataset.accountForm;if(!op)return false;
    event.preventDefault();if(working)return true;
    const v=Object.fromEntries(new FormData(f)),btn=f.querySelector('[type="submit"]');
    if(op==='pay-bill'){await billPay(f.dataset.order,v.cardId);return true;}
    if(op==='invoice-recipient'){await invoices.submit(v);return true;}
    if(['register','reset','password'].includes(op)){
      if(v.password!==v.confirm){announce(describe({code:'PASSWORD_CONFIRM'}),true);return true;}
      if(v.password.length<8 || !/[a-z]/i.test(v.password) || !/\d/.test(v.password)){announce(pwHint(),true);return true;}
    }
    if(op==='delete' && !confirm(tr('Permanently delete this account, vehicles and saved payment methods? This cannot be undone.',
      '确定永久删除账户、车辆和已保存的支付方式吗？此操作无法撤销。')))return true;
    working=true;btn.disabled=true;
    const label=btn.textContent;
    if(op==='send-code')btn.textContent=tr('Sending…','正在发送…');
    if(op==='wallet-refund')btn.textContent=tr('Submitting…','正在提交…');
    try {
      if(op==='bind-card'){
        if(!v.consent)return true;
        const id=detailId();
        if(id && (!billForm?.adding || billForm.id!==id || billForm.owner!==profile?.user.uid || detailOrder()?.cardPaymentRetry?.enabled!==true))return true;
        const context=id?{owner:profile.user.uid,billId:id,connector:null,until:Date.now()+3600000}:checkoutContext();
        const result=await api('/me/cards/bind','POST',{consent:'afe-variable-charge-v1'}),url=new URL(result.url);
        if(url.origin!==new URL(AFE_BASE_URL).origin || url.pathname!=='/api/cards/bind/page' || !/^[\w-]{43}$/.test(url.searchParams.get('state') || ''))throw new Error('Invalid card binding address');
        if(context.owner!==profile?.user.uid)return true;
        bindingStatus.begin(result,context.owner);
        rememberCheckout(cardReturnKey,context,{flow:cardIds.test(result.bindingId || '')?result.bindingId:crypto.randomUUID()});
        await AFEMobile.checkout(url.href);
        f.closest('dialog')?.close();
      }else if(op==='wallet-refund'){
        await refunds.submit(v.amount);
      }else if(op==='topup'){
        await startTopup(v.amount);
      }else if(op==='send-code'){
        const purpose=purposeForPage();
        await sendCode(purpose==='existing'?profile.user.email:v.email,purpose);
      } else if(op==='verify-code' || op==='verify-email'){
        const purpose=purposeForPage(),pending=pendingCode(purpose);
        if(!pending){render();announce(describe({code:'INVALID_EMAIL_CODE'}),true);return true;}
        if(op==='verify-email'){
          profile=await api('/me/email/verify','POST',{code:v.code});
          sessionStorage.removeItem(codeKey);navigate('security');
        } else {
          const result=await api('/auth/verify-code','POST',{email:pending.email,code:v.code});
          sessionStorage.setItem(codeKey,JSON.stringify({...pending,registerToken:result.registerToken,expiresAt:Date.now()+result.expiresIn*1000}));
          notice='';render();root.querySelector('input[autocomplete="new-password"]')?.focus();
        }
      } else if(op==='register'){
        const pending=pendingCode('register');
        if(!pending?.registerToken){render();announce(describe({code:'INVALID_REGISTER_TOKEN'}),true);return true;}
        const data=await api('/auth/register','POST',{email:pending.email,password:v.password,registerToken:pending.registerToken,
          termsAccepted:!!v.consent,privacyAccepted:!!v.consent,policyVersion:'2026-12-03'});
        sessionStorage.removeItem(codeKey);AFEAuth.begin(data,false);await refresh();
        const destination=willVisit || 'home';willVisit='';emailHint='';navigate(destination);
      } else if(op==='login'){
        const data=await api('/auth/login','POST',{email:v.email,password:v.password,remember:!!v.remember});
        AFEAuth.begin(data,!!v.remember);emailHint='';
        try {await refresh();} catch(e){if(e.code!=='DELETION_PENDING')throw e;profile={user:{},vehicles:[],cards:[]};willVisit='delete';}
        const destination=willVisit || 'home';willVisit='';navigate(destination);
      } else if(op==='reset' || op==='password'){
        if(op==='password')await api('/me/password','PUT',{currentPassword:v.currentPassword,password:v.password});
        else if(getPage()==='reset' && resetCode)await api('/auth/reset-password','POST',{code:resetCode,password:v.password});
        else {
          const pending=pendingCode('reset');
          if(!pending){render();announce(describe({code:'INVALID_EMAIL_CODE'}),true);return true;}
          await api('/auth/reset-password','POST',{email:pending.email,code:v.code,newPassword:v.password});
        }
        sessionStorage.removeItem(codeKey);resetCode=null;AFEAuth.end();
      } else if(op==='profile'){profile=await api('/me','PUT',{name:v.name,phone:v.phone,accountType:v.accountType});navigate('profile');}
      else if(op==='vehicle'){profile=await api('/me/vehicles','POST',{...v,isDefault:!!v.isDefault || !profile.vehicles.length});const dest=willVisit==='station'?'station':'vehicles';willVisit='';navigate(dest);}
      else if(op==='delete'){await api('/me','DELETE',{password:v.password,confirm:true});AFEAuth.end();}
    } catch(e){
      if(e.code==='INVALID_REGISTER_TOKEN'){sessionStorage.removeItem(codeKey);render();}
      if(op==='bind-card'){
        const known=['CARD_DIRECT_NOT_CONFIGURED','CARD_VERIFICATION_UNAVAILABLE'].includes(e.code);
        announce(known?describe(e):tr('Could not open bank verification. Check your connection and try linking your card again.','未能打开银行验证页面。请检查网络后重新绑卡。'),true,true);
      }else announce(mailError(e,purposeForPage()),true);
    } finally {
      working=false;
      if(btn.isConnected){btn.textContent=label;btn.disabled=false;}
      const purpose=purposeForPage(),pending=pendingCode(purpose);
      if(pending && root.querySelector('[data-mail-stage]'))updateMailTimer(purpose,pending);
    }
    return true;
  }
  async function startTopup(amount){
    const choice=Number(amount).toFixed(2),key=topupKey(),context=checkoutContext();
    let saved;try{saved=JSON.parse(sessionStorage.getItem(key));}catch{}
    if(saved?.amount!==choice){saved={amount:choice,requestId:crypto.randomUUID()};sessionStorage.setItem(key,JSON.stringify(saved));}
    try{
      const invoice=await api('/me/wallet/top-ups','POST',saved);
      if(context.owner!==profile?.user.uid)return;
      sessionStorage.removeItem(key);
      if(invoice.status==='PENDING' && invoice.redirect_url){
        rememberCheckout(topupReturnKey,context,{flow:invoice.id,reference:invoice.id});
        await openTopup(invoice.redirect_url);
      }
    }catch(error){
      if(error.code==='TOPUP_NOT_STARTED')sessionStorage.removeItem(key);
      throw error;
    }finally{await loadWallet();}
  }
  async function reconcileReturn(ref){
    if(!/^[a-f0-9]{16}$/.test(ref))return;
    try{await api('/me/wallet/top-ups/'+ref+'/refresh','POST',{});}catch{}
    await loadWallet();
  }
  async function act(op,id){
    if(op==='export-data')return exportData();
    if(op==='invoice-open')return invoices.open(id);
    if(op==='invoice-back')return invoices.back();
    if(op==='invoice-retry')return invoices.retry();
    if(op==='invoice-print')return window.print();
    if(op==='invoice-html')return invoices.save();
    if(op.startsWith('orders-'))return dashboard.action(op,id);
    if(op==='connector-bill' && profile && billIds.test(id)){historyId=id;navigate('history-detail');return;}
    if(op==='history-order' && dashboard.select(id)){historyId=id;navigate('history-detail');return;}
    if(op==='bill-return' && profile && billIds.test(id) && id===walletBill()){historyId=id;navigate('history-detail');return;}
    if(op.startsWith('bill-')){
      const owner=profile?.user.uid;
      if(!owner || id!==detailId() || !billIds.test(id))return;
      if(op==='bill-wallet'){walletBill(id);navigate('wallet');return;}
      if(op==='bill-check'){await loadOrderDetail();return;}
      if(op==='bill-continue'){await billPay(id,null,true);return;}
      if(billForm?.busy)return;
      if(op==='bill-add-card' || op==='bill-cancel-add'){
        if(working || detailOrder()?.cardPaymentRetry?.enabled!==true || rememberedRetry(owner,id))return;
        billForm={owner,id,choose:false,adding:op==='bill-add-card'};render();
        if(billForm.adding)root.querySelector('form[data-account-form="bind-card"] [name="consent"]')?.focus();
      }else if(op==='bill-choose'){
        const state=billForm={owner,id,busy:true};render();
        try{
          const [valid,account]=await Promise.all([loadOrderDetail(),api('/me')]);
          if(owner!==profile?.user.uid || id!==detailId() || state!==billForm)return;
          if(!valid || account?.user?.uid!==owner)throw Error();
          profile=account;state.choose=true;
        }catch{state.message=tr('Could not load your cards. Please try again.','暂时无法读取银行卡，请重试。');}
        finally{state.busy=false;if(state===billForm && owner===profile?.user.uid && id===detailId())render();}
      }else if(op==='bill-verify'){
        const state=billForm={owner,id,busy:true};render();
        try{
          if(await loadOrderDetail() && openOrder?.paymentAction && owner===profile?.user.uid && id===detailId())await openBillVerification(openOrder);
        }catch{state.message=tr('Could not open bank verification. Check your payment status.','未能打开银行验证，请查询付款状态。');}
        finally{state.busy=false;if(state===billForm && owner===profile?.user.uid && id===detailId())render();}
      }
      return;
    }
    if(working)return;working=true;
    try{
      if(op==='station-login'){willVisit='station';navigate('login');return;}
      if(op==='station-vehicle'){willVisit='station';navigate('vehicle-new');return;}
      if(op==='station-topup'){if(profile && getChargeConnector() && wallet?.topupEnabled && !wallet.pendingTopup)await startTopup('100.00');return;}
      if(op==='reload-notifications'){await loadNotifications();return;}
      if(op==='reload-wallet'){await loadWallet();return;}
      if(op==='reload-refunds'){await refunds.load();return;}
      if(op==='select-refund'){refunds.select(id);return;}
      if(op==='continue-topup'){if(wallet?.pendingTopup?.redirect_url){rememberCheckout(topupReturnKey,checkoutContext(),{flow:wallet.pendingTopup.id,reference:wallet.pendingTopup.id});await openTopup(wallet.pendingTopup.redirect_url);}return;}
      if(op==='check-topup'){
        try{await api('/me/wallet/top-ups/'+encodeURIComponent(id)+'/refresh','POST',{});}finally{await loadWallet();}
        return;
      }
      if(op==='retry-mail'){await checkMail();return;}
      if(op==='change-email'){sessionStorage.removeItem(codeKey);emailHint='';render();return;}
      if(op==='resend-code'){
        const purpose=purposeForPage(),pending=pendingCode(purpose);
        if(pending)await sendCode(pending.email,purpose);else render();
        return;
      }
      if(op==='logout'){
        if(AFEMobile.online())void api('/auth/logout','POST',{}).catch(()=>{});
        AFEAuth.end();
        return;
      }
      if(op==='order'){await getPayments().resume(await api('/me/orders/'+encodeURIComponent(id)+'/resume','POST',{}));return;}
      if(op==='reload-orders'){await loadOrders();return;}
      if(op==='unlink' && confirm(tr('Unlink this card from AFE Charge?','确认从 AFE Charge 解绑这张卡吗？')))profile=await api('/me/cards/'+id,'DELETE');
      if(op==='default')profile=await api('/me/vehicles/'+id,'PUT',{isDefault:true});
      if(op==='remove-vehicle' && confirm(tr('Remove this vehicle?','确定移除这辆车吗？')))profile=await api('/me/vehicles/'+id,'DELETE');
      render();
    }catch(e){announce(mailError(e,purposeForPage()),true);}finally{working=false;}
  }
  async function start(){
    let delay=2000;
    while(AFEAuth.token()){
      try {await refresh();break;}
      catch(e){
        if(e.code==='DELETION_PENDING'){profile={user:{},vehicles:[],cards:[]};initial='delete';break;}
        const transient=!AFEMobile.online() || e.code==='NETWORK_OFFLINE' || e instanceof TypeError ||
          e.name==='AbortError' || e.status===429 || e.status>=500;
        if(!transient || profile){initial='login';notice=describe(e);break;}
        waitingForAccount=true;render();
        await new Promise(resolve=>{
          function resume(){
            if(!AFEMobile.online())return;
            clearTimeout(timer);window.removeEventListener('afe-connectivity',resume);resolve();
          }
          const timer=AFEMobile.online()?setTimeout(resume,delay):null;
          window.addEventListener('afe-connectivity',resume);
        });
        delay=Math.min(delay*2,30000);
      }
    }
    waitingForAccount=false;validating=false;
    if(profile && willVisit && !initial){initial=willVisit;willVisit='';}
    if(!initial && !profile){
      if(pendingCode('register'))initial='register';
      else if(pendingCode('reset'))initial='forgot';
    }
    let next=initial || (profile?'home':'login');
    if(billReturn && historyId && next==='login' && !profile)willVisit='history-detail';
    if(next==='login' && profile)next='profile';
    return target(next);
  }
  function homeSummary(){
    if(!profile?.user.uid)return {};
    const current=ordersOwner===profile.user.uid,last=current && orders[0];
    return {signedIn:true,name:profile.user.name,balance:wallet?.balanceCents,recent:last && sessionLocation(last.target),ordersReady:current && ordersState==='ready'};
  }
  return {screen,target,enter,start,submit,act,cardBinding,openUnpaidOrders,paintVerification:bindingStatus.paint,syncBillSelection,takeCheckoutReturn,reconcileReturn,loadOrders,ongoingOrder,toastText,dashboardCurrent:dashboard.current,syncOrderMeter:dashboard.syncOrderMeter,savedCards:()=>profile?.cards || [],vehicles:()=>profile?.vehicles || [],owner:()=>profile?.user.uid || '',chargeControls,wallet:()=>wallet,loadWallet,homeSummary,active:()=>!!profile,hasVehicles:()=>!!profile?.vehicles?.length,
    earlyAlerts,recentFailure,handles:page=>page==='account-loading'||protectedPages.has(page)||publicPages.has(page)};
}
