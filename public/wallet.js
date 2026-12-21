// One offline message for every screen, built on the Wallet's error panel. `retry` is the action that reloads that screen's data.
const OFFLINE = "You're offline. Check your connection and try again.";
const offlinePanel = (retry = 'retryload') => `<section class="wallet-panel wallet-error offline-panel" role="alert">
  <p>${OFFLINE}</p><button type="button" class="btn" data-a="${retry}">Try again</button></section>`;
// settings.wallet_provider, from app_wallet: 'test' (instant test top-up) or 'cashfree' (UPI through Cashfree, below)
const cashfreeOn = w => w?.summary?.provider === 'cashfree';
const isWalletPage = sub => sub === 'wallet' || sub === 'wallet-history';
const walletActive = w => S.wallet === w && S.me && (w.inline ? layerOf('qtop')?.id === w.id : w.topup ? layerOf('topup')?.id === w.id
  : isWalletPage(S.sub) || (w.mode === 'wallet' && S.tab === 'wallet' && !S.sub && !topScreen()));
function lowWalletNotice(low, opensWallet = false) {
  if (!low) return '';
  const message = 'Wallet is low, feel free to recharge.';
  return opensWallet ? `<button type="button" class="wallet-low" data-a="walletFromBanner" aria-label="${message} Open Wallet">${message}<span aria-hidden="true">${ICO['chevron-right'](18)}</span></button>`
    : `<p class="wallet-low">${message}</p>`;
}
async function fetchWalletPage(w) {
  const full = w.mode === 'wallet-history';
  const [summary, page] = await Promise.all([api('/wallet/summary'), api(full ? '/wallet/history?limit=20' : '/wallet/history?view=recent&limit=5')]);
  if (!walletActive(w)) return;
  Object.assign(w, { summary, entries: page.entries, hasTransactions: page.has_transactions, next: page.next, error: '' });
  Object.assign(S.me, {balance:summary.balance, available:summary.available, reserved:summary.reserved, is_low:summary.is_low});
  const { min, max, recommended } = summary.settings;
  if (w.amount === null) w.amount = String(recommended);
  else if (w.prefilled) w.amount = String(Math.min(max, Math.max(min, Number(w.amount)))); // a filled-in amount, kept within the top-up limits
}
// The Wallet page (from Account or the low-balance banner), the Add money screen (layer: a 'topup' entry with its amount),
// or the inline Add money sheet (layer: a 'qtop' entry, opened by tapping Wallet when it is short).
function openWalletPage(layer = null) {
  const amount = layer?.n ? String(layer.n) : null, inline = layer?.k === 'qtop';
  const w = S.wallet = { topup:!!layer && !inline, inline, for:layer?.for ?? null, s:layer?.s ?? null, chips:layer?.chips ?? null, per:layer?.per ?? null,
    id:layer?.id ?? null, mode:inline ? 'inline' : layer ? 'topup' : S.sub || 'wallet', loading:true, amount, prefilled:!!amount, entries:[], next:null, error:'', flow:null };
  fetchWalletPage(w).then(() => {
    if (w.returnId) return verifyWebReturn(w);
    if (!layer && w.mode === 'wallet') cashfreeRecheck(w);
  })
    .catch(e => { w.error = e.offline ? OFFLINE : 'Couldn’t load your wallet. Please try again.'; })
    .finally(() => { w.loading = false; if (walletActive(w)) render(); });
}
function walletAmountError(w) {
  const { min, max } = w.summary.settings;
  const amount = Number(w.amount);
  if (!w.amount || amount < min) return 'Minimum ' + inr(min);
  if (amount > max) return 'Maximum ' + inr(max);
  if (!/^\d+$/.test(w.amount) || !Number.isSafeInteger(amount)) return 'Enter a whole-rupee amount';
  return '';
}
function syncWalletAmount() {
  const w = S.wallet, error = walletAmountError(w), input = document.getElementById('wallet-amount');
  const add = document.getElementById('wallet-add');
  input.value = w.amount;
  input.setAttribute('aria-invalid', String(!!error));
  document.getElementById('wallet-limit').textContent = error;
  add.disabled = !!error;
  add.textContent = w.amount && /^\d+$/.test(w.amount) ? 'Add ' + inr(Number(w.amount)) : 'Add money';
  for (const chip of document.querySelectorAll('[data-a="walletPreset"]'))
    chip.setAttribute('aria-pressed', String(chip.dataset.n === w.amount));
}
document.addEventListener('input', event => {
  if (event.target.id !== 'wallet-amount') return;
  S.wallet.amount = event.target.value;
  syncWalletAmount();
});
// A top-up that did not go through never says "Added to wallet": its own words, the amount in grey and no "+".
const ATTEMPT = { pending:['pending','Payment pending'], failed:['failed','Payment not completed – no money added'],
  expired:['failed','Payment not completed – no money added'], review:['review','Checking with bank'] };
function walletEntry(row, w) {
  const attempt = ATTEMPT[row.status], status = row.status === 'succeeded' ? 'Success' : '';
  const date = new Date(row.created_at).toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' });
  const amount = (attempt ? '' : row.amount < 0 ? '−' : '+') + inr(Math.abs(row.amount));
  const pending = row.status === 'pending' && (row.provider === 'cashfree' || w.summary.test_mode);
  const note = row.note ? `<small class="wallet-note">${esc(row.note)}</small>` : '';
  const content = `<span><strong>${esc(attempt ? attempt[1] : row.title)}</strong>${status ? ` <span class="wallet-status">${status}</span>` : ''}${note}<small>${date}</small></span>
    <span class="wallet-value">${amount}</span>`;
  return `<li class="${attempt ? 'wallet-attempt wallet-row-' + attempt[0] : status ? 'wallet-row-success' : ''}">${pending ? `<button type="button" data-a="walletResume" data-id="${row.topup_id}" aria-label="View pending top-up of ${inr(row.amount)}">${content}</button>` : `<div>${content}</div>`}</li>`;
}
function walletList(w, full) {
  return `<section class="wallet-history" aria-label="Transactions">${full ? '' : `<div class="wallet-heading">
    <h2>Recent transactions</h2>${w.hasTransactions ? '<button class="wallet-link" data-a="goto" data-t="wallet" data-s="wallet-history">See all</button>' : ''}</div>`}
    ${w.entries.length ? `<ul>${w.entries.map(row => walletEntry(row,w)).join('')}</ul>` : `<p class="wallet-empty">${w.hasTransactions ? 'No recent transactions.' : 'No transactions yet.'}</p>`}
    ${full && w.next ? `<button class="btn ghost full" data-a="walletMore" ${w.moreBusy ? 'disabled' : ''}>${w.moreError ? 'Retry' : 'Load more'}</button>` : ''}
    ${w.moreError ? '<p role="alert">Couldn’t load more transactions.</p>' : ''}</section>`;
}
function walletBody(w, full) {
  if (!w || w.loading) return '<div class="wallet-skeleton" role="status" aria-label="Loading wallet"><i></i><i></i><i></i></div>';
  if (w.topup && w.added) return `<section class="wallet-panel wallet-added" role="status"><h2>${inr(w.added)} added</h2>
    <p>Wallet balance ${inr(w.summary.balance)}.</p><button type="button" class="btn full" data-a="walletDone">Done</button></section>`;
  if (w.error === OFFLINE) return offlinePanel('walletRetry');
  if (w.error) return `<section class="wallet-panel wallet-error" role="alert"><h2>Wallet unavailable</h2><p>${esc(w.error)}</p><button class="btn" data-a="walletRetry">Retry</button></section>`;
  if (full) return walletList(w, true);
  const { settings, balance, reserved, available, is_low } = w.summary;
  // leads with what can be spent now; the total and the held amount only when something is held for an undelivered order
  return `<section class="wallet-balance"><p>Available</p><strong id="wallet-balance">${inr(Math.max(0, available))}</strong>
    ${reserved > 0 ? `<div class="wallet-funds"><p class="wallet-totals">Total <b>${inr(balance)}</b> · Held for upcoming orders <b>${inr(reserved)}</b></p>
      <p class="wallet-held-note">Held money is taken when the order is delivered.</p></div>` : ''}</section>
    ${lowWalletNotice(is_low)}
    ${settings.enabled ? `<section class="wallet-panel"><h2><label for="wallet-amount">Add money</label></h2>
      <div class="wallet-input"><span aria-hidden="true">₹</span><input id="wallet-amount" type="text" inputmode="numeric" autocomplete="off" aria-describedby="wallet-limit"></div>
      <p id="wallet-limit" class="wallet-limit" aria-live="polite"></p>
      <div class="wallet-presets">${settings.presets.map(n => `<button type="button" data-a="walletPreset" data-n="${n}">${inr(n)}${n === settings.recommended ? '<small>Recommended</small>' : ''}</button>`).join('')}</div>
      <button type="button" class="btn full" id="wallet-add" data-a="walletAdd">Add money</button>
      ${w.summary.test_mode && !cashfreeOn(w) ? '<p class="wallet-mode">Test mode - no real money</p>' : ''}</section>` : ''}
    <p class="wallet-foot">The wallet is optional. You can always pay on delivery.</p>${w.topup ? '' : walletList(w, false)}`;
}
function walletDialog(f, testMode) {
  const button = (action, label, primary = false, extra = '') =>
    `<button type="button" class="btn full${primary ? '' : ' ghost'}" data-a="${action}" ${extra} ${f.busy ? 'disabled' : ''}>${label}</button>`;
  let heading, body = '', buttons;
  if (f.cf && f.stage !== 'confirm') [heading, body, buttons] = cashfreeDialog(f, button);
  else if (f.stage === 'confirm') {
    heading = 'Pay with UPI';
    body = `<p class="wallet-sheet-amount">${inr(f.amount)}</p>`;
    buttons = button('walletContinue', 'Continue', true) + button('walletClose','Cancel');
  } else if (f.stage === 'provider' && testMode) {
    heading = 'Test payment';
    body = `<p class="wallet-test">Test mode - no real money</p><p class="wallet-sheet-amount">${inr(f.amount)}</p>`;
    buttons = ['Success','Pending','Failed'].map(v => button('walletOutcome',v,v === 'Success',`data-result="${v}"`)).join('');
    buttons += button('walletClose','Close');
  } else {
    const success = f.stage === 'succeeded', pending = f.stage === 'pending', failed = f.stage === 'failed';
    heading = success ? inr(f.amount) + ' added' : pending ? 'Payment pending' : failed ? 'Payment failed' : 'Payment unavailable';
    body = pending ? "<p>Waiting for payment confirmation. We'll update your wallet shortly.</p>"
      : failed ? "<p>Payment didn't go through. No money was added.</p>" : '';
    buttons = (failed ? button('walletAgain','Try again',true) : '') + button('walletClose','Done',!failed);
  }
  return `<dialog class="wallet-dialog" aria-labelledby="wallet-dialog-title"><h2 id="wallet-dialog-title">${heading}</h2>${body}
    ${f.error ? `<p role="alert" class="wallet-limit">${esc(f.error)}</p>` : ''}
    <div class="wallet-actions" aria-busy="${!!f.busy}">${buttons}</div></dialog>`;
}
// The inline Add money sheet: the same amount field, chips, Add button and payment sheet as the Wallet page, over the
// screen the customer is on. While the payment sheet is open it shows in place of this one.
function walletInlineSheet(w) {
  const x = '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
  let body;
  if (w.loading) body = '<div class="wallet-skeleton" role="status" aria-label="Loading wallet"><i></i><i></i></div>';
  else if (w.error) body = `<section class="wallet-panel wallet-error" role="alert"><p>${esc(w.error)}</p><button class="btn" data-a="walletRetry">Try again</button></section>`;
  else if (!w.summary.settings.enabled) body = '<p class="muted">Adding money is not available right now. You can pay on delivery.</p>';
  else {
    const { min, max } = w.summary.settings, seen = new Set();
    const chips = (w.chips || []).map(([label, n]) => [label, Math.min(max, Math.max(min, n))]).filter(([, n]) => !seen.has(n) && seen.add(n));
    body = `<p class="muted">Available in your wallet: ${inr(w.summary.available)}.${w.for === 'plan' && w.per ? ` One delivery is ${inr(w.per)}.` : ''}</p>
      <label class="sr-only" for="wallet-amount">Amount to add</label>
      <div class="wallet-input"><span aria-hidden="true">₹</span><input id="wallet-amount" type="text" inputmode="numeric" autocomplete="off" aria-describedby="wallet-limit"></div>
      <p id="wallet-limit" class="wallet-limit" aria-live="polite"></p>
      <div class="wallet-presets qtop-chips">${chips.map(([label, n]) => `<button type="button" data-a="walletPreset" data-n="${n}">${esc(label.replace('{n}', inr(n)))}</button>`).join('')}</div>
      <button type="button" class="btn full" id="wallet-add" data-a="walletAdd">Add money</button>
      ${w.summary.test_mode && !cashfreeOn(w) ? '<p class="wallet-mode">Test mode - no real money</p>' : ''}`;
  }
  return `<dialog class="sheet order-dialog qtop" aria-labelledby="qtop-title"><div class="review-heading"><h2 id="qtop-title">Add money</h2>
    <button class="sheet-x" data-a="walletInlineClose" aria-label="Close">${x}</button></div>${body}</dialog>`;
}
function renderWalletInline(app) {
  const w = S.wallet;
  if (!w?.inline || !walletActive(w) || webModalOpen(w)) return;
  app.insertAdjacentHTML('beforeend', w.flow ? walletDialog(w.flow, w.summary.test_mode) : walletInlineSheet(w));
  const dialog = app.lastElementChild;
  dialog.addEventListener('cancel', e => { e.preventDefault(); w.flow ? walletActions.walletClose() : walletActions.walletInlineClose(); });
  dialog.showModal();
  if (document.getElementById('wallet-amount')) syncWalletAmount();
}
// asTab: the Wallet tab itself, with the app's header and bottom tabs and no Back arrow
function renderWallet(app, asTab = false) {
  const w = S.wallet, full = w?.mode === 'wallet-history';
  app.innerHTML = (asTab ? `<header>${wordmark()}${topBtns(true)}</header><main class="wallet-page wallet-tab"><h1>Wallet</h1>${walletBody(w,full)}</main>${bottomNav()}`
    : `<div class="page-header wallet-header"><button data-a="back2" aria-label="Back">${ICO['chevron-left'](24)}</button><h1>${w?.topup ? 'Add money' : full ? 'Wallet history' : 'Wallet'}</h1>${waBtn()}</div>
    <main class="wallet-page">${walletBody(w,full)}</main>`) + (w?.flow && !webModalOpen(w) ? walletDialog(w.flow,w.summary.test_mode) : '');
  if (document.getElementById('wallet-amount')) syncWalletAmount();
  if (w?.added) document.querySelector('[data-a="walletDone"]')?.focus();
  const dialog = app.querySelector('dialog');
  if (dialog) {
    dialog.showModal();
    dialog.addEventListener('cancel', e => { e.preventDefault(); walletActions.walletClose(); });
  }
}
function openWalletFlow(f) { // the payment sheet is its own history entry, on the Wallet page and on Add money alike
  S.wallet.flow = f;
  nav.open({ k:'flow' });
}
// Close the payment sheet once the money is in. A Back or tab switch still on its way is waited for first, so the
// sheet never stays on screen; if that already closed the sheet, the screen is simply drawn again.
function closeFlow(then = null, tries = 60) {
  if (NAV.busy && tries) return void setTimeout(() => closeFlow(then, tries - 1), 50);
  if (topLayer()?.k === 'flow') nav.back(then); else render();
}
// Add money opened from somewhere else: once the money is in, the payment sheet closes (one Back) and the screen
// shows "₹… added" with Done, which returns to where Add money was opened. The inline sheet: only once the server
// confirms the money is in, both sheets close (one Back each) and the screen underneath selects and saves Wallet.
function walletAddedClose(w, f) {
  if (!walletActive(w) || !(w.topup || w.inline)) return false;
  w.added = f.amount; f.busy = false;
  if (w.topup) closeFlow(); else closeFlow(() => nav.back(() => walletToppedUp(w)));
  return true;
}
async function requestWalletStatus(w, f, path, body) {
  if (f.busy) return;
  f.busy = true; f.error = ''; render();
  try {
    const row = await api(path,'POST',body);
    // the setting was switched to Cashfree after this screen loaded: the same attempt (same key) goes on through Cashfree
    if (row.provider === 'cashfree' && !body.outcome) { w.summary.provider = 'cashfree'; f.toCashfree = true; return; }
    f.id = row.id;
    f.amount = row.amount;
    f.stage = row.status === 'pending' && !body.outcome && row.provider === 'test' ? 'provider' : row.status;
    await fetchWalletPage(w).catch(e => { w.error = e.offline ? OFFLINE : 'Couldn’t refresh the wallet balance. Please try again.'; });
    // Add money opened from somewhere else: once the money is in, the payment sheet closes (one Back) and the screen
    // shows "₹… added" with Done, which returns to where Add money was opened.
    if (f.stage === 'succeeded' && walletAddedClose(w, f)) return;
  } catch (e) {
    f.error = e.message;
    if (e.message === 'Not configured') f.stage = 'unavailable';
  } finally { f.busy = false; if (walletActive(w) && w.flow === f && !w.added) render(); }
}
// ---- Add money by UPI through Cashfree (settings.wallet_provider = 'cashfree') ----
// The server (edge function cashfree-topup) makes the Cashfree order and gives the app only a payment_session_id.
// Checkout runs in Cashfree's own Android screen (capacitor-plugin-cashfree-pg, which wraps Cashfree's Android SDK), not
// in this WebView, so the SDK itself opens GPay / PhonePe / Paytm for UPI. The wallet is credited only by the server once
// Cashfree says PAID; this screen shows "added" only when the server's check says succeeded.
// NAVERA_CONFIG.CASHFREE_CHECKOUT: 'web' (Cashfree's checkout page, UPI only: app buttons, UPI ID and QR) or 'upi' (the
// SDK's own list of installed UPI apps).
function cashfreeSdk() {
  const cap = window.Capacitor;
  if (!window.NAVERA_NATIVE || !cap.isPluginAvailable?.('CFPaymentGateway')) return null;
  return cap.Plugins.CFPaymentGateway || null;
}
// A native HTML dialog would make the SDK iframe inert.
const webModalOpen = w => !window.NAVERA_NATIVE && w?.flow?.stage === 'checkout';
let webSdk;
function loadWebCashfree() {
  if (window.Cashfree) return Promise.resolve(window.Cashfree);
  if (!webSdk) webSdk = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
    script.onload = () => window.Cashfree ? resolve(window.Cashfree) : reject();
    script.onerror = () => reject();
    document.head.appendChild(script);
  }).catch(() => { webSdk = null; throw new Error('Could not load Cashfree.'); });
  return webSdk;
}

async function webCheckout(w, f, r) {
  try {
    const Cashfree = await loadWebCashfree();
    if (!walletActive(w) || w.flow !== f || !f.open) return;
    // Cashfree hides its desktop close control in narrow windows. Its frame
    // can consume Back, so offer an explicit return outside the frame.
    const exit = document.createElement('button');
    exit.type = 'button';
    exit.popover = 'manual';
    exit.className = 'wallet-checkout-exit';
    exit.textContent = 'Close and check payment';
    exit.onclick = () => {
      if (!f.open || !r.order_id) return;
      f.open = false;
      location.replace('/?topup=' + encodeURIComponent(r.order_id) + '#checkout-closed');
    };
    let result;
    try {
      const checkout = Cashfree({ mode: r.cf_env }).checkout({
        paymentSessionId: r.payment_session_id, redirectTarget: '_modal',
      });
      document.body.appendChild(exit);
      // The SDK appends its overlay asynchronously with the maximum z-index.
      // A manual popover stays above it without making checkout inert.
      exit.showPopover?.();
      result = await checkout;
    } finally {
      exit.remove();
    }
    f.closed = !result?.paymentDetails && !result?.redirect;
  } catch {
    f.closed = true;
  }
  // Closing, SDK errors and successful callbacks all require server verification.
  if (w.flow === f && f.open) await cashfreeCheck(w, f);
}

function resumeWebTopup() {
  if (window.NAVERA_NATIVE || !window.NaveraData || !walletOn()) return;
  const id = new URL(location.href).searchParams.get('topup');
  if (!id || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) return;
  nav.tab('wallet', () => {
    const w = S.wallet;
    if (w) w.returnId = id;
  });
}

async function verifyWebReturn(w) {
  if (!walletActive(w) || !w.summary?.settings.enabled || !cashfreeOn(w)) return;
  const f = { cf: true, stage: 'checking', id: window.NaveraData.topupNum(w.returnId) };
  // Clean the underlying wallet entry before the dialog pushes its own history entry.
  const url = new URL(location.href);
  if (url.searchParams.get('topup') === w.returnId) {
    if (url.hash === '#checkout-closed') {
      f.closed = true;
      url.hash = '';
    }
    url.searchParams.delete('topup');
    history.replaceState(history.state, '', url);
  }
  w.returnId = null;
  openWalletFlow(f);
  await cashfreeCheck(w, f);
}

async function cashfreeStart(w, f) {
  if (f.busy || w.flow !== f) return;
  f.cf = true; f.error = '';
  const sdk = cashfreeSdk();
  if (window.NAVERA_NATIVE && !sdk) { f.stage = 'unavailable'; f.error = 'Adding money by UPI works in the Navera app on your phone.'; return render(); }
  f.busy = true; render(); // Pay stays disabled from here until the server has answered
  let r;
  try { r = await api('/wallet/cashfree', 'POST', { amount: f.amount, idempotency_key: f.key,
    ...(!window.NAVERA_NATIVE && { return_url: location.origin + '/?topup={order_id}' }) }); } // a second tap sends the same key
  catch (e) {
    f.busy = false; f.stage = 'unavailable'; f.error = e.offline ? OFFLINE : e.message;
    if (walletActive(w) && w.flow === f) render();
    return;
  }
  f.id = r.id; f.amount = r.amount;
  if (w.flow !== f) return;
  if (r.status === 'succeeded' || !r.payment_session_id) { f.busy = false; return cashfreeCheck(w, f); } // already paid with this key
  f.stage = 'checkout'; f.open = true;
  if (walletActive(w)) render();
  if (!window.NAVERA_NATIVE) return webCheckout(w, f, r);
  const session = { payment_session_id: r.payment_session_id, orderID: r.order_id, environment: r.cf_env === 'production' ? 'PRODUCTION' : 'SANDBOX' };
  const upi = window.NAVERA_CONFIG?.CASHFREE_CHECKOUT === 'upi';
  const pay = upi ? sdk.doUPIPayment({ session, theme: { primaryTextColor: '#1F3A26', backgroundColor: '#FFFFFF' } })
    : sdk.doWebCheckoutPayment({ session, theme: { navigationBarBackgroundColor: '#2F5D3A', navigationBarTextColor: '#FFFFFF' } });
  // Cashfree's screen has closed, paid or not (its own result is never trusted): ask the server. The check also runs
  // when the app comes back to the front, whichever is first.
  pay.then(() => { if (w.flow === f && f.open) cashfreeCheck(w, f); },
    () => { // the screen could not open (nothing was paid)
      if (w.flow !== f || !f.open) return;
      f.open = false; f.busy = false; f.stage = 'unavailable'; f.error = 'Couldn’t open the payment. Please try again.';
      if (walletActive(w)) render();
    });
}
async function cashfreeCheck(w, f) {
  if (f.checking || w.flow !== f) return;
  f.open = false; f.checking = true; f.busy = true; f.error = '';
  if (f.stage !== 'pending') f.stage = 'checking';
  if (walletActive(w)) render();
  let status = 'pending';
  try { const r = await api(`/wallet/cashfree/${f.id}/check`, 'POST', {}); status = r.status; if (r.amount) f.amount = r.amount; }
  catch (e) { f.error = e.offline ? OFFLINE : e.message; }
  f.checking = false; f.busy = false;
  if (w.flow !== f) return;
  // review: paid, but not as expected (e.g. the amount); never credited, the team checks it. Final: no more auto-checks.
  f.stage = { succeeded: 'succeeded', failed: 'failed', expired: 'failed', review: 'review' }[status] || 'pending';
  clearTimeout(f.timer);
  if (f.stage === 'pending') { // ask again every 5 seconds, for up to a minute from the first "pending"
    f.pollEnd ??= Date.now() + 60000;
    if (Date.now() + 5000 <= f.pollEnd) f.timer = setTimeout(() => { if (w.flow === f && f.stage === 'pending' && walletActive(w)) cashfreeCheck(w, f); }, 5000);
  }
  if (f.stage === 'succeeded') {
    await fetchWalletPage(w).catch(e => { w.error = e.offline ? OFFLINE : 'Couldn’t refresh the wallet balance. Please try again.'; });
    if (w.flow !== f || walletAddedClose(w, f)) return;
  }
  if (walletActive(w) && w.flow === f) render();
}
function cashfreeDialog(f, button) {
  const amount = f.amount ? inr(f.amount) : '';
  if (f.stage === 'checkout') return ['Complete your payment', `<p class="wallet-sheet-amount">${amount}</p>
    <p>Finish paying in Cashfree's window. Your UPI app opens from there.</p>`,
    '<button type="button" class="btn full ghost" data-a="walletCheck">I’ve paid, check now</button>'];
  if (f.stage === 'checking') return ['Checking your payment', `${f.amount ? '<p class="wallet-sheet-amount">' + amount + '</p>' : ''}<p role="status">One moment…</p>`, ''];
  if (f.stage === 'succeeded') return [`${amount} added to your wallet ✓`, '', button('walletClose', 'Done', true)];
  if (f.stage === 'pending') return [f.closed ? 'Payment not completed' : 'Payment pending', `<p>We're checking your ${f.amount ? amount + ' ' : ''}payment. If money was taken, please don't pay again — it will show here shortly.</p>`,
    button('walletCheck', 'Check again', true) + button('walletClose', 'Done')];
  if (f.stage === 'review') return ['Payment being checked', "<p>We're checking this payment with the bank. We'll WhatsApp you shortly.</p>",
    `<a class="btn full" href="${waLink(`Hi Navera, my wallet top-up of ${amount} is being checked.`)}" target="_blank" rel="noopener">WhatsApp us</a>`
    + button('walletClose', 'Done')];
  if (f.stage === 'failed') return [f.closed ? 'Payment not completed' : 'Payment failed', "<p>Payment didn't go through. If money was taken from your bank, it will be added to your wallet automatically.</p>",
    button('walletAgain', 'Try again', true) + button('walletClose', 'Done')];
  return ['Payment unavailable', '<p>You can still pay on delivery for your orders.</p>', // couldn't start: f.error shows the reason
    button('walletAgain', 'Try again', true) + button('walletClose', 'Done')];
}
// Back in the app (from Cashfree's screen or a UPI app): an open checkout or a pending payment is checked at once.
document.addEventListener('visibilitychange', () => {
  const w = S.wallet, f = w?.flow;
  if (!document.hidden && f?.cf && !webModalOpen(w) && (f.open || f.stage === 'pending') && walletActive(w)) cashfreeCheck(w, f);
});
// On opening the Wallet: this customer's Cashfree top-ups still pending are checked (at most 3); any that settled refresh the page.
// (Unpaid Cashfree orders expire on the server after 30 minutes, so a pending one does not stay pending.)
function cashfreeRecheck(w) {
  if (!w.entries.some(r => r.provider === 'cashfree' && r.status === 'pending')) return;
  api('/wallet/cashfree/recheck', 'POST', {})
    .then(r => r.settled && walletActive(w) && !w.flow ? fetchWalletPage(w).then(() => { if (walletActive(w) && !w.flow) render(); }) : null)
    .catch(() => {}); // offline or not reachable: the next opening tries again
}
const walletActions = {
  walletFromBanner() { if (walletOn()) nav.open({ k:'sub', s:'wallet' }); },
  walletDone() { nav.back(); },
  walletPreset(d) { S.wallet.amount = d.n; syncWalletAmount(); },
  walletAdd() {
    const w = S.wallet;
    if (w.flow || !w.summary.settings.enabled || walletAmountError(w)) return;
    openWalletFlow({ stage:'confirm', amount:Number(w.amount), key:crypto.randomUUID() });
  },
  walletContinue() {
    const w = S.wallet, f = w.flow;
    if (f?.stage !== 'confirm' || f.busy) return;
    if (cashfreeOn(w)) return cashfreeStart(w, f);
    return requestWalletStatus(w,f,'/wallet/topups',{ amount:f.amount, idempotency_key:f.key }).then(() => { if (f.toCashfree) cashfreeStart(w, f); });
  },
  walletCheck() { // Check again (pending) or Check payment (while Cashfree's screen is open)
    const w = S.wallet, f = w?.flow;
    if (f?.cf && (f.stage === 'pending' || f.stage === 'checkout')) cashfreeCheck(w, f);
  },
  walletOutcome(d) {
    const w = S.wallet, f = w.flow;
    if (f?.stage === 'provider') return requestWalletStatus(w,f,`/wallet/topups/${f.id}/test-confirm`,{ outcome:d.result });
  },
  walletClose() { // Cancel, Close or Done on the payment sheet
    if (S.wallet?.flow?.busy) return;
    if (topLayer()?.k === 'flow') nav.back();
  },
  walletAgain() { // a new attempt: a new idempotency key
    const w = S.wallet;
    clearTimeout(w.flow.timer);
    w.flow = { stage:'confirm', amount:w.flow.amount, key:crypto.randomUUID() };
    render();
  },
  walletResume(d) {
    const w = S.wallet, row = w.entries.find(r => r.topup_id === Number(d.id) && r.status === 'pending');
    if (!row) return;
    if (row.provider !== 'cashfree') return openWalletFlow({ stage:'provider', amount:row.amount, id:row.topup_id });
    const f = { stage:'checking', amount:row.amount, id:row.topup_id, cf:true }; // a pending Cashfree top-up: ask the server
    openWalletFlow(f);
    cashfreeCheck(w, f);
  },
  walletRetry() { openWalletPage(layerOf('topup') || layerOf('qtop')); render(); },
  walletInlineClose() { if (!S.wallet?.flow?.busy && topLayer()?.k === 'qtop') nav.back(); },
  async walletMore() {
    const w = S.wallet;
    if (!w.next || w.moreBusy) return;
    w.moreBusy = true; w.moreError = false; render();
    try {
      const page = await api('/wallet/history?limit=20&before=' + encodeURIComponent(w.next));
      w.entries.push(...page.entries); w.next = page.next;
    } catch { w.moreError = true; }
    finally { w.moreBusy = false; if (walletActive(w)) render(); }
  }
};
