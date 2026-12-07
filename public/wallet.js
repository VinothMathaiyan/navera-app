const isWalletPage = sub => sub === 'wallet' || sub === 'wallet-history';
const walletActive = w => S.wallet === w && S.me && isWalletPage(S.sub);
async function fetchWalletPage(w) {
  const full = S.sub === 'wallet-history';
  const [summary, page] = await Promise.all([api('/wallet/summary'), api('/wallet/history?limit=' + (full ? 20 : 5))]);
  if (!walletActive(w)) return;
  Object.assign(w, { summary, entries: page.entries, next: page.next, error: '' });
  S.me.balance = summary.balance;
  if (w.amount === null) w.amount = String(summary.settings.recommended);
}
function openWalletPage() {
  const w = S.wallet = { loading: true, amount: null, entries: [], next: null, error: '', flow: null };
  fetchWalletPage(w).catch(() => { w.error = 'Couldn’t load your wallet. Check your connection and try again.'; })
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
  const status = row.status === 'pending' ? 'Pending' : row.status === 'failed' ? 'Failed' : '';
  const date = new Date(row.created_at).toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' });
  const amount = (status ? '' : row.amount < 0 ? '−' : '+') + inr(Math.abs(row.amount));
  const pending = row.status === 'pending' && w.summary.test_mode;
  const content = `<span><strong>${esc(row.title)}</strong><small>${date}</small></span>
    <span class="wallet-value">${amount}${status ? `<small class="wallet-status">${status}</small>` : ''}</span>`;
  return `<li>${pending ? `<button type="button" data-a="walletResume" data-id="${row.topup_id}" aria-label="View pending top-up of ${inr(row.amount)}">${content}</button>` : `<div>${content}</div>`}</li>`;
}
function walletList(w, full) {
  const label = full ? 'All transactions' : 'Recent transactions';
  return `<section class="wallet-history" aria-label="${label}"><div class="wallet-heading">
    <h2>${label}</h2>${full ? '' : '<button class="wallet-link" data-a="goto" data-t="account" data-s="wallet-history">See all</button>'}</div>
    ${w.entries.length ? `<ul>${w.entries.map(row => walletEntry(row,w)).join('')}</ul>` : '<p class="wallet-empty">No transactions yet.</p>'}
    ${full && w.next ? `<button class="btn ghost full" data-a="walletMore" ${w.moreBusy ? 'disabled' : ''}>${w.moreError ? 'Retry' : 'Load more'}</button>` : ''}
    ${w.moreError ? '<p role="alert">Couldn’t load more transactions.</p>' : ''}</section>`;
}
function walletBody(w, full) {
  if (!w || w.loading) return '<div class="wallet-skeleton" role="status" aria-label="Loading wallet"><i></i><i></i><i></i></div>';
  if (w.error) return `<section class="wallet-panel wallet-error" role="alert"><h2>Wallet unavailable</h2><p>${esc(w.error)}</p><button class="btn" data-a="walletRetry">Retry</button></section>`;
  if (full) return walletList(w, true);
  const { settings, balance, is_low } = w.summary;
  return `<section class="wallet-balance"><p>Wallet balance</p><strong id="wallet-balance">${inr(balance)}</strong></section>
    ${is_low ? '<p class="wallet-low">Wallet is low, feel free to recharge.</p>' : ''}
    ${settings.enabled ? `<section class="wallet-panel"><h2><label for="wallet-amount">Add money</label></h2>
      <div class="wallet-input"><span aria-hidden="true">₹</span><input id="wallet-amount" type="text" inputmode="numeric" autocomplete="off" aria-describedby="wallet-limit"></div>
      <p id="wallet-limit" class="wallet-limit" aria-live="polite"></p>
      <div class="wallet-presets">${settings.presets.map(n => `<button type="button" data-a="walletPreset" data-n="${n}">${inr(n)}${n === settings.recommended ? '<small>Recommended</small>' : ''}</button>`).join('')}</div>
      <button type="button" class="btn full" id="wallet-add" data-a="walletAdd">Add money</button>
      ${w.summary.test_mode ? '<p class="wallet-mode">Test mode - no real money</p>' : ''}</section>` : ''}
    <p class="wallet-foot">The wallet is optional. You can always pay on delivery.</p>${walletList(w, false)}`;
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
  app.innerHTML = `<div class="page-header wallet-header"><button data-a="back2" aria-label="Back">${ICO['chevron-left'](24)}</button><h1>${full ? 'Wallet history' : 'Wallet'}</h1>${waBtn()}</div>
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
  history.pushState({ tab:'account', sub:S.sub, walletFlow:true }, '');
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
    await fetchWalletPage(w).catch(() => { w.error = 'Couldn’t refresh the wallet balance. Check your connection and try again.'; });
  } catch (e) {
    f.error = e.message;
    if (e.message === 'Not configured') f.stage = 'unavailable';
  } finally { f.busy = false; if (walletActive(w) && w.flow === f) render(); }
}
const walletActions = {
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
    if (history.state?.walletFlow) history.back();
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
  walletRetry() { openWalletPage(); render(); },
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
