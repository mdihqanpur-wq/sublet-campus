// Find housing with migration 006 installed: flatmate flag, reports, share
// links, recently viewed rooms and the unread badges in the header.
import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const root = new URL('../../', import.meta.url);
const html = await readFile(new URL('discovery.html', root), 'utf8');
const id = '11111111-1111-4111-8111-111111111111';
const account = { user_id: '00000000-0000-4000-8000-000000000001', university: 'AlmaU' };
const owner = '00000000-0000-4000-8000-000000000002';
const row = {
  id, owner_id: owner, title: 'Actual student room',
  description: 'A quiet room with a desk and a shared kitchen.', price: 90000, deposit: 50000, area: 'Bostandyk',
  university: 'AlmaU', housing_type: 'Private room', owner_name: 'Student Two', owner_university: 'AlmaU',
  status: 'published', available_from: '2026-11-01', available_until: '2099-12-31', photos: ['student/room/photo.jpg'],
  rights_confirmed: true, revision: 1, created_at: new Date(Date.now() - 3 * 86400000).toISOString(), latitude: null, longitude: null
};
let passed = 0;
function pass(name) { console.log('PASS ' + name); passed++; }
const flush = () => new Promise(resolve => setTimeout(resolve, 30));

// Builds the page. search is the query string, seen is stored badge state.
async function createPage({ search = '', extras = true, roommateRequests = [], enquiries = [], intervals = [] } = {}) {
  const dom = new JSDOM(html, { url: 'https://sublet.example/discovery.html' + search, runScripts: 'outside-only' });
  const w = dom.window;
  const calls = [];
  const messages = [];
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event('close')); };
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.setInterval = (callback, delay) => { intervals.push({ callback, delay }); return intervals.length; };
  const missing = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
  w.SubletAuth = {
    ready: Promise.resolve(account),
    requireStudent: async () => account,
    message: async (title, text) => { messages.push({ title, text }); },
    client: {
      storage: { from: bucket => ({
        createSignedUrls: async paths => ({ data: paths.map(path => ({ path, signedUrl: 'https://images.example/room.jpg' })) }),
        createSignedUrl: async path => { calls.push({ name: 'sign', bucket, path }); return { data: { signedUrl: 'https://images.example/' + path } }; }
      }) },
      from: () => {
        const query = { select: () => query, eq: () => query, then: resolve => resolve({ data: [], error: null }) };
        return query;
      },
      rpc: async (name, args) => {
        calls.push({ name, args });
        if (name === 'browse_housing') return { data: args.p_mine ? [] : [row] };
        if (name === 'my_housing_requests') return { data: enquiries };
        if (name === 'my_roommate_requests') return { data: roommateRequests };
        if (!extras) return missing;
        if (name === 'housing_extras') return { data: args.p_ids.filter(value => value === id).map(value => ({ id: value, flatmate_wanted: true, owner_photo: owner + '/face.jpg', owner_profile: owner })) };
        if (name === 'report_item') return { data: 'reported' };
        if (name === 'save_housing') return { data: { ...args.p_data, id: args.p_id, revision: (args.p_revision || 1) + 1 } };
        if (name === 'set_flatmate_wanted') return { data: null };
        return missing;
      }
    }
  };
  w.SubletHousingMap = { create: () => ({ update() {}, hasLocation: () => false, isDraft: () => false, locate() {}, choose() {} }) };
  for (const file of ['notifications.js', 'housing-helpers.js', 'housing.js', 'profile-extras.js', 'report.js', 'campus.js']) {
    w.eval(await readFile(new URL(file, root), 'utf8'));
  }
  await flush();
  return { dom, w, calls, messages, $: selector => w.document.querySelector(selector) };
}
const buttons = scope => [...scope.querySelectorAll('button')];

{
  const page = await createPage();
  const card = page.$('#listingsGrid .listing-card');
  assert.match(card.textContent, /Flatmate wanted/);
  assert.match(card.textContent, /Posted 3 days ago/);
  buttons(card).find(button => button.textContent === 'View details').click();
  await flush();
  const details = page.$('dialog');
  const link = [...details.querySelectorAll('a')].find(anchor => anchor.textContent === 'See their roommate profile');
  assert.equal(link.getAttribute('href'), 'match.html?profile=' + owner);
  assert(page.calls.some(call => call.name === 'sign' && call.bucket === 'profile-photos' && call.path === owner + '/face.jpg'));
  pass('flatmate badge, poster photo and roommate profile link come from housing_extras');

  buttons(details).find(button => button.textContent.includes('Report this listing')).click();
  await flush();
  const report = page.$('dialog.report-dialog');
  buttons(report).find(button => button.textContent === 'Send report').click();
  await flush();
  assert(!page.calls.some(call => call.name === 'report_item'));
  assert.match(report.textContent, /Choose a reason first/);
  report.querySelector('input[value="scam"]').checked = true;
  report.querySelector('textarea').value = '  Asked for a card deposit.  ';
  buttons(report).find(button => button.textContent === 'Send report').click();
  await flush();
  const sent = page.calls.find(call => call.name === 'report_item');
  assert.deepEqual({ ...sent.args }, { p_type: 'listing', p_item: id, p_reason: 'scam', p_details: 'Asked for a card deposit.' });
  assert.match(report.textContent, /team will review it/);
  pass('a report needs a reason and sends only the listing id, reason and note');

  const stored = JSON.parse(page.w.localStorage.getItem('subletcampus.recentRooms.' + account.user_id));
  assert.equal(stored[0].id, 'housing:' + id);
  assert(!JSON.stringify(stored).includes('images.example'));
  assert(!JSON.stringify(stored).includes(owner));
  assert.match(page.$('#recentList').textContent, /Actual student room/);
  pass('recently viewed keeps a short summary without photo links or owner ids');

  const roomIds = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(letter => ({ id: 'sample:' + letter, title: letter, university: 'AlmaU', price: 1 }));
  page.w.localStorage.setItem('subletcampus.recentRooms.' + account.user_id, JSON.stringify(roomIds));
  page.$('#resetFilters').click();
  assert.equal(page.$('#recentList').querySelectorAll('.saved-row').length, 6);
  pass('recently viewed shows at most six rooms');

  let copied = null;
  Object.defineProperty(page.w.navigator, 'clipboard', { value: { writeText: async text => { copied = text; } }, configurable: true });
  buttons(details).find(button => button.textContent.includes('Copy link')).click();
  await flush();
  assert.equal(copied, 'https://sublet.example/discovery.html?room=housing%3A' + id);
  page.dom.window.close();
  pass('copy link gives a discovery.html?room= address');
}

{
  const page = await createPage({ search: '?room=housing%3A' + id });
  await flush();
  assert(page.$('dialog'));
  assert.match(page.$('dialog').textContent, /Actual student room/);
  page.dom.window.close();
  const gone = await createPage({ search: '?room=housing%3Amissing' });
  await flush();
  assert.match(gone.$('dialog').textContent, /Room not available/);
  gone.dom.window.close();
  pass('a shared room link opens that room, or says it is no longer listed');
}

{
  const page = await createPage();
  page.$('#postListing').click();
  await flush();
  const editor = page.$('dialog');
  editor.querySelector('#listing-title').value = 'Room with a spare bed';
  editor.querySelector('#listing-flatmate').checked = true;
  buttons(editor).find(button => button.textContent === 'Save draft').click();
  await flush();
  const flag = page.calls.find(call => call.name === 'set_flatmate_wanted');
  const draft = page.calls.find(call => call.name === 'save_housing');
  assert.equal(flag.args.p_listing, draft.args.p_id);
  assert.equal(flag.args.p_wanted, true);
  page.dom.window.close();
  pass('the editor saves the flatmate option after the listing');
}

{
  const page = await createPage({ extras: false });
  const card = page.$('#listingsGrid .listing-card');
  assert.doesNotMatch(card.textContent, /Flatmate wanted/);
  buttons(card).find(button => button.textContent === 'View details').click();
  await flush();
  assert(!buttons(page.$('dialog')).some(button => button.textContent.includes('Report')));
  page.$('dialog').close();
  page.$('#postListing').click();
  await flush();
  assert(!page.$('#listing-flatmate'));
  page.dom.window.close();
  pass('without 006 the page hides the flatmate option and report button');
}

{
  const intervals = [];
  const roommateRequests = [
    { id: '1', status: 'pending', direction: 'incoming' },
    { id: '2', status: 'pending', direction: 'outgoing' },
    { id: '3', status: 'accepted', direction: 'incoming' }
  ];
  const enquiries = [{ id: 'e1', status: 'pending', incoming: true }, { id: 'e2', status: 'pending', incoming: true }];
  const page = await createPage({ roommateRequests, enquiries, intervals });
  const badge = href => page.$(`.site-nav a[href="${href}"] .nav-count`);
  assert.equal(badge('match.html').textContent, '1');
  assert.equal(badge('discovery.html').textContent, '2');
  assert.equal(badge('discovery.html').getAttribute('aria-label'), '2 unread room enquiries');
  assert(intervals.some(entry => entry.delay === 60000));
  await page.w.SubletNotices.markSeen('enquiries');
  assert.equal(badge('discovery.html').hidden, true);
  roommateRequests.push({ id: '4', status: 'pending', direction: 'incoming' });
  await page.w.SubletNotices.refresh();
  assert.equal(badge('match.html').textContent, '2');
  page.dom.window.close();
  pass('header badges count unread incoming requests, refresh every minute and clear once seen');
}

console.log(`${passed} extra feature checks passed`);
