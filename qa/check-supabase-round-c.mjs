// Supabase round C in the browser, at 360 px, against the Supabase DEV project (navera-dev): the weekly plan, the
// Deliveries tab, day requests and ratings. Run with Node 22.13+ and desktop Chrome: node qa/check-supabase-round-c.mjs.
// Needs internet. CHROME_PATH can override the executable. public/config.js is answered with DATA_SOURCE 'supabase'.
// Test number 9000000002, code 123456: start a plan (2 x 200 g, Saturday, pay after delivery), skip and undo a date, pause
// 2 deliveries, resume, switch payment to the wallet with the inline Add money, add ghee to the next delivery, send a day
// request, cancel the plan. Each run adds test money to the wallet (one delivery) and one day request, and leaves the
// plan cancelled and the ghee orders cancelled. A delivered order is rated when there is one not yet rated; rating it
// again is refused. The plan-moved notice and "Being prepared" are shown from a changed app_plan answer (no apartment in
// DEV stops a weekday); Change day from that notice is real and carries a skipped date to the new day.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-supa-'));
const out = fileURLToPath(new URL('./supabase-round-c/', import.meta.url));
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
let planFake = null;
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
      if (m.params.responseStatusCode !== undefined) { // app_plan's answer: changed only while planFake is set
        if (!planFake || m.params.responseStatusCode !== 200) return void cdp('Fetch.continueRequest', { requestId });
        cdp('Fetch.getResponseBody', { requestId }).then(({ body, base64Encoded }) => {
          const p = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString() : body);
          cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: m.params.responseHeaders, body: Buffer.from(JSON.stringify(p && planFake(p))).toString('base64') });
        });
      } else if (r.url.includes('/config.js')) // config.js for this run: Supabase mode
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
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/config.js*' }, { urlPattern: SUPA_HOST + '/rest/v1/rpc/app_link_account*' },
    { urlPattern: SUPA_HOST + '/rest/v1/rpc/app_plan', requestStage: 'Response' }] });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
  await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('.pcard'));
  await evaluate('document.fonts.ready.then(()=>1)'); await sleep(300);


  const inr = n => '₹' + Number(n).toLocaleString('en-IN');
  const planNow = () => evaluate(`api('/subs').then(s=>s[0]||null)`);
  const toDeliveries = async () => { await evaluate('nav.tab("deliveries")'); await until('S.tab==="deliveries" && !topScreen() && !NAV.busy'); await evaluate('refresh().then(render)'); await settle(); };
  const toast = msg => until(`document.getElementById("toast").textContent.startsWith(${JSON.stringify(msg)})`);
  const stage = s => until(`S.wallet?.flow?.stage===${JSON.stringify(s)} && !S.wallet.flow.busy && !!document.querySelector('dialog[open]')`);
  const uniqueDates = async () => { // the Deliveries list never shows a date twice
    const d = await evaluate('JSON.stringify(upcomingDays().map(x=>x.date))'), list = JSON.parse(d);
    assert.equal(new Set(list).size, list.length, 'a date shows once: ' + d);
    const shown = await evaluate(`(()=>{const days=upcomingDays();return JSON.stringify(upcomingWeekly(new Set(days.map(x=>x.date)), subGroups()[0]||[]).filter(x=>x.es.some(e=>!e.u.skipped && !e.u.paused)).map(x=>x.date).filter(d=>days.some(x=>x.date===d && (x.plan.length||x.orders.length))))})()`);
    // (a skipped or paused date stays listed with Undo or Resume, as in local mode)
    assert.equal(shown, '[]', 'a plan date shown as a delivery card is not listed again under Upcoming weekly dates');
  };

  // Sign in from the Account tab; Cancel plan's question is answered Yes for this run
  assert.equal(await evaluate('SUPA'), true);
  await evaluate('window.confirm = window.alert = () => { throw Error("browser popup used") }'); // the app asks in its own sheets
  await tap('nav.bottom-nav [data-t="account"]'); await until('S.loginOpen'); await settle();
  await type('#phone', '9000000002'); await tap('[data-a="otp"]'); await until('S.step===2 && !!' + q('#code')); await settle();
  await type('#code', '123456'); // six digits are checked on their own
  await until('S.me?.phone==="9000000002" && !S.loading && !S.loginOpen && !NAV.busy'); await settle();
  const left = await planNow();
  if (left) { await evaluate(`api('/subs/${left.id}','PATCH',{action:'cancel'})`); console.log('A plan left by an earlier run was cancelled first'); }
  // and ghee orders an interrupted run left open (this test account orders ghee only in this check)
  const leftGhee = await evaluate('refresh().then(()=>S.orders.filter(o=>o.can_cancel && o.detail.every(l=>l.kind==="ghee")).map(o=>o.id))');
  for (const id of leftGhee) await api_cancel(id);
  if (leftGhee.length) console.log('Ghee orders left by an earlier run were cancelled first:', leftGhee.length);
  await evaluate('nav.tab("account")'); await until('S.tab==="account" && !topScreen() && !NAV.busy'); await evaluate('refresh().then(render)'); await settle();
  assert.doesNotMatch(await text(), /Fresh Paneer, Every Week/, 'Account has no weekly plan row (it lives in Deliveries and on Home)');

  // Rate a delivered order (when one is waiting): app_rate_order, then "Reviewed"
  const toRate = await evaluate('S.orders.find(o=>o.status==="delivered" && !o.reviewed)?.id ?? null');
  if (toRate != null) {
    await evaluate(`nav.open({k:'review',o:${toRate},n:5})`); await until('!!S.review && !!' + q('.review-submit')); await settle();
    await shot('01-rate', 'dialog');
    await tap('.review-submit'); await toast('Thank you for your review'); await settle();
    await evaluate('refresh().then(render)'); await settle();
    assert.equal(await evaluate(`S.orders.find(o=>o.id===${toRate}).reviewed`), true, 'the rating is saved');
    console.log('Rated a delivered order: Reviewed');
  } else console.log('Rate: every delivered order is already rated (rated on an earlier run)');
  const rated = await evaluate('S.orders.find(o=>o.status==="delivered" && o.reviewed)?.id ?? null');
  if (rated != null) {
    assert.equal(await evaluate(`api('/reviews','POST',{order_id:${rated},rating:4,text:''}).then(()=>'saved',e=>e.message)`), 'You have already rated this order. Thank you.');
    console.log('A second rating is refused with the database message');
    await evaluate(`nav.open({k:'detail',o:${rated}})`); await until('!!S.detail'); await settle();
    assert.doesNotMatch(await text(), /Rate/, 'a rated order offers no Rate button'); await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy');
  }

  // 1. Start a plan from checkout: 2 x 200 g, Every week, Saturday, pay after delivery
  const p200 = await evaluate('S.cat.products.flatMap(p=>p.variants).find(v=>v.price===165).id');
  const per = 2 * await evaluate(`variant(${p200}).weekly_price`);
  const ghee = await evaluate('S.cat.products.find(p=>p.kind==="ghee").variants[0].id');
  await evaluate(`S.cart={${p200}:2,${ghee}:1};saveCart();nav.tab("shop")`); await until('S.tab==="shop" && !NAV.busy'); await settle();
  assert.match(await text('.subpromo'), /Fresh Paneer, Every Week .*Start/);
  await tap('header [data-a="open"]'); await until('topScreen()?.k==="co"'); await settle();
  // "None of these days work?" on checkout: the day request goes to app_day_request
  await tap('[data-a="dayreq"]'); await until('!!S.dayReq && !!' + q('dialog.dayreq')); await settle();
  await tap('[data-a="drday"][data-day="4"]'); await type('#dr-note', 'QA: Thursdays would suit us');
  await evaluate('S.dayReq.note=document.getElementById("dr-note").value');
  await shot('02-day-request', 'dialog');
  await tap('[data-a="senddayreq"]');
  // the database takes 5 requests a day per customer; after that its own message shows in the sheet
  const LIMIT = 'Thanks, we have your requests. Our team will reach out.';
  await until(`(S.dayReqSent && !S.dayReq && !NAV.busy) || document.getElementById('dr-err')?.textContent===${JSON.stringify(LIMIT)}`); await settle();
  if (await evaluate('!!S.dayReq')) {
    await shot('02b-day-request-limit', 'dialog');
    await evaluate('nav.back()'); await until('!S.dayReq && topScreen()?.k==="co" && !NAV.busy'); await settle();
    console.log('Day request: refused with the database\'s message (5 already today)');
  } else {
    assert.match(await text(), /Thanks\. For now we deliver on the days above\./);
    console.log('Day request sent (Thursday, with a note)');
  }
  await tap('.seg button:nth-child(2)'); await until('S.co.mode==="repeat"'); await settle();
  assert.equal(await evaluate('S.co.pay'), 'cod', 'Pay after delivery');
  assert.doesNotMatch(await text(), /Weekly saving|save \d+%|You save/i, 'no saving: the weekly price equals the normal price today');
  const sat = await evaluate(`S.slots.find(s=>new Date(s.date).getUTCDay()===6)?.date`);
  assert.ok(sat, 'a Saturday is open');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-a="date"]')].map(b=>b.dataset.d)`), await evaluate('S.slots.map(s=>s.date)'), 'every open date is offered');
  assert.match(await text(), /The ghee comes once, with this first delivery\./);
  await tap(`[data-a="date"][data-d="${sat}"]`); await until(`S.co.date===${JSON.stringify(sat)}`); await settle();
  await shot('03-checkout-every-week', '.seg');
  // the ghee makes the first delivery cost more: one line above the button, from the packs' weekly_price (qa/check-ux-prelaunch.mjs)
  assert.equal(await text('.ctabar .first-then'), `First delivery ${inr(per + await evaluate(`variant(${ghee}).price`))} · then ${inr(per)} every Saturday`);
  await tap('.ctabar .btn'); await until('topScreen()?.k==="done"'); await settle();
  assert.match(await text(), new RegExp(`Your weekly plan has started First delivery on ${await evaluate(`DL(${JSON.stringify(sat)})`)}`));
  await shot('04-plan-started');
  let plan = await planNow();
  assert.equal(new Date(plan.start_date).getUTCDay(), 6, 'Saturdays');
  assert.deepEqual([plan.pay_method, plan.items.map(i => i.qty + ' x ' + i.label), plan.per_delivery], ['cod', ['2 x 200 g'], per]);
  assert.equal(plan.upcoming.length, 5, 'the next 5 plan dates');
  assert.equal(plan.upcoming[0].date, sat, 'the plan starts on the date chosen');
  await evaluate('refresh()');
  const firstGhee = await evaluate(`S.orders.find(o=>o.status!=="cancelled" && o.date===${JSON.stringify(sat)} && o.detail.every(l=>l.kind==="ghee"))`);
  assert.ok(firstGhee, 'the ghee is a one-time order on the first delivery, saved with the plan');
  console.log('Plan started: Saturdays, 2 x 200 g,', inr(per), 'pay on delivery; first', sat, '; ghee', firstGhee.ref, 'with it (one call)');

  // Deliveries: the plan card and its upcoming dates; Home's calendar shows them
  await toDeliveries();
  assert.match(await text('.plan-card'), new RegExp(`Your weekly plan Manage Saturdays 2 × Fresh Paneer 200 g · ${inr(per)} · Pay after delivery`));
  assert.deepEqual(await evaluate(`(()=>{const d=upcomingDays().find(x=>x.date===${JSON.stringify(sat)});return [d.plan.length,d.orders.length]})()`), [1, 1], 'the first delivery: plan and ghee in one card');
  await uniqueDates();
  await shot('05-deliveries-plan');
  await evaluate('nav.tab("shop")'); await until('S.tab==="shop" && !NAV.busy'); await settle();
  await evaluate(`S.calOpen=true;S.cal={sel:${JSON.stringify(plan.upcoming[1].date)},week:null};render()`); await settle();
  assert.match(await text('.cal-card'), new RegExp(`Upcoming 2 × Fresh Paneer 200 g · ${inr(per)}`));
  await shot('06-home-calendar', '.cal-card');

  // 2. Skip a date, then Undo
  await toDeliveries();
  const d2 = plan.upcoming[1].date;
  await evaluate('S.datesOpen=true;render()'); await settle(); // the dates start collapsed (qa/check-collapse-sections.mjs)
  await tap(`.plan-card [data-a="skip"][data-d="${d2}"]`); await toast('Skipped'); await settle();
  plan = await planNow();
  assert.equal(plan.upcoming.find(u => u.date === d2).skipped, true, 'skipped in the database');
  assert.match(await text('.plan-card'), /Skipped/);
  await shot('07-skipped', '.plan-card');
  await tap(`.plan-card [data-a="skip"][data-d="${d2}"][data-u="1"]`); await toast(`${await evaluate(`DS(${JSON.stringify(d2)})`)} is back on`); await settle();
  assert.equal((await planNow()).upcoming.find(u => u.date === d2).skipped, false, 'undone');
  console.log('Skipped', d2, 'then Undo');

  // 3. Pause 2 deliveries from Manage > Need a break; the dates show as paused, back on the third
  await tap('.plan-card [data-a="manage"]'); await until('topLayer()?.k==="manage" && !!' + q('dialog.manage')); await settle();
  await tap('[data-a="managebreak"]'); await until('S.manageBreak===true'); await settle();
  const dates = plan.upcoming.map(u => u.date), DSx = d => evaluate(`DS(${JSON.stringify(d)})`);
  assert.match(await text('[data-a="pause"][data-w="d2"]'), new RegExp(`Pause 2 deliveries ${await DSx(dates[0])} and ${await DSx(dates[1])} · Back on ${await DSx(dates[2])}`));
  await shot('08-manage-break', 'dialog');
  await tap('[data-a="pause"][data-w="d2"]'); await toast('Deliveries paused'); await settle();
  plan = await planNow();
  assert.deepEqual(plan.upcoming.map(u => u.paused), [true, true, false, false, false], 'the next 2 dates are paused');
  assert.equal(plan.back_on, dates[2]);
  assert.match(await text('.plan-card'), new RegExp(`Paused · Back on ${await DSx(dates[2])}`));
  await uniqueDates();
  await shot('09-paused');
  console.log('Paused', dates[0], 'and', dates[1], '; back on', dates[2]);

  // 4. Resume
  await tap('.plan-card [data-a="resume"]'); await toast('Deliveries resumed'); await settle();
  plan = await planNow();
  assert.deepEqual([plan.paused, plan.upcoming.some(u => u.paused)], [false, false]);
  assert.match(await text('.plan-card'), /Saturdays/);
  console.log('Resumed');

  // 5. Payment: Wallet with the inline Add money (the wallet does not cover a delivery yet)
  await tap('.plan-card [data-a="manage"]'); await until('topLayer()?.k==="manage"'); await settle();
  // Manage's + and − are a draft: one app_plan_save on Save changes, with the amount the sheet showed; then back to 2
  const wk = per / 2, from = await evaluate('DS(S.subs[0].change_from)');
  await tap(`dialog.manage [data-a="subqty"][data-v="${p200}"][data-d="1"]`); await settle();
  assert.equal((await planNow()).per_delivery, per, 'nothing saved on a tap');
  assert.equal(await text('dialog.manage .draft-box p'), `New weekly amount ${inr(per + wk)} (was ${inr(per)}), from ${from}`);
  await tap('dialog.manage [data-a="savedraft"]'); await until('!' + q('dialog.manage .draft-box') + ' && S.subs[0].items[0].qty===3'); await settle();
  assert.equal((await planNow()).per_delivery, per + wk, 'saved: the amount the sheet showed');
  await tap(`dialog.manage [data-a="subqty"][data-v="${p200}"][data-d="-1"]`); await settle();
  await tap('dialog.manage [data-a="savedraft"]'); await until('!' + q('dialog.manage .draft-box') + ' && S.subs[0].items[0].qty===2'); await settle();
  assert.equal((await planNow()).per_delivery, per);
  console.log('Manage: draft, Save changes (app_plan_save) and back to 2 x 200 g');
  const avail = await evaluate('S.me.available');
  if (avail < per) {
    assert.match(await text('[data-a="subpay"][data-p="wallet"]'), /Wallet .*Tap to add money/);
    await tap('[data-a="subpay"][data-p="wallet"]'); await until('topLayer()?.k==="qtop" && !S.wallet.loading && !!document.getElementById("wallet-amount")'); await settle();
    assert.match(await text('dialog.qtop'), new RegExp(`One delivery is ${inr(per)}\\.`));
    await shot('10-plan-add-money', 'dialog.qtop');
    await tap('[data-a="walletPreset"]'); // "1 delivery (₹…)"
    await tap('#wallet-add'); await stage('confirm'); await tap('dialog [data-a="walletContinue"]'); await stage('provider');
    await tap('dialog [data-a="walletOutcome"][data-result="Success"]');
    await toast(''); await until('S.subs[0]?.pay_method==="wallet"'); await settle();
    assert.match(await evaluate('document.getElementById("toast").textContent'), /added\. Your plan now pays from wallet\./);
  } else { // a wallet that already covers a delivery (an earlier run's money): Wallet is chosen straight away
    await tap('[data-a="subpay"][data-p="wallet"]'); await until('S.subs[0]?.pay_method==="wallet"'); await settle();
    await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy');
  }
  plan = await planNow();
  assert.equal(plan.pay_method, 'wallet', 'the plan pays from the wallet');
  await until('!topScreen() && !NAV.busy'); await settle();
  assert.match(await text('.plan-card'), new RegExp(`${inr(per)} · Wallet`));
  console.log('Payment switched to Wallet', avail < per ? '(inline Add money first)' : '(the wallet already covered it)');

  // 6. Ghee on the next delivery: a one-time order joining the plan's date, shown as one delivery
  await evaluate(`S.cart={${ghee}:1};saveCart();S.co.mode="once";S.co.dateTouched=false;nav.tab("shop")`); await until('S.tab==="shop" && !NAV.busy'); await settle();
  await tap('header [data-a="open"]'); await until('topScreen()?.k==="co"'); await settle();
  const next = plan.next_open;
  assert.match(await text(), new RegExp(`Add to your ${await DSx(next)} delivery`));
  assert.equal(await evaluate('S.co.date'), next, 'the plan\'s next delivery is chosen');
  // the plan pays from the wallet: Wallet is chosen by default when what is available covers the ghee, never when it does not
  const availNow = await evaluate('S.me.available'), gheePrice = await evaluate(`variant(${ghee}).price`);
  assert.equal(await evaluate('S.co.pay'), availNow >= gheePrice ? 'wallet' : 'cod', `default with ${inr(availNow)} available`);
  await evaluate('S.co.pay="cod";S.co.picked=true;render()'); await settle();
  await shot('11-ghee-add-to-delivery', `[data-a="date"][data-d="${next}"]`);
  await tap('.ctabar .btn'); await until('topScreen()?.k==="done"'); await settle();
  const gheeOrder = await evaluate(`S.orders.filter(o=>o.status!=="cancelled" && o.date===${JSON.stringify(next)} && o.detail.every(l=>l.kind==="ghee")).sort((a,b)=>b.created_at-a.created_at)[0]`);
  assert.ok(gheeOrder, 'the ghee order is on the plan\'s date');
  await toDeliveries();
  const day = await evaluate(`(()=>{const d=upcomingDays().find(x=>x.date===${JSON.stringify(next)});return d&&[d.plan.length,d.orders.length]})()`);
  assert.deepEqual(day, [1, next === sat ? 2 : 1], 'one delivery: the weekly paneer and the ghee');
  await uniqueDates();
  await shot('12-deliveries-plan-and-ghee');
  console.log('Ghee', gheeOrder.ref, 'added to the', next, 'delivery: one card with the weekly paneer');

  // 7. Being prepared: a date past its cutoff whose weekly order is still being made (app_plan state 'preparing')
  planFake = p => ({ ...p, dates: p.dates.map((d, i) => i === 0 ? { ...d, state: 'preparing' } : d) });
  await evaluate('refresh().then(render)'); await settle();
  assert.match(await text(), /Being prepared/);
  await shot('13-being-prepared');
  console.log('A preparing date shows Being prepared');

  // 8. The plan moved by the database (the apartment stopped Wednesdays): the notice, then Change day (real)
  const movedUntil = await evaluate('isoAdd(todayIST(), 10)');
  planFake = p => ({ ...p, moved_from_weekday: 3, moved_until: movedUntil, moved_reason: 'day_stopped' });
  await evaluate('refresh().then(render)'); await settle();
  assert.match(await text('.dnotice.moved'), /Wednesday deliveries have stopped for your apartment\. Your next delivery is .* Change day/);
  planFake = p => ({ ...p, moved_from_weekday: 3, moved_until: movedUntil, moved_reason: 'changed_apartment' });
  await evaluate('refresh().then(render)'); await settle();
  assert.match(await text('.dnotice.moved'), /Wednesday isn't a delivery day for Casagrand Irene\./);
  await tap('.dnotice.moved [data-a="changeday"]'); await until('!!document.querySelector(".dnotice.moved .chip")'); await settle();
  await shot('14-moved-change-day', '.dnotice.moved');
  plan = await planNow();
  const skipD = plan.upcoming.find(u => !u.locked && !u.skipped && !u.paused && u.date !== next)?.date || plan.upcoming.at(-1).date;
  await evaluate(`api('/subs/${plan.id}/skip','POST',{date:${JSON.stringify(skipD)}})`);
  planFake = null; // what the database answers from here
  await tap('.dnotice.moved [data-a="planday"][data-day="0"]'); await toast('Your weekly plan now comes on Sundays'); await settle();
  plan = await planNow();
  assert.equal(new Date(plan.start_date).getUTCDay(), 0, 'Sundays');
  const moved = await evaluate(`isoAdd(${JSON.stringify(skipD)}, 1)`);
  assert.equal(plan.upcoming.find(u => u.date === moved)?.skipped, true, 'the skipped Saturday moved to its Sunday');
  assert.equal(await evaluate('!!document.querySelector(".dnotice.moved")'), false, 'the notice is gone');
  assert.match(await text('.plan-card'), /Sundays/);
  console.log('Moved notice (both reasons); Change day to Sundays; the skip on', skipD, 'is now on', moved);

  // 9. Cancel the plan (Manage > Need a break > Cancel plan), then the ghee orders
  await tap('.plan-card [data-a="manage"]'); await until('topLayer()?.k==="manage"'); await settle();
  await tap('[data-a="managebreak"]'); await until('S.manageBreak===true'); await settle();
  await tap('[data-a="cancelsub"]'); await until('!!' + q('dialog.cancelplan[open]') + ' && !NAV.busy'); await settle();
  assert.equal(await text('dialog.cancelplan h2'), 'Cancel your weekly plan?');
  await tap('dialog.cancelplan [data-a="confirmcancelplan"]'); await toast('Weekly plan cancelled'); await until('!topScreen() && !NAV.busy'); await settle();
  assert.equal(await planNow(), null, 'no plan');
  assert.equal(await evaluate('!!document.querySelector(".plan-card")'), false);
  await api_cancel(gheeOrder.id); if (firstGhee.id !== gheeOrder.id) await api_cancel(firstGhee.id);
  await evaluate('refresh().then(render)'); await settle();
  await shot('15-plan-cancelled');
  console.log('Plan cancelled; ghee orders', firstGhee.ref, gheeOrder.ref, 'cancelled');
  await evaluate('nav.tab("account")'); await until('S.tab==="account" && !topScreen() && !NAV.busy'); await settle();
  await tap('[data-a="logout"]'); await until('!S.me && !S.token && !NAV.busy');

  assert.deepEqual(localApi, [], 'Supabase mode never calls /api');
  assert.deepEqual(errors, []);
  console.log('PASS supabase round C');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile */ }
}
