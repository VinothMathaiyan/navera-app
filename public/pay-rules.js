// Paying for orders in the app: the rules behind the Pay screen (public/pay.js). Plain script, so the app (a <script> tag)
// and Node's tests (test-pay.js) use the same rules. The app never decides that an order is paid: the server's app_dues
// says what is owed, app_claim_paid only records "I've paid" for an admin to check, and Pay now (Cashfree) is marked paid
// by the server once Cashfree says PAID.
(function (root) {
  const rupees = n => '₹' + Number(n).toLocaleString('en-IN');
  // dues: app_dues as the data layer gives it ({ direct_enabled, online_enabled, ..., due_total, orders: [{ id, ref,
  // date, total, is_due, checking }], open_online }). No way to pay switched on: Pay shows nowhere.
  const payOn = d => !!d && (!!d.direct_enabled || !!d.online_enabled);
  const tickable = o => !o.checking;
  const dueOrders = d => (d?.orders || []).filter(o => o.is_due && tickable(o));       // delivered, not paid
  const earlyOrders = d => (d?.orders || []).filter(o => !o.is_due && tickable(o));    // still to come: "Pay early (optional)"
  const checkingOrders = d => (d?.orders || []).filter(o => o.checking);              // "I've paid" sent, not checked yet
  // What is ticked when Pay opens: from one order, only that order; otherwise every delivered order not paid yet.
  function initialTicks(d, fromId = null) {
    const from = fromId != null && (d?.orders || []).find(o => o.id === fromId && tickable(o));
    return from ? [from.id] : dueOrders(d).map(o => o.id);
  }
  // The big total always equals the ticked orders (an order being checked can never count).
  const ticked = (d, ids) => (d?.orders || []).filter(o => ids.includes(o.id) && tickable(o));
  const total = (d, ids) => ticked(d, ids).reduce((t, o) => t + Number(o.total), 0);
  const ordersWord = n => `${n} order${n === 1 ? '' : 's'}`;
  const forText = (d, ids) => `${rupees(total(d, ids))} for ${ordersWord(ticked(d, ids).length)}`;
  // Deliveries and Home: what is owed now (the server's due_total, which leaves out orders being checked).
  const dueCount = d => dueOrders(d).length;
  const dueText = d => `${rupees(d.due_total)} to pay for ${ordersWord(dueCount(d))}`;
  // One idempotency key per attempt. The same key while the same orders are ticked, so a second tap, a retry or a return
  // never makes a second payment; a new one after a failed or expired payment, or when the ticked orders change.
  const idsKey = ids => [...ids].map(Number).sort((a, b) => a - b).join(',');
  function attempt(prev, ids, newKey) {
    const k = idsKey(ids);
    if (prev && prev.ids === k && prev.status !== 'failed' && prev.status !== 'expired') return prev;
    return { key: newKey(), ids: k, status: null };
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
  const claimSteps = amount => [`Copy our UPI ID.`, `Open Google Pay, PhonePe or any UPI app and pay ${rupees(amount)}.`, `Come back and tap I've paid.`];
  const claimAsk = (amount, name) => `Did you pay ${rupees(amount)} to ${name}?`;
  // "Tell us on WhatsApp too", with the order numbers and the amount filled in
  const claimWhatsApp = (refs, amount) => `Hi Navera, I've paid ${rupees(amount)} by UPI for order${refs.length === 1 ? '' : 's'} ${refs.join(', ')}.`;
  const NAME_MAX = 60;
  const payerName = s => String(s ?? '').trim().slice(0, NAME_MAX);
  root.NaveraPay = { payOn, dueOrders, earlyOrders, checkingOrders, initialTicks, ticked, total, forText, dueCount, dueText, idsKey, attempt,
    RESULT, result, claimSteps, claimAsk, claimWhatsApp, NAME_MAX, payerName, rupees };
})(typeof window !== 'undefined' ? window : globalThis);
