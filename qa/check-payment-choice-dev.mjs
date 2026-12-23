// The payment choice at checkout (Pay now, or Pay after delivery) against the Supabase DEV project at 390 px, with Cashfree's
// SANDBOX, so no money moves. Needs internet. Run: node qa/check-payment-choice-dev.mjs. Test number 9000000001, code 123456
// (never 9000000002). QA_URL checks a website preview instead of the local app. It places 3 orders: the paid one stays on DEV,
// the two unpaid ones are cancelled at the end.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-choice-'));
const out = fileURLToPath(new URL('./payment-choice-dev/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'supabase', DB: path.join(work, 'pay.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
  MSG91_AUTH_KEY: '', RAZORPAY_KEY_ID: '', WHATSAPP_TOKEN: '' });
const { start } = await import('../server.js');
const server = await start({ host: '127.0.0.1', port: 0 });
const first = process.env.QA_URL || 'http://127.0.0.1:' + server.address().port, origin = new URL(first).origin;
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
const errors = [], sockets = [], began = Number(process.env.QA_SINCE) || Date.now() - 5000;
async function connect(debug) {
  const target = await (await fetch('http://127.0.0.1:' + debug + '/json/new?about:blank', { method: 'PUT' })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(ok => socket.onopen = ok); sockets.push(socket);
  let id = 0; const calls = new Map(), apiRequests = new Set();
  socket.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { const [ok, no] = calls.get(m.id); calls.delete(m.id); m.error ? no(Error(m.error.message)) : ok(m.result); }
    else if (m.method === 'Network.requestWillBeSent' && m.params.request.url.startsWith(origin + '/api/')) apiRequests.add(m.params.requestId);
    else if (['Network.loadingFinished', 'Network.loadingFailed'].includes(m.method)) apiRequests.delete(m.params.requestId);
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error: ' + m.params.args.map(a => a.value ?? a.description).join(' '));
    // Cashfree's own sandbox page logs its own network noise and manifest warnings about Google Pay (this app has no serviceworker entry and no PaymentRequest); anything from our page is a real error
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && m.params.entry.source !== 'network' && !/cashfree/i.test(m.params.entry.url || '')
      && !/"serviceworker" must be a dictionary|Unable to download payment manifest "https:\/\/(tez\.google\.com|cred-web-stg\.dreamplug\.in)/.test(m.params.entry.text)) errors.push('log: ' + m.params.entry.text);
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
  await size(390);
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
  }  const supaSettle = async () => { await sleep(700); await evaluate('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))'); };
  const type = (selector, value) => evaluate('(()=>{const e=' + q(selector) + ';e.value=' + JSON.stringify(value) + ';e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}))})()');
  const ready = () => until('typeof S!=="undefined" && !!S.cat && !S.loading && !NAV.busy', 'the app', 300);
  const payment = () => evaluate('[...document.querySelectorAll(".ccard")].find(c=>c.querySelector("h3")?.textContent==="Payment method").innerText.replace(/\\s+/g," ").trim()');
  const chosen = () => evaluate('[...document.querySelectorAll("[data-a=pay]")].map(b=>b.dataset.p+(b.getAttribute("aria-pressed")==="true"?"*":"")).join(" ")');
  const BOTH = 'Payment method Pay now By UPI. To cancel a paid order, message us on WhatsApp. Pay after delivery UPI or cash';
  const PLACED = 'Your order is placed. You can pay now or after delivery.';
  const count = async () => { await evaluate('refresh()'); return evaluate('S.orders.filter(o=>o.created_at>=' + began + ').length'); }; // this run's (the list holds the latest 100)
  // every Pay now sent to the server, and Cashfree's session; nothing is changed on the way
  const watch = 'if(!window.__pays){window.__pays=[];const a=NaveraData.api;NaveraData.api=(p,m,b)=>{if(p==="/pay/online"||(p==="/orders"&&m==="POST"))__pays.push([p,b]);return a(p,m,b)}}';
  const sent = p => evaluate('__pays.filter(x=>x[0]==="' + p + '").length');
  const made = [];

  await cdp('Page.navigate', { url: first }); await ready(); await evaluate('document.fonts.ready.then(()=>1)');
  assert.equal(await evaluate('SUPA'), true); assert.match(await evaluate('NAVERA_CONFIG.SUPABASE_URL'), /rnwsmaktsklyyceyjtga/, 'DEV only');
  const variant = await evaluate('S.cat.products.find(p=>p.kind==="paneer").variants[0].id');
  const toCheckout = async () => { await evaluate('nav.tab("shop")'); await until('S.tab==="shop"&&!topScreen()&&!NAV.busy'); await evaluate('act.qty({id:' + variant + ',d:1})'); await tap('.bar'); await until('topScreen()?.k==="co"'); await supaSettle(); };

  // 1. a guest: both choices; Pay now is kept after signing in
  await toCheckout(); await until('!!' + q('[data-p="upi"]'), 'Pay now for a guest');
  assert.equal(await payment(), BOTH); assert.equal(await chosen(), 'upi cod*'); await shot('01-guest-checkout-390', null);
  await tap('[data-p="upi"]'); assert.equal(await chosen(), 'upi* cod');
  await tap('[data-a="place"]'); await until('!!' + q('#phone')); await type('#phone', '9000000001'); await tap('[data-a="otp"]');
  await until('S.step===2 && !!' + q('#code')); await supaSettle(); await type('#code', '123456');
  await until('S.me?.phone?.endsWith("9000000001") && !S.loading && !S.loginOpen && !NAV.busy && topScreen()?.k==="co"', 'signed in, back at checkout', 300); await supaSettle();
  assert.equal(await chosen(), 'upi* cod', 'the choice is kept'); assert.match(await text('.ctabar'), /^Place order and pay ₹\d+ /);
  console.log('Guest: both choices, Pay now kept after sign-in');
  await evaluate(watch);

  // 2. one-time checkout, then weekly
  await shot('02-one-time-pay-now-390', null);
  await evaluate(q('[data-a="place"]') + '.blur()'); await evaluate('document.querySelector("[data-p=upi]").closest(".ccard").scrollIntoView({block:"center"})'); await sleep(200);
  const snap = async name => { await noSideways(name); const { data } = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64')); console.log('Captured ' + name); };
  await snap('03-one-time-payment-method-390');
  const subs = await evaluate('S.subs.length');
  await evaluate('window.__subs=S.subs;S.subs=[];1'); // on screen only: weekly checkout as a customer without a plan sees it
  await evaluate('[...document.querySelectorAll(".seg button")].find(b=>b.textContent==="Every week").click()');
  assert.equal(await payment(), 'Payment method Pay after delivery UPI or cash'); assert.equal(await chosen(), 'cod*', 'switching to weekly resets Pay now');
  await evaluate('document.querySelector("[data-p=cod]").closest(".ccard").scrollIntoView({block:"center"})'); await sleep(200); await snap('04-weekly-checkout-390');
  await evaluate('S.subs=window.__subs;1'); await evaluate('pickFreq("once")'); assert.equal(await chosen(), 'upi cod*');
  await evaluate('document.querySelector("[data-p=upi]").closest(".ccard").scrollIntoView({block:"center"})'); await sleep(200); await snap('05-one-time-default-390');
  console.log('Weekly: only Pay after delivery (this customer has ' + subs + ' plan)');

  // 3. Pay after delivery
  const n0 = await count(); await evaluate('render()');
  assert.match(await text('.ctabar'), /^Place order · ₹\d+ /);
  await tap('[data-a="place"]'); await until('topScreen()?.k==="done" && !S.busy && !!' + q('[data-a="payplaced"]'), 'order confirmed', 300); await supaSettle();
  made.push(await evaluate('S.done.id'));
  assert.equal(await text('.ctabar'), 'View in Deliveries Pay now'); await shot('06-order-confirmed-390', null);
  assert.equal(await sent('/pay/online'), 0);
  await tap('[data-a="donego"]'); await until('S.tab==="deliveries"&&!topScreen()&&!NAV.busy'); await supaSettle();
  assert.match(await text(), /Pay after delivery/); assert.doesNotMatch(await text(), /pay on delivery/i); await shot('07-deliveries-390', null);

  // 4. Pay now with a real double tap: one order, one payment, Cashfree's sandbox page opens by itself; closed there
  await toCheckout(); await tap('[data-p="upi"]');
  await evaluate('(()=>{const b=document.querySelector("[data-a=place]");b.click();b.click();document.querySelector("[data-a=place]")?.click()})()');
  await until('!!document.querySelector(".wallet-checkout-exit")', "Cashfree's page without another tap", 300); await sleep(2000);
  assert.equal(await sent('/orders'), 2, 'one order for this checkout'); assert.equal(await sent('/pay/online'), 1);
  const id = await evaluate('S.done.id'); made.push(id); await shot('08-cashfree-sandbox-390', null);
  await evaluate('document.querySelector(".wallet-checkout-exit").click()');
  await until('location.search===""&&typeof S!=="undefined"&&!!S.pay&&document.querySelector(".pay-panel")?.innerText.includes(' + JSON.stringify(PLACED) + ')', 'closed: the order is placed', 300); await supaSettle();
  assert.match(await text('.pay-panel'), /^Order placed ₹\d+ Your order is placed\. You can pay now or after delivery\. Try again View in Deliveries$/);
  await fits('payment closed'); await shot('09-payment-closed-390', null);
  assert.equal(await count(), n0 + 2, 'no other order'); assert.equal(await evaluate('S.orders.find(o=>o.id===' + id + ')?.paid ?? S.orders[0].paid'), 0);

  // 5. closed inside Cashfree's window (stood in for): back on the confirmation; Try again, then paid in the sandbox
  await evaluate('render()'); await tap('.pay-panel [data-a="donego"]'); await until('!S.pay&&!NAV.busy&&S.tab==="deliveries"');
  await evaluate(watch); await evaluate('window.Cashfree=()=>({checkout:o=>{window.__sess=o.paymentSessionId;return new Promise(r=>{window.__close=r})}});window.__sess=null');
  await toCheckout(); await tap('[data-p="upi"]'); await tap('[data-a="place"]');
  const s1 = await until('window.__sess', 'checkout session', 300); await evaluate('window.__sess=null;window.__close({}),1');
  await until('document.querySelector(".pay-panel")?.innerText.includes(' + JSON.stringify(PLACED) + ')', 'closed', 200); await supaSettle(); await shot('10-payment-closed-over-confirmation-390', null);
  await tap('.pay-panel .sheet-x'); await until('!S.pay&&!NAV.busy'); await supaSettle();
  assert.equal(await text('.done-pay'), PLACED); assert.equal(await text('.ctabar'), 'Try again View in Deliveries'); await shot('11-confirmation-not-paid-390', null);
  await tap('.ctabar [data-a="payplaced"]'); const s2 = await until('window.__sess', 'a new session', 200); assert.notEqual(s1, s2);
  await sandboxPay(s2, 'testsuccess@gocash'); await sleep(1500); await evaluate('window.__close({}),1');
  await until('document.querySelector(".pay-result")?.innerText.trim()===NaveraPay.RESULT.succeeded', 'paid', 200, 500); await supaSettle(); await shot('12-paid-390', null);
  assert.equal(await evaluate('S.orders.find(o=>o.id===S.done.id).paid_by'), 'upi', 'marked paid by the server');
  assert.equal(await count(), n0 + 3); assert.equal(await sent('/orders'), 1);
  console.log('Paid in the sandbox: ' + await evaluate('S.orders.find(o=>o.id===S.done.id).ref'));

  // 6. Terms; then the unpaid test orders of this run are cancelled
  await evaluate('nav.back()'); await until('!S.pay&&!NAV.busy'); await evaluate('nav.tab("account")'); await until('S.tab==="account"&&!NAV.busy'); await evaluate('nav.open({k:"sub",s:"terms"})'); await supaSettle();
  assert.match(await text(), /Pay after delivery by UPI or cash, or pay in the app by UPI/);
  const mine = await evaluate('S.orders.filter(o=>!o.paid&&o.can_cancel&&o.created_at>=' + began + ').map(o=>[o.id,o.ref])');
  assert.ok(mine.length >= 2); for (const [x, ref] of mine) { await evaluate('api("/orders/' + x + '/cancel","POST").then(()=>1)'); console.log('Cancelled test order ' + ref); }
  assert.deepEqual(errors, [], 'no console errors');
  console.log('PASS payment choice on DEV, 390 px, no console errors');
} finally {
  for (const s of sockets) s.close();
  chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
