-- TrackLock Pro: data retention, matching the privacy page.
-- Locations 180 days, alerts (events) 1 year, commands 90 days, password-reset requests 30 days,
-- photos: newest 200 per device. Runs daily at 03:17 UTC via pg_cron.
create or replace function tracklock.cleanup() returns jsonb
language plpgsql security definer set search_path = tracklock, public as $$
declare l int; e int; c int; r int; p int;
begin
  delete from tracklock.locations where at < now() - interval '180 days'; get diagnostics l = row_count;
  delete from tracklock.events where at < now() - interval '365 days'; get diagnostics e = row_count;
  delete from tracklock.commands where created_at < now() - interval '90 days'; get diagnostics c = row_count;
  delete from tracklock.reset_requests where created_at < now() - interval '30 days'; get diagnostics r = row_count;
  delete from tracklock.photos x using (
    select id, row_number() over (partition by device_id order by at desc) n from tracklock.photos
  ) k where x.id = k.id and k.n > 200; get diagnostics p = row_count;
  return jsonb_build_object('locations', l, 'events', e, 'commands', c, 'resets', r, 'photos', p);
end $$;
revoke all on function tracklock.cleanup() from public, anon, authenticated;

select cron.unschedule('tracklock-cleanup') where exists (select 1 from cron.job where jobname = 'tracklock-cleanup');
select cron.schedule('tracklock-cleanup', '17 3 * * *', 'select tracklock.cleanup()');
