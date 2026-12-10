// One offline message for every screen, built on the Wallet's error panel. `retry` is the action that reloads that screen's data.
const OFFLINE = "You're offline. Check your connection and try again.";
const offlinePanel = (retry = 'retryload') => `<section class="wallet-panel wallet-error offline-panel" role="alert">
  <p>${OFFLINE}</p><button type="button" class="btn" data-a="${retry}">Try again</button></section>`;
const INFO_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 11v5.5"/><circle cx="12" cy="7.6" r=".6" fill="currentColor"/></svg>';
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
  fetchWalletPage(w).catch(e => { w.error = e.offline ? OFFLINE : 'Couldn’t load your wallet. Please try again.'; })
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
function walletEntry(row, w) {
  const status = {pending:'Pending', failed:'Failed', expired:'Failed', succeeded:'Success'}[row.status] || '';
  const date = new Date(row.created_at).toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' });
  const amount = (status === 'Pending' || status === 'Failed' ? '' : row.amount < 0 ? '−' : '+') + inr(Math.abs(row.amount));
  const pending = row.status === 'pending' && w.summary.test_mode;
  const note = row.note ? `<small class="wallet-note">${esc(row.note)}</small>` : '';
  const content = `<span><strong>${esc(row.title)}</strong>${status ? ` <span class="wallet-status">${status}</span>` : ''}${note}<small>${date}</small></span>
    <span class="wallet-value">${amount}</span>`;
  return `<li class="wallet-row-${status.toLowerCase()}">${pending ? `<button type="button" data-a="walletResume" data-id="${row.topup_id}" aria-label="View pending top-up of ${inr(row.amount)}">${content}</button>` : `<div>${content}</div>`}</li>`;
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
  return `<section class="wallet-balance"><p>Wallet balance</p><strong id="wallet-balance">${inr(balance)}</strong>
    ${reserved > 0 ? `<div class="wallet-funds"><div class="wallet-reserved"><p class="wallet-line"><span><b>${inr(reserved)}</b> reserved for upcoming wallet orders</span>
      <button type="button" class="wallet-info" data-a="walletInfo" aria-expanded="${!!w.reservedInfo}" aria-controls="wallet-reserved-info" aria-label="What reserved means">${INFO_ICON}</button></p>
      <p id="wallet-reserved-info" class="wallet-reserved-info"${w.reservedInfo ? '' : ' hidden'}>This amount is set aside for your upcoming deliveries and will be deducted when they are delivered.</p></div>
      <p class="wallet-available"><b>${inr(available)}</b> available for new orders</p></div>` : ''}</section>
    ${lowWalletNotice(is_low)}
    ${settings.enabled ? `<section class="wallet-panel"><h2><label for="wallet-amount">Add money</label></h2>
      <div class="wallet-input"><span aria-hidden="true">₹</span><input id="wallet-amount" type="text" inputmode="numeric" autocomplete="off" aria-describedby="wallet-limit"></div>
      <p id="wallet-limit" class="wallet-limit" aria-live="polite"></p>
      <div class="wallet-presets">${settings.presets.map(n => `<button type="button" data-a="walletPreset" data-n="${n}">${inr(n)}${n === settings.recommended ? '<small>Recommended</small>' : ''}</button>`).join('')}</div>
      <button type="button" class="btn full" id="wallet-add" data-a="walletAdd">Add money</button>
      ${w.summary.test_mode ? '<p class="wallet-mode">Test mode - no real money</p>' : ''}</section>` : ''}
    <p class="wallet-foot">The wallet is optional. You can always pay on delivery.</p>${w.topup ? '' : walletList(w, false)}`;
}
function walletDialog(f, testMode) {
  const button = (action, label, primary = false, extra = '') =>
    `<button type="button" class="btn full${primary ? '' : ' ghost'}" data-a="${action}" ${extra} ${f.busy ? 'disabled' : ''}>${label}</button>`;
  let heading, body = '', buttons;
  if (f.stage === 'confirm') {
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
      ${w.summary.test_mode ? '<p class="wallet-mode">Test mode - no real money</p>' : ''}`;
  }
  return `<dialog class="sheet order-dialog qtop" aria-labelledby="qtop-title"><div class="review-heading"><h2 id="qtop-title">Add money</h2>
    <button class="sheet-x" data-a="walletInlineClose" aria-label="Close">${x}</button></div>${body}</dialog>`;
}
function renderWalletInline(app) {
  const w = S.wallet;
  if (!w?.inline || !walletActive(w)) return;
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
    <main class="wallet-page">${walletBody(w,full)}</main>`) + (w?.flow ? walletDialog(w.flow,w.summary.test_mode) : '');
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
async function requestWalletStatus(w, f, path, body) {
  if (f.busy) return;
  f.busy = true; f.error = ''; render();
  try {
    const row = await api(path,'POST',body);
    f.id = row.id;
    f.amount = row.amount;
    f.stage = row.status === 'pending' && !body.outcome && row.provider === 'test' ? 'provider' : row.status;
    await fetchWalletPage(w).catch(e => { w.error = e.offline ? OFFLINE : 'Couldn’t refresh the wallet balance. Please try again.'; });
    // Add money opened from somewhere else: once the money is in, the payment sheet closes (one Back) and the screen
    // shows "₹… added" with Done, which returns to where Add money was opened.
    if (w.topup && f.stage === 'succeeded' && walletActive(w)) { w.added = f.amount; f.busy = false; return closeFlow(); }
    // the inline sheet: only once the server confirms the money is in, both sheets close (one Back each) and the
    // screen underneath selects and saves Wallet
    if (w.inline && f.stage === 'succeeded' && walletActive(w)) { w.added = f.amount; f.busy = false; return closeFlow(() => nav.back(() => walletToppedUp(w))); }
  } catch (e) {
    f.error = e.message;
    if (e.message === 'Not configured') f.stage = 'unavailable';
  } finally { f.busy = false; if (walletActive(w) && w.flow === f && !w.added) render(); }
}
const walletActions = {
  walletFromBanner() { nav.open({ k:'sub', s:'wallet' }); },
  walletDone() { nav.back(); },
  walletInfo(d, button) { // shows or hides the reserved explanation in place, so focus stays on the (i)
    const w = S.wallet; w.reservedInfo = !w.reservedInfo;
    button.setAttribute('aria-expanded', String(w.reservedInfo));
    document.getElementById('wallet-reserved-info').hidden = !w.reservedInfo;
  },
  walletPreset(d) { S.wallet.amount = d.n; syncWalletAmount(); },
  walletAdd() {
    const w = S.wallet;
    if (w.flow || !w.summary.settings.enabled || walletAmountError(w)) return;
    openWalletFlow({ stage:'confirm', amount:Number(w.amount), key:crypto.randomUUID() });
  },
  walletContinue() {
    const w = S.wallet, f = w.flow;
    if (f?.stage === 'confirm') return requestWalletStatus(w,f,'/wallet/topups',{ amount:f.amount, idempotency_key:f.key });
  },
  walletOutcome(d) {
    const w = S.wallet, f = w.flow;
    if (f?.stage === 'provider') return requestWalletStatus(w,f,`/wallet/topups/${f.id}/test-confirm`,{ outcome:d.result });
  },
  walletClose() { // Cancel, Close or Done on the payment sheet
    if (S.wallet?.flow?.busy) return;
    if (topLayer()?.k === 'flow') nav.back();
  },
  walletAgain() {
    const w = S.wallet;
    w.flow = { stage:'confirm', amount:w.flow.amount, key:crypto.randomUUID() };
    render();
  },
  walletResume(d) {
    const row = S.wallet.entries.find(r => r.topup_id === Number(d.id) && r.status === 'pending');
    if (row) openWalletFlow({ stage:'provider', amount:row.amount, id:row.topup_id });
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
