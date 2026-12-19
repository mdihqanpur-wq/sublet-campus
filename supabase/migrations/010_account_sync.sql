-- 010: keep student accounts in step with Supabase sign-ups
--
-- Until now a student account was created the first time the student
-- opened a page after entering their code. Anyone who confirmed their
-- email but never came back had a Supabase user and no account, so the
-- admin panel showed fewer students than Supabase.
--
-- This migration:
-- 1. creates the account rows (account, profile, contacts, preferences)
--    for every existing confirmed university user that doesn't have them;
-- 2. does the same automatically whenever a user confirms their email;
-- 3. adds admin_signup_counts() so the admin panel can show every
--    Supabase sign-up, including ones that never entered their code.
--
-- Roommate discovery stays off until the student publishes a profile
-- themselves. Nothing is published on anyone's behalf.
--
-- Additive only. Needs 001 and 007.

begin;
set local lock_timeout = '5s';


-- Same checks as initialize_student_account, for a given user.
create function sublet_private.ensure_student_account(p_user uuid)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from auth.users u
    join sublet_private.university_domains d
      on d.domain = lower(split_part(u.email, '@', 2))
    where u.id = p_user
      and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous, false)
      and array_length(string_to_array(u.email, '@'), 1) = 2
  ) then
    return false;
  end if;

  insert into sublet_private.student_accounts (user_id) values (p_user) on conflict (user_id) do nothing;
  insert into public.student_profiles (user_id) values (p_user) on conflict (user_id) do nothing;
  insert into public.student_contacts (user_id) values (p_user) on conflict (user_id) do nothing;
  insert into public.student_preferences (user_id) values (p_user) on conflict (user_id) do nothing;
  return true;
end;
$$;

revoke all on function sublet_private.ensure_student_account(uuid) from public, anon, authenticated;


-- Runs when Supabase Auth creates or confirms a user. A problem here must
-- never block someone from signing in, so errors are swallowed; the page
-- still calls initialize_student_account as before.
create function sublet_private.sync_student_account()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.email_confirmed_at is not null then
    begin
      perform sublet_private.ensure_student_account(new.id);
    exception when others then
      null;
    end;
  end if;
  return new;
end;
$$;

revoke all on function sublet_private.sync_student_account() from public, anon, authenticated;

create trigger sync_student_account_on_insert
  after insert on auth.users
  for each row execute function sublet_private.sync_student_account();

create trigger sync_student_account_on_confirm
  after update of email_confirmed_at on auth.users
  for each row
  when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function sublet_private.sync_student_account();


-- Bring existing users up to date.
select count(*) filter (where sublet_private.ensure_student_account(id)) as accounts_ready
from auth.users;


-- Every Supabase sign-up, split so the numbers add up to the Supabase total.
create function public.admin_signup_counts()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform sublet_private.require_admin();
  return (
    select jsonb_build_object(
      'all_signups', count(*),
      'students', count(*) filter (where a.user_id is not null),
      'unconfirmed', count(*) filter (where a.user_id is null and u.email_confirmed_at is null),
      'other', count(*) filter (where a.user_id is null and u.email_confirmed_at is not null)
    )
    from auth.users u
    left join sublet_private.student_accounts a on a.user_id = u.id
  );
end;
$$;

revoke all on function public.admin_signup_counts() from public, anon, authenticated;
grant execute on function public.admin_signup_counts() to authenticated;


notify pgrst, 'reload schema';

commit;
