// Student housing: listings that students post themselves.
// Everything goes through the housing RPCs in 005_real_housing.sql.
// campus.js owns the Find housing page and calls into this module for
// student rooms, the post form, My listings and room enquiries.

(function () {
  'use strict';

  const MAX_PHOTOS = 6;
  const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
  const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const SIGNED_URL_SECONDS = 900;
  const PAGE_SIZE = 60;
  const STATUS_LABELS = { draft: 'Draft', published: 'Published', paused: 'Paused', taken: 'Taken' };

  function create({ client, account, helpers, ui, onChange }) {
    const { node, icon, message, openDialog } = ui;
    const photoBucket = client.storage.from('housing-photos');

    // path -> { url, expiresAt }
    const signedUrls = new Map();
    let enquiries = [];
    let enquiriesBusy = false;

    // ---------- small helpers ----------

    function button(label, onClick, className = 'button secondary', iconName) {
      const element = node('button', undefined, className);
      element.type = 'button';
      if (iconName) element.append(icon(iconName));
      element.append(document.createTextNode(label));
      element.addEventListener('click', onClick);
      return element;
    }

    function formatMoney(value) {
      return `${Number(value).toLocaleString('en-US')} KZT`;
    }

    function formatDate(value) {
      if (!value) return 'Flexible';
      // Noon avoids the date slipping a day in odd time zones.
      return new Date(`${value}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    }

    async function rpc(name, args) {
      const { data, error } = await client.rpc(name, args);
      if (error) throw error;
      return data;
    }

    function friendlyError(error, fallback) {
      switch (error?.code) {
        case 'PGRST202':
        case '42883':
          return 'Student housing is not set up on the database yet. Migration 005_real_housing.sql still needs to run.';
        case 'P0001':
          return error.message;
        case '23514':
          return 'Complete the room details, availability and photo permission before publishing.';
        case '42501':
          return 'Your account cannot change this listing. Refresh and sign in again.';
        default:
          return fallback;
      }
    }

    // ---------- photos ----------

    async function signPhotos(rows) {
      const now = Date.now();
      const paths = [...new Set(rows.flatMap(row => row.photos || []))];
      const needSigning = paths.filter(path => {
        const cached = signedUrls.get(path);
        return !cached || cached.expiresAt < now;
      });
      if (!needSigning.length) return;

      const { data, error } = await photoBucket.createSignedUrls(needSigning, SIGNED_URL_SECONDS);
      if (error) return;

      // Treat the link as expired a minute early so we never render a dead one.
      const expiresAt = Date.now() + (SIGNED_URL_SECONDS - 60) * 1000;
      for (const photo of data || []) {
        if (photo.signedUrl) signedUrls.set(photo.path, { url: photo.signedUrl, expiresAt });
      }
    }

    // The page's gallery takes { full, card } objects. Student photos have
    // one size only, and a missing signed link becomes a placeholder.
    function photosOf(item) {
      return (item.photos || []).map(path => ({ full: signedUrls.get(path)?.url || '' }));
    }

    // Shrinks big phone photos before upload. Only the size changes,
    // the picture itself stays exactly what the poster took. Drawing to a
    // canvas also drops EXIF data such as GPS position.
    async function preparePhoto(file) {
      if (!PHOTO_TYPES.includes(file.type) || file.size > MAX_PHOTO_BYTES) {
        throw new Error('Use JPEG, PNG or WebP photos up to 8 MB each.');
      }

      const objectUrl = URL.createObjectURL(file);
      try {
        const img = new Image();
        img.src = objectUrl;
        await img.decode();

        const { naturalWidth: width, naturalHeight: height } = img;
        if (!width || width * height > 60000000) {
          throw new Error('This photo is too large to process.');
        }

        const scale = Math.min(1, 1800 / Math.max(width, height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);

        const context = canvas.getContext('2d');
        // White under transparent PNGs, otherwise they turn black as JPEG.
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0, canvas.width, canvas.height);

        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88));
        if (!blob) throw new Error('This photo could not be processed.');
        return blob;
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    }

    async function downloadPhotoFromUrl(url) {
      const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error('bad response');

      const type = response.headers.get('content-type')?.split(';')[0];
      if (!PHOTO_TYPES.includes(type)) throw new Error('not an image');
      if (Number(response.headers.get('content-length')) > MAX_PHOTO_BYTES) throw new Error('too big');

      // Read it in chunks so a lying content-length can't sneak a huge file in.
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > MAX_PHOTO_BYTES) {
          await reader.cancel();
          throw new Error('too big');
        }
        chunks.push(value);
      }
      return new File(chunks, `web-room-photo.${type.split('/')[1]}`, { type });
    }

    // ---------- loading listings ----------

    // Loads one page of rooms. mine = true gives every listing I own.
    async function load(mine, offset = 0) {
      const rows = await rpc('browse_housing', { p_mine: mine, p_limit: PAGE_SIZE, p_offset: offset });
      if (!Array.isArray(rows)) throw new Error('unexpected response');
      await signPhotos(rows);
      return { items: rows.map(helpers.record), more: rows.length === PAGE_SIZE };
    }

    // ---------- details dialog parts ----------

    function facts(item) {
      return [
        ['Monthly rent', formatMoney(item.price)],
        ['Deposit', item.deposit ? formatMoney(item.deposit) : 'None'],
        ['Area', item.area || 'Not added'],
        ['Room type', item.housing_type],
        ['Available from', formatDate(item.available_from)],
        ['Available until', formatDate(item.available_until)]
      ];
    }

    function sourceLink(item) {
      const source = helpers.safeSource(item.source_url);
      if (!source) return null;
      const link = node('a', 'Original listing or photo source');
      link.href = source;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      return link;
    }

    function requestControls(item, onSent) {
      const status = node('p', undefined, 'muted request-status');
      status.setAttribute('role', 'status');

      const send = button('Request contact', async () => {
        send.disabled = true;
        try {
          await rpc('request_housing', { p_listing: item.rawId });
          status.textContent = 'Request sent. Your university emails are shared once the poster accepts. Check Room enquiries for updates.';
          await loadEnquiries();
          if (onSent) onSent();
        } catch (error) {
          status.textContent = friendlyError(error, 'Request could not be sent. Try again.');
          send.disabled = false;
        }
      }, 'button', 'send');

      return { button: send, status };
    }

    // ---------- quick status changes from My listings ----------

    async function setStatus(item, nextStatus) {
      try {
        const data = { status: nextStatus };
        if (nextStatus === 'published') {
          const problem = helpers.validate({ ...item, price: Number(item.price), deposit: Number(item.deposit) }, true);
          if (problem) { await message('Finish this listing first', problem); return false; }
          if (!item.photos?.length) { await message('Finish this listing first', 'Add at least one room photo.'); return false; }
        }
        await rpc('save_housing', { p_id: item.rawId, p_data: data, p_revision: item.revision });
        return true;
      } catch (error) {
        await message('Could not update listing', friendlyError(error, 'Refresh My listings and try again.'));
        return false;
      }
    }

    // ---------- post / edit dialog ----------

    function openEditor(existing = null, extraFields = null) {
      const dialog = node('dialog', undefined, 'campus-dialog editor-dialog');
      const heading = node('h2', existing ? 'Manage your listing' : 'Post a room');
      heading.id = 'editor-title';
      dialog.setAttribute('aria-labelledby', heading.id);

      const close = node('button', undefined, 'button secondary button-icon button-sm editor-dialog__close');
      close.type = 'button';
      close.setAttribute('aria-label', 'Close');
      close.append(icon('x'));
      close.addEventListener('click', () => dialog.close());

      const intro = node('p', existing
        ? 'Changes go live as soon as you save a published listing.'
        : 'Drafts can be half done. Publishing needs the room details, a start date, at least one photo and the confirmation at the end.', 'muted');

      const form = node('form', undefined, 'editor-form');
      form.noValidate = false;
      const inputs = {};

      const listingId = existing?.rawId || crypto.randomUUID();
      let savedRow = existing ? { ...existing, id: existing.rawId } : null;
      let photoPaths = [...(existing?.photos || [])];
      let webPhotos = [];
      const uploaded = new WeakSet();
      let busy = false;

      function section(title, hint) {
        const block = node('fieldset', undefined, 'editor-section');
        block.append(node('legend', title));
        if (hint) block.append(node('p', hint, 'hint'));
        const grid = node('div', undefined, 'field-grid');
        block.append(grid);
        form.append(block);
        return grid;
      }

      function addField(grid, name, label, type = 'text', fullWidth = false) {
        const wrap = node('div', undefined, fullWidth ? 'field full' : 'field');
        const input = node(type === 'textarea' ? 'textarea' : 'input');
        if (type !== 'textarea') input.type = type;
        input.id = `listing-${name}`;
        input.name = name;
        input.value = existing?.[name] ?? '';
        const labelElement = node('label', label);
        labelElement.htmlFor = input.id;
        wrap.append(labelElement, input);
        grid.append(wrap);
        inputs[name] = input;
        return input;
      }

      function addRoomTypeSelect(grid) {
        const wrap = node('div', undefined, 'field');
        const select = node('select');
        select.id = 'listing-housing_type';
        const labelElement = node('label', 'Room type');
        labelElement.htmlFor = select.id;
        for (const type of helpers.types) {
          const option = node('option', type);
          option.value = type;
          select.append(option);
        }
        select.value = existing?.housing_type || 'Shared';
        wrap.append(labelElement, select);
        grid.append(wrap);
        inputs.housing_type = select;
      }

      const about = section('The room');
      addField(about, 'title', 'Listing title', 'text', true).maxLength = 120;
      addField(about, 'description', 'About the room', 'textarea', true).maxLength = 3000;
      addField(about, 'area', 'Area or nearby street').maxLength = 160;
      addField(about, 'university', 'Nearby university').maxLength = 80;
      if (!existing) inputs.university.value = account.university || '';
      addRoomTypeSelect(about);

      const money = section('Rent and dates');
      for (const [name, label] of [['price', 'Monthly rent (KZT)'], ['deposit', 'Deposit (KZT)']]) {
        const input = addField(money, name, label, 'number');
        input.min = '0';
        input.max = '100000000';
        input.step = '1';
        input.inputMode = 'numeric';
        if (!existing) input.value = '0';
      }
      addField(money, 'available_from', 'Available from', 'date');
      addField(money, 'available_until', 'Available until (optional)', 'date');

      const place = section('Map location', 'Optional. Copy the coordinates from 2GIS or any map app. Leave both blank to keep the room off the map.');
      addField(place, 'latitude', 'Latitude', 'number').step = 'any';
      addField(place, 'longitude', 'Longitude', 'number').step = 'any';
      inputs.latitude.placeholder = '43.238949';
      inputs.longitude.placeholder = '76.889709';

      const terms = section('Rules and source');
      addField(terms, 'terms', 'House rules and rental terms', 'textarea', true).maxLength = 1000;
      addField(terms, 'source_url', 'Original listing or photo source link (optional)', 'url', true).maxLength = 1000;

      // Fields added by later migrations (006 adds the flatmate option).
      const extras = extraFields ? extraFields(form, existing) : null;

      // --- photos ---
      const photoBlock = node('fieldset', undefined, 'editor-section');
      photoBlock.append(node('legend', 'Room photos'),
        node('p', 'Upload real photos of this room. The first one is the cover. JPEG, PNG or WebP, up to 8 MB each, 6 per listing. Large photos are resized before upload.', 'hint'));

      const photoStrip = node('div', undefined, 'photo-strip');

      const fileLabel = node('label', undefined, 'file-picker');
      const fileInput = node('input');
      fileInput.type = 'file';
      fileInput.accept = PHOTO_TYPES.join(',');
      fileInput.multiple = true;
      fileInput.className = 'sr-only';
      fileLabel.append(icon('image-plus'), node('span', 'Choose photos'), fileInput);

      const photoStatus = node('p', undefined, 'hint');
      photoStatus.setAttribute('role', 'status');
      fileInput.addEventListener('change', () => {
        const count = fileInput.files.length;
        photoStatus.textContent = `${count} ${count === 1 ? 'photo' : 'photos'} selected. They upload when you save.`;
      });

      const urlRow = node('div', undefined, 'url-import');
      const urlInput = node('input');
      urlInput.type = 'url';
      urlInput.placeholder = 'https://…/room-photo.jpg';
      urlInput.setAttribute('aria-label', 'Direct photo link');
      const importButton = button('Import from link', async () => {
        const url = helpers.safeSource(urlInput.value.trim());
        if (!url) {
          photoStatus.textContent = 'Enter an HTTPS link to the room photo.';
          return;
        }
        importButton.disabled = true;
        try {
          webPhotos.push(await downloadPhotoFromUrl(url));
          if (!inputs.source_url.value) inputs.source_url.value = url;
          photoStatus.textContent = `${webPhotos.length} linked ${webPhotos.length === 1 ? 'photo' : 'photos'} ready for upload.`;
          urlInput.value = '';
        } catch (_) {
          photoStatus.textContent = 'That site blocks direct downloads or the file type is not supported. Save the photo to your device first, then choose it above.';
        } finally {
          importButton.disabled = false;
        }
      }, 'button secondary button-sm');
      urlRow.append(urlInput, importButton);

      photoBlock.append(photoStrip, fileLabel, photoStatus, urlRow);
      form.append(photoBlock);

      function photoTile(path, index) {
        const tile = node('div', undefined, 'photo-tile');
        const url = signedUrls.get(path)?.url;
        if (url) {
          const img = node('img');
          img.src = url;
          img.alt = `Room photo ${index + 1}`;
          tile.append(img);
        } else {
          tile.append(node('span', 'Photo unavailable', 'photo-tile__missing'));
        }
        if (index === 0) tile.append(node('span', 'Cover', 'badge photo-tile__cover'));
        const tools = node('div', undefined, 'photo-tile__tools');
        if (index > 0) {
          tools.append(button('Make cover', () => {
            photoPaths.splice(index, 1);
            photoPaths.unshift(path);
            drawPhotoStrip();
          }, 'text-button'));
        }
        tools.append(button('Remove', () => {
          photoPaths = photoPaths.filter(other => other !== path);
          drawPhotoStrip();
        }, 'text-button'));
        tile.append(tools);
        return tile;
      }

      function drawPhotoStrip() {
        photoStrip.replaceChildren(...photoPaths.map(photoTile));
        photoStrip.hidden = !photoPaths.length;
      }
      drawPhotoStrip();

      // --- consent ---
      const consentLabel = node('label', undefined, 'check-row');
      const consentBox = node('input');
      consentBox.type = 'checkbox';
      consentBox.id = 'listing-consent';
      consentBox.checked = Boolean(existing?.rights_confirmed);
      consentLabel.append(consentBox, node('span',
        'I can offer this room, the photos are of this property and I have the right to use them. Publishing shows my display name and university to signed-in students.'));
      form.append(consentLabel);

      const formStatus = node('p', undefined, 'form-status');
      formStatus.setAttribute('role', 'status');
      form.append(formStatus);

      // --- actions ---
      const actions = node('div', undefined, 'dialog-actions editor-actions');
      const isPublished = existing?.status === 'published';
      if (existing) {
        if (existing.status !== 'paused') actions.append(button('Pause listing', () => submit('paused'), 'button button-ghost', 'pause'));
        if (existing.status !== 'taken') actions.append(button('Mark as taken', () => submit('taken'), 'button button-ghost', 'circle-check'));
      }
      if (!isPublished) actions.append(button('Save draft', () => submit('draft')));
      actions.append(button(isPublished ? 'Save changes' : 'Publish listing', () => submit('published'), 'button'));
      form.append(actions);

      dialog.append(close, heading, intro, form);

      form.addEventListener('submit', event => event.preventDefault());
      form.addEventListener('input', () => {
        if (!busy) formStatus.textContent = '';
      });

      // Don't let Esc or the close button end the dialog mid-upload.
      dialog.addEventListener('cancel', event => {
        if (busy) event.preventDefault();
      });
      close.addEventListener('click', event => {
        if (!busy) return;
        event.stopImmediatePropagation();
        event.preventDefault();
      }, true);

      function setFormDisabled(disabled) {
        form.querySelectorAll('button, input, textarea, select').forEach(element => { element.disabled = disabled; });
        close.disabled = disabled;
      }

      function readForm(nextStatus) {
        const data = {};
        for (const [name, input] of Object.entries(inputs)) data[name] = input.value.trim();
        data.price = Number(data.price);
        data.deposit = Number(data.deposit);
        data.latitude = data.latitude === '' ? null : Number(data.latitude);
        data.longitude = data.longitude === '' ? null : Number(data.longitude);
        data.available_from = data.available_from || null;
        data.available_until = data.available_until || null;
        data.rights_confirmed = consentBox.checked;
        data.status = nextStatus;
        data.photos = photoPaths;
        return data;
      }

      async function uploadPendingPhotos(files) {
        for (const file of files) {
          if (uploaded.has(file)) continue;

          formStatus.textContent = `Preparing and uploading ${file.name}…`;
          const blob = await preparePhoto(file);
          const path = `${account.user_id}/${listingId}/${crypto.randomUUID()}.jpg`;

          const { error } = await photoBucket.upload(path, blob, { contentType: 'image/jpeg', upsert: false });
          if (error) throw error;

          photoPaths.push(path);
          uploaded.add(file);

          // Attach each photo as soon as it lands, so a later failure
          // doesn't leave already-uploaded photos orphaned.
          savedRow = await rpc('save_housing', { p_id: listingId, p_data: { photos: photoPaths }, p_revision: savedRow.revision });
        }
      }

      async function submit(nextStatus) {
        if (busy || !form.reportValidity()) return;

        const data = readForm(nextStatus);
        const problem = helpers.validate(data, nextStatus === 'published');
        if (problem) {
          formStatus.textContent = problem;
          return;
        }

        const pendingFiles = [...fileInput.files, ...webPhotos].filter(file => !uploaded.has(file));
        if (photoPaths.length + pendingFiles.length > MAX_PHOTOS) {
          formStatus.textContent = 'Choose at most 6 photos in total.';
          return;
        }
        if (nextStatus === 'published' && !photoPaths.length && !pendingFiles.length) {
          formStatus.textContent = 'Add at least one room photo.';
          return;
        }

        busy = true;
        setFormDisabled(true);

        try {
          // Photos can only be uploaded under a listing that exists,
          // so a brand new listing gets an empty draft row first.
          if (!savedRow) {
            savedRow = await rpc('save_housing', { p_id: listingId, p_data: { status: 'draft' }, p_revision: null });
          }

          await uploadPendingPhotos(pendingFiles);
          fileInput.value = '';
          webPhotos = [];
          data.photos = photoPaths;

          formStatus.textContent = 'Saving listing…';
          savedRow = await rpc('save_housing', { p_id: listingId, p_data: data, p_revision: savedRow.revision });
          if (extras) await extras.save(listingId);
          await signPhotos([savedRow]);

          busy = false;
          dialog.close();
          await onChange(nextStatus === 'published' ? 'Your listing is published.' : `Listing saved as ${STATUS_LABELS[nextStatus].toLowerCase()}.`);
        } catch (error) {
          const fallback = error instanceof Error && error.message
            ? error.message
            : 'Upload or save failed. Your draft is kept. Refresh first if you edited it in another tab.';
          formStatus.textContent = friendlyError(error, fallback);
          await signPhotos([{ photos: photoPaths }]);
          drawPhotoStrip();
        } finally {
          busy = false;
          setFormDisabled(false);
        }
      }

      openDialog(dialog, inputs.title);
      return dialog;
    }

    // ---------- enquiries ----------

    async function loadEnquiries() {
      const box = document.getElementById('housingRequests');
      if (enquiriesBusy || !box) return enquiries;
      enquiriesBusy = true;
      try {
        enquiries = await rpc('my_housing_requests');
        renderEnquiries();
      } catch (error) {
        box.replaceChildren(node('p', friendlyError(error, 'Enquiries could not be loaded. Refresh to try again.'), 'muted'));
      } finally {
        enquiriesBusy = false;
      }
      return enquiries;
    }

    function enquiryActionButton(enquiry, label, action, actionsBox) {
      return button(label, async () => {
        actionsBox.querySelectorAll('button').forEach(element => { element.disabled = true; });
        try {
          await rpc('respond_housing', { p_request: enquiry.id, p_action: action });
          await loadEnquiries();
        } catch (error) {
          await message('Could not update request', friendlyError(error, 'Refresh your enquiries and try again.'));
          actionsBox.querySelectorAll('button').forEach(element => { element.disabled = false; });
        }
      }, action === 'accept' ? 'button button-sm' : 'button secondary button-sm');
    }

    function enquiryRow(enquiry) {
      const row = node('article', undefined, 'enquiry-row');
      const info = node('div');
      const status = node('span', STATUS_LABELS[enquiry.status] || enquiry.status.charAt(0).toUpperCase() + enquiry.status.slice(1), `badge status-${enquiry.status}`);
      info.append(status, node('h3', enquiry.title || 'Room listing'),
        node('p', `${enquiry.incoming ? 'From' : 'To'} ${enquiry.other_name || 'Student'}`, 'muted'));

      if (enquiry.contact_email) {
        const mail = node('a', enquiry.contact_email, 'enquiry-row__email');
        mail.href = `mailto:${encodeURIComponent(enquiry.contact_email)}`;
        info.append(mail);
      }

      const actionsBox = node('div', undefined, 'enquiry-row__actions');
      if (enquiry.status === 'pending' && enquiry.incoming) {
        actionsBox.append(
          enquiryActionButton(enquiry, 'Accept', 'accept', actionsBox),
          enquiryActionButton(enquiry, 'Decline', 'decline', actionsBox));
      } else if (enquiry.status === 'pending') {
        actionsBox.append(enquiryActionButton(enquiry, 'Cancel request', 'cancel', actionsBox));
      } else if (enquiry.status === 'accepted') {
        actionsBox.append(enquiryActionButton(enquiry, 'End connection', 'cancel', actionsBox));
      }
      row.append(info, actionsBox);
      return row;
    }

    function renderEnquiries() {
      const box = document.getElementById('housingRequests');
      if (!box) return;
      if (!enquiries.length) {
        box.replaceChildren(node('p', 'No room enquiries yet. Requests you send or receive show up here.', 'muted'));
        return;
      }
      box.replaceChildren(...enquiries.map(enquiryRow));
    }

    return {
      statusLabels: STATUS_LABELS,
      load,
      signPhotos,
      photosOf,
      facts,
      sourceLink,
      requestControls,
      setStatus,
      openEditor,
      loadEnquiries,
      pendingIncoming: () => enquiries.filter(enquiry => enquiry.incoming && enquiry.status === 'pending').length,
      friendlyError
    };
  }

  window.SubletStudentHousing = { create };
})();
