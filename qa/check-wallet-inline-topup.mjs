// Add money inline: tapping Wallet when it is short, at 360 px. Run with Node 22.13+ and desktop Chrome: node qa/check-wallet-inline-topup.mjs
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
import assert from 'node:assert/strict';
const sug = n => Math.max(50, Math.ceil(n / 10) * 10); // what the app suggests adding: at least the ₹50 minimum, rounded up to ₹10
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-qtop-'));
const out = fileURLToPath(new URL('./wallet-inline-topup/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'local', DB: path.join(work, 'qtop.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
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
    topup:!!S.wallet?.topup, login:S.loginOpen, dayreq:!!S.dayReq, qtop:!!S.wallet?.inline, dialog:!!document.querySelector('dialog[open]'), h:(document.querySelector('h1,h2')?.textContent||'').trim()})`);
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

  const toastText = () => evaluate('document.getElementById("toast").textContent');
  const pay = async outcome => { // Add money on the sheet, then the test payment
    await tap('#wallet-add'); await until('S.wallet?.flow?.stage==="confirm"');
    await tap('[data-a="walletContinue"]'); await until('S.wallet?.flow?.stage==="provider"');
    await tap(`[data-a="walletOutcome"][data-result="${outcome}"]`);
  };
  const openSheet = async selector => { await tap(selector); await until('!!S.wallet?.inline && !S.wallet.loading && !!' + q('dialog.qtop #wallet-amount')); await settle(); };
  const chipLabels = () => evaluate(`[...document.querySelectorAll('dialog.qtop [data-a="walletPreset"]')].map(b=>b.textContent)`);

  // 1. Weekly plan, wallet ₹0: Manage > Wallet is not disabled and offers to add money.
  await signIn('9876533001', 'Meena');
  const plan = await api('/subs', { date: first, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'cod' });
  await evaluate('refresh().then(render)'); await settle();
  const per = (await api('/subs'))[0].per_delivery, inrx = n => evaluate(`inr(${n})`);
  await tabTo('deliveries');
  await tap('.plan-card [data-a="manage"]'); await until('!!' + q('dialog.manage[open]'));
  const walletChip = 'dialog.manage [data-a="subpay"][data-p="wallet"]';
  assert.equal(await evaluate(q(walletChip) + '.disabled'), false, 'never disabled');
  assert.equal(await text(walletChip), 'Wallet ₹0 · Tap to add money');
  assert.ok(!(await text('dialog.manage')).includes('Wallet can pay'), 'no rule line');
  await shot('01-manage-wallet-short', walletChip);
  // Back closes the Add money sheet first, back to Manage
  await sweep('Manage > Wallet > Add money', () => openSheet(walletChip));
  await sweep('Manage > Wallet > Add money, close button', () => openSheet(walletChip), 1, ['dialog.qtop [data-a="walletInlineClose"]']);
  assert.equal(await evaluate('[topLayer()?.k, !!S.manage].join()'), 'manage,true', 'Manage still open');
  await openSheet(walletChip);
  assert.equal(await evaluate(q('#wallet-amount') + '.value'), String(sug(3 * per)), 'enough for 3 deliveries');
  assert.deepEqual(await chipLabels(), [`1 delivery (${await inrx(sug(per))})`, `3 deliveries (${await inrx(sug(3 * per))})`, '₹500', '₹1,000']);
  await shot('02-plan-add-money-sheet', 'dialog.qtop', 'end');
  // failed: nothing changes, Pay after delivery stays
  await pay('Failed'); await until('S.wallet?.flow?.stage==="failed"');
  await tap('[data-a="walletClose"]'); await until('topLayer()?.k==="qtop" && !S.wallet.flow && !NAV.busy');
  await tap('dialog.qtop [data-a="walletInlineClose"]'); await until('topLayer()?.k==="manage" && !S.wallet && !NAV.busy'); await settle();
  assert.equal((await api('/subs'))[0].pay_method, 'cod'); assert.equal((await api('/wallet/summary')).available, 0);
  assert.equal(await evaluate(q('dialog.manage [data-p="cod"]') + '.getAttribute("aria-pressed")'), 'true', 'Pay after delivery stays selected');
  // pending: nothing changes either
  await openSheet(walletChip); await pay('Pending'); await until('S.wallet?.flow?.stage==="pending"');
  await tap('[data-a="walletClose"]'); await until('topLayer()?.k==="qtop" && !NAV.busy');
  await back(); await until('topLayer()?.k==="manage" && !S.wallet && !NAV.busy');
  assert.equal((await api('/subs'))[0].pay_method, 'cod');
  // a top-up that still does not cover one delivery: the money is added, the plan stays Pay after delivery, the reason is shown
  await openSheet(walletChip);
  await evaluate(`(()=>{const i=${q('#wallet-amount')};i.value='50';i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await pay('Success');
  await until('!S.wallet && topLayer()?.k==="manage" && !NAV.busy && /added/.test(document.getElementById("toast").textContent)'); await settle();
  assert.equal(await toastText(), '₹50 added. Your wallet does not cover one delivery. Add money first, or keep Pay after delivery.');
  assert.equal((await api('/subs'))[0].pay_method, 'cod'); assert.equal((await api('/wallet/summary')).available, 50);
  assert.equal(await text(walletChip), 'Wallet ₹50 · Tap to add money');
  assert.equal(await evaluate(q('dialog.manage [data-p="cod"]') + '.getAttribute("aria-pressed")'), 'true');
  // the sheet then fills in what is still needed for 3 deliveries
  await openSheet(walletChip);
  assert.equal(await evaluate(q('#wallet-amount') + '.value'), String(sug(3 * per - 50)));
  assert.deepEqual(await chipLabels(), [`1 delivery (${await inrx(sug(per - 50))})`, `3 deliveries (${await inrx(sug(3 * per - 50))})`, '₹500', '₹1,000']);
  // a double tap on Add money opens the payment sheet once
  const dAdd = await evaluate('history.state.d');
  await dbl('#wallet-add'); await until('S.wallet?.flow?.stage==="confirm"'); await sleep(300);
  assert.equal(await evaluate('history.state.d'), dAdd + 1, 'one entry for the payment sheet');
  assert.equal(await evaluate('document.querySelectorAll("dialog[open]").length'), 2, 'Manage and the payment sheet');
  // success: both sheets close, Wallet is selected and saved, Manage stays open. A Back still on its way when the
  // payment is confirmed is waited for: the sheet never stays stuck.
  await tap('[data-a="walletContinue"]'); await until('S.wallet?.flow?.stage==="provider"');
  await evaluate('navWait()'); await tap('[data-a="walletOutcome"][data-result="Success"]');
  await until('!S.wallet && S.subs[0]?.pay_method==="wallet" && topLayer()?.k==="manage" && !NAV.busy && !!' + q('dialog.manage[open]'), 'sheet closes after the Back on its way'); await settle();
  assert.equal(await toastText(), `${await inrx(sug(3 * per - 50))} added. Your plan now pays from wallet.`);
  assert.equal(await evaluate('history.state.d'), 1, 'only Manage is open');
  assert.equal((await api('/subs'))[0].pay_method, 'wallet', 'saved on the server');
  assert.equal(await evaluate(q(walletChip) + '.getAttribute("aria-pressed")'), 'true');
  await shot('03-plan-wallet-saved', walletChip);
  // a reload while the Add money sheet is open: the app starts on Home, nothing left open, nothing changed
  await evaluate('openInlineTopup(planTopup("plan", String(S.subs[0].id), S.subs[0].per_delivery))'); // the plan already pays from wallet now
  await until('!!S.wallet?.inline && !S.wallet.loading && !!' + q('dialog.qtop #wallet-amount'));
  await reload();
  assert.deepEqual(await evaluate('history.state'), { nv: 1, tab: 'shop', L: [], d: 0 });
  assert.equal(await evaluate('[!!S.wallet, !!document.querySelector("dialog"), S.tab].join()'), 'false,false,shop');
  assert.equal(await evaluate('(nav.back(), NAV.busy)'), false, 'Back on Home does nothing more in the app');
  assert.equal((await api('/subs'))[0].pay_method, 'wallet');
  console.log('1. Plan: Wallet ₹0 > Add money (' + 3 * per + ' prefilled) > failed and pending keep Pay on delivery > success saves Wallet');

  // 2. Checkout, one-time order, wallet short: Wallet offers to add the shortfall; then it is selected and the order placed.
  await signIn('9876533002', 'Nila');
  await api('/admin/wallet', { phone: '9876533002', amount: 100 }, 'POST', true);
  await evaluate('refresh().then(render)'); await settle();
  await cartOf({ 3: 1 }); await openCheckout();
  const total = await evaluate('checkoutPayable()'), short = total - 100;
  const walletOpt = '.ccard [data-a="pay"][data-p="wallet"]';
  assert.equal(await evaluate(q(walletOpt) + '.disabled'), false);
  assert.equal(await text(walletOpt), 'Pay from wallet ₹100 · Tap to add money');
  assert.equal(await evaluate('S.co.pay'), 'cod');
  await shot('04-checkout-wallet-short', walletOpt);
  await sweep('checkout > Wallet > Add money', () => openSheet(walletOpt));
  await openSheet(walletOpt);
  assert.equal(await evaluate(q('#wallet-amount') + '.value'), String(short), 'the shortfall for this order');
  assert.deepEqual(await chipLabels(), ['₹500', '₹1,000'], 'no delivery chips for a one-time order');
  await shot('05-checkout-add-money-sheet', 'dialog.qtop', 'end');
  await pay('Failed'); await until('S.wallet?.flow?.stage==="failed"');
  await tap('[data-a="walletClose"]'); await until('topLayer()?.k==="qtop" && !NAV.busy');
  await back(); await until('topLayer()?.k==="co" && !S.wallet && !NAV.busy'); await settle();
  assert.equal(await evaluate('S.co.pay'), 'cod', 'failed: Pay after delivery stays');
  await openSheet(walletOpt); await pay('Success');
  await until('!S.wallet && S.co.pay==="wallet" && topLayer()?.k==="co" && !NAV.busy'); await settle();
  assert.equal(await toastText(), `${await inrx(short)} added. You can pay from wallet.`);
  assert.equal(await text(walletOpt), `Pay from wallet (${await inrx(total)} available)`); // selected: the set-aside note sits under it
  assert.equal(await text('.wallet-hold'), `${await inrx(total)} is set aside now and taken from your wallet after delivery. Cancel by ${await evaluate(`T(S.slots.find(s=>s.date===S.co.date).cutoff)`)} and it's freed up again.`);
  await shot('06-checkout-wallet-selected', walletOpt);
  await tap('.ctabar .btn'); await until('!!S.done && topScreen()?.k==="done"');
  const placed = (await api('/orders')).find(o => o.total === total);
  assert.equal(placed.pay_method, 'wallet', 'order placed on the wallet');
  console.log('2. Checkout: Wallet ₹100 > Add ₹' + short + ' > failed keeps Pay on delivery > success selects Wallet > order #' + placed.id + ' placed on wallet');

  // 4. (review finding 4) A wallet plan with paneer and ghee in the cart: after "Add ₹X" for the plan, checkout keeps
  // Pay after delivery for the ghee, so the plan's top-up is not undone by also counting the ghee.
  await tap('[data-a="donego"]'); await until('!topScreen() && !NAV.busy');
  await signIn('9876533004', 'Pavithra');
  await api('/admin/wallet', { phone: '9876533004', amount: per }, 'POST', true);
  await api('/subs', { date: first, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'wallet' });
  await evaluate('refresh().then(render)'); await settle();
  await cartOf({ 1: 3, 3: 1 }); await openCheckout(); await evaluate("pickFreq('1')"); await settle(); // the top-up (to cover 4 paneer a week) is more than the ghee
  assert.equal(await evaluate('S.co.pay'), 'cod');
  await tap('.ccard [data-a="walletTopup"]'); await until('!!S.wallet?.topup && !S.wallet.loading && !!' + q('#wallet-add'));
  await tap('#wallet-add'); await tap('[data-a="walletContinue"]'); await until('S.wallet?.flow?.stage==="provider"');
  await tap('[data-a="walletOutcome"][data-result="Success"]'); await until('!!' + q('[data-a="walletDone"]'));
  await tap('[data-a="walletDone"]'); await until('topScreen()?.k==="co" && !S.wallet && !NAV.busy'); await sleep(400); await settle();
  assert.equal(await evaluate('S.co.pay'), 'cod', 'Pay after delivery kept for the ghee');
  assert.equal(await evaluate(q('.ctabar .btn') + '.disabled'), false, 'Add to weekly plan is not blocked again');
  assert.equal(await evaluate('!!' + q('.ccard .short-note')), false, 'no new shortfall');
  await pressBack('4. leave checkout'); await cartOf({});
  console.log('4. Wallet plan + ghee: plan top-up keeps Pay on delivery and the button enabled');

  // 3. A new weekly plan at checkout: plan chips, prefilled for 3 deliveries.
  await signIn('9876533003', 'Oviya');
  await cartOf({ 1: 1 }); await openCheckout(); await evaluate("pickFreq('1')"); await settle();
  await openSheet(walletOpt);
  const labels = await chipLabels();
  assert.ok(labels[0].startsWith('1 delivery (') && labels[1].startsWith('3 deliveries ('), labels.join());
  await back(); await until('topLayer()?.k==="co" && !S.wallet && !NAV.busy');
  console.log('3. New weekly plan at checkout: ' + labels.join(', '));

  assert.deepEqual(errors, []);
  console.log('PASS wallet inline top-up (' + presses + ' Back presses)');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
