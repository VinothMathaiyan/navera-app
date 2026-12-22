// End-to-end check of the money, batch and provider logic. Run: npm test
// Razorpay, MSG91 and WhatsApp are replaced by a local mock server, so no keys or internet are needed.
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const mock = { otps: {}, wa: [], rzp: [], n: 0 };
const mockSrv = http.createServer((req, res) => {
  let s = ''; req.on('data', d => s += d); req.on('end', () => {
    const u = new URL(req.url, 'http://x'), send = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/sms/otp') { mock.otps[u.searchParams.get('mobile').slice(2)] = u.searchParams.get('otp'); return send(200, { type: 'success' }); }
    if (u.pathname === '/rzp/orders') { const b = JSON.parse(s); mock.rzp.push({ ...b, auth: req.headers.authorization }); return send(200, { id: 'order_T' + (++mock.n), amount: b.amount }); }
    if (u.pathname === '/wa/111/messages') {
      const b = JSON.parse(s);
      if (b.to === '919876500009') return send(400, { error: 'blocked number' }); // simulates a send failure
      mock.wa.push({ to: b.to, text: b.template.components[0].parameters[0].text, tpl: b.template.name, auth: req.headers.authorization }); return send(200, { ok: 1 });
    }
    send(404, {});
  });
}).listen(0);
await new Promise(r => mockSrv.on('listening', r));
const M = `http://localhost:${mockSrv.address().port}`;
Object.assign(process.env, { DB: ':memory:', ADMIN_KEY: 'navera-admin', MSG91_AUTH_KEY: 'k', MSG91_TEMPLATE_ID: 't', MSG91_BASE: M + '/sms',
  RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 'sec', RAZORPAY_WEBHOOK_SECRET: 'whsec', RAZORPAY_BASE: M + '/rzp',
  WHATSAPP_TOKEN: 'wat', WHATSAPP_PHONE_ID: '111', WHATSAPP_TEMPLATE: 'navera_update', WHATSAPP_BASE: M + '/wa' });
const { start, clock, testHooks } = await import('./server.js');

const IST = t => Date.parse(t + '+05:30');
const sleep = ms => new Promise(r => setTimeout(r, ms));
clock.now = () => IST('2026-11-26T11:00:00'); // Thursday morning
const srv = await start(0);
const base = `http://localhost:${srv.address().port}`;
const call = async (m, p, b, h = {}, raw) => {
  const r = await fetch(base + '/api' + p, { method: m, headers: { 'content-type': 'application/json', ...h }, body: raw ?? (b ? JSON.stringify(b) : undefined) });
  return { s: r.status, j: await r.json() };
};
const admin = { 'x-admin-key': 'navera-admin' };
const signup = async (phone, name, ref) => {
  const o = await call('POST', '/otp', { phone });
  assert.equal(o.s, 200); assert.equal(o.j.dev_code, undefined); // real SMS path: code is never sent to the browser
  const { j } = await call('POST', '/login', { phone, code: mock.otps[phone], name, ref });
  const h = { authorization: 'Bearer ' + j.token };
  assert.equal((await call('PUT', '/me', { community_id: 1, flat: 'A-101' }, h)).s, 200);
  return { h, me: j.me };
};
const items = (a, b) => [{ variant_id: 1, qty: a }, { variant_id: 2, qty: b }].filter(i => i.qty); // 200g, 500g
const bal = async h => (await call('GET', '/me', null, h)).j.balance;

// ---- login by SMS: wrong codes lock the code, requests are rate limited ----
const rl = '9876599999';
const testStart = clock.now();
for (let i = 0; i < 3; i++) {
  clock.now = () => testStart + i * 30000;
  assert.equal((await call('POST', '/otp', { phone: rl })).s, 200);
  assert.equal((await call('POST', '/otp', { phone: '+91 ' + rl })).s, 429);
}
clock.now = () => testStart + 90000;
assert.equal((await call('POST', '/otp', { phone: rl })).s, 429);
for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/login', { phone: rl, code: '000000', name: 'X Y' })).s, 400);
assert.equal((await call('POST', '/login', { phone: rl, code: mock.otps[rl], name: 'X Y' })).s, 400); // code burned after 5 wrong tries

const formatted = '+91 (98765) 12345', national = '9876512345';
const issued = await call('POST', '/otp', { phone: formatted });
assert.equal(issued.j.phone, national);
assert.equal(issued.j.resend_seconds, 30);
assert.equal((await call('POST', '/otp', { phone: '1234' + national })).s, 400);
const credentials = { phone: formatted, code: mock.otps[national] };
assert.deepEqual((await call('POST', '/login', credentials)).j, { needs_name: true });
assert.equal((await call('POST', '/login', { ...credentials, name: 'Mira' })).j.me.name, 'Mira');
assert.equal((await call('POST', '/login', credentials)).s, 400); // The completed sign-in consumed the code.
const signedUpAt = clock.now();
clock.now = () => signedUpAt + 30000;
assert.equal((await call('POST', '/otp', { phone: national })).s, 200);
assert.equal((await call('POST', '/login', { phone: national, code: mock.otps[national] })).j.me.name, 'Mira');
clock.now = () => testStart;

// ---- catalog + slots: Sat 28, Sun 29, Mon 30 are open on Thursday ----
const cat = (await call('GET', '/catalog')).j;
assert.equal(testHooks.db.prepare('select descr from products where id=1').get().descr, 'Milk and lemon, nothing else. Prepared after your order.');
assert.equal(cat.products[0].variants[1].price, 400);
assert.equal(cat.pay_mode, 'razorpay');
assert.equal(cat.sub_discount_pct, 5);
const sl = (await call('GET', '/slots?community_id=1')).j;
assert.deepEqual(sl.slice(0, 3).map(s => s.date), ['2026-11-28', '2026-11-29', '2026-11-30']);

// ---- Customer A: one-time order, 1 x 200g + 2 x 500g, pay on delivery (no discount for one-time) ----
const A = await signup('9876543210', 'Asha Raman');
assert.equal((await call('POST', '/orders', { date: '2026-11-28', items: items(1, 2), pay: 'cod' })).s, 401); // not signed in
const ordA = await call('POST', '/orders', { date: '2026-11-28', items: items(1, 2), pay: 'cod' }, A.h);
assert.equal(ordA.j.total, 165 + 800);
assert.equal((await call('POST', '/orders', { date: '2026-11-27', items: items(1, 0), pay: 'cod' }, A.h)).s, 409); // Friday is not a delivery day

// ---- Customer B: weekly repeat plan on Saturdays, 1 x 500g, paying from wallet, 5% repeat saving ----
const B = await signup('9876500001', 'Bala');
assert.equal((await call('POST', '/orders', { date: '2026-11-28', items: items(0, 1), pay: 'wallet' }, B.h)).s, 402); // empty wallet
assert.equal((await call('POST', '/admin/wallet', { phone: '9876500001', amount: 1000 }, admin)).j.balance, 1000);
const sub = (await call('POST', '/subs', { date: '2026-11-28', items: items(0, 1), every: 1, pay: 'wallet' }, B.h)).j;
const so = (await call('GET', '/subs', null, B.h)).j[0];
assert.equal(so.full_price, 400); assert.equal(so.saving, 20); assert.equal(so.per_delivery, 380);

// ---- batch calculator before cutoff: 3 x 500g + 1 x 200g = 1.7 kg paneer ----
let p = (await call('GET', '/admin/production?date=2026-11-28', null, admin)).j;
assert.equal(p.locked, false);
assert.equal(p.paneer_kg, 1.7);
assert.equal(p.milk_litres, +(1.7 / 0.16 * 1.05).toFixed(1)); // 11.2 L with 5% buffer
assert.equal(p.rows.find(r => r.label === '500 g').from_subs, 1);

// B skips this Saturday: batch drops to 1.2 kg
assert.equal((await call('POST', `/subs/${sub.id}/skip`, { date: '2026-11-28' }, B.h)).s, 200);
p = (await call('GET', '/admin/production?date=2026-11-28', null, admin)).j;
assert.equal(p.paneer_kg, 1.2);
assert.equal((await call('POST', `/subs/${sub.id}/skip`, { date: '2026-11-29' }, B.h)).s, 400); // not a plan day
assert.equal(await bal(B.h), 1000); // nothing charged yet

// ---- Friday 7 pm: Saturday is locked ----
clock.now = () => IST('2026-11-27T19:00:00');
assert.equal((await call('POST', '/orders', { date: '2026-11-28', items: items(1, 0), pay: 'cod' }, A.h)).s, 409);
assert.equal((await call('POST', `/subs/${sub.id}/skip`, { date: '2026-11-28', undo: true }, B.h)).s, 409); // too late to change
p = (await call('GET', '/admin/production?date=2026-11-28', null, admin)).j;
assert.equal(p.locked, true);
assert.equal(p.paneer_kg, 1.2); // final: only A's order, B's skip honoured

// ---- B's plan becomes a real order and reserves its discounted price until delivery ----
clock.now = () => IST('2026-12-04T19:00:00');
p = (await call('GET', '/admin/production?date=2026-12-05', null, admin)).j;
assert.equal(p.paneer_kg, 0.5);
assert.equal(await bal(B.h), 1000);
assert.equal((await call('GET','/wallet/summary',null,B.h)).j.available,620);
const bo = (await call('GET', '/orders', null, B.h)).j[0];
assert.equal(bo.paid, 0); assert.equal(bo.discount, 20); assert.equal(bo.total, 380);
await call('GET', '/admin/production?date=2026-12-05', null, admin); // calling again must not double charge
assert.equal((await call('GET','/wallet/summary',null,B.h)).j.reserved,380);

// ---- order stages: made > out > delivered, with customer messages; cannot go backwards ----
const d = (await call('GET', '/admin/delivery?date=2026-11-28', null, admin)).j;
assert.equal(d.length, 1);
assert.equal((await call('POST', '/admin/batch/made', { date: '2026-11-28' }, admin)).j.n, 1);
assert.equal((await call('GET', '/orders', null, A.h)).j.find(o => o.id === d[0].id).status, 'made');
await call('POST', `/admin/orders/${d[0].id}`, { stage: 'out' }, admin);
await call('POST', `/admin/orders/${d[0].id}`, { stage: 'made' }, admin); // ignored
assert.equal((await call('GET', '/orders', null, A.h)).j.find(o => o.id === d[0].id).status, 'out');
assert.equal((await call('POST', '/admin/orders/' + d[0].id, { stage: 'bogus' }, admin)).s, 400);
await call('POST', `/admin/orders/${d[0].id}`, { delivered: true }, admin);
const ad = (await call('GET', '/orders', null, A.h)).j.find(o => o.id === d[0].id);
assert.equal(ad.status, 'delivered'); assert.ok(ad.made_at && ad.out_at && ad.delivered_at);
assert.equal((await call('GET', '/admin/dues', null, admin)).j.length, 1);
await call('POST', `/admin/orders/${d[0].id}`, { paid: true }, admin);
assert.equal((await call('GET', '/admin/dues', null, admin)).j.length, 0);

// ---- WhatsApp: messages went out automatically through the template API ----
await sleep(300);
assert.ok(mock.wa.some(m => m.to === '919876543210' && m.text.includes('freshly made')));
assert.ok(mock.wa.some(m => m.to === '919876543210' && m.text.includes('delivered')));
assert.ok(mock.wa.every(m => m.tpl === 'navera_update' && m.auth === 'Bearer wat'));
assert.ok(mock.wa.some(m => m.to === '919876500001' && m.text.includes('locked in')));
assert.equal((await call('GET', '/admin/messages', null, admin)).j.length, 0); // nothing waiting
// a failed send stays in the owner's outbox
clock.now = () => IST('2026-11-26T12:00:00');
const W = await signup('9876500009', 'Wilma');
assert.equal((await call('POST', '/orders', { date: '2026-11-29', items: items(1, 0), pay: 'cod' }, W.h)).s, 200);
await sleep(300);
assert.ok((await call('GET', '/admin/messages', null, admin)).j.some(m => m.phone === '9876500009' && m.text.includes('confirmed')));
// the Milk sourced message describes the milk in the website's words
const wo = (await call('GET', '/orders', null, W.h)).j[0];
await call('POST', '/admin/orders/' + wo.id, { stage: 'sourced' }, admin); await sleep(300);
const wm = (await call('GET', '/admin/messages', null, admin)).j.filter(m => m.phone === '9876500009').map(m => m.text);
assert.ok(wm.includes('Hi Wilma, free-roaming cow milk has been sourced for your Navera Fresh order #' + wo.id + '.'), JSON.stringify(wm));
assert.ok(!wm.some(t => /partner farmers/.test(t)));

// ---- reviews + trust page ----
assert.equal((await call('POST', '/reviews', { order_id: bo.id, rating: 5 }, B.h)).s, 409); // B's order is not delivered
await call('POST', '/admin/orders/'+bo.id, {delivered:true}, admin);
assert.equal(await bal(B.h),620);
assert.equal((await call('POST', '/reviews', { order_id: d[0].id, rating: 6 }, A.h)).s, 400);
assert.equal((await call('POST', '/reviews', { order_id: d[0].id, rating: 4, text: 'Very fresh' }, A.h)).s, 200);
assert.equal((await call('POST', '/reviews', { order_id: d[0].id, rating: 5 }, A.h)).s, 409); // one review per order
let t = (await call('GET', '/trust')).j;
assert.equal(t.count, 1); assert.equal(t.avg, 4); assert.equal(t.reviews[0].name, 'Asha'); // first name only
assert.ok(t.certs[0].startsWith('FSSAI'));
await call('PUT', '/admin/trust', { story: 'Our farm story', certs: 'FSSAI Lic. No. 1\nOrganic cert 2' }, admin);
const hide = (await call('GET', '/admin/trust', null, admin)).j.reviews[0];
await call('POST', `/admin/reviews/${hide.id}`, { approved: false }, admin);
t = (await call('GET', '/trust')).j;
assert.equal(t.count, 0); assert.equal(t.story, 'Our farm story'); assert.equal(t.certs.length, 2);

// ---- referral: both sides get the bonus when the new customer's first order is delivered ----
const refCode = A.me.ref_code;
assert.match(refCode, /^[0-9A-F]{6}$/);
clock.now = () => IST('2026-11-26T12:00:00');
const Dd = await signup('9876500003', 'Devi', refCode.toLowerCase());
const od = (await call('POST', '/orders', { date: '2026-11-29', items: items(1, 0), pay: 'cod' }, Dd.h)).j;
const before = await bal(A.h);
await call('POST', `/admin/orders/${od.id}`, { delivered: true }, admin);
assert.equal(await bal(Dd.h), 50); assert.equal(await bal(A.h), before + 50);
const od2 = (await call('POST', '/orders', { date: '2026-11-30', items: items(1, 0), pay: 'cod' }, Dd.h)).j;
await call('POST', `/admin/orders/${od2.id}`, { delivered: true }, admin); // second delivery: no second bonus
assert.equal(await bal(Dd.h), 50);

// ---- Razorpay: order created server-side, signature verified, credited exactly once ----
const C = await signup('9876500002', 'Chitra');
assert.equal((await call('POST', '/pay/create', { amount: 10 }, C.h)).s, 400); // below minimum
const pc = (await call('POST', '/pay/create', { amount: 500 }, C.h)).j;
assert.equal(pc.amount, 50000); assert.equal(pc.key, 'rzp_test_x'); assert.equal(mock.rzp[0].amount, 50000);
assert.equal(mock.rzp[0].auth, 'Basic ' + Buffer.from('rzp_test_x:sec').toString('base64'));
const sig = (o, pay) => crypto.createHmac('sha256', 'sec').update(`${o}|${pay}`).digest('hex');
assert.equal((await call('POST', '/pay/verify', { razorpay_order_id: pc.order_id, razorpay_payment_id: 'pay_1', razorpay_signature: 'fake' }, C.h)).s, 400);
assert.equal(await bal(C.h), 0);
assert.equal((await call('POST', '/pay/verify', { razorpay_order_id: pc.order_id, razorpay_payment_id: 'pay_1', razorpay_signature: sig(pc.order_id, 'pay_1') }, A.h)).s, 404); // someone else's payment
assert.equal((await call('POST', '/pay/verify', { razorpay_order_id: pc.order_id, razorpay_payment_id: 'pay_1', razorpay_signature: sig(pc.order_id, 'pay_1') }, C.h)).j.balance, 500);
await call('POST', '/pay/verify', { razorpay_order_id: pc.order_id, razorpay_payment_id: 'pay_1', razorpay_signature: sig(pc.order_id, 'pay_1') }, C.h); // replay
assert.equal(await bal(C.h), 500);
// webhook for a customer who closed the page after paying; also safe if it arrives twice
const pc2 = (await call('POST', '/pay/create', { amount: 200 }, C.h)).j;
const hook = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_2', order_id: pc2.order_id } } } });
const hs = crypto.createHmac('sha256', 'whsec').update(hook).digest('hex');
assert.equal((await call('POST', '/pay/webhook', null, { 'x-razorpay-signature': 'bad' }, hook)).s, 401);
assert.equal(await bal(C.h), 500);
assert.equal((await call('POST', '/pay/webhook', null, { 'x-razorpay-signature': hs }, hook)).s, 200);
assert.equal((await call('POST', '/pay/webhook', null, { 'x-razorpay-signature': hs }, hook)).s, 200);
assert.equal(await bal(C.h), 700);
assert.equal((await call('POST', '/wallet/topup', { amount: 500 }, C.h)).s, 403); // test top-up is off once Razorpay is on

// ---- cancellation before cutoff releases the reservation; admin routes need the key ----
const oc = (await call('POST', '/orders', { date: '2026-11-29', items: items(0, 1), pay: 'wallet' }, C.h)).j;
assert.equal(await bal(C.h), 700);
assert.equal((await call('GET','/wallet/summary',null,C.h)).j.available,300);
assert.equal((await call('POST', `/orders/${oc.id}/cancel`, {}, C.h)).s, 200);
assert.equal(await bal(C.h), 700);
assert.equal((await call('GET', '/admin/production?date=2026-11-28')).s, 401);

// ---- Task 1: profile fields are validated, saved and returned; referral numbers for the Refer & Earn page ----
const P = C.h;
const put = b => call('PUT', '/me', b, P);
assert.equal((await put({ email: 'not-an-email' })).s, 400);
assert.equal((await put({ gender: 'robot' })).s, 400);
assert.equal((await put({ dob: '2999-01-01' })).s, 400);   // future
assert.equal((await put({ dob: '2026-02-31' })).s, 400);   // not a real date
assert.equal((await put({ family: 0 })).s, 400);
assert.equal((await put({ family: 21 })).s, 400);
assert.equal((await put({ name: 'A' })).s, 400);
const saved = (await put({ name: 'Chitra Devi', email: 'chitra@example.com', gender: 'female', dob: '1995-06-15', family: 4, flat: 'C-12' })).j;
assert.deepEqual([saved.name, saved.email, saved.gender, saved.dob, saved.family, saved.flat], ['Chitra Devi', 'chitra@example.com', 'female', '1995-06-15', 4, 'C-12']);
assert.equal((await call('GET', '/me', null, P)).j.dob, '1995-06-15'); // persisted
assert.equal((await put({ email: '' })).j.email, '');               // can be cleared
assert.equal((await put({ name: 'Chitra Devi' })).j.family, 4);       // fields not sent are kept
const rf = (await call('GET', '/referrals', null, A.h)).j;           // Asha referred Devi, whose first order was delivered
assert.equal(rf.code, A.me.ref_code); assert.equal(rf.joined, 1); assert.equal(rf.pending, 0); assert.equal(rf.earned, 50);
const E = await signup('9876500004', 'Esha', A.me.ref_code);        // joined, no delivery yet
const rf2 = (await call('GET', '/referrals', null, A.h)).j;
assert.equal(rf2.joined, 2); assert.equal(rf2.pending, 1);
assert.equal((await call('GET', '/referrals')).s, 401);

// ---- feedback round: subscription actions, safe retries, order detail, wallet labels, reminders, notification choices ----
const { sendReminders } = await import('./server.js');
clock.now = () => IST('2026-11-26T12:00:00');
const F = await signup('9876500005', 'Farah');
const fs1 = (await call('POST', '/subs', { date: '2026-11-29', items: items(1, 0), every: 1, pay: 'cod' }, F.h)).j;
const patch = (b, id = fs1.id) => call('PATCH', `/subs/${id}`, b, F.h);
assert.equal((await patch({ action: 'pause', days: 0 })).s, 400);
const paused = (await patch({ action: 'pause', days: 14 })).j;
assert.equal(paused.paused_until, '2026-12-10');
assert.ok(paused.upcoming.slice(0, 2).every(u => u.paused)); // 29 Nov and 6 Dec are paused, 13 Dec is not
assert.equal(paused.next_delivery, '2026-12-13');
assert.equal((await patch({ action: 'resume' })).j.paused_until, null);
// "Until I resume": no end date, every upcoming delivery paused, nothing to deliver next
const open = (await patch({ action: 'pause', until: 'resume' })).j;
assert.equal(open.paused, true); assert.equal(open.paused_open, true);
assert.ok(open.upcoming.length === 5 && open.upcoming.every(u => u.paused));
assert.equal(open.next_delivery, null);
assert.ok(!(await call('GET', '/admin/production?date=2026-11-29', null, admin)).j.rows.some(r => r.label === '200 g' && r.from_subs)); // not counted in the batch
const back = (await patch({ action: 'resume' })).j; // resume brings the next open delivery back
assert.equal(back.paused_until, null); assert.equal(back.paused, false); assert.equal(back.paused_open, false);
assert.equal(back.next_delivery, '2026-11-29'); assert.ok(back.upcoming.every(u => !u.paused));
// pause by number of deliveries: exactly those dates, and the restart date (plan runs Sundays from 29 Nov)
const pausedDates = s => s.upcoming.filter(u => u.paused).map(u => u.date);
const p2 = (await patch({ action: 'pause', deliveries: 2 })).j;
assert.deepEqual(pausedDates(p2), ['2026-11-29', '2026-12-06']);
assert.equal(p2.back_on, '2026-12-13'); assert.equal(p2.next_delivery, '2026-12-13'); assert.equal(p2.paused, true); assert.equal(p2.paused_open, false);
await patch({ action: 'resume' });
const p3 = (await patch({ action: 'pause', deliveries: 3 })).j;
assert.deepEqual(pausedDates(p3), ['2026-11-29', '2026-12-06', '2026-12-13']);
assert.equal(p3.back_on, '2026-12-20'); assert.equal(p3.next_delivery, '2026-12-20');
const r3 = (await patch({ action: 'resume' })).j;
assert.deepEqual(pausedDates(r3), []); assert.equal(r3.back_on, null); assert.equal(r3.paused_from, null);
for (const deliveries of [0, 13, 1.5, 'x']) assert.equal((await patch({ action: 'pause', deliveries })).s, 400);
const wk = (await patch({ action: 'pause', days: 7 })).j; // week-based pauses still work, and say when deliveries restart
assert.equal(wk.paused_until, '2026-12-03'); assert.deepEqual(pausedDates(wk), ['2026-11-29']); assert.equal(wk.back_on, '2026-12-06');
await patch({ action: 'resume' });
// weekly only: new plans every 2 or 4 weeks are refused, and a plan cannot be switched to them
for (const every of [2, 4, '2', 0]) assert.equal((await call('POST', '/subs', { date: '2026-11-29', items: items(1, 0), every, pay: 'cod' }, F.h)).s, 400);
assert.equal((await patch({ action: 'every', every: 2 })).s, 400);
assert.equal((await call('PUT', `/subs/${fs1.id}`, { every: 4 }, F.h)).s, 400);
assert.equal((await call('GET', '/subs', null, F.h)).j.length, 1); // nothing was created by the refused requests
assert.equal((await call('GET', '/catalog')).j.cutoff_hour, 18);
const upd = (await patch({ action: 'items', items: items(2, 1) })).j;
assert.equal(upd.items.length, 2); assert.equal(upd.change_from, '2026-11-29'); // changes reach the first delivery not yet locked
assert.equal((await patch({ action: 'items', items: [] })).s, 400);
assert.equal((await patch({ action: 'nonsense' })).s, 400);
assert.equal((await call('PATCH', `/subs/${fs1.id}`, { action: 'pause', days: 7 }, A.h)).s, 404); // not someone else's plan
// wallet pays a plan only when the available balance covers one delivery (Farah has no wallet money)
assert.equal((await call('PUT', `/subs/${fs1.id}`, { pay: 'wallet' }, F.h)).s, 402);
assert.equal((await call('GET', '/subs', null, F.h)).j[0].pay_method, 'cod');
assert.equal((await call('POST', `/subs/${fs1.id}/skip`, { date: '2026-11-29' }, F.h)).j.upcoming[0].skipped, true);
assert.equal((await call('POST', `/subs/${fs1.id}/skip`, { date: '2026-11-29', undo: true }, F.h)).j.upcoming[0].skipped, false);

// reminders: one message per delivery, a day before the cutoff, only if the customer wants them
const remMsgs = () => mock.wa.filter(m => m.to === '919876500005' && m.text.includes('coming up'));
clock.now = () => IST('2026-11-28T17:00:00'); // cutoff for 29 Nov is 28 Nov 6 pm; a reminder is due from 27 Nov 6 pm
sendReminders(); sendReminders(); await sleep(300);
assert.equal(remMsgs().length, 1); // not sent twice
assert.ok(remMsgs()[0].text.includes('Sun, 29 Nov'));
const F2 = await signup('9876500006', 'Fiona');
await call('POST', '/subs', { date: '2026-11-29', items: items(1, 0), every: 1, pay: 'cod' }, F2.h);
assert.equal((await call('PUT', '/me/notifications', { sub_reminders: false }, F2.h)).j.notif.sub_reminders, false);
sendReminders(); await sleep(300);
assert.ok(!mock.wa.some(m => m.to === '919876500006' && m.text.includes('coming up'))); // opted out
assert.equal((await call('PATCH', `/subs/${fs1.id}`, { action: 'cancel' }, F.h)).s, 200);
assert.equal((await call('GET', '/subs', null, F.h)).j.length, 0);

// the same checkout sent twice (double tap, bad connection) creates one order
clock.now = () => IST('2026-11-26T12:00:00');
const G = await signup('9876500007', 'Gita');
const o1 = await call('POST', '/orders', { date: '2026-11-29', items: items(1, 0), pay: 'cod', client_ref: 'abc-1' }, G.h);
const o2 = await call('POST', '/orders', { date: '2026-11-29', items: items(1, 0), pay: 'cod', client_ref: 'abc-1' }, G.h);
assert.equal(o1.j.id, o2.j.id); assert.equal((await call('GET', '/orders', null, G.h)).j.length, 1);
// online payment confirmed twice (verify retried) also gives one order
const pcG = (await call('POST', '/orders/pay/create', { date: '2026-11-29', items: items(1, 0) }, G.h)).j;
assert.equal(pcG.amount, 16500);
const vb = { date: '2026-11-29', items: items(1, 0), razorpay_order_id: pcG.order_id, razorpay_payment_id: 'pay_9', razorpay_signature: sig(pcG.order_id, 'pay_9') };
const v1 = await call('POST', '/orders/pay/verify', vb, G.h), v2 = await call('POST', '/orders/pay/verify', vb, G.h);
assert.equal(v1.s, 200); assert.equal(v1.j.id, v2.j.id);
assert.equal((await call('POST', '/orders/pay/verify', { ...vb, razorpay_signature: 'bad' }, G.h)).s, 400);
assert.equal((await call('GET', '/orders', null, G.h)).j.length, 2);

// order detail: lines, cutoff and cancellation eligibility; wallet shows what each entry is
const gl = (await call('GET', '/orders', null, G.h)).j;
assert.deepEqual(gl[0].detail.map(l => [l.name, l.label, l.qty, l.price, l.kind]), [['Fresh Paneer', '200 g', 1, 165, 'paneer']]);
assert.equal(gl[0].cutoff, new Date(IST('2026-11-28T18:00:00')).toISOString());
assert.equal(gl[0].paid_by, 'upi'); assert.equal(gl[0].can_cancel, false); // paid by UPI: cancelled on WhatsApp, refunded by hand
const wc = (await call('GET', '/wallet', null, C.h)).j;
assert.ok(wc.tx.some(t => t.kind === 'added'));
assert.ok(!wc.tx.some(t => t.order_id === oc.id)); // cancelled before any debit
const wd = (await call('GET', '/wallet', null, Dd.h)).j; // Devi got a referral welcome bonus
assert.equal(wd.promo_received, 50); assert.ok(wd.tx.some(t => t.kind === 'promo'));
assert.equal((await call('GET', '/me', null, G.h)).j.notif.offers, true);

// farm page photos come from public/farm (none by default); the story text is the reviewed wording
const tr = (await call('GET', '/trust')).j;
assert.deepEqual(tr.images, []);

// pausing after the cutoff: the delivery already being prepared still arrives, the count starts from the one after
clock.now = () => IST('2026-11-26T12:00:00');
const H = await signup('9876500008', 'Hema');
const hPlan = (await call('POST', '/subs', { date: '2026-11-29', items: items(0, 1), every: 1, pay: 'cod' }, H.h)).j;
clock.now = () => IST('2026-11-28T19:00:00'); // cutoff for Sun 29 Nov was 6 pm on the 28th
const hp = (await call('PATCH', `/subs/${hPlan.id}`, { action: 'pause', deliveries: 2 }, H.h)).j;
assert.equal(hp.upcoming[0].date, '2026-11-29'); assert.equal(hp.upcoming[0].locked, true); assert.equal(hp.upcoming[0].paused, false);
assert.deepEqual(hp.upcoming.filter(u => u.paused).map(u => u.date), ['2026-12-06', '2026-12-13']);
assert.equal(hp.next_delivery, '2026-11-29'); assert.equal(hp.back_on, '2026-12-20');
await call('GET', '/admin/production?date=2026-11-29', null, admin); // the cutoff has passed, so the plan becomes a real order
assert.ok((await call('GET', '/orders', null, H.h)).j.some(o => o.sub_id === hPlan.id && o.date === '2026-11-29'));
const hu = (await call('PATCH', `/subs/${hPlan.id}`, { action: 'pause', until: 'resume' }, H.h)).j; // "Until I resume" also spares it
assert.equal(hu.upcoming[0].paused, false); assert.ok(hu.upcoming.slice(1).every(u => u.paused)); assert.equal(hu.back_on, null);

// ---- Deliveries tab: one weekly plan per customer, paneer only; ghee comes once with a delivery ----
clock.now = () => IST('2026-11-26T12:00:00');
const J = await signup('9876500031', 'Jaya');
const ghee = id => [{ variant_id: id, qty: 1 }]; // variants 3 and 4 are ghee
assert.equal((await call('POST', '/subs', { date: '2026-11-28', items: ghee(3), every: 1, pay: 'cod' }, J.h)).s, 400); // no ghee in a weekly plan
assert.equal((await call('POST', '/subs', { date: '2026-11-28', items: [...items(1, 0), ...ghee(3)], every: 1, pay: 'cod' }, J.h)).s, 400);
assert.equal((await call('POST', '/subs', { date: '2026-11-28', items: items(1, 0), every: 1, pay: 'wallet' }, J.h)).s, 402); // empty wallet
// paneer every week, ghee once with the first delivery; the 5% saving is on the paneer only
const jp = (await call('POST', '/subs', { date: '2026-11-28', items: items(1, 0), extra: ghee(3), every: 1, pay: 'cod' }, J.h)).j;
let js = (await call('GET', '/subs', null, J.h)).j[0];
assert.equal(js.per_delivery, 157); assert.deepEqual(js.items.map(i => i.variant_id), [1]);
let jo = (await call('GET', '/orders', null, J.h)).j;
assert.equal(jo.length, 1); assert.equal(jo[0].id, jp.order_id); assert.equal(jo[0].date, '2026-11-28'); assert.equal(jo[0].total, 350); assert.equal(jo[0].sub_id, null);
// a second "Every week" never makes a second plan: it is refused, and 'add' puts the items into the plan from its next delivery
assert.equal((await call('POST', '/subs', { date: '2026-11-28', items: items(1, 0), every: 1, pay: 'cod' }, J.h)).s, 409);
assert.equal((await call('PATCH', `/subs/${jp.id}`, { action: 'add', items: ghee(4) }, J.h)).s, 400); // ghee cannot join a plan
assert.equal((await call('PATCH', `/subs/${jp.id}`, { action: 'add', items: items(1, 1), date: '2026-12-05' }, J.h)).s, 409); // stale date
await call('POST', `/subs/${jp.id}/skip`, { date: '2026-11-28' }, J.h); // skipped: the next real delivery is 5 Dec
const ja = (await call('PATCH', `/subs/${jp.id}`, { action: 'add', items: items(1, 1), extra: ghee(4), date: '2026-12-05', pay: 'cod' }, J.h)).j;
assert.equal(ja.added_from, '2026-12-05'); assert.deepEqual(ja.items.map(i => [i.variant_id, i.qty]), [[1, 2], [2, 1]]);
assert.equal(ja.per_delivery, 730 - Math.round(730 * 0.05));
assert.equal((await call('GET', '/subs', null, J.h)).j.length, 1);
jo = (await call('GET', '/orders', null, J.h)).j;
assert.ok(jo.some(o => o.id === ja.order_id && o.date === '2026-12-05' && o.total === 680));
// Manage > Change items: ghee cannot be added to a plan
assert.equal((await call('PATCH', `/subs/${jp.id}`, { action: 'items', items: [...items(1, 0), ...ghee(3)] }, J.h)).s, 400);
assert.equal((await call('PATCH', `/subs/${jp.id}`, { action: 'items', items: items(1, 1) }, J.h)).s, 200);
// wallet-short weekly delivery: not charged, Pay on delivery, marked so the app can say so
await call('POST', '/admin/wallet', { phone: '9876500031', amount: 200 }, admin);
assert.equal((await call('PUT', `/subs/${jp.id}`, { pay: 'wallet' }, J.h)).s, 402); // ₹200 does not cover ₹694
assert.equal((await call('PATCH', `/subs/${jp.id}`, { action: 'items', items: items(1, 0) }, J.h)).s, 200); // back to ₹157
assert.equal((await call('PUT', `/subs/${jp.id}`, { pay: 'wallet' }, J.h)).j.pay_method, 'wallet');
await call('POST', '/admin/wallet', { phone: '9876500031', amount: -100 }, admin); // the wallet runs short before the cutoff
clock.now = () => IST('2026-12-04T19:00:00');
await call('GET', '/admin/production?date=2026-12-05', null, admin);
const short = (await call('GET', '/orders', null, J.h)).j.find(o => o.sub_id === jp.id && o.date === '2026-12-05');
assert.equal(short.pay_method, 'cod'); assert.equal(short.paid, 0); assert.equal(short.wallet_short, 1);
assert.equal(await bal(J.h), 100); // nothing debited

// once the wallet covers it again, the short delivery (not yet being prepared) goes back to the wallet and the notice goes away
await call('POST', '/admin/wallet', { phone: '9876500031', amount: 100 }, admin);
const reclaimed = (await call('GET', '/orders', null, J.h)).j.find(o => o.id === short.id);
assert.equal(reclaimed.pay_method, "wallet"); assert.equal(reclaimed.wallet_short, 0); assert.equal(reclaimed.paid, 0);
assert.equal((await call('GET', '/me', null, J.h)).j.available, 200 - short.total); // now reserved
// a wallet plan cannot grow past what the wallet covers for one delivery, by adding at checkout or by changing items
let r = await call('PATCH', `/subs/${jp.id}`, { action: 'add', items: items(1, 0) }, J.h);
assert.equal(r.s, 402); assert.match(r.j.error, /does not cover one delivery at ₹313/);
assert.equal((await call('PATCH', `/subs/${jp.id}`, { action: 'items', items: items(2, 0) }, J.h)).s, 402);
assert.equal((await call('PUT', `/subs/${jp.id}`, { items: items(2, 0) }, J.h)).s, 402);
// checkout and the server look as far ahead for the plan's next delivery: 5 Dec is being prepared, so 12 Dec
let ps = (await call('GET', '/subs', null, J.h)).j[0];
assert.equal(ps.next_open, '2026-12-12'); assert.equal(ps.day_closed, false);
// adding to a plan needs a delivery address, like every other order: only the apartment choice (as in Supabase)
r = await call('PUT', '/me', { flat: '' }, J.h); assert.equal(r.s, 200); assert.equal(r.j.flat, null); // the flat is optional
const jMe = (await call('GET', '/me', null, J.h)).j;
testHooks.db.prepare('update users set community_id=null where id=?').run(jMe.id); // an older account with no apartment chosen
r = await call('PATCH', `/subs/${jp.id}`, { action: 'add', items: items(1, 0), pay: 'cod' }, J.h);
assert.equal(r.s, 400); assert.match(r.j.error, /Add your delivery address first/);
testHooks.db.prepare('update users set community_id=? where id=?').run(jMe.community_id, jMe.id);
await call('PUT', '/me', { flat: 'A-101' }, J.h);
// "None of these days work?": the request is saved and never blocks anything
r = await call('POST', '/day-requests', { day: 3, note: 'Wednesday evenings suit us' }, J.h);
assert.equal(r.s, 200);
assert.equal((await call('POST', '/day-requests', { day: 7 }, J.h)).s, 400);
assert.equal((await call('POST', '/day-requests', { day: 2, note: 'x'.repeat(201) }, J.h)).s, 400);
let reqs = (await call('GET', '/admin/day-requests', null, admin)).j;
assert.equal(reqs[0].reason, 'asked'); assert.equal(reqs[0].day, 3); assert.equal(reqs[0].note, 'Wednesday evenings suit us');
assert.equal(reqs[0].phone, '9876500031'); assert.equal(reqs[0].community, 'Casagrand Irene'); assert.match(reqs[0].link, /^https:\/\/wa\.me\/919876500031\?text=/);
assert.equal((await call('GET', '/day-requests', null, J.h)).s, 404); // customers cannot read the list
// skip 19 Dec, then the apartment stops every day: with nowhere to move, the plan stays, adding is refused with the reason
await call('POST', `/subs/${jp.id}/skip`, { date: '2026-12-19' }, J.h);
const once = (await call('POST', '/orders', { date: '2026-12-26', items: items(0, 1), pay: 'cod' }, J.h)).j; // a one-time Saturday order
await call('PUT', '/admin/communities/1', { days: '' }, admin);
// the one-time order is left as it is, and the team gets a row for it (once, however often the days are saved)
let onceRows = (await call('GET', '/admin/day-requests', null, admin)).j.filter(x => x.order_id === once.id);
assert.equal(onceRows.length, 1); assert.equal(onceRows[0].reason, 'one-time order on stopped day'); assert.equal(onceRows[0].day, 6);
assert.equal(onceRows[0].phone, '9876500031'); assert.match(onceRows[0].note, new RegExp(`Order #${once.id}`));
await call('PUT', '/admin/communities/1', { days: '' }, admin);
assert.equal((await call('GET', '/admin/day-requests', null, admin)).j.filter(x => x.order_id === once.id).length, 1);
let onceNow = (await call('GET', '/orders', null, J.h)).j.find(o => o.id === once.id);
assert.equal(onceNow.date, '2026-12-26'); assert.equal(onceNow.status, 'placed'); // not moved, not cancelled
ps = (await call('GET', '/subs', null, J.h)).j[0];
assert.equal(ps.day_closed, true); assert.equal(ps.start_date, '2026-11-28'); assert.equal(ps.moved_from, null);
r = await call('PATCH', `/subs/${jp.id}`, { action: 'add', items: items(1, 0), pay: 'cod' }, J.h);
assert.equal(r.s, 409); assert.equal(r.j.error, 'Saturday deliveries have stopped for your apartment. Pick a new day.');
// no order is created for a day the apartment no longer delivers on
clock.now = () => IST('2026-12-11T19:00:00'); // Saturday 12 Dec is past its cutoff
let dl = (await call('GET', '/admin/delivery?date=2026-12-12', null, admin)).j;
assert.equal(dl.some(o => o.phone === '9876500031'), false);
// Sunday and Monday open again: the plan moves to the next delivery day (Sun 13 Dec), the skipped week stays skipped
await call('PUT', '/admin/communities/1', { days: '0,1' }, admin);
ps = (await call('GET', '/subs', null, J.h)).j[0];
assert.equal(ps.start_date, '2026-12-13'); assert.equal(ps.day_closed, false); assert.equal(ps.moved_from, 6); assert.equal(ps.moved_reason, 'stopped');
assert.deepEqual(ps.upcoming.slice(0, 2).map(u => [u.date, u.skipped]), [['2026-12-13', true], ['2026-12-20', false]]);
assert.equal(ps.next_delivery, '2026-12-20'); assert.equal(ps.next_open, '2026-12-20');
reqs = (await call('GET', '/admin/day-requests', null, admin)).j.filter(x => x.reason === 'day stopped' && x.phone === '9876500031');
assert.equal(reqs.length, 1); assert.equal(reqs[0].day, 6); // the team can follow up
await call('GET', '/subs', null, J.h); // moving happens once
assert.equal((await call('GET', '/admin/day-requests', null, admin)).j.filter(x => x.reason === 'day stopped' && x.phone === '9876500031').length, 1);
// orders are created only on real delivery days: Sunday 20 Dec, never Saturday 19 Dec
clock.now = () => IST('2026-12-19T19:00:00');
dl = (await call('GET', '/admin/delivery?date=2026-12-19', null, admin)).j;
assert.equal(dl.some(o => o.phone === '9876500031'), false);
dl = (await call('GET', '/admin/delivery?date=2026-12-20', null, admin)).j;
assert.equal(dl.filter(o => o.phone === '9876500031').length, 1);
assert.equal((await call('GET', '/orders', null, J.h)).j.filter(o => o.sub_id === jp.id && ['2026-12-12', '2026-12-19'].includes(o.date)).length, 0);
// Change day: the notice goes, and a pause moves with its deliveries (27 Dec and 3 Jan become Mon 21 and Mon 28 Dec)
await call('PATCH', `/subs/${jp.id}`, { action: 'pause', deliveries: 2 }, J.h);
ps = (await call('PATCH', `/subs/${jp.id}`, { action: 'day', day: 1 }, J.h)).j;
assert.equal(ps.start_date, '2026-12-21'); assert.equal(ps.moved_from, null);
assert.equal(ps.paused_from, '2026-12-21'); assert.equal(ps.paused_until, '2026-12-28'); assert.equal(ps.next_delivery, '2027-01-04');
await call('PATCH', `/subs/${jp.id}`, { action: 'resume' }, J.h);
await call('PUT', '/admin/communities/1', { days: '6,0,1' }, admin);
// a customer moves to an apartment that does not deliver on the plan's weekday: the plan moves, and says why
const K = await signup('9876500041', 'Kiran');
const kp = (await call('POST', '/subs', { date: '2026-12-26', items: items(1, 0), every: 1, pay: 'cod' }, K.h)).j;
await call('PUT', '/admin/communities/2', { days: '0,1' }, admin);
assert.equal((await call('PUT', '/me', { community_id: 2 }, K.h)).s, 200);
let kps = (await call('GET', '/subs', null, K.h)).j.find(x => x.id === kp.id);
assert.equal(kps.start_date, '2026-12-21'); assert.equal(kps.moved_from, 6); assert.equal(kps.moved_reason, 'apartment');
const kreq = (await call('GET', '/admin/day-requests', null, admin)).j.filter(x => x.phone === '9876500041');
assert.deepEqual(kreq.map(x => [x.reason, x.day]), [['changed apartment', 6]]);
await call('PUT', '/admin/communities/2', { days: '6,0,1' }, admin);

// Change day after the cutoff: the delivery already being prepared on the old day still gets its order
clock.now = () => IST('2026-12-24T12:00:00'); // Thursday
const Q = await signup('9876500042', 'Qadir');
await call('POST', '/admin/wallet', { phone: '9876500042', amount: 100 }, admin); // less than one delivery
const qp = (await call('POST', '/subs', { date: '2026-12-26', items: items(1, 0), every: 1, pay: 'cod' }, Q.h)).j;
await testHooks.db.prepare("update subs set pay_method='wallet' where id=?").run(qp.id); // a wallet plan that has run short
clock.now = () => IST('2026-12-25T19:00:00'); // Saturday 26 Dec is past its cutoff
let qs = (await call('PATCH', `/subs/${qp.id}`, { action: 'day', day: 0 }, Q.h)).j;
assert.equal(qs.start_date, '2026-12-27');
const qOrder = (await call('GET', '/orders', null, Q.h)).j.find(o => o.sub_id === qp.id && o.date === '2026-12-26');
assert.ok(qOrder, 'the Saturday being prepared is not lost');
assert.deepEqual([qOrder.pay_method, qOrder.wallet_short], ['cod', 1]); // the wallet was short
// on its delivery day it is on the cash list: adding money no longer switches it back to the wallet
clock.now = () => IST('2026-12-26T08:00:00');
await call('POST', '/admin/wallet', { phone: '9876500042', amount: 200 }, admin);
const qAfter = (await call('GET', '/orders', null, Q.h)).j.find(o => o.id === qOrder.id);
assert.deepEqual([qAfter.pay_method, qAfter.wallet_short], ['cod', 1]);

// no reminder for a delivery the apartment will not make
clock.now = () => IST('2026-12-31T19:00:00'); // Thursday evening; the reminder for Sat 2 Jan is due
const R2 = await signup('9876500043', 'Revathi');
await call('PUT', '/me', { community_id: 3 }, R2.h);
await call('POST', '/subs', { date: '2027-01-02', items: items(1, 0), every: 1, pay: 'cod' }, R2.h);
const remR = () => mock.wa.filter(m => m.to === '919876500043' && m.text.includes('coming up')).length;
await call('PUT', '/admin/communities/3', { days: '' }, admin); // nowhere to move the plan to
sendReminders(); await sleep(300);
assert.equal(remR(), 0);
await call('PUT', '/admin/communities/3', { days: '6,0,1' }, admin);
sendReminders(); await sleep(300);
assert.equal(remR(), 1); // the same delivery, once it is a delivery day again

// rows the system adds do not count toward the customer's 5 requests a day
for (let i = 0; i < 5; i++) testHooks.db.prepare("insert into day_requests(user_id,community_id,day,note,reason,date,ts) values(?,?,?,?,?,?,?)")
  .run(R2.me.id, 3, 6, '', 'day stopped', '2026-12-31', 0);
assert.equal((await call('POST', '/day-requests', { day: 2 }, R2.h)).s, 200);

// a short weekly order is never moved back to the wallet once the customer switched the plan to Pay on delivery;
// one request that adds paneer and switches to Pay on delivery is not refused for the wallet
clock.now = () => IST('2026-12-31T19:00:00');
const Wf = await signup('9876500044', 'Wafa');
await call('POST', '/admin/wallet', { phone: '9876500044', amount: 200 }, admin);
const wp = (await call('POST', '/subs', { date: '2027-01-02', items: items(1, 0), every: 1, pay: 'wallet' }, Wf.h)).j;
await call('POST', '/admin/wallet', { phone: '9876500044', amount: -150 }, admin); // ₹50 left, less than one delivery
clock.now = () => IST('2027-01-01T19:00:00'); // Saturday 2 Jan is past its cutoff
await call('GET', '/admin/production?date=2027-01-02', null, admin);
const wShort = (await call('GET', '/orders', null, Wf.h)).j.find(o => o.sub_id === wp.id);
assert.deepEqual([wShort.pay_method, wShort.wallet_short, wShort.date], ['cod', 1, '2027-01-02']);
let wr = await call('PUT', `/subs/${wp.id}`, { items: items(3, 0), pay: 'cod' }, Wf.h);
assert.equal(wr.s, 200); assert.equal(wr.j.pay_method, 'cod'); assert.equal(wr.j.items[0].qty, 3);
await call('POST', '/admin/wallet', { phone: '9876500044', amount: 500 }, admin);
assert.deepEqual((await call('GET', '/orders', null, Wf.h)).j.filter(o => o.id === wShort.id).map(o => [o.pay_method, o.wallet_short]), [['cod', 1]]);

// a plan moved automatically after the cutoff: the delivery already being prepared on the old day still gets its order
clock.now = () => IST('2026-12-31T19:00:00');
const X1 = await signup('9876500045', 'Xavier'); await call('PUT', '/me', { community_id: 4 }, X1.h);
const x1p = (await call('POST', '/subs', { date: '2027-01-02', items: items(1, 0), every: 1, pay: 'cod' }, X1.h)).j;
const X2 = await signup('9876500046', 'Yamuna'); await call('PUT', '/me', { community_id: 5 }, X2.h);
const x2p = (await call('POST', '/subs', { date: '2027-01-02', items: items(1, 0), every: 1, pay: 'cod' }, X2.h)).j;
const X3 = await signup('9876500047', 'Zara'); await call('PUT', '/me', { community_id: 7 }, X3.h);
const x3p = (await call('POST', '/subs', { date: '2027-01-02', items: items(1, 0), every: 1, pay: 'cod' }, X3.h)).j;
// (the changed-apartment reason is kept when the new apartment has no open day yet)
await call('PUT', '/admin/communities/8', { days: '' }, admin);
await call('PUT', '/me', { community_id: 8 }, X3.h);
assert.equal((await call('GET', '/subs', null, X3.h)).j[0].moved_from, null); // nowhere to move yet
await call('PUT', '/admin/communities/8', { days: '0' }, admin);
let x3s = (await call('GET', '/subs', null, X3.h)).j.find(x => x.id === x3p.id);
assert.deepEqual([x3s.moved_from, x3s.moved_reason], [6, 'apartment']);
assert.deepEqual((await call('GET', '/admin/day-requests', null, admin)).j.filter(x => x.phone === '9876500047').map(x => x.reason), ['changed apartment']);
await call('PUT', '/admin/communities/8', { days: '6,0,1' }, admin);
clock.now = () => IST('2027-01-01T19:00:00'); // Saturday 2 Jan is being prepared
await call('PUT', '/admin/communities/4', { days: '0,1' }, admin); // the owner stops Saturdays after the cutoff
let x1s = (await call('GET', '/subs', null, X1.h)).j.find(x => x.id === x1p.id);
assert.equal(x1s.start_date, '2027-01-03');
assert.equal((await call('GET', '/orders', null, X1.h)).j.filter(o => o.sub_id === x1p.id && o.date === '2027-01-02').length, 1);
await call('PUT', '/admin/communities/6', { days: '0,1' }, admin);
await call('PUT', '/me', { community_id: 6 }, X2.h); // the customer moves to an apartment with no Saturdays, after the cutoff
let x2s = (await call('GET', '/subs', null, X2.h)).j.find(x => x.id === x2p.id);
assert.deepEqual([x2s.start_date, x2s.moved_reason], ['2027-01-03', 'apartment']);
assert.equal((await call('GET', '/orders', null, X2.h)).j.filter(o => o.sub_id === x2p.id && o.date === '2027-01-02').length, 1);
await call('PUT', '/admin/communities/4', { days: '6,0,1' }, admin);
await call('PUT', '/admin/communities/6', { days: '6,0,1' }, admin);

// one request that switches a plan to the wallet and raises its items is applied whole or not at all
clock.now = () => IST('2026-12-31T19:00:00');
const Hb = await signup('9876500048', 'Hiba');
const hbp = (await call('POST', '/subs', { date: '2027-01-02', items: items(1, 0), every: 1, pay: 'cod' }, Hb.h)).j;
await call('POST', '/admin/wallet', { phone: '9876500048', amount: 250 }, admin); // covers one paneer, not two
let hbr = await call('PUT', `/subs/${hbp.id}`, { pay: 'wallet', items: items(2, 0) }, Hb.h);
assert.equal(hbr.s, 402);
let hbs = (await call('GET', '/subs', null, Hb.h)).j.find(x => x.id === hbp.id);
assert.deepEqual([hbs.pay_method, hbs.items[0].qty], ['cod', 1], 'nothing saved when the request is refused');
hbr = await call('PUT', `/subs/${hbp.id}`, { pay: 'wallet', items: items(1, 0) }, Hb.h);
assert.equal(hbr.s, 200); assert.equal(hbr.j.pay_method, 'wallet');

// a pending apartment move is dropped once the plan's day is open again: a later day stop is not "changed apartment"
const Ka = await signup('9876500049', 'Kala'); await call('PUT', '/me', { community_id: 9 }, Ka.h);
const kap = (await call('POST', '/subs', { date: '2027-01-02', items: items(1, 0), every: 1, pay: 'cod' }, Ka.h)).j;
await call('PUT', '/admin/communities/10', { days: '' }, admin);
await call('PUT', '/me', { community_id: 10 }, Ka.h); // nowhere to move to yet
await call('PUT', '/me', { community_id: 9 }, Ka.h); // and back: Saturday is open, the plan never moved
await call('PUT', '/admin/communities/9', { days: '0,1' }, admin); // later the owner stops Saturdays here
let kas = (await call('GET', '/subs', null, Ka.h)).j.find(x => x.id === kap.id);
assert.deepEqual([kas.moved_from, kas.moved_reason], [6, 'stopped']);
assert.deepEqual((await call('GET', '/admin/day-requests', null, admin)).j.filter(x => x.phone === '9876500049').map(x => x.reason), ['day stopped']);
await call('PUT', '/admin/communities/9', { days: '6,0,1' }, admin);
await call('PUT', '/admin/communities/10', { days: '6,0,1' }, admin);

// a COMMIT that fails (here: a deferred foreign key) leaves the next save fully all-or-nothing
const { db, tx } = testHooks;
db.exec('create table tp(id integer primary key); create table tc(pid integer references tp(id) deferrable initially deferred)');
db.exec('PRAGMA foreign_keys=ON');
assert.throws(() => tx(() => db.exec('insert into tc values(99)')), /FOREIGN KEY/);
db.exec('PRAGMA foreign_keys=OFF');
assert.throws(() => tx(() => { db.exec('insert into tp values(1)'); throw new Error('half-way'); }), /half-way/);
assert.equal(db.prepare('select count(*) n from tp').get().n, 0); // rolled back: the second save still ran as one transaction
tx(() => tx(() => db.exec('insert into tp values(2)'))); // nested saves still join the outer one and commit
assert.equal(db.prepare('select count(*) n from tp').get().n, 1);

srv.close(); mockSrv.close();
console.log('all checks passed');
process.exit(0);
