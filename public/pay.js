// ---- Pay for orders in the app (Supabase mode) ----
// The Pay screen: what is being paid for, then "Pay from your UPI app" (copy our UPI ID, pay, tap I've paid) and,
// under "or", "Pay now" (Cashfree, sharing public/cashfree-checkout.js with Add money). The rules are in pay-rules.js.
// The app never decides that an order is paid. "I've paid" only tells the team, who check their UPI app and mark it
// paid; Pay now is marked paid by the server once Cashfree says PAID. The server's answer is all this screen shows.
// S.dues: app_dues (loaded with the orders); S.pay: the open Pay screen.
const payOn = () => !!S.me && NaveraPay.payOn(S.dues);
const dueOf = o => S.dues?.orders.find(x => x.id === o.id) || null;
const PAY_WIDE = '(min-width: 768px)';
// The QR picture lives on the website (settings' pay_qr_path, e.g. /upi-qr.jpg). The website loads it from itself; the
// Android app, whose own pages are not the website, loads it from naverafresh.in.
const payQrSrc = path => window.NAVERA_NATIVE && /^\/(?!\/)/.test(path) ? 'https://naverafresh.in' + path : path;
function newPay(layer) {
  clearTimeout(S.pay?.online.timer);
  const ret = layer.ret || null;
  // back from Cashfree's page: the orders that payment was for, as this phone noted them before leaving
  let back = null; try { back = ret && JSON.parse(sessionStorage['nv_pay_' + ret] || 'null'); } catch { /* private mode */ }
  const ticks = Array.isArray(back) ? back.filter(id => S.dues?.orders.some(o => o.id === id && !o.checking)) : NaveraPay.initialTicks(S.dues, layer.o ?? null);
  S.pay = { id: layer.id, from: layer.o ?? null, ticks, touched: Array.isArray(back), 
    qr: !!window.matchMedia?.(PAY_WIDE).matches, copied: '', claim: null, claimAttempt: null,
    online: { attempt: null, stage: ret ? 'checking' : null, paymentId: ret, closed: !!layer.closed, result: null, error: '', busy: false, open: false } };
  if (ret) setTimeout(() => payCheck(S.pay), 0); // back from Cashfree's page: ask the server what happened
}
const payShown = p => S.pay === p && topScreen()?.k === 'pay';
// The ticked orders stay what the customer chose; an order that was paid or changed meanwhile drops out.
function payKeepTicks(p) {
  const left = p.ticks.filter(id => S.dues?.orders.some(o => o.id === id && !o.checking));
  p.ticks = p.touched || left.length ? left : NaveraPay.initialTicks(S.dues, p.from);
}
async function payReload(p) {
  await refresh().catch(() => {});
  if (S.pay !== p) return;
  payKeepTicks(p);
  if (payShown(p)) render();
}
function payOrderRow(o, p) {
  const label = `Order ${esc(o.ref)} · ${D(o.date)} · ${inr(o.total)}`;
  if (o.checking) return `<li class="pay-row checking"><span>${label}</span><span class="pill-note">Checking your payment</span></li>`;
  const on = p.ticks.includes(o.id);
  return `<li class="pay-row"><label><input type="checkbox" data-pay-tick="${o.id}" ${on ? 'checked' : ''}><span>${label}${o.is_due ? '' : ' <small>Not delivered yet</small>'}</span></label></li>`;
}
function payPage() {
  const p = S.pay, d = S.dues, o = p.online;
  const ids = p.ticks, amount = NaveraPay.total(d, ids), none = !NaveraPay.ticked(d, ids).length, busy = o.busy || o.open || o.stage === 'checking';
  const due = NaveraPay.dueOrders(d), early = NaveraPay.earlyOrders(d), checking = NaveraPay.checkingOrders(d);
  const result = o.result ? `<section class="pay-result pay-${o.result.kind}" role="status"><p>${esc(o.result.text)}</p>
      ${o.result.kind === 'pending' ? `<button type="button" class="btn ghost sm" data-a="paycheck" ${busy ? 'disabled' : ''}>Check again</button>` : ''}</section>`
    : o.stage === 'checking' ? '<section class="pay-result" role="status"><p>Checking your payment…</p></section>' : '';
  const list = `<section class="ccard pay-for" aria-labelledby="pay-for-title"><h2 id="pay-for-title">What you're paying for</h2>
      ${due.length ? `<ul class="pay-list">${due.map(x => payOrderRow(x, p)).join('')}</ul>` : ''}
      ${early.length ? `<h3>Pay early (optional)</h3><ul class="pay-list">${early.map(x => payOrderRow(x, p)).join('')}</ul>` : ''}
      ${checking.length ? `<ul class="pay-list">${checking.map(x => payOrderRow(x, p)).join('')}</ul>` : ''}
      ${!due.length && !early.length ? '<p class="muted">Nothing to pay right now.</p>' : none ? '<p class="muted">Tick an order to pay for it.</p>' : ''}</section>`;
  const steps = none ? NaveraPay.claimSteps(amount).map(s => s.replace(/ and pay ₹[\d,]+/, ' and pay')) : NaveraPay.claimSteps(amount);
  const direct = d.direct_enabled ? `<section class="ccard pay-way" aria-labelledby="pay-direct-title"><h2 id="pay-direct-title">Pay from your UPI app</h2>
      <ol class="pay-steps">${steps.map(s => `<li>${esc(s.replace(/^\d+\.\s*/, ''))}</li>`).join('')}</ol>
      <div class="pay-upi"><span class="muted">${esc(d.upi_name)}</span><b class="pay-upi-id">${esc(d.upi_id)}</b></div>
      <button type="button" class="btn full" data-a="paycopy" data-w="id">${p.copied === 'id' ? 'Copied' : 'Copy UPI ID'}</button>
      <button type="button" class="btn ghost sm pay-copy-amount" data-a="paycopy" data-w="amount" ${none ? 'disabled' : ''}>${p.copied === 'amount' ? 'Copied' : `Copy amount ${inr(amount)}`}</button>
      <span class="sr-only" role="status">${p.copied ? 'Copied' : ''}</span>
      ${d.qr_path ? `<button type="button" class="break-toggle" data-a="payqr" aria-expanded="${p.qr}" aria-controls="pay-qr">${p.qr ? 'Hide QR code' : 'Show QR code'} <span aria-hidden="true">${ICO['chevron-right'](18)}</span></button>
        <div id="pay-qr" class="pay-qr"${p.qr ? '' : ' hidden'}><img src="${esc(payQrSrc(d.qr_path))}" alt="QR code to pay ${esc(d.upi_name)} by UPI" width="220" height="220">
          <p><b>${esc(d.upi_name)}</b><br>${inr(amount)}</p></div>` : ''}
      <button type="button" class="btn full pay-main" data-a="payclaim" ${none ? 'disabled' : ''}>I've paid ${inr(amount)}</button></section>` : '';
  const online = d.online_enabled ? `${direct ? '<p class="pay-or" aria-hidden="true"><span>or</span></p>' : ''}
    <section class="ccard pay-way" aria-labelledby="pay-online-title"><h2 id="pay-online-title">Pay now</h2>
      <button type="button" class="btn full${direct ? ' ghost' : ''}" data-a="paynow" ${none || busy ? 'disabled' : ''}>${o.busy && !o.open ? 'Starting…' : `Pay ${inr(amount)} now`}</button>
      <p class="muted pay-line">Opens your UPI app. Your order is marked paid by itself.</p>
      ${o.error ? `<p class="err" role="alert">${esc(o.error)}</p>` : ''}</section>` : '';
  return `<div class="page-header"><button data-a="back2" aria-label="Back">${ICO['chevron-left'](24)}</button><h1>Pay</h1>${topBtns(true)}</div>
    <main class="pay-page">${result}
      <p class="pay-total" aria-live="polite">${none ? '<strong>₹0</strong> No orders ticked' : `<strong>${inr(amount)}</strong> for ${NaveraPay.ticked(d, ids).length === 1 ? '1 order' : NaveraPay.ticked(d, ids).length + ' orders'}`}</p>
      ${list}${direct}${online}
      <p class="muted pay-foot">You can always pay on delivery instead.</p></main><div style="height:88px"></div>`;
}
// "I've paid": a small confirm, then "Thank you". Never "paid" here: the team checks and marks it.
function payClaimDialog() {
  const c = S.pay.claim, d = S.dues;
  if (!c) return '';
  if (c.stage === 'done') return `<dialog class="wallet-dialog pay-dialog" aria-labelledby="pay-claim-title"><h2 id="pay-claim-title">Thank you. We'll check and mark it as paid.</h2>
    <div class="wallet-actions"><a class="btn full ghost" href="${waLink(NaveraPay.claimWhatsApp(c.refs, c.amount))}" target="_blank" rel="noopener">Tell us on WhatsApp too</a>
      <button type="button" class="btn full" data-a="payclaimclose">Done</button></div></dialog>`;
  return `<dialog class="wallet-dialog pay-dialog" aria-labelledby="pay-claim-title"><h2 id="pay-claim-title">${esc(NaveraPay.claimAsk(c.amount, d.upi_name))}</h2>
    <label for="pay-name">Name on your UPI account (optional)</label>
    <input id="pay-name" type="text" maxlength="${NaveraPay.NAME_MAX}" autocomplete="name" value="${esc(c.name)}" aria-describedby="pay-name-why">
    <p id="pay-name-why" class="muted">It helps us find your payment.</p>
    ${c.error ? `<p class="err" role="alert">${esc(c.error)}</p>` : ''}
    <div class="wallet-actions" aria-busy="${!!c.busy}"><button type="button" class="btn full" data-a="payclaimsend" ${c.busy ? 'disabled' : ''}>${c.busy ? 'Sending…' : `Yes, I've paid ${inr(c.amount)}`}</button>
      <button type="button" class="btn full ghost" data-a="payclaimclose" ${c.busy ? 'disabled' : ''}>Cancel</button></div></dialog>`;
}
function renderPay(app) {
  app.innerHTML = payPage();
  if (!S.pay.claim) return;
  app.insertAdjacentHTML('beforeend', payClaimDialog());
  const dialog = app.lastElementChild;
  dialog.addEventListener('cancel', e => { e.preventDefault(); payActions.payclaimclose(); });
  dialog.showModal();
  (dialog.querySelector('#pay-name') || dialog.querySelector('.btn'))?.focus();
}
document.addEventListener('change', e => {
  const id = e.target.dataset?.payTick;
  if (!id || !S.pay) return;
  const n = Number(id), p = S.pay;
  p.ticks = e.target.checked ? [...new Set([...p.ticks, n])] : p.ticks.filter(x => x !== n);
  p.touched = true; p.copied = '';
  if (p.online.result?.kind !== 'pending') p.online.result = null;
  render();
  document.querySelector(`[data-pay-tick="${n}"]`)?.focus();
});
document.addEventListener('input', e => { if (e.target.id === 'pay-name' && S.pay?.claim) S.pay.claim.name = e.target.value; });
async function payCopy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* older browsers: a hidden field */ }
  const t = document.createElement('textarea');
  t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
  document.body.appendChild(t); t.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
  t.remove(); return ok;
}
// ---- Pay now through Cashfree ----
async function payStart(p) {
  const o = p.online, ids = NaveraPay.ticked(S.dues, p.ticks).map(x => x.id);
  if (o.busy || o.open || !ids.length) return;
  o.attempt = NaveraPay.attempt(o.attempt, ids, () => crypto.randomUUID());
  o.error = ''; o.result = null; o.closed = false; clearTimeout(o.timer); o.pollEnd = null; o.late = 0;
  const sdk = NaveraCashfree.sdk();
  if (window.NAVERA_NATIVE && !sdk) { o.error = 'Pay now works in the Navera app on your phone. You can also pay from your UPI app.'; return render(); }
  o.busy = true; render(); // Pay stays disabled from here until the server has answered
  let r;
  try {
    r = await api('/pay/online', 'POST', { order_ids: ids, idempotency_key: o.attempt.key, // a second tap sends the same key
      ...(!window.NAVERA_NATIVE && { return_url: location.origin + '/?pay={order_id}' }) });
  } catch (e) {
    o.busy = false; o.error = e.offline ? OFFLINE : e.message; // the server's own words
    if (S.pay === p) { if (!e.offline) payReload(p); render(); }
    return;
  }
  if (S.pay !== p) return;
  o.paymentId = r.payment_id;
  try { sessionStorage['nv_pay_' + r.payment_id] = JSON.stringify(ids); } catch { /* private mode: a return starts with the usual ticks */ }
  if (!r.payment_session_id) { o.busy = false; return payCheck(p); } // already finished with this key
  o.open = true; o.stage = 'checkout';
  if (payShown(p)) render();
  if (!window.NAVERA_NATIVE) {
    const done = await NaveraCashfree.openWeb({ sessionId: r.payment_session_id, env: r.cf_env,
      exitHref: '/?pay=' + encodeURIComponent(r.payment_id) + '#checkout-closed',
      isOpen: () => S.pay === p && o.open, onExit: () => { o.open = false; } });
    if (!done) return;
    o.closed = done.closed;
    if (S.pay === p && o.open) await payCheck(p); // closing, errors and success alike: ask the server
    return;
  }
  NaveraCashfree.openNative(sdk, { sessionId: r.payment_session_id, orderId: r.payment_id, env: r.cf_env })
    .then(() => { if (S.pay === p && o.open) payCheck(p); }, () => { // the screen could not open (nothing was paid)
      if (S.pay !== p || !o.open) return;
      o.open = false; o.busy = false; o.stage = null; o.error = 'Couldn’t open the payment. Please try again.';
      if (payShown(p)) render();
    });
}
// quiet: a late re-check after "didn't go through" (see below); it changes nothing on screen unless the answer changes.
async function payCheck(p, quiet = false) {
  const o = p?.online;
  if (!o || o.checking || !o.paymentId || S.pay !== p) return;
  const id = o.paymentId;
  o.checking = true;
  if (!quiet) {
    o.open = false; o.busy = true; o.error = '';
    if (!o.result) o.stage = 'checking';
    if (payShown(p)) render();
  }
  let status = 'pending', unapplied = 0;
  try { const r = await api('/pay/online/check', 'POST', { payment_id: o.paymentId }); status = r.status; unapplied = r.unapplied; }
  catch (e) { o.error = e.offline ? OFFLINE : e.message; }
  o.checking = false;
  if (S.pay !== p || o.paymentId !== id) return; // left, or a new payment was started meanwhile
  if (!quiet) o.busy = false;
  const res = NaveraPay.result(status, unapplied);
  // "Didn't go through" can come while the bank is still sending the money (seen with Cashfree's sandbox: the check said
  // so and the payment arrived about 30 seconds later). So the same payment is asked about again, quietly, 3 times over
  // the next minute; if it went through after all, the message changes to what the server says.
  const later = () => {
    if (res.kind === 'failed' && status !== 'expired' && (o.late = (o.late || 0) + 1) <= 3)
      o.timer = setTimeout(() => { if (S.pay === p && o.paymentId === id && o.result?.kind === 'failed') payCheck(p, true); }, 20000);
  };
  if (quiet && res.kind === o.result?.kind) return later();
  if (o.attempt) o.attempt.status = status; // failed or expired: the next try gets a new key
  o.result = res; o.stage = 'result';
  clearTimeout(o.timer);
  if (res.kind === 'pending') { // ask again every 5 seconds, for up to a minute
    o.pollEnd ??= Date.now() + 60000;
    if (Date.now() + 5000 <= o.pollEnd) o.timer = setTimeout(() => { if (S.pay === p && o.result?.kind === 'pending') payCheck(p); }, 5000);
  } else {
    later();
    await payReload(p); // the orders now show what the server says
  }
  if (payShown(p)) render();
}
// Back in the app (from Cashfree's screen or a UPI app): an open checkout or a pending payment is checked at once.
document.addEventListener('visibilitychange', () => {
  const p = S.pay;
  if (!document.hidden && p && !(!window.NAVERA_NATIVE && p.online.open) && (p.online.open || p.online.result?.kind === 'pending')) payCheck(p);
});
// Back from Cashfree's page on the website (/?pay=<payment id>): the address loses ?pay= (other values and the fragment
// stay) and the Pay screen opens on Deliveries to show what the server says.
function resumeWebPay() {
  if (window.NAVERA_NATIVE || !window.NaveraData || !S.me) return null;
  const back = NaveraCashfree.takeReturn('pay');
  if (!back) return null;
  history.replaceState(history.state, '', back.href);
  nav.tab('deliveries', () => nav.open({ k: 'pay', id: navId(), ret: back.id, closed: back.closed }));
  return back.id;
}
// On app start: each Pay now still open (app_dues' open_online) is checked once. One that has now gone through is said
// in a toast and the orders refresh; one still pending is left for later; one that did not go through stays quiet.
async function recheckOnlinePayments(skip = null) {
  const open = (S.dues?.open_online || []).filter(id => id !== skip);
  let changed = null;
  for (const id of open) {
    try {
      const r = await api('/pay/online/check', 'POST', { payment_id: id });
      const res = NaveraPay.result(r.status, r.unapplied);
      if (res.kind === 'succeeded' || res.kind === 'review') changed = res;
      else if (res.kind === 'failed') changed ||= { quiet: true };
    } catch (e) { if (e.offline) return; } // one the server cannot check now is left for the next start
  }
  if (!changed) return;
  await refresh().catch(() => {});
  render();
  if (!changed.quiet) toast(changed.text);
}
const payActions = {
  openpay(d) {
    if (!payOn()) return;
    nav.open({ k: 'pay', id: navId(), ...(d.o ? { o: Number(d.o) } : {}) });
    refresh().then(() => { if (S.pay) { payKeepTicks(S.pay); render(); } }).catch(() => {}); // what is owed, fresh
  },
  async paycopy(d) {
    const p = S.pay;
    if (!p) return;
    const text = d.w === 'amount' ? String(NaveraPay.total(S.dues, p.ticks)) : S.dues.upi_id;
    if (!await payCopy(text)) return toast(d.w === 'amount' ? 'Couldn’t copy. Please type the amount.' : 'Couldn’t copy. Please type the UPI ID.');
    p.copied = d.w; render();
    document.querySelector(`[data-a="paycopy"][data-w="${d.w}"]`)?.focus();
    clearTimeout(p.copiedT); p.copiedT = setTimeout(() => { if (S.pay === p && p.copied === d.w) { p.copied = ''; if (payShown(p)) render(); } }, 2500);
  },
  payqr() { const p = S.pay; if (!p) return; p.qr = !p.qr; render(); document.querySelector('[data-a="payqr"]')?.focus(); },
  payclaim() {
    const p = S.pay, ids = NaveraPay.ticked(S.dues, p?.ticks || []).map(x => x.id);
    if (!p || !ids.length || !S.dues.direct_enabled) return;
    p.claimAttempt = NaveraPay.attempt(p.claimAttempt, ids, () => crypto.randomUUID()); // the same orders: the same key
    p.claim = { stage: 'ask', ids, amount: NaveraPay.total(S.dues, ids), refs: NaveraPay.ticked(S.dues, ids).map(x => x.ref), name: p.claim?.name || '', error: '', busy: false };
    render();
  },
  async payclaimsend() {
    const p = S.pay, c = p?.claim;
    if (!c || c.busy || c.stage !== 'ask') return;
    c.busy = true; c.error = ''; render();
    try {
      const r = await api('/pay/claim', 'POST', { order_ids: c.ids, idempotency_key: p.claimAttempt.key, payer_name: NaveraPay.payerName(c.name) });
      c.amount = r.amount; c.stage = 'done'; p.claimAttempt = null;
      await refresh().catch(() => {}); // those orders now say "Checking your payment"
      if (S.pay === p) payKeepTicks(p);
    } catch (e) { c.error = e.offline ? OFFLINE : e.message; } // the server's own words
    c.busy = false;
    if (S.pay === p) render();
  },
  payclaimclose() {
    const p = S.pay;
    if (!p?.claim || p.claim.busy) return;
    p.claim = null; render();
    document.querySelector('[data-a="payclaim"]')?.focus();
  },
  paynow() { if (S.pay && S.dues?.online_enabled) payStart(S.pay); },
  paycheck() { if (S.pay) payCheck(S.pay); },
};
