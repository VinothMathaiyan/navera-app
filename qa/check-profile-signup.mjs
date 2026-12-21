// New-customer profile: its own screen, apartment search with Other; every address detail optional, with a WhatsApp help line.
// Local mode, 360 px screenshots.
// Run with Node 22.13+ and desktop Chrome: node qa/check-profile-signup.mjs
// CHROME_PATH can override the executable. Uses a throwaway database; no provider keys are needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'navera-prof-'));
const out = fileURLToPath(new URL('./profile-signup/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
Object.assign(process.env, { NAVERA_DATA_SOURCE: 'local', DB: path.join(work, 'prof.db'), NODE_ENV: 'test', WALLET_TEST_MODE: 'true', ADMIN_KEY: 'local-browser-fixture',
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
  const text = sel => evaluate(`(${sel ? q(sel) : 'document.getElementById("app")'}?.innerText || '').replace(/\\s+/g,' ').trim()`);
  async function signIn(phone, name) { // a fresh customer in community 1 (Sat, Sun, Mon), signed in on this tab
    const { dev_code } = await api('/otp', { phone });
    ({ token } = await api('/login', { phone, code: dev_code, name }));
    await api('/me', { community_id: 1, flat: 'D-' + phone.slice(-3) }, 'PUT');
    await evaluate('sessionStorage.clear();localStorage.removeItem("nv_cart");localStorage.nv_token=' + JSON.stringify(token)); await cdp('Page.reload');
    await until(`typeof S!=="undefined" && S.me?.phone==="${phone}" && !S.loading && !!` + q('.pcard'));
  }
  const reload = async () => { await evaluate('refresh().then(render)'); await settle(); };
  const deliveries = async () => { await tap('nav.bottom-nav [data-t="deliveries"]'); await until('S.tab==="deliveries" && !!' + q('.dl-page')); await settle(); };
  const addToCart = async id => { await tap('nav.bottom-nav [data-t="shop"]'); await tap(`.pcard [data-a="qty"][data-id="${id}"]`); };
  const checkout = async () => { await tap('header [data-a="open"]'); await until('S.sheet && !!' + q('.ctabar .btn')); await settle(); };
  const badge = () => evaluate(`document.querySelector('nav.bottom-nav [data-t="wallet"] .tab-badge')?.textContent ?? null`);
  const walletLabel = () => evaluate(`document.querySelector('nav.bottom-nav [data-t="wallet"]').getAttribute('aria-label')`);
  const DSx = d => evaluate(`DS(${JSON.stringify(d)})`);
  const slots = await api('/slots?community_id=1'), sat = slots[0].date;
  const weekday = new Date(sat).toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' });
  const OTHER = "Other: my apartment isn't listed";
  const type = (selector, value) => evaluate(`(()=>{const e=${q(selector)};e.focus();e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const items = p => evaluate(`[...document.querySelectorAll('#${p}area-list li')].map(l=>l.textContent)`);
  const key = async (k, code) => { for (const t of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type: t, key: k, code: k, windowsVirtualKeyCode: code }); };
  const err = () => evaluate('document.getElementById("err")?.textContent || ""');
  const db = new DatabaseSync(process.env.DB);
  const row = phone => ({ ...db.prepare('select u.community_id, u.flat, u.other_area_name, u.address_line, c.name area from users u left join communities c on c.id=u.community_id where phone=?').get(phone) });
  const otherId = db.prepare("select id from communities where name='Other'").get().id;
  const listed = db.prepare("select name from communities where name!='Other' and active=1").all().length;

  // 1. Sign in as a new customer: after the code, the profile form is its own screen
  const phone = '9876550001', ADDR = '14 Lake View Road, Velachery, 600042';
  await tap('nav.bottom-nav [data-t="account"]'); await until('S.loginOpen && !!' + q('#phone'));
  await type('#phone', phone); await tap('[data-a="otp"]'); await until('S.step===2 && !!S.devCode && !!' + q('#code'));
  await type('#code', await evaluate('S.devCode')); // six digits are checked on their own
  await until('S.step===3 && !!' + q('#name')); await settle();
  assert.equal(await text('.login h2'), 'Where should we deliver?');
  assert.equal(await evaluate(`!!(${q('#code')}||${q('#resend')}||${q('#phone')}||${q('.test')})`), false, 'no code, Resend, number or test code');
  assert.doesNotMatch(await text(), /Enter (the 6-digit |your )?code|Verification code|Resend|98765|5500/, 'nothing about the code or the number');
  assert.equal(await evaluate('document.activeElement.id'), 'name');
  const nameField = await evaluate(`(()=>{const l=${q('label[for="name"]')},r=l.getBoundingClientRect();return [${q('#name')}.placeholder,l.textContent,r.width<=1&&r.height<=1,${q('#name')}.nextElementSibling?.tagName]})()`);
  assert.deepEqual(nameField, ['Enter your name', 'Your name', true, 'DIV'], 'placeholder; the label only for screen readers; no helper text under it');
  assert.equal(await evaluate(q('#sarea') + '.placeholder'), 'Search your apartment');
  await shot('01-profile-own-screen', null);

  // 2. Apartment search: every typed word starts a word of the name, case ignored; Other always last; never "Other"
  await tap('#sarea'); await until('!' + q('#sarea-list') + '.hidden');
  const all = await items('s');
  assert.equal(all.length, listed + 1); assert.equal(all.at(-1), OTHER); assert.ok(!all.includes('Other'), 'the raw Other area is not listed');
  await type('#sarea', 'IRENE'); assert.deepEqual(await items('s'), ['Casagrand Irene', OTHER]);
  await type('#sarea', 'casa ire'); assert.deepEqual(await items('s'), ['Casagrand Irene', OTHER]);
  await type('#sarea', 'vil'); assert.deepEqual(await items('s'), ['Viluppuram', OTHER]);
  await type('#sarea', 'casa'); const casa = await items('s');
  assert.ok(casa.length > 3 && casa.slice(0, -1).every(n => n.startsWith('Casagrand')) && casa.at(-1) === OTHER, casa.join());
  assert.equal(await evaluate(q('#sarea') + '.getAttribute("aria-expanded")'), 'true');
  await shot('02-apartment-search', null);
  // keyboard: arrows and Enter pick; a listed community offers the flat, which is optional, and the WhatsApp help line
  await type('#sarea', 'irene'); await key('ArrowDown', 40);
  assert.equal(await evaluate(q('#sarea') + '.getAttribute("aria-activedescendant")'), 'sarea-o0');
  await key('Enter', 13); await until('!!' + q('#sflat') + ' && ' + q('#sarea-list') + '.hidden');
  assert.deepEqual(await evaluate(`[${q('#sarea')}.value, ${q('#sflat')}.placeholder, ${q('label[for="sflat"]')}.className, !!${q('#saddr')}, document.activeElement.id]`),
    ['Casagrand Irene', 'Flat / house no. (optional)', 'sr-only', false, 'sflat']);
  const help = await evaluate(`(()=>{const p=${q('#sarea-more .area-help')},a=p.querySelector('a');const u=new URL(a.href);return [p.textContent.replace(/\\s+/g,' ').trim(),a.textContent,u.origin+u.pathname,u.searchParams.get('text'),a.target]})()`);
  assert.deepEqual(help, ["Not sure what to fill in? Message us on WhatsApp and we'll note your address.", 'Message us on WhatsApp',
    'https://wa.me/916385911104', "Hi, I'm signing up on the Navera app. Here's my delivery address: ", '_blank'], 'the help line opens WhatsApp to the business number from settings');
  await shot('02b-listed-flat-optional-help', null);
  await type('#name', 'Nila');
  // a match, but they pick Other: "Do you live in Casagrand Irene?"; typing in the Other fields hides it
  await type('#sarea', 'irene'); await tap('#sarea-list .area-other'); await until('!!' + q('#saddr'));
  assert.equal(await evaluate(q('#soname') + '.value'), '', 'not prefilled with the search text');
  assert.equal(await text('#sarea-suggest'), 'Do you live in Casagrand Irene? Yes, choose Casagrand Irene');
  await shot('03a-other-do-you-live-in', null);
  await type('#soname', 'Ir'); assert.equal(await evaluate('!!' + q('#sarea-suggest')), false, 'gone once they type');
  await type('#soname', '');
  // picked again: the button chooses that apartment instead
  await tap('#sarea'); await type('#sarea', 'irene'); await tap('#sarea-list .area-other'); await until('!!' + q('#sarea-suggest'));
  await tap('#sarea-suggest button'); await until('!!' + q('#sflat') + ' && !' + q('#saddr'));
  assert.deepEqual(await evaluate(`[${q('#sarea')}.value, !!${q('#sarea-suggest')}, document.activeElement.id]`), ['Casagrand Irene', false, 'sflat']);
  // nothing matches: only Other, and no "Do you live in" line; the apartment name starts empty
  await type('#sarea', 'Green Meadows'); assert.deepEqual(await items('s'), [OTHER]);
  await tap('#sarea-list .area-other'); await until('!!' + q('#saddr'));
  assert.equal(await evaluate('!!' + q('#sarea-suggest')), false);
  const fields = await evaluate(`[...document.querySelectorAll('#sarea-more label')].map(l=>l.textContent)`);
  assert.deepEqual(fields, ['Apartment / community name', 'Flat / block / street (optional)', 'Flat / house no. (optional)']);
  assert.ok(await evaluate('!!' + q('#sarea-more .area-help a[href^="https://wa.me/"]')), 'the help line under the Other fields too');
  assert.doesNotMatch(await text('#sarea-more'), /10 characters/, 'no minimum length');
  assert.deepEqual(await evaluate(`[${q('#soname')}.value, ${q('#saddr')}.tagName, ${q('#saddr')}.placeholder, ${q('#sarea')}.value, document.activeElement.id]`),
    ['', 'TEXTAREA', 'Door no, street, area, pincode', OTHER, 'soname']);
  assert.equal(await evaluate(q('#soname') + '.placeholder'), 'Apartment / community name');
  await type('#soname', 'Green Meadows'); await type('#saddr', ADDR);
  await shot('03-other-address-fields', null);
  await tap('[data-a="login"]'); await until(`S.me?.phone==="${phone}" && !S.loading && !S.loginOpen && !NAV.busy`); await settle();
  assert.deepEqual(row(phone), { community_id: otherId, flat: null, other_area_name: 'Green Meadows', address_line: ADDR, area: 'Other' }, 'stored in SQLite as Other, flat optional');
  console.log('Sign-up: own screen; search finds irene/casa/vil, Other last; Other saved with a full address, no flat');

  // 3. The address everywhere: Home, Account, Saved addresses, checkout, the order and its detail
  const LINE = 'Green Meadows, ' + ADDR;
  await tap('nav.bottom-nav [data-t="shop"]'); await until('S.tab==="shop"'); await settle();
  assert.match(await text('.locline'), /^Delivering to your address · we'll confirm on WhatsApp · Change$/, 'never the typed name or address');
  await shot('03c-home-delivering-to-other', null);
  // the product page: the catalog's days for the customer's area, without naming "Other"; paneer from free-roaming cow milk
  const product = async kind => { await tap(`button.pimg[data-kind="${kind}"]`); await until('!!' + q('.calm-badges')); await settle(); const t = await text(); await back(); await until('S.prodInfo===null && !NAV.busy'); return t; };
  const otherDays = await evaluate(`deliveryDays(${otherId})`);
  assert.ok(otherDays, 'the catalog has days for Other');
  const paneerPage = await product('paneer');
  assert.ok(paneerPage.includes(` the day before your delivery day. Delivery days: ${otherDays}.`), 'Other: "Delivery days: …" from the catalog');
  assert.doesNotMatch(paneerPage, /Delivery days for Other/);
  for (const t of ['We make your paneer only after you order, from fresh free-roaming cow milk and lemon juice.', 'Free-roaming cow milk + lemon',
    'Free-roaming cow milk and lemon juice', 'Fresh milk from free-roaming cows is curdled with lemon juice, gently pressed and vacuum-sealed.'])
    assert.ok(paneerPage.includes(t), 'paneer wording: ' + t);
  assert.doesNotMatch(paneerPage, /Cow milk and lemon only|from fresh cow milk|Fresh cow milk is curdled/);
  await tap('button.pimg[data-kind="paneer"]'); await until('!!' + q('.calm-badges')); await shot('03d-product-paneer-wording-and-days', '.calm-badges');
  await back(); await until('S.prodInfo===null && !NAV.busy');
  const gheePage = await product('ghee');
  assert.ok(gheePage.includes('Our ghee is made in small batches from cow milk.') && gheePage.includes('Made from cow milk') && !/free-roaming/i.test(gheePage), 'ghee unchanged');
  await tap('nav.bottom-nav [data-t="account"]'); await until('S.tab==="account" && !topScreen()'); await settle();
  assert.equal(await text('[data-s="addresses"] .mhelp'), LINE);
  await tap('[data-a="goto"][data-s="addresses"]'); await until('S.sub==="addresses"'); await settle();
  assert.match(await text(), new RegExp(`${LINE} Used automatically at checkout\\.`)); await shot('04-saved-address-other', null);
  await back(); await addToCart(1); await checkout();
  assert.match(await text(), new RegExp(`Delivery address ${LINE} Change address`));
  assert.equal(await evaluate('!!' + q('.ccard .err')), false, 'no "add your flat" error');
  await shot('05-checkout-other-address', '.ccard:has(a[data-s="profile"])');
  await tap('.ctabar .btn'); await until('topScreen()?.k==="done"'); await settle();
  const oid = await evaluate('S.done.id');
  assert.equal(db.prepare('select delivery_address from orders where id=?').get(oid).delivery_address, LINE, 'the order keeps its address');
  await evaluate(`nav.open({k:'detail',o:${oid}})`); await until('!!S.detail || !!' + q('dialog[open]')); await settle();
  assert.match(await evaluate(`document.body.innerText.replace(/\\s+/g,' ')`), new RegExp(`Deliver to ${LINE}`)); await back();
  token = await evaluate('localStorage.nv_token'); // signed in through the app
  const day = await api('/admin/delivery?date=' + (await api('/orders')).find(o => o.id === oid).date, undefined, 'GET', true);
  const forOwner = JSON.stringify(day); assert.ok(forOwner.includes(LINE), 'the owner\'s delivery list has the address');
  console.log('Address shown on Home, Account, Saved addresses, checkout, order detail and the owner list; order.delivery_address stored');

  // 4. Edit profile: the same search; a listed community without a flat saves (Other fields cleared); then Other again
  await evaluate('nav.tab("account")'); await until('S.tab==="account" && !topScreen() && !NAV.busy');
  await tap('.vp[data-s="profile"]'); await until('S.sub==="profile" && !!' + q('#parea')); await settle();
  assert.deepEqual(await evaluate(`[${q('#parea')}.value, ${q('#poname')}.value, ${q('#paddr')}.value]`), [OTHER, 'Green Meadows', ADDR], 'the saved Other address is filled in');
  await tap('#parea'); await type('#parea', 'airview'); assert.deepEqual(await items('p'), ['Airview', OTHER]);
  await tap('#parea-list li[data-id]'); await until('!!' + q('#pflat') + ' && !' + q('#paddr'));
  const airview = db.prepare("select id from communities where name='Airview'").get().id;
  assert.equal(await evaluate(q('#upd') + '.disabled'), false, 'Update is never greyed out');
  await tap('#upd'); await until(`S.me.community_id===${airview} && S.sub===null && !NAV.busy`); await settle();
  assert.equal(await evaluate('document.getElementById("toast").textContent'), 'Profile updated', 'saved, a short toast, and back on Account');
  assert.deepEqual(row(phone), { community_id: airview, flat: null, other_area_name: null, address_line: null, area: 'Airview' }, 'no flat needed');
  assert.equal(await text('[data-s="addresses"] .mhelp'), 'Airview', 'no stray comma');
  await tap('nav.bottom-nav [data-t="shop"]'); await until('S.tab==="shop" && !NAV.busy'); await settle();
  assert.ok((await product('paneer')).includes(` Delivery days for Airview: ${await evaluate(`deliveryDays(${airview})`)}.`), 'a listed apartment is named');
  await tap('nav.bottom-nav [data-t="account"]'); await until('S.tab==="account" && !topScreen() && !NAV.busy'); await settle();
  // nothing changed: Update just goes back, with no call
  await evaluate(`window.__puts=0;if(!window.__spy){window.__spy=1;const f=window.fetch;window.fetch=(u,o)=>{if(String(u).endsWith('/api/me')&&o?.method==='PUT')window.__puts++;return f(u,o)}}`);
  await tap('.vp[data-s="profile"]'); await until('S.sub==="profile" && !!' + q('#pflat')); await settle();
  assert.equal(await evaluate(q('#upd') + '.disabled'), false); await shot('06a-edit-profile-update-enabled', '#upd');
  await tap('#upd'); await until('S.sub===null && !NAV.busy'); await settle();
  assert.equal(await evaluate('window.__puts'), 0, 'no API call when nothing changed');
  // an error: stays on the screen with the message
  await tap('.vp[data-s="profile"]'); await until('S.sub==="profile" && !!' + q('#pflat')); await settle();
  await type('#pname', ''); await tap('#upd'); await until(`document.getElementById("err").textContent==="Enter your name"`);
  assert.equal(await evaluate('S.sub'), 'profile', 'stays on Edit Profile');
  await type('#pname', 'Nila'); await type('#pflat', 'A-12'); await tap('#upd'); await until('S.me.flat==="A-12" && S.sub===null && !NAV.busy'); await settle();
  assert.equal(await evaluate('window.__puts'), 2, 'the refused save and the real one were calls (the count works)');
  assert.equal(await text('[data-s="addresses"] .mhelp'), 'Airview, A-12');
  // Saved addresses > Edit address: the same box, back to Other with a flat
  await tap('[data-a="goto"][data-s="addresses"]'); await until('S.sub==="addresses"'); await tap('[data-a="goto"][data-s="profile"]'); await until('S.sub==="profile" && !!' + q('#parea'));
  await tap('#parea'); await type('#parea', 'Lake Homes'); await tap('#parea-list .area-other'); await until('!!' + q('#paddr'));
  assert.equal(await evaluate(q('#poname') + '.value'), '', 'not prefilled');
  await type('#poname', 'Lake Homes'); await type('#paddr', ADDR); await type('#pflat', '3B'); await shot('06-edit-profile-other', '.area-field', 'start');
  // from Saved addresses, Update goes back to Saved addresses
  await tap('#upd'); await until('S.me.other_area_name==="Lake Homes" && S.sub==="addresses" && !NAV.busy'); await settle();
  assert.match(await text(), new RegExp(`Lake Homes, ${ADDR}, Flat 3B`));
  await back(); await until('S.sub===null');
  assert.equal(await text('[data-s="addresses"] .mhelp'), `Lake Homes, ${ADDR}, Flat 3B`);
  console.log('Edit profile: Update always enabled; saves, "Profile updated" and back (to Account or Saved addresses); unchanged: back with no call; an error stays');

  // 5. Only the apartment choice is needed: Other with everything blank, and a listed apartment without a flat
  const asCustomer = async (phone, body) => {
    const { dev_code } = await api('/otp', { phone });
    const r = await api('/login', { phone, code: dev_code, name: 'QA ' + phone.slice(-2), ...body }); token = r.token;
    await evaluate('sessionStorage.clear();localStorage.removeItem("nv_cart");localStorage.nv_token=' + JSON.stringify(token)); await cdp('Page.reload');
    await until(`typeof S!=="undefined" && S.me?.phone==="${phone}" && !S.loading && !!` + q('.pcard')); await settle();
    return r.me;
  };
  const TBC = 'Other: address to be confirmed on WhatsApp';
  const blank = await asCustomer('9876550002', { community_id: otherId, other_area_name: '', address: '', flat: '' });
  assert.deepEqual([blank.community_id, blank.flat, blank.other_area_name, blank.address_line], [otherId, null, '', ''], 'saved with nothing but Other');
  await tap('nav.bottom-nav [data-t="account"]'); await until('S.tab==="account" && !topScreen()'); await settle();
  assert.equal(await text('[data-s="addresses"] .mhelp'), TBC);
  await tap('[data-a="goto"][data-s="addresses"]'); await until('S.sub==="addresses"'); await settle();
  assert.match(await text(), new RegExp(`^Saved addresses ${TBC} Used automatically at checkout\\. Edit address`)); await shot('07-saved-address-blank-other', null);
  await back(); await addToCart(1); await checkout();
  assert.match(await text(), new RegExp(`Delivery address ${TBC} Change address`)); assert.equal(await evaluate('!!' + q('.ccard .err')), false, 'nothing missing');
  await shot('08-checkout-blank-other', '.ccard:has(a[data-s="profile"])');
  await tap('.ctabar .btn'); await until('topScreen()?.k==="done"'); await settle();
  const blankOrder = await evaluate('S.done.id');
  assert.equal(db.prepare('select delivery_address from orders where id=?').get(blankOrder).delivery_address, TBC);
  const blankDay = await api('/admin/delivery?date=' + (await api('/orders')).find(o => o.id === blankOrder).date, undefined, 'GET', true);
  assert.equal(blankDay.find(o => o.id === blankOrder).address, TBC, 'the owner sees it is to be confirmed');
  await tap('[data-a="donego"]'); await until('!topScreen() && !NAV.busy');
  const noFlat = await asCustomer('9876550003', { community_id: 1, flat: '' });
  assert.equal(noFlat.flat, null);
  await tap('nav.bottom-nav [data-t="account"]'); await until('S.tab==="account" && !topScreen()'); await settle();
  assert.equal(await text('[data-s="addresses"] .mhelp'), 'Casagrand Irene', 'no stray comma');
  await addToCart(1); await checkout();
  assert.match(await text('.ccard:has(a[data-s="profile"])'), /^Delivery address Casagrand Irene Change address Add your flat number so we can find you\. Add$/, 'no empty "Flat" line');
  await tap('.ctabar .btn'); await until('topScreen()?.k==="done"'); await settle();
  const noFlatOrder = await evaluate('S.done.id');
  const owner = (await api('/admin/delivery?date=' + (await api('/orders')).find(o => o.id === noFlatOrder).date, undefined, 'GET', true)).find(o => o.id === noFlatOrder);
  assert.deepEqual([owner.flat, owner.address], [null, null]);
  await evaluate('localStorage.nv_admin=' + JSON.stringify(process.env.ADMIN_KEY));
  await cdp('Page.navigate', { url: origin + '/admin' }); await until('!!document.querySelector(".card")'); await settle();
  const ownerCards = await evaluate(`[...document.querySelectorAll('.card .row.sp b:first-child')].map(b=>b.textContent)`);
  assert.ok(ownerCards.every(t => !/^ · | · $/.test(t)), 'no stray separators on the owner list: ' + ownerCards.join(' | '));
  console.log('Blank Other: "' + TBC + '" in Account, Saved addresses, checkout, the order and the owner list; no flat: no stray commas');

  assert.deepEqual(errors, []);
  console.log('PASS new-customer profile and Other addresses');
} finally {
  socket?.close(); chrome.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may still hold its profile; the OS cleans temp */ }
}
