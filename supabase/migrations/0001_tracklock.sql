-- TrackLock Pro: track and lock your own devices.
-- Tables live in schema "tracklock", which is NOT exposed to the REST API. Apps reach the data only through
-- the public.tracklock_* functions below, so the project's shared "exposed schemas" setting never changes.
--   Owner functions (dashboard, signed in): tracklock_enroll / _devices / _history / _command / _commands / _update_device / _remove_device
--   Device functions (the phone's background service, anon + secret device key): tracklock_report / tracklock_ack
create schema if not exists tracklock;
revoke all on schema tracklock from public, anon, authenticated;

create table tracklock.devices (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users (id) on delete cascade,
  device_uid text not null,                 -- stable per install/device, made on the device
  key_hash text not null,                   -- sha256 of the secret device key (the key itself is only on the device)
  name text not null,
  platform text not null default 'android' check (platform in ('android', 'windows', 'ios', 'mac', 'web')),
  model text not null default '',
  lock_message text not null default 'This device is lost. Please call the owner.',
  contact_phone text not null default '',
  lost_mode boolean not null default false,
  locked boolean not null default false,    -- as last reported by the device
  alarm_on boolean not null default false,
  last_lat double precision,
  last_lng double precision,
  last_acc real,
  last_fix_at timestamptz,
  last_seen timestamptz,
  battery smallint,
  charging boolean,
  network text,
  app_version text,
  status jsonb not null default '{}',       -- permissions / protection flags the device reports
  created_at timestamptz not null default now(),
  unique (owner, device_uid)
);
create unique index devices_key on tracklock.devices (key_hash);

-- Location history. Ids are made on the device so a point sent twice (flaky network) is stored once.
create table tracklock.locations (
  id uuid primary key,
  device_id uuid not null references tracklock.devices (id) on delete cascade,
  at timestamptz not null,
  lat double precision not null,
  lng double precision not null,
  acc real,
  speed real,
  battery smallint,
  source text not null default 'gps',
  received_at timestamptz not null default now()
);
create index locations_device_at on tracklock.locations (device_id, at desc);

create table tracklock.commands (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references tracklock.devices (id) on delete cascade,
  kind text not null check (kind in ('locate', 'lock', 'unlock', 'alarm', 'stop_alarm', 'lost_on', 'lost_off')),
  payload jsonb not null default '{}',
  status text not null default 'pending' check (status in ('pending', 'delivered', 'done', 'failed', 'expired')),
  result jsonb,
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  done_at timestamptz
);
create index commands_device on tracklock.commands (device_id, created_at desc);
create index commands_pending on tracklock.commands (device_id) where status = 'pending';

alter table tracklock.devices enable row level security;
alter table tracklock.locations enable row level security;
alter table tracklock.commands enable row level security;

-- ---------- helpers ----------
create or replace function tracklock.hash_key(p_key text) returns text
language sql immutable as $$ select encode(extensions.digest(p_key, 'sha256'), 'hex') $$;

create or replace function tracklock.device_by_key(p_key text) returns tracklock.devices
language plpgsql security definer set search_path = '' as $$
declare d tracklock.devices;
begin
  if p_key is null or length(p_key) < 32 then raise exception 'bad device key'; end if;
  select * into d from tracklock.devices where key_hash = tracklock.hash_key(p_key);
  if d.id is null then raise exception 'unknown device'; end if;
  return d;
end $$;

create or replace function tracklock.my_device(p_device uuid) returns tracklock.devices
language plpgsql security definer set search_path = '' as $$
declare d tracklock.devices;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into d from tracklock.devices where id = p_device and owner = auth.uid();
  if d.id is null then raise exception 'device not found'; end if;
  return d;
end $$;

create or replace function tracklock.device_json(d tracklock.devices) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', d.id, 'name', d.name, 'platform', d.platform, 'model', d.model,
    'lock_message', d.lock_message, 'contact_phone', d.contact_phone,
    'lost_mode', d.lost_mode, 'locked', d.locked, 'alarm_on', d.alarm_on,
    'lat', d.last_lat, 'lng', d.last_lng, 'acc', d.last_acc, 'fix_at', d.last_fix_at,
    'last_seen', d.last_seen, 'battery', d.battery, 'charging', d.charging, 'network', d.network,
    'app_version', d.app_version, 'status', d.status, 'created_at', d.created_at,
    'pending', (select count(*) from tracklock.commands c where c.device_id = d.id and c.status in ('pending', 'delivered')))
$$;

-- ---------- owner functions ----------
-- Registers this device for the signed-in owner (or re-keys it after a reinstall). Returns the secret key once.
create or replace function public.tracklock_enroll(p_device_uid text, p_name text, p_platform text, p_model text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare k text := encode(extensions.gen_random_bytes(32), 'hex'); d tracklock.devices;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if coalesce(trim(p_device_uid), '') = '' or length(p_device_uid) > 100 then raise exception 'bad device id'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Give the device a name'; end if;
  if (select count(*) from tracklock.devices where owner = auth.uid()) >= 50 then raise exception 'Device limit reached'; end if;
  insert into tracklock.devices (owner, device_uid, key_hash, name, platform, model)
  values (auth.uid(), p_device_uid, tracklock.hash_key(k), left(trim(p_name), 60), p_platform, left(coalesce(p_model, ''), 80))
  on conflict (owner, device_uid) do update set key_hash = excluded.key_hash, name = excluded.name, model = excluded.model
  returning * into d;
  return jsonb_build_object('device_id', d.id, 'device_key', k, 'lock_message', d.lock_message, 'contact_phone', d.contact_phone);
end $$;

create or replace function public.tracklock_devices() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(tracklock.device_json(d) order by d.created_at), '[]'::jsonb)
  from tracklock.devices d where d.owner = auth.uid()
$$;

create or replace function public.tracklock_history(p_device uuid, p_from timestamptz, p_to timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.my_device(p_device);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('at', at, 'lat', lat, 'lng', lng, 'acc', acc, 'battery', battery, 'source', source) order by at)
    from (select * from tracklock.locations where device_id = d.id and at between p_from and p_to order by at desc limit 5000) x), '[]'::jsonb);
end $$;

create or replace function public.tracklock_command(p_device uuid, p_kind text, p_payload jsonb default '{}')
returns uuid language plpgsql security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.my_device(p_device); cid uuid;
begin
  if p_kind = 'lost_on' then update tracklock.devices set lost_mode = true where id = d.id; end if;
  if p_kind = 'lost_off' then update tracklock.devices set lost_mode = false where id = d.id; end if;
  -- A newer command of the same kind replaces one still waiting (e.g. pressing Alarm twice while offline).
  update tracklock.commands set status = 'expired' where device_id = d.id and kind = p_kind and status = 'pending';
  insert into tracklock.commands (device_id, kind, payload)
  values (d.id, p_kind, coalesce(p_payload, '{}') || case when p_kind = 'lock'
    then jsonb_build_object('message', coalesce(nullif(p_payload->>'message', ''), d.lock_message), 'phone', coalesce(nullif(p_payload->>'phone', ''), d.contact_phone))
    else '{}'::jsonb end)
  returning id into cid;
  return cid;
end $$;

create or replace function public.tracklock_commands(p_device uuid, p_limit int default 20) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.my_device(p_device);
begin
  return coalesce((select jsonb_agg(to_jsonb(c) - 'device_id' order by c.created_at desc)
    from (select * from tracklock.commands where device_id = d.id order by created_at desc limit least(p_limit, 100)) c), '[]'::jsonb);
end $$;

create or replace function public.tracklock_update_device(p_device uuid, p_name text, p_lock_message text, p_contact_phone text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.my_device(p_device);
begin
  update tracklock.devices set
    name = coalesce(nullif(left(trim(p_name), 60), ''), name),
    lock_message = coalesce(nullif(left(trim(p_lock_message), 200), ''), lock_message),
    contact_phone = left(coalesce(trim(p_contact_phone), contact_phone), 30)
  where id = d.id returning * into d;
  return tracklock.device_json(d);
end $$;

create or replace function public.tracklock_remove_device(p_device uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.my_device(p_device);
begin
  delete from tracklock.devices where id = d.id;
end $$;

-- ---------- device functions (anon + secret key) ----------
-- One call does everything: upload queued points + status, get settings and waiting commands back.
create or replace function public.tracklock_report(p_key text, p_points jsonb default '[]', p_status jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.device_by_key(p_key); last jsonb; cmds jsonb;
begin
  if jsonb_typeof(p_points) <> 'array' or jsonb_array_length(p_points) > 500 then raise exception 'too many points'; end if;
  insert into tracklock.locations (id, device_id, at, lat, lng, acc, speed, battery, source)
  select (p->>'id')::uuid, d.id, least((p->>'at')::timestamptz, now() + interval '5 minutes'), (p->>'lat')::float8, (p->>'lng')::float8,
         (p->>'acc')::real, (p->>'speed')::real, (p->>'battery')::smallint, left(coalesce(p->>'source', 'gps'), 20)
  from jsonb_array_elements(p_points) p
  where (p->>'lat')::float8 between -90 and 90 and (p->>'lng')::float8 between -180 and 180
  on conflict (id) do nothing;

  select p into last from jsonb_array_elements(p_points) p order by (p->>'at')::timestamptz desc limit 1;
  update tracklock.devices set
    last_seen = now(),
    last_lat = case when last is not null and (last_fix_at is null or (last->>'at')::timestamptz >= last_fix_at) then (last->>'lat')::float8 else last_lat end,
    last_lng = case when last is not null and (last_fix_at is null or (last->>'at')::timestamptz >= last_fix_at) then (last->>'lng')::float8 else last_lng end,
    last_acc = case when last is not null and (last_fix_at is null or (last->>'at')::timestamptz >= last_fix_at) then (last->>'acc')::real else last_acc end,
    last_fix_at = case when last is not null and (last_fix_at is null or (last->>'at')::timestamptz >= last_fix_at) then least((last->>'at')::timestamptz, now()) else last_fix_at end,
    battery = coalesce((p_status->>'battery')::smallint, battery),
    charging = coalesce((p_status->>'charging')::boolean, charging),
    network = coalesce(left(p_status->>'network', 20), network),
    locked = coalesce((p_status->>'locked')::boolean, locked),
    alarm_on = coalesce((p_status->>'alarm')::boolean, alarm_on),
    app_version = coalesce(left(p_status->>'version', 20), app_version),
    status = case when p_status ? 'perms' then p_status->'perms' else status end
  where id = d.id;

  -- Alarms / locate requests older than an hour are stale; lock commands are always delivered.
  update tracklock.commands set status = 'expired'
  where device_id = d.id and status = 'pending' and kind in ('alarm', 'locate') and created_at < now() - interval '1 hour';
  with c as (
    update tracklock.commands set status = 'delivered', delivered_at = now()
    where device_id = d.id and status = 'pending' returning id, kind, payload, created_at)
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'payload', payload) order by created_at), '[]'::jsonb) into cmds from c;

  select lost_mode, lock_message, contact_phone into d.lost_mode, d.lock_message, d.contact_phone from tracklock.devices where id = d.id;
  return jsonb_build_object('lost_mode', d.lost_mode, 'lock_message', d.lock_message, 'contact_phone', d.contact_phone,
    'interval_s', case when d.lost_mode then 30 else 300 end, 'commands', cmds, 'server_time', now());
end $$;

create or replace function public.tracklock_ack(p_key text, p_command uuid, p_status text, p_result jsonb default '{}')
returns void language plpgsql security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.device_by_key(p_key);
begin
  if p_status not in ('done', 'failed') then raise exception 'bad status'; end if;
  update tracklock.commands set status = p_status, result = p_result, done_at = now()
  where id = p_command and device_id = d.id;
end $$;

-- ---------- permissions ----------
revoke all on function tracklock.hash_key(text), tracklock.device_by_key(text), tracklock.my_device(uuid), tracklock.device_json(tracklock.devices) from public, anon, authenticated;
revoke all on function public.tracklock_enroll(text, text, text, text), public.tracklock_devices(), public.tracklock_history(uuid, timestamptz, timestamptz),
  public.tracklock_command(uuid, text, jsonb), public.tracklock_commands(uuid, int), public.tracklock_update_device(uuid, text, text, text),
  public.tracklock_remove_device(uuid), public.tracklock_report(text, jsonb, jsonb), public.tracklock_ack(text, uuid, text, jsonb) from public, anon;
grant execute on function public.tracklock_enroll(text, text, text, text), public.tracklock_devices(), public.tracklock_history(uuid, timestamptz, timestamptz),
  public.tracklock_command(uuid, text, jsonb), public.tracklock_commands(uuid, int), public.tracklock_update_device(uuid, text, text, text),
  public.tracklock_remove_device(uuid) to authenticated;
grant execute on function public.tracklock_report(text, jsonb, jsonb), public.tracklock_ack(text, uuid, text, jsonb) to anon, authenticated;
