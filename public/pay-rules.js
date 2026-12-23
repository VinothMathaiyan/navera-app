// Paying for orders in the app: the rules behind the Pay bar and the Pay panel (public/pay.js). Plain script, so the app
// (a <script> tag) and Node's tests (test-pay.js) use the same rules. The app never decides that an order is paid: the
// server's app_dues says what is owed, app_claim_paid only records "I've paid" for an admin to check, and Pay now
// (Cashfree) is marked paid by the server once Cashfree says PAID.
(function (root) {
  const rupees = n => '₹' + Number(n).toLocaleString('en-IN');
  // dues: app_dues as the data layer gives it ({ direct_enabled, online_enabled, ..., due_total, orders: [{ id, ref,
  // date, total, is_due, checking }], open_online }). No way to pay switched on: Pay shows nowhere.
  const payOn = d => !!d && (!!d.direct_enabled || !!d.online_enabled);
  const tickable = o => !o.checking;
  const dueOrders = d => (d?.orders || []).filter(o => o.is_due && tickable(o));       // delivered, not paid
  const earlyOrders = d => (d?.orders || []).filter(o => !o.is_due && tickable(o));    // still to come: "Not delivered yet"
  const checkingOrders = d => (d?.orders || []).filter(o => o.checking);              // "I've paid" sent, not checked yet
  // What is ticked when the panel opens: from one order, only that order; from the bar, every delivered order not paid yet.
  function initialTicks(d, fromId = null) {
    if (fromId == null) return dueOrders(d).map(o => o.id);
    return (d?.orders || []).some(o => o.id === fromId && tickable(o)) ? [fromId] : [];
  }
  // The big total always equals the ticked orders (an order being checked can never count).
  const ticked = (d, ids) => (d?.orders || []).filter(o => ids.includes(o.id) && tickable(o));
  const sum = list => list.reduce((t, o) => t + Number(o.total), 0);
  const total = (d, ids) => sum(ticked(d, ids));
  const ordersWord = n => `${n} order${n === 1 ? '' : 's'}`;
  // One idempotency key per attempt. The same key while the same orders are ticked, so a second tap, a retry or a return
  // never makes a second payment; a new one after a failed or expired payment, or when the ticked orders change.
  const idsKey = ids => [...ids].map(Number).sort((a, b) => a - b).join(',');
  function attempt(prev, ids, newKey) {
    const k = idsKey(ids);
    if (prev && prev.ids === k && prev.status !== 'failed' && prev.status !== 'expired') return prev;
    return { key: newKey(), ids: k, status: null };
  }

  // ---- "copied": this customer took our UPI ID, the QR or the amount for exactly these orders, and has not tapped
  // "I've paid" yet. Kept on this phone for 24 hours. ----
  const COPIED_MS = 24 * 36e5;
  const copiedNote = (me, d, ids, now) => ({ me, ids: idsKey(ticked(d, ids).map(o => o.id)), amount: total(d, ids), at: now });
  const noteIds = c => String(c?.ids || '').split(',').filter(Boolean).map(Number);
  // Still worth keeping: the same customer, under 24 hours old, and its orders all still to pay for the same amount.
  function copiedValid(c, me, d, now) {
    if (!c || !c.ids || c.me !== me || !(now - c.at >= 0 && now - c.at < COPIED_MS)) return false;
    const ids = noteIds(c);
    return ticked(d, ids).length === ids.length && total(d, ids) === c.amount;
  }
  const copiedFor = (c, me, d, ids, now) => copiedValid(c, me, d, now) && c.ids === idsKey(ids);

  // ---- The Pay bar: one state at a time, the first that applies. Only delivered orders count, never upcoming ones.
  // copied: the note above; pending: a Pay now for these orders is still with the bank, so "I've paid" is not offered;
  // received: a payment was confirmed since the customer last looked. ----
  function barState({ dues: d, me, copied = null, pending = false, received = false, now = Date.now() }) {
    const due = dueOrders(d), checking = sum(checkingOrders(d).filter(o => o.is_due));
    if (payOn(d) && d.due_total > 0) {
      const asks = d.direct_enabled && !pending && copiedFor(copied, me, d, due.map(o => o.id), now);
      return { kind: asks ? 'didpay' : 'due', amount: d.due_total, count: due.length, checking };
    }
    if (checking > 0) return { kind: 'checking', amount: checking };
    return received ? { kind: 'received' } : null;
  }
  // Orders whose payment this phone is waiting to hear about: paid now: "Payment received" is owed to the customer;
  // still being checked or with the bank: keep waiting; anything else (not found, cancelled): forget it.
  function settleWatch(watched, orders, d, pendingIds = []) {
    const waiting = new Set([...checkingOrders(d).map(o => o.id), ...pendingIds]), ids = new Set([...watched, ...waiting]);
    const paid = [...ids].filter(id => orders.some(o => o.id === id && o.paid && o.status !== 'cancelled'));
    return { received: paid.length > 0, watch: [...waiting].filter(id => !paid.includes(id)) };
  }

  // What the customer reads after Pay now. review, or money that could not be put on an order: the team checks it.
  const RESULT = {
    succeeded: 'Payment received. Thank you.',
    pending: "Checking with your bank. We'll update this shortly.",
    failed: "The payment didn't go through. No money was taken by us. You can try again.",
    review: "We've received your payment and are checking it. We'll message you if anything is needed.",
  };
  function result(status, unapplied = 0) {
    if (status === 'review' || (status === 'succeeded' && Number(unapplied) > 0)) return { kind: 'review', text: RESULT.review };
    if (status === 'succeeded') return { kind: 'succeeded', text: RESULT.succeeded };
    if (status === 'failed' || status === 'expired') return { kind: 'failed', text: RESULT.failed };
    return { kind: 'pending', text: RESULT.pending };
  }
  // "Tell us on WhatsApp too", with the order numbers and the amount filled in
  const claimWhatsApp = (refs, amount) => `Hi Navera, I've paid ${rupees(amount)} by UPI for order${refs.length === 1 ? '' : 's'} ${refs.join(', ')}.`;
  root.NaveraPay = { payOn, dueOrders, earlyOrders, checkingOrders, initialTicks, ticked, total, ordersWord, idsKey, attempt,
    COPIED_MS, copiedNote, copiedValid, copiedFor, barState, settleWatch, RESULT, result, claimWhatsApp, rupees };
})(typeof window !== 'undefined' ? window : globalThis);
