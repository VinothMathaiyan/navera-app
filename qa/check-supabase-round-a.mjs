// Supabase round A in the browser, at 360 px, against the Supabase DEV project (navera-dev). Run with Node 22.13+ and desktop
// Chrome: node qa/check-supabase-round-a.mjs. Needs internet. CHROME_PATH can override the executable.
// The app is served by server.js as usual; public/config.js is answered with DATA_SOURCE 'supabase' for this run only.
// Test number 9000000002, code 123456 (no SMS is sent): sign in (new-customer form the first time), place a one-time order,
// see it with the tracker, cancel it, sign out; then sign in again for the daily limit and the profile. Orders made here stay
// in DEV, cancelled. Another customer must not see or cancel that order: checked only when NAVERA_QA_OTHER_PHONE names a
// second test number (the checks use 9000000002 only, so by default this part is skipped and says so).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const C1 = '9000000002', C2 = process.env.NAVERA_QA_OTHER_PHONE || C1; // test numbers (code 123456)
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-supa-'));
const out = fileURLToPath(new URL('./supabase-round-a/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { DB: path.join(work, 'local.db'), NODE_ENV: 'test', ADMIN_KEY: 'local-browser-fixture', MSG91_AUTH_KEY: '', RAZORPAY_KEY_ID: '', WHATSAPP_TOKEN: '' });
const { start } = await import('../server.js');
const server = await start({ host: '127.0.0.1', port: 0 });
const origin = 'http://127.0.0.1:' + server.address().port;
const SUPA_HOST = 'https://rnwsmaktsklyyceyjtga.supabase.co';
const config = fs.readFileSync(fileURLToPath(new URL('../public/config.js', import.meta.url)), 'utf8');
assert.match(config, /DATA_SOURCE: '(local|supabase)'/, 'one data source is saved');
assert.ok(config.includes(SUPA_HOST), 'config points at the DEV project');
assert.match(config, /SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_[A-Za-z0-9_-]+'/, 'only the publishable key');
for (const f of fs.readdirSync(fileURLToPath(new URL('../public/', import.meta.url)), { recursive: true }).filter(f => /\.(js|html|json)$/.test(f) && !/^vendor[\\/]/.test(f))) // no secret key in our own files (vendor/ is the supabase-js library)
  assert.ok(!/sb_secret_|eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.eyJ[^"']*service_role/.test(fs.readFileSync(fileURLToPath(new URL('../public/' + f.replaceAll('\\', '/'), import.meta.url)), 'utf8')), 'secret key in public/' + f);
const supaConfig = config.replace(/DATA_SOURCE: '\w+'/, "DATA_SOURCE: 'supabase'");

const profile = path.join(work, 'profile');
const chrome = spawn(process.env.CHROME_PATH || path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-extensions', '--no-first-run', '--no-proxy-server',
    '--disable-background-networking', '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(fn, label, tries = 200) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { const value = await fn(); if (value) return value; } catch (e) { last = e; }
    await sleep(100);
  }
  throw Error('Timed out waiting for ' + label + (last ? ' (' + last.message + ')' : ''));
}
let socket;
const errors = [], linkPlan = [], linkBodies = [];
try {
  const debug = await wait(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], 'Chrome startup');
  const target = await (await fetch('http://127.0.0.1:' + debug + '/json/new?about:blank', { method: 'PUT' })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(ok => socket.onopen = ok);
  let id = 0; const calls = new Map(), requests = new Set(), localApi = [];
  const cdp = (method, params = {}) => new Promise((ok, no) => { calls.set(++id, [ok, no]); socket.send(JSON.stringify({ id, method, params })); });
  socket.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { const [ok, no] = calls.get(m.id); calls.delete(m.id); m.error ? no(Error(m.error.message)) : ok(m.result); }
    else if (m.method === 'Fetch.requestPaused') {
      const r = m.params.request, requestId = m.params.requestId;
      if (r.url.includes('/config.js')) // config.js for this run: Supabase mode
        cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/javascript' }], body: Buffer.from(supaConfig).toString('base64') });
      else if (r.method === 'POST' && linkPlan.length) { // app_link_account answered by this script (the test numbers already have accounts)
        linkBodies.push(JSON.parse(r.postData || '{}'));
        const [code, body] = linkPlan.shift();
        cdp('Fetch.fulfillRequest', { requestId, responseCode: code, body: Buffer.from(JSON.stringify(body)).toString('base64'),
          responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: origin }] });
      } else cdp('Fetch.continueRequest', { requestId });
    }
    else if (m.method === 'Network.requestWillBeSent') {
      const url = m.params.request.url;
      if (url.startsWith(SUPA_HOST)) requests.add(m.params.requestId);
      if (url.startsWith(origin + '/api/')) localApi.push(url);
    }
    else if (['Network.loadingFinished', 'Network.loadingFailed'].includes(m.method)) requests.delete(m.params.requestId);
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error: ' + m.params.args.map(a => a.value ?? a.description).join(' '));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && m.params.entry.source !== 'network') errors.push('log: ' + m.params.entry.text);
  };
  const evaluate = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async expression => {
    try { return await wait(() => evaluate(expression), expression); }
    catch (e) { throw Error(e.message + ' ' + JSON.stringify({ text: await evaluate('document.body.innerText.slice(0,400)'), errors })); }
  };
  const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const settle = async () => { await wait(() => requests.size === 0, 'requests to finish'); await evaluate('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))'); };
  async function tap(selector) {
    const sel = q(selector); await until('!!' + sel + ' && !' + sel + '.disabled'); await settle();
    const p = await evaluate('(()=>{const e=' + sel + ';e.scrollIntoView({block:"center"});const b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;if(!e.contains(document.elementFromPoint(x,y)))throw Error("Control covered: "+e.outerHTML.slice(0,200));return{x,y}})()');
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
  }
  const type = (selector, value) => evaluate(`(()=>{const e=${q(selector)};e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  async function noSideways(label) {
    if (await evaluate('innerWidth===360 && document.documentElement.scrollWidth===360')) return;
    const wide = await evaluate('[...document.querySelectorAll("#app *")].filter(e=>e.getBoundingClientRect().right>360.5).slice(0,6).map(e=>e.tagName+"."+e.className)');
    assert.fail(label + ': sideways scrolling ' + JSON.stringify(wide));
  }
  async function shot(name, selector, block = 'center') {
    await settle();
    await evaluate('document.getElementById("toast").style.display="none"');
    await evaluate(selector ? q(selector) + '.scrollIntoView({block:' + JSON.stringify(block) + '})' : 'scrollTo(0,0)');
    await sleep(150); await noSideways(name);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64')); console.log('Captured ' + name);
  }
  const text = sel => evaluate(`(${sel ? q(sel) : 'document.getElementById("app")'}?.innerText || '').replace(/\\s+/g,' ').trim()`);
  const api_cancel = async id => { const r = await evaluate(`api('/orders/${id}/cancel','POST',{}).then(()=>'ok',e=>e.message)`); assert.equal(r, 'ok'); };
  const tabTo = async t => { await tap(`nav.bottom-nav [data-t="${t}"]`); await until(`S.tab==="${t}" && !topScreen() && !NAV.busy`); await settle(); };

  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable'); await cdp('Log.enable');
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/config.js*' }, { urlPattern: SUPA_HOST + '/rest/v1/rpc/app_link_account*' }] });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
  await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('.pcard'));
  await evaluate('document.fonts.ready.then(()=>1)'); await sleep(300);

  // 1. Signed out: the catalog (packs, prices, apartments, delivery dates) comes from app_catalog
  assert.equal(await evaluate('SUPA && S.cat.source'), 'supabase');
  assert.equal(await evaluate('typeof NaveraData.api'), 'function');
  const packs = await evaluate('S.cat.products.flatMap(p=>p.variants.map(v=>p.name+" "+v.label+" "+v.price))');
  assert.ok(packs.length >= 2 && packs.some(p => /^Fresh Paneer 200 g \d+$/.test(p)), 'packs from Supabase: ' + packs);
  assert.equal(await evaluate('S.cat.sub_discount_pct'), 0, 'no app-side weekly discount');
  assert.ok(await evaluate('S.cat.products.every(p=>p.variants.every(v=>Number.isFinite(v.weekly_price)))'), 'weekly_price comes from the database');
  assert.ok(await evaluate('S.cat.communities.length') > 0);
  await evaluate('localStorage.nv_comm=String(S.cat.communities[0].id); loadGuestSlots().then(render)'); await until('Array.isArray(S.guestSlots) && S.guestSlots.length>0'); await settle();
  assert.ok(await evaluate('S.guestSlots.every(s=>/^\\d{4}-\\d{2}-\\d{2}$/.test(s.date) && Date.parse(s.cutoff) > Date.now())'), 'delivery dates with future cutoffs');
  assert.doesNotMatch(await text(), /Save \d+%/, 'no weekly saving shown');
  assert.match(await text('.subpromo'), /Fresh Paneer, Every Week .*Start/, 'weekly plans are on (round C)');
  await shot('01-home-signed-out');
  await tap('nav.bottom-nav [data-t="wallet"]'); await settle();
  // the wallet is on since round B: signed out, the Wallet tab asks to sign in, as in local mode
  await until('topScreen()?.k==="login"'); assert.match(await text(), /Sign in to see your wallet\./);
  await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy'); await settle();
  await tabTo('shop');
  console.log('Signed out: catalog, apartments and delivery dates from Supabase; Wallet asks to sign in');

  // the id of the area named "Other", from app_catalog as the app reads it (publishable key, no sign-in)
  const otherAreaId = async () => {
    const key = /SUPABASE_PUBLISHABLE_KEY: '([^']+)'/.exec(config)[1];
    const r = await fetch(SUPA_HOST + '/rest/v1/rpc/app_catalog', { method: 'POST', headers: { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: '{}' });
    return (await r.json()).areas.find(a => /^\s*other\s*$/i.test(a.name)).id;
  };
  // 2. The test customer: add paneer, sign in from checkout, new-customer form (first time), place a one-time order
  async function signIn(phone, name, from, { wrongCode = false } = {}) {
    await until('S.loginOpen'); await settle();
    await type('#phone', phone); await tap('[data-a="otp"]');
    await until('S.step===2 && !!' + q('#code')); await settle();
    assert.match(await text('#resend'), /^Resend code in (0:59|1:00)$/, 'the 60-second resend timer (Supabase\'s minimum)');
    assert.equal(await evaluate('S.devCode'), '', 'no code shown on screen');
    await shot(`${from}-03-enter-code`);
    if (wrongCode) { // a wrong code: our own words, not the auth service's
      await type('#code', '000000'); // six digits are checked on their own
      await until(`document.getElementById("err").textContent===${JSON.stringify("That code didn't work or has expired. Please try again or tap Resend.")}`);
      assert.equal(await evaluate('!!S.me || !S.loginOpen'), false, 'still on the sign-in screen');
      await shot(`${from}-03b-wrong-code`);
    }
    await type('#code', '123456'); // six digits are checked on their own
    const form = 'S.loginOpen && S.step===3 && !!' + q('#signup-name');
    await until('!!S.me || ' + form);
    let created = false;
    if (await evaluate(form)) {
      await settle();
      // its own screen: "Where should we deliver?", without the number, the code or Resend
      assert.equal(await text('.login h2'), 'Where should we deliver?');
      assert.equal(await evaluate('!!(' + q('#code') + '||' + q('#resend') + '||' + q('#phone') + ')'), false, 'no code, Resend or number field');
      assert.doesNotMatch(await text(), new RegExp(`Enter (the 6-digit |your )?code|Verification code|Resend|${phone.slice(-4)}`), 'nothing about the code or number');
      assert.deepEqual(await evaluate(`[${q('#name')}.placeholder, ${q('label[for="name"]')}.className, ${q('#sarea')}.placeholder, !!${q('#ref')}]`),
        ['Enter your name', 'sr-only', 'Search your apartment', true], 'name by placeholder (label for screen readers only), apartment search, referral code');
      await shot(`${from}-04-new-customer-form`);
      await tap('[data-a="login"]'); // empty: says what is missing, does not sign in
      await until(`document.getElementById("err").textContent==="Enter your name"`);
      await type('#name', name);
      // an apartment that is not listed: the list offers only Other; picking it keeps what was typed as the name
      await tap('#sarea'); await type('#sarea', 'Zq Test Towers');
      assert.deepEqual(await evaluate(`[...document.querySelectorAll('#sarea-list li')].map(l=>l.textContent)`), ["Other: my apartment isn't listed"]);
      await type('#sarea', 'irene');
      const found = await evaluate(`[...document.querySelectorAll('#sarea-list li')].map(l=>l.textContent)`);
      assert.ok(found.includes('Casagrand Irene') && found.at(-1) === "Other: my apartment isn't listed" && !found.includes('Other'), 'irene finds Casagrand Irene; Other last, never as "Other": ' + found);
      await shot(`${from}-04a-apartment-search`);
      await type('#sarea', 'Zq Test Towers'); await tap('#sarea-list .area-other'); await until('!!' + q('#saddr'));
      assert.equal(await evaluate(q('#soname') + '.value'), '', 'not prefilled with the search text');
      assert.equal(await evaluate('!!' + q('#sarea-suggest')), false, 'nothing listed matched: no "Do you live in" line');
      await type('#soname', 'Zq Test Towers');
      // Other needs its apartment's name; the rest is optional, with a WhatsApp help line under the fields
      assert.deepEqual(await evaluate(`[...document.querySelectorAll('#sarea-more label')].map(l=>l.textContent)`),
        ['Apartment / community name', 'Flat / block / street (optional)', 'Flat / house no. (optional)']);
      assert.equal(await evaluate(q('#sflat') + '.placeholder'), 'Flat / house no. (optional)');
      const help = await evaluate(`(()=>{const a=${q('#sarea-more .area-help a')},u=new URL(a.href);return [a.textContent,u.origin+u.pathname,u.searchParams.get('text')]})()`);
      assert.deepEqual(help, ['Message us on WhatsApp', 'https://wa.me/' + (await evaluate('S.cat.whatsapp_number')).replace(/\D/g, ''), "Hi, I'm signing up on the Navera app. Here's my delivery address: "],
        'the help line opens WhatsApp to the business number from app_catalog (settings)');
      await type('#saddr', '12 QA Street, Test Nagar, 600001'); await type('#sflat', 'QA-' + phone.slice(-2));
      await shot(`${from}-04c-other-address`);
      if (linkPlan.length) { // a wrong referral code: the database's message, as it is; then without a code
        await type('#ref', 'badref'); await tap('[data-a="login"]');
        await until(`document.getElementById("err").textContent==="That referral code was not found."`);
        const sent = linkBodies.at(-1), otherId = await otherAreaId();
        assert.deepEqual([sent.p_name, sent.p_flat, sent.p_referral_code, typeof sent.p_area_id, sent.p_other_area_name, sent.p_address],
          [name, 'QA-' + phone.slice(-2), 'BADREF', 'string', 'Zq Test Towers', '12 QA Street, Test Nagar, 600001'], 'the Other address is sent with the profile');
        assert.equal(sent.p_area_id, otherId, 'p_area_id is the Other area');
        assert.equal(await evaluate('!!S.me || !S.loginOpen'), false, 'not signed in');
        await shot(`${from}-04b-wrong-referral`);
        await type('#ref', '');
      }
      await tap('[data-a="login"]');
      created = true;
    }
    await until(`S.me?.phone==="${phone}" && !S.loading && !S.loginOpen && !NAV.busy`); await settle();
    return created;
  }
  const paneer = await evaluate('S.cat.products.find(p=>p.kind==="paneer").variants[0].id');
  await tap(`[data-a="qty"][data-id="${paneer}"][data-d="1"]`); await until(`S.cart[${paneer}]===1`);
  await tap('header [data-a="open"]'); await until('topScreen()?.k==="co"'); await settle();
  assert.match(await text(), /Delivery days for/);
  await tap('.ctabar .btn'); // Sign in to place order
  const created1 = await signIn(C1, 'QA Customer One', 'c1', { wrongCode: true });
  assert.ok(await evaluate('!!S.me.community_id && !!S.me.flat'), 'the account has an apartment and flat');
  await until('topScreen()?.k==="co"'); await settle();
  // Supabase mode: pay after delivery (the default) or the wallet; no UPI; Every week is offered (checked in round C)
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-a="pay"]')].map(b=>b.dataset.p+':'+b.getAttribute('aria-pressed'))`), ['cod:true', 'wallet:false']);
  assert.equal(await evaluate(`[...document.querySelectorAll('.seg button')].find(b=>/Every week/.test(b.textContent)).disabled`), false);
  assert.match(await text(), /None of these days work\?/, 'day requests are on (round C)');
  await shot('c1-05-checkout');
  const firstDate = await evaluate('S.co.date');
  assert.equal(firstDate, await evaluate('S.slots[0].date'));
  await tap('.ctabar .btn');
  await until('topScreen()?.k==="done"'); await settle();
  assert.match(await text(), /Order confirmed/);
  await shot('c1-06-order-confirmed');
  await tap('[data-a="donego"]'); await until('S.tab==="deliveries" && !topScreen() && !NAV.busy'); await settle();
  const mine = await evaluate(`S.orders.filter(o=>o.status==='placed' && o.date===${JSON.stringify(firstDate)}).map(o=>({id:o.id,ref:o.ref,total:o.total,cut:o.can_cancel,items:o.items}))`);
  assert.ok(mine.length >= 1, 'the new order is listed');
  const order = mine.sort((a, b) => b.id - a.id)[0];
  assert.match(order.ref, /\S+/, 'orders show their Supabase reference');
  assert.equal(order.cut, true, 'cancellable before the cutoff');
  assert.match(order.items, /^1 × Fresh Paneer 200 g$/);
  assert.match(await text(`.next-card[data-date="${firstDate}"]`), new RegExp('Order ' + order.ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  await shot('c1-07-deliveries', `.next-card[data-date="${firstDate}"]`);
  // the tracker: Confirmed with its time, the later steps still to come
  await tap(`.next-card[data-date="${firstDate}"] [data-a="detail"][data-o="${order.id}"]`); await until('topScreen()?.k==="detail"'); await settle();
  const steps = await evaluate(`[...document.querySelectorAll('.order-detail .progress-step')].map(s=>s.textContent.trim()+':'+s.querySelector('[role=img]').getAttribute('aria-label'))`);
  assert.deepEqual(steps, ['Confirmed:Complete', 'Milk sourced:Pending', 'Freshly prepared & packed:Pending', 'Out for delivery:Pending', 'Delivered:Pending']);
  assert.match(await text('.order-detail h1'), new RegExp('^Order ' + order.ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'));
  assert.doesNotMatch(await text(), /\bRate\b/, 'no ratings yet');
  await shot('c1-08-order-tracker');
  console.log('Placed', order.ref, 'for', firstDate, created1 ? '(new customer: form filled)' : '(existing customer: no form)');

  // 3. Cancel it
  await tap('.order-detail [data-a="cancelorder"]'); await until('!!' + q('[data-a="confirmcancel"]')); await settle();
  assert.match(await text('#confirm-title'), new RegExp('^Cancel order ' + order.ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\?$'));
  await tap('[data-a="confirmcancel"]');
  await until(`S.orders.find(o=>o.id===${order.id})?.status==="cancelled"`); await settle();
  assert.equal(await evaluate(`S.orders.find(o=>o.id===${order.id}).can_cancel`), false);
  await evaluate('nav.tab("deliveries")'); await until('S.tab==="deliveries" && !topScreen() && !NAV.busy'); await settle();
  await tap('[data-a="goto"][data-s="past"]'); await until('S.sub==="past"'); await settle();
  assert.ok(await evaluate(`!!document.querySelector('.past-row.cancelled [data-a="detail"][data-o="${order.id}"]')`), 'See all lists the cancelled order, greyed');
  await shot('c1-09-cancelled');
  // cancelling again: the database's own message, shown as it is
  const again = await evaluate(`api('/orders/${order.id}/cancel','POST',{}).then(()=>'ok',e=>e.message)`);
  assert.equal(again, 'This order is already cancelled.');
  console.log('Cancelled', order.ref, '; a second cancel shows the database message as is');

  // a retry of the same checkout attempt (same client_ref) gives back the same order, never a second one
  const retry = await evaluate(`(async()=>{const b={date:${JSON.stringify(firstDate)},items:[{variant_id:${paneer},qty:1}],pay:'cod',client_ref:'qa-'+crypto.randomUUID()};
    const a=await api('/orders','POST',b), c=await api('/orders','POST',b); await api('/orders/'+a.id+'/cancel','POST',{}); return [a.id,c.id,a.ref]})()`);
  assert.equal(retry[0], retry[1], 'same client_ref, same order');
  console.log('Retry with the same client_ref returned the same order', retry[2], '(cancelled)');

  // (review 2) a stored session never stands in for the code: a new visit with the customer's session still saved
  await cdp('Page.reload'); await until(`typeof S!=="undefined" && S.me?.phone==="${C1}" && !S.loading`); await settle();
  const WRONG = "That code didn't work or has expired. Please try again or tap Resend.";
  assert.equal(await evaluate(`api('/login','POST',{phone:'${C1}',code:'000000'}).then(()=>'signed in',e=>e.message)`), WRONG, 'a wrong code is refused with a session stored');
  assert.equal(await evaluate(`api('/login','POST',{phone:'${C1}',code:'000000',name:'Someone',community_id:S.cat.communities[0].id,flat:'X1'}).then(()=>'signed in',e=>e.message)`), WRONG,
    'the new-customer details do not skip the code either');
  console.log('A stored session does not stand in for the code');

  // Refer & Earn switched off (settings.referral_enabled = false, the default): an old link to the page says so; the wallet is checked in check-supabase-round-b.mjs
  await evaluate('nav.open({k:"sub",s:"refer"})'); await until('S.sub==="refer"'); await settle();
  assert.match(await text(), /Refer & Earn .*Not available right now/);
  assert.equal(await evaluate('reloadScreen().then(()=>"ok",e=>e.message)'), 'ok', 'Try again on the Refer page does not fail');
  assert.match(await text(), /Not available right now/);
  await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy');
  console.log("Refer & Earn: not available while switched off");

  // 4. Sign out with no connection (review 1): the session saved on this phone is cleared all the same
  await evaluate('nav.tab("account")'); await until('S.tab==="account" && !topScreen() && !NAV.busy'); await settle();
  assert.equal(await evaluate('NaveraData.hasSession()'), true, 'signed in before');
  await cdp('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await tap('[data-a="logout"]'); await until('!S.me && !S.token && S.tab==="shop" && !NAV.busy');
  await until('NaveraData.hasSession().then(s=>!s)');
  assert.deepEqual(await evaluate('Object.keys(localStorage).filter(k=>/^sb-.*auth-token/.test(k))'), [], 'no saved session');
  await cdp('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await cdp('Page.reload'); await until('typeof S!=="undefined" && !!S.cat && !S.loading && !!' + q('.pcard'));
  await sleep(500); requests.clear(); await settle(); // requests cut off by the reload never report finishing
  assert.equal(await evaluate('!S.me && S.token===""'), true, 'still signed out after a reload');
  console.log('Signed out offline; still signed out after a reload');

  // 5. Another customer must not see the order, nor cancel it (with NAVERA_QA_OTHER_PHONE); then the daily limit and the profile
  await tap('nav.bottom-nav [data-t="deliveries"]');
  // the test numbers already have accounts: the first app_link_account answers needs_profile so the sign-up form shows,
  // and the next one answers the database's wrong-referral message; after that the real database answers
  linkPlan.push([200, { needs_profile: true, phone: C2 }], [400, { code: 'P0001', message: 'That referral code was not found.', details: null, hint: null }]);
  const created2 = await signIn(C2, 'QA Customer Two', 'c2');
  assert.equal(linkPlan.length, 0, 'both answers were used');
  await evaluate('refresh().then(render)'); await settle();
  if (C2 !== C1) {
  assert.equal(await evaluate(`S.orders.some(o=>o.ref===${JSON.stringify(order.ref)} || o.id===${order.id})`), false, 'not in the list');
  await evaluate('nav.tab("deliveries")'); await until('S.tab==="deliveries" && !topScreen() && !NAV.busy'); await settle();
  assert.ok(!(await text()).includes(order.ref), 'not on the Deliveries tab');
  if (await evaluate('!!' + q('[data-a="goto"][data-s="past"]'))) { await tap('[data-a="goto"][data-s="past"]'); await until('S.sub==="past"'); await settle(); assert.ok(!(await text()).includes(order.ref), 'not in Past deliveries'); await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy'); }
  const steal = await evaluate(`api('/orders/${order.id}/cancel','POST',{}).then(()=>'ok',e=>e.message)`);
  assert.equal(steal, 'Order not found.', 'cannot cancel another customer\'s order');
  } else console.log('Another customer not seeing the order: skipped (set NAVERA_QA_OTHER_PHONE to a second test number)');
  await shot('c2-10-other-customer-deliveries');
  // 5 orders a day per customer: the 6th says so in the database's words; cancelled orders do not count
  const placed = [];
  try {
    const one = () => evaluate(`api('/orders','POST',{date:${JSON.stringify(firstDate)},items:[{variant_id:${paneer},qty:1}],pay:'cod',client_ref:crypto.randomUUID()}).then(r=>r.id,e=>'ERR '+e.message)`);
    // orders this customer already has from the last 24 hours (not cancelled, not weekly) count too, delivered ones included
    const already = await evaluate('refresh().then(()=>S.orders.filter(o=>o.status!=="cancelled" && !o.sub_id && o.created_at>=Date.now()-864e5).length)');
    for (let i = already; i < 5; i++) { const r = await one(); if (typeof r === 'number') placed.push(r); else assert.fail('order ' + (i + 1) + ': ' + r); }
    await evaluate('S.cart={' + paneer + ':1};saveCart();refresh().then(render)'); await settle();
    // (review 4) checkout starts on Pay after delivery, even when the last order was paid from the wallet
    await evaluate(`S.orders.push({id:999999,pay_method:'wallet',sub_id:null,status:'cancelled',date:'2026-01-01',total:0,detail:[],lines:[],created_at:Date.now()});S.co.pay='wallet';S.co.picked=false`);
    await tap('header [data-a="open"]'); await until('topScreen()?.k==="co"'); await settle();
    assert.equal(await evaluate('S.co.pay'), 'cod');
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-a="pay"]')].map(b=>b.dataset.p+':'+b.getAttribute('aria-pressed'))`), ['cod:true', 'wallet:false']);
    await tap('.ctabar .btn');
    const limit = 'You have placed a few orders today. Please WhatsApp us and we will sort the rest out with you.';
    await until(`document.getElementById("toast").textContent===${JSON.stringify(limit)}`);
    assert.equal(await evaluate('topScreen()?.k'), 'co', 'no order placed');
    await sleep(150); fs.writeFileSync(path.join(out, 'c2-10b-daily-limit.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64')); console.log('Captured c2-10b-daily-limit');
    await api_cancel(placed.pop()); // one cancelled: a new one is allowed again
    const sixth = await one(); assert.equal(typeof sixth, 'number', 'after a cancel: ' + sixth); placed.push(sixth);
    console.log('Daily limit: 5 orders, the 6th refused with the database message; a cancelled one frees a place');
  } finally { for (const id of placed) await api_cancel(id).catch(() => {}); }
  await evaluate('S.cart={};saveCart();nav.tab("deliveries")'); await until('S.tab==="deliveries" && !topScreen() && !NAV.busy');
  await evaluate('refresh().then(render)'); await settle();
  assert.equal(await evaluate(`S.orders.filter(o=>${JSON.stringify(placed)}.includes(o.id) && o.status!=='cancelled').length`), 0, 'every order this check made is cancelled');
  // Edit profile: app_update_profile, read back from the customer's own row
  await evaluate('nav.tab("account")'); await until('S.tab==="account" && !topScreen() && !NAV.busy'); await settle();
  await tap('.vp[data-s="profile"]'); await until('S.sub==="profile"'); await settle();
  const email = 'qa2+' + Date.now() + '@example.com';
  await type('#pname', 'QA Customer Two'); await type('#pemail', email); await type('#pdob', '1990-05-17'); await type('#pflat', 'QA-02B');
  await evaluate('markDirty()'); await tap('[data-a="fam"][data-d="1"]');
  const fam = await evaluate('S.fam');
  await shot('c2-11-edit-profile');
  // Update saves and goes back to Account, with "Profile updated"
  await tap('#upd'); await until(`S.me.email===${JSON.stringify(email)} && S.sub===null && !NAV.busy`); await settle();
  assert.deepEqual(await evaluate('[S.me.name,S.me.dob,S.me.flat,S.me.family]'), ['QA Customer Two', '1990-05-17', 'QA-02B', fam]);
  assert.equal(await evaluate('document.getElementById("toast").textContent'), 'Profile updated');
  // a wrong email: the app's own check, before anything is sent; it stays on Edit Profile
  await tap('.vp[data-s="profile"]'); await until('S.sub==="profile" && !!' + q('#parea')); await settle();
  await type('#pemail', 'not-an-email'); await tap('#upd');
  await until(`document.getElementById("err").textContent==="Enter a valid email address"`);
  assert.deepEqual(await evaluate('[S.me.email, S.sub]'), [email, 'profile']);
  // Edit profile, apartment search: switch to Other (a full address, flat optional), see it everywhere, then back
  const orig = await evaluate('({id:S.me.community_id, flat:S.me.flat, name:cleanName(community(S.me.community_id).name)})');
  const ADDR = '12 QA Street, Test Nagar, 600001';
  await type('#pemail', email); // the wrong email above is still in the form
  await tap('#parea'); await type('#parea', 'Zq Test Towers'); await tap('#parea-list .area-other'); await until('!!' + q('#paddr'));
  // first with everything blank: Supabase accepts it, and the app says the address is to be confirmed on WhatsApp
  const TBC = 'Other: address to be confirmed on WhatsApp';
  await type('#poname', ''); await type('#paddr', ''); await type('#pflat', '');
  await tap('#upd'); await until('isOtherArea(S.me.community_id) && !S.me.other_area_name && !S.me.address_line && !S.me.flat && S.sub===null && !NAV.busy'); await settle();
  assert.equal(await text('[data-s="addresses"] .mhelp'), TBC, 'blank Other: to be confirmed on WhatsApp');
  await tap('.vp[data-s="profile"]'); await until('S.sub==="profile" && !!' + q('#paddr')); await settle();
  await type('#poname', 'Zq Test Towers'); await type('#paddr', ADDR); await type('#pflat', ''); await shot('c2-11b-edit-profile-other');
  await tap('#upd'); await until(`S.me.address_line===${JSON.stringify(ADDR)} && S.sub===null && !NAV.busy`); await settle();
  const otherId = await otherAreaId();
  assert.deepEqual(await evaluate('[isOtherArea(S.me.community_id), S.me.other_area_name, S.me.flat]'), [true, 'Zq Test Towers', ''], 'saved in Supabase as Other, flat optional');
  assert.match(await text('[data-s="addresses"]'), new RegExp(`Zq Test Towers, ${ADDR}`), 'Account shows the full address');
  await tap('[data-a="goto"][data-s="addresses"]'); await until('S.sub==="addresses"'); await settle();
  assert.match(await text(), new RegExp(`Zq Test Towers, ${ADDR}`)); await shot('c2-11c-saved-address-other');
  await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy');
  await evaluate(`S.cart={${await evaluate('S.cat.products.find(p=>p.kind==="paneer").variants[0].id')}:1};saveCart();nav.tab("shop")`); await until('S.tab==="shop" && !NAV.busy');
  assert.equal(await text('.locline'), "Delivering to your address · we'll confirm on WhatsApp · Change", 'Home never shows the typed name or address');
  await tap('header [data-a="open"]'); await until('topScreen()?.k==="co"'); await settle();
  assert.match(await text(), new RegExp(`Delivery address Zq Test Towers, ${ADDR} Change`), 'checkout shows the full address');
  await shot('c2-11d-checkout-other-address', '.ccard:has(a[data-s="profile"])');
  await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy'); await evaluate('S.cart={};saveCart();nav.tab("account")'); await until('S.tab==="account" && !NAV.busy');
  // back to the listed apartment, first without a flat (optional; no stray comma), then with the original flat
  await tap('.vp[data-s="profile"]'); await until('S.sub==="profile"'); await settle();
  await tap('#parea'); await type('#parea', orig.name); await tap(`#parea-list li[data-id="${orig.id}"]`); await until('!!' + q('#pflat') + ' && !' + q('#paddr'));
  await type('#pflat', ''); await tap('#upd'); await until(`S.me.community_id===${orig.id} && !S.me.flat && !S.me.address_line && S.sub===null && !NAV.busy`); await settle();
  assert.equal(await text('[data-s="addresses"] .mhelp'), orig.name, 'no flat: no stray comma');
  await tap('.vp[data-s="profile"]'); await until('S.sub==="profile" && !!' + q('#pflat')); await settle();
  await type('#pflat', orig.flat); await tap('#upd'); await until(`S.me.community_id===${orig.id} && !S.me.address_line && S.me.flat===${JSON.stringify(orig.flat)} && S.sub===null && !NAV.busy`); await settle();
  assert.deepEqual(await evaluate('[S.me.flat, S.me.other_area_name, S.me.address_line]'), [orig.flat, '', ''], 'restored; Other fields cleared');
  console.log(`Edit profile: Other blank ("${TBC}"), then (${otherId.slice(0, 8)}…) with a full address in Account, Saved addresses and checkout; ${orig.name} without a flat, then restored`);
  // notification preferences go through the same call and keep the rest of the profile
  await tap('[data-a="goto"][data-s="notifications"]'); await until('S.sub==="notifications"'); await settle();
  const before = await evaluate('S.me.notif.offers');
  await tap('[data-a="notif"][data-k="offers"]'); await until(`S.me.notif.offers===${!before}`); await settle();
  assert.deepEqual(await evaluate('[S.me.email,S.me.flat]'), [email, 'QA-02B'], 'the rest of the profile is kept');
  await shot('c2-12-notifications');
  await tap('[data-a="notif"][data-k="offers"]'); await until(`S.me.notif.offers===${before}`); await settle();
  await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy');
  const area = await evaluate('S.me.community_id'); // (review) a number this phone does not know never clears the saved apartment
  assert.equal(await evaluate(`api('/me','PUT',{community_id:987654}).then(m=>m.community_id,e=>e.message)`), area);
  console.log('Edit profile and notification preferences saved through app_update_profile');
  await evaluate('nav.tab("account")'); await until('S.tab==="account" && !topScreen() && !NAV.busy'); await settle();
  await tap('[data-a="logout"]'); await until('!S.me && !S.token && !NAV.busy');
  console.log(C2 === C1 ? C2 + ' signed in again' : C2 + ' does not see or cancel', order.ref, created2 ? '(sign-up form shown: wrong referral refused, then signed in)' : '(existing customer)');

  assert.deepEqual(localApi, [], 'Supabase mode never calls /api');
  assert.deepEqual(errors, []);
  console.log('PASS supabase round A');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile */ }
}
