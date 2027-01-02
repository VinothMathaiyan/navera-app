// Navera Fresh: ordering, repeat subscriptions, wallet + Razorpay, SMS login, WhatsApp updates,
// batch calculator, owner dashboard. Zero dependencies. Needs Node >= 22.13 (built-in SQLite).
// Run: npm start   (see README.md and .env.example for the provider keys)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { setupWallet } from './wallet.js';
import './public/deliveries.js'; // the cancel rule the app and Supabase mode share (globalThis.NaveraDeliveries)

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ENV = process.env;
const DEV = ENV.NODE_ENV !== 'production';
const walletTestMode = DEV && ENV.WALLET_TEST_MODE === 'true';
const ADMIN_KEY = ENV.ADMIN_KEY || crypto.randomBytes(24).toString('base64url');

// Providers switch on when their keys are present. Nothing else changes.
const MSG91 = { key: ENV.MSG91_AUTH_KEY, tpl: ENV.MSG91_TEMPLATE_ID, base: ENV.MSG91_BASE || 'https://control.msg91.com/api/v5' };
const RZP = { id: ENV.RAZORPAY_KEY_ID, secret: ENV.RAZORPAY_KEY_SECRET, hook: ENV.RAZORPAY_WEBHOOK_SECRET, base: ENV.RAZORPAY_BASE || 'https://api.razorpay.com/v1' };
const WA = { token: ENV.WHATSAPP_TOKEN, id: ENV.WHATSAPP_PHONE_ID, tpl: ENV.WHATSAPP_TEMPLATE, lang: ENV.WHATSAPP_LANG || 'en', base: ENV.WHATSAPP_BASE || 'https://graph.facebook.com/v21.0' };
const smsOn = !!(MSG91.key && MSG91.tpl), rzpOn = !!(RZP.id && RZP.secret), waOn = !!(WA.token && WA.id && WA.tpl);
if (!DEV) {
  if (!ENV.ADMIN_KEY) throw new Error('Set ADMIN_KEY before running in production');
  if (!smsOn) throw new Error('Set MSG91_AUTH_KEY and MSG91_TEMPLATE_ID before running in production: customers log in with an SMS code');
}
export const clock = { now: () => Date.now() }; // tests move time

const db = new DatabaseSync(ENV.DB || path.join(ROOT, 'navera.db'));
db.exec(`
create table if not exists settings(key text primary key, value text);
create table if not exists content(key text primary key, value text);
create table if not exists communities(id integer primary key, name text unique, days text, active int default 1); -- days: 0=Sun..6=Sat
create table if not exists products(id integer primary key, name text, kind text, descr text);
create table if not exists variants(id integer primary key, product_id int, label text, price int, grams int, active int default 1);
create table if not exists users(id integer primary key, phone text unique, name text, community_id int, flat text, token text, ref_code text, referred_by int);
create table if not exists wallet_tx(id integer primary key, user_id int, amount int, note text, ts int);
create table if not exists orders(id integer primary key, user_id int, date text, status text default 'placed', total int,
  pay_method text, paid int default 0, sub_id int, created_at int, delivered_at int, made_at int, out_at int, discount int default 0);
create unique index if not exists o_sub on orders(sub_id, date) where sub_id is not null;
create table if not exists order_items(order_id int, variant_id int, qty int, price int);
create table if not exists subs(id integer primary key, user_id int, start_date text, every int, status text default 'active',
  paused_until text, pay_method text);
create table if not exists sub_items(sub_id int, variant_id int, qty int);
create table if not exists skips(sub_id int, date text, primary key(sub_id, date));
create table if not exists otps(phone text primary key, code text, exp int, tries int default 0);
create table if not exists messages(id integer primary key, phone text, text text, ts int, sent int default 0);
create table if not exists payments(id integer primary key, user_id int, rzp_order text unique, rzp_payment text, amount int, status text default 'created', ts int);
create table if not exists reminders(sub_id int, date text, primary key(sub_id, date));
create table if not exists reviews(id integer primary key, user_id int, order_id int unique, rating int, text text, approved int default 1, ts int);
-- a customer's wish for another delivery day (reason 'asked'), or a plan moved because its day stopped (reason 'day stopped')
create table if not exists day_requests(id integer primary key, user_id int, community_id int, day int, note text, reason text, date text, ts int);
`);

// upgrade databases created by the first version
for (const [t, c, d] of [
  ['users', 'ref_code', 'text'], ['users', 'referred_by', 'int'],
  ['orders', 'sourced_at', 'int'], ['orders', 'made_at', 'int'], ['orders', 'out_at', 'int'],
  ['orders', 'discount', 'int default 0'], ['otps', 'tries', 'int default 0'],
  ['users', 'email', 'text'], ['users', 'gender', 'text'], ['users', 'dob', 'text'], ['users', 'family', 'int'],
  ['orders', 'client_ref', 'text'], ['users', 'notif', 'text'], ['subs', 'paused_from', 'text'],
  ['orders', 'wallet_short', 'int default 0'], // a weekly delivery on wallet that was not charged because the wallet was short
  // a plan moved off a weekday its apartment stopped delivering on: the old weekday, and the first delivery on the new one
  ['subs', 'moved_from', 'int'], ['subs', 'moved_until', 'text'],
  ['subs', 'moved_reason', 'text'], // 'stopped' (the apartment stopped the day) or 'apartment' (the customer changed apartment)
  ['day_requests', 'order_id', 'int'], // for a one-time order already placed on a day that stopped
  // the area named "Other": the customer's own apartment name and address (both optional); each order keeps the address it went to
  ['users', 'other_area_name', 'text'], ['users', 'address_line', 'text'], ['orders', 'delivery_address', 'text']
]) { try { db.exec(`alter table ${t} add column ${c} ${d}`); } catch { /* already there */ } }

try { db.exec('create unique index if not exists o_cref on orders(user_id, client_ref) where client_ref is not null'); } catch { /* ignore */ }

// ---------- helpers ----------
class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
const bad = (m, s = 400) => { throw new HttpError(s, m); };
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
let txDepth = 0; // a transaction inside a transaction joins the outer one
// The counter is set and cleared in exactly one place each, so a failed COMMIT can never leave it below 0 (which would
// make every later save skip BEGIN/COMMIT). A failed COMMIT leaves the transaction open, so it is rolled back here too.
const tx = fn => {
  if (txDepth > 0) return fn();
  db.exec('BEGIN IMMEDIATE'); txDepth = 1;
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch { /* no transaction left to roll back */ } throw e; }
  finally { txDepth = 0; }
};
export const testHooks = { db, tx }; // test.js forces a failed COMMIT through these
const hmac = (secret, s) => crypto.createHmac('sha256', secret).update(s).digest('hex');
const safeEq = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); };

const DEFAULTS = { yield_kg_per_litre: 0.16, buffer_pct: 5, cutoff_hour: 18, sub_discount_pct: 5, referral_bonus: 50, reminder_hours: 24 };
for (const [k, v] of Object.entries(DEFAULTS)) run('insert or ignore into settings values(?,?)', k, v);
run('insert or ignore into settings values(?,?)', 'whatsapp_number', '916385911104'); // text, unlike the numbers above: read on its own
const setting = k => Number(one('select value from settings where key=?', k).value);
const content = k => one('select value from content where key=?', k)?.value || '';
const OLD_STORY = `From our village to your kitchen, we bring dairy the way it was always meant to be — pure, fresh, and honest.\n\nWe source milk directly from partner farmers in and around our village, ensuring complete transparency and fair support for local livelihoods. Every pack of paneer is made to order — we collect milk only after your order is placed and begin preparing your paneer within an hour of sourcing the milk, using just pure milk and lemon, with no preservatives or shortcuts.\n\nOur ghee is crafted in small batches from pure cow milk, preserving its natural aroma, richness, and nutrition.\n\nAt Navera Fresh, freshness isn’t a promise — it’s our process.`;
// The second draft promised delivery "the following day". Delivery follows each community's delivery days instead.
const SECOND_STORY = `At Navera, freshness begins with your order. We source fresh cow’s milk from our village dairy and begin preparing your paneer within an hour of sourcing the milk.\n\nWe use only milk and natural lemon, prepare paneer in small batches and deliver it fresh to your doorstep the following day.\n\nOur ghee is crafted in small batches from pure cow milk, preserving its natural aroma, richness and nutrition.`;
// The third draft said the ghee preserved "aroma, richness and nutrition"; the claim is gone.
const THIRD_STORY = `At Navera, freshness begins with your order. We source fresh cow’s milk from our village dairy and begin preparing your paneer within an hour of sourcing the milk.\n\nWe use only milk and natural lemon, prepare paneer in small batches and bring it fresh to your door on your community’s delivery day.\n\nOur ghee is crafted in small batches from pure cow milk, preserving its natural aroma, richness and nutrition.`;
// The fourth draft named "our village dairy"; the milk now comes from free-roaming cared cows (the website's wording).
const FOURTH_STORY = `At Navera, freshness begins with your order. We source fresh cow’s milk from our village dairy and begin preparing your paneer within an hour of sourcing the milk.\n\nWe use only milk and natural lemon, prepare paneer in small batches and bring it fresh to your door on your community’s delivery day.\n\nOur ghee is made in small batches from pure cow milk.`;
// The fifth draft promised preparation "within an hour of sourcing the milk"; it is now "prepared after your order".
const FIFTH_STORY = `At Navera, freshness begins with your order. We source fresh milk from free-roaming cared cows, around 100 km away from Chennai, and begin preparing your paneer within an hour of sourcing the milk.\n\nWe use only milk and natural lemon, prepare paneer in small batches and bring it fresh to your door on your community’s delivery day.\n\nOur ghee is made in small batches from pure cow milk.`;
// The sixth draft said "around 100 km"; the milk comes from around 150 km away.
const SIXTH_STORY = `At Navera, freshness begins with your order. We source fresh milk from free-roaming cared cows, around 100 km away from Chennai, and prepare your paneer only after you order.\n\nWe use only milk and natural lemon, prepare paneer in small batches and bring it fresh to your door on your community’s delivery day.\n\nOur ghee is made in small batches from pure cow milk.`;
const DEFAULT_STORY = `At Navera, freshness begins with your order. We source fresh milk from free-roaming cared cows, around 150 km away from Chennai, and prepare your paneer only after you order.\n\nWe use only milk and natural lemon, prepare paneer in small batches and bring it fresh to your door on your community’s delivery day.\n\nOur ghee is made in small batches from pure cow milk.`;
run('insert or ignore into content values(?,?)', 'story', DEFAULT_STORY);
// move customers still on an earlier default to the current wording; text the owner edited is left alone
for (const old of [OLD_STORY, SECOND_STORY, THIRD_STORY, FOURTH_STORY, FIFTH_STORY, SIXTH_STORY]) run('update content set value=? where key=? and value=?', DEFAULT_STORY, 'story', old);
run('insert or ignore into content values(?,?)', 'certs', 'FSSAI Lic. No. 22426358000260'); // from naverafresh.in. Add organic certificate in Owner > Trust once you have it

if (!one('select 1 from products')) {
  for (const c of ['Casagrand Irene', 'Casagrand Castle', 'Airview', 'Navins Jayram', 'DLF Cybercity', 'Casagrand Woodside',
    'Casagrand Utopia', 'Casagrand Vivant', 'Casagrand Primera', 'Villupuram']) run('insert into communities(name, days) values(?,?)', c, '6,0,1');
  run('insert into products values(1,?,?,?)', 'Fresh Paneer', 'paneer', 'Milk and lemon, nothing else. Prepared after your order.');
  run('insert into products values(2,?,?,?)', 'Ghee', 'ghee', 'Pure cow ghee.');
  // paneer prices come from naverafresh.in; ghee prices are PLACEHOLDERS: edit in /admin > Setup
  for (const [p, l, pr, g] of [[1, '200 g', 165, 200], [1, '500 g', 400, 500], [2, '250 ml', 350, null], [2, '500 ml', 680, null]])
    run('insert into variants(product_id,label,price,grams) values(?,?,?,?)', p, l, pr, g);
}
// the area for apartments not on the list (as in Supabase): never listed in the app; its name and address are optional
if (!one("select 1 from communities where lower(trim(name))='other'")) run('insert into communities(name, days) values(?,?)', 'Other', '6,0,1');
// the paneer description still on the earlier default gets the current wording; one the owner edited is left alone
run('update products set descr=? where descr=?', 'Milk and lemon, nothing else. Prepared after your order.', 'Milk and lemon, nothing else. Made after you order.');
const newRef = () => { let c; do c = crypto.randomBytes(3).toString('hex').toUpperCase(); while (one('select 1 from users where ref_code=?', c)); return c; };
for (const u of q('select id from users where ref_code is null')) run('update users set ref_code=? where id=?', newRef(), u.id);

const IST = 5.5 * 3600e3;
const today = () => new Date(clock.now() + IST).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const dow = d => new Date(d).getUTCDay();
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const fmt = d => new Date(d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
// order cutoff: cutoff_hour (IST) on the day before delivery
const cutoffTs = d => Date.parse(addDays(d, -1)) - IST + setting('cutoff_hour') * 3600e3;
const isOpen = d => clock.now() < cutoffTs(d);

const walletStore = setupWallet({ db, q, one, run, tx, bad, clock, setting, testMode: walletTestMode, onCredit: uid => reclaimShort(uid) });
const { balance } = walletStore;
const adjustment = (uid, amount, note, orderId) => walletStore.append(uid, 'adjustment', amount, note, orderId);

// ---------- WhatsApp ----------
// Every message is stored. With WhatsApp Cloud API keys it is sent automatically; otherwise (or if sending fails)
// it waits in Owner > Messages for a one-tap send. Business-started messages must use an approved template whose
// body is a single variable: {{1}}.
async function pushWA(id, phone, text) {
  const r = await fetch(`${WA.base}/${WA.id}/messages`, { method: 'POST', headers: { authorization: 'Bearer ' + WA.token, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: '91' + phone, type: 'template',
      template: { name: WA.tpl, language: { code: WA.lang }, components: [{ type: 'body', parameters: [{ type: 'text', text: text.replace(/\s+/g, ' ') }] }] } }) });
  if (!r.ok) throw new Error(`whatsapp ${r.status} ${await r.text()}`);
  run('update messages set sent=1 where id=?', id);
}
const msg = (phone, text) => {
  const id = run('insert into messages(phone,text,ts) values(?,?,?)', phone, text, clock.now()).lastInsertRowid;
  if (waOn) pushWA(id, phone, text).catch(e => console.error('WhatsApp send failed, left in Owner > Messages:', e.message));
};
const itemsText = oid => q(`select oi.qty, v.label, p.name from order_items oi join variants v on v.id=oi.variant_id
  join products p on p.id=v.product_id where oi.order_id=?`, oid).map(r => `${r.qty} × ${r.name} ${r.label}`).join(', ');

// ---------- delivery days ----------
function slots(cid, n = 4) {
  const c = one('select days from communities where id=? and active=1', cid);
  if (!c) return [];
  const days = String(c.days || '').split(',').filter(Boolean).map(Number), out = [];
  for (let i = 0; i < 40 && out.length < n; i++) {
    const d = addDays(today(), i);
    if (days.includes(dow(d)) && isOpen(d)) out.push({ date: d, cutoff: new Date(cutoffTs(d)).toISOString() });
  }
  return out;
}

function priceItems(items) {
  if (!Array.isArray(items) || !items.length) bad('Your cart is empty');
  return items.map(i => {
    const v = one('select * from variants where id=? and active=1', i.variant_id);
    const qty = Number(i.qty);
    if (!v || !Number.isInteger(qty) || qty < 1 || qty > 50) bad('Invalid item');
    return { id: v.id, price: v.price, qty };
  });
}
const subTotal = rows => rows.reduce((s, r) => s + r.price * r.qty, 0);
const subDiscount = sum => Math.round(sum * setting('sub_discount_pct') / 100); // repeat-plan saving

function createOrder(u, date, items, pay, subId = null, clientRef = null) {
  const rows = priceItems(items), sum = subTotal(rows);
  const discount = subId ? subDiscount(sum) : 0, total = sum - discount;
  return tx(() => {
    if (clientRef) {
      const existing = one('select id from orders where user_id=? and client_ref=?', u.id, clientRef);
      if (existing) return existing.id;
    }
    let short = 0;
    if (pay === 'wallet' && walletStore.funds(u.id).available < total) {
      if (subId) { pay = 'cod'; short = 1; } // existing fallback for materialised repeat deliveries: not charged, the owner settles
      else bad('Not enough available in your wallet. Choose another payment method or add money.', 402);
    }
    const id = run('insert into orders(user_id,date,total,discount,pay_method,sub_id,created_at,client_ref,wallet_short,delivery_address) values(?,?,?,?,?,?,?,?,?,?)',
      u.id, date, total, discount, pay, subId, clock.now(), clientRef, short, addressOf(u)).lastInsertRowid;
    for (const r of rows) run('insert into order_items values(?,?,?,?)', id, r.id, r.qty, r.price);
    return id;
  });
}

// ---------- repeat plans ----------
const isDue = (s, d) => d >= s.start_date && daysBetween(s.start_date, d) % (7 * s.every) === 0;
// "Until I resume" stores this far-future date, so every check below treats the plan as paused with no schema change.
const PAUSED_OPEN = '9999-12-31';
// A pause covers paused_from..paused_until. Week-based pauses leave paused_from empty (paused from today), so they work as before.
const isPaused = (s, d) => !!s.paused_until && d <= s.paused_until && (!s.paused_from || d >= s.paused_from);
// The plan's next n delivery dates, starting with the first one still before its cutoff. One already being prepared is left out, so it still arrives.
function openPlanDates(s, n) {
  const out = [];
  for (let d = today(), i = 0; out.length < n && i < 800; d = addDays(d, 1), i++) if (isDue(s, d) && isOpen(d)) out.push(d);
  return out;
}

function dueSubs(date) {
  // orders are created only on a day the apartment really delivers on
  return q("select * from subs where status='active'").filter(s => isDue(s, date) && !isPaused(s, date) && commDays(s.user_id).includes(dow(date))
    && !one('select 1 from skips where sub_id=? and date=?', s.id, date)
    && !one('select 1 from orders where sub_id=? and date=?', s.id, date));
}

// Repeat plans turn into real orders only once the cutoff has passed, so customers can edit until then.
function materialise(date) {
  moveStoppedPlans();
  if (isOpen(date)) return;
  for (const s of dueSubs(date)) lockIn(s, date);
}
// One plan's delivery that is past its cutoff becomes a real order. Used by materialise, and before a plan moves (Change
// day, a changed apartment, a day the owner stopped) so a delivery already being prepared is never dropped.
function lockIn(s, date) {
  if (isOpen(date) || !isDue(s, date) || isPaused(s, date) || s.status !== 'active' || !commDays(s.user_id).includes(dow(date))
    || one('select 1 from skips where sub_id=? and date=?', s.id, date) || one('select 1 from orders where sub_id=? and date=?', s.id, date)) return;
  {
    try {
      const u = one('select * from users where id=?', s.user_id);
      const items = q('select variant_id, qty from sub_items where sub_id=?', s.id);
      const id = createOrder(u, date, items, s.pay_method, s.id);
      const o = one('select * from orders where id=?', id);
      msg(u.phone, `Hi ${u.name}, your repeat order #${id} for ${fmt(date)} is locked in: ${itemsText(id)}. Total ₹${o.total} (${o.pay_method === 'wallet' ? 'reserved in wallet' : 'pay on delivery'}).`);
      if (s.pay_method === 'wallet' && walletStore.funds(u.id).available < o.total)
        msg(u.phone, `Hi ${u.name}, your Navera Fresh wallet balance is ₹${balance(u.id)}. Please add money so your next repeat order is paid automatically.`);
    } catch (e) { console.error('repeat order failed for plan', s.id, e.message); } // e.g. product switched off
  }
}
const lockInBefore = (s, until) => { for (let d = today(); d < until; d = addDays(d, 1)) lockIn(s, d); };
// Before an apartment's days change, or a customer changes apartment: deliveries past their cutoff are already being
// prepared, so they become orders while their day is still a delivery day.
const lockInNow = subs => { for (const s of subs) lockInBefore(s, addDays(today(), 3)); };

// A plan moves to a new first delivery date. Skips and pauses move with their deliveries: the plan's k-th open delivery
// on the old day becomes its k-th on the new day, so a skipped or paused week stays skipped or paused.
function remapPlan(s, start) {
  const ns = { ...s, start_date: start }, oldD = openPlanDates(s, 60), newD = openPlanDates(ns, 60);
  const map = d => { const k = oldD.indexOf(d); return k >= 0 ? newD[k] || null : d; };
  const skips = q('select date from skips where sub_id=?', s.id).map(r => r.date).filter(d => oldD.includes(d));
  for (const d of skips) run('delete from skips where sub_id=? and date=?', s.id, d);
  for (const d of skips.map(map).filter(Boolean)) run('insert or ignore into skips values(?,?)', s.id, d);
  let from = s.paused_from, until = s.paused_until;
  if (until && until !== PAUSED_OPEN && until >= today()) {
    const k = oldD.findLastIndex(d => d <= until && (!from || d >= from));
    until = k >= 0 ? newD[k] || until : (addDays(newD[0] || today(), -1) >= today() ? addDays(newD[0], -1) : null);
    if (!until) from = null;
  }
  if (from && oldD.includes(from)) from = map(from);
  run('update subs set start_date=?, paused_from=?, paused_until=? where id=?', start, from, until, s.id);
  return newD[0] || start;
}
// The apartment stopped delivering on a plan's weekday (or the customer moved to an apartment that does not deliver on it):
// the plan moves to the apartment's next delivery day, the customer sees why on Deliveries, and the team gets a
// delivery-day request to follow up on.
function moveStoppedPlans(uid = null, why = 'stopped') {
  const plans = uid ? q("select * from subs where status!='cancelled' and user_id=?", uid) : q("select * from subs where status!='cancelled'");
  for (const s of plans) {
    if (!dayClosed(s)) { // its day is open again (moved back, or the owner reopened it): a pending apartment move is off
      if (s.moved_reason === 'apartment-pending') run('update subs set moved_reason=null where id=?', s.id);
      continue;
    }
    const u = one('select * from users where id=?', s.user_id), first = u && slots(u.community_id, 1)[0]?.date;
    if (!first) continue; // the apartment has no delivery day open at all: nothing to move to
    // a plan that could not move when the customer changed apartment keeps that reason for when it does move
    const reason = s.moved_reason === 'apartment-pending' ? 'apartment' : why;
    tx(() => {
      const until = remapPlan(s, first);
      run('update subs set moved_from=?, moved_until=?, moved_reason=? where id=?', dow(s.start_date), until, reason, s.id);
      run('insert into day_requests(user_id,community_id,day,note,reason,date,ts) values(?,?,?,?,?,?,?)',
        u.id, u.community_id, dow(s.start_date), '', reason === 'apartment' ? 'changed apartment' : 'day stopped', today(), clock.now());
    });
  }
}

// A weekly delivery the wallet could not pay went to pay after delivery (wallet_short). Once the wallet covers it again and
// it is not yet being prepared, it goes back to the wallet, oldest first, and the "wallet was short" notice disappears.
// Never on or after its delivery day: by then it is on the owner's cash list, and switching it could charge it twice.
// Only while the plan itself still pays from the wallet: a customer who switched it to Pay after delivery keeps that.
function reclaimShort(uid) {
  const short = () => q(`select o.id, o.total from orders o join subs s on s.id=o.sub_id where o.user_id=? and o.wallet_short=1 and o.paid=0
    and o.status='placed' and o.date>? and s.pay_method='wallet' order by o.date, o.id`, uid, today());
  if (!short().length) return; // nothing to move: no write lock on a read
  tx(() => {
    for (const o of short()) if (walletStore.funds(uid).available >= o.total) run("update orders set pay_method='wallet', wallet_short=0 where id=?", o.id);
  });
}

// ---------- the batch calculator ----------
function production(date) {
  materialise(date);
  const locked = !isOpen(date), tally = {};
  const add = (vid, qty, sub) => { const t = tally[vid] ||= { packs: 0, from_subs: 0 }; t.packs += qty; if (sub) t.from_subs += qty; };
  for (const r of q(`select oi.variant_id v, sum(oi.qty) n from order_items oi join orders o on o.id=oi.order_id
    where o.date=? and o.status!='cancelled' group by oi.variant_id`, date)) add(r.v, r.n, false);
  if (!locked) for (const s of dueSubs(date)) for (const i of q('select variant_id v, qty n from sub_items where sub_id=?', s.id)) add(i.v, i.n, true);
  const rows = Object.entries(tally).map(([vid, t]) => ({ ...one(`select v.id variant_id, v.label, v.grams, p.name, p.kind from variants v
    join products p on p.id=v.product_id where v.id=?`, vid), ...t }));
  const grams = rows.reduce((s, r) => s + (r.kind === 'paneer' ? r.packs * r.grams : 0), 0);
  const kg = grams / 1000, buf = setting('buffer_pct'), yieldKg = setting('yield_kg_per_litre');
  return { date, locked, cutoff: new Date(cutoffTs(date)).toISOString(), rows, paneer_kg: +kg.toFixed(2),
    milk_litres: +(kg / yieldKg * (1 + buf / 100)).toFixed(1), buffer_pct: buf, yield_kg_per_litre: yieldKg,
    orders: one("select count(*) n from orders where date=? and status!='cancelled'", date).n };
}

// ---------- order stages: placed > made > out > delivered ----------
// ---------- order stages: placed > sourced > made > out > delivered ----------
const STAGES = ['placed', 'sourced', 'made', 'out', 'delivered'];
function setStage(o, st) {
  const idx = STAGES.indexOf(st);
  const t = clock.now();
  const changed = tx(() => {
    const current = one('select status from orders where id=?', o.id);
    if (!current || current.status === 'cancelled' || idx <= STAGES.indexOf(current.status)) return false;
    run(`update orders set status=?,
      sourced_at=coalesce(sourced_at,?),
      made_at=case when ?>=2 then coalesce(made_at,?) else made_at end,
      out_at=case when ?>=3 then coalesce(out_at,?) else out_at end,
      delivered_at=case when ?=4 then ? else delivered_at end where id=?`,
      st, t, idx, t, idx, t, idx, t, o.id);
    if (st === 'delivered') walletStore.debitOnDelivery(o.id);
    return true;
  });
  if (!changed) return;

  const hi = `Hi ${o.name}, `;
  if (st === 'sourced') msg(o.phone, `${hi}free-roaming cow milk has been sourced for your Navera Fresh order #${o.id}.`);
  if (st === 'made') msg(o.phone, `${hi}your Navera Fresh order #${o.id} is freshly made and packed. It will be on its way soon.`);
  if (st === 'out') msg(o.phone, `${hi}your Navera Fresh order #${o.id} is out for delivery today.`);
  if (st === 'delivered') {
    msg(o.phone, `${hi}your Navera Fresh order #${o.id} has been delivered. Enjoy! Reply here if anything is not right.`);
    rewardReferral(o.user_id);
  }
}

function rewardReferral(uid) { // both sides get the bonus when the new customer's first order is delivered
  const u = one('select * from users where id=?', uid), bonus = setting('referral_bonus');
  if (!u.referred_by || !bonus || one("select count(*) n from orders where user_id=? and status='delivered'", uid).n !== 1) return;
  const ref = one('select * from users where id=?', u.referred_by);
  tx(() => {
    adjustment(uid, bonus, 'Welcome bonus (referral)');
    adjustment(ref.id, bonus, `Referral bonus: ${u.name} received their first order`);
  });
  msg(ref.phone, `Hi ${ref.name}, ${u.name} just received their first Navera Fresh order, so ₹${bonus} has been added to your wallet. Thank you for spreading the word!`);
}

// ---------- routes ----------
const routes = [];
const R = (m, p, auth, h) => routes.push([m, new RegExp('^' + p + '$'), auth, h]);
const meOut = u => ({ id: u.id, name: u.name, phone: u.phone, community_id: u.community_id, flat: u.flat,
  other_area_name: u.other_area_name || '', address_line: u.address_line || '', ref_code: u.ref_code, ...walletStore.funds(u.id),
  wallet_history: !!(one('select 1 from wallet_ledger where customer=? limit 1', u.id) || one('select 1 from wallet_topups where customer=? limit 1', u.id)),
  email: u.email || '', gender: u.gender || '', dob: u.dob || '', family: u.family || 1, notif: notifOf(u) });
const notifOf = u => { let n = {}; try { n = JSON.parse(u.notif || '{}'); } catch { /* ignore */ } return { sub_reminders: n.sub_reminders !== false, offers: n.offers !== false }; };
function normPhone(value) {
  const compact = String(value ?? '').trim().replace(/[\s()-]/g, '');
  return /^(?:(?:\+|00)?91|0)?([6-9]\d{9})$/.exec(compact)?.[1] ?? null;
}
// Only the apartment choice is needed (a listed one or "Other"), as in Supabase: the flat, the Other apartment name and
// the full address are all optional. Each order keeps its address; an Other customer who left everything blank is confirmed on WhatsApp.
const isOtherArea = id => !!id && /^\s*other\s*$/i.test(one('select name from communities where id=?', id)?.name || '');
const ready = u => { if (!u.community_id) bad('Add your delivery address first (Account tab)'); };
function addressOf(u) {
  if (!u.community_id) return null;
  const other = isOtherArea(u.community_id), t = v => String(v || '').trim(), flat = t(u.flat);
  const parts = other ? [t(u.other_area_name), t(u.address_line), flat && 'Flat ' + flat] : [one('select name from communities where id=?', u.community_id)?.name, flat];
  return parts.filter(Boolean).join(', ') || (other ? 'Other: address to be confirmed on WhatsApp' : null);
}
// the address fields as the app sends them; undefined fields keep what is saved, and empty ones are stored as empty
function addressFields(b, u = {}) {
  const community = b.community_id === undefined ? u.community_id : Number(b.community_id);
  if (b.community_id !== undefined && !one('select 1 from communities where id=? and active=1', community)) bad('Unknown community');
  const other = isOtherArea(community), flat = b.flat === undefined ? u.flat : String(b.flat || '').trim();
  const address = other ? String(b.address === undefined ? u.address_line || '' : b.address || '').trim() || null : null;
  const otherName = other ? String(b.other_area_name === undefined ? u.other_area_name || '' : b.other_area_name || '').trim() || null : null;
  return { community_id: community || null, flat: flat || null, address_line: address, other_area_name: otherName };
}

// ---- login by SMS code ----
const otpLog = new Map();
const resendSeconds = 30;
function otpLimit(phone) { // 3 codes per phone per 10 minutes
  const now = clock.now(), a = (otpLog.get(phone) || []).filter(t => now - t < 600e3);
  if (a.length >= 3) bad('Too many codes requested. Please try again in a few minutes.', 429);
  const remaining = Math.ceil((a.at(-1) + resendSeconds * 1000 - now) / 1000);
  if (remaining > 0) bad(`You can request another code in ${remaining}s.`, 429);
  a.push(now); otpLog.set(phone, a);
}
async function sendOtp(phone, code) {
  if (!smsOn) return;
  const u = new URL(MSG91.base + '/otp');
  u.search = new URLSearchParams({ template_id: MSG91.tpl, mobile: '91' + phone, authkey: MSG91.key, otp: code });
  const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.type !== 'success') throw new Error(`sms ${r.status} ${JSON.stringify(j)}`);
}

R('GET', '/api/catalog', null, () => ({
  dev: DEV, sms_autofill: smsOn, pay_mode: rzpOn ? 'razorpay' : DEV ? 'test' : 'off', sub_discount_pct: setting('sub_discount_pct'), referral_bonus: setting('referral_bonus'),
  wallet: { min: setting('wallet_topup_min'), max: setting('wallet_topup_max') }, // the app never suggests adding less than min
  whatsapp_number: one("select value from settings where key='whatsapp_number'")?.value || '', // the business number (the address help line)
  cutoff_hour: setting('cutoff_hour'), // IST hour on the day before delivery; the app words its delivery promises from this
  products: q('select * from products').map(p => ({ ...p, variants: q('select id,label,price from variants where product_id=? and active=1', p.id) })),
  communities: q('select id,name,days from communities where active=1 order by name'),
}));
R('GET', '/api/slots', null, c => slots(Number(c.q.get('community_id'))));
R('GET', '/api/trust', null, () => {
  const agg = one('select count(*) n, avg(rating) a from reviews where approved=1');
  const farmDir = path.join(ROOT, 'public', 'farm'); // drop photos in public/farm and they appear on the Our Farm page
  const images = fs.existsSync(farmDir) ? fs.readdirSync(farmDir).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).sort().map(f => '/farm/' + f) : [];
  return { images, story: content('story'), certs: content('certs').split('\n').map(s => s.trim()).filter(Boolean), count: agg.n, avg: agg.n ? +agg.a.toFixed(1) : null,
    reviews: q('select r.rating, r.text, r.ts, u.name from reviews r join users u on u.id=r.user_id where r.approved=1 order by r.id desc limit 20')
      .map(r => ({ ...r, name: r.name.split(' ')[0] })) };
});

R('POST', '/api/otp', null, async c => {
  const phone = normPhone(c.b.phone) || bad('Enter a valid 10-digit mobile number');
  otpLimit(phone);
  const code = String(crypto.randomInt(100000, 1000000));
  run('insert or replace into otps(phone,code,exp,tries) values(?,?,?,0)', phone, code, clock.now() + 600e3);
  try { await sendOtp(phone, code); } catch (e) { console.error('OTP send failed:', e.message.replace(/\d{6,}/g, '…')); bad('Could not send the code. Please try again.', 502); }
  return { ok: true, phone, resend_seconds: resendSeconds, dev_code: DEV && !smsOn ? code : undefined };
});
R('POST', '/api/login', null, c => {
  const phone = normPhone(c.b.phone) || bad('Enter a valid 10-digit mobile number');
  const otp = one('select * from otps where phone=?', phone);
  if (!otp || otp.exp < clock.now()) bad("That code didn't work or has expired. Please try again or tap Resend.");
  if (otp.code !== String(c.b.code)) {
    if (otp.tries >= 4) run('delete from otps where phone=?', phone); else run('update otps set tries=tries+1 where phone=?', phone);
    bad("That code didn't work or has expired. Please try again or tap Resend.");
  }
  let u = one('select * from users where phone=?', phone);
  if (!u) {
    if (c.b.name === undefined) return { needs_name: true };
    const name = String(c.b.name || '').trim();
    if (name.length < 2) bad('Tell us your name');
    const referrer = c.b.ref ? one('select id from users where ref_code=?', String(c.b.ref).trim().toUpperCase()) : null;
    const a = c.b.community_id ? addressFields(c.b) : {}; // the app sends the address with the name; older callers add it later in Account
    run('insert into users(phone,name,ref_code,referred_by,community_id,flat,other_area_name,address_line) values(?,?,?,?,?,?,?,?)', phone, name, newRef(), referrer?.id ?? null,
      a.community_id ?? null, a.flat ?? null, a.other_area_name ?? null, a.address_line ?? null);
    u = one('select * from users where phone=?', phone);
  }
  run('delete from otps where phone=?', phone);
  const token = crypto.randomBytes(24).toString('hex');
  run('update users set token=? where id=?', token, u.id);
  return { token, me: meOut(u) };
});

R('GET', '/api/me', 'user', c => meOut(c.u));
R('PUT', '/api/me', 'user', c => {
  const { name, community_id, email, gender, dob, family } = c.b, u = c.u;
  if (name !== undefined && String(name).trim().length < 2) bad('Enter your name');
  const addr = addressFields({ ...c.b, community_id: community_id || undefined }, u);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) bad('Enter a valid email address');
  if (gender !== undefined && !['', 'female', 'male', 'other'].includes(gender)) bad('Pick a gender');
  if (dob) { // real calendar date, not in the future
    const ok = /^\d{4}-\d{2}-\d{2}$/.test(dob) && new Date(dob + 'T00:00:00Z').toISOString().slice(0, 10) === dob && dob >= '1900-01-01' && dob <= today();
    if (!ok) bad('Pick a valid date of birth');
  }
  if (family !== undefined && (!Number.isInteger(family) || family < 1 || family > 20)) bad('Family members must be between 1 and 20');
  const keep = (v, cur) => v === undefined ? cur : v;
  if (community_id && u.community_id && Number(community_id) !== u.community_id) lockInNow(q("select * from subs where user_id=? and status='active'", u.id));
  run('update users set name=?, community_id=?, flat=?, other_area_name=?, address_line=?, email=?, gender=?, dob=?, family=? where id=?',
    name === undefined ? u.name : String(name).trim(), addr.community_id, addr.flat, addr.other_area_name, addr.address_line,
    keep(email, u.email), keep(gender, u.gender), keep(dob, u.dob), keep(family, u.family), u.id);
  // a new apartment that does not deliver on the plan's weekday: the plan moves now, and the notice says why
  if (community_id && u.community_id && Number(community_id) !== u.community_id) {
    for (const p of q("select * from subs where user_id=? and status!='cancelled'", u.id)) if (dayClosed(p)) run("update subs set moved_reason='apartment-pending' where id=?", p.id);
    moveStoppedPlans(u.id, 'apartment');
  }
  return meOut(one('select * from users where id=?', u.id));
});
// Refer & Earn page numbers: what the customer earned, and friends who have joined but not had a first delivery yet.
R('GET', '/api/referrals', 'user', c => ({
  code: c.u.ref_code, bonus: setting('referral_bonus'),
  earned: one("select coalesce(sum(amount),0) a from wallet_ledger where customer=? and note like 'Referral bonus%'", c.u.id).a
    + one("select coalesce(sum(amount),0) a from wallet_tx where user_id=? and note like 'Referral bonus%'", c.u.id).a,
  joined: one('select count(*) n from users where referred_by=?', c.u.id).n,
  pending: one("select count(*) n from users u where u.referred_by=? and not exists (select 1 from orders o where o.user_id=u.id and o.status='delivered')", c.u.id).n,
}));

R('PUT', '/api/me/notifications', 'user', c => {
  const n = { ...notifOf(c.u) };
  for (const k of ['sub_reminders', 'offers']) if (typeof c.b[k] === 'boolean') n[k] = c.b[k];
  run('update users set notif=? where id=?', JSON.stringify(n), c.u.id);
  return meOut(one('select * from users where id=?', c.u.id));
});

R('POST', '/api/orders', 'user', c => {
  ready(c.u);
  const { date, items, pay, client_ref } = c.b;
  if (client_ref) { // the same checkout tapped twice (or retried after a bad connection) gives back the same order
    const existing = one('select id, total from orders where user_id=? and client_ref=?', c.u.id, String(client_ref));
    if (existing) return existing;
  }
  if (!slots(c.u.community_id, 12).some(s => s.date === date)) bad('That delivery day is closed. Pick another.', 409);
  const id = createOrder(c.u, date, items, pay === 'wallet' ? 'wallet' : 'cod', null, client_ref ? String(client_ref) : null);
  const o = one('select * from orders where id=?', id);
  msg(c.u.phone, `Hi ${c.u.name}, order #${id} is confirmed for ${fmt(date)}: ${itemsText(id)}. Total ₹${o.total} (${o.pay_method === 'wallet' ? 'reserved in wallet' : 'pay on delivery'}). Thank you, Navera Fresh!`);
  return { id, total: o.total };
});
R('GET', '/api/orders', 'user', c => { reclaimShort(c.u.id); return ordersOut(c); });
const ordersOut = c => q('select * from orders where user_id=? order by date desc, id desc limit 30', c.u.id)
  .map(o => ({ ...o, paid_by: o.paid ? (o.pay_method === 'cod' ? 'cash' : o.pay_method) : null, // a paid pay-on-delivery order was paid in cash
    wallet_refunded: o.status === 'cancelled' && o.pay_method === 'wallet' && !!(
      one("select 1 from wallet_ledger where order_id=? and entry_type='adjustment'", o.id) ||
      one('select 1 from wallet_tx where user_id=? and note=?', c.u.id, `Refund order #${o.id}`)),
    items: itemsText(o.id), lines: q('select variant_id, qty from order_items where order_id=?', o.id),
    detail: q(`select oi.qty, oi.price, v.label, p.name, p.kind from order_items oi join variants v on v.id=oi.variant_id
      join products p on p.id=v.product_id where oi.order_id=?`, o.id),
    cutoff: new Date(cutoffTs(o.date)).toISOString(),
    reviewed: !!one('select 1 from reviews where order_id=?', o.id), can_cancel: o.status === 'placed' && !o.sub_id && isOpen(o.date)
      && !NaveraDeliveries.paidElsewhere({ paid: o.paid, paid_by: o.paid ? (o.pay_method === 'cod' ? 'cash' : o.pay_method) : null, total: o.total }) }));
R('POST', '/api/orders/(\\d+)/cancel', 'user', c => {
  const o = one('select * from orders where id=? and user_id=?', c.m[1], c.u.id) || bad('Not found', 404);
  if (o.status !== 'placed' || o.sub_id || !isOpen(o.date)) bad('This order can no longer be cancelled. Message us on WhatsApp.', 409);
  // paid by UPI or cash: refunded by hand, so the customer messages us (the same answer as Supabase's app_cancel_order)
  if (o.paid && o.pay_method !== 'wallet' && o.total > 0) bad('You have already paid for this order. Please message us on WhatsApp to cancel it.', 409);
  tx(() => {
    if (!run("update orders set status='cancelled' where id=? and status='placed'", o.id).changes)
      bad('Order already changed', 409);
    if (o.paid && o.pay_method === 'wallet') {
      // Slice 1 debits are in the ledger; older ones may be part of a migrated opening balance.
      const debit = one("select amount from wallet_ledger where customer=? and order_id=? and entry_type='order_debit'", c.u.id, o.id)
        || one("select amount from wallet_tx where user_id=? and note=? and amount<0", c.u.id, `Order #${o.id}`);
      if (debit) adjustment(c.u.id, -debit.amount, `Refund order #${o.id}`, o.id);
      run('update orders set paid=0 where id=?', o.id);
    }
  });
  return { ok: true };
});
// "None of these days work?": the customer tells us which day suits them. It never blocks an order.
R('POST', '/api/day-requests', 'user', c => {
  if (!c.u.community_id) bad('Pick your apartment first (Account tab)');
  const day = Number(c.b.day), note = String(c.b.note ?? '').trim();
  if (!Number.isInteger(day) || day < 0 || day > 6) bad('Pick a day');
  if (note.length > 200) bad('Keep the note to 200 characters');
  if (one("select count(*) n from day_requests where user_id=? and date=? and reason='asked'", c.u.id, today()).n >= 5) bad('Thanks, we already have your request.', 429);
  run('insert into day_requests(user_id,community_id,day,note,reason,date,ts) values(?,?,?,?,?,?,?)', c.u.id, c.u.community_id, day, note, 'asked', today(), clock.now());
  return { ok: true };
});
R('POST', '/api/reviews', 'user', c => {
  const rating = Number(c.b.rating), text = String(c.b.text || '').trim().slice(0, 500);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) bad('Pick 1 to 5 stars');
  const o = one("select * from orders where id=? and user_id=? and status='delivered'", c.b.order_id, c.u.id) || bad('You can review an order after it is delivered', 409);
  if (one('select 1 from reviews where order_id=?', o.id)) bad('You already reviewed this order', 409);
  run('insert into reviews(user_id,order_id,rating,text,ts) values(?,?,?,?,?)', c.u.id, o.id, rating, text, clock.now());
  return { ok: true };
});

const subOut = s => {
  const items = q(`select si.variant_id, si.qty, v.label, v.price, p.name from sub_items si join variants v on v.id=si.variant_id
    join products p on p.id=v.product_id where si.sub_id=?`, s.id);
  const upcoming = []; // next 5 delivery dates for this plan
  for (let d = today(), n = 0; upcoming.length < 5 && n < 400; d = addDays(d, 1), n++) if (isDue(s, d))
    upcoming.push({ date: d, skipped: !!one('select 1 from skips where sub_id=? and date=?', s.id, d), paused: isPaused(s, d), locked: !isOpen(d),
      cutoff: new Date(cutoffTs(d)).toISOString() });
  const full = items.reduce((t, i) => t + i.price * i.qty, 0), off = subDiscount(full);
  const next = upcoming.find(u => !u.skipped && !u.paused); // next delivery that will really happen
  const change = upcoming.find(u => !u.locked); // the first delivery a quantity change can still reach
  const pausedNow = !!s.paused_until && s.paused_until >= today(); // an expired pause date no longer counts
  let backOn = null; // first plan delivery after the pause
  if (pausedNow && s.paused_until !== PAUSED_OPEN) for (let d = addDays(s.paused_until, 1), i = 0; !backOn && i < 60; d = addDays(d, 1), i++) if (isDue(s, d)) backOn = d;
  return { ...s, items, upcoming, full_price: full, saving: off, per_delivery: full - off,
    paused: pausedNow, paused_open: pausedNow && s.paused_until === PAUSED_OPEN, back_on: backOn,
    next_delivery: next?.date || null, next_payment_date: next?.date || null, change_from: change?.date || null,
    // the first delivery items can still join: the same look-ahead the server uses when adding (checkout reads this)
    next_open: nextPlanDate(s),
    // the apartment has no open delivery day at all, so the plan could not be moved
    day_closed: dayClosed(s),
    // the plan was moved off a weekday the apartment stopped delivering on; shown on Deliveries until its first new delivery
    moved_from: s.moved_from != null && s.moved_until >= today() ? s.moved_from : null, moved_reason: s.moved_reason === 'apartment' ? 'apartment' : 'stopped' };
};
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const commDays = uid => (one('select c.days from users u join communities c on c.id=u.community_id where u.id=? and c.active=1', uid)?.days || '')
  .split(',').filter(Boolean).map(Number);
const dayClosed = s => !commDays(s.user_id).includes(dow(s.start_date));
const dayClosedMsg = s => `${DAY_NAMES[dow(s.start_date)]} deliveries have stopped for your apartment. Pick a new day.`;
const perDelivery = rows => subTotal(rows) - subDiscount(subTotal(rows));
// A wallet plan must cover at least one delivery at its new amount (with any one-time items paid from the wallet).
// Lowering a plan is never refused.
function checkWalletRaise(u, s, rows, extraTotal = 0) {
  if (s.pay_method !== 'wallet') return;
  const now = subOut(s).per_delivery, next = perDelivery(rows) + extraTotal;
  if (next > now && !walletCovers(u, next))
    bad(`Your wallet does not cover one delivery at ₹${next}. Add money, or switch your plan to pay after delivery.`, 402);
}
// Weekly plans hold paneer only; ghee is ordered when needed. A plan that already holds ghee keeps it (it can be lowered, never raised).
const kindOf = vid => one('select p.kind from variants v join products p on p.id=v.product_id where v.id=?', vid)?.kind;
function weeklyRows(items, current = []) {
  const rows = priceItems(items);
  for (const r of rows) if (kindOf(r.id) !== 'paneer' && r.qty > (current.find(i => i.variant_id === r.id)?.qty || 0))
    bad('Weekly plans are for paneer. Add ghee to a delivery when you need it.');
  return rows;
}
const planItems = id => q('select variant_id, qty from sub_items where sub_id=?', id);
// The plan's first delivery that will really happen and can still be changed: open, not skipped, not paused.
const nextPlanDate = s => { for (const d of openPlanDates(s, 12)) if (!isPaused(s, d) && !one('select 1 from skips where sub_id=? and date=?', s.id, d)) return d; return null; };
// Wallet can pay a weekly plan only when the available balance covers at least one delivery.
const walletCovers = (u, amount) => walletStore.funds(u.id).available >= amount;
const mySub = c => (moveStoppedPlans(c.u.id), one("select * from subs where id=? and user_id=? and status!='cancelled'", c.m[1], c.u.id) || bad('Not found', 404));
const setSubItems = (id, rows) => { run('delete from sub_items where sub_id=?', id); for (const r of rows) run('insert into sub_items values(?,?,?)', id, r.id, r.qty); };

R('GET', '/api/subs', 'user', c => (moveStoppedPlans(c.u.id), q("select * from subs where user_id=? and status!='cancelled' order by id desc", c.u.id).map(subOut)));
R('POST', '/api/subs', 'user', c => {
  ready(c.u);
  const { date, items, every, pay } = c.b;
  // New plans are weekly only. Older plans every 2 or 4 weeks keep running unchanged.
  if (Number(every ?? 1) !== 1) bad('Plans are weekly. Choose every week.');
  if (!slots(c.u.community_id, 12).some(s => s.date === date)) bad('That delivery day is closed. Pick another.', 409);
  // One plan per customer: a second "Every week" checkout adds to the plan they have (PATCH action 'add').
  const plan = one("select id from subs where user_id=? and status!='cancelled'", c.u.id);
  if (plan) bad('You already have a weekly plan. Add these to it instead.', 409);
  const rows = weeklyRows(items), extra = c.b.extra?.length ? priceItems(c.b.extra) : [];
  const method = pay === 'wallet' ? 'wallet' : 'cod';
  if (method === 'wallet' && !walletCovers(c.u, subTotal(rows) - subDiscount(subTotal(rows)) + subTotal(extra)))
    bad('Your wallet does not cover the first delivery. Choose Pay after delivery or add money.', 402);
  const r = tx(() => {
    const sid = run('insert into subs(user_id,start_date,every,pay_method) values(?,?,?,?)', c.u.id, date, 1, method).lastInsertRowid;
    setSubItems(sid, rows);
    // ghee in the same cart comes once, with the first weekly delivery
    const order = extra.length ? createOrder(c.u, date, c.b.extra, method) : null;
    return { id: sid, order_id: order };
  });
  if (r.order_id) msg(c.u.phone, `Hi ${c.u.name}, order #${r.order_id} is confirmed for ${fmt(date)}: ${itemsText(r.order_id)}. It comes with your first weekly delivery. Thank you, Navera Fresh!`);
  return r;
});
const patchSub = c => {
  const s = mySub(c);
  const a = c.b.action;
  if (a === 'pause' && c.b.until === 'resume') { // paused with no end date, until the customer taps Resume
    run('update subs set paused_from=?, paused_until=? where id=?', openPlanDates(s, 1)[0] || null, PAUSED_OPEN, s.id);
  } else if (a === 'pause' && c.b.deliveries !== undefined) { // pause exactly the next n deliveries that can still be changed
    const n = Number(c.b.deliveries);
    if (!Number.isInteger(n) || n < 1 || n > 12) bad('Pick how many deliveries to pause');
    const dates = openPlanDates(s, n);
    if (dates.length < n) bad('Could not find those deliveries. Please try again.', 409);
    run('update subs set paused_from=?, paused_until=? where id=?', dates[0], dates.at(-1), s.id);
  } else if (a === 'pause') { // pause for a chosen number of days, counted from today
    const days = Number(c.b.days);
    if (!Number.isInteger(days) || days < 1 || days > 90) bad('Pick how long to pause for');
    run('update subs set paused_from=null, paused_until=? where id=?', addDays(today(), days), s.id);
  } else if (a === 'resume') run('update subs set paused_from=null, paused_until=null where id=?', s.id);
  else if (a === 'cancel') run("update subs set status='cancelled', paused_from=null, paused_until=null where id=?", s.id);
  else if (a === 'items') { const rows = weeklyRows(c.b.items, planItems(s.id)); checkWalletRaise(c.u, s, rows); setSubItems(s.id, rows); }
  else if (a === 'day') { // Change day: one of the apartment's delivery days; skips and pauses move with their deliveries
    ready(c.u);
    const day = Number(c.b.day), date = slots(c.u.community_id, 12).find(x => dow(x.date) === day)?.date;
    if (!date) bad('That day is not open for your apartment. Pick another.', 409);
    // a delivery on the old day that is past its cutoff is already being prepared: lock its order in before the plan moves
    lockInBefore(s, date);
    tx(() => { if (dow(s.start_date) !== day) remapPlan(s, date); run('update subs set moved_from=null, moved_until=null, moved_reason=null where id=?', s.id); });
  }
  else if (a === 'add') { // "Every week" checkout for a customer who already has a plan: the items join it
    ready(c.u);
    if (dayClosed(s)) bad(dayClosedMsg(s), 409);
    const date = nextPlanDate(s) || bad('Your plan has no delivery coming up. Resume it first.', 409);
    if (c.b.date && c.b.date !== date) bad('Your plan changed. Please check the date and try again.', 409);
    const add = weeklyRows(c.b.items || []), merged = planItems(s.id);
    for (const r of add) { const m = merged.find(i => i.variant_id === r.id); if (m) m.qty += r.qty; else merged.push({ variant_id: r.id, qty: r.qty }); }
    const extra = c.b.extra?.length ? c.b.extra : null;
    if (extra && !slots(c.u.community_id, 12).some(x => x.date === date)) bad('That delivery day is closed. Pick another.', 409);
    const rows = weeklyRows(merged, planItems(s.id));
    checkWalletRaise(c.u, s, rows, extra && c.b.pay === 'wallet' ? subTotal(priceItems(extra)) : 0);
    const orderId = tx(() => {
      setSubItems(s.id, rows);
      return extra ? createOrder(c.u, date, extra, c.b.pay === 'wallet' ? 'wallet' : 'cod') : null;
    });
    if (orderId) msg(c.u.phone, `Hi ${c.u.name}, order #${orderId} is confirmed for ${fmt(date)}: ${itemsText(orderId)}. It comes with your weekly delivery. Thank you, Navera Fresh!`);
    return { ...subOut(one('select * from subs where id=?', s.id)), added_from: date, order_id: orderId };
  }
  else if (a === 'every') { if (Number(c.b.every) !== 1) bad('Plans are weekly. Choose every week.'); run('update subs set every=1 where id=?', s.id); }
  else bad('Unknown action');
  return subOut(one('select * from subs where id=?', s.id));
};
R('PATCH', '/api/subs/(\\d+)', 'user', patchSub);
R('PUT', '/api/subs/(\\d+)', 'user', c => {
  if (c.b.action) return patchSub(c);
  const s = mySub(c);
  // Every check runs before anything is saved, so one request is applied whole or not at all. New items are checked
  // against the payment method the plan will have; a switch to the wallet must cover a delivery with the new items.
  const pay = c.b.pay === undefined ? s.pay_method : c.b.pay === 'wallet' ? 'wallet' : 'cod';
  const rows = c.b.items ? weeklyRows(c.b.items, planItems(s.id)) : null;
  if (pay === 'wallet' && s.pay_method !== 'wallet' && !walletCovers(c.u, rows ? perDelivery(rows) : subOut(s).per_delivery))
    bad('Your wallet does not cover one delivery. Add money first, or keep Pay after delivery.', 402);
  if (rows) checkWalletRaise(c.u, { ...s, pay_method: pay }, rows);
  if (c.b.every !== undefined && Number(c.b.every) !== 1) bad('Plans are weekly. Choose every week.');
  if (c.b.status !== undefined && !['active', 'paused', 'cancelled'].includes(c.b.status)) bad('Invalid status');
  tx(() => {
    if (c.b.pay !== undefined) run('update subs set pay_method=? where id=?', pay, s.id);
    if (rows) setSubItems(s.id, rows);
    if (c.b.every !== undefined) run('update subs set every=1 where id=?', s.id);
    if (c.b.status !== undefined) run('update subs set status=?, paused_from=null, paused_until=null where id=?', c.b.status, s.id);
    if (c.b.paused_until !== undefined) run('update subs set paused_from=null, paused_until=? where id=?', c.b.paused_until || null, s.id);
  });
  return subOut(one('select * from subs where id=?', s.id));
});
R('POST', '/api/subs/(\\d+)/skip', 'user', c => {
  const s = mySub(c), d = c.b.date;
  if (!isDue(s, d)) bad('That date is not part of this plan');
  if (!isOpen(d)) bad('That delivery can no longer be changed', 409);
  if (c.b.undo) run('delete from skips where sub_id=? and date=?', s.id, d); else run('insert or ignore into skips values(?,?)', s.id, d);
  return subOut(s);
});

R('POST', '/api/orders/pay/create', 'user', async c => {
  ready(c.u);
  const { date, items } = c.b;
  if (!slots(c.u.community_id, 12).some(s => s.date === date)) bad('That delivery day is closed. Pick another.', 409);
  const rows = priceItems(items), amount = subTotal(rows);
  if (!rzpOn) {
    if (DEV) return { test: true, amount };
    bad('Online payments are not switched on yet. Choose Pay after delivery.', 503);
  }
  const r = await fetch(RZP.base + '/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Basic ' + Buffer.from(`${RZP.id}:${RZP.secret}`).toString('base64') },
    body: JSON.stringify({ amount: amount * 100, currency: 'INR', receipt: `ord-${c.u.id}-${clock.now()}` })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) bad('Could not start payment. Please try again.', 502);
  return { key: RZP.id, order_id: j.id, amount: amount * 100 };
});

R('POST', '/api/orders/pay/verify', 'user', c => {
  ready(c.u);
  const { date, items, razorpay_order_id: o, razorpay_payment_id: p, razorpay_signature: s, test_mode, client_ref } = c.b;
  const ref = o || (client_ref ? String(client_ref) : null);
  if (!test_mode) {
    if (!rzpOn || !o || !p || !s || !safeEq(hmac(RZP.secret, `${o}|${p}`), s)) bad('Payment verification failed', 400);
  } else if (!DEV || rzpOn) bad('Invalid payment mode', 403);
  const existing = ref ? one('select id, total from orders where user_id=? and client_ref=?', c.u.id, ref) : null;
  if (existing) return existing; // verify retried: same order, never a second one

  const id = createOrder(c.u, date, items, 'upi');
  run('update orders set paid=1, client_ref=? where id=?', ref || `test-${clock.now()}`, id);
  const ord = one('select * from orders where id=?', id);
  msg(c.u.phone, `Hi ${c.u.name}, order #${id} is confirmed for ${fmt(date)}: ${itemsText(id)}. Total ₹${ord.total} (paid online). Thank you, Navera Fresh!`);
  return { id, total: ord.total };
});


// Wallet screens use the summary, history and pending-attempt routes.
walletStore.register(R);
// Compatibility for the existing account API and signed local provider fixtures.
const txKind = n => /^Referral bonus|^Welcome bonus/.test(n) ? 'promo' : /^Refund/.test(n) ? 'refund' : /^Order #/.test(n) ? 'order' : /^Added|^Top-up/.test(n) ? 'added' : 'other';
R('GET', '/api/wallet', 'user', c => ({ balance: balance(c.u.id),
  promo_received: one("select coalesce(sum(amount),0) a from wallet_ledger where customer=? and (note like 'Referral bonus%' or note like 'Welcome bonus%')", c.u.id).a
    + one("select coalesce(sum(amount),0) a from wallet_tx where user_id=? and (note like 'Referral bonus%' or note like 'Welcome bonus%')", c.u.id).a,
  tx: q('select id,amount,note,created_at as ts,order_id from wallet_ledger where customer=? order by id desc limit 50', c.u.id)
    .map(t => ({ ...t, kind: txKind(t.note) })) }));
const localMockProvider = DEV && rzpOn && RZP.id.startsWith('rzp_test_')
  && ['localhost','127.0.0.1','[::1]'].includes(new URL(RZP.base).hostname);
function creditPayment(rzpOrder, rzpPayment) { // safe to call twice (browser confirm + webhook)
  return tx(() => {
    const p = one('select * from payments where rzp_order=?', rzpOrder);
    if (!p || p.status === 'paid') return false;
    const topup = walletStore.newAttempt(p.user_id, p.amount, 'legacy:' + p.id, 'razorpay');
    run("update payments set status='paid', rzp_payment=? where id=?", rzpPayment, p.id);
    walletStore.settle(p.user_id, topup, 'succeeded');
    return true;
  });
}
R('POST', '/api/pay/create', 'user', async c => {
  const a = walletStore.validateAmount(c.b.amount);
  if (!localMockProvider) bad('Not configured', 503);
  const r = await fetch(RZP.base + '/orders', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Basic ' + Buffer.from(`${RZP.id}:${RZP.secret}`).toString('base64') },
    body: JSON.stringify({ amount: a * 100, currency: 'INR', receipt: `w${c.u.id}-${clock.now()}` }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) { console.error('Razorpay order failed', r.status, j); bad('Could not start the payment. Please try again.', 502); }
  run('insert into payments(user_id,rzp_order,amount,ts) values(?,?,?,?)', c.u.id, j.id, a, clock.now());
  return { key: RZP.id, order_id: j.id, amount: a * 100 };
});
R('POST', '/api/pay/verify', 'user', c => {
  if (!localMockProvider) bad('Not configured', 503);
  const { razorpay_order_id: o, razorpay_payment_id: p, razorpay_signature: s } = c.b;
  const pay = one('select * from payments where rzp_order=? and user_id=?', o, c.u.id) || bad('Unknown payment', 404);
  if (!rzpOn || !p || !s || !safeEq(hmac(RZP.secret, `${o}|${p}`), s)) bad('Payment could not be verified', 400);
  creditPayment(pay.rzp_order, p);
  return { balance: balance(c.u.id) };
});
// Razorpay calls this if the customer closes the page after paying. Set the same secret in the Razorpay dashboard.
R('POST', '/api/pay/webhook', null, c => {
  if (!localMockProvider) bad('Not configured', 503);
  if (!RZP.hook || !safeEq(hmac(RZP.hook, c.raw), c.headers['x-razorpay-signature'] || '')) bad('Bad signature', 401);
  const e = c.b.payload?.payment?.entity;
  if (['payment.captured', 'order.paid'].includes(c.b.event) && e?.order_id) creditPayment(e.order_id, e.id);
  return { ok: true };
});
R('POST', '/api/wallet/topup', 'user', () => bad('Direct wallet credits are disabled', 403));

// ---------- owner ----------

R('GET', '/api/admin/stats', 'admin', () => ({
  orders_today: one(
    "select count(*) n from orders where date=? and status!='cancelled'",
    today()
  ).n,

  revenue_today: one(
    "select coalesce(sum(total),0) n from orders where date=? and status!='cancelled'",
    today()
  ).n,

  active_subscribers: one(
    "select count(*) n from subs where status='active'"
  ).n,

  pending_deliveries: one(
    "select count(*) n from orders where status!='delivered' and status!='cancelled'"
  ).n
}));

R('GET', '/api/admin/production', 'admin', c => production(c.q.get('date') || bad('date required')));
R('GET', '/api/admin/delivery', 'admin', c => {
  const date = c.q.get('date') || bad('date required');
  materialise(date);
  // an "Other" customer: the order's own delivery address (or, for an older order, the customer's), so the driver can find them
  return q(`select o.id, o.total, o.pay_method, o.paid, o.status, o.delivery_address, u.id uid, u.name, u.phone, u.flat, coalesce(c.name,'(no community)') community,
      lower(trim(c.name))='other' other
    from orders o join users u on u.id=o.user_id left join communities c on c.id=u.community_id
    where o.date=? and o.status!='cancelled' order by c.name, u.flat`, date).map(({ delivery_address, uid, other, ...o }) => ({ ...o,
      address: other ? delivery_address || addressOf(one('select * from users where id=?', uid)) : null, items: itemsText(o.id) }));
});
R('POST', '/api/admin/orders/(\\d+)', 'admin', c => {
  const o = one('select o.*, u.phone, u.name from orders o join users u on u.id=o.user_id where o.id=?', c.m[1]) || bad('Not found', 404);
  if (c.b.paid && o.pay_method !== 'wallet') run('update orders set paid=1 where id=?', o.id);
  const st = c.b.delivered ? 'delivered' : c.b.stage;
  if (st) { if (!STAGES.includes(st) || o.status === 'cancelled') bad('Cannot move this order'); setStage(o, st); }
  return { ok: true };
});
R('POST', '/api/admin/batch/made', 'admin', c => { // one tap: whole day's batch is made and packed
  const date = c.b.date || bad('date required');
  materialise(date);
  const os = q("select o.*, u.phone, u.name from orders o join users u on u.id=o.user_id where o.date=? and o.status='placed'", date);
  os.forEach(o => setStage(o, 'made'));
  return { n: os.length };
});
R('GET', '/api/admin/dues', 'admin', () => q(`select o.id, o.date, o.total, o.pay_method, o.status, u.name, u.phone, u.flat from orders o join users u on u.id=o.user_id
  where o.paid=0 and o.status='delivered' order by o.date`));
R('GET', '/api/admin/messages', 'admin', () => q('select * from messages where sent=0 order by id').map(m => ({ ...m, link: `https://wa.me/91${m.phone}?text=${encodeURIComponent(m.text)}` })));
R('POST', '/api/admin/messages/(\\d+)/sent', 'admin', c => { run('update messages set sent=1 where id=?', c.m[1]); return { ok: true }; });
R('POST', '/api/admin/wallet', 'admin', c => { // owner credits wallet after a customer pays by UPI
  const u = one('select * from users where phone=?', normPhone(c.b.phone)) || bad('No customer with that number', 404);
  const a = Number(c.b.amount);
  if (!Number.isInteger(a) || a === 0) bad('Enter a whole-rupee amount');
  if (balance(u.id) + a < 0) bad('Insufficient wallet balance');
  adjustment(u.id, a, String(c.b.note ?? '').trim()); return { balance: balance(u.id) };
});
R('GET', '/api/admin/trust', 'admin', () => ({ story: content('story'), certs: content('certs'),
  reviews: q('select r.id, r.rating, r.text, r.approved, r.ts, u.name from reviews r join users u on u.id=r.user_id order by r.id desc limit 50') }));
R('PUT', '/api/admin/trust', 'admin', c => {
  for (const k of ['story', 'certs']) if (typeof c.b[k] === 'string') run('insert or replace into content values(?,?)', k, c.b[k].slice(0, 4000));
  return { ok: true };
});
R('POST', '/api/admin/reviews/(\\d+)', 'admin', c => { run('update reviews set approved=? where id=?', c.b.approved ? 1 : 0, c.m[1]); return { ok: true }; });
R('GET', '/api/admin/settings', 'admin', () => ({
  settings: Object.fromEntries(Object.keys(DEFAULTS).map(k => [k, setting(k)])),
  variants: q('select v.id, v.label, v.price, v.active, p.name from variants v join products p on p.id=v.product_id order by v.id'),
  communities: q('select * from communities order by name'),
}));
R('PUT', '/api/admin/settings', 'admin', c => {
  for (const k of Object.keys(DEFAULTS)) if (c.b[k] !== undefined) {
    const n = Number(c.b[k]); if (!(n >= 0)) bad(`Invalid ${k}`);
    run('update settings set value=? where key=?', n, k);
  }
  return { ok: true };
});
R('PUT', '/api/admin/variants/(\\d+)', 'admin', c => { run('update variants set price=coalesce(?,price), active=coalesce(?,active) where id=?', c.b.price ?? null, c.b.active ?? null, c.m[1]); return { ok: true }; });
R('POST', '/api/admin/communities', 'admin', c => { run('insert into communities(name,days) values(?,?)', String(c.b.name).trim(), c.b.days || '6,0,1'); return { ok: true }; });
// One-time orders already placed for a day the apartment stops are left as they are (never moved or cancelled);
// each gets a Day requests row so the team can sort it out with the customer.
function flagStoppedOrders(cid, before) {
  const c = one('select days, active from communities where id=?', cid), now = c?.active ? String(c.days || '').split(',').filter(Boolean).map(Number) : [];
  const stopped = before.filter(d => !now.includes(d));
  if (!stopped.length) return;
  for (const o of q(`select o.id, o.date, o.user_id from orders o join users u on u.id=o.user_id where u.community_id=? and o.sub_id is null
      and o.status not in ('cancelled','delivered') and o.date>=?`, cid, today()))
    if (stopped.includes(dow(o.date)) && !one('select 1 from day_requests where order_id=?', o.id))
      run('insert into day_requests(user_id,community_id,day,note,reason,date,ts,order_id) values(?,?,?,?,?,?,?,?)',
        o.user_id, cid, dow(o.date), `Order #${o.id} for ${o.date}`, 'one-time order on stopped day', today(), clock.now(), o.id);
}
R('PUT', '/api/admin/communities/(\\d+)', 'admin', c => {
  const was = one('select days, active from communities where id=?', c.m[1]);
  const before = was?.active ? String(was.days || '').split(',').filter(Boolean).map(Number) : [];
  lockInNow(q("select s.* from subs s join users u on u.id=s.user_id where u.community_id=? and s.status='active'", c.m[1]));
  run('update communities set days=coalesce(?,days), active=coalesce(?,active) where id=?', c.b.days ?? null, c.b.active ?? null, c.m[1]);
  moveStoppedPlans(); // plans on a weekday that stopped move to the next delivery day now
  flagStoppedOrders(Number(c.m[1]), before);
  return { ok: true };
});
R('GET', '/api/admin/day-requests', 'admin', () => q(`select r.id, r.day, r.note, r.reason, r.date, r.order_id, u.name, u.phone, u.flat, c.name community
  from day_requests r join users u on u.id=r.user_id left join communities c on c.id=r.community_id order by r.id desc limit 200`)
  .map(r => ({ ...r, link: `https://wa.me/91${r.phone}?text=${encodeURIComponent(`Hi ${r.name}, this is Navera Fresh about your delivery day.`)}` })));

// ---------- reminders ----------
// A message goes to each repeat-plan customer reminder_hours before the cutoff, once per delivery, so they can change or skip.
export function sendReminders() {
  const lead = setting('reminder_hours') * 3600e3, now = clock.now();
  for (const s of q("select * from subs where status='active'")) {
    const u = one('select * from users where id=?', s.user_id);
    if (!u || !notifOf(u).sub_reminders) continue;
    for (let d = today(), n = 0; n < 45; d = addDays(d, 1), n++) {
      if (!isDue(s, d) || isPaused(s, d) || !isOpen(d) || !commDays(s.user_id).includes(dow(d))) continue; // never for a day with no delivery
      if (cutoffTs(d) - now > lead) break; // later deliveries are not due a reminder yet
      if (one('select 1 from skips where sub_id=? and date=?', s.id, d) || one('select 1 from reminders where sub_id=? and date=?', s.id, d)) continue;
      run('insert into reminders values(?,?)', s.id, d);
      const items = q(`select si.qty, v.label, p.name from sub_items si join variants v on v.id=si.variant_id join products p on p.id=v.product_id where si.sub_id=?`, s.id)
        .map(r => `${r.qty} × ${r.name} ${r.label}`).join(', ');
      msg(u.phone, `Hi ${u.name}, your repeat order for ${fmt(d)} (${items}) is coming up. You can change or skip it until ${new Date(cutoffTs(d) + IST).toISOString().slice(11, 16)} IST on ${fmt(addDays(d, -1))}. Open the app to make changes.`);
    }
  }
}

// ---------- server ----------
const userFrom = req => {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  return (t && one('select * from users where token=?', t)) || bad('Please sign in', 401);
};
const rawBody = req => new Promise((ok, no) => {
  let s = '';
  req.on('data', d => { s += d; if (s.length > 1e5) { req.destroy(); no(new HttpError(413, 'Too large')); } });
  req.on('end', () => ok(s));
});
const json = (res, st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const TYPES = { '.html': 'text/html', '.json': 'application/json', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

function serve(p, res) {
  if (p === '/config.js' && ['local', 'supabase'].includes(ENV.NAVERA_DATA_SOURCE)) { // QA only: the browser checks choose the app's data source for their run
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(ROOT, 'public', 'config.js'), 'utf8').replace(/DATA_SOURCE: '\w+'/, `DATA_SOURCE: '${ENV.NAVERA_DATA_SOURCE}'`));
  }
  const f = path.normalize(path.join(ROOT, 'public', p === '/' ? 'index.html' : p === '/admin' ? 'admin.html' : p));
  if (!f.startsWith(path.join(ROOT, 'public')) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) bad('Not found', 404);
  res.writeHead(200, { 'content-type': (TYPES[path.extname(f)] || 'text/plain') + '; charset=utf-8' });
  fs.createReadStream(f).pipe(res);
}

async function handle(req, res) {
  try {
    const url = new URL(req.url, 'http://x');
    if (!url.pathname.startsWith('/api/')) return serve(url.pathname, res);
    const hit = routes.find(([m, re]) => m === req.method && re.test(url.pathname)) || bad('Not found', 404);
    const [, re, auth, h] = hit;
    const raw = await rawBody(req);
    let b = {}; try { b = raw ? JSON.parse(raw) : {}; } catch { bad('Bad JSON'); }
    const c = { m: url.pathname.match(re), q: url.searchParams, b, raw, headers: req.headers, remoteAddress: req.socket.remoteAddress };
    if (auth === 'admin' && !safeEq(req.headers['x-admin-key'] || '', ADMIN_KEY)) bad('Owner key required', 401);
    if (auth === 'user') c.u = userFrom(req);
    json(res, 200, await h(c));
  } catch (e) {
    if (!e.status) console.error(e);
    json(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong' });
  }
}

export const start = (port = ENV.PORT || 3000) => new Promise((ok, fail) => {
  const options = walletTestMode && typeof port !== 'object' ? { port: Number(port), host: '127.0.0.1' } : port;
  const s = http.createServer(handle).once('error', fail).listen(options, () => ok(s));
});
if (process.argv[1] === fileURLToPath(import.meta.url)) setInterval(() => { try { sendReminders(); } catch (e) { console.error('reminders failed', e.message); } }, 10 * 60e3).unref();
if (process.argv[1] === fileURLToPath(import.meta.url)) start().then(s => {
  console.log(`Navera Fresh running: http://localhost:${s.address().port}  owner dashboard: /admin${DEV ? `  (key: ${ADMIN_KEY})` : ''}`);
  console.log(`Login codes: ${smsOn ? 'MSG91 SMS' : 'shown on screen (test mode)'} | Payments: ${rzpOn ? 'Razorpay' : DEV ? 'simulated' : 'OFF'} | WhatsApp: ${waOn ? 'automatic' : 'owner taps Send'}`);
});
