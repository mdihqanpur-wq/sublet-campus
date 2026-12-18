// Checks for migration 006: profile photos and details, reports, flatmate flag.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const db = new PGlite();
const uid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const photoId = n => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;
const photoPath = (owner, n) => `${uid(owner)}/${photoId(n)}.jpg`;
const listingId = '11111111-1111-4111-8111-111111111111';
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

async function migrate(file) {
  await db.exec(await readFile(new URL('../../supabase/migrations/' + file, import.meta.url), 'utf8'));
}

// Every row in every table we own, as text, in a stable order.
async function snapshot() {
  const tables = (await db.query(`
    select table_schema || '.' || table_name as name
    from information_schema.tables
    where table_schema in ('public', 'sublet_private', 'auth', 'storage') and table_type = 'BASE TABLE'
    order by 1`)).rows.map(row => row.name);
  const result = {};
  for (const table of tables) {
    const rows = await db.query(`select to_jsonb(t)::text as row from ${table} t order by 1`);
    result[table] = rows.rows.map(row => row.row);
  }
  return result;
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

await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls; create role supabase_auth_admin;
  create schema auth; grant usage on schema auth to authenticated, anon;
  create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, banned_until timestamptz, is_anonymous boolean default false);
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;
  create schema storage; grant usage on schema storage to authenticated, anon;
  create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects(id uuid default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  grant select, insert, update, delete on storage.objects to authenticated, anon;
`);
for (const file of ['001_student_accounts.sql', '004_roommate_matching.sql', '005_real_housing.sql']) await migrate(file);

// Existing data from before 006: four students, two roommate profiles, a live listing.
for (let n = 1; n <= 4; n++) {
  await db.query('insert into auth.users values ($1, $2, now(), null, false)', [uid(n), `student${n}@almau.edu.kz`]);
  await call(n, 'initialize_student_account');
  await db.query('update public.student_profiles set display_name = $1 where user_id = $2', ['Student ' + n, uid(n)]);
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

const before = await snapshot();
await migrate('006_profile_photos_and_details.sql');

await check('006 leaves every existing row unchanged', async () => {
  const after = await snapshot();
  for (const [table, rows] of Object.entries(before)) {
    if (table === 'storage.buckets') {
      assert.deepEqual(after[table].filter(row => !row.includes('profile-photos')), rows, table);
    } else {
      assert.deepEqual(after[table], rows, table);
    }
  }
  assert.equal(after['storage.buckets'].length, before['storage.buckets'].length + 1);
});

await check('anonymous callers cannot reach any 006 function', async () => {
  await assert.rejects(call(null, 'my_profile_details', [], '', 'anon'), /permission denied/);
  await assert.rejects(call(null, 'report_item', ['listing', listingId, 'scam'], '$1,$2,$3', 'anon'), /permission denied/);
});

await check('details save only listed fields and respect limits', async () => {
  const saved = await call(2, 'save_profile_details', [{
    languages: ['Kazakh', 'Russian', ' russian ', ''], nationality: ' Kazakh ',
    interests: ['Hiking', 'Chess'], study_habit: 'quiet', cooking: 'often', looking_for: 'Someone tidy.'
  }], '$1');
  assert.deepEqual(saved.languages, ['Kazakh', 'Russian']);
  assert.equal(saved.nationality, 'Kazakh');
  await assert.rejects(call(2, 'save_profile_details', [{ photo_path: photoPath(1, 1) }], '$1'), /Unknown profile field/);
  await assert.rejects(call(2, 'save_profile_details', [{ interests: ['a', 'b', 'c', 'd', 'e', 'f'] }], '$1'), /up to 5/);
  await assert.rejects(call(2, 'save_profile_details', [{ cooking: 'never' }], '$1'), /check constraint/);
});

await check('students upload only into their own photo folder', async () => {
  await asUser(1, 'insert into storage.objects (bucket_id, name) values ($1, $2)', ['profile-photos', photoPath(1, 1)]);
  await assert.rejects(asUser(2, 'insert into storage.objects (bucket_id, name) values ($1, $2)', ['profile-photos', photoPath(1, 2)]), /row-level security/);
  await assert.rejects(asUser(1, 'insert into storage.objects (bucket_id, name) values ($1, $2)', ['profile-photos', `${uid(1)}/notes.png`]), /row-level security/);
  await assert.rejects(call(2, 'set_profile_photo', [photoPath(1, 1)], '$1'), /Upload the photo/);
  assert.equal(await call(1, 'set_profile_photo', [photoPath(1, 1)], '$1'), null);
});

await check('one photo in use, at most two files while swapping', async () => {
  await asUser(1, 'insert into storage.objects (bucket_id, name) values ($1, $2)', ['profile-photos', photoPath(1, 2)]);
  await assert.rejects(asUser(1, 'insert into storage.objects (bucket_id, name) values ($1, $2)', ['profile-photos', photoPath(1, 3)]), /row-level security/);
  assert.equal(await call(1, 'set_profile_photo', [photoPath(1, 2)], '$1'), photoPath(1, 1));
  const removed = await asUser(1, 'delete from storage.objects where name = $1 returning name', [photoPath(1, 1)]);
  assert.equal(removed.length, 1);
});

await check('other students cannot delete or replace a photo they do not own', async () => {
  assert.equal((await asUser(2, 'delete from storage.objects where name = $1 returning name', [photoPath(1, 2)])).length, 0);
  assert.equal((await asUser(2, 'update storage.objects set name = name where name = $1 returning name', [photoPath(1, 2)])).length, 0);
});

const visiblePhotos = n => asUser(n, "select name from storage.objects where bucket_id = 'profile-photos'");

await check('signed-in students see the photo in use, visitors do not', async () => {
  assert.deepEqual((await visiblePhotos(3)).map(row => row.name), [photoPath(1, 2)]);
  assert.equal((await asUser(null, "select name from storage.objects where bucket_id = 'profile-photos'", [], 'anon')).length, 0);
});

await check('blocked students cannot see each other\'s photo', async () => {
  await call(3, 'set_roommate_block', [uid(1), true], '$1,$2');
  assert.equal((await visiblePhotos(3)).length, 0);
  await asUser(3, 'insert into storage.objects (bucket_id, name) values ($1, $2)', ['profile-photos', photoPath(3, 4)]);
  await call(3, 'set_profile_photo', [photoPath(3, 4)], '$1');
  assert.ok(!(await visiblePhotos(1)).some(row => row.name === photoPath(3, 4)));
  assert.ok((await visiblePhotos(2)).some(row => row.name === photoPath(3, 4)));
  await call(3, 'set_roommate_block', [uid(1), false], '$1,$2');
});

await check('a banned or suspended student\'s photo disappears', async () => {
  await db.query("update auth.users set banned_until = now() + interval '7 days' where id = $1", [uid(1)]);
  assert.equal((await visiblePhotos(2)).filter(row => row.name === photoPath(1, 2)).length, 0);
  await db.query('update auth.users set banned_until = null where id = $1', [uid(1)]);
  await db.query("update sublet_private.student_accounts set status = 'suspended' where user_id = $1", [uid(1)]);
  assert.equal((await visiblePhotos(2)).filter(row => row.name === photoPath(1, 2)).length, 0);
  await db.query("update sublet_private.student_accounts set status = 'active' where user_id = $1", [uid(1)]);
});

await check('a removed photo is no longer shown and the file can go', async () => {
  assert.equal(await call(3, 'set_profile_photo', [null], '$1'), photoPath(3, 4));
  assert.ok(!(await visiblePhotos(2)).some(row => row.name === photoPath(3, 4)));
  assert.equal((await asUser(3, 'delete from storage.objects where name = $1 returning name', [photoPath(3, 4)])).length, 1);
});

await check('match cards carry the photo, details and profile date', async () => {
  const cards = await call(2, 'find_roommate_cards');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].photo_path, photoPath(1, 2));
  assert.ok(cards[0].updated_at);
  assert.ok(cards[0].comparison.score >= 0);
  const own = await call(1, 'find_roommate_cards');
  assert.deepEqual(own[0].languages, ['Kazakh', 'Russian']);
  assert.ok(!JSON.stringify(own).includes('@almau'));
});

await check('a single profile opens only for published, unblocked students', async () => {
  assert.equal((await call(2, 'roommate_profile_card', [uid(1)], '$1')).display_name, 'Student 1');
  await assert.rejects(call(3, 'roommate_profile_card', [uid(1)], '$1'), /Publish your roommate profile/);
  await call(2, 'set_roommate_block', [uid(1), true], '$1,$2');
  await assert.rejects(call(2, 'roommate_profile_card', [uid(1)], '$1'), /not available/);
  await call(2, 'set_roommate_block', [uid(1), false], '$1,$2');
});

await check('only the owner can mark a listing as looking for a flatmate', async () => {
  await assert.rejects(call(2, 'set_flatmate_wanted', [listingId, true], '$1,$2'), /another student/);
  await call(1, 'set_flatmate_wanted', [listingId, true], '$1,$2');
  const [extras] = await call(2, 'housing_extras', [[listingId]], '$1');
  assert.equal(extras.flatmate_wanted, true);
  assert.equal(extras.owner_profile, uid(1));
  await call(3, 'set_roommate_block', [uid(1), true], '$1,$2');
  assert.equal((await call(3, 'housing_extras', [[listingId]], '$1')).length, 0);
  await call(3, 'set_roommate_block', [uid(1), false], '$1,$2');
});

await check('one report per student per item, never one\'s own', async () => {
  assert.equal(await call(2, 'report_item', ['listing', listingId, 'scam', 'Asked for a deposit by card.'], '$1,$2,$3,$4'), 'reported');
  assert.equal(await call(2, 'report_item', ['listing', listingId, 'fake_listing'], '$1,$2,$3'), 'already_reported');
  assert.equal(await call(3, 'report_item', ['profile', uid(1), 'offensive'], '$1,$2,$3'), 'reported');
  await assert.rejects(call(1, 'report_item', ['listing', listingId, 'scam'], '$1,$2,$3'), /not available/);
  await assert.rejects(call(2, 'report_item', ['listing', listingId, 'other'], '$1,$2,$3'), /Choose a reason/);
  const stored = await db.query('select count(*)::int as total from sublet_private.reports');
  assert.equal(stored.rows[0].total, 2);
});

await check('students cannot read reports, details or extras directly', async () => {
  for (const table of ['reports', 'profile_details', 'housing_extras']) {
    await assert.rejects(asUser(2, `select * from sublet_private.${table}`), /permission denied/);
  }
});

console.log(`${count} profile and report checks passed.`);
await db.close();
