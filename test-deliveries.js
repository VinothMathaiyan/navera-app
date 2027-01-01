// The Deliveries list and the cancel rule (public/deliveries.js). Run: npm test
import assert from 'node:assert/strict';
await import('./public/deliveries.js');
const { canCancel, paidElsewhere, upcomingDays, isComing } = globalThis.NaveraDeliveries;

// ---- can_cancel: only unpaid orders, or orders paid from the wallet ----
const now = Date.parse('2026-12-22T06:00:00Z'); // Tue 22 Dec, 11:30 am IST
const cutoff = '2026-12-25T12:30:00Z'; // Fri 25 Dec, 6:00 pm IST, for Sat 26 Dec
const base = { open: true, sub_id: null, cutoff, total: 165 };
assert.equal(canCancel({ ...base, paid: 0, paid_by: null }, now), true, 'unpaid');
assert.equal(canCancel({ ...base, paid: 1, paid_by: 'wallet' }, now), true, 'paid from the wallet');
assert.equal(canCancel({ ...base, paid: 1, paid_by: 'upi' }, now), false, 'paid by UPI');
assert.equal(canCancel({ ...base, paid: 1, paid_by: 'cash' }, now), false, 'paid in cash');
assert.equal(paidElsewhere({ paid: 1, paid_by: 'upi', total: 165 }), true);
assert.equal(paidElsewhere({ paid: 1, paid_by: 'cash', total: 165 }), true);
assert.equal(paidElsewhere({ paid: 1, paid_by: 'wallet', total: 165 }), false);
assert.equal(paidElsewhere({ paid: 0, paid_by: null, total: 165 }), false);
// the referral reward paid it all: nothing to refund, so it cancels like an unpaid order (as app_cancel_order does)
assert.equal(canCancel({ ...base, total: 0, paid: 1, paid_by: 'upi' }, now), true, 'fully covered by the reward');
// the other conditions still apply to every payment
assert.equal(canCancel({ ...base, paid: 0 }, Date.parse(cutoff) + 1), false, 'after the cutoff');
assert.equal(canCancel({ ...base, paid: 0, open: false }, now), false, 'being prepared');
assert.equal(canCancel({ ...base, paid: 0, sub_id: 7 }, now), false, 'a weekly delivery is skipped, not cancelled');
assert.equal(canCancel({ ...base, paid: 1, paid_by: 'wallet', cutoff: null }, now), false, 'no cutoff known');

// ---- the list: one card per date, earliest first, orders and weekly dates mixed, never a date twice ----
const u = (date, extra = {}) => ({ date, cutoff: '2026-12-01T00:00:00Z', locked: false, skipped: false, paused: false, ...extra });
const plan = { id: 7, day_closed: false, upcoming: [u('2026-12-26'), u('2027-01-02'), u('2027-01-09'), u('2027-01-16'), u('2027-01-23')] };
const orders = [
  { id: 1, date: '2027-01-02', status: 'placed', sub_id: null }, // a one-time order on a weekly date: one card with both
  { id: 2, date: '2026-12-29', status: 'placed', sub_id: null }, // a one-time order on another day
  { id: 3, date: '2027-01-09', status: 'made', sub_id: 7 }, // a weekly date that is already an order
  { id: 4, date: '2026-12-29', status: 'placed', sub_id: null }, // a second order on the same day
  { id: 5, date: '2026-12-19', status: 'delivered', sub_id: null }, // past: not in the list
  { id: 6, date: '2026-12-27', status: 'cancelled', sub_id: null }, // cancelled: not in the list
];
const days = upcomingDays(orders, [plan]);
assert.deepEqual(days.map(d => d.date), ['2026-12-26', '2026-12-29', '2027-01-02', '2027-01-09', '2027-01-16', '2027-01-23'], 'earliest first');
assert.equal(new Set(days.map(d => d.date)).size, days.length, 'no date twice');
const jan2 = days.find(d => d.date === '2027-01-02');
assert.deepEqual([jan2.plan.length, jan2.orders.map(o => o.id)], [1, [1]], 'weekly delivery and one-time order share the card');
assert.deepEqual(days.find(d => d.date === '2026-12-29').orders.map(o => o.id), [2, 4], 'two orders on one day: one card');
const jan9 = days.find(d => d.date === '2027-01-09');
assert.deepEqual([jan9.plan.length, jan9.orders.map(o => o.id)], [0, [3]], 'the weekly date shows as its order, not twice');
assert.ok(days.every(isComing));
assert.deepEqual(upcomingDays([], []), []);

// ---- skip and undo ----
const skipped = { ...plan, upcoming: plan.upcoming.map(x => x.date === '2026-12-26' ? { ...x, skipped: true } : x) };
const afterSkip = upcomingDays(orders, [skipped]);
const dec26 = afterSkip.find(d => d.date === '2026-12-26');
assert.ok(dec26, 'a skipped date keeps its card (with Undo skip)');
assert.deepEqual([dec26.plan.length, dec26.off.length], [0, 1]);
assert.equal(isComing(dec26), false, 'a skipped date is not the next delivery');
assert.equal(afterSkip.filter(d => d.date === '2026-12-26').length, 1);
// undo: the server answers the date as not skipped again, and it is a delivery again
const undone = upcomingDays(orders, [plan]).find(d => d.date === '2026-12-26');
assert.deepEqual([undone.plan.length, undone.off.length, isComing(undone)], [1, 0, true]);
// skipping the weekly part of a date with a one-time order: the order still comes, the weekly part shows as skipped
const skipJan2 = { ...plan, upcoming: plan.upcoming.map(x => x.date === '2027-01-02' ? { ...x, skipped: true } : x) };
const j2 = upcomingDays(orders, [skipJan2]).find(d => d.date === '2027-01-02');
assert.deepEqual([j2.plan.length, j2.off.length, j2.orders.length, isComing(j2)], [0, 1, 1, true]);

// ---- a paused plan: its dates leave the list unless something else comes that day ----
const paused = { ...plan, upcoming: plan.upcoming.map(x => ({ ...x, paused: true })) };
assert.deepEqual(upcomingDays(orders, [paused]).map(d => d.date), ['2026-12-29', '2027-01-02', '2027-01-09']);
assert.equal(upcomingDays(orders, [paused]).find(d => d.date === '2027-01-02').off.length, 1);
// a plan whose day has stopped is shown as a notice, not in the list
assert.deepEqual(upcomingDays([], [{ ...plan, day_closed: true }]), []);

// ---- Home's one line: Next delivery, Being prepared, On the way ----
const { homeLabel } = NaveraDeliveries;
const dayWith = status => ({ date: '2026-12-26', plan: [], off: [], orders: [{ id: 9, date: '2026-12-26', status }] });
assert.equal(homeLabel(dayWith('placed'), true), 'Next delivery', 'can still be changed');
assert.equal(homeLabel(dayWith('made'), false), 'Being prepared', 'too late to change');
assert.equal(homeLabel(dayWith('sourced'), false), 'Being prepared');
assert.equal(homeLabel(dayWith('out'), false), 'On the way', 'out for delivery');
assert.equal(homeLabel({ date: '2026-12-26', plan: [{}], off: [], orders: [] }, false), 'Being prepared', 'weekly date past its cutoff');

// ---- See all, month by month: paid and due count delivered orders only, never a cancelled one or a free sample ----
const { byMonth } = globalThis.NaveraDeliveries;
const months = byMonth([
  { date: '2026-12-26', status: 'cancelled', paid: 1, total: 165 },
  { date: '2026-12-19', status: 'delivered', paid: 0, total: 165 },
  { date: '2026-12-12', status: 'delivered', paid: 1, total: 330 },
  { date: '2026-11-06', status: 'delivered', paid: 0, total: 0, sample: true },
]);
assert.deepEqual(months.map(m => [m.month, m.paid, m.due, m.orders.length]), [['2026-12', 330, 165, 3], ['2026-11', 0, 0, 1]]);
assert.deepEqual(byMonth([]), []);
console.log('deliveries: all checks passed');
