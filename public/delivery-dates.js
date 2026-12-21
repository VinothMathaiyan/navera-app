// The order-or-change deadline that belongs to one delivery. Plain script (no imports), so both the app (a <script> tag)
// and Node's tests (test-delivery-dates.js) can load it.
//
// Home shows one delivery: the customer's next one (a weekly plan date or an order), or, with nothing planned, the next
// open delivery date. The deadline under it must be that delivery's own: its order's cutoff, its plan date's cutoff, or the
// open date with the same day. Never the first open date of the apartment, which can be an earlier day (a Wednesday
// plan with a Tuesday delivery day open showed Tuesday's deadline under Wednesday).
(function (root) {
  // day: { date, orders: [{ cutoff }], plan: [{ u: { cutoff } }] } or null; slots: [{ date, cutoff }] (the apartment's open dates)
  function deliveryDeadline(day, slots, now = Date.now()) {
    if (!day?.date) return null;
    const own = [...(day.orders || []).map(o => o.cutoff), ...(day.plan || []).map(e => e.u?.cutoff), (slots || []).find(s => s.date === day.date)?.cutoff]
      .filter(Boolean).sort((a, b) => Date.parse(b) - Date.parse(a))[0]; // the latest one that day: still changeable until then
    return own && now < Date.parse(own) ? { date: day.date, cutoff: own } : null; // past it: being prepared, no deadline shown
  }
  // the first open date (before its cutoff) of the apartment: Home's "Next available delivery" with nothing planned
  function nextOpenSlot(slots, now = Date.now()) {
    return (slots || []).find(s => now < Date.parse(s.cutoff)) || null;
  }
  // "Order or change by Tue, 6:00 pm": the cutoff's own weekday and time in India
  const deadlineText = iso => 'Order or change by ' + new Date(iso).toLocaleString('en-IN', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  root.NaveraDates = { deliveryDeadline, nextOpenSlot, deadlineText };
})(globalThis);
