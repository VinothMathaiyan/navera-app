// UX review 2 checks and screenshots at 360 px. Run with Node 22.13+ and desktop Chrome: node qa/check-ux-review-2.mjs
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-ux2-'));
const out = fileURLToPath(new URL('./ux-review-2/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { DB: path.join(work, 'ux2.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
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

  // 1. Home, signed out: header WhatsApp button and the hero.
  assert.ok(!(await evaluate('!!' + q('.strip small'))), 'no eyebrow line');
  assert.equal(await evaluate(q('.strip .big') + '.textContent'), 'Fresh paneer and ghee at your door');
  assert.equal(await evaluate(q('header .logo small') + '.textContent'), 'Prepared after your order');
  assert.equal(await evaluate('(document.getElementById("app").innerText.match(/Prepared after your order/gi) || []).length'), 1, 'only in the tagline');
  assert.match(await evaluate(q('.strip') + '.textContent'), /Browse freely/);
  const wa = await evaluate(`(()=>{const w=${q('header .wabtn')},c=${q('header .cartbtn')},s=getComputedStyle(w),a=w.getBoundingClientRect(),b=c.getBoundingClientRect();
    return {bg:s.backgroundColor,border:s.borderTopColor,bw:parseFloat(s.borderTopWidth),w:a.width,h:a.height,cw:b.width,ch:b.height,
      glyph:w.querySelector('path').getAttribute('fill'),glyphW:w.querySelector('svg').getBoundingClientRect().width}})()`);
  assert.equal(wa.bg, 'rgb(255, 255, 255)'); assert.equal(wa.border, 'rgb(37, 211, 102)'); assert.equal(wa.glyph, '#25D366');
  assert.ok(wa.bw > 0 && wa.bw <= 2, 'thin border ' + JSON.stringify(wa));
  assert.ok(wa.w === wa.cw && wa.h === wa.ch && wa.w >= 44, 'same size as the cart button ' + JSON.stringify(wa));
  assert.ok(wa.glyphW >= 24, 'glyph big enough to recognise at 360px ' + JSON.stringify(wa));
  await shot('01-home-header-and-hero');

  // 2. Product pages: no bullet list, three chips in at most two rows, photo close to full width.
  for (const kind of ['paneer', 'ghee']) {
    await tap(`button.pimg[data-kind="${kind}"]`); await until('!!' + q('.calm-badges') + ' && ' + q('.product-photo') + '.complete');
    const pg = await evaluate(`(()=>{const li=[...document.querySelectorAll('.calm-badges li')],ph=${q('.product-photo')}.getBoundingClientRect();
      return {chips:li.length,widths:li.map(l=>+l.getBoundingClientRect().width.toFixed(1)),box:${q('.calm-badges')}.getBoundingClientRect().width,rows:new Set(li.map(l=>Math.round(l.getBoundingClientRect().top))).size,chipW:Math.max(...li.map(l=>l.getBoundingClientRect().width)),
        bullets:document.querySelectorAll('#app ul:not(.calm-badges)').length,photo:ph.width,text:document.getElementById('app').innerText}})()`);
    assert.equal(pg.chips, 3); assert.ok(pg.rows <= 2, kind + ' chips in ' + pg.rows + ' rows ' + JSON.stringify([pg.widths, pg.box])); assert.ok(pg.chipW < 300, kind + ' chips are not full width');
    assert.equal(pg.bullets, 0, kind + ' bullet list'); assert.ok(pg.photo >= 320, kind + ' photo ' + pg.photo + 'px wide');
    if (kind === 'ghee') { assert.ok(!/granular/i.test(pg.text)); assert.match(pg.text, /until the ghee turns golden\./); }
    await shot('02-product-' + kind, '.calm-badges');
    await shot('02-product-' + kind + '-top', null);
    await back(); await until('S.prodInfo===null && !!' + q('.pcard'));
  }

  // 3. Every Week signed in, no plan yet: one intro line, then the builder with live weekly prices.
  const phone = '9876508888', { dev_code } = await api('/otp', { phone });
  ({ token } = await api('/login', { phone, code: dev_code, name: 'Asha' }));
  await api('/me', { community_id: 1, flat: 'C-101' }, 'PUT');
  await evaluate('localStorage.nv_token=' + JSON.stringify(token)); await cdp('Page.reload');
  await until('typeof S!=="undefined" && S.me?.flat==="C-101" && !!' + q('.pcard'));
  await tap('[data-a="tab"][data-t="subs"]'); await until('!!' + q('#builder .wkp'));
  const pct = await evaluate('S.cat.sub_discount_pct'); assert.ok(pct > 0, 'discount setting is on');
  const prices = await evaluate(`(()=>{S.co.mode='repeat';return S.cat.products.flatMap(p=>p.variants).map((v,i)=>({id:v.id,price:v.price,
    shown:document.querySelectorAll('#builder .wkp')[i].innerText,checkout:checkoutPayable(v.price)}))})()`);
  await evaluate("S.co.mode='once'");
  for (const p of prices) assert.equal(p.shown, `₹${p.checkout} per week ₹${p.price}`, JSON.stringify(p));
  console.log('Weekly prices at ' + pct + '%:', prices.map(p => p.price + ' → ' + p.checkout).join(', '));
  const subsText = await evaluate('document.getElementById("app").innerText');
  assert.ok(!/No weekly plan yet|Start weekly paneer/.test(subsText)); assert.match(subsText, /Choose your packs below/);
  await shot('03a-every-week-weekly-prices', '#builder', 'start');
  // the server charges the same: a one-pack plan costs what the builder showed
  const one = prices[0], slot = (await api('/slots?community_id=1'))[0];
  await api('/subs', { date: slot.date, items: [{ variant_id: one.id, qty: 1 }], every: 1, pay: 'cod' });
  assert.equal((await api('/subs'))[0].per_delivery, one.checkout, 'server per-delivery price matches the builder');
  await evaluate('refresh().then(render)'); await until('!!' + q('.plan-actions'));
  // the banner: "Skip" is plain text in the banner's own colour
  const banner = await evaluate(`(()=>{const h=${q('.subhero')},p=h.querySelector('p');return {links:h.querySelectorAll('a,button,[data-a]').length,
    color:getComputedStyle(p).color,base:getComputedStyle(h.querySelector('h1')).color,text:p.textContent}})()`);
  assert.equal(banner.links, 0); assert.equal(banner.color, banner.base, 'banner text colour ' + JSON.stringify(banner)); assert.match(banner.text, /Skip/);
  await shot('03b-every-week-with-plan', null);

  // 4. FSSAI: values left-aligned in one column. Notification preferences: no line above the first row.
  await evaluate("go('account','fssai')"); await until('!!' + q('.fkv'));
  const fk = await evaluate(`[...document.querySelectorAll('.fkv>span:last-child')].map(e=>({align:getComputedStyle(e).textAlign,left:Math.round(e.getBoundingClientRect().left)}))`);
  assert.equal(fk.length, 4); assert.ok(fk.every(f => f.align === 'left' && f.left === fk[0].left), JSON.stringify(fk));
  await shot('04-fssai', '.fkv');
  await back();
  await evaluate("go('account','notifications')"); await until('!!' + q('.switch'));
  const firstRow = await evaluate(`(()=>{const l=document.querySelector('#app .card .line');return {t:l.querySelector('b').textContent,b:getComputedStyle(l).borderTopWidth}})()`);
  assert.deepEqual(firstRow, { t: 'Order updates', b: '0px' });
  await shot('05-notification-preferences', null);
  await back();
  // 5. Terms and farm copy
  await evaluate("go('account','terms')"); await settle();
  assert.match(await evaluate('document.getElementById("app").innerText'), /We prepare your paneer only after you order, and deliver it fresh on your community's delivery day\./);
  await noSideways('terms'); await back();
  await evaluate("go('account','farm')"); await settle();
  const farm = await evaluate('document.getElementById("app").innerText');
  assert.match(farm, /Our ghee is made in small batches from pure cow milk\./); assert.ok(!/crafted|richness/.test(farm));
  await noSideways('farm'); await back();

  // 6. Checkout payment default. Asha has a weekly plan but no one-time order yet: Pay on delivery.
  const onCheckout = async () => { await tap('[data-a="tab"][data-t="shop"]'); await tap('.pcard [data-a="qty"][data-id="1"]');
    await tap('header [data-a="open"]'); await until('S.sheet && !!' + q('.radio.on')); await settle(); };
  const chosen = () => evaluate(`[S.co.pay, ${q('.radio.on')}.dataset.p, document.querySelectorAll('[data-p="upi"]').length]`);
  await onCheckout();
  assert.deepEqual(await chosen(), ['cod', 'cod', 1], 'first one-time order starts on Pay on delivery, UPI offered ' + JSON.stringify(await evaluate('[S.co, S.cat.pay_mode]')));
  assert.equal(await evaluate(q('[data-p="upi"] small') + '.textContent'), 'Pay now by UPI. If you cancel before the cutoff, the refund goes to your Navera wallet.');
  await shot('06a-checkout-one-time', '[data-p="upi"]');
  await evaluate("pickFreq('1')"); await settle();
  assert.deepEqual(await chosen(), ['cod', 'cod', 0], 'weekly: no UPI, Pay on delivery');
  await shot('06b-checkout-weekly', '.radio.on');
  await evaluate("pickFreq('once')"); await settle();
  // pay by UPI (test mode), then the next checkout remembers it, also after a reload
  await tap('[data-p="upi"]'); await tap('.ctabar .btn'); await until('!!S.done && S.orders[0]?.pay_method==="upi"');
  await evaluate('S.done=null;render()');
  await onCheckout(); assert.deepEqual(await chosen(), ['upi', 'upi', 1], 'remembers UPI');
  await cdp('Page.reload'); await until('typeof S!=="undefined" && S.me?.flat==="C-101" && !!' + q('.pcard'));
  await tap('header [data-a="open"]'); await until('S.sheet && !!' + q('.radio.on'));
  assert.deepEqual(await chosen(), ['upi', 'upi', 1], 'remembers UPI after a reload');
  await tap('[data-p="cod"]'); await tap('.ctabar .btn'); await until('!!S.done && S.orders[0]?.pay_method==="cod"');
  await evaluate('S.done=null;render()');
  await onCheckout(); assert.deepEqual(await chosen(), ['cod', 'cod', 1], 'remembers Pay on delivery');
  await back(); await until('!S.sheet'); await evaluate('S.cart={};saveCart();render()');

  // 7. Orders tracker: every step the owner can set, Milk sourced included, lights up.
  const upiOrder = (await api('/orders')).find(o => o.pay_method === 'upi');
  await api('/admin/orders/' + upiOrder.id, { stage: 'sourced' }, 'POST', true);
  await tap('[data-a="tab"][data-t="orders"]'); await evaluate('refresh().then(render)'); await until('!!' + q('.orders-page .track'));
  const track = await evaluate(`[...document.querySelectorAll('.track')].map(t=>t.innerText.replace(/\\s+/g,' '))`);
  assert.equal(track.length, 2);
  assert.ok(track.every(t => /^Confirmed .*Milk sourced .*Freshly prepared & packed Out for delivery Delivered $/.test(t)), JSON.stringify(track));
  assert.equal(track.filter(t => /Milk sourced \d/.test(t)).length, 1, 'the sourced order shows when milk was sourced ' + JSON.stringify(track));
  await shot('07-orders-tracker', '.track');

  // 8. Active plan card: Pause full width, two summary lines, no top Skip; Skip stays on Upcoming deliveries.
  await tap('[data-a="tab"][data-t="subs"]'); await until('!!' + q('.plan-actions'));
  const sub0 = await evaluate('S.subs[0]');
  const card = await evaluate(`(()=>{const c=${q('.plan-actions')}.closest('.card'),b=c.querySelector('[data-a="pausesheet"]').getBoundingClientRect(),pb=c.querySelector('.pb'),cs=getComputedStyle(pb);
    return {text:c.innerText,sum:c.querySelector('.plan-sum').textContent,next:c.querySelector('.plan-next').textContent,btn:b.width,
      inner:pb.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight),page:document.getElementById('app').innerText}})()`);
  assert.equal(card.sum, `₹${sub0.per_delivery} per delivery · you save ₹${sub0.saving}`);
  assert.equal(card.sum, '₹157 per delivery · you save ₹8');
  assert.equal(card.next, `Next: ${await evaluate(`DS(${JSON.stringify(sub0.next_delivery)})`)} · Pay on delivery`);
  assert.ok(Math.abs(card.btn - card.inner) < 1, 'Pause is full width ' + JSON.stringify([card.btn, card.inner]));
  assert.ok(!/Skip next delivery|Next payment|You save \d+%|Per delivery\n/.test(card.text), card.text);
  assert.ok(await evaluate(`document.querySelectorAll('.cal [data-a="skip"]').length`) >= 1, 'Skip on Upcoming deliveries');
  assert.match(card.page, /Changes apply to deliveries not yet being prepared\./);
  assert.ok(!/Quantity changes apply from the next delivery|Add to your week/.test(card.page));
  assert.match(card.page, /Add more to your weekly plan/);
  await shot('08-active-plan-card', '.plan-actions');
  // paused for two deliveries: Resume full width and "Back on <date>"
  const days = await evaluate('S.subs[0].upcoming.filter(u=>!u.locked).map(u=>DS(u.date))');
  await tap('[data-a="pausesheet"]'); await tap('dialog [data-w="d2"]'); await until('S.subs[0]?.paused===true && !!' + q('[data-a="resume"]'));
  assert.equal(await evaluate(q('.paused-note') + '.textContent'), `Back on ${days[2]}`);
  assert.ok(!(await evaluate('!!' + q('.plan-next'))) && !(await evaluate('!!' + q('[data-a="pausesheet"]'))));
  await shot('09-paused-plan-card', '.plan-actions');
  await tap('[data-a="resume"]'); await until('S.subs[0]?.paused===false');

  // 9. Review fixes.
  // a) Account > Wallet > Every Week (bottom nav) > Pause: choosing an option closes only the sheet and stays on Every Week.
  await tap('[data-a="tab"][data-t="account"]'); await until('!!' + q('[data-a="goto"][data-s="wallet"]'));
  await tap('[data-a="goto"][data-s="wallet"]'); await until('!!' + q('#wallet-balance'));
  await tap('nav.bottom-nav [data-t="subs"]').catch(async () => { await evaluate("act.tab({t:'subs'})"); });
  await until('S.tab==="subs" && !S.sub && !!' + q('[data-a="pausesheet"]'));
  await tap('[data-a="pausesheet"]'); await tap('dialog [data-w="d2"]');
  await until('S.subs[0]?.paused===true'); await sleep(300); await settle();
  const where = await evaluate('({tab:S.tab, sub:S.sub, wallet:!!document.getElementById("wallet-balance"), sheet:S.pauseSheet, dialog:!!document.querySelector("dialog"), resume:!!document.querySelector(".plan-actions [data-a=resume]")})');
  assert.deepEqual(where, { tab: 'subs', sub: null, wallet: false, sheet: null, dialog: false, resume: true }, 'Pause stays on Every Week');
  await tap('[data-a="resume"]'); await until('S.subs[0]?.paused===false');
  console.log('Pause from Every Week after Wallet stays on Every Week');

  // b) Signed in, account still loading: Orders and Account show placeholders, never the sign-in form.
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/api/me' }] });
  await cdp('Page.reload');
  await wait(() => paused.length, '/api/me request');
  await until('typeof S!=="undefined" && !!' + q('.skel') + ' && !!' + q('nav.bottom-nav'));
  for (const t of ['orders', 'account']) {
    await evaluate(q(`nav.bottom-nav [data-t="${t}"]`) + '.click()'); await sleep(100);
    assert.deepEqual(await evaluate('[S.loginOpen, S.tab, !!document.querySelector(".skel"), !!document.querySelector("#phone,[data-a=sendotp]")]'), [false, t, true, false], t + ' while loading');
  }
  await cdp('Fetch.continueRequest', { requestId: paused.shift().requestId }); await cdp('Fetch.disable');
  await until('S.me?.flat==="C-101" && !S.loading && !!' + q('[data-a="goto"][data-s="wallet"]'));
  assert.equal(await evaluate('S.loginOpen'), false);
  console.log('Tabs tapped while the account loads open after loading, no sign-in');

  // c) Two 200 g packs: the builder's weekly total, checkout and the server all charge ₹313.
  await tap('nav.bottom-nav [data-t="subs"]'); await until('!!' + q('#builder'));
  await evaluate('S.cart={1:2};saveCart();render()'); await until('!!' + q('#builder [data-a="startsub"]:not([disabled])'));
  const builderTotal = await evaluate(`[...document.querySelectorAll('#builder .kv')].map(e=>e.innerText.replace(/\\s+/g,' ')).join(' | ')`);
  assert.match(builderTotal, /Regular price ₹330 \| Weekly price ₹313/, builderTotal);
  await tap('#builder [data-a="startsub"]'); await until('S.sheet && S.co.mode==="repeat"');
  assert.match(await evaluate(q('.ctabar .btn') + '.textContent'), /₹313/);
  await tap('.ctabar .btn'); await until('!!S.done');
  const twoPack = (await api('/subs')).find(x => x.items.some(i => i.variant_id === 1 && i.qty === 2));
  assert.equal(twoPack.per_delivery, 313, 'server per-delivery for two 200 g packs');
  await api('/subs/' + twoPack.id, { action: 'cancel' }, 'PATCH');
  await tap('[data-a="donecl"]'); await until('!S.done'); await evaluate('refresh().then(render)'); await settle();
  console.log('Two 200 g packs: builder, checkout and server all ₹313');

  // d) Product page > cart > order > Continue shopping: the product and checkout entries are gone from history.
  await tap('nav.bottom-nav [data-t="shop"]'); await until('!!' + q('.pcard'));
  await evaluate('history.replaceState({base:1},"")');
  await tap('button.pimg[data-kind="paneer"]'); await until('!!history.state?.prod');
  await tap('.product-packs [data-a="qty"][data-id="1"]'); await tap('.page-header [data-a="open"]'); await until('S.sheet && !!history.state?.co');
  await tap('[data-p="cod"]'); await tap('.ctabar .btn'); await until('!!S.done');
  await tap('[data-a="donecl"]'); await until('!S.done && S.tab==="shop" && !S.prodInfo'); await sleep(300);
  assert.deepEqual(await evaluate('history.state'), { base: 1 }, 'no stale product or checkout entry');
  // and Back from a sub-page opened after that returns to Account, not to a dead entry
  await evaluate("go('account','farm')"); await settle(); await back();
  assert.deepEqual(await evaluate('[S.tab, S.sub, history.state]'), ['account', null, { base: 1 }]);
  console.log('Leaving a product page through checkout leaves no dead Back press');

  assert.deepEqual(errors, []);
  console.log('PASS ux review 2');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
