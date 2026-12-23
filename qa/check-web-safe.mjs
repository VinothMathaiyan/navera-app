// The app as a website (naverafresh.in), in a normal desktop browser with no Capacitor: run twice, Supabase DEV and local.
//  1. One place says where the app runs (public/platform.js): NAVERA_NATIVE false, no push, no Cashfree screen, no errors.
//  2. Desktop (1280 px): the phone layout, centred, at most 480 px wide, the page colour around it, no sideways scroll.
//     Phone (360 px): no sideways scroll.
//  3. Sign in (DEV: 9000000001 / 123456, never 9000000002; local: the code shown on screen), place a pay-on-delivery order,
//     see it in Deliveries, open Account › Notifications (no "Notifications on this phone", no "Open settings") and the 🔔 list.
//  4. app_catalog's wallet.enabled = false (set in the page, not in the database): no Wallet tab, no wallet at checkout or in a
//     plan's payment, no wallet notice, Add money and the Wallet pages cannot open. Back to true: the Wallet tab returns.
// The order made here is cancelled at the end, so DEV's forecast stays honest.
// Run: node qa/check-web-safe.mjs   (desktop Chrome, internet for the DEV run; QA_MODES=local or supabase runs one)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PHONE = '9000000001', CODE = '123456';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-web-'));
const out = fileURLToPath(new URL('./web-safe/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { DB: path.join(work, 'local.db'), NODE_ENV: 'test', ADMIN_KEY: 'local-browser-fixture', MSG91_AUTH_KEY: '', RAZORPAY_KEY_ID: '', WHATSAPP_TOKEN: '' });
const { start } = await import('../server.js');
const server = await start({ host: '127.0.0.1', port: 0 });
const origin = 'http://127.0.0.1:' + server.address().port;
const SUPA_HOST = 'https://rnwsmaktsklyyceyjtga.supabase.co';
const config = fs.readFileSync(fileURLToPath(new URL('../public/config.js', import.meta.url)), 'utf8');
assert.ok(config.includes(SUPA_HOST), 'config.js points at the DEV project');
const MODES = (process.env.QA_MODES || 'supabase,local').split(',');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(fn, label, tries = 250) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { const value = await fn(); if (value) return value; } catch (e) { last = e; }
    await sleep(100);
  }
  throw Error('Timed out waiting for ' + label + (last ? ' (' + last.message + ')' : ''));
}

async function run(mode) {
  const modeConfig = config.replace(/DATA_SOURCE: '\w+'/, `DATA_SOURCE: '${mode}'`);
  const profile = path.join(work, 'profile-' + mode);
  const chrome = spawn(process.env.CHROME_PATH || path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
    ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-extensions', '--no-first-run', '--no-proxy-server',
      '--disable-background-networking', '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let socket, evaluate;
  const errors = [], placed = [];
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
        cdp('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/javascript' }], body: Buffer.from(modeConfig).toString('base64') });
      }
      else if (m.method === 'Network.requestWillBeSent') requests.add(m.params.requestId);
      else if (['Network.loadingFinished', 'Network.loadingFailed'].includes(m.method)) requests.delete(m.params.requestId);
      else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) errors.push('console.' + m.params.type + ': ' + m.params.args.map(a => a.value ?? a.description).join(' '));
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
    const text = sel => evaluate(`(${sel ? q(sel) : 'document.getElementById("app")'}?.innerText || '').replace(/\\s+/g,' ').trim()`);
    let width = 360;
    const size = async w => { width = w; await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: w > 600 ? 1 : 2, mobile: w <= 600 }); await sleep(150); };
    async function noSideways(label) {
      if (await evaluate(`document.documentElement.scrollWidth<=innerWidth`)) return;
      const wide = await evaluate(`[...document.querySelectorAll('body *')].filter(e=>e.getBoundingClientRect().right>innerWidth+0.5).slice(0,6).map(e=>e.tagName+'.'+e.className)`);
      assert.fail(label + ': sideways scrolling ' + JSON.stringify(wide));
    }
    async function centred(label) { // desktop: the column is at most 480 px and centred, the page colour around it
      const r = await evaluate(`(()=>{const b=document.getElementById('app').getBoundingClientRect();return{w:b.width,l:b.left,r:document.documentElement.clientWidth-b.right,app:getComputedStyle(document.getElementById('app')).backgroundColor,page:getComputedStyle(document.body).backgroundColor}})()`);
      assert.ok(r.w <= 480 && Math.abs(r.l - r.r) <= 1, label + ': centred, at most 480 px ' + JSON.stringify(r));
      assert.notEqual(r.app, r.page, label + ': the page colour shows around the column');
      for (const sel of ['nav.bottom-nav', '.bar', '.ctabar']) { // fixed bars stay over the column, not the whole screen
        const b = await evaluate(`(()=>{const e=${q(sel)};if(!e)return null;const b=e.getBoundingClientRect();return{l:b.left,r:b.right}})()`);
        if (b) assert.ok(b.l >= r.l - 1 && b.r <= innerWidthOf(r) + 1, label + ': ' + sel + ' within the column ' + JSON.stringify(b));
      }
    }
    const innerWidthOf = r => r.l + r.w;
    async function shot(name, selector) {
      await settle();
      await evaluate('document.getElementById("toast").style.display="none"');
      await evaluate(selector ? q(selector) + '.scrollIntoView({block:"center"})' : 'scrollTo(0,0)');
      await sleep(200); await noSideways(name);
      if (width > 600) await centred(name);
      const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(out, `${mode}-${width}-${name}.png`), Buffer.from(data, 'base64')); console.log(`  captured ${mode}-${width}-${name}`);
    }
    const payOptions = () => evaluate(`[...document.querySelectorAll('[data-a="pay"]')].map(b=>b.dataset.p)`);
    const tabs = () => evaluate(`[...document.querySelectorAll('nav.bottom-nav [data-a="tab"]')].map(b=>b.dataset.t)`);
    const home = async () => { await evaluate('nav.tab("shop")'); await until('S.tab==="shop" && !topScreen() && !NAV.busy'); await settle(); };

    await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable'); await cdp('Log.enable');
    await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/config.js*' }] });
    await size(1280);
    await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('.pcard'));
    await evaluate('document.fonts.ready.then(()=>1)'); await sleep(300);
    await evaluate('window.confirm = window.alert = () => { throw Error("browser popup used") }');

    // 1. a browser: no Capacitor, nothing native
    assert.equal(await evaluate('SUPA'), mode === 'supabase');
    assert.deepEqual(await evaluate('[window.NAVERA_NATIVE, typeof window.Capacitor, NaveraPush.available, NaveraPush.canOpenSettings, document.documentElement.classList.contains("native")]'),
      [false, 'undefined', false, false, false]);
    assert.equal(await evaluate('cashfreeSdk()'), null, 'the Cashfree plugin is never reached');
    assert.equal(await evaluate('NaveraPush.state()'), 'unsupported');
    await shot('01-home');
    await size(360); await shot('01-home');
    console.log(mode + ': a browser, nothing native, home centred at 1280 and no sideways scroll at 360');

    // 2. sign in from checkout, place a pay-on-delivery order
    await size(1280);
    const paneer = await evaluate('S.cat.products.find(p=>p.kind==="paneer").variants[0].id');
    await tap(`[data-a="qty"][data-id="${paneer}"][data-d="1"]`); await until(`S.cart[${paneer}]>=1`);
    await tap('header [data-a="open"]'); await until('topScreen()?.k==="co"'); await settle();
    await tap('.ctabar .btn'); // Sign in to place order
    await until('S.loginOpen'); await settle();
    await type('#phone', PHONE);
    for (let i = 0; ; i++) { // Supabase: one code a minute per number
      await tap('[data-a="otp"]');
      const r = await until(`S.step===2 && !!${q('#code')} ? 'sent' : (/Please wait (\\d+) seconds?/.exec(document.querySelector('.login')?.innerText||'')||[])[1]`);
      if (r === 'sent' || i > 3) break;
      await sleep((Number(r) + 1) * 1000);
      if (await evaluate('S.step===2')) break;
    }
    await until('S.step===2 && !!' + q('#code')); await settle();
    await type('#code', mode === 'local' ? await until('S.devCode') : CODE);
    const step3 = await until(`(S.step===3 && !!${q('#name')}) ? 'form' : (S.me?.phone===${JSON.stringify(PHONE)} && !S.loginOpen ? 'in' : '')`);
    if (step3 === 'form') { // local mode's fresh database: a new customer
      await type('#name', 'QA Web Customer');
      const area = await evaluate('S.cat.communities[0].name');
      await type('#sarea', area); await tap('#sarea-list [data-a="areapick"]:not(.area-other)'); await settle();
      if (await evaluate('!!' + q('#sflat'))) await type('#sflat', 'A101');
      await tap('[data-a="login"]');
    }
    await until(`S.me?.phone===${JSON.stringify(PHONE)} && !S.loading && !S.loginOpen && !NAV.busy`); await settle();
    await until('topScreen()?.k==="co"'); await settle();
    if (!(await evaluate('addrComplete(S.me)'))) throw Error('the test account has no complete address');
    const opts = await payOptions();
    assert.ok(opts.includes('cod'), 'Pay after delivery is offered: ' + opts);
    assert.ok(opts.includes('wallet'), 'the wallet is offered while enabled: ' + opts);
    await tap('[data-a="pay"][data-p="cod"]'); await until('S.co.pay==="cod"');
    await shot('02-checkout');
    await tap('.ctabar .btn');
    await until('topScreen()?.k==="done"'); await settle();
    assert.match(await text(), /Order confirmed/);
    await tap('[data-a="donego"]'); await until('S.tab==="deliveries" && !topScreen() && !NAV.busy'); await settle();
    const order = await evaluate(`S.orders.filter(o=>o.status==='placed' && !o.sub_id).sort((a,b)=>b.id-a.id)[0]`);
    assert.ok(order, 'the new order is in Deliveries');
    placed.push(order.id);
    assert.equal(order.pay_method, 'cod');
    const label = await evaluate(`oNo(S.orders.find(o=>o.id===${order.id}))`);
    assert.ok((await text()).includes(label), 'Deliveries shows ' + label);
    await shot('03-deliveries', `[data-a="detail"][data-o="${order.id}"]`);
    await size(360); await shot('03-deliveries', `[data-a="detail"][data-o="${order.id}"]`);
    console.log(mode + ': pay-on-delivery order ' + label + ' placed and shown in Deliveries');

    // 3. Account › Notifications: the three account rows only; the 🔔 list
    await size(1280);
    await evaluate('nav.tab("account")'); await until('S.tab==="account" && !topScreen() && !NAV.busy');
    await tap('[data-a="goto"][data-s="notifications"]'); await until('S.sub==="notifications" && topScreen()?.k==="sub"'); await settle();
    const rows = await evaluate(`[...document.querySelectorAll('.notif-row b')].map(b=>b.textContent)`);
    assert.deepEqual(rows, ['Order updates', 'Weekly plan reminder', 'News and offers']);
    assert.doesNotMatch(await text(), /Notifications on this phone|Open settings|Blocked in phone settings/);
    assert.equal(await evaluate('!!' + q('[data-a="pushtoggle"]') + ' || !!' + q('[data-a="pushsettings"]')), false);
    await shot('04-notifications');
    await size(360); await shot('04-notifications');
    if (mode === 'supabase') {
      await size(1280);
      await tap('[data-a="bell"]'); await until('S.sub==="inbox" && topScreen()?.k==="sub"');
      await until('!!S.inbox && !S.inbox.loading'); await settle();
      assert.ok(await evaluate('!!' + q('.inbox') + ' || /No notifications|nothing/i.test(document.getElementById("app").innerText)'), 'the 🔔 list shows');
      await shot('05-bell');
      await size(360); await shot('05-bell');
    }
    console.log(mode + ': Notifications without the phone row; ' + (mode === 'supabase' ? 'the 🔔 list opens' : 'no 🔔 list in local mode'));

    // 4. wallet.enabled = false, as app_catalog would send it; then true again
    await size(360); await home();
    assert.ok((await tabs()).includes('wallet'), 'the Wallet tab while enabled');
    await evaluate('S.cat.wallet = { ...(S.cat.wallet||{}), enabled: false }'); await home();
    assert.deepEqual(await tabs(), ['shop', 'deliveries', 'account'], 'no Wallet tab');
    await shot('06-wallet-off-home');
    await evaluate('nav.tab("wallet")'); await until('!NAV.busy'); await settle();
    assert.equal(await evaluate('S.tab'), 'shop', 'the Wallet tab cannot open');
    await evaluate('nav.open({k:"sub",s:"wallet"})'); await until('!NAV.busy'); await settle();
    assert.equal(await evaluate('topScreen()?.k ?? null'), null, 'the Wallet page cannot open');
    await evaluate('nav.back()'); await until('!NAV.busy'); await settle();
    await evaluate('act.walletTopup({n:500})'); await sleep(200); await until('!NAV.busy');
    assert.equal(await evaluate('topScreen()?.k ?? null'), null, 'Add money cannot open');
    assert.equal(await evaluate('S.me.is_low=true, walletNotice()'), '', 'no wallet notice');
    await evaluate(`S.cart={[${paneer}]:1};saveCart();S.co.pay='wallet';S.co.picked=true`);
    await tap('header [data-a="open"]'); await until('topScreen()?.k==="co"'); await settle();
    assert.deepEqual((await payOptions()).filter(p => p === 'wallet'), [], 'no wallet at checkout');
    assert.equal(await evaluate('S.co.pay'), 'cod', 'a wallet choice falls back to pay after delivery');
    assert.doesNotMatch(await text('.cwrap'), /wallet/i, 'checkout never mentions the wallet');
    await shot('07-wallet-off-checkout', '[data-a="pay"]');
    await size(1280); await shot('07-wallet-off-checkout', '[data-a="pay"]');
    await evaluate('nav.back()'); await until('!topScreen() && !NAV.busy');
    await evaluate('S.cat.wallet.enabled = true; S.cart={}; saveCart()'); await home();
    assert.ok((await tabs()).includes('wallet'), 'switched on again: the Wallet tab is back');
    await evaluate('nav.tab("wallet")'); await until('S.tab==="wallet" && !NAV.busy'); await settle();
    console.log(mode + ': wallet off hides the tab, checkout option, notices and Add money; on again brings them back');

    const real = errors.filter(e => !/Failed to load resource/.test(e));
    assert.deepEqual(real, [], 'no errors or warnings in the console');
    console.log(mode + ': no console errors');
  } finally {
    for (const id of placed) {
      const r = evaluate ? await evaluate(`api('/orders/${id}/cancel','POST',{}).then(()=>'ok',e=>e.message)`).catch(e => e.message) : 'no page';
      console.log(`  cleanup: cancelled order ${id}: ${r}`);
    }
    socket?.close(); chrome.kill();
  }
}

try { for (const mode of MODES) await run(mode); console.log('ALL PASS'); }
finally { server.close(); }
