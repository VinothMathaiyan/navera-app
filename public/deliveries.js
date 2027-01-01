// The Deliveries list and the cancel rule. Plain script (no imports), so the app (a <script> tag), public/data-supabase.js,
// server.js and Node's tests (test-deliveries.js) all use the same rules.
(function (root) {
  const isPast = o => o.status === 'delivered' || o.status === 'cancelled';
  // Paid by UPI or cash (anything but the wallet): the app cannot cancel it. The customer messages us and is refunded by hand.
  // An order the referral reward covered in full (total 0) has nothing to refund, so it cancels like an unpaid one.
  const paidElsewhere = o => !!o.paid && o.paid_by !== 'wallet' && Number(o.total) > 0;
  // A one-time order can be cancelled before its cutoff while it is not yet being prepared, and only when it is unpaid or was
  // paid from the wallet (the money then goes back to the wallet). The database checks all of this again (app_cancel_order).
  // o.open: the order is still only confirmed (nothing started yet).
  // o.checking: "I've paid" was sent and the team has not checked it yet; it is cancelled on WhatsApp too.
  const canCancel = (o, now = Date.now()) => !!o.open && !o.sub_id && !!o.cutoff && now < Date.parse(o.cutoff) && !paidElsewhere(o) && !o.checking;
  // Everything still to come, one entry per date, earliest first: orders, and weekly plan dates that are not an order yet.
  // A weekly delivery and a one-time order on the same date share one entry. A skipped weekly date has its own entry (with
  // Undo skip); a paused one shows only on a date that has something else coming (the plan card has Resume).
  function upcomingDays(orders, subs) {
    const by = {}, day = d => by[d] ||= { date: d, plan: [], off: [], orders: [] };
    const hasOrderFor = (s, date) => orders.some(o => o.sub_id === s.id && o.date === date);
    for (const o of orders) if (!isPast(o)) day(o.date).orders.push(o);
    for (const s of subs) if (!s.day_closed) for (const u of s.upcoming || []) {
      if (hasOrderFor(s, u.date)) continue;
      if (!u.skipped && !u.paused) day(u.date).plan.push({ s, u });
      else if ((u.skipped && !u.paused) || by[u.date]) day(u.date).off.push({ s, u });
    }
    return Object.values(by).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  }
  // a date with a delivery actually coming (not only a skipped weekly delivery)
  const isComing = d => d.plan.length > 0 || d.orders.length > 0;
  // Home's one line for that date: "On the way" once an order is out for delivery, "Being prepared" once it is too late to
  // change, otherwise "Next delivery". open: the date can still be changed (the app's dayOpen).
  const homeLabel = (d, open) => d.orders.some(o => o.status === 'out') ? 'On the way' : open ? 'Next delivery' : 'Being prepared';
  // See all, month by month in the order given (newest first): what was paid and what is still due for the month's delivered
  // orders. Cancelled orders and free samples are listed but never counted.
  function byMonth(orders) {
    const out = [];
    for (const o of orders) {
      const month = String(o.date).slice(0, 7);
      let m = out.find(x => x.month === month);
      if (!m) out.push(m = { month, paid: 0, due: 0, orders: [] });
      m.orders.push(o);
      if (o.status === 'delivered' && !o.sample) m[o.paid ? 'paid' : 'due'] += Number(o.total) || 0;
    }
    return out;
  }
  root.NaveraDeliveries = { byMonth, isPast, paidElsewhere, canCancel, upcomingDays, isComing, homeLabel };
})(globalThis);
