// Pages with migration 007: the verified badge, the account verification
// panel, team notices and the team page itself (access and actions).
import { JSDOM, VirtualConsole } from 'jsdom';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const root = new URL('../../', import.meta.url);
const source = file => readFile(new URL(file, root), 'utf8');
const flush = () => new Promise(resolve => setTimeout(resolve, 30));
const me = '00000000-0000-4000-8000-000000000001';
const owner = '00000000-0000-4000-8000-000000000002';
const listingId = '11111111-1111-4111-8111-111111111111';
const missing = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
let passed = 0;
function pass(name) { console.log('PASS ' + name); passed++; }

function baseWindow(html, url) {
  const navigations = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => {
    if (/navigation/i.test(error.message)) navigations.push(error.message);
    else throw error;
  });
  const dom = new JSDOM(html, { url, runScripts: 'outside-only', virtualConsole });
  const w = dom.window;
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event('close')); };
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.setInterval = () => 0;
  return { dom, w, navigations };
}

function tableQuery(rows) {
  const query = {
    select: () => query, eq: () => query, update: () => query,
    single: async () => ({ data: rows, error: null }),
    then: resolve => resolve({ data: [rows], error: null })
  };
  return query;
}

// ---------- the badge on listings ----------

async function housingPage(verified) {
  const { w } = baseWindow(await source('discovery.html'), 'https://sublet.example/discovery.html');
  const row = {
    id: listingId, owner_id: owner, title: 'Room with a desk', description: 'Quiet room near campus.',
    price: 90000, deposit: 50000, area: 'Bostandyk', university: 'AlmaU', housing_type: 'Private room',
    owner_name: 'Student Two', owner_university: 'AlmaU', status: 'published', available_from: '2026-11-01',
    available_until: '2099-12-31', photos: [], rights_confirmed: true, revision: 1,
    created_at: new Date().toISOString(), latitude: null, longitude: null
  };
  const calls = [];
  w.SubletAuth = {
    ready: Promise.resolve({ user_id: me }), requireStudent: async () => ({ user_id: me }), message: async () => {},
    client: {
      storage: { from: () => ({ createSignedUrls: async () => ({ data: [] }), createSignedUrl: async () => ({ data: null }) }) },
      from: () => tableQuery([]),
      rpc: async (name, args) => {
        calls.push({ name, args });
        if (name === 'browse_housing') return { data: args.p_mine ? [] : [row] };
        if (name === 'my_housing_requests' || name === 'my_roommate_requests' || name === 'my_notices') return { data: [] };
        if (name === 'housing_extras') return { data: [] };
        if (name === 'verified_students') return verified === null ? missing : { data: args.p_ids.filter(id => verified.includes(id)) };
        return missing;
      }
    }
  };
  w.SubletHousingMap = { create: () => ({ update() {}, hasLocation: () => false, isDraft: () => false, locate() {}, choose() {} }) };
  for (const file of ['notifications.js', 'housing-helpers.js', 'housing.js', 'profile-extras.js', 'report.js', 'badge.js', 'campus.js']) {
    w.eval(await source(file));
  }
  await flush();
  return { w, calls };
}

{
  const { w, calls } = await housingPage([owner]);
  const line = w.document.querySelector('#listingsGrid .listing-owner');
  const badge = line.querySelector('.verified-badge');
  assert(badge, 'badge after the poster name');
  assert.equal(badge.getAttribute('aria-label'), 'Verified by SubletCampus');
  assert.equal(badge.getAttribute('title'), 'Verified by SubletCampus');
  assert.equal(badge.getAttribute('role'), 'img');
  assert.equal(badge.querySelectorAll('path').length, 2);
  assert.ok(line.textContent.indexOf('Student Two') < line.textContent.length);
  assert.deepEqual([...calls.find(call => call.name === 'verified_students').args.p_ids], [owner]);

  const unverified = await housingPage([]);
  assert.equal(unverified.w.document.querySelector('#listingsGrid .listing-owner .verified-badge'), null);
  const before007 = await housingPage(null);
  assert.equal(before007.w.document.querySelector('#listingsGrid .listing-owner .verified-badge'), null);
  assert.match(before007.w.document.querySelector('#listingsGrid .listing-owner').textContent, /Posted by Student Two/);
  pass('the badge follows the poster name only when verified_students says so');
}

// ---------- account: verification panel and notices ----------

async function accountPage({ verification, notices = [] }) {
  const { w } = baseWindow(await source('account.html'), 'https://sublet.example/account.html');
  const calls = [];
  const state = { verification };
  const account = { user_id: me, email: 'student@almau.edu.kz', university: 'AlmaU' };
  const tables = {
    student_profiles: { first_name: 'Test', last_name: 'Student', display_name: 'Tester', major: 'IS', year_of_study: 2, bio: '', matching_enabled: true },
    student_contacts: { phone: null, alternate_email: null },
    student_preferences: {}
  };
  w.SubletAuth = {
    ready: Promise.resolve(account), requireStudent: async () => account, message: async () => {},
    publicError: (error, fallback) => error?.message || fallback,
    client: {
      storage: { from: () => ({ createSignedUrl: async () => ({ data: null }) }) },
      from: name => tableQuery(tables[name]),
      rpc: async (name, args) => {
        calls.push({ name, args });
        if (name === 'my_notices') return { data: notices };
        if (name === 'dismiss_notice') return { data: null };
        if (name === 'my_housing_requests' || name === 'my_roommate_requests') return { data: [] };
        if (name === 'my_verification') return state.verification === null ? missing : { data: state.verification };
        if (name === 'request_verification') {
          state.verification = { ...state.verification, status: 'pending' };
          return { data: 'pending' };
        }
        return missing;
      }
    }
  };
  for (const file of ['notifications.js', 'roommate-helpers.js', 'profile-extras.js', 'badge.js', 'account.js']) {
    w.eval(await source(file));
  }
  await flush();
  return { w, calls, $: id => w.document.getElementById(id) };
}

{
  const page = await accountPage({ verification: { status: null, eligible: false, missing: ['Profile photo', 'Published roommate profile'] } });
  assert.equal(page.$('verificationPanel').hidden, false);
  assert.equal(page.$('requestVerification').hidden, true);
  const links = [...page.$('verificationMissing').querySelectorAll('a')].map(link => link.getAttribute('href'));
  assert.deepEqual(links, ['#profilePhoto', 'match.html']);

  const ready = await accountPage({ verification: { status: null, eligible: true, missing: [] } });
  assert.equal(ready.$('requestVerification').hidden, false);
  ready.$('requestVerification').click();
  await flush();
  assert(ready.calls.some(call => call.name === 'request_verification'));
  assert.match(ready.$('verificationState').textContent, /waiting for the team/);
  assert.equal(ready.$('requestVerification').hidden, true);
  pass('the account page lists what is missing and offers the request only when eligible');
}

{
  const rejected = await accountPage({ verification: { status: 'rejected', eligible: true, missing: [], reject_reason: 'The photo is too dark' } });
  assert.match(rejected.$('verificationState').textContent, /The photo is too dark/);
  assert.equal(rejected.$('requestVerification').hidden, false);

  const paused = await accountPage({ verification: { status: 'paused', eligible: true, missing: [], pause_reason: 'Profile photo changed' } });
  assert.match(paused.$('verificationState').textContent, /paused/);
  assert.equal(paused.$('requestVerification').hidden, true);

  const verified = await accountPage({ verification: { status: 'verified', eligible: true, missing: [] } });
  assert(verified.$('verificationState').querySelector('.verified-badge'));

  const before007 = await accountPage({ verification: null });
  assert.equal(before007.$('verificationPanel').hidden, true);
  pass('rejected students see the reason and can reapply; paused and verified states show plainly');
}

{
  const page = await accountPage({
    verification: null,
    notices: [{ id: '22222222-2222-4222-8222-222222222222', kind: 'photo_removed', message: 'The SubletCampus team removed your profile photo. Reason: Not a photo of you.', created_at: new Date().toISOString() }]
  });
  const notice = page.w.document.querySelector('.team-notice');
  assert.match(notice.textContent, /Your photo was removed/);
  assert.match(notice.textContent, /Not a photo of you/);
  [...notice.querySelectorAll('button')].find(item => item.textContent === 'Dismiss').click();
  await flush();
  assert(page.calls.some(call => call.name === 'dismiss_notice' && call.args.p_notice === '22222222-2222-4222-8222-222222222222'));
  assert.equal(page.w.document.querySelector('.team-notice'), null);
  pass('team notices show the reason and can be dismissed');
}

// ---------- the team page ----------

async function adminPage({ isAdmin = true, signedIn = true, failBackend = false } = {}) {
  const { w, navigations } = baseWindow(await source('admin.html'), 'https://sublet.example/admin.html');
  const calls = [];
  const requests = [];
  const person = {
    user_id: owner, email: 'student.two@almau.edu.kz', created_at: new Date().toISOString(), last_sign_in_at: null,
    state: 'active', banned_until: null, university: 'AlmaU', is_admin: false, published: true,
    profile: { display_name: 'Student Two', first_name: 'Student', last_name: 'Two', matching_enabled: true },
    preferences: {}, details: { photo_path: `${owner}/face.jpg` }, verification: null, verification_missing: [],
    listings: [], requests_sent: [], requests_received: [], reports_against: [], log: []
  };
  w.SUBLET_ADMIN_CONFIG = { apiBase: 'https://api.example/api/admin' };
  w.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body, auth: init.headers.Authorization });
    if (failBackend) return { ok: false, json: async () => ({ status: 'error', message: 'Admins only.' }) };
    if (url.endsWith('/photo-urls')) return { ok: true, json: async () => ({ status: 'success', urls: {} }) };
    return { ok: true, json: async () => ({ status: 'success' }) };
  };
  w.SubletAuth = {
    ready: Promise.resolve(signedIn ? { user_id: me } : null),
    publicError: (error, fallback) => error?.message || fallback,
    client: {
      auth: { getSession: async () => ({ data: { session: { access_token: 'admin-token' } } }) },
      rpc: async (name, args) => {
        calls.push({ name, args });
        if (name === 'admin_whoami') return { data: { is_admin: isAdmin, user_id: me } };
        if (!isAdmin) return { data: null, error: { message: 'Admins only.' } };
        if (name === 'admin_overview') return { data: { students: 5, new_this_week: 1, published_profiles: 2, published_listings: 1, open_reports: 1, pending_verifications: 0 } };
        if (name === 'admin_users') return { data: [{ ...person, display_name: 'Student Two', verification: null }] };
        if (name === 'admin_user_detail') return { data: person };
        if (name === 'admin_hide_profile') return { data: null };
        return { data: [] };
      }
    }
  };
  w.eval(await source('badge.js'));
  w.eval(await source('admin.js'));
  await flush();
  const $ = id => w.document.getElementById(id);
  const byText = text => [...w.document.querySelectorAll('button')].find(item => item.textContent === text);
  return { w, calls, requests, navigations, $, byText };
}

{
  const student = await adminPage({ isAdmin: false });
  assert.equal(student.$('main').hidden, true);
  assert.equal(student.navigations.length, 1);
  assert.equal(student.calls.filter(call => call.name !== 'admin_whoami').length, 0);
  const visitor = await adminPage({ signedIn: false });
  assert.equal(visitor.$('main').hidden, true);
  assert.equal(visitor.calls.length, 0);
  const html = await source('admin.html');
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
  for (const file of ['index.html', 'discovery.html', 'match.html', 'account.html', 'signin.html', 'landing.html']) {
    assert.doesNotMatch(await source(file), /admin\.html/, file + ' must not link the team page');
  }
  pass('students and visitors are sent away from the team page, which is unlisted and noindex');
}

async function openStudent(page) {
  page.byText('Users').click();
  await flush();
  page.w.document.querySelector('#userList .admin-row button').click();
  await flush();
}

{
  const page = await adminPage();
  assert.equal(page.$('main').hidden, false);
  assert.match(page.$('overviewStats').textContent, /5\s*Students/);
  await openStudent(page);
  assert.match(page.$('userDetail').textContent, /student\.two@almau\.edu\.kz/);

  page.byText('Hide roommate profile').click();
  assert.equal(page.$('actionDialog').open, true);
  page.$('actionForm').dispatchEvent(new page.w.Event('submit', { cancelable: true }));
  assert.equal(page.$('actionError').textContent, 'Type a reason for this action.');
  assert.equal(page.calls.some(call => call.name === 'admin_hide_profile'), false);
  page.$('actionReason').value = 'Profile text is offensive';
  page.$('actionForm').dispatchEvent(new page.w.Event('submit', { cancelable: true }));
  await flush();
  const hide = page.calls.find(call => call.name === 'admin_hide_profile');
  assert.equal(hide.args.p_user, owner);
  assert.equal(hide.args.p_reason, 'Profile text is offensive');
  pass('every action waits for a typed reason before anything is sent');
}

{
  const page = await adminPage();
  await openStudent(page);
  page.byText('Suspend').click();
  page.w.document.querySelector('input[name="suspendFor"][value="7"]').checked = true;
  page.$('actionReason').value = 'Fake listings';
  const started = Date.now();
  page.$('actionForm').dispatchEvent(new page.w.Event('submit', { cancelable: true }));
  await flush();
  const suspend = page.requests.find(request => request.url.endsWith(`/users/${owner}/suspend`));
  assert.equal(suspend.auth, 'Bearer admin-token');
  const days = (new Date(suspend.body.until) - started) / 86400000;
  assert(days > 6.99 && days < 7.01, 'seven days ahead');

  page.byText('Delete account').click();
  page.$('actionReason').value = 'Asked to be deleted';
  page.$('actionForm').dispatchEvent(new page.w.Event('submit', { cancelable: true }));
  await flush();
  assert.equal(page.$('actionDialog').open, true, 'second confirmation opens');
  assert.equal(page.$('confirmField').hidden, false);
  page.$('confirmEmail').value = 'wrong@almau.edu.kz';
  page.$('actionForm').dispatchEvent(new page.w.Event('submit', { cancelable: true }));
  assert.equal(page.$('actionError').textContent, 'The email does not match.');
  assert.equal(page.requests.some(request => request.url.endsWith('/delete')), false);
  page.$('confirmEmail').value = 'student.two@almau.edu.kz';
  page.$('actionForm').dispatchEvent(new page.w.Event('submit', { cancelable: true }));
  await flush();
  const remove = page.requests.find(request => request.url.endsWith(`/users/${owner}/delete`));
  assert.deepEqual({ ...remove.body }, { reason: 'Asked to be deleted', confirm: 'student.two@almau.edu.kz' });
  pass('suspend sends the chosen end date and deletion needs a reason plus the typed email');
}

{
  const page = await adminPage({ failBackend: true });
  await openStudent(page);
  page.byText('Ban').click();
  page.$('actionReason').value = 'Scam reports';
  page.$('actionForm').dispatchEvent(new page.w.Event('submit', { cancelable: true }));
  await flush();
  assert.equal(page.$('adminStatus').textContent, 'Admins only.');
  pass('a refusal from the server is shown and nothing is claimed');
}

console.log(`${passed} badge and team page checks passed`);
