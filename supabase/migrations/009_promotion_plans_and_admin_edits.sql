-- 009: promotion lengths and admin edits
--
-- 1. Promotions can run from 7 to 30 days. The price grows with the
--    length: 1,500 KZT for 7 days, then 150 KZT for each extra day
--    (14 days = 2,550, 30 days = 4,950). The server works the price out,
--    so the amount shown to the poster and the amount the admin checks
--    always match.
-- 2. Admins can edit or delete any student listing, and correct the
--    public details on a poster's profile. Every change needs a reason,
--    tells the student and goes to the admin log.
--
-- Additive only: new functions, nothing existing is changed. Needs 007 and 008.

begin;
set local lock_timeout = '5s';


-- ============================================================
-- Promotion lengths
-- ============================================================

create function sublet_private.promotion_price(p_days integer)
returns integer
language sql immutable
set search_path = ''
as $$
  select case when p_days between 7 and 30 then 1500 + (p_days - 7) * 150 end;
$$;

revoke all on function sublet_private.promotion_price(integer) from public, anon, authenticated;


create function public.request_promotion_plan(p_listing uuid, p_days integer)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
  listing sublet_private.housing_listings;
  existing sublet_private.housing_promotions;
  price integer := sublet_private.promotion_price(p_days);
begin
  if price is null then
    raise exception using errcode = 'P0001', message = 'Choose between 7 and 30 days.';
  end if;

  select * into listing from sublet_private.housing_listings where id = p_listing;
  if not found or listing.owner_id <> current_id then
    raise exception using errcode = 'P0001', message = 'Only the poster can promote this listing.';
  end if;
  if listing.status <> 'published' then
    raise exception using errcode = 'P0001', message = 'Publish the listing before promoting it.';
  end if;

  select * into existing
  from sublet_private.housing_promotions
  where listing_id = p_listing and status = 'active' and ends_at > now()
  limit 1;
  if found then
    return jsonb_build_object('status', 'active', 'ends_at', existing.ends_at, 'days', existing.days, 'amount', existing.amount);
  end if;

  -- Still waiting: the poster may have picked a different length, so keep the latest choice.
  select * into existing
  from sublet_private.housing_promotions
  where listing_id = p_listing and status = 'pending'
  for update;
  if found then
    update sublet_private.housing_promotions
    set days = p_days, amount = price, requested_at = now()
    where id = existing.id;
    return jsonb_build_object('status', 'pending', 'days', p_days, 'amount', price);
  end if;

  if (select count(*) from sublet_private.housing_promotions
      where owner_id = current_id and requested_at > now() - interval '1 day') >= 10 then
    raise exception using errcode = 'P0001', message = 'Too many promotion requests today. Contact the team.';
  end if;

  insert into sublet_private.housing_promotions (listing_id, owner_id, days, amount)
  values (p_listing, current_id, p_days, price);

  return jsonb_build_object('status', 'pending', 'days', p_days, 'amount', price);
end;
$$;


-- ============================================================
-- Admin: edit or delete any listing
-- ============================================================

create function public.admin_listing_detail(p_listing uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  admin_id uuid := sublet_private.require_admin();
  listing sublet_private.housing_listings;
begin
  select * into listing from sublet_private.housing_listings where id = p_listing;
  if not found then
    raise exception using errcode = 'P0002', message = 'This listing was not found.';
  end if;
  return to_jsonb(listing);
end;
$$;


create function public.admin_update_listing(p_listing uuid, p_data jsonb, p_reason text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  admin_id uuid := sublet_private.require_admin();
  reason text := sublet_private.require_reason(p_reason);
  listing sublet_private.housing_listings;
  before_title text;
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception using errcode = '22023', message = 'Nothing to change.';
  end if;

  if exists (
    select 1 from jsonb_object_keys(p_data) k
    where k not in ('title', 'description', 'area', 'university', 'housing_type',
                    'price', 'deposit', 'available_from', 'available_until',
                    'latitude', 'longitude', 'terms', 'status')
  ) then
    raise exception using errcode = '22023', message = 'That field cannot be edited here.';
  end if;

  select * into listing from sublet_private.housing_listings where id = p_listing for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'This listing was not found.';
  end if;
  before_title := listing.title;

  listing := jsonb_populate_record(listing, p_data);

  -- The table's own checks still apply, so a published listing has to stay complete.
  update sublet_private.housing_listings
  set title           = btrim(listing.title),
      description     = btrim(listing.description),
      area            = btrim(listing.area),
      university      = btrim(listing.university),
      housing_type    = listing.housing_type,
      price           = listing.price,
      deposit         = listing.deposit,
      available_from  = listing.available_from,
      available_until = listing.available_until,
      latitude        = listing.latitude,
      longitude       = listing.longitude,
      terms           = listing.terms,
      status          = listing.status,
      revision        = revision + 1,
      updated_at      = now()
  where id = p_listing
  returning * into listing;

  perform sublet_private.notify_student(listing.owner_id, 'listing_changed',
    format('The SubletCampus team edited your listing "%s". Reason: %s', left(before_title, 80), reason));
  perform sublet_private.write_log('listing_edit', listing.owner_id, p_listing::text, reason,
    jsonb_build_object('fields', (select jsonb_agg(k) from jsonb_object_keys(p_data) k)));

  return to_jsonb(listing);
end;
$$;


create function public.admin_delete_listing(p_listing uuid, p_reason text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  admin_id uuid := sublet_private.require_admin();
  reason text := sublet_private.require_reason(p_reason);
  listing sublet_private.housing_listings;
begin
  select * into listing from sublet_private.housing_listings where id = p_listing for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'This listing was not found.';
  end if;

  -- Enquiries and promotions for this listing go with it (on delete cascade).
  delete from sublet_private.housing_listings where id = p_listing;

  perform sublet_private.notify_student(listing.owner_id, 'listing_changed',
    format('The SubletCampus team removed your listing "%s". Reason: %s', left(listing.title, 80), reason));
  perform sublet_private.write_log('listing_delete', listing.owner_id, p_listing::text, reason,
    jsonb_build_object('title', listing.title, 'photos', to_jsonb(listing.photos)));

  -- The photo files are returned so the backend can remove them from storage.
  return jsonb_build_object('id', listing.id, 'owner_id', listing.owner_id, 'photos', to_jsonb(listing.photos));
end;
$$;


-- ============================================================
-- Admin: correct a poster's public details
-- ============================================================

create function public.admin_update_profile(p_user uuid, p_data jsonb, p_reason text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  admin_id uuid := sublet_private.require_admin();
  reason text := sublet_private.require_reason(p_reason);
  profile public.student_profiles;
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception using errcode = '22023', message = 'Nothing to change.';
  end if;

  if exists (
    select 1 from jsonb_object_keys(p_data) k
    where k not in ('display_name', 'major', 'year_of_study', 'bio')
  ) then
    raise exception using errcode = '22023', message = 'That field cannot be edited here.';
  end if;

  select * into profile from public.student_profiles where user_id = p_user for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'This student was not found.';
  end if;

  profile := jsonb_populate_record(profile, p_data);

  update public.student_profiles
  set display_name  = btrim(profile.display_name),
      major         = btrim(profile.major),
      year_of_study = profile.year_of_study,
      bio           = btrim(profile.bio),
      updated_at    = now()
  where user_id = p_user
  returning * into profile;

  perform sublet_private.notify_student(p_user, 'warning',
    format('The SubletCampus team updated your profile details. Reason: %s', reason));
  perform sublet_private.write_log('profile_edit', p_user, null, reason,
    jsonb_build_object('fields', (select jsonb_agg(k) from jsonb_object_keys(p_data) k)));

  return jsonb_build_object('user_id', profile.user_id, 'display_name', profile.display_name,
                            'major', profile.major, 'year_of_study', profile.year_of_study, 'bio', profile.bio);
end;
$$;


-- ============================================================
-- Grants
-- ============================================================

revoke all on function public.request_promotion_plan(uuid, integer) from public, anon, authenticated;
revoke all on function public.admin_listing_detail(uuid) from public, anon, authenticated;
revoke all on function public.admin_update_listing(uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.admin_delete_listing(uuid, text) from public, anon, authenticated;
revoke all on function public.admin_update_profile(uuid, jsonb, text) from public, anon, authenticated;

grant execute on function
  public.request_promotion_plan(uuid, integer),
  public.admin_listing_detail(uuid),
  public.admin_update_listing(uuid, jsonb, text),
  public.admin_delete_listing(uuid, text),
  public.admin_update_profile(uuid, jsonb, text)
to authenticated;


notify pgrst, 'reload schema';

commit;
