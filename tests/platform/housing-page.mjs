// Find housing page in jsdom with a mocked Supabase client.
import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const root = new URL('../../', import.meta.url);
const html = await readFile(new URL('discovery.html', root), 'utf8');
const dom = new JSDOM(html, { url: 'https://sublet.example/discovery.html', runScripts: 'outside-only' });
const w = dom.window;

const id = '11111111-1111-4111-8111-111111111111';
const account = { user_id: '00000000-0000-4000-8000-000000000001', university: 'AlmaU' };
const row = {
  id, owner_id: '00000000-0000-4000-8000-000000000002', title: 'Actual student room',
  description: 'A quiet room with a desk and a shared kitchen.', price: 90000, deposit: 50000, area: 'Bostandyk',
  university: 'AlmaU', housing_type: 'Private room', owner_name: 'Student Two', owner_university: 'AlmaU',
  status: 'published', available_from: '2026-11-01', available_until: '2099-12-31', photos: ['student/room/photo.jpg'],
  rights_confirmed: true, revision: 1, created_at: new Date().toISOString(), latitude: null, longitude: null
};
const mine = { ...row, id: '33333333-3333-4333-8333-333333333333', owner_id: account.user_id, title: 'My draft room', status: 'draft', photos: [], owner_name: 'Me' };
const calls = [];
let passed = 0;
function pass(name) { console.log('PASS ' + name); passed++; }

w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event('close')); };
w.HTMLElement.prototype.scrollIntoView = function () {};
w.SubletAuth = {
  requireStudent: async () => account,
  message: async () => {},
  client: {
    storage: { from: () => ({
      createSignedUrls: async paths => ({ data: paths.map(path => ({ path, signedUrl: 'https://images.example/room.jpg' })) }),
      upload: async () => ({ error: null })
    }) },
    from: () => {
      const query = { select: () => query, eq: () => query, then: resolve => resolve({ data: [], error: null }) };
      return query;
    },
    rpc: async (name, args) => {
      calls.push({ name, args });
      if (name === 'browse_housing') return { data: args.p_mine ? [mine] : [row] };
      if (name === 'my_housing_requests') return { data: [{ id: 'e1', listing_id: mine.id, title: 'My draft room', status: 'pending', incoming: true, other_name: 'Student Three', contact_email: null }] };
      if (name === 'request_housing') return { data: 'request-id' };
      if (name === 'respond_housing') return { data: 'accepted' };
      if (name === 'save_housing') return { data: { ...args.p_data, id: args.p_id, revision: (args.p_revision || 1) + 1 } };
      throw new Error(name);
    }
  }
};
w.SubletHousingMap = { create: () => ({ update() {}, hasLocation: () => false, isDraft: () => false, locate() {}, choose() {} }) };
for (const file of ['housing-helpers.js', 'housing.js', 'profile-extras.js', 'report.js', 'campus.js']) w.eval(await readFile(new URL(file, root), 'utf8'));
const flush = () => new Promise(resolve => setTimeout(resolve, 30));
const $ = selector => w.document.querySelector(selector);
const buttons = scope => [...scope.querySelectorAll('button')];
await flush();

const cards = () => [...w.document.querySelectorAll('#listingsGrid .listing-card')];
assert.equal(cards().length, 7);
assert(cards()[0].textContent.includes('Student Two'));
assert(cards()[1].textContent.includes('Modern Studio near AlmaU'));
assert.equal(cards()[0].querySelector('img').src, 'https://images.example/room.jpg');
assert.equal(cards()[0].querySelector('.badge').textContent, 'Student listing');
pass('student rooms render first, followed by the sample rooms');

$('#categoryFilter').value = 'Private room';
$('#categoryFilter').dispatchEvent(new w.Event('change'));
assert.equal(cards().length, 1);
$('#searchInput').value = 'nonexistent';
$('#searchInput').dispatchEvent(new w.Event('input'));
assert.equal(cards().length, 0);
$('#resetFilters').click();
assert.equal(cards().length, 7);
pass('private room filter and search cover student rooms');

cards()[0].querySelector('.listing-save').click();
const stored = JSON.parse(w.localStorage.getItem('savedListings:' + account.user_id));
assert.equal(stored.length, 1);
assert.equal(stored[0].id, 'housing:' + id);
assert(!JSON.stringify(stored).includes('images.example'));
buttons(cards()[0]).find(button => button.textContent === 'View details').click();
await flush();
const details = $('dialog');
assert(details.textContent.includes('90,000 KZT'));
assert(details.textContent.includes('Posted by Student Two'));
buttons(details).find(button => button.textContent === 'Request contact').click();
await flush();
assert(calls.some(call => call.name === 'request_housing' && call.args.p_listing === id));
details.close();
pass('saved rooms keep no photo links, details show the poster and contact requests are sent');

assert(w.document.querySelector('#housingRequests').textContent.includes('Student Three'));
buttons($('#housingRequests')).find(button => button.textContent === 'Accept').click();
await flush();
assert(calls.some(call => call.name === 'respond_housing' && call.args.p_action === 'accept'));
pass('incoming enquiries can be accepted');

$('#mineTab').click();
await flush();
assert.equal(cards().length, 1);
assert.equal(cards()[0].querySelector('.badge').textContent, 'Draft');
assert(buttons(cards()[0]).some(button => button.textContent === 'Publish'));
assert(calls.some(call => call.name === 'browse_housing' && call.args.p_mine === true));
assert.equal($('#mineCount').textContent, '1');
pass('My listings shows status badges and quick actions from the owner-only query');

$('#postListing').click();
await flush();
let editor = $('dialog');
assert(editor.querySelector('input[type=file]'));
assert(editor.querySelector('#listing-consent'));
editor.querySelector('#listing-title').value = 'Room by campus';
buttons(editor).find(button => button.textContent === 'Save draft').click();
await flush();
assert(!$('dialog'));
assert.equal(calls.filter(call => call.name === 'save_housing').length, 2);
pass('a new listing is created as a draft and saved');

$('#postListing').click();
await flush();
editor = $('dialog');
const values = { title: 'A room near AlmaU', description: 'A furnished room with a study desk and shared kitchen.', area: 'Bostandyk', price: '90000', available_from: '2026-11-28' };
for (const [field, value] of Object.entries(values)) editor.querySelector('#listing-' + field).value = value;
editor.querySelector('#listing-consent').checked = true;
const photo = new w.File(['photo'], 'room.jpg', { type: 'image/jpeg' });
Object.defineProperty(editor.querySelector('input[type=file]'), 'files', { value: [photo] });
w.URL.createObjectURL = () => 'blob:photo';
w.URL.revokeObjectURL = () => {};
w.Image = class { naturalWidth = 2400; naturalHeight = 1600; async decode() {} };
w.HTMLCanvasElement.prototype.getContext = () => ({ fillRect() {}, drawImage() {} });
w.HTMLCanvasElement.prototype.toBlob = function (callback, type) { assert(this.width <= 1800); callback(new w.Blob(['jpeg'], { type })); };
buttons(editor).find(button => button.textContent === 'Publish listing').click();
await flush();
await flush();
const publication = calls.filter(call => call.name === 'save_housing' && call.args.p_data.status === 'published').at(-1);
assert(publication);
assert.equal(publication.args.p_data.photos.length, 1);
assert(publication.args.p_data.photos[0].startsWith(account.user_id + '/'));
assert(!$('dialog'));
pass('photo resize, bucket upload, path attachment and publication');

console.log(`${passed} housing page checks passed`);
dom.window.close();
