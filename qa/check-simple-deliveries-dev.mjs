// Simpler Home and one Deliveries list against the Supabase DEV project (navera-dev), at 360 px and 1280 px. Needs internet.
// Run: node qa/check-simple-deliveries-dev.mjs. Test number 9000000001, code 123456. Each run places one pay-on-delivery
// order for the first open date and cancels it in the app (it stays on DEV as a cancelled row).
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-sdd-'));
const out = fileURLToPath(new URL('./simple-deliveries-dev/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'supabase', DB: path.join(work, 'sdd.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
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
  async function both(name, selector) { for (const w of W) { await size(w); await sleep(200); await shot(`${name}-${w}`, selector, 'start'); } await size(360); await sleep(150); }
  const type = (selector, value) => evaluate(`(()=>{const e=${q(selector)};e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const supaSettle = async () => { await sleep(600); await evaluate('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))'); };
  assert.equal(await evaluate('SUPA'), true, 'Supabase mode');

  // guest Home
  await both('01-guest-home', null);
  assert.ok(!(await evaluate('!!' + q('.next-line'))) && !(await evaluate('!!' + q('.cal-card'))));

  // sign in on DEV
  await evaluate("act.tab({t:'deliveries'})"); await until('!!' + q('#phone'));
  await type('#phone', '9000000001'); await tap('[data-a="otp"]'); await until('S.step===2 && !!' + q('#code')); await supaSettle();
  await type('#code', '123456');
  await until('S.me?.phone?.endsWith("9000000001") && !S.loading && !S.loginOpen && !NAV.busy', 'signed in'); await supaSettle();
  console.log('Signed in on DEV');

  // every order's can_cancel follows the rule: never for an upcoming order paid by UPI or cash
  const bad = await evaluate(`S.orders.filter(o=>o.can_cancel && o.paid && o.paid_by!=='wallet' && o.total>0).map(o=>o.ref)`);
  assert.deepEqual(bad, [], 'no paid-by-UPI/cash order offers Cancel');

  // place one pay-on-delivery order for the first open date (through the app's own data layer)
  const date = await evaluate('S.slots[0]?.date');
  assert.ok(date, 'an open date on DEV');
  const variantId = await evaluate("S.cat.products.find(p=>p.kind==='paneer').variants[0].id");
  const placed = await evaluate(`NaveraData.api('/orders','POST',{items:[{variant_id:${JSON.stringify(variantId)},qty:1}],date:${JSON.stringify(date)},pay:'cod',client_ref:'qa-sd-'+Date.now()})`);
  await evaluate('reloadScreen()'); await supaSettle();
  console.log('Placed ' + placed.ref + ' for ' + date);

  await evaluate("nav.tab('shop')"); await until('S.tab==="shop" && !NAV.busy'); await supaSettle();
  const line = await text('.next-line');
  assert.match(line, /^(Next delivery|Being prepared): [A-Z][a-z]{2}, \d{1,2} [A-Z][a-z]{2}$/, line);
  await both('02-home-signed-in', null);
  await tap('.next-line'); await until('S.tab==="deliveries" && !!' + q('.dl-page')); await supaSettle();
  assert.equal(await text('.dl-head'), 'Coming up');
  const dates = await evaluate('[...document.querySelectorAll(".dl-page .next-card")].map(c=>c.dataset.date)');
  assert.ok(dates.length <= 4 || (await evaluate('S.dlMore')), 'four, then Show more');
  assert.deepEqual(dates, [...dates].sort()); assert.equal(new Set(dates).size, dates.length);
  for (const gone of ['cal-strip', 'Upcoming dates', 'Delivery schedule']) assert.ok(!(await evaluate(`document.getElementById("app").innerHTML.includes(${JSON.stringify(gone)})`)), gone);
  const part = `.part[data-o="${placed.id}"]`;
  await until('!!' + q(part + ' [data-a="cancelorder"]'), 'Cancel on the new order');
  assert.match(await text(part), /Change by [A-Z][a-z]{2}, \d{1,2}:\d{2} [ap]m/);
  await both('03-deliveries', part);
  await tap(part + ' [data-a="cancelorder"]'); await until('!!' + q('[data-a="confirmcancel"]'));
  assert.equal(await text('dialog p'), 'Cancel this order?');
  await tap('[data-a="confirmcancel"]');
  await until(`S.orders.find(o=>o.id===${placed.id})?.status==="cancelled"`, 'cancelled on DEV'); await supaSettle();
  assert.ok(!(await evaluate('!!' + q(part))), 'its card is gone');
  assert.equal(await evaluate(`payText(S.orders.find(o=>o.id===${placed.id}))`), 'No payment due');
  console.log('Cancelled ' + placed.ref + ' in the app');

  // Terms with DEV's own switches
  await evaluate(`nav.open({k:'sub',s:'terms'})`); await until('!!' + q('.sec')); await supaSettle();
  const terms = await text(), wallet = await evaluate('walletOn()'), online = await evaluate("S.cat.pay_mode!=='off'");
  console.log(`Terms on DEV (wallet ${wallet ? 'on' : 'off'}, online ${online ? 'on' : 'off'}): ` + terms.split('Payments')[1].split('Fresh Paneer')[0].trim());
  if (!wallet && !online) assert.match(terms, /Payments Pay after delivery, by UPI or cash\. /);
  await both('04-terms', '.card');
  assert.deepEqual(errors, [], 'no console errors');
  console.log('PASS DEV: Home line, one list, cancel an unpaid order, terms, 360 and 1280 px, no console errors');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
