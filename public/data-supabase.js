// Every Supabase call the customer app makes lives in this file (round A).
// With NAVERA_CONFIG.DATA_SOURCE = 'supabase', index.html's api(path, method, body) sends each request here instead of to
// /api, and gets back the same shapes server.js returns, so the screens are the same whichever source is on.
// Round A: sign in, profile, catalog and delivery dates, one-time orders (place, list, cancel).
// Round B: the wallet (balance, transactions, Add money with test payments or Cashfree UPI, paying orders from the wallet).
// Round C: the weekly plan (start, change items, day and payment, skip, pause, resume, cancel), day requests and ratings.
// Delete account: app_delete_account_check and app_delete_account (local mode has no account deletion).
// Notifications: the bell's list (app_notifications, app_notifications_read) and this phone's push token
// (app_push_register on sign-in, app_push_unregister on sign-out and when the customer turns this phone's switch off).
// Paying for orders: app_dues, app_claim_paid and the edge function cashfree-order (Pay now), with the Pay bar and panel in pay.js.
// Refer & Earn: app_catalog's 'referral' (on/off and the amounts, signed out too) and app_referral (my code, link, reward
// and counts). Rewards come off an order on the server: app_place_order's p_use_reward; the app never sends an amount.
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
    // the wallet does not cover an order or a plan: 402, as server.js answers, so the screens can offer Add money
    if (r.error && /^Your wallet does not cover/.test(r.error.message || '')) fail(r.error.message, 402);
    if (r.error) raise(r.error, r.status);
    return r.data;
  }

  // ---- dates: the catalog gives cutoffs as India time without a zone, e.g. 2026-12-11T18:00 ----
  const istIso = local => new Date(local + ':00+05:30').toISOString();
  const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
  let cat = null;
  let myArea = null; // the signed-in customer's apartment, for the plan's "day stopped" check
  const packs = {}; // product uuid -> its price, weekly price, label and name, from the catalog
  const cutoffOf = date => istIso(addDays(date, -1) + 'T' + (cat?.cutoff_time || '18:00'));

  // ---- catalog: one row per pack in Supabase; the app groups packs under their product (paneer, ghee) ----
  const packLabel = (size, unit) => `${size} ${unit}`;
  const productName = name => String(name || '').replace(/\s*\d+(\.\d+)?\s*(g|gm|kg|ml|l)\s*$/i, '').trim() || String(name || '');
  async function catalog() {
    cat = await rpc('app_catalog', {});
    const groups = {};
    for (const p of cat.products) {
      packs[p.id] = { price: Number(p.price), weekly: Number(p.weekly_price), label: packLabel(p.size, p.unit), name: productName(p.name), kind: p.kind };
      const g = groups[p.kind] ||= { id: num('kind:' + p.kind), name: productName(p.name), kind: p.kind, descr: p.description || '', variants: [] };
      // prices come only from the database; weekly_price is what a weekly plan will charge (round B)
      g.variants.push({ id: num(p.id), label: packLabel(p.size, p.unit), price: Number(p.price), weekly_price: Number(p.weekly_price) });
    }
    const [h, m] = String(cat.cutoff_time || '18:00').split(':').map(Number);
    return {
      source: 'supabase', dev: false, sms_autofill: false, pay_mode: 'off', sub_discount_pct: 0, referral_bonus: 0,
      cutoff_hour: h + (m || 0) / 60, accepting_orders: cat.accepting_orders !== false, wallet: cat.wallet,
      whatsapp_number: cat.whatsapp_number || '', // the business number from settings (the address help line)
      referral: referralOut(cat.referral), // Refer & Earn: shown only while the owner has it switched on
      products: Object.values(groups),
      communities: cat.areas.map(a => ({ id: num(a.id), name: a.name, days: (a.delivery_days || []).join(',') })),
    };
  }
  const referralOut = r => ({ enabled: r?.enabled === true, referrer_reward: Number(r?.referrer_reward) || 0, friend_reward: Number(r?.friend_reward) || 0 });
  async function slots(cid) {
    const id = uuid(cid);
    if (!id) return [];
    const c = await rpc('app_catalog', { p_area_id: id });
    if (c.accepting_orders === false) return [];
    return (c.delivery_dates || []).slice(0, 4).map(d => ({ date: d.date, cutoff: istIso(d.cutoff) }));
  }
  // The farm story and licence: the database has no table for these yet, so the app keeps its own copy for now.
  const trust = () => ({ images: [], count: 0, avg: null, reviews: [], certs: ['FSSAI Lic. No. 22426358000260'],
    story: 'At Navera, freshness begins with your order. We source fresh milk from free-roaming cared cows, around 100 km away from Chennai, and prepare your paneer only after you order.\n\nWe use only milk and natural lemon, prepare paneer in small batches and bring it fresh to your door on your community’s delivery day.\n\nOur ghee is made in small batches from pure cow milk.' });

  // ---- sign in ----
  const normPhone = v => /^(?:(?:\+|00)?91|0)?([6-9]\d{9})$/.exec(String(v ?? '').trim().replace(/[\s()-]/g, ''))?.[1] ?? null;
  async function otp(b) {
    const phone = normPhone(b.phone) || fail('Enter a valid 10-digit mobile number');
    const { error } = await sb.auth.signInWithOtp({ phone: '+91' + phone }); // SMS or WhatsApp: Supabase's send hook decides
    if (error) sendFailed(error); // no code was sent: the app stays on the phone screen
    return { ok: true, phone, resend_seconds: 60 }; // Supabase's minimum time between two codes for one number
  }
  // Supabase's reason a code was not sent, in plain words. Readable messages are shown as they are.
  function sendFailed(error) {
    const code = error.code || '', message = error.message || '';
    if (code === 'over_sms_send_rate_limit' || /only request this after/i.test(message)) {
      const s = /after (\d+) seconds?/i.exec(message)?.[1];
      fail(s ? `Please wait ${s} seconds before asking for another code.` : 'Please wait a minute before asking for another code.', 429);
    }
    if (code === 'over_request_rate_limit' || error.status === 429) fail('Too many codes asked for. Please try again in a few minutes.', 429);
    if (/^(sms_send_failed|hook_|unexpected_failure|phone_provider_disabled)/.test(code) || /provider|hook|twilio|messagebird|vonage|status code|internal|unexpected/i.test(message))
      fail("We couldn't send the code right now. Please try again in a few minutes.", error.status || 502);
    raise(error);
  }
  const WRONG_CODE = "That code didn't work or has expired. Please try again or tap Resend.";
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
      if (!cat) await catalog();
      const other = isOther(b.community_id); // Other needs the apartment's name (the database says so too); the flat and address are optional
      // a wrong referral code: the database's message ("That referral code was not found."), shown as it is
      args = { p_name: String(b.name).trim(), p_area_id: uuid(b.community_id), p_flat: String(b.flat || '').trim() || null, p_referral_code: String(b.ref || '').trim().toUpperCase() || null,
        ...(other ? { p_other_area_name: String(b.other_area_name || '').trim() || null, p_address: String(b.address || '').trim() || null } : {}) };
    }
    const r = await rpc('app_link_account', args);
    if (r.needs_profile) return { needs_name: true };
    return { token: 'supabase' };
  }
  // the area named "Other": a customer whose apartment is not listed (its name is required, the address optional)
  const isOther = cid => { const id = uuid(cid); return !!id && /^\s*other\s*$/i.test(cat?.areas.find(a => a.id === id)?.name || ''); };
  const hasSession = async () => !!(await sb.auth.getSession()).data.session;
  // scope 'local' clears the session saved on this phone without asking the server, so it works offline too.
  // First, while still signed in, this phone's push token is taken off the account (2.5 s at most; offline it cannot be,
  // and the account's pushes may then still reach this phone until another account registers it).
  async function signOut() {
    verified = null;
    const token = window.NaveraPush?.token();
    if (token && (await sb.auth.getSession()).data.session)
      await Promise.race([sb.rpc('app_push_unregister', { p_token: token }), new Promise(ok => setTimeout(ok, 2500))]).catch(() => {});
    return sb.auth.signOut({ scope: 'local' }).catch(() => {});
  }

  // ---- profile ----
  async function customer() {
    const link = await rpc('app_link_account', {});
    if (link.needs_profile) { await signOut(); fail('Please sign in again.', 401); } // signed in, but the new-customer form was never finished
    const r = await sb.from('customers').select('id,name,phone,delivery_area_id,flat,other_area_name,address_line,email,date_of_birth,family_size,notify_plan_reminders,notify_offers,referral_code')
      .eq('id', link.customer_id).single();
    if (r.error) raise(r.error, r.status);
    myArea = r.data.delivery_area_id;
    return r.data;
  }
  // wallet_history: anything ever in the wallet (a transaction or a top-up attempt); with ₹0 and none, the app hides the Wallet badge
  const meOut = (c, w) => ({ ...funds(w), wallet_history: (w.recent || []).length > 0 || (w.attempts || []).length > 0, id: num(c.id), name: c.name, phone: c.phone, community_id: num(c.delivery_area_id), flat: c.flat || '',
    other_area_name: c.other_area_name || '', address_line: c.address_line || '', ref_code: c.referral_code || '',
    email: c.email || '', gender: '', dob: c.date_of_birth || '', family: c.family_size || 1,
    notif: { sub_reminders: c.notify_plan_reminders !== false, offers: c.notify_offers !== false } });
  async function saveProfile(b) {
    const c = await customer(), pick = (v, cur) => v === undefined ? cur : v;
    if (b.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email)) fail('Enter a valid email address');
    // an apartment number this phone does not know keeps the saved apartment; it is never cleared
    // the Other fields are always sent: the database clears them when they are left out (and for a listed apartment)
    if (!cat) await catalog();
    const area = (b.community_id && uuid(b.community_id)) || c.delivery_area_id;
    await rpc('app_update_profile', {
      p_name: pick(b.name, c.name), p_area_id: area, p_flat: pick(b.flat, c.flat),
      p_other_area_name: String(pick(b.other_area_name, c.other_area_name) || '').trim() || null, p_address: String(pick(b.address, c.address_line) || '').trim() || null,
      p_email: pick(b.email, c.email) || null, p_date_of_birth: pick(b.dob, c.date_of_birth) || null, p_family_size: pick(b.family, c.family_size),
      p_notify_plan_reminders: pick(b.sub_reminders, c.notify_plan_reminders), p_notify_offers: pick(b.offers, c.notify_offers),
    });
    return me();
  }
  // the referral answer rides along with /me: the available reward is needed at checkout even when the feature is off.
  // A database without app_referral yet answers null, and the app then shows no reward.
  const referral = () => rpc('app_referral').then(r => r && { ...referralOut(r), code: r.code || '', link: r.link || '', available: Number(r.available) || 0,
    invited: Number(r.invited) || 0, pending: Number(r.pending) || 0, earned: Number(r.earned) || 0, earned_total: Number(r.earned_total) || 0,
    referred_status: r.referred_status || null }).catch(e => { if (e.offline) throw e; return null; });
  const me = async () => {
    const c = await customer(), [w, ref] = await Promise.all([walletRaw(), referral()]);
    return { ...meOut(c, w), referral: ref, ref_code: ref?.code || c.referral_code || '' };
  };

  // ---- orders: Row Level Security returns only the signed-in customer's own rows ----
  // Tracker: Confirmed (created_at) > Milk sourced (sourced_at) > Freshly prepared and packed (prepared_at, or status preparing)
  // > Out for delivery (dispatched) > Delivered. The app's stage names: placed > sourced > made > out > delivered.
  const stage = o => o.status === 'confirmed' ? (o.prepared_at ? 'made' : o.sourced_at ? 'sourced' : 'placed')
    : { preparing: 'made', dispatched: 'out', delivered: 'delivered', cancelled: 'cancelled' }[o.status] || 'placed';
  const ms = t => t ? Date.parse(t) : null;
  async function orders() {
    if (!cat) await catalog();
    const r = await sb.from('orders')
      .select('id,reference,delivery_date,status,order_type,total,reward_discount,payment_choice,payment_status,payment_method,subscription_id,wallet_short,created_at,sourced_at,prepared_at,dispatched_at,delivered_at,reviews(id,rating),order_items(product_id,quantity,unit_price,weight_grams,products(name,kind,unit))')
      .order('delivery_date', { ascending: false }).order('created_at', { ascending: false }).limit(100); // Past deliveries › See all lists these
    if (r.error) raise(r.error, r.status);
    return r.data.map(o => {
      const detail = (o.order_items || []).map(i => ({ qty: i.quantity, price: Number(i.unit_price), name: productName(i.products?.name || 'Fresh Paneer'), // a pack no longer sold (100 g) is hidden from customers, so its name is not in the answer
       
        label: packLabel(i.weight_grams, i.products?.unit || 'g'), kind: i.products?.kind || 'paneer' }));
      const status = stage(o), cutoff = cutoffOf(o.delivery_date);
      return { id: num(o.id), ref: o.reference, date: o.delivery_date, status, total: Number(o.total), discount: 0, reward: Number(o.reward_discount) || 0,
        pay_method: o.payment_choice || 'cod', paid: o.payment_status === 'paid' ? 1 : 0, paid_by: o.payment_method || null, // paid_by: cash, upi or wallet
        sample: o.order_type === 'sample', // a free sample the team gave: nothing to pay
        sub_id: num(o.subscription_id), wallet_short: o.wallet_short ? 1 : 0,
        created_at: ms(o.created_at), sourced_at: ms(o.sourced_at), made_at: ms(o.prepared_at), out_at: ms(o.dispatched_at), delivered_at: ms(o.delivered_at),
        items: detail.map(l => `${l.qty} × ${l.name} ${l.label}`).join(', '), detail,
        lines: (o.order_items || []).map(i => ({ variant_id: num(i.product_id), qty: i.quantity })),
        cutoff, reviewed: [].concat(o.reviews || []).length > 0, rating: Number([].concat(o.reviews || [])[0]?.rating) || null,
        // a cancelled order paid from the wallet went back to the wallet (app_cancel_order / admin_cancel_order)
        wallet_refunded: o.status === 'cancelled' && o.payment_status === 'paid' && o.payment_method === 'wallet' && Number(o.total) > 0,
        can_cancel: NaveraDeliveries.canCancel({ open: o.status === 'confirmed', sub_id: o.subscription_id, cutoff, paid: o.payment_status === 'paid',
          paid_by: o.payment_method, total: o.total }) };
    });
  }
  async function placeOrder(b) {
    if (b.pay !== 'cod' && b.pay !== 'wallet') fail('Please choose pay after delivery or wallet.');
    const items = (b.items || []).map(i => ({ product_id: uuid(i.variant_id), quantity: Number(i.qty) }));
    if (items.some(i => !i.product_id)) fail('That pack is not available.');
    // p_client_ref: one per checkout attempt, sent again on a retry, so a retry never makes a second order
    const r = await rpc('app_place_order', { p_items: items, p_delivery_date: b.date, p_payment_choice: b.pay, p_client_ref: b.client_ref, p_address_note: b.address_note || null,
      p_use_reward: b.use_reward !== false }); // the server works out the reward; "Don't use now" sends false
    return { id: num(r.order_id), total: Number(r.total), ref: r.reference, reward: Number(r.reward_discount) || 0 };
  }
  async function rateOrder(b) {
    const o = uuid(b.order_id) || fail('Order not found.', 404);
    return rpc('app_rate_order', { p_order_id: o, p_rating: Number(b.rating), p_comment: String(b.text || '').trim() || null });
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
    return { ...funds(w), test_mode: !!c.test_mode, provider: w.provider === 'cashfree' ? 'cashfree' : 'test', settings: { enabled: c.enabled !== false, min: Number(c.min), max: Number(c.max),
      threshold: Number(c.low_balance), recommended: Number(c.recommended), presets: (c.presets || []).map(Number) } };
  }
  // A top-up the customer left before choosing a result is still waiting for payment: it shows as Pending.
  const topupStatus = st => st === 'created' ? 'pending' : st;
  const title = r => ({ topup: 'Added to wallet', order_debit: 'Order ' + (r.order || ''), refund: 'Refund for ' + (r.order || 'your order'),
    referral: 'Referral reward', welcome: 'Welcome credit', adjustment: 'Adjustment' })[r.type] || 'Wallet';
  // Top-ups that did not go through: pending and review always; failed and expired only from the last 7 days.
  // The same rows show in Recent transactions and in the full history.
  const WEEK = 7 * 864e5;
  const shownAttempt = (t, now) => (t.status !== 'failed' && t.status !== 'expired') || now - t.created_at <= WEEK;
  async function walletHistory(q) {
    const w = await walletRaw(), limit = Math.min(50, Math.max(1, Number(q.get('limit')) || 5)), now = Date.now();
    const ledger = (w.recent || []).map(r => ({ amount: Number(r.amount), created_at: Date.parse(r.at), status: r.type === 'topup' ? 'succeeded' : undefined,
      title: title(r), ...(r.type === 'adjustment' && String(r.note || '').trim() ? { note: r.note } : {}) }));
    const attempts = (w.attempts || []).map(t => ({ amount: Number(t.amount), created_at: Date.parse(t.at), status: topupStatus(t.status), topup_id: num(t.id), provider: t.provider || 'test', title: 'Added to wallet' }))
      .filter(t => shownAttempt(t, now));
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

  // ---- Add money by UPI through Cashfree: the edge function cashfree-topup (signed-in customer's token) ----
  // The app only ever gets a payment_session_id. The wallet is credited only by the server, once Cashfree says PAID.
  async function cashfree(body, fn = 'cashfree-topup') {
    const { data, error } = await sb.functions.invoke(fn, { body });
    if (error) {
      if (error.name === 'FunctionsFetchError') throw Object.assign(new Error('offline'), { offline: true });
      let message = '';
      try { message = (await error.context?.json?.())?.error || ''; } catch { /* no readable body */ }
      fail(message || 'Couldn’t reach the payment service. Please try again.', error.context?.status || 502);
    }
    if (data?.error) fail(data.error);
    return data || {};
  }
  async function cashfreeCreate(b) {
    const r = await cashfree({ action: 'create', amount: Number(b.amount), idempotency_key: b.idempotency_key,
      ...(b.return_url && !window.NAVERA_NATIVE && { return_url: b.return_url }) });
    return { id: num(r.topup_id), order_id: r.topup_id, amount: Number(r.amount ?? b.amount), status: r.status || 'pending',
      payment_session_id: r.payment_session_id || null, cf_env: r.cf_env === 'production' ? 'production' : 'sandbox' };
  }
  async function cashfreeCheck(id) {
    const t = uuid(id) || fail('Payment not found.', 404);
    const r = await cashfree({ action: 'check', topup_id: t });
    return { id: Number(id), status: r.status || 'pending', amount: Number(r.amount) || null };
  }
  // On opening the Wallet: ask once about each of this customer's top-ups still pending (newest 3, one call each).
  async function cashfreeRecheck() {
    const w = await rpc('app_wallet');
    const open = (w.attempts || []).filter(t => t.provider === 'cashfree' && t.status === 'pending').slice(0, 3);
    let settled = 0;
    for (const t of open) {
      try { if ((await cashfree({ action: 'check', topup_id: t.id })).status !== 'pending') settled++; }
      catch (e) { if (e.offline) throw e; } // one the server cannot check now is left for the next opening
    }
    return { checked: open.length, settled };
  }

  // ---- paying for orders: app_dues (what is owed and the ways to pay), app_claim_paid ("I've paid", for an admin to
  // check; it never marks anything paid) and Pay now through the edge function cashfree-order. The amount always comes
  // from the database; orders are marked paid only by the server (Cashfree said PAID) or by an admin. ----
  const PAY_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  async function dues() {
    const r = await rpc('app_dues') || {};
    return { direct_enabled: !!r.direct_enabled, online_enabled: !!r.online_enabled, upi_id: r.upi_id || '', upi_name: r.upi_name || '',
      qr_path: r.qr_path || '', due_total: Number(r.due_total) || 0,
      orders: (r.orders || []).map(o => ({ id: num(o.id), ref: o.reference, date: o.date, status: o.status, total: Number(o.total),
        is_due: !!o.is_due, checking: !!o.checking })),
      open_online: (r.open_online || []).map(String).filter(x => PAY_ID.test(x)) };
  }
  const orderUuids = ids => {
    const out = (Array.isArray(ids) ? ids : []).map(uuid);
    if (!out.length || out.some(x => !x)) fail('Please choose an order to pay.');
    return out;
  };
  async function payClaim(b) {
    const r = await rpc('app_claim_paid', { p_order_ids: orderUuids(b.order_ids), p_idempotency_key: String(b.idempotency_key || '') });
    return { payment_id: r.payment_id, status: r.status, amount: Number(r.amount) };
  }
  async function payOnline(b) {
    const r = await cashfree({ action: 'create', order_ids: orderUuids(b.order_ids), idempotency_key: String(b.idempotency_key || ''),
      ...(b.return_url && !window.NAVERA_NATIVE && { return_url: b.return_url }) }, 'cashfree-order');
    return { payment_id: r.payment_id, amount: Number(r.amount), status: r.status || 'pending', payment_session_id: r.payment_session_id || null,
      cf_env: r.cf_env === 'production' ? 'production' : 'sandbox' };
  }
  async function payCheck(b) {
    if (!PAY_ID.test(String(b.payment_id || ''))) fail('Payment not found.', 404);
    const r = await cashfree({ action: 'check', payment_id: String(b.payment_id) }, 'cashfree-order');
    return { status: r.status || 'pending', amount: Number(r.amount) || null, unapplied: Number(r.unapplied) || 0 };
  }
  // Terms for someone not signed in: which ways to pay are switched on (the settings row anyone can read)
  async function paySwitches() {
    const r = await sb.from('settings').select('pay_direct_enabled,pay_online_enabled,pay_upi_id').limit(1).maybeSingle();
    if (r.error) raise(r.error, r.status);
    return { direct_enabled: !!r.data?.pay_direct_enabled && !!r.data?.pay_upi_id, online_enabled: !!r.data?.pay_online_enabled };
  }

  // ---- weekly plan: app_plan gives the plan and its next 4 dates; the app's screens read server.js's plan shape ----
  const dow = d => new Date(d + 'T00:00:00Z').getUTCDay();
  const todayIst = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);
  let planRow = null; // the last app_plan answer, for the calls that send the whole plan back (items, day, payment)
  async function plan() {
    if (!cat) await catalog();
    planRow = await rpc('app_plan');
    return planRow ? [planOut(planRow)] : [];
  }
  function planOut(p) {
    const items = (p.items || []).map(i => { const k = packs[i.product_id] || {};
      return { variant_id: num(i.product_id), qty: i.quantity, label: k.label || '', name: k.name || productName(i.name), price: k.price ?? Number(i.price), weekly: Number(i.price) }; });
    // dates from today: 'preparing' is past its cutoff with the weekly order on its way ("Being prepared"); 'ordered' has
    // its order, which the Deliveries list shows instead of the plan date
    const upcoming = (p.dates || []).map(d => { const cutoff = cutoffOf(d.date);
      return { date: d.date, skipped: d.state === 'skipped', paused: d.state === 'paused', locked: d.state === 'preparing' || d.state === 'ordered' || Date.now() >= Date.parse(cutoff), cutoff }; });
    const goes = upcoming.filter(u => !u.skipped && !u.paused), open = goes.filter(u => !u.locked);
    const full = items.reduce((t, i) => t + i.price * i.qty, 0), per = Number(p.per_delivery);
    // paused_until is the first plan date that delivers again; no date: paused until the customer resumes
    const paused = p.status === 'paused' && (!p.paused_until || p.paused_until > todayIst());
    const days = cat?.areas?.find(a => a.id === myArea)?.delivery_days;
    return { id: num(p.id), start_date: p.dates?.[0]?.date || p.started_on || null, every: 1, status: 'active', pay_method: p.payment_choice,
      items, upcoming, full_price: full, saving: Math.max(0, full - per), per_delivery: per,
      paused, paused_open: paused && !p.paused_until, back_on: paused ? p.paused_until || null : null,
      next_delivery: goes[0]?.date || null, next_payment_date: goes[0]?.date || null,
      change_from: upcoming.find(u => !u.locked)?.date || null,
      next_open: (p.dates || []).find(d => d.state === 'upcoming' && !upcoming.find(u => u.date === d.date).locked)?.date || null,
      // the apartment has no delivery on the plan's weekday (the database moves plans when it can, so this is rare)
      day_closed: !!days && !days.includes(p.weekday),
      // moved by the database: the apartment stopped the weekday, or the customer changed apartment (shown until moved_until)
      moved_from: p.moved_from_weekday ?? null, moved_reason: p.moved_reason === 'changed_apartment' ? 'apartment' : 'stopped' };
  }
  const planItems = list => (list || []).map(i => ({ product_id: uuid(i.variant_id) || fail('That pack is not available.'), quantity: Number(i.qty) }));
  async function myPlanRow(id) {
    const p = await rpc('app_plan');
    if (!p || num(p.id) !== Number(id)) fail('You have no weekly plan.', 404);
    return (planRow = p);
  }
  // ghee in an Every week cart (p_extra_items) is a one-time order on the plan's first delivery, paid the plan's way and
  // saved in the same call: if the order is refused, the plan is not saved either
  const extraArgs = (extra, ref) => extra?.length ? { p_extra_items: planItems(extra), p_extra_client_ref: ref || crypto.randomUUID() } : {};
  const savePlan = (p, { items, weekday, pay, extra, ref } = {}) => rpc('app_plan_save', {
    p_items: items || p.items.map(i => ({ product_id: i.product_id, quantity: i.quantity })),
    p_weekday: weekday ?? p.weekday, p_payment_choice: pay || p.payment_choice, ...extraArgs(extra, ref) });
  async function startPlan(b) {
    if (!cat) await catalog();
    if (await rpc('app_plan')) fail('You already have a weekly plan. Add these to it instead.', 409);
    // the plan starts on the date chosen at checkout; the ghee comes with that first delivery
    const r = await rpc('app_plan_save', { p_items: planItems(b.items), p_weekday: dow(b.date), p_payment_choice: b.pay === 'wallet' ? 'wallet' : 'cod',
      p_start_date: b.date, ...extraArgs(b.extra, b.client_ref && b.client_ref + '-extra') });
    return { id: num(r.plan_id), order_id: r.extra_order ? num(r.extra_order.order_id) : null, first_delivery: r.first_delivery };
  }
  async function patchPlan(id, b) {
    const p = await myPlanRow(id);
    if (b.action === 'pause') await rpc('app_plan_pause', { p_deliveries: b.until === 'resume' ? null : Number(b.deliveries) });
    else if (b.action === 'resume') await rpc('app_plan_resume');
    else if (b.action === 'cancel') await rpc('app_plan_cancel');
    else if (b.action === 'items') await savePlan(p, { items: planItems(b.items) });
    else if (b.action === 'day') await savePlan(p, { weekday: Number(b.day) });
    else if (b.action === 'add') { // an Every week checkout with a plan: paneer joins the plan, ghee comes once on its next date
      const date = planOut(p).next_open || fail('Your plan has no delivery coming up. Resume it first.', 409);
      if (b.date && b.date !== date) fail('Your plan changed. Please check the date and try again.', 409);
      const merged = p.items.map(i => ({ product_id: i.product_id, quantity: i.quantity }));
      for (const a of planItems(b.items)) { const m = merged.find(i => i.product_id === a.product_id); if (m) m.quantity += a.quantity; else merged.push(a); }
      // app_plan_save puts the ghee on the plan's first open date; when that date is skipped or paused, the ghee is a
      // separate order on the next delivery (app_plan_save's p_start_date would move the plan's start instead)
      const first = planOut(p).upcoming.find(u => !u.locked)?.date, ref = b.client_ref && b.client_ref + '-extra';
      let order = null;
      // one call when the ghee goes on the plan's first open date with the plan's own payment method
      if (first === date && (b.pay === 'wallet' ? 'wallet' : 'cod') === p.payment_choice) order = (await savePlan(p, { items: merged, extra: b.extra, ref })).extra_order;
      else {
        if (b.items?.length) await savePlan(p, { items: merged });
        if (b.extra?.length) order = await rpc('app_place_order', { p_items: planItems(b.extra), p_delivery_date: date,
          p_payment_choice: b.pay === 'wallet' ? 'wallet' : 'cod', p_client_ref: ref || crypto.randomUUID(), p_address_note: null });
      }
      return { ...(await plan())[0], added_from: date, order_id: order ? num(order.order_id) : null };
    }
    else fail('Unknown action');
    return (await plan())[0] || { id: Number(id), status: 'cancelled' };
  }
  async function putPlan(id, b) {
    const p = await myPlanRow(id);
    if (b.action) return patchPlan(id, b);
    await savePlan(p, { items: b.items ? planItems(b.items) : undefined, pay: b.pay === undefined ? undefined : b.pay === 'wallet' ? 'wallet' : 'cod' });
    return (await plan())[0];
  }
  async function skipPlan(id, b) {
    await myPlanRow(id);
    await rpc('app_plan_skip', { p_date: b.date, p_undo: !!b.undo });
    return (await plan())[0];
  }
  const dayRequest = b => rpc('app_day_request', { p_weekday: Number(b.day), p_note: String(b.note || '').trim() || null });

  // ---- delete account: the database decides what blocks it and words the reason; its message is shown as it is ----
  async function deleteAccountCheck() {
    const r = await rpc('app_delete_account_check');
    return { open_orders: Number(r?.open_orders) || 0, amount_due: Number(r?.amount_due) || 0, wallet_balance: Number(r?.wallet_balance) || 0, can_delete: r?.can_delete === true };
  }
  const deleteAccount = () => rpc('app_delete_account');

  // ---- notifications: the bell's list, newest first; kind is milk_sourced, out_for_delivery, delivered, plan_reminder or admin ----
  async function notifications(q, given = null) {
    const r = given || await rpc('app_notifications', { p_limit: Math.min(50, Math.max(1, Number(q.get('limit')) || 30)) });
    return { unread: Number(r?.unread) || 0, items: (r?.items || []).map(n => ({ id: n.id, kind: n.kind || 'admin', title: n.title || '', body: n.body || '',
      order_ref: n.order || null, order_id: n.order_id ? num(n.order_id) : null, at: Date.parse(n.at) || null, read: !!n.read })) };
  }
  // no ids: every notification is marked read (opening the list). The answer is the server's list after that, so the
  // dots and the bell show what the server has, not what this phone assumes: the read call's own list when it gives
  // one, otherwise the list read again.
  async function notificationsRead(b) {
    const r = await rpc('app_notifications_read', { p_ids: Array.isArray(b.ids) && b.ids.length ? b.ids : null });
    return notifications(new URLSearchParams({ limit: String(b.limit || 30) }), r && Array.isArray(r.items) ? r : null);
  }
  const pushRegister = b => rpc('app_push_register', { p_token: String(b.token), p_platform: 'android' });
  // Account › Notifications › "Notifications on this phone" off: this phone's token comes off the account (the bell's list stays)
  const pushUnregister = b => rpc('app_push_unregister', { p_token: String(b.token) });
  // an order's uuid in a push, as the number this phone uses for it (the same one the orders list gives it)
  const orderNum = u => u ? num(u) : null;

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
    if (is('GET', '/referral')) return referral();
    if (is('PUT', '/me')) return saveProfile(b);
    if (is('PUT', '/me/notifications')) return saveProfile({ sub_reminders: b.sub_reminders, offers: b.offers });
    if (is('GET', '/orders')) return orders();
    if (is('POST', '/orders')) return placeOrder(b);
    if (method === 'POST' && (m = /^\/orders\/(\d+)\/cancel$/.exec(p))) return cancelOrder(m[1]);
    if (is('GET', '/wallet/summary')) return walletSummary();
    if (is('GET', '/wallet/history')) return walletHistory(q);
    if (is('POST', '/wallet/topups')) return topupStart(b);
    if (method === 'POST' && (m = /^\/wallet\/topups\/(\d+)\/test-confirm$/.exec(p))) return topupResult(m[1], b);
    if (is('POST', '/wallet/cashfree')) return cashfreeCreate(b);
    if (is('POST', '/wallet/cashfree/recheck')) return cashfreeRecheck();
    if (method === 'POST' && (m = /^\/wallet\/cashfree\/(\d+)\/check$/.exec(p))) return cashfreeCheck(m[1]);
    if (is('GET', '/dues')) return dues();
    if (is('GET', '/pay/switches')) return paySwitches();
    if (is('POST', '/pay/claim')) return payClaim(b);
    if (is('POST', '/pay/online')) return payOnline(b);
    if (is('POST', '/pay/online/check')) return payCheck(b);
    if (is('GET', '/subs')) return plan();
    if (is('POST', '/subs')) return startPlan(b);
    if ((method === 'PATCH' || method === 'PUT') && (m = /^\/subs\/(\d+)$/.exec(p))) return method === 'PATCH' ? patchPlan(m[1], b) : putPlan(m[1], b);
    if (method === 'POST' && (m = /^\/subs\/(\d+)\/skip$/.exec(p))) return skipPlan(m[1], b);
    if (is('POST', '/day-requests')) return dayRequest(b);
    if (is('POST', '/reviews')) return rateOrder(b);
    if (is('GET', '/account/delete-check')) return deleteAccountCheck();
    if (is('POST', '/account/delete')) return deleteAccount();
    if (is('GET', '/notifications')) return notifications(q);
    if (is('POST', '/notifications/read')) return notificationsRead(b);
    if (is('POST', '/push/register')) return pushRegister(b);
    if (is('POST', '/push/unregister')) return pushUnregister(b);
    return fail(COMING_SOON, 501); // anything not in the database yet
  }
  window.NaveraData = { source: 'supabase', api, hasSession, signOut, deleteAccountCheck, deleteAccount, orderNum, topupNum: num };
})();
