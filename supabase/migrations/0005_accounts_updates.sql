-- Forgot password (admin-assisted: the shared project's email can't reach customers), delete my TrackLock data,
-- and app update settings (latest / minimum Android version).

create table if not exists tracklock.reset_requests (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  phone text not null default '',
  note text not null default '',
  status text not null default 'pending' check (status in ('pending', 'done', 'declined')),
  created_at timestamptz not null default now(),
  done_at timestamptz
);

alter table tracklock.settings add column if not exists min_android_code int not null default 0;
alter table tracklock.settings add column if not exists update_note text not null default '';

-- Payments outlive a deleted account (the owner's records); keep the email for the books.
alter table tracklock.payments add column if not exists owner_email text not null default '';
update tracklock.payments p set owner_email = u.email from auth.users u where u.id = p.owner and p.owner_email = '';
alter table tracklock.payments alter column owner drop not null;
alter table tracklock.payments drop constraint if exists payments_owner_fkey;
alter table tracklock.payments add constraint payments_owner_fkey foreign key (owner) references auth.users (id) on delete set null;

-- Anyone (not signed in) can ask for a password reset. Same answer whether or not the email exists.
create or replace function public.tracklock_request_reset(p_email text, p_phone text, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare e text := lower(trim(coalesce(p_email, '')));
begin
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid email address.'; end if;
  if length(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g')) < 9 then raise exception 'Enter a phone number we can call to confirm it''s you.'; end if;
  if (select count(*) from tracklock.reset_requests where email = e and status = 'pending') >= 3 then return; end if;
  if (select count(*) from tracklock.reset_requests where created_at > now() - interval '1 hour') > 30 then raise exception 'Too many requests. Please try again later.'; end if;
  insert into tracklock.reset_requests (email, phone, note) values (e, left(trim(p_phone), 30), left(trim(coalesce(p_note, '')), 200));
end $$;

create or replace function public.tracklock_admin_resets() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform tracklock.need_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'email', r.email, 'phone', r.phone, 'note', r.note, 'created_at', r.created_at,
      'known', exists (select 1 from auth.users u join tracklock.devices d on d.owner = u.id where lower(u.email) = r.email),
      'devices', (select coalesce(jsonb_agg(d.name), '[]'::jsonb) from auth.users u join tracklock.devices d on d.owner = u.id where lower(u.email) = r.email)) order by r.created_at desc)
    from tracklock.reset_requests r where r.status = 'pending'), '[]'::jsonb);
end $$;

-- Admin sets a temporary password after calling the customer. Only for TrackLock customers (owns a device),
-- because the login accounts are shared with other apps.
create or replace function public.tracklock_admin_set_password(p_request uuid, p_password text) returns void
language plpgsql security definer set search_path = '' as $$
declare r tracklock.reset_requests; uid uuid;
begin
  perform tracklock.need_admin();
  select * into r from tracklock.reset_requests where id = p_request and status = 'pending';
  if r.id is null then raise exception 'Request not found or already handled.'; end if;
  if length(coalesce(p_password, '')) < 6 then raise exception 'Password must be at least 6 characters.'; end if;
  select u.id into uid from auth.users u where lower(u.email) = r.email and exists (select 1 from tracklock.devices d where d.owner = u.id);
  if uid is null then raise exception 'No TrackLock customer with this email.'; end if;
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now() where id = uid;
  update tracklock.reset_requests set status = 'done', done_at = now() where email = r.email and status = 'pending';
end $$;

create or replace function public.tracklock_admin_decline_reset(p_request uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform tracklock.need_admin();
  update tracklock.reset_requests set status = 'declined', done_at = now() where id = p_request and status = 'pending';
end $$;

-- Delete all my TrackLock data: devices (and with them locations, photos, alerts, commands). The login itself is
-- shared with other apps, so it stays; payment records stay for the books.
create or replace function public.tracklock_delete_my_data() returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  update tracklock.payments set owner = null where owner = auth.uid();
  delete from tracklock.devices where owner = auth.uid();
  get diagnostics n = row_count;
  return n;
end $$;

-- Update settings: the minimum Android version everyone must run (0 = no forced update).
create or replace function public.tracklock_admin_update_policy(p_min_code int, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform tracklock.need_admin();
  update tracklock.settings set min_android_code = greatest(0, p_min_code), update_note = left(coalesce(p_note, ''), 200), updated_at = now() where id = 1;
end $$;

-- Anyone may read the update policy (the app checks it before sign-in too).
create or replace function public.tracklock_update_policy() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('min_android_code', min_android_code, 'note', update_note) from tracklock.settings where id = 1
$$;

-- Admin payments list: show the kept email when the account is gone.
create or replace function public.tracklock_admin_payments(p_status text default 'pending') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform tracklock.need_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'email', coalesce(u.email, nullif(p.owner_email, ''), '(deleted)'), 'device_id', p.device_id, 'device_name', p.device_name,
      'amount', p.amount, 'method', p.method, 'reference', p.reference, 'payer_phone', p.payer_phone, 'status', p.status, 'note', p.note,
      'created_at', p.created_at, 'decided_at', p.decided_at) order by p.created_at desc)
    from tracklock.payments p left join auth.users u on u.id = p.owner
    where p_status = 'all' or p.status = p_status), '[]'::jsonb);
end $$;

-- New payments remember the email.
create or replace function tracklock.payment_email() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.owner_email = '' and new.owner is not null then select email into new.owner_email from auth.users where id = new.owner; end if;
  return new;
end $$;
drop trigger if exists payments_email on tracklock.payments;
create trigger payments_email before insert on tracklock.payments for each row execute function tracklock.payment_email();

revoke all on function tracklock.payment_email() from public, anon, authenticated;
revoke all on function public.tracklock_request_reset(text, text, text), public.tracklock_admin_resets(), public.tracklock_admin_set_password(uuid, text),
  public.tracklock_admin_decline_reset(uuid), public.tracklock_delete_my_data(), public.tracklock_admin_update_policy(int, text), public.tracklock_update_policy() from public, anon;
grant execute on function public.tracklock_request_reset(text, text, text), public.tracklock_update_policy() to anon, authenticated;
grant execute on function public.tracklock_admin_resets(), public.tracklock_admin_set_password(uuid, text), public.tracklock_admin_decline_reset(uuid),
  public.tracklock_delete_my_data(), public.tracklock_admin_update_policy(int, text) to authenticated;
