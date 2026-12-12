// App-ready checks and screenshots at 360 px. Run with Node 22.13+ and desktop Chrome: node qa/check-app-ready.mjs
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
// Google Fonts are allowed here (unlike the other QA scripts) so the heading screenshots show the real Lora face.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-ready-'));
const out = fileURLToPath(new URL('./app-ready/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'local', DB: path.join(work, 'ready.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
  MSG91_AUTH_KEY: '', RAZORPAY_KEY_ID: '', WHATSAPP_TOKEN: '' });
const { start } = await import('../server.js');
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
  // A customer with a delivered order, a weekly plan, and ₹165 of wallet money reserved for an upcoming wallet order.
  const phone = '9876507777', { dev_code } = await api('/otp', { phone });
  ({ token } = await api('/login', { phone, code: dev_code, name: 'Priya' }));
  await api('/me', { community_id: 1, flat: 'B-204' }, 'PUT');
  const slots = await api('/slots?community_id=1');
  assert.ok(slots.length >= 3, 'needs open delivery days');
  const order = await api('/orders', { date: slots[0].date, items: [{ variant_id: 1, qty: 2 }], pay: 'cod' });
  await api('/admin/orders/' + order.id, { delivered: true }, 'POST', true);
  await api('/subs', { date: slots[0].date, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'cod' });
  const topup = await api('/wallet/topups', { idempotency_key: 'qa-ready', amount: 500 });
  await api('/wallet/topups/' + topup.id + '/test-confirm', { outcome: 'Success' });
  const walletOrder = await api('/orders', { date: slots[1].date, items: [{ variant_id: 1, qty: 1 }], pay: 'wallet', client_ref: 'qa-ready-wallet' });
  await api('/admin/orders/' + walletOrder.id, { stage: 'sourced' }, 'POST', true); // being prepared: Deliveries shows its tracker
  const funds = await api('/wallet/summary');
  assert.equal(funds.reserved, 165);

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
  // Word gap of every visible serif heading, as a share of its font size. Lora's own space is about 0.26 em.
  const gaps = () => evaluate(`[...document.querySelectorAll('#app *')].filter(e => e.offsetParent && /Lora/.test(getComputedStyle(e).fontFamily))
    .flatMap(e => [...e.childNodes].filter(t => t.nodeType === 3 && /\\S \\S/.test(t.data)).map(t => {
      const i = t.data.search(/\\S \\S/) + 1, r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + 1);
      return { text: t.data.trim().slice(0, 40), em: +(r.getBoundingClientRect().width / parseFloat(getComputedStyle(e).fontSize)).toFixed(3) };
    }))`);
  const serifChecked = new Set();
  async function headingsNormal(label) {
    const list = await gaps();
    for (const g of list) { assert.ok(g.em < 0.32, `${label}: wide word gap in "${g.text}" (${g.em} em)`); serifChecked.add(g.text); }
    await noSideways(label);
  }
  const inputsAt16 = label => evaluate(`[...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]),select,textarea')].map(e => [e.id, parseFloat(getComputedStyle(e).fontSize)])`)
    .then(list => { for (const [id, size] of list) assert.ok(size >= 16, `${label}: #${id} is ${size}px`); return list.length; });
  const back = async () => { await evaluate('history.back()'); await sleep(250); await settle(); };

  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable'); await cdp('Log.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
  await cdp('Page.navigate', { url: origin + '/manifest.json' }); await until('location.pathname==="/manifest.json"');
  await evaluate('localStorage.nv_token=' + JSON.stringify(token));

  // 1. Loading placeholders: hold the catalog request and look at Home while it waits.
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/api/catalog*' }] });
  await cdp('Page.navigate', { url: origin });
  await wait(() => paused.length, 'catalog request');
  await until('!!' + q('.skel') + ' && !!' + q('nav.bottom-nav') + ' && !' + q('.pcard'));
  assert.ok(await evaluate(q('.skel') + '.children.length >= 4'));
  await shot('02-home-loading-placeholders', null, 'center', false);
  for (const tab of ['deliveries', 'account']) // each main screen has its own placeholder shape
    assert.ok(await evaluate(`(()=>{S.tab=${JSON.stringify(tab)};render();return !!document.querySelector('.skel i')})()`), tab + ' placeholders');
  await evaluate('S.tab="shop";render()');
  await cdp('Fetch.continueRequest', { requestId: paused.shift().requestId }); await cdp('Fetch.disable');
  await until('typeof S!=="undefined" && S.me?.flat==="B-204" && S.subs.length===1 && !' + q('.skel') + ' && !!' + q('.pcard'));
  await evaluate('document.fonts.ready.then(()=>1)'); await sleep(300);
  const lora = await evaluate('document.fonts.check("700 20px Lora")');
  console.log(lora ? 'Lora web font loaded' : 'NOTE: Lora did not load (no network?); headings use the Georgia fallback');

  // 2. Serif headings: normal word gaps everywhere. Before/after shot: the old rule put back for one picture.
  await headingsNormal('Home');
  await tap('[data-a="tab"][data-t="deliveries"]'); await until('!!' + q('.plan-card'));
  await headingsNormal('Deliveries');
  const broken = '#app :is(h1,h2,h3){font-variant-numeric:lining-nums tabular-nums!important}';
  await evaluate(`(()=>{const s=document.createElement('style');s.id='qa-before';s.textContent=${JSON.stringify(broken)};document.head.append(s)})()`);
  const before = await gaps();
  if (lora) assert.ok(before.some(g => g.em > 0.45), 'the old rule did widen the gaps: ' + JSON.stringify(before));
  await shot('01a-heading-before');
  await evaluate('document.getElementById("qa-before").remove()');
  await shot('01b-heading-after');
  console.log('Word gap before / after (em):', JSON.stringify(before.slice(0, 3).map(g => g.em)), JSON.stringify((await gaps()).slice(0, 3).map(g => g.em)));

  // 3. Back: an open sheet closes first and the screen stays.
  const steps0 = await evaluate('history.length');
  await tap('.plan-card [data-a="manage"]'); await until('!!' + q('dialog[open] [data-w="resume"]'));
  await back();
  await until('!document.querySelector("dialog") && S.manage===null && S.tab==="deliveries" && !!' + q('.plan-card'));
  assert.equal(await evaluate(q('.dl-page h1') + '.textContent'), 'Deliveries');
  // the Escape key / Android back gesture on the open dialog takes the same path
  await tap('.plan-card [data-a="manage"]'); await until('!!' + q('dialog[open]'));
  for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until('!document.querySelector("dialog") && S.tab==="deliveries" && !history.state?.L?.some(l=>l.k==="manage")');
  // choosing an option also drops the sheet's entry, so the next Back is not a dead press
  await tap('.plan-card [data-a="manage"]'); await tap('dialog.manage [data-a="managebreak"]'); await tap('dialog [data-w="d2"]'); await until('S.subs[0]?.paused===true && !document.querySelector("dialog")');
  await settle(); assert.ok(!(await evaluate('history.state?.L?.some(l=>l.k==="manage")')));
  await tap('.plan-card [data-a="resume"]'); await until('S.subs[0]?.paused===false');
  console.log('History entries before/after the sheet tests:', steps0, await evaluate('history.length'));
  // detail screens: product, then profile and wallet from Account
  await tap('[data-a="tab"][data-t="shop"]'); await tap('button.pimg[data-kind="paneer"]'); await until('!!' + q('.calm-badges'));
  await headingsNormal('Product page');
  await back(); await until('S.prodInfo===null && S.tab==="shop" && !!' + q('.pcard'));
  await tap('[data-a="tab"][data-t="account"]'); await until('!!' + q('.vp[data-s="profile"]'));
  await headingsNormal('Account');
  await tap('.vp[data-s="profile"]'); await until('!!' + q('#pname'));
  assert.ok(await inputsAt16('Edit profile') >= 4);
  await back(); await until('S.sub===null && S.tab==="account" && !' + q('#pname'));
  for (const sub of ['farm', 'refer', 'fssai', 'terms', 'contact', 'notifications', 'addresses']) {
    await evaluate(`nav.open({k:'sub',s:${JSON.stringify(sub)}})`); await settle(); await headingsNormal(sub);
    await back(); await until('S.sub===null');
  }

  // 4. Wallet: the reserved amount on one line, the explanation only after tapping (i).
  await evaluate("nav.open({k:'sub',s:'wallet'})"); await until('!!' + q('.wallet-line'));
  await headingsNormal('Wallet');
  const line = await evaluate(`(()=>{const l=${q('.wallet-line')},s=l.querySelector('span'),r=s.getClientRects();
    return {text:s.textContent, widths:[s.scrollWidth,s.clientWidth], oneLine:s.scrollWidth<=s.clientWidth && l.getBoundingClientRect().height<=46, hidden:${q('#wallet-reserved-info')}.hidden}})()`);
  assert.equal(line.text, '₹165 reserved for upcoming wallet orders');
  assert.ok(line.oneLine, 'reserved line fits on one line ' + JSON.stringify(line)); assert.ok(line.hidden, 'explanation starts hidden');
  await shot('05a-wallet-reserved-info-closed', '.wallet-balance');
  // narrower than 360px: the line wraps to two lines instead of ending in "…"
  await cdp('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 2, mobile: true }); await sleep(200);
  // lines are counted from the text's own boxes: one distinct line top per rendered line
  const narrow = await evaluate(`(()=>{const s=${q('.wallet-line span')},cs=getComputedStyle(s),r=document.createRange();r.selectNodeContents(s);
    const tops=new Set([...r.getClientRects()].filter(x=>x.width>0).map(x=>Math.round(x.top)));
    return {full:s.scrollWidth<=s.clientWidth, wrap:cs.whiteSpace, lines:tops.size, page:document.documentElement.scrollWidth}})()`);
  assert.ok(narrow.full && narrow.wrap === 'normal' && narrow.page <= 320, 'reserved line fits at 320px ' + JSON.stringify(narrow));
  assert.equal(narrow.lines, 2, 'reserved line wraps to exactly two lines at 320px ' + JSON.stringify(narrow));
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true }); await sleep(200);
  await tap('.wallet-info');
  await until('!' + q('#wallet-reserved-info') + '.hidden && ' + q('.wallet-info') + '.getAttribute("aria-expanded")==="true"');
  assert.equal(await evaluate('document.activeElement.className'), 'wallet-info');
  await shot('05b-wallet-reserved-info-open', '.wallet-balance');
  await tap('.wallet-info'); await until(q('#wallet-reserved-info') + '.hidden');
  assert.ok(await inputsAt16('Wallet') >= 1);
  await back(); await until('S.sub===null && S.tab==="account"');

  // 5. Offline. a) The connection drops: the shared message appears on the open screen without a re-render.
  await tap('[data-a="tab"][data-t="deliveries"]'); await until('!!' + q('.dl-page .track'));
  await headingsNormal('Deliveries with a tracker');
  // Order progress tracker: labels wrap between words only, and every word fits inside its step's column.
  const trackWords = () => evaluate(`[...document.querySelectorAll('.track li')].flatMap(li => {
    const box = li.getBoundingClientRect(), out = [], walk = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
    for (let t; (t = walk.nextNode());) for (const m of t.data.matchAll(/\\S+/g)) {
      const r = document.createRange(); r.setStart(t, m.index); r.setEnd(t, m.index + m[0].length);
      const rects = [...r.getClientRects()].filter(x => x.width > 0);
      out.push({ word: m[0], w: rects.map(x => +x.width.toFixed(1)), col: +box.width.toFixed(1), lines: rects.length, fits: rects.every(x => x.left >= box.left - 0.5 && x.right <= box.right + 0.5) });
    }
    return out; })`);
  const words = await trackWords();
  assert.ok(words.length > 10, 'tracker found');
  for (const w of words) assert.ok(w.lines === 1 && w.fits, 'tracker word breaks or overflows: ' + JSON.stringify(w));
  await shot('07-orders-progress-tracker', '.track');
  await tap('.dl-page [data-a="detail"]'); await until('!!' + q('.order-detail')); // detail lists progress vertically, so has no tracker columns
  await noSideways('Order detail'); await back(); await until('!' + q('.order-detail') + ' && !!' + q('.dl-page'));
  await cdp('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await until('!!' + q('.offline-bar .offline-panel'));
  assert.equal(await evaluate(q('.offline-panel p') + '.textContent'), "You're offline. Check your connection and try again.");
  assert.equal(await evaluate(q('.offline-panel button') + '.textContent'), 'Try again');
  await tap('.offline-panel [data-a="retryload"]'); await until('!!' + q('.offline-panel [data-a="retryload"]:not([disabled])')); // still offline: the message stays
  assert.equal(await evaluate('document.querySelectorAll(".offline-panel").length'), 1);
  await shot('03-offline-message', null, 'center', false);
  await cdp('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await until('!' + q('.offline-panel') + ' && !S.offline');
  // b) A request fails while the phone thinks it is online: Try again reloads the screen's data.
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
  const failing = (async () => { for (;;) { const p = await wait(() => paused.shift(), 'paused request', 50).catch(() => null); if (!p || p === 'stop') return;
    await cdp('Fetch.failRequest', { requestId: p.requestId, errorReason: 'InternetDisconnected' }); } })();
  await tap('[data-a="tab"][data-t="shop"]'); await tap('[data-a="tab"][data-t="deliveries"]'); await until('!!' + q('.offline-bar .offline-panel'));
  assert.ok(await evaluate('!!' + q('.plan-card')), 'what was already loaded stays on screen');
  paused.push('stop'); await failing; await cdp('Fetch.disable');
  await tap('.offline-panel [data-a="retryload"]'); await until('!' + q('.offline-panel') + ' && !!' + q('.plan-card'));
  // c) No connection on first open: the message takes the place of the screen, and Try again loads it.
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/api/catalog*' }] });
  await cdp('Page.navigate', { url: origin });
  await wait(() => paused.length, 'catalog request');
  await cdp('Fetch.failRequest', { requestId: paused.shift().requestId, errorReason: 'InternetDisconnected' }); await cdp('Fetch.disable');
  await until('!!' + q('.offline-panel') + ' && !' + q('.skel') + ' && !' + q('.pcard'));
  await shot('03b-offline-first-open', null, 'center', false);
  await tap('.offline-panel [data-a="retryload"]'); await until('!' + q('.offline-panel') + ' && !!' + q('.pcard') + ' && S.me?.flat==="B-204"');
  await headingsNormal('Home after reload');

  // 6. Phone-ready details: notch and gesture bar, no grey tap flash, visible keyboard focus, 16px fields.
  await cdp('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34 } });
  await sleep(200);
  const safe = await evaluate(`(()=>{const h=${q('header')},n=${q('nav.bottom-nav')},b=n.querySelector('button').getBoundingClientRect();
    return {headerPad:parseFloat(getComputedStyle(h).paddingTop), navBtnBottom:b.bottom, navBottom:n.getBoundingClientRect().bottom, vh:innerHeight}})()`);
  assert.ok(safe.headerPad >= 47 + 14, 'header clears the notch: ' + JSON.stringify(safe));
  assert.ok(safe.navBtnBottom <= safe.vh - 34 + 0.5 && safe.navBottom >= safe.vh - 0.5, 'tab bar sits above the gesture bar: ' + JSON.stringify(safe));
  await shot('06-safe-area-notch-and-gesture-bar', null, 'center');
  await tap('button.pimg[data-kind="paneer"]'); await until('!!' + q('.page-header'));
  assert.ok(await evaluate(`parseFloat(getComputedStyle(${q('.page-header')}).paddingTop) >= 47`), 'detail header clears the notch');
  await back(); await cdp('Emulation.setSafeAreaInsetsOverride', { insets: {} });
  assert.equal(await evaluate(`getComputedStyle(${q('nav.bottom-nav button')}).webkitTapHighlightColor`), 'rgba(0, 0, 0, 0)');
  await evaluate('document.activeElement?.blur()');
  for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  const ring = await evaluate('(()=>{const e=document.activeElement,s=getComputedStyle(e);return {tag:e.tagName,style:s.outlineStyle,width:s.outlineWidth}})()');
  assert.ok(ring.tag !== 'BODY' && ring.style !== 'none' && parseFloat(ring.width) >= 2, 'keyboard focus is visible: ' + JSON.stringify(ring));
  assert.ok(await inputsAt16('Home') >= 0);
  // signed in, so the sign-in screen cannot be opened: draw it once in place to check its inputs, then redraw
  await evaluate('document.getElementById("app").innerHTML=loginView()'); assert.ok(await inputsAt16('Sign in') >= 1); await evaluate('render()');
  await tap('[data-a="open"]').catch(() => {}); // checkout, when the cart has items from earlier steps
  if (await evaluate('S.sheet')) { await headingsNormal('Checkout'); await back(); }

  console.log('Serif headings checked:', [...serifChecked].length);
  assert.deepEqual(errors, []);
  console.log('PASS app ready');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
