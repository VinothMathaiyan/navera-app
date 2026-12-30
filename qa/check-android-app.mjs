// The Android app (Capacitor) wrapper, checked in desktop Chrome at 360 px: node qa/check-android-app.mjs
// Needs Node 22.13+, desktop Chrome and internet (Supabase DEV, navera-dev). CHROME_PATH can override the executable.
// public/ is served by a plain file server, as the Android app serves it: no server.js, so any /api request fails the check.
// window.Capacitor is a stand-in for the native bridge: it records StatusBar calls, the backButton listener and exitApp.
// Test number 9000000002, code 123456 (signs in only; places nothing). Screenshots go to qa/android-app/.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pub = path.join(root, 'public');
const out = path.join(root, 'qa', 'android-app');
fs.mkdirSync(out, { recursive: true });
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const SUPA_HOST = 'https://rnwsmaktsklyyceyjtga.supabase.co';

// 1. The project files
const cap = JSON.parse(read('capacitor.config.json'));
assert.deepEqual([cap.appId, cap.appName, cap.webDir], ['in.naverafresh.app', 'Navera Fresh', 'public']);
assert.match(read('public/config.js'), /DATA_SOURCE: 'supabase'/, 'the app runs on Supabase (DEV)');
assert.ok(read('public/config.js').includes(SUPA_HOST), 'config points at the DEV project');
const pkg = JSON.parse(read('package.json'));
assert.equal(pkg.scripts['android:sync'], 'npx cap sync android');
assert.equal(pkg.scripts['android:open'], 'npx cap open android');
for (const d of ['@capacitor/core', '@capacitor/cli', '@capacitor/android', '@capacitor/app', '@capacitor/status-bar']) assert.ok(pkg.dependencies[d], d);
const gradle = read('android/app/build.gradle');
assert.match(gradle, /applicationId "in\.naverafresh\.app"/);
assert.match(read('android/app/src/main/res/values/strings.xml'), /<string name="app_name">Navera Fresh<\/string>/);
assert.match(read('android/app/src/main/res/values/ic_launcher_background.xml'), /#F8F6F0/, 'icon background is cream');
assert.match(read('android/app/src/main/res/values/styles.xml'), /windowSplashScreenBackground">@color\/navera_cream/, 'splash on cream');
for (const d of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) for (const f of ['ic_launcher', 'ic_launcher_round', 'ic_launcher_foreground'])
  assert.ok(fs.statSync(path.join(root, `android/app/src/main/res/mipmap-${d}/${f}.png`)).size > 1000, `${d}/${f}.png`);
const ignored = read('android/.gitignore') + read('android/app/.gitignore');
for (const p of ['build/', 'local.properties', '.gradle/', 'app/src/main/assets/public']) assert.ok(ignored.includes(p), 'android/.gitignore: ' + p);
const html = read('public/index.html');
assert.ok(html.indexOf('<script src="/native.js"></script>') > html.lastIndexOf('load().catch('), 'native.js loads after the app script');
console.log('Project files: app id, name, web folder, Supabase mode, scripts, icons, splash, ignored build outputs');

// 2. public/ served alone, as in the app
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml' };
const apiHits = [];
const files = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.startsWith('/api')) { apiHits.push(req.method + ' ' + req.url); res.writeHead(404).end(); return; }
  const f = path.join(pub, p === '/' ? 'index.html' : p);
  if (!f.startsWith(pub) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }).end(fs.readFileSync(f));
});
await new Promise(ok => files.listen(0, '127.0.0.1', ok));
const origin = 'http://127.0.0.1:' + files.address().port;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-android-'));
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
// The native bridge stand-in, installed before the page's own scripts, as Capacitor's is
const FAKE_BRIDGE = `(() => {
  const calls = window.__cap = { status: [], exit: 0, back: null };
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {
    App: { addListener: (ev, fn) => { if (ev === 'backButton') calls.back = fn; return Promise.resolve({ remove() {} }); }, exitApp: () => { calls.exit++; return Promise.resolve(); } },
    StatusBar: { setStyle: o => (calls.status.push(['style', o.style]), Promise.resolve()), setBackgroundColor: o => (calls.status.push(['color', o.color]), Promise.resolve()) },
  } };
})();`;
let socket;
const errors = [], navigations = [];
try {
  const debug = await wait(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], 'Chrome startup');
  const target = await (await fetch('http://127.0.0.1:' + debug + '/json/new?about:blank', { method: 'PUT' })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(ok => socket.onopen = ok);
  let id = 0; const calls = new Map(), requests = new Set();
  const cdp = (method, params = {}) => new Promise((ok, no) => { calls.set(++id, [ok, no]); socket.send(JSON.stringify({ id, method, params })); });
  socket.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { const [ok, no] = calls.get(m.id); calls.delete(m.id); m.error ? no(Error(m.error.message)) : ok(m.result); }
    else if (m.method === 'Fetch.requestPaused') { // leaving the app: recorded, and stopped here, as Android hands it to another app
      navigations.push(m.params.request.url); cdp('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'Aborted' });
    }
    else if (m.method === 'Page.frameRequestedNavigation' && !m.params.url.startsWith(origin)) { if (!navigations.includes(m.params.url)) navigations.push(m.params.url); }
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
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64')); console.log('Captured ' + name);
  }
  const where = () => evaluate('JSON.stringify({tab:NAV.tab,d:NAV.d,L:NAV.L.map(l=>l.k+(l.s?":"+l.s:"")),sheet:!!document.querySelector("dialog[open]"),exit:__cap.exit})');
  const back = async () => { await settle(); await evaluate('__cap.back()'); await until('!NAV.busy'); await settle(); return JSON.parse(await where()); };

  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_BRIDGE });
  await cdp('Fetch.enable', { patterns: [{ urlPattern: 'https://wa.me/*' }, { urlPattern: 'https://api.whatsapp.com/*' }] });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
  let insets = true;
  try { await cdp('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, topMax: 24, bottom: 16, bottomMax: 16 } }); } catch { insets = false; }
  await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat && S.loginOpen && topScreen()?.first && !!' + q('#phone')); await settle();
  await shot('00-sign-in-first');
  await tap('[data-a="browse"]'); await until('!S.loginOpen && !NAV.busy && !!' + q('.pcard')); await settle();

  // 3. Supabase mode with no server; status bar
  assert.equal(await evaluate('SUPA && NaveraData.source'), 'supabase');
  assert.equal(await evaluate('document.documentElement.classList.contains("native")'), true);
  assert.deepEqual(await evaluate('__cap.status'), [['style', 'DARK'], ['color', '#2F5D3A']], 'light status bar icons on brand green');
  assert.equal(await evaluate('typeof __cap.back'), 'function', 'the Back button is hooked');
  const strip = await evaluate('(()=>{const s=getComputedStyle(document.body,"::before");return{bg:s.backgroundColor,pos:s.position,top:s.top,h:s.height}})()');
  assert.deepEqual([strip.bg, strip.pos, strip.top], ['rgb(47, 93, 58)', 'fixed', '0px'], 'green strip under the status bar');
  if (insets) {
    assert.equal(strip.h, '24px', 'the strip is as tall as the status bar');
    assert.equal(await evaluate('getComputedStyle(document.querySelector("header")).paddingTop'), '38px', 'the header keeps its safe-area padding');
  } else console.log('This Chrome cannot emulate safe areas: strip height not checked');
  await shot('01-home-status-bar');

  // 4. Back, signed out: a screen over Home closes
  await tap('[data-a="product"]'); await until('topScreen()?.k==="prod"'); await settle();
  assert.deepEqual(await back(), { tab: 'shop', d: 0, L: [], sheet: false, exit: 0 }, 'Back closes the product screen');
  await evaluate('act.goto({s:"contact"})'); await until('topScreen()?.s==="contact"'); await settle();
  await shot('02-contact-page');

  assert.deepEqual(await back(), { tab: 'shop', d: 0, L: [], sheet: false, exit: 0 }, 'Back closes Contact us');
  assert.equal((await back()).exit, 1, 'Back on Home leaves the app');
  await evaluate('__cap.exit=0');
  console.log('Back signed out: product screen, Contact us, then Home leaves the app');

  // 5. Back with a sheet: sign in from checkout, open the day-request sheet; then another tab goes Home first
  await evaluate('localStorage.nv_comm=String(S.cat.communities[0].id); loadGuestSlots().then(render)'); await until('S.guestSlots?.length>0'); await settle();
  const paneer = await evaluate('S.cat.products.find(p=>p.kind==="paneer").variants[0].id');
  await tap(`[data-a="qty"][data-id="${paneer}"][data-d="1"]`); await until(`S.cart[${paneer}]===1`);
  await tap('header [data-a="open"]'); await until('topScreen()?.k==="co"'); await settle();
  await tap('.ctabar .btn'); await until('S.loginOpen'); await settle();
  await type('#phone', '9000000002'); await tap('[data-a="otp"]'); await until('S.step===2 && !!' + q('#code')); await settle();
  await type('#code', '123456'); // six digits are checked on their own
  await until(`(S.me?.phone==="9000000002" && !S.loginOpen && !NAV.busy) || S.step===3`);
  if (await evaluate(`S.step===3`)) { // a fresh DEV database: the new-customer screen first
    await type('#name', 'QA Customer One'); await tap('#sarea'); await type('#sarea', 'irene'); await tap('#sarea-list li'); await type('#sflat', 'QA-01'); await tap('[data-a="login"]');
  }
  await until('S.me?.phone==="9000000002" && !S.loading && !S.loginOpen && !NAV.busy && topScreen()?.k==="co"'); await settle();
  await tap('[data-a="dayreq"]'); await until('layerOf("dayreq") && !!document.querySelector("dialog[open]")'); await settle();
  await shot('03-sheet-over-checkout');
  assert.deepEqual(await back(), { tab: 'shop', d: 1, L: ['co'], sheet: false, exit: 0 }, 'Back closes the sheet, checkout stays');
  assert.deepEqual(await back(), { tab: 'shop', d: 0, L: [], sheet: false, exit: 0 }, 'Back closes checkout');
  await evaluate(`S.cart={};saveCart();render()`);
  await tap('nav.bottom-nav [data-t="deliveries"]'); await until('S.tab==="deliveries" && !topScreen() && !NAV.busy'); await settle();
  assert.deepEqual(await back(), { tab: 'shop', d: 0, L: [], sheet: false, exit: 0 }, 'Back on Deliveries goes to Home');
  assert.equal((await back()).exit, 1, 'Back on Home leaves the app');
  console.log('Back signed in: sheet, then checkout; Deliveries to Home, then Home leaves the app');

  // 6. WhatsApp and phone links leave the app (Android opens them in WhatsApp / the phone app)
  // (last: after Chrome has been handed a tel: link, its mouse input stops; Android has no such limit)
  await evaluate('act.goto({s:"contact"})'); await until('topScreen()?.s==="contact"'); await settle();
  const targetsBefore = (await cdp('Target.getTargets')).targetInfos.length;
  await tap('.contact a.btn[href^="https://wa.me/"]'); await wait(() => navigations.some(u => u.startsWith('https://wa.me/916385911104')), 'WhatsApp link');
  await tap('.contact a.num[href^="tel:"]'); await wait(() => navigations.includes('tel:+916385911104'), 'phone link');
  await evaluate('window.open("https://wa.me/?text=hello","_blank")'); await wait(() => navigations.some(u => u.startsWith('https://wa.me/?text=hello')), 'window.open WhatsApp');
  assert.equal((await cdp('Target.getTargets')).targetInfos.length, targetsBefore, 'nothing opened inside the app');
  assert.ok(await evaluate(`location.origin===${JSON.stringify(origin)} && topScreen()?.s==="contact"`), 'the app stays where it was');
  console.log('Links: WhatsApp and tel: are handed to Android, the app stays on Contact us');

  // 7. No server: nothing asked this file server for /api, and the page had no errors
  assert.deepEqual(apiHits, [], 'no /api requests in Supabase mode');
  assert.deepEqual(errors, [], 'no page errors');
  console.log('No /api requests and no page errors. Android app checks passed.');
} finally {
  socket?.close(); chrome.kill(); files.close();
  await sleep(300); try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* Chrome may still hold files */ }
}
