-- TrackLock Pro M2: alerts (SIM change, wrong PIN, SMS commands), thief photos, "Take photo" command,
-- and lost mode switched on from the phone itself (SMS command / SIM change) while it was offline.

alter table tracklock.commands drop constraint commands_kind_check;
alter table tracklock.commands add constraint commands_kind_check
  check (kind in ('locate', 'lock', 'unlock', 'alarm', 'stop_alarm', 'lost_on', 'lost_off', 'photo'));

-- Things that happened on the device. Ids are made on the device (sent again safely after being offline).
create table tracklock.events (
  id uuid primary key,
  device_id uuid not null references tracklock.devices (id) on delete cascade,
  at timestamptz not null,
  kind text not null check (kind in ('sim_changed', 'sim_removed', 'wrong_pin', 'wrong_screen_password', 'sms_command', 'photo', 'boot')),
  detail jsonb not null default '{}',
  lat double precision,
  lng double precision,
  received_at timestamptz not null default now()
);
create index events_device_at on tracklock.events (device_id, at desc);
alter table tracklock.events enable row level security;

-- Small JPEGs (front camera, ~640 px). Kept in the database so the device can upload with just its key.
create table tracklock.photos (
  id uuid primary key,
  device_id uuid not null references tracklock.devices (id) on delete cascade,
  at timestamptz not null,
  reason text not null default '',
  lat double precision,
  lng double precision,
  jpeg bytea not null,
  received_at timestamptz not null default now()
);
create index photos_device_at on tracklock.photos (device_id, at desc);
alter table tracklock.photos enable row level security;

create or replace function tracklock.device_json(d tracklock.devices) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', d.id, 'name', d.name, 'platform', d.platform, 'model', d.model,
    'lock_message', d.lock_message, 'contact_phone', d.contact_phone,
    'lost_mode', d.lost_mode, 'locked', d.locked, 'alarm_on', d.alarm_on,
    'lat', d.last_lat, 'lng', d.last_lng, 'acc', d.last_acc, 'fix_at', d.last_fix_at,
    'last_seen', d.last_seen, 'battery', d.battery, 'charging', d.charging, 'network', d.network,
    'app_version', d.app_version, 'status', d.status, 'created_at', d.created_at,
    'pending', (select count(*) from tracklock.commands c where c.device_id = d.id and c.status in ('pending', 'delivered')),
    'photos', (select count(*) from tracklock.photos p where p.device_id = d.id),
    'last_alert', (select jsonb_build_object('kind', e.kind, 'at', e.at, 'detail', e.detail) from tracklock.events e
                   where e.device_id = d.id and e.kind in ('sim_changed', 'sim_removed', 'wrong_pin', 'wrong_screen_password')
                   order by e.at desc limit 1))
$$;

-- Device: upload events (batch) — same key rules as tracklock_report.
create or replace function public.tracklock_events_upload(p_key text, p_events jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.device_by_key(p_key);
begin
  if jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 200 then raise exception 'too many events'; end if;
  insert into tracklock.events (id, device_id, at, kind, detail, lat, lng)
  select (e->>'id')::uuid, d.id, least((e->>'at')::timestamptz, now() + interval '5 minutes'), e->>'kind',
         coalesce(e->'detail', '{}'), (e->>'lat')::float8, (e->>'lng')::float8
  from jsonb_array_elements(p_events) e
  on conflict (id) do nothing;
  -- A SIM swap means the phone is probably stolen: switch lost mode on so it reports every 30 s.
  if exists (select 1 from jsonb_array_elements(p_events) e where e->>'kind' = 'sim_changed') then
    update tracklock.devices set lost_mode = true where id = d.id;
  end if;
end $$;

-- Device: upload one photo (base64 JPEG, max ~400 KB).
create or replace function public.tracklock_photo_upload(p_key text, p_id uuid, p_at timestamptz, p_reason text, p_lat float8, p_lng float8, p_jpeg_b64 text)
returns void language plpgsql security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.device_by_key(p_key); img bytea;
begin
  if length(p_jpeg_b64) > 560000 then raise exception 'photo too large'; end if;
  img := decode(p_jpeg_b64, 'base64');
  if substring(img from 1 for 2) <> '\xffd8'::bytea then raise exception 'not a jpeg'; end if;
  insert into tracklock.photos (id, device_id, at, reason, lat, lng, jpeg)
  values (p_id, d.id, least(p_at, now() + interval '5 minutes'), left(coalesce(p_reason, ''), 40), p_lat, p_lng, img)
  on conflict (id) do nothing;
  -- Keep the newest 200 photos per device.
  delete from tracklock.photos where device_id = d.id and id in
    (select id from tracklock.photos where device_id = d.id order by at desc offset 200);
end $$;

-- Report: the phone may ask to switch lost mode on (SMS "TL LOST" / SIM change while offline) or off (SMS "TL FOUND").
create or replace function tracklock.apply_set_lost(p_device uuid, p_status jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status ? 'set_lost' then
    update tracklock.devices set lost_mode = (p_status->>'set_lost')::boolean where id = p_device;
  end if;
end $$;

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

  perform tracklock.apply_set_lost(d.id, p_status);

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

  update tracklock.commands set status = 'expired'
  where device_id = d.id and status = 'pending' and kind in ('alarm', 'locate', 'photo') and created_at < now() - interval '1 hour';
  with c as (
    update tracklock.commands set status = 'delivered', delivered_at = now()
    where device_id = d.id and status = 'pending' returning id, kind, payload, created_at)
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'payload', payload) order by created_at), '[]'::jsonb) into cmds from c;

  select lost_mode, lock_message, contact_phone into d.lost_mode, d.lock_message, d.contact_phone from tracklock.devices where id = d.id;
  return jsonb_build_object('lost_mode', d.lost_mode, 'lock_message', d.lock_message, 'contact_phone', d.contact_phone,
    'interval_s', case when d.lost_mode then 30 else 300 end, 'commands', cmds, 'server_time', now());
end $$;

-- Owner: alerts + photo list (no image data) + one photo.
create or replace function public.tracklock_events(p_device uuid, p_limit int default 30) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.my_device(p_device);
begin
  return coalesce((select jsonb_agg(to_jsonb(e) - 'device_id' order by e.at desc)
    from (select * from tracklock.events where device_id = d.id order by at desc limit least(p_limit, 200)) e), '[]'::jsonb);
end $$;

create or replace function public.tracklock_photos(p_device uuid, p_limit int default 24) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare d tracklock.devices := tracklock.my_device(p_device);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'at', at, 'reason', reason, 'lat', lat, 'lng', lng, 'size', length(jpeg)) order by at desc)
    from (select * from tracklock.photos where device_id = d.id order by at desc limit least(p_limit, 200)) p), '[]'::jsonb);
end $$;

create or replace function public.tracklock_photo(p_photo uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare img bytea;
begin
  select p.jpeg into img from tracklock.photos p join tracklock.devices d on d.id = p.device_id
  where p.id = p_photo and d.owner = auth.uid();
  if img is null then raise exception 'photo not found'; end if;
  return translate(encode(img, 'base64'), E'\n', '');
end $$;

create or replace function public.tracklock_photo_delete(p_photo uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from tracklock.photos p using tracklock.devices d
  where p.id = p_photo and d.id = p.device_id and d.owner = auth.uid();
end $$;

revoke all on function tracklock.apply_set_lost(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.tracklock_events_upload(text, jsonb), public.tracklock_photo_upload(text, uuid, timestamptz, text, float8, float8, text),
  public.tracklock_events(uuid, int), public.tracklock_photos(uuid, int), public.tracklock_photo(uuid), public.tracklock_photo_delete(uuid) from public, anon;
grant execute on function public.tracklock_events_upload(text, jsonb), public.tracklock_photo_upload(text, uuid, timestamptz, text, float8, float8, text) to anon, authenticated;
grant execute on function public.tracklock_events(uuid, int), public.tracklock_photos(uuid, int), public.tracklock_photo(uuid), public.tracklock_photo_delete(uuid) to authenticated;
-- tracklock_report was re-created: keep its grants.
revoke all on function public.tracklock_report(text, jsonb, jsonb) from public;
grant execute on function public.tracklock_report(text, jsonb, jsonb) to anon, authenticated;
