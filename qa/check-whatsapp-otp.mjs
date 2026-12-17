// Sign-in code screen for SMS and WhatsApp (OTP_CHANNEL in public/config.js): the words, checking six digits on their own, the 60-second Resend countdown,
// the WhatsApp help link, "Code sent" only after a sent code, the wrong or expired code message, and nothing private logged.
// Local mode only (no Supabase, no SMS, no WhatsApp is sent), 360 px screenshots. The Supabase adapter's send errors are
// checked in Node with a stand-in Supabase client, so nothing reaches DEV.
// Run with Node 22.13+ and desktop Chrome: node qa/check-whatsapp-otp.mjs
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-otp-'));
const out = fileURLToPath(new URL('./whatsapp-otp/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'local', DB: path.join(work, 'otp.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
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
const errors = [], paused = [], logged = [];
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
    else if (m.method === 'Runtime.consoleAPICalled' && (logged.push(m.params.args.map(a => String(a.value ?? a.description)).join(' ')), m.params.type === 'error')) errors.push('console.error: ' + m.params.args.map(a => a.value ?? a.description).join(' '));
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

  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable'); await cdp('Log.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
  await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('.pcard'));
  await evaluate('document.fonts.ready.then(()=>1)'); await sleep(300);
  const text = sel => evaluate(`(${sel ? q(sel) : 'document.getElementById("app")'}?.innerText || '').replace(/\\s+/g,' ').trim()`);
  const type = (selector, value) => evaluate(`(()=>{const e=${q(selector)};e.focus();e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const err = () => evaluate('document.getElementById("err")?.textContent || ""');
  const toastText = () => evaluate('document.getElementById("toast")?.textContent || ""');
  const clearToast = () => evaluate('document.getElementById("toast").textContent=""');
  const HELP = 'https://wa.me/916385911104?text=' + encodeURIComponent("Hi, I didn't get my Navera login code.");
  const help = sel => evaluate(`(()=>{const p=${q(sel)};if(!p||p.hidden||!p.getClientRects().length)return null;const a=p.querySelector('a');return [p.textContent.replace(/\\s+/g,' ').trim(),a.getAttribute("href"),a.target]})()`);
  const WRONG = "That code didn't work or has expired. Please try again or tap Resend.";
  const codes = [];

  // 1. SMS (config.js ships with whatsapp; set to sms for this part): today's words, the help link under the code box, Resend counting down from 1:00
  assert.equal(await evaluate('NAVERA_CONFIG.OTP_CHANNEL'), 'whatsapp', 'config.js ships with whatsapp');
  await evaluate('NAVERA_CONFIG.OTP_CHANNEL="sms"');
  await tap('nav.bottom-nav [data-t="account"]'); await until('S.loginOpen && !!' + q('#phone'));
  assert.equal(await help('#otp-help'), null, 'no help link before anything went wrong');
  await type('#phone', '9876560001'); await clearToast(); await tap('[data-a="otp"]');
  await until('S.step===2 && !!S.devCode && !!' + q('#code')); codes.push(await evaluate('S.devCode'));
  assert.equal(await toastText(), 'Code sent');
  assert.equal(await text('#otp-sent'), 'Enter the 6-digit code for +91 9876560001.');
  assert.equal(await evaluate('!!' + q('.otp-note')), false, 'no WhatsApp line for SMS');
  assert.deepEqual(await help('.otp-help'), ["Didn't get the code? WhatsApp us", HELP, '_blank']);
  assert.equal(await evaluate(`${q('#code')}.compareDocumentPosition(${q('.otp-help')}) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : 0`), 1, 'the help link is under the code box');
  assert.match(await text('#resend'), /^Resend code in (0:59|1:00)$/); assert.equal(await evaluate(q('#resend') + '.disabled'), true);
  await shot('01-sms-code-screen', null);
  await evaluate('resendAfter=performance.now()+44500;updateResend()');
  assert.deepEqual(await evaluate(`[${q('#resend')}.textContent,${q('#resend')}.disabled]`), ['Resend code in 0:45', true]);
  await evaluate('resendAfter=performance.now()+5000;updateResend()');
  assert.equal(await text('#resend'), 'Resend code in 0:05');
  await until(`${q('#resend')}.textContent==='Resend code' && !${q('#resend')}.disabled`); // enabled once the time is up
  console.log('SMS: today\'s words, help link, "Resend code in 0:45" then enabled');

  // 2. Six digits are checked straight away: "Checking…" and disabled while it runs, sent once; a wrong code clears the box, keeps
  // the keyboard (focus) and is not tried again on its own. The /login call is held by a stand-in fetch so the busy state can be seen.
  const verify = () => evaluate(`[${q('[data-a="login"]')}.textContent,${q('[data-a="login"]')}.disabled]`);
  const box = () => evaluate(`[${q('#code')}.value,document.activeElement===${q('#code')}]`);
  assert.deepEqual(await evaluate(`[${q('#code')}.inputMode,${q('#code')}.autocomplete,${q('#code')}.type]`), ['numeric', 'one-time-code', 'text']);
  assert.deepEqual(await verify(), ['Verify', false], 'the Verify button stays as a backup');
  await evaluate(`(()=>{const f=window.__realFetch=window.fetch;window.__logins=0;window.fetch=(u,o)=>String(u).endsWith('/api/login')
    ?(window.__logins++,new Promise(ok=>window.__release=ok).then(()=>f(u,o))):f(u,o)})()`);
  const bad = codes[0] === '000000' ? '111111' : '000000';
  await type('#code', bad.slice(0, 5)); await sleep(300);
  assert.equal(await evaluate('__logins'), 0, 'five digits: nothing sent');
  await type('#code', bad); await until('__logins===1');
  assert.deepEqual(await verify(), ['Checking…', true]);
  await shot('02a-checking', null, 'center', false);
  await evaluate(`${q('[data-a="login"]')}.click()`); await type('#code', bad); await sleep(300); // a tap and the same six digits again
  assert.equal(await evaluate('__logins'), 1, 'sent once while checking');
  await evaluate('__release()'); await until(`document.getElementById("err").textContent===${JSON.stringify(WRONG)}`);
  assert.equal(await evaluate('S.step'), 2);
  assert.deepEqual(await box(), ['', true], 'the box is cleared and keeps focus');
  assert.deepEqual(await verify(), ['Verify', false]);
  await sleep(500); assert.equal(await evaluate('__logins'), 1, 'no retry on its own');
  await shot('02-wrong-or-expired-code', '#err');
  await evaluate('window.fetch=window.__realFetch');
  // a pasted message keeps only its six digits and is checked; here the code is past its time on the local server (expired)
  const realNow = clock.now; clock.now = () => realNow() + 601e3;
  try {
    await evaluate(`document.getElementById("err").textContent="";${q('#code')}.focus()`);
    await cdp('Input.insertText', { text: codes[0] + ' is your Navera code' });
    await until(`document.getElementById("err").textContent===${JSON.stringify(WRONG)}`);
    assert.deepEqual(await box(), ['', true]);
  } finally { clock.now = realNow; }
  await cdp('Input.insertText', { text: 'Your code is 12-34' }); // no six digits: only the digits stay, nothing is sent
  assert.equal(await evaluate(q('#code') + '.value'), '1234'); assert.equal(await err(), '', 'typing again clears the message');
  await type('#code', '');

  // 3. Resend: "Code sent" again, the countdown starts again
  await evaluate('resendAfter=0;updateResend()'); await clearToast(); clock.now = () => realNow() + 31e3; // past the local server's 30 s limit
  try { await tap('#resend'); await until(`S.devCode && S.devCode!==${JSON.stringify(codes[0])} && /^Resend code in/.test(${q('#resend')}.textContent)`); }
  finally { clock.now = realNow; }
  codes.push(await evaluate('S.devCode'));
  assert.equal(await toastText(), 'Code sent'); assert.match(await text('#resend'), /^Resend code in (0:59|1:00)$/);
  console.log('Auto-verify: "Checking…" and sent once; wrong and expired codes: "' + WRONG + '", box cleared, focus kept; paste keeps six digits; Resend restarts at 1:00');

  // 4. WhatsApp: the number ending, the verification-number line, the same help link and countdown
  await tap('[data-a="back"]'); await until('S.step===1 && !!' + q('#phone'));
  await evaluate('NAVERA_CONFIG.OTP_CHANNEL="whatsapp"');
  await type('#phone', '9876560002'); await clearToast(); await tap('[data-a="otp"]');
  await until('S.step===2 && !!S.devCode && !!' + q('#code')); codes.push(await evaluate('S.devCode'));
  assert.equal(await toastText(), 'Code sent');
  assert.equal(await text('#otp-sent'), "We've sent a 6-digit code to your WhatsApp on the number ending in 0002.");
  assert.equal(await text('.otp-note'), 'The code comes from our Navera verification number, not our support chat.');
  assert.doesNotMatch(await text(), /9876560002|98765 60002/, 'only the last 4 digits are shown');
  assert.deepEqual(await help('.otp-help'), ["Didn't get the code? WhatsApp us", HELP, '_blank']);
  assert.match(await text('#resend'), /^Resend code in (0:59|1:00)$/);
  await shot('03-whatsapp-code-screen', null);
  await type('#code', codes.at(-1)); // six digits sign in without a tap; the sign-in itself is unchanged
  await until('S.step===3 && !!' + q('#name'));
  assert.equal(await text('[data-a="login"]'), 'Continue', 'the new-customer screen keeps its Continue button');
  console.log('WhatsApp: "ending in 0002", the verification-number line, help link and 1:00 countdown; six digits sign in on their own');

  // 5. No false success: a failed send stays on the phone screen with the reason and the help link, never "Code sent"
  await cdp('Page.reload'); await until('typeof S!=="undefined" && !!S.cat');
  await evaluate('NAVERA_CONFIG.OTP_CHANNEL="whatsapp"');
  await tap('nav.bottom-nav [data-t="account"]'); await until('S.loginOpen && !!' + q('#phone'));
  await evaluate(`(()=>{const f=window.__realFetch=window.fetch;window.fetch=(u,o)=>String(u).endsWith('/api/otp')
    ?Promise.resolve(new Response(JSON.stringify({error:'Could not send the code. Please try again.'}),{status:502,headers:{'content-type':'application/json'}})):f(u,o)})()`);
  await type('#phone', '9876560003'); await clearToast(); await tap('[data-a="otp"]');
  await until(`document.getElementById("err").textContent==="Could not send the code. Please try again."`);
  await settle();
  assert.equal(await evaluate('S.step'), 1); assert.equal(await evaluate('!!' + q('#code')), false, 'no code screen');
  assert.equal(await toastText(), '', 'no "Code sent"');
  assert.deepEqual(await help('#otp-help'), ["Didn't get the code? WhatsApp us", HELP, '_blank']);
  assert.equal(await evaluate(q('[data-a="otp"]') + '.disabled'), false, 'Send code can be tapped again');
  await shot('04-send-failed-phone-screen', null);
  await evaluate('window.fetch=window.__realFetch'); // the app's own check of the number: the same, without the fake
  await type('#phone', '12345'); await tap('[data-a="otp"]');
  await until(`document.getElementById("err").textContent==="Enter a valid 10-digit mobile number"`);
  assert.equal(await evaluate('S.step'), 1);
  console.log('A failed send: stays on the phone screen with the message and the help link; no "Code sent"');

  // 6. Nothing logged to the console holds a code or a full number
  const secrets = [...codes, '9876560001', '9876560002', '9876560003'];
  assert.deepEqual(logged.filter(l => secrets.some(s => l.includes(s))), [], 'console output with a code or a number');
  assert.deepEqual(errors, []);

  // 7. The Supabase adapter, with a stand-in client (no network): send errors in plain words, the wrong-code message
  const adapter = fs.readFileSync(fileURLToPath(new URL('../public/data-supabase.js', import.meta.url)), 'utf8');
  let sendError = null, verifyError = null, sent = 0;
  const sb = { auth: { signInWithOtp: async () => { sent++; return { error: sendError }; }, verifyOtp: async () => ({ error: verifyError }),
    getSession: async () => ({ data: { session: null } }) }, rpc: async () => ({ data: {}, error: null }) };
  const win = { NAVERA_CONFIG: { DATA_SOURCE: 'supabase' }, supabase: { createClient: () => sb } };
  vm.runInNewContext(adapter, { window: win, localStorage: {}, console, URLSearchParams, Date, Intl });
  const send = async error => { sendError = error; try { await win.NaveraData.api('/otp', 'POST', { phone: '9876560004' }); return 'sent'; } catch (e) { return e.message; } };
  assert.equal(await send(null), 'sent');
  assert.equal(await send({ status: 429, code: 'over_sms_send_rate_limit', message: 'For security purposes, you can only request this after 45 seconds.' }), 'Please wait 45 seconds before asking for another code.');
  assert.equal(await send({ status: 429, code: 'over_request_rate_limit', message: 'Request rate limit reached' }), 'Too many codes asked for. Please try again in a few minutes.');
  assert.equal(await send({ status: 500, code: 'unexpected_failure', message: 'Error running hook URI: https://x.supabase.co/functions/v1/send-whatsapp-otp' }), "We couldn't send the code right now. Please try again in a few minutes.");
  assert.equal(await send({ status: 422, code: 'sms_send_failed', message: 'Error sending confirmation OTP to provider: status code 400' }), "We couldn't send the code right now. Please try again in a few minutes.");
  assert.equal(await send({ status: 400, code: 'validation_failed', message: 'Invalid phone number format' }), 'Invalid phone number format', 'readable messages as they are');
  assert.equal(await send({ status: 0, name: 'AuthRetryableFetchError', message: 'Failed to fetch' }), 'offline');
  verifyError = { status: 403, code: 'otp_expired', message: 'Token has expired or is invalid' };
  await assert.rejects(win.NaveraData.api('/login', 'POST', { phone: '9876560004', code: '123456' }), { message: WRONG });
  console.log('Supabase adapter: send errors in plain words; wrong or expired code: "' + WRONG + '"');

  console.log('PASS sign-in code screen (SMS and WhatsApp)');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
