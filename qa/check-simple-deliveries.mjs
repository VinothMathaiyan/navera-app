// Simpler Home and one Deliveries list (2026-12-22): checks and screenshots at 360 px and 1280 px. Run with Node 22.13+ and
// desktop Chrome: node qa/check-simple-deliveries.mjs
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-sd-'));
const out = fileURLToPath(new URL('./simple-deliveries/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'local', DB: path.join(work, 'sd.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
  MSG91_AUTH_KEY: '', RAZORPAY_KEY_ID: '', WHATSAPP_TOKEN: '' });
const { start, clock } = await import('../server.js');
const server = await start({ host: '127.0.0.1', port: 0 });
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = path.join(work, 'profile');
const chrome = spawn(process.env.CHROME_PATH || path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-extensions', '--no-first-run', '--no-proxy-server',
    '--disable-background-networking', '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(fn, label, tries = 110) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { const value = await fn(); if (value) return value; } catch (e) { last = e; }
    await sleep(100);
  }
  throw Error('Timed out waiting for ' + label + (last ? ' (' + last.message + ')' : ''));
}
let socket, token;
const errors = [], paused = [];
async function api(route, body, method, owner = false) {
  const res = await fetch(origin + '/api' + route, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(owner ? { 'x-admin-key': process.env.ADMIN_KEY } : { authorization: 'Bearer ' + (token || '') }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json(); assert.ok(res.ok, JSON.stringify(data)); return data;
}
try {
  const debug = await wait(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], 'Chrome startup');
  const target = await (await fetch('http://127.0.0.1:' + debug + '/json/new?about:blank', { method: 'PUT' })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(ok => socket.onopen = ok);
  let id = 0; const calls = new Map(), apiRequests = new Set();
  socket.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { const [ok, no] = calls.get(m.id); calls.delete(m.id); m.error ? no(Error(m.error.message)) : ok(m.result); }
    else if (m.method === 'Network.requestWillBeSent' && m.params.request.url.startsWith(origin + '/api/')) apiRequests.add(m.params.requestId);
    else if (['Network.loadingFinished', 'Network.loadingFailed'].includes(m.method)) apiRequests.delete(m.params.requestId);
    else if (m.method === 'Fetch.requestPaused') paused.push(m.params);
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error: ' + m.params.args.map(a => a.value ?? a.description).join(' '));
    // requests this script fails on purpose (offline checks) log network errors; anything else is a real console error
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && m.params.entry.source !== 'network') errors.push('log: ' + m.params.entry.text);
  };
  const cdp = (method, params = {}) => new Promise((ok, no) => { calls.set(++id, [ok, no]); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async expression => {
    try { return await wait(() => evaluate(expression), expression); }
    catch (e) { throw Error(e.message + ' ' + JSON.stringify({ text: await evaluate('document.body.innerText.slice(0,300)'), errors })); }
  };
  const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const settle = async () => { await wait(() => apiRequests.size === 0, 'requests to finish'); await evaluate('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))'); };
  async function tap(selector) {
    const sel = q(selector); await until('!!' + sel + ' && !' + sel + '.disabled'); await settle();
    const p = await evaluate('(()=>{const e=' + sel + ';e.scrollIntoView({block:"center"});const b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;if(!e.contains(document.elementFromPoint(x,y)))throw Error("Control covered: "+e.outerHTML.slice(0,200));return{x,y}})()');
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
  }
  async function noSideways(label) { // on failure, name what sticks out past the right edge
    if (await evaluate('document.documentElement.scrollWidth<=innerWidth')) return;
    const wide = await evaluate('[...document.querySelectorAll("#app *")].filter(e=>e.getBoundingClientRect().right>innerWidth+.5).slice(0,6).map(e=>e.tagName+"."+e.className)');
    assert.fail(label + ': sideways scrolling ' + JSON.stringify(wide));
  }
  async function shot(name, selector, block = 'center', settleFirst = true) {
    if (settleFirst) await settle();
    await evaluate('document.getElementById("toast").style.display="none"');
    await evaluate(selector ? q(selector) + '.scrollIntoView({block:' + JSON.stringify(block) + '})' : 'scrollTo(0,0)');
    await sleep(150); await noSideways(name);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64')); console.log('Captured ' + name);
  }
  const back = async () => { await evaluate('history.back()'); await sleep(250); await settle(); };

  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable'); await cdp('Log.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
  await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('.pcard'));
  await evaluate('document.fonts.ready.then(()=>1)'); await sleep(300);
  const text = sel => evaluate(`(${sel ? q(sel) : 'document.getElementById("app")'}?.innerText || '').replace(/\\s+/g,' ').trim()`);
  // a fresh customer in community 1 (Sat, Sun, Mon), signed in on this tab
  async function signIn(phone, name) {
    const { dev_code } = await api('/otp', { phone });
    ({ token } = await api('/login', { phone, code: dev_code, name }));
    await api('/me', { community_id: 1, flat: 'D-' + phone.slice(-3) }, 'PUT');
    await evaluate('sessionStorage.clear();localStorage.nv_token=' + JSON.stringify(token)); await cdp('Page.reload');
    await until(`typeof S!=="undefined" && S.me?.phone==="${phone}" && !S.loading && !!` + q('.pcard'));
  }
  const deliveries = async () => { await tap('nav.bottom-nav [data-t="deliveries"]'); await until('S.tab==="deliveries" && !!' + q('.dl-page')); await settle(); };

  const W = [360, 1280];
  const size = width => cdp('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 600 });
  // the same screen at both widths: no sideways scroll, a screenshot each, then back to 360 px
  async function both(name, selector) { for (const w of W) { await size(w); await sleep(200); await shot(`${name}-${w}`, selector, 'start'); } await size(360); await sleep(150); }
  const home = async () => { await tap('nav.bottom-nav [data-t="shop"]'); await until('S.tab==="shop" && !!' + q('.pcard')); await settle(); };
  const Dx = d => evaluate(`D(${JSON.stringify(d)})`);
  const cardDates = () => evaluate('[...document.querySelectorAll(".dl-page .next-card")].map(c=>c.dataset.date)');
  const noOldUi = async label => {
    const html = await evaluate('document.getElementById("app").innerHTML');
    for (const gone of ['cal-strip', 'cal-legend', 'Delivery schedule', 'View schedule', 'Upcoming dates', 'dates-toggle', 'calday', 'calweek'])
      assert.ok(!html.includes(gone), `${label}: ${gone} is gone`);
  };
  const slots = await api('/slots?community_id=1'), dates = slots.map(s => s.date);
  assert.ok(dates.length >= 3, 'three open dates');

  // 1. Guest: apartment picker and the guest strip, no schedule
  await both('01-guest-home', null);
  assert.ok(await evaluate('!!' + q('#gcomm')), 'apartment picker');
  assert.ok(!(await evaluate('!!' + q('.next-line'))));
  await noOldUi('guest');
  console.log('1. Guest Home unchanged');

  // 2. Signed in, nothing planned: the "Next available delivery" strip, no line; Deliveries' empty state
  await signIn('9876531001', 'Anu');
  assert.ok(!(await evaluate('!!' + q('.next-line'))), 'no next-delivery line');
  assert.match(await text('.strip'), /^Next available delivery/);
  await noOldUi('nothing planned');
  await both('02a-nothing-home', null);
  await deliveries();
  assert.match(await text('.dl-page'), /Nothing on the way yet Order fresh paneer Start a weekly plan/);
  await both('02b-nothing-deliveries', null);
  console.log('2. Nothing planned: strip on Home, empty Deliveries');

  // 3. One order (pay after delivery, unpaid): one line on Home that opens Deliveries; the card with Change by and Cancel
  await signIn('9876531002', 'Bala');
  const o1 = await api('/orders', { date: dates[0], items: [{ variant_id: 1, qty: 1 }], pay: 'cod' });
  await evaluate('reloadScreen()'); await settle();
  assert.equal(await text('.next-line'), 'Next delivery: ' + await Dx(dates[0]));
  assert.ok(!(await evaluate('!!' + q('.strip'))), 'the line replaces the strip');
  await noOldUi('one order');
  await both('03a-one-order-home', null);
  await tap('.next-line'); await until('S.tab==="deliveries" && !!' + q('.next-card')); await settle();
  assert.equal(await text('.dl-head'), 'Coming up');
  assert.match(await text('.next-card'), /Change by \w{3}, \d{1,2}:\d{2} pm/);
  assert.ok(await evaluate('!!' + q(`.next-card [data-a="cancelorder"][data-o="${o1.id}"]`)), 'Cancel');
  await both('03b-one-order-deliveries', '.dl-page');
  // paid by UPI: no Cancel; the WhatsApp line with the order number
  const upi = await api('/orders/pay/verify', { date: dates[1], items: [{ variant_id: 1, qty: 1 }], test_mode: true, client_ref: 'sd-upi' });
  // paid in cash (marked paid by the owner)
  const cash = await api('/orders', { date: dates[2], items: [{ variant_id: 1, qty: 1 }], pay: 'cod' });
  await api('/admin/orders/' + cash.id, { paid: true }, 'POST', true);
  await evaluate('reloadScreen()'); await settle();
  for (const o of [upi, cash]) {
    const part = `.part[data-o="${o.id}"]`;
    assert.ok(!(await evaluate('!!' + q(part + ' [data-a="cancelorder"]'))), 'no Cancel on a paid order');
    assert.equal(await text(part + ' .paid-cancel'), 'Already paid. To cancel, message us on WhatsApp.');
    assert.match(await text(part + ' .part-meta'), o === cash ? /Paid in cash/ : /Paid online/);
    const href = await evaluate(q(part + ' .paid-cancel') + '.href');
    assert.ok(decodeURIComponent(href).includes('order #' + o.id), href);
  }
  await both('03c-paid-orders', `.part[data-o="${upi.id}"]`);
  // the server refuses: its message is shown as written
  await evaluate(`S.orders.find(o=>o.id===${upi.id}).can_cancel=true; act.cancelorder({o:${upi.id}})`);
  await tap('[data-a="confirmcancel"]');
  await until('document.getElementById("toast").textContent==="You have already paid for this order. Please message us on WhatsApp to cancel it."');
  await settle();
  // cancel the unpaid one: the card goes, the past row says no payment due
  await tap(`[data-a="cancelorder"][data-o="${o1.id}"]`);
  assert.equal(await text('dialog p'), 'Cancel this order?');
  await tap('[data-a="confirmcancel"]'); await until(`!S.orders.find(o=>o.id===${o1.id}) || S.orders.find(o=>o.id===${o1.id}).status==="cancelled"`); await settle();
  assert.ok(!(await cardDates()).includes(dates[0]));
  console.log('3. One order: Home line, Change by, Cancel; UPI and cash paid show the WhatsApp line; refusal shown as written');

  // being prepared: Home says so, the card shows the tracker and no button
  await api('/admin/orders/' + upi.id, { stage: 'sourced' }, 'POST', true);
  await home(); await evaluate('reloadScreen()'); await settle();
  assert.equal(await text('.next-line'), 'Being prepared: ' + await Dx(dates[1]));
  await both('03d-being-prepared-home', null);
  await deliveries();
  assert.ok(await evaluate('!!' + q(`.part[data-o="${upi.id}"] .track`)), 'tracker');
  assert.ok(!(await evaluate('!!' + q(`.part[data-o="${upi.id}"] button.btn`))), 'no button while being prepared');
  // out for delivery: Home says "On the way"
  await api('/admin/orders/' + upi.id, { stage: 'out' }, 'POST', true);
  await home(); await evaluate('reloadScreen()'); await settle();
  assert.equal(await text('.next-line'), 'On the way: ' + await Dx(dates[1]));
  await both('03e-on-the-way-home', null);
  console.log('3b. Being prepared and On the way: Home line and tracker');

  // 4. Weekly plan: dated cards earliest first, 4 then Show more, no date twice, one Weekly plan card with Manage
  await signIn('9876531003', 'Chitra');
  const plan = await api('/subs', { date: dates[0], items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'cod' });
  await evaluate('reloadScreen()'); await settle();
  assert.equal(await text('.next-line'), 'Next delivery: ' + await Dx(dates[0]));
  await both('04a-plan-home', null);
  await deliveries();
  let shown = await cardDates();
  assert.equal(shown.length, 4, 'the next 4 dates');
  assert.deepEqual(shown, [...shown].sort(), 'earliest first');
  assert.equal(new Set(shown).size, shown.length, 'no date twice');
  assert.ok(await evaluate('!!' + q('[data-a="dlmore"]')), 'Show more');
  assert.equal(await evaluate('document.querySelectorAll(".plan-card").length'), 1);
  assert.match(await text('.plan-card'), /^Weekly plan Manage \w+days 1 × Fresh Paneer/);
  assert.equal(await evaluate('document.querySelectorAll(".plan-card button").length'), 1, 'one button: Manage');
  await noOldUi('plan');
  await both('04b-plan-deliveries', '.dl-page');
  await tap('[data-a="dlmore"]'); await settle();
  shown = await cardDates();
  assert.ok(shown.length > 4); assert.equal(new Set(shown).size, shown.length); assert.deepEqual(shown, [...shown].sort());
  assert.equal(await evaluate('document.activeElement?.closest(".next-card")?.dataset.date'), shown[4], 'focus on the first new date');
  assert.ok(!(await evaluate('!!' + q('[data-a="dlmore"]'))));
  console.log('4. Weekly plan: ' + shown.length + ' dates, Show more, one Manage');

  // 5. Skipped date: Skipped and Undo skip, in its own card; Undo brings Skip back
  const first = `.next-card[data-date="${shown[0]}"]`;
  await tap(first + ' [data-a="skip"]'); await until(`!!${q(first + ' [data-u="1"]')}`); await settle();
  assert.match(await text(first), /Skipped Undo skip/);
  assert.equal(await text('.next-line').catch(() => ''), '');
  await home();
  assert.equal(await text('.next-line'), 'Next delivery: ' + await Dx(shown[1]), 'a skipped date is not the next delivery');
  await deliveries();
  await both('05-skipped', first);
  await tap(first + ' [data-u="1"]'); await until(`!${q(first + ' [data-u="1"]')} && !!${q(first + ' [data-a="skip"]')}`); await settle();
  console.log('5. Skip and Undo skip');

  // 6. Paused plan: Resume is the main button, the plan's dates leave the list
  await api(`/subs/${plan.id}`, { action: 'pause', until: 'resume' }, 'PATCH');
  await evaluate('reloadScreen()'); await settle();
  assert.equal(await evaluate('document.querySelectorAll(".dl-page .next-card").length'), 0);
  assert.match(await text('.plan-card'), /^Weekly plan Resume Paused until you resume/);
  assert.ok(await evaluate('!!' + q('.plan-card [data-a="manage"]')), 'Manage plan still there');
  await both('06-paused', '.dl-page');
  await tap('.plan-card [data-a="resume"]'); await until('!!' + q('.next-card')); await settle();
  console.log('6. Paused plan: Resume');

  // 7. An order and the plan on the same date: one card with both parts and a total
  await api('/orders', { date: dates[0], items: [{ variant_id: 3, qty: 1 }], pay: 'cod' });
  await evaluate('reloadScreen()'); await settle();
  shown = await cardDates();
  assert.equal(shown.filter(d => d === dates[0]).length, 1, 'that date once');
  const same = `.next-card[data-date="${dates[0]}"]`;
  assert.match(await text(same), /Every week .*Skip.*This delivery only .*Cancel.*Total/);
  await both('07-order-and-plan-same-date', same);
  console.log('7. Order and plan on one date: one card');

  // Terms: wallet on in local mode, online payment as the test server has it
  await evaluate(`nav.open({k:'sub',s:'terms'})`); await until('!!' + q('.sec')); await settle();
  const terms = await text();
  assert.match(terms, /You can cancel an unpaid order by \d{1,2}:\d{2} [ap]m the day before delivery\. If you paid from your wallet, the money goes back to your wallet\. If you paid by UPI or cash, message us on WhatsApp and we'll refund you within 7 days\./);
  // wallet and online payment both off
  await evaluate(`S.cat.wallet={...(S.cat.wallet||{}),enabled:false}; S.cat.pay_mode='off'; render()`);
  const terms2 = await text();
  assert.match(terms2, /Payments Pay after delivery, by UPI or cash\. /);
  assert.ok(!/wallet|online/i.test(terms2.split('Payments')[1].split('Fresh Paneer')[0]), terms2);
  await back();
  await evaluate(`nav.open({k:'sub',s:'farm'})`); await until('!!' + q('.tstep')); await settle();
  assert.match(await text('.timeline'), /3\. Prepared after your order, naturally curdled using lemon\./);
  assert.ok(!/within an hour/i.test(await text()));
  console.log('Terms and farm wording checked');

  assert.deepEqual(errors, [], 'no console errors');
  console.log('PASS simple Home and Deliveries at 360 px and 1280 px, no sideways scroll, no console errors');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
