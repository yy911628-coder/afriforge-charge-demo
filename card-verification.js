'use strict';

function cardVerification({owner,api,tr,navigate,linked}){
  const banner=document.getElementById('card-verification-feedback');
  const idPattern=/^[a-f0-9]{64}$/;
  const statuses=['awaiting_card','requires_customer_action','verified','declined','cancelled','expired'];
  const pending=state=>['awaiting_card','requires_customer_action'].includes(state);
  let attempt=null,timer,deadlineTimer,request=null,visible='';
  const key=uid=>'afe.bind-status.'+AFE_BASE_URL+'.'+uid;
  function store(promote=false){
    if(!attempt || attempt.uid!==owner())return;
    const slot=key(attempt.uid);
    try{
      const data=JSON.stringify(attempt);
      sessionStorage.setItem(slot,data);
      const latest=JSON.parse(localStorage.getItem(slot));
      if(promote || !latest || latest.id===attempt.id || latest.keepUntil<Date.now())localStorage.setItem(slot,data);
    }catch{}
  }
  function read(){
    try{
      for(const storage of [sessionStorage,localStorage]){
        const item=JSON.parse(storage.getItem(key(owner())));
        if(item?.uid===owner() && idPattern.test(item.id) && statuses.includes(item.state) && item.keepUntil>Date.now())return item;
      }
    }catch{}
    return null;
  }
  function feedback(){
    if(!attempt || attempt.uid!==owner())return '';
    if(attempt.state==='requires_customer_action' && attempt.challengeAt && Date.now()>=attempt.challengeAt+60000)return 'timeout';
    if(pending(attempt.state))return attempt.returned?'unconfirmed':'';
    return attempt.state;
  }
  function paint(){
    if(!banner)return;
    const state=feedback(),uid=owner();
    const messages={
      declined:tr('Your bank declined this card. Open Wallet to use another card or top up.','绑卡失败：银行拒绝了这张卡。请在钱包中更换银行卡或充值。'),
      timeout:tr('Verification timed out. No charge was made.','验证超时，本次未扣款。'),
      expired:tr('Card verification expired. No charge was made.','验证超时，本次未扣款。'),
      cancelled:tr('Card verification was cancelled. No charge was made.','银行卡验证已取消，本次未扣款。'),
      unconfirmed:tr('Card verification is still unconfirmed. Check your cards in Wallet.','尚未收到绑卡结果，请在钱包中查看银行卡。'),
      verified:tr('Your bank card is linked.','银行卡已绑定。')
    };
    const show=state && attempt.dismissed!==state;
    const identity=show?[uid,attempt.id,state,messages[state]].join('|'):'';
    if(identity===visible)return;
    visible=identity;banner.replaceChildren();banner.hidden=!show;
    if(!show)return;
    const wrap=document.createElement('section');
    wrap.className=state==='verified' || state==='unconfirmed'?'payment-alert payment-alert--pending':'payment-alert';
    wrap.setAttribute('role',state==='verified' || state==='unconfirmed'?'status':'alert');
    const message=document.createElement('strong');message.textContent=messages[state];wrap.append(message);
    if(state!=='verified'){
      const wallet=document.createElement('button');wallet.type='button';wallet.className='rec-refresh';
      wallet.textContent=tr('Open Wallet','前往钱包');wallet.onclick=()=>{if(owner()===uid)navigate('wallet');};
      wrap.append(wallet);
    }
    const close=document.createElement('button');close.type='button';close.className='rec-refresh';close.textContent=tr('Dismiss','关闭');
    close.onclick=()=>{if(attempt?.uid===uid && feedback()===state){attempt.dismissed=state;store();paint();}};
    wrap.append(close);banner.append(wrap);
  }
  function schedule(){
    clearTimeout(timer);clearTimeout(deadlineTimer);paint();
    if(document.hidden || !attempt || attempt.uid!==owner() || !pending(attempt.state))return;
    const remaining=attempt.challengeAt+60000-Date.now();
    if(remaining>0)deadlineTimer=setTimeout(paint,remaining);
    if(AFEMobile.online())timer=setTimeout(()=>void check(),attempt.state==='awaiting_card'?5000:10000);
  }
  function merge(result){
    if(result?.bindingId!==attempt.id || result.amountCents!==0 || !statuses.includes(result.status))return;
    if(!pending(attempt.state) && attempt.state!==result.status)return;
    if(result.status==='requires_customer_action'){
      const started=Date.parse(result.challengeAt);
      if(!Number.isFinite(started))return;
      attempt.challengeAt=started;
    }
    if(attempt.state==='requires_customer_action' && result.status==='awaiting_card')return;
    attempt.state=result.status;
    attempt.cardId=result.status==='verified' && idPattern.test(result.cardId)?result.cardId:null;
    store();
  }
  async function check(){
    clearTimeout(timer);paint();
    const item=attempt;
    if(!item || item.uid!==owner() || document.hidden || !AFEMobile.online() || !pending(item.state)){schedule();return;}
    if(request===item)return;
    request=item;
    try{
      const result=await api('/me/cards/bindings/'+item.id);
      if(item!==attempt || item.uid!==owner())return;
      merge(result);
      if(item.state==='verified' && item.cardId)await linked(item.uid,item.cardId);
    }catch(error){
      if(item===attempt && error?.code==='CARD_BINDING_NOT_FOUND'){
        for(const storage of [sessionStorage,localStorage]){
          try{const slot=key(item.uid);if(JSON.parse(storage.getItem(slot))?.id===item.id)storage.removeItem(slot);}catch{}
        }
        attempt=null;
      }
    }finally{
      if(request===item)request=null;
      if(item===attempt || !attempt)schedule();
    }
  }
  function begin(result,uid){
    if(!uid || uid!==owner() || !idPattern.test(result?.bindingId) || result.amountCents!==0 || !statuses.includes(result.status))return;
    attempt={uid,id:result.bindingId,state:'awaiting_card',challengeAt:0,keepUntil:Date.now()+60*60000};
    merge(result);store(true);schedule();
  }
  async function restore(returnId,returned){
    const uid=owner();
    if(!uid){attempt=null;schedule();return;}
    if(!attempt || attempt.uid!==uid)attempt=read();
    if(idPattern.test(returnId || '') && returnId!==attempt?.id){
      // This tab follows its own return. It must not replace another tab's latest attempt in localStorage.
      attempt={uid,id:returnId,state:'awaiting_card',challengeAt:0,keepUntil:Date.now()+60*60000};
    }
    if(attempt && returned && (!returnId || returnId===attempt.id)){
      attempt.returned=true;store();
    }
    await check();
  }
  const wake=()=>{if(!owner())return;void check();};
  for(const event of ['afe-app-resume','pageshow','focus','afe-connectivity'])window.addEventListener(event,wake);
  document.addEventListener('visibilitychange',wake);
  return {begin,restore,paint,verified:(id,card)=>attempt?.uid===owner() && attempt?.id===id && attempt.state==='verified' && attempt.cardId===card};
}
