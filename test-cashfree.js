// Add money by UPI through Cashfree: public/wallet.js's flow and public/data-supabase.js's calls, with the app's globals,
// Supabase, the edge function and the Capacitor plugin stubbed. No network, no Supabase DEV.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

// public/cashfree-checkout.js (opening Cashfree, shared with Pay now) runs first, as index.html loads it
const src = fs.readFileSync(new URL('./public/cashfree-checkout.js', import.meta.url), 'utf8') + '\n' + fs.readFileSync(new URL('./public/wallet.js', import.meta.url), 'utf8');
const dataSrc = fs.readFileSync(new URL('./public/data-supabase.js', import.meta.url), 'utf8');
function setup({ check = [], create, sdkResult = Promise.resolve({ orderID: 'u1' }), native = true }) {
  const calls = [], listeners = {}, timers = [];
  const ctx = {
    console, Promise, Date, Math, Number, String, Object, JSON, Error, Set, URL,
    crypto: { randomUUID: () => 'k-' + Math.random() },
    document: { hidden: false, addEventListener: (t, fn) => { listeners[t] = fn; }, getElementById: () => null, querySelectorAll: () => [], querySelector: () => null },
    addEventListener: () => {},
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: id => { if (timers[id - 1]) timers[id - 1].fn = null; },
    ICO: {}, inr: n => '₹' + n, esc: s => String(s), renders: 0,
    waLink: t => 'https://wa.me/916385911104' + (t ? '?text=' + encodeURIComponent(t) : ''),
    NAV: { busy: false }, nav: { open() {}, back(t) { t?.(); } }, layerOf: () => null, topLayer: () => null, topScreen: () => null,
    walletToppedUp() {}, closeFlow() {},
    window: { NAVERA_CONFIG: { CASHFREE_CHECKOUT: 'web' }, NAVERA_NATIVE: native, // public/platform.js
      Capacitor: native ? { isNativePlatform: () => true, isPluginAvailable: () => true,
      Plugins: { CFPaymentGateway: { doWebCheckoutPayment: a => { calls.push(['sdk', a]); return sdkResult; }, doUPIPayment: a => { calls.push(['upi', a]); return sdkResult; } } } } : undefined },
  };
  ctx.render = () => { ctx.renders++; };
  ctx.api = async (path, m, body) => {
    calls.push([path, body]);
    if (path === '/wallet/cashfree') { if (create instanceof Error) throw create; return create || { id: 7, order_id: 'u1', amount: 500, status: 'pending', payment_session_id: 'sess', cf_env: 'sandbox' }; }
    if (/\/check$/.test(path)) { const s = check.shift() ?? 'pending'; if (s instanceof Error) throw s; return { status: s, amount: 500 }; }
    if (path === '/wallet/summary') return { balance: 500, available: 500, reserved: 0, is_low: false, settings: { min: 100, max: 5000, recommended: 500 }, provider: 'cashfree' };
    if (path.startsWith('/wallet/history')) return { entries: [], has_transactions: true, next: null };
    throw new Error('unexpected ' + path);
  };
  vm.createContext(ctx);
  vm.runInContext(src + '\n;this.walletActions = walletActions; this.walletDialog = walletDialog;', ctx);
  ctx.S = { sub: 'wallet', tab: 'wallet', me: {}, wallet: null };
  const w = ctx.S.wallet = { mode: 'wallet', summary: { provider: 'cashfree', test_mode: true, settings: { enabled: true, min: 100, max: 5000 } }, entries: [], amount: '500' };
  vm.runInContext('S = this.S', ctx); // wallet.js reads the global S
  return { ctx, w, calls, timers, listeners, A: ctx.walletActions };
}
const tick = () => new Promise(r => setTimeout(r, 0));
const flush = async () => { for (let i = 0; i < 10; i++) await tick(); };
const html = (ctx, w) => ctx.walletDialog(w.flow, false);

// 1. success: create -> web checkout with SANDBOX -> check succeeded -> "added" text
{
  const { ctx, w, calls, A } = setup({ check: ['succeeded'] });
  w.flow = { stage: 'confirm', amount: 500, key: 'key-1' };
  A.walletContinue(); A.walletContinue(); // double tap: one create only
  await flush();
  assert.equal(calls.filter(c => c[0] === '/wallet/cashfree').length, 1);
  assert.equal(JSON.stringify(calls.find(c => c[0] === '/wallet/cashfree')[1]), JSON.stringify({ amount: 500, idempotency_key: 'key-1' }));
  const sdk = calls.find(c => c[0] === 'sdk')[1];
  assert.equal(JSON.stringify(sdk.session), JSON.stringify({ payment_session_id: 'sess', orderID: 'u1', environment: 'SANDBOX' }));
  assert.equal(w.flow.stage, 'succeeded');
  assert.match(html(ctx, w), /₹500 added to your wallet ✓/);
  assert.equal(calls.filter(c => /check$/.test(c[0])).length, 1);
  console.log('PASS success, one create on double tap, SANDBOX session, added only after check');
}
// 2. pending: message + Check again; auto-check every 5 s for up to 1 minute, then stops
{
  const { ctx, w, calls, timers, A } = setup({ check: Array(30).fill('pending') });
  w.flow = { stage: 'confirm', amount: 500, key: 'k2' };
  A.walletContinue(); await flush();
  assert.equal(w.flow.stage, 'pending');
  assert.match(html(ctx, w), /We're checking your ₹500 payment. If money was taken, please don't pay again — it will show here shortly./);
  assert.match(html(ctx, w), /Check again/);
  assert.doesNotMatch(html(ctx, w), /added/);
  // run the scheduled 5 s checks; pretend 5 s pass between each
  const t0 = Date.now(); let fake = t0; const realNow = Date.now; Date.now = () => fake;
  for (let i = 0; i < 20; i++) { const t = timers.filter(t => t.fn).pop(); if (!t) break; assert.equal(t.ms, 5000); t.fn(); t.fn = null; fake += 5000; await flush(); }
  Date.now = realNow;
  const checks = calls.filter(c => /check$/.test(c[0])).length;
  assert.ok(checks >= 12 && checks <= 13, 'about 12 auto-checks in a minute, got ' + checks);
  assert.equal(timers.filter(t => t.fn).length, 0, 'stops after a minute');
  console.log('PASS pending text, Check again, 5 s auto-check stops after 1 minute (' + checks + ' checks)');
}
// 3. failed / expired: text + Try again with a new key
for (const st of ['failed', 'expired']) {
  const { ctx, w, A } = setup({ check: [st] });
  w.flow = { stage: 'confirm', amount: 500, key: 'k3' };
  A.walletContinue(); await flush();
  assert.equal(w.flow.stage, 'failed');
  assert.match(html(ctx, w), /Payment didn't go through. If money was taken from your bank, it will be added to your wallet automatically./);
  assert.match(html(ctx, w), /Try again/); assert.doesNotMatch(html(ctx, w), /added to your wallet ✓/);
  A.walletAgain();
  assert.equal(w.flow.stage, 'confirm'); assert.notEqual(w.flow.key, 'k3');
}
console.log('PASS failed and expired: "if money was taken" text, Try again makes a new key');
// 4. server error on create: message + pay after delivery, no checkout
{
  const { ctx, w, calls, A } = setup({ create: Object.assign(new Error('Online top-up is not set up yet.'), { status: 503 }) });
  w.flow = { stage: 'confirm', amount: 500, key: 'k4' };
  A.walletContinue(); await flush();
  assert.equal(w.flow.stage, 'unavailable');
  assert.match(html(ctx, w), /Online top-up is not set up yet\./);
  assert.match(html(ctx, w), /pay after delivery/);
  assert.equal(calls.filter(c => c[0] === 'sdk').length, 0);
  console.log('PASS server error shows its message and the pay-on-delivery fallback');
}
// 5. back to the foreground before the plugin answers: checked once, not twice
{
  let resolve; const { w, calls, listeners, A } = setup({ check: ['succeeded'], sdkResult: new Promise(r => { resolve = r; }) });
  w.flow = { stage: 'confirm', amount: 500, key: 'k5' };
  A.walletContinue(); await flush();
  assert.equal(w.flow.stage, 'checkout'); assert.equal(w.flow.busy, true);
  listeners.visibilitychange(); await flush();
  resolve({ orderID: 'u1' }); await flush();
  assert.equal(calls.filter(c => /check$/.test(c[0])).length, 1);
  assert.equal(w.flow.stage, 'succeeded');
  console.log('PASS foreground return checks once; Pay stays disabled while checkout is open');
}
// 6. Browser checkout results are hints only. Server status controls the wallet.
for (const status of ['succeeded', 'failed', 'review', 'pending']) {
  const { ctx, w, calls, A, timers } = setup({ native: false, check: [status] });
  ctx.location = { origin: 'https://preview.example' };
  let options, mode;
  ctx.document.createElement = () => ({ remove() {} });
  ctx.document.body = { appendChild() {} };
  ctx.window.Cashfree = config => ({ checkout: async o => {
    mode = config.mode; options = o;
    return status === 'pending' ? { error: { message: 'closed' } } : { paymentDetails: {} };
  } });
  w.flow = { stage: 'confirm', amount: 500, key: 'k6' };
  await A.walletContinue();
  assert.equal(mode, 'sandbox');
  assert.equal(options.redirectTarget, '_modal');
  assert.equal(options.paymentSessionId, 'sess');
  assert.equal(calls[0][1].return_url, 'https://preview.example/?topup={order_id}');
  assert.equal(w.flow.stage, status);
  if (status === 'pending') {
    assert.match(html(ctx,w), /Payment not completed/);
    assert.ok(timers.some(t => t.ms === 5000));
  }
}
// 7. CASHFREE_CHECKOUT 'upi' uses the SDK's UPI intent screen
{
  const { ctx, calls, w, A } = setup({ check: ['succeeded'] });
  ctx.window.NAVERA_CONFIG.CASHFREE_CHECKOUT = 'upi';
  w.flow = { stage: 'confirm', amount: 500, key: 'k7' };
  A.walletContinue(); await flush();
  assert.equal(calls.filter(c => c[0] === 'upi').length, 1);
  console.log('PASS UPI intent switch');
}

// 8. a pending row: a Cashfree one is checked with the server; a test one opens the test sheet
{
  const { w, calls, A } = setup({ check: ['succeeded'] });
  w.entries = [{ topup_id: 3, status: 'pending', amount: 200, provider: 'cashfree' }, { topup_id: 4, status: 'pending', amount: 300, provider: 'test' }];
  A.walletResume({ id: '3' }); await flush();
  assert.equal(calls.filter(c => c[0] === '/wallet/cashfree/3/check').length, 1);
  assert.equal(w.flow.stage, 'succeeded');
  w.flow = null; w.entries = [{ topup_id: 4, status: 'pending', amount: 300, provider: 'test' }]; // the success refreshed the list
  A.walletResume({ id: '4' });
  assert.equal(w.flow.stage, 'provider'); assert.equal(calls.filter(c => /\/4\/check$/.test(c[0])).length, 0);
  console.log('PASS pending rows: Cashfree ones are checked, test ones keep the test sheet');
}

// 13. review (paid, amount not as expected, never credited): final message + WhatsApp us; no more checks
{
  const { ctx, w, calls, timers, listeners, A } = setup({ check: ['review', 'succeeded'] });
  w.flow = { stage: 'confirm', amount: 500, key: 'k13' };
  A.walletContinue(); await flush();
  assert.equal(w.flow.stage, 'review');
  const h = html(ctx, w);
  assert.match(h, /We're checking this payment with the bank. We'll WhatsApp you shortly./);
  assert.match(h, /href="https:\/\/wa\.me\/916385911104\?text=[^"]+"[^>]*>WhatsApp us</);
  assert.doesNotMatch(h, /Check again|Try again|added to your wallet/);
  assert.equal(timers.filter(t => t.fn).length, 0, 'no auto-check after review');
  listeners.visibilitychange(); A.walletCheck(); await flush();
  assert.equal(calls.filter(c => /check$/.test(c[0])).length, 1, 'review is final: no further checks');
  console.log('PASS review: bank-check message, WhatsApp us button, final (no auto-check, no recheck on return)');
}
// 14. create says too many tries: its message is shown, nothing opens
{
  const { ctx, w, calls, A } = setup({ create: Object.assign(new Error('Too many tries. Please wait a few minutes and try again.'), { status: 429 }) });
  w.flow = { stage: 'confirm', amount: 500, key: 'k14' };
  A.walletContinue(); await flush();
  assert.equal(w.flow.stage, 'unavailable');
  assert.match(html(ctx, w), /Too many tries. Please wait a few minutes and try again./);
  assert.equal(calls.filter(c => c[0] === 'sdk').length, 0);
  console.log('PASS too many tries: message shown, checkout not opened');
}
// 15. a top-up in review is listed as Checking, never as money added
{
  const { ctx, w } = setup({});
  const li = vm.runInContext('walletEntry', ctx)({ status: 'review', amount: 500, title: 'Added to wallet', created_at: Date.now(), topup_id: 9, provider: 'cashfree' }, w);
  assert.match(li, /Checking with bank/); assert.doesNotMatch(li, /\+₹500|Added to wallet/);
  console.log('PASS review row: "Checking with bank", no + amount');
}

// 16. Recent transactions: a top-up that did not go through never says "Added to wallet"; its amount is grey, no "+"
{
  const { ctx, w } = setup({});
  const entry = vm.runInContext('walletEntry', ctx);
  const row = status => entry({ status, amount: 500, title: 'Added to wallet', created_at: Date.now(), topup_id: 9, provider: 'cashfree' }, w);
  const cases = { pending: 'Payment pending', failed: 'Payment not completed – no money added', expired: 'Payment not completed – no money added', review: 'Checking with bank' };
  for (const [status, words] of Object.entries(cases)) {
    const li = row(status);
    assert.ok(li.includes(`<strong>${words}</strong>`), status);
    assert.doesNotMatch(li, /Added to wallet|\+₹500/, status);
    assert.match(li, /class="wallet-attempt /, status + ' amount grey');
    assert.match(li, /wallet-value">₹500</, status);
  }
  const ok = row('succeeded');
  assert.ok(ok.includes('<strong>Added to wallet</strong>')); assert.match(ok, /wallet-value">\+₹500</); assert.doesNotMatch(ok, /wallet-attempt/);
  const css = fs.readFileSync(new URL('./public/wallet.css', import.meta.url), 'utf8');
  assert.match(css, /\.wallet-attempt \.wallet-value\{color:var\(--nv-text-muted\)/);
  console.log('PASS history wording: pending / not completed / checking with bank, grey, no "+"; succeeded keeps "Added to wallet +₹500"');
}

// ---- public/data-supabase.js with a stubbed Supabase client ----
function data({ wallet, invoke = () => ({ data: { status: 'pending', amount: 100 } }) }) {
  const calls = [];
  const sb = {
    rpc: async fn => { calls.push(['rpc', fn]);
      if (fn === 'app_wallet') return { data: wallet, error: null };
      if (fn === 'app_catalog') return { data: { products: [], areas: [], wallet: { enabled: true, min: 100, max: 5000, presets: [500], recommended: 500, low_balance: 100, test_mode: true } }, error: null };
      throw new Error('unexpected rpc ' + fn); },
    from: t => { calls.push(['from', t]); throw new Error('no table reads expected'); },
    functions: { invoke: async (name, { body }) => { calls.push(['fn', name, body]); return invoke(body); } },
    auth: {},
  };
  const ctx = { console, Promise, Date, Math, Number, String, Object, JSON, Error, URLSearchParams, setTimeout, crypto: { randomUUID: () => 'r' },
    localStorage: {}, window: { NAVERA_CONFIG: { DATA_SOURCE: 'supabase' }, supabase: { createClient: () => sb } } };
  vm.createContext(ctx);
  vm.runInContext(dataSrc, ctx);
  return { api: ctx.window.NaveraData.api, calls };
}
const att = (id, provider, status = 'pending') => ({ id, amount: 100, status, provider, at: '2026-12-17T10:00:00Z' });
// 9. the provider comes from app_wallet; no settings read
{
  for (const provider of ['cashfree', 'test']) {
    const { api, calls } = data({ wallet: { balance: 0, reserved: 0, available: 0, provider, recent: [], attempts: [] } });
    assert.equal((await api('/wallet/summary')).provider, provider);
    assert.equal(calls.filter(c => c[0] === 'from').length, 0);
  }
  console.log('PASS provider read from app_wallet, settings table not read');
}
// 10. recheck: only Cashfree attempts still pending, newest 3, one call each
{
  const attempts = [att('t1', 'test'), att('c1', 'cashfree'), att('c2', 'cashfree', 'failed'), att('c3', 'cashfree'), att('t2', 'test'), att('c4', 'cashfree'), att('c5', 'cashfree')];
  const { api, calls } = data({ wallet: { provider: 'cashfree', recent: [], attempts }, invoke: b => ({ data: { status: b.topup_id === 'c3' ? 'succeeded' : 'pending', amount: 100 } }) });
  const r = await api('/wallet/cashfree/recheck', 'POST', {});
  const checked = calls.filter(c => c[0] === 'fn').map(c => c[2]);
  assert.equal(JSON.stringify(checked), JSON.stringify([{ action: 'check', topup_id: 'c1' }, { action: 'check', topup_id: 'c3' }, { action: 'check', topup_id: 'c4' }]));
  assert.equal(r.checked, 3); assert.equal(r.settled, 1);
  const none = data({ wallet: { provider: 'cashfree', recent: [], attempts: [att('t1', 'test')] } });
  await none.api('/wallet/cashfree/recheck', 'POST', {});
  assert.equal(none.calls.filter(c => c[0] === 'fn').length, 0);
  console.log('PASS recheck: only pending Cashfree attempts, at most 3, test ones never sent');
}
// 11. history rows carry their provider (for the pending row's tap)
{
  const { api } = data({ wallet: { provider: 'cashfree', recent: [], attempts: [att('c1', 'cashfree'), att('t1', 'test', 'created')] } });
  const page = await api('/wallet/history?limit=20');
  assert.equal(JSON.stringify(page.entries.map(e => [e.provider, e.status])), JSON.stringify([['cashfree', 'pending'], ['test', 'pending']]));
  console.log('PASS history rows carry provider');
}
// 17. failed and expired top-ups only from the last 7 days; pending and review always; Recent and See all alike
{
  const ago = d => new Date(Date.now() - d * 864e5).toISOString();
  const t = (id, status, days) => ({ id, amount: 100, status, provider: 'cashfree', at: ago(days) });
  const attempts = [t('f1', 'failed', 1), t('e1', 'expired', 6.9), t('f8', 'failed', 8), t('e30', 'expired', 30), t('p20', 'pending', 20), t('r20', 'review', 20)];
  for (const view of ['?view=recent&limit=20', '?limit=20']) {
    const { api } = data({ wallet: { provider: 'cashfree', recent: [], attempts } });
    const page = await api('/wallet/history' + view);
    assert.equal(JSON.stringify(page.entries.map(e => e.status).sort()), JSON.stringify(['expired', 'failed', 'pending', 'review']), view);
  }
  console.log('PASS failed/expired only from the last 7 days (Recent and See all); pending and review always shown');
}
// 12. wallet.js: opening Wallet asks the server only when a Cashfree top-up is pending
{
  const { ctx, w, calls } = setup({});
  w.entries = [{ status: 'pending', provider: 'test' }];
  vm.runInContext('cashfreeRecheck(S.wallet)', ctx); await flush();
  assert.equal(calls.filter(c => c[0] === '/wallet/cashfree/recheck').length, 0);
  w.entries = [{ status: 'pending', provider: 'cashfree' }];
  vm.runInContext('cashfreeRecheck(S.wallet)', ctx); await flush();
  assert.equal(calls.filter(c => c[0] === '/wallet/cashfree/recheck').length, 1);
  console.log('PASS on opening Wallet: recheck only when a Cashfree top-up is pending');
}

// A redirect can arrive without a local numeric mapping. It must only check the
// returned order, and the wallet history entry must be clean before opening the dialog.
{
  const { ctx, w, calls } = setup({ native: false, check: ['succeeded'] });
  const id = 'deed0000-1234-4000-8123-123456789abc';
  ctx.location = { href: 'https://example.org/?keep=1&topup=' + id + '#wallet' };
  ctx.history = { replaceState(_, title, url) { ctx.location.href = new URL(url, ctx.location.href).href; } };
  ctx.window.NaveraData = { topupNum(value) { assert.equal(value, id); return 7; } };
  ctx.walletOn = () => false;
  ctx.resumeWebTopup();
  assert.equal(w.returnId, undefined);
  ctx.walletOn = () => true;
  ctx.nav = { tab(t, fn) { assert.equal(t, 'wallet'); fn(); },
    open() { assert.equal(ctx.location.href, 'https://example.org/?keep=1#wallet'); } };
  ctx.resumeWebTopup();
  await ctx.verifyWebReturn(w);
  assert.equal(calls[0][0], '/wallet/cashfree/7/check');
  assert.equal(w.flow.stage, 'succeeded');
  assert.equal(w.returnId, null);
  console.log('PASS web return: wallet switch, check only, preserve other query and fragment');
}

// Load v3 only on Continue. Both duplicate taps and a forged success hint must
// still produce a single create and a single authoritative check.
{
  const { ctx, w, calls, A } = setup({ native: false, check: ['failed'] });
  const scripts = [];
  ctx.location = { origin: 'https://preview.example' };
  let exitVisible = false;
  ctx.document.createElement = tag => tag === 'script' ? {} : { remove() { exitVisible = false; } };
  ctx.document.head = { appendChild: el => scripts.push(el) };
  ctx.document.body = { appendChild() { exitVisible = true; } };
  w.flow = { stage: 'confirm', amount: 500, key: 'dedupe' };
  assert.equal(scripts.length, 0);
  const first = A.walletContinue();
  A.walletContinue();
  await tick();
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].src, 'https://sdk.cashfree.com/js/v3/cashfree.js');
  ctx.window.Cashfree = () => ({ checkout: async () => ({ paymentDetails: { paymentMessage: 'success' } }) });
  scripts[0].onload();
  await first;
  assert.equal(exitVisible, false);
  assert.deepEqual(calls.map(c => c[0]), ['/wallet/cashfree', '/wallet/cashfree/7/check']);
  assert.equal(w.flow.stage, 'failed');
  console.log('PASS web lazy SDK, duplicate tap, server overrides checkout hint');
}

// Browser transport passes the URL through to create and sends only the
// authenticated order ID to check, even if the URL contained extra fields.
{
  const { api, calls } = data({ invoke: () => ({ data: { topup_id: 'order-one', amount: 50, cf_env: 'sandbox', payment_session_id: 'session' } }) });
  const request = { amount: 50, idempotency_key: 'web-key', return_url: 'https://preview.example/?topup={order_id}' };
  const created = await api('/wallet/cashfree', 'POST', request);
  await api('/wallet/cashfree/' + created.id + '/check', 'POST', { amount: 5000 });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['fn', 'cashfree-topup', { action: 'create', ...request }],
    ['fn', 'cashfree-topup', { action: 'check', topup_id: 'order-one' }],
  ]);
  console.log('PASS edge function create and check payloads');
}
