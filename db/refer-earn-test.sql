-- Refer & Earn database test. Run in the SQL editor (DEV). Everything happens in one transaction that ends with an
-- exception, so NOTHING is kept: test customers (phones 6000000101-105), orders, rewards and the settings switch are all
-- rolled back. The exception message is the result list ("RESULTS T1 ... T21"); every check should read true / as described.
do $$
declare
  res text := '';
  area uuid; d date; prod uuid; pr numeric; dow int;
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); uc uuid := gen_random_uuid(); ud uuid := gen_random_uuid(); ue uuid := gen_random_uuid();
  a uuid; b uuid; cc uuid; dd uuid; ee uuid; codeA text; r jsonb; o1 uuid; o2 uuid; o3 uuid; o4 uuid; o5 uuid; n int; v numeric; sub uuid; ok boolean;
begin
  update public.settings set referral_enabled = true;
  select id into area from public.delivery_areas where is_active and not public._is_other_area(id) order by sort_order limit 1;
  select (public.app_catalog(area)->'delivery_dates'->0->>'date')::date into d;
  dow := extract(dow from d)::int;
  select id, price into prod, pr from public.products where is_active and kind = 'paneer' order by sort_order limit 1;
  res := res || format('setup area ok, date %s, pack price %s; ', d, pr);
  insert into auth.users (id, phone, aud, role) values
    (ua, '916000000101', 'authenticated', 'authenticated'), (ub, '916000000102', 'authenticated', 'authenticated'),
    (uc, '916000000103', 'authenticated', 'authenticated'), (ud, '916000000104', 'authenticated', 'authenticated'),
    (ue, '916000000105', 'authenticated', 'authenticated');

  -- A signs up; B signs up with A's code; C with a wrong code
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  r := public.app_link_account('Test A', area); a := (r->>'customer_id')::uuid; codeA := r->>'referral_code';
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  r := public.app_link_account('Test B', area, null, lower(codeA)); b := (r->>'customer_id')::uuid;
  select count(*) into n from public.referrals where referred_id = b and referrer_id = a and status = 'pending' and referrer_reward = 20 and friend_reward = 20;
  res := res || 'T1 B referred by A (pending 20/20): ' || (n = 1) || '; ';
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  r := public.app_link_account('Test C', area, null, 'ZZZZZZ'); cc := (r->>'customer_id')::uuid;
  select count(*) into n from public.referrals where referred_id = cc;
  res := res || 'T2 invalid code: signed up=' || (cc is not null) || ' no referral=' || (n = 0) || '; ';
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  r := public.app_link_account('Test A', area, null, codeA);
  select count(*) into n from public.referrals where referred_id = a;
  res := res || 'T3 self/existing not referred=' || (n = 0) || '; ';
  begin insert into public.referrals (referrer_id, referred_id, referrer_reward, friend_reward) values (a, a, 20, 20); ok := false;
  exception when check_violation then ok := true; end;
  res := res || 'T3b self-referral row refused=' || ok || '; ';

  -- B orders: delivered but unpaid -> nothing; then paid -> both earn once (statuses set again change nothing)
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  r := public.app_place_order(jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1)), d, 'cod', 'test-ref-b1');
  o1 := (r->>'order_id')::uuid;
  res := res || 'T4 B first order discount=' || (r->>'reward_discount') || '; ';
  update public.orders set status = 'delivered' where id = o1;
  select count(*) into n from public.reward_ledger where customer_id in (a, b);
  res := res || 'T5 delivered unpaid -> no reward=' || (n = 0) || '; ';
  update public.orders set payment_status = 'paid' where id = o1;
  update public.orders set payment_status = 'paid', status = 'delivered' where id = o1;
  update public.orders set status = 'delivered' where id = o1;
  select count(*) into n from public.reward_ledger where kind = 'earned' and ((customer_id = a and amount = 20) or (customer_id = b and amount = 20));
  res := res || 'T6 delivered then paid -> A and B earn 20 once: ' || (n = 2) || ' (rows ' || (select count(*) from public.reward_ledger where customer_id in (a,b)) || '); ';
  select count(*) into n from public.notifications where customer_id in (a, b) and kind = 'referral' and order_id is null;
  res := res || 'T7 two notifications=' || (n = 2) || ' text: ' || (select string_agg(body, ' / ' order by body) from public.notifications where customer_id in (a,b) and kind='referral') || '; ';

  -- D referred by A: first order cancelled -> nothing; next order paid THEN delivered -> earns
  perform set_config('request.jwt.claims', json_build_object('sub', ud, 'role', 'authenticated')::text, true);
  r := public.app_link_account('Test D', area, null, codeA); dd := (r->>'customer_id')::uuid;
  r := public.app_place_order(jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1)), d, 'cod', 'test-ref-d1'); o2 := (r->>'order_id')::uuid;
  perform public.app_cancel_order(o2);
  select count(*) into n from public.reward_ledger where customer_id = dd;
  res := res || 'T8 cancelled first order -> nothing=' || (n = 0) || '; ';
  r := public.app_place_order(jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1)), d, 'cod', 'test-ref-d2'); o3 := (r->>'order_id')::uuid;
  update public.orders set payment_status = 'paid' where id = o3;
  select count(*) into n from public.reward_ledger where customer_id = dd;
  res := res || 'T9 paid not delivered -> nothing=' || (n = 0) || '; ';
  update public.orders set status = 'delivered' where id = o3;
  res := res || 'T10 paid then delivered -> D earned ' || public._reward_available(dd) || ', A available ' || public._reward_available(a) || '; ';

  -- A uses the reward (40) on an order; a second order gets nothing; a retry does not use it twice; cancel gives it back
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  r := public.app_referral();
  res := res || 'T11 app_referral: ' || (r - 'code' - 'link')::text || ' link ' || (r->>'link' = 'https://naverafresh.in/?ref=' || codeA) || '; ';
  r := public.app_place_order(jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1)), d, 'cod', 'test-ref-a1'); o4 := (r->>'order_id')::uuid;
  res := res || format('T12 A order: subtotal %s discount %s total %s; ', (select subtotal from public.orders where id = o4),
    (select reward_discount from public.orders where id = o4), (select total from public.orders where id = o4));
  r := public.app_place_order(jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1)), d, 'cod', 'test-ref-a2'); o5 := (r->>'order_id')::uuid;
  res := res || 'T13 second order uses nothing: discount=' || (r->>'reward_discount') || ' available=' || public._reward_available(a) || '; ';
  r := public.app_place_order(jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1)), d, 'cod', 'test-ref-a1');
  res := res || 'T13b retry same client_ref repeat=' || (r->>'repeat') || ' used rows=' || (select count(*) from public.reward_ledger where customer_id = a and kind = 'used') || '; ';
  perform public.app_cancel_order(o4);
  res := res || 'T14 cancel -> released, available=' || public._reward_available(a) || '; ';
  perform public.app_cancel_order(o5);
  begin insert into public.reward_ledger (customer_id, kind, amount, order_id) values (a, 'used', -1000, o5); ok := false;
  exception when others then ok := true; end;
  res := res || 'T15 overspend refused=' || ok || '; ';
  begin update public.reward_ledger set amount = 999 where customer_id = a; ok := false; exception when others then ok := true; end;
  res := res || 'T15b ledger append-only=' || ok || '; ';
  r := public.app_place_order(jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1)), d, 'cod', 'test-ref-a3', null, false);
  res := res || 'T16 Dont use now: discount=' || (r->>'reward_discount') || '; ';
  perform public.app_cancel_order((r->>'order_id')::uuid);

  -- weekly plan order picks up the reward automatically
  insert into public.subscriptions (customer_id, weekday, status, started_on, payment_choice) values (a, dow, 'active', d, 'cod') returning id into sub;
  insert into public.subscription_items (subscription_id, product_id, quantity) values (sub, prod, 1);
  perform public.admin_create_weekly_orders(d);
  res := res || format('T17 weekly order discount %s subtotal %s total %s; ', (select reward_discount from public.orders where subscription_id = sub and delivery_date = d),
    (select subtotal from public.orders where subscription_id = sub and delivery_date = d), (select total from public.orders where subscription_id = sub and delivery_date = d));

  -- RLS: B sees only own rewards / referrals and cannot write
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.reward_ledger; v := n;
  select count(*) into n from public.reward_ledger where customer_id <> b;
  res := res || 'T18 RLS B sees own rewards only: total ' || v || ', others ' || n || '; ';
  select count(*) into n from public.referrals where referrer_id <> b and referred_id <> b;
  res := res || 'others referrals ' || n || '; ';
  begin insert into public.reward_ledger (customer_id, kind, amount, referral_id) values (b, 'earned', 100, (select id from public.referrals limit 1)); ok := false;
  exception when insufficient_privilege then ok := true; end;
  res := res || 'T19 app cannot insert reward=' || ok || '; ';
  reset role;

  -- switched off: E with A's code -> no referral; app_referral says disabled; the catalog says disabled
  update public.settings set referral_enabled = false;
  perform set_config('request.jwt.claims', json_build_object('sub', ue, 'role', 'authenticated')::text, true);
  r := public.app_link_account('Test E', area, null, codeA); ee := (r->>'customer_id')::uuid;
  select count(*) into n from public.referrals where referred_id = ee;
  res := res || 'T20 off: no new referral=' || (n = 0) || '; ';
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  r := public.app_referral();
  res := res || 'T21 off: enabled=' || (r->>'enabled') || ' available=' || (r->>'available') || ' catalog.referral=' || (public.app_catalog()->'referral')::text || '; ';
  raise exception 'RESULTS %', res;
end $$;
