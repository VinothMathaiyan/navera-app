-- Refer & Earn, version 1. Additive: new columns, tables, triggers and functions; existing functions are replaced with
-- versions that keep their behaviour and add the referral parts. Applied to DEV (navera-dev) as the migrations
-- refer_earn_1_schema, refer_earn_2_functions and refer_earn_3_triggers (the three parts below, in order). Safe to run once on LIVE.
-- The feature starts OFF: settings.referral_enabled = false. settings.referral_bonus (older column) is left unused.
-- Rewards are NOT wallet money: they live in reward_ledger and only ever come off an order's total.
-- The app never sends an amount: the database works out every reward and discount itself.

-- =====================================================================================================================
-- Part 1: schema
-- =====================================================================================================================
alter table public.settings
  add column if not exists referral_enabled boolean not null default false,
  add column if not exists referral_referrer_reward numeric(10,2) not null default 20 check (referral_referrer_reward >= 0),
  add column if not exists referral_friend_reward numeric(10,2) not null default 20 check (referral_friend_reward >= 0);

-- the reward taken off this order (already subtracted from total, so admin and delivery see what to collect)
alter table public.orders
  add column if not exists reward_discount numeric(10,2) not null default 0 check (reward_discount >= 0);

-- one row per referred customer (one referrer each); the amounts are the ones in settings at sign-up
create table if not exists public.referrals (
  id uuid primary key default gen_random_uuid(),
  referrer_id uuid not null references public.customers(id) on delete restrict,
  referred_id uuid not null unique references public.customers(id) on delete restrict,
  referrer_reward numeric(10,2) not null check (referrer_reward >= 0),
  friend_reward numeric(10,2) not null check (friend_reward >= 0),
  status text not null default 'pending' check (status in ('pending', 'earned', 'void')),
  earned_order_id uuid references public.orders(id) on delete restrict,
  created_at timestamptz not null default now(),
  earned_at timestamptz,
  check (referrer_id <> referred_id),
  check ((status = 'earned') = (earned_order_id is not null and earned_at is not null))
);
create index if not exists referrals_referrer_idx on public.referrals (referrer_id);

-- append-only, like wallet_ledger: + earned, − used (on an order), + released (that order was cancelled)
create table if not exists public.reward_ledger (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete restrict,
  kind text not null check (kind in ('earned', 'used', 'released')),
  amount numeric(10,2) not null,
  referral_id uuid references public.referrals(id) on delete restrict,
  order_id uuid references public.orders(id) on delete restrict,
  created_at timestamptz not null default now(),
  check ((kind = 'earned' and amount > 0 and referral_id is not null)
      or (kind = 'used' and amount < 0 and order_id is not null)
      or (kind = 'released' and amount > 0 and order_id is not null))
);
create index if not exists reward_ledger_customer_idx on public.reward_ledger (customer_id);
-- a referral pays each person once; an order uses a reward once and gets it back once
create unique index if not exists reward_ledger_earned_once on public.reward_ledger (referral_id, customer_id) where kind = 'earned';
create unique index if not exists reward_ledger_used_once on public.reward_ledger (order_id) where kind = 'used';
create unique index if not exists reward_ledger_released_once on public.reward_ledger (order_id) where kind = 'released';

-- RLS on; customers read only their own rows; nobody writes from the app (only SECURITY DEFINER functions and triggers)
alter table public.referrals enable row level security;
alter table public.reward_ledger enable row level security;
revoke all on public.referrals, public.reward_ledger from anon, authenticated;
grant select on public.referrals, public.reward_ledger to authenticated;
drop policy if exists "customer reads own referrals" on public.referrals;
create policy "customer reads own referrals" on public.referrals for select to authenticated
  using (referrer_id = public.my_customer_id() or referred_id = public.my_customer_id());
drop policy if exists "admin reads referrals" on public.referrals;
create policy "admin reads referrals" on public.referrals for select to authenticated using (public.is_admin());
drop policy if exists "customer reads own rewards" on public.reward_ledger;
create policy "customer reads own rewards" on public.reward_ledger for select to authenticated
  using (customer_id = public.my_customer_id());
drop policy if exists "admin reads rewards" on public.reward_ledger;
create policy "admin reads rewards" on public.reward_ledger for select to authenticated using (public.is_admin());

-- a new notification kind for "your reward is ready"
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind = any (array['milk_sourced', 'out_for_delivery', 'delivered', 'plan_reminder', 'admin', 'referral']));

-- =====================================================================================================================
-- Part 2: functions
-- =====================================================================================================================

-- append-only, one writer per customer at a time, and the reward never goes below zero
create or replace function public.reward_ledger_guard()
 returns trigger language plpgsql set search_path to '' as $function$
declare bal numeric(10,2);
begin
  if tg_op <> 'INSERT' then raise exception 'Reward ledger is append-only'; end if;
  perform pg_advisory_xact_lock(hashtext('reward:' || new.customer_id::text));
  if new.amount < 0 then
    select coalesce(sum(amount), 0) into bal from public.reward_ledger where customer_id = new.customer_id;
    if bal + new.amount < 0 then raise exception 'Not enough referral reward'; end if;
  end if;
  return new;
end $function$;

create or replace function public._reward_available(p_customer uuid)
 returns numeric language sql stable security definer set search_path to '' as $function$
  select greatest(coalesce(sum(amount), 0), 0) from public.reward_ledger where customer_id = p_customer
$function$;

-- ---- earning: a referred customer's first sale order that is both delivered and paid (either order of updates) ----
-- The first such order earns it; a cancelled or unpaid order never does. Runs once per referral (the row is locked and
-- must still be pending), so a status set twice changes nothing. Honoured even if the feature was switched off later.
create or replace function public._referral_on_order()
 returns trigger language plpgsql security definer set search_path to '' as $function$
declare r public.referrals; p record;
begin
  if new.customer_id is null or new.order_type <> 'sale' or new.status <> 'delivered' or new.payment_status <> 'paid' then return null; end if;
  if old.status = 'delivered' and old.payment_status = 'paid' then return null; end if; -- it already qualified before
  select * into r from public.referrals where referred_id = new.customer_id and status = 'pending' for update;
  if not found then return null; end if;

  update public.referrals set status = 'earned', earned_order_id = new.id, earned_at = now() where id = r.id;
  for p in select * from (values (r.referrer_id, r.referrer_reward, 'referrer'), (r.referred_id, r.friend_reward, 'friend')) v(cid, amt, who) loop
    if p.amt <= 0 then continue; end if;
    insert into public.reward_ledger (customer_id, kind, amount, referral_id, order_id)
    values (p.cid, 'earned', p.amt, r.id, new.id) on conflict do nothing;
    -- app users only, as for order updates; no order link (the friend's order is not the referrer's)
    insert into public.notifications (customer_id, kind, title, body, dedupe_key)
    select c.id, 'referral', 'Referral reward 🎁',
           case when p.who = 'referrer'
             then 'You''ve earned ₹' || trim_scale(p.amt)::text || ' off your next order. Thank you for recommending Navera Fresh.'
             else 'Your ₹' || trim_scale(p.amt)::text || ' reward is ready for your next order.' end,
           'referral:' || r.id || ':' || p.who
    from public.customers c where c.id = p.cid and c.auth_user_id is not null and c.deleted_at is null
    on conflict (dedupe_key) do nothing;
  end loop;
  return null;
end $function$;

-- ---- a cancelled order gives its reward back (whoever cancels it: the customer, the owner, or a direct update) ----
create or replace function public._reward_on_cancel()
 returns trigger language plpgsql security definer set search_path to '' as $function$
begin
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    insert into public.reward_ledger (customer_id, kind, amount, order_id)
    select l.customer_id, 'released', -l.amount, l.order_id from public.reward_ledger l where l.order_id = new.id and l.kind = 'used'
    on conflict do nothing;
  end if;
  return null;
end $function$;

-- ---- app_place_order: p_use_reward (default true). The server works out the discount = min(available reward, subtotal),
-- saves it on the order and takes it off the total; a "used" row holds it. Everything else is as before.
drop function if exists public.app_place_order(jsonb, date, text, text, text);
create or replace function public.app_place_order(p_items jsonb, p_delivery_date date, p_payment_choice text, p_client_ref text,
  p_address_note text default null, p_use_reward boolean default true)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare c public.customers := public._me(); s public.settings; v_existing public.orders; v_order public.orders;
  item jsonb; prod public.products; qty int; v_total numeric(10,2) := 0; v_count int; v_sub numeric(10,2); v_disc numeric(10,2) := 0;
  v_choice text := p_payment_choice;
begin
  select * into s from public.settings limit 1;
  if not s.accepting_orders then raise exception 'Orders are closed at the moment. Please WhatsApp us.' using errcode = 'P0001'; end if;
  if c.delivery_area_id is null then raise exception 'Please add your delivery address first.' using errcode = 'P0001'; end if;
  if length(coalesce(p_client_ref, '')) < 8 then raise exception 'Please try again.' using errcode = 'P0001'; end if;

  select * into v_existing from public.orders where customer_id = c.id and client_ref = p_client_ref;
  if found then return jsonb_build_object('order_id', v_existing.id, 'reference', v_existing.reference, 'total', v_existing.total,
    'reward_discount', v_existing.reward_discount, 'repeat', true); end if;

  perform public._check_daily_limit(c.id);
  if p_payment_choice not in ('cod', 'wallet') then raise exception 'Please choose pay on delivery or wallet.' using errcode = 'P0001'; end if;
  if p_delivery_date is null or p_delivery_date < public._earliest_date() then
    raise exception 'That delivery day has closed. Please choose the next available day.' using errcode = 'P0001';
  end if;
  if not (extract(dow from p_delivery_date)::int = any(public._area_days(c.delivery_area_id))) then
    raise exception 'We do not deliver to your apartment on that day.' using errcode = 'P0001';
  end if;
  select count(*) into v_count from public.orders where delivery_date = p_delivery_date and status <> 'cancelled';
  if v_count >= s.max_orders_per_delivery_date then
    raise exception 'That day is full. Please pick another day, or WhatsApp us.' using errcode = 'P0001';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Please choose at least one pack.' using errcode = 'P0001';
  end if;
  for item in select * from jsonb_array_elements(p_items) loop
    qty := coalesce((item ->> 'quantity')::int, 0);
    if qty < 1 or qty > 20 then raise exception 'Please choose between 1 and 20 packs.' using errcode = 'P0001'; end if;
    select * into prod from public.products where id = (item ->> 'product_id')::uuid and is_active;
    if not found then raise exception 'That pack is not available.' using errcode = 'P0001'; end if;
    v_total := v_total + prod.price * qty;
  end loop;
  if v_total < s.min_order_amount then raise exception 'Minimum order is Rs %.', s.min_order_amount::int using errcode = 'P0001'; end if;
  v_sub := v_total;

  -- the referral reward: one order at a time per customer (the lock), so two orders can never use the same reward
  if coalesce(p_use_reward, true) then
    perform pg_advisory_xact_lock(hashtext('reward:' || c.id::text));
    v_disc := least(public._reward_available(c.id), v_sub);
  end if;
  v_total := v_sub + s.delivery_charge - v_disc;
  if v_total <= 0 then v_choice := 'cod'; end if; -- nothing to take from a wallet

  if v_choice = 'wallet' then
    perform pg_advisory_xact_lock(hashtext('wallet:' || c.id::text));
    if public._wallet_balance(c.id) - public._wallet_reserved(c.id) < v_total then
      raise exception 'Your wallet does not cover this order. Add money or choose pay on delivery.' using errcode = 'P0001';
    end if;
  end if;

  insert into public.orders (customer_id, delivery_date, source, order_type, subtotal, delivery_charge, total, reward_discount,
    address_note, delivery_name, delivery_area_id, delivery_flat, payment_choice, client_ref)
  values (c.id, p_delivery_date, 'app', 'sale', v_sub, s.delivery_charge, v_total, v_disc,
    nullif(left(btrim(coalesce(p_address_note, '')), 200), ''), c.name, c.delivery_area_id, c.flat, v_choice, p_client_ref)
  returning * into v_order;

  insert into public.order_items (order_id, product_id, quantity, unit_price, weight_grams)
  select v_order.id, p.id, (i ->> 'quantity')::int, p.price, p.weight_grams
  from jsonb_array_elements(p_items) i join public.products p on p.id = (i ->> 'product_id')::uuid;

  if v_disc > 0 then
    insert into public.reward_ledger (customer_id, kind, amount, order_id) values (c.id, 'used', -v_disc, v_order.id);
  end if;

  return jsonb_build_object('order_id', v_order.id, 'reference', v_order.reference, 'total', v_total, 'reward_discount', v_disc,
    'delivery_date', p_delivery_date, 'payment_choice', v_choice);
end $function$;
revoke all on function public.app_place_order(jsonb, date, text, text, text, boolean) from public, anon;
grant execute on function public.app_place_order(jsonb, date, text, text, text, boolean) to authenticated, service_role;

-- ---- weekly plan orders: an available reward comes off automatically when the weekly order is made ----
create or replace function public.admin_create_weekly_orders(p_date date)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare s public.settings; p public.subscriptions; c public.customers; v_total numeric; v_choice text; v_short boolean;
  v_order uuid; n int := 0; v_disc numeric;
begin
  if not (auth.role() = 'service_role' or public.is_admin() or current_user = 'postgres') then
    raise exception 'Admins only.' using errcode = 'P0001';
  end if;
  select * into s from public.settings limit 1;
  for p in select * from public.subscriptions where status in ('active', 'paused') loop
    if not public._plan_delivers(p, p_date) then continue; end if;
    if exists (select 1 from public.orders where subscription_id = p.id and delivery_date = p_date) then continue; end if;
    select * into c from public.customers where id = p.customer_id;
    if c.is_blocked or not (extract(dow from p_date)::int = any(public._area_days(c.delivery_area_id))) then continue; end if;
    v_total := public._plan_total(p.id);
    if v_total <= 0 then continue; end if;
    perform pg_advisory_xact_lock(hashtext('reward:' || c.id::text));
    v_disc := least(public._reward_available(c.id), v_total);
    v_choice := p.payment_choice; v_short := false;
    if v_total - v_disc <= 0 then v_choice := 'cod'; end if;
    if v_choice = 'wallet' then
      perform pg_advisory_xact_lock(hashtext('wallet:' || c.id::text));
      if public._wallet_balance(c.id) - public._wallet_reserved(c.id) < v_total - v_disc then v_choice := 'cod'; v_short := true; end if;
    end if;
    insert into public.orders (customer_id, delivery_date, source, order_type, subtotal, delivery_charge, total, reward_discount,
      delivery_name, delivery_area_id, delivery_flat, payment_choice, wallet_short, subscription_id)
    values (c.id, p_date, 'weekly', 'sale', v_total, 0, v_total - v_disc, v_disc, c.name, c.delivery_area_id, c.flat, v_choice, v_short, p.id)
    returning id into v_order;
    insert into public.order_items (order_id, product_id, quantity, unit_price, weight_grams)
    select v_order, pr.id, i.quantity, coalesce(pr.subscriber_price, pr.price), pr.weight_grams
    from public.subscription_items i join public.products pr on pr.id = i.product_id where i.subscription_id = p.id;
    if v_disc > 0 then
      insert into public.reward_ledger (customer_id, kind, amount, order_id) values (c.id, 'used', -v_disc, v_order);
    end if;
    n := n + 1;
  end loop;
  return jsonb_build_object('created', n, 'date', p_date);
end $function$;

-- ---- sign-up: a valid code while the feature is on makes a pending referral; a wrong code is ignored quietly ----
-- Only brand-new customers can be referred (an existing customer, or one the owner added by phone, never is).
create or replace function public.app_link_account(p_name text default null, p_area_id uuid default null, p_flat text default null,
  p_referral_code text default null, p_other_area_name text default null, p_address text default null)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_phone text; c public.customers; v_ref uuid; v_other boolean; s public.settings;
begin
  if auth.uid() is null then raise exception 'Please sign in.' using errcode = 'P0001'; end if;
  select right(regexp_replace(coalesce(u.phone, ''), '\D', '', 'g'), 10) into v_phone from auth.users u where u.id = auth.uid();
  if v_phone !~ '^[6-9][0-9]{9}$' then raise exception 'Please sign in with your mobile number.' using errcode = 'P0001'; end if;

  select * into c from public.customers where auth_user_id = auth.uid();
  if not found then
    select * into c from public.customers where phone = v_phone;
    if found then
      if c.auth_user_id is not null and c.auth_user_id <> auth.uid() then
        raise exception 'Please WhatsApp us to sign in.' using errcode = 'P0001';
      end if;
      update public.customers set auth_user_id = auth.uid(),
        referral_code = coalesce(referral_code, upper(substr(md5(gen_random_uuid()::text), 1, 6)))
      where id = c.id returning * into c;
    else
      v_other := public._is_other_area(p_area_id);
      if length(btrim(coalesce(p_name, ''))) < 2 or p_area_id is null then
        return jsonb_build_object('needs_profile', true, 'phone', v_phone);
      end if;
      if not exists (select 1 from public.delivery_areas where id = p_area_id and is_active) then
        raise exception 'We do not deliver to that apartment yet. Please WhatsApp us.' using errcode = 'P0001';
      end if;
      if v_other and length(btrim(coalesce(p_other_area_name, ''))) < 2 then
        raise exception 'Please enter your apartment / community name.' using errcode = 'P0001';
      end if;
      select * into s from public.settings limit 1;
      if s.referral_enabled and nullif(btrim(coalesce(p_referral_code, '')), '') is not null then
        select id into v_ref from public.customers
        where referral_code = upper(btrim(p_referral_code)) and deleted_at is null and not is_blocked;
      end if;
      insert into public.customers (phone, name, delivery_area_id, flat, auth_user_id, referral_code, referred_by, other_area_name, address_line)
      values (v_phone, btrim(p_name), p_area_id, nullif(btrim(coalesce(p_flat, '')), ''), auth.uid(),
              upper(substr(md5(gen_random_uuid()::text), 1, 6)), v_ref,
              case when v_other then nullif(btrim(coalesce(p_other_area_name, '')), '') end,
              case when v_other then nullif(btrim(coalesce(p_address, '')), '') end)
      returning * into c;
      if v_ref is not null and v_ref <> c.id then
        insert into public.referrals (referrer_id, referred_id, referrer_reward, friend_reward)
        values (v_ref, c.id, s.referral_referrer_reward, s.referral_friend_reward) on conflict (referred_id) do nothing;
      end if;
    end if;
  end if;
  if c.is_blocked then raise exception 'Please WhatsApp us.' using errcode = 'P0001'; end if;
  return jsonb_build_object('needs_profile', false, 'customer_id', c.id, 'name', c.name, 'phone', c.phone,
    'delivery_area_id', c.delivery_area_id, 'flat', c.flat, 'referral_code', c.referral_code,
    'other_area_name', c.other_area_name, 'address_line', c.address_line);
end $function$;

-- ---- app_referral: my code and link, the amounts, my available reward and counts. No other customer's details. ----
create or replace function public.app_referral()
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare c public.customers := public._me(); s public.settings; v_code text := c.referral_code;
begin
  select * into s from public.settings limit 1;
  if v_code is null then
    update public.customers set referral_code = upper(substr(md5(gen_random_uuid()::text), 1, 6)) where id = c.id returning referral_code into v_code;
  end if;
  return jsonb_build_object(
    'enabled', s.referral_enabled,
    'code', v_code,
    'link', 'https://naverafresh.in/?ref=' || v_code,
    'referrer_reward', s.referral_referrer_reward,
    'friend_reward', s.referral_friend_reward,
    'available', public._reward_available(c.id),
    'invited', (select count(*) from public.referrals where referrer_id = c.id and status <> 'void'),
    'pending', (select count(*) from public.referrals where referrer_id = c.id and status = 'pending'),
    'earned', (select count(*) from public.referrals where referrer_id = c.id and status = 'earned'),
    'earned_total', (select coalesce(sum(amount), 0) from public.reward_ledger where customer_id = c.id and kind = 'earned'),
    'referred_status', (select status from public.referrals where referred_id = c.id));
end $function$;
revoke all on function public.app_referral() from public, anon;
grant execute on function public.app_referral() to authenticated, service_role;

-- ---- app_catalog: the same as before, plus 'referral' (on/off and the amounts) for the Home banner, signed out too ----
create or replace function public.app_catalog(p_area_id uuid default null)
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare s public.settings; v_days integer[]; v_dates jsonb; v_earliest date;
begin
  select * into s from public.settings limit 1;
  v_days := public._area_days(p_area_id);
  v_earliest := public._earliest_date();
  select coalesce(jsonb_agg(jsonb_build_object('date', d::date,
           'cutoff', (d::date - 1)::text || 'T' || to_char(s.cutoff_time, 'HH24:MI')) order by d), '[]')
    into v_dates
  from generate_series(v_earliest, v_earliest + 27, interval '1 day') d
  where extract(dow from d)::int = any(v_days);
  return jsonb_build_object(
    'accepting_orders', s.accepting_orders,
    'cutoff_time', to_char(s.cutoff_time, 'HH24:MI'),
    'delivery_window', s.delivery_window,
    'whatsapp_number', s.whatsapp_number,
    'delivery_days', to_jsonb(v_days),
    'delivery_dates', v_dates,
    'areas', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name,
               'delivery_days', coalesce(a.delivery_days, s.delivery_days)) order by a.sort_order)
             from public.delivery_areas a where a.is_active), '[]'),
    'products', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'kind', p.kind,
               'size', p.weight_grams, 'unit', p.unit, 'price', p.price,
               'weekly_price', coalesce(p.subscriber_price, p.price), 'description', p.description) order by p.sort_order)
             from public.products p where p.is_active), '[]'),
    'wallet', jsonb_build_object('enabled', s.wallet_enabled, 'min', s.wallet_topup_min, 'max', s.wallet_topup_max,
               'presets', to_jsonb(s.wallet_topup_presets), 'recommended', s.wallet_recommended_topup,
               'low_balance', s.wallet_low_balance_threshold, 'test_mode', s.wallet_allow_test_topups),
    'referral', jsonb_build_object('enabled', s.referral_enabled, 'referrer_reward', s.referral_referrer_reward,
               'friend_reward', s.referral_friend_reward)
  );
end $function$;

-- ---- admin_delete_order: an order that used a reward has a record, so it is cancelled (reward back), not deleted ----
create or replace function public.admin_delete_order(p_order_id uuid)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare o public.orders;
begin
  if not public.is_admin() then raise exception 'Admins only.' using errcode = 'P0001'; end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then raise exception 'Order not found.' using errcode = 'P0001'; end if;
  if o.payment_status = 'paid' or exists (select 1 from public.wallet_ledger where order_id = o.id)
     or exists (select 1 from public.reward_ledger where order_id = o.id) then
    raise exception 'This order has a payment record, so it can only be cancelled, not deleted.' using errcode = 'P0001';
  end if;
  delete from public.orders where id = o.id;
  return jsonb_build_object('ok', true, 'deleted', o.reference);
end $function$;

-- helpers and trigger functions are never called from the app
revoke all on function public.reward_ledger_guard(), public._reward_available(uuid), public._referral_on_order(), public._reward_on_cancel()
  from public, anon, authenticated;

-- =====================================================================================================================
-- Part 3: triggers
-- =====================================================================================================================
drop trigger if exists reward_ledger_insert on public.reward_ledger;
create trigger reward_ledger_insert before insert on public.reward_ledger for each row execute function public.reward_ledger_guard();
drop trigger if exists reward_ledger_no_change on public.reward_ledger;
create trigger reward_ledger_no_change before update or delete on public.reward_ledger for each row execute function public.reward_ledger_guard();
drop trigger if exists orders_referral_earn on public.orders;
create trigger orders_referral_earn after update of status, payment_status on public.orders
  for each row execute function public._referral_on_order();
drop trigger if exists orders_reward_release on public.orders;
create trigger orders_reward_release after update of status on public.orders
  for each row execute function public._reward_on_cancel();

CREATE OR REPLACE FUNCTION public.admin_set_referrer(p_customer_id uuid, p_referrer_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s public.settings; r uuid;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if p_customer_id is null or p_referrer_id is null then raise exception 'Pick both customers.'; end if;
  if p_customer_id = p_referrer_id then raise exception 'A customer cannot refer themselves.'; end if;
  if not exists (select 1 from public.customers where id = p_customer_id and deleted_at is null for update) then raise exception 'Customer not found.'; end if;
  if not exists (select 1 from public.customers where id = p_referrer_id and deleted_at is null) then raise exception 'Referrer not found.'; end if;
  if exists (select 1 from public.customers where id = p_customer_id and referred_by is not null)
     or exists (select 1 from public.referrals where referred_id = p_customer_id) then raise exception 'This customer already has a referrer.'; end if;
  if exists (select 1 from public.orders where customer_id = p_customer_id and order_type = 'sale'
             and status = 'delivered' and payment_status = 'paid') then
    raise exception 'This customer already has a paid delivery, so they are not a new customer.';
  end if;
  select * into s from public.settings limit 1;
  insert into public.referrals (referrer_id, referred_id, referrer_reward, friend_reward, status)
  values (p_referrer_id, p_customer_id, s.referral_referrer_reward, s.referral_friend_reward, 'pending')
  returning id into r;
  update public.customers set referred_by = p_referrer_id where id = p_customer_id;
  return jsonb_build_object('ok', true, 'referral_id', r);
end $function$;
revoke all on function public.admin_set_referrer(uuid,uuid) from public, anon;
grant execute on function public.admin_set_referrer(uuid,uuid) to authenticated;

