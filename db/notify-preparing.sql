-- "Your paneer is being prepared" also when the team sets an order to Preparing (All Orders), not only on Start batch.
-- Before: only a new orders.sourced_at (Start batch on Plan) sent it, so the status drop-down told the customer nothing.
-- Same message and same dedupe_key as before, so an order gets it once however it is started: Start batch sets the status
-- and then the stamp, and the second one is skipped. Only confirmed -> preparing counts; stepping back from Dispatched does not.
-- Replaces the function only: the orders_z_notify trigger (after update of status, sourced_at) and the grants stay as they are.
-- Applied to DEV (navera-dev) as the migration notify_on_preparing. Not on LIVE until it is approved. Safe to run again.
create or replace function public._notify_order_event()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare c public.customers; ref text := coalesce(new.reference, 'your order');
begin
  if new.customer_id is null or new.status = 'cancelled' then return new; end if;
  select * into c from public.customers where id = new.customer_id;
  if not found or c.auth_user_id is null or c.deleted_at is not null then return new; end if;  -- app users only

  if (new.status = 'preparing' and old.status = 'confirmed')
     or (new.sourced_at is not null and old.sourced_at is null and new.status in ('confirmed','preparing')) then
    insert into public.notifications (customer_id, kind, title, body, order_id, dedupe_key)
    values (c.id, 'milk_sourced', 'Fresh milk is in 🥛',
            'We''ve sourced fresh milk for ' || ref || '. Your paneer is being prepared.', new.id, 'milk_sourced:' || new.id)
    on conflict (dedupe_key) do nothing;
  end if;
  if new.status = 'dispatched' and old.status is distinct from 'dispatched' then
    insert into public.notifications (customer_id, kind, title, body, order_id, dedupe_key)
    values (c.id, 'out_for_delivery', 'On the way 🚚',
            'Your Navera paneer (' || ref || ') is out for delivery.', new.id, 'out_for_delivery:' || new.id)
    on conflict (dedupe_key) do nothing;
  end if;
  if new.status = 'delivered' and old.status is distinct from 'delivered' then
    insert into public.notifications (customer_id, kind, title, body, order_id, dedupe_key)
    values (c.id, 'delivered', 'Delivered ✓',
            'Your paneer (' || ref || ') has been delivered. Enjoy! Tap to rate it.', new.id, 'delivered:' || new.id)
    on conflict (dedupe_key) do nothing;
  end if;
  return new;
end $function$;
