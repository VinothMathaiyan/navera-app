import { readFileSync } from 'node:fs';

export function setupWallet({ db, q, one, run, tx, bad, clock, setting, testMode }) {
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
  function summary(customer) {
    const config = settings(), value = balance(customer);
    const used = !!one('SELECT 1 FROM wallet_ledger WHERE customer=? LIMIT 1', customer);
    return { balance: value, is_low: used && value < config.threshold, settings: config, test_mode: testMode };
  }
  function history(customer, limit, before) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) bad('Invalid page size');
    if (before && !/^\d+:\d+$/.test(before)) bad('Invalid history cursor');
    const cursor = before ? before.split(':').map(Number) : [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
    if (!cursor.every(Number.isSafeInteger)) bad('Invalid history cursor');
    const rows = q(`SELECT * FROM (
      SELECT id*2 AS seq, created_at, amount, entry_type AS type, order_id, topup_id, NULL AS status
        FROM wallet_ledger WHERE customer=?
      UNION ALL SELECT id*2+1, created_at, amount, 'topup', NULL, id, status
        FROM wallet_topups WHERE customer=? AND status IN ('pending','failed')
    ) WHERE (created_at,seq) < (?,?) ORDER BY created_at DESC,seq DESC LIMIT ?`,
      customer, customer, ...cursor, limit + 1);
    const entries = rows.slice(0, limit).map(r => ({
      amount: r.amount, created_at: r.created_at, status: r.status, topup_id: r.topup_id,
      title: r.type === 'order_debit' ? 'Order NAV-' + String(r.order_id).padStart(3,'0')
        : r.type === 'adjustment' ? 'Adjustment' : r.status ? 'Wallet top-up' : 'Added to wallet'
    }));
    const last = rows[limit-1];
    return { entries, next: rows.length > limit ? last.created_at + ':' + last.seq : null };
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
      if (status === 'succeeded') append(customer, 'topup', row.amount, 'Added to wallet', null, id);
    }
    return getAttempt(customer, id);
  }
  function register(R) {
    R('GET', '/api/wallet/summary', 'user', c => summary(c.u.id));
    R('GET', '/api/wallet/history', 'user', c => history(c.u.id, Number(c.q.get('limit') ?? 5), c.q.get('before')));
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
  return { balance, append, validateAmount, newAttempt, settle, register };
}
