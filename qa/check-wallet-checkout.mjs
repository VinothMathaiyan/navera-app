// Run with Node 22.13+ and desktop Chrome. CHROME_PATH can override the executable.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const work = fs.mkdtempSync(path.join(os.tmpdir(),'navera-checkout-'));
const out = fileURLToPath(new URL('./wallet-polish/',import.meta.url));
fs.mkdirSync(out,{recursive:true});
Object.assign(process.env,{ NAVERA_DATA_SOURCE: 'local',DB:path.join(work,'wallet.db'),NODE_ENV:'test',WALLET_TEST_MODE:'true',
  ADMIN_KEY:'local-browser-fixture',MSG91_AUTH_KEY:'',RAZORPAY_KEY_ID:'',WHATSAPP_TOKEN:''});
const {start} = await import('../server.js');
const server = await start({host:'127.0.0.1',port:0});
const origin = 'http://127.0.0.1:'+server.address().port;
const profile = path.join(work,'profile');
const chrome = spawn(process.env.CHROME_PATH || path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'),
  ['--headless=new','--disable-gpu','--no-sandbox','--disable-extensions','--no-first-run','--no-proxy-server',
    '--disable-background-networking','--host-resolver-rules=MAP fonts.googleapis.com ~NOTFOUND, MAP fonts.gstatic.com ~NOTFOUND',
    '--user-data-dir='+profile,'--remote-debugging-port=0','about:blank'],{windowsHide:true,stdio:'ignore'});
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function wait(fn,label) {
  let last;
  for(let i=0;i<110;i++) {
    try {const value=await fn();if(value)return value;} catch(e) {last=e;}
    await sleep(100);
  }
  throw Error('Timed out waiting for '+label+(last?' ('+last.message+')':''));
}
let socket, token;
const errors=[];
async function api(route,body,method,owner=false) {
  const res = await fetch(origin+'/api'+route,{method:method || (body?'POST':'GET'),
    headers:{'content-type':'application/json',...(owner?{'x-admin-key':process.env.ADMIN_KEY}:{authorization:'Bearer '+(token||'')})},
    body:body===undefined?undefined:JSON.stringify(body)});
  const data=await res.json();assert.ok(res.ok,JSON.stringify(data));return data;
}
try {
  const phone='9876507777', {dev_code}=await api('/otp',{phone});
  ({token}=await api('/login',{phone,code:dev_code,name:'Wallet QA'}));await api('/me',{community_id:1,flat:'QA'},'PUT');
  const debug=await wait(()=>fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0],'Chrome startup');
  const target=await (await fetch('http://127.0.0.1:'+debug+'/json/new?about:blank',{method:'PUT'})).json();
  socket=new WebSocket(target.webSocketDebuggerUrl);await new Promise(ok=>socket.onopen=ok);
  let id=0;const calls=new Map(), apiRequests=new Set();
  socket.onmessage=e=>{
    const m=JSON.parse(e.data);
    if(m.id) {const [ok,no]=calls.get(m.id);calls.delete(m.id);m.error?no(Error(m.error.message)):ok(m.result);}
    else if(m.method==='Network.requestWillBeSent' && m.params.request.url.startsWith(origin+'/api/')) apiRequests.add(m.params.requestId);
    else if(['Network.loadingFinished','Network.loadingFailed'].includes(m.method)) apiRequests.delete(m.params.requestId);
    else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  };
  const cdp=(method,params={})=>new Promise((ok,no)=>{calls.set(++id,[ok,no]);socket.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{
    const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  };
  const until=async expression=>{
    try {return await wait(()=>evaluate(expression),expression);}
    catch(e) {
      const state=await evaluate('({title:document.title, text:document.body.innerText.slice(0,330), tab:S.tab, sub:S.sub, sheet:S.sheet, cart:S.cart, topup:S.wallet?.topup, nav:history.state})');
      throw Error(e.message+' '+JSON.stringify({state,errors}));
    }
  };
  const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  async function tap(selector) {
    const sel=q(selector);await until('!!'+sel+' && !'+sel+'.disabled');
    // A tab renders immediately and refreshes again when the customer's API requests finish.
    await wait(()=>apiRequests.size===0,'customer requests to finish');
    await evaluate('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))');
    const p=await evaluate('(()=>{const e='+sel+';e.scrollIntoView({block:"center"});const b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;if(!e.contains(document.elementFromPoint(x,y)))throw Error("Control covered: "+e.outerHTML);return{x,y}})()');
    for(const type of ['mousePressed','mouseReleased'])await cdp('Input.dispatchMouseEvent',{type,...p,button:'left',clickCount:1});
  }
  async function shot(name,selector) {
    await evaluate(selector?q(selector)+'.scrollIntoView({block:"center"})':'scrollTo(0,0)');
    await sleep(100);assert.ok(await evaluate('innerWidth===360 && document.documentElement.scrollWidth===360'));
    const {data}=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(data,'base64'));console.log('Captured '+name);
  }
  await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Network.enable');await cdp('Emulation.setDeviceMetricsOverride',{width:360,height:800,deviceScaleFactor:1,mobile:true});
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:'localStorage.nv_token='+JSON.stringify(token)});
  await cdp('Page.navigate',{url:origin});await until('typeof S!=="undefined" && S.me?.flat==="QA"');
  const a=name=>'[data-a="'+name+'"]', tab=t=>tap(a('tab')+'[data-t="'+t+'"]');
  const title=()=>evaluate('document.querySelector("h1")?.textContent');
  const wallet=async()=>{await tab('wallet');await until('S.tab==="wallet" && !!document.querySelector("#wallet-amount")');};
  const close=async()=>{await tap('dialog '+a('walletClose'));await until('!document.querySelector("dialog")');};
  const checkout=async variant=>{
    await tap('[data-a=qty][data-d="1"][data-id="'+variant+'"]');
    await until('S.cart['+variant+']>0');await tap('.cartbtn');
    await until('!!document.querySelector("[data-p=wallet]")');
  };
  const walletOpt='[data-p=wallet]';
  const chosen=method=>q('[data-p='+method+']')+'?.getAttribute("aria-pressed")==="true"';
  // short, tapping Wallet opens the Add money sheet over checkout (the only way in from checkout)
  const openShortfall=async()=>{await tap(walletOpt);await until('!!S.wallet?.inline && !S.wallet.loading && !!'+q('dialog.qtop #wallet-amount'));};
  const available=()=>api('/wallet/summary');
  // On the Wallet page the payment sheet stays open after paying; Done closes it. On Add money (opened from checkout or a
  // notice) a successful payment closes the sheet by itself and shows "₹… added" with Done, which returns to where it was
  // opened. A pending or failed payment leaves the sheet open: Close returns to Add money, and its Back returns from there.
  const topup=async(result,beforeClose)=>{
    const addMoney=await evaluate('!!S.wallet?.topup'), inline=await evaluate('!!S.wallet?.inline');
    await tap('#wallet-add');await tap(a('walletContinue'));await until('S.wallet.flow?.stage==="provider" && !S.wallet.flow.busy');
    // the inline sheet closes by itself on success. To act in between, a Back is made to look still on its way (NAV.busy):
    // the sheet must wait for it and then close anyway (never stay stuck), which leaves time to run beforeClose.
    if (inline && beforeClose) await evaluate('navWait()');
    await tap('[data-result="'+result+'"]');
    if (inline && beforeClose) { await until('!!S.wallet?.added && NAV.busy');await beforeClose(); }
    if (inline && result==='Success') { await until('!S.wallet && !document.querySelector("dialog") && !NAV.busy');return; }
    if (addMoney && result==='Success') { await until('!!S.wallet?.added && !document.querySelector("dialog") && !!'+q(a('walletDone')));if (beforeClose) await beforeClose();await tap(a('walletDone'));return; }
    await until('S.wallet.flow && !S.wallet.flow.busy && S.wallet.flow.stage!=="provider"');
    if (beforeClose && !inline) await beforeClose();
    if (inline) { await tap('dialog '+a('walletClose'));await until('topLayer()?.k==="qtop" && !S.wallet.flow && !NAV.busy');await tap(a('walletInlineClose'));await until('!S.wallet && !NAV.busy');return; }
    await close();
    if (addMoney) { await until('!!S.wallet?.topup && !S.wallet.flow');await tap('.wallet-header '+a('back2')); }
  };

  await wallet();
  assert.equal(await evaluate(q('#wallet-balance')+'.textContent'),'₹0');assert.equal(await evaluate('!!document.querySelector(".wallet-link,.wallet-totals,.wallet-held-note,.wallet-low")'),false);
  assert.equal(await evaluate('getComputedStyle(document.getElementById("wallet-balance")).fontVariantNumeric'),'lining-nums tabular-nums');
  await topup('Success');await tab('shop'); // Wallet is a tab: no Back arrow
  await checkout(1);assert.ok(await evaluate(q("[data-p=cod]")+'.getAttribute("aria-pressed")==="true"'));
  await tap(walletOpt);assert.equal(await evaluate(q(walletOpt)+'.disabled'),false);
  await tap(a('place'));await until('!!S.done && !S.busy');
  const first=await evaluate('S.done.id');const s=await available();assert.deepEqual([s.balance,s.reserved,s.available],[500,165,335]);
  const orderTitle='Order #'+first;
  assert.match(await evaluate(q('.done-next')+'.textContent'),/^Delivery on /);
  await tap(a('donego'));await wallet();
  assert.equal(await evaluate(q('#wallet-balance')+'.textContent'),'₹335','leads with what is available');
  assert.equal(await evaluate(q('.wallet-totals')+'.textContent'),'Total ₹500 · Held for upcoming orders ₹165');
  assert.equal(await evaluate(q('.wallet-held-note')+'.textContent'),'Held money is taken when the order is delivered.');
  assert.equal(await evaluate(`document.querySelector('nav.bottom-nav [data-t="wallet"] .tab-badge')?.textContent`),'₹335','the badge shows what is available');
  await shot('02-reserved-and-available');
  await tab('shop');await checkout(2);
  // the Wallet option is never disabled: short, it offers to add money in place
  assert.equal(await evaluate(q(walletOpt)+'.disabled'),false);assert.equal(await evaluate(q(walletOpt)+'.textContent'),'Pay from wallet₹335 · Tap to add money');
  assert.equal(await evaluate('!!document.querySelector("[data-a=walletShortfall]")'),false,'no separate Add link: tapping Wallet is the way');
  assert.ok(await evaluate('!document.querySelector("[data-p=cod]").disabled && !document.querySelector("[data-p=upi]").disabled'));
  const cart=await evaluate('JSON.stringify(S.cart)'),date=await evaluate('S.co.date');
  await tap('[data-p=cod]');
  await openShortfall();await tap(a('walletInlineClose'));await until(chosen('cod')+' && !S.wallet');
  for (const outcome of ['Pending','Failed']) {
    await openShortfall();await topup(outcome);await until(chosen('cod'));
    assert.equal((await available()).available,335);
  }
  await openShortfall();assert.equal(await evaluate(q('#wallet-amount')+'.value'),'70'); // ₹65 short: suggested as ₹70 (rounded up to ₹10)
  await topup('Success');await until(chosen('wallet'));
  assert.equal(await title(),'Checkout');assert.equal(await evaluate('JSON.stringify(S.cart)'),cart);assert.equal(await evaluate('S.co.date'),date);
  assert.equal(await evaluate(q(walletOpt)+'.textContent'),'Pay from wallet (₹405 available)'); // selected: the note under it says when (qa/check-ux-prelaunch.mjs)
  assert.match(await evaluate(q('.wallet-hold')+'.textContent'),/^₹[\d,]+ is set aside now and taken from your wallet after delivery\. Cancel by [A-Z][a-z]{2}, \d{1,2}:\d\d [ap]m and it's freed up again\.$/);
  await shot('01-checkout-wallet-selected',walletOpt);
  // Increase the existing cart, then make a successful partial top-up.
  await tap('[data-a=qty][data-id="2"][data-d="1"]');await tap('[data-p=cod]');await openShortfall();
  assert.equal(await evaluate(q('#wallet-amount')+'.value'),'400');
  await evaluate('document.querySelector("#wallet-amount").select()');await cdp('Input.insertText',{text:'50'});
  await topup('Success');await until(chosen('cod'));await until(q(walletOpt)+'?.textContent==="Pay from wallet₹455 · Tap to add money"');
  assert.equal(await evaluate(q(walletOpt)+'.disabled'),false);assert.match(await evaluate(q(walletOpt)+'.textContent'),/· Tap to add money$/);
  await tap(a('closeco'));await until('!S.sheet');
  await api('/admin/orders/'+first,{delivered:true},'POST',true);
  const note='Correction to an earlier test credit';
  await api('/admin/wallet',{phone,amount:-300,note},'POST',true);
  await api('/admin/wallet',{phone,amount:1},'POST',true);
  // Isolated fixtures for pending, failed and expired payment attempts; expiry timing is outside this slice.
  for(const [name,amount] of [['Pending',100],['Failed',125],['Expired',150]]) {
    const attempt=await api('/wallet/topups',{idempotency_key:'qa-status-'+name,amount});
    if(name==='Expired') {
      const db=new DatabaseSync(process.env.DB);db.prepare("UPDATE wallet_topups SET status='expired' WHERE id=?").run(attempt.id);db.close();
    } else await api('/wallet/topups/'+attempt.id+'/test-confirm',{outcome:name});
  }
  const banner='button.wallet-low';
  for (const [page,file] of [['shop','04-home-wallet-banner'],['deliveries','05-orders-wallet-banner']]) {
    await tab(page);await until('!!'+q(banner));
    if(page==='deliveries') assert.ok(await evaluate('!!'+q('[data-a="goto"][data-s="past"]')),'the delivered '+orderTitle+' is under Past deliveries');
    const size=await evaluate('(()=>{const r='+q(banner)+'.getBoundingClientRect();return [r.width,r.height]})()');
    assert.ok(size.every(n=>n>=44));console.log(page+' banner '+size.join(' × ')+' CSS px');
    await shot(file);await tap(banner);await until('!!'+q('#wallet-amount'));
    assert.equal(await title(),'Wallet');assert.equal(await evaluate('!!'+q(banner)),false);
    await tap(a('back2'));await until('S.tab==='+JSON.stringify(page)+' && !S.sub');
  }
  await tap(banner);await until('!!'+q('#wallet-amount'));
  assert.ok(await evaluate('!!document.querySelector(".wallet-row-pending") && !!document.querySelector(".wallet-row-success") && !document.querySelector(".wallet-row-failed")'));
  assert.ok(await evaluate(q('.wallet-link')+'.getBoundingClientRect().height>=44'));
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".wallet-row-pending .wallet-status")).color'),'rgb(133, 84, 0)');
  assert.equal(await evaluate(q('.wallet-note')+'.textContent'),note);
  await tap('[data-s=wallet-history]');await until('document.querySelectorAll(".wallet-row-failed").length===3');
  assert.equal(await title(),'Wallet history');assert.ok(!(await evaluate('document.body.innerText')).includes('All transactions'));
  const rows=await evaluate('[...document.querySelectorAll(".wallet-row-failed")].map(e=>[e.querySelector("strong").textContent,e.querySelector(".wallet-value").textContent,e.querySelector(".wallet-status").textContent,getComputedStyle(e.firstElementChild).color])');
  assert.deepEqual(rows.map(r=>[r[0],r[2],r[3]]),Array(3).fill(['Added to wallet','Failed','rgb(95, 107, 97)']));
  assert.deepEqual(rows.map(r=>r[1]).sort(),['₹125','₹150','₹70']);
  const adjustments=await evaluate('[...document.querySelectorAll(".wallet-history li")].filter(e=>e.querySelector("strong").textContent==="Adjustment").map(e=>e.querySelector(".wallet-note")?.textContent??null)');
  assert.deepEqual(adjustments,[null,note]);
  assert.ok(await evaluate('[...document.querySelectorAll(".wallet-history strong")].some(e=>e.textContent==='+JSON.stringify(orderTitle)+')'));
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".wallet-note")).color'),'rgb(99, 99, 99)');
  await shot('03-adjustment-note','.wallet-note');

  // Another device reserves funds after confirmation, while the success sheet is still open.
  await tap(a('back2'));await until('!!'+q('#wallet-amount'));await tap(a('back2'));await until('!S.sub');
  await tab('shop');await tap('.cartbtn');await openShortfall();
  await topup('Success',()=>api('/orders',{date,items:[{variant_id:1,qty:1}],pay:'wallet',client_ref:'parallel-order'}));
  await until('!S.wallet && /· Tap to add money$/.test('+q(walletOpt)+'?.textContent)'); // the other order took the money: Wallet is not selected
  assert.ok(await evaluate(chosen('cod')));
  assert.deepEqual(errors,[]);
  console.log('PASS 360px checkout, shortfall round trip, history polish, banners and zero wallet. No uncaught page errors.');
} finally {
  socket?.close();chrome.kill();server.closeAllConnections();await new Promise(ok=>server.close(ok));
}
