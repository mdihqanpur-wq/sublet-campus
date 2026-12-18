-- 007: admin dashboard and the verified badge
--
-- Additive only. New tables, functions and triggers. The two new triggers
-- on existing tables only pause a verified badge; they never change the row
-- being saved. No existing table, column, function or row is changed.
--
-- Needs 001-006 applied first.
--
-- Security model:
--   * Admins are rows in sublet_private.admins, added by hand in the SQL editor.
--   * Every admin function checks sublet_private.is_admin() before anything else.
--   * Account actions that need the service key (suspend, ban, delete) go
--     through the Express backend, which first calls admin_prepare_account_action
--     with the admin's own token, so the check and the log entry happen here.
--   * sublet_private.admin_log is append-only for everyone, admins and the
--     table owner included.

begin;
set local lock_timeout = '5s';


-- ============================================================
-- Admins
-- ============================================================

create table sublet_private.admins (
  user_id  uuid primary key references auth.users(id) on delete cascade,
  role     text not null default 'admin' check (role in ('admin')),
  added_at timestamptz not null default now()
);

alter table sublet_private.admins enable row level security;
revoke all on sublet_private.admins from public, anon, authenticated;
grant select on sublet_private.admins to service_role;


-- True for a signed-in admin whose email is confirmed and who is not banned.
create function sublet_private.is_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from sublet_private.admins a
    join auth.users u on u.id = a.user_id
    where a.user_id = auth.uid()
      and u.email_confirmed_at is not null
      and (u.banned_until is null or u.banned_until <= now())
  );
$$;

revoke all on function sublet_private.is_admin() from public, anon, authenticated;
grant execute on function sublet_private.is_admin() to authenticated;


create function sublet_private.require_admin()
returns uuid
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not sublet_private.is_admin() then
    raise exception using errcode = '42501', message = 'Admins only.';
  end if;
  return auth.uid();
end;
$$;

revoke all on function sublet_private.require_admin() from public, anon, authenticated;


-- ============================================================
-- Admin log (append-only)
-- ============================================================

create table sublet_private.admin_log (
  id          bigint generated always as identity primary key,
  admin_id    uuid not null,
  action      text not null check (char_length(action) between 1 and 60),
  target_user uuid,
  target_item text check (char_length(target_item) <= 200),
  reason      text not null default '' check (char_length(reason) <= 1000),
  details     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index admin_log_recent on sublet_private.admin_log (created_at desc);
create index admin_log_target on sublet_private.admin_log (target_user, created_at desc);

alter table sublet_private.admin_log enable row level security;
revoke all on sublet_private.admin_log from public, anon, authenticated, service_role;
grant select on sublet_private.admin_log to service_role;


-- Rejects every update, delete and truncate, whoever runs it.
create function sublet_private.admin_log_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = '42501', message = 'The admin log cannot be changed or deleted.';
end;
$$;

revoke all on function sublet_private.admin_log_append_only() from public, anon, authenticated;

create trigger admin_log_no_change
  before update or delete on sublet_private.admin_log
  for each row execute function sublet_private.admin_log_append_only();

create trigger admin_log_no_truncate
  before truncate on sublet_private.admin_log
  for each statement execute function sublet_private.admin_log_append_only();


create function sublet_private.write_log(
  p_action text, p_user uuid, p_item text, p_reason text, p_details jsonb default '{}'::jsonb
)
returns bigint
language sql security definer
set search_path = ''
as $$
  insert into sublet_private.admin_log (admin_id, action, target_user, target_item, reason, details)
  values (auth.uid(), p_action, p_user, p_item, coalesce(btrim(p_reason), ''), coalesce(p_details, '{}'::jsonb))
  returning id;
$$;

revoke all on function sublet_private.write_log(text, uuid, text, text, jsonb) from public, anon, authenticated;


-- Adding or removing an admin in the SQL editor is logged too.
create function sublet_private.log_admin_change()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into sublet_private.admin_log (admin_id, action, target_user, reason)
  values (coalesce(auth.uid(), coalesce(new.user_id, old.user_id)),
          case when tg_op = 'INSERT' then 'admin_added' else 'admin_removed' end,
          coalesce(new.user_id, old.user_id),
          'Changed in the database');
  return coalesce(new, old);
end;
$$;

revoke all on function sublet_private.log_admin_change() from public, anon, authenticated;

create trigger admins_logged
  after insert or delete on sublet_private.admins
  for each row execute function sublet_private.log_admin_change();


-- A reason is required for every admin change.
create function sublet_private.require_reason(p_reason text)
returns text
language plpgsql immutable
set search_path = ''
as $$
begin
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception using errcode = '22023', message = 'Type a reason for this action.';
  end if;
  if char_length(p_reason) > 1000 then
    raise exception using errcode = '22023', message = 'Keep the reason under 1000 characters.';
  end if;
  return btrim(p_reason);
end;
$$;

revoke all on function sublet_private.require_reason(text) from public, anon, authenticated;


-- ============================================================
-- Notices to students
-- ============================================================

create table sublet_private.student_notices (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references sublet_private.student_accounts(user_id) on delete cascade,
  kind       text not null check (kind in ('warning', 'profile_hidden', 'photo_removed', 'listing_changed', 'verification')),
  message    text not null check (char_length(message) between 1 and 1200),
  created_at timestamptz not null default now(),
  read_at    timestamptz
);

create index student_notices_user on sublet_private.student_notices (user_id, created_at desc);

alter table sublet_private.student_notices enable row level security;
revoke all on sublet_private.student_notices from public, anon, authenticated;
grant select on sublet_private.student_notices to service_role;


create function sublet_private.notify_student(p_user uuid, p_kind text, p_message text)
returns void
language sql security definer
set search_path = ''
as $$
  insert into sublet_private.student_notices (user_id, kind, message)
  select p_user, p_kind, p_message
  where exists (select 1 from sublet_private.student_accounts where user_id = p_user);
$$;

revoke all on function sublet_private.notify_student(uuid, text, text) from public, anon, authenticated;


create function public.my_notices()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'message', n.message, 'created_at', n.created_at)
                     order by n.created_at desc)
    from (
      select * from sublet_private.student_notices
      where user_id = current_id and read_at is null
      order by created_at desc
      limit 20
    ) n
  ), '[]'::jsonb);
end;
$$;


create function public.dismiss_notice(p_notice uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
begin
  update sublet_private.student_notices
  set read_at = now()
  where id = p_notice and user_id = current_id and read_at is null;
end;
$$;


-- ============================================================
-- Verified badge
-- ============================================================

create table sublet_private.verifications (
  user_id       uuid primary key references sublet_private.student_accounts(user_id) on delete cascade,
  status        text not null check (status in ('pending', 'verified', 'rejected', 'paused')),
  requested_at  timestamptz not null default now(),
  reviewed_at   timestamptz,
  reviewed_by   uuid,
  verified_at   timestamptz,
  verified_by   uuid,
  reject_reason text check (char_length(reject_reason) <= 1000),
  pause_reason  text check (char_length(pause_reason) <= 200),
  updated_at    timestamptz not null default now()
);

create index verifications_queue on sublet_private.verifications (status, requested_at);

alter table sublet_private.verifications enable row level security;
revoke all on sublet_private.verifications from public, anon, authenticated;
grant select on sublet_private.verifications to service_role;


-- What a student still needs before they can ask for the badge.
create function sublet_private.verification_missing(p_user uuid)
returns text[]
language sql stable security definer
set search_path = ''
as $$
  select array_remove(array[
    case when not exists (
      select 1 from auth.users u where u.id = p_user and u.email_confirmed_at is not null
    ) then 'University email verified' end,
    case when not exists (
      select 1 from public.student_profiles p
      where p.user_id = p_user
        and char_length(btrim(p.first_name)) > 0
        and char_length(btrim(p.last_name)) > 0
        and char_length(btrim(p.display_name)) > 0
    ) then 'Account details' end,
    case when not exists (
      select 1 from sublet_private.profile_details d where d.user_id = p_user and d.photo_path is not null
    ) then 'Profile photo' end,
    case when not exists (
      select 1 from sublet_private.roommate_directory r where r.user_id = p_user
    ) then 'Published roommate profile' end
  ], null);
$$;

revoke all on function sublet_private.verification_missing(uuid) from public, anon, authenticated;


create function public.my_verification()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
  missing text[] := sublet_private.verification_missing(current_id);
  entry sublet_private.verifications;
begin
  select * into entry from sublet_private.verifications where user_id = current_id;
  return jsonb_build_object(
    'status', entry.status,
    'eligible', cardinality(missing) = 0,
    'missing', to_jsonb(missing),
    'reject_reason', case when entry.status = 'rejected' then entry.reject_reason end,
    'pause_reason', case when entry.status = 'paused' then entry.pause_reason end,
    'verified_at', case when entry.status = 'verified' then entry.verified_at end);
end;
$$;


-- Puts the student in the verification queue. Only the student can ask;
-- only an admin can approve.
create function public.request_verification()
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
  current_status text;
begin
  if cardinality(sublet_private.verification_missing(current_id)) > 0 then
    raise exception using errcode = '22023', message = 'Complete your account, photo and roommate profile first.';
  end if;

  select status into current_status
  from sublet_private.verifications where user_id = current_id for update;

  if current_status in ('pending', 'verified', 'paused') then
    return current_status;
  end if;

  insert into sublet_private.verifications (user_id, status, requested_at, updated_at)
  values (current_id, 'pending', now(), now())
  on conflict (user_id) do update
  set status = 'pending', requested_at = now(), reject_reason = null, pause_reason = null, updated_at = now();
  return 'pending';
end;
$$;


-- A new photo or display name pauses the badge and puts it back in the queue.
create function sublet_private.pause_badge(p_user uuid, p_reason text)
returns void
language sql security definer
set search_path = ''
as $$
  update sublet_private.verifications
  set status = 'paused', pause_reason = p_reason, requested_at = now(), updated_at = now()
  where user_id = p_user and status = 'verified';
$$;

revoke all on function sublet_private.pause_badge(uuid, text) from public, anon, authenticated;


create function sublet_private.pause_badge_on_photo()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.photo_path is distinct from old.photo_path then
    perform sublet_private.pause_badge(new.user_id, 'Profile photo changed');
  end if;
  return null;
end;
$$;

create function sublet_private.pause_badge_on_name()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.display_name is distinct from old.display_name then
    perform sublet_private.pause_badge(new.user_id, 'Display name changed');
  end if;
  return null;
end;
$$;

revoke all on function sublet_private.pause_badge_on_photo() from public, anon, authenticated;
revoke all on function sublet_private.pause_badge_on_name() from public, anon, authenticated;

create trigger verification_pause_photo
  after update of photo_path on sublet_private.profile_details
  for each row execute function sublet_private.pause_badge_on_photo();

create trigger verification_pause_name
  after update of display_name on public.student_profiles
  for each row execute function sublet_private.pause_badge_on_name();


-- Which of these students carry the badge. Only students the caller may see.
create function public.verified_students(p_ids uuid[])
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
begin
  if p_ids is null or cardinality(p_ids) > 200 then
    raise exception using errcode = '22023', message = 'Invalid student list.';
  end if;
  return coalesce((
    select jsonb_agg(v.user_id)
    from sublet_private.verifications v
    where v.user_id = any (p_ids)
      and v.status = 'verified'
      and (v.user_id = current_id or sublet_private.housing_visible(v.user_id))
  ), '[]'::jsonb);
end;
$$;


-- ============================================================
-- Admin: overview, users, detail
-- ============================================================

create function public.admin_whoami()
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object('is_admin', sublet_private.is_admin(), 'user_id', auth.uid());
$$;


-- active, suspended (lifts on a date) or banned (no end date in sight).
create function sublet_private.account_state(p_status text, p_banned_until timestamptz)
returns text
language sql stable
set search_path = ''
as $$
  select case
    when p_banned_until > now() + interval '50 years' then 'banned'
    when p_banned_until > now() then 'suspended'
    when p_status <> 'active' then p_status
    else 'active'
  end;
$$;

revoke all on function sublet_private.account_state(text, timestamptz) from public, anon, authenticated;


create function public.admin_overview()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform sublet_private.require_admin();
  return jsonb_build_object(
    'students', (select count(*) from sublet_private.student_accounts),
    'new_this_week', (select count(*) from sublet_private.student_accounts where created_at > now() - interval '7 days'),
    'published_profiles', (select count(*) from sublet_private.roommate_directory),
    'published_listings', (select count(*) from sublet_private.housing_listings
                           where status = 'published' and (available_until is null or available_until >= current_date)),
    'open_reports', (select count(*) from sublet_private.reports where status = 'open'),
    'pending_verifications', (select count(*) from sublet_private.verifications where status in ('pending', 'paused')));
end;
$$;


create function public.admin_users(
  p_query text default '', p_status text default 'all', p_limit integer default 50, p_offset integer default 0
)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  search text := '%' || lower(btrim(coalesce(p_query, ''))) || '%';
begin
  perform sublet_private.require_admin();
  if p_status not in ('all', 'active', 'suspended', 'banned', 'verified', 'pending_verification')
     or p_limit not between 1 and 100 or p_offset not between 0 and 100000 then
    raise exception using errcode = '22023', message = 'Check the filters.';
  end if;

  return coalesce((
    select jsonb_agg(row_data order by (row_data->>'created_at') desc)
    from (
      select jsonb_build_object(
               'user_id', a.user_id, 'email', u.email,
               'display_name', p.display_name, 'first_name', p.first_name, 'last_name', p.last_name,
               'university', coalesce(d.university, ''), 'created_at', a.created_at,
               'state', sublet_private.account_state(a.status, u.banned_until),
               'banned_until', u.banned_until,
               'verification', v.status,
               'is_admin', exists (select 1 from sublet_private.admins x where x.user_id = a.user_id)) as row_data
      from sublet_private.student_accounts a
      join auth.users u on u.id = a.user_id
      left join public.student_profiles p on p.user_id = a.user_id
      left join sublet_private.university_domains d on d.domain = lower(split_part(u.email, '@', 2))
      left join sublet_private.verifications v on v.user_id = a.user_id
      where (lower(u.email) like search
             or lower(coalesce(p.display_name, '')) like search
             or lower(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')) like search
             or lower(coalesce(d.university, '')) like search)
        and case p_status
              when 'all' then true
              when 'verified' then v.status = 'verified'
              when 'pending_verification' then v.status in ('pending', 'paused')
              else sublet_private.account_state(a.status, u.banned_until) = p_status
            end
      order by a.created_at desc
      limit p_limit offset p_offset
    ) page
  ), '[]'::jsonb);
end;
$$;


create function public.admin_user_detail(p_user uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  perform sublet_private.require_admin();

  select jsonb_build_object(
    'user_id', a.user_id, 'email', u.email, 'created_at', a.created_at,
    'last_sign_in_at', u.last_sign_in_at,
    'state', sublet_private.account_state(a.status, u.banned_until), 'banned_until', u.banned_until,
    'university', coalesce(d.university, ''),
    'is_admin', exists (select 1 from sublet_private.admins x where x.user_id = a.user_id),
    'profile', to_jsonb(p) - 'user_id',
    'preferences', to_jsonb(r) - 'user_id',
    'details', coalesce(to_jsonb(pd) - 'user_id', '{}'::jsonb),
    'published', exists (select 1 from sublet_private.roommate_directory x where x.user_id = a.user_id),
    'verification', coalesce(to_jsonb(v) - 'user_id', 'null'::jsonb),
    'verification_missing', to_jsonb(sublet_private.verification_missing(a.user_id)),
    'listings', coalesce((
      select jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title, 'status', l.status, 'price', l.price,
                                          'photos', to_jsonb(l.photos), 'created_at', l.created_at)
                       order by l.created_at desc)
      from sublet_private.housing_listings l where l.owner_id = a.user_id), '[]'::jsonb),
    'requests_sent', coalesce((
      select jsonb_agg(jsonb_build_object('id', q.id, 'status', q.status, 'other', q.recipient_id,
                                          'other_name', op.display_name, 'created_at', q.created_at)
                       order by q.created_at desc)
      from sublet_private.roommate_requests q
      left join public.student_profiles op on op.user_id = q.recipient_id
      where q.sender_id = a.user_id), '[]'::jsonb),
    'requests_received', coalesce((
      select jsonb_agg(jsonb_build_object('id', q.id, 'status', q.status, 'other', q.sender_id,
                                          'other_name', op.display_name, 'created_at', q.created_at)
                       order by q.created_at desc)
      from sublet_private.roommate_requests q
      left join public.student_profiles op on op.user_id = q.sender_id
      where q.recipient_id = a.user_id), '[]'::jsonb),
    'reports_against', coalesce((
      select jsonb_agg(jsonb_build_object('id', rp.id, 'item_type', rp.item_type, 'item_id', rp.item_id,
                                          'reason', rp.reason, 'details', rp.details, 'status', rp.status,
                                          'created_at', rp.created_at)
                       order by rp.created_at desc)
      from sublet_private.reports rp where rp.owner_id = a.user_id), '[]'::jsonb),
    'log', coalesce((
      select jsonb_agg(jsonb_build_object('id', lg.id, 'action', lg.action, 'reason', lg.reason,
                                          'admin_id', lg.admin_id, 'admin_name', ap.display_name,
                                          'target_item', lg.target_item, 'created_at', lg.created_at)
                       order by lg.created_at desc)
      from (select * from sublet_private.admin_log where target_user = a.user_id order by created_at desc limit 100) lg
      left join public.student_profiles ap on ap.user_id = lg.admin_id), '[]'::jsonb))
  into result
  from sublet_private.student_accounts a
  join auth.users u on u.id = a.user_id
  left join public.student_profiles p on p.user_id = a.user_id
  left join public.student_preferences r on r.user_id = a.user_id
  left join sublet_private.profile_details pd on pd.user_id = a.user_id
  left join sublet_private.verifications v on v.user_id = a.user_id
  left join sublet_private.university_domains d on d.domain = lower(split_part(u.email, '@', 2))
  where a.user_id = p_user;

  if result is null then
    raise exception using errcode = 'P0002', message = 'This student was not found.';
  end if;
  return result;
end;
$$;


-- Admins can't be moderated from the dashboard. Remove the admin row first.
create function sublet_private.require_student_target(p_user uuid)
returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_user is null or not exists (select 1 from sublet_private.student_accounts where user_id = p_user) then
    raise exception using errcode = 'P0002', message = 'This student was not found.';
  end if;
  if exists (select 1 from sublet_private.admins where user_id = p_user) then
    raise exception using errcode = '42501', message = 'Admins can''t be moderated here.';
  end if;
end;
$$;

revoke all on function sublet_private.require_student_target(uuid) from public, anon, authenticated;


-- ============================================================
-- Admin: profile and badge actions
-- ============================================================

create function public.admin_hide_profile(p_user uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  admin_id uuid := sublet_private.require_admin();
  reason text := sublet_private.require_reason(p_reason);
begin
  perform sublet_private.require_student_target(p_user);
  update public.student_profiles set matching_enabled = false where user_id = p_user;
  perform sublet_private.notify_student(p_user, 'profile_hidden',
    'The SubletCampus team hid your roommate profile. Reason: ' || reason || ' Edit your profile and publish it again when it is fixed.');
  perform sublet_private.write_log('hide_profile', p_user, null, reason);
end;
$$;


-- Clears the photo from the profile. Returns the old file path.
create function public.admin_clear_photo(p_user uuid, p_reason text)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  admin_id uuid := sublet_private.require_admin();
  reason text := sublet_private.require_reason(p_reason);
  previous text;
begin
  perform sublet_private.require_student_target(p_user);
  select photo_path into previous from sublet_private.profile_details where user_id = p_user for update;
  if previous is null then
    raise exception using errcode = 'P0002', message = 'This student has no profile photo.';
  end if;
  update sublet_private.profile_details
  set photo_path = null, photo_updated_at = null, updated_at = now()
  where user_id = p_user;
  perform sublet_private.notify_student(p_user, 'photo_removed',
    'The SubletCampus team removed your profile photo. Reason: ' || reason);
  perform sublet_private.write_log('remove_profile_photo', p_user, previous, reason);
  return previous;
end;
$$;


create function public.admin_set_verified(p_user uuid, p_verified boolean, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  admin_id uuid := sublet_private.require_admin();
  reason text := sublet_private.require_reason(p_reason);
begin
  perform sublet_private.require_student_target(p_user);
  if p_verified is null then
    raise exception using errcode = '22023', message = 'Choose grant or revoke.';
  end if;
  if p_verified then
    insert into sublet_private.verifications (user_id, status, requested_at, reviewed_at, reviewed_by, verified_at, verified_by, updated_at)
    values (p_user, 'verified', now(), now(), admin_id, now(), admin_id, now())
    on conflict (user_id) do update
    set status = 'verified', reviewed_at = now(), reviewed_by = admin_id, verified_at = now(),
        verified_by = admin_id, reject_reason = null, pause_reason = null, updated_at = now();
  else
    update sublet_private.verifications
    set status = 'rejected', reviewed_at = now(), reviewed_by = admin_id, reject_reason = reason, updated_at = now()
    where user_id = p_user;
    perform sublet_private.notify_student(p_user, 'verification',
      'The SubletCampus team removed your verified badge. Reason: ' || reason || ' You can request verification again.');
  end if;
  perform sublet_private.write_log(case when p_verified then 'grant_badge' else 'revoke_badge' end, p_user, null, reason);
end;
$$;


create function public.admin_verification_queue()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform sublet_private.require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'user_id', v.user_id, 'status', v.status, 'requested_at', v.requested_at,
             'pause_reason', v.pause_reason, 'email', u.email,
             'display_name', p.display_name, 'first_name', p.first_name, 'last_name', p.last_name,
             'university', coalesce(d.university, ''), 'major', p.major, 'year_of_study', p.year_of_study,
             'bio', p.bio, 'photo_path', pd.photo_path, 'account_created_at', a.created_at,
             'published', exists (select 1 from sublet_private.roommate_directory x where x.user_id = v.user_id),
             'missing', to_jsonb(sublet_private.verification_missing(v.user_id)))
           order by v.requested_at)
    from sublet_private.verifications v
    join sublet_private.student_accounts a on a.user_id = v.user_id
    join auth.users u on u.id = v.user_id
    left join public.student_profiles p on p.user_id = v.user_id
    left join sublet_private.profile_details pd on pd.user_id = v.user_id
    left join sublet_private.university_domains d on d.domain = lower(split_part(u.email, '@', 2))
    where v.status in ('pending', 'paused')
  ), '[]'::jsonb);
end;
$$;


create function public.admin_review_verification(p_user uuid, p_approve boolean, p_reason text default '')
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  admin_id uuid := sublet_private.require_admin();
  reason text;
begin
  perform sublet_private.require_student_target(p_user);
  if not exists (select 1 from sublet_private.verifications where user_id = p_user and status in ('pending', 'paused')) then
    raise exception using errcode = 'P0002', message = 'This request is no longer in the queue.';
  end if;

  if p_approve then
    if cardinality(sublet_private.verification_missing(p_user)) > 0 then
      raise exception using errcode = '22023', message = 'This student no longer meets the requirements.';
    end if;
    update sublet_private.verifications
    set status = 'verified', reviewed_at = now(), reviewed_by = admin_id, verified_at = now(),
        verified_by = admin_id, reject_reason = null, pause_reason = null, updated_at = now()
    where user_id = p_user;
    perform sublet_private.write_log('approve_verification', p_user, null, coalesce(btrim(p_reason), ''));
    return 'verified';
  end if;

  reason := sublet_private.require_reason(p_reason);
  update sublet_private.verifications
  set status = 'rejected', reviewed_at = now(), reviewed_by = admin_id, reject_reason = reason, updated_at = now()
  where user_id = p_user;
  perform sublet_private.notify_student(p_user, 'verification',
    'Your verification request was not approved. Reason: ' || reason || ' You can fix this and request again.');
  perform sublet_private.write_log('reject_verification', p_user, null, reason);
  return 'rejected';
end;
$$;


-- ============================================================
-- Admin: listings
-- ============================================================

create function public.admin_listings(
  p_query text default '', p_status text default 'all', p_limit integer default 50, p_offset integer default 0
)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  search text := '%' || lower(btrim(coalesce(p_query, ''))) || '%';
begin
  perform sublet_private.require_admin();
  if p_status not in ('all', 'draft', 'published', 'paused', 'taken')
     or p_limit not between 1 and 100 or p_offset not between 0 and 100000 then
    raise exception using errcode = '22023', message = 'Check the filters.';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', l.id, 'title', l.title, 'status', l.status, 'price', l.price, 'area', l.area,
             'university', l.university, 'photos', to_jsonb(l.photos), 'created_at', l.created_at,
             'available_until', l.available_until, 'owner_id', l.owner_id,
             'owner_name', p.display_name, 'owner_email', u.email,
             'open_reports', (select count(*) from sublet_private.reports r
                              where r.item_type = 'listing' and r.item_id = l.id and r.status = 'open'))
           order by l.created_at desc)
    from (
      select * from sublet_private.housing_listings
      where p_status = 'all' or status = p_status
      order by created_at desc
    ) l
    join auth.users u on u.id = l.owner_id
    left join public.student_profiles p on p.user_id = l.owner_id
    where lower(l.title) like search or lower(l.area) like search
       or lower(coalesce(p.display_name, '')) like search or lower(u.email) like search
    limit p_limit offset p_offset
  ), '[]'::jsonb);
end;
$$;


-- unpublish: back to paused. taken: marked taken. remove_photo: drops one
-- photo path; a published room left with no photo is paused.
create function public.admin_listing_action(p_listing uuid, p_action text, p_reason text, p_photo text default null)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  admin_id uuid := sublet_private.require_admin();
  reason text := sublet_private.require_reason(p_reason);
  listing sublet_private.housing_listings;
  remaining text[];
begin
  select * into listing from sublet_private.housing_listings where id = p_listing for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'This listing was not found.';
  end if;

  if p_action = 'unpublish' then
    update sublet_private.housing_listings
    set status = 'paused', revision = revision + 1, updated_at = now() where id = p_listing;
  elsif p_action = 'taken' then
    update sublet_private.housing_listings
    set status = 'taken', revision = revision + 1, updated_at = now() where id = p_listing;
  elsif p_action = 'remove_photo' then
    if p_photo is null or not (p_photo = any (listing.photos)) then
      raise exception using errcode = '22023', message = 'Choose a photo from this listing.';
    end if;
    remaining := array_remove(listing.photos, p_photo);
    update sublet_private.housing_listings
    set photos = remaining,
        status = case when status = 'published' and cardinality(remaining) = 0 then 'paused' else status end,
        revision = revision + 1, updated_at = now()
    where id = p_listing;
  else
    raise exception using errcode = '22023', message = 'Unknown listing action.';
  end if;

  perform sublet_private.notify_student(listing.owner_id, 'listing_changed',
    format('The SubletCampus team changed your listing "%s" (%s). Reason: %s',
           left(listing.title, 80),
           case p_action when 'unpublish' then 'unpublished' when 'taken' then 'marked as taken' else 'a photo was removed' end,
           reason));
  perform sublet_private.write_log('listing_' || p_action, listing.owner_id, p_listing::text, reason,
                                   case when p_photo is null then '{}'::jsonb else jsonb_build_object('photo', p_photo) end);
  select * into listing from sublet_private.housing_listings where id = p_listing;
  return jsonb_build_object('id', listing.id, 'owner_id', listing.owner_id, 'status', listing.status,
                            'photos', to_jsonb(listing.photos));
end;
$$;


-- ============================================================
-- Admin: reports
-- ============================================================

create function public.admin_reports(p_status text default 'open', p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform sublet_private.require_admin();
  if p_status not in ('all', 'open', 'resolved') or p_limit not between 1 and 100 or p_offset not between 0 and 100000 then
    raise exception using errcode = '22023', message = 'Check the filters.';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', r.id, 'item_type', r.item_type, 'item_id', r.item_id, 'reason', r.reason,
             'details', r.details, 'status', r.status, 'created_at', r.created_at,
             'resolved_at', r.resolved_at, 'resolved_by_name', rb.display_name,
             'owner_id', r.owner_id, 'owner_name', op.display_name,
             'reporter_name', rp.display_name,
             'item_title', case when r.item_type = 'listing'
                                then (select l.title from sublet_private.housing_listings l where l.id = r.item_id)
                                else op.display_name end,
             'item_status', case when r.item_type = 'listing'
                                 then (select l.status from sublet_private.housing_listings l where l.id = r.item_id)
                                 else case when op.matching_enabled then 'published' else 'hidden' end end)
           order by r.created_at desc)
    from (
      select * from sublet_private.reports
      where p_status = 'all' or (p_status = 'open' and status = 'open') or (p_status = 'resolved' and status <> 'open')
      order by created_at desc
      limit p_limit offset p_offset
    ) r
    left join public.student_profiles op on op.user_id = r.owner_id
    left join public.student_profiles rp on rp.user_id = r.reporter_id
    left join public.student_profiles rb on rb.user_id = r.resolved_by
  ), '[]'::jsonb);
end;
$$;


-- dismiss, warn (notice to the owner), hide (pause the listing or hide the
-- profile), or suspended (recorded after the backend suspends the owner).
-- Returns the owner id.
create function public.admin_resolve_report(p_report uuid, p_action text, p_reason text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  admin_id uuid := sublet_private.require_admin();
  reason text := sublet_private.require_reason(p_reason);
  report sublet_private.reports;
begin
  select * into report from sublet_private.reports where id = p_report for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'This report was not found.';
  end if;
  if p_action not in ('dismiss', 'warn', 'hide', 'suspended') then
    raise exception using errcode = '22023', message = 'Unknown report action.';
  end if;
  if p_action <> 'dismiss' then
    perform sublet_private.require_student_target(report.owner_id);
  end if;

  if p_action = 'warn' then
    perform sublet_private.notify_student(report.owner_id, 'warning',
      'Warning from the SubletCampus team about your ' || report.item_type || '. Reason: ' || reason);
  elsif p_action = 'hide' and report.item_type = 'listing' then
    update sublet_private.housing_listings
    set status = 'paused', revision = revision + 1, updated_at = now()
    where id = report.item_id and status = 'published';
    perform sublet_private.notify_student(report.owner_id, 'listing_changed',
      'The SubletCampus team unpublished one of your listings after a report. Reason: ' || reason);
  elsif p_action = 'hide' then
    update public.student_profiles set matching_enabled = false where user_id = report.owner_id;
    perform sublet_private.notify_student(report.owner_id, 'profile_hidden',
      'The SubletCampus team hid your roommate profile after a report. Reason: ' || reason);
  end if;

  update sublet_private.reports
  set status = case p_action when 'dismiss' then 'dismissed' when 'warn' then 'warned'
                             when 'hide' then 'hidden' else 'suspended' end,
      resolved_at = now(), resolved_by = admin_id
  where id = p_report;

  perform sublet_private.write_log('report_' || p_action, report.owner_id, p_report::text, reason,
                                   jsonb_build_object('item_type', report.item_type, 'item_id', report.item_id));
  return report.owner_id;
end;
$$;


create function public.admin_report_owner(p_report uuid)
returns uuid
language plpgsql stable security definer
set search_path = ''
as $$
declare
  owner uuid;
begin
  perform sublet_private.require_admin();
  select owner_id into owner from sublet_private.reports where id = p_report;
  if owner is null then
    raise exception using errcode = 'P0002', message = 'This report was not found.';
  end if;
  return owner;
end;
$$;


-- ============================================================
-- Admin: log
-- ============================================================

create function public.admin_log_search(p_query text default '', p_limit integer default 100, p_offset integer default 0)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  search text := '%' || lower(btrim(coalesce(p_query, ''))) || '%';
begin
  perform sublet_private.require_admin();
  if p_limit not between 1 and 200 or p_offset not between 0 and 100000 then
    raise exception using errcode = '22023', message = 'Check the filters.';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', lg.id, 'action', lg.action, 'reason', lg.reason, 'created_at', lg.created_at,
             'admin_id', lg.admin_id, 'admin_name', ap.display_name,
             'target_user', lg.target_user, 'target_name', tp.display_name, 'target_email', tu.email,
             'target_item', lg.target_item)
           order by lg.created_at desc, lg.id desc)
    from (
      select l.* from sublet_private.admin_log l
      left join public.student_profiles ap2 on ap2.user_id = l.admin_id
      left join public.student_profiles tp2 on tp2.user_id = l.target_user
      left join auth.users tu2 on tu2.id = l.target_user
      where lower(l.action) like search or lower(l.reason) like search
         or lower(coalesce(ap2.display_name, '')) like search
         or lower(coalesce(tp2.display_name, '')) like search
         or lower(coalesce(tu2.email, '')) like search
         or lower(coalesce(l.target_item, '')) like search
      order by l.created_at desc, l.id desc
      limit p_limit offset p_offset
    ) lg
    left join public.student_profiles ap on ap.user_id = lg.admin_id
    left join public.student_profiles tp on tp.user_id = lg.target_user
    left join auth.users tu on tu.id = lg.target_user
  ), '[]'::jsonb);
end;
$$;


-- ============================================================
-- Admin: account actions run by the backend
-- ============================================================

-- The backend calls this with the admin's own token before it uses the
-- service key. It checks the admin, the target and the reason, writes the
-- log entry and returns what the backend needs. For sign_out, suspend and
-- ban it also ends the student's sign-ins here, so refresh tokens stop working.
create function public.admin_prepare_account_action(
  p_user uuid, p_action text, p_reason text default '', p_until timestamptz default null, p_confirm text default null
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  reason text;
  target_email text;
  log_id bigint;
begin
  perform sublet_private.require_admin();
  if p_action not in ('suspend', 'ban', 'unban', 'sign_out', 'delete', 'send_code') then
    raise exception using errcode = '22023', message = 'Unknown account action.';
  end if;
  perform sublet_private.require_student_target(p_user);
  reason := case when p_action = 'send_code' then btrim(coalesce(p_reason, '')) else sublet_private.require_reason(p_reason) end;

  select email into target_email from auth.users where id = p_user;

  if p_action = 'suspend' and (p_until is null or p_until <= now() + interval '1 hour' or p_until > now() + interval '1 year') then
    raise exception using errcode = '22023', message = 'Choose an end date between tomorrow and one year from now.';
  end if;
  if p_action = 'delete' and lower(btrim(coalesce(p_confirm, ''))) <> lower(target_email) then
    raise exception using errcode = '22023', message = 'Type the student''s email to confirm deletion.';
  end if;

  if p_action in ('sign_out', 'suspend', 'ban', 'delete') then
    delete from auth.sessions where user_id = p_user;
  end if;

  log_id := sublet_private.write_log(p_action, p_user, null, reason,
    case when p_until is null then '{}'::jsonb else jsonb_build_object('until', p_until) end);

  return jsonb_build_object('email', target_email, 'log_id', log_id);
end;
$$;


-- Records that the backend could not finish an action it logged.
create function public.admin_note_failure(p_user uuid, p_action text, p_note text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform sublet_private.require_admin();
  perform sublet_private.write_log('failed_' || left(coalesce(p_action, 'action'), 40), p_user, null,
                                   left(coalesce(p_note, ''), 500));
end;
$$;


-- ============================================================
-- Grants
-- ============================================================

revoke all on function
  public.my_notices(),
  public.dismiss_notice(uuid),
  public.my_verification(),
  public.request_verification(),
  public.verified_students(uuid[]),
  public.admin_whoami(),
  public.admin_overview(),
  public.admin_users(text, text, integer, integer),
  public.admin_user_detail(uuid),
  public.admin_hide_profile(uuid, text),
  public.admin_clear_photo(uuid, text),
  public.admin_set_verified(uuid, boolean, text),
  public.admin_verification_queue(),
  public.admin_review_verification(uuid, boolean, text),
  public.admin_listings(text, text, integer, integer),
  public.admin_listing_action(uuid, text, text, text),
  public.admin_reports(text, integer, integer),
  public.admin_resolve_report(uuid, text, text),
  public.admin_report_owner(uuid),
  public.admin_log_search(text, integer, integer),
  public.admin_prepare_account_action(uuid, text, text, timestamptz, text),
  public.admin_note_failure(uuid, text, text)
from public, anon, authenticated;

-- Every admin function refuses callers who are not admins.
grant execute on function
  public.my_notices(),
  public.dismiss_notice(uuid),
  public.my_verification(),
  public.request_verification(),
  public.verified_students(uuid[]),
  public.admin_whoami(),
  public.admin_overview(),
  public.admin_users(text, text, integer, integer),
  public.admin_user_detail(uuid),
  public.admin_hide_profile(uuid, text),
  public.admin_clear_photo(uuid, text),
  public.admin_set_verified(uuid, boolean, text),
  public.admin_verification_queue(),
  public.admin_review_verification(uuid, boolean, text),
  public.admin_listings(text, text, integer, integer),
  public.admin_listing_action(uuid, text, text, text),
  public.admin_reports(text, integer, integer),
  public.admin_resolve_report(uuid, text, text),
  public.admin_report_owner(uuid),
  public.admin_log_search(text, integer, integer),
  public.admin_prepare_account_action(uuid, text, text, timestamptz, text),
  public.admin_note_failure(uuid, text, text)
to authenticated;


notify pgrst, 'reload schema';

commit;
