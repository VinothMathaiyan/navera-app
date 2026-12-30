// The payment choice at checkout: Pay now or Pay after delivery. Runs the app's own page script (public/index.html with
// pay.js and the rest) with a small stand-in page; only the server, Cashfree and the browser are stubbed. Run: npm test
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = f => fs.readFileSync(new URL('./public/' + f, import.meta.url), 'utf8');
const page = read('index.html');
const inline = page.slice(page.indexOf('<script>') + 8, page.lastIndexOf('</script>', page.lastIndexOf('<script src="/native.js">')));
const SRC = ['platform.js', 'deliveries.js', 'cashfree-checkout.js', 'wallet.js', 'pay-rules.js', 'pay.js', 'delivery-dates.js'].map(read).join('\n;') + '\n;' + inline
  + '\n;Object.assign(window, { S, act, nav, NAV, load, checkoutPage, donePage, payPanel, openCheckout, payText, paymentsText, COPY });';
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const DAY = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10), CUT = new Date(Date.now() + 2 * 864e5).toISOString();

// server: what the stand-in database holds; it survives a page refresh, as do the tab's sessionStorage and localStorage
function world(over = {}) {
  return { signedIn: true, online: true, orders: [], payments: new Map(), subs: [], calls: [], check: [], reward: 0, session: {}, local: {}, wallet: false, checkout: async () => ({}), ...over };
}
async function open(w, href = 'https://preview.example/') {
  // an element that takes everything and shows nothing
  const el = () => { const noop = () => {}, e = { style: {}, dataset: {}, classList: { add: noop, remove: noop, toggle: noop }, innerHTML: '', textContent: '', value: '',
    querySelector: () => null, querySelectorAll: () => [], closest: () => null, contains: () => false, getBoundingClientRect: () => ({}), firstElementChild: null, scrollHeight: 0 };
    for (const k of ['addEventListener', 'removeEventListener', 'insertAdjacentHTML', 'showModal', 'close', 'focus', 'remove', 'appendChild', 'setAttribute', 'scrollIntoView', 'showPopover']) e[k] = noop;
    Object.defineProperty(e, 'lastElementChild', { get: el }); e.querySelector = q => q === '#pay-title' ? el() : null;
    return e; };
  const nodes = {}, listeners = {}, store = o => new Proxy(o, { get: (t, k) => k === 'getItem' ? x => t[x] ?? null : k === 'setItem' ? (x, v) => { t[x] = String(v); } : k === 'removeItem' ? x => { delete t[x]; } : t[k],
    set: (t, k, v) => { t[k] = String(v); return true; } });
  const entries = [{ state: null }]; let at = 0;
  const ctx = {
    console, URL, URLSearchParams, Intl, crypto, performance, structuredClone, TextEncoder,
    setTimeout: (fn, ms) => ms ? 0 : setImmediate(fn), clearTimeout() {}, setInterval() {}, requestAnimationFrame: fn => setImmediate(fn),
    addEventListener: (t, fn) => (listeners[t] ||= []).push(fn), removeEventListener() {}, scrollTo() {}, scrollY: 0, innerWidth: 390,
    location: { origin: 'https://preview.example', href, search: '', hash: '', pathname: '/', hostname: 'preview.example', replace(h) { w.left = h; } },
    history: { get state() { return entries[at].state; }, pushState(s) { entries.splice(++at, 9, { state: s }); }, replaceState(s) { entries[at] = { state: s }; },
      back() { this.go(-1); }, go(n) { at = Math.max(0, at + n); setImmediate(() => listeners.popstate.forEach(f => f({ state: entries[at].state }))); } },
    navigator: { userAgent: 'test', onLine: true }, matchMedia: () => ({ matches: false, addEventListener() {} }), CSS: { escape: x => x },
    localStorage: store(w.local), sessionStorage: store(w.session), NAVERA_CONFIG: { DATA_SOURCE: 'supabase' },
    document: { hidden: false, visibilityState: 'visible', activeElement: null, addEventListener() {}, getElementById: id => nodes[id] ||= el(), querySelector: () => null, querySelectorAll: () => [],
      createElement: el, body: el(), head: el(), documentElement: el() },
  };
  ctx.window = ctx; if (w.native) ctx.Capacitor = { isNativePlatform: () => true, Plugins: {} }; // platform.js then says it is the app
  ctx.Cashfree = () => ({ checkout: o => { w.calls.push(['checkout', o.paymentSessionId]); return w.checkout(o); } });
  const due = () => w.orders.filter(o => !o.paid && o.total > 0);
  ctx.NaveraData = { source: 'supabase', hasSession: async () => w.signedIn, signOut: async () => {}, api: async (path, m, b) => {
    w.calls.push([path, b && JSON.parse(JSON.stringify(b))]);
    if (path === '/catalog') return { source: 'supabase', pay_mode: 'off', sub_discount_pct: 0, cutoff_hour: 18, accepting_orders: true, wallet: { enabled: w.wallet }, referral: {},
      products: [{ id: 1, name: 'Fresh Paneer', kind: 'paneer', descr: '', variants: [{ id: 1, label: '200 g', price: 170, weekly_price: 165 }] },
        { id: 2, name: 'Ghee', kind: 'ghee', descr: '', variants: [{ id: 3, label: '250 ml', price: 350, weekly_price: 350 }] }],
      communities: [{ id: 1, name: 'Castle', days: '6' }] };
    if (path === '/trust') return { images: [], reviews: [], certs: [], story: '' };
    if (path === '/me') return { id: 1, name: 'Test', phone: '9000000001', community_id: 1, flat: 'A1', balance: 0, available: 0, notif: {}, family: 1, referral: { available: w.reward } };
    if (path.startsWith('/slots')) return [{ date: DAY, cutoff: CUT }];
    if (path === '/subs' && m !== 'POST') return w.subs;
    if (path === '/subs') return { id: 9, first_delivery: DAY };
    if (path === '/pay/switches') return { direct_enabled: false, online_enabled: w.online };
    if (path === '/dues') { if (w.duesFail) throw new Error('no dues'); return { direct_enabled: false, online_enabled: w.online, due_total: 0, open_online: [...w.payments.values()].filter(p => p.status === 'pending').map(p => p.id),
      orders: due().map(o => ({ id: o.id, ref: o.ref, date: o.date, status: 'confirmed', total: o.total, is_due: false, checking: false })) }; }
    if (path === '/orders' && m === 'POST') {
      let o = w.orders.find(x => x.client_ref === b.client_ref); // the database keeps one order per reference
      if (!o) w.orders.push(o = { id: w.orders.length + 1, ref: 'NAV-' + (w.orders.length + 1), client_ref: b.client_ref, pay: b.pay, date: b.date, total: b.items.reduce((t, i) => t + (i.variant_id === 1 ? 170 : 350) * i.qty, 0) - (b.use_reward ? w.reward : 0), paid: 0 });
      if (w.hang) await new Promise(() => {});
      return { id: o.id, total: o.total, ref: o.ref };
    }
    if (path === '/orders') return w.orders.map(o => ({ id: o.id, ref: o.ref, date: o.date, status: 'placed', total: o.total, pay_method: 'cod', paid: o.paid, paid_by: o.paid ? 'upi' : null, sub_id: null, detail: [], items: '', lines: [], cutoff: CUT, can_cancel: true }));
    if (path === '/pay/online') {
      if (w.createError) throw new Error(w.createError);
      let p = w.payments.get(b.idempotency_key);
      if (!p) w.payments.set(b.idempotency_key, p = { id: 'deed0000-1234-4000-8123-12345678900' + w.payments.size, orders: b.order_ids, status: 'pending' });
      return { payment_id: p.id, payment_session_id: 'sess-' + p.id, cf_env: 'sandbox', status: 'pending' };
    }
    if (path === '/pay/online/check') {
      const s = w.check.shift() || 'pending', p = [...w.payments.values()].find(x => x.id === b.payment_id);
      if (p) p.status = s;
      if (s === 'succeeded') for (const o of w.orders) if (p.orders.includes(o.id)) o.paid = 1;
      return { status: s, unapplied: 0 };
    }
    if (path === '/notifications?limit=1' || path.startsWith('/notifications')) return { unread: 0, items: [] };
    if (path === '/wallet/summary') return { balance: 0, reserved: 0, available: 0, is_low: false, settings: {} };
    throw new Error('unexpected ' + path);
  } };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  await flush();
  return ctx;
}
const count = (w, path, body = false) => w.calls.filter(c => c[0] === path && (!body || c[1])).length;
const radio = (html, k) => new RegExp(`<button type="button" class="radio( on)?[^>]*data-p="${k}"[^>]*>.*?</button>`).exec(html)?.[0] || '';
const words = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const checkout = async (c, cart = { 1: 1 }) => { c.S.cart = {}; for (const id of Object.keys(cart)) c.act.qty({ id, d: cart[id] }); c.openCheckout(); await flush(); };
const both = html => assert.match(words(html), /Payment method Pay now By UPI\. To cancel a paid order, message us on WhatsApp\. Pay after delivery UPI or cash/);

{ // both choices, Pay now first, Pay after delivery selected
  const w = world(), c = await open(w); await checkout(c);
  const html = c.checkoutPage(); both(html);
  assert.match(radio(html, 'cod'), /aria-pressed="true"/); assert.match(radio(html, 'upi'), /aria-pressed="false"/);
  assert.match(words(html), /Total to pay after delivery ₹170/); assert.match(words(html), /Place order · ₹170/);
  c.act.pay({ p: 'upi' }); assert.match(words(c.checkoutPage()), /Place order and pay ₹170/);
  console.log('PASS one-time checkout: both choices, Pay after delivery is the default, button texts');
}
{ // switched off, or nothing to pay
  const w = world({ online: false }), c = await open(w); await checkout(c);
  assert.equal(radio(c.checkoutPage(), 'upi'), ''); assert.ok(radio(c.checkoutPage(), 'cod'));
  const w2 = world({ reward: 170 }), c2 = await open(w2); await checkout(c2);
  assert.equal(radio(c2.checkoutPage(), 'upi'), '', 'total 0'); assert.match(words(c2.checkoutPage()), /Place order · ₹0/);
  c2.act.pay({ p: 'upi' }); c2.checkoutPage(); assert.equal(c2.S.co.pay, 'cod', 'never kept when it is not offered');
  c2.S.co.noReward = true; both(c2.checkoutPage());
  console.log('PASS Pay now hidden when the switch is off or the total is 0');
}
{ // weekly
  const w = world(), c = await open(w); await checkout(c);
  c.act.pay({ p: 'upi' }); c.pickFreq('1');
  assert.equal(c.S.co.pay, 'cod', 'switching to Every week resets the choice');
  for (const cart of [{ 1: 1 }, { 1: 1, 3: 1 }]) {
    c.S.cart = cart; const html = c.checkoutPage();
    assert.equal(radio(html, 'upi'), ''); assert.match(words(radio(html, 'cod')), /^Pay after delivery UPI or cash$/); assert.match(radio(html, 'cod'), /aria-pressed="true"/);
  }
  c.S.cart = { 1: 1 }; await c.act.place(); await flush();
  assert.equal(w.calls.find(x => x[0] === '/subs' && x[1])[1].pay, 'cod'); assert.equal(count(w, '/pay/online'), 0);
  assert.match(words(c.donePage()), /every \w+\. First delivery .*Pay after delivery\./); assert.doesNotMatch(words(c.donePage()), /Pay now/);
  console.log('PASS weekly: only Pay after delivery, and switching to weekly resets Pay now');
}
{ // a guest sees both, and the choice is kept after signing in
  const w = world({ signedIn: false }), c = await open(w); await checkout(c);
  both(c.checkoutPage()); c.act.pay({ p: 'upi' });
  await c.act.place(); assert.equal(w.orders.length, 0); assert.equal(c.S.loginOpen, true);
  w.signedIn = true; c.nav.back(); await c.load(); await flush();
  assert.equal(c.S.sheet, true); assert.equal(c.S.me.id, 1);
  assert.match(radio(c.checkoutPage(), 'upi'), /aria-pressed="true"/); assert.match(words(c.checkoutPage()), /Place order and pay ₹170/);
  const w2 = world({ signedIn: false, online: false }), c2 = await open(w2); await checkout(c2);
  assert.equal(radio(c2.checkoutPage(), 'upi'), '', 'a guest, switched off');
  console.log('PASS guest: both choices, kept after sign-in');
}
{ // Pay now, a double tap: one order, one payment, saved as cod, marked paid only by the server
  let done; const w = world({ checkout: () => new Promise(r => { done = r; }), check: ['succeeded'] }), c = await open(w); await checkout(c);
  c.act.pay({ p: 'upi' });
  c.act.place(); c.act.place(); await flush(); c.act.place(); c.act.payplaced({ o: 1 }); c.act.paynow(); await flush();
  assert.equal(w.orders.length, 1); assert.equal(count(w, '/orders', true), 1); assert.equal(w.orders[0].pay, 'cod');
  assert.equal(count(w, '/pay/online'), 1); assert.equal(count(w, 'checkout'), 1, 'Cashfree opened without another tap');
  assert.deepEqual(w.calls.find(x => x[0] === '/pay/online')[1].order_ids, [1], 'that order only');
  done({ paymentDetails: { paymentMessage: 'success' } }); await flush();
  assert.equal(c.S.pay.online.result.kind, 'succeeded'); assert.match(words(c.payPanel()), /Payment received\. Thank you\./);
  c.act.payclose(); await flush(); assert.match(words(c.donePage()), /Payment received\. Thank you\. View in Deliveries$/);
  assert.ok(!w.calls.some(x => x[1]?.paid !== undefined || x[1]?.payment_status !== undefined));
  console.log('PASS Pay now: a double tap makes one order and one payment; only the server says paid');
}
const PLACED = /Your order is placed\. You can pay now or after delivery\./;
{ // closed without paying: the order stays; Try again; View in Deliveries
  const w = world({ check: ['failed', 'failed'] }), c = await open(w); await checkout(c);
  c.act.pay({ p: 'upi' }); await c.act.place(); await flush();
  assert.match(words(c.payPanel()), /Order placed .*Your order is placed\. You can pay now or after delivery\. Try again View in Deliveries/);
  c.act.paynow(); c.act.paynow(); await flush();
  assert.equal(count(w, 'checkout'), 2, 'one more after Try again'); assert.equal(w.payments.size, 2, 'a new key after the server said it did not go through');
  c.act.payclose(); await flush();
  assert.match(words(c.donePage()), /Your order is placed\. You can pay now or after delivery\. Try again View in Deliveries$/);
  c.act.donego(); await flush(); assert.equal(c.S.tab, 'deliveries');
  assert.equal(w.orders.length, 1); assert.equal(w.orders[0].paid, 0);
  console.log('PASS payment closed: one order, still placed, Try again and View in Deliveries');
}
{ // the payment cannot start: the server's words, the same key on every try
  const w = world({ createError: "Couldn't start the payment. Please try again." }), c = await open(w); await checkout(c);
  c.act.pay({ p: 'upi' }); await c.act.place(); await flush();
  assert.match(words(c.payPanel()), PLACED); assert.match(words(c.payPanel()), /Couldn't start the payment/);
  c.act.payclose(); await flush(); c.act.payplaced({ o: 1 }); await flush();
  const keys = w.calls.filter(x => x[0] === '/pay/online').map(x => x[1].idempotency_key);
  assert.equal(keys.length, 2); assert.equal(keys[0], keys[1], 'closed and tried again: the same payment'); assert.equal(w.orders.length, 1);
  // what is owed could not be loaded
  const w2 = world({ duesFail: true }), c2 = await open(w2); await checkout(c2); c2.S.paySwitches = { online_enabled: true };
  c2.act.pay({ p: 'upi' }); await c2.act.place(); await flush();
  assert.equal(count(w2, '/pay/online'), 0); assert.match(words(c2.donePage()), PLACED);
  w2.duesFail = false; w2.check = ['succeeded']; c2.act.payplaced({ o: 1 }); await flush();
  assert.equal(w2.orders.length, 1); assert.equal(w2.orders[0].paid, 1);
  console.log('PASS payment could not start: the order stays placed, a retry uses the same key');
}
{ // still with the bank: asked again, never a second payment
  const w = world({ check: ['pending', 'pending', 'pending'] }), c = await open(w); await checkout(c);
  c.act.pay({ p: 'upi' }); await c.act.place(); await flush();
  assert.match(words(c.payPanel()), /Checking with your bank/);
  c.act.payclose(); await flush(); assert.match(words(c.donePage()), /Checking your payment View in Deliveries Check again$/);
  c.act.payplaced({ o: 1 }); await flush();
  assert.equal(w.payments.size, 1); assert.equal(count(w, 'checkout'), 1);
  console.log('PASS still with the bank: no second payment');
}
{ // the page is refreshed while the order is being sent, or Back is tapped: never a second order
  const w = world({ hang: true }), c = await open(w); await checkout(c);
  c.act.pay({ p: 'upi' }); c.act.place(); await flush(); assert.equal(w.orders.length, 1);
  w.hang = false; const c2 = await open(w); assert.deepEqual({ ...c2.S.cart }, { 1: 1 }, 'the cart is still there after the refresh');
  c2.openCheckout(); c2.act.pay({ p: 'upi' }); c2.checkoutPage(); w.check = ['failed']; await c2.act.place(); await flush();
  assert.equal(w.orders.length, 1, 'the server answers with the first order'); assert.equal(w.payments.size, 1);
  c2.act.payclose(); await flush(); await checkout(c2); await c2.act.place(); await flush();
  assert.equal(w.orders.length, 2, 'a new checkout is a new order');
  const w3 = world(), c3 = await open(w3); await checkout(c3);
  c3.act.pay({ p: 'upi' }); w3.check = ['failed']; const p = c3.act.place(); c3.nav.back(); await p; await flush();
  assert.equal(w3.orders.length, 1); assert.ok(w3.payments.size <= 1);
  console.log('PASS refresh or Back while ordering: one order');
}
{ // back from "Close and check payment" (a page load): the panel still says the order is placed
  const w = world({ checkout: () => new Promise(() => {}), check: ['failed'] }), c = await open(w); await checkout(c);
  c.act.pay({ p: 'upi' }); await Promise.race([c.act.place(), flush()]); const id = [...w.payments.values()][0].id;
  const c2 = await open(w, 'https://preview.example/?pay=' + id + '#checkout-closed'); await flush();
  assert.match(words(c2.payPanel()), PLACED); assert.equal(w.orders.length, 1); assert.equal(w.payments.size, 1);
  console.log('PASS back from Cashfree\'s page: the order is placed, Try again');
}
{ // Pay after delivery: the confirmation's two buttons
  const w = world(), c = await open(w); await checkout(c); await c.act.place(); await flush();
  assert.equal(count(w, '/pay/online'), 0); assert.match(words(c.donePage()), /Order confirmed .* View in Deliveries Pay now$/);
  w.check = ['failed']; c.act.payplaced({ o: 1 }); await flush(); assert.equal(count(w, 'checkout'), 1);
  const w2 = world({ online: false }), c2 = await open(w2); await checkout(c2); await c2.act.place(); await flush();
  assert.match(words(c2.donePage()), /View in Deliveries$/); assert.doesNotMatch(words(c2.donePage()), /Pay now/);
  assert.equal(c.payText({ status: 'placed', pay_method: 'cod' }), 'Pay after delivery'); assert.equal(c.payText({ status: 'delivered', pay_method: 'cod' }), 'Payment due');
  console.log('PASS order confirmed: View in Deliveries, then Pay now only when it is on');
}
for (const f of ['index.html', 'pay.js', 'wallet.js', 'data-supabase.js']) assert.doesNotMatch(read(f), /pay(ment due)? on delivery|Pay now or by UPI/i, f);
console.log('PASS wording: no "Pay on delivery" left in the app');
{ // signed out: the Android app opens at sign-in, the website at the products
  const c = await open(world({ signedIn: false, native: true }));
  assert.equal(c.S.loginOpen, true); assert.match(words(c.loginView()), /Look around first/);
  c.act.browse({}); await flush(); assert.equal(c.S.loginOpen, false); assert.equal(c.S.tab, 'shop');
  const site = await open(world({ signedIn: false })); assert.equal(site.S.loginOpen, false);
  const w = world({ native: true }), app = await open(w); assert.equal(app.S.loginOpen, false, 'signed in: straight to the products');
  w.signedIn = false; app.logout(); await flush(); assert.equal(app.S.loginOpen, true, 'after signing out');
  const web = await open(world()); web.logout(); await flush(); assert.equal(web.S.loginOpen, false);
  console.log('PASS sign-in first: only in the Android app, only while signed out');
}
process.exit(0);
