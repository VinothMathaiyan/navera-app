// Paying for orders in the app (the Pay bar and the Pay panel) against the Supabase DEV project (navera-dev), at 360 x 640,
// 390 x 844 and 1280 px. Needs internet. Run: node qa/check-pay-orders-dev.mjs. Test number 9000000001, code 123456
// (never 9000000002). DEV's UPI ID is made up and its QR is /upi-qr-test.png, so nobody pays real money. Pay now runs in
// Cashfree's SANDBOX and is paid through its sandbox "pay" call with Cashfree's test UPI IDs, so no money moves.
// It places up to 3 orders. Twice it waits for the team's part (up to 10 minutes each), printed as "TEAM: ...": mark the
// two orders delivered, then mark their payment received (admin, Deliver). CHROME_PATH can override the executable.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-pay-'));
const out = fileURLToPath(new URL('./pay-orders-dev/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'supabase', DB: path.join(work, 'pay.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
  MSG91_AUTH_KEY: '', RAZORPAY_KEY_ID: '', WHATSAPP_TOKEN: '' });
const { start } = await import('../server.js');
const server = await start({ host: '127.0.0.1', port: 0 });
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = path.join(work, 'profile');
const chrome = spawn(process.env.CHROME_PATH || path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-extensions', '--no-first-run', '--no-proxy-server',
    '--disable-background-networking', '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(fn, label, tries = 110, every = 100) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { const value = await fn(); if (value) return value; } catch (e) { last = e; }
    await sleep(every);
  }
  throw Error('Timed out waiting for ' + label + (last ? ' (' + last.message + ')' : ''));
}
// Cashfree sandbox: pay the app's own session by UPI collect with a test UPI ID (public endpoint, the session is the key)
async function sandboxPay(sessionId, upiId) {
  const r = await fetch('https://sandbox.cashfree.com/pg/orders/sessions', { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-version': '2023-08-01' },
    body: JSON.stringify({ payment_session_id: sessionId, payment_method: { upi: { channel: 'collect', upi_id: upiId } } }) });
  const j = await r.json().catch(() => ({}));
  assert.ok(r.ok, 'sandbox pay ' + r.status + ' ' + JSON.stringify(j).slice(0, 300));
  return j;
}
const QR_TEST = fs.readFileSync(process.env.NAVERA_SITE_QR || fileURLToPath(new URL('../../navera/public/upi-qr-test.png', import.meta.url))).toString('base64');
const errors = [], sockets = [];
async function connect(debug) {
  const target = await (await fetch('http://127.0.0.1:' + debug + '/json/new?about:blank', { method: 'PUT' })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(ok => socket.onopen = ok); sockets.push(socket);
  let id = 0; const calls = new Map(), apiRequests = new Set();
  socket.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { const [ok, no] = calls.get(m.id); calls.delete(m.id); m.error ? no(Error(m.error.message)) : ok(m.result); }
    else if (m.method === 'Network.requestWillBeSent' && m.params.request.url.startsWith(origin + '/api/')) apiRequests.add(m.params.requestId);
    else if (['Network.loadingFinished', 'Network.loadingFailed'].includes(m.method)) apiRequests.delete(m.params.requestId);
    else if (m.method === 'Fetch.requestPaused') // the test QR lives on the website (navera/public); the local preview serves only the app
      cdp('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'image/png' }], body: QR_TEST });
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error: ' + m.params.args.map(a => a.value ?? a.description).join(' '));
    // Cashfree's own sandbox page logs its own network noise and manifest warnings about Google Pay (this app has no serviceworker entry and no PaymentRequest); anything from our page is a real error
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && m.params.entry.source !== 'network' && !/cashfree/i.test(m.params.entry.url || '')
      && !/"serviceworker" must be a dictionary|Unable to download payment manifest "https:\/\/tez\.google\.com/.test(m.params.entry.text)) errors.push('log: ' + m.params.entry.text);
  };
  const cdp = (method, params = {}) => new Promise((ok, no) => { calls.set(++id, [ok, no]); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const until = async (expression, label = expression, tries = 110, every = 100) => {
    try { return await wait(() => evaluate(expression), label, tries, every); }
    catch (e) { throw Error(e.message + ' ' + JSON.stringify({ text: await evaluate('document.body.innerText.slice(0,400)').catch(() => ''), errors })); }
  };
  const settle = async () => { await wait(() => apiRequests.size === 0, 'requests to finish'); await evaluate('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))'); };
  async function tap(selector) {
    const sel = q(selector); await until('!!' + sel + ' && !' + sel + '.disabled', 'enabled ' + selector); await settle();
    const p = await evaluate('(()=>{const e=' + sel + ';e.scrollIntoView({block:"center"});const b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;if(!e.contains(document.elementFromPoint(x,y)))throw Error("Control covered: "+e.outerHTML.slice(0,200));return{x,y}})()');
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
  }
  const text = sel => evaluate(`(${sel ? q(sel) : 'document.getElementById("app")'}?.innerText || '').replace(/\\s+/g,' ').trim()`);
  const size = width => cdp('Emulation.setDeviceMetricsOverride', { width, height: { 360: 640, 390: 844 }[width] || 800, deviceScaleFactor: 1, mobile: width < 600 });
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable'); await cdp('Log.enable');
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/upi-qr-test.png' }] });
  await size(360);
  return { cdp, evaluate, until, settle, tap, text, size, q };
}
try {
  const debug = await wait(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], 'Chrome startup');
  const A = await connect(debug);
  const { cdp, evaluate, until, settle, tap, text, size, q } = A;
  async function noSideways(label, T = A) {
    if (await T.evaluate('document.documentElement.scrollWidth<=innerWidth')) return;
    const wide = await T.evaluate('[...document.querySelectorAll("#app *")].filter(e=>e.getBoundingClientRect().right>innerWidth+.5).slice(0,6).map(e=>e.tagName+"."+e.className)');
    assert.fail(label + ': sideways scrolling ' + JSON.stringify(wide));
  }
  async function shot(name, selector, T = A) {
    await T.settle();
    await T.evaluate('document.getElementById("toast").style.display="none"');
    await T.evaluate(selector ? T.q(selector) + '?.scrollIntoView({block:"start"})' : 'scrollTo(0,0)');
    await sleep(150); await noSideways(name, T);
    const { data } = await T.cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64')); console.log('Captured ' + name);
  }
  // the whole panel is on screen without scrolling, and every control in it is at least 44 px high
  async function fits(label) {
    const m = await evaluate(`(()=>{const e=document.querySelector('.pay-panel'),b=e.getBoundingClientRect();return{top:b.top,bottom:b.bottom,h:innerHeight,scroll:e.scrollHeight-e.clientHeight,small:[...e.querySelectorAll('button,a,label')].filter(x=>x.getBoundingClientRect().height<43.9).map(x=>x.outerHTML.slice(0,80))}})()`);
    assert.ok(m.top >= 0 && m.bottom <= m.h + .5 && m.scroll <= 1, label + ' does not fit: ' + JSON.stringify(m));
    assert.deepEqual(m.small, [], label + ': small tap areas');
  }
  // scrolled to the end, nothing of the page is under the bar
  async function clear(label) {
    const m = await evaluate(`(async()=>{scrollTo(0,document.documentElement.scrollHeight);await new Promise(r=>setTimeout(r,100));const bar=document.querySelector('.pay-bar').getBoundingClientRect(),nav=document.querySelector('.bottom-nav').getBoundingClientRect();
      const under=[...document.querySelectorAll('#app *')].filter(e=>!e.closest('.pay-bar,.bottom-nav,dialog')&&e.getBoundingClientRect().height&&e.getBoundingClientRect().bottom>bar.top+.5&&!e.children.length).map(e=>e.outerHTML.slice(0,80));scrollTo(0,0);return{under,bar:bar.bottom,nav:nav.top}})()`);
    assert.deepEqual(m.under, [], label + ': hidden behind the bar'); assert.ok(m.bar <= m.nav, label + ': bar above the tabs');
  }
  // 360, 390 and 1280 px: no sideways scroll, a screenshot each; redraws so the QR's default (closed on phones) follows the width
  async function both(name, selector) { for (const w of [360, 390, 1280]) { await size(w); await evaluate('render()'); await sleep(350); if (await evaluate('!!document.querySelector(".pay-panel")')) await fits(name + ' ' + w); await shot(`${name}-${w}`, selector); } await size(360); await evaluate('render()'); await sleep(150); }
  const supaSettle = async () => { await sleep(700); await evaluate('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))'); };
  const type = (selector, value) => evaluate(`(()=>{const e=${q(selector)};e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);

  await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('.pcard'));
  await evaluate('document.fonts.ready.then(()=>1)'); await sleep(300);
  assert.equal(await evaluate('SUPA'), true, 'Supabase mode');
  assert.ok(!(await evaluate('!!' + q('.pay-bar'))), 'a guest sees no Pay bar');

  // sign in on DEV
  await evaluate("act.tab({t:'deliveries'})"); await until('!!' + q('#phone'));
  await type('#phone', '9000000001'); await tap('[data-a="otp"]'); await until('S.step===2 && !!' + q('#code')); await supaSettle();
  await type('#code', '123456');
  await until('S.me?.phone?.endsWith("9000000001") && !S.loading && !S.loginOpen && !NAV.busy', 'signed in'); await supaSettle();
  console.log('Signed in on DEV');
  const dues0 = await evaluate('S.dues');
  assert.ok(dues0 && dues0.direct_enabled && dues0.online_enabled, 'both ways to pay are on on DEV');
  assert.equal(dues0.qr_path, '/upi-qr-test.png', "DEV's test QR");

  const rs = n => '₹' + Number(n).toLocaleString('en-IN');
  const tab = async t => { await evaluate(`nav.tab('${t}')`); await until(`S.tab==="${t}" && !NAV.busy && !topScreen()`); await supaSettle(); };
  const due = id => evaluate(`S.dues.orders.find(o=>o.id===${id})`);
  const team = async (what, expression) => { console.log('TEAM: ' + what); await until(`refresh().then(()=>${expression})`, what, 200, 3000); await evaluate('render()'); };
  const reopen = async () => { await cdp('Page.navigate', { url: origin }); await sleep(800); await until('typeof S!=="undefined" && !!S.me && !S.loading && !NAV.busy', 'opened again', 300); await supaSettle(); };
  const STEPS = new Set((process.env.QA_PAY_STEPS || 'look,claim,pay,wallet').split(','));
  const date = await evaluate('S.slots[0]?.date'); assert.ok(date, 'an open date on DEV');
  const variantId = await evaluate("S.cat.products.find(p=>p.kind==='paneer').variants[0].id");

  if (STEPS.has('look')) { // every state, with stand-in orders on screen only (nothing is sent)
    const stand = (list, extra = '') => evaluate(`S.dues={...S.dues,open_online:[],due_total:${list.filter(o => o[2] && !o[3]).reduce((t, o) => t + o[1], 0)},orders:${JSON.stringify(list.map(([id, total, is_due, checking]) => ({ id, ref: 'NAV-9' + id, date: '2026-12-20', status: is_due ? 'delivered' : 'confirmed', total, is_due, checking })))}};paySeen();${extra}render()`);
    const two = [[-1, 400, true, false], [-2, 165, true, false], [-3, 330, false, false]];
    await tab('shop'); await stand(two);
    assert.equal(await text('.pay-bar'), '₹565 to pay 2 orders Pay');
    await both('01-bar-to-pay', null);
    for (const t of ['shop', 'deliveries', 'account']) for (const w of [360, 390, 1280]) { await evaluate(`nav.tab('${t}')`); await until(`S.tab==="${t}"&&!NAV.busy`); await size(w); await stand(two); await sleep(150); await clear(`${t} ${w}`); }
    await size(360); await evaluate("nav.tab('wallet')"); await sleep(500); assert.ok(!(await evaluate('!!' + q('.pay-bar'))), 'no bar on Wallet');
    await tab('shop'); await stand(two);
    await evaluate(`S.cart={${JSON.stringify(variantId)}:1};render()`);
    assert.ok(await evaluate(`!!${q('.bar')} && !${q('.pay-bar')}`), 'items in the cart: the cart bar only'); await both('02-cart-bar-instead', null);
    await evaluate('S.cart={};render()');
    await stand([[-1, 400, true, false], [-2, 165, true, true]]); assert.equal(await text('.pay-bar'), '₹400 to pay 1 order ₹165 being checked Pay'); await both('03-bar-some-checking', null);
    await stand([[-1, 400, true, true], [-2, 165, true, true]]); assert.equal(await text('.pay-bar'), 'Checking your payment · ₹565'); await both('04-bar-checking', null);
    // the panel; refresh stands still so the stand-in orders stay
    await evaluate('window.__refresh=refresh;refresh=async()=>{};1'); await stand(two);
    await tap('.pay-bar [data-a="openpay"]'); await until('!!' + q('.pay-panel')); await sleep(300); await both('05-panel-choose', null);
    await tap('[data-a="paychange"]'); await until('!!' + q('.pay-ticks')); await both('06-panel-change', null);
    await tap('[data-pay-tick="-3"]'); assert.match(await text('.pay-total'), /^₹895 3 orders$/); await tap('[data-pay-tick="-3"]');
    await tap('[data-a="paychanged"]'); assert.match(await text('.pay-total'), /^₹565 2 orders Change$/);
    await tap('[data-a="payqr"]'); await until('!!' + q('.pay-qr img')); await until(q('.pay-qr img') + '.naturalWidth>0', 'the test QR'); await both('07-panel-qr', null);
    await evaluate("S.pay.via='fail';render()"); await both('08-panel-copy-failed', null);
    for (const [k, kind] of [['09-panel-received', 'succeeded'], ['10-panel-pending', 'pending'], ['11-panel-failed', 'failed'], ['12-panel-review', 'review']]) {
      await evaluate(`Object.assign(S.pay,{step:1,via:''});Object.assign(S.pay.online,{stage:'result',result:NaveraPay.result('${kind}')});render()`);
      if (kind !== 'failed') assert.ok(!/I've paid|Copy UPI ID/.test(await text('.pay-panel')));
      await both(k, null);
    }
    // each way of closing it: X, Escape, a tap outside, Back
    const closed = async how => { await until(`!${q('.pay-panel')} && !NAV.busy`, 'closed by ' + how); };
    const open = async () => { await evaluate("document.querySelector('.pay-bar [data-a=\"openpay\"]').click()"); await until('!!' + q('.pay-panel')); await sleep(300); };
    await tap('.sheet-x'); await closed('X');
    await open(); for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await closed('Escape');
    await open(); for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: 180, y: 20, button: 'left', clickCount: 1 }); await closed('a tap outside');
    await open(); await evaluate('history.back()'); await closed('Back');
    // checked, then confirmed by the team: said once, and not again when the app is opened again
    await stand([[-1, 400, true, true]]);
    await evaluate("S.orders=[{...S.orders[0],id:-1,status:'delivered',paid:1}];1"); await stand([]);
    assert.equal(await text('.pay-bar'), 'Payment received. Thank you.'); await both('27-bar-received', null);
    await tap('.pay-bar-x'); assert.ok(!(await evaluate('!!' + q('.pay-bar'))), 'closed');
    await stand([[-1, 400, true, true]]); await evaluate("S.orders=[{...S.orders[0],id:-1,status:'delivered',paid:1}];1"); await stand([]);
    assert.equal(await text('.pay-bar'), 'Payment received. Thank you.'); await reopen();
    assert.ok(!/received/.test(await text('.pay-bar'))); assert.equal(await evaluate("localStorage.getItem('nv_pay_received')"), null, 'received shows once');
    await evaluate('payForget();refresh().then(render)'); await supaSettle();
    console.log('Looked at every state, at three sizes');
  }

  if (STEPS.has('claim')) {
    // two delivered, unpaid orders: this customer's own, topped up with new ones that the team marks delivered
    const have = await evaluate('S.dues.orders.filter(o=>o.is_due&&!o.checking).length'), refs = [];
    for (let i = have; i < 2; i++) {
      const r = await evaluate(`NaveraData.api('/orders','POST',{items:[{variant_id:${JSON.stringify(variantId)},qty:1}],date:${JSON.stringify(date)},pay:'cod',client_ref:'qa-pay-${Date.now()}-${i}'})`); refs.push(r.ref);
    }
    if (refs.length) await team('mark delivered ' + refs.join(' '), 'S.dues.orders.filter(o=>o.is_due&&!o.checking).length>=2');
    await tab('deliveries');
    const total = await evaluate('S.dues.due_total'), orders = await evaluate('NaveraPay.dueOrders(S.dues)');
    assert.match(await text('.pay-bar'), new RegExp(`^${rs(total)} to pay ${orders.length} orders`));
    assert.equal(await text(`[data-a="openpay"][data-o="${orders[0].id}"]`), 'Pay ' + rs(orders[0].total), 'a past delivery not paid yet has its own button');
    await shot('20-past-delivery-pay-360', '.past-card');
    await evaluate(`nav.open({k:'detail',o:${orders[0].id}})`); await until('!!' + q('.order-detail')); await both('21-order-details-pay', null);
    await tap(`.order-detail [data-a="openpay"]`); await until('!!' + q('.pay-panel')); await supaSettle();
    assert.deepEqual(await evaluate('S.pay.ticks'), [orders[0].id], 'from one order: only that one');
    await evaluate('nav.back()'); await until(`!S.pay&&!NAV.busy`); await evaluate('nav.back()'); await until('!topScreen()&&!NAV.busy'); await supaSettle();
    // tap 1: Pay; tap 2: Copy UPI ID
    await tap('.pay-bar .btn'); await until('!!' + q('.pay-panel')); await sleep(400); await supaSettle();
    await tap('[data-a="paycopy"]'); await until('S.pay.step===2'); assert.match(await text('#pay-title'), /UPI ID copied|Copy our UPI ID/);
    console.log('Copying in the browser: ' + await text('#pay-title'));
    if (await evaluate('S.pay.via') === 'fail') await evaluate("document.dispatchEvent(new Event('copy'))"); // headless Chrome may refuse the clipboard
    await evaluate("if(S.pay.via==='fail'){S.pay.via='id';render()}"); await both('22-panel-copied', null);
    await reopen(); await tab('deliveries');
    assert.match(await text('.pay-bar'), new RegExp(`^Did you pay ${rs(total)}\\? ${orders.length} orders.*I've paid$`)); await both('23-bar-did-you-pay', null);
    await tap('.pay-bar-txt'); await until('S.pay?.step===2'); await sleep(300); await both('24-panel-did-you-pay', null);
    // tap 3: I've paid
    await tap('[data-a="payclaim"]'); await until('!!S.pay?.done', 'thank you', 200); await supaSettle();
    assert.equal(await text('#pay-title'), "Thank you. We'll check and mark it as paid."); await both('25-panel-thanks', null);
    assert.match(await evaluate(q('.pay-panel a') + '.href'), new RegExp(orders.map(o => o.ref).join('.*')));
    await tap('.pay-panel .pay-main'); await until('!S.pay&&!NAV.busy'); await supaSettle();
    for (const o of orders) assert.equal((await due(o.id)).checking, true);
    assert.match(await text('.pay-bar'), /^Checking your payment · /); await both('26-bar-checking-real', null);
    await team('received ' + orders.map(o => o.ref).join(' '), `![${orders.map(o => o.id)}].some(id=>S.dues.orders.some(o=>o.id===id))`);
    if (await evaluate('S.dues.orders.some(o=>o.is_due)')) console.log('Other delivered orders are still open, so "Payment received" waits behind them');
    else {
      assert.equal(await text('.pay-bar'), 'Payment received. Thank you.'); await both('27-bar-received-real', null);
      await reopen(); assert.ok(!(await evaluate('!!' + q('.pay-bar'))), 'received shows once');
    }
    console.log(`I've paid for ${orders.map(o => o.ref).join(', ')}, confirmed by the team`);
  }

  if (STEPS.has('pay')) {
    // checkout, then the confirmation's two buttons, then Pay now: closed unpaid, then paid
    await tab('shop'); await evaluate(`S.cart={${JSON.stringify(variantId)}:1};S.co.mode='once';render()`);
    await tap('.bar'); await until('topScreen()?.k==="co"'); await supaSettle();
    await tap('[data-a="place"]'); await until('topScreen()?.k==="done"', 'order confirmed', 300); await supaSettle(); await sleep(1500);
    const id = await evaluate('S.done.id'), o = await due(id);
    assert.equal(await text('.ctabar'), 'Pay now or by UPI Pay on delivery'); await both('30-order-confirmed', null);
    await tap('.ctabar [data-a="openpay"]'); await until('!!' + q('.pay-panel')); await sleep(300);
    assert.deepEqual(await evaluate('S.pay.ticks'), [id]);
    const hook = `delete window.Cashfree; window.__sess=null; NaveraCashfree.loadWeb().then(()=>{const R=window.Cashfree;window.Cashfree=c=>{const x=R(c);return{checkout:o=>{window.__sess=o.paymentSessionId;return x.checkout(o)}}}})`;
    const answer = async expect => { const t = await evaluate(`NaveraPay.RESULT.${expect}`); await until(`document.querySelector('.pay-result')?.innerText.trim()===${JSON.stringify(t)}`, 'result ' + expect, 200, 500); };
    // a failed payment, then "Close and check payment" on the real Cashfree page: a page load back to /?pay=<id>
    await evaluate(hook); await tap('[data-a="paynow"]'); const s1 = await until('window.__sess', 'Cashfree checkout', 200);
    await until('!!document.querySelector(".wallet-checkout-exit")', 'Close and check payment'); assert.ok(!(await evaluate('!!' + q('.pay-panel'))), 'the panel is out of the way');
    await sleep(2500); await shot('31-cashfree-sandbox-360', null);
    await sandboxPay(s1, 'testfailure@gocash'); await sleep(6000);
    await evaluate('document.querySelector(".wallet-checkout-exit").click()');
    await until('location.search===""&&location.hash===""&&typeof S!=="undefined"&&!!S.pay&&S.tab==="deliveries"', 'back, ?pay= removed', 200);
    await answer('failed'); await supaSettle(); assert.ok(await due(id), 'nothing marked paid'); await both('32-pay-now-failed', null);
    // paid; Cashfree's window stood in for, so that it can be closed from here
    await evaluate('window.Cashfree=()=>({checkout:o=>{window.__sess=o.paymentSessionId;return new Promise(r=>{window.__close=r})}});window.__sess=null');
    await tap('[data-a="paynow"]'); const s2 = await until('window.__sess', 'checkout session', 200); assert.notEqual(s1, s2);
    await sandboxPay(s2, 'testsuccess@gocash'); await sleep(8000); await evaluate('window.__close({}),1');
    await answer('succeeded'); await supaSettle(); await both('33-pay-now-received', null);
    assert.equal(await evaluate(`S.orders.find(o=>o.id===${id}).paid_by`), 'upi', 'marked paid by the server');
    await tap('.pay-panel .pay-main'); await until('!S.pay&&!NAV.busy'); await supaSettle();
    assert.ok(!/Payment received/.test(await text('.pay-bar'))), console.log(`Pay now for ${o.ref}: failed, then received`);
  }

  if (STEPS.has('wallet')) { // Add money still works through the shared Cashfree code: the real sandbox page, closed unpaid
    await evaluate("nav.tab('wallet')"); await until('S.tab==="wallet" && S.wallet && !S.wallet.loading', 'wallet', 200);
    if (await evaluate('walletOn() && S.wallet.summary.provider==="cashfree" && S.wallet.summary.settings.enabled')) {
      await evaluate(`delete window.Cashfree; window.__sess=null; NaveraCashfree.loadWeb().then(()=>{const R=window.Cashfree;window.Cashfree=c=>{const x=R(c);return{checkout:o=>{window.__sess=o.paymentSessionId;return x.checkout(o)}}}})`);
      await type('#wallet-amount', String(await evaluate('S.wallet.summary.settings.min')));
      await tap('#wallet-add'); await until('S.wallet.flow?.stage==="confirm"');
      await tap('[data-a="walletContinue"]');
      await until('window.__sess', 'Cashfree checkout for Add money', 200);
      await until('!!document.querySelector(".wallet-checkout-exit")', 'Close and check payment');
      await sleep(2000); await shot('13-wallet-topup-cashfree-360', null);
      await evaluate('document.querySelector(".wallet-checkout-exit").click()');
      await until(`!location.search.includes('topup=') && S.wallet?.flow?.cf && ['failed','pending'].includes(S.wallet.flow.stage)`, 'top-up checked after closing', 300);
      assert.match(await text('.wallet-dialog'), /Payment not completed/);
      await shot('14-wallet-topup-closed-360', null);
      await evaluate("walletActions.walletClose()"); await sleep(400);
      console.log('Add money: Cashfree sandbox page opened, closed unpaid, "Payment not completed"');
    } else console.log('Add money: wallet or Cashfree switched off on DEV, skipped');
  }

  // the bell: a payment message opens Deliveries
  await evaluate("nav.tab('account')"); await until('S.tab==="account" && !NAV.busy');
  await evaluate("nav.open({k:'sub',s:'inbox'})"); await until('S.inbox && !S.inbox.loading', 'inbox', 200);
  const idx = await evaluate("S.inbox.items.findIndex(n=>n.kind==='payment')");
  assert.ok(idx >= 0, 'a payment message in the bell');
  await tap(`[data-a="inboxitem"][data-i="${idx}"]`); await until('S.tab==="deliveries" && !topScreen() && !NAV.busy', 'opens Deliveries');

  // Terms with DEV's switches
  await evaluate(`nav.open({k:'sub',s:'terms'})`); await until('!!' + q('.sec')); await supaSettle();
  assert.match(await text(), /Payments Pay on delivery by UPI or cash, or pay in the app by UPI/);
  assert.deepEqual(errors, [], 'no console errors');
  console.log('PASS DEV (' + [...STEPS].join(', ') + '): bell, Terms, 360 and 1280 px, no console errors');
} finally {
  for (const s of sockets) s.close();
  chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
