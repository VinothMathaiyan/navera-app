// Delete account, in the browser at 360 px. Run with Node 22.13+ and desktop Chrome: node qa/check-delete-account.mjs.
// Needs internet. CHROME_PATH can override the executable.
// Supabase mode, against navera-dev with test number 9000000002 (code 123456):
//   - Account has a Privacy policy link and a quiet Delete account link under Sign out.
//   - The sheet shows what app_delete_account_check really says for 9000000002 (printed), never deletes it.
//   - Each blocking reason, the allowed case, an error from the database and a successful delete are then shown with
//     app_delete_account_check / app_delete_account answered by this script. app_delete_account never reaches the
//     database in this check: every request to it is answered here, so the test customer is never deleted.
// Local mode (server.js + SQLite): the same sheet, with "Account deletion works when connected to Supabase."
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-del-'));
const out = fileURLToPath(new URL('./delete-account/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { DB: path.join(work, 'local.db'), NODE_ENV: 'test', ADMIN_KEY: 'local-browser-fixture', MSG91_AUTH_KEY: '', RAZORPAY_KEY_ID: '', WHATSAPP_TOKEN: '' });
const { start } = await import('../server.js');
const server = await start({ host: '127.0.0.1', port: 0 });
const origin = 'http://127.0.0.1:' + server.address().port;
const SUPA_HOST = 'https://rnwsmaktsklyyceyjtga.supabase.co';
const config = fs.readFileSync(fileURLToPath(new URL('../public/config.js', import.meta.url)), 'utf8');
assert.ok(config.includes(SUPA_HOST), 'config points at the DEV project');
for (const f of fs.readdirSync(fileURLToPath(new URL('../public/', import.meta.url)), { recursive: true }).filter(f => /\.(js|html|json)$/.test(f) && !/^vendor[\\/]/.test(f)))
  assert.ok(!/sb_secret_|eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.eyJ[^"']*service_role/.test(fs.readFileSync(fileURLToPath(new URL('../public/' + f.replaceAll('\\', '/'), import.meta.url)), 'utf8')), 'secret key in public/' + f);
const configFor = mode => config.replace(/DATA_SOURCE: '\w+'/, `DATA_SOURCE: '${mode}'`);
let mode = 'supabase';
let checkMock = null;   // [status, body] for app_delete_account_check, or null to ask the database
const deleteMock = [];  // answers for app_delete_account, in order; the real function is never called
const deleteCalls = [];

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
const errors = [];
try {
  const debug = await wait(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], 'Chrome startup');
  const target = await (await fetch('http://127.0.0.1:' + debug + '/json/new?about:blank', { method: 'PUT' })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(ok => socket.onopen = ok);
  let id = 0; const calls = new Map(), requests = new Set();
  const cdp = (method, params = {}) => new Promise((ok, no) => { calls.set(++id, [ok, no]); socket.send(JSON.stringify({ id, method, params })); });
  const json = (requestId, code, body) => cdp('Fetch.fulfillRequest', { requestId, responseCode: code, body: Buffer.from(JSON.stringify(body)).toString('base64'),
    responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: origin }] });
  socket.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { const [ok, no] = calls.get(m.id); calls.delete(m.id); m.error ? no(Error(m.error.message)) : ok(m.result); }
    else if (m.method === 'Fetch.requestPaused') {
      const r = m.params.request, requestId = m.params.requestId, u = new URL(r.url).pathname;
      if (u.endsWith('/config.js'))
        cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/javascript' }], body: Buffer.from(configFor(mode)).toString('base64') });
      else if (u.endsWith('/rpc/app_delete_account')) { // never sent on to the database
        if (r.method === 'OPTIONS') return cdp('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: [{ name: 'access-control-allow-origin', value: origin }, { name: 'access-control-allow-headers', value: '*' }, { name: 'access-control-allow-methods', value: 'POST' }] });
        deleteCalls.push(r.url);
        const [code, body] = deleteMock.shift() || [500, { message: 'QA: unexpected delete call' }];
        json(requestId, code, body);
      } else if (u.endsWith('/rpc/app_delete_account_check') && checkMock && r.method !== 'OPTIONS') json(requestId, ...checkMock);
      else cdp('Fetch.continueRequest', { requestId });
    }
    else if (m.method === 'Network.requestWillBeSent') { if (m.params.request.url.startsWith(SUPA_HOST)) requests.add(m.params.requestId); }
    else if (['Network.loadingFinished', 'Network.loadingFailed'].includes(m.method)) requests.delete(m.params.requestId);
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error: ' + m.params.args.map(a => a.value ?? a.description).join(' '));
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
  async function shot(name) {
    await settle(); await evaluate('document.getElementById("toast").style.display="none"'); await sleep(150);
    assert.ok(await evaluate('document.documentElement.scrollWidth===360'), name + ': no sideways scrolling');
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64')); console.log('Captured ' + name);
  }
  const text = sel => evaluate(`(${sel ? q(sel) : 'document.getElementById("app")'}?.innerText || '').replace(/\\s+/g,' ').trim()`);
  const sheet = 'dialog.delacct[open]';
  const openSheet = async () => { await tap('[data-a="delacct"]'); await until(`!!${q(sheet)} && !S.delAcct.loading`); await settle(); };
  const closeSheet = async () => { await tap(sheet + ' .row [data-a="closedelacct"]'); await until('!S.delAcct && !NAV.busy && !' + q('dialog[open]')); };
  const toAccount = async () => { await tap('nav.bottom-nav [data-t="account"]'); };

  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/config.js*' }, { urlPattern: SUPA_HOST + '/rest/v1/rpc/app_delete_account*' }] });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
  await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('.pcard'));
  await evaluate('document.fonts.ready.then(()=>1)'); await sleep(300);
  assert.equal(await evaluate('SUPA'), true);
  assert.equal(await evaluate('typeof NaveraData.deleteAccountCheck + typeof NaveraData.deleteAccount'), 'functionfunction');

  // ---------- 1. Supabase: sign in 9000000002 from the Account tab ----------
  await toAccount(); await until('S.loginOpen'); await settle();
  await type('#phone', '9000000002'); await tap('[data-a="otp"]');
  await until('S.step===2 && !!' + q('#code')); await settle();
  await type('#code', '123456'); // six digits are checked on their own
  const form = 'S.loginOpen && S.step===3';
  await until('!!S.me || ' + form);
  if (await evaluate(form)) { await type('#name', 'QA Customer One'); await tap('#sarea'); await type('#sarea', 'irene'); await tap('#sarea-list li'); await type('#sflat', 'QA-01'); await tap('[data-a="login"]'); }
  await until('S.me?.phone==="9000000002" && !S.loading && !S.loginOpen && !NAV.busy'); await settle();
  if (await evaluate('S.tab!=="account"')) { await toAccount(); await until('S.tab==="account" && !NAV.busy'); }
  await settle();

  // Account: Privacy policy opens the site in the browser; Delete account sits under Sign out, smaller and quieter
  assert.deepEqual(await evaluate(`(()=>{const a=[...document.querySelectorAll('a.mrow')].find(a=>/Privacy policy/.test(a.textContent));return a&&[a.href,a.target,a.rel]})()`),
    ['https://naverafresh.in/privacy', '_blank', 'noopener']);
  const look = await evaluate(`(()=>{const s=${q('[data-a="logout"]')},d=${q('[data-a="delacct"]')},cs=getComputedStyle(s),cd=getComputedStyle(d);
    return {below:d.getBoundingClientRect().top>s.getBoundingClientRect().bottom, smaller:parseFloat(cd.fontSize)<parseFloat(cs.fontSize), quieter:+cd.opacity<1, sameStyle:d.classList.contains('btn-text-danger'), text:d.textContent.trim()}})()`);
  assert.deepEqual(look, { below: true, smaller: true, quieter: true, sameStyle: true, text: 'Delete account' });
  await evaluate('scrollTo(0,document.body.scrollHeight)'); await shot('01-account-links');

  // ---------- 2. What the database really says for 9000000002 (never deleted) ----------
  const real = await evaluate('NaveraData.deleteAccountCheck()');
  console.log('app_delete_account_check for 9000000002:', JSON.stringify(real));
  await openSheet();
  assert.match(await text(sheet), /^Delete your account\?/);
  if (real.can_delete) {
    assert.ok(await evaluate(q(sheet + ' [data-a="delacctgo"]') + '.disabled'), 'Delete my account waits for "I understand"');
    console.log('Shown for 9000000002: nothing blocks it (Delete my account offered; not pressed)');
  } else {
    const shown = await evaluate(`[...document.querySelectorAll('${sheet} li')].map(l=>l.textContent)`);
    assert.equal(await evaluate('!!' + q(sheet + ' [data-a="delacctgo"]')), false, 'no delete button while blocked');
    console.log('Shown for 9000000002:\n  - ' + shown.join('\n  - '));
  }
  await shot('02-real-9000000002');
  await closeSheet();
  assert.deepEqual(deleteCalls, [], 'nothing deleted');

  // ---------- 3. Each reason, alone and together (answered by this script) ----------
  const WA = 'https://wa.me/916385911104?text=' + encodeURIComponent("Hi, I'd like a refund of my Navera wallet balance before deleting my account.");
  const R = {
    open: 'You have an order that is not delivered yet. Please wait until it is delivered, or cancel it.',
    due: '₹240 is still due for delivered orders. Please pay it first.',
    wallet: "You still have ₹1,250 in your wallet. Message us on WhatsApp and we'll refund it. Then you can delete your account.",
  };
  const cases = [
    ['03-blocked-open-order', { open_orders: 1, amount_due: 0, wallet_balance: 0 }, [R.open]],
    ['04-blocked-amount-due', { open_orders: 0, amount_due: 240, wallet_balance: 0 }, [R.due]],
    ['05-blocked-wallet', { open_orders: 0, amount_due: 0, wallet_balance: 1250 }, [R.wallet]],
    ['06-blocked-all-three', { open_orders: 2, amount_due: 240, wallet_balance: 1250 }, [R.open, R.due, R.wallet]],
  ];
  for (const [name, c, want] of cases) {
    checkMock = [200, { ...c, can_delete: false }];
    await openSheet();
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('${sheet} li')].map(l=>l.textContent)`), want, name);
    assert.equal(await evaluate('!!' + q(sheet + ' [data-a="delacctgo"]')), false, name + ': no delete button');
    const wa = await evaluate(`${q(sheet + ' a.btn')}?.href || null`);
    assert.equal(wa && decodeURIComponent(wa), c.wallet_balance > 0 ? decodeURIComponent(WA) : null, name + ': WhatsApp refund button');
    await shot(name);
    await closeSheet();
  }
  console.log('Blocked: only the reasons that apply, no delete button; WhatsApp refund button for a wallet balance');

  // a check that fails shows the database's message as it is, with Try again
  const checkMsg = 'We could not check your account just now.';
  checkMock = [400, { message: checkMsg, code: 'P0001' }];
  await tap('[data-a="delacct"]'); await until('!!' + q(sheet + ' [data-a="delacctretry"]'));
  assert.equal(await text(sheet + ' .err'), checkMsg);
  checkMock = [200, { open_orders: 1, amount_due: 0, wallet_balance: 0, can_delete: false }];
  await tap(sheet + ' [data-a="delacctretry"]'); await until(`!!${q(sheet + ' li')}`);
  await closeSheet();
  console.log('A failed check shows the database message as it is, and Try again works');

  // ---------- 4. Allowed: I understand, Keep my account, a database error, then a successful delete ----------
  checkMock = [200, { open_orders: 0, amount_due: 0, wallet_balance: 0, can_delete: true }];
  await openSheet();
  assert.equal(await text(sheet + ' p'), "This removes your name, flat, email, birthday, weekly plan, ratings and sign-in. We keep your past order numbers and amounts for our accounts, without your name. This can't be undone.");
  assert.match(await text(sheet + ' .ok-box'), /^I understand$/);
  assert.equal(await evaluate(q(sheet + ' [data-a="delacctgo"]') + '.disabled'), true, 'disabled until ticked');
  assert.equal(await evaluate(`getComputedStyle(${q(sheet + ' [data-a="delacctgo"]')}).backgroundColor`), 'rgb(166, 58, 43)', 'red');
  assert.match(await text(sheet), /Keep my account/);
  await shot('07-allowed');
  await tap(sheet + ' #delacct-ok'); await until('S.delAcct.ticked && !' + q(sheet + ' [data-a="delacctgo"]') + '.disabled');
  await shot('08-allowed-ticked');
  await tap(sheet + ' .row [data-a="closedelacct"]'); await until('!S.delAcct && !NAV.busy'); // Keep my account
  assert.equal(await evaluate('S.me?.phone'), '9000000002'); assert.deepEqual(deleteCalls, []);

  const dbMsg = 'Your account could not be deleted. Please try again.';
  deleteMock.push([400, { message: dbMsg, code: 'P0001' }]);
  await openSheet(); await tap(sheet + ' #delacct-ok'); await tap(sheet + ' [data-a="delacctgo"]');
  await until(`document.getElementById('delacct-err')?.textContent===${JSON.stringify(dbMsg)}`);
  assert.equal(await evaluate('S.me?.phone'), '9000000002', 'still signed in');
  await shot('09-delete-error');
  console.log('A database error is shown as it is');

  deleteMock.push([200, { deleted: true }]);
  await tap(sheet + ' [data-a="delacctgo"]');
  await until('!S.me && !S.token && S.loginOpen && S.step===1 && !NAV.busy'); await settle();
  assert.equal(deleteCalls.length, 2, 'both delete calls were answered by this script');
  assert.match(await text(), /Welcome Your account has been deleted\./);
  assert.equal(await evaluate('NaveraData.hasSession()'), false, 'signed out on this phone');
  await shot('10-deleted-welcome');
  checkMock = null;
  console.log('Deleted (answered by this script): signed out, welcome screen says "Your account has been deleted."');

  // ---------- 5. Local mode: the same sheet, deletion only with Supabase ----------
  mode = 'local';
  const local = async (p, body, method = body ? 'POST' : 'GET', token) => (await fetch(origin + '/api' + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();
  const { dev_code } = await local('/otp', { phone: '9876500077' });
  const { token } = await local('/login', { phone: '9876500077', code: dev_code, name: 'Local QA' });
  await local('/me', { community_id: 1, flat: 'L-77' }, 'PUT', token);
  await evaluate('sessionStorage.clear();localStorage.nv_token=' + JSON.stringify(token)); await cdp('Page.reload');
  await until('typeof S!=="undefined" && !SUPA && S.me?.phone==="9876500077" && !S.loading');
  await toAccount(); await until('S.tab==="account" && !NAV.busy'); await settle();
  await openSheet();
  assert.match(await text(sheet), /^Delete your account\?/);
  assert.equal(await text(sheet + ' .btn.danger'), 'Account deletion works when connected to Supabase.');
  assert.equal(await evaluate(q(sheet + ' .btn.danger') + '.disabled'), true);
  await shot('11-local-mode');
  await closeSheet();
  assert.equal(await evaluate('S.me?.phone'), '9876500077');
  console.log('Local mode: "Account deletion works when connected to Supabase."');

  assert.deepEqual(errors, []);
  console.log('PASS delete account');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile */ }
}
