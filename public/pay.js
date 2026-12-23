// ---- Pay for orders in the app (Supabase mode) ----
// The Pay bar, just above the bottom tabs on Home, Deliveries and Account, and the Pay panel it opens (also opened from one
// order). The panel: 1. choose how to pay (copy our UPI ID, or Pay now through Cashfree, sharing cashfree-checkout.js with
// Add money); 2. after copying, "I've paid"; 3. thank you. The rules are in pay-rules.js.
// The app never decides that an order is paid. "I've paid" only tells the team, who check their UPI app and mark it
// paid; Pay now is marked paid by the server once Cashfree says PAID. The server's answer is all that is shown.
// S.dues: app_dues (loaded with the orders); S.pay: the open Pay panel.
const payOn = () => !!S.me && NaveraPay.payOn(S.dues);
const dueOf = o => S.dues?.orders.find(x => x.id === o.id) || null;
const PAY_WIDE = '(min-width: 768px)';
// The QR picture lives on the website (settings' pay_qr_path, e.g. /upi-qr.jpg). The website loads it from itself; the
// Android app, whose own pages are not the website, loads it from naverafresh.in.
const payQrSrc = path => window.NAVERA_NATIVE && /^\/(?!\/)/.test(path) ? 'https://naverafresh.in' + path : path;

// ---- What this phone remembers, each with whose it is; without browser storage (private mode), until the page closes ----
// nv_pay_copied: our UPI ID, QR or amount was taken for these orders. nv_pay_open: the orders each open Pay now is for.
// nv_pay_watch: orders whose payment is being checked. nv_pay_received: one was confirmed and the customer not told yet.
// nv_pay_placed: the payment that checkout's Pay now started, so a return from Cashfree's page can say the order is placed.
const PAY_KEYS = ['nv_pay_placed', 'nv_pay_copied', 'nv_pay_open', 'nv_pay_watch', 'nv_pay_received'], payMem = {};
function payGet(k) {
  let v; try { v = JSON.parse(localStorage.getItem(k) || 'null'); } catch { v = payMem[k]; }
  return v && v.me === S.me?.id ? v : null;
}
function paySet(k, v) {
  if (v) payMem[k] = v = { ...v, me: S.me.id }; else delete payMem[k];
  try { if (v) localStorage.setItem(k, JSON.stringify(v)); else localStorage.removeItem(k); } catch { /* private mode */ }
}
function payForget() { for (const k of PAY_KEYS) paySet(k, null); S.payReceived = false; payClaimAttempt = payOnlineAttempt = null; } // signed out
const payCopied = () => payGet('nv_pay_copied');
function payNoteCopied(p) {
  if (NaveraPay.ticked(S.dues, p.ticks).length) paySet('nv_pay_copied', NaveraPay.copiedNote(S.me.id, S.dues, p.ticks, Date.now()));
}
const payOpenNotes = () => payGet('nv_pay_open')?.ids || {};
function payNoteOpen(id, orders) { // orders null: that payment is settled
  const ids = { ...payOpenNotes() }, open = (S.dues?.open_online || []).filter(x => x !== id);
  if (orders) { ids[id] = orders; open.unshift(id); } else delete ids[id];
  if (S.dues) S.dues.open_online = open; // until the next refresh brings the server's own list
  paySet('nv_pay_open', Object.keys(ids).length ? { ids } : null);
}
// a Pay now for any of these orders that the server still counts as open: its payment id
function payPendingFor(ids) {
  const notes = payOpenNotes();
  return (S.dues?.open_online || []).find(id => notes[id]?.some(o => ids.includes(o))) || null;
}
const payReturnId = () => { try { return NaveraCashfree.takeReturn('pay')?.id || null; } catch { return null; } };
// After every refresh: forget a copy whose orders changed, and notice a payment that was confirmed meanwhile. A payment
// the panel itself is showing (or about to show, back from Cashfree's page) is left to the panel.
function paySeen() {
  if (!S.me || !S.dues) return;
  const c = payCopied();
  if (c && !NaveraPay.copiedValid(c, S.me.id, S.dues, Date.now())) paySet('nv_pay_copied', null);
  const notes = payOpenNotes(), mine = new Set([payReturnId(), S.pay?.online.paymentId]), still = S.dues.open_online || [];
  const own = new Set(Object.entries(notes).filter(([id]) => mine.has(id)).flatMap(([, ids]) => ids));
  const others = Object.entries(notes).filter(([id]) => !mine.has(id));
  const watched = [...payGet('nv_pay_watch')?.ids || [], ...others.flatMap(([, ids]) => ids)].filter(id => !own.has(id));
  const r = NaveraPay.settleWatch(watched, S.orders, S.dues, others.filter(([id]) => still.includes(id)).flatMap(([, ids]) => ids));
  paySet('nv_pay_watch', r.watch.length ? { ids: r.watch } : null);
  if (r.received) paySet('nv_pay_received', { yes: true });
  for (const [id] of others) if (!still.includes(id)) payNoteOpen(id, null);
}

// ---- The Pay bar ----
function payBarState() {
  if (!S.me || !S.dues) return null;
  return NaveraPay.barState({ dues: S.dues, me: S.me.id, copied: payCopied(), pending: !!payPendingFor(NaveraPay.dueOrders(S.dues).map(o => o.id)),
    received: !!S.payReceived || !!payGet('nv_pay_received') });
}
const PAY_X = size => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2"/></svg>`;
function payBar() {
  const b = payBarState();
  if (!b) return '';
  if (b.kind === 'received') {
    if (!document.hidden) { S.payReceived = true; paySet('nv_pay_received', null); } // seen now: it stays until closed, and never comes back
    return `<section class="pay-bar quiet" aria-label="Payment"><p role="status"><b>${NaveraPay.RESULT.succeeded}</b></p><button type="button" class="pay-bar-x" data-a="payseen" aria-label="Close">${PAY_X(20)}</button></section>`;
  }
  S.payReceived = false;
  if (b.kind === 'checking') return `<section class="pay-bar quiet" aria-label="Payment"><p role="status"><b>Checking your payment · ${inr(b.amount)}</b></p></section>`;
  const small = `<small>${NaveraPay.ordersWord(b.count)}</small>${b.checking ? `<small>${inr(b.checking)} being checked</small>` : ''}`;
  if (b.kind === 'didpay') return `<section class="pay-bar" aria-label="Payment"><button type="button" class="pay-bar-txt" data-a="openpay"><b>Did you pay ${inr(b.amount)}?</b>${small}</button>
    <button type="button" class="btn" data-a="paybarclaim">I've paid</button></section>`;
  return `<section class="pay-bar" aria-label="Payment"><p class="pay-bar-txt"><b>${inr(b.amount)} to pay</b>${small}</p><button type="button" class="btn" data-a="openpay" aria-label="Pay ${inr(b.amount)}">Pay</button></section>`;
}

// ---- The Pay panel ----
// step: 1 choose, 2 after copying (via: 'id', 'amount', 'qr', 'fail' or 'ask'), 3 thank you; change: the ticks are showing.
function newPay(layer) {
  clearTimeout(S.pay?.online.timer);
  const ret = layer.ret || null, back = ret ? payOpenNotes()[ret] : null; // back from Cashfree's page: the orders that payment was for
  const ticks = back ? back.filter(id => NaveraPay.ticked(S.dues, [id]).length) : NaveraPay.initialTicks(S.dues, layer.o ?? null);
  const p = S.pay = { id: layer.id, from: layer.o ?? null, ticks, touched: !!back, step: 1, via: '', change: false, sending: false, error: '', done: null,
    placed: !!layer.placed || (!!ret && payGet('nv_pay_placed')?.id === ret), // for an order just placed at checkout
    online: { attempt: payOnlineAttempt, stage: ret ? 'checking' : null, paymentId: ret, closed: !!layer.closed, result: null, error: '', busy: false, open: false } };
  if (ret) { setTimeout(() => payCheck(p), 0); return; } // ask the server what happened
  if (payAdoptPending(p)) return;
  if (S.dues?.direct_enabled && NaveraPay.copiedFor(payCopied(), S.me.id, S.dues, ticks, Date.now())) { p.step = 2; p.via = 'ask'; } // copied before
}
// A Pay now for these orders is still with the bank: show that and ask the server again, instead of the ways to pay.
function payAdoptPending(p) {
  const id = payPendingFor(p.ticks);
  if (!id) return false;
  Object.assign(p.online, { paymentId: id, stage: 'checking', result: null, error: '', pollEnd: null, late: 0 });
  p.step = 1;
  setTimeout(() => payCheck(p), 0);
  return true;
}
const payShown = p => S.pay === p;
// The ticked orders stay what the customer chose; an order that was paid or changed meanwhile drops out.
function payKeepTicks(p) {
  const left = p.ticks.filter(id => NaveraPay.ticked(S.dues, [id]).length);
  p.ticks = p.touched || p.from != null || (p.step === 2 && left.length) ? left : NaveraPay.initialTicks(S.dues);
  if (p.step === 2 && !p.ticks.length) p.step = 1;
}
async function payReload(p) {
  await refresh().catch(() => {});
  if (S.pay !== p) return;
  payKeepTicks(p);
  render();
}
const payDone = '<button type="button" class="btn full pay-main" data-a="payclose">Done</button>';
function payTickRow(o, p) {
  return `<li><label class="pay-row"><input type="checkbox" data-pay-tick="${o.id}" ${p.ticks.includes(o.id) ? 'checked' : ''}><span>Order ${esc(o.ref)}<small>${D(o.date)}</small></span><b>${inr(o.total)}</b></label></li>`;
}
function payChangeStep(p) {
  const due = NaveraPay.dueOrders(S.dues), early = NaveraPay.earlyOrders(S.dues), list = l => `<ul class="pay-list">${l.map(o => payTickRow(o, p)).join('')}</ul>`;
  return `<div class="pay-ticks">${due.length ? `<h3>To pay</h3>${list(due)}` : ''}${early.length ? `<h3>Not delivered yet</h3>${list(early)}` : ''}
    ${due.length || early.length ? '' : '<p>Nothing to pay right now.</p>'}</div>
    <button type="button" class="btn full pay-main" data-a="paychanged">Done</button>`;
}
const payQr = d => `<figure class="pay-qr"><img src="${esc(payQrSrc(d.qr_path))}" alt="QR code to pay ${esc(d.upi_name)} by UPI" width="190" height="190"><figcaption>${esc(d.upi_name)}</figcaption></figure>`;
function payClaimBtn(p, amount, cls = '') {
  return `<button type="button" class="btn full ${cls}" data-a="payclaim" ${p.sending ? 'disabled' : ''} aria-busy="${p.sending}">${p.sending ? 'Sending…' : `I've paid ${inr(amount)}`}</button>`;
}
function payChooseStep(p, amount) {
  const d = S.dues, o = p.online, off = o.busy || o.open || p.sending ? 'disabled' : '', wide = !!window.matchMedia?.(PAY_WIDE).matches;
  const direct = !d.direct_enabled ? '' : `${wide && d.qr_path ? `${payQr(d)}<p class="pay-note">Scan with your phone and pay ${inr(amount)}, or copy our UPI ID.</p>` : ''}
      <button type="button" class="btn full pay-main" data-a="paycopy" data-w="id" ${off}>Copy UPI ID</button>
      <p class="pay-note">Then pay in Google Pay, PhonePe or any UPI app</p>
      ${wide && d.qr_path ? payClaimBtn(p, amount, 'outline') : ''}`;
  const online = !d.online_enabled ? '' : `${direct ? '<p class="pay-or"><span>or</span></p>' : ''}
      <button type="button" class="btn full ${direct ? 'outline' : 'pay-main'}" data-a="paynow" ${off}>${o.busy ? 'Starting…' : 'Pay now'}</button>
      <p class="pay-note">Opens your UPI app. Marked paid by itself.</p>
      ${o.error ? `<p class="err" role="alert">${esc(o.error)}</p>` : ''}`;
  const qr = d.direct_enabled && d.qr_path && !wide ? `<p class="pay-links"><button type="button" class="linkbtn" data-a="payqr" ${off}>Show QR code</button></p>` : '';
  return direct + online + qr;
}
function payPaidStep(p, amount) {
  const d = S.dues, b = `<b>${inr(amount)}</b>`, who = `<p class="pay-upi"><b>${esc(d.upi_id)}</b><span>${esc(d.upi_name)}</span></p>`;
  const top = {
    qr: `${payQr(d)}<p>Scan the QR code and pay ${b}</p>`,
    fail: `<p class="pay-upi big"><b class="pay-upi-id">${esc(d.upi_id)}</b><span>Press and hold to copy</span><span>${esc(d.upi_name)}</span></p><p>Open Google Pay or PhonePe, paste it and pay ${b}</p>`,
    ask: `${who}<p>Not yet? Open Google Pay or PhonePe, paste our UPI ID and pay ${b}</p>`,
  }[p.via] || `${who}<p>Open Google Pay or PhonePe, paste it and pay ${b}</p>`;
  return `${top}
    <p class="sr-only" role="status">${p.copied ? 'Copied' : ''}</p>
    ${payClaimBtn(p, amount, 'pay-main pay-big')}
    <p class="pay-links"><button type="button" class="linkbtn" data-a="paycopy" data-w="id">${p.copied === 'id' ? 'Copied' : p.via === 'id' || p.via === 'amount' ? 'Copy again' : 'Copy UPI ID'}</button>
      <button type="button" class="linkbtn" data-a="paycopy" data-w="amount">${p.copied === 'amount' ? 'Copied' : 'Copy amount'}</button>
      <button type="button" class="linkbtn" data-a="payother">Pay another way</button></p>`;
}
const payTick = () => `<span class="pay-ok" aria-hidden="true">${ICO.check(20)}</span>`;
function payPanel() {
  const p = S.pay, d = S.dues, o = p.online, orders = NaveraPay.ticked(d, p.ticks), amount = NaveraPay.total(d, p.ticks), r = o.result?.kind;
  let title = 'Pay', body, head = '';
  if (p.done) { // never "paid" here: the team checks and marks it
    title = "Thank you. We'll check and mark it as paid.";
    body = `${payDone}<p class="pay-links"><a class="linkbtn" href="${waLink(NaveraPay.claimWhatsApp(p.done.refs, p.done.amount))}" target="_blank" rel="noopener">Tell us on WhatsApp too</a></p>`;
  } else if (o.open) body = '<p role="status">Finish paying in the payment screen.</p><button type="button" class="btn full outline" data-a="paycheck">Check again</button>';
  else if (o.stage === 'checking') body = '<p role="status">Checking your payment…</p>';
  else if (r && r !== 'failed') body = `<section class="pay-result pay-${r}" role="status"><p>${esc(o.result.text)}</p></section>${o.error ? `<p class="err" role="alert">${esc(o.error)}</p>` : ''}
      ${r === 'pending' ? `<button type="button" class="btn full outline" data-a="paycheck" ${o.busy ? 'disabled' : ''}>Check again</button>` : ''}${payDone}`;
  else {
    const failed = r === 'failed' && p.step === 1 && !p.change ? `<section class="pay-result pay-failed" role="status"><p>${esc(o.result.text)}</p></section>` : '';
    const error = p.error ? `<p class="err" role="alert">${esc(p.error)}</p>` : '';
    const change = !p.change && NaveraPay.dueOrders(d).length + NaveraPay.earlyOrders(d).length ? '<button type="button" class="linkbtn" data-a="paychange">Change</button>' : '';
    if (p.placed && orders.length && p.step === 1 && !p.change) {
      return payFrame(p, 'Order placed', payPlacedStep(p), `<p class="pay-total"><strong>${inr(amount)}</strong></p>`);
    }
    if (p.step === 1 || p.change) head = `<p class="pay-total" aria-live="polite"><strong>${inr(amount)}</strong><span>${NaveraPay.ordersWord(orders.length)} ${change}</span></p>`;
    if (p.change) { title = 'What are you paying for?'; body = payChangeStep(p); }
    else if (!orders.length) body = `${error}<p>${change ? 'Tap Change to choose an order.' : 'Nothing to pay right now.'}</p>${payDone}`;
    else if (p.step === 2 && d.direct_enabled) {
      title = p.via === 'qr' ? 'Scan to pay' : p.via === 'fail' ? 'Copy our UPI ID' : p.via === 'ask' ? `Did you pay ${inr(amount)}?` : 'UPI ID copied';
      body = error + payPaidStep(p, amount);
    } else body = failed + error + payChooseStep(p, amount);
  }
  const ok = p.done || (p.step === 2 && !p.change && title === 'UPI ID copied') ? payTick() : '';
  return payFrame(p, title, body, head, ok);
}
const payFrame = (p, title, body, head = '', ok = '') => `<dialog class="pay-panel${p.entered ? '' : ' enter'}" aria-labelledby="pay-title"><div class="pay-head"><h2 id="pay-title" tabindex="-1">${ok}${esc(title)}</h2>
    <button type="button" class="sheet-x" data-a="payclose" aria-label="Close">${PAY_X(22)}</button></div>${head}${body}</dialog>`;
// Checkout's Pay now: starting, or closed, failed or not started. The order itself is placed either way.
function payPlacedStep(p) {
  const o = p.online;
  if (o.busy) return '<p role="status">Starting the payment…</p>';
  return `<p role="status">${COPY.placedUnpaid}</p>${o.error ? `<p class="err" role="alert">${esc(o.error)}</p>` : ''}
    ${S.dues.online_enabled ? '<button type="button" class="btn full pay-main" data-a="paynow">Try again</button>' : ''}
    <button type="button" class="btn full outline" data-a="donego">View in Deliveries</button>`;
}
// Cashfree's web checkout lies over the page, and an open HTML dialog would leave it dead to taps, so the panel steps
// aside while it is open.
const payAside = p => !window.NAVERA_NATIVE && p.online.open;
// held: what had the focus and how far the ticks were scrolled before this redraw
const payHeld = () => S.pay ? { sel: document.querySelector('.pay-panel')?.contains(document.activeElement)
  ? document.activeElement.dataset.payTick ? `[data-pay-tick="${document.activeElement.dataset.payTick}"]` : triggerSel() : null, y: document.querySelector('.pay-ticks')?.scrollTop || 0 } : null;
function renderPay(app, held = null) {
  const p = S.pay;
  if (!p || payAside(p)) return;
  app.insertAdjacentHTML('beforeend', payPanel());
  const dialog = app.lastElementChild;
  dialog.addEventListener('cancel', e => { e.preventDefault(); payActions.payclose(); }); // Escape and Android Back
  dialog.addEventListener('click', e => { // a tap outside
    if (e.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) payActions.payclose();
  });
  dialog.showModal();
  const ticks = dialog.querySelector('.pay-ticks');
  if (ticks && held) ticks.scrollTop = held.y;
  // a new step: its title, so a screen reader says it; the same step: what had the focus
  const el = p.focusTitle ? null : held?.sel ? dialog.querySelector(held.sel) : p.entered ? null : dialog.querySelector('.pay-main');
  (el && !el.disabled ? el : dialog.querySelector('#pay-title')).focus({ preventScroll: true });
  p.entered = true; p.focusTitle = false;
}
function payGo(p, step, via = '') { p.step = step; p.via = via; p.focusTitle = true; p.error = ''; render(); }
document.addEventListener('change', e => {
  const id = e.target.dataset?.payTick;
  if (!id || !S.pay) return;
  const n = Number(id), p = S.pay;
  p.ticks = e.target.checked ? [...new Set([...p.ticks, n])] : p.ticks.filter(x => x !== n);
  p.touched = true; p.online.result = null; p.online.error = ''; p.error = '';
  render();
});
// "Press and hold to copy": the customer copied the UPI ID by hand
document.addEventListener('copy', () => { if (S.pay?.step === 2 && S.pay.via === 'fail') payNoteCopied(S.pay); });
async function payCopy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* older browsers: a hidden field */ }
  const t = document.createElement('textarea');
  t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
  (document.querySelector('dialog[open]') || document.body).appendChild(t); t.select(); // outside the open panel it could not be selected
  let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
  t.remove(); return ok;
}
// "I've paid", sent straight away. The same orders keep the same key even if the panel is closed and opened again, so a
// retry never makes a second claim.
let payClaimAttempt = null, payOnlineAttempt = null; // payOnlineAttempt: the same for Pay now
async function payClaim(p) {
  const orders = NaveraPay.ticked(S.dues, p.ticks), ids = orders.map(x => x.id);
  if (p.sending || p.done || !ids.length || !S.dues.direct_enabled || p.online.open || p.online.busy) return;
  if (payPendingFor(ids)) { payAdoptPending(p); return render(); } // Pay now for one of these is still with the bank
  payClaimAttempt = NaveraPay.attempt(payClaimAttempt, ids, () => crypto.randomUUID());
  p.sending = true; p.error = ''; render();
  try {
    const r = await api('/pay/claim', 'POST', { order_ids: ids, idempotency_key: payClaimAttempt.key });
    payClaimAttempt = null; paySet('nv_pay_copied', null);
    p.done = { amount: r.amount, refs: orders.map(x => x.ref) }; p.focusTitle = true;
    await refresh().catch(() => {}); // those orders now say "Checking your payment"
  } catch (e) {
    p.error = e.offline ? OFFLINE : e.message; // the server's own words
    if (!e.offline) { await refresh().catch(() => {}); if (S.pay === p) payKeepTicks(p); }
    if (S.pay !== p) toast(p.error); // the panel was closed meanwhile
  }
  p.sending = false; render();
}
// ---- Pay now through Cashfree ----
async function payStart(p) {
  const o = p.online, ids = NaveraPay.ticked(S.dues, p.ticks).map(x => x.id);
  if (o.busy || o.open || p.sending || !ids.length) return;
  if (payPendingFor(ids)) { payAdoptPending(p); return render(); } // the last one is still with the bank: never a second payment
  o.attempt = payOnlineAttempt = NaveraPay.attempt(o.attempt, ids, () => crypto.randomUUID());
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
  o.paymentId = r.payment_id;
  if (p.placed) paySet('nv_pay_placed', { id: r.payment_id });
  payNoteOpen(r.payment_id, ids); // for the return from Cashfree's page, and so "I've paid" is not offered meanwhile
  if (S.pay !== p) return;
  if (!r.payment_session_id) { o.busy = false; return payCheck(p); } // already finished with this key
  if (!window.NAVERA_NATIVE) { // the panel stays ("Starting…") until Cashfree's page can open
    await NaveraCashfree.loadWeb().catch(() => {});
    if (S.pay !== p) return;
  }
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
// Checkout's Pay now, and the confirmation's Pay now, Try again and Check again: the Pay panel for that one order, with the
// payment started straight away. Only from the confirmation itself: a customer who has gone elsewhere is not interrupted.
async function payPlaced(id) {
  const here = () => topLayer()?.k === 'done' && topLayer().id === id;
  if (payPlaced.busy || S.pay) return;
  payPlaced.busy = true;
  try { if (!dueOf({ id })) { await refresh().catch(() => {}); render(); } } // what is owed could not be loaded before
  finally { payPlaced.busy = false; }
  if (!here() || S.pay || !S.dues?.online_enabled || !dueOf({ id })) return;
  nav.open({ k: 'pay', id: navId(), o: id, placed: true });
  if (S.pay && !S.pay.online.paymentId) return payStart(S.pay); // a payment still with the bank is asked about instead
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
  p.focusTitle = p.focusTitle || o.result?.kind !== res.kind;
  if (res.kind !== 'pending') { // the panel says it, so the bar does not say it again
    const ids = payOpenNotes()[id] || [], w = payGet('nv_pay_watch')?.ids.filter(x => !ids.includes(x)) || [];
    payNoteOpen(id, null); paySet('nv_pay_watch', w.length ? { ids: w } : null);
    if (res.kind !== 'failed') paySet('nv_pay_copied', null);
  }
  o.result = res; o.stage = 'result'; p.step = 1; p.change = false;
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
// stay) and the Pay panel opens on Deliveries to show what the server says.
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
  if (!changed.quiet && !(changed.kind === 'succeeded' && document.querySelector('.pay-bar [data-a="payseen"]'))) toast(changed.text); // the bar may say it already
}
// Back in the app or on the page, e.g. from Google Pay: what is owed comes fresh, so the bar and the panel are right.
async function payFresh() {
  if (document.hidden || !SUPA || !S.me || S.loading || payFresh.busy) return;
  payFresh.busy = true;
  try { await refresh(); } catch { return; } finally { payFresh.busy = false; }
  if (!S.me || NAV.busy) return;
  const p = S.pay;
  if (p) { if (!p.sending && !p.done && !p.online.busy && !p.online.open) payKeepTicks(p); return render(); }
  if (!topScreen() && S.tab !== 'wallet' && !document.querySelector('dialog[open]')) render(); // never under someone's typing
}
document.addEventListener('visibilitychange', payFresh);
window.addEventListener?.('pageshow', e => { if (e.persisted) payFresh(); });
const payActions = {
  openpay(d) {
    if (!payOn()) return;
    nav.open({ k: 'pay', id: navId(), ...(d.o ? { o: Number(d.o) } : {}) });
    refresh().then(() => { const p = S.pay; if (p && !p.sending && !p.done && !p.online.busy && !p.online.open) { payKeepTicks(p); render(); } }).catch(() => {}); // what is owed, fresh
  },
  paybarclaim() { // the bar's "I've paid": the panel opens and it is sent
    if (!payOn() || S.pay) return;
    nav.open({ k: 'pay', id: navId() });
    if (S.pay) payClaim(S.pay);
  },
  payseen() { S.payReceived = false; paySet('nv_pay_received', null); render(); },
  payclose() { if (topLayer()?.k === 'pay') nav.back(); },
  async paycopy(d) {
    const p = S.pay;
    if (!p || p.sending) return;
    const amount = d.w === 'amount', ok = await payCopy(amount ? String(NaveraPay.total(S.dues, p.ticks)) : S.dues.upi_id);
    if (S.pay !== p) return;
    if (!ok) return amount ? toast('Couldn’t copy. Please type the amount.') : payGo(p, 2, 'fail');
    payNoteCopied(p);
    if (p.step === 1 || (!amount && p.via !== 'id')) return payGo(p, 2, 'id');
    p.copied = d.w; render();
    clearTimeout(p.copiedT); p.copiedT = setTimeout(() => { if (S.pay === p && p.copied) { p.copied = ''; render(); } }, 2500);
  },
  payqr() { const p = S.pay; if (p && S.dues.direct_enabled) { payNoteCopied(p); payGo(p, 2, 'qr'); } },
  payother() { if (S.pay && !S.pay.sending) payGo(S.pay, 1); },
  paychange() { const p = S.pay; if (p) { p.change = true; p.focusTitle = true; render(); } },
  paychanged() {
    const p = S.pay;
    if (!p) return;
    p.change = false; p.step = 1; p.focusTitle = true;
    payAdoptPending(p); render();
  },
  payclaim() { if (S.pay) payClaim(S.pay); },
  paynow() { if (S.pay && S.dues?.online_enabled) payStart(S.pay); },
  payplaced(d) { payPlaced(Number(d.o)); },
  paycheck() { if (S.pay) payCheck(S.pay); },
};
