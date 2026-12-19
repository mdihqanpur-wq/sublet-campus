// Team moderation page. Nothing here is trusted on its own: every database
// function checks is_admin() before it acts, and account actions go through
// the backend, which checks again and holds the service key.
(async () => {
  'use strict';

  const auth = window.SubletAuth;
  const client = auth?.client;
  const apiBase = window.SUBLET_ADMIN_CONFIG?.apiBase || '';
  const $ = id => document.getElementById(id);
  const DAY = 24 * 60 * 60 * 1000;
  const PAGE = 25;

  function leave() {
    location.replace('index.html');
  }

  let account = null;
  try {
    account = await auth.ready;
  } catch (_) {
    account = null;
  }
  if (!account || !client) {
    leave();
    return;
  }
  try {
    const { data, error } = await client.rpc('admin_whoami');
    if (error || !data?.is_admin || data.user_id !== account.user_id) {
      leave();
      return;
    }
  } catch (_) {
    leave();
    return;
  }
  $('authLoading').remove();
  $('main').hidden = false;

  // ---------- small helpers ----------

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined && text !== null) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function button(label, handler, className = 'button secondary button-sm') {
    const element = node('button', label, className);
    element.type = 'button';
    element.addEventListener('click', handler);
    return element;
  }

  function formatDate(value, withTime = false) {
    if (!value) return 'Never';
    const options = { day: 'numeric', month: 'short', year: 'numeric' };
    if (withTime) Object.assign(options, { hour: '2-digit', minute: '2-digit' });
    return new Date(value).toLocaleString('en-GB', options);
  }

  function age(value) {
    if (!value) return '';
    const days = Math.floor((Date.now() - new Date(value).valueOf()) / DAY);
    if (days < 1) return 'today';
    if (days < 30) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
    const months = Math.floor(days / 30);
    if (months < 12) return `${months} ${months === 1 ? 'month' : 'months'} ago`;
    const years = Math.floor(months / 12);
    return `${years} ${years === 1 ? 'year' : 'years'} ago`;
  }

  function fullName(person) {
    return [person.first_name, person.last_name].filter(Boolean).join(' ');
  }

  const stateLabels = { active: 'Active', suspended: 'Suspended', banned: 'Banned', closed: 'Closed' };

  function stateBadge(state, bannedUntil) {
    const text = state === 'suspended' && bannedUntil ? `Suspended until ${formatDate(bannedUntil)}` : stateLabels[state] || state;
    return node('span', text, `badge admin-state admin-state--${state}`);
  }

  function statusBadge(status) {
    return node('span', status ? status.replace(/_/g, ' ') : 'none', `badge status-${status} admin-status`);
  }

  function nameLine(tag, name, verified) {
    const element = node(tag, name || 'No display name');
    if (verified) element.append(' ', window.SubletBadge.element());
    return element;
  }

  function fact(list, label, value) {
    list.append(node('dt', label), node('dd', value === null || value === undefined || value === '' ? 'Not added' : String(value)));
  }

  function showStatus(text) {
    $('adminStatus').textContent = text || '';
  }

  function errorText(error, fallback) {
    return auth.publicError ? auth.publicError(error, error?.message || fallback) : error?.message || fallback;
  }

  async function rpc(name, args) {
    const { data, error } = await client.rpc(name, args);
    if (error) throw error;
    return data;
  }

  async function backend(path, body) {
    if (!apiBase) throw new Error('The backend address is missing from admin-config.js.');
    const { data } = await client.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) throw new Error('Sign in again to continue.');
    const response = await fetch(apiBase + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body || {}),
      credentials: 'omit',
      referrerPolicy: 'no-referrer'
    });
    let result = {};
    try {
      result = await response.json();
    } catch (_) {
      result = {};
    }
    if (!response.ok || result.status !== 'success') throw new Error(result.message || 'The server did not answer. Try again shortly.');
    return result;
  }

  // ---------- photos ----------

  const photoLinks = new Map();

  async function loadPhotos(items) {
    const wanted = items.filter(item => item.path && !photoLinks.has(`${item.bucket}:${item.path}`)).slice(0, 50);
    if (!wanted.length) return;
    try {
      const { urls } = await backend('/photo-urls', { items: wanted });
      for (const [key, url] of Object.entries(urls || {})) photoLinks.set(key, url);
    } catch (_) {
      // Photos stay as placeholders; the rest of the page still works.
    }
  }

  function photo(bucket, path, name, className = 'admin-photo') {
    const url = path && photoLinks.get(`${bucket}:${path}`);
    if (url) {
      const image = node('img', undefined, className);
      image.src = url;
      image.alt = name ? `Photo of ${name}` : 'Listing photo';
      image.loading = 'lazy';
      image.referrerPolicy = 'no-referrer';
      return image;
    }
    const placeholder = node('span', path ? 'Photo not loaded' : (name || '?').trim().charAt(0).toUpperCase() || '?', `${className} admin-photo--empty`);
    placeholder.setAttribute('aria-hidden', 'true');
    return placeholder;
  }

  // ---------- the action dialog ----------

  const dialog = $('actionDialog');

  // Asks for a reason (and a date or a typed email when needed).
  // Resolves with the answers, or null when the admin cancels.
  function askAction(options) {
    const {
      title, text, confirmLabel = 'Confirm', danger = false, suspend = false,
      confirmEmail = null, reasonRequired = true, reasonLabel = 'Reason'
    } = options;
    $('actionTitle').textContent = title;
    $('actionText').textContent = text || '';
    $('actionText').hidden = !text;
    $('suspendFields').hidden = !suspend;
    $('confirmField').hidden = !confirmEmail;
    $('confirmTarget').textContent = confirmEmail || '';
    $('confirmEmail').value = '';
    $('actionReason').value = '';
    $('actionReasonLabel').textContent = reasonRequired ? reasonLabel : `${reasonLabel} (optional)`;
    $('actionError').textContent = '';
    $('actionConfirm').textContent = confirmLabel;
    $('actionConfirm').className = danger ? 'button admin-danger' : 'button';
    dialog.querySelector('input[name="suspendFor"][value="1"]').checked = true;
    $('suspendUntil').hidden = true;
    $('suspendUntil').value = '';
    const tomorrow = new Date(Date.now() + DAY);
    const yearAhead = new Date(Date.now() + 364 * DAY);
    $('suspendUntil').min = tomorrow.toISOString().slice(0, 10);
    $('suspendUntil').max = yearAhead.toISOString().slice(0, 10);

    return new Promise(resolve => {
      const previous = document.activeElement;
      function finish(result) {
        $('actionForm').removeEventListener('submit', submit);
        $('actionCancel').removeEventListener('click', cancel);
        dialog.removeEventListener('cancel', cancel);
        dialog.close();
        if (previous?.isConnected) previous.focus();
        resolve(result);
      }
      function cancel(event) {
        event?.preventDefault();
        finish(null);
      }
      function submit(event) {
        event.preventDefault();
        const reason = $('actionReason').value.trim();
        if (reasonRequired && reason.length < 3) {
          $('actionError').textContent = 'Type a reason for this action.';
          $('actionReason').focus();
          return;
        }
        if (confirmEmail && $('confirmEmail').value.trim().toLowerCase() !== confirmEmail.toLowerCase()) {
          $('actionError').textContent = 'The email does not match.';
          $('confirmEmail').focus();
          return;
        }
        let until = null;
        if (suspend) {
          const choice = dialog.querySelector('input[name="suspendFor"]:checked').value;
          if (choice === 'custom') {
            const picked = $('suspendUntil').value;
            const date = picked ? new Date(`${picked}T12:00:00`) : null;
            if (!date || date.valueOf() < Date.now() + 2 * 60 * 60 * 1000 || date > yearAhead) {
              $('actionError').textContent = 'Choose an end date between tomorrow and one year from now.';
              $('suspendUntil').focus();
              return;
            }
            until = date.toISOString();
          } else {
            until = new Date(Date.now() + Number(choice) * DAY).toISOString();
          }
        }
        finish({ reason, until, confirm: $('confirmEmail').value.trim() });
      }
      $('actionForm').addEventListener('submit', submit);
      $('actionCancel').addEventListener('click', cancel);
      dialog.addEventListener('cancel', cancel);
      dialog.showModal();
      (confirmEmail ? $('confirmEmail') : $('actionReason')).focus();
    });
  }

  dialog.querySelectorAll('input[name="suspendFor"]').forEach(input => {
    input.addEventListener('change', () => {
      $('suspendUntil').hidden = input.value !== 'custom' || !input.checked;
      if (!$('suspendUntil').hidden) $('suspendUntil').focus();
    });
  });

  // Runs one action, reports the result and reloads the screen.
  async function perform(trigger, work, done, reload) {
    if (trigger) trigger.disabled = true;
    showStatus('Working…');
    try {
      await work();
      showStatus(done);
      await Promise.all([reload ? reload() : null, loadCounts()]);
    } catch (error) {
      showStatus(errorText(error, 'The action failed. Nothing was changed.'));
      if (trigger?.isConnected) trigger.disabled = false;
    }
  }

  // ---------- screens ----------

  const loaders = {};
  let currentScreen = 'overview';

  function show(screen) {
    currentScreen = screen;
    document.querySelectorAll('.admin-screen').forEach(section => { section.hidden = section.id !== `screen-${screen}`; });
    const tab = screen === 'user' ? 'users' : screen;
    document.querySelectorAll('.admin-tabs [data-screen]').forEach(item => item.setAttribute('aria-pressed', String(item.dataset.screen === tab)));
    showStatus('');
    if (loaders[screen]) loaders[screen]();
  }

  document.querySelectorAll('.admin-tabs [data-screen]').forEach(item => {
    item.addEventListener('click', () => show(item.dataset.screen));
  });

  // Overview

  async function loadCounts() {
    try {
      const stats = await rpc('admin_overview');
      setCount('reports', stats.open_reports);
      setCount('verification', stats.pending_verifications);
      stats.pending_payments = await countPendingPayments();
      setCount('payments', stats.pending_payments);
      return stats;
    } catch (_) {
      return null;
    }
  }

  async function countPendingPayments() {
    try {
      const rows = await rpc('admin_promotions', { p_status: 'pending' });
      return rows.length;
    } catch (_) {
      return 0;
    }
  }

  function setCount(name, value) {
    const holder = document.querySelector(`[data-count="${name}"]`);
    if (holder) holder.textContent = value ? String(value) : '';
  }

  loaders.overview = async () => {
    const holder = $('overviewStats');
    holder.replaceChildren(node('p', 'Loading…', 'muted'));
    const stats = await loadCounts();
    if (!stats) {
      holder.replaceChildren(node('p', 'The numbers could not be loaded. Check that migration 007 is installed.', 'muted'));
      return;
    }
    // Every Supabase sign-up (010). Without that migration the tile is skipped.
    let signups = null;
    try {
      signups = await rpc('admin_signup_counts');
    } catch (_) {
      signups = null;
    }

    const tiles = [
      ...(signups ? [['All sign-ups', signups.all_signups, 'users']] : []),
      ['Students', stats.students, 'users'],
      ['Joined this week', stats.new_this_week, 'users'],
      ['Published roommate profiles', stats.published_profiles, 'users'],
      ['Live listings', stats.published_listings, 'listings'],
      ['Open reports', stats.open_reports, 'reports'],
      ['Waiting for verification', stats.pending_verifications, 'verification'],
      ['Payments to confirm', stats.pending_payments, 'payments']
    ];
    holder.replaceChildren(...tiles.map(([label, value, screen]) => {
      const tile = button('', () => show(screen), 'admin-stat');
      tile.append(node('span', String(value ?? 0), 'admin-stat__value'), node('span', label, 'admin-stat__label'));
      if ((screen === 'reports' || screen === 'verification' || screen === 'payments') && value > 0) tile.classList.add('admin-stat--alert');
      return tile;
    }));
    if (signups && signups.all_signups !== signups.students) {
      const notes = [];
      if (signups.unconfirmed) notes.push(`${signups.unconfirmed} started signing up but never entered their code`);
      if (signups.other) notes.push(`${signups.other} used an email outside the supported universities`);
      holder.append(node('p', `All sign-ups matches Supabase. ${notes.join('; ')}.`, 'muted admin-stat-note'));
    }
  };

  // Users

  let usersOffset = 0;

  loaders.users = async () => {
    const list = $('userList');
    list.replaceChildren(node('p', 'Loading students…', 'muted'));
    try {
      const rows = await rpc('admin_users', {
        p_query: $('userQuery').value.trim(), p_status: $('userStatus').value, p_limit: PAGE + 1, p_offset: usersOffset
      });
      const page = rows.slice(0, PAGE);
      $('usersPrevious').disabled = usersOffset === 0;
      $('usersNext').disabled = rows.length <= PAGE;
      if (!page.length) {
        list.replaceChildren(node('p', 'No students match this search.', 'muted'));
        return;
      }
      list.replaceChildren(...page.map(userRow));
    } catch (error) {
      list.replaceChildren(node('p', errorText(error, 'Students could not be loaded.'), 'muted'));
    }
  };

  function userRow(person) {
    const row = node('article', undefined, 'admin-row');
    const main = node('div', undefined, 'admin-row__main');
    main.append(nameLine('h3', person.display_name, person.verification === 'verified'));
    main.append(node('p', [fullName(person), person.email].filter(Boolean).join(' · '), 'admin-row__meta'));
    main.append(node('p', `${person.university || 'University unknown'} · Joined ${formatDate(person.created_at)}`, 'admin-row__meta'));
    const side = node('div', undefined, 'admin-row__side');
    side.append(stateBadge(person.state, person.banned_until));
    if (person.is_admin) side.append(node('span', 'Team', 'badge admin-team'));
    if (person.verification === 'pending' || person.verification === 'paused') side.append(node('span', 'Waiting for badge', 'badge status-pending'));
    side.append(button('Open', () => openUser(person.user_id)));
    row.append(main, side);
    return row;
  }

  $('userSearch').addEventListener('submit', event => {
    event.preventDefault();
    usersOffset = 0;
    loaders.users();
  });
  $('userStatus').addEventListener('change', () => {
    usersOffset = 0;
    loaders.users();
  });
  $('usersPrevious').addEventListener('click', () => {
    usersOffset = Math.max(0, usersOffset - PAGE);
    loaders.users();
  });
  $('usersNext').addEventListener('click', () => {
    usersOffset += PAGE;
    loaders.users();
  });
  $('backToUsers').addEventListener('click', () => show('users'));

  // One student

  let openUserId = null;

  async function openUser(userId) {
    openUserId = userId;
    show('user');
  }

  loaders.user = async () => {
    const holder = $('userDetail');
    holder.replaceChildren(node('p', 'Loading the student…', 'muted'));
    try {
      const person = await rpc('admin_user_detail', { p_user: openUserId });
      const listingPhotos = person.listings.flatMap(listing => (listing.photos || []).map(path => ({ bucket: 'housing-photos', path })));
      await loadPhotos([{ bucket: 'profile-photos', path: person.details?.photo_path }, ...listingPhotos]);
      holder.replaceChildren(...userDetail(person));
      $('userTitle')?.focus?.();
    } catch (error) {
      holder.replaceChildren(node('p', errorText(error, 'This student could not be loaded.'), 'muted'));
    }
  };

  function userDetail(person) {
    const profile = person.profile || {};
    const details = person.details || {};
    const verification = person.verification || {};
    const name = profile.display_name || 'No display name';
    const parts = [];

    const head = node('header', undefined, 'admin-person panel');
    head.append(photo('profile-photos', details.photo_path, name, 'admin-photo admin-photo--lg'));
    const who = node('div', undefined, 'admin-person__text');
    const title = nameLine('h2', name, verification.status === 'verified');
    title.id = 'userTitle';
    title.tabIndex = -1;
    who.append(title, node('p', [fullName(profile), person.email].filter(Boolean).join(' · '), 'admin-row__meta'));
    who.append(node('p', `${person.university || 'University unknown'} · Joined ${formatDate(person.created_at)} (${age(person.created_at)}) · Last sign-in ${formatDate(person.last_sign_in_at, true)}`, 'admin-row__meta'));
    const badges = node('div', undefined, 'admin-person__badges');
    badges.append(stateBadge(person.state, person.banned_until));
    badges.append(node('span', person.published ? 'Roommate profile live' : 'Roommate profile hidden', `badge ${person.published ? 'status-published' : 'status-draft'}`));
    if (person.is_admin) badges.append(node('span', 'Team', 'badge admin-team'));
    who.append(badges);
    head.append(who);
    parts.push(head);

    if (person.is_admin) {
      parts.push(node('p', 'Team accounts can’t be moderated here. Remove the team role in Supabase first.', 'admin-note'));
    } else {
      parts.push(userActions(person, name));
    }

    const info = node('section', undefined, 'panel admin-section');
    const infoHead = node('div', undefined, 'admin-section__head');
    infoHead.append(node('h3', 'Profile'), button('Edit public details', () => editProfile(person.user_id || openUserId), 'button button-sm secondary'));
    info.append(infoHead);
    const facts = node('dl', undefined, 'admin-facts');
    fact(facts, 'Major', profile.major);
    fact(facts, 'Year', profile.year_of_study);
    fact(facts, 'Languages', (details.languages || []).join(', '));
    fact(facts, 'Nationality', details.nationality);
    fact(facts, 'Interests', (details.interests || []).join(', '));
    fact(facts, 'Study habit', details.study_habit);
    fact(facts, 'Cooking', details.cooking);
    fact(facts, 'Badge', verification.status ? verification.status : 'Never requested');
    info.append(facts);
    if (profile.bio) info.append(node('p', profile.bio, 'admin-quote'));
    if (details.looking_for) info.append(node('p', `Looking for: ${details.looking_for}`, 'admin-quote'));
    if (verification.status === 'rejected' && verification.reject_reason) info.append(node('p', `Last rejection: ${verification.reject_reason}`, 'admin-row__meta'));
    if (verification.status === 'paused' && verification.pause_reason) info.append(node('p', `Paused: ${verification.pause_reason}`, 'admin-row__meta'));
    parts.push(info);

    parts.push(listSection('Listings', person.listings, listing => {
      const row = node('div', undefined, 'admin-mini');
      row.append(node('strong', listing.title || 'Untitled draft'), statusBadge(listing.status), node('span', `${Number(listing.price || 0).toLocaleString('en-GB')} ₸ · ${formatDate(listing.created_at)}`, 'admin-row__meta'));
      if ((listing.photos || []).length) {
        const strip = node('div', undefined, 'admin-thumbs');
        strip.append(...listing.photos.map(path => photo('housing-photos', path, null, 'admin-thumb')));
        row.append(strip);
      }
      return row;
    }, 'No listings.'));

    const requests = [
      ...person.requests_sent.map(item => ({ ...item, direction: 'Sent to' })),
      ...person.requests_received.map(item => ({ ...item, direction: 'From' }))
    ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    parts.push(listSection('Roommate requests', requests, item => {
      const row = node('div', undefined, 'admin-mini');
      row.append(node('span', `${item.direction} ${item.other_name || 'a student'}`), statusBadge(item.status), node('span', formatDate(item.created_at), 'admin-row__meta'));
      return row;
    }, 'No requests.'));

    parts.push(listSection('Reports about this student', person.reports_against, report => {
      const row = node('div', undefined, 'admin-mini');
      row.append(node('strong', `${report.item_type === 'listing' ? 'Listing' : 'Profile'}: ${reasonText(report.item_type, report.reason)}`), statusBadge(report.status), node('span', formatDate(report.created_at), 'admin-row__meta'));
      if (report.details) row.append(node('p', report.details, 'admin-quote'));
      return row;
    }, 'No reports.'));

    parts.push(listSection('Log for this student', person.log, entry => logRow(entry, false), 'Nothing logged yet.'));
    return parts;
  }

  function listSection(title, items, render, empty) {
    const section = node('section', undefined, 'panel admin-section');
    section.append(node('h3', `${title} (${items.length})`));
    if (!items.length) section.append(node('p', empty, 'muted'));
    else section.append(...items.map(render));
    return section;
  }

  function userActions(person, name) {
    const section = node('section', undefined, 'panel admin-section');
    section.append(node('h3', 'Actions'));
    const reload = () => loaders.user();
    const userId = person.user_id;
    const groups = node('div', undefined, 'admin-action-groups');

    const accountGroup = node('div', undefined, 'admin-action-group');
    accountGroup.append(node('p', 'Account', 'admin-action-group__title'));
    if (person.state === 'active') {
      accountGroup.append(button('Suspend', async event => {
        const answer = await askAction({ title: `Suspend ${name}?`, text: 'They are signed out and hidden everywhere until the date passes.', confirmLabel: 'Suspend', danger: true, suspend: true });
        if (answer) perform(event.target, () => backend(`/users/${userId}/suspend`, answer), `${name} is suspended.`, reload);
      }));
      accountGroup.append(button('Ban', async event => {
        const answer = await askAction({ title: `Ban ${name}?`, text: 'They are signed out and hidden everywhere with no end date. You can unban them later.', confirmLabel: 'Ban', danger: true });
        if (answer) perform(event.target, () => backend(`/users/${userId}/ban`, answer), `${name} is banned.`, reload);
      }, 'button secondary button-sm admin-danger-text'));
    } else {
      accountGroup.append(button(person.state === 'banned' ? 'Unban' : 'Lift suspension', async event => {
        const answer = await askAction({ title: `Restore ${name}?`, text: 'They can sign in again and appear to other students.', confirmLabel: 'Restore' });
        if (answer) perform(event.target, () => backend(`/users/${userId}/unban`, answer), `${name} can sign in again.`, reload);
      }));
    }
    accountGroup.append(button('Sign out everywhere', async event => {
      const answer = await askAction({ title: `Sign ${name} out on every device?`, text: 'They stay active and can sign in again with a new code.', confirmLabel: 'Sign out' });
      if (answer) perform(event.target, () => backend(`/users/${userId}/sign-out`, answer), `${name} is signed out everywhere.`, reload);
    }));
    accountGroup.append(button('Send a sign-in code', async event => {
      const answer = await askAction({ title: `Email ${name} a new sign-in code?`, text: `The code goes to ${person.email}.`, confirmLabel: 'Send code' });
      if (answer) perform(event.target, () => backend(`/users/${userId}/send-code`, answer), `A sign-in code was sent to ${person.email}.`, reload);
    }));
    accountGroup.append(button('Delete account', async event => {
      const first = await askAction({
        title: `Delete ${name}?`,
        text: 'This removes the account, profile, listings, photos and requests for good. It cannot be undone.',
        confirmLabel: 'Continue', danger: true
      });
      if (!first) return;
      const second = await askAction({
        title: 'Confirm deletion',
        text: `Last check. Type the student's email to delete the account.`,
        confirmLabel: 'Delete for good', danger: true, confirmEmail: person.email, reasonRequired: false, reasonLabel: 'Note'
      });
      if (!second) return;
      perform(event.target, () => backend(`/users/${userId}/delete`, { reason: first.reason, confirm: second.confirm }), `${name} was deleted.`, () => show('users'));
    }, 'button secondary button-sm admin-danger-text'));
    groups.append(accountGroup);

    const profileGroup = node('div', undefined, 'admin-action-group');
    profileGroup.append(node('p', 'Profile', 'admin-action-group__title'));
    if (person.profile?.matching_enabled) {
      profileGroup.append(button('Hide roommate profile', async event => {
        const answer = await askAction({ title: `Hide ${name}'s roommate profile?`, text: 'They get a notice with your reason and can publish again after fixing it.', confirmLabel: 'Hide profile' });
        if (answer) perform(event.target, () => rpc('admin_hide_profile', { p_user: userId, p_reason: answer.reason }), 'Profile hidden. The student has been told why.', reload);
      }));
    }
    if (person.details?.photo_path) {
      profileGroup.append(button('Remove photo', async event => {
        const answer = await askAction({ title: `Remove ${name}'s photo?`, text: 'The photo is deleted and they get a notice with your reason.', confirmLabel: 'Remove photo', danger: true });
        if (answer) perform(event.target, () => backend(`/users/${userId}/remove-photo`, answer), 'Photo removed. The student has been told why.', reload);
      }));
    }
    const verified = person.verification?.status === 'verified';
    profileGroup.append(button(verified ? 'Revoke badge' : 'Grant badge', async event => {
      const answer = await askAction({
        title: verified ? `Revoke ${name}'s badge?` : `Grant ${name} the verified badge?`,
        text: verified ? 'They get a notice with your reason and can apply again.' : 'Students see the badge next to their name straight away.',
        confirmLabel: verified ? 'Revoke' : 'Grant', danger: verified
      });
      if (answer) perform(event.target, () => rpc('admin_set_verified', { p_user: userId, p_verified: !verified, p_reason: answer.reason }), verified ? 'Badge revoked.' : 'Badge granted.', reload);
    }));
    groups.append(profileGroup);

    section.append(groups);
    return section;
  }

  // Listings

  loaders.listings = async () => {
    const list = $('listingList');
    list.replaceChildren(node('p', 'Loading listings…', 'muted'));
    try {
      const rows = await rpc('admin_listings', { p_query: $('listingQuery').value.trim(), p_status: $('listingStatus').value, p_limit: 50, p_offset: 0 });
      await loadPhotos(rows.flatMap(row => (row.photos || []).map(path => ({ bucket: 'housing-photos', path }))));
      list.replaceChildren(...(rows.length ? rows.map(listingRow) : [node('p', 'No listings match this search.', 'muted')]));
    } catch (error) {
      list.replaceChildren(node('p', errorText(error, 'Listings could not be loaded.'), 'muted'));
    }
  };

  function listingRow(listing) {
    const row = node('article', undefined, 'admin-row admin-row--listing');
    const main = node('div', undefined, 'admin-row__main');
    main.append(node('h3', listing.title || 'Untitled draft'));
    main.append(node('p', `${Number(listing.price || 0).toLocaleString('en-GB')} ₸ · ${listing.area || 'Area not added'} · ${listing.university || ''}`, 'admin-row__meta'));
    const owner = node('p', undefined, 'admin-row__meta');
    owner.append('Posted by ');
    const ownerLink = button(listing.owner_name || listing.owner_email, () => openUser(listing.owner_id), 'admin-link');
    owner.append(ownerLink, ` · ${formatDate(listing.created_at)}`);
    main.append(owner);
    if (!(listing.photos || []).length) {
      main.append(node('p', 'No photos', 'admin-row__meta'));
    } else {
      const strip = node('div', undefined, 'admin-thumbs');
      for (const path of listing.photos || []) {
        const item = node('figure', undefined, 'admin-thumb-item');
        item.append(photo('housing-photos', path, null, 'admin-thumb'));
        item.append(button('Remove', async event => {
          const answer = await askAction({ title: 'Remove this photo?', text: 'The photo is deleted. A published listing with no photos left is paused. The poster gets a notice.', confirmLabel: 'Remove photo', danger: true });
          if (answer) perform(event.target, () => backend(`/listings/${listing.id}/remove-photo`, { reason: answer.reason, photo: path }), 'Photo removed.', loaders.listings);
        }, 'admin-thumb-remove'));
        strip.append(item);
      }
      main.append(strip);
    }
    const side = node('div', undefined, 'admin-row__side');
    side.append(statusBadge(listing.status));
    if (listing.open_reports) side.append(node('span', `${listing.open_reports} open ${listing.open_reports === 1 ? 'report' : 'reports'}`, 'badge admin-state--suspended'));
    if (listing.status === 'published') {
      side.append(button('Unpublish', async event => {
        const answer = await askAction({ title: 'Unpublish this listing?', text: 'It disappears from Find housing. The poster gets a notice and can fix it.', confirmLabel: 'Unpublish' });
        if (answer) perform(event.target, () => rpc('admin_listing_action', { p_listing: listing.id, p_action: 'unpublish', p_reason: answer.reason }), 'Listing unpublished.', loaders.listings);
      }));
    }
    side.append(button('Edit', () => editListing(listing), 'button button-sm'));
    side.append(button('Edit poster', () => editProfile(listing.owner_id), 'button button-ghost button-sm'));
    if (listing.status !== 'taken') {
      side.append(button('Mark taken', async event => {
        const answer = await askAction({ title: 'Mark this listing as taken?', text: 'It leaves Find housing. The poster gets a notice.', confirmLabel: 'Mark taken' });
        if (answer) perform(event.target, () => rpc('admin_listing_action', { p_listing: listing.id, p_action: 'taken', p_reason: answer.reason }), 'Listing marked as taken.', loaders.listings);
      }));
    }
    side.append(button('Delete', async event => {
      const answer = await askAction({
        title: 'Delete this listing?',
        text: `"${listing.title || 'Untitled draft'}" is removed for good, with its enquiries and promotions. The poster gets a notice.`,
        confirmLabel: 'Delete listing', danger: true
      });
      if (answer) perform(event.target, () => rpc('admin_delete_listing', { p_listing: listing.id, p_reason: answer.reason }), 'Listing deleted.', loaders.listings);
    }, 'button button-sm admin-danger'));
    row.append(main, side);
    return row;
  }

  // ---------- edit forms ----------

  const listingFields = [
    { name: 'title', label: 'Title', max: 120, wide: true },
    { name: 'description', label: 'About the room', type: 'textarea', max: 3000, wide: true },
    { name: 'area', label: 'Area / street', max: 160 },
    { name: 'university', label: 'Nearby university', max: 80 },
    { name: 'housing_type', label: 'Room type', type: 'select', options: ['Shared', 'Private room', 'Studio', 'Flat', 'Dormitory', 'Other'] },
    { name: 'status', label: 'Status', type: 'select', options: ['draft', 'published', 'paused', 'taken'] },
    { name: 'price', label: 'Monthly rent (₸)', type: 'number' },
    { name: 'deposit', label: 'Deposit (₸)', type: 'number' },
    { name: 'available_from', label: 'Available from', type: 'date' },
    { name: 'available_until', label: 'Available until', type: 'date' },
    { name: 'terms', label: 'House rules / terms', type: 'textarea', max: 1000, wide: true }
  ];

  const profileFields = [
    { name: 'display_name', label: 'Display name', max: 60 },
    { name: 'major', label: 'Major', max: 100 },
    { name: 'year_of_study', label: 'Year of study', type: 'select', options: ['', '1', '2', '3', '4', '5', '6'] },
    { name: 'bio', label: 'About them', type: 'textarea', max: 500, wide: true }
  ];

  function fieldInput(field, value) {
    const wrap = node('div', undefined, `field${field.wide ? ' admin-edit-wide' : ''}`);
    const id = `edit-${field.name}`;
    const label = node('label', field.label);
    label.htmlFor = id;
    let input;
    if (field.type === 'textarea') {
      input = node('textarea');
      input.rows = 3;
    } else if (field.type === 'select') {
      input = node('select');
      for (const option of field.options) {
        const choice = node('option', option || 'Not set');
        choice.value = option;
        input.append(choice);
      }
    } else {
      input = node('input');
      input.type = field.type || 'text';
      if (field.type === 'number') { input.min = '0'; input.step = '1'; }
    }
    input.id = id;
    input.name = field.name;
    if (field.max) input.maxLength = field.max;
    input.value = value ?? '';
    wrap.append(label, input);
    return wrap;
  }

  // Shows the form, and resolves with { data, reason } holding only changed fields.
  function askEdit({ title, text, fields, values }) {
    return new Promise(resolve => {
      const dialog = $('editDialog');
      $('editTitle').textContent = title;
      $('editText').textContent = text;
      $('editFields').replaceChildren(...fields.map(field => fieldInput(field, values[field.name])));
      $('editReason').value = '';
      $('editError').textContent = '';

      const finish = result => {
        dialog.close();
        resolve(result);
      };
      $('editCancel').onclick = () => finish(null);
      dialog.oncancel = () => resolve(null);
      $('editForm').onsubmit = event => {
        event.preventDefault();
        const data = {};
        for (const field of fields) {
          const raw = $(`edit-${field.name}`).value.trim();
          const before = values[field.name] ?? '';
          if (raw === String(before)) continue;
          if (field.type === 'number') data[field.name] = raw === '' ? 0 : Number(raw);
          else if (field.type === 'date' || field.name === 'year_of_study') data[field.name] = raw === '' ? null : (field.name === 'year_of_study' ? Number(raw) : raw);
          else data[field.name] = raw;
        }
        const reason = $('editReason').value.trim();
        if (!Object.keys(data).length) { $('editError').textContent = 'Nothing has changed.'; return; }
        if (!reason) { $('editError').textContent = 'Type a reason for this change.'; $('editReason').focus(); return; }
        finish({ data, reason });
      };
      dialog.showModal();
      $(`edit-${fields[0].name}`).focus();
    });
  }

  function editErrorText(error) {
    if (error?.code === '23514') {
      return 'A published listing needs a title, a description of at least 30 characters, area, university, rent, a start date and a photo. Change the status to draft or paused, or fill those in.';
    }
    return errorText(error, 'The change was not saved.');
  }

  async function editListing(listing) {
    let full;
    try {
      full = await rpc('admin_listing_detail', { p_listing: listing.id });
    } catch (error) {
      showStatus(errorText(error, 'This listing could not be opened.'));
      return;
    }
    const answer = await askEdit({
      title: 'Edit listing',
      text: `Posted by ${listing.owner_name || listing.owner_email}. Photos are managed with the Remove buttons on the list.`,
      fields: listingFields,
      values: full
    });
    if (!answer) return;
    showStatus('Saving…');
    try {
      await rpc('admin_update_listing', { p_listing: listing.id, p_data: answer.data, p_reason: answer.reason });
      showStatus('Listing updated. The poster gets a notice.');
      await loaders.listings();
    } catch (error) {
      showStatus(editErrorText(error));
    }
  }

  async function editProfile(userId) {
    let person;
    try {
      person = await rpc('admin_user_detail', { p_user: userId });
    } catch (error) {
      showStatus(errorText(error, 'This student could not be opened.'));
      return;
    }
    const profile = person.profile || {};
    const answer = await askEdit({
      title: 'Edit public details',
      text: `${person.email}. First and last name, email and contacts stay as the student set them.`,
      fields: profileFields,
      values: { ...profile, year_of_study: profile.year_of_study == null ? '' : String(profile.year_of_study) }
    });
    if (!answer) return;
    showStatus('Saving…');
    try {
      await rpc('admin_update_profile', { p_user: userId, p_data: answer.data, p_reason: answer.reason });
      showStatus('Details updated. The student gets a notice.');
      if (currentScreen === 'user') await loaders.user();
      else await loaders.listings();
    } catch (error) {
      showStatus(errorText(error, 'The change was not saved.'));
    }
  }

  $('listingSearch').addEventListener('submit', event => {
    event.preventDefault();
    loaders.listings();
  });
  $('listingStatus').addEventListener('change', () => loaders.listings());

  // Reports

  const reasonLabels = {
    listing: { fake_listing: 'Fake listing', wrong_photos: 'Wrong photos', scam: 'Scam', offensive: 'Offensive' },
    profile: { fake_listing: 'Fake profile', wrong_photos: 'Wrong photo', scam: 'Scam', offensive: 'Offensive' }
  };
  const resolvedLabels = { dismissed: 'Dismissed', warned: 'Warned', hidden: 'Hidden', suspended: 'Suspended' };
  let reportFilter = 'open';

  function reasonText(type, reason) {
    return reasonLabels[type]?.[reason] || reason;
  }

  loaders.reports = async () => {
    const list = $('reportList');
    list.replaceChildren(node('p', 'Loading reports…', 'muted'));
    try {
      const rows = await rpc('admin_reports', { p_status: reportFilter, p_limit: 50, p_offset: 0 });
      list.replaceChildren(...(rows.length ? rows.map(reportRow) : [node('p', reportFilter === 'open' ? 'No open reports. All clear.' : 'No reports here.', 'muted')]));
    } catch (error) {
      list.replaceChildren(node('p', errorText(error, 'Reports could not be loaded.'), 'muted'));
    }
  };

  function reportRow(report) {
    const row = node('article', undefined, `admin-row admin-report${report.status === 'open' ? ' is-open' : ''}`);
    const main = node('div', undefined, 'admin-row__main');
    main.append(node('p', `${report.item_type === 'listing' ? 'Listing' : 'Roommate profile'} · ${formatDate(report.created_at, true)}`, 'admin-row__eyebrow'));
    main.append(node('h3', `${reasonText(report.item_type, report.reason)}: ${report.item_title || 'Removed item'}`));
    if (report.details) main.append(node('p', report.details, 'admin-quote'));
    const people = node('p', undefined, 'admin-row__meta');
    people.append(`Reported by ${report.reporter_name || 'a student'} · About `);
    people.append(button(report.owner_name || 'the owner', () => openUser(report.owner_id), 'admin-link'));
    if (report.item_status) people.append(` · Item is ${report.item_status}`);
    main.append(people);
    const side = node('div', undefined, 'admin-row__side');
    if (report.status === 'open') {
      side.append(node('span', 'Open', 'badge status-pending'));
      const reload = loaders.reports;
      const resolve = (label, action, text, danger = false) => button(label, async event => {
        const answer = await askAction({ title: `${label}?`, text, confirmLabel: label, danger });
        if (answer) perform(event.target, () => rpc('admin_resolve_report', { p_report: report.id, p_action: action, p_reason: answer.reason }), 'Report resolved.', reload);
      });
      side.append(resolve('Dismiss', 'dismiss', 'Nothing changes for the owner. The report is closed.'));
      side.append(resolve('Warn', 'warn', 'The owner gets a warning notice with your reason.'));
      side.append(resolve('Hide', 'hide', report.item_type === 'listing' ? 'The listing is unpublished and the owner is told why.' : 'The roommate profile is hidden and the owner is told why.'));
      side.append(button('Suspend owner', async event => {
        const answer = await askAction({ title: 'Suspend the owner?', text: 'They are signed out and hidden everywhere until the date passes.', confirmLabel: 'Suspend', danger: true, suspend: true });
        if (answer) perform(event.target, () => backend(`/reports/${report.id}/suspend`, answer), 'Owner suspended and report resolved.', reload);
      }, 'button secondary button-sm admin-danger-text'));
    } else {
      side.append(node('span', resolvedLabels[report.status] || report.status, `badge admin-resolved admin-resolved--${report.status}`));
      side.append(node('span', `${report.resolved_by_name || 'Team'} · ${formatDate(report.resolved_at)}`, 'admin-row__meta'));
    }
    row.append(main, side);
    return row;
  }

  document.querySelectorAll('[data-report-filter]').forEach(item => {
    item.addEventListener('click', () => {
      reportFilter = item.dataset.reportFilter;
      document.querySelectorAll('[data-report-filter]').forEach(other => other.setAttribute('aria-pressed', String(other === item)));
      loaders.reports();
    });
  });

  // Verification queue

  loaders.verification = async () => {
    const list = $('verificationList');
    list.replaceChildren(node('p', 'Loading the queue…', 'muted'));
    try {
      const rows = await rpc('admin_verification_queue');
      await loadPhotos(rows.map(row => ({ bucket: 'profile-photos', path: row.photo_path })));
      list.replaceChildren(...(rows.length ? rows.map(verificationRow) : [node('p', 'Nobody is waiting for the badge.', 'muted')]));
    } catch (error) {
      list.replaceChildren(node('p', errorText(error, 'The queue could not be loaded.'), 'muted'));
    }
  };

  function verificationRow(entry) {
    const name = entry.display_name || 'No display name';
    const row = node('article', undefined, 'admin-row admin-verify');
    row.append(photo('profile-photos', entry.photo_path, name, 'admin-photo admin-photo--lg'));
    const main = node('div', undefined, 'admin-row__main');
    main.append(node('p', entry.status === 'paused' ? `Paused · ${entry.pause_reason || 'details changed'}` : `Requested ${formatDate(entry.requested_at, true)}`, 'admin-row__eyebrow'));
    main.append(node('h3', name));
    main.append(node('p', `${fullName(entry)} · ${entry.email}`, 'admin-row__meta'));
    main.append(node('p', `${entry.university} · ${entry.major || 'Major not added'} · Year ${entry.year_of_study || 'not added'}`, 'admin-row__meta'));
    main.append(node('p', `Account created ${formatDate(entry.account_created_at)} (${age(entry.account_created_at)})`, 'admin-row__meta'));
    main.append(node('p', entry.published ? 'Roommate profile is published' : 'Roommate profile is not published', 'admin-row__meta'));
    if (entry.bio) main.append(node('p', entry.bio, 'admin-quote'));
    if (entry.missing?.length) main.append(node('p', `Missing now: ${entry.missing.join(', ')}`, 'admin-warning'));
    const side = node('div', undefined, 'admin-row__side');
    const approve = button('Approve', async event => {
      const answer = await askAction({ title: `Approve ${name}?`, text: 'The badge appears next to their name straight away.', confirmLabel: 'Approve', reasonRequired: false, reasonLabel: 'Note' });
      if (answer) perform(event.target, () => rpc('admin_review_verification', { p_user: entry.user_id, p_approve: true, p_reason: answer.reason }), `${name} is verified.`, loaders.verification);
    }, 'button button-sm');
    approve.disabled = Boolean(entry.missing?.length);
    side.append(approve);
    side.append(button('Reject', async event => {
      const answer = await askAction({ title: `Reject ${name}'s request?`, text: 'They see your reason on their account page and can apply again.', confirmLabel: 'Reject', reasonLabel: 'Reason the student will see' });
      if (answer) perform(event.target, () => rpc('admin_review_verification', { p_user: entry.user_id, p_approve: false, p_reason: answer.reason }), 'Request rejected. The student can see why.', loaders.verification);
    }));
    side.append(button('Open profile', () => openUser(entry.user_id), 'button button-ghost button-sm'));
    row.append(main, side);
    return row;
  }

  // Payments for promoted listings

  let paymentTimer = null;

  loaders.payments = async () => {
    const list = $('paymentList');
    if (!list.children.length) list.replaceChildren(node('p', 'Loading payments…', 'muted'));
    try {
      const rows = await rpc('admin_promotions', { p_status: $('paymentStatus').value });
      list.replaceChildren(...(rows.length ? rows.map(paymentRow) : [node('p', 'No payments here.', 'muted')]));
    } catch (error) {
      list.replaceChildren(node('p', errorText(error, 'Payments could not be loaded. Check that migration 008 is installed.'), 'muted'));
    }
    // New "I've paid" requests show up on their own while this tab is open.
    clearTimeout(paymentTimer);
    paymentTimer = setTimeout(() => {
      if (currentScreen === 'payments' && !document.hidden) {
        loaders.payments();
        loadCounts();
      }
    }, 5000);
  };

  $('paymentStatus').addEventListener('change', () => {
    $('paymentList').replaceChildren();
    loaders.payments();
  });

  function paymentRow(entry) {
    const row = node('article', undefined, 'admin-row');
    const main = node('div', undefined, 'admin-row__main');
    const labels = { pending: `Sent ${formatDate(entry.requested_at, true)}`, active: `Promoted until ${formatDate(entry.ends_at)}`, rejected: 'Rejected' };
    main.append(node('p', labels[entry.status] || entry.status, 'admin-row__eyebrow'));
    main.append(node('h3', entry.title || 'Untitled listing'));
    main.append(node('p', `${entry.owner_name} · ${entry.owner_email}`, 'admin-row__meta'));
    const amount = node('p', undefined, 'admin-amount');
    amount.append(node('strong', `${Number(entry.amount).toLocaleString('en-US')} ₸`), document.createTextNode(` for ${entry.days} days`));
    main.append(amount);
    if (entry.reject_reason) main.append(node('p', entry.reject_reason, 'admin-quote'));

    const side = node('div', undefined, 'admin-row__side');
    if (entry.status === 'pending') {
      if (entry.own_listing) {
        side.append(node('p', 'Your own listing. The other admin confirms this one.', 'admin-row__meta'));
      } else {
        side.append(button('Confirm payment', async event => {
          const answer = await askAction({
            title: `Confirm ${entry.owner_name}'s payment?`,
            text: `Only confirm once the ${Number(entry.amount).toLocaleString('en-US')} ₸ transfer has arrived. The listing moves to the top straight away for ${entry.days} days.`,
            confirmLabel: 'Confirm payment', reasonRequired: false, reasonLabel: 'Note'
          });
          if (answer) perform(event.target, () => rpc('admin_review_promotion', { p_promotion: entry.id, p_approve: true, p_reason: answer.reason }), 'Payment confirmed. The listing is promoted.', loaders.payments);
        }, 'button button-sm'));
        side.append(button('Reject', async event => {
          const answer = await askAction({
            title: 'Reject this payment?',
            text: 'The poster sees your reason and can try again.',
            confirmLabel: 'Reject', reasonLabel: 'Reason the poster will see'
          });
          if (answer) perform(event.target, () => rpc('admin_review_promotion', { p_promotion: entry.id, p_approve: false, p_reason: answer.reason }), 'Payment rejected.', loaders.payments);
        }));
      }
    }
    side.append(button('Open poster', () => openUser(entry.owner_id), 'button button-ghost button-sm'));
    row.append(main, side);
    return row;
  }

  // Log

  const actionLabels = {
    admin_added: 'Added to team', admin_removed: 'Removed from team',
    suspend: 'Suspended', ban: 'Banned', unban: 'Restored', sign_out: 'Signed out everywhere',
    send_code: 'Sent sign-in code', delete: 'Deleted account',
    hide_profile: 'Hid profile', remove_profile_photo: 'Removed profile photo',
    grant_badge: 'Granted badge', revoke_badge: 'Revoked badge',
    approve_verification: 'Approved badge', reject_verification: 'Rejected badge',
    listing_unpublish: 'Unpublished listing', listing_taken: 'Marked listing taken', listing_remove_photo: 'Removed listing photo',
    approve_promotion: 'Confirmed promotion payment', reject_promotion: 'Rejected promotion payment',
    listing_edit: 'Edited listing', listing_delete: 'Deleted listing', profile_edit: 'Edited profile details',
    report_dismiss: 'Dismissed report', report_warn: 'Warned owner', report_hide: 'Hid reported item', report_suspended: 'Suspended from report'
  };

  function actionLabel(action) {
    if (actionLabels[action]) return actionLabels[action];
    if (action.startsWith('failed_')) return `Failed: ${actionLabel(action.slice(7))}`;
    return action.replace(/_/g, ' ');
  }

  function logRow(entry, withTarget = true) {
    const row = node('div', undefined, `admin-log__row${entry.action.startsWith('failed_') ? ' is-failed' : ''}`);
    row.append(node('time', formatDate(entry.created_at, true), 'admin-log__time'));
    const text = node('div', undefined, 'admin-log__text');
    const head = node('p');
    head.append(node('strong', actionLabel(entry.action)));
    if (withTarget && entry.target_user) {
      head.append(' · ');
      head.append(button(entry.target_name || entry.target_email || 'student', () => openUser(entry.target_user), 'admin-link'));
    }
    head.append(` · by ${entry.admin_name || 'team member'}`);
    text.append(head);
    if (entry.reason) text.append(node('p', entry.reason, 'admin-row__meta'));
    row.append(text);
    return row;
  }

  loaders.log = async () => {
    const list = $('logList');
    list.replaceChildren(node('p', 'Loading the log…', 'muted'));
    try {
      const rows = await rpc('admin_log_search', { p_query: $('logQuery').value.trim(), p_limit: 100, p_offset: 0 });
      list.replaceChildren(...(rows.length ? rows.map(entry => logRow(entry)) : [node('p', 'Nothing in the log matches.', 'muted')]));
    } catch (error) {
      list.replaceChildren(node('p', errorText(error, 'The log could not be loaded.'), 'muted'));
    }
  };

  $('logSearch').addEventListener('submit', event => {
    event.preventDefault();
    loaders.log();
  });

  show('overview');
})();
