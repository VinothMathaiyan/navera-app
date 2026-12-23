// Paying for orders in the app: the rules (public/pay-rules.js), the data calls (public/data-supabase.js) and the Pay now
// flow, the bar and the panel (public/pay.js), with the app's globals, Supabase, the edge function and Cashfree stubbed. No network. Run: npm test
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

await import('./public/pay-rules.js');
await import('./public/deliveries.js');
const P = globalThis.NaveraPay;
const dues = (orders, extra = {}) => ({ direct_enabled: true, online_enabled: true, upi_id: 'test@upi', upi_name: 'NAVERA TEST', qr_path: '/upi-qr-test.png',
  due_total: orders.filter(o => o.is_due && !o.checking).reduce((t, o) => t + o.total, 0), orders, open_online: [], ...extra });
const o = (id, total, is_due, checking = false) => ({ id, ref: 'NAV-' + id, date: '2026-12-2' + id, status: is_due ? 'delivered' : 'confirmed', total, is_due, checking });

// ---- what is ticked, and the total ----
{
  const d = dues([o(1, 400, true), o(2, 165, true), o(3, 200, false), o(4, 300, true, true)]);
  assert.deepEqual(P.dueOrders(d).map(x => x.id), [1, 2], 'delivered and unpaid, not being checked');
  assert.deepEqual(P.earlyOrders(d).map(x => x.id), [3], 'upcoming: Not delivered yet');
  assert.deepEqual(P.checkingOrders(d).map(x => x.id), [4]);
  assert.deepEqual(P.initialTicks(d), [1, 2], 'every due order is ticked; early ones are not');
  assert.equal(P.total(d, P.initialTicks(d)), 565);
  assert.deepEqual(P.initialTicks(d, 3), [3], 'from one order: only that order, even an early one');
  assert.deepEqual(P.initialTicks(d, 2), [2]);
  assert.deepEqual(P.initialTicks(d, 4), [], 'an order being checked cannot be ticked, and never turns into other orders');
  assert.equal(P.total(d, [1, 2, 3]), 765, 'total equals the ticked orders');
  assert.equal(P.total(d, [1, 4]), 400, 'an order being checked never counts');
  assert.equal(P.total(d, []), 0);
  console.log('PASS ticks: due orders ticked, early optional, checking left out; total equals ticked orders');
}
// ---- Pay shows nowhere when neither way is on ----
{
  assert.equal(P.payOn(null), false);
  assert.equal(P.payOn(dues([], { direct_enabled: false, online_enabled: false })), false);
  assert.equal(P.payOn(dues([], { direct_enabled: true, online_enabled: false })), true);
  assert.equal(P.payOn(dues([], { direct_enabled: false, online_enabled: true })), true);
  console.log('PASS Pay only when a way to pay is switched on');
}
// ---- one idempotency key per attempt ----
{
  let n = 0; const key = () => 'k' + (++n);
  const a = P.attempt(null, [2, 1], key);
  assert.equal(a.key, 'k1');
  assert.equal(P.attempt(a, [1, 2], key), a, 'the same orders, in any order: the same key');
  a.status = 'pending';
  assert.equal(P.attempt(a, [1, 2], key).key, 'k1', 'still pending: the same key');
  a.status = 'succeeded';
  assert.equal(P.attempt(a, [1, 2], key).key, 'k1', 'already through: the same key, so the server answers with that payment');
  const b = P.attempt(a, [1], key);
  assert.equal(b.key, 'k2', 'the ticked orders changed: a new key');
  for (const st of ['failed', 'expired']) { b.status = st; const c = P.attempt(b, [1], key); assert.notEqual(c.key, b.key, st + ': a new key'); }
  console.log('PASS keys: same for the same orders; new after failed or expired, or when the ticked orders change');
}
// ---- what the customer reads after Pay now ----
{
  assert.equal(P.result('succeeded').text, 'Payment received. Thank you.');
  assert.equal(P.result('pending').text, "Checking with your bank. We'll update this shortly.");
  assert.equal(P.result('failed').text, "The payment didn't go through. No money was taken by us. You can try again.");
  assert.equal(P.result('expired').text, P.result('failed').text);
  assert.equal(P.result('review').text, "We've received your payment and are checking it. We'll message you if anything is needed.");
  assert.equal(P.result('succeeded', 165).kind, 'review', 'money that could not be put on an order: being checked');
  assert.equal(P.result('weird').kind, 'pending');
  assert.equal(P.claimWhatsApp(['NAV-1', 'NAV-2'], 565), "Hi Navera, I've paid ₹565 by UPI for orders NAV-1, NAV-2.");
  console.log('PASS result texts and the WhatsApp message');
}
// ---- an order being checked cannot be cancelled in the app ----
{
  const { canCancel } = globalThis.NaveraDeliveries;
  const base = { open: true, sub_id: null, cutoff: '2026-12-25T12:30:00Z', total: 165, paid: 0, paid_by: null };
  const now = Date.parse('2026-12-22T06:00:00Z');
  assert.equal(canCancel(base, now), true);
  assert.equal(canCancel({ ...base, checking: true }, now), false);
  console.log('PASS checking: no Cancel');
}

// ---- data calls: uuids for the server, numbers in the app; the amount never comes from the app ----
const dataSrc = fs.readFileSync(new URL('./public/data-supabase.js', import.meta.url), 'utf8');
function data(answers) {
  const calls = [];
  const sb = {
    rpc: async (fn, args) => { calls.push(['rpc', fn, args]); return { data: answers[fn], error: null }; },
    from: t => { calls.push(['from', t]); return { select: () => ({ limit: () => ({ maybeSingle: async () => ({ data: answers.settings, error: null }) }) }) }; },
    functions: { invoke: async (name, { body }) => { calls.push(['fn', name, body]); return { data: answers[name]?.(body), error: null }; } },
    auth: {},
  };
  const ctx = { console, Promise, Date, Math, Number, String, Object, JSON, Error, URLSearchParams, setTimeout, Array, crypto: { randomUUID: () => 'r' },
    localStorage: {}, window: { NAVERA_CONFIG: { DATA_SOURCE: 'supabase' }, supabase: { createClient: () => sb } } };
  vm.createContext(ctx);
  vm.runInContext(dataSrc, ctx);
  return { api: ctx.window.NaveraData.api, calls };
}
{
  const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222', PAYID = '33333333-3333-4333-8333-333333333333';
  const { api, calls } = data({
    app_dues: { direct_enabled: true, online_enabled: false, upi_id: 'x@y', upi_name: 'N', qr_path: '/q.png', due_total: '565',
      orders: [{ id: U1, reference: 'NAV-1', date: '2026-12-20', status: 'delivered', total: '400', is_due: true, checking: false },
        { id: U2, reference: 'NAV-2', date: '2026-12-26', status: 'confirmed', total: '165', is_due: false, checking: true }], open_online: [PAYID, 'not-a-uuid'] },
    app_claim_paid: { payment_id: PAYID, status: 'claimed', amount: '400' },
    'cashfree-order': b => b.action === 'create' ? { payment_id: PAYID, payment_session_id: 'sess', cf_env: 'sandbox', amount: 400 } : { status: 'succeeded', amount: 400, unapplied: 0 },
    settings: { pay_direct_enabled: true, pay_online_enabled: false, pay_upi_id: null },
  });
  const d = JSON.parse(JSON.stringify(await api('/dues')));
  assert.equal(d.due_total, 565);
  assert.deepEqual(d.orders.map(x => [x.ref, x.total, x.is_due, x.checking]), [['NAV-1', 400, true, false], ['NAV-2', 165, false, true]]);
  assert.deepEqual(d.open_online, [PAYID], 'only payment ids that look right');
  const [n1] = d.orders.map(x => x.id);
  const claim = await api('/pay/claim', 'POST', { order_ids: [n1], idempotency_key: 'key-12345' });
  assert.equal(claim.status, 'claimed');
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(c => c[1] === 'app_claim_paid')[2])), { p_order_ids: [U1], p_idempotency_key: 'key-12345' });
  await api('/pay/online', 'POST', { order_ids: [n1], idempotency_key: 'k2', return_url: 'https://naverafresh.in/?pay={order_id}', amount: 1 });
  const create = calls.find(c => c[0] === 'fn' && c[2].action === 'create')[2];
  assert.deepEqual(JSON.parse(JSON.stringify(create)), { action: 'create', order_ids: [U1], idempotency_key: 'k2', return_url: 'https://naverafresh.in/?pay={order_id}' }, 'no amount is ever sent');
  assert.equal(calls.find(c => c[0] === 'fn').at(1), 'cashfree-order');
  const chk = await api('/pay/online/check', 'POST', { payment_id: PAYID });
  assert.equal(chk.status, 'succeeded');
  await assert.rejects(api('/pay/online/check', 'POST', { payment_id: 'x' }), /Payment not found/);
  await assert.rejects(api('/pay/claim', 'POST', { order_ids: [999], idempotency_key: 'k' }), /choose an order/);
  assert.deepEqual(JSON.parse(JSON.stringify(await api('/pay/switches'))), { direct_enabled: false, online_enabled: false }, 'no UPI ID: the UPI ID way is off');
  console.log('PASS data: dues mapped, claim and Pay now send order uuids and a key only, check by payment id');
}

// ---- Pay now (pay.js): one create on a double tap, the server decides, keys follow the rules ----
const paySrc = ['cashfree-checkout.js', 'pay-rules.js', 'pay.js'].map(f => fs.readFileSync(new URL('./public/' + f, import.meta.url), 'utf8')).join('\n');
function payCtx({ check = [], create } = {}) {
  const calls = [], timers = [];
  const ctx = {
    console, Promise, Date, Math, Number, String, Object, JSON, Error, Set, URL, Array,
    crypto: { randomUUID: () => 'key-' + (calls.length + 1) },
    document: { hidden: false, addEventListener() {}, querySelector: () => null, createElement: () => ({ remove() {} }), body: { appendChild() {} } },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {},
    location: { origin: 'https://preview.example', href: 'https://preview.example/' },
    history: { state: null, replaceState(_, __, href) { ctx.location.href = new URL(href, ctx.location.href).href; } },
    ICO: { check: () => '', 'chevron-right': () => '', 'chevron-left': () => '' }, inr: n => '₹' + n, esc: s => String(s ?? ''), D: d => d, waLink: t => 'wa:' + t, topBtns: () => '',
    OFFLINE: 'offline', toast() {}, render() {}, navId: () => 'n1', topScreen: () => null, topLayer: () => ({ k: 'pay' }), triggerSel: () => null, SUPA: true,
    NAVERA_NATIVE: false, NAVERA_CONFIG: {}, NaveraData: {}, matchMedia: () => ({ matches: false }),
  };
  ctx.window = ctx; // as in a browser, window is the global object
  ctx.window.Cashfree = () => ({ checkout: async () => ({ paymentDetails: { paymentMessage: 'success' } }) }); // a hint only
  ctx.api = async (path, m, body) => {
    calls.push([path, body]);
    if (path === '/pay/online') { if (create instanceof Error) throw create; return create || { payment_id: 'p-' + body.idempotency_key, payment_session_id: 'sess', cf_env: 'sandbox', amount: 565 }; }
    if (path === '/pay/online/check') { const s = check.shift() ?? 'pending'; return { status: s, amount: 565, unapplied: 0 }; }
    throw new Error('unexpected ' + path);
  };
  ctx.refresh = async () => { calls.push(['refresh']); ctx.onRefresh?.(); };
  vm.createContext(ctx);
  vm.runInContext(paySrc + '\n;this.payActions = payActions; this.newPay = newPay; this.payPage = payPanel; this.payBar = payBar; this.paySeen = paySeen; this.payForget = payForget; this.renderPay = renderPay; this.resumeWebPay = resumeWebPay;', ctx);
  vm.runInContext(`S = { me: { id: 1 }, dues: ${JSON.stringify(dues([o(1, 400, true), o(2, 165, true), o(3, 200, false)]))}, pay: null, orders: [] }; nav = { tab(t, fn) { this.t = t; fn(); }, open(l) { this.l = l; newPay(l); }, back() { S.pay = null; } };`, ctx);
  return { ctx, calls, timers, A: ctx.payActions, S: () => vm.runInContext('S', ctx) };
}
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };
{
  const { ctx, calls, A, S } = payCtx({ check: ['succeeded'] });
  ctx.newPay({ id: 'a' });
  A.paynow(); A.paynow(); // double tap
  await flush();
  const creates = calls.filter(c => c[0] === '/pay/online');
  assert.equal(creates.length, 1, 'one create on a double tap');
  assert.deepEqual([...creates[0][1].order_ids], [1, 2]);
  assert.equal(creates[0][1].return_url, 'https://preview.example/?pay={order_id}');
  assert.equal(calls.filter(c => c[0] === '/pay/online/check').length, 1, 'Cashfree\'s own success is only a hint: the server is asked');
  assert.equal(S().pay.online.result.text, 'Payment received. Thank you.');
  assert.ok(calls.some(c => c[0] === 'refresh'), 'the orders refresh after it went through');
  assert.match(ctx.payPage(), /Payment received\. Thank you\./);
  console.log('PASS Pay now: one create on a double tap, the server check decides, orders refresh');
}
{
  const { ctx, calls, A, S } = payCtx({ check: ['failed', 'pending'] });
  ctx.newPay({ id: 'b' });
  A.paynow(); await flush();
  assert.equal(S().pay.online.result.kind, 'failed');
  assert.match(ctx.payPage(), /didn't go through\. No money was taken by us\. You can try again\./);
  A.paynow(); await flush();
  const keys = calls.filter(c => c[0] === '/pay/online').map(c => c[1].idempotency_key);
  assert.equal(keys.length, 2); assert.notEqual(keys[0], keys[1], 'a new key after a failed payment');
  assert.equal(S().pay.online.result.kind, 'pending');
  assert.match(ctx.payPage(), /Checking with your bank/);
  console.log('PASS failed: try again with a new key; pending: checking text and Check again');
}
{
  const { ctx, calls, A, S } = payCtx({ check: ['pending', 'pending'] });
  ctx.newPay({ id: 'c' });
  A.paynow(); await flush();
  assert.equal(S().pay.online.result.kind, 'pending');
  A.paynow(); await flush(); // the same orders, still with the bank: asked again, never a second payment
  assert.equal(calls.filter(c => c[0] === '/pay/online').length, 1);
  S().pay.ticks = [3]; A.paynow(); await flush();
  const keys = calls.filter(c => c[0] === '/pay/online').map(c => c[1].idempotency_key);
  assert.equal(keys.length, 2); assert.notEqual(keys[0], keys[1], 'other orders: a new key');
  console.log('PASS still with the bank: no second payment; other orders get a new key');
}
{
  const { ctx, calls, A, S } = payCtx({ create: Object.assign(new Error('One of these orders is already paid or has changed. Please check and try again.'), { status: 400 }) });
  ctx.newPay({ id: 'd' });
  A.paynow(); await flush();
  assert.equal(S().pay.online.error, 'One of these orders is already paid or has changed. Please check and try again.', "the server's own words");
  assert.ok(calls.some(c => c[0] === 'refresh'));
  console.log('PASS a refused payment shows the server message and refreshes');
}
{ // "didn't go through", then the bank's money arrives: quiet re-checks change the message to what the server says
  const { ctx, calls, timers, A, S } = payCtx({ check: ['failed', 'failed', 'succeeded'] });
  ctx.newPay({ id: 'g' });
  A.paynow(); await flush();
  assert.equal(S().pay.online.result.kind, 'failed');
  let late = timers.filter(t => t.fn && t.ms === 20000);
  assert.equal(late.length, 1, 'a quiet re-check is planned');
  late.at(-1).fn(); await flush();
  assert.equal(S().pay.online.result.kind, 'failed', 'still failed: nothing changes on screen');
  late = timers.filter(t => t.ms === 20000);
  assert.equal(late.length, 2, 'and another is planned');
  late.at(-1).fn(); await flush();
  assert.equal(S().pay.online.result.text, 'Payment received. Thank you.');
  assert.equal(calls.filter(c => c[0] === '/pay/online/check').length, 3);
  console.log("PASS a late success after \"didn't go through\" is shown");
}
{ // back from Cashfree's page: ?pay= comes off, other values and the fragment stay, then the server is asked
  const { ctx, calls, timers, S } = payCtx({ check: ['review'] });
  const id = 'deed0000-1234-4000-8123-123456789abc';
  ctx.location.href = 'https://preview.example/?ref=AB12&pay=' + id + '#top';
  assert.equal(ctx.resumeWebPay(), id);
  assert.equal(ctx.location.href, 'https://preview.example/?ref=AB12#top');
  const nav = vm.runInContext('nav', ctx);
  assert.equal(nav.t, 'deliveries'); assert.equal(nav.l.ret, id);
  vm.runInContext(`payNoteOpen('${id}', [2])`, ctx); // noted before leaving for Cashfree's page
  ctx.newPay(nav.l); timers.at(-1).fn(); await flush(); // the check runs once the screen is drawn
  assert.deepEqual([...S().pay.ticks], [2], 'the orders that payment was for are ticked again');
  assert.deepEqual(JSON.parse(JSON.stringify(calls.filter(c => c[0] === '/pay/online/check').map(c => c[1]))), [{ payment_id: id }]);
  assert.equal(S().pay.online.result.kind, 'review');
  ctx.location.href = 'https://preview.example/?pay=' + id + '#checkout-closed';
  ctx.resumeWebPay();
  assert.equal(ctx.location.href, 'https://preview.example/', 'our own #checkout-closed marker comes off');
  console.log('PASS web return: ?pay= removed, other query and fragment kept, result from the server');
}
// ---- the Pay bar: one state at a time, the first that applies ----
{
  const now = 1e12, d2 = dues([o(1, 400, true), o(2, 165, true), o(3, 200, false)]);
  const bar = (d, x = {}) => P.barState({ dues: d, me: 7, now, ...x });
  const note = P.copiedNote(7, d2, [2, 1], now - 1000);
  assert.deepEqual(bar(d2), { kind: 'due', amount: 565, count: 2, checking: 0 }, 'to pay');
  assert.equal(bar(d2, { copied: note }).kind, 'didpay', 'copied for exactly these orders');
  assert.equal(bar(d2, { copied: note, received: true }).kind, 'didpay', 'did you pay comes before received');
  assert.equal(bar(d2, { copied: { ...note, me: 8 } }).kind, 'due', 'another customer');
  assert.equal(bar(d2, { copied: { ...note, at: now - P.COPIED_MS } }).kind, 'due', '24 hours later');
  assert.equal(bar(d2, { copied: { ...note, at: now - P.COPIED_MS + 1 } }).kind, 'didpay', 'just under 24 hours');
  assert.equal(bar(d2, { copied: P.copiedNote(7, d2, [1], now) }).kind, 'due', 'copied for one of the two only');
  assert.equal(bar(dues([o(1, 400, true), o(2, 200, true)]), { copied: note }).kind, 'due', 'an amount changed');
  assert.equal(bar(dues([o(1, 400, true), o(2, 165, true), o(5, 10, true)]), { copied: note }).kind, 'due', 'one more order is due');
  assert.equal(bar(d2, { copied: note, pending: true }).kind, 'due', 'Pay now still with the bank: "I\'ve paid" is not offered');
  assert.equal(bar({ ...d2, direct_enabled: false }, { copied: note }).kind, 'due', 'UPI ID switched off');
  assert.deepEqual(bar(dues([o(1, 400, true), o(2, 165, true, true)])), { kind: 'due', amount: 400, count: 1, checking: 165 }, 'some due, some being checked');
  assert.deepEqual(bar(dues([o(1, 400, true, true), o(2, 165, true, true)]), { received: true }), { kind: 'checking', amount: 565 }, 'checking comes before received');
  assert.deepEqual(bar(dues([]), { received: true }), { kind: 'received' });
  assert.equal(bar(dues([])), null);
  assert.equal(bar(dues([o(3, 200, false), o(4, 100, false, true)])), null, 'upcoming orders never make the bar appear, checked or not');
  assert.equal(bar({ ...d2, direct_enabled: false, online_enabled: false }), null, 'both ways off');
  assert.equal(bar(null), null);
  console.log('PASS bar: every state, their order, mixed cases');
}
{ // hearing about a confirmed payment
  const w = (watch, orders, d, pend) => P.settleWatch(watch, orders, d, pend), open = dues([o(1, 400, true, true)]);
  assert.deepEqual(w([], [{ id: 1, paid: 0 }], open), { received: false, watch: [1] }, 'being checked: watched');
  assert.deepEqual(w([1], [{ id: 1, paid: 1 }], dues([])), { received: true, watch: [] });
  assert.deepEqual(w([1], [{ id: 1, paid: 0 }], dues([o(1, 400, true)])), { received: false, watch: [] }, 'not found: forgotten, due again');
  assert.deepEqual(w([], [{ id: 9, paid: 1 }], dues([])), { received: false, watch: [] }, 'paid in cash at the door: nothing to announce');
  assert.deepEqual(w([], [{ id: 1, paid: 0 }], dues([o(1, 400, true)]), [1]), { received: false, watch: [1] }, 'Pay now with the bank: watched');
  console.log('PASS received: only a payment this phone was waiting for');
}
const useDues = (ctx, d) => { ctx.D = JSON.stringify(d); vm.runInContext('S.dues = JSON.parse(D)', ctx); };
{ // remembering and forgetting "copied", and the received message showing once
  const { ctx, A, S } = payCtx();
  const store = {}; ctx.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: k => { delete store[k]; } };
  ctx.navigator = { clipboard: { writeText: async t => { ctx.clip = t; } } };
  assert.match(ctx.payBar(), /₹565 to pay/);
  A.openpay({}); await flush();
  await A.paycopy({ w: 'id' });
  assert.equal(ctx.clip, 'test@upi');
  assert.equal(S().pay.step, 2); assert.match(ctx.payPage(), /UPI ID copied/); assert.match(ctx.payPage(), /I've paid ₹565/);
  S().pay = null; ctx.paySeen();
  assert.match(ctx.payBar(), /Did you pay ₹565\?/, 'closed and opened again');
  ctx.newPay({ id: 'z' }); assert.equal(S().pay.step, 2, 'the panel opens at step 2'); S().pay = null;
  ctx.payForget(); assert.match(ctx.payBar(), /₹565 to pay/, 'signed out: forgotten'); assert.deepEqual(store, {});
  A.openpay({}); A.payqr(); assert.match(ctx.payPage(), /Scan to pay/); S().pay = null;
  assert.match(ctx.payBar(), /Did you pay/, 'opened the QR');
  useDues(ctx, dues([o(1, 400, true)])); ctx.paySeen();
  assert.equal(store.nv_pay_copied, undefined, 'the orders changed: forgotten');
  // being checked, then confirmed: said once
  useDues(ctx, dues([o(1, 400, true, true)])); ctx.paySeen(); assert.match(ctx.payBar(), /Checking your payment · ₹400/);
  useDues(ctx, dues([])); S().orders = [{ id: 1, paid: 1, status: 'delivered' }]; ctx.paySeen();
  assert.match(ctx.payBar(), /Payment received\. Thank you\./);
  assert.equal(store.nv_pay_received, undefined, 'seen: a new start does not say it again');
  A.payseen(); ctx.paySeen(); assert.equal(ctx.payBar(), '');
  // a browser without storage
  const b = payCtx(); Object.defineProperty(b.ctx, 'localStorage', { get() { throw new Error('denied'); } });
  b.ctx.navigator = ctx.navigator; b.A.openpay({}); await b.A.paycopy({ w: 'amount' });
  assert.equal(ctx.clip, '565'); assert.match(b.ctx.payBar(), /Did you pay ₹565\?/, 'no storage: still works until the page closes');
  console.log('PASS copied: remembered for these orders, forgotten on sign-out or a change; received shows once');
}
{ // default ticks, and copying that fails
  const { ctx, A, S } = payCtx();
  A.openpay({}); assert.deepEqual([...S().pay.ticks], [1, 2], 'from the bar: everything due');
  S().pay = null; A.openpay({ o: '2' }); await flush(); assert.deepEqual([...S().pay.ticks], [2], 'from one order: only that one');
  assert.match(ctx.payPage(), /<strong>₹165<\/strong>/);
  ctx.document.createElement = () => ({ style: {}, setAttribute() {}, select() {}, remove() {} }); ctx.document.execCommand = () => false;
  await A.paycopy({ w: 'id' });
  assert.match(ctx.payPage(), /Press and hold to copy/); assert.match(ctx.payPage(), /I've paid ₹165/);
  S().pay = null; A.openpay({ o: '3' }); await flush(); assert.deepEqual([...S().pay.ticks], [3], 'an upcoming order on its own');
  useDues(ctx, dues([o(1, 400, true)])); await vm.runInContext('payReload(S.pay)', ctx);
  assert.deepEqual([...S().pay.ticks], [], 'paid meanwhile: never swapped for other orders');
  console.log('PASS default ticks from the bar and from one order; a failed copy shows the UPI ID');
}
{ // "I've paid": sent at once, once, without a name; it never says paid
  const { ctx, calls, A, S } = payCtx();
  ctx.api = async (path, m, body) => { calls.push([path, body]); return { payment_id: 'x', status: 'claimed', amount: 565 }; };
  ctx.newPay({ id: 'e' });
  A.payclaim(); A.payclaim(); await flush(); A.payclaim(); await flush();
  const sent = calls.filter(c => c[0] === '/pay/claim');
  assert.equal(sent.length, 1);
  assert.deepEqual([...sent[0][1].order_ids], [1, 2]); assert.deepEqual(Object.keys(sent[0][1]).sort(), ['idempotency_key', 'order_ids']);
  const html = ctx.payPage();
  assert.match(html, /Thank you\. We'll check and mark it as paid\./);
  assert.match(html, /Tell us on WhatsApp too/);
  assert.doesNotMatch(html, /Payment received|payer|<input/);
  // refused: the server's words, still on step 2; the same key again, even after closing the panel
  const b = payCtx(); b.ctx.api = async (path, m, body) => { b.calls.push([path, body]); throw new Error('Too many tries today. Please WhatsApp us.'); };
  b.ctx.newPay({ id: 'f' }); Object.assign(b.S().pay, { step: 2, via: 'id' });
  b.A.payclaim(); await flush();
  assert.equal(b.S().pay.step, 2); assert.match(b.ctx.payPage(), /Too many tries today\. Please WhatsApp us\./); assert.match(b.ctx.payPage(), /I've paid ₹565/);
  b.S().pay = null; b.A.paybarclaim(); await flush();
  const keys = b.calls.filter(c => c[0] === '/pay/claim').map(c => c[1].idempotency_key);
  assert.equal(keys.length, 2); assert.equal(keys[0], keys[1]);
  console.log("PASS I've paid: one claim on a double tap, no name, server's words on failure, same key on a retry");
}
{ // Pay now open or with the bank: "I've paid" is not offered, and not sent
  const { ctx, calls, timers, A, S } = payCtx({ check: ['pending', 'pending', 'pending'] });
  ctx.newPay({ id: 'h' });
  A.paynow(); await flush();
  assert.doesNotMatch(ctx.payPage(), /I've paid|Copy UPI ID|Pay now/);
  S().pay = null; assert.match(ctx.payBar(), /₹565 to pay/);
  A.openpay({ o: '1' }); assert.match(ctx.payPage(), /Checking your payment/, 'opened again: the same payment is asked about');
  A.payclaim(); timers.filter(t => t.ms === 0).at(-1).fn(); await flush();
  assert.equal(calls.filter(c => c[0] === '/pay/claim').length, 0);
  assert.match(ctx.payPage(), /Checking with your bank/);
  S().pay = null; A.openpay({ o: '3' }); assert.match(ctx.payPage(), /Copy UPI ID/, 'other orders can still be paid');
  console.log("PASS Pay now pending: no I've paid for the same orders");
}
{ // the panel itself: the ways that are on, and no links that open a UPI app directly
  const { ctx, S } = payCtx();
  ctx.newPay({ id: 'f' });
  const html = ctx.payPage();
  assert.match(html, /<strong>₹565<\/strong>/); assert.match(html, /2 orders/); assert.match(html, /data-a="paychange"/);
  assert.match(html, /pay-main" data-a="paycopy"/); assert.match(html, /outline" data-a="paynow"/);
  assert.match(html, /Opens your UPI app\. Marked paid by itself\./);
  S().pay.change = true; assert.match(ctx.payPage(), /To pay[\s\S]*Not delivered yet/); S().pay.change = false;
  assert.doesNotMatch(html, /upi:\/\/|intent:|gpay:|phonepe:|paytmmp:/);
  S().dues.direct_enabled = false; assert.match(ctx.payPage(), /pay-main" data-a="paynow"/); assert.doesNotMatch(ctx.payPage(), /Copy UPI ID|QR/);
  S().dues.direct_enabled = true; S().dues.online_enabled = false; assert.doesNotMatch(ctx.payPage(), /paynow/);
  console.log('PASS panel: only the ways that are on, Pay now is the main button when alone, no direct UPI app links');
}

// ---- the wallet stays as it was: hidden by the same switch, its code still in place ----
{
  const html = fs.readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
  const wallet = fs.readFileSync(new URL('./public/wallet.js', import.meta.url), 'utf8');
  assert.match(html, /const walletOn = \(\) => S\.cat\?\.wallet\?\.enabled !== false;/);
  for (const k of ['walletAdd', 'walletContinue', 'walletCheck', 'walletClose', 'walletAgain', 'walletResume', 'walletInlineClose', 'walletMore'])
    assert.match(wallet, new RegExp(`\\b${k}\\(`), k);
  assert.match(wallet, /'\/wallet\/cashfree'/);
  console.log('PASS wallet: same on/off switch, its code still in place');
}
