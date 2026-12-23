// Deliveries tab checks and screenshots at 360 px. Run with Node 22.13+ and desktop Chrome: node qa/check-deliveries-tab.mjs
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-dl-'));
const out = fileURLToPath(new URL('./deliveries-tab/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'local', DB: path.join(work, 'dl.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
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
  const deliveries = async () => { await tap('nav.bottom-nav [data-t="deliveries"]'); await until('S.tab==="deliveries" && !!' + q('.dl-page')); await settle(); };
  const addToCart = async id => { await tap('nav.bottom-nav [data-t="shop"]'); await tap(`.pcard [data-a="qty"][data-id="${id}"]`); };
  const checkout = async () => { await tap('header [data-a="open"]'); await until('S.sheet && !!' + q('.ctabar .btn')); await settle(); };
  const DSx = d => evaluate(`DS(${JSON.stringify(d)})`), DLx = d => evaluate(`DL(${JSON.stringify(d)})`);
  const slots = (await api('/slots?community_id=1')), [sat] = slots.map(s => s.date);
  const later = slots.slice(1).map(s => s.date);
  void later;

  // Tabs are Home · Deliveries · Account; old links to Orders or Every Week open Deliveries.
  assert.deepEqual(await evaluate('[...document.querySelectorAll("nav.bottom-nav button")].map(b=>b.innerText.trim())'), ['Home', 'Deliveries', 'Wallet', 'Account']);

  // 1. No plan, no orders: one card, "Order fresh paneer", and the weekly line.
  await signIn('9876521001', 'Asha');
  await deliveries();
  const empty = await text('.dl-page');
  assert.match(empty, /Nothing on the way yet Order fresh paneer Or get it every week and save 5%\./, empty);
  assert.equal(await evaluate('document.querySelectorAll(".dl-page .card").length'), 1);
  await shot('01-no-plan-no-orders', null);
  await evaluate("act.tab({t:'orders'})"); await until('S.tab==="deliveries"'); await evaluate("act.tab({t:'subs'})"); await until('S.tab==="deliveries"');
  await evaluate("nav.tab('orders')"); assert.equal(await evaluate('S.tab'), 'deliveries');
  console.log('Empty state and old tab links checked');

  // 13. Ghee only: Every week is not offered; a normal one-time order.
  await addToCart(3); await checkout();
  assert.ok(await evaluate(`[...document.querySelectorAll('.seg button')].find(b=>b.textContent==='Every week').disabled`), 'Every week is off for ghee');
  assert.match(await text('.ccard:nth-of-type(2)'), /Ghee is ordered when you need it\. Weekly plans are for paneer\./);
  await shot('13a-ghee-only-checkout', '.seg');
  assert.match(await evaluate(q('.ctabar .btn') + '.textContent'), /^Place order · ₹350$/);
  await tap('.ctabar .btn'); await until('!!S.done');
  assert.equal(await text('.done-next'), 'Delivery on ' + await DLx(sat));
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".ctabar .btn")].map(b=>b.textContent)'), ['View in Deliveries']);
  await shot('13b-ghee-only-confirmed', null);
  await tap('[data-a="donego"]'); await until('S.tab==="deliveries" && !!' + q('.next-card'));
  const gheeOrder = (await api('/orders'))[0];
  assert.equal(gheeOrder.total, 350); assert.equal(gheeOrder.sub_id, null); assert.equal((await api('/subs')).length, 0);
  assert.match(await text('.next-card'), /Ghee 250 ml.*₹350 · Pay after delivery.*You can cancel until.*Cancel/);
  await shot('13c-ghee-only-in-deliveries', '.next-card');
  console.log('Ghee-only order: one-time, ₹350');

  // Home "Start": scrolls to the products and pre-selects Every week at checkout.
  await tap('nav.bottom-nav [data-t="shop"]'); await tap('.subpromo [data-a="startweekly"]');
  await until('S.co.mode==="repeat" && document.activeElement?.id==="products"');
  await tap('.pcard [data-a="qty"][data-id="1"]'); await checkout();
  assert.equal(await evaluate(`[...document.querySelectorAll('.seg button')].find(b=>b.getAttribute('aria-pressed')==='true').textContent`), 'Every week');
  await back(); await until('!S.sheet'); await evaluate("S.cart={};saveCart();S.co.mode='once';render()");
  console.log('Home Start pre-selects Every week');

  // 10. Ghee is refused from a weekly plan by the server.
  assert.equal((await fetch(origin + '/api/subs', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify({ date: sat, items: [{ variant_id: 3, qty: 1 }], every: 1, pay: 'cod' }) })).status, 400);
  console.log('Ghee rejected from a weekly plan');

  // 11. Mixed cart, Every week: paneer weekly, ghee once with the first delivery; split shown and charged.
  await signIn('9876521002', 'Bala');
  await addToCart(1); await tap('.pcard [data-a="qty"][data-id="3"]'); await checkout();
  await evaluate("pickFreq('1')"); await settle();
  const order = await text('.ccard');
  assert.match(order, /Every week: Fresh Paneer 200 g.*This delivery only: Ghee 250 ml/, order);
  const sum = await evaluate(`[...document.querySelectorAll('.ccard')].at(-1).innerText.replace(/\\s+/g,' ')`);
  assert.match(sum, /Every week Paneer ₹165 Weekly saving \(5%\) −₹8 Per weekly delivery ₹157 This delivery only Ghee ₹350 Delivery fee Free First delivery total ₹507/, sum);
  assert.equal(await evaluate(q('.ctabar .btn') + '.textContent'), 'Start weekly plan · ₹507');
  assert.equal(await evaluate('document.querySelectorAll("[data-p=upi]").length'), 0, 'no UPI for a weekly plan');
  await shot('11a-mixed-cart-every-week', '.ccard', 'start');
  await shot('11b-mixed-cart-price-summary', '.ccard:last-of-type', 'end');
  await tap('.ctabar .btn'); await until('!!S.done');
  assert.match(await text('.done-next'), /^\d+ × Fresh Paneer 200 g, every Saturday\. First delivery Sat \d+ [A-Z][a-z]{2}\. Pay after delivery\. Once, with the first delivery: 1 × Ghee 250 ml\.$/); // round 3: the plan's summary
  await shot('11c-weekly-plan-started', null);
  const [bPlan] = await api('/subs'), bOrders = await api('/orders');
  assert.deepEqual(bPlan.items.map(i => [i.variant_id, i.qty]), [[1, 1]]); assert.equal(bPlan.per_delivery, 157);
  assert.deepEqual(bOrders.map(o => [o.date, o.total, o.sub_id]), [[sat, 350, null]]);
  console.log('Mixed cart: plan ₹157 a week (paneer), ghee ₹350 once on', sat);

  // 3. Plan + one-time order on the same date: one card under that date, both parts, one total.
  await tap('[data-a="donego"]'); await until('S.tab==="deliveries" && !!' + q('.next-card'));
  assert.equal(await evaluate(`document.querySelectorAll('.next-card[data-date="${sat}"]').length`), 1);
  const both = await text('.next-card');
  assert.match(both, new RegExp(`^Next delivery ${await DLx(sat)} Every week 1 × Fresh Paneer 200 g ₹157 · Pay after delivery .*Skip This delivery only 1 × Ghee 250 ml ₹350 · Pay after delivery .*Cancel Total ₹507 Add more to this delivery ›$`), both);
  // c. the weekly plan strip
  await evaluate('S.datesOpen=true;render()'); await settle(); // the dates start collapsed (qa/check-collapse-sections.mjs)
  assert.match(await text('.plan-card'), /^Your weekly plan Manage Saturdays 1 × Fresh Paneer 200 g · ₹157 · Pay after delivery Upcoming dates \(\d\) .* Changes apply to deliveries not yet being prepared\.$/);
  await shot('03-plan-and-one-time-same-date', null);

  // 4. Skip, then Undo from the toast.
  await tap(`.next-card [data-part="weekly"] [data-a="skip"]`); // a one-time order comes that day too: confirm first (qa/check-ux-prelaunch.mjs)
  await until('!!' + q('dialog.skipask[open]')); await tap('dialog.skipask [data-a="skippaneer"]');
  await until(`S.subs[0].upcoming[0].skipped && !!document.querySelector('#toast [data-a="toastAction"]')`);
  assert.equal(await evaluate('document.getElementById("toast").innerText.replace(/\\s+/g," ")'), `Skipped ${await DSx(sat)} Undo`);
  assert.ok(!(await evaluate('!!' + q('.next-card [data-part="weekly"]'))), 'the skipped weekly part is gone; the ghee still comes');
  const { data: toastShot } = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(out, '04a-skip-with-undo.png'), Buffer.from(toastShot, 'base64')); console.log('Captured 04a-skip-with-undo');
  await tap('#toast [data-a="toastAction"]'); await until('!S.subs[0].upcoming[0].skipped && !!' + q('.next-card [data-part="weekly"]'));
  await shot('04b-after-undo', '.next-card');
  console.log('Skip and Undo');

  // 5. Your weekly plan: one card under the delivery cards, with its Upcoming weekly dates inside; Skip / Undo there.
  assert.ok(await evaluate(`[...document.querySelectorAll('.dl-page > section.card')].pop()?.classList.contains('plan-card')`), 'plan card after the delivery cards');
  assert.equal(await text('.plan-card .plan-title'), 'Your weekly plan');
  assert.ok(await evaluate('!!' + q('.plan-card .cal') + ' && !' + q('[data-a="later"]')), 'dates shown in the card once opened');
  const laterRows = await evaluate(`[...document.querySelectorAll('.plan-card .cal .line b')].map(b=>b.textContent)`);
  assert.deepEqual(laterRows, await evaluate('S.subs[0].upcoming.slice(1, 5).map(u=>DS(u.date))'));
  await tap('.plan-card .line [data-a="skip"]'); await until('S.subs[0].upcoming[1].skipped && !!' + q('.plan-card [data-u="1"]'));
  await shot('05-upcoming-weekly-dates', '.plan-card');
  await tap('.plan-card [data-u="1"]'); await until('!S.subs[0].upcoming[1].skipped');
  console.log('Upcoming weekly dates:', laterRows.join(', '));

  // 6. Manage > Pause > Resume; the sheet follows Back.
  await tap('.plan-card [data-a="manage"]'); await until('!!' + q('dialog.manage[open]'));
  const manage = await text('dialog.manage');
  // Manage order: Change items, Payment method, Delivery day, then "Pause or cancel weekly plan", collapsed
  assert.match(manage, /^Your weekly plan Change items Fresh Paneer 200 g.*Add a product › Payment method Wallet( ₹\d+ · Tap to add money)? Pay after delivery Delivery day [A-Z][a-z]+days Change day Pause or cancel weekly plan$/, manage);
  assert.equal(await evaluate(q('dialog.manage [data-a="managebreak"]') + '.getAttribute("aria-expanded")'), 'false');
  await tap('dialog.manage [data-a="managebreak"]'); await until(q('#manage-break') + '.hidden===false');
  assert.match(await text('dialog.manage'), /Pause or cancel weekly plan Pause .*Pause 2 deliveries.*Until I resume.*Cancel plan$/);
  await shot('06b-manage-need-a-break', '#manage-break', 'end');
  await tap('dialog.manage [data-a="managebreak"]'); await until(q('#manage-break') + '.hidden===true');
  await shot('06a-manage-sheet', null, 'center');
  await back(); await until('!document.querySelector("dialog") && !S.manage && S.tab==="deliveries"');
  const days = await evaluate('S.subs[0].upcoming.filter(u=>!u.locked).map(u=>DS(u.date))');
  await tap('.plan-card [data-a="manage"]'); await tap('dialog.manage [data-a="managebreak"]'); await tap('dialog.manage [data-w="d2"]');
  await until('S.subs[0]?.paused===true && !document.querySelector("dialog")'); await settle();
  assert.equal(await evaluate('[S.tab, S.sub, S.manage, !!history.state?.L?.some(l=>l.k==="manage")]').then(JSON.stringify), JSON.stringify(['deliveries', null, null, false]));
  assert.match(await text('.plan-card'), new RegExp(`^Your weekly plan Resume Paused · Back on ${days[2]} .*Manage plan`));
  await shot('06b-paused-strip', '.plan-card');
  await tap('.plan-card [data-a="resume"]'); await until('S.subs[0]?.paused===false && !!' + q('.plan-card [data-a="manage"]'));
  console.log('Manage > Pause 2 > Resume; back on', days[2]);

  // 7. "Every week" again with a plan: never a second plan; confirm, then the items join it.
  await addToCart(2); await checkout(); await evaluate("pickFreq('1')"); await settle();
  assert.equal(await evaluate(q('.ctabar .btn') + '.textContent'), 'Add to weekly plan');
  // the plan line says what the plan becomes and what is in it (no "now → after" arrow)
  const planAfter = await text('.plan-after');
  assert.match(planAfter, new RegExp(`^Your weekly plan becomes ₹${565 - Math.round(565 * 0.05)} per delivery \\(1 × Fresh Paneer 200 g, 1 × .+\\)$`), planAfter);
  await tap('.ctabar .btn'); await until('!!' + q('dialog[open] [data-a="addplan"]'));
  assert.equal(await text('#plan-confirm-title'), `Add these to your weekly plan from ${await DSx(sat)}?`);
  await shot('07a-add-to-weekly-plan', null);
  await tap('[data-a="addplan"]'); await until('S.done?.kind==="add"');
  assert.equal(await text('.done-next'), `From ${await DLx(sat)}.`);
  await shot('07b-added-to-weekly-plan', null);
  const plans = await api('/subs');
  assert.equal(plans.length, 1, 'still one plan');
  assert.deepEqual(plans[0].items.map(i => [i.variant_id, i.qty]), [[1, 1], [2, 1]]);
  assert.equal(plans[0].per_delivery, 565 - Math.round(565 * 0.05));
  await tap('[data-a="donego"]'); await until('S.tab==="deliveries" && !!' + q('.plan-card'));
  console.log('Second Every week joined the plan: ₹' + plans[0].per_delivery + ' a week');
  // Account has no "Fresh Paneer, Every Week" row any more: the weekly plan lives in Deliveries and on the Home card.
  await tap('nav.bottom-nav [data-t="account"]'); await until('S.tab==="account" && !topScreen()');
  assert.equal(await evaluate('!!' + q('.menu [data-a="openplan"]')), false, 'no weekly plan row in Account');
  await tap('nav.bottom-nav [data-t="deliveries"]'); await until('S.tab==="deliveries" && !topScreen()');

  // 12. Adding to a delivery already coming: chosen by default; it shows inside that date's card.
  await signIn('9876521003', 'Chitra');
  await api('/subs', { date: sat, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'cod' });
  await evaluate('refresh().then(render)'); await deliveries();
  // 2. plan only
  assert.match(await text('.next-card'), new RegExp(`^Next delivery ${await DLx(sat)} 1 × Fresh Paneer 200 g ₹157 · Pay after delivery You can skip until .* Skip Add more to this delivery ›$`));
  await shot('02-plan-only', null);
  await tap('.next-card [data-a="tab"][data-t="shop"]'); await until('S.tab==="shop"');
  await tap('.pcard [data-a="qty"][data-id="3"]'); await checkout();
  assert.equal(await evaluate(q('.radio.on[data-a="date"]') + '?.innerText.split("\\n")[0]'), `Add to your ${await DSx(sat)} delivery`);
  assert.equal(await evaluate('S.co.date'), sat);
  await shot('12a-add-to-coming-delivery', '.radio.on[data-a="date"]');
  await tap('.ctabar .btn'); await until('!!S.done'); await tap('[data-a="donego"]'); await until('S.tab==="deliveries" && !!' + q('.next-card'));
  assert.equal(await evaluate(`document.querySelectorAll('.next-card[data-date="${sat}"]').length`), 1, 'one card for that date');
  assert.equal(await evaluate('document.querySelectorAll(".next-card").length'), 1, 'not a separate delivery');
  assert.match(await text('.next-card'), /Every week 1 × Fresh Paneer 200 g ₹157 .*This delivery only 1 × Ghee 250 ml ₹350 .*Total ₹507/);
  await shot('12b-added-in-one-card', '.next-card');
  console.log('Added ghee to the', sat, 'delivery: one card, ₹507');
  // A plan made before the rule that already holds ghee keeps working: the ghee can stay or go down, never up.
  const cPlan = (await api('/subs'))[0];
  const db = new DatabaseSync(process.env.DB); db.prepare('insert into sub_items values(?,?,?)').run(cPlan.id, 3, 1); db.close();
  await evaluate('refresh().then(render)'); await settle();
  await tap('.plan-card [data-a="manage"]'); await until('!!' + q('dialog.manage[open]'));
  assert.ok(await evaluate(q('dialog.manage [data-a="subqty"][data-v="3"][data-d="1"]') + '.disabled'), 'no adding ghee');
  assert.match(await text('dialog.manage'), /Ghee 250 ml ₹350 each · ghee is no longer weekly/);
  await shot('10-older-plan-with-ghee', 'dialog.manage .vrow', 'center');
  await back(); await until('!S.manage');
  const patchC = async items => (await fetch(origin + '/api/subs/' + cPlan.id, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify({ action: 'items', items }) })).status;
  assert.equal(await patchC([{ variant_id: 1, qty: 2 }, { variant_id: 3, qty: 1 }]), 200);
  assert.equal(await patchC([{ variant_id: 1, qty: 2 }, { variant_id: 3, qty: 2 }]), 400);
  assert.equal(await patchC([{ variant_id: 1, qty: 1 }]), 200); // removing the ghee is fine
  console.log('Older plan with ghee: kept, can go down, not up');

  // 8. Wallet plan covering fewer than 3 deliveries: one notice on Deliveries and Home; Add opens Add money filled in.
  await signIn('9876521004', 'Devi');
  await api('/admin/wallet', { phone: '9876521004', amount: 400 }, 'POST', true);
  await api('/subs', { date: sat, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'wallet' });
  await evaluate('refresh().then(render)'); await deliveries();
  const note = 'Your wallet covers 2 more deliveries. Add money or switch to pay after delivery.';
  assert.equal(await text('.dnotice p'), note);
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".dnotice .btn")].map(b=>b.textContent)'), ['Add ₹80', 'Switch to pay after delivery']);
  assert.equal(await evaluate('document.querySelectorAll(".dnotice,.wallet-low").length'), 1, 'one wallet notice');
  await shot('08a-wallet-notice-deliveries', '.dnotice');
  await tap('nav.bottom-nav [data-t="shop"]'); await until('!!' + q('.dnotice'));
  assert.equal(await text('.dnotice p'), note); assert.equal(await evaluate('document.querySelectorAll(".dnotice,.wallet-low").length'), 1);
  await shot('08b-wallet-notice-home', '.dnotice');
  await tap('.dnotice [data-a="walletTopup"]'); await until('!!' + q('#wallet-amount') + ' && !S.wallet.loading');
  assert.equal(await evaluate(q('#wallet-amount') + '.value'), '80'); // ₹71 short, suggested as ₹80 (rounded up to ₹10)
  await shot('08c-add-money-prefilled', '.wallet-panel');
  await tap('#wallet-add'); await tap('[data-a="walletContinue"]'); await until('S.wallet.flow?.stage==="provider" && !S.wallet.flow.busy');
  // paid: the payment sheet closes by itself, "₹80 added" shows with Done, and Done returns to Home, where Add was tapped
  await tap('[data-result="Success"]'); await until('S.wallet?.added===80 && !document.querySelector("dialog") && !!' + q('[data-a="walletDone"]'));
  await shot('08d-money-added', '.wallet-added');
  await tap('[data-a="walletDone"]'); await until('S.tab==="shop" && !S.wallet && !!' + q('.pcard')); await settle();
  assert.equal(await evaluate('document.querySelectorAll(".dnotice").length'), 0, '₹480 covers 3 deliveries: no notice');
  await deliveries(); assert.equal(await evaluate('document.querySelectorAll(".dnotice").length'), 0);
  // switch to pay after delivery from the notice (balance lowered again)
  await api('/admin/wallet', { phone: '9876521004', amount: -200 }, 'POST', true);
  await evaluate('refresh().then(render)'); await until('!!' + q('.dnotice [data-a="switchcod"]'));
  assert.equal(await text('.dnotice p'), 'Your wallet covers 1 more delivery. Add money or switch to pay after delivery.');
  await tap('.dnotice [data-a="switchcod"]'); await until('S.subs[0].pay_method==="cod" && !' + q('.dnotice'));
  // Manage: below one delivery, Wallet is not disabled; it offers to add money (qa/check-wallet-inline-topup.mjs)
  await api('/admin/wallet', { phone: '9876521004', amount: -200 }, 'POST', true); await evaluate('refresh().then(render)'); await settle();
  await tap('.plan-card [data-a="manage"]'); await until('!!' + q('dialog.manage[open]'));
  assert.equal(await evaluate(q('dialog.manage [data-p="wallet"]') + '.disabled'), false, 'wallet never disabled');
  assert.match(await text('dialog.manage [data-p="wallet"]'), /^Wallet ₹\d+ · Tap to add money$/);
  await back(); await until('!S.manage');
  console.log('Wallet notice, Add ₹80 (prefilled), back to Home, Switch to pay after delivery');

  // 9. A weekly delivery the wallet could not pay: not charged, and the customer is told on that delivery.
  await signIn('9876521005', 'Esha');
  await api('/admin/wallet', { phone: '9876521005', amount: 200 }, 'POST', true);
  const ePlan = await api('/subs', { date: sat, items: [{ variant_id: 1, qty: 1 }], every: 1, pay: 'wallet' });
  await api('/admin/wallet', { phone: '9876521005', amount: -100 }, 'POST', true);
  const realNow = clock.now;
  clock.now = () => Date.parse(sat + 'T00:00:00Z') - 5.5 * 3600e3 - 4 * 3600e3; // 8 pm IST the day before, after the cutoff
  await api('/admin/production?date=' + sat, undefined, 'GET', true);
  clock.now = realNow;
  const shortOrder = (await api('/orders')).find(o => o.sub_id === ePlan.id);
  assert.deepEqual([shortOrder.pay_method, shortOrder.paid, shortOrder.wallet_short], ['cod', 0, 1]);
  await evaluate('refresh().then(render)'); await deliveries();
  const msg = 'Not charged: your wallet was short. Add money or pay after delivery.';
  assert.equal(await text('.next-card .short-note'), msg);
  assert.equal(await text('.dnotice p'), msg); assert.equal(await evaluate('document.querySelectorAll(".dnotice,.wallet-low").length'), 1);
  await shot('09-wallet-short-delivery', null);
  console.log('Wallet-short delivery: not charged, message on the delivery and one notice');
  // (review) on its delivery day adding money no longer helps: the notice and the card say pay after delivery, no Add money
  const todayIst = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  let sdb = new DatabaseSync(process.env.DB); sdb.prepare('update orders set date=? where id=?').run(todayIst, shortOrder.id); sdb.close();
  await evaluate('refresh().then(render)'); await settle();
  const podMsg = 'Not charged: your wallet was short. You can pay for this one after delivery.';
  assert.equal(await text('.dnotice p'), podMsg);
  assert.equal(await evaluate('!!' + q('.dnotice [data-a="walletTopup"]')), false, 'no Add money on the delivery day');
  assert.equal(await text(`.next-card[data-date="${todayIst}"] .short-note`), podMsg);
  await shot('09b-wallet-short-on-delivery-day', '.dnotice', 'start');
  sdb = new DatabaseSync(process.env.DB); sdb.prepare('update orders set date=? where id=?').run(sat, shortOrder.id); sdb.close();
  await evaluate('refresh().then(render)'); await settle();
  assert.equal(await text('.dnotice p'), msg, 'before the day: Add money is offered again');
  console.log('Wallet-short delivery on its day: pay-on-delivery wording, no Add money');
  // (review) the plan switched to Pay after delivery: adding money would not move the order back, so it isn't offered
  await api(`/subs/${ePlan.id}`, { pay: 'cod' }, 'PUT');
  await evaluate('refresh().then(render)'); await until('S.subs[0]?.pay_method==="cod"'); await settle();
  assert.equal(await text('.dnotice p'), podMsg);
  assert.equal(await evaluate('!!' + q('.dnotice [data-a="walletTopup"]')), false, 'no Add money once the plan pays on delivery');
  assert.equal(await text(`.next-card[data-date="${sat}"] .short-note`), podMsg);
  console.log('Wallet-short delivery after switching the plan to pay after delivery: no Add money');

  assert.deepEqual(errors, []);
  console.log('PASS deliveries tab');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
