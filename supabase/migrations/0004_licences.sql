-- M6: selling TrackLock. 14-day free trial per device, then a one-time licence per device (GH₵200 by default).
-- After the trial, tracking keeps working (so a stolen device can still be found); lock, alarm and photo need a licence.
-- Payment: MoMo to the owner's number + transaction ID, approved by an admin (Paystack can be added later).

create table if not exists tracklock.settings (
  id int primary key default 1 check (id = 1),
  price_ghs numeric(10,2) not null default 200,
  trial_days int not null default 14,
  momo_number text not null default '',
  momo_name text not null default '',
  momo_network text not null default 'MTN MoMo',
  support_phone text not null default '',
  updated_at timestamptz not null default now()
);
insert into tracklock.settings (id) values (1) on conflict do nothing;

create table if not exists tracklock.admins (user_id uuid primary key references auth.users (id) on delete cascade);
insert into tracklock.admins (user_id) select id from auth.users where email = 'nyamebabaku@gmail.com' on conflict do nothing;

alter table tracklock.devices add column if not exists trial_until timestamptz;
alter table tracklock.devices add column if not exists paid_at timestamptz;
alter table tracklock.devices add column if not exists licence_note text not null default '';
-- Existing devices (the owner's own, before selling started) count as licensed.
update tracklock.devices set paid_at = coalesce(paid_at, now()), licence_note = 'before sales' where paid_at is null and trial_until is null;

create table if not exists tracklock.payments (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users (id) on delete cascade,
  device_id uuid references tracklock.devices (id) on delete set null,
  device_name text not null default '',
  amount numeric(10,2) not null,
  method text not null default 'momo' check (method in ('momo', 'paystack', 'admin')),
  reference text not null default '',
  payer_phone text not null default '',
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  note text not null default '',
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid
);
create index if not exists payments_status on tracklock.payments (status, created_at desc);
create unique index if not exists payments_ref on tracklock.payments (lower(reference)) where reference <> '' and status <> 'declined';

create or replace function tracklock.is_admin() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from tracklock.admins where user_id = auth.uid())
$$;

create or replace function tracklock.licensed(d tracklock.devices) returns boolean language sql stable security definer set search_path = '' as $$
  select d.paid_at is not null or coalesce(d.trial_until, d.created_at + interval '14 days') > now()
      or exists (select 1 from tracklock.admins a where a.user_id = d.owner)
$$;

-- New devices get the trial length from settings.
create or replace function tracklock.set_trial() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.trial_until is null then new.trial_until := now() + make_interval(days => (select trial_days from tracklock.settings where id = 1)); end if;
  return new;
end $$;
drop trigger if exists devices_trial on tracklock.devices;
create trigger devices_trial before insert on tracklock.devices for each row execute function tracklock.set_trial();

create or replace function tracklock.device_json(d tracklock.devices) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', d.id, 'name', d.name, 'platform', d.platform, 'model', d.model,
    'lock_message', d.lock_message, 'contact_phone', d.contact_phone,
    'lost_mode', d.lost_mode, 'locked', d.locked, 'alarm_on', d.alarm_on,
    'lat', d.last_lat, 'lng', d.last_lng, 'acc', d.last_acc, 'fix_at', d.last_fix_at,
    'last_seen', d.last_seen, 'battery', d.battery, 'charging', d.charging, 'network', d.network,
    'app_version', d.app_version, 'status', d.status, 'created_at', d.created_at,
    'licensed', tracklock.licensed(d), 'paid', d.paid_at is not null, 'trial_until', d.trial_until,
    'payment_pending', exists (select 1 from tracklock.payments p where p.device_id = d.id and p.status = 'pending'),
    'pending', (select count(*) from tracklock.commands c where c.device_id = d.id and c.status in ('pending', 'delivered')),
    'photos', (select count(*) from tracklock.photos p where p.device_id = d.id),
    'last_alert', (select jsonb_build_object('kind', e.kind, 'at', e.at, 'detail', e.detail) from tracklock.events e
                   where e.device_id = d.id and e.kind in ('sim_changed', 'sim_removed', 'wrong_pin', 'wrong_screen_password')
                   order by e.at desc limit 1))
$$;

-- Owner commands: lock / alarm / photo need a licence (unlock, stop alarm, locate and lost mode always work).
create or replace function public.tracklock_command(p_device uuid, p_kind text, p_payload jsonb default '{}')
returns uuid language plpgsql security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.my_device(p_device); cid uuid;
begin
  if p_kind in ('lock', 'alarm', 'photo') and not tracklock.licensed(d) then
    raise exception 'TRIAL_ENDED: The free trial for this device has ended. Unlock lock, alarm and photo for this device with a one-time payment.';
  end if;
  if p_kind = 'lost_on' then update tracklock.devices set lost_mode = true where id = d.id; end if;
  if p_kind = 'lost_off' then update tracklock.devices set lost_mode = false where id = d.id; end if;
  update tracklock.commands set status = 'expired' where device_id = d.id and kind = p_kind and status = 'pending';
  insert into tracklock.commands (device_id, kind, payload)
  values (d.id, p_kind, coalesce(p_payload, '{}') || case when p_kind = 'lock'
    then jsonb_build_object('message', coalesce(nullif(p_payload->>'message', ''), d.lock_message), 'phone', coalesce(nullif(p_payload->>'phone', ''), d.contact_phone))
    else '{}'::jsonb end)
  returning id into cid;
  return cid;
end $$;

-- Device report: same as before + 'licensed' (phones stop SMS lock/alarm/photo after the trial),
-- and a rough guess (> 1 km) no longer replaces a precise position from the last 15 minutes.
create or replace function public.tracklock_report(p_key text, p_points jsonb default '[]', p_status jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.device_by_key(p_key); last jsonb; cmds jsonb; take_last boolean;
begin
  if jsonb_typeof(p_points) <> 'array' or jsonb_array_length(p_points) > 500 then raise exception 'too many points'; end if;
  insert into tracklock.locations (id, device_id, at, lat, lng, acc, speed, battery, source)
  select (p->>'id')::uuid, d.id, least((p->>'at')::timestamptz, now() + interval '5 minutes'), (p->>'lat')::float8, (p->>'lng')::float8,
         (p->>'acc')::real, (p->>'speed')::real, (p->>'battery')::smallint, left(coalesce(p->>'source', 'gps'), 20)
  from jsonb_array_elements(p_points) p
  where (p->>'lat')::float8 between -90 and 90 and (p->>'lng')::float8 between -180 and 180
  on conflict (id) do nothing;

  perform tracklock.apply_set_lost(d.id, p_status);

  select p into last from jsonb_array_elements(p_points) p order by (p->>'at')::timestamptz desc limit 1;
  take_last := last is not null and (d.last_fix_at is null or (last->>'at')::timestamptz >= d.last_fix_at)
    and not (coalesce((last->>'acc')::real, 0) > 1000 and coalesce(d.last_acc, 99999) <= 200 and d.last_fix_at > now() - interval '15 minutes');
  update tracklock.devices set
    last_seen = now(),
    last_lat = case when take_last then (last->>'lat')::float8 else last_lat end,
    last_lng = case when take_last then (last->>'lng')::float8 else last_lng end,
    last_acc = case when take_last then (last->>'acc')::real else last_acc end,
    last_fix_at = case when take_last then least((last->>'at')::timestamptz, now()) else last_fix_at end,
    battery = coalesce((p_status->>'battery')::smallint, battery),
    charging = coalesce((p_status->>'charging')::boolean, charging),
    network = coalesce(left(p_status->>'network', 20), network),
    locked = coalesce((p_status->>'locked')::boolean, locked),
    alarm_on = coalesce((p_status->>'alarm')::boolean, alarm_on),
    app_version = coalesce(left(p_status->>'version', 20), app_version),
    status = case when p_status ? 'perms' then p_status->'perms' else status end
  where id = d.id;

  update tracklock.commands set status = 'expired'
  where device_id = d.id and status = 'pending' and kind in ('alarm', 'locate', 'photo') and created_at < now() - interval '1 hour';
  with c as (
    update tracklock.commands set status = 'delivered', delivered_at = now()
    where device_id = d.id and status = 'pending' returning id, kind, payload, created_at)
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'payload', payload) order by created_at), '[]'::jsonb) into cmds from c;

  select * into d from tracklock.devices where id = d.id;
  return jsonb_build_object('lost_mode', d.lost_mode, 'lock_message', d.lock_message, 'contact_phone', d.contact_phone,
    'interval_s', case when d.lost_mode then 30 else 300 end, 'commands', cmds, 'server_time', now(),
    'licensed', tracklock.licensed(d));
end $$;

-- ---------- owner: price, MoMo details, pay ----------
create or replace function public.tracklock_billing() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'price_ghs', s.price_ghs, 'trial_days', s.trial_days, 'momo_number', s.momo_number, 'momo_name', s.momo_name,
    'momo_network', s.momo_network, 'support_phone', s.support_phone, 'is_admin', tracklock.is_admin(),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'device_id', p.device_id, 'device_name', p.device_name, 'amount', p.amount,
        'reference', p.reference, 'status', p.status, 'note', p.note, 'created_at', p.created_at) order by p.created_at desc)
      from tracklock.payments p where p.owner = auth.uid()), '[]'::jsonb))
  from tracklock.settings s where s.id = 1
$$;

create or replace function public.tracklock_pay_momo(p_device uuid, p_reference text, p_phone text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.my_device(p_device); s tracklock.settings; pid uuid;
begin
  select * into s from tracklock.settings where id = 1;
  if d.paid_at is not null then raise exception 'This device is already paid for.'; end if;
  if length(trim(coalesce(p_reference, ''))) < 6 then raise exception 'Enter the MoMo transaction ID from the payment SMS.'; end if;
  if exists (select 1 from tracklock.payments where device_id = d.id and status = 'pending') then raise exception 'A payment for this device is already waiting for approval.'; end if;
  if exists (select 1 from tracklock.payments where lower(reference) = lower(trim(p_reference)) and status <> 'declined') then raise exception 'This transaction ID was already used.'; end if;
  insert into tracklock.payments (owner, device_id, device_name, amount, method, reference, payer_phone)
  values (auth.uid(), d.id, d.name, s.price_ghs, 'momo', left(trim(p_reference), 60), left(trim(coalesce(p_phone, '')), 30))
  returning id into pid;
  return pid;
end $$;

-- ---------- admin ----------
create or replace function tracklock.need_admin() returns void language plpgsql stable security definer set search_path = '' as $$
begin if not tracklock.is_admin() then raise exception 'not allowed'; end if; end $$;

create or replace function public.tracklock_admin_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform tracklock.need_admin();
  return jsonb_build_object(
    'customers', (select count(distinct owner) from tracklock.devices where owner not in (select user_id from tracklock.admins)),
    'devices', (select count(*) from tracklock.devices where owner not in (select user_id from tracklock.admins)),
    'paid', (select count(*) from tracklock.devices where paid_at is not null and owner not in (select user_id from tracklock.admins)),
    'in_trial', (select count(*) from tracklock.devices d where d.paid_at is null and d.trial_until > now() and owner not in (select user_id from tracklock.admins)),
    'trial_ended', (select count(*) from tracklock.devices d where d.paid_at is null and d.trial_until <= now() and owner not in (select user_id from tracklock.admins)),
    'pending_payments', (select count(*) from tracklock.payments where status = 'pending'),
    'revenue_ghs', (select coalesce(sum(amount), 0) from tracklock.payments where status = 'approved' and method <> 'admin'),
    'revenue_30d_ghs', (select coalesce(sum(amount), 0) from tracklock.payments where status = 'approved' and method <> 'admin' and decided_at > now() - interval '30 days'),
    'settings', (select to_jsonb(s) from tracklock.settings s where id = 1));
end $$;

create or replace function public.tracklock_admin_payments(p_status text default 'pending') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform tracklock.need_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'email', u.email, 'device_id', p.device_id, 'device_name', p.device_name,
      'amount', p.amount, 'method', p.method, 'reference', p.reference, 'payer_phone', p.payer_phone, 'status', p.status, 'note', p.note,
      'created_at', p.created_at, 'decided_at', p.decided_at) order by p.created_at desc)
    from tracklock.payments p join auth.users u on u.id = p.owner
    where p_status = 'all' or p.status = p_status), '[]'::jsonb);
end $$;

create or replace function public.tracklock_admin_decide(p_payment uuid, p_approve boolean, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare p tracklock.payments;
begin
  perform tracklock.need_admin();
  update tracklock.payments set status = case when p_approve then 'approved' else 'declined' end, note = left(coalesce(p_note, ''), 200),
    decided_at = now(), decided_by = auth.uid()
  where id = p_payment and status = 'pending' returning * into p;
  if p.id is null then raise exception 'Payment not found or already decided.'; end if;
  if p_approve and p.device_id is not null then
    update tracklock.devices set paid_at = now(), licence_note = 'MoMo ' || p.reference where id = p.device_id;
  end if;
end $$;

create or replace function public.tracklock_admin_customers(p_search text default '') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform tracklock.need_admin();
  return coalesce((select jsonb_agg(c order by c->>'joined' desc) from (
    select jsonb_build_object('owner', u.id, 'email', u.email, 'joined', u.created_at, 'admin', exists (select 1 from tracklock.admins a where a.user_id = u.id),
      'devices', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'platform', d.platform, 'model', d.model,
          'last_seen', d.last_seen, 'licensed', tracklock.licensed(d), 'paid_at', d.paid_at, 'trial_until', d.trial_until, 'note', d.licence_note) order by d.created_at)
        from tracklock.devices d where d.owner = u.id), '[]'::jsonb)) c
    from auth.users u
    where exists (select 1 from tracklock.devices d where d.owner = u.id)
      and (coalesce(p_search, '') = '' or u.email ilike '%' || p_search || '%'
           or exists (select 1 from tracklock.devices d where d.owner = u.id and d.name ilike '%' || p_search || '%'))
    limit 300) x), '[]'::jsonb);
end $$;

-- Give a device its licence for free (gift / cash), extend its trial, or take the licence back.
create or replace function public.tracklock_admin_licence(p_device uuid, p_action text, p_days int default 14, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare d tracklock.devices;
begin
  perform tracklock.need_admin();
  select * into d from tracklock.devices where id = p_device;
  if d.id is null then raise exception 'Device not found.'; end if;
  if p_action = 'grant' then
    update tracklock.devices set paid_at = now(), licence_note = left(coalesce(nullif(p_note, ''), 'given by admin'), 100) where id = d.id;
    insert into tracklock.payments (owner, device_id, device_name, amount, method, status, note, decided_at, decided_by)
    values (d.owner, d.id, d.name, 0, 'admin', 'approved', left(coalesce(p_note, ''), 200), now(), auth.uid());
  elsif p_action = 'extend' then
    update tracklock.devices set trial_until = greatest(coalesce(trial_until, now()), now()) + make_interval(days => greatest(1, least(p_days, 365))) where id = d.id;
  elsif p_action = 'revoke' then
    update tracklock.devices set paid_at = null, trial_until = now(), licence_note = left('revoked: ' || coalesce(p_note, ''), 100) where id = d.id;
  else raise exception 'bad action'; end if;
end $$;

create or replace function public.tracklock_admin_settings(p_price numeric, p_trial_days int, p_momo_number text, p_momo_name text, p_momo_network text, p_support_phone text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform tracklock.need_admin();
  if p_price < 0 or p_trial_days < 0 or p_trial_days > 365 then raise exception 'bad values'; end if;
  update tracklock.settings set price_ghs = p_price, trial_days = p_trial_days, momo_number = left(trim(p_momo_number), 20),
    momo_name = left(trim(p_momo_name), 60), momo_network = left(trim(p_momo_network), 30), support_phone = left(trim(p_support_phone), 20), updated_at = now()
  where id = 1;
end $$;

-- ---------- permissions ----------
revoke all on function tracklock.is_admin(), tracklock.licensed(tracklock.devices), tracklock.need_admin(), tracklock.set_trial() from public, anon, authenticated;
revoke all on function public.tracklock_billing(), public.tracklock_pay_momo(uuid, text, text), public.tracklock_admin_overview(),
  public.tracklock_admin_payments(text), public.tracklock_admin_decide(uuid, boolean, text), public.tracklock_admin_customers(text),
  public.tracklock_admin_licence(uuid, text, int, text), public.tracklock_admin_settings(numeric, int, text, text, text, text) from public, anon;
grant execute on function public.tracklock_billing(), public.tracklock_pay_momo(uuid, text, text), public.tracklock_admin_overview(),
  public.tracklock_admin_payments(text), public.tracklock_admin_decide(uuid, boolean, text), public.tracklock_admin_customers(text),
  public.tracklock_admin_licence(uuid, text, int, text), public.tracklock_admin_settings(numeric, int, text, text, text, text) to authenticated;
revoke all on function public.tracklock_command(uuid, text, jsonb), public.tracklock_report(text, jsonb, jsonb) from public, anon;
grant execute on function public.tracklock_command(uuid, text, jsonb) to authenticated;
grant execute on function public.tracklock_report(text, jsonb, jsonb) to anon, authenticated;
