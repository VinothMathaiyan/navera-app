// Paying for orders in the app: the rules (public/pay-rules.js), the data calls (public/data-supabase.js) and the Pay now
// flow (public/pay.js), with the app's globals, Supabase, the edge function and Cashfree stubbed. No network. Run: npm test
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
  assert.deepEqual(P.earlyOrders(d).map(x => x.id), [3], 'upcoming: Pay early (optional)');
  assert.deepEqual(P.checkingOrders(d).map(x => x.id), [4]);
  assert.deepEqual(P.initialTicks(d), [1, 2], 'every due order is ticked; early ones are not');
  assert.equal(P.forText(d, P.initialTicks(d)), '₹565 for 2 orders');
  assert.deepEqual(P.initialTicks(d, 3), [3], 'from one order: only that order, even an early one');
  assert.deepEqual(P.initialTicks(d, 2), [2]);
  assert.deepEqual(P.initialTicks(d, 4), [1, 2], 'an order being checked cannot be ticked');
  assert.equal(P.total(d, [1, 2, 3]), 765, 'total equals the ticked orders');
  assert.equal(P.total(d, [1, 4]), 400, 'an order being checked never counts');
  assert.equal(P.forText(d, [3]), '₹200 for 1 order');
  assert.equal(P.total(d, []), 0);
  assert.equal(P.dueText(d), '₹565 to pay for 2 orders', 'Deliveries: due_total leaves out orders being checked');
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
  assert.equal(P.claimAsk(565, 'NAVERA'), 'Did you pay ₹565 to NAVERA?');
  assert.deepEqual(P.claimSteps(565), ['Copy our UPI ID.', 'Open Google Pay, PhonePe or any UPI app and pay ₹565.', "Come back and tap I've paid."]);
  assert.equal(P.claimWhatsApp(['NAV-1', 'NAV-2'], 565), "Hi Navera, I've paid ₹565 by UPI for orders NAV-1, NAV-2.");
  assert.equal(P.payerName('  ' + 'x'.repeat(80)).length, 60, 'name on the UPI account: at most 60 characters');
  console.log('PASS result texts, the confirm question, the steps and the WhatsApp message');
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
  const claim = await api('/pay/claim', 'POST', { order_ids: [n1], idempotency_key: 'key-12345', payer_name: '  Ravi K  ' });
  assert.equal(claim.status, 'claimed');
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(c => c[1] === 'app_claim_paid')[2])), { p_order_ids: [U1], p_idempotency_key: 'key-12345', p_payer_name: 'Ravi K' });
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
    ICO: { 'chevron-right': () => '', 'chevron-left': () => '' }, inr: n => '₹' + n, esc: s => String(s ?? ''), D: d => d, waLink: t => 'wa:' + t, topBtns: () => '',
    OFFLINE: 'offline', toast() {}, render() {}, navId: () => 'n1', topScreen: () => ({ k: 'pay' }),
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
  ctx.refresh = async () => { calls.push(['refresh']); };
  vm.createContext(ctx);
  vm.runInContext(paySrc + '\n;this.payActions = payActions; this.newPay = newPay; this.payPage = payPage; this.resumeWebPay = resumeWebPay;', ctx);
  vm.runInContext(`S = { me: { id: 1 }, dues: ${JSON.stringify(dues([o(1, 400, true), o(2, 165, true), o(3, 200, false)]))}, pay: null }; nav = { tab(t, fn) { this.t = t; fn(); }, open(l) { this.l = l; } };`, ctx);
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
  A.paynow(); await flush(); // the same orders, still pending: the same key, so no second payment
  const keys = calls.filter(c => c[0] === '/pay/online').map(c => c[1].idempotency_key);
  assert.equal(keys[0], keys[1]);
  S().pay.ticks = [1]; A.paynow(); await flush();
  const k3 = calls.filter(c => c[0] === '/pay/online').map(c => c[1].idempotency_key)[2];
  assert.notEqual(k3, keys[0], 'the ticked orders changed: a new key');
  console.log('PASS same orders keep their key; changed orders get a new one');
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
  ctx.sessionStorage = { ['nv_pay_' + id]: '[2]' }; // noted before leaving for Cashfree's page
  ctx.newPay(nav.l); timers.at(-1).fn(); await flush(); // the check runs once the screen is drawn
  assert.deepEqual([...S().pay.ticks], [2], 'the orders that payment was for are ticked again');
  assert.deepEqual(JSON.parse(JSON.stringify(calls.filter(c => c[0] === '/pay/online/check').map(c => c[1]))), [{ payment_id: id }]);
  assert.equal(S().pay.online.result.kind, 'review');
  ctx.location.href = 'https://preview.example/?pay=' + id + '#checkout-closed';
  ctx.resumeWebPay();
  assert.equal(ctx.location.href, 'https://preview.example/', 'our own #checkout-closed marker comes off');
  console.log('PASS web return: ?pay= removed, other query and fragment kept, result from the server');
}
{ // "I've paid": a claim never says paid
  const { ctx, calls, A, S } = payCtx();
  ctx.api = async (path, m, body) => { calls.push([path, body]); return { payment_id: 'x', status: 'claimed', amount: 565 }; };
  ctx.newPay({ id: 'e' });
  A.payclaim();
  assert.match(vm.runInContext('payClaimDialog()', ctx), /Did you pay ₹565 to NAVERA TEST\?/);
  S().pay.claim.name = 'Ravi';
  await A.payclaimsend(); await A.payclaimsend();
  const sent = calls.filter(c => c[0] === '/pay/claim');
  assert.equal(sent.length, 1);
  assert.deepEqual([...sent[0][1].order_ids], [1, 2]); assert.equal(sent[0][1].payer_name, 'Ravi');
  const html = vm.runInContext('payClaimDialog()', ctx);
  assert.match(html, /Thank you\. We'll check and mark it as paid\./);
  assert.match(html, /Tell us on WhatsApp too/);
  assert.doesNotMatch(html, /Paid\b|marked paid by itself/);
  console.log("PASS I've paid: one claim, thank-you text, WhatsApp too, never says paid");
}
{ // the page itself: no links that open a UPI app directly
  const { ctx } = payCtx();
  ctx.newPay({ id: 'f' });
  const html = ctx.payPage();
  assert.match(html, /₹565<\/strong> for 2 orders/);
  assert.match(html, /Pay early \(optional\)/);
  assert.match(html, /I've paid ₹565/);
  assert.match(html, /Pay ₹565 now/);
  assert.match(html, /Opens your UPI app\. Your order is marked paid by itself\./);
  assert.doesNotMatch(html, /upi:\/\/|intent:|gpay:|phonepe:|paytmmp:/);
  console.log('PASS Pay screen: total, early orders, both ways, no direct UPI app links');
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
