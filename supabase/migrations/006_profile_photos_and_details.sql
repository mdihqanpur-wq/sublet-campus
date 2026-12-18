-- 006: profile photos, extra profile details, reports, flatmate flag
--
-- Additive only. New tables, functions, one bucket and its policies.
-- No existing table, column, function or row is changed or dropped.
--
-- Needs 001-005 applied first.

begin;
set local lock_timeout = '5s';


-- ============================================================
-- Tables
-- ============================================================

-- Optional profile extras, one row per student, created on first save.
create table sublet_private.profile_details (
  user_id          uuid primary key references sublet_private.student_accounts(user_id) on delete cascade,
  photo_path       text,
  photo_updated_at timestamptz,
  languages        text[] not null default '{}'
                   check (cardinality(languages) <= 6
                          and array_position(languages, null) is null),
  nationality      text not null default '' check (char_length(nationality) <= 60),
  interests        text[] not null default '{}'
                   check (cardinality(interests) <= 5
                          and array_position(interests, null) is null),
  study_habit      text check (study_habit in ('quiet', 'music', 'outside')),
  cooking          text check (cooking in ('often', 'sometimes', 'rarely')),
  looking_for      text not null default '' check (char_length(looking_for) <= 500),
  updated_at       timestamptz not null default now(),

  check (photo_path is null or photo_path ~ ('^' || user_id::text || '/[a-f0-9-]{36}[.]jpg$'))
);

alter table sublet_private.profile_details enable row level security;
revoke all on sublet_private.profile_details from public, anon, authenticated;
grant all on sublet_private.profile_details to service_role;


-- Reports about a listing or a roommate profile.
-- Students can file them but never read them back.
create table sublet_private.reports (
  id          uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references sublet_private.student_accounts(user_id) on delete cascade,
  item_type   text not null check (item_type in ('listing', 'profile')),
  item_id     uuid not null,
  owner_id    uuid not null references sublet_private.student_accounts(user_id) on delete cascade,
  reason      text not null check (reason in ('fake_listing', 'wrong_photos', 'scam', 'offensive')),
  details     text not null default '' check (char_length(details) <= 500),
  status      text not null default 'open'
              check (status in ('open', 'dismissed', 'warned', 'hidden', 'suspended')),
  created_at  timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid,
  unique (reporter_id, item_type, item_id)
);

create index reports_open on sublet_private.reports (status, created_at desc);
create index reports_owner on sublet_private.reports (owner_id);

alter table sublet_private.reports enable row level security;
revoke all on sublet_private.reports from public, anon, authenticated;
grant all on sublet_private.reports to service_role;


-- Extra listing settings kept beside housing_listings so 005 stays as it is.
create table sublet_private.housing_extras (
  listing_id      uuid primary key references sublet_private.housing_listings(id) on delete cascade,
  flatmate_wanted boolean not null default false,
  updated_at      timestamptz not null default now()
);

alter table sublet_private.housing_extras enable row level security;
revoke all on sublet_private.housing_extras from public, anon, authenticated;
grant all on sublet_private.housing_extras to service_role;


-- ============================================================
-- Profile details
-- ============================================================

-- Trims a list of short labels, drops blanks and repeats.
create function sublet_private.clean_labels(p_values jsonb, p_max integer)
returns text[]
language plpgsql immutable
set search_path = ''
as $$
declare
  result text[] := '{}';
  item jsonb;
  label text;
begin
  if p_values is null or jsonb_typeof(p_values) = 'null' then
    return result;
  end if;
  if jsonb_typeof(p_values) <> 'array' then
    raise exception using errcode = '22023', message = 'Use a list of short labels.';
  end if;
  for item in select value from jsonb_array_elements(p_values) loop
    if jsonb_typeof(item) <> 'string' then
      raise exception using errcode = '22023', message = 'Use a list of short labels.';
    end if;
    label := btrim(item #>> '{}');
    if char_length(label) > 30 then
      raise exception using errcode = '22023', message = 'Keep each label under 30 characters.';
    end if;
    if label <> '' and not (lower(label) = any (select lower(x) from unnest(result) x)) then
      result := result || label;
    end if;
  end loop;
  if cardinality(result) > p_max then
    raise exception using errcode = '22023', message = format('Choose up to %s.', p_max);
  end if;
  return result;
end;
$$;

revoke all on function sublet_private.clean_labels(jsonb, integer) from public, anon, authenticated;


create function public.my_profile_details()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
  result jsonb;
begin
  select jsonb_build_object(
           'photo_path', d.photo_path, 'photo_updated_at', d.photo_updated_at,
           'languages', d.languages, 'nationality', d.nationality, 'interests', d.interests,
           'study_habit', d.study_habit, 'cooking', d.cooking, 'looking_for', d.looking_for,
           'updated_at', d.updated_at)
    into result
  from sublet_private.profile_details d
  where d.user_id = current_id;

  return coalesce(result, jsonb_build_object(
    'photo_path', null, 'photo_updated_at', null, 'languages', '[]'::jsonb, 'nationality', '',
    'interests', '[]'::jsonb, 'study_habit', null, 'cooking', null, 'looking_for', '', 'updated_at', null));
end;
$$;


-- Saves the text details. Only listed keys are accepted; the photo has its own call.
create function public.save_profile_details(p_data jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception using errcode = '22023', message = 'Invalid profile details.';
  end if;
  if exists (
    select 1 from jsonb_object_keys(p_data) k
    where k not in ('languages', 'nationality', 'interests', 'study_habit', 'cooking', 'looking_for')
  ) then
    raise exception using errcode = '22023', message = 'Unknown profile field.';
  end if;

  insert into sublet_private.profile_details as d (
    user_id, languages, nationality, interests, study_habit, cooking, looking_for, updated_at)
  values (
    current_id,
    sublet_private.clean_labels(p_data->'languages', 6),
    btrim(coalesce(p_data->>'nationality', '')),
    sublet_private.clean_labels(p_data->'interests', 5),
    nullif(p_data->>'study_habit', ''),
    nullif(p_data->>'cooking', ''),
    btrim(coalesce(p_data->>'looking_for', '')),
    now())
  on conflict (user_id) do update
  set languages   = excluded.languages,
      nationality = excluded.nationality,
      interests   = excluded.interests,
      study_habit = excluded.study_habit,
      cooking     = excluded.cooking,
      looking_for = excluded.looking_for,
      updated_at  = now();

  return public.my_profile_details();
end;
$$;


-- ============================================================
-- Profile photo storage
-- ============================================================
-- Private bucket. Paths look like <owner id>/<photo id>.jpg
-- The browser resizes and re-encodes to JPEG, which drops metadata.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('profile-photos', 'profile-photos', false, 5242880, array['image/jpeg']);


-- Owner always sees their own files. Others see only the photo in use,
-- only while the owner is active, unbanned and neither side has blocked the other.
create function sublet_private.can_read_profile_photo(p_name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select sublet_private.has_student_access()
    and (
      split_part(p_name, '/', 1) = auth.uid()::text
      or exists (
        select 1 from sublet_private.profile_details d
        where d.photo_path = p_name
          and d.user_id <> auth.uid()
          and sublet_private.housing_visible(d.user_id)
      )
    );
$$;

revoke all on function sublet_private.can_read_profile_photo(text) from public, anon, authenticated;
grant execute on function sublet_private.can_read_profile_photo(text) to anon, authenticated;


-- Upload only into your own folder. Two files at most, so a new photo
-- can be uploaded before the old one is removed.
create function sublet_private.can_upload_profile_photo(p_name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select sublet_private.has_student_access()
    and p_name ~ ('^' || auth.uid()::text || '/[a-f0-9-]{36}[.]jpg$')
    and (
      select count(*) from storage.objects o
      where o.bucket_id = 'profile-photos'
        and split_part(o.name, '/', 1) = auth.uid()::text
    ) < 2;
$$;

revoke all on function sublet_private.can_upload_profile_photo(text) from public, anon, authenticated;
grant execute on function sublet_private.can_upload_profile_photo(text) to anon, authenticated;


-- Owners can delete their own files at any time.
create function sublet_private.can_remove_profile_photo(p_name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select sublet_private.has_student_access()
    and split_part(p_name, '/', 1) = auth.uid()::text;
$$;

revoke all on function sublet_private.can_remove_profile_photo(text) from public, anon, authenticated;
grant execute on function sublet_private.can_remove_profile_photo(text) to anon, authenticated;


create policy profile_photos_read on storage.objects
  for select to authenticated
  using (bucket_id = 'profile-photos' and sublet_private.can_read_profile_photo(name));

create policy profile_photos_upload on storage.objects
  for insert to authenticated
  with check (bucket_id = 'profile-photos' and sublet_private.can_upload_profile_photo(name));

create policy profile_photos_remove on storage.objects
  for delete to authenticated
  using (bucket_id = 'profile-photos' and sublet_private.can_remove_profile_photo(name));

create policy profile_photos_read_guard on storage.objects
  as restrictive for select to anon, authenticated
  using (bucket_id <> 'profile-photos' or sublet_private.can_read_profile_photo(name));

create policy profile_photos_insert_guard on storage.objects
  as restrictive for insert to anon, authenticated
  with check (bucket_id <> 'profile-photos' or sublet_private.can_upload_profile_photo(name));

create policy profile_photos_update_guard on storage.objects
  as restrictive for update to anon, authenticated
  using (bucket_id <> 'profile-photos')
  with check (bucket_id <> 'profile-photos');

create policy profile_photos_delete_guard on storage.objects
  as restrictive for delete to anon, authenticated
  using (bucket_id <> 'profile-photos' or sublet_private.can_remove_profile_photo(name));


-- Points the profile at an uploaded file, or clears it with null.
-- Returns the previous path so the browser can delete the old file.
create function public.set_profile_photo(p_path text)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
  previous text;
begin
  if p_path is not null and (
       p_path !~ ('^' || current_id::text || '/[a-f0-9-]{36}[.]jpg$')
       or not exists (
         select 1 from storage.objects o
         where o.bucket_id = 'profile-photos' and o.name = p_path
       )) then
    raise exception using errcode = '22023', message = 'Upload the photo before saving it.';
  end if;

  select photo_path into previous
  from sublet_private.profile_details where user_id = current_id for update;

  insert into sublet_private.profile_details as d (user_id, photo_path, photo_updated_at, updated_at)
  values (current_id, p_path, case when p_path is null then null else now() end, now())
  on conflict (user_id) do update
  set photo_path       = excluded.photo_path,
      photo_updated_at = excluded.photo_updated_at,
      updated_at       = now();

  return case when previous is distinct from p_path then previous end;
end;
$$;


-- ============================================================
-- Match cards with the new details
-- ============================================================

-- Public part of the extras for one student, as shown on cards.
create function sublet_private.profile_extras(p_user uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'photo_path', d.photo_path,
    'languages', coalesce(to_jsonb(d.languages), '[]'::jsonb),
    'nationality', coalesce(d.nationality, ''),
    'interests', coalesce(to_jsonb(d.interests), '[]'::jsonb),
    'study_habit', d.study_habit,
    'cooking', d.cooking,
    'looking_for', coalesce(d.looking_for, ''),
    'updated_at', p.updated_at)
  from public.student_profiles p
  left join sublet_private.profile_details d on d.user_id = p.user_id
  where p.user_id = p_user;
$$;

revoke all on function sublet_private.profile_extras(uuid) from public, anon, authenticated;


-- Same search as find_roommates, with photo, details and profile date added.
create function public.find_roommate_cards(
  p_university text default null,
  p_area text default null,
  p_housing_type text default null,
  p_min_score integer default 0,
  p_overlap_only boolean default true,
  p_limit integer default 21,
  p_offset integer default 0
)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  cards jsonb := public.find_roommates(p_university, p_area, p_housing_type,
                                       p_min_score, p_overlap_only, p_limit, p_offset);
begin
  return coalesce((
    select jsonb_agg(card || coalesce(sublet_private.profile_extras((card->>'user_id')::uuid), '{}'::jsonb)
                     order by position)
    from jsonb_array_elements(cards) with ordinality as list(card, position)
  ), '[]'::jsonb);
end;
$$;


-- One published profile, for links from a listing. Both students must be
-- published and visible to each other, as in find_roommates.
create function public.roommate_profile_card(p_user uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
  viewer sublet_private.roommate_directory;
  candidate sublet_private.roommate_directory;
begin
  select * into viewer from sublet_private.roommate_directory where user_id = current_id;
  if not found then
    raise exception using errcode = '42501', message = 'Publish your roommate profile to see other profiles.';
  end if;
  if p_user is null or not sublet_private.roommate_pair_visible(current_id, p_user) then
    raise exception using errcode = 'P0002', message = 'This profile is not available.';
  end if;
  select * into candidate from sublet_private.roommate_directory where user_id = p_user;

  return jsonb_build_object(
      'user_id', candidate.user_id, 'display_name', candidate.display_name,
      'university', candidate.university, 'major', candidate.major,
      'year_of_study', candidate.year_of_study, 'bio', candidate.bio,
      'budget_min', (candidate.preferences).budget_min, 'budget_max', (candidate.preferences).budget_max,
      'move_in_date', (candidate.preferences).move_in_date, 'stay_months', (candidate.preferences).stay_months,
      'preferred_area', (candidate.preferences).preferred_area, 'housing_type', (candidate.preferences).housing_type,
      'sleep_schedule', (candidate.preferences).sleep_schedule, 'cleanliness', (candidate.preferences).cleanliness,
      'home_environment', (candidate.preferences).home_environment, 'smoking', (candidate.preferences).smoking,
      'guests', (candidate.preferences).guests, 'pets', (candidate.preferences).pets,
      'comparison', sublet_private.roommate_score(viewer.preferences, candidate.preferences))
    || coalesce(sublet_private.profile_extras(p_user), '{}'::jsonb);
end;
$$;


-- ============================================================
-- Flatmate flag on listings
-- ============================================================

create function public.set_flatmate_wanted(p_listing uuid, p_wanted boolean)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
begin
  if p_wanted is null or not exists (
    select 1 from sublet_private.housing_listings
    where id = p_listing and owner_id = current_id
  ) then
    raise exception using errcode = '42501', message = 'This listing belongs to another student.';
  end if;

  insert into sublet_private.housing_extras (listing_id, flatmate_wanted)
  values (p_listing, p_wanted)
  on conflict (listing_id) do update
  set flatmate_wanted = excluded.flatmate_wanted, updated_at = now();
end;
$$;


-- Extras for listings the caller may already see: their own, or live
-- ones from visible students. Unknown or hidden ids are left out.
create function public.housing_extras(p_ids uuid[])
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
begin
  if p_ids is null or cardinality(p_ids) > 200 then
    raise exception using errcode = '22023', message = 'Invalid listing list.';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', l.id,
             'flatmate_wanted', coalesce(x.flatmate_wanted, false),
             'owner_photo', d.photo_path,
             'owner_profile', case
               when l.owner_id = current_id then null
               when exists (select 1 from sublet_private.roommate_directory r where r.user_id = l.owner_id)
                 then l.owner_id
             end))
    from sublet_private.housing_listings l
    left join sublet_private.housing_extras x on x.listing_id = l.id
    left join sublet_private.profile_details d on d.user_id = l.owner_id
    where l.id = any (p_ids)
      and (l.owner_id = current_id
           or (l.status = 'published'
               and (l.available_until is null or l.available_until >= current_date)
               and sublet_private.housing_visible(l.owner_id)))
  ), '[]'::jsonb);
end;
$$;


-- ============================================================
-- Reports
-- ============================================================

-- One report per student per item. A repeat returns 'already_reported'.
create function public.report_item(p_type text, p_item uuid, p_reason text, p_details text default '')
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
  owner uuid;
begin
  if p_type not in ('listing', 'profile')
     or p_reason not in ('fake_listing', 'wrong_photos', 'scam', 'offensive')
     or p_item is null
     or char_length(coalesce(p_details, '')) > 500 then
    raise exception using errcode = '22023', message = 'Choose a reason for the report.';
  end if;

  if p_type = 'listing' then
    select l.owner_id into owner
    from sublet_private.housing_listings l
    where l.id = p_item
      and l.status = 'published'
      and sublet_private.housing_visible(l.owner_id);
  else
    select r.user_id into owner
    from sublet_private.roommate_directory r
    where r.user_id = p_item
      and sublet_private.housing_visible(r.user_id);
  end if;

  if owner is null or owner = current_id then
    raise exception using errcode = 'P0002', message = 'This item is not available to report.';
  end if;

  perform 1 from sublet_private.student_accounts where user_id = current_id for update;
  if exists (
    select 1 from sublet_private.reports
    where reporter_id = current_id and item_type = p_type and item_id = p_item
  ) then
    return 'already_reported';
  end if;
  if (select count(*) from sublet_private.reports
      where reporter_id = current_id and created_at > now() - interval '1 day') >= 20 then
    raise exception using errcode = '54000', message = 'You have sent a lot of reports today. Try again tomorrow.';
  end if;

  insert into sublet_private.reports (reporter_id, item_type, item_id, owner_id, reason, details)
  values (current_id, p_type, p_item, owner, p_reason, btrim(coalesce(p_details, '')));
  return 'reported';
end;
$$;


-- ============================================================
-- Grants
-- ============================================================

revoke all on function
  public.my_profile_details(),
  public.save_profile_details(jsonb),
  public.set_profile_photo(text),
  public.find_roommate_cards(text, text, text, integer, boolean, integer, integer),
  public.roommate_profile_card(uuid),
  public.set_flatmate_wanted(uuid, boolean),
  public.housing_extras(uuid[]),
  public.report_item(text, uuid, text, text)
from public, anon, authenticated;

grant execute on function
  public.my_profile_details(),
  public.save_profile_details(jsonb),
  public.set_profile_photo(text),
  public.find_roommate_cards(text, text, text, integer, boolean, integer, integer),
  public.roommate_profile_card(uuid),
  public.set_flatmate_wanted(uuid, boolean),
  public.housing_extras(uuid[]),
  public.report_item(text, uuid, text, text)
to authenticated;


notify pgrst, 'reload schema';

commit;
