// Every Supabase call the customer app makes lives in this file (round A).
// With NAVERA_CONFIG.DATA_SOURCE = 'supabase', index.html's api(path, method, body) sends each request here instead of to
// /api, and gets back the same shapes server.js returns, so the screens are the same whichever source is on.
// Round A: sign in, profile, catalog and delivery dates, one-time orders (place, list, cancel).
// Round B: the wallet (balance, transactions, Add money with test payments, paying orders from the wallet).
// Weekly plans and day requests are round C: their requests answer "Coming soon".
(() => {
  const cfg = window.NAVERA_CONFIG || {};
  if (cfg.DATA_SOURCE !== 'supabase') return;
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }, // the session stays in Supabase's own storage
  });
  const COMING_SOON = 'Coming soon';

  // ---- ids: Supabase rows have uuids, the app works with small numbers. Each uuid keeps its number on this phone. ----
  const IDS = 'nv_sb_ids';
  let map; try { map = JSON.parse(localStorage[IDS] || '{}'); } catch { map = {}; }
  map.n ||= 0; map.u ||= {};
  const rev = Object.fromEntries(Object.entries(map.u).map(([u, n]) => [n, u]));
  const num = u => {
    if (u == null) return null;
    if (!map.u[u]) { map.u[u] = ++map.n; rev[map.n] = u; try { localStorage[IDS] = JSON.stringify(map); } catch { /* private mode */ } }
    return map.u[u];
  };
  const uuid = n => rev[Number(n)] || null;

  // ---- errors: the database's messages are written for customers and are shown as they are ----
  const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
  function raise(error, status) {
    if (status === 0 || error.status === 0 || error.name === 'AuthRetryableFetchError' || /Failed to fetch|NetworkError|Load failed|fetch failed/i.test(error.message || ''))
      throw Object.assign(new Error('offline'), { offline: true });
    const message = error.message || 'Something went wrong';
    fail(message, /^Please sign in\.?$/.test(message) || /JWT/i.test(message) ? 401 : error.status || status || 400);
  }
  async function rpc(fn, args = {}) {
    const r = await sb.rpc(fn, args);
    if (r.error) raise(r.error, r.status);
    return r.data;
  }

  // ---- dates: the catalog gives cutoffs as India time without a zone, e.g. 2026-12-11T18:00 ----
  const istIso = local => new Date(local + ':00+05:30').toISOString();
  const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
  let cat = null;
  const cutoffOf = date => istIso(addDays(date, -1) + 'T' + (cat?.cutoff_time || '18:00'));

  // ---- catalog: one row per pack in Supabase; the app groups packs under their product (paneer, ghee) ----
  const packLabel = (size, unit) => `${size} ${unit}`;
  const productName = name => String(name || '').replace(/\s*\d+(\.\d+)?\s*(g|gm|kg|ml|l)\s*$/i, '').trim() || String(name || '');
  async function catalog() {
    cat = await rpc('app_catalog', {});
    const groups = {};
    for (const p of cat.products) {
      const g = groups[p.kind] ||= { id: num('kind:' + p.kind), name: productName(p.name), kind: p.kind, descr: p.description || '', variants: [] };
      // prices come only from the database; weekly_price is what a weekly plan will charge (round B)
      g.variants.push({ id: num(p.id), label: packLabel(p.size, p.unit), price: Number(p.price), weekly_price: Number(p.weekly_price) });
    }
    const [h, m] = String(cat.cutoff_time || '18:00').split(':').map(Number);
    return {
      source: 'supabase', dev: false, sms_autofill: false, pay_mode: 'off', sub_discount_pct: 0, referral_bonus: 0,
      cutoff_hour: h + (m || 0) / 60, accepting_orders: cat.accepting_orders !== false, wallet: cat.wallet,
      products: Object.values(groups),
      communities: cat.areas.map(a => ({ id: num(a.id), name: a.name, days: (a.delivery_days || []).join(',') })),
    };
  }
  async function slots(cid) {
    const id = uuid(cid);
    if (!id) return [];
    const c = await rpc('app_catalog', { p_area_id: id });
    if (c.accepting_orders === false) return [];
    return (c.delivery_dates || []).slice(0, 4).map(d => ({ date: d.date, cutoff: istIso(d.cutoff) }));
  }
  // The farm story and licence: the database has no table for these yet, so the app keeps its own copy for now.
  const trust = () => ({ images: [], count: 0, avg: null, reviews: [], certs: ['FSSAI Lic. No. 22426358000260'],
    story: 'At Navera, freshness begins with your order. We source fresh cow’s milk from our village dairy and begin preparing your paneer within an hour of sourcing the milk.\n\nWe use only milk and natural lemon, prepare paneer in small batches and bring it fresh to your door on your community’s delivery day.\n\nOur ghee is made in small batches from pure cow milk.' });

  // ---- sign in ----
  const normPhone = v => /^(?:(?:\+|00)?91|0)?([6-9]\d{9})$/.exec(String(v ?? '').trim().replace(/[\s()-]/g, ''))?.[1] ?? null;
  async function otp(b) {
    const phone = normPhone(b.phone) || fail('Enter a valid 10-digit mobile number');
    const { error } = await sb.auth.signInWithOtp({ phone: '+91' + phone });
    if (error) raise(error);
    return { ok: true, phone, resend_seconds: 60 }; // Supabase's minimum time between two codes for one number
  }
  const WRONG_CODE = "That code didn't work. Check it, or tap Resend for a new one.";
  let verified = null; // the number whose code was checked in this visit; only the new-customer form that follows reuses its session
  async function login(b) {
    const phone = normPhone(b.phone) || fail('Enter a valid 10-digit mobile number');
    const { data: { session } } = await sb.auth.getSession();
    // the code is always checked, whatever session is stored; the one exception is the new-customer form sent right after
    const formAfterCode = b.name !== undefined && verified === phone && String(session?.user?.phone || '').endsWith(phone);
    if (!formAfterCode) {
      verified = null;
      const { error } = await sb.auth.verifyOtp({ phone: '+91' + phone, token: String(b.code), type: 'sms' });
      // a wrong or expired code: our own words, not the auth service's ("Token has expired or is invalid")
      if (error && error.status !== 0 && (error.code === 'otp_expired' || /expired|invalid/i.test(error.message || ''))) fail(WRONG_CODE);
      if (error) raise(error);
      verified = phone;
    }
    let args = {};
    if (b.name !== undefined) {
      if (String(b.name).trim().length < 2) fail('Tell us your name');
      if (!uuid(b.community_id)) fail('Choose your apartment');
      if (!String(b.flat || '').trim()) fail('Enter your flat number');
      // a wrong referral code: the database's message ("That referral code was not found."), shown as it is
      args = { p_name: String(b.name).trim(), p_area_id: uuid(b.community_id), p_flat: String(b.flat).trim(), p_referral_code: String(b.ref || '').trim().toUpperCase() || null };
    }
    const r = await rpc('app_link_account', args);
    if (r.needs_profile) return { needs_name: true };
    return { token: 'supabase' };
  }
  const hasSession = async () => !!(await sb.auth.getSession()).data.session;
  // scope 'local' clears the session saved on this phone without asking the server, so it works offline too
  const signOut = () => { verified = null; return sb.auth.signOut({ scope: 'local' }).catch(() => {}); };

  // ---- profile ----
  async function customer() {
    const link = await rpc('app_link_account', {});
    if (link.needs_profile) { await signOut(); fail('Please sign in again.', 401); } // signed in, but the new-customer form was never finished
    const r = await sb.from('customers').select('id,name,phone,delivery_area_id,flat,email,date_of_birth,family_size,notify_plan_reminders,notify_offers,referral_code')
      .eq('id', link.customer_id).single();
    if (r.error) raise(r.error, r.status);
    return r.data;
  }
  const meOut = (c, w) => ({ ...funds(w), id: num(c.id), name: c.name, phone: c.phone, community_id: num(c.delivery_area_id), flat: c.flat || '', ref_code: c.referral_code || '',
    email: c.email || '', gender: '', dob: c.date_of_birth || '', family: c.family_size || 1,
    notif: { sub_reminders: c.notify_plan_reminders !== false, offers: c.notify_offers !== false } });
  async function saveProfile(b) {
    const c = await customer(), pick = (v, cur) => v === undefined ? cur : v;
    if (b.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email)) fail('Enter a valid email address');
    // an apartment number this phone does not know keeps the saved apartment; it is never cleared
    await rpc('app_update_profile', {
      p_name: pick(b.name, c.name), p_area_id: (b.community_id && uuid(b.community_id)) || c.delivery_area_id, p_flat: pick(b.flat, c.flat),
      p_email: pick(b.email, c.email) || null, p_date_of_birth: pick(b.dob, c.date_of_birth) || null, p_family_size: pick(b.family, c.family_size),
      p_notify_plan_reminders: pick(b.sub_reminders, c.notify_plan_reminders), p_notify_offers: pick(b.offers, c.notify_offers),
    });
    return me();
  }
  const me = async () => { const c = await customer(); return meOut(c, await walletRaw()); };

  // ---- orders: Row Level Security returns only the signed-in customer's own rows ----
  // Tracker: Confirmed (created_at) > Milk sourced (sourced_at) > Freshly prepared and packed (prepared_at, or status preparing)
  // > Out for delivery (dispatched) > Delivered. The app's stage names: placed > sourced > made > out > delivered.
  const stage = o => o.status === 'confirmed' ? (o.prepared_at ? 'made' : o.sourced_at ? 'sourced' : 'placed')
    : { preparing: 'made', dispatched: 'out', delivered: 'delivered', cancelled: 'cancelled' }[o.status] || 'placed';
  const ms = t => t ? Date.parse(t) : null;
  async function orders() {
    if (!cat) await catalog();
    const r = await sb.from('orders')
      .select('id,reference,delivery_date,status,total,payment_choice,payment_status,subscription_id,wallet_short,created_at,sourced_at,prepared_at,dispatched_at,delivered_at,order_items(product_id,quantity,unit_price,weight_grams,products(name,kind,unit))')
      .order('delivery_date', { ascending: false }).order('created_at', { ascending: false }).limit(30);
    if (r.error) raise(r.error, r.status);
    return r.data.map(o => {
      const detail = (o.order_items || []).map(i => ({ qty: i.quantity, price: Number(i.unit_price), name: productName(i.products?.name || 'Item'),
        label: packLabel(i.weight_grams, i.products?.unit || 'g'), kind: i.products?.kind || 'paneer' }));
      const status = stage(o), cutoff = cutoffOf(o.delivery_date);
      return { id: num(o.id), ref: o.reference, date: o.delivery_date, status, total: Number(o.total), discount: 0,
        pay_method: o.payment_choice || 'cod', paid: o.payment_status === 'paid' ? 1 : 0, sub_id: num(o.subscription_id), wallet_short: o.wallet_short ? 1 : 0,
        created_at: ms(o.created_at), sourced_at: ms(o.sourced_at), made_at: ms(o.prepared_at), out_at: ms(o.dispatched_at), delivered_at: ms(o.delivered_at),
        items: detail.map(l => `${l.qty} × ${l.name} ${l.label}`).join(', '), detail,
        lines: (o.order_items || []).map(i => ({ variant_id: num(i.product_id), qty: i.quantity })),
        cutoff, wallet_refunded: false, reviewed: false,
        can_cancel: o.status === 'confirmed' && !o.subscription_id && Date.now() < Date.parse(cutoff) };
    });
  }
  async function placeOrder(b) {
    if (b.pay !== 'cod' && b.pay !== 'wallet') fail('Please choose pay on delivery or wallet.');
    const items = (b.items || []).map(i => ({ product_id: uuid(i.variant_id), quantity: Number(i.qty) }));
    if (items.some(i => !i.product_id)) fail('That pack is not available.');
    // p_client_ref: one per checkout attempt, sent again on a retry, so a retry never makes a second order
    const r = await rpc('app_place_order', { p_items: items, p_delivery_date: b.date, p_payment_choice: b.pay, p_client_ref: b.client_ref, p_address_note: b.address_note || null });
    return { id: num(r.order_id), total: Number(r.total), ref: r.reference };
  }
  async function cancelOrder(id) {
    const o = uuid(id) || fail('Order not found.', 404);
    return rpc('app_cancel_order', { p_order_id: o });
  }

  // ---- wallet: the database keeps the money; the app only reads it and starts test payments ----
  // One app_wallet call answers the balance and the transactions; the two requests a wallet page makes together share it.
  let walletCall = null;
  function walletRaw() {
    walletCall ||= rpc('app_wallet').finally(() => setTimeout(() => { walletCall = null; }, 0));
    return walletCall;
  }
  const funds = w => {
    const balance = Number(w.balance), reserved = Number(w.reserved);
    return { balance, reserved, available: Number(w.available), is_low: !!w.is_low };
  };
  async function walletSummary() {
    const [w] = await Promise.all([walletRaw(), cat ? null : catalog()]);
    const c = cat.wallet || {};
    return { ...funds(w), test_mode: !!c.test_mode, settings: { enabled: c.enabled !== false, min: Number(c.min), max: Number(c.max),
      threshold: Number(c.low_balance), recommended: Number(c.recommended), presets: (c.presets || []).map(Number) } };
  }
  // A top-up the customer left before choosing a result is still waiting for payment: it shows as Pending.
  const topupStatus = st => st === 'created' ? 'pending' : st;
  const title = r => ({ topup: 'Added to wallet', order_debit: 'Order ' + (r.order || ''), refund: 'Refund for ' + (r.order || 'your order'),
    referral: 'Referral reward', welcome: 'Welcome credit', adjustment: 'Adjustment' })[r.type] || 'Wallet';
  async function walletHistory(q) {
    const w = await walletRaw(), recent = q.get('view') === 'recent', limit = Math.min(50, Math.max(1, Number(q.get('limit')) || 5));
    const ledger = (w.recent || []).map(r => ({ amount: Number(r.amount), created_at: Date.parse(r.at), status: r.type === 'topup' ? 'succeeded' : undefined,
      title: title(r), ...(r.type === 'adjustment' && String(r.note || '').trim() ? { note: r.note } : {}) }));
    const attempts = (w.attempts || []).map(t => ({ amount: Number(t.amount), created_at: Date.parse(t.at), status: topupStatus(t.status), topup_id: num(t.id), title: 'Added to wallet' }))
      .filter(t => recent ? t.status === 'pending' : true);
    const all = [...ledger, ...attempts].sort((a, b) => b.created_at - a.created_at);
    const from = Number(q.get('before')) || 0, entries = all.slice(from, from + limit);
    return { entries, has_transactions: all.length > 0 || (w.attempts || []).length > 0, next: from + limit < all.length ? String(from + limit) : null };
  }
  async function topupStart(b) {
    if (!cat) await catalog();
    const r = await rpc('app_topup_start', { p_amount: Number(b.amount), p_idempotency_key: b.idempotency_key });
    // the same key sent again (a double tap, a retry) answers with the attempt it already made
    return { id: num(r.topup_id), amount: Number(r.amount), status: topupStatus(r.status), provider: r.provider || (cat.wallet?.test_mode ? 'test' : 'razorpay') };
  }
  async function topupResult(id, b) {
    const t = uuid(id) || fail('Payment not found.', 404);
    const result = { Success: 'succeeded', Pending: 'pending', Failed: 'failed' }[b.outcome] || fail('Unknown result.');
    const r = await rpc('app_topup_test_result', { p_topup_id: t, p_result: result });
    return { id: Number(id), amount: Number(r.amount), status: r.status, provider: 'test' };
  }

  // ---- the same routes as server.js ----
  async function api(path, method = 'GET', body = {}) {
    const [p, qs] = path.split('?'), q = new URLSearchParams(qs || ''), b = body || {};
    const is = (m, route) => method === m && p === route;
    let m;
    if (is('GET', '/catalog')) return catalog();
    if (is('GET', '/slots')) return slots(q.get('community_id'));
    if (is('GET', '/trust')) return trust();
    if (is('POST', '/otp')) return otp(b);
    if (is('POST', '/login')) return login(b);
    if (is('GET', '/me')) return me();
    if (is('PUT', '/me')) return saveProfile(b);
    if (is('PUT', '/me/notifications')) return saveProfile({ sub_reminders: b.sub_reminders, offers: b.offers });
    if (is('GET', '/orders')) return orders();
    if (is('POST', '/orders')) return placeOrder(b);
    if (method === 'POST' && (m = /^\/orders\/(\d+)\/cancel$/.exec(p))) return cancelOrder(m[1]);
    if (is('GET', '/wallet/summary')) return walletSummary();
    if (is('GET', '/wallet/history')) return walletHistory(q);
    if (is('POST', '/wallet/topups')) return topupStart(b);
    if (method === 'POST' && (m = /^\/wallet\/topups\/(\d+)\/test-confirm$/.exec(p))) return topupResult(m[1], b);
    if (is('GET', '/subs')) return []; // weekly plans: round C
    return fail(COMING_SOON, 501); // weekly plans, day requests, reviews, referrals: round C
  }
  window.NaveraData = { source: 'supabase', api, hasSession, signOut };
})();
