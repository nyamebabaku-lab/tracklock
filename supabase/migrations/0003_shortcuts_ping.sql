-- iPhone / iPad (Apple Shortcuts) and simple clients: one flat call per check-in.
-- Values arrive as text (Shortcuts sends numbers or text depending on the action), decimal comma tolerated.
-- Returns flat yes/no fields a Shortcut can test with "If".
create or replace function tracklock.num(t text) returns float8 language sql immutable set search_path = '' as $$
  select case when replace(trim(coalesce(t, '')), ',', '.') ~ '^-?[0-9]+(\.[0-9]+)?$' then replace(trim(t), ',', '.')::float8 end
$$;

create or replace function public.tracklock_ping(p_key text, p_lat text default null, p_lng text default null, p_battery text default null,
  p_charging text default null, p_trigger text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d tracklock.devices := tracklock.device_by_key(p_key);
  lat float8 := tracklock.num(p_lat); lng float8 := tracklock.num(p_lng);
  bat float8 := tracklock.num(p_battery);
  has_fix boolean; alarm boolean := false; show_lock boolean := false; c record;
begin
  if bat is not null and bat <= 1 then bat := bat * 100; end if; -- some iOS versions give 0.0–1.0
  has_fix := coalesce(lat between -90 and 90 and lng between -180 and 180 and not (lat = 0 and lng = 0), false);
  if has_fix then
    insert into tracklock.locations (id, device_id, at, lat, lng, acc, battery, source)
    values (gen_random_uuid(), d.id, now(), lat, lng, null, bat::smallint, 'ios');
  end if;
  update tracklock.devices set
    last_seen = now(),
    last_lat = case when has_fix then lat else last_lat end,
    last_lng = case when has_fix then lng else last_lng end,
    last_acc = case when has_fix then null else last_acc end,
    last_fix_at = case when has_fix then now() else last_fix_at end,
    battery = coalesce(bat::smallint, battery),
    charging = case when lower(coalesce(p_charging, '')) in ('yes', 'true', '1', 'charging') then true
                    when lower(coalesce(p_charging, '')) in ('no', 'false', '0') then false else charging end,
    app_version = 'shortcut',
    status = jsonb_build_object('shortcut', true, 'location', has_fix, 'trigger', left(coalesce(p_trigger, ''), 30))
  where id = d.id;

  update tracklock.commands set status = 'expired'
  where device_id = d.id and status = 'pending' and kind in ('alarm', 'locate', 'photo') and created_at < now() - interval '1 hour';
  for c in select * from tracklock.commands where device_id = d.id and status = 'pending' order by created_at loop
    if c.kind = 'alarm' then alarm := true; end if;
    if c.kind = 'stop_alarm' then alarm := false; end if;
    if c.kind = 'lock' then show_lock := true; end if;
    update tracklock.commands set delivered_at = now(), done_at = now(),
      status = case when c.kind = 'photo' or (c.kind = 'locate' and not has_fix) then 'failed' else 'done' end,
      result = case
        when c.kind = 'photo' then jsonb_build_object('error', 'Apple does not let apps take hidden photos on iPhone/iPad')
        when c.kind = 'locate' and has_fix then jsonb_build_object('lat', lat, 'lng', lng, 'source', 'ios')
        when c.kind = 'locate' then jsonb_build_object('error', 'The Shortcut could not get a location (Location Services off for Shortcuts?)')
        when c.kind = 'lock' then jsonb_build_object('note', 'Message shown. Apps cannot lock an iPhone: use Find My → Mark As Lost to lock it')
        else '{}'::jsonb end
    where id = c.id;
  end loop;

  select * into d from tracklock.devices where id = d.id;
  update tracklock.devices set alarm_on = alarm where id = d.id;
  return jsonb_build_object(
    'alarm', case when alarm then 'yes' else 'no' end,
    'lost', case when d.lost_mode then 'yes' else 'no' end,
    'say', 'This ' || case when d.platform = 'ios' then 'device' else 'device' end || ' is lost. Please call the owner'
           || case when coalesce(d.contact_phone, '') <> '' then ' on ' || regexp_replace(d.contact_phone, '(\d)', '\1 ', 'g') else '' end || '.',
    'show', case when d.lost_mode or show_lock then coalesce(d.lock_message, 'This device is lost.')
           || case when coalesce(d.contact_phone, '') <> '' then ' Call ' || d.contact_phone || '.' else '' end else '' end,
    'server_time', now());
end $$;

revoke all on function tracklock.num(text) from public, anon, authenticated;
revoke all on function public.tracklock_ping(text, text, text, text, text, text) from public;
grant execute on function public.tracklock_ping(text, text, text, text, text, text) to anon, authenticated;
