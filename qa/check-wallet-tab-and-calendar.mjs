// Wallet tab with its balance badge, and Home's delivery schedule, at 360 px. Run with Node 22.13+ and desktop Chrome: node qa/check-wallet-tab-and-calendar.mjs
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-wtab-'));
const out = fileURLToPath(new URL('./wallet-tab-and-calendar/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'local', DB: path.join(work, 'wtab.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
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
  const tabTo = async t => { await tap(`nav.bottom-nav [data-t="${t}"]`); await until(`S.tab==="${t}" && !topScreen() && !NAV.busy`); await settle(); };
  const badge = () => evaluate(`document.querySelector('nav.bottom-nav [data-t="wallet"] .tab-badge')?.textContent ?? null`);
  async function tapTargets(scope) { // every control in scope is at least 44 px each way
    const small = await evaluate(`[...document.querySelectorAll(${JSON.stringify(scope)})].map(e=>{const b=e.getBoundingClientRect();return [e.getAttribute('aria-label')||e.textContent.trim(),Math.round(b.width),Math.round(b.height)]}).filter(x=>x[1]<44||x[2]<44)`);
    assert.deepEqual(small, [], 'tap targets under 44 px');
  }

  // 1. Guest: four tabs, no badge; Wallet asks to sign in, then the Wallet tab opens
  assert.deepEqual(await evaluate('[...document.querySelectorAll("nav.bottom-nav button")].map(b=>b.innerText.trim())'), ['Home', 'Deliveries', 'Wallet', 'Account']);
  assert.equal(await badge(), null, 'no badge for guests');
  await tapTargets('nav.bottom-nav button');
  await tap('nav.bottom-nav [data-t="wallet"]'); await until('topScreen()?.k==="login" && !!' + q('#phone'));
  assert.match(await text(), /Sign in to see your wallet\./);
  await shot('01-guest-wallet-sign-in');
  const phone = '9876521001'; // a customer with an address (a brand-new one is asked for it first, as before)
  { const { dev_code } = await api('/otp', { phone }); ({ token } = await api('/login', { phone, code: dev_code, name: 'Kavya' })); await api('/me', { community_id: 1, flat: 'K-001' }, 'PUT'); token = null;
    clock.now = () => Date.now() + 120e3; } // past the resend wait for that code
  await evaluate(`document.getElementById('phone').value='${phone}'`); await tap('[data-a="otp"]');
  await until('!!S.devCode && !!' + q('#code'));
  await evaluate(`document.getElementById('code').value=S.devCode`); await tap('[data-a="login"]');
  await until('S.me?.phone==="' + phone + '" && S.tab==="wallet" && !topScreen() && !!S.wallet && !S.wallet.loading && !!' + q('#wallet-balance'));
  assert.equal(await evaluate('[history.state.tab, history.state.d, !!document.querySelector(".wallet-header [data-a=back2]"), !!document.querySelector("main.wallet-tab")].join()'), 'wallet,0,false,true', 'the Wallet tab, no Back arrow');
  assert.equal(await badge(), null, '₹0 and nothing ever in the wallet: no badge (qa/check-ux-prelaunch.mjs)');
  token = await evaluate('S.token');
  console.log('Guest: Wallet tab asks to sign in, then shows the Wallet tab; no badge at ₹0 with no wallet history');

  // 2. Badge after a top-up on the Wallet tab
  await tap('[data-a="walletPreset"][data-n="500"]'); await tap('#wallet-add'); await tap('[data-a="walletContinue"]');
  await until('S.wallet.flow?.stage==="provider" && !S.wallet.flow.busy'); await tap('[data-result="Success"]');
  await until('S.wallet.flow?.stage==="succeeded" && !S.wallet.flow.busy');
  await until(`document.querySelector('nav.bottom-nav [data-t="wallet"] .tab-badge')?.textContent==='₹500'`);
  await tap('dialog [data-a="walletClose"]'); await until('!S.wallet.flow && !NAV.busy');
  assert.equal(await evaluate('[S.tab, history.state.d].join()'), 'wallet,0');
  assert.equal(await evaluate(`document.querySelector('nav.bottom-nav [data-t="wallet"]').getAttribute('aria-label')`), 'Wallet, ₹500 available');
  await shot('02-wallet-tab-badge-after-top-up');
  // the Account page has no Wallet row any more
  await tabTo('account'); assert.equal(await evaluate('!!' + q('[data-a="goto"][data-s="wallet"]')), false);
  // Back from the Wallet tab's history page returns to the Wallet tab
  await tabTo('wallet'); await until('!S.wallet?.loading && !!' + q('[data-s="wallet-history"]'));
  await tap('[data-s="wallet-history"]'); await until('S.sub==="wallet-history"'); await back();
  await until('S.tab==="wallet" && !S.sub && !!' + q('#wallet-balance'));
  console.log('Badge ₹500 after a top-up; Account has no Wallet row; Back from history returns to the Wallet tab');

  // 3. Calendar: a Saturday plan (one week skipped) and a one-time ghee order
  const IST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const add = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
  await tabTo('shop'); // no plan yet: Home offers one
  assert.equal(await evaluate('!!' + q('.subpromo [data-a="startweekly"]')), true, 'without a plan: the Every Week card');
  const slots = await api('/slots?community_id=1');
  const sat = slots.find(s => new Date(s.date).getUTCDay() === 6).date;
  const plan = await api('/subs', { date: sat, items: [{ variant_id: 1, qty: 2 }], every: 1, pay: 'cod' }); // "2 × Fresh Paneer 200 g"
  const skipped = add(sat, 7);
  await api(`/subs/${plan.id}/skip`, { date: skipped });
  const sun = slots.find(s => new Date(s.date).getUTCDay() === 0 && s.date > sat).date;
  // a long one-time order: four packs, so the day line has to shorten the item names
  const once = await api('/orders', { date: sun, items: [{ variant_id: 3, qty: 1 }, { variant_id: 4, qty: 2 }, { variant_id: 2, qty: 1 }, { variant_id: 1, qty: 3 }], pay: 'cod' });
  await tabTo('shop'); await evaluate('refresh().then(render)'); await until('!!' + q('.cal-card'));
  await tap('[data-a="caltoggle"]'); await until('!!' + q('.cal-strip')); // the schedule starts as a short card (qa/check-collapse-sections.mjs)
  assert.equal(await evaluate('!!' + q('.strip')), false, 'the next-delivery strip is replaced');
  assert.equal(await evaluate('!!' + q('.subpromo') + ' || /Your weekly plan ·/.test(document.body.innerText)'), false, 'with a plan: no plan bar and no Every Week card');
  const today = IST(), mon = add(today, -((new Date(today).getUTCDay() + 6) % 7));
  const strip = () => evaluate(`[...document.querySelectorAll('.cal-strip button')].map(b=>[b.dataset.d,b.querySelector('i').className,b.classList.contains('today'),b.getAttribute('aria-pressed')==='true'])`);
  let cells = await strip();
  assert.equal(cells.length, 7); assert.equal(cells[0][0], mon, 'week starts on Monday');
  assert.deepEqual(cells.filter(c => c[2]).map(c => c[0]), [today], 'today highlighted');
  // the selected day defaults to the next delivery: the first Saturday of the plan
  assert.deepEqual(cells.filter(c => c[3]).map(c => c[0]), [sat]);
  // the day under the strip, as "line 1 / line 2"
  const line = () => evaluate(`[...document.querySelectorAll('.cal-day p')].map(p=>p.textContent.replace(/\\s+/g,' ').trim()).join(' / ')`);
  const itemsFit = () => evaluate(`(()=>{const ci=${q('.cal-day .ci')},l2=${q('.cal-day .cl2')},card=${q('.cal-card')}.getBoundingClientRect();
    return {cut:ci.scrollWidth>ci.clientWidth,ellipsis:getComputedStyle(ci).textOverflow,oneLine:l2.getBoundingClientRect().height<30,inside:l2.lastElementChild.getBoundingClientRect().right<=card.right}})()`);
  const satLabel = await evaluate(`DS(${JSON.stringify(sat)})`);
  assert.equal(await line(), `${satLabel} · Upcoming / 2 × Fresh Paneer 200 g · ₹${await evaluate('S.subs[0].per_delivery')}`);
  // a single item shows in full; the line is not cut
  assert.deepEqual(await itemsFit(), { cut: false, ellipsis: 'ellipsis', oneLine: true, inside: true }, 'a single item shows in full at 360 px');
  assert.equal(await evaluate(`[...document.querySelectorAll('.cal-legend span')].map(s=>s.textContent).join('|')`), 'Delivered|Upcoming|Skipped/Paused');
  assert.equal(await evaluate('!!document.querySelector(".cal-card [data-a=pause],.cal-card [data-a=manage]") || /vacation/i.test(' + q('.cal-card') + '.textContent)'), false, 'no pause or vacation on Home');
  await tapTargets('.cal-card button');
  // under the calendar: the live cutoff for the next open delivery
  assert.equal(await text('.cal-cut'), await evaluate(`(()=>{const x=S.slots.find(x=>before(x.cutoff));return 'Order by '+T(x.cutoff)+' for '+DAY_LONG[new Date(x.date).getUTCDay()]})()`));
  assert.match(await text('.cal-cut'), /^Order by [A-Z][a-z]{2}, \d{1,2}:\d{2} [ap]m for [A-Z][a-z]+day$/);
  await shot('03-calendar-next-delivery', '.cal-card');
  // walk the weeks: find the skipped Saturday and the one-time order, each with its mark and line
  const findWeek = async date => { for (let i = 0; i < 5 && !(await strip()).some(c => c[0] === date); i++) await tap('[data-a="calweek"][data-d="1"]'); };
  await findWeek(sun);
  await tap(`[data-a="calday"][data-d="${sun}"]`);
  assert.equal((await strip()).find(c => c[0] === sun)[1], 'upcoming');
  const sunTotal = await evaluate(`inr(S.orders.find(o=>o.id===${once.id}).total)`);
  assert.equal(await line(), `${await evaluate(`DS(${JSON.stringify(sun)})`)} · Upcoming / ${await evaluate(`S.orders.find(o=>o.id===${once.id}).items`)} · ${sunTotal}`);
  // four packs don't fit: only the items end in "…"; the total stays in view, on one line
  assert.deepEqual(await itemsFit(), { cut: true, ellipsis: 'ellipsis', oneLine: true, inside: true });
  assert.equal(await evaluate(q('.cal-day .cl2 .ct') + '.textContent'), '· ' + sunTotal);
  assert.ok((await evaluate(q('.cal-day') + '.title')).endsWith('· Upcoming'), 'the full line is in the title');
  await shot('04-calendar-one-time-order', '.cal-card');
  await findWeek(skipped);
  await tap(`[data-a="calday"][data-d="${skipped}"]`);
  assert.equal((await strip()).find(c => c[0] === skipped)[1], 'off');
  assert.equal(await line(), `${await evaluate(`DS(${JSON.stringify(skipped)})`)} · Skipped / 2 × Fresh Paneer 200 g`);
  await shot('05-calendar-skipped-week', '.cal-card');
  // a day without a delivery
  const empty = (await strip()).find(c => !c[1])[0];
  await tap(`[data-a="calday"][data-d="${empty}"]`);
  assert.equal(await line(), `${await evaluate(`DS(${JSON.stringify(empty)})`)} · No delivery`);
  // arrows stop 4 weeks ahead and 4 weeks back; focus stays on the arrow, and at the last week goes to its first day
  const focused = () => evaluate(`(()=>{const e=document.activeElement;return e?.dataset.a==='calweek'?'arrow '+e.dataset.d:e?.dataset.a==='calday'?'day '+e.dataset.d:e?.tagName})()`);
  if (!(await evaluate(q('[data-a="calweek"][data-d="1"]') + '.disabled'))) { await tap('[data-a="calweek"][data-d="1"]'); assert.equal(await focused(), 'arrow 1', 'focus stays on Next week'); }
  for (let i = 0; i < 6; i++) if (!(await evaluate(q('[data-a="calweek"][data-d="1"]') + '.disabled'))) await tap('[data-a="calweek"][data-d="1"]');
  assert.equal((await strip())[0][0], add(mon, 28), 'next week stops 4 weeks ahead');
  assert.equal(await focused(), 'day ' + add(mon, 28), 'at the last week, focus moves to its first day');
  await shot('06-calendar-four-weeks-ahead', '.cal-card');
  for (let i = 0; i < 10; i++) if (!(await evaluate(q('[data-a="calweek"][data-d="-1"]') + '.disabled'))) await tap('[data-a="calweek"][data-d="-1"]');
  assert.equal((await strip())[0][0], add(mon, -28), 'previous week stops 4 weeks back');
  // the calendar and the Deliveries tab agree: every upcoming mark is a Deliveries card or an Upcoming weekly date
  for (let i = 0; i < 4; i++) await tap('[data-a="calweek"][data-d="1"]');
  const marks = {};
  for (let w = 0; w <= 4; w++) { for (const c of await strip()) if (c[1]) marks[c[0]] = c[1]; if (w < 4) await tap('[data-a="calweek"][data-d="1"]'); }
  await tap('.cal-card [data-a="tab"][data-t="deliveries"]'); await until('S.tab==="deliveries" && !!' + q('.dl-page')); await settle();
  await evaluate('S.datesOpen=true;render()'); await settle();
  const dl = await evaluate(`({cards:[...document.querySelectorAll('.next-card[data-date]')].map(c=>c.dataset.date),
    weekly:[...document.querySelectorAll('.plan-card .cal .line')].map(l=>[l.querySelector('b').textContent,/Undo/.test(l.textContent)])})`);
  const label = d => evaluate(`DS(${JSON.stringify(d)})`);
  for (const [d, m] of Object.entries(marks)) {
    const lb = await label(d), inWeekly = dl.weekly.find(x => x[0] === lb);
    if (m === 'upcoming') assert.ok(dl.cards.includes(d) || (inWeekly && !inWeekly[1]), d + ' is upcoming on Deliveries');
    if (m === 'off') assert.ok(inWeekly?.[1], d + ' shows Undo in Upcoming weekly dates');
  }
  assert.ok(marks[skipped] === 'off' && marks[sun] === 'upcoming' && marks[sat] === 'upcoming');
  console.log('Calendar: plan, skipped week, one-time order, no-delivery day, arrows limited to 4 weeks; agrees with Deliveries');

  // 4. The badge follows a delivery debit and a refund made away from this screen: on Home, and on the Wallet tab
  await tabTo('shop');
  const mon2 = slots.find(x => new Date(x.date).getUTCDay() === 1).date;
  const wo = await api('/orders', { date: mon2, items: [{ variant_id: 1, qty: 1 }], pay: 'wallet' }); // reserved, not taken
  await api('/admin/orders/' + wo.id, { delivered: true }, 'POST', true); // the owner marks it delivered: the wallet is debited
  const total = (await api('/orders')).find(o => o.id === wo.id).total;
  assert.equal(await badge(), '₹500', 'not yet seen by the app');
  await evaluate(`document.dispatchEvent(new Event('visibilitychange'))`); // the app comes back to the front
  await until(`document.querySelector('nav.bottom-nav [data-t="wallet"] .tab-badge')?.textContent===${JSON.stringify('₹' + (500 - total))}`);
  assert.equal(await evaluate(`calDays()[${JSON.stringify(mon2)}].status`), 'delivered', 'the calendar marks it delivered');
  await evaluate(`S.cal={sel:${JSON.stringify(mon2)},week:null};render()`);
  assert.equal(await evaluate(`document.querySelector('.cal-strip [data-d="${mon2}"] i').className`), 'delivered');
  assert.match(await line(), /· Delivered \/ 1 × Fresh Paneer 200 g · ₹165$/);
  await shot('07-home-badge-after-delivery-debit');
  await tabTo('wallet'); await until('!S.wallet.loading && !!' + q('#wallet-balance'));
  const paidOnline = await api('/orders/pay/verify', { date: mon2, items: [{ variant_id: 3, qty: 1 }], pay: 'cod', test_mode: true, client_ref: 'qa-wtab-refund' });
  await api(`/orders/${paidOnline.id}/cancel`, {}); // cancelled on another phone: refunded to the wallet
  const after = 500 - total + paidOnline.total;
  await evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
  await until(`document.querySelector('nav.bottom-nav [data-t="wallet"] .tab-badge')?.textContent===${JSON.stringify('₹' + after.toLocaleString('en-IN'))} && document.getElementById('wallet-balance')?.textContent===${JSON.stringify('₹' + after.toLocaleString('en-IN'))}`);
  assert.ok((await text()).includes('Refund'), 'the refund is in Recent transactions');
  await shot('08-wallet-tab-after-refund');
  // the 30-second check does the same without the app leaving the front
  await api('/admin/wallet', { phone, amount: 25 }, 'POST', true);
  await evaluate('syncBalance()');
  await until(`document.querySelector('nav.bottom-nav [data-t="wallet"] .tab-badge')?.textContent===${JSON.stringify('₹' + (after + 25).toLocaleString('en-IN'))}`);
  console.log('Badge follows a delivery debit (Home) and a refund (Wallet tab) without a tab switch');

  // 5. A plan paused across a whole week: every plan day in that week is amber and reads Paused; the week after is blue again
  await tabTo('shop');
  const pausedSat = add(sat, 14), backSat = add(sat, 21);
  const pausedWeek = add(pausedSat, -5); // its Monday
  const days = Math.round((Date.parse(add(pausedSat, 2)) - Date.parse(IST())) / 864e5); // through that week's Sunday
  await api(`/subs/${plan.id}`, { action: 'pause', days }, 'PATCH');
  await evaluate('S.cal=null; refresh().then(render)'); await until('S.subs[0]?.paused===true && !!' + q('.cal-card'));
  await findWeek(pausedSat);
  cells = await strip();
  assert.equal(cells[0][0], pausedWeek);
  const planDays = cells.filter(c => new Date(c[0]).getUTCDay() === 6).map(c => [c[0], c[1]]);
  assert.deepEqual(planDays, [[pausedSat, 'off']], 'the paused Saturday is amber');
  assert.deepEqual(cells.filter(c => c[1] === 'upcoming'), [], 'nothing upcoming in the paused week');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.cal-strip [data-d="${pausedSat}"] i')).backgroundColor`), 'rgb(217, 154, 30)', 'amber');
  await tap(`[data-a="calday"][data-d="${pausedSat}"]`);
  assert.equal(await line(), `${await evaluate(`DS(${JSON.stringify(pausedSat)})`)} · Paused / 2 × Fresh Paneer 200 g`);
  await shot('09-calendar-paused-week', '.cal-card');
  // this week's Saturday is paused too, and the plan is back the week after
  assert.equal(await evaluate(`calDays()[${JSON.stringify(sat)}].status`), 'off');
  await tap('[data-a="calweek"][data-d="1"]');
  assert.equal((await strip()).find(c => c[0] === backSat)?.[1], 'upcoming', 'back on the week after');
  // a one-time order on a paused Saturday: the day is upcoming and lists only what comes, not the paused paneer
  const ghee = await api('/orders', { date: pausedSat, items: [{ variant_id: 3, qty: 1 }], pay: 'cod' });
  await evaluate(`refresh().then(()=>{S.cal={sel:${JSON.stringify(pausedSat)},week:null};render()})`); await until(`S.orders.some(o=>o.id===${ghee.id})`); await settle();
  assert.equal((await strip()).find(c => c[0] === pausedSat)?.[1], 'upcoming');
  assert.equal(await line(), `${await evaluate(`DS(${JSON.stringify(pausedSat)})`)} · Upcoming / 1 × Ghee 250 ml · ₹350`);
  await api(`/orders/${ghee.id}/cancel`, {});
  await api(`/subs/${plan.id}`, { action: 'resume' }, 'PATCH');
  // a next delivery beyond the last week the arrows reach: the line describes a day of the week on show
  await evaluate(`refresh().then(()=>{S.cal={sel:${JSON.stringify(add(mon, 45))},week:null};render()})`); await until('!!' + q('.cal-strip')); await settle();
  const shown = await strip();
  assert.equal(shown[0][0], add(mon, 28));
  const selDay = shown.find(c => c[3])?.[0];
  assert.ok(selDay, 'a day of the shown week is selected');
  assert.ok((await line()).startsWith(await evaluate(`DS(${JSON.stringify(selDay)})`)), 'the line is about that day');
  await evaluate('S.cal=null;render()');
  console.log('Calendar: a plan paused across a whole week is amber and reads Paused; the next week is blue');

  // 6. No delivery days open for the apartment: the calendar says so and how to arrange one
  await api('/admin/communities/1', { days: '' }, 'PUT', true);
  await evaluate('refresh().then(render)'); await until('!!' + q('.cal-cut.none')); await settle();
  assert.equal(await text('.cal-cut'), 'No open delivery days right now. Message us on WhatsApp and we will arrange one.');
  assert.match(await evaluate(q('.cal-cut a') + '.href'), /^https:\/\/wa\.me\//);
  await tapTargets('.cal-cut a');
  await shot('10-calendar-no-open-days', '.cal-cut');
  await api('/admin/communities/1', { days: '6,0,1' }, 'PUT', true);
  await evaluate('refresh().then(render)'); await until('!' + q('.cal-cut.none')); await settle();
  console.log('Calendar: cutoff line, focus on the arrows, only what comes on a day, selection in the shown week, no-open-days message');

  // 7. No sideways scroll on Home with the calendar or on the Wallet tab
  await tabTo('shop');
  await noSideways('Home with calendar');
  await tabTo('wallet'); await noSideways('Wallet tab');
  // signed out: no badge, and the calendar is gone
  await tabTo('account'); await tap('[data-a="logout"]'); await until('!S.me && S.tab==="shop"');
  assert.equal(await badge(), null); assert.equal(await evaluate('!!' + q('.cal-card')), false);
  console.log('Signed out: no badge, no calendar');

  assert.deepEqual(errors, []);
  console.log('PASS wallet tab and calendar');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
