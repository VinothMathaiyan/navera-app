// Delivery-day requests and plans on a stopped weekday, at 360 px. Run with Node 22.13+ and desktop Chrome: node qa/check-delivery-day-requests.mjs
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-dayreq-'));
const out = fileURLToPath(new URL('./delivery-day-requests/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'local', DB: path.join(work, 'dayreq.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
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
    if (await evaluate('innerWidth===360 && document.documentElement.scrollWidth===360')) return;
    const wide = await evaluate('[...document.querySelectorAll("#app *")].filter(e=>e.getBoundingClientRect().right>360.5).slice(0,6).map(e=>e.tagName+"."+e.className)');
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
  const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
  const dow = d => new Date(d).getUTCDay();
  const DSx = d => evaluate(`DS(${JSON.stringify(d)})`), DLx = d => evaluate(`DL(${JSON.stringify(d)})`);
  const slots = await api('/slots?community_id=1'), first = slots[0].date, week2 = addDays(first, 7);
  assert.ok(slots.some(s => s.date === week2), 'the plan weekday comes again within the open slots');
  const tabTo = async t => { await tap(`nav.bottom-nav [data-t="${t}"]`); await until(`S.tab==="${t}" && !topScreen() && !NAV.busy`); await settle(); };
  const cartOf = async cart => { await evaluate(`S.cart=${JSON.stringify(cart)};saveCart();render()`); };
  const openCheckout = async () => { await tap('header [data-a="open"]'); await until('topScreen()?.k==="co" && !!' + q('.ctabar .btn')); await settle(); };

  // ---------- The Back sweep ----------
  // What is on screen, from the app's own state. Back must always change it (never a dead press) and must return to
  // exactly what was there when the screen or sheet was opened. The page must stay on the app (never leave it).
  const sig = () => evaluate(`JSON.stringify({d:history.state?.d, top:topScreen()?.k||'root', tab:S.tab, sub:S.sub, prod:S.prodInfo||null, manage:S.manage||null, later:S.later,
    detail:S.detail, invoice:S.invoice, review:S.review?.order_id||null, confirm:S.confirmOrder?.kind||null, plan:!!S.confirmPlan, flow:!!S.wallet?.flow,
    topup:!!S.wallet?.topup, login:S.loginOpen, dayreq:!!S.dayReq, dialog:!!document.querySelector('dialog[open]'), h:(document.querySelector('h1,h2')?.textContent||'').trim()})`);
  const onApp = async () => assert.equal(await evaluate('location.origin + (typeof S)'), origin + 'object', 'still in the app');
  let presses = 0;
  async function pressBack(label, button) { // button: an in-app Back/close control; otherwise the phone's Back
    const before = await sig(), d = JSON.parse(before).d;
    assert.ok(d > 0, label + ': Back pressed with nothing open');
    if (button) await tap(button); else await evaluate('history.back()');
    await until(`history.state?.d===${d - 1} && !NAV.busy`); await settle(); await onApp();
    const after = await sig(); presses++;
    assert.notEqual(after, before, label + ': dead Back press');
    return after;
  }
  // open with `open`, then press Back `n` times (phone Back, or the given buttons); it must land back where it started
  async function sweep(label, open, n = 1, buttons = []) {
    const start = await sig();
    await open(); await settle();
    assert.notEqual(await sig(), start, label + ': did not open');
    for (let i = 0; i < n; i++) await pressBack(label + ' #' + (i + 1), buttons[i]);
    assert.equal(await sig(), start, label + ': Back did not return to where it was opened');
  }
  // requests cut off by a reload never report finishing: forget them once the new page is up
  const reload = async () => { await cdp('Page.reload'); await until('typeof S!=="undefined" && !!S.me && !S.loading && !NAV.busy && !!' + q('.pcard')); await sleep(500); apiRequests.clear(); await settle(); };
  const dbl = selector => evaluate(`(()=>{const e=${q(selector)};e.click();e.click();})()`); // two taps in the same instant

  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const THANKS = 'Thanks. For now we deliver on the days above. Our team may reach out on WhatsApp.';
  const requests = async phone => (await api('/admin/day-requests', undefined, 'GET', true)).filter(r => r.phone === phone);

  // A customer with a weekly plan on the first delivery day, the week after skipped.
  await signIn('9876532001', 'Kavya');
  const plan = await api('/subs', { date: first, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'cod' });
  await api(`/subs/${plan.id}/skip`, { date: week2 });
  await evaluate('refresh().then(render)'); await settle();

  // 1 and 2. Checkout shows only the apartment's delivery days, and under them "None of these days work?"
  await cartOf({ 3: 1 }); await openCheckout();
  const offered = await evaluate(`[...document.querySelectorAll('[data-a="date"]')].map(b=>b.dataset.d)`);
  assert.ok(offered.length && offered.every(d => slots.some(s => s.date === d)), 'only real delivery days: ' + offered);
  assert.equal(await text('.dayreq-link'), 'None of these days work?');
  // the sheet closes with the phone's Back, its close button and Cancel, back to checkout each time
  await sweep('checkout > None of these days work?', () => tap('[data-a="dayreq"]'));
  await sweep('checkout > request sheet, close button', () => tap('[data-a="dayreq"]'), 1, ['.sheet-x[data-a="closedayreq"]']);
  await sweep('checkout > request sheet, Cancel', () => tap('[data-a="dayreq"]'), 1, ['.btn.ghost[data-a="closedayreq"]']);
  await tap('[data-a="dayreq"]'); await until('!!' + q('dialog.dayreq[open]'));
  assert.ok(await evaluate(q('[data-a="senddayreq"]') + '.disabled'), 'Send waits for a day');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-a="drday"]')].map(b=>b.textContent)`), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  await tap('[data-a="drday"][data-day="3"]');
  await evaluate(`(()=>{const t=${q('#dr-note')};t.focus();t.value=${JSON.stringify('Wednesday mornings please, we are out on weekends. '.repeat(5))};t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  assert.equal(await text('#dr-count'), '200/200', 'note capped at 200 characters');
  await evaluate(`(()=>{const t=${q('#dr-note')};t.value='Wednesday mornings please';t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await shot('01-request-sheet', 'dialog.dayreq', 'end');
  const d0 = await evaluate('history.state.d');
  await dbl('[data-a="senddayreq"]'); // a double tap sends once and closes the sheet once
  await until(`!S.dayReq && !NAV.busy && history.state.d===${d0 - 1} && !!` + q('.dayreq-thanks')); await sleep(300); await settle();
  assert.equal(await evaluate('[history.state.d, topScreen()?.k].join()'), `${d0 - 1},co`, 'back on checkout');
  assert.equal(await text('.dayreq-thanks'), THANKS);
  let reqs = await requests('9876532001');
  assert.equal(reqs.length, 1, 'saved once'); assert.deepEqual([reqs[0].day, reqs[0].note, reqs[0].reason, reqs[0].community], [3, 'Wednesday mornings please', 'asked', 'Casagrand Irene']);
  // the request never blocks the order: a real day is still picked and the order goes through
  assert.ok(!(await evaluate(q('.ctabar .btn') + '.disabled')), 'the order can still be placed');
  await shot('02-thank-you-line', '.dayreq-thanks');
  const onceDay = offered.find(d => dow(d) !== dow(first)); // a day that keeps delivering after step 3
  await tap(`[data-a="date"][data-d="${onceDay}"]`); await until(`S.co.date===${JSON.stringify(onceDay)}`);
  await tap('.ctabar .btn'); await until('!!S.done && topScreen()?.k==="done"');
  await tap('[data-a="donego"]'); await until('!topScreen() && !NAV.busy'); await settle();
  console.log('1-2. Checkout: only delivery days, request saved once (Wednesday + note), thank-you line, order still placed');

  // 3. The apartment stops the plan's weekday: the plan moves to its next delivery day, the skipped week stays skipped,
  // Deliveries says so with Change day, and the team gets a "day stopped" request.
  const planDay = dow(first), keep = [6, 0, 1].filter(d => d !== planDay);
  const onceOrder = await api('/orders', { date: week2, items: [{ variant_id: 3, qty: 1 }], pay: 'cod' }); // one-time, on the day that stops
  await api('/admin/communities/1', { days: keep.join(','), active: 1 }, 'PUT', true);
  const onceAfter = (await api('/orders')).find(o => o.id === onceOrder.id);
  assert.deepEqual([onceAfter.date, onceAfter.status], [week2, 'placed'], 'the one-time order is not moved or cancelled');
  const newFirst = (await api('/slots?community_id=1'))[0].date;
  const moved = (await api('/subs'))[0];
  assert.equal(moved.start_date, newFirst); assert.equal(moved.moved_from, planDay); assert.equal(moved.day_closed, false);
  assert.equal(moved.upcoming.filter(u => u.skipped).length, 1, 'the skipped week stays skipped');
  assert.equal(dow(moved.upcoming.find(u => u.skipped).date), dow(newFirst));
  assert.ok(moved.upcoming.every(u => keep.includes(dow(u.date))), 'every delivery is on a real delivery day');
  reqs = await requests('9876532001');
  assert.deepEqual(reqs.filter(r => r.reason === 'day stopped').map(r => r.day), [planDay], 'one follow-up request for the team');
  assert.deepEqual(reqs.filter(r => r.reason === 'one-time order on stopped day').map(r => [r.order_id, r.day]), [[onceOrder.id, planDay]], 'a row for the one-time order');
  await reload(); // a fresh visit: the thank-you line from checkout is gone
  await tabTo('deliveries');
  assert.equal(await text('.dnotice.moved p'), `${DAYS[planDay]} deliveries have stopped for your apartment. Your next delivery is ${await DLx(moved.next_delivery)}.`);
  assert.equal(await evaluate(`document.querySelector('.next-card h2')?.textContent`), await DLx(moved.next_delivery), 'the next delivery card shows the new day');
  await shot('03-deliveries-notice');
  await tap('.dnotice.moved [data-a="changeday"]'); await until('!!' + q('.dnotice.moved [data-a="planday"]'));
  const chips = await evaluate(`[...document.querySelectorAll('.dnotice.moved [data-a="planday"]')].map(b=>b.textContent+(b.classList.contains('on')?'*':''))`);
  assert.deepEqual(chips.map(c => c.replace('*', '')).sort(), keep.map(d => DAYS[d] + 's').sort(), 'only the days the apartment delivers on');
  assert.ok(chips.includes(DAYS[dow(newFirst)] + 's*'), 'the plan day is marked');
  assert.equal(await text('.dnotice.moved .dayreq-link'), 'None of these days work?');
  await shot('04-change-day');
  await sweep('Deliveries > Change day > None of these days work?', () => tap('.dnotice.moved [data-a="dayreq"]'));
  await tap('.dnotice.moved [data-a="dayreq"]'); await until('!!' + q('dialog.dayreq[open]'));
  await tap('[data-a="drday"][data-day="5"]'); await tap('[data-a="senddayreq"]');
  await until('!S.dayReq && !NAV.busy && !!' + q('.dnotice.moved .dayreq-thanks')); await settle();
  assert.equal(await text('.dnotice.moved .dayreq-thanks'), THANKS);
  await shot('05-deliveries-thank-you');
  // picking a day: the plan moves there, the notice goes
  const other = keep.find(d => d !== dow(newFirst));
  await tap(`.dnotice.moved [data-a="planday"][data-day="${other}"]`);
  await until('!' + q('.dnotice.moved') + ' && S.subs[0] && new Date(S.subs[0].start_date).getUTCDay()===' + other); await settle();
  assert.equal(dow((await api('/subs'))[0].start_date), other);
  console.log('3. ' + DAYS[planDay] + ' stopped: plan moved to ' + newFirst + ', skip kept, notice + Change day, follow-up saved; changed to ' + DAYS[other] + 's');

  // 4. Owner: Day requests lists customer, phone, apartment, preferred day, note, reason and date, with WhatsApp per row.
  await cdp('Page.navigate', { url: origin + '/admin.html' });
  await until('typeof S!=="undefined"');
  await evaluate(`localStorage.nv_admin=${JSON.stringify(process.env.ADMIN_KEY)}`); await cdp('Page.reload');
  await until('!!' + q('[data-t="dayreqs"]')); await tap('[data-t="dayreqs"]'); await until('!!' + q('.dayreq-row'));
  const rows = await evaluate(`[...document.querySelectorAll('.dayreq-row')].map(r=>({t:r.innerText.replace(/\\s+/g,' ').trim(), wa:r.querySelector('a.btn').href}))`);
  assert.equal(rows.length, 4);
  assert.ok(rows.every(r => r.wa.startsWith('https://wa.me/919876532001?text=')), 'a WhatsApp link per row');
  assert.ok(rows.some(r => r.t.includes('Kavya') && r.t.includes('Asked') && r.t.includes('+91 9876532001') && r.t.includes('Casagrand Irene') && r.t.includes('Prefers Wednesday: Wednesday mornings please')), JSON.stringify(rows));
  assert.ok(rows.some(r => r.t.includes('Day stopped') && r.t.includes(DAYS[planDay] + ' stopped; plan moved')), JSON.stringify(rows));
  assert.ok(rows.some(r => r.t.includes('One-time order on stopped day') && r.t.includes(`${DAYS[planDay]} stopped; one-time order #${onceOrder.id} not moved`)), JSON.stringify(rows));
  await shot('06-owner-day-requests', '.dayreq-row', 'start');
  await api('/admin/communities/1', { days: '6,0,1' }, 'PUT', true);
  console.log('4. Owner page lists the 4 requests (asked twice, day stopped, one-time order #' + onceOrder.id + ') with a WhatsApp link each');

  // 5. The customer moves to an apartment that does not deliver on the plan's weekday: the plan moves and the notice says so.
  await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat');
  await signIn('9876532002', 'Latha');
  const lPlan = await api('/subs', { date: first, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'cod' });
  await api('/admin/communities/2', { days: keep.join(',') }, 'PUT', true);
  await api('/me', { community_id: 2 }, 'PUT');
  const lMoved = (await api('/subs')).find(x => x.id === lPlan.id);
  assert.equal(lMoved.moved_reason, 'apartment'); assert.ok(keep.includes(dow(lMoved.start_date)));
  await reload(); await tabTo('deliveries');
  const apt = await evaluate('commName()');
  assert.ok(apt && apt !== 'Casagrand Irene', 'shows the new apartment: ' + apt);
  assert.equal(await text('.dnotice.moved p'), `${DAYS[planDay]} isn't a delivery day for ${apt}. Your next delivery is ${await DLx(lMoved.next_delivery)}.`);
  assert.ok(await evaluate('!!' + q('.dnotice.moved [data-a="changeday"]')), 'Change day is offered');
  await shot('07-changed-apartment-notice');
  assert.deepEqual((await requests('9876532002')).map(r => r.reason), ['changed apartment']);
  // (review finding 5) Change day offers every weekday the apartment delivers on, not only the next 4 open dates
  const six = [0, 1, 2, 3, 4, 5].filter(d => d !== planDay || keep.includes(d)).slice(0, 6);
  await api('/admin/communities/2', { days: six.join(',') }, 'PUT', true);
  await reload(); await tabTo('deliveries');
  await tap('.dnotice.moved [data-a="changeday"]'); await until('!!' + q('.dnotice.moved [data-a="planday"]'));
  const all = await evaluate(`[...document.querySelectorAll('.dnotice.moved [data-a="planday"]')].map(b=>+b.dataset.day)`);
  assert.deepEqual([...all].sort(), [...six].sort(), 'all ' + six.length + ' delivery weekdays');
  assert.ok(six.length > 4 && (await api('/slots?community_id=2')).length === 4, 'more weekdays than open dates listed');
  // (review finding 6) logging out clears the thank-you line and the open Change day for the next person on this phone
  await tap('.dnotice.moved [data-a="dayreq"]'); await until('!!' + q('dialog.dayreq[open]'));
  await tap('[data-a="drday"][data-day="2"]'); await tap('[data-a="senddayreq"]'); await until('S.dayReqSent && !S.dayReq && !NAV.busy');
  await evaluate('logout()'); await until('!S.me && !NAV.busy');
  assert.deepEqual(await evaluate('[S.dayReqSent, S.changeDay]'), [false, null]);
  await api('/admin/communities/2', { days: '6,0,1' }, 'PUT', true);
  console.log('5. Changed apartment: "' + DAYS[planDay] + " isn't a delivery day for " + apt + '", plan moved, request saved; Change day offers all ' + six.length + ' weekdays; logout clears the thank-you line');

  assert.deepEqual(errors, []);
  console.log('PASS delivery day requests (' + presses + ' Back presses)');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
