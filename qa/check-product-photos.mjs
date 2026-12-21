// Product photos, in a desktop browser against Supabase DEV (navera-dev), at 360 px and 1280 px, signed out.
// Paneer products use img/navera-paneer.webp ("Fresh paneer"), ghee products img/navera-ghee.webp ("Navera cow ghee"),
// on the Home cards, the product details page and the checkout thumbnails. Sizes are unchanged. Nothing is written to
// DEV: no sign-in, no order. If DEV has no active ghee product, one is added in the page only to show its photo.
// Screenshots go to qa/product-photos/. Run: node qa/check-product-photos.mjs   (desktop Chrome, internet)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-photos-'));
const out = fileURLToPath(new URL('./product-photos/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { DB: path.join(work, 'local.db'), NODE_ENV: 'test', ADMIN_KEY: 'local-browser-fixture', MSG91_AUTH_KEY: '', RAZORPAY_KEY_ID: '', WHATSAPP_TOKEN: '' });
const { start } = await import('../server.js'); // serves public/ only; every call goes to DEV
const server = await start({ host: '127.0.0.1', port: 0 });
const origin = 'http://127.0.0.1:' + server.address().port;
const config = fs.readFileSync(fileURLToPath(new URL('../public/config.js', import.meta.url)), 'utf8');
assert.ok(config.includes('https://rnwsmaktsklyyceyjtga.supabase.co'), 'config.js points at the DEV project');
const supaConfig = config.replace(/DATA_SOURCE: '\w+'/, "DATA_SOURCE: 'supabase'");

const PANEER = ['/img/navera-paneer.webp', 'Fresh paneer'], GHEE = ['/img/navera-ghee.webp', 'Navera cow ghee'];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(fn, label, tries = 250) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { const value = await fn(); if (value) return value; } catch (e) { last = e; }
    await sleep(100);
  }
  throw Error('Timed out waiting for ' + label + (last ? ' (' + last.message + ')' : ''));
}

const profile = path.join(work, 'profile');
const chrome = spawn(process.env.CHROME_PATH || path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-extensions', '--no-first-run', '--no-proxy-server',
    '--disable-background-networking', '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
let socket;
const errors = [], images = new Set();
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
    else if (m.method === 'Network.requestWillBeSent') { requests.add(m.params.requestId); if (/\.(webp|png|jpe?g)(\?|$)/.test(m.params.request.url)) images.add(new URL(m.params.request.url).pathname); }
    else if (['Network.loadingFinished', 'Network.loadingFailed'].includes(m.method)) requests.delete(m.params.requestId);
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) errors.push('console.' + m.params.type + ': ' + m.params.args.map(a => a.value ?? a.description).join(' '));
  };
  const evaluate = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const until = expression => wait(() => evaluate(expression), expression);
  const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const settle = async () => { await wait(() => requests.size === 0, 'requests to finish'); await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))'); };
  let width = 360;
  const size = async w => { width = w; await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: w > 600 ? 1 : 2, mobile: w <= 600 }); await sleep(150); };
  async function shot(name, selector) {
    await settle();
    await evaluate('document.getElementById("toast").style.display="none"');
    await evaluate(selector ? q(selector) + '.scrollIntoView({block:"center"})' : 'scrollTo(0,0)');
    await sleep(200);
    assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth'), name + ': no sideways scrolling');
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(out, `${width}-${name}.png`), Buffer.from(data, 'base64')); console.log(`  captured ${width}-${name}`);
  }
  // every product image in the selector: the right file for its kind, its alt text, loaded, and its box size
  const imgs = selector => evaluate(`Promise.all([...document.querySelectorAll(${JSON.stringify(selector)})].map(i=>i.decode().catch(()=>0).then(()=>({
    src: new URL(i.src).pathname, alt: i.alt, loaded: i.complete && i.naturalWidth > 0, w: Math.round(i.getBoundingClientRect().width), h: Math.round(i.getBoundingClientRect().height) }))))`);
  const expect = (list, want, where) => { assert.ok(list.length > 0, where + ': no image'); for (const i of list) { assert.deepEqual([i.src, i.alt], want, where); assert.ok(i.loaded, where + ': image did not load ' + i.src); } };

  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/config.js*' }] });
  await size(360);
  await cdp('Page.navigate', { url: origin }); await until('typeof S!=="undefined" && !!S.cat && !!' + q('.pcard') + ' && SUPA');
  await evaluate('document.fonts.ready.then(()=>1)'); await sleep(300);
  await evaluate('window.confirm = window.alert = () => { throw Error("browser popup used") }');

  const kinds = await evaluate('S.cat.products.map(p=>p.kind)');
  console.log('DEV catalog (signed out): ' + JSON.stringify(await evaluate('S.cat.products.map(p=>p.kind+": "+p.name)')));
  assert.ok(kinds.includes('paneer'), 'DEV has an active paneer product');
  const gheeOnDev = kinds.includes('ghee');
  if (!gheeOnDev) {
    // ghee is shown only when a ghee product is active: first prove it is absent, then add one in the page only
    assert.equal(await evaluate(`document.querySelectorAll('img[src*="ghee"]').length`), 0, 'no ghee photo without an active ghee product');
    console.log('no ghee photo while DEV has no active ghee product');
    await evaluate(`S.cat.products.push({ kind: 'ghee', name: 'Navera Cow Ghee', variants: [{ id: 990001, label: '250 ml', price: 350 }] }); render()`);
    console.log('  (page only) added a ghee product to show its photo');
  }
  await settle();

  // ---------- Home cards ----------
  for (const w of [360, 1280]) {
    await size(w); await evaluate('scrollTo(0,0)'); await settle();
    const cards = await evaluate(`[...document.querySelectorAll('.pcard')].map(c=>c.querySelector('[data-a="product"]').dataset.kind)`);
    const list = await imgs('.pcard .pimg img');
    assert.equal(list.length, cards.length);
    cards.forEach((k, n) => expect([list[n]], k === 'ghee' ? GHEE : PANEER, `${w} Home card ${k}`));
    for (const i of list) assert.equal(i.h, 184, `${w} card photo height stays 184 px`);
    console.log(`${w} Home cards: ${cards.map((k, n) => `${k} ${list[n].src} ${list[n].w}x${list[n].h}`).join('; ')}`);
    await shot('01-home-paneer', '.pcard .pimg');
    await shot('02-home-ghee', `.pcard [data-kind="ghee"]`);
  }

  // ---------- Product details ----------
  for (const [k, want] of [['paneer', PANEER], ['ghee', GHEE]]) {
    for (const w of [360, 1280]) {
      await size(w);
      await evaluate(`(${q(`.pcard .pimg[data-kind="${k}"]`)}).click()`);
      await until(`S.prodInfo==='${k}' && !!${q('.product-photo')} && !NAV.busy`); await settle();
      const list = await imgs('.product-photo');
      expect(list, want, `${w} product details ${k}`);
      console.log(`${w} product details ${k}: ${list[0].src} ${list[0].w}x${list[0].h}`);
      await shot(`03-details-${k}`);
      await evaluate(`(${q('[data-a="closeproduct"]')}).click()`); await until('!S.prodInfo && !NAV.busy');
    }
  }

  // ---------- Checkout thumbnails (cart kept in the page only) ----------
  const ids = await evaluate(`['paneer','ghee'].map(k=>S.cat.products.find(p=>p.kind===k).variants[0].id)`);
  await evaluate(`S.cart = ${JSON.stringify(Object.fromEntries(ids.map(i => [i, 1])))}; render()`);
  await evaluate(`(${q('[data-a="open"]')}).click()`); await until(`!!${q('.citem .th img')} && !NAV.busy`); await settle();
  for (const w of [360, 1280]) {
    await size(w); await settle();
    const list = await imgs('.citem .th img');
    assert.equal(list.length, 2);
    expect([list.find(i => /paneer/.test(i.src))], PANEER, `${w} checkout paneer`);
    expect([list.find(i => /ghee/.test(i.src))], GHEE, `${w} checkout ghee`);
    for (const i of list) assert.deepEqual([i.w, i.h], [44, 44], `${w} checkout thumbnail stays 44 px`);
    console.log(`${w} checkout thumbnails: ${list.map(i => `${i.src} ${i.w}x${i.h}`).join('; ')}`);
    await shot('04-checkout', '.citem');
  }
  await evaluate('S.cart = {}; saveCart(); render()');

  const old = [...images].filter(p => /^\/(paneer|ghee)\.(webp|png)$/.test(p));
  assert.deepEqual(old, [], 'the old photos are never loaded');
  console.log('product images loaded: ' + [...images].filter(p => /img\//.test(p)).sort().join(', '));
  const real = errors.filter(e => !/Failed to load resource/.test(e));
  assert.deepEqual(real, [], 'no errors or warnings in the console');
  console.log('no console errors');
} finally {
  socket?.close(); chrome.kill(); server.close();
}
console.log('ALL PASS');
