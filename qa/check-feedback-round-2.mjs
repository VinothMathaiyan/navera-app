// Feedback round 2 in the browser, at 360 px, against the Supabase DEV project (navera-dev):
//  1. Account has no "Fresh Paneer, Every Week" row.
//  2. Deliveries › Past deliveries: the last 5 delivered orders (newest first), Rate or stars, See all with cancelled ones.
//  3. Account › Notifications: four rows; this phone's switch (app_push_unregister / app_push_register, remembered on the
//     phone), Blocked in phone settings, the two account switches (app_update_profile) kept after signing out and in,
//     and a switch going back when offline.
//  4. "Other: my apartment isn't listed": the apartment name is required in Edit Profile and in the sign-up form; the
//     server asks for it only when a customer switches to Other, so one already on Other without a name still saves.
//  See all lists up to the newest 100 orders (the orders call's limit).
// Run with Node 22.13+ and desktop Chrome: node qa/check-feedback-round-2.mjs. Needs internet.
// Test number 9000000001, code 123456 (never 9000000002). The account's settings and address are put back at the end.
// A browser has no Android push, so a small stand-in for the Capacitor push plugin is loaded first: the app then calls the
// real app_push_register / app_push_unregister with the stand-in's token. QA_END=off leaves this phone switched off
// (no push_devices row for the token); otherwise it ends switched on (one row), so both can be checked in the database.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PHONE = '9000000001', CODE = '123456', TOKEN = 'qa-feedback-round-2-not-a-real-fcm-token';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-fb2-'));
const out = fileURLToPath(new URL('./feedback-round-2/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { DB: path.join(work, 'local.db'), NODE_ENV: 'test', ADMIN_KEY: 'local-browser-fixture', MSG91_AUTH_KEY: '', RAZORPAY_KEY_ID: '', WHATSAPP_TOKEN: '' });
const { start } = await import('../server.js');
const server = await start({ host: '127.0.0.1', port: 0 });
const origin = 'http://127.0.0.1:' + server.address().port;
const SUPA_HOST = 'https://rnwsmaktsklyyceyjtga.supabase.co';
const config = fs.readFileSync(fileURLToPath(new URL('../public/config.js', import.meta.url)), 'utf8');
assert.ok(config.includes(SUPA_HOST), 'config points at the DEV project');
const supaConfig = config.replace(/DATA_SOURCE: '\w+'/, "DATA_SOURCE: 'supabase'");

// the Android app's plugins, as far as push.js uses them; window.__perm is what Android answers
const FAKE_CAPACITOR = `(() => {
  window.__perm = 'granted'; window.__tok = ${JSON.stringify(TOKEN)}; window.__opened = 0;
  const l = {};
  const PushNotifications = {
    addListener(e, f) { (l[e] ||= []).push(f); return Promise.resolve({ remove() {} }); },
    checkPermissions: async () => ({ receive: window.__perm }),
    requestPermissions: async () => ({ receive: window.__perm }),
    register: async () => { setTimeout(() => (l.registration || []).forEach(f => f({ value: window.__tok })), 30); },
    removeAllDeliveredNotifications: async () => {},
  };
  const NaveraNotifications = { status: async () => ({ enabled: window.__perm === 'granted', channel: true }), openSettings: async () => { window.__opened++; } };
  window.Capacitor = { isNativePlatform: () => true, Plugins: { PushNotifications, NaveraNotifications } };
})();`;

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
const errors = [], rpcs = [], linkPlan = [];
let original = null, evaluate;
try {
  const debug = await wait(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], 'Chrome startup');
  const target = await (await fetch('http://127.0.0.1:' + debug + '/json/new?about:blank', { method: 'PUT' })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(ok => socket.onopen = ok);
  let id = 0; const calls = new Map(), requests = new Set();
  const cdp = (method, params = {}) => new Promise((ok, no) => { calls.set(++id, [ok, no]); socket.send(JSON.stringify({ id, method, params })); });
  socket.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { const [ok, no] = calls.get(m.id); calls.delete(m.id); m.error ? no(Error(m.error.message)) : ok(m.result); }
    else if (m.method === 'Fetch.requestPaused') {
      const r = m.params.request, requestId = m.params.requestId;
      if (r.url.includes('/config.js'))
        cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/javascript' }], body: Buffer.from(supaConfig).toString('base64') });
      else if (r.method === 'POST' && linkPlan.length) { // app_link_account answered by this script: the test number already has an account
        const body = linkPlan.shift();
        cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, body: Buffer.from(JSON.stringify(body)).toString('base64'),
          responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: origin }] });
      } else cdp('Fetch.continueRequest', { requestId });
    }
    else if (m.method === 'Network.requestWillBeSent') {
      const url = m.params.request.url;
      if (url.startsWith(SUPA_HOST)) requests.add(m.params.requestId);
      const rpc = /\/rest\/v1\/rpc\/(\w+)/.exec(url)?.[1];
      if (rpc && m.params.request.method === 'POST') rpcs.push({ rpc, body: m.params.request.postData || '' });
    }
    else if (['Network.loadingFinished', 'Network.loadingFailed'].includes(m.method)) requests.delete(m.params.requestId);
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error: ' + m.params.args.map(a => a.value ?? a.description).join(' '));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && m.params.entry.source !== 'network') errors.push('log: ' + m.params.entry.text);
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
  async function shot(name, selector, block = 'center', keepToast = false) {
    await settle();
    if (!keepToast) await evaluate('document.getElementById("toast").style.display="none"');
    await evaluate(selector ? q(selector) + '.scrollIntoView({block:' + JSON.stringify(block) + '})' : 'scrollTo(0,0)');
    await sleep(200); await noSideways(name);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64')); console.log('Captured ' + name);
  }
  const text = sel => evaluate(`(${sel ? q(sel) : 'document.getElementById("app")'}?.innerText || '').replace(/\\s+/g,' ').trim()`);
  const toast = msg => until(`document.getElementById("toast").style.display!=="none" && document.getElementById("toast").textContent.startsWith(${JSON.stringify(msg)})`);
  const calls_ = name => rpcs.filter(r => r.rpc === name).length;
  const ready = () => until('typeof S!=="undefined" && !!S.cat && !S.loading && !NAV.busy');
  async function signIn() {
    await tap('nav.bottom-nav [data-t="account"]'); await until('S.loginOpen'); await settle();
    await type('#phone', PHONE);
    for (let i = 0; ; i++) { // Supabase allows one code a minute per number: wait out "Please wait N seconds" and ask again
      await tap('[data-a="otp"]');
      const r = await until(`S.step===2 && !!${q('#code')} ? 'sent' : (/Please wait (\\d+) seconds?/.exec(document.querySelector('.login')?.innerText||'')||[])[1]`);
      if (r === 'sent' || i > 3) break;
      await sleep((Number(r) + 1) * 1000);
      if (await evaluate('S.step===2')) break; // the code went after all
    }
    await until('S.step===2 && !!' + q('#code')); await settle();
    await type('#code', CODE);
  }
  const signedIn = () => until(`S.me?.phone===${JSON.stringify(PHONE)} && !S.loading && !S.loginOpen && !NAV.busy`).then(settle);
  const openNotifications = async () => {
    await evaluate('nav.tab("account")'); await until('S.tab==="account" && !topScreen() && !NAV.busy');
    await tap('[data-a="goto"][data-s="notifications"]'); await until('S.sub==="notifications" && topScreen()?.k==="sub"'); await settle();
  };
  const phoneSwitch = '[data-a="pushtoggle"]';
  const checked = sel => evaluate(q(sel) + '.checked');

  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable'); await cdp('Log.enable');
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_CAPACITOR });
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/config.js*' }, { urlPattern: SUPA_HOST + '/rest/v1/rpc/app_link_account*' }] });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
  await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('.pcard'));
  await evaluate('document.fonts.ready.then(()=>1)'); await sleep(300);
  assert.equal(await evaluate('SUPA && NaveraPush.available'), true, 'Supabase mode, with the stand-in push plugin');
  await evaluate('window.confirm = window.alert = () => { throw Error("browser popup used") }');

  // ---- 4b. Sign-up form: Other needs the apartment's name (the account is made by app_link_account) ----
  linkPlan.push({ needs_profile: true }); // this number already has an account: answer as for a new customer once
  await signIn(); await until('S.step===3 && !!' + q('#name')); await settle();
  await type('#name', 'QA Customer One');
  await type('#sarea', 'Zq Test Towers'); await tap('#sarea-list .area-other'); await until('!!' + q('#soname'));
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#sarea-more label')].map(l=>l.textContent)`),
    ['Apartment / community name', 'Flat / block / street (optional)', 'Flat / house no. (optional)']);
  const linksBefore = calls_('app_link_account');
  await tap('[data-a="login"]'); await until(`${q('#soname-err')}.textContent!==""`); await settle();
  assert.equal(await text('#soname-err'), 'Please enter your apartment / community name.');
  assert.equal(await evaluate('document.activeElement.id'), 'soname', 'the empty field gets the focus');
  assert.equal(calls_('app_link_account'), linksBefore, 'nothing is sent with an empty name');
  assert.equal(await text('#err'), '', 'said under the field only');
  await shot('01-signup-other-name-required', '#soname');
  await type('#soname', 'Zq'); assert.equal(await text('#soname-err'), '', 'typing clears the message');
  await evaluate('nav.back()'); await until('!S.loginOpen && !NAV.busy'); await settle();
  console.log('Sign-up: Other without a name is stopped under the field');

  // ---- sign in for real ----
  const registersBefore = calls_('app_push_register');
  await signIn(); await signedIn();
  await wait(() => calls_('app_push_register') > registersBefore, 'this phone registered on sign-in');
  const me = await evaluate('JSON.stringify(S.me)').then(JSON.parse);
  original = { community_id: me.community_id, flat: me.flat, notif: me.notif };
  assert.equal(await evaluate('isOtherArea(S.me.community_id)'), false, 'the test account starts on a listed apartment');
  if (!me.notif.sub_reminders || !me.notif.offers) { // an earlier run stopped halfway: start from on, on
    await evaluate(`api('/me/notifications','PUT',{sub_reminders:true,offers:true}).then(m=>{S.me=m})`);
  }

  // ---- 1. Account: no weekly plan row ----
  await evaluate('nav.tab("account")'); await until('S.tab==="account" && !topScreen() && !NAV.busy'); await settle();
  assert.doesNotMatch(await text('.menu'), /Fresh Paneer, Every Week/);
  assert.equal(await evaluate('!!' + q('.menu [data-a="openplan"]')), false);
  assert.match(await text('.menu'), /^Saved addresses .* Refer & earn .* Notifications Order updates and reminders/);
  await shot('02-account', null);
  console.log('Account: no "Fresh Paneer, Every Week" row');

  // ---- 2. Deliveries › Past deliveries ----
  await evaluate('nav.tab("deliveries")'); await until('S.tab==="deliveries" && !topScreen() && !NAV.busy'); await evaluate('refresh().then(render)'); await settle();
  const want = await evaluate(`JSON.stringify(S.orders.filter(o=>o.status==="delivered").sort(byNewest).slice(0,5).map(o=>o.id))`).then(JSON.parse);
  assert.ok(want.length > 0, 'the test account has a delivered order');
  const rows = await evaluate(`JSON.stringify([...document.querySelectorAll('.past-card .past-row')].map(r=>({o:+r.querySelector('.past-main').dataset.o,t:r.innerText.replace(/\\s+/g,' ').trim(),c:r.classList.contains('cancelled'),rate:!!r.querySelector('[data-a="rate"]'),stars:r.querySelector('.past-stars')?.getAttribute('aria-label')||''})))`).then(JSON.parse);
  assert.deepEqual(rows.map(r => r.o), want, 'the last 5 delivered orders, newest first');
  assert.ok(rows.length <= 5 && rows.every(r => !r.c), 'no cancelled order on the Deliveries tab');
  assert.equal(await text('#past-title'), 'Past deliveries');
  for (const r of rows) {
    const o = await evaluate(`JSON.stringify(S.orders.find(x=>x.id===${r.o}))`).then(JSON.parse);
    assert.ok(r.t.startsWith(`${await evaluate(`DS(${JSON.stringify(o.date)})`)} · ${o.items} · ₹`), 'date · items · total: ' + r.t);
    assert.match(r.t, o.paid ? / · Paid/ : / · Unpaid/);
    if (o.rating) assert.equal(r.stars, `Rated ${o.rating === 1 ? '1 star' : o.rating + ' stars'}`, 'a rated order shows its stars');
    else assert.ok(r.rate, 'an order not rated has Rate');
  }
  console.log('Past deliveries:', rows.map(r => r.t + (r.stars ? ' [' + r.stars + ']' : r.rate ? ' [Rate]' : '')).join(' | '));
  const upcoming = await evaluate('upcomingDays().length + subGroups().length');
  if (!upcoming) assert.match(await text('.dl-page'), /Nothing on the way yet Order fresh paneer Or get it every week/, 'the empty state keeps its buttons');
  await shot('03-deliveries-past', '.past-card', upcoming ? 'center' : 'end');
  // a row opens the order details; Rate opens the rating sheet (nothing is sent here)
  await tap(`.past-card .past-main[data-o="${rows[0].o}"]`); await until(`S.detail===${rows[0].o} && topScreen()?.k==="detail"`); await settle();
  await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy');
  const rateRow = rows.find(r => r.rate);
  if (rateRow) {
    await tap(`.past-card [data-a="rate"][data-o="${rateRow.o}"]`); await until(`S.review?.order_id===${rateRow.o} && !!document.querySelector('dialog[open] .review-submit')`); await settle();
    await shot('04-rate-sheet-from-past', 'dialog[open]');
    await evaluate('nav.back()'); await until('!S.review && !topScreen() && !NAV.busy'); await settle();
  }
  // See all: every past order newest first, cancelled ones greyed with "Cancelled"
  await tap('.past-card [data-a="goto"][data-s="past"]'); await until('S.sub==="past" && topScreen()?.k==="sub"'); await settle();
  const all = await evaluate(`JSON.stringify([...document.querySelectorAll('.past-row')].map(r=>({o:+r.querySelector('.past-main').dataset.o,c:r.classList.contains('cancelled'),b:r.querySelector('.past-cancel')?.textContent||''})))`).then(JSON.parse);
  const wantAll = await evaluate(`JSON.stringify(S.orders.filter(isPastOrder).sort(byNewest).map(o=>[o.id,o.status==="cancelled"]))`).then(JSON.parse);
  assert.deepEqual(all.map(r => [r.o, r.c]), wantAll, 'See all: every past order, newest first');
  const loaded = await evaluate('S.orders.length');
  assert.ok(loaded > 30 && loaded <= 100, 'the orders call now goes up to 100 (this account has more than 30): ' + loaded);
  assert.ok(all.filter(r => r.c).every(r => r.b === 'Cancelled'), 'cancelled ones say Cancelled');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.past-row.cancelled .past-main')).opacity`), '0.6', 'greyed');
  await shot('05-see-all', null);
  await shot('05b-see-all-cancelled', '.past-row.cancelled');
  await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy');
  console.log(`See all: ${all.length} past orders, ${all.filter(r => r.c).length} cancelled`);

  // ---- 3. Account › Notifications ----
  await openNotifications();
  const rowsText = await evaluate(`JSON.stringify([...document.querySelectorAll('.notif-row')].map(r=>r.innerText.replace(/\\s+/g,' ').trim()))`).then(JSON.parse);
  assert.deepEqual(rowsText, [
    'Notifications on this phone Turn off to stop pop-ups. You\'ll still see them under 🔔.',
    'Order updates Milk sourced · On the way · Delivered Always on',
    'Weekly plan reminder A day before your weekly delivery, so you can change or skip.',
    'News and offers New items and offers. Not often.',
  ]);
  assert.equal(await evaluate(`document.querySelectorAll('#app .card').length===1 && document.querySelectorAll('#app .card .notif-row').length===4 && !document.querySelector('#app .card > .pb > :not(.notif-row)')`), true, 'the four rows and nothing else');
  assert.deepEqual([await checked(phoneSwitch), await checked('[data-k="sub_reminders"]'), await checked('[data-k="offers"]')], [true, true, true]);
  await shot('06-notifications', null);

  // this phone off: its token comes off the account and stays off after the app starts again
  const unregBefore = calls_('app_push_unregister');
  await tap(phoneSwitch); await toast('Saved'); await settle();
  assert.equal(calls_('app_push_unregister'), unregBefore + 1);
  assert.ok(rpcs.at(-1).body.includes(TOKEN) || rpcs.some(r => r.rpc === 'app_push_unregister' && r.body.includes(TOKEN)), 'this phone\'s token');
  assert.equal(await checked(phoneSwitch), false);
  assert.equal(await evaluate('localStorage.nv_push_off'), '1', 'the choice is kept on the phone');
  await shot('07-notifications-phone-off', null, 'center', true);
  const regBeforeReload = calls_('app_push_register');
  await cdp('Page.reload'); await until('typeof S!=="undefined" && !!S.me && !S.loading && !NAV.busy'); await sleep(2500); await settle();
  assert.equal(calls_('app_push_register'), regBeforeReload, 'switched off: the next start does not register the phone');
  await openNotifications();
  assert.equal(await checked(phoneSwitch), false, 'still off after the app starts again');
  // on again
  await tap(phoneSwitch); await toast('Saved'); await settle();
  assert.equal(calls_('app_push_register'), regBeforeReload + 1, 'registered again');
  assert.equal(await checked(phoneSwitch), true);
  assert.equal(await evaluate('localStorage.nv_push_off ?? null'), null);
  console.log('This phone: off (app_push_unregister, kept after a restart), on (app_push_register)');

  // offline: the switch goes back and the shared offline message shows
  await cdp('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await tap(phoneSwitch); await until('S.pushBusy==null && !!' + q('.offline-bar')); await settle();
  assert.equal(await checked(phoneSwitch), true, 'offline: the phone switch goes back');
  assert.equal(await evaluate('localStorage.nv_push_off ?? null'), null, 'and nothing is remembered');
  await tap('[data-k="offers"]'); await until('S.notifBusy?.offers===undefined && !!' + q('.offline-bar')); await settle();
  assert.equal(await checked('[data-k="offers"]'), true, 'offline: News and offers goes back');
  await shot('08-notifications-offline', null);
  await cdp('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await evaluate('dispatchEvent(new Event("online"))'); await settle();
  console.log('Offline: both switches go back, the offline message shows');

  // blocked in Android's settings
  await evaluate('window.__perm="denied"; refreshPushState()'); await until(`S.pushState==="blocked"`); await settle();
  assert.match(await text('.notif-row'), /^Notifications on this phone Blocked in phone settings\. Open settings$/);
  assert.equal(await evaluate(q('.notif-row .switch input') + '.disabled'), true);
  await shot('09-notifications-blocked', null);
  await tap('[data-a="pushsettings"]'); await until('window.__opened===1');
  await evaluate('window.__perm="granted"; refreshPushState()'); await until(`S.pushState==="on"`); await settle();
  console.log('Blocked: "Blocked in phone settings." with Open settings');

  // the two account switches: saved on the server, kept after signing out and in again
  const updBefore = calls_('app_update_profile');
  await tap('[data-k="sub_reminders"]'); await toast('Saved'); await settle();
  await tap('[data-k="offers"]'); await toast('Saved'); await settle();
  assert.equal(calls_('app_update_profile'), updBefore + 2);
  const sent = rpcs.filter(r => r.rpc === 'app_update_profile').slice(-1)[0].body;
  assert.match(sent, /"p_notify_plan_reminders":false/); assert.match(sent, /"p_notify_offers":false/);
  assert.match(sent, /"p_name":"QA Customer One"/, 'the rest of the profile is sent unchanged');
  await shot('10-notifications-both-off', null);
  await evaluate('nav.back()'); await until('S.tab==="account" && !topScreen() && !NAV.busy'); await settle();
  await tap('[data-a="logout"]'); await until('!S.me && !NAV.busy'); await settle();
  await signIn(); await signedIn(); await openNotifications();
  assert.deepEqual([await checked('[data-k="sub_reminders"]'), await checked('[data-k="offers"]')], [false, false], 'kept after signing out and in');
  await tap('[data-k="sub_reminders"]'); await toast('Saved'); await settle();
  await tap('[data-k="offers"]'); await toast('Saved'); await settle();
  assert.deepEqual([await checked('[data-k="sub_reminders"]'), await checked('[data-k="offers"]')], [true, true]);
  console.log('Weekly plan reminder and News and offers: saved, kept after signing out and in, put back on');

  // ---- 4a. Edit Profile: Other needs the apartment's name ----
  await evaluate('nav.tab("account")'); await until('S.tab==="account" && !topScreen() && !NAV.busy');
  await tap('[data-a="goto"][data-s="profile"]'); await until('S.sub==="profile" && !!' + q('#parea')); await settle();
  await type('#parea', 'Zq Test Towers'); await tap('#parea-list .area-other'); await until('!!' + q('#poname'));
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#parea-more label')].map(l=>l.textContent)`),
    ['Apartment / community name', 'Flat / block / street (optional)', 'Flat / house no. (optional)']);
  const upd2 = calls_('app_update_profile');
  await tap('[data-a="saveprofile"]'); await until(`${q('#poname-err')}.textContent!==""`); await settle();
  assert.equal(await text('#poname-err'), 'Please enter your apartment / community name.');
  assert.equal(calls_('app_update_profile'), upd2, 'not saved');
  assert.equal(await evaluate('S.sub'), 'profile', 'still on Edit Profile');
  await shot('11-edit-profile-other-name-required', '#poname');
  await type('#poname', 'Zq Test Towers'); await type('#paddr', 'Block B, 2nd Street');
  await tap('[data-a="saveprofile"]'); await toast('Profile updated'); await until('S.sub!=="profile" || !topScreen()'); await settle();
  assert.equal(calls_('app_update_profile'), upd2 + 1, 'saved with a name');
  assert.equal(await evaluate('S.me.other_area_name'), 'Zq Test Towers');
  console.log('Edit Profile: Other without a name is stopped, with a name it saves');
  // the server: already on Other, an empty name is accepted (so such customers can still save their switches) ...
  const other = await evaluate('otherArea().id'), put = body => evaluate(`api('/me','PUT',${JSON.stringify(body)}).then(()=>'saved',e=>e.message)`);
  assert.equal(await put({ community_id: other, other_area_name: '', address: '' }), 'saved', 'already on Other: saved without a name');
  assert.equal(await evaluate(`api('/me/notifications','PUT',{offers:false}).then(m=>String(m.notif.offers),e=>e.message)`), 'false', 'Other without a name: a switch still saves');
  assert.equal(await evaluate(`api('/me/notifications','PUT',{offers:true}).then(m=>String(m.notif.offers),e=>e.message)`), 'true');
  // ... switching to Other without a name is refused, and the app shows the server's words as they are
  assert.equal(await put({ community_id: original.community_id, flat: original.flat, other_area_name: '', address: '' }), 'saved');
  assert.equal(await put({ community_id: other, other_area_name: '', address: '' }), 'Please enter your apartment / community name.');
  console.log('Server: Other without a name is refused only when switching to Other; an existing one still saves its switches');
  assert.deepEqual(errors, [], 'no errors in the console');
  console.log('All feedback round 2 checks passed');
} finally {
  // put the test account back: its apartment and flat, both settings on; this phone ends on or off as QA_END says
  if (original && evaluate) {
    try {
      await evaluate(`api('/me','PUT',{community_id:${original.community_id},flat:${JSON.stringify(original.flat)},other_area_name:'',address:''})`);
      await evaluate(`api('/me/notifications','PUT',{sub_reminders:true,offers:true})`);
      if (process.env.QA_END === 'off') await evaluate(`api('/push/unregister','POST',{token:${JSON.stringify(TOKEN)}}).then(()=>NaveraPush.setMuted(true))`);
      else await evaluate(`api('/push/register','POST',{token:${JSON.stringify(TOKEN)}})`);
      console.log('Test account put back; this phone ends ' + (process.env.QA_END === 'off' ? 'off' : 'on'));
    } catch (e) { console.log('Could not put the test account back: ' + e.message); }
  }
  socket?.close(); chrome.kill(); server.close();
}
