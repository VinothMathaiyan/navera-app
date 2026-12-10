// One offline message for every screen, built on the Wallet's error panel. `retry` is the action that reloads that screen's data.
const OFFLINE = "You're offline. Check your connection and try again.";
const offlinePanel = (retry = 'retryload') => `<section class="wallet-panel wallet-error offline-panel" role="alert">
  <p>${OFFLINE}</p><button type="button" class="btn" data-a="${retry}">Try again</button></section>`;
const INFO_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 11v5.5"/><circle cx="12" cy="7.6" r=".6" fill="currentColor"/></svg>';
const isWalletPage = sub => sub === 'wallet' || sub === 'wallet-history';
const walletActive = w => S.wallet === w && S.me && (w.checkout ? S.sheet : isWalletPage(S.sub));
function lowWalletNotice(low, opensWallet = false) {
  if (!low) return '';
  const message = 'Wallet is low, feel free to recharge.';
  return opensWallet ? `<button type="button" class="wallet-low" data-a="walletFromBanner" aria-label="${message} Open Wallet">${message}<span aria-hidden="true">${ICO['chevron-right'](18)}</span></button>`
    : `<p class="wallet-low">${message}</p>`;
}
async function fetchWalletPage(w) {
  const full = S.sub === 'wallet-history';
  const [summary, page] = await Promise.all([api('/wallet/summary'), api(full ? '/wallet/history?limit=20' : '/wallet/history?view=recent&limit=5')]);
  if (!walletActive(w)) return;
  Object.assign(w, { summary, entries: page.entries, hasTransactions: page.has_transactions, next: page.next, error: '' });
  Object.assign(S.me, {balance:summary.balance, available:summary.available, reserved:summary.reserved, is_low:summary.is_low});
  if (w.amount === null) w.amount = String(summary.settings.recommended);
  else if (w.prefilled && Number(w.amount) < summary.settings.min) w.amount = String(summary.settings.min); // a notice's amount, raised to the minimum top-up
}
function openWalletPage(shortfall = null) {
  const prefill = shortfall === null ? S.walletPrefill : null; S.walletPrefill = null; // from a wallet notice on Deliveries or Home
  const w = S.wallet = { checkout:shortfall !== null, loading:true, amount:shortfall !== null ? String(shortfall) : prefill ? String(prefill) : null, prefilled:!!prefill, entries:[], next:null, error:'', flow:null };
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
    <h2>Recent transactions</h2>${w.hasTransactions ? '<button class="wallet-link" data-a="goto" data-t="account" data-s="wallet-history">See all</button>' : ''}</div>`}
    ${w.entries.length ? `<ul>${w.entries.map(row => walletEntry(row,w)).join('')}</ul>` : `<p class="wallet-empty">${w.hasTransactions ? 'No recent transactions.' : 'No transactions yet.'}</p>`}
    ${full && w.next ? `<button class="btn ghost full" data-a="walletMore" ${w.moreBusy ? 'disabled' : ''}>${w.moreError ? 'Retry' : 'Load more'}</button>` : ''}
    ${w.moreError ? '<p role="alert">Couldn’t load more transactions.</p>' : ''}</section>`;
}
function walletBody(w, full) {
  if (!w || w.loading) return '<div class="wallet-skeleton" role="status" aria-label="Loading wallet"><i></i><i></i><i></i></div>';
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
    <p class="wallet-foot">The wallet is optional. You can always pay on delivery.</p>${w.checkout ? '' : walletList(w, false)}`;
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
function renderWallet(app) {
  const w = S.wallet, full = S.sub === 'wallet-history';
  app.innerHTML = `<div class="page-header wallet-header"><button data-a="${w?.checkout ? 'walletClose' : 'back2'}" aria-label="Back">${ICO['chevron-left'](24)}</button><h1>${w?.checkout ? 'Add money' : full ? 'Wallet history' : 'Wallet'}</h1>${waBtn()}</div>
    <main class="wallet-page">${walletBody(w,full)}</main>${w?.flow ? walletDialog(w.flow,w.summary.test_mode) : ''}`;
  if (document.getElementById('wallet-amount')) syncWalletAmount();
  const dialog = app.querySelector('dialog');
  if (dialog) {
    dialog.showModal();
    dialog.addEventListener('cancel', e => { e.preventDefault(); walletActions.walletClose(); });
  }
}
function openWalletFlow(f) {
  S.wallet.flow = f;
  if (!S.wallet.checkout) history.pushState({ tab:'account', sub:S.sub, walletFlow:true }, '');
  render();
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
  } catch (e) {
    f.error = e.message;
    if (e.message === 'Not configured') f.stage = 'unavailable';
  } finally { f.busy = false; if (walletActive(w) && w.flow === f) render(); }
}
const walletActions = {
  walletFromBanner() {
    history.replaceState({tab:S.tab}, '');
    go('account', 'wallet');
  },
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
  walletClose() {
    if (S.wallet.flow?.busy) return;
    // opened from a wallet notice: once the money is added, Done goes straight back to Deliveries
    if (S.walletReturn && S.wallet.flow?.stage === 'succeeded' && history.state?.walletFlow) { S.walletReturn = false; return history.go(-2); }
    if (S.wallet.checkout || history.state?.walletFlow) history.back();
    else { S.wallet.flow = null; render(); }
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
  walletRetry() { openWalletPage(S.wallet.checkout ? S.wallet.amount : null); render(); },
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
