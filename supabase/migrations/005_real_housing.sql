-- 005: real student housing listings
--
-- Students post their own rooms with their own photos. Explore only shows
-- published, unexpired rooms from active, verified students. Contact goes
-- through an enquiry; emails are shared only after the poster accepts.
--
-- Needs 001-004 applied first. Doesn't touch the old `listing` table or
-- any roommate data.

begin;
set local lock_timeout = '5s';


-- ============================================================
-- Tables
-- ============================================================

create table sublet_private.housing_listings (
  id               uuid primary key,
  owner_id         uuid not null references sublet_private.student_accounts(user_id) on delete cascade,
  title            text not null default '' check (char_length(title) <= 120),
  description      text not null default '' check (char_length(description) <= 3000),
  area             text not null default '' check (char_length(area) <= 160),
  university       text not null default '' check (char_length(university) <= 80),
  housing_type     text not null default 'Shared'
                   check (housing_type in ('Shared', 'Private room', 'Studio', 'Flat', 'Dormitory', 'Other')),
  price            integer not null default 0 check (price between 0 and 100000000),
  deposit          integer not null default 0 check (deposit between 0 and 100000000),
  available_from   date,
  available_until  date,
  latitude         double precision,
  longitude        double precision,
  photos           text[] not null default '{}' check (cardinality(photos) <= 6),
  source_url       text not null default ''
                   check (char_length(source_url) <= 1000
                          and (source_url = '' or source_url ~ '^https://[^[:space:]]+$')),
  terms            text not null default '' check (char_length(terms) <= 1000),
  status           text not null default 'draft'
                   check (status in ('draft', 'published', 'paused', 'taken')),
  rights_confirmed boolean not null default false,
  revision         integer not null default 1,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),

  check (available_until is null or available_from is null or available_until >= available_from),

  -- both coordinates or neither, and inside Almaty
  check (
    (latitude is null and longitude is null)
    or (latitude is not null and longitude is not null
        and latitude between 43.0 and 43.5
        and longitude between 76.6 and 77.2)
  ),

  -- a published room has to be complete
  check (
    status <> 'published'
    or (char_length(btrim(title)) >= 5
        and char_length(btrim(description)) >= 30
        and char_length(btrim(area)) >= 3
        and char_length(btrim(university)) >= 2
        and price > 0
        and available_from is not null
        and cardinality(photos) >= 1
        and rights_confirmed)
  )
);

create index housing_live  on sublet_private.housing_listings (status, created_at desc);
create index housing_owner on sublet_private.housing_listings (owner_id);

alter table sublet_private.housing_listings enable row level security;
revoke all on sublet_private.housing_listings from public, anon, authenticated;


create table sublet_private.housing_enquiries (
  id         uuid primary key default gen_random_uuid(),
  listing_id uuid not null references sublet_private.housing_listings(id) on delete cascade,
  sender_id  uuid not null references sublet_private.student_accounts(user_id) on delete cascade,
  status     text not null default 'pending'
             check (status in ('pending', 'accepted', 'declined', 'cancelled')),
  created_at timestamptz not null default now(),
  unique (listing_id, sender_id)
);

alter table sublet_private.housing_enquiries enable row level security;
revoke all on sublet_private.housing_enquiries from public, anon, authenticated;


-- ============================================================
-- Visibility
-- ============================================================

-- Can the signed-in student see things owned by p_owner?
-- Owner must be an active, confirmed university account, not banned,
-- and neither side may have blocked the other (reuses roommate blocks).
create function sublet_private.housing_visible(p_owner uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select sublet_private.has_student_access()
    and exists (
      select 1
      from sublet_private.student_accounts a
      join auth.users u on u.id = a.user_id
      join sublet_private.university_domains d on d.domain = lower(split_part(u.email, '@', 2))
      where a.user_id = p_owner
        and a.status = 'active'
        and u.email_confirmed_at is not null
        and not coalesce(u.is_anonymous, false)
        and (u.banned_until is null or u.banned_until <= now())
    )
    and not exists (
      select 1
      from sublet_private.roommate_blocks b
      where (b.blocker_id = auth.uid() and b.blocked_id = p_owner)
         or (b.blocker_id = p_owner and b.blocked_id = auth.uid())
    );
$$;

revoke all on function sublet_private.housing_visible(uuid) from public, anon, authenticated;


-- ============================================================
-- Browse
-- ============================================================

-- p_mine = true  -> every listing I own, any status
-- p_mine = false -> published, unexpired rooms from visible students
create function public.browse_housing(
  p_mine   boolean default false,
  p_limit  integer default 60,
  p_offset integer default 0
)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
  result jsonb;
begin
  if p_mine is null or p_limit is null or p_offset is null
     or p_limit not between 1 and 100
     or p_offset not between 0 and 100000 then
    raise exception 'Invalid page.';
  end if;

  select coalesce(
           jsonb_agg(to_jsonb(page_rows) order by page_rows.created_at desc, page_rows.id),
           '[]'::jsonb)
    into result
  from (
    select l.*,
           coalesce(nullif(btrim(p.display_name), ''), 'Student') as owner_name,
           d.university as owner_university
    from sublet_private.housing_listings l
    join public.student_profiles p on p.user_id = l.owner_id
    join auth.users u on u.id = l.owner_id
    join sublet_private.university_domains d on d.domain = lower(split_part(u.email, '@', 2))
    where case
            when p_mine then l.owner_id = current_id
            else l.status = 'published'
                 and (l.available_until is null or l.available_until >= current_date)
                 and sublet_private.housing_visible(l.owner_id)
          end
    order by l.created_at desc, l.id
    limit p_limit offset p_offset
  ) page_rows;

  return result;
end;
$$;


-- ============================================================
-- Create / update
-- ============================================================

-- Creates the listing on first call (p_revision null), then updates it.
-- p_revision must match the stored one, so an old tab can't overwrite
-- a newer edit. Only whitelisted fields are accepted; owner_id never is.
create function public.save_housing(p_id uuid, p_data jsonb, p_revision integer default null)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
  listing sublet_private.housing_listings;
  photo text;
begin
  if p_id is null or p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'Invalid listing.';
  end if;

  if exists (
    select 1 from jsonb_object_keys(p_data) k
    where k not in ('title', 'description', 'area', 'university', 'housing_type',
                    'price', 'deposit', 'available_from', 'available_until',
                    'latitude', 'longitude', 'photos', 'source_url', 'terms',
                    'status', 'rights_confirmed')
  ) then
    raise exception 'Unknown listing field.';
  end if;

  -- serialise saves per student so the 20-listing limit can't be raced
  perform 1 from sublet_private.student_accounts where user_id = current_id for update;

  select * into listing from sublet_private.housing_listings where id = p_id for update;

  if found then
    if listing.owner_id <> current_id then
      raise exception using errcode = '42501', message = 'This listing belongs to another student.';
    end if;
    if p_revision is null or listing.revision <> p_revision then
      raise exception 'This listing changed in another tab. Reload it before saving.';
    end if;
  else
    if p_revision is not null then
      raise exception 'This listing is no longer available.';
    end if;
    if (select count(*) from sublet_private.housing_listings where owner_id = current_id) >= 20 then
      raise exception 'The account listing limit is 20.';
    end if;
    insert into sublet_private.housing_listings (id, owner_id)
    values (p_id, current_id)
    returning * into listing;
  end if;

  listing := jsonb_populate_record(listing, p_data);

  if listing.photos is null then
    raise exception 'Choose room photos.';
  end if;

  -- every photo must sit under <me>/<this listing>/ and really exist in storage
  foreach photo in array listing.photos loop
    if photo is null
       or photo !~ ('^' || current_id::text || '/' || p_id::text || '/[a-f0-9-]+[.]jpg$')
       or not exists (
         select 1 from storage.objects o
         where o.bucket_id = 'housing-photos' and o.name = photo
       ) then
      raise exception 'A photo is missing or belongs to another listing.';
    end if;
  end loop;

  if listing.status = 'published' then
    if listing.available_until < current_date then
      raise exception 'Choose an availability end date that has not passed.';
    end if;
    if not exists (
      select 1 from public.student_profiles
      where user_id = current_id and char_length(btrim(display_name)) > 0
    ) then
      raise exception 'Add your display name in My Account before publishing.';
    end if;
  end if;

  update sublet_private.housing_listings
  set title            = btrim(listing.title),
      description      = btrim(listing.description),
      area             = btrim(listing.area),
      university       = btrim(listing.university),
      housing_type     = listing.housing_type,
      price            = listing.price,
      deposit          = listing.deposit,
      available_from   = listing.available_from,
      available_until  = listing.available_until,
      latitude         = listing.latitude,
      longitude        = listing.longitude,
      photos           = listing.photos,
      source_url       = listing.source_url,
      terms            = listing.terms,
      status           = listing.status,
      rights_confirmed = listing.rights_confirmed,
      revision         = revision + 1,
      updated_at       = now()
  where id = p_id
  returning * into listing;

  return to_jsonb(listing);
end;
$$;


-- ============================================================
-- Enquiries
-- ============================================================

create function public.request_housing(p_listing uuid)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
  listing sublet_private.housing_listings;
  result uuid;
begin
  perform 1 from sublet_private.student_accounts where user_id = current_id for update;

  select * into listing from sublet_private.housing_listings where id = p_listing for share;

  if not found
     or listing.owner_id = current_id
     or listing.status <> 'published'
     or listing.available_until < current_date
     or not sublet_private.housing_visible(listing.owner_id) then
    raise exception 'This room is not available for a request.';
  end if;

  if not exists (
    select 1 from public.student_profiles
    where user_id = current_id and char_length(btrim(display_name)) > 0
  ) then
    raise exception 'Add your display name in My Account before requesting a room.';
  end if;

  -- asking twice just returns the first request
  select id into result
  from sublet_private.housing_enquiries
  where listing_id = p_listing and sender_id = current_id;

  if result is not null then
    return result;
  end if;

  if (
    select count(*) from sublet_private.housing_enquiries
    where sender_id = current_id and created_at > now() - interval '1 day'
  ) >= 20 then
    raise exception 'You have reached today’s request limit.';
  end if;

  insert into sublet_private.housing_enquiries (listing_id, sender_id)
  values (p_listing, current_id)
  returning id into result;

  return result;
end;
$$;


-- Poster: accept / decline a pending request.
-- Sender: cancel a pending request.
-- Either side: cancel an accepted one (ends the email sharing).
create function public.respond_housing(p_request uuid, p_action text)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
  request sublet_private.housing_enquiries;
  owner uuid;
  next_status text;
begin
  select * into request from sublet_private.housing_enquiries where id = p_request for update;
  select owner_id into owner from sublet_private.housing_listings where id = request.listing_id;

  if owner is null or current_id not in (owner, request.sender_id) then
    raise exception 'This request is not available.';
  end if;

  if p_action in ('accept', 'decline') and current_id = owner and request.status = 'pending' then
    if not sublet_private.housing_visible(request.sender_id) then
      raise exception 'This student is not available.';
    end if;
    next_status := case p_action when 'accept' then 'accepted' else 'declined' end;

  elsif p_action = 'cancel'
        and ((current_id = request.sender_id and request.status = 'pending')
             or request.status = 'accepted') then
    next_status := 'cancelled';

  else
    raise exception 'This request changed. Refresh your requests.';
  end if;

  update sublet_private.housing_enquiries set status = next_status where id = p_request;
  return next_status;
end;
$$;


-- My incoming and outgoing enquiries. contact_email is filled only
-- while the enquiry is accepted.
create function public.my_housing_requests()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
  result jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(page_rows) order by page_rows.created_at desc), '[]'::jsonb)
    into result
  from (
    select e.id,
           e.listing_id,
           l.title,
           e.status,
           e.created_at,
           (l.owner_id = current_id) as incoming,
           p.display_name as other_name,
           case when e.status = 'accepted' then u.email else null end as contact_email
    from sublet_private.housing_enquiries e
    join sublet_private.housing_listings l on l.id = e.listing_id
    join public.student_profiles p
      on p.user_id = case when l.owner_id = current_id then e.sender_id else l.owner_id end
    join auth.users u on u.id = p.user_id
    where current_id in (e.sender_id, l.owner_id)
      and sublet_private.housing_visible(p.user_id)
    order by e.created_at desc
    limit 200
  ) page_rows;

  return result;
end;
$$;


-- ============================================================
-- Grants: signed-in students only, through these functions
-- ============================================================

revoke all on function public.browse_housing(boolean, integer, integer) from public, anon, authenticated;
revoke all on function public.save_housing(uuid, jsonb, integer)        from public, anon, authenticated;
revoke all on function public.request_housing(uuid)                     from public, anon, authenticated;
revoke all on function public.respond_housing(uuid, text)               from public, anon, authenticated;
revoke all on function public.my_housing_requests()                     from public, anon, authenticated;

grant execute on function
  public.browse_housing(boolean, integer, integer),
  public.save_housing(uuid, jsonb, integer),
  public.request_housing(uuid),
  public.respond_housing(uuid, text),
  public.my_housing_requests()
to authenticated;


-- ============================================================
-- Photo storage
-- ============================================================
-- Private bucket. Paths look like <owner id>/<listing id>/<photo id>.jpg
-- The browser re-encodes everything to JPEG before upload.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('housing-photos', 'housing-photos', false, 8388608, array['image/jpeg']);


-- Owner can always see their own photos (drafts included).
-- Everyone else only sees photos attached to a live, visible listing.
create function sublet_private.can_read_housing_photo(p_name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select sublet_private.has_student_access()
    and exists (
      select 1
      from sublet_private.housing_listings l
      where (split_part(p_name, '/', 1) = auth.uid()::text
             and split_part(p_name, '/', 2) = l.id::text
             and l.owner_id = auth.uid())
         or (p_name = any (l.photos)
             and l.status = 'published'
             and (l.available_until is null or l.available_until >= current_date)
             and sublet_private.housing_visible(l.owner_id))
    );
$$;

revoke all on function sublet_private.can_read_housing_photo(text) from public, anon, authenticated;
grant execute on function sublet_private.can_read_housing_photo(text) to anon, authenticated;


-- Upload only into your own folder, under a listing you own,
-- and at most 200 stored photos per account.
create function sublet_private.can_upload_housing_photo(p_name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select sublet_private.has_student_access()
    and p_name ~ ('^' || auth.uid()::text || '/[a-f0-9-]{36}/[a-f0-9-]{36}[.]jpg$')
    and exists (
      select 1 from sublet_private.housing_listings l
      where l.owner_id = auth.uid()
        and l.id::text = split_part(p_name, '/', 2)
    )
    and (
      select count(*) from storage.objects o
      where o.bucket_id = 'housing-photos'
        and split_part(o.name, '/', 1) = auth.uid()::text
    ) < 200;
$$;

revoke all on function sublet_private.can_upload_housing_photo(text) from public, anon, authenticated;
grant execute on function sublet_private.can_upload_housing_photo(text) to anon, authenticated;


-- Delete only your own photos, and only once no listing uses them.
create function sublet_private.can_remove_housing_photo(p_name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select sublet_private.has_student_access()
    and split_part(p_name, '/', 1) = auth.uid()::text
    and not exists (
      select 1 from sublet_private.housing_listings l
      where p_name = any (l.photos)
    );
$$;

revoke all on function sublet_private.can_remove_housing_photo(text) from public, anon, authenticated;
grant execute on function sublet_private.can_remove_housing_photo(text) to anon, authenticated;


create policy housing_photos_read on storage.objects
  for select to authenticated
  using (bucket_id = 'housing-photos' and sublet_private.can_read_housing_photo(name));

create policy housing_photos_upload on storage.objects
  for insert to authenticated
  with check (bucket_id = 'housing-photos' and sublet_private.can_upload_housing_photo(name));

create policy housing_photos_remove on storage.objects
  for delete to authenticated
  using (bucket_id = 'housing-photos' and sublet_private.can_remove_housing_photo(name));


-- Restrictive guards: even if some other permissive policy on
-- storage.objects exists, it can't open this bucket up.
-- Photos are never updated in place; a new photo gets a new path.
create policy housing_photos_read_guard on storage.objects
  as restrictive for select to anon, authenticated
  using (bucket_id <> 'housing-photos' or sublet_private.can_read_housing_photo(name));

create policy housing_photos_insert_guard on storage.objects
  as restrictive for insert to anon, authenticated
  with check (bucket_id <> 'housing-photos' or sublet_private.can_upload_housing_photo(name));

create policy housing_photos_update_guard on storage.objects
  as restrictive for update to anon, authenticated
  using (bucket_id <> 'housing-photos')
  with check (bucket_id <> 'housing-photos');

create policy housing_photos_delete_guard on storage.objects
  as restrictive for delete to anon, authenticated
  using (bucket_id <> 'housing-photos' or sublet_private.can_remove_housing_photo(name));


notify pgrst, 'reload schema';

commit;
