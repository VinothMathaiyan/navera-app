import { readFileSync } from 'node:fs';

export function setupWallet({ db, q, one, run, tx, bad, clock, setting, testMode, onCredit = () => {} }) {
  db.exec('PRAGMA recursive_triggers=ON');
  tx(() => {
    db.exec(readFileSync(new URL('./wallet-schema.sql', import.meta.url), 'utf8'));
    if (!one("SELECT 1 FROM settings WHERE key='wallet_ledger_migrated'")) {
      if (one('SELECT user_id FROM wallet_tx GROUP BY user_id HAVING sum(amount)<0 LIMIT 1'))
        throw new Error('Wallet migration paused: a legacy test balance is negative. Reconcile it before importing.');
      run(`INSERT INTO wallet_ledger(customer,entry_type,amount,note,created_at)
        SELECT user_id,'adjustment',sum(amount),'migrated test balance',max(ts)
        FROM wallet_tx GROUP BY user_id`);
      run("INSERT INTO settings VALUES ('wallet_ledger_migrated','1')");
    }
  });

  const balance = customer => one('SELECT coalesce(sum(amount),0) AS value FROM wallet_ledger WHERE customer=?', customer).value;
  const append = (customer, type, amount, note, orderId = null, topupId = null) =>
    run('INSERT INTO wallet_ledger(customer,entry_type,amount,note,order_id,topup_id,created_at) VALUES(?,?,?,?,?,?,?)',
      customer, type, amount, note, orderId, topupId, clock.now());
  const settings = () => ({
    enabled: !!setting('wallet_enabled'), min: setting('wallet_topup_min'), max: setting('wallet_topup_max'),
    threshold: setting('wallet_low_balance_threshold'), recommended: setting('wallet_recommended_preset'),
    presets: JSON.parse(one("SELECT value FROM settings WHERE key='wallet_topup_presets'").value)
  });
  function validateAmount(amount) {
    const { min, max } = settings();
    if (!Number.isSafeInteger(amount)) bad('Enter a whole-rupee amount');
    if (amount < min) bad('Minimum ₹' + min.toLocaleString('en-IN'));
    if (amount > max) bad('Maximum ₹' + max.toLocaleString('en-IN'));
    return amount;
  }
  function funds(customer) {
    // A refund (an adjustment tied to an order) is not the customer using the wallet, so it never switches on the low-balance nudge.
    const { value, used, reserved } = one(`SELECT coalesce(sum(amount),0) AS value,
      count(CASE WHEN NOT (entry_type='adjustment' AND order_id IS NOT NULL) THEN 1 END) AS used,
      (SELECT coalesce(sum(total),0) FROM orders WHERE user_id=? AND pay_method='wallet'
       AND paid=0 AND status NOT IN ('delivered','cancelled')) AS reserved FROM wallet_ledger WHERE customer=?`, customer, customer);
    return { balance:value, reserved, available:value-reserved, is_low:used > 0 && value < setting('wallet_low_balance_threshold') };
  }
  function summary(customer) {
    return { ...funds(customer), settings: settings(), test_mode: testMode };
  }
  // Caller holds the write transaction that changes this order to Delivered.
  function debitOnDelivery(id) {
    const o = one("SELECT * FROM orders WHERE id=? AND pay_method='wallet' AND status='delivered' AND paid=0", id);
    if (!o || one('SELECT 1 FROM wallet_debit_failures WHERE order_id=?', id)) return;
    if (!one("SELECT 1 FROM wallet_ledger WHERE order_id=? AND entry_type='order_debit'", id)) {
      const value = balance(o.user_id);
      if (value < o.total) {
        run('INSERT INTO wallet_debit_failures(order_id,customer,needed,balance,created_at) VALUES(?,?,?,?,?)',
          id, o.user_id, o.total, value, clock.now());
        return;
      }
      if (o.total) append(o.user_id, 'order_debit', -o.total, 'Order #' + id, id);
    }
    run('UPDATE orders SET paid=1 WHERE id=?', id);
  }
  function history(customer, limit, before, recent) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) bad('Invalid page size');
    if (before && !/^\d+:\d+$/.test(before)) bad('Invalid history cursor');
    const cursor = before ? before.split(':').map(Number) : [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
    if (!cursor.every(Number.isSafeInteger)) bad('Invalid history cursor');
    const rows = q(`SELECT * FROM (
      SELECT id*2 AS seq, created_at, amount, entry_type AS type, order_id, topup_id, note,
        CASE WHEN entry_type='topup' THEN 'succeeded' END AS status
        FROM wallet_ledger WHERE customer=?
      UNION ALL SELECT id*2+1, created_at, amount, 'topup', NULL, id, NULL, status
        FROM wallet_topups WHERE customer=? AND status IN ('pending','failed','expired') AND (?=0 OR status='pending')
    ) WHERE (created_at,seq) < (?,?) ORDER BY created_at DESC,seq DESC LIMIT ?`,
      customer, customer, Number(recent), ...cursor, limit + 1);
    const entries = rows.slice(0, limit).map(r => ({
      amount: r.amount, created_at: r.created_at, status: r.status, topup_id: r.topup_id,
      ...(r.type === 'adjustment' && !r.order_id && r.note?.trim() ? {note:r.note} : {}),
      title: r.type === 'order_debit' ? 'Order #' + r.order_id
        : r.type === 'adjustment' ? (r.order_id ? 'Refund for Order #' + r.order_id : 'Adjustment') : 'Added to wallet'
    }));
    const last = rows[limit-1];
    const hasTransactions = entries.length > 0 || (recent && !!one("SELECT 1 FROM wallet_topups WHERE customer=? AND status IN ('failed','expired') LIMIT 1", customer));
    return { entries, has_transactions: hasTransactions, next: rows.length > limit ? last.created_at + ':' + last.seq : null };
  }
  function newAttempt(customer, amount, key, provider) {
    const time = clock.now();
    return run(`INSERT INTO wallet_topups(customer,amount,idempotency_key,provider,status,created_at,updated_at)
      VALUES(?,?,?,?,'pending',?,?)`, customer, amount, key, provider, time, time).lastInsertRowid;
  }
  const getAttempt = (customer, id) => one(
    'SELECT id,amount,status,provider FROM wallet_topups WHERE customer=? AND id=?', customer, id) || bad('Top-up not found', 404);
  // This function is called inside a write transaction after the server authenticates the event.
  function settle(customer, id, status) {
    const row = getAttempt(customer, id);
    if (row.status === 'pending' && status !== 'pending') {
      run('UPDATE wallet_topups SET status=?, updated_at=? WHERE id=?', status, clock.now(), id);
      if (status === 'succeeded') { append(customer, 'topup', row.amount, 'Added to wallet', null, id); onCredit(customer); }
    }
    return getAttempt(customer, id);
  }
  function register(R) {
    R('GET', '/api/wallet/summary', 'user', c => summary(c.u.id));
    R('GET', '/api/wallet/history', 'user', c => history(c.u.id, Number(c.q.get('limit') ?? 5), c.q.get('before'), c.q.get('view') === 'recent'));
    R('POST', '/api/wallet/topups', 'user', c => tx(() => {
      const { amount, idempotency_key: key } = c.b;
      if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(key)) bad('A valid attempt key is required');
      const old = one('SELECT id,customer,amount FROM wallet_topups WHERE idempotency_key=?', key);
      if (old) {
        if (old.customer !== c.u.id || old.amount !== amount) bad('Attempt key already used', 409);
        return getAttempt(c.u.id, old.id);
      }
      if (!settings().enabled) bad('Wallet top-ups are unavailable', 403);
      validateAmount(amount);
      if (!testMode) bad('Not configured', 503); // Razorpay adapter placeholder.
      return getAttempt(c.u.id, newAttempt(c.u.id, amount, key, 'test'));
    }));
    if (testMode) R('POST', '/api/wallet/topups/(\\d+)/test-confirm', 'user', c => tx(() => {
      if (!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(c.remoteAddress)) bad('Not found', 404);
      const status = { Success: 'succeeded', Pending: 'pending', Failed: 'failed' }[c.b.outcome];
      if (!['succeeded','pending','failed'].includes(status)) bad('Unknown test result');
      const row = getAttempt(c.u.id, c.m[1]);
      if (row.provider !== 'test') bad('Not a test top-up', 409);
      return settle(c.u.id, row.id, status);
    }));
  }
  return { balance, funds, debitOnDelivery, append, validateAmount, newAttempt, settle, register };
}
