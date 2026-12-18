'use strict';
// Admin routes with a fake Supabase client: who may call them, what reaches
// the database, and when the service key is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('./app');

const STUDENT = '00000000-0000-4000-8000-000000000003';
const ADMIN = '00000000-0000-4000-8000-000000000009';
const SERVICE_KEY = 'service-key-for-tests';

function fakeSupabase(config = {}) {
  const log = { rpc: [], service: [], storage: [], otp: [], clients: [] };
  const createClient = (url, key, options) => {
    log.clients.push(key);
    if (key === SERVICE_KEY) {
      return {
        auth: { admin: {
          updateUserById: async (id, changes) => { log.service.push({ call: 'update', id, changes }); return config.serviceError ? { error: { message: 'x' } } : { error: null }; },
          deleteUser: async id => { log.service.push({ call: 'delete', id }); return { error: null }; }
        } },
        storage: { from: bucket => ({
          list: async prefix => {
            log.storage.push({ call: 'list', bucket, prefix });
            if (bucket === 'housing-photos' && prefix === STUDENT) return { data: [{ name: 'listing-1', id: null }] };
            if (bucket === 'housing-photos') return { data: [{ name: 'a.jpg', id: 'f1' }] };
            return { data: [{ name: 'face.jpg', id: 'f2' }] };
          },
          remove: async paths => { log.storage.push({ call: 'remove', bucket, paths }); return { error: null }; },
          createSignedUrl: async (path, seconds) => { log.storage.push({ call: 'sign', bucket, path, seconds }); return { data: { signedUrl: `https://files.test/${bucket}/${path}` }, error: null }; }
        }) }
      };
    }
    const token = options?.global?.headers?.Authorization?.replace('Bearer ', '');
    return {
      auth: {
        getUser: async () => token === 'admin-token' || token === 'student-token'
          ? { data: { user: { id: token === 'admin-token' ? ADMIN : STUDENT, email_confirmed_at: '2026-10-01' } }, error: null }
          : { data: { user: null }, error: { message: 'bad token' } },
        signInWithOtp: async request => { log.otp.push(request); return { error: null }; }
      },
      rpc: async (name, args) => {
        log.rpc.push({ name, args, token });
        if (name === 'admin_whoami') return { data: { is_admin: token === 'admin-token', user_id: token === 'admin-token' ? ADMIN : STUDENT }, error: null };
        if (name === 'admin_prepare_account_action') {
          if (config.prepareError) return { data: null, error: { message: config.prepareError } };
          return { data: { email: 'student3@almau.edu.kz', log_id: 1 }, error: null };
        }
        if (name === 'admin_report_owner') return { data: STUDENT, error: null };
        if (name === 'admin_clear_photo') return config.clearError ? { data: null, error: { message: config.clearError } } : { data: `${STUDENT}/old-face.jpg`, error: null };
        if (name === 'admin_listing_action') return { data: { id: args.p_listing, owner_id: STUDENT, status: 'published', photos: [] }, error: null };
        return { data: null, error: null };
      }
    };
  };
  return { createClient, log };
}

async function post(path, { token, body = {}, config, serviceKey = SERVICE_KEY } = {}) {
  const fake = fakeSupabase(config);
  const app = createApp({ createClient: fake.createClient, url: 'https://example.supabase.co', key: 'sb_publishable_test', serviceKey });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/admin${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body)
    });
    const text = await response.text();
    return { status: response.status, body: JSON.parse(text), text, cache: response.headers.get('cache-control'), log: fake.log };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

const routes = ['suspend', 'ban', 'unban', 'sign-out', 'send-code', 'delete'].map(name => `/users/${STUDENT}/${name}`);
routes.push('/reports/44444444-4444-4444-8444-444444444444/suspend', '/photo-urls', `/users/${STUDENT}/remove-photo`,
  '/listings/55555555-5555-4555-8555-555555555555/remove-photo');

test('every admin route refuses a missing or invalid token without touching the database', async () => {
  for (const route of routes) {
    for (const token of [undefined, 'forged-token']) {
      const result = await post(route, { token, body: { reason: 'test' } });
      assert.equal(result.status, 401, route);
      assert.equal(result.log.rpc.filter(call => call.name !== 'admin_whoami').length, 0);
      assert.equal(result.log.service.length, 0);
    }
  }
});

test('a normal student is refused on every admin route and the service key is never used', async () => {
  for (const route of routes) {
    const result = await post(route, { token: 'student-token', body: { reason: 'test', until: new Date(Date.now() + 3 * 864e5).toISOString(), confirm: 'x' } });
    assert.equal(result.status, 403, route);
    assert.equal(result.body.message, 'Admins only.');
    assert.equal(result.log.rpc.some(call => call.name === 'admin_prepare_account_action'), false);
    assert.equal(result.log.service.length, 0);
    assert.equal(result.log.clients.includes(SERVICE_KEY), false);
  }
});

test('suspend logs first with the admin token, then sets a ban that ends on the date', async () => {
  const until = new Date(Date.now() + 7 * 864e5);
  const result = await post(`/users/${STUDENT}/suspend`, { token: 'admin-token', body: { reason: 'Spam messages', until: until.toISOString() } });
  assert.equal(result.status, 200);
  assert.equal(result.cache, 'private, no-store');
  const prepare = result.log.rpc.find(call => call.name === 'admin_prepare_account_action');
  assert.equal(prepare.token, 'admin-token');
  assert.equal(prepare.args.p_action, 'suspend');
  assert.equal(prepare.args.p_reason, 'Spam messages');
  const update = result.log.service[0];
  assert.match(update.changes.ban_duration, /^16[89]h$/);
  assert(!result.text.includes(SERVICE_KEY));
});

test('ban, unban and delete use the service key only after the database accepts', async () => {
  const ban = await post(`/users/${STUDENT}/ban`, { token: 'admin-token', body: { reason: 'Scam' } });
  assert.equal(ban.log.service[0].changes.ban_duration, '876000h');
  const unban = await post(`/users/${STUDENT}/unban`, { token: 'admin-token', body: { reason: 'Appeal accepted' } });
  assert.equal(unban.log.service[0].changes.ban_duration, 'none');

  const refused = await post(`/users/${STUDENT}/ban`, { token: 'admin-token', body: { reason: '' }, config: { prepareError: 'Type a reason for this action.' } });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.message, 'Type a reason for this action.');
  assert.equal(refused.log.service.length, 0);

  const removed = await post(`/users/${STUDENT}/delete`, { token: 'admin-token', body: { reason: 'Fake account', confirm: 'student3@almau.edu.kz' } });
  assert.equal(removed.status, 200);
  const removals = removed.log.storage.filter(call => call.call === 'remove');
  assert.deepEqual(removals.map(call => call.bucket), ['housing-photos', 'profile-photos']);
  assert.deepEqual(removals[0].paths, [`${STUDENT}/listing-1/a.jpg`]);
  assert.deepEqual(removed.log.service.at(-1), { call: 'delete', id: STUDENT });
});

test('without the service key the routes stop before logging anything', async () => {
  const result = await post(`/users/${STUDENT}/ban`, { token: 'admin-token', body: { reason: 'Scam' }, serviceKey: null });
  assert.equal(result.status, 503);
  assert.equal(result.log.rpc.some(call => call.name === 'admin_prepare_account_action'), false);
});

test('a failed Auth change is noted in the log and reported', async () => {
  const result = await post(`/users/${STUDENT}/ban`, { token: 'admin-token', body: { reason: 'Scam' }, config: { serviceError: true } });
  assert.equal(result.status, 503);
  assert(result.log.rpc.some(call => call.name === 'admin_note_failure'));
});

test('a new sign-in code goes to the email the database returns, without creating users', async () => {
  const result = await post(`/users/${STUDENT}/send-code`, { token: 'admin-token' });
  assert.equal(result.status, 200);
  assert.deepEqual(result.log.otp[0], { email: 'student3@almau.edu.kz', options: { shouldCreateUser: false } });
});

test('suspending from a report resolves that report', async () => {
  const result = await post('/reports/44444444-4444-4444-8444-444444444444/suspend', {
    token: 'admin-token', body: { reason: 'Confirmed scam', until: new Date(Date.now() + 30 * 864e5).toISOString() }
  });
  assert.equal(result.status, 200);
  const resolve = result.log.rpc.find(call => call.name === 'admin_resolve_report');
  assert.equal(resolve.args.p_action, 'suspended');
});

test('admins get short photo links for student folders only', async () => {
  const profilePath = `${STUDENT}/11111111-1111-4111-8111-111111111111.jpg`;
  const listingPath = `${STUDENT}/22222222-2222-4222-8222-222222222222/33333333-3333-4333-8333-333333333333.jpg`;
  const ok = await post('/photo-urls', { token: 'admin-token', body: { items: [
    { bucket: 'profile-photos', path: profilePath },
    { bucket: 'housing-photos', path: listingPath }
  ] } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.urls[`profile-photos:${profilePath}`], `https://files.test/profile-photos/${profilePath}`);
  assert.ok(ok.log.storage.every(entry => entry.seconds === 600));

  for (const item of [
    { bucket: 'profile-photos', path: '../secrets.jpg' },
    { bucket: 'other-bucket', path: profilePath },
    { bucket: 'profile-photos', path: `${STUDENT}/a/b/c/d.jpg` }
  ]) {
    const refused = await post('/photo-urls', { token: 'admin-token', body: { items: [item] } });
    assert.equal(refused.status, 400);
    assert.equal(refused.log.storage.length, 0);
  }

  const student = await post('/photo-urls', { token: 'student-token', body: { items: [{ bucket: 'profile-photos', path: profilePath }] } });
  assert.equal(student.status, 403);
  assert.equal(student.log.storage.length, 0);
});

test('removing a photo clears it in the database first, then deletes the file', async () => {
  const profile = await post(`/users/${STUDENT}/remove-photo`, { token: 'admin-token', body: { reason: 'Not a real face' } });
  assert.equal(profile.status, 200);
  assert.equal(profile.body.fileRemoved, true);
  const clearCall = profile.log.rpc.find(call => call.name === 'admin_clear_photo');
  assert.equal(clearCall.token, 'admin-token');
  assert.deepEqual(profile.log.storage, [{ call: 'remove', bucket: 'profile-photos', paths: [`${STUDENT}/old-face.jpg`] }]);

  const refused = await post(`/users/${STUDENT}/remove-photo`, { token: 'admin-token', body: { reason: '' }, config: { clearError: 'Type a reason for this action.' } });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.message, 'Type a reason for this action.');
  assert.equal(refused.log.storage.length, 0);

  const photo = `${STUDENT}/55555555-5555-4555-8555-555555555555/a.jpg`;
  const listing = await post('/listings/55555555-5555-4555-8555-555555555555/remove-photo', { token: 'admin-token', body: { reason: 'Wrong flat', photo } });
  assert.equal(listing.status, 200);
  assert.deepEqual(listing.log.storage, [{ call: 'remove', bucket: 'housing-photos', paths: [photo] }]);

  const foreign = await post('/listings/55555555-5555-4555-8555-555555555555/remove-photo', { token: 'admin-token', body: { reason: 'Wrong flat', photo: 'someone-else/a.jpg' } });
  assert.equal(foreign.body.fileRemoved, false);
  assert.equal(foreign.log.storage.length, 0);
});
