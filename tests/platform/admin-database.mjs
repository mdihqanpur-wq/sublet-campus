// Checks for migration 007: admin functions, the append-only log and the verified badge.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const db = new PGlite();
const uid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const photo = n => `${uid(n)}/33333333-3333-4333-8333-${String(n).padStart(12, '0')}.jpg`;
const listingId = '11111111-1111-4111-8111-111111111111';
const ADMIN = 9;
let count = 0;

async function check(name, action) {
  await action();
  console.log('PASS ' + name);
  count++;
}

async function asUser(n, sql, args = [], role = 'authenticated') {
  await db.exec('begin');
  try {
    await db.exec(`set local role ${role}`);
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [n ? uid(n) : '']);
    const result = await db.query(sql, args);
    await db.exec('commit');
    return result.rows;
  } catch (error) {
    await db.exec('rollback');
    throw error;
  }
}

async function call(n, name, args = [], placeholders = '', role = 'authenticated') {
  const rows = await asUser(n, `select public.${name}(${placeholders}) as value`, args, role);
  return rows[0].value;
}

const preferences = {
  budget_min: 80000, budget_max: 150000, move_in_date: '2026-11-10', stay_months: 6,
  preferred_area: 'Bostandyk', housing_type: 'shared', sleep_schedule: 'early',
  cleanliness: 'very_tidy', home_environment: 'quiet', smoking: 'non_smoker', guests: 'rarely', pets: 'no_pets'
};

async function publishRoommate(n) {
  const rows = await asUser(n, 'select updated_at from public.student_profiles where user_id = auth.uid()');
  const profile = { display_name: 'Student ' + n, major: 'Economics', year_of_study: 2, bio: 'I like a quiet home and tidy shared spaces.' };
  return call(n, 'save_roommate_profile', [profile, preferences, true, rows[0].updated_at], '$1,$2,$3,$4');
}

async function addPhoto(n, which = n) {
  await asUser(n, 'insert into storage.objects (bucket_id, name) values ($1, $2)', ['profile-photos', photo(which)]);
  await call(n, 'set_profile_photo', [photo(which)], '$1');
}

await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls; create role supabase_auth_admin;
  create schema auth; grant usage on schema auth to authenticated, anon;
  create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, banned_until timestamptz,
                          is_anonymous boolean default false, last_sign_in_at timestamptz);
  create table auth.sessions(id uuid primary key default gen_random_uuid(), user_id uuid not null);
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;
  create schema storage; grant usage on schema storage to authenticated, anon;
  create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects(id uuid default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  grant select, insert, update, delete on storage.objects to authenticated, anon;
`);
for (const file of ['001_student_accounts.sql', '004_roommate_matching.sql', '005_real_housing.sql', '006_profile_photos_and_details.sql']) {
  await db.exec(await readFile(new URL('../../supabase/migrations/' + file, import.meta.url), 'utf8'));
}

for (const n of [1, 2, 3, ADMIN]) {
  await db.query('insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())', [uid(n), `student${n}@almau.edu.kz`]);
  await call(n, 'initialize_student_account');
  await db.query("update public.student_profiles set first_name = 'First', last_name = 'Last', display_name = $1 where user_id = $2", ['Student ' + n, uid(n)]);
}
await publishRoommate(1);
await publishRoommate(2);

const roomPhoto = `${uid(1)}/${listingId}/22222222-2222-4222-8222-222222222222.jpg`;
const draft = await call(1, 'save_housing', [listingId, {}, null], '$1,$2,$3');
await db.query('insert into storage.objects (bucket_id, name) values ($1, $2)', ['housing-photos', roomPhoto]);
await call(1, 'save_housing', [listingId, {
  title: 'Private room near AlmaU', description: 'A furnished private room with a shared kitchen and a desk.',
  area: 'Bostandyk, Almaty', university: 'AlmaU', housing_type: 'Private room', price: 90000,
  available_from: '2026-01-01', photos: [roomPhoto], rights_confirmed: true, status: 'published'
}, draft.revision], '$1,$2,$3');

const before = await db.query(`
  select (select count(*) from public.student_profiles)::int as profiles,
         (select count(*) from sublet_private.housing_listings)::int as listings,
         (select string_agg(to_jsonb(p)::text, '|' order by user_id) from public.student_profiles p) as profile_rows`);
await db.exec(await readFile(new URL('../../supabase/migrations/007_admin_and_verification.sql', import.meta.url), 'utf8'));

await check('007 leaves existing rows unchanged', async () => {
  const after = await db.query(`
    select (select count(*) from public.student_profiles)::int as profiles,
           (select count(*) from sublet_private.housing_listings)::int as listings,
           (select string_agg(to_jsonb(p)::text, '|' order by user_id) from public.student_profiles p) as profile_rows`);
  assert.deepEqual(after.rows[0], before.rows[0]);
});

// The admin is added the same way as in production: one row, by hand.
await db.query('insert into sublet_private.admins (user_id) values ($1)', [uid(ADMIN)]);

const adminCalls = [
  ['admin_overview', [], ''],
  ['admin_users', ['', 'all', 50, 0], '$1,$2,$3,$4'],
  ['admin_user_detail', [uid(1)], '$1'],
  ['admin_hide_profile', [uid(1), 'test reason'], '$1,$2'],
  ['admin_clear_photo', [uid(1), 'test reason'], '$1,$2'],
  ['admin_set_verified', [uid(2), true, 'test reason'], '$1,$2,$3'],
  ['admin_verification_queue', [], ''],
  ['admin_review_verification', [uid(1), true, 'test reason'], '$1,$2,$3'],
  ['admin_listings', ['', 'all', 50, 0], '$1,$2,$3,$4'],
  ['admin_listing_action', [listingId, 'unpublish', 'test reason', null], '$1,$2,$3,$4'],
  ['admin_reports', ['open', 50, 0], '$1,$2,$3'],
  ['admin_resolve_report', ['44444444-4444-4444-8444-444444444444', 'dismiss', 'test reason'], '$1,$2,$3'],
  ['admin_report_owner', ['44444444-4444-4444-8444-444444444444'], '$1'],
  ['admin_log_search', ['', 100, 0], '$1,$2,$3'],
  ['admin_prepare_account_action', [uid(1), 'ban', 'test reason', null, null], '$1,$2,$3,$4,$5'],
  ['admin_note_failure', [uid(1), 'ban', 'note'], '$1,$2,$3']
];

await check('a normal student is refused by every admin function', async () => {
  for (const [name, args, placeholders] of adminCalls) {
    await assert.rejects(call(2, name, args, placeholders), /Admins only/, name);
  }
  for (const [name, args, placeholders] of adminCalls) {
    const blank = args.map(value => value === 'test reason' ? '' : value);
    await assert.rejects(call(2, name, blank, placeholders), /Admins only/, name + ' with no reason');
  }
  assert.equal((await call(2, 'admin_whoami')).is_admin, false);
  const logRows = await db.query("select count(*)::int as total from sublet_private.admin_log where action <> 'admin_added'");
  assert.equal(logRows.rows[0].total, 0);
});

await check('signed-out visitors cannot call admin functions at all', async () => {
  await assert.rejects(call(null, 'admin_overview', [], '', 'anon'), /permission denied/);
});

await check('students cannot read or write the admin tables directly', async () => {
  for (const table of ['admins', 'admin_log', 'verifications', 'student_notices']) {
    await assert.rejects(asUser(2, `select * from sublet_private.${table}`), /permission denied/, table);
  }
  await assert.rejects(asUser(2, 'insert into sublet_private.admins (user_id) values (auth.uid())'), /permission denied/);
});

await check('the admin sees the overview, can search users and open a full record', async () => {
  assert.equal((await call(ADMIN, 'admin_whoami')).is_admin, true);
  const overview = await call(ADMIN, 'admin_overview');
  assert.equal(overview.students, 4);
  assert.equal(overview.published_profiles, 2);
  assert.equal(overview.published_listings, 1);
  const found = await call(ADMIN, 'admin_users', ['student2@', 'all', 50, 0], '$1,$2,$3,$4');
  assert.equal(found.length, 1);
  const detail = await call(ADMIN, 'admin_user_detail', [uid(1)], '$1');
  assert.equal(detail.listings.length, 1);
  assert.equal(detail.email, 'student1@almau.edu.kz');
});

await check('the badge cannot be set from a student\'s own client', async () => {
  await assert.rejects(asUser(2, "insert into sublet_private.verifications (user_id, status) values (auth.uid(), 'verified')"), /permission denied/);
  await assert.rejects(call(2, 'admin_set_verified', [uid(2), true, 'myself'], '$1,$2,$3'), /Admins only/);
  await assert.rejects(call(2, 'request_verification'), /Complete your account, photo/);
  await addPhoto(2);
  assert.equal(await call(2, 'request_verification'), 'pending');
  assert.equal((await call(2, 'my_verification')).status, 'pending');
  assert.deepEqual(await call(1, 'verified_students', [[uid(2)]], '$1'), []);
});

await check('the admin approves from the queue and the badge shows to others', async () => {
  const queue = await call(ADMIN, 'admin_verification_queue');
  assert.equal(queue.length, 1);
  assert.equal(queue[0].photo_path, photo(2));
  assert.equal(await call(ADMIN, 'admin_review_verification', [uid(2), true, ''], '$1,$2,$3'), 'verified');
  assert.deepEqual(await call(1, 'verified_students', [[uid(1), uid(2)]], '$1'), [uid(2)]);
});

await check('a rejection needs a reason the student sees, and they can reapply', async () => {
  await addPhoto(1);
  await call(1, 'request_verification');
  await assert.rejects(call(ADMIN, 'admin_review_verification', [uid(1), false, ''], '$1,$2,$3'), /Type a reason/);
  await call(ADMIN, 'admin_review_verification', [uid(1), false, 'Photo does not show your face'], '$1,$2,$3');
  const mine = await call(1, 'my_verification');
  assert.equal(mine.status, 'rejected');
  assert.equal(mine.reject_reason, 'Photo does not show your face');
  assert.equal(await call(1, 'request_verification'), 'pending');
});

await check('a new photo or display name pauses the badge and requeues it', async () => {
  const newPath = `${uid(2)}/55555555-5555-4555-8555-555555555555.jpg`;
  await asUser(2, 'insert into storage.objects (bucket_id, name) values ($1, $2)', ['profile-photos', newPath]);
  await call(2, 'set_profile_photo', [newPath], '$1');
  let mine = await call(2, 'my_verification');
  assert.equal(mine.status, 'paused');
  assert.equal(mine.pause_reason, 'Profile photo changed');
  assert.deepEqual(await call(1, 'verified_students', [[uid(2)]], '$1'), []);
  assert.ok((await call(ADMIN, 'admin_verification_queue')).some(row => row.user_id === uid(2)));
  await call(ADMIN, 'admin_review_verification', [uid(2), true, ''], '$1,$2,$3');
  await asUser(2, "update public.student_profiles set display_name = 'New name' where user_id = auth.uid()");
  mine = await call(2, 'my_verification');
  assert.equal(mine.status, 'paused');
  assert.equal(mine.pause_reason, 'Display name changed');
});

await check('admin_log rows cannot be changed or deleted, by admins or the table owner', async () => {
  const rows = await db.query('select count(*)::int as total from sublet_private.admin_log');
  assert.ok(rows.rows[0].total >= 3);
  await assert.rejects(asUser(ADMIN, "update sublet_private.admin_log set reason = 'edited'"), /permission denied/);
  await assert.rejects(asUser(ADMIN, 'delete from sublet_private.admin_log'), /permission denied/);
  await assert.rejects(db.query("update sublet_private.admin_log set reason = 'edited'"), /cannot be changed/);
  await assert.rejects(db.query('delete from sublet_private.admin_log'), /cannot be changed/);
  await assert.rejects(db.query('truncate sublet_private.admin_log'), /cannot be changed/);
  const after = await db.query('select count(*)::int as total from sublet_private.admin_log');
  assert.equal(after.rows[0].total, rows.rows[0].total);
});

await check('listing actions need a reason, notify the owner and are logged', async () => {
  await assert.rejects(call(ADMIN, 'admin_listing_action', [listingId, 'unpublish', '', null], '$1,$2,$3,$4'), /Type a reason/);
  const result = await call(ADMIN, 'admin_listing_action', [listingId, 'remove_photo', 'Copied from another site', roomPhoto], '$1,$2,$3,$4');
  assert.equal(result.status, 'paused');
  assert.deepEqual(result.photos, []);
  const notices = await call(1, 'my_notices');
  assert.match(notices[0].message, /Copied from another site/);
  const log = await call(ADMIN, 'admin_log_search', ['listing_remove_photo', 100, 0], '$1,$2,$3');
  assert.equal(log.length, 1);
});

await check('reports: newest first, resolved with a status, hide pauses the item', async () => {
  await db.query("update sublet_private.housing_listings set status = 'published', photos = $1 where id = $2", [[roomPhoto], listingId]);
  await call(2, 'report_item', ['listing', listingId, 'scam'], '$1,$2,$3');
  await call(3, 'report_item', ['profile', uid(1), 'offensive'], '$1,$2,$3');
  const open = await call(ADMIN, 'admin_reports', ['open', 50, 0], '$1,$2,$3');
  assert.equal(open.length, 2);
  assert.equal(open[0].item_type, 'profile');
  const listingReport = open.find(report => report.item_type === 'listing');
  assert.equal(await call(ADMIN, 'admin_resolve_report', [listingReport.id, 'hide', 'Confirmed scam'], '$1,$2,$3'), uid(1));
  const status = await db.query('select status from sublet_private.housing_listings where id = $1', [listingId]);
  assert.equal(status.rows[0].status, 'paused');
  const resolved = await call(ADMIN, 'admin_reports', ['resolved', 50, 0], '$1,$2,$3');
  assert.equal(resolved[0].status, 'hidden');
});

await check('account actions check the target, need reasons and end sign-ins', async () => {
  await db.query('insert into auth.sessions (user_id) values ($1), ($1)', [uid(3)]);
  await assert.rejects(call(ADMIN, 'admin_prepare_account_action', [uid(ADMIN), 'ban', 'test reason', null, null], '$1,$2,$3,$4,$5'), /Admins can't be moderated/);
  await assert.rejects(call(ADMIN, 'admin_prepare_account_action', [uid(3), 'ban', '', null, null], '$1,$2,$3,$4,$5'), /Type a reason/);
  await assert.rejects(call(ADMIN, 'admin_prepare_account_action', [uid(3), 'suspend', 'Spam', null, null], '$1,$2,$3,$4,$5'), /end date/);
  await assert.rejects(call(ADMIN, 'admin_prepare_account_action', [uid(3), 'delete', 'Spam', null, 'wrong@almau.edu.kz'], '$1,$2,$3,$4,$5'), /Type the student's email/);
  const result = await call(ADMIN, 'admin_prepare_account_action', [uid(3), 'sign_out', 'Lost phone'], '$1,$2,$3');
  assert.equal(result.email, 'student3@almau.edu.kz');
  const left = await db.query('select count(*)::int as total from auth.sessions where user_id = $1', [uid(3)]);
  assert.equal(left.rows[0].total, 0);
});

await check('suspended and banned students disappear from matches and listings', async () => {
  await db.query("update sublet_private.housing_listings set status = 'published' where id = $1", [listingId]);
  await call(2, 'set_roommate_block', [uid(1), false], '$1,$2');
  assert.equal((await call(2, 'browse_housing')).length, 1);
  assert.equal((await call(2, 'find_roommate_cards')).length, 1);

  // What the backend does after admin_prepare_account_action('suspend').
  await db.query("update auth.users set banned_until = now() + interval '7 days' where id = $1", [uid(1)]);
  assert.equal((await call(2, 'browse_housing')).length, 0);
  assert.equal((await call(2, 'find_roommate_cards')).length, 0);
  assert.equal((await call(ADMIN, 'admin_users', ['', 'suspended', 50, 0], '$1,$2,$3,$4'))[0].user_id, uid(1));
  await assert.rejects(call(1, 'browse_housing'), /active, verified university account/);

  await db.query("update auth.users set banned_until = now() + interval '100 years' where id = $1", [uid(1)]);
  assert.equal((await call(2, 'browse_housing')).length, 0);
  assert.equal((await call(ADMIN, 'admin_users', ['', 'banned', 50, 0], '$1,$2,$3,$4'))[0].user_id, uid(1));

  await db.query('update auth.users set banned_until = null where id = $1', [uid(1)]);
  assert.equal((await call(2, 'browse_housing')).length, 1);
});

await check('a banned admin loses admin access', async () => {
  await db.query("update auth.users set banned_until = now() + interval '1 day' where id = $1", [uid(ADMIN)]);
  await assert.rejects(call(ADMIN, 'admin_overview'), /Admins only/);
  await db.query('update auth.users set banned_until = null where id = $1', [uid(ADMIN)]);
});

console.log(`${count} admin and badge checks passed.`);
await db.close();
