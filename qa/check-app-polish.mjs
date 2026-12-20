// App polish screenshots at 360 px. Run with Node 22.13+ and desktop Chrome: node qa/check-app-polish.mjs
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-polish-'));
const out = fileURLToPath(new URL('./app-polish/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'local', DB: path.join(work, 'polish.db'), NODE_ENV: 'test', ADMIN_KEY: 'local-browser-fixture',
  MSG91_AUTH_KEY: '', RAZORPAY_KEY_ID: '', WHATSAPP_TOKEN: '' });
const { start } = await import('../server.js');
const server = await start({ host: '127.0.0.1', port: 0 });
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = path.join(work, 'profile');
const chrome = spawn(process.env.CHROME_PATH || path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-extensions', '--no-first-run', '--no-proxy-server',
    '--disable-background-networking', '--host-resolver-rules=MAP fonts.googleapis.com ~NOTFOUND, MAP fonts.gstatic.com ~NOTFOUND',
    '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(fn, label) {
  let last;
  for (let i = 0; i < 110; i++) {
    try { const value = await fn(); if (value) return value; } catch (e) { last = e; }
    await sleep(100);
  }
  throw Error('Timed out waiting for ' + label + (last ? ' (' + last.message + ')' : ''));
}
let socket, token;
const errors = [];
async function api(route, body, method, owner = false) {
  const res = await fetch(origin + '/api' + route, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(owner ? { 'x-admin-key': process.env.ADMIN_KEY } : { authorization: 'Bearer ' + (token || '') }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json(); assert.ok(res.ok, JSON.stringify(data)); return data;
}
try {
  // A customer with one delivered order and one weekly plan.
  const phone = '9876508888', { dev_code } = await api('/otp', { phone });
  ({ token } = await api('/login', { phone, code: dev_code, name: 'Priya' }));
  await api('/me', { community_id: 1, flat: 'B-204' }, 'PUT');
  const slots = await api('/slots?community_id=1');
  assert.ok(slots.length >= 2, 'needs open delivery days');
  const order = await api('/orders', { date: slots[0].date, items: [{ variant_id: 1, qty: 2 }], pay: 'cod' });
  await api('/admin/orders/' + order.id, { delivered: true }, 'POST', true);
  await api('/subs', { date: slots[0].date, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'cod' });

  const debug = await wait(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], 'Chrome startup');
  const target = await (await fetch('http://127.0.0.1:' + debug + '/json/new?about:blank', { method: 'PUT' })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(ok => socket.onopen = ok);
  let id = 0; const calls = new Map(), apiRequests = new Set();
  socket.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { const [ok, no] = calls.get(m.id); calls.delete(m.id); m.error ? no(Error(m.error.message)) : ok(m.result); }
    else if (m.method === 'Network.requestWillBeSent' && m.params.request.url.startsWith(origin + '/api/')) apiRequests.add(m.params.requestId);
    else if (['Network.loadingFinished', 'Network.loadingFailed'].includes(m.method)) apiRequests.delete(m.params.requestId);
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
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
  const text = () => evaluate('document.body.innerText');
  async function shot(name, selector, block = 'center') {
    await settle(); await evaluate('document.getElementById("toast").style.display="none"');
    await evaluate(selector ? q(selector) + '.scrollIntoView({block:' + JSON.stringify(block) + '})' : 'scrollTo(0,0)');
    await sleep(150); assert.ok(await evaluate('innerWidth===360 && document.documentElement.scrollWidth===360'), name + ': no sideways scrolling');
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64')); console.log('Captured ' + name);
  }
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });

  // 1. Signed out: pick an apartment, see its next delivery day without signing in.
  await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('#gcomm'));
  assert.ok((await text()).includes('Which apartment are you in?'));
  await evaluate(`(()=>{const s=${q('#gcomm')};s.value="1";s.dispatchEvent(new Event("change",{bubbles:true}))})()`);
  await until('localStorage.nv_comm==="1" && Array.isArray(S.guestSlots) && S.guestSlots.length>0');
  assert.ok((await text()).includes('Next delivery'));
  await shot('01-home-signed-out-apartment-picker');

  // 2. Signed in with a plan: the Delivery schedule (no separate plan bar), and Order again for the delivered order.
  await evaluate('localStorage.nv_token=' + JSON.stringify(token)); await cdp('Page.reload');
  await until('typeof S!=="undefined" && S.me?.flat==="B-204" && S.subs.length===1');
  await until('!!' + q('[data-a="againcart"]') + ' && !!' + q('[data-a="caltoggle"]')); await evaluate('S.calOpen=true;render()');
  await until('!!' + q('.cal-card [data-a="tab"][data-t="deliveries"]'));
  assert.equal(await evaluate('!!' + q('.subpromo')), false, 'no plan bar and no Every Week card with a plan');
  // the day under the calendar: date and status, then the items and total; a single item shows in full at 360 px
  assert.match(await evaluate(q('.cal-day .cl1') + '.textContent'), /^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} · Upcoming$/);
  const planOnly = await evaluate('Object.values(calDays()).filter(d=>d.plan.length&&!d.orders.length).map(d=>d.date).sort()[0]');
  await evaluate(`S.cal={sel:${JSON.stringify(planOnly)},week:null};render()`);
  assert.match(await evaluate(q('.cal-day .cl2') + '.textContent'), /^\d × Fresh Paneer 200 g · ₹[\d,]+$/);
  assert.equal(await evaluate(`(()=>{const c=${q('.cal-day .ci')};return c.scrollWidth<=c.clientWidth})()`), true, 'not cut short');
  await evaluate('S.cal=null;S.calOpen=false;render()'); // back to the short card (as on each launch) for the screenshot
  await shot('02-home-signed-in-order-again');
  await tap('[data-a="againcart"]'); await until('S.cart[1]===2 && !document.querySelector("dialog")'); // empty cart: filled in one tap
  // cart not empty: ask first, replace or add
  await tap('[data-a="againcart"]'); await until('!!' + q('dialog[open] [data-a="againreplace"]'));
  assert.equal(await evaluate(q('#confirm-title') + '.textContent'), 'Replace your cart or add to it?');
  await shot('02b-order-again-replace-or-add');
  await tap('dialog [data-a="againadd"]'); await until('S.cart[1]===4 && !document.querySelector("dialog") && !S.confirmOrder');
  await evaluate('S.cart={2:1};saveCart();render()');
  await tap('[data-a="againcart"]'); await tap('dialog [data-a="againreplace"]');
  await until('JSON.stringify(S.cart)===\'{"1":2}\' && !document.querySelector("dialog")');
  await tap('[data-a="againcart"]'); await tap('dialog [data-a="keeporder"]');
  await until('JSON.stringify(S.cart)===\'{"1":2}\' && !document.querySelector("dialog")'); // Keep my cart changes nothing
  await evaluate('S.cart={};saveCart();render()');

  // 3–6. Deliveries, the plan strip, Manage (pause options), paused strip.
  await tap('[data-a="tab"][data-t="deliveries"]'); await until('!!' + q('.plan-card'));
  assert.equal(await evaluate('document.querySelector("nav.bottom-nav .on span").textContent'), 'Deliveries');
  assert.ok(!/every 2 weeks|every 4 weeks|subscri/i.test(await text()), 'no old plan words on Deliveries');
  await shot('03-every-week-page');
  await shot('04-plan-card-skip-pause', '.plan-card');
  // the plan's real delivery days that can still be changed, as the sheet should word them ("Sat 12 Dec")
  const days = await evaluate('S.subs[0].upcoming.filter(u=>!u.locked).map(u=>DS(u.date))');
  await tap('.plan-card [data-a="manage"]'); await until('!!' + q('dialog[open] [data-w="resume"]'));
  await tap('dialog.manage [data-a="managebreak"]'); await until(q('#manage-break') + '.hidden===false'); // under "Pause or cancel weekly plan"
  const sheet = await evaluate(q('dialog[open]') + '.innerText');
  assert.ok(!/1 week|4 weeks/.test(sheet), 'no week-based options');
  assert.ok(sheet.includes(`Pause 2 deliveries\n${days[0]} and ${days[1]} · Back on ${days[2]}`), sheet);
  assert.ok(sheet.includes(`Pause 3 deliveries\n${days[0]} to ${days[2]} · Back on ${days[3]}`), sheet);
  assert.ok(sheet.includes('Until I resume\nNo deliveries until you tap Resume'), sheet);
  assert.match(days[0], /^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}$/);
  await shot('05-pause-sheet');
  await tap('dialog [data-w="resume"]'); await until('S.subs[0]?.paused_open===true && !!' + q('.plan-card [data-a="resume"]'));
  assert.equal(await evaluate(q('.plan-card .plan-when b') + '.textContent'), 'Paused until you resume');
  assert.equal(await evaluate('document.querySelectorAll(".card [data-a=resume]").length'), 1);
  await shot('06-paused-card-until-resume', '.plan-card');
  await tap('.plan-card [data-a="resume"]'); await until('S.subs[0]?.paused===false && !!' + q('.plan-card [data-a="manage"]'));
  await tap('.plan-card [data-a="manage"]'); await tap('dialog.manage [data-a="managebreak"]'); await tap('dialog [data-w="d2"]'); await until('S.subs[0]?.paused===true && !S.subs[0].paused_open');
  assert.equal(await evaluate(q('.plan-card .plan-when b') + '.textContent'), `Paused · Back on ${days[2]}`);
  assert.equal(await evaluate('S.subs[0].upcoming.filter(u=>u.paused).length'), 2);
  await shot('06b-paused-card-2-deliveries', '.plan-card');
  await tap('.plan-card [data-a="resume"]'); await until('S.subs[0]?.paused===false && !!' + q('.plan-card [data-a="manage"]'));
  await tap('.plan-card [data-a="manage"]'); await tap('dialog.manage [data-a="managebreak"]'); await tap('dialog [data-w="d3"]'); await until('S.subs[0]?.paused===true');
  assert.equal(await evaluate(q('.plan-card .plan-when b') + '.textContent'), `Paused · Back on ${days[3]}`);
  assert.equal(await evaluate('S.subs[0].upcoming.filter(u=>u.paused).length'), 3);
  await shot('06d-paused-card-3-deliveries', '.plan-card');
  await tap('.plan-card [data-a="resume"]'); await until('S.subs[0]?.paused===false');
  await tap('.next-card [data-a="skip"][data-d]'); await until('S.subs[0].upcoming.some(u=>u.skipped)');
  await shot('06c-after-skip-next-delivery', '.dl-page');

  // 7. Product page: calm badges, shelf life, no nutrition table, live cutoff wording.
  await tap('[data-a="tab"][data-t="shop"]'); await tap('button.pimg[data-kind="paneer"]'); await until('!!' + q('.calm-badges'));
  const product = await text();
  assert.ok(product.includes('Best within 7 days from date of packing. Store at 2-4°C.'));
  assert.ok(product.includes('Order or change by 6:00 pm the day before delivery.'));
  assert.ok(!/NATURAL|Nutrition|23 ?g|6:00 PM|next delivery morning/.test(product));
  await shot('07-product-page', '.calm-badges');
  await shot('07b-product-page-how-it-is-made', 'h3', 'start');
  await tap('[data-a="closeproduct"]');
  await tap('button.pimg[data-kind="ghee"]'); await until('!!' + q('.calm-badges'));
  const ghee = await text();
  assert.ok(ghee.includes('Made from cow milk') && ghee.includes('Small batches') && ghee.includes('No preservatives') && !ghee.includes('No added water') && ghee.includes('Best within 6 months'));
  assert.ok(!/Rich aroma|granular texture|lemon/i.test(ghee));
  await shot('07c-product-page-ghee', '.calm-badges');
  await tap('[data-a="closeproduct"]');

  // 8. Past deliveries: the delivered order with Rate and Order again, and no Invoice.
  await tap('[data-a="tab"][data-t="deliveries"]'); await tap('[data-a="goto"][data-s="past"]');
  await until('S.sub==="past" && !!' + q('.orders-page [data-a="reorder"]'));
  assert.ok(/Rate/.test(await text()) && !/Invoice/.test(await text()));
  await shot('08-orders-empty');
  await evaluate('history.back()'); await until('S.sub===null');

  // 9. Edit profile, and notification preferences.
  await tap('[data-a="tab"][data-t="account"]'); await tap('.vp[data-s="profile"]'); await until('!!' + q('#pname'));
  const prof = await text();
  assert.ok(prof.includes('Name *') && prof.includes('Email (optional)') && !/Gender/.test(prof));
  await shot('09-edit-profile');
  await evaluate('history.back()'); await tap('[data-s="notifications"]'); await until('!!' + q('.always'));
  await shot('10-notification-preferences');
  assert.deepEqual(errors, []);
  console.log('PASS app polish screens');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
