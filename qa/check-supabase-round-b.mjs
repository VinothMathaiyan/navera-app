// Supabase round B in the browser, at 360 px, against the Supabase DEV project (navera-dev): the wallet. Run with Node 22.13+
// and desktop Chrome: node qa/check-supabase-round-b.mjs. Needs internet. CHROME_PATH can override the executable.
// The app is served by server.js as usual; public/config.js is answered with DATA_SOURCE 'supabase' for this run only.
// Test number 9000000002, code 123456. Money is added only by the database (test payments): each run adds Rs 500 + the
// inline top-up to this customer's DEV wallet, and leaves a failed top-up or two. Its orders are cancelled. It starts by cancelling what an earlier run left open (qa/supabase-fresh.mjs).
// On a wallet that starts at Rs 0 (the first run), the Rs 165 wallet order shows Rs 165 held and Rs 335 available;
// on later runs the same is checked relative to the starting balance.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshState } from './supabase-fresh.mjs';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-supa-'));
const out = fileURLToPath(new URL('./supabase-round-b/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { DB: path.join(work, 'local.db'), NODE_ENV: 'test', ADMIN_KEY: 'local-browser-fixture', MSG91_AUTH_KEY: '', RAZORPAY_KEY_ID: '', WHATSAPP_TOKEN: '' });
const { start } = await import('../server.js');
const server = await start({ host: '127.0.0.1', port: 0 });
const origin = 'http://127.0.0.1:' + server.address().port;
const SUPA_HOST = 'https://rnwsmaktsklyyceyjtga.supabase.co';
const config = fs.readFileSync(fileURLToPath(new URL('../public/config.js', import.meta.url)), 'utf8');
assert.match(config, /DATA_SOURCE: '(local|supabase)'/, 'one data source is saved');
assert.ok(config.includes(SUPA_HOST), 'config points at the DEV project');
assert.match(config, /SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_[A-Za-z0-9_-]+'/, 'only the publishable key');
for (const f of fs.readdirSync(fileURLToPath(new URL('../public/', import.meta.url)), { recursive: true }).filter(f => /\.(js|html|json)$/.test(f) && !/^vendor[\\/]/.test(f))) // no secret key in our own files (vendor/ is the supabase-js library)
  assert.ok(!/sb_secret_|eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.eyJ[^"']*service_role/.test(fs.readFileSync(fileURLToPath(new URL('../public/' + f.replaceAll('\\', '/'), import.meta.url)), 'utf8')), 'secret key in public/' + f);
const supaConfig = config.replace(/DATA_SOURCE: '\w+'/, "DATA_SOURCE: 'supabase'");
// a fresh start: this check's test customers without an earlier run's open orders or plan
await freshState('9000000002');

const profile = path.join(work, 'profile');
const chrome = spawn(process.env.CHROME_PATH || path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-extensions', '--no-first-run', '--no-proxy-server',
    '--disable-background-networking', '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(fn, label, tries = 200) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { const value = await fn(); if (value) return value; } catch (e) { last = e; }
    await sleep(100);
  }
  throw Error('Timed out waiting for ' + label + (last ? ' (' + last.message + ')' : ''));
}
let socket;
const errors = [], linkPlan = [], linkBodies = [];
let walletFake = null;
try {
  const debug = await wait(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], 'Chrome startup');
  const target = await (await fetch('http://127.0.0.1:' + debug + '/json/new?about:blank', { method: 'PUT' })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(ok => socket.onopen = ok);
  let id = 0; const calls = new Map(), requests = new Set(), localApi = [];
  const cdp = (method, params = {}) => new Promise((ok, no) => { calls.set(++id, [ok, no]); socket.send(JSON.stringify({ id, method, params })); });
  socket.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { const [ok, no] = calls.get(m.id); calls.delete(m.id); m.error ? no(Error(m.error.message)) : ok(m.result); }
    else if (m.method === 'Fetch.requestPaused') {
      const r = m.params.request, requestId = m.params.requestId;
      if (m.params.responseStatusCode !== undefined) { // app_wallet's answer: changed only while walletFake is set
        if (!walletFake || m.params.responseStatusCode !== 200) return void cdp('Fetch.continueRequest', { requestId });
        cdp('Fetch.getResponseBody', { requestId }).then(({ body, base64Encoded }) => {
          const w = walletFake(JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString() : body));
          cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: m.params.responseHeaders, body: Buffer.from(JSON.stringify(w)).toString('base64') });
        });
      } else if (r.url.includes('/config.js')) // config.js for this run: Supabase mode
        cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/javascript' }], body: Buffer.from(supaConfig).toString('base64') });
      else if (r.method === 'POST' && linkPlan.length) { // app_link_account answered by this script (the test numbers already have accounts)
        linkBodies.push(JSON.parse(r.postData || '{}'));
        const [code, body] = linkPlan.shift();
        cdp('Fetch.fulfillRequest', { requestId, responseCode: code, body: Buffer.from(JSON.stringify(body)).toString('base64'),
          responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: origin }] });
      } else cdp('Fetch.continueRequest', { requestId });
    }
    else if (m.method === 'Network.requestWillBeSent') {
      const url = m.params.request.url;
      if (url.startsWith(SUPA_HOST)) requests.add(m.params.requestId);
      if (url.startsWith(origin + '/api/')) localApi.push(url);
    }
    else if (['Network.loadingFinished', 'Network.loadingFailed'].includes(m.method)) requests.delete(m.params.requestId);
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error: ' + m.params.args.map(a => a.value ?? a.description).join(' '));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && m.params.entry.source !== 'network') errors.push('log: ' + m.params.entry.text);
  };
  const evaluate = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async expression => {
    try { return await wait(() => evaluate(expression), expression); }
    catch (e) { throw Error(e.message + ' ' + JSON.stringify({ text: await evaluate('document.body.innerText.slice(0,400)'), errors })); }
  };
  const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const settle = async () => { await wait(() => requests.size === 0, 'requests to finish'); await evaluate('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))'); };
  async function tap(selector) {
    const sel = q(selector); await until('!!' + sel + ' && !' + sel + '.disabled'); await settle();
    const p = await evaluate('(()=>{const e=' + sel + ';e.scrollIntoView({block:"center"});const b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;if(!e.contains(document.elementFromPoint(x,y)))throw Error("Control covered: "+e.outerHTML.slice(0,200));return{x,y}})()');
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
  }
  const type = (selector, value) => evaluate(`(()=>{const e=${q(selector)};e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  async function noSideways(label) {
    if (await evaluate('innerWidth===360 && document.documentElement.scrollWidth===360')) return;
    const wide = await evaluate('[...document.querySelectorAll("#app *")].filter(e=>e.getBoundingClientRect().right>360.5).slice(0,6).map(e=>e.tagName+"."+e.className)');
    assert.fail(label + ': sideways scrolling ' + JSON.stringify(wide));
  }
  async function shot(name, selector, block = 'center') {
    await settle();
    await evaluate('document.getElementById("toast").style.display="none"');
    await evaluate(selector ? q(selector) + '.scrollIntoView({block:' + JSON.stringify(block) + '})' : 'scrollTo(0,0)');
    await sleep(150); await noSideways(name);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64')); console.log('Captured ' + name);
  }
  const text = sel => evaluate(`(${sel ? q(sel) : 'document.getElementById("app")'}?.innerText || '').replace(/\\s+/g,' ').trim()`);
  const api_cancel = async id => { const r = await evaluate(`api('/orders/${id}/cancel','POST',{}).then(()=>'ok',e=>e.message)`); assert.equal(r, 'ok'); };
  const tabTo = async t => { await tap(`nav.bottom-nav [data-t="${t}"]`); await until(`S.tab==="${t}" && !topScreen() && !NAV.busy`); await settle(); };

  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable'); await cdp('Log.enable');
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/config.js*' }, { urlPattern: SUPA_HOST + '/rest/v1/rpc/app_link_account*' },
    { urlPattern: SUPA_HOST + '/rest/v1/rpc/app_wallet', requestStage: 'Response' }] });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
  await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('.pcard'));
  await evaluate('document.fonts.ready.then(()=>1)'); await sleep(300);


  const sign = async () => { // signed out, the Wallet tab asks to sign in, then opens
    await tap('nav.bottom-nav [data-t="wallet"]'); await until('topScreen()?.k==="login"');
    assert.match(await text(), /Sign in to see your wallet\./);
    await until('S.loginOpen'); await settle();
    await type('#phone', '9000000002'); await tap('[data-a="otp"]'); await until('S.step===2 && !!' + q('#code')); await settle();
    await type('#code', '123456'); await tap('[data-a="login"]');
    await until('S.me?.phone==="9000000002" && !S.loading && !S.loginOpen && !NAV.busy && S.tab==="wallet"');
    await until('!!' + q('#wallet-balance')); await settle();
  };
  const summary = () => evaluate(`api('/wallet/summary')`);
  const history = () => evaluate(`api('/wallet/history?limit=50').then(h=>h.entries)`);
  const toWallet = async () => { await evaluate('nav.tab("wallet")'); await until('S.tab==="wallet" && !topScreen() && !NAV.busy && !!' + q('#wallet-balance')); await settle(); };
  async function doubleTap(selector) { // two taps in a row, as fast as a finger can
    const sel = q(selector); await until('!!' + sel + ' && !' + sel + '.disabled'); await settle();
    const p = await evaluate('(()=>{const b=' + sel + '.getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2}})()');
    for (let i = 0; i < 2; i++) for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
  }
  const stage = s => until(`S.wallet?.flow?.stage===${JSON.stringify(s)} && !S.wallet.flow.busy && !!document.querySelector('dialog[open]')`);
  const closeSheet = async () => { await tap('dialog [data-a="walletClose"]'); await until('!S.wallet?.flow && !document.querySelector("dialog[open]") && !NAV.busy'); await settle(); };
  const inr = n => '₹' + Number(n).toLocaleString('en-IN');

  // 1. Sign in from the Wallet tab; the wallet comes from app_wallet, its settings from app_catalog
  assert.equal(await evaluate('SUPA'), true);
  await sign();
  const start = await summary(), startEntries = await history();
  const added = () => history().then(h => h.filter(e => e.title === 'Added to wallet' && e.status === 'succeeded').length);
  const addedBefore = startEntries.filter(e => e.title === 'Added to wallet' && e.status === 'succeeded').length;
  assert.deepEqual([start.settings.min, start.settings.recommended, start.test_mode], [50, 500, true], 'limits and test mode from app_catalog.wallet');
  assert.equal(await evaluate('document.getElementById("wallet-amount").value'), '500', 'the recommended amount is filled in');
  assert.match(await text(), /Wallet balance .*Add money .*Recommended .*Test mode - no real money .*The wallet is optional/);
  assert.equal(await evaluate(`document.querySelector('.tab-badge')?.textContent`), inr(start.balance), 'balance badge');
  await shot('01-wallet');
  console.log('Wallet tab: balance', inr(start.balance), 'reserved', inr(start.reserved), 'available', inr(start.available));

  // 2. Add Rs 500, Success. Continue and Success are each double-tapped; one attempt key, one credit.
  await tap('[data-a="walletPreset"][data-n="500"]'); await tap('#wallet-add');
  await stage('confirm'); assert.match(await text('dialog'), /Pay with UPI ₹500/);
  await doubleTap('dialog [data-a="walletContinue"]');
  await stage('provider'); assert.match(await text('dialog'), /Test payment Test mode - no real money ₹500/);
  await shot('02-test-payment', 'dialog');
  const f = await evaluate('({id:S.wallet.flow.id,key:S.wallet.flow.key})');
  // the same key sent again (a retry) answers with the same attempt
  assert.equal(await evaluate(`api('/wallet/topups','POST',{amount:500,idempotency_key:${JSON.stringify(f.key)}}).then(r=>r.id)`), f.id, 'one attempt per key');
  await doubleTap('dialog [data-a="walletOutcome"][data-result="Success"]');
  await stage('succeeded'); assert.match(await text('dialog'), /₹500 added/);
  await shot('03-added', 'dialog');
  await closeSheet();
  // Success again on the same attempt changes nothing
  assert.equal(await evaluate(`api('/wallet/topups/${f.id}/test-confirm','POST',{outcome:'Success'}).then(r=>r.status)`), 'succeeded');
  const afterAdd = await summary();
  assert.equal(afterAdd.balance, start.balance + 500, 'exactly Rs 500 added');
  assert.equal(await added(), addedBefore + 1, 'one credit');
  assert.equal(await text('#wallet-balance'), inr(start.balance + 500));
  assert.equal(await evaluate(`document.querySelector('.tab-badge').textContent`), inr(start.balance + 500), 'the badge follows');
  console.log('Added Rs 500 (Success): one credit after double taps and a retry with the same key');

  // 3. Failed adds nothing
  await tap('[data-a="walletPreset"][data-n="200"]'); await tap('#wallet-add'); await stage('confirm');
  await tap('dialog [data-a="walletContinue"]'); await stage('provider');
  await tap('dialog [data-a="walletOutcome"][data-result="Failed"]'); await stage('failed');
  assert.match(await text('dialog'), /Payment failed Payment didn't go through\. No money was added\./);
  await shot('04-failed', 'dialog');
  await closeSheet();
  assert.equal((await summary()).balance, start.balance + 500, 'Failed adds nothing');
  console.log('Failed: nothing added');

  // 4. Pending shows pending, in the sheet and in Recent transactions; resumed later, then Failed (nothing added)
  await tap('[data-a="walletPreset"][data-n="1000"]'); await tap('#wallet-add'); await stage('confirm');
  await tap('dialog [data-a="walletContinue"]'); await stage('provider');
  await tap('dialog [data-a="walletOutcome"][data-result="Pending"]'); await stage('pending');
  assert.match(await text('dialog'), /Payment pending Waiting for payment confirmation\./);
  await shot('05-pending', 'dialog');
  await closeSheet();
  assert.equal((await summary()).balance, start.balance + 500, 'Pending adds nothing');
  await until(`[...document.querySelectorAll('.wallet-history li')].some(l=>/Added to wallet Pending/.test(l.innerText.replace(/\s+/g,' ')) && /₹1,000/.test(l.innerText))`);
  assert.match(await text('.wallet-history'), /Recent transactions See all Added to wallet Pending .*₹1,000 Added to wallet Success .*\+₹500/);
  await shot('06-recent-pending', '.wallet-history');
  await tap('[data-a="walletResume"]'); await stage('provider');
  await tap('dialog [data-a="walletOutcome"][data-result="Failed"]'); await stage('failed'); await closeSheet();
  assert.equal((await summary()).balance, start.balance + 500);
  console.log('Pending: shown as pending; resumed and marked Failed, nothing added');

  // See all: every transaction, the failed attempts too
  await tap('[data-a="goto"][data-s="wallet-history"]'); await until('S.sub==="wallet-history" && !S.wallet.loading'); await settle();
  const full = await text('.wallet-history');
  assert.match(full, /Added to wallet Failed .*₹1,000 .*Added to wallet Failed .*₹200 .*Added to wallet Success .*\+₹500/);
  await shot('07-see-all');
  await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy && S.sub!=="wallet-history"'); await settle();

  // 5. A Rs 165 wallet order: held, not taken; cancelling it releases the hold
  const p200 = await evaluate('S.cat.products.flatMap(p=>p.variants).find(v=>v.price===165).id');
  await evaluate(`S.cart={${p200}:1};saveCart();nav.tab("shop")`); await until('S.tab==="shop" && !NAV.busy'); await settle();
  await tap('header [data-a="open"]'); await until('topScreen()?.k==="co"'); await settle();
  assert.equal(await evaluate('S.co.pay'), 'cod', 'Pay on delivery is the default');
  assert.match(await text(`[data-a="pay"][data-p="wallet"]`), new RegExp(`Pay from wallet \\(${inr(afterAdd.available)} available\\) Deducted after delivery\\.`));
  await tap('[data-a="pay"][data-p="wallet"]'); await until('S.co.pay==="wallet"');
  await shot('08-checkout-wallet', '[data-a="pay"][data-p="wallet"]');
  await tap('.ctabar .btn'); await until('topScreen()?.k==="done"'); await settle();
  const order = await evaluate('S.orders.find(o=>o.id===S.done?.id && o.status!=="cancelled" && o.pay_method==="wallet" && o.total===165)'); // this order, not an earlier run's
  assert.ok(order, 'the wallet order is listed');
  const held = await summary();
  assert.deepEqual([held.balance, held.reserved, held.available], [afterAdd.balance, afterAdd.reserved + 165, afterAdd.available - 165], 'Rs 165 held, nothing taken');
  if (start.balance === 0 && start.reserved === 0) assert.deepEqual([held.reserved, held.available], [165, 335], 'Rs 165 held and Rs 335 available');
  await toWallet();
  assert.match(await text('.wallet-balance'), new RegExp(`Wallet balance ${inr(held.balance)} ${inr(held.reserved)} reserved for upcoming wallet orders ${inr(held.available)} available for new orders`));
  await shot('09-held');
  await api_cancel(order.id);
  const released = await summary();
  assert.deepEqual([released.reserved, released.available], [afterAdd.reserved, afterAdd.available], 'cancelling releases the hold');
  await evaluate('nav.tab("shop")'); await until('S.tab==="shop" && !NAV.busy'); await toWallet();
  // back to the hold before this order: no reserved line, or only what earlier runs' orders still hold
  if (afterAdd.reserved) assert.match(await text('.wallet-balance'), new RegExp(`${inr(afterAdd.reserved)} reserved for upcoming wallet orders ${inr(afterAdd.available)} available`));
  else assert.doesNotMatch(await text('.wallet-balance'), /reserved/);
  console.log(`Wallet order ${order.ref}: ${inr(held.reserved)} held, ${inr(held.available)} available; cancelled, hold released`);

  // 6. A wallet order larger than what is available: the database refuses it with its message
  const ghee = await evaluate('S.cat.products.flatMap(p=>p.variants).reduce((a,v)=>v.price>a.price?v:a)');
  const qty = Math.min(20, Math.floor(released.available / ghee.price) + 1);
  assert.ok(qty * ghee.price > released.available, 'the test order is larger than the wallet');
  const date = await evaluate('S.slots[0].date');
  assert.equal(await evaluate(`api('/orders','POST',{date:${JSON.stringify(date)},items:[{variant_id:${ghee.id},qty:${qty}}],pay:'wallet',client_ref:crypto.randomUUID()}).then(()=>'placed',e=>e.message)`),
    'Your wallet does not cover this order. Add money or choose pay on delivery.');
  console.log('A wallet order larger than available is refused with the database message');

  // 7. Checkout with the wallet short: tapping Wallet opens Add money; once the money is in, Wallet is selected
  await evaluate(`S.cart={${ghee.id}:${qty}};saveCart();S.co.picked=false;nav.tab("shop")`); await until('S.tab==="shop" && !NAV.busy'); await settle();
  await tap('header [data-a="open"]'); await until('topScreen()?.k==="co"'); await settle();
  assert.match(await text(`[data-a="pay"][data-p="wallet"]`), /Pay from wallet .* Tap to add money/);
  await tap('[data-a="pay"][data-p="wallet"]'); await until('topLayer()?.k==="qtop" && !S.wallet.loading && !!document.getElementById("wallet-amount")'); await settle();
  assert.equal(await evaluate('S.co.pay'), 'cod', 'Wallet is not chosen before the money is in');
  assert.match(await text('dialog'), new RegExp(`Add money .*Available in your wallet: ${inr(released.available)}\\.`));
  await shot('10-inline-add-money', 'dialog');
  const need = qty * ghee.price - released.available;
  await type('#wallet-amount', String(Math.max(50, need))); await tap('#wallet-add');
  await stage('confirm'); await tap('dialog [data-a="walletContinue"]'); await stage('provider');
  await tap('dialog [data-a="walletOutcome"][data-result="Success"]');
  await until('topLayer()?.k==="co" && S.co.pay==="wallet" && !document.querySelector("dialog[open]") && !NAV.busy'); await settle();
  await shot('11-checkout-wallet-selected', '[data-a="pay"][data-p="wallet"]');
  console.log('Wallet short in checkout: Add money, then Wallet selected (not placed)');
  await evaluate('S.cart={};saveCart();nav.back()'); await until('!topScreen() && !NAV.busy'); await settle();

  // 8. Low-balance notice and transaction labels: app_wallet answers with is_low and one transaction of each type
  assert.equal(await evaluate('S.me.is_low'), false); assert.doesNotMatch(await text(), /Wallet is low/);
  const at = n => new Date(Date.now() - n * 60000).toISOString();
  walletFake = w => ({ ...w, is_low: true, recent: [
    { type: 'order_debit', amount: -165, at: at(1), note: null, order: 'NAV-900' },
    { type: 'refund', amount: 165, at: at(2), note: null, order: 'NAV-901' },
    { type: 'referral', amount: 50, at: at(3), note: null, order: null },
    { type: 'welcome', amount: 25, at: at(4), note: null, order: null },
    { type: 'adjustment', amount: -10, at: at(5), note: 'Short weight', order: null },
    { type: 'topup', amount: 500, at: at(6), note: 'Added to wallet', order: null } ], attempts: [] });
  await evaluate('refresh().then(render)'); await until('S.me.is_low===true'); await settle();
  assert.match(await text(), /Wallet is low, feel free to recharge\./);
  await shot('12-low-notice', '.wallet-low');
  await tap('[data-a="walletFromBanner"]'); await until('S.sub==="wallet" && !S.wallet.loading'); await settle();
  assert.match(await text('.wallet-history'), /Order NAV-900 .*−₹165 Refund for NAV-901 .*\+₹165 Referral reward .*\+₹50 Welcome credit .*\+₹25 Adjustment Short weight .*−₹10/);
  await shot('13-labels', '.wallet-history');
  await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy');
  walletFake = null;
  await evaluate('refresh().then(render)'); await until('S.me.is_low===false'); await settle();
  assert.doesNotMatch(await text(), /Wallet is low/);
  console.log('Low-balance notice follows is_low; labels: Order, Refund for, Referral reward, Welcome credit, Adjustment + note');

  const ending = await summary();
  console.log('Ends with balance', inr(ending.balance), 'reserved', inr(ending.reserved), 'available', inr(ending.available));
  await evaluate('nav.tab("account")'); await until('S.tab==="account" && !topScreen() && !NAV.busy'); await settle();
  await tap('[data-a="logout"]'); await until('!S.me && !S.token && !NAV.busy');

  assert.deepEqual(localApi, [], 'Supabase mode never calls /api');
  assert.deepEqual(errors, []);
  console.log('PASS supabase round B');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile */ }
}
