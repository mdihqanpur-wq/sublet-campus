(async () => {
  'use strict';
  const domains = ['almau.edu.kz', 'kimep.kz', 'kaznu.kz', 'kaznu.edu.kz', 'satbayev.university', 'narxoz.kz', 'iitu.edu.kz'];
  function checkEmail(input) {
    const email = String(input || '').trim().toLowerCase();
    const parts = email.split('@');
    const local = parts[0];
    if (email.length > 254 || parts.length !== 2 || !local || local.length > 64 ||
        !/^[a-z0-9!#$%&'*+\-/=?^_`{|}~.]+$/.test(local) ||
        local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
      return { ok: false, email, message: 'Enter a complete university email address.' };
    }
    if (!domains.includes(parts[1])) {
      return { ok: false, email, message: 'Use an email from a supported university. Personal email addresses are not accepted.' };
    }
    return { ok: true, email };
  }
  function category(value) {
    const text = String(value || '').toLowerCase();
    if (text.includes('dorm')) return 'Dormitory';
    if (text.includes('shared')) return 'Shared';
    if (text.includes('studio')) return 'Studio';
    if (text.includes('apartment') || text.includes('flat')) return 'Flat';
    return 'Other';
  }
  function matches(item, university, type, search) {
    return (university === 'All' || item.university === university) &&
      (type === 'All' || item.category === type) &&
      `${item.title} ${item.university} ${item.details}`.toLowerCase().includes(search.trim().toLowerCase());
  }
  function databaseRecord(row) {
    if (!row || row.id == null || row.status !== 'approved' ||
        row.price == null || String(row.price).trim() === '' ||
        !Number.isFinite(Number(row.price)) || Number(row.price) < 0) return null;
    return { id: `api:${row.id}`, title: String(row.title || 'Housing listing'),
      university: String(row.university || 'Other'), category: category(row.housing_type),
      price: Number(row.price), details: `${row.address || 'Address not provided'}. Type: ${row.housing_type || 'Not specified'}.`,
      source: 'database', latitude: row.latitude, longitude: row.longitude };
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { checkEmail, category, matches, databaseRecord };
    return;
  }
  const $ = id => document.getElementById(id);
  const amount = value => `${Number(value).toLocaleString('en-US')} KZT`;
  const money = value => `${amount(value)} / month`;
  const typeLabels = { Studio: 'Private studio', Shared: 'Shared apartment', Dormitory: 'Dormitory bed', Flat: 'Flat / apartment', 'Private room': 'Private room', Other: 'Other' };
  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }
  function icon(name, className = 'icon') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', className); svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `icons.svg#${name}`);
    svg.append(use); return svg;
  }
  function placeholder(text) {
    const box = node('div', undefined, 'placeholder');
    box.append(icon('image-off', 'icon icon-lg'), node('span', text));
    return box;
  }
  // Student photos are signed links from housing.js; samples ship with the site.
  let studentHousing = null;
  function photosFor(item) {
    return item.source === 'student' && studentHousing ? studentHousing.photosOf(item) : item.photos || [];
  }
  // A photo is { full, card }. Card copies are 640 px wide; full copies are 1600 px.
  function media(item, photo = photosFor(item)[0], size = 'card') {
    if (!photo) return placeholder('No photo provided');
    if (!photo.full) return placeholder('Photo unavailable');
    const image = node('img', undefined, 'listing-media');
    if (size === 'card' && photo.card) {
      image.src = photo.card;
      image.srcset = `${photo.card} 640w, ${photo.full} 1600w`;
      image.sizes = '(max-width: 720px) 100vw, 380px';
    } else {
      image.src = photo.full;
    }
    image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
    image.addEventListener('error', () => image.replaceWith(placeholder('Photo unavailable')), { once: true });
    return image;
  }
  function gallery(item) {
    const photos = photosFor(item);
    const wrap = node('div', undefined, 'gallery');
    const stage = node('div', undefined, 'gallery__stage');
    stage.append(media(item, photos[0], 'full'));
    wrap.append(stage);
    if (photos.length < 2) return wrap;
    const thumbs = node('div', undefined, 'gallery__thumbs');
    thumbs.setAttribute('role', 'group'); thumbs.setAttribute('aria-label', 'Photos');
    photos.forEach((photo, index) => {
      const button = node('button', undefined, 'gallery__thumb');
      button.type = 'button';
      button.setAttribute('aria-label', `Photo ${index + 1} of ${photos.length}`);
      button.setAttribute('aria-pressed', String(index === 0));
      const thumb = node('img'); thumb.src = photo.card || photo.full; thumb.alt = ''; thumb.loading = 'lazy';
      button.append(thumb);
      button.addEventListener('click', () => {
        stage.replaceChildren(media(item, photo, 'full'));
        for (const other of thumbs.children) other.setAttribute('aria-pressed', String(other === button));
      });
      thumbs.append(button);
    });
    wrap.append(thumbs);
    return wrap;
  }
  function sourceBadge(item) {
    if (item.source === 'sample') return node('span', 'Sample property', 'badge badge-sample');
    if (item.source === 'student') return node('span', 'Student listing', 'badge badge-student');
    return node('span', 'Database record', 'badge');
  }
  let queue = Promise.resolve();
  function enqueue(task) {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  }
  function openDialog(dialog, focusTarget) {
    return new Promise(resolve => {
      const previous = document.activeElement;
      dialog.addEventListener('close', () => {
        const value = dialog.returnValue;
        dialog.remove();
        if (previous && previous.isConnected) previous.focus();
        resolve(value);
      }, { once: true });
      document.body.append(dialog); dialog.showModal();
      if (focusTarget) focusTarget.focus();
    });
  }
  function message(title, body, action = 'Got it', cancellable = false) {
    return enqueue(async () => {
      const dialog = node('dialog', undefined, 'campus-dialog');
      dialog.setAttribute('aria-labelledby', 'dialog-title');
      dialog.setAttribute('aria-describedby', 'dialog-body');
      const heading = node('h2', title); heading.id = 'dialog-title';
      const content = node('p', body); content.id = 'dialog-body';
      const buttons = node('div', undefined, 'dialog-actions');
      const confirm = node('button', action, 'button');
      confirm.type = 'button';
      confirm.addEventListener('click', () => dialog.close('yes'));
      if (cancellable) {
        const cancel = node('button', 'Cancel', 'button secondary');
        cancel.type = 'button';
        cancel.addEventListener('click', () => dialog.close('no'));
        buttons.append(cancel);
      }
      buttons.append(confirm); dialog.append(heading, content, buttons);
      return (await openDialog(dialog, confirm)) === 'yes';
    });
  }
  const account = await window.SubletAuth.requireStudent();
  if (!account) return;
  const savedKey = `savedListings:${account.user_id}`;
  if (!$('listingsGrid')) return;
  // Sample rooms. Photos live in images/rooms/ and are named after the sample id:
  // -1 is the card cover and -2 the second gallery photo.
  // Coordinates are approximate points a few minutes' walk from each campus.
  const sampleRows = [
    ['almau', 'Modern Studio near AlmaU', 'AlmaU', 'Studio', 180000, '10 mins walk to AlmaU. Alatau Metro: 5 mins. Mega Mall: 7 mins.', 43.2236, 76.8593],
    ['kimep', 'Cozy Shared Apartment near KIMEP', 'KIMEP', 'Shared', 140000, '8 mins walk to KIMEP. Almaly Metro: 3 mins. Dostyk Plaza: 12 mins.', 43.2398, 76.9532],
    ['satbayev', 'Luxury 1-Bedroom Flat near Satbayev', 'Satbayev', 'Flat', 210000, '12 mins walk to Satbayev and IITU. Baikonur Metro: 6 mins. Globus Mall: 5 mins.', 43.2373, 76.9270],
    ['kaznu', 'Student Dorm Bed near KazNU', 'KazNU', 'Dormitory', 90000, 'KazNU campus: 3 mins walk. Bus stop: 2 mins. Botanic Garden: 5 mins.', 43.2268, 76.9196],
    ['narxoz', 'Modern 1-Bedroom near Narxoz', 'Narxoz', 'Flat', 160000, 'Narxoz University: 5 mins walk. Moscow Metro: 10 mins. Grand Park: 8 mins.', 43.2214, 76.8801],
    ['iitu', 'Tech Studio near IITU', 'IITU', 'Studio', 195000, 'IITU and Mega Center: 4 mins walk. Sayran Metro: 12 mins. Mega Alma-Ata: 4 mins.', 43.2341, 76.9075]
  ];
  const samples = sampleRows.map(([id, title, university, type, price, details, latitude, longitude]) => ({
    id: `sample:${id}`, title, university, category: type, price, details,
    photos: [1, 2].map(number => ({ full: `images/rooms/${id}-${number}.jpg`, card: `images/rooms/${id}-${number}-card.jpg` })),
    latitude, longitude, source: 'sample'
  }));
  const helpers = window.HousingHelpers;

  // Page state. view is 'explore' (everyone's rooms) or 'mine' (my listings).
  let view = 'explore';
  let studentRooms = [], myRooms = [], databaseRooms = [];
  let studentStatus = '', databaseStatus = '';
  let saved = [], storageError = false, loadingDatabase = false, loadingStudent = false;
  // Extras from migration 006: flatmate flag, poster photo and roommate profile link.
  let listingExtras = new Map();
  let extrasAvailable = false;
  const profileExtras = window.SubletProfile.create({ client: window.SubletAuth.client, account });

  function explorable() { return [...studentRooms, ...databaseRooms, ...samples]; }
  function currentItems() { return view === 'mine' ? myRooms : explorable(); }
  function isMine(item) { return item.source === 'student' && item.owner_id === account.user_id; }

  async function afterSave(statusText) {
    await Promise.allSettled([loadStudentRooms(), loadMyRooms(), studentHousing.loadEnquiries()]);
    $('apiStatus').textContent = statusText;
  }
  studentHousing = window.SubletStudentHousing.create({
    client: window.SubletAuth.client, account, helpers,
    ui: { node, icon, message, openDialog: (dialog, focusTarget) => enqueue(() => openDialog(dialog, focusTarget)) },
    onChange: afterSave
  });

  // Promoted listings (008). Missing script or migration just means no promotions.
  const promoter = window.SubletPromote
    ? window.SubletPromote.create({
      client: window.SubletAuth.client,
      ui: { node, icon, openDialog },
      onConfirmed: async () => { await promoter.load(); render(); }
    })
    : null;

  // ---------- 006 extras ----------

  async function loadExtras(items) {
    // Called even with no rooms, so the editor knows whether 006 is installed.
    const ids = items.filter(item => item.source === 'student').map(item => item.rawId);
    let data, error;
    try {
      ({ data, error } = await window.SubletAuth.client.rpc('housing_extras', { p_ids: ids }));
    } catch (failure) {
      error = failure;
    }
    if (error) {
      if (profileExtras.missingFunction(error)) extrasAvailable = false;
      return;
    }
    extrasAvailable = true;
    for (const row of data || []) listingExtras.set(row.id, row);
  }
  // Owners with the verified badge, looked up once per load.
  const verifiedOwners = new Set();
  async function loadBadges(items) {
    if (!window.SubletBadge) return;
    const found = await window.SubletBadge.lookup(window.SubletAuth.client, items.map(item => item.owner_id));
    for (const id of found) verifiedOwners.add(id);
  }
  function ownerBadge(target, item) {
    if (window.SubletBadge && verifiedOwners.has(item.owner_id)) target.append(' ', window.SubletBadge.element());
  }
  function extrasFor(item) {
    return item.source === 'student' ? listingExtras.get(item.rawId) || {} : {};
  }
  function flatmateBadge() {
    const badge = node('span', undefined, 'badge badge-flatmate');
    badge.append(icon('users', 'icon icon-sm'), document.createTextNode('Flatmate wanted'));
    return badge;
  }
  // Editor hook: the "looking for a flatmate" checkbox, saved after the listing.
  function flatmateField(form, existing) {
    if (!extrasAvailable) return null;
    const box = node('fieldset', undefined, 'editor-section');
    box.append(node('legend', 'Flatmate'));
    const label = node('label', undefined, 'checkbox-row');
    const input = node('input');
    input.type = 'checkbox';
    input.id = 'listing-flatmate';
    input.checked = Boolean(existing && extrasFor(existing).flatmate_wanted);
    label.append(input, node('span', 'I am looking for a flatmate to share this place with me. Students can open my roommate profile if it is published.'));
    box.append(label);
    form.append(box);
    return {
      async save(listingId) {
        const before = Boolean(existing && extrasFor(existing).flatmate_wanted);
        if (input.checked === before) return;
        const { error } = await window.SubletAuth.client.rpc('set_flatmate_wanted', { p_listing: listingId, p_wanted: input.checked });
        if (error) throw error;
        listingExtras.set(listingId, { ...(listingExtras.get(listingId) || { id: listingId }), flatmate_wanted: input.checked });
      }
    };
  }
  function openEditor(existing = null) {
    return studentHousing.openEditor(existing, flatmateField);
  }

  // ---------- share and recently viewed ----------

  function shareLink(item) {
    const url = new URL('discovery.html', location.href);
    url.search = new URLSearchParams({ room: item.id }).toString();
    return url.href;
  }
  async function copyLink(item, button) {
    const link = shareLink(item);
    try {
      await navigator.clipboard.writeText(link);
      button.lastChild.textContent = 'Link copied';
    } catch (_) {
      await message('Copy this link', `${link}\n\nThe link opens for signed-in students only.`);
    }
  }
  const recentKey = `subletcampus.recentRooms.${account.user_id}`;
  function readRecent() {
    try {
      const stored = JSON.parse(localStorage.getItem(recentKey) || '[]');
      return Array.isArray(stored) ? stored.filter(row => row && typeof row.id === 'string').slice(0, 6) : [];
    } catch (_) {
      return [];
    }
  }
  function rememberViewed(item) {
    const entry = { id: item.id, title: String(item.title || 'Room'), university: String(item.university || ''), price: Number(item.price) || 0 };
    const next = [entry, ...readRecent().filter(row => row.id !== item.id)].slice(0, 6);
    try { localStorage.setItem(recentKey, JSON.stringify(next)); } catch (_) { /* storage off: nothing kept */ }
    renderRecent();
  }
  function findRoom(id) {
    return [...explorable(), ...myRooms].find(item => item.id === id);
  }
  function renderRecent() {
    const list = $('recentList');
    list.replaceChildren();
    const recent = readRecent();
    if (!recent.length) {
      list.append(node('p', 'Rooms you open appear here, newest first.', 'muted'));
      return;
    }
    for (const entry of recent) {
      const room = findRoom(entry.id);
      const row = node('article', undefined, 'saved-row');
      const info = node('div');
      info.append(node('h3', room ? room.title : entry.title), node('p', money(room ? room.price : entry.price), 'num'), node('p', entry.university, 'muted'));
      const tools = node('div', undefined, 'saved-row__tools');
      if (room) {
        const open = node('button', 'View', 'button secondary button-sm'); open.type = 'button';
        open.setAttribute('aria-label', `View ${room.title}`);
        open.addEventListener('click', () => showDetails(room));
        tools.append(open);
      } else {
        tools.append(node('span', 'No longer listed', 'muted'));
      }
      row.append(info, tools);
      list.append(row);
    }
  }

  function fact(list, label, value) {
    const row = node('div');
    row.append(node('dt', label), node('dd', value));
    list.append(row);
  }

  function showDetails(item) {
    return enqueue(async () => {
      if (item.source === 'student') await studentHousing.signPhotos([item]);
      rememberViewed(item);
      const extra = extrasFor(item);
      const dialog = node('dialog', undefined, 'campus-dialog property-dialog');
      dialog.setAttribute('aria-labelledby', 'property-title');
      const top = node('div', undefined, 'property-dialog__media');
      const close = node('button', undefined, 'button button-icon button-sm property-dialog__close');
      close.type = 'button'; close.setAttribute('aria-label', 'Close details');
      close.append(icon('x')); close.addEventListener('click', () => dialog.close());
      top.append(gallery(item), sourceBadge(item), close);
      const body = node('div', undefined, 'property-dialog__body');
      const meta = node('p', undefined, 'listing-meta');
      meta.append(node('span', item.university), node('span', typeLabels[item.category] || item.category));
      const heading = node('h2', item.title || 'Untitled draft'); heading.id = 'property-title';
      const price = node('p', undefined, 'price property-dialog__price');
      price.append(document.createTextNode(amount(item.price) + ' '), node('small', '/ month'));
      const facts = node('dl', undefined, 'fact-list');
      const mapState = mapController.hasLocation(item) ? mapController.isDraft(item) ? 'Your browser draft' : 'Provided with listing' : 'Not provided';
      const actions = node('div', undefined, 'dialog-actions');
      const sections = [];

      if (item.source === 'student') {
        for (const [label, value] of studentHousing.facts(item)) fact(facts, label, value);
        fact(facts, 'Map location', mapState);
        const owner = node('div', undefined, 'listing-owner listing-owner--detail');
        const ownerText = node('p');
        ownerText.append(document.createTextNode(`Posted by ${item.owner_name}`));
        ownerBadge(ownerText, item);
        ownerText.append(document.createTextNode(` · ${item.owner_university}`));
        const posted = helpers.postedLabel(item.created_at);
        if (posted) ownerText.append(node('span', posted, 'listing-owner__posted'));
        owner.append(profileExtras.avatar(item.owner_name, extra.owner_photo, 'roommate-avatar owner-avatar'), ownerText);
        sections.push(owner);
        if (extra.flatmate_wanted) {
          const flatmate = node('section', undefined, 'property-dialog__section flatmate-note');
          flatmate.append(flatmateBadge(), node('p', `${item.owner_name} is looking for a flatmate to share this place.`));
          if (extra.owner_profile) {
            const profileLink = node('a', 'See their roommate profile', 'button secondary button-sm');
            profileLink.href = `match.html?profile=${encodeURIComponent(extra.owner_profile)}`;
            flatmate.append(profileLink);
          }
          sections.push(flatmate);
        }
        const about = node('section', undefined, 'property-dialog__section');
        about.append(node('h3', 'About this place'), node('p', item.description || 'No description provided.'));
        const terms = node('section', undefined, 'property-dialog__section');
        terms.append(node('h3', 'House rules and rental terms'), node('p', item.terms || 'Ask the poster about rental terms.'));
        const trust = node('section', undefined, 'property-dialog__section');
        trust.append(node('h3', 'Source and contact'),
          node('p', 'University email verified. Room details and photos come from the poster. SubletCampus has not inspected the property. View any room in person before paying.'));
        const link = studentHousing.sourceLink(item);
        if (link) trust.append(link);
        sections.push(about, terms, trust);
      } else {
        fact(facts, 'Monthly rent', amount(item.price));
        fact(facts, 'Room type', typeLabels[item.category] || item.category);
        fact(facts, 'Nearby university', item.university);
        fact(facts, 'Map location', mapState);
        const about = node('section', undefined, 'property-dialog__section');
        about.append(node('h3', 'About this place'), node('p', item.details || 'No description provided.'));
        const source = node('section', undefined, 'property-dialog__section');
        source.append(node('h3', 'Source and contact'), node('p', item.source === 'sample'
          ? 'Sample property. Photos, distances and prices are illustrative. It is here to show how the search works.'
          : 'Approved database record. Approval does not verify that a property is genuine. View any room in person before paying.'),
        node('p', 'Owner contact details are not available for this listing.', 'muted'));
        sections.push(about, source);
      }

      if (isMine(item)) {
        const edit = node('button', undefined, 'button'); edit.type = 'button';
        edit.append(icon('pencil'), document.createTextNode('Edit listing'));
        edit.addEventListener('click', () => { dialog.close(); openEditor(item); });
        actions.append(edit);
        const promote = promoter?.ownerButton(item);
        if (promote) actions.append(promote);
      } else if (item.source === 'student') {
        const request = studentHousing.requestControls(item);
        body.append(request.status);
        actions.append(request.button);
      }
      if (!isMine(item)) {
        const save = node('button', undefined, 'button secondary'); save.type = 'button';
        const paintSave = () => {
          save.replaceChildren(icon(savedItem(item) ? 'bookmark-check' : 'bookmark'), document.createTextNode(savedItem(item) ? 'Saved' : 'Save'));
          save.setAttribute('aria-pressed', String(savedItem(item)));
        };
        paintSave();
        save.addEventListener('click', () => { toggle(item, true); paintSave(); });
        actions.prepend(save);
      }
      const located = mapController.hasLocation(item);
      if (located || item.source !== 'student') {
        const mapButton = node('button', undefined, 'button secondary'); mapButton.type = 'button';
        mapButton.append(icon('map-pin'), document.createTextNode(located ? 'Show on map' : 'Choose a location draft'));
        mapButton.addEventListener('click', () => { dialog.close(); located ? mapController.locate(item) : mapController.choose(item); });
        actions.append(mapButton);
      }
      const done = node('button', 'Close', 'button secondary'); done.type = 'button';
      done.addEventListener('click', () => dialog.close());
      actions.append(done);
      const more = node('div', undefined, 'dialog-links');
      const share = node('button', undefined, 'text-button dialog-link'); share.type = 'button';
      share.append(icon('link', 'icon icon-sm'), node('span', 'Copy link'));
      share.addEventListener('click', () => copyLink(item, share));
      more.append(share);
      if (item.source === 'student' && !isMine(item) && extrasAvailable) {
        const report = node('button', undefined, 'text-button dialog-link report-link'); report.type = 'button';
        report.append(icon('flag', 'icon icon-sm'), document.createTextNode('Report this listing'));
        report.addEventListener('click', () => window.SubletReport.open({ client: window.SubletAuth.client, type: 'listing', id: item.rawId, name: item.title }));
        more.append(report);
      }
      body.append(more);
      body.prepend(meta, heading, price, facts, ...sections);
      body.append(actions);
      dialog.append(top, body);
      await openDialog(dialog, done);
    });
  }
  const mapController = window.SubletHousingMap.create({
    onChange: () => render(), onDetails: showDetails,
    onSelect: item => {
      for (const card of $('listingsGrid').children) card.classList.toggle('map-selected', card.dataset.listingId === item.id);
      const card = [...$('listingsGrid').children].find(card => card.dataset.listingId === item.id);
      if (card) { card.scrollIntoView({ block: 'nearest', behavior: 'auto' }); card.focus({ preventScroll: true }); }
    }
  });

  // ---------- saved housing (browser only) ----------

  try {
    const parsed = JSON.parse(localStorage.getItem(savedKey) || '[]');
    if (!Array.isArray(parsed) || parsed.some(item => !item || typeof item !== 'object' ||
      typeof item.university !== 'string' || !['number', 'string'].includes(typeof item.price))) throw new Error('Invalid saved data');
    saved = parsed.map((item, index) => {
      const price = typeof item.price === 'number' ? item.price : Number(item.price.replace(/[^0-9.]/g, ''));
      if (item.university === 'Narhoz') item = { ...item, university: 'Narxoz' };
      if (item.id === 'sample:narhoz') item = { ...item, id: 'sample:narxoz' };
      if (!Number.isFinite(price) || price < 0) throw new Error('Invalid saved price');
      const known = samples.find(row => row.university === item.university && row.price === price);
      return known || { id: String(item.id || `legacy:${index}`), title: String(item.title || 'Previously saved housing'),
        university: item.university, category: String(item.category || 'Other'), price,
        details: String(item.details || ''), source: String(item.source || 'legacy') };
    });
    saved = saved.filter((item, index, all) => all.findIndex(row => row.id === item.id) === index);
  } catch (_) {
    storageError = true;
    $('savedNotice').textContent = 'Saved housing could not be read. Existing data has been left untouched. Saving is unavailable until browser storage is repaired.';
  }
  // Only the summary is stored, never signed photo links or owner ids.
  function savedSummary(item) {
    const { id, title, university, category, price, details, source } = item;
    return { id, title, university, category, price, details, source };
  }
  function writeSaved(next) {
    if (storageError) { message('Saved housing unavailable', $('savedNotice').textContent); return false; }
    try { localStorage.setItem(savedKey, JSON.stringify(next.map(savedSummary))); saved = next; return true; }
    catch (_) { message('Could not save changes', 'Browser storage may be full or disabled. Your existing saved housing has not been removed.'); return false; }
  }
  function savedItem(item) { return saved.some(row => row.id === item.id); }
  function toggle(item, fromDialog = false) {
    const removing = savedItem(item);
    if (!writeSaved(removing ? saved.filter(row => row.id !== item.id) : [...saved, savedSummary(item)])) return;
    const active = document.activeElement;
    const focusId = active && active.dataset.saveId;
    const fromSaved = active && $('savedHousingList').contains(active);
    render();
    $('actionStatus').textContent = `${item.title} ${removing ? 'removed from' : 'added to'} saved housing.`;
    if (fromDialog) return;
    const scope = fromSaved ? $('savedHousingList') : $('listingsGrid');
    const replacement = [...scope.querySelectorAll('[data-save-id]')].find(button => button.dataset.saveId === focusId);
    if (replacement) replacement.focus(); else $('savedHeading').focus();
  }
  function saveButton(item, inSaved = false) {
    const isSaved = savedItem(item);
    const button = inSaved ? node('button', 'Remove', 'button secondary button-sm') : node('button', undefined, 'button listing-save');
    if (!inSaved) button.append(icon(isSaved ? 'bookmark-check' : 'bookmark'));
    button.type = 'button'; button.dataset.saveId = item.id;
    button.setAttribute('aria-label', `${inSaved || isSaved ? 'Remove' : 'Save'} ${item.title}`);
    if (!inSaved) { button.setAttribute('aria-pressed', String(isSaved)); button.title = isSaved ? 'Saved' : 'Save'; }
    button.addEventListener('click', () => toggle(item)); return button;
  }

  // ---------- cards ----------

  function statusBadge(item) {
    return node('span', studentHousing.statusLabels[item.status] || item.status, `badge status-${item.status}`);
  }
  function ownerActions(item) {
    const row = node('div', undefined, 'owner-actions');
    const quick = (label, iconName, nextStatus) => {
      const button = node('button', undefined, 'button secondary button-sm'); button.type = 'button';
      button.append(icon(iconName), document.createTextNode(label));
      button.addEventListener('click', async () => {
        button.disabled = true;
        if (await studentHousing.setStatus(item, nextStatus)) await afterSave(`${item.title || 'Listing'} is now ${studentHousing.statusLabels[nextStatus].toLowerCase()}.`);
        button.disabled = false;
      });
      return button;
    };
    const edit = node('button', undefined, 'button button-sm'); edit.type = 'button';
    edit.append(icon('pencil'), document.createTextNode('Edit'));
    edit.addEventListener('click', () => openEditor(item));
    row.append(edit);
    if (item.status !== 'published') row.append(quick('Publish', 'play', 'published'));
    if (item.status === 'published') row.append(quick('Pause', 'pause', 'paused'));
    if (item.status !== 'taken') row.append(quick('Mark taken', 'circle-check', 'taken'));
    const promote = promoter?.ownerButton(item, true);
    if (promote) row.append(promote);
    return row;
  }
  function listingCard(item) {
    const card = node('article', undefined, 'listing-card');
    card.dataset.listingId = item.id; card.tabIndex = -1;
    const top = node('div', undefined, 'listing-media-wrap');
    const promoted = view !== 'mine' && promoter?.isPromoted(item);
    if (promoted) card.classList.add('is-promoted');
    top.append(media(item), view === 'mine' ? statusBadge(item) : promoted ? promoter.badge() : sourceBadge(item));
    if (!isMine(item)) top.append(saveButton(item));
    const count = photosFor(item).length;
    if (count > 1) top.append(node('span', `${count} photos`, 'photo-count'));
    if (extrasFor(item).flatmate_wanted) top.append(flatmateBadge());
    const body = node('div', undefined, 'listing-body');
    const price = node('p', undefined, 'price');
    price.append(document.createTextNode(amount(item.price) + ' '), node('small', '/ month'));
    const meta = node('p', undefined, 'listing-meta');
    meta.append(node('span', item.university || 'University not added'), node('span', typeLabels[item.category] || item.category));
    body.append(price, node('h3', item.title || 'Untitled draft'), meta);
    if (item.source === 'student') {
      body.append(node('p', `${item.area || 'Area not added'}. Available from ${item.available_from ? new Date(`${item.available_from}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : 'a flexible date'}.`, 'listing-details'));
      const owner = node('p', undefined, 'listing-owner');
      owner.append(document.createTextNode(`Posted by ${item.owner_name}`));
      ownerBadge(owner, item);
      const posted = helpers.postedLabel(item.created_at);
      if (posted) owner.append(node('span', posted, 'listing-owner__posted'));
      body.append(owner);
    } else {
      body.append(node('p', item.details, 'listing-details'));
    }
    const located = mapController.hasLocation(item);
    const locationLabel = node('small', undefined, 'location-label');
    locationLabel.append(icon('map-pin', 'icon icon-sm'), document.createTextNode(located
      ? mapController.isDraft(item) ? 'Location draft saved in this browser' : 'Listing location available'
      : 'Location not provided'));
    body.append(locationLabel);
    if (view === 'mine') {
      body.append(ownerActions(item));
    } else {
      const footer = node('div', undefined, 'listing-footer');
      if (located || item.source !== 'student') {
        const mapButton = node('button', located ? 'Show on map' : 'Choose a location draft', 'text-button map-location-button');
        mapButton.type = 'button';
        mapButton.addEventListener('click', () => located ? mapController.locate(item) : mapController.choose(item));
        footer.append(mapButton);
      } else {
        footer.append(node('span'));
      }
      const details = node('button', 'View details', 'button button-sm'); details.type = 'button';
      details.setAttribute('aria-label', `View details for ${item.title}`);
      details.addEventListener('click', () => showDetails(item));
      footer.append(details);
      body.append(footer);
    }
    card.append(top, body);
    return card;
  }

  function render() {
    let filtered = currentItems().filter(item => item.source === 'student'
      ? helpers.matches(item, $('uniFilter').value, $('categoryFilter').value, $('searchInput').value)
      : matches(item, $('uniFilter').value, $('categoryFilter').value, $('searchInput').value));
    const sort = $('sortFilter').value;
    if (sort !== 'default') filtered.sort((a, b) => sort === 'low' ? a.price - b.price : b.price - a.price);
    else if (promoter && view !== 'mine') filtered = promoter.sortPromotedFirst(filtered);
    $('resultCount').textContent = `${filtered.length} ${filtered.length === 1 ? 'listing' : 'listings'}`;
    const empty = filtered.length === 0 && !(view === 'mine' && loadingStudent);
    $('noResults').hidden = !empty || (view === 'mine' && !myRooms.length);
    $('noListings').hidden = !(view === 'mine' && !myRooms.length && !loadingStudent);
    $('listingsGrid').replaceChildren(...filtered.map(listingCard));
    $('savedHousingList').replaceChildren();
    if (!saved.length) $('savedHousingList').append(node('p', storageError ? 'Saved housing unavailable.' : 'No saved housing yet. Use the bookmark on a room to keep it here.', 'muted'));
    for (const item of saved) {
      const row = node('article', undefined, 'saved-row');
      const known = explorable().find(candidate => candidate.id === item.id ||
        (item.id.startsWith('legacy:') && candidate.university === item.university && candidate.price === item.price));
      const info = node('div');
      const price = node('p', money(item.price), 'num');
      info.append(node('h3', known ? known.title : item.title), price, node('p', item.university, 'muted'));
      const tools = node('div', undefined, 'saved-row__tools');
      if (known) {
        const open = node('button', 'View', 'button secondary button-sm'); open.type = 'button';
        open.setAttribute('aria-label', `View ${known.title}`);
        open.addEventListener('click', () => showDetails(known));
        tools.append(open);
      }
      tools.append(saveButton(item, true));
      row.append(info, tools); $('savedHousingList').append(row);
    }
    renderRecent();
    mapController.update(view === 'mine' ? filtered.filter(item => item.status === 'published') : filtered);
  }

  function showStatus() {
    $('apiStatus').textContent = [studentStatus, databaseStatus].filter(Boolean).join(' ');
  }

  // ---------- loading ----------

  async function loadStudentRooms() {
    loadingStudent = true;
    try {
      const { items } = await studentHousing.load(false);
      studentRooms = items;
      await Promise.all([loadExtras(items), loadBadges(items), promoter ? promoter.load() : null]);
      studentStatus = items.length
        ? `${items.length} student ${items.length === 1 ? 'room' : 'rooms'} available.`
        : 'No student rooms posted yet. Be the first to post one.';
      for (const item of items) if (item.university && ![...$('uniFilter').options].some(option => option.value === item.university)) {
        const option = node('option', item.university); option.value = item.university; $('uniFilter').append(option);
      }
    } catch (error) {
      studentStatus = studentHousing.friendlyError(error, 'Student rooms could not be loaded.');
    } finally {
      loadingStudent = false;
      showStatus(); render();
    }
  }
  async function loadMyRooms() {
    try {
      myRooms = (await studentHousing.load(true)).items;
      await loadExtras(myRooms);
    } catch (error) {
      myRooms = [];
      if (view === 'mine') $('apiStatus').textContent = studentHousing.friendlyError(error, 'Your listings could not be loaded.');
    }
    $('mineCount').textContent = myRooms.length ? String(myRooms.length) : '';
    render();
  }
  async function loadListings() {
    if (loadingDatabase) return;
    loadingDatabase = true; $('retryApi').disabled = true;
    try {
      const { data, error } = await window.SubletAuth.client.from('listing')
        .select('id,created_at,title,address,price,housing_type,status').eq('status', 'approved');
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error('Invalid response');
      const records = data.map(databaseRecord).filter(Boolean);
      databaseRooms = [...new Map(records.map(item => [item.id, item])).values()];
      saved = saved.map(item => item.id.startsWith('legacy:') ?
        (databaseRooms.find(row => row.university === item.university && row.price === item.price) || item) : item);
      saved = saved.filter((item, index, all) => all.findIndex(row => row.id === item.id) === index);
      databaseStatus = databaseRooms.length ? `${databaseRooms.length} database ${databaseRooms.length === 1 ? 'record' : 'records'} loaded. Sample properties are labelled separately.` : 'Sample properties are shown after student rooms.';
    } catch (_) {
      databaseStatus = 'Database housing could not be loaded. Try again shortly.';
    } finally {
      loadingDatabase = false; $('retryApi').disabled = false;
      showStatus(); render();
    }
  }
  function refreshAll() {
    $('apiStatus').textContent = 'Loading housing. Sample rooms are available below.';
    return Promise.allSettled([loadStudentRooms(), loadListings(), loadMyRooms(), studentHousing.loadEnquiries()]);
  }

  // ---------- views and filters ----------

  function switchView(next) {
    view = next;
    $('exploreTab').setAttribute('aria-pressed', String(view === 'explore'));
    $('mineTab').setAttribute('aria-pressed', String(view === 'mine'));
    $('resultsHeading').firstChild.textContent = view === 'mine' ? 'My listings ' : 'Explore housing ';
    render();
  }
  function applySearch() {
    let query = location.search;
    try {
      const pending = sessionStorage.getItem('subletcampus.pendingSearch');
      sessionStorage.removeItem('subletcampus.pendingSearch');
      if (!query && pending) query = pending;
    } catch (_) { /* storage off: only the URL is used */ }
    const params = new URLSearchParams(query);
    const pick = (id, value) => {
      if (value && [...$(id).options].some(option => option.value === value)) $(id).value = value;
    };
    pick('uniFilter', params.get('university'));
    pick('categoryFilter', params.get('type'));
    const text = params.get('q');
    if (text) $('searchInput').value = text.slice(0, 80);
    if (params.get('view') === 'mine') switchView('mine');
    return params;
  }
  for (const id of ['uniFilter', 'categoryFilter', 'sortFilter']) $(id).addEventListener('change', render);
  $('searchInput').addEventListener('input', render);
  $('resetFilters').addEventListener('click', () => {
    $('uniFilter').value = 'All'; $('categoryFilter').value = 'All';
    $('sortFilter').value = 'default'; $('searchInput').value = ''; render();
  });
  $('exploreTab').addEventListener('click', () => switchView('explore'));
  $('mineTab').addEventListener('click', () => switchView('mine'));
  for (const id of ['postListing', 'postFirstListing']) $(id).addEventListener('click', () => openEditor());
  $('retryApi').addEventListener('click', refreshAll);
  $('refreshRequests').addEventListener('click', () => studentHousing.loadEnquiries());
  // Enquiries count as read once their list has been on screen.
  if ('IntersectionObserver' in window) {
    const enquiryWatcher = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) window.SubletNotices?.markSeen('enquiries');
    }, { threshold: 0.4 });
    enquiryWatcher.observe($('housingRequests'));
  }

  // Signed photo links last 15 minutes, so refresh them while the tab is open.
  const photoTimer = setInterval(async () => {
    if (document.hidden) return;
    await studentHousing.signPhotos([...studentRooms, ...myRooms]);
    render();
  }, 10 * 60 * 1000);
  window.addEventListener('pagehide', () => clearInterval(photoTimer), { once: true });

  const params = applySearch();
  render();
  await refreshAll();
  if (params.get('post') === '1') openEditor();
  const sharedRoom = params.get('room');
  if (sharedRoom) {
    const room = findRoom(sharedRoom);
    if (room) showDetails(room);
    else await message('Room not available', 'This room is no longer listed, or the poster is not visible to you.');
  }
})();
