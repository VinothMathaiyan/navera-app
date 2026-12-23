// Pre-launch UX fixes, local mode, 360 px screenshots. Run with Node 22.13+ and desktop Chrome: node qa/check-ux-prelaunch.mjs
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-uxp-'));
const out = fileURLToPath(new URL('./ux-prelaunch/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'local', DB: path.join(work, 'uxp.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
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
  const pct = (await api('/catalog')).sub_discount_pct, weekly = n => n - Math.round(n * pct / 100); // local mode's weekly amount

  // 1 + 6. A new customer: the weekly card's wording, and no Wallet badge at ₹0 with nothing ever in the wallet
  await signIn('9876530001', 'Asha');
  assert.equal(await text('.subpromo .pb > div'), `Fresh Paneer, Every Week ${pct ? `Save ${pct}% on paneer every week. ` : ''}Skip or pause by 6:00 pm the day before delivery.`);
  assert.equal(await evaluate('S.me.balance'), 0); assert.equal(await evaluate('S.me.wallet_history'), false);
  assert.equal(await badge(), null, 'no badge at ₹0 without wallet history'); assert.equal(await walletLabel(), null);
  await shot('01-home-weekly-card-no-badge', '.subpromo');
  console.log('Home weekly card wording; no Wallet badge for a new customer');

  // 2. Checkout, Every week, paneer + ghee: the first delivery differs from the weekly amount
  await addToCart(1); await addToCart(3); await checkout();
  assert.equal(await evaluate('!!' + q('.ctabar .first-then')), false, 'Just once: no first/weekly line');
  await evaluate("pickFreq('1')"); await settle();
  const first = weekly(165) + 350;
  assert.equal(await text('.ctabar .first-then'), `First delivery ₹${first} · then ₹${weekly(165)} every ${weekday}`);
  const lineAbove = await evaluate(`${q('.ctabar .first-then')}.nextElementSibling === ${q('.ctabar [data-a="place"]')}`);
  assert.ok(lineAbove, 'the line sits right above the main button');
  assert.equal(await text('.sumline.tot'), `First delivery total ₹${first}`, 'matches the price summary');
  await shot('02-checkout-first-then-weekly', '.ctabar', 'end');
  await tap('.citem .step [data-a="qty"][data-id="3"][data-d="-1"]');
  await until(`!S.cart[3]`); await settle();
  assert.equal(await evaluate('!!' + q('.ctabar .first-then')), false, 'paneer only: first delivery equals the weekly amount, no line');
  console.log('Checkout Every week: "First delivery … · then … every <day>" only when they differ');

  // 4. Pay from wallet: what is set aside and when (with money in the wallet; the badge appears)
  await evaluate("pickFreq('once')"); await settle();
  await api('/admin/wallet', { phone: '9876530001', amount: 1000 }, 'POST', true);
  await evaluate('refresh().then(()=>updateCheckoutFunds()).then(render)'); await settle();
  await tap('[data-a="pay"][data-p="wallet"]'); await until('S.co.pay==="wallet"'); await settle();
  assert.equal(await text('.wallet-hold'), `₹165 is set aside now and taken from your wallet after delivery. Cancel by ${await evaluate(`T(S.slots.find(s=>s.date===S.co.date).cutoff)`)} and it's freed up again.`);
  assert.equal(await text('[data-a="pay"][data-p="wallet"]'), 'Pay from wallet (₹1,000 available)');
  await shot('03-checkout-wallet-set-aside', '.wallet-hold');
  await tap('[data-a="pay"][data-p="cod"]'); await until('S.co.pay==="cod"'); await settle();
  assert.equal(await evaluate('!!' + q('.wallet-hold')), false, 'only while the wallet is chosen');
  assert.equal(await text('[data-a="pay"][data-p="wallet"]'), 'Pay from wallet (₹1,000 available) Deducted after delivery.');
  await evaluate("pickFreq('1')"); await settle(); await tap('[data-a="pay"][data-p="wallet"]'); await until('S.co.pay==="wallet"'); await settle();
  const PLAN_NOTE = 'Each delivery is paid from your wallet after it arrives. Skip by 6:00 pm the day before delivery and nothing is taken.';
  assert.equal(await text('.wallet-hold'), PLAN_NOTE, 'a weekly plan: paid after each delivery');
  await evaluate('S.cart[3]=1;saveCart();render()'); await settle(); // ghee in the first delivery: set aside now
  assert.equal(await text('.wallet-hold'), '₹350 for the ghee is set aside now. ' + PLAN_NOTE);
  await shot('06-checkout-wallet-weekly-with-ghee', '.wallet-hold');
  // (follow-up) the plan has started: its summary, and where to manage it (round 3)
  await tap('.ctabar [data-a="place"]'); await until('!!S.done && topScreen()?.k==="done"'); await settle();
  assert.match(await text('.done-next'), /^\d+ × Fresh Paneer 200 g, every Saturday\. First delivery Sat \d+ [A-Z][a-z]{2}\. Paid from your wallet after each delivery\. Once, with the first delivery: 1 × Ghee 250 ml\.$/); // round 3: the plan's summary
  await shot('07-plan-started', null);
  assert.doesNotMatch(await evaluate('document.documentElement.outerHTML'), /any ?time in Deliveries/);
  await tap('[data-a="donego"]'); await until('S.tab==="deliveries" && !topScreen()'); await settle();
  assert.equal(await badge(), '₹650', '₹1,000 with ₹350 held for the ghee: the badge shows what is available');
  console.log('Pay from wallet: set-aside note under it; Wallet badge shows once there is money');

  // 6. ₹0 but the customer has wallet history (a failed top-up): the badge shows ₹0
  await signIn('9876530002', 'Bala');
  assert.equal(await badge(), null);
  const t = await api('/wallet/topups', { amount: 500, idempotency_key: 'uxp-failed-0001' });
  await api(`/wallet/topups/${t.id}/test-confirm`, { outcome: 'Failed' });
  await cdp('Page.reload'); await until('typeof S!=="undefined" && S.me?.phone==="9876530002" && !S.loading'); await settle();
  assert.equal(await evaluate('S.me.wallet_history'), true); assert.equal(await badge(), '₹0'); assert.equal(await walletLabel(), 'Wallet, ₹0 available');
  console.log('Wallet badge: ₹0 shows once the customer has wallet history');

  // (follow-up) "Add ₹X" is never below the top-up minimum (₹50) and is rounded up to ₹10: a wallet plan ₹41 short of 3 deliveries
  await signIn('9876530004', 'Divya');
  await api('/admin/wallet', { phone: '9876530004', amount: 3 * weekly(165) - 41 }, 'POST', true);
  await api('/subs', { date: sat, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'wallet' });
  await reload(); await deliveries();
  assert.equal(await text('.dnotice [data-a="walletTopup"]'), 'Add ₹50');
  await shot('08-add-money-minimum', '.dnotice');
  await tap('.dnotice [data-a="walletTopup"]'); await until('!!' + q('#wallet-amount') + ' && !S.wallet.loading');
  assert.equal(await evaluate(q('#wallet-amount') + '.value'), '50');
  await evaluate('history.back()'); await until('!topScreen()'); await settle();
  await api('/admin/wallet', { phone: '9876530004', amount: -9 }, 'POST', true); // ₹50 short: rounds to ₹50; ₹53 short would be ₹60
  await reload(); assert.equal(await text('.dnotice [data-a="walletTopup"]'), 'Add ₹50');
  await api('/admin/wallet', { phone: '9876530004', amount: -3 }, 'POST', true);
  await reload(); assert.equal(await text('.dnotice [data-a="walletTopup"]'), 'Add ₹60');
  console.log('Add money suggestions: at least ₹50, rounded up to ₹10');

  // 3. Skip a weekly delivery on a date with a one-time order: confirm first; Go back keeps it; Skip paneer only skips, with Undo
  await signIn('9876530003', 'Chitra');
  const plan = await api('/subs', { date: sat, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'cod' });
  const ghee = await api('/orders', { date: sat, items: [{ variant_id: 3, qty: 1 }], pay: 'cod' });
  await reload(); await deliveries();
  await tap(`.next-card [data-part="weekly"] [data-a="skip"]`);
  await until('!!' + q('dialog.skipask[open]'));
  const satS = await DSx(sat);
  assert.equal(await text('dialog.skipask h2'), `Skip ${satS}'s paneer?`);
  assert.equal(await text('dialog.skipask p'), `Your one-time order (1 × Ghee 250 ml, ₹${ghee.total ?? 350}) is still coming that day.`);
  assert.deepEqual(await evaluate('[...document.querySelectorAll("dialog.skipask .btn")].map(b=>b.textContent)'), ['Skip paneer only', 'Go back']);
  await shot('04-skip-confirm-one-time-order', null, 'center', true);
  await tap('dialog.skipask [data-a="keeporder"]'); await until('!document.querySelector("dialog.skipask")'); await settle();
  assert.equal((await api('/subs'))[0].upcoming[0].skipped, false, 'Go back skips nothing');
  await tap(`.next-card [data-part="weekly"] [data-a="skip"]`); await until('!!' + q('dialog.skipask[open]'));
  await tap('dialog.skipask [data-a="skippaneer"]');
  await until(`S.subs[0].upcoming[0].skipped && !document.querySelector("dialog.skipask") && !!document.querySelector('#toast [data-a="toastAction"]')`);
  assert.equal((await api('/orders')).find(o => o.id === ghee.id).status, 'placed', 'the one-time order still comes');
  await tap('#toast [data-a="toastAction"]'); await until('!S.subs[0].upcoming[0].skipped'); await settle();
  // a date without a one-time order skips straight away
  await evaluate('S.datesOpen=true;render()'); await settle(); // the dates start collapsed (qa/check-collapse-sections.mjs)
  await tap(`.plan-card .line [data-a="skip"]`); await until('S.subs[0].upcoming[1].skipped && !document.querySelector("dialog.skipask")');
  console.log('Skip with a one-time order the same day: confirm, Go back, Skip paneer only, Undo; other dates skip at once');

  // 5. Manage: + and − change a draft; only Save changes calls the API
  const patches = () => evaluate('performance.getEntriesByType("resource").filter(e=>/\\/api\\/subs\\/\\d+$/.test(e.name)).length');
  await tap('.plan-card [data-a="manage"]'); await until('!!' + q('dialog.manage[open]'));
  const before = await patches();
  await tap('dialog.manage [data-a="subqty"][data-v="1"][data-d="1"]'); await settle();
  await tap('dialog.manage [data-a="subqty"][data-v="1"][data-d="1"]'); await settle();
  assert.equal(await patches(), before, 'no save on each tap');
  assert.equal((await api('/subs'))[0].items[0].qty, 1, 'the plan is unchanged until Save');
  const changeFrom = await DSx((await api('/subs'))[0].change_from);
  const was = weekly(165), now = weekly(3 * 165);
  assert.equal(await text('dialog.manage .vrow .step span'), '3');
  assert.equal(await text('dialog.manage .draft-box p'), `New weekly amount ₹${now} (was ₹${was}), from ${changeFrom}`);
  assert.deepEqual(await evaluate('[...document.querySelectorAll("dialog.manage .draft-box .btn")].map(b=>b.textContent)'), ['Save changes', 'Undo changes']);
  await shot('05-manage-draft', 'dialog.manage .draft-box');
  await tap('dialog.manage [data-a="undodraft"]'); await until('!' + q('dialog.manage .draft-box')); await settle();
  assert.equal(await text('dialog.manage .vrow .step span'), '1'); assert.equal(await patches(), before);
  // − on the only item does not empty the plan
  await tap('dialog.manage [data-a="subqty"][data-v="1"][data-d="-1"]'); await settle();
  assert.equal(await text('dialog.manage .vrow .step span'), '1'); assert.equal(await text('#toast'), 'Use Cancel plan to stop deliveries');
  await tap('dialog.manage [data-a="subqty"][data-v="1"][data-d="1"]'); await settle();
  await tap('dialog.manage [data-a="savedraft"]'); await until('!' + q('dialog.manage .draft-box') + ' && S.subs[0].items[0].qty===2'); await settle();
  assert.equal(await patches(), before + 1, 'one save');
  const saved = (await api('/subs'))[0];
  assert.equal(saved.per_delivery, weekly(330), 'the saved amount is what the sheet said');
  assert.match(await text('#toast'), new RegExp(`^Saved\\. Applies from ${changeFrom}\\.`));
  assert.ok(await evaluate('!!' + q('dialog.manage[open]')), 'Manage stays open');
  console.log('Manage: draft quantities, new weekly amount, Save changes (one call) and Undo changes');
  void plan;

  // Cancel plan: the app's own sheet, never the browser's confirm(). Keep my plan, a tap outside, Android Back and Escape keep it.
  await evaluate('window.confirm = window.alert = () => { throw Error("browser popup used") }');
  const cancelOpen = async () => {
    await tap('dialog.manage [data-a="cancelsub"]'); await until('!!' + q('dialog.cancelplan[open]') + ' && !NAV.busy'); await settle();
  };
  const keptOpen = async how => {
    await until('!' + q('dialog.cancelplan') + ' && topLayer()?.k==="manage" && !NAV.busy'); await settle();
    assert.equal((await api('/subs')).length, 1, how + ': the plan is kept');
  };
  await tap('dialog.manage [data-a="managebreak"]'); await until('S.manageBreak===true'); await settle();
  await cancelOpen();
  assert.equal(await text('dialog.cancelplan h2'), 'Cancel your weekly plan?');
  assert.equal(await text('dialog.cancelplan p'), 'Future deliveries will stop. Any order already being prepared will still arrive.');
  assert.deepEqual(await evaluate('[...document.querySelectorAll("dialog.cancelplan button")].map(b=>[b.textContent,b.className])'),
    [['Keep my plan', 'btn'], ['Cancel plan', 'btn-text-danger']]);
  assert.equal(await evaluate('document.activeElement?.dataset.a'), 'keepplan', 'Keep my plan has focus');
  assert.equal(await evaluate('[...document.querySelectorAll("dialog[open]")].pop().classList.contains("cancelplan")'), true, 'on top of Manage');
  await shot('09-cancel-plan-sheet', null);
  await tap('dialog.cancelplan [data-a="keepplan"]'); await keptOpen('Keep my plan');
  await cancelOpen();
  for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: 180, y: 60, button: 'left', clickCount: 1 });
  await keptOpen('a tap outside');
  await cancelOpen(); assert.equal(await evaluate('appBack()'), true); await keptOpen('Android Back');
  await cancelOpen();
  for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await keptOpen('Escape');
  // a delivery already being prepared: the sheet says it still arrives (8 pm IST the day before, after the cutoff)
  const realNow = clock.now;
  clock.now = () => Date.parse(sat + 'T00:00:00Z') - 5.5 * 3600e3 - 4 * 3600e3;
  await reload(); await until('S.subs[0].upcoming.some(u=>u.locked)');
  await cancelOpen();
  assert.equal(await text('dialog.cancelplan p'), 'Future deliveries will stop. Any order already being prepared will still arrive.');
  await shot('10-cancel-plan-being-prepared', null);
  // Cancel plan: both sheets close, Deliveries shows no plan, and Back has nothing stale to go to
  await tap('dialog.cancelplan [data-a="confirmcancelplan"]');
  await until('!document.querySelector("dialog") && !S.manage && !S.cancelPlan && !NAV.busy && history.state.d===0 && !S.subs.length'); await settle();
  clock.now = realNow;
  assert.equal(await text('#toast'), 'Weekly plan cancelled');
  assert.equal((await api('/subs')).length, 0);
  assert.equal(await evaluate('!!' + q('.plan-card')), false);
  console.log('Cancel plan: own sheet; Keep my plan, tap outside, Android Back and Escape keep it; Cancel plan closes both sheets');

  // Wallet: the badge and the Wallet screen lead with what is AVAILABLE (balance minus money held for undelivered orders)
  await signIn('9876530005', 'Ezhil');
  await api('/admin/wallet', { phone: '9876530005', amount: 500 }, 'POST', true);
  const wPlan = await api('/subs', { date: sat, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'wallet' });
  await api('/orders', { date: slots[1].date, items: [{ variant_id: 1, qty: 1 }], pay: 'wallet', client_ref: 'uxp-held-1' }); // ₹165 held
  await reload();
  assert.deepEqual(await evaluate('[S.me.balance,S.me.reserved,S.me.available]'), [500, 165, 335]);
  assert.equal(await badge(), '₹335', 'the badge shows what is available'); assert.equal(await walletLabel(), 'Wallet, ₹335 available');
  await tap('nav.bottom-nav [data-t="wallet"]'); await until('S.tab==="wallet" && !!S.wallet && !S.wallet.loading && !!' + q('#wallet-balance')); await settle();
  assert.equal(await text('.wallet-balance'), 'Available ₹335 Total ₹500 · Held for upcoming orders ₹165 Held money is taken when the order is delivered.');
  await shot('11-wallet-available-and-held', null);
  console.log('Wallet: badge ₹335 available; the Wallet screen leads with Available, then Total and Held');

  // Checkout: the plan pays from the wallet, so Wallet is the default when what is available covers the order; never when it does not
  const coPay = () => evaluate('[S.co.pay, document.querySelector("[data-a=pay][aria-pressed=true]")?.dataset.p].join()');
  await addToCart(1); await checkout();
  assert.equal(await coPay(), 'wallet,wallet', '₹165 order, ₹335 available: Pay from wallet');
  await shot('12-checkout-wallet-default', '[data-a="pay"][data-p="wallet"]');
  await tap('.citem .step [data-a="qty"][data-id="1"][data-d="1"]'); await tap('.citem .step [data-a="qty"][data-id="1"][data-d="1"]'); await settle();
  assert.equal(await coPay(), 'cod,cod', '₹495 order, ₹335 available: Pay after delivery');
  await tap('.citem .step [data-a="qty"][data-id="1"][data-d="-1"]'); await tap('.citem .step [data-a="qty"][data-id="1"][data-d="-1"]'); await settle();
  assert.equal(await coPay(), 'wallet,wallet', 'covered again: back to the default');
  await tap('[data-a="pay"][data-p="cod"]'); await until('S.co.pay==="cod"'); await settle();
  await tap('.citem .step [data-a="qty"][data-id="1"][data-d="1"]'); await tap('.citem .step [data-a="qty"][data-id="1"][data-d="-1"]'); await settle();
  assert.equal(await coPay(), 'cod,cod', 'a choice the customer made is kept');
  await evaluate('history.back()'); await until('!S.sheet && !NAV.busy'); await settle();
  // a plan that pays on delivery: checkout starts on Pay after delivery even though the wallet covers it
  await api(`/subs/${wPlan.id}`, { pay: 'cod' }, 'PUT');
  await evaluate('S.co.picked=false'); await reload(); await checkout();
  assert.equal(await coPay(), 'cod,cod', 'plan pays on delivery: Pay after delivery');
  await evaluate('history.back()'); await until('!S.sheet && !NAV.busy'); await evaluate('S.cart={};saveCart();render()'); await settle();
  console.log('Checkout default: Wallet only when the plan pays from it and it covers the order');

  // Owner dashboard: "Mark whole batch as made" asks in the page, not with confirm()
  await evaluate('localStorage.nv_admin=' + JSON.stringify(process.env.ADMIN_KEY));
  await cdp('Page.navigate', { url: origin + '/admin' }); await until('!!' + q('[data-a="batchmade"]'));
  await evaluate('window.confirm = window.alert = () => { throw Error("browser popup used") }');
  await tap('[data-a="batchmade"]'); await until('!!' + q('[data-a="batchmadeyes"]'));
  assert.match(await evaluate(q('[data-a="batchmadeyes"]') + '.parentElement.innerText.replace(/\\s+/g," ")'), /Mark every order for this day as made and message customers\? Yes, mark as made Not now/);
  await tap('[data-a="batchmadeno"]'); await until('!!' + q('[data-a="batchmade"]') + ' && !' + q('[data-a="batchmadeyes"]'));
  await tap('[data-a="batchmade"]'); await tap('[data-a="batchmadeyes"]');
  await until('/orders marked as made/.test(document.getElementById("toast").textContent) && !!' + q('[data-a="batchmade"]'));
  console.log('Owner dashboard: batch confirmation in the page');

  assert.deepEqual(errors, []);
  console.log('PASS pre-launch UX fixes');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
