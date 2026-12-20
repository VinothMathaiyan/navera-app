// Collapsed Home schedule and weekly dates, and one line per item on a day. Local mode, 360 px screenshots.
// Run with Node 22.13+ and desktop Chrome: node qa/check-collapse-sections.mjs
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-col-'));
const out = fileURLToPath(new URL('./collapse-sections/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'local', DB: path.join(work, 'col.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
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
  async function signIn(phone, name) { // a fresh customer in community 1 (Sat, Sun, Mon), signed in on this tab
    const { dev_code } = await api('/otp', { phone });
    ({ token } = await api('/login', { phone, code: dev_code, name }));
    await api('/me', { community_id: 1, flat: 'D-' + phone.slice(-3) }, 'PUT');
    await evaluate('sessionStorage.clear();localStorage.removeItem("nv_cart");localStorage.nv_token=' + JSON.stringify(token)); await cdp('Page.reload');
    await until(`typeof S!=="undefined" && S.me?.phone==="${phone}" && !S.loading && !!` + q('.pcard'));
  }
  const reload = async () => { await evaluate('refresh().then(render)'); await settle(); };
  const deliveries = async () => { await tap('nav.bottom-nav [data-t="deliveries"]'); await until('S.tab==="deliveries" && !!' + q('.dl-page')); await settle(); };
  const addToCart = async id => { await tap('nav.bottom-nav [data-t="shop"]'); await tap(`.pcard [data-a="qty"][data-id="${id}"]`); };
  const checkout = async () => { await tap('header [data-a="open"]'); await until('S.sheet && !!' + q('.ctabar .btn')); await settle(); };
  const badge = () => evaluate(`document.querySelector('nav.bottom-nav [data-t="wallet"] .tab-badge')?.textContent ?? null`);
  const walletLabel = () => evaluate(`document.querySelector('nav.bottom-nav [data-t="wallet"]').getAttribute('aria-label')`);
  const DSx = d => evaluate(`DS(${JSON.stringify(d)})`);
  const slots = await api('/slots?community_id=1'), sat = slots[0].date;
  const weekday = new Date(sat).toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' });
  const add = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
  const IST = () => new Date(clock.now() + 330 * 60e3).toISOString().slice(0, 10);
  const pcardTop = () => evaluate(`Math.round(${q('.pcard')}.getBoundingClientRect().top + scrollY)`);
  const calToggle = () => evaluate(`(()=>{const b=${q('[data-a="caltoggle"]')};return b && [b.textContent.trim(), b.getAttribute('aria-expanded')].join('|')})()`);
  const datesToggle = () => evaluate(`(()=>{const b=${q('.plan-card [data-a="datestoggle"]')};return b && [b.textContent.trim(), b.getAttribute('aria-expanded')].join('|')})()`);

  // 1. Home: a weekly plan and two one-time ghee orders on the same Saturday
  await signIn('9876540001', 'Kavin');
  const plan = await api('/subs', { date: sat, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'cod' });
  const g1 = await api('/orders', { date: sat, items: [{ variant_id: 3, qty: 1 }], pay: 'cod', client_ref: 'col-g1' });
  const g2 = await api('/orders', { date: sat, items: [{ variant_id: 3, qty: 1 }], pay: 'cod', client_ref: 'col-g2' });
  await reload(); await until('!!' + q('.cal-card'));
  const total = (await api('/orders')).filter(o => [g1.id, g2.id].includes(o.id)).reduce((t, o) => t + o.total, 0) + await evaluate('S.subs[0].per_delivery');
  const inr = n => '₹' + n.toLocaleString('en-IN');
  // collapsed by default: one short card, no calendar
  assert.equal(await evaluate('!!' + q('.cal-strip')), false, 'no calendar until View schedule');
  assert.equal(await calToggle(), 'View schedule|false');
  const cutoff = await text('.cal-card .cal-cut');
  assert.match(cutoff, /^Order or change by [A-Z][a-z]{2}, \d{1,2}:\d\d [ap]m$/); // the deadline of the delivery shown (round 3)
  assert.equal(await text('.cal-card .cal-next'), `Next delivery: ${await DSx(sat)} · 3 items · ${inr(total)}`);
  assert.equal(await evaluate(`[...${q('.cal-card')}.children].filter(e=>!e.classList.contains('sr-only')).map(e=>e.className).join()`), 'cal-next,cal-cut,cal-toggle', 'nothing else in the card');
  const closedTop = await pcardTop();
  assert.ok(closedTop < 800, 'the first product starts on the first screen: ' + closedTop);
  await shot('01-home-schedule-collapsed', null);

  // 2. View schedule: the week calendar opens in place; the day line adds identical items together
  await tap('[data-a="caltoggle"]'); await until('!!' + q('.cal-strip'));
  assert.equal(await calToggle(), 'Hide schedule|true');
  assert.equal(await evaluate('document.activeElement?.dataset.a'), 'caltoggle', 'focus stays on the toggle');
  const items = await text('.cal-day .cl2 .ci');
  assert.equal(items, '2 × Ghee 250 ml, 1 × Fresh Paneer 200 g', 'two ghee orders read as 2 × Ghee 250 ml');
  assert.ok((await pcardTop()) > closedTop + 150, 'collapsed, the products sit higher');
  await shot('02-home-schedule-open', '.cal-card');
  console.log(`Home: collapsed (products at ${closedTop}px), opens to the week; day line "${items}"`);

  // 3. Remembered while the app is open; collapsed again on the next launch
  await deliveries(); await tap('nav.bottom-nav [data-t="shop"]'); await until('S.tab==="shop" && !!' + q('.cal-card')); await settle();
  assert.equal(await calToggle(), 'Hide schedule|true', 'still open after switching tabs');
  await cdp('Page.reload'); await until('S.me?.phone==="9876540001" && !S.loading && !!' + q('.cal-card'));
  assert.equal(await calToggle(), 'View schedule|false', 'collapsed again on launch');
  console.log('Home: open state kept across tabs, collapsed on relaunch');

  // 4. Deliveries: Your weekly plan's dates start as one row; Skip and Undo work once opened
  await deliveries();
  const n = +(await datesToggle()).match(/^Upcoming dates \((\d)\)\|false$/)?.[1];
  assert.ok(n > 0, 'one row: Upcoming dates (n)');
  assert.equal(await evaluate('!!' + q('.plan-card .cal')), false, 'dates hidden until tapped');
  assert.ok(await evaluate('!!' + q('.next-card [data-a="skip"]')), 'the Next delivery card is unchanged');
  await shot('03-deliveries-dates-collapsed', '.plan-card');
  await tap('.plan-card [data-a="datestoggle"]'); await until('!!' + q('.plan-card .cal'));
  assert.equal(await datesToggle(), `Upcoming dates (${n})|true`);
  assert.equal(await evaluate('document.querySelectorAll(".plan-card .cal .line").length'), n, 'the count matches the dates listed');
  assert.equal(await evaluate('document.activeElement?.dataset.a'), 'datestoggle', 'focus stays on the toggle');
  const d1 = await evaluate(q('.plan-card .line [data-a="skip"]') + '.dataset.d');
  await tap('.plan-card .line [data-a="skip"]'); await until(`S.subs[0].upcoming.some(u=>u.date===${JSON.stringify(d1)} && u.skipped)`); await settle();
  assert.equal(await datesToggle(), `Upcoming dates (${n}) · 1 skipped|true`, 'still open after Skip, counting it');
  await shot('04-deliveries-dates-open-skipped', '.plan-card');
  await tap(`.plan-card [data-a="skip"][data-d="${d1}"][data-u="1"]`); await until(`S.subs[0].upcoming.some(u=>u.date===${JSON.stringify(d1)} && !u.skipped)`); await settle();
  assert.equal(await datesToggle(), `Upcoming dates (${n})|true`, 'Undo');
  await tap('nav.bottom-nav [data-t="shop"]'); await until('S.tab==="shop"'); await deliveries();
  assert.equal(await datesToggle(), `Upcoming dates (${n})|true`, 'still open after switching tabs');
  await tap('.plan-card [data-a="datestoggle"]'); await until('!' + q('.plan-card .cal'));
  console.log(`Deliveries: Upcoming dates (${n}) opens in place; Skip shows "· 1 skipped"; Undo`);

  // 5. A pause within the listed dates reads " · paused"
  const days = Math.round((Date.parse(add(sat, 8)) - Date.parse(IST())) / 864e5);
  await api(`/subs/${plan.id}`, { action: 'pause', days }, 'PATCH'); await reload();
  assert.match(await datesToggle(), /^Upcoming dates \(\d\) · paused\|false$/);
  console.log('Deliveries: paused plan row: ' + (await datesToggle()).split('|')[0]);

  // 6. Nothing upcoming: "No delivery planned" and the cutoff line
  await signIn('9876540002', 'Malar');
  const past = await api('/orders', { date: sat, items: [{ variant_id: 1, qty: 1 }], pay: 'cod', client_ref: 'col-past' });
  await api('/admin/orders/' + past.id, { delivered: true }, 'POST', true);
  await reload(); await until('!!' + q('.cal-card'));
  assert.equal(await text('.cal-card .cal-next'), 'No delivery planned');
  assert.match(await text('.cal-card .cal-cut'), /^Next available delivery: [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} · Order or change by [A-Z][a-z]{2}, \d{1,2}:\d\d [ap]m$/); assert.equal(await calToggle(), 'View schedule|false');
  await shot('05-home-no-delivery-planned', '.cal-card');
  console.log('Home: nothing upcoming reads "No delivery planned" with the cutoff');

  assert.deepEqual(errors, []);
  console.log('PASS collapsed sections and combined items');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
