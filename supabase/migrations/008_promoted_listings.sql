-- 008: promoted listings
--
-- A poster can pay 1,500 KZT to keep a published room at the top of
-- Explore for 7 days. Payment is a QR transfer to the team. The
-- poster taps "I've paid", the request waits in the admin Payments tab,
-- and an admin confirms it after seeing the transfer arrive.
--
-- An admin can't confirm a promotion for their own listing; the other
-- admin does it.
--
-- Additive only: one new table and new functions. Needs 005 and 007.

begin;
set local lock_timeout = '5s';


create table sublet_private.housing_promotions (
  id            uuid primary key default gen_random_uuid(),
  listing_id    uuid not null references sublet_private.housing_listings(id) on delete cascade,
  owner_id      uuid not null references sublet_private.student_accounts(user_id) on delete cascade,
  amount        integer not null default 1500 check (amount > 0),
  days          integer not null default 7 check (days between 1 and 60),
  status        text not null default 'pending' check (status in ('pending', 'active', 'rejected')),
  requested_at  timestamptz not null default now(),
  reviewed_at   timestamptz,
  reviewed_by   uuid,
  starts_at     timestamptz,
  ends_at       timestamptz,
  reject_reason text check (char_length(reject_reason) <= 1000)
);

-- One open request per listing at a time.
create unique index housing_promotions_one_pending
  on sublet_private.housing_promotions (listing_id) where status = 'pending';
create index housing_promotions_live on sublet_private.housing_promotions (status, ends_at);
create index housing_promotions_owner on sublet_private.housing_promotions (owner_id, requested_at desc);

alter table sublet_private.housing_promotions enable row level security;
revoke all on sublet_private.housing_promotions from public, anon, authenticated;
grant select on sublet_private.housing_promotions to service_role;


-- ============================================================
-- Student side
-- ============================================================

-- The poster says they've sent the transfer. Returns the current state.
create function public.request_promotion(p_listing uuid)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
  listing sublet_private.housing_listings;
  existing sublet_private.housing_promotions;
begin
  select * into listing from sublet_private.housing_listings where id = p_listing;

  if not found or listing.owner_id <> current_id then
    raise exception using errcode = 'P0001', message = 'Only the poster can promote this listing.';
  end if;
  if listing.status <> 'published' then
    raise exception using errcode = 'P0001', message = 'Publish the listing before promoting it.';
  end if;

  select * into existing
  from sublet_private.housing_promotions
  where listing_id = p_listing
    and (status = 'pending' or (status = 'active' and ends_at > now()))
  order by requested_at desc
  limit 1;

  if found then
    return jsonb_build_object('status', existing.status, 'ends_at', existing.ends_at);
  end if;

  if (select count(*) from sublet_private.housing_promotions
      where owner_id = current_id and requested_at > now() - interval '1 day') >= 10 then
    raise exception using errcode = 'P0001', message = 'Too many promotion requests today. Contact the team.';
  end if;

  insert into sublet_private.housing_promotions (listing_id, owner_id)
  values (p_listing, current_id);

  return jsonb_build_object('status', 'pending', 'ends_at', null);
end;
$$;


-- Rooms promoted right now, for everyone, plus the caller's own
-- latest request per listing so the poster sees "waiting" or "rejected".
create function public.promoted_listings()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  current_id uuid := sublet_private.require_student();
begin
  return jsonb_build_object(
    'active', coalesce((
      select jsonb_agg(jsonb_build_object('listing_id', p.listing_id, 'ends_at', p.ends_at) order by p.starts_at desc)
      from sublet_private.housing_promotions p
      join sublet_private.housing_listings l on l.id = p.listing_id
      where p.status = 'active'
        and p.ends_at > now()
        and l.status = 'published'
        and sublet_private.housing_visible(l.owner_id)
    ), '[]'::jsonb),
    'mine', coalesce((
      select jsonb_agg(jsonb_build_object(
               'listing_id', latest.listing_id, 'status', latest.status,
               'ends_at', latest.ends_at, 'reject_reason', latest.reject_reason))
      from (
        select distinct on (p.listing_id) p.*
        from sublet_private.housing_promotions p
        where p.owner_id = current_id
        order by p.listing_id, p.requested_at desc
      ) latest
    ), '[]'::jsonb)
  );
end;
$$;


-- ============================================================
-- Admin side
-- ============================================================

create function public.admin_promotions(p_status text default 'pending')
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  admin_id uuid := sublet_private.require_admin();
begin
  if p_status not in ('pending', 'active', 'rejected', 'all') then
    raise exception using errcode = '22023', message = 'Unknown promotion status.';
  end if;

  return coalesce((
    select jsonb_agg(row_data order by (row_data->>'requested_at') desc)
    from (
      select jsonb_build_object(
        'id', p.id,
        'listing_id', p.listing_id,
        'title', l.title,
        'price', l.price,
        'owner_id', p.owner_id,
        'owner_name', coalesce(nullif(btrim(sp.display_name), ''), 'Student'),
        'owner_email', u.email,
        'amount', p.amount,
        'days', p.days,
        'status', p.status,
        'requested_at', p.requested_at,
        'reviewed_at', p.reviewed_at,
        'ends_at', p.ends_at,
        'reject_reason', p.reject_reason,
        'own_listing', p.owner_id = admin_id
      ) as row_data
      from sublet_private.housing_promotions p
      join sublet_private.housing_listings l on l.id = p.listing_id
      join auth.users u on u.id = p.owner_id
      left join public.student_profiles sp on sp.user_id = p.owner_id
      where p_status = 'all' or p.status = p_status
      order by p.requested_at desc
      limit 200
    ) rows
  ), '[]'::jsonb);
end;
$$;


create function public.admin_review_promotion(p_promotion uuid, p_approve boolean, p_reason text default '')
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  admin_id uuid := sublet_private.require_admin();
  promotion sublet_private.housing_promotions;
  listing_title text;
  reason text;
begin
  select * into promotion from sublet_private.housing_promotions where id = p_promotion for update;

  if not found or promotion.status <> 'pending' then
    raise exception using errcode = 'P0002', message = 'This payment is no longer waiting for review.';
  end if;
  if promotion.owner_id = admin_id then
    raise exception using errcode = '42501', message = 'Another admin has to confirm payments for your own listing.';
  end if;

  select title into listing_title from sublet_private.housing_listings where id = promotion.listing_id;

  if p_approve then
    update sublet_private.housing_promotions
    set status = 'active', reviewed_at = now(), reviewed_by = admin_id,
        starts_at = now(), ends_at = now() + make_interval(days => promotion.days)
    where id = p_promotion
    returning * into promotion;

    perform sublet_private.notify_student(promotion.owner_id, 'listing_changed',
      'Payment received. "' || coalesce(listing_title, 'Your listing') || '" is promoted until '
      || to_char(promotion.ends_at at time zone 'Asia/Almaty', 'DD Mon YYYY') || '.');
    perform sublet_private.write_log('approve_promotion', promotion.owner_id, promotion.listing_id::text,
      coalesce(btrim(p_reason), ''), jsonb_build_object('amount', promotion.amount, 'days', promotion.days));
  else
    reason := sublet_private.require_reason(p_reason);
    update sublet_private.housing_promotions
    set status = 'rejected', reviewed_at = now(), reviewed_by = admin_id, reject_reason = reason
    where id = p_promotion
    returning * into promotion;

    perform sublet_private.notify_student(promotion.owner_id, 'listing_changed',
      'Your promotion for "' || coalesce(listing_title, 'your listing') || '" was not confirmed. Reason: ' || reason);
    perform sublet_private.write_log('reject_promotion', promotion.owner_id, promotion.listing_id::text, reason);
  end if;

  return jsonb_build_object('status', promotion.status, 'ends_at', promotion.ends_at);
end;
$$;


-- ============================================================
-- Grants
-- ============================================================

revoke all on function public.request_promotion(uuid) from public, anon, authenticated;
revoke all on function public.promoted_listings() from public, anon, authenticated;
revoke all on function public.admin_promotions(text) from public, anon, authenticated;
revoke all on function public.admin_review_promotion(uuid, boolean, text) from public, anon, authenticated;

grant execute on function
  public.request_promotion(uuid),
  public.promoted_listings(),
  public.admin_promotions(text),
  public.admin_review_promotion(uuid, boolean, text)
to authenticated;


notify pgrst, 'reload schema';

commit;
