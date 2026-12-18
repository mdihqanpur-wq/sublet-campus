import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const db = new PGlite();
const uid = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const id = '11111111-1111-4111-8111-111111111111';
const path = `${uid(1)}/${id}/22222222-2222-4222-8222-222222222222.jpg`;
let count = 0;
async function check(name, fn) { await fn(); console.log('PASS ' + name); count++; }
async function storageQuery(n,sql,args=[]) {
  await db.exec('begin');
  try {
    await db.exec('set local role authenticated');
    await db.query("select set_config('request.jwt.claim.sub',$1,true)",[uid(n)]);
    const result=await db.query(sql,args);await db.exec('commit');return result.rows;
  }catch(e){await db.exec('rollback');throw e;}
}
async function call(n, name, args = [], placeholders = '', role = 'authenticated') {
  await db.exec('begin');
  try {
    await db.exec(`set local role ${role}`);
    await db.query("select set_config('request.jwt.claim.sub',$1,true)",[n ? uid(n) : '']);
    const result = await db.query(`select public.${name}(${placeholders}) as value`,args);
    await db.exec('commit');return result.rows[0].value;
  } catch(e) { await db.exec('rollback');throw e; }
}
await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls; create role supabase_auth_admin;
  create schema auth; grant usage on schema auth to authenticated,anon;
  create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,banned_until timestamptz,is_anonymous boolean default false);
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
  create schema storage; grant usage on schema storage to authenticated;
  create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
  create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text);
  alter table storage.objects enable row level security;
  grant select,insert,delete on storage.objects to authenticated;
`);
for(const file of ['001_student_accounts.sql','004_roommate_matching.sql','005_real_housing.sql']) {
  await db.exec(await readFile(new URL('../../supabase/migrations/'+file,import.meta.url),'utf8'));
}
for(let n=1;n<=3;n++) {
  await db.query('insert into auth.users values($1,$2,now(),null,false)',[uid(n),`student${n}@almau.edu.kz`]);
  await call(n,'initialize_student_account');
  await db.query('update public.student_profiles set display_name=$1 where user_id=$2',['Student '+n,uid(n)]);
}
let draft;
await check('anonymous callers cannot read housing',async()=>{
  await assert.rejects(call(null,'browse_housing',[], '', 'anon'),/permission denied/);
});
await check('drafts belong to the signed-in owner',async()=>{
  draft=await call(1,'save_housing',[id,{},null],'$1,$2,$3');
  assert.equal((await call(2,'browse_housing')).length,0);
  assert.equal((await call(1,'browse_housing',[true],'$1')).length,1);
  await assert.rejects(call(2,'save_housing',[id,{title:'Stolen'},draft.revision],'$1,$2,$3'),/another student/);
});
await check('publication requires complete room details and genuine uploaded paths',async()=>{
  await assert.rejects(call(1,'save_housing',[id,{status:'published'},draft.revision],'$1,$2,$3'),/check constraint/);
  await assert.rejects(call(1,'save_housing',[id,{photos:[path]},draft.revision],'$1,$2,$3'),/photo is missing/);
});
await db.query('insert into storage.objects(bucket_id,name) values($1,$2)',['housing-photos',path]);
const data={title:'Private room near AlmaU',description:'A furnished private room with shared kitchen and a desk for studying.',
  area:'Bostandyk, Almaty',university:'AlmaU',housing_type:'Private room',price:90000,deposit:90000,
  available_from:'2026-01-01',available_until:'2099-12-31',photos:[path],rights_confirmed:true,status:'published'};
await check('published rooms expose poster display names without contacts',async()=>{
  draft=await call(1,'save_housing',[id,data,draft.revision],'$1,$2,$3');
  const rooms=await call(2,'browse_housing');assert.equal(rooms.length,1);assert.equal(rooms[0].owner_name,'Student 1');
  assert(!JSON.stringify(rooms).includes('@almau'));
});
await check('photo policies prevent cross-owner uploads and deletion of referenced photos',async()=>{
  assert.equal((await storageQuery(3,'select name from storage.objects')).length,1);
  await assert.rejects(storageQuery(2,'insert into storage.objects(bucket_id,name) values($1,$2)',['housing-photos',path]),/row-level security/);
  assert.equal((await storageQuery(1,'delete from storage.objects where name=$1 returning name',[path])).length,0);
});
await check('concurrent stale edits cannot replace newer listings',async()=>{
  await assert.rejects(call(1,'save_housing',[id,{title:'Stale version'},draft.revision-1],'$1,$2,$3'),/changed in another tab/);
});
await check('photos from another listing and forged ownership are rejected',async()=>{
  await assert.rejects(call(1,'save_housing',[id,{owner_id:uid(2)},draft.revision],'$1,$2,$3'),/Unknown listing field/);
  await assert.rejects(call(1,'save_housing',[id,{photos:[`${uid(2)}/${id}/f.jpg`]},draft.revision],'$1,$2,$3'),/belongs to another listing/);
});
let enquiry;
await check('requesting contact does not reveal either email',async()=>{
  enquiry=await call(2,'request_housing',[id],'$1');
  assert.equal((await call(1,'my_housing_requests'))[0].contact_email,null);
  assert.equal((await call(2,'my_housing_requests'))[0].contact_email,null);
  assert.equal((await call(3,'my_housing_requests')).length,0);
  await assert.rejects(call(3,'respond_housing',[enquiry,'accept'],'$1,$2'),/not available/);
  await assert.rejects(call(2,'respond_housing',[enquiry,'accept'],'$1,$2'),/request changed/);
});
await check('acceptance shares emails only between the two students',async()=>{
  await call(1,'respond_housing',[enquiry,'accept'],'$1,$2');
  assert.equal((await call(2,'my_housing_requests'))[0].contact_email,'student1@almau.edu.kz');
  assert.equal((await call(1,'my_housing_requests'))[0].contact_email,'student2@almau.edu.kz');
  assert.equal((await call(3,'my_housing_requests')).length,0);
});
await check('disconnecting removes contact access',async()=>{
  await call(2,'respond_housing',[enquiry,'cancel'],'$1,$2');
  assert.equal((await call(1,'my_housing_requests'))[0].contact_email,null);
});
await check('blocking hides listings and enquiries',async()=>{
  await db.query('insert into sublet_private.roommate_blocks(blocker_id,blocked_id) values($1,$2)',[uid(1),uid(2)]);
  assert.equal((await call(2,'browse_housing')).length,0);
  assert.equal((await call(2,'my_housing_requests')).length,0);
  await assert.rejects(call(2,'request_housing',[id],'$1'),/not available/);
});
await check('paused rooms disappear from explore',async()=>{
  draft=await call(1,'save_housing',[id,{status:'paused'},draft.revision],'$1,$2,$3');
  assert.equal((await call(3,'browse_housing')).length,0);
  assert.equal((await storageQuery(3,'select name from storage.objects')).length,0);
  assert.equal((await storageQuery(1,'select name from storage.objects')).length,1);
});
await check('signed-in users cannot read private tables directly',async()=>{
  await db.exec('set role authenticated');
  await assert.rejects(db.query('select * from sublet_private.housing_listings'),/permission denied/);
  await db.exec('reset role');
});
console.log(`${count} database checks passed`);
await db.close();
