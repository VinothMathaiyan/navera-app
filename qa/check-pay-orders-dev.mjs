// Paying for orders in the app against the Supabase DEV project (navera-dev), at 360 px and 1280 px. Needs internet.
// Run: node qa/check-pay-orders-dev.mjs. Test number 9000000001, code 123456 (never 9000000002).
// DEV's UPI ID is made up and its QR is /upi-qr-test.png, so nobody pays real money. Pay now runs in Cashfree's SANDBOX:
// the app's own payment session is paid through Cashfree's sandbox "pay" call with Cashfree's test UPI IDs
// (testsuccess@gocash / testfailure@gocash), so no keys are needed and no money moves.
// It uses the customer's own unpaid orders on DEV, and places pay-on-delivery orders for the first open date only when
// there are too few (DEV allows a customer 10 orders a day). It leaves on DEV: two orders with "I've paid" (an admin can
// check them), two paid together by Pay now, and one that first fails and is then paid from two tabs at once (paid once;
// the second payment shows in admin's Payments to check as money to give back).
// The server allows 5 Pay now attempts per customer in 10 minutes; one run makes 4. Wait 10 minutes between runs.
// CHROME_PATH can override the executable.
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
    // Cashfree's own sandbox page logs its own network noise; anything from our page is a real error
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && m.params.entry.source !== 'network' && !/cashfree/i.test(m.params.entry.url || '')) errors.push('log: ' + m.params.entry.text);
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
  const size = width => cdp('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 600 });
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
  // 360 and 1280 px: no sideways scroll, a screenshot each; redraws so the QR's default (closed on phones) follows the width
  async function both(name, selector) { for (const w of [360, 1280]) { await size(w); await sleep(200); await shot(`${name}-${w}`, selector); } await size(360); await sleep(150); }
  const supaSettle = async () => { await sleep(700); await evaluate('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))'); };
  const type = (selector, value) => evaluate(`(()=>{const e=${q(selector)};e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);

  await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('.pcard'));
  await evaluate('document.fonts.ready.then(()=>1)'); await sleep(300);
  assert.equal(await evaluate('SUPA'), true, 'Supabase mode');
  assert.ok(!(await evaluate('!!' + q('.pay-line'))), 'a guest sees no Pay');

  // sign in on DEV
  await evaluate("act.tab({t:'deliveries'})"); await until('!!' + q('#phone'));
  await type('#phone', '9000000001'); await tap('[data-a="otp"]'); await until('S.step===2 && !!' + q('#code')); await supaSettle();
  await type('#code', '123456');
  await until('S.me?.phone?.endsWith("9000000001") && !S.loading && !S.loginOpen && !NAV.busy', 'signed in'); await supaSettle();
  console.log('Signed in on DEV');
  const dues0 = await evaluate('S.dues');
  assert.ok(dues0 && dues0.direct_enabled && dues0.online_enabled, 'both ways to pay are on on DEV');
  assert.equal(dues0.qr_path, '/upi-qr-test.png', "DEV's test QR");

  // QA_PAY_STEPS picks the steps (default all): claim, pair, fail, tabs, one, wallet. DEV allows a customer 10 orders a day, so a
  // second run the same day can do only some of them.
  const STEPS = new Set((process.env.QA_PAY_STEPS || 'claim,pair,fail,tabs,one,wallet').split(','));
  // Orders to pay: the customer's own unpaid ones on DEV (a delivered one is "due"), topped up with new pay-on-delivery
  // orders for the first open date when there are too few.
  const pool = () => evaluate('S.dues.orders.filter(o=>!o.checking)');
  const dueO = STEPS.has('claim') ? (await pool()).find(o => o.is_due) || null : null;
  const upcoming = async () => (await pool()).filter(o => !o.is_due && o.status === 'confirmed');
  const need = (STEPS.has('claim') ? (dueO ? 1 : 2) : 0) + (STEPS.has('pair') ? 2 : 0) + (STEPS.has('fail') || STEPS.has('tabs') ? 1 : 0) + (STEPS.has('one') ? 1 : 0);
  const date = await evaluate('S.slots[0]?.date'); assert.ok(date, 'an open date on DEV');
  const variantId = await evaluate("S.cat.products.find(p=>p.kind==='paneer').variants[0].id");
  for (let i = (await upcoming()).length; i < need; i++)
    await evaluate(`NaveraData.api('/orders','POST',{items:[{variant_id:${JSON.stringify(variantId)},qty:1}],date:${JSON.stringify(date)},pay:'cod',client_ref:'qa-pay-${Date.now()}-${i}'})`);
  await evaluate('reloadScreen()'); await supaSettle();
  const up = (await upcoming()).slice(0, need);
  assert.equal(up.length, need, 'enough unpaid orders');
  // cA, cB: "I've paid" (cA the delivered one when there is one); pA, pB: together; x: fails, then is paid from two tabs; one: alone
  const take = () => up.shift();
  const cA = STEPS.has('claim') ? dueO || take() : null, cB = STEPS.has('claim') ? take() : null;
  const pA = STEPS.has('pair') ? take() : null, pB = STEPS.has('pair') ? take() : null;
  const x = STEPS.has('fail') || STEPS.has('tabs') ? take() : null, one = STEPS.has('one') ? take() : null;
  console.log('Orders: ' + [cA, cB, pA, pB, x, one].filter(Boolean).map(o => `${o.ref} ₹${o.total}${o.is_due ? ' (delivered)' : ''}`).join(', '));
  const due = id => evaluate(`S.dues.orders.find(o=>o.id===${id})`);
  const part = o => `.part[data-o="${o.id}"]`;

  if (STEPS.has('claim')) {
  // Home: "₹… to pay ›" under the Next delivery line when something delivered is unpaid
  if (dueO) {
    await evaluate("nav.tab('shop')"); await until('S.tab==="shop" && !NAV.busy'); await supaSettle();
    const owed = await evaluate('S.dues.due_total');
    assert.equal(await text('.pay-line'), `₹${owed.toLocaleString('en-IN')} to pay`);
    await both('00-home-pay-line', null);
  }
  // Deliveries: the card at the top, and a Pay link on each unpaid order
  await evaluate("nav.tab('deliveries')"); await until('S.tab==="deliveries" && !NAV.busy && !!' + q('.dl-page')); await supaSettle();
  if (dueO) assert.match(await text('.pay-due p'), /^₹[\d,]+ to pay for \d+ orders?$/);
  const cardOrder = cB;
  await until('!!' + q(part(cardOrder) + ' [data-a="openpay"]'), 'Pay link on an unpaid order');
  assert.match(await text(part(cardOrder) + ' .part-meta'), /Pay on delivery · Pay ·/);
  await both('01-deliveries-pay', null);

  // ---- "I've paid" for two orders ----
  if (dueO) { // from the Deliveries card: every delivered order is ticked; an upcoming one is added under Pay early
    await tap('.pay-due [data-a="openpay"]'); await until('topScreen()?.k==="pay" && !!' + q('.pay-page')); await supaSettle();
    assert.deepEqual(await evaluate('S.pay.ticks'), (await pool()).filter(o => o.is_due).map(o => o.id), 'every due order is ticked');
    assert.match(await text('.pay-for'), /Pay early \(optional\)/);
    await evaluate(`S.pay.ticks=[${cA.id}];render()`); // keep the check to these two orders
  } else {
    await tap(part(cA) + ' [data-a="openpay"]'); await until('topScreen()?.k==="pay" && !!' + q('.pay-page')); await supaSettle();
    assert.deepEqual(await evaluate('S.pay.ticks'), [cA.id], 'from one order: only that order is ticked');
  }
  await tap(`[data-pay-tick="${cB.id}"]`);
  assert.equal(await text('.pay-total'), `₹${(cA.total + cB.total).toLocaleString('en-IN')} for 2 orders`, 'the total equals the ticked orders');
  assert.match(await text('.pay-steps'), /Copy our UPI ID\. Open Google Pay, PhonePe or any UPI app and pay ₹[\d,]+\. Come back and tap I've paid\./);
  assert.ok(!(await evaluate('/upi:\\/\\/|intent:|gpay:|phonepe:/.test(document.getElementById("app").innerHTML)')), 'no links that open a UPI app directly');
  assert.equal(await evaluate(`${q('#pay-qr')}.hidden`), true, 'QR closed on a phone');
  await both('02-pay-screen', null);
  await tap('[data-a="paycopy"][data-w="id"]'); await until(`${q('[data-a="paycopy"][data-w="id"]')}.textContent==="Copied"`, 'Copied');
  await tap('[data-a="payqr"]'); await until('!' + q('#pay-qr') + '.hidden');
  assert.ok(await evaluate(`${q('#pay-qr img')}.complete && ${q('#pay-qr img')}.naturalWidth>0`), 'the test QR loads');
  await shot('03-pay-qr-360', '#pay-qr');
  await tap('[data-a="payclaim"]'); await until('!!' + q('dialog.pay-dialog #pay-name'));
  const amount12 = cA.total + cB.total;
  assert.equal(await text('#pay-claim-title'), `Did you pay ₹${amount12.toLocaleString('en-IN')} to NAVERA TEST?`);
  assert.equal(await evaluate(q('#pay-name') + '.maxLength'), 60);
  await type('#pay-name', 'QA Test Payer');
  await both('04-claim-confirm', null);
  await tap('[data-a="payclaimsend"]'); await until(`(${q('#pay-claim-title')}?.textContent||'').startsWith('Thank you')`, 'thank you');
  assert.equal(await text('#pay-claim-title'), "Thank you. We'll check and mark it as paid.");
  assert.match(await evaluate(q('dialog.pay-dialog a') + '.href'), new RegExp(encodeURIComponent(cA.ref) + '.*' + encodeURIComponent(cB.ref)), 'WhatsApp with the order numbers');
  assert.ok(!/\bpaid\b(?! by)/i.test((await text('dialog.pay-dialog')).replace("mark it as paid", "")), 'never says paid');
  await both('05-claim-thanks', null);
  await tap('[data-a="payclaimclose"]'); await supaSettle();
  for (const o of [cA, cB]) assert.equal((await due(o.id))?.checking, true, o.ref + ' is being checked on the server');
  assert.match(await text('.pay-for'), /Checking your payment/);
  console.log(`Claimed ${cA.ref} and ${cB.ref} (₹${amount12})`);
  await evaluate('nav.back()'); await until('!topScreen() && S.tab==="deliveries" && !NAV.busy'); await supaSettle();
  assert.match(await text(part(cB)), /Checking your payment/);
  assert.ok(!(await evaluate('!!' + q(part(cB) + ' [data-a="cancelorder"]'))), 'no Cancel while it is being checked');
  assert.match(await text(part(cB)), /To cancel, message us on WhatsApp\./);
  const refused = await evaluate(`NaveraData.api('/orders/${cB.id}/cancel','POST',{}).then(()=>'cancelled',e=>e.message)`);
  assert.equal(refused, "We're checking your payment for this order. Please message us on WhatsApp to cancel it.", 'the server refuses too');
  await both('06-deliveries-checking', part(cB));

  }

  // ---- Pay now through the Cashfree sandbox ----
  // The website opens Cashfree's checkout over the page; here that window is stood in for, to hand its session to the
  // sandbox "pay" call. Closing it makes the app ask the server, as in real use.
  const fakeCheckout = T => T.evaluate(`window.Cashfree=()=>({checkout:o=>{window.__sess=o.paymentSessionId;return new Promise(r=>{window.__close=r})}}),1`);
  async function payNow(T, orders, upiId, expect, label) {
    await T.evaluate("nav.tab('deliveries')"); await T.until('S.tab==="deliveries" && !NAV.busy && !!' + T.q('.dl-page')); await sleep(700);
    await T.tap(`.part[data-o="${orders[0].id}"] [data-a="openpay"]`); await T.until('topScreen()?.k==="pay"');
    for (const o of orders.slice(1)) await T.tap(`[data-pay-tick="${o.id}"]`);
    const sum = orders.reduce((t, o) => t + o.total, 0);
    assert.equal(await T.text('[data-a="paynow"]'), `Pay ₹${sum.toLocaleString('en-IN')} now`);
    await fakeCheckout(T); await T.evaluate('delete window.__sess');
    await T.tap('[data-a="paynow"]');
    const sess = await T.until('window.__sess', 'checkout session');
    assert.equal(await T.evaluate(q('[data-a="paynow"]') + '.disabled'), true, 'Pay now stays disabled while checkout is open');
    if (upiId) await sandboxPay(sess, upiId);
    return { sess, sum, close: () => T.evaluate('window.__close({}),1'), label, expect };
  }
  async function result(T, expect) {
    const text = { succeeded: 'Payment received. Thank you.', failed: "The payment didn't go through. No money was taken by us. You can try again.",
      review: "We've received your payment and are checking it. We'll message you if anything is needed." }[expect];
    let seenPending = false;
    try { await wait(async () => { const t = await T.text('.pay-result'); if (/Checking with your bank/.test(t)) seenPending = true; return t === text; }, 'result ' + expect, 160, 500); }
    catch (e) { await shot('zz-timeout-' + expect, null, T).catch(() => {}); throw Error(e.message + ' ' + JSON.stringify(await T.evaluate('({shown:document.querySelector(".pay-result")?.innerText,online:{...S.pay?.online,timer:undefined},err:S.pay?.online.error})'))); }
    return seenPending;
  }
  if (STEPS.has('pair')) {
  // two orders together
  const p = await payNow(A, [pA, pB], 'testsuccess@gocash');
  assert.equal(p.sum, pA.total + pB.total);
  await sleep(8000); await p.close(); // the sandbox needs a moment to list the UPI collect before the checkout is closed
  const pend = await result(A, 'succeeded'); await supaSettle();
  for (const o of [pA, pB]) assert.equal(await evaluate(`S.orders.find(o=>o.id===${o.id}).paid`), 1, o.ref + ' paid');
  for (const o of [pA, pB]) assert.equal(await evaluate(`S.orders.find(o=>o.id===${o.id}).paid_by`), 'upi', 'marked paid by UPI on the server');
  await both('07-pay-now-received', null);
  console.log(`Paid ${pA.ref} and ${pB.ref} together with Pay now (sandbox)` + (pend ? ', "Checking with your bank" first' : ''));
  await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy'); await supaSettle();
  assert.match(await text(part(pA) + ' .part-meta'), /Paid online/);
  assert.ok(!(await evaluate('!!' + q(part(pA) + ' [data-a="openpay"]'))), 'no Pay link on a paid order');
  assert.match(await text(part(pA)), /Already paid\. To cancel, message us on WhatsApp\./);

  }
  if (STEPS.has('one')) { // one order on its own
    const p1 = await payNow(A, [one], 'testsuccess@gocash');
    await sleep(8000); await p1.close();
    const pend1 = await result(A, 'succeeded'); await supaSettle();
    assert.equal(await evaluate(`S.orders.find(o=>o.id===${one.id}).paid`), 1, one.ref + ' marked paid by the server');
    await both('07b-pay-now-one-received', null);
    console.log(`Paid ${one.ref} with Pay now (sandbox)` + (pend1 ? ', "Checking with your bank" first' : ''));
  }

  if (STEPS.has('fail')) {
  // a failed payment, then the checkout closed with "Close and check payment": the real Cashfree page, back to /?pay=<id>
  await evaluate("nav.tab('deliveries')"); await until('S.tab==="deliveries" && !NAV.busy'); await supaSettle();
  await tap(part(x) + ' [data-a="openpay"]'); await until('topScreen()?.k==="pay"');
  await evaluate(`delete window.Cashfree; window.__sess=null; NaveraCashfree.loadWeb().then(()=>{const R=window.Cashfree;window.Cashfree=c=>{const x=R(c);return{checkout:o=>{window.__sess=o.paymentSessionId;return x.checkout(o)}}}})`);
  await tap('[data-a="paynow"]');
  const realSess = await until('window.__sess', 'real Cashfree checkout', 200);
  await until('!!document.querySelector(".wallet-checkout-exit")', 'Close and check payment');
  await sleep(2500); await shot('08-cashfree-sandbox-checkout-360', null);
  await sandboxPay(realSess, 'testfailure@gocash');
  await sleep(6000);
  await evaluate('document.querySelector(".wallet-checkout-exit").click()');
  await until(`location.search==="" && location.hash==="" && topScreen()?.k==="pay" && S.tab==="deliveries"`, 'back, ?pay= removed', 200);
  await result(A, 'failed');
  assert.equal(await evaluate(`S.orders.find(o=>o.id===${x.id}).paid`), 0, 'nothing marked paid');
  await both('09-pay-now-failed', null);
  console.log('A failed payment, then the closed checkout: "didn\'t go through", address cleaned');

  }

  if (STEPS.has('tabs')) {
  // the same order from two tabs: paid once; the second payment is money to give back (admin: Payments to check)
  console.log('Two tabs: opening tab B');
  const B = await connect(debug);
  await B.cdp('Page.navigate', { url: origin }); await B.until('typeof S!=="undefined" && !!S.me && !S.loading', 'tab B signed in', 300);
  await B.cdp('Page.bringToFront'); await A.cdp('Page.bringToFront');
  console.log('Two tabs: both signed in');
  await A.evaluate("nav.tab('deliveries')"); await sleep(800);
  const pa = await payNow(A, [x], null); console.log('Two tabs: tab A checkout open');
  await B.cdp('Page.bringToFront');
  const pb = await payNow(B, [x], null); console.log('Two tabs: tab B checkout open');
  assert.notEqual(pa.sess, pb.sess, 'two tabs, two payments');
  await sandboxPay(pa.sess, 'testsuccess@gocash'); await sandboxPay(pb.sess, 'testsuccess@gocash');
  await sleep(8000); await pa.close(); await pb.close();
  const [ra, rb] = await Promise.all([
    wait(async () => (await A.text('.pay-result')).match(/Payment received|checking it/)?.[0], 'tab A result', 120, 500),
    wait(async () => (await B.text('.pay-result')).match(/Payment received|checking it/)?.[0], 'tab B result', 120, 500)]);
  assert.deepEqual([ra, rb].sort(), ['Payment received', 'checking it'], 'one tab pays the order; the other is being checked');
  await A.evaluate('refresh()');
  assert.equal(await evaluate(`S.orders.find(o=>o.id===${x.id}).paid`), 1, x.ref + ' paid once');
  await shot('10-two-tabs-second-360', null, ra === 'checking it' ? A : B);
  console.log(`Paid ${x.ref} from two tabs: one received, one "being checked"`);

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

  if (STEPS.has('claim') && !dueO) { // no delivered unpaid order on DEV (only admin can make one): the Home line and the card with one stood in, screen check only
    await evaluate("nav.tab('shop')"); await until('S.tab==="shop" && !NAV.busy'); await supaSettle();
    await evaluate(`S.dues={...S.dues,due_total:565,orders:[...S.dues.orders,{id:-1,ref:'NAV-X',date:'2026-12-20',status:'delivered',total:565,is_due:true,checking:false}]};render()`);
    assert.equal(await text('.pay-line'), '₹565 to pay');
    await both('11-home-pay-line', null);
    await evaluate("nav.tab('deliveries')"); await until('S.tab==="deliveries" && !NAV.busy');
    await evaluate(`S.dues={...S.dues,due_total:565};render()`);
    assert.equal(await text('.pay-due p'), '₹565 to pay for 1 order');
    await both('12-deliveries-pay-card', null);
    await evaluate('refresh().then(render)'); await supaSettle();
  } else { // the delivered one is being checked now: nothing more to pay, so no line
    await evaluate("nav.tab('shop')"); await until('S.tab==="shop" && !NAV.busy'); await supaSettle();
    if ((await evaluate('S.dues.due_total')) === 0) assert.ok(!(await evaluate('!!' + q('.pay-line'))), 'no Pay line once nothing is due');
  }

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
