// Refer & Earn version 1, in a desktop browser against Supabase DEV (navera-dev), at 360 px and 1280 px.
// Test number 9000000001 (customer A), code 123456 (never 9000000002). Before the run (SQL on DEV, see the PR):
// settings.referral_enabled = true and A has a ₹20 reward from a test friend. With REFER_OFF=1 it checks the switched-off
// state instead (referral_enabled = false): no Refer & Earn, no banner, no code box, the reward still comes off at checkout.
// Orders it places are cancelled (the reward comes back). Screenshots go to qa/refer-earn/.
// Run: node qa/check-refer-earn.mjs   or   REFER_OFF=1 node qa/check-refer-earn.mjs   (desktop Chrome, internet)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PHONE = '9000000001', CODE = '123456', OFF = process.env.REFER_OFF === '1';
assert.notEqual(PHONE, '9000000002', 'never the other test number');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-ref-'));
const out = fileURLToPath(new URL('./refer-earn/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { DB: path.join(work, 'local.db'), NODE_ENV: 'test', ADMIN_KEY: 'local-browser-fixture', MSG91_AUTH_KEY: '', RAZORPAY_KEY_ID: '', WHATSAPP_TOKEN: '' });
const { start } = await import('../server.js'); // serves public/ only; every call goes to DEV
const server = await start({ host: '127.0.0.1', port: 0 });
const origin = 'http://127.0.0.1:' + server.address().port;
const config = fs.readFileSync(fileURLToPath(new URL('../public/config.js', import.meta.url)), 'utf8');
assert.ok(config.includes('https://rnwsmaktsklyyceyjtga.supabase.co'), 'config.js points at the DEV project');
const supaConfig = config.replace(/DATA_SOURCE: '\w+'/, "DATA_SOURCE: 'supabase'");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(fn, label, tries = 250) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { const value = await fn(); if (value) return value; } catch (e) { last = e; }
    await sleep(100);
  }
  throw Error('Timed out waiting for ' + label + (last ? ' (' + last.message + ')' : ''));
}
const results = [];
const ok = (n, what) => { results.push([n, what]); console.log(`fix ${n}: ${what}`); };

const profile = path.join(work, 'profile');
const chrome = spawn(process.env.CHROME_PATH || path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-extensions', '--no-first-run', '--no-proxy-server',
    '--disable-background-networking', '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
let socket, evaluate;
const errors = [], placed = [];
try {
  const debug = await wait(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], 'Chrome startup');
  const target = await (await fetch('http://127.0.0.1:' + debug + '/json/new?about:blank', { method: 'PUT' })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => socket.onopen = r);
  let id = 0; const calls = new Map(), requests = new Set();
  const cdp = (method, params = {}) => new Promise((res, rej) => { calls.set(++id, [res, rej]); socket.send(JSON.stringify({ id, method, params })); });
  socket.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { const [res, rej] = calls.get(m.id); calls.delete(m.id); m.error ? rej(Error(m.error.message)) : res(m.result); }
    else if (m.method === 'Fetch.requestPaused') cdp('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/javascript' }], body: Buffer.from(supaConfig).toString('base64') });
    else if (m.method === 'Network.requestWillBeSent') requests.add(m.params.requestId);
    else if (['Network.loadingFinished', 'Network.loadingFailed'].includes(m.method)) requests.delete(m.params.requestId);
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) errors.push('console.' + m.params.type + ': ' + m.params.args.map(a => a.value ?? a.description).join(' '));
  };
  evaluate = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async expression => {
    try { return await wait(() => evaluate(expression), expression); }
    catch (e) { throw Error(e.message + ' ' + JSON.stringify({ text: await evaluate('document.body.innerText.slice(0,400)'), errors })); }
  };
  const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const settle = async () => { await wait(() => requests.size === 0, 'requests to finish'); await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))'); };
  async function tap(selector) {
    const sel = q(selector); await until('!!' + sel + ' && !' + sel + '.disabled'); await settle();
    const p = await evaluate('(()=>{const e=' + sel + ';e.scrollIntoView({block:"center"});const b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;if(!e.contains(document.elementFromPoint(x,y)))throw Error("Control covered: "+e.outerHTML.slice(0,200));return{x,y}})()');
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
  }
  const type = (selector, value) => evaluate(`(()=>{const e=${q(selector)};e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const text = sel => evaluate(`(${sel ? q(sel) : 'document.getElementById("app")'}?.innerText || '').replace(/\\s+/g,' ').trim()`);
  let width = 360;
  const size = async w => { width = w; await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: w > 600 ? 1 : 2, mobile: w <= 600 }); await sleep(150); };
  async function shot(name, selector, scroll = true) {
    await settle();
    await evaluate('document.getElementById("toast").style.display="none"');
    if (scroll) await evaluate(selector ? q(selector) + '.scrollIntoView({block:"center"})' : 'scrollTo(0,0)');
    await sleep(200);
    assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth'), name + ': no sideways scrolling');
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(out, `${width}-${name}.png`), Buffer.from(data, 'base64')); console.log(`  captured ${width}-${name}`);
  }
  const both = async (name, selector) => { const w = width; for (const x of [360, 1280]) { await size(x); await shot(name, selector); } await size(w); };
  const home = async () => { await evaluate('nav.tab("shop")'); await until('S.tab==="shop" && !topScreen() && !NAV.busy'); await settle(); };
  const NO_WORDS = /cutoff|wallet reservation|reversal/i; // never shown to customers (fixes 13 and 31)
  const clean = async label => assert.doesNotMatch(await text(), NO_WORDS, label + ' says "cutoff", "wallet reservation" or "reversal"');
  const pfx = OFF ? 'off-' : '';

  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/config.js*' }] });
  await size(360);
  // ---------- B opens A's link, signed out ----------
  await cdp('Page.navigate', { url: origin + '/?ref=937dbf' }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('.pcard') + ' && SUPA');
  await evaluate('document.fonts.ready.then(()=>1)'); await sleep(300);
  await evaluate('window.confirm = window.alert = () => { throw Error("browser popup used") }');
  assert.equal(await evaluate('JSON.parse(localStorage.nv_ref).code'), '937DBF', 'the code is remembered');
  // browsing on (a reload without ?ref, as when coming back from WhatsApp with the sign-in code): still remembered
  await cdp('Page.navigate', { url: origin + '/' }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('.pcard'));
  assert.equal(await evaluate('S.refPrefill'), '937DBF', 'remembered after a reload');
  if (!OFF) {
    assert.equal(await text('.refnote'), "Your friend invited you. Order your first paneer and you'll both get ₹20 off a later order.");
    ok(9, 'Home banner from the link, kept through browsing');
    await both('01-home-banner', '.refnote');
  } else { assert.equal(await evaluate('!!' + q('.refnote')), false, 'no banner when off'); ok('off', 'no Home banner'); }
  // the sign-up form (shown in the page only: no account is made): Referral code filled in from the link
  await evaluate('act.signin()'); await until('S.loginOpen && !NAV.busy');
  await evaluate('S.step=3; apInit({community_id: S.cat.communities.find(c=>!/^other$/i.test(c.name)).id}); render()'); await settle();
  if (!OFF) {
    assert.equal(await evaluate(q('#ref') + '.value'), '937DBF'); ok(9, 'sign-up form: Referral code (optional) filled in from the link');
    await both('02-signup-code', '#ref');
  } else { assert.equal(await evaluate('!!' + q('#ref')), false); ok('off', 'no Referral code box at sign-up'); }
  await evaluate('S.step=1; render()'); await settle();

  // ---------- A signs in ----------
  await type('#phone', PHONE);
  for (let i = 0; ; i++) {
    await tap('[data-a="otp"]');
    const r = await until(`S.step===2 && !!${q('#code')} ? 'sent' : (/Please wait (\\d+) seconds?/.exec(document.querySelector('.login')?.innerText||'')||[])[1]`);
    if (r === 'sent' || i > 3) break;
    await sleep((Number(r) + 1) * 1000);
  }
  await until('S.step===2 && !!' + q('#code')); await settle();
  await type('#code', CODE);
  await until(`S.me?.phone===${JSON.stringify(PHONE)} && !S.loading && !S.loginOpen && !NAV.busy`); await home();
  assert.equal(await evaluate('localStorage.nv_ref ?? null'), null, 'the remembered code is forgotten once signed in');
  assert.equal(await evaluate('!!' + q('.refnote')), false, 'an existing customer sees no invite banner');
  const R = await evaluate('S.me.referral');
  assert.ok(R && R.available === 20, 'A has the ₹20 test reward: ' + JSON.stringify(R));
  assert.equal(R.link, 'https://naverafresh.in/?ref=937DBF');
  assert.equal(R.enabled, !OFF);

  // ---------- Account > Refer & Earn ----------
  await evaluate('nav.tab("account")'); await until('S.tab==="account" && !NAV.busy'); await settle();
  if (!OFF) {
    assert.match(await text('.menu'), /Refer & earn Share Navera Fresh: you both get ₹20/); ok(8, 'Account shows Refer & Earn while on');
    await tap('[data-a="goto"][data-s="refer"]'); await until('S.sub==="refer" && !NAV.busy'); await settle();
    const page = await text();
    for (const line of ['Share fresh paneer with friends. You both get ₹20.', "You get ₹20 when your friend's first order is delivered and paid. They get ₹20 off a later order too.",
      'Your reward ₹20', 'Friends joined 1', 'Earned for you 1', '937DBF', 'Share on WhatsApp', 'Copy link']) assert.ok(page.includes(line), line + ' in ' + page);
    const wa = await evaluate(q('a.btn.lnk[href^="https://wa.me/"]') + '.href');
    assert.equal(decodeURIComponent(new URL(wa).searchParams.get('text')), "Hi! I've been getting fresh paneer from Navera Fresh – made from free-roaming cow milk and lemon, prepared only after you order. Thought you'd like it. Use my link and we both get ₹20 off a later order after your first one is delivered: https://naverafresh.in/?ref=937DBF");
    assert.doesNotMatch(page, /127\.0\.0\.1|localhost|supabase/i);
    ok(8, 'Refer & Earn: amounts from the server, code, WhatsApp message with the naverafresh.in link, counts, no other customer');
    await evaluate('navigator.clipboard.writeText = t => { window.__copied = t; return Promise.resolve(); }');
    await tap('[data-a="copylink"]'); await until('window.__copied');
    assert.equal(await evaluate('window.__copied'), 'https://naverafresh.in/?ref=937DBF'); ok(8, 'Copy link copies https://naverafresh.in/?ref=937DBF');
    await tap('[data-a="copyref"]'); await until('window.__copied==="937DBF"'); ok(8, 'Copy copies the code');
    await evaluate('S.copied=false; render()');
    await both('03-refer-earn');
    await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy');
    // the notification the reward made (A is an app user)
    await tap('[data-a="bell"]'); await until('S.sub==="inbox" && !NAV.busy && !!S.inbox'); await settle();
    assert.match(await text(), /You've earned ₹20 off your next order\. Thank you for recommending Navera Fresh\./); ok(11, 'notification for the referrer');
    await both('04-notification');
    await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy');
  } else {
    assert.doesNotMatch(await text('.menu'), /Refer/); ok('off', 'Refer & Earn hidden in Account');
    await evaluate(`nav.open({k:'sub',s:'refer'})`); await until('S.sub==="refer" && !NAV.busy'); await settle();
    assert.match(await text(), /Not available right now/); await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy');
    ok('off', 'an old link to the page says it is not available');
  }

  // ---------- Checkout with the reward ----------
  await home();
  const paneer = await evaluate('S.cat.products.find(p=>p.kind==="paneer").variants[0].id');
  const price = await evaluate(`variant(${paneer}).price`);
  await evaluate(`S.cart={}; saveCart(); S.co.mode='once'; S.co.noReward=false; render()`);
  await tap(`.pcard [data-a="qty"][data-id="${paneer}"][data-d="1"]`); await until(`S.cart[${paneer}]>=1`);
  await tap('header [data-a="open"]'); await until('topScreen()?.k==="co" && !NAV.busy'); await settle();
  await evaluate(`pickFreq('once')`); await settle();
  await tap('[data-a="pay"][data-p="cod"]'); await settle();
  const sum = () => text('.ccard:has(.sumline)');
  assert.match(await sum(), new RegExp(`Referral reward −₹20 Total to pay after delivery ₹${price - 20} Don't use now`));
  assert.match(await text('.ctabar'), new RegExp(`Place order · ₹${price - 20}`));
  ok(10, `checkout: "Referral reward −₹20", "Total to pay after delivery ₹${price - 20}"${OFF ? ' (switched off: earned rewards still usable)' : ''}`);
  await both(pfx + '05-checkout-reward', '.reward-line');
  await tap('[data-a="togglereward"]'); await settle();
  assert.match(await sum(), new RegExp(`Referral reward Saved for later Total to pay after delivery ₹${price} Use my ₹20 reward`));
  ok(10, '"Don\'t use now" keeps it for later');
  if (!OFF) await shot('06-checkout-dont-use', '.reward-line');
  await tap('[data-a="togglereward"]'); await settle();

  if (!OFF) {
    await tap('[data-a="place"]'); await until('topScreen()?.k==="done" && !NAV.busy'); await settle();
    await until('S.orders.length && S.orders.some(o=>o.reward===20 && o.status!=="cancelled")');
    const o = await evaluate('S.orders.find(o=>o.reward===20 && o.status!=="cancelled")'); placed.push(o.id);
    assert.equal(o.total, price - 20); assert.equal(await evaluate('S.me.referral.available'), 0);
    ok(10, `order ${o.ref}: total ₹${o.total} after the ₹20 reward; reward now ₹0`);
    await evaluate(`nav.tab('deliveries')`); await until('S.tab==="deliveries" && !NAV.busy'); await settle();
    await evaluate(`nav.open({k:'detail',o:${o.id}})`); await until('topScreen()?.k==="detail" && !NAV.busy'); await settle();
    assert.match(await text(), new RegExp(`Referral reward −₹20 Total ₹${price - 20}`)); ok(10, 'order details show the reward');
    await both('07-order-details', '.sumline.tot');
    await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy');
    // cancel: the reward comes back
    assert.equal(await evaluate(`api('/orders/${o.id}/cancel','POST',{}).then(()=>refresh()).then(()=>S.me.referral.available)`), 20);
    placed.length = 0; ok(5, 'cancelled order: the ₹20 reward is back');
    // two orders at once: only one gets the reward
    const date = await evaluate('S.co.date || S.slots[0].date');
    const both2 = await evaluate(`Promise.all([1,2].map(n=>api('/orders','POST',{date:${JSON.stringify(date)},items:[{variant_id:${paneer},qty:1}],pay:'cod',use_reward:true,client_ref:'qa-ref-'+n+'-'+Date.now()})))`);
    both2.forEach(r => placed.push(r.id));
    assert.deepEqual(both2.map(r => r.reward).sort(), [0, 20], 'one order of the two gets the reward: ' + JSON.stringify(both2));
    ok(5, 'two orders at once: one uses the ₹20, the other gets nothing');
    for (const id of placed.splice(0)) await evaluate(`api('/orders/${id}/cancel','POST',{})`);
    await evaluate('refresh()'); assert.equal(await evaluate('S.me.referral.available'), 20); ok(5, 'both cancelled: the reward is back');
  }
  await evaluate(`S.cart={}; saveCart(); render()`);

  const real = errors.filter(e => !/Failed to load resource/.test(e));
  assert.deepEqual(real, [], 'no errors or warnings in the console');
  console.log('no console errors');
} finally {
  for (const id of placed) console.log(`  cleanup: cancelled order ${id}: ` + await evaluate(`api('/orders/${id}/cancel','POST',{}).then(()=>'ok',e=>e.message)`).catch(e => e.message));
  socket?.close(); chrome.kill(); server.close();
}
console.log('ALL PASS (' + results.length + ' checks)');
