// Home's deadline belongs to the delivery it shows (round 3, fix 3). Run: npm test
import assert from 'node:assert/strict';
await import('./public/delivery-dates.js');
const { deliveryDeadline, nextOpenSlot, deadlineText } = globalThis.NaveraDates;

const cut = d => new Date(Date.parse(d) - 864e5 + 12.5 * 3600e3).toISOString(); // 6:00 pm IST the day before
const now = Date.parse('2026-12-20T06:00:00Z'); // Sunday 20 Dec, 11:30 am IST
// the apartment delivers Tue 22 and Wed 23; the weekly plan comes on Wednesdays
const slots = [{ date: '2026-12-22', cutoff: cut('2026-12-22') }, { date: '2026-12-23', cutoff: cut('2026-12-23') }];
const wed = { date: '2026-12-23', orders: [], plan: [{ u: { date: '2026-12-23', cutoff: cut('2026-12-23') } }] };

// The bug: the deadline shown was the first open slot's (Tuesday's delivery, Mon 6 pm) under Wednesday's delivery.
const d = deliveryDeadline(wed, slots, now);
assert.equal(d.date, '2026-12-23');
assert.equal(d.cutoff, cut('2026-12-23'));
assert.equal(deadlineText(d.cutoff), 'Order or change by Tue, 6:00 pm');
assert.notEqual(d.cutoff, nextOpenSlot(slots, now).cutoff, 'not the earlier open day');

// a one-time order's own cutoff; the plan date's when the day has no slot listed any more
assert.equal(deliveryDeadline({ date: '2026-12-22', orders: [{ cutoff: cut('2026-12-22') }], plan: [] }, [], now).cutoff, cut('2026-12-22'));
assert.equal(deliveryDeadline(wed, [], now).cutoff, cut('2026-12-23'));
// past its deadline (being prepared): no deadline, rather than another day's
assert.equal(deliveryDeadline(wed, slots, Date.parse(cut('2026-12-23')) + 1), null);
assert.equal(deliveryDeadline(null, slots, now), null);

// nothing planned: the next open date and its own deadline
assert.equal(nextOpenSlot(slots, now).date, '2026-12-22');
assert.equal(nextOpenSlot(slots, Date.parse(cut('2026-12-22')) + 1).date, '2026-12-23');
assert.equal(nextOpenSlot([], now), null);
assert.equal(deadlineText(cut('2026-12-22')), 'Order or change by Mon, 6:00 pm');
console.log('delivery dates: all checks passed');
