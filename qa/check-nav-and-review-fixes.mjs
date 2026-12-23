// One navigation model and the 10 Deliveries review fixes, at 360 px. Run with Node 22.13+ and desktop Chrome: node qa/check-nav-and-review-fixes.mjs
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-nav-'));
const out = fileURLToPath(new URL('./nav-and-review-fixes/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'local', DB: path.join(work, 'nav.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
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
    detail:S.detail, review:S.review?.order_id||null, confirm:S.confirmOrder?.kind||null, plan:!!S.confirmPlan, flow:!!S.wallet?.flow,
    topup:!!S.wallet?.topup, login:S.loginOpen, dialog:!!document.querySelector('dialog[open]'), h:(document.querySelector('h1,h2')?.textContent||'').trim()})`);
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

  // A customer with a weekly plan, a one-time order coming, a delivered order and money in the wallet.
  await signIn('9876531001', 'Anu');
  await api('/subs', { date: first, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'cod' });
  const coming = await api('/orders', { date: slots[1].date, items: [{ variant_id: 3, qty: 1 }], pay: 'cod' });
  const old = await api('/orders', { date: slots[2].date, items: [{ variant_id: 2, qty: 1 }], pay: 'cod' });
  await api('/admin/orders/' + old.id, { delivered: true }, 'POST', true);
  await api('/admin/wallet', { phone: '9876531001', amount: 300 }, 'POST', true);
  await evaluate('refresh().then(render)'); await settle();
  assert.deepEqual(await evaluate('history.state'), { nv: 1, tab: 'shop', L: [], d: 0 }, 'the app starts on its root entry');
  assert.equal(await evaluate('(nav.back(), NAV.busy)'), false, 'a Back button on the root does nothing: it never leaves the app');

  // Home
  await sweep('product page', () => tap('button.pimg[data-kind="paneer"]'));
  await sweep('product page, header Back', () => tap('button.pimg[data-kind="ghee"]'), 1, ['.page-header [data-a="closeproduct"]']);
  await sweep('Our farm from Home', () => tap('.trustline [data-a="goto"]'));
  await sweep('Change address from Home', () => tap('.locline [data-a="goto"]'));
  await cartOf({ 1: 1 });
  await sweep('checkout', openCheckout);
  await sweep('checkout > Change address', async () => { await openCheckout(); await tap('.ccard [data-a="goto"][data-s="profile"]'); await until('S.sub==="profile"'); }, 2);
  await sweep('product > checkout', async () => { await tap('button.pimg[data-kind="paneer"]'); await tap('.page-header [data-a="open"]'); await until('topScreen()?.k==="co"'); }, 2);
  await sweep('checkout > Every week > Add to plan confirm', async () => { await openCheckout(); await evaluate("pickFreq('1')"); await tap('.ctabar .btn'); await until('!!' + q('dialog[open] [data-a="addplan"]')); }, 2, ['[data-a="closeplanconfirm"]']);
  await evaluate("pickFreq('once')");
  await sweep('Order again with a cart: replace or add', async () => { await evaluate('refresh().then(render)'); await tap('[data-a="againcart"]'); await until('S.confirmOrder?.kind==="again"'); }, 1, ['[data-a="keeporder"]']);
  await cartOf({});
  // Deliveries
  await tabTo('deliveries');
  await sweep('Manage sheet', () => tap('.plan-card [data-a="manage"]'));
  await sweep('Manage sheet, close button', () => tap('.plan-card [data-a="manage"]'), 1, ['[data-a="closemanage"]']);
  await sweep('order detail', async () => { await tap(`[data-a="detail"][data-o="${coming.id}"]`); await until('S.detail===' + coming.id);
    assert.ok(!(await evaluate('!!document.querySelector(\'[data-a="invoice"]\')')), 'no Invoice button on order details'); }, 1, ['[data-a="closedetail"]']);
  await sweep('cancel order confirm', () => tap(`[data-a="cancelorder"][data-o="${coming.id}"]`), 1, ['[data-a="keeporder"]']);
  await sweep('Past deliveries > detail', async () => { await tap('[data-a="goto"][data-s="past"]'); await tap(`[data-a="detail"][data-o="${old.id}"]`); }, 2);
  await sweep('Past deliveries > rate', async () => { await tap('[data-a="goto"][data-s="past"]'); await tap(`.past-row [data-a="rate"][data-o="${old.id}"]`); await until('!!S.review'); }, 2, ['[data-a="closereview"]', '[data-a="back2"]']);
  await sweep('Past deliveries > detail > Order again', async () => { await tap('[data-a="goto"][data-s="past"]'); await tap(`[data-a="detail"][data-o="${old.id}"]`); await tap(`[data-a="reorder"][data-o="${old.id}"]`); await until('topScreen()?.k==="co"'); }, 3);
  await cartOf({});
  // Account
  await tabTo('account');
  for (const s of ['profile', 'addresses', 'refer', 'notifications', 'contact', 'farm', 'fssai', 'terms'])
    await sweep('Account > ' + s, () => tap(`[data-a="goto"][data-s="${s}"]`), 1, s === 'farm' ? ['[data-a="back2"]'] : []);
  // Wallet is a tab: its pages and sheets close back to the Wallet tab
  await tabTo('wallet'); await until('S.tab==="wallet" && !!S.wallet && !S.wallet.loading && !!' + q('#wallet-add'));
  await sweep('Wallet > See all', async () => { await tap('[data-s="wallet-history"]'); await until('S.sub==="wallet-history"'); }, 1);
  await until('S.tab==="wallet" && !!S.wallet && !S.wallet.loading && !!' + q('#wallet-add'));
  await sweep('Wallet > Add money sheet', async () => { await tap('#wallet-add'); await until('!!S.wallet.flow'); }, 1, ['dialog [data-a="walletClose"]']);
  // (Account no longer has a weekly plan row; a tapped plan reminder still opens Deliveries with Manage this way)
  await tabTo('account'); assert.equal(await evaluate('!!' + q('[data-a="openplan"]')), false, 'no weekly plan row in Account');
  await evaluate('act.openplan()'); await until('!!S.manage && S.tab==="deliveries"');
  await pressBack('A plan reminder opens Deliveries with Manage');
  assert.equal(await evaluate('[S.tab, topScreen()?.k||"root", !!S.manage].join()'), 'deliveries,root,false');
  console.log('Back sweep: every screen and sheet, ' + presses + ' Back presses, no dead press, never left the app');

  // Double taps: an opener pushes one entry; a close or Back control goes back once; Pause pauses once and stays.
  await tabTo('account');
  await dbl('[data-a="goto"][data-s="terms"]'); await until('S.sub==="terms"');
  assert.equal(await evaluate('history.state.d'), 1, 'double tap on an opener: one entry');
  await dbl('[data-a="back2"]'); await until('!S.sub && !NAV.busy'); await sleep(300);
  assert.equal(await evaluate('[history.state.d, S.tab, typeof S].join()'), '0,account,object', 'double tap on Back: back once');
  await tabTo('deliveries');
  await tap('.plan-card [data-a="manage"]'); await until('!!' + q('dialog.manage [data-w="d2"]'));
  await tap('dialog.manage [data-a="managebreak"]'); await dbl('dialog.manage [data-w="d2"]'); await until('S.subs[0]?.paused===true && !S.manage && !NAV.busy'); await sleep(400); await settle();
  assert.equal(await evaluate('[history.state.d, S.tab, topScreen()?.k||"root", !!document.querySelector("dialog")].join()'), '0,deliveries,root,false', 'Pause double tap: closes the sheet once');
  await tap('.plan-card [data-a="resume"]'); await until('S.subs[0]?.paused===false');
  await tap(`[data-a="cancelorder"][data-o="${coming.id}"]`); await dbl('[data-a="keeporder"]'); await until('!S.confirmOrder && !NAV.busy'); await sleep(300);
  assert.equal(await evaluate('[history.state.d, S.tab].join()'), '0,deliveries', 'Keep order double tap: closes once');
  console.log('Double taps: one entry per open, one Back per close, Pause once');

  // After a reload: leftover screens are not reopened; the app starts on Home's root entry and Back still works everywhere.
  await tabTo('wallet'); await until('S.tab==="wallet" && !!S.wallet && !S.wallet.loading && !!' + q('#wallet-add')); await tap('[data-s="wallet-history"]'); await until('S.sub==="wallet-history"');
  assert.equal(await evaluate('history.state.d'), 1);
  await reload();
  assert.deepEqual(await evaluate('[history.state, S.tab, S.sub, topScreen()]'), [{ nv: 1, tab: 'shop', L: [], d: 0 }, 'shop', null, null], 'reload starts on Home');
  await sweep('after reload: product page', () => tap('button.pimg[data-kind="paneer"]'));
  await tabTo('wallet'); await until('S.tab==="wallet" && !!S.wallet && !S.wallet.loading && !!' + q('#wallet-add'));
  await sweep('after reload: Wallet > See all', async () => { await tap('[data-s="wallet-history"]'); await until('S.sub==="wallet-history"'); }, 1);
  await tabTo('shop'); await tap('button.pimg[data-kind="ghee"]'); await until('S.prodInfo==="ghee"');
  await reload();
  assert.deepEqual(await evaluate('[history.state.d, S.prodInfo]'), [0, null], 'reload on a product page starts on Home');
  await tabTo('deliveries');
  await sweep('after reload on a product page: Deliveries Manage', () => tap('.plan-card [data-a="manage"]'));
  console.log('After a reload: starts on Home, Back works');

  // ---------- The 10 review fixes ----------
  // 7. Home "Add money" opens Add money; Back returns to Home (not Deliveries).
  await signIn('9876531002', 'Bala');
  await api('/admin/wallet', { phone: '9876531002', amount: 200 }, 'POST', true);
  await api('/subs', { date: first, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'wallet' });
  await evaluate('refresh().then(render)'); await until('!!' + q('.dnotice [data-a="walletTopup"]'));
  await sweep('7. Home notice > Add money', async () => { await tap('.dnotice [data-a="walletTopup"]'); await until('!!S.wallet?.topup'); });
  assert.equal(await evaluate('[S.tab, topScreen()?.k||"root"].join()'), 'shop,root', 'Back after Home Add money is Home');
  await sweep('7. Home notice > Add money, header Back', async () => { await tap('.dnotice [data-a="walletTopup"]'); await until('!!S.wallet?.topup'); }, 1, ['.wallet-header [data-a="back2"]']);
  console.log('7. Back after Home "Add money" returns to Home');

  // 2. Adding to a wallet plan the wallet would not cover at the new amount: add money or switch to pay after delivery.
  await cartOf({ 2: 1 }); await openCheckout(); await evaluate("pickFreq('1')"); await settle();
  const need2 = await evaluate('weeklyPayable(S.subs[0].full_price + 400)'), have2 = await evaluate('S.me.available');
  assert.match(await text('.short-note'), new RegExp(`Your wallet has ₹${have2} available\\. With these items your plan needs ₹${need2} a delivery\\.`));
  assert.ok(await evaluate(q('.ctabar .btn') + '.disabled'), 'Add to weekly plan is off');
  // the plan line: what the plan becomes per delivery and what is in it, no "now → after"
  const planAfter = await text('.plan-after');
  assert.match(planAfter, new RegExp(`^Your weekly plan becomes ₹${need2} per delivery \\(1 × Fresh Paneer 200 g, 1 × .+\\)$`), planAfter);
  assert.ok(!(await text()).includes('→'), 'no arrow in the checkout summary');
  await shot('02a-plan-wallet-short', '.short-note');
  await sweep('2. Add the difference', async () => { await tap('.ccard [data-a="walletTopup"]'); await until('!!S.wallet?.topup && !S.wallet.loading'); });
  assert.equal(await evaluate('topScreen()?.k'), 'co');
  await tap('.ccard [data-a="walletTopup"]'); await until('!!S.wallet?.topup && !S.wallet.loading');
  assert.equal(await evaluate(q('#wallet-amount') + '.value'), String(Math.max(50, Math.ceil((need2 - have2) / 10) * 10)));
  await tap('#wallet-add'); await tap('[data-a="walletContinue"]'); await until('S.wallet.flow?.stage==="provider" && !S.wallet.flow.busy');
  await tap('[data-result="Success"]'); await until('!!S.wallet?.added'); await tap('[data-a="walletDone"]');
  await until('topScreen()?.k==="co" && !' + q('.short-note') + ' && !' + q('.ctabar .btn') + '.disabled');
  await tap('.ctabar .btn'); await until('!!' + q('dialog[open] [data-a="addplan"]')); await tap('[data-a="addplan"]'); await until('S.done?.kind==="add"');
  assert.equal((await api('/subs'))[0].per_delivery, need2, 'joined at the new amount');
  // the wallet is lowered again: Switch plan to pay after delivery, right in checkout
  await api('/admin/wallet', { phone: '9876531002', amount: -Math.max(50, Math.ceil((need2 - have2) / 10) * 10) }, 'POST', true);
  await tap('[data-a="donego"]'); await until('S.tab==="deliveries"');
  await cartOf({ 1: 1 }); await tabTo('shop'); await evaluate('refresh().then(render)'); await openCheckout(); await evaluate("pickFreq('1')"); await settle();
  await until('!!' + q('.ccard [data-a="switchcod"]')); await tap('.ccard [data-a="switchcod"]');
  await until('S.subs[0].pay_method==="cod" && !' + q('.short-note') + ' && !' + q('.ctabar .btn') + '.disabled');
  await pressBack('2. leave checkout'); await cartOf({});
  console.log('2. Wallet plan: Add ₹' + (need2 - have2) + ', then it joins; or switch to pay on delivery');

  // 8. The filled-in amount is capped at the top-up maximum.
  await signIn('9876531003', 'Chandra');
  await api('/admin/wallet', { phone: '9876531003', amount: 19000 }, 'POST', true);
  await api('/subs', { date: first, items: [{ variant_id: 2, qty: 50 }], every: 1, pay: 'wallet' }); // ₹19,000 a delivery
  await evaluate('refresh().then(render)'); await until('!!' + q('.dnotice [data-a="walletTopup"]'));
  assert.equal(await text('.dnotice [data-a="walletTopup"]'), 'Add ₹38,000');
  await tap('.dnotice [data-a="walletTopup"]'); await until('!!S.wallet?.topup && !S.wallet.loading && !!' + q('#wallet-amount'));
  const max = await evaluate('S.wallet.summary.settings.max');
  assert.deepEqual([await evaluate(q('#wallet-amount') + '.value'), await text('#wallet-limit'), await evaluate(q('#wallet-add') + '.disabled')], [String(max), '', false], 'prefill capped at the maximum');
  await shot('08-prefill-capped', '.wallet-panel');
  await pressBack('8. back from Add money');
  console.log('8. Notice asks for ₹38,000; Add money starts at the ₹' + max + ' maximum');

  // 3. A weekly delivery the wallet could not pay: adding money switches it back to the wallet and removes the notice.
  await signIn('9876531004', 'Deepa');
  await api('/admin/wallet', { phone: '9876531004', amount: 200 }, 'POST', true);
  const ePlan = await api('/subs', { date: first, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'wallet' });
  await api('/admin/wallet', { phone: '9876531004', amount: -100 }, 'POST', true);
  const realNow = clock.now;
  clock.now = () => Date.parse(first + 'T00:00:00Z') - 5.5 * 3600e3 - 4 * 3600e3; // 8 pm IST the day before: after the cutoff
  await api('/admin/production?date=' + first, undefined, 'GET', true);
  clock.now = realNow;
  const short = (await api('/orders')).find(o => o.sub_id === ePlan.id);
  assert.deepEqual([short.pay_method, short.wallet_short, short.status], ['cod', 1, 'placed']);
  await evaluate('refresh().then(render)'); await tabTo('deliveries');
  assert.equal(await text('.dnotice p'), 'Not charged: your wallet was short. Add money or pay after delivery.');
  await tap('.dnotice [data-a="walletTopup"]'); await until('!!S.wallet?.topup && !S.wallet.loading');
  assert.equal(await evaluate(q('#wallet-amount') + '.value'), String(Math.max(50, Math.ceil((short.total - 100) / 10) * 10)), 'asks for what is missing, rounded up to ₹10 (at least ₹50)');
  await tap('#wallet-add'); await tap('[data-a="walletContinue"]'); await until('S.wallet.flow?.stage==="provider" && !S.wallet.flow.busy');
  await tap('[data-result="Success"]'); await until('!!S.wallet?.added'); await shot('03a-money-added', '.wallet-added');
  await tap('[data-a="walletDone"]'); await until('S.tab==="deliveries" && !topScreen() && !' + q('.short-note') + ' && !/was short/.test(' + q('.dl-page') + '.innerText)');
  // the wallet is now at ₹0 with the delivery reserved, so the plan's own "does not cover your next delivery" notice is right
  assert.equal(await text('.dnotice p'), 'Your wallet does not cover your next delivery. Add money or switch to pay after delivery.');
  assert.match(await text('.next-card'), /Held in wallet/);
  const fixed = (await api('/orders')).find(o => o.id === short.id);
  assert.deepEqual([fixed.pay_method, fixed.wallet_short], ['wallet', 0]);
  await shot('03b-short-order-back-on-wallet', '.next-card');
  // 4. The return-after-top-up target goes with its screen. The finding's case: Add on a notice, leave without paying,
  // later Account > Wallet > Add money: Done must close only the payment sheet and stay on the Wallet page.
  await tap('.dnotice [data-a="walletTopup"]'); await until('!!S.wallet?.topup && !S.wallet.loading');
  await pressBack('4. leave Add money without paying'); assert.equal(await evaluate('S.wallet'), null, 'nothing of that top-up is kept');
  await tabTo('wallet'); await until('S.tab==="wallet" && !!S.wallet && !S.wallet.loading && !!' + q('#wallet-add'));
  await tap('#wallet-add'); await tap('[data-a="walletContinue"]'); await until('S.wallet.flow?.stage==="provider" && !S.wallet.flow.busy');
  await tap('[data-result="Success"]'); await until('S.wallet.flow?.stage==="succeeded" && !S.wallet.flow.busy');
  await tap('dialog [data-a="walletClose"]'); await until('!S.wallet.flow && !NAV.busy');
  assert.equal(await evaluate('[S.tab, S.sub, history.state.d].join()'), 'wallet,,0', 'Done on the Wallet tab closes only the sheet');
  await tabTo('deliveries');
  console.log('4. Notice top-up left unpaid; a later Wallet page top-up: Done stays on the Wallet page');

  // 3, continued: a short delivery already being prepared stays pay after delivery, and nothing offers Add money for it
  await api('/admin/orders/' + short.id, { stage: 'sourced' }, 'POST', true);
  const db = new DatabaseSync(process.env.DB); db.prepare("update orders set pay_method='cod', wallet_short=1 where id=?").run(short.id); db.close();
  await evaluate('refresh().then(render)'); await settle();
  assert.equal(await text('.dnotice'), 'Not charged: your wallet was short. You can pay for this one after delivery.');
  assert.equal((await api('/orders')).find(o => o.id === short.id).pay_method, 'cod', 'not switched once being prepared');

  assert.equal(await text('.next-card .short-note'), 'Not charged: your wallet was short. You can pay for this one after delivery.');
  console.log('3. Short delivery back on the wallet after adding money; one being prepared stays pay on delivery');

  // 9. Checkout looks as far ahead as the server: five weekly dates skipped, the sixth is offered.
  await signIn('9876531005', 'Ezhil');
  const fPlan = await api('/subs', { date: first, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'cod' });
  for (let i = 0; i < 5; i++) await api(`/subs/${fPlan.id}/skip`, { date: addDays(first, 7 * i) });
  await evaluate('refresh().then(render)'); await settle();
  assert.ok(await evaluate('S.subs[0].upcoming.every(u=>u.skipped||u.locked)'), 'all five listed dates skipped');
  await cartOf({ 1: 1 }); await openCheckout(); await evaluate("pickFreq('1')"); await settle();
  const sixth = addDays(first, 35);
  assert.equal(await evaluate('S.subs[0].next_open'), sixth);
  assert.ok((await text('.cwrap')).includes('From ' + await DLx(sixth)), 'offers ' + sixth);
  assert.ok(!(await text('.cwrap')).includes('paused'), 'not called paused'); assert.ok(!(await evaluate(q('.ctabar .btn') + '.disabled')));
  await shot('09-sixth-week-offered', '.ccard:nth-of-type(3)');
  await pressBack('9. leave checkout'); await cartOf({});
  console.log('9. Five weeks skipped: checkout offers', sixth);

  // 10. A date with a weekly delivery and a one-time order shows once, in one card, with one Skip for the weekly part.
  await signIn('9876531006', 'Fathima');
  await api('/subs', { date: first, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'cod' });
  await api('/orders', { date: week2, items: [{ variant_id: 3, qty: 1 }], pay: 'cod' });
  await evaluate('refresh().then(render)'); await tabTo('deliveries');
  assert.equal(await evaluate(`document.querySelectorAll('.next-card[data-date="${week2}"]').length`), 1);
  assert.equal(await evaluate(`document.querySelectorAll('.next-card[data-date="${week2}"] [data-a="skip"]').length`), 1, 'one Skip, for the weekly part');
  await evaluate('S.datesOpen=true;render()'); await settle(); // the dates start collapsed (qa/check-collapse-sections.mjs)
  const laterRows = await evaluate(`[...document.querySelectorAll('.plan-card .cal .line b')].map(b=>b.textContent)`);
  assert.ok(!laterRows.includes(await DSx(week2)), 'not listed again under Later weekly dates: ' + laterRows);
  assert.equal(await evaluate(`[...document.querySelectorAll('[data-a="skip"]')].filter(b=>b.dataset.d===${JSON.stringify(week2)}).length`), 1, 'one Skip for that date on the page');
  await shot('10-one-card-per-date', `.next-card[data-date="${week2}"]`);
  // (review) skipped on that date: the weekly part stays in the card, struck through, with Undo; also in Upcoming weekly dates
  await tap(`.next-card[data-date="${week2}"] [data-a="skip"]`);
  await until('!!' + q('dialog.skipask[open]')); await tap('dialog.skipask [data-a="skippaneer"]'); // the one-time order still comes
  await until(`!!${q(`.next-card[data-date="${week2}"] [data-part="weekly-off"] [data-u="1"]`)}`);
  assert.match(await text(`.next-card[data-date="${week2}"] [data-part="weekly-off"]`), /^Every week 1 × Fresh Paneer 200 g Skipped Undo$/);
  assert.ok((await evaluate(`[...document.querySelectorAll('.plan-card .cal .line b')].map(b=>b.textContent)`)).includes(await DSx(week2)), 'listed in Upcoming weekly dates too');
  await shot('10b-skipped-week-in-order-card', `.next-card[data-date="${week2}"]`);
  await tap(`.next-card[data-date="${week2}"] [data-part="weekly-off"] [data-u="1"]`);
  await until(`!${q(`.next-card[data-date="${week2}"] [data-part="weekly-off"]`)} && !!${q(`.next-card[data-date="${week2}"] [data-part="weekly"] [data-a="skip"]`)}`);
  // paused over that date: the card shows Paused with Resume
  await tap('.plan-card [data-a="manage"]'); await tap('dialog.manage [data-a="managebreak"]'); await tap('dialog.manage [data-w="d2"]');
  await until(`S.subs[0]?.paused===true && !S.manage && !NAV.busy && !!${q(`.next-card[data-date="${week2}"] [data-part="weekly-off"] [data-a="resume"]`)}`); await settle();
  assert.match(await text(`.next-card[data-date="${week2}"] [data-part="weekly-off"]`), /Paused Resume$/);
  await tap(`.next-card[data-date="${week2}"] [data-part="weekly-off"] [data-a="resume"]`); await until('S.subs[0]?.paused===false');
  console.log('10. One card for', week2, 'and not repeated under Later:', laterRows.join(', '));

  // 5. A stopped weekday now moves the plan (business decision, December 2026): see qa/check-delivery-day-requests.mjs.

  // 1. and 6. are server checks in npm test: a failed COMMIT never breaks later saves; adding to a plan needs an address.
  // Signed out: the sign-in screen is a screen like any other.
  await evaluate('logout()'); await until('!S.me && !NAV.busy && S.tab==="shop"');
  await sweep('signed out: Deliveries asks to sign in', () => tap('nav.bottom-nav [data-t="deliveries"]'));
  await sweep('signed out: sign in from checkout', async () => { await cartOf({ 1: 1 }); await openCheckout(); await tap('.ctabar .btn'); await until('S.loginOpen'); }, 2);
  console.log('Signed out: sign-in and checkout close with Back');

  // Signed out with an apartment chosen on Home: checkout shows its real delivery dates and cutoffs
  await evaluate('localStorage.nv_comm="1"; loadGuestSlots().then(render)'); await until('Array.isArray(S.guestSlots) && S.guestSlots.length>0'); await settle();
  await cartOf({ 1: 2, 3: 1 }); await openCheckout();
  const gname = await evaluate('cleanName(community(1).name)');
  const days = await evaluate(`[...document.querySelectorAll('.gdays li')].map(l=>l.textContent)`);
  assert.deepEqual(days, await evaluate(`S.guestSlots.map(s=>D(s.date)+' · order by '+T(s.cutoff))`));
  assert.ok(days.length > 0);
  assert.match(await text(), new RegExp('Delivery days for ' + gname));
  assert.doesNotMatch(await text(), /Sign in to see the delivery days/);
  assert.equal(await text('.ctabar .btn'), 'Sign in to place order', 'placing the order still needs sign-in');
  await shot('11-guest-checkout-delivery-days', '.gdays');
  // sign-in from checkout: Back to shop (cart kept), or order on WhatsApp with the cart
  await tap('.ctabar .btn'); await until('S.loginOpen'); await settle();
  assert.equal(await text('[data-a="browse"]'), 'Back to shop. Your cart is saved.');
  assert.doesNotMatch(await text(), /Continue browsing without signing in/);
  const wa = new URL(await evaluate(`[...document.querySelectorAll('.login a')].find(a=>a.textContent==='Order on WhatsApp instead')?.href || ''`));
  assert.equal(wa.origin + wa.pathname, 'https://wa.me/916385911104');
  assert.equal(wa.searchParams.get('text'), `Hi, I'd like to order:\n2 × Fresh Paneer 200 g\n1 × Ghee 250 ml\nApartment: ${gname}`);
  await shot('12-sign-in-from-checkout', '.login');
  await tap('[data-a="browse"]');
  await until('!S.loginOpen && !topScreen() && S.tab==="shop" && !NAV.busy'); await settle();
  assert.deepEqual(await evaluate('S.cart'), { 1: 2, 3: 1 }, 'the cart is kept');
  assert.deepEqual(await evaluate('history.state'), { nv: 1, tab: 'shop', L: [], d: 0 }, 'back on Home');
  // sign-in from anywhere else keeps "Continue browsing without signing in"
  await tap('nav.bottom-nav [data-t="deliveries"]'); await until('S.loginOpen'); await settle();
  assert.equal(await text('[data-a="browse"]'), 'Continue browsing without signing in');
  assert.doesNotMatch(await text(), /Order on WhatsApp instead/);
  await tap('[data-a="browse"]'); await until('!S.loginOpen && !NAV.busy');
  console.log('Signed out: checkout shows the apartment\'s delivery days; sign-in from checkout offers Back to shop and WhatsApp');

  assert.deepEqual(errors, []);
  console.log('PASS nav and review fixes (' + presses + ' Back presses)');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
