CREATE TABLE IF NOT EXISTS wallet_topups (
  id INTEGER PRIMARY KEY,
  customer INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL CHECK (status IN ('created','pending','succeeded','failed','expired')),
  provider TEXT NOT NULL CHECK (provider IN ('test','razorpay')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS wallet_attempts_customer ON wallet_topups(customer, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS wallet_ledger (
  id INTEGER PRIMARY KEY,
  customer INTEGER NOT NULL REFERENCES users(id),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('topup','order_debit','adjustment')),
  amount INTEGER NOT NULL,
  order_id INTEGER REFERENCES orders(id),
  topup_id INTEGER UNIQUE REFERENCES wallet_topups(id),
  note TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK ((entry_type = 'topup' AND topup_id IS NOT NULL AND amount > 0 AND order_id IS NULL)
    OR (entry_type = 'order_debit' AND order_id IS NOT NULL AND amount < 0 AND topup_id IS NULL)
    OR (entry_type = 'adjustment' AND topup_id IS NULL))
) STRICT;
CREATE INDEX IF NOT EXISTS wallet_entries_customer ON wallet_ledger(customer, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS wallet_open_orders ON orders(user_id,total)
  WHERE pay_method='wallet' AND paid=0 AND status NOT IN ('delivered','cancelled');
CREATE TABLE IF NOT EXISTS wallet_debit_failures (
  order_id INTEGER PRIMARY KEY REFERENCES orders(id),
  customer INTEGER NOT NULL REFERENCES users(id),
  needed INTEGER NOT NULL,
  balance INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS wallet_order_debit_once ON wallet_ledger(order_id) WHERE entry_type = 'order_debit';
-- An adjustment tied to an order is a refund of that order. At most one per order, so a retry can never refund twice.
CREATE UNIQUE INDEX IF NOT EXISTS wallet_order_refund_once ON wallet_ledger(order_id) WHERE entry_type = 'adjustment' AND order_id IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS wallet_no_update BEFORE UPDATE ON wallet_ledger
BEGIN SELECT RAISE(ABORT, 'Wallet ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS wallet_no_delete BEFORE DELETE ON wallet_ledger
BEGIN SELECT RAISE(ABORT, 'Wallet ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS wallet_check_balance BEFORE INSERT ON wallet_ledger WHEN NEW.amount < 0
  AND NEW.amount + (SELECT coalesce(sum(amount),0) FROM wallet_ledger WHERE customer = NEW.customer) < 0
BEGIN SELECT RAISE(ABORT, 'Insufficient wallet balance'); END;
CREATE TRIGGER IF NOT EXISTS wallet_confirmed_credit BEFORE INSERT ON wallet_ledger WHEN NEW.entry_type = 'topup'
  AND NOT EXISTS (SELECT 1 FROM wallet_topups WHERE id = NEW.topup_id AND customer = NEW.customer
    AND amount = NEW.amount AND status = 'succeeded')
BEGIN SELECT RAISE(ABORT, 'Top-up requires server confirmation'); END;

INSERT OR IGNORE INTO settings(key,value) VALUES
  ('wallet_enabled','1'), ('wallet_topup_presets','[200,500,1000,2000]'),
  ('wallet_recommended_preset','500'), ('wallet_topup_min','50'), ('wallet_topup_max','20000'),
  ('wallet_low_balance_threshold','200');
