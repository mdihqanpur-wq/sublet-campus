(async () => {
  'use strict';
  const auth = window.SubletAuth, $ = id => document.getElementById(id);
  const account = await auth.requireStudent(); if (!account) return;
  $('accountEmail').textContent = account.email;
  $('accountUniversity').textContent = account.university;
  const client = auth.client;
  const profileFields = ['first_name', 'last_name', 'display_name', 'major', 'year_of_study', 'bio'];
  const contactFields = ['phone', 'alternate_email'];
  const helpers = window.RoommateHelpers;
  const extras = window.SubletProfile.create({ client, account });
  const accountFieldIds = new Set(['display_name', 'major', 'year_of_study', 'bio']);
  let completionValues = {};
  // Account details are complete once the three required names are saved.
  function detailsComplete(values) {
    return ['first_name', 'last_name', 'display_name'].every(key => String(values[key] || '').trim());
  }
  function showNextStep(show) {
    $('nextStep').hidden = !show;
  }
  // Completion covers the shared roommate fields and the 006 extras.
  // Fields on this page link here; the rest open the roommate profile.
  function renderCompletion() {
    const checks = extras.extraChecks(true);
    const result = helpers.completion(completionValues, checks);
    const hrefs = new Map(checks.map(check => [check.key, check.href]));
    $('completionPanel').hidden = false;
    $('completionPercent').textContent = String(result.percent);
    $('completionBar').style.width = result.percent + '%';
    $('completionDone').hidden = result.missing.length > 0;
    const list = $('completionMissing');
    list.replaceChildren();
    for (const item of result.missing) {
      const link = document.createElement('a');
      link.textContent = item.label;
      link.href = hrefs.get(item.key) || (accountFieldIds.has(item.key) ? '#' + item.key : 'match.html#' + item.key);
      const entry = document.createElement('li');
      entry.append(link);
      list.append(entry);
    }
  }

  function showPhoto() {
    const path = extras.state.details?.photo_path;
    const fresh = extras.avatar($('display_name').value, path, 'roommate-avatar roommate-avatar--lg');
    fresh.id = 'photoPreview';
    $('photoPreview').replaceWith(fresh);
    $('photoButtonLabel').textContent = path ? 'Replace photo' : 'Add a photo';
    $('removePhoto').hidden = !path;
  }

  async function changePhoto() {
    const file = $('photoInput').files[0];
    $('photoInput').value = '';
    if (!file) return;
    $('photoStatus').textContent = 'Uploading your photo…';
    try {
      await extras.uploadPhoto(file);
      $('photoStatus').textContent = 'Photo saved.';
      showPhoto();
      renderCompletion();
      loadVerification();
    } catch (error) {
      const plain = error instanceof Error && !error.code;
      $('photoStatus').textContent = plain ? error.message : auth.publicError(error, 'The photo could not be uploaded. Try again.');
    }
  }

  async function deletePhoto() {
    $('photoStatus').textContent = 'Removing your photo…';
    try {
      await extras.removePhoto();
      $('photoStatus').textContent = 'Photo removed. Students now see your initial.';
      showPhoto();
      renderCompletion();
      loadVerification();
    } catch (error) {
      $('photoStatus').textContent = auth.publicError(error, 'The photo could not be removed. Try again.');
    }
  }

  async function loadExtras() {
    try {
      await extras.load();
    } catch (_) {
      extras.state.available = false;
    }
    $('profilePhoto').hidden = !extras.state.available;
    if (extras.state.available) showPhoto();
  }

  // Where each missing badge requirement can be fixed.
  const verificationLinks = {
    'Account details': '#first_name',
    'Profile photo': '#profilePhoto',
    'Published roommate profile': 'match.html'
  };

  function renderVerification(state) {
    const panel = $('verificationPanel');
    const text = $('verificationState');
    const list = $('verificationMissing');
    panel.hidden = false;
    text.replaceChildren();
    list.replaceChildren();
    if (state.status === 'verified') {
      text.append('You have the badge ', window.SubletBadge.element(), '. Students see it next to your name.');
    } else if (state.status === 'pending') {
      text.textContent = 'Your request is waiting for the team. We check every profile by hand.';
    } else if (state.status === 'paused') {
      text.textContent = `Your badge is paused while the team checks a change: ${state.pause_reason || 'your photo or display name changed'}.`;
    } else if (state.status === 'rejected') {
      text.textContent = `Not approved yet: ${state.reject_reason}. Fix this and apply again.`;
    } else {
      text.textContent = 'The badge shows students that the SubletCampus team has checked your profile.';
    }
    const canApply = !state.status || state.status === 'rejected';
    if (canApply) {
      for (const label of state.missing || []) {
        const entry = document.createElement('li');
        const href = verificationLinks[label];
        if (href) {
          const link = document.createElement('a');
          link.href = href;
          link.textContent = label;
          entry.append(link);
        } else {
          entry.textContent = label;
        }
        list.append(entry);
      }
    }
    list.hidden = !list.childElementCount;
    $('requestVerification').hidden = !(canApply && state.eligible);
  }

  async function loadVerification() {
    if (!window.SubletBadge) return;
    try {
      const { data, error } = await client.rpc('my_verification');
      if (error || !data || typeof data !== 'object') {
        $('verificationPanel').hidden = true;
        return;
      }
      renderVerification(data);
    } catch (_) {
      $('verificationPanel').hidden = true;
    }
  }

  async function requestVerification() {
    const button = $('requestVerification');
    button.disabled = true;
    $('verificationStatus').textContent = 'Sending your request…';
    try {
      const { error } = await client.rpc('request_verification');
      if (error) throw error;
      $('verificationStatus').textContent = 'Request sent. The team will review your profile.';
      await loadVerification();
    } catch (error) {
      $('verificationStatus').textContent = auth.publicError(error, 'The request could not be sent. Try again.');
    } finally {
      button.disabled = false;
    }
  }

  async function load() {
    $('profileSave').disabled = true; $('contactSave').disabled = true;
    try {
      const [profile, contacts] = await Promise.all([
        client.from('student_profiles').select([...profileFields, 'matching_enabled'].join(',')).eq('user_id', account.user_id).single(),
        client.from('student_contacts').select(contactFields.join(',')).eq('user_id', account.user_id).single()
      ]);
      if (profile.error || contacts.error) throw profile.error || contacts.error;
      for (const field of profileFields) $(field).value = profile.data[field] ?? '';
      showNextStep(detailsComplete(profile.data));
      for (const field of contactFields) $(field).value = contacts.data[field] ?? '';
      const preferences = await client.from('student_preferences').select(helpers.preferenceFields.join(',')).eq('user_id', account.user_id).single();
      completionValues = { ...profile.data, ...(preferences.error ? {} : preferences.data) };
      await loadExtras();
      renderCompletion();
      await loadVerification();
      $('discoveryState').textContent = profile.data.matching_enabled ? 'Discovery is on' : 'Private, not shown to students';
      $('discoveryState').classList.toggle('is-live', Boolean(profile.data.matching_enabled));
      $('accountNotice').textContent = profile.data.matching_enabled
        ? 'Roommate discovery is enabled. Your display name, major, year and introduction can appear on your shared profile. First names, surnames and contact details stay private.'
        : 'Your account details are private. You can choose which details to share by publishing a roommate profile.';
      $('profileSave').disabled = false; $('contactSave').disabled = false;
    } catch (_) {
      $('accountNotice').textContent = 'Your account details could not be loaded. Refresh this page before making changes.';
      $('discoveryState').textContent = 'Status unavailable';
    }
  }
  async function save(event, table, fields, buttonId, statusId) {
    event.preventDefault(); const form = event.currentTarget;
    const button = $(buttonId); if (button.disabled || !form.reportValidity()) return;
    const values = Object.fromEntries(fields.map(key => [key, $(key).value.trim()]));
    if (table === 'student_profiles') {
      values.year_of_study = values.year_of_study ? Number(values.year_of_study) : null;
      if (!values.first_name || !values.last_name || !values.display_name) {
        await auth.message('Add your name', 'Enter your first name, last name and display name.'); return;
      }
    } else {
      values.phone = values.phone || null; values.alternate_email = values.alternate_email || null;
      if (values.phone && !/^\+[1-9][0-9]{6,14}$/.test(values.phone)) {
        await auth.message('Check your phone number', 'Use the international format, such as +77001234567, without spaces.'); return;
      }
    }
    button.disabled = true;
    try {
      const { data, error } = await client.from(table).update(values).eq('user_id', account.user_id).select('user_id').single();
      if (error || !data) throw error || new Error('Update unavailable');
      $(statusId).textContent = 'Saved to your account.';
      if (table === 'student_profiles') {
        completionValues = { ...completionValues, ...values };
        renderCompletion();
        loadVerification();
      }
      const firstSetup = table === 'student_profiles' && $('nextStep').hidden;
      await auth.message('Changes saved', table === 'student_profiles' ? 'Your account details have been updated.' : 'Your private contact details have been updated.');
      if (firstSetup) {
        showNextStep(true);
        $('nextStep').scrollIntoView({ block: 'start' });
        $('nextStep').focus({ preventScroll: true });
      }
    } catch (error) {
      $(statusId).textContent = 'Changes were not saved.';
      await auth.message('Could not save changes', auth.publicError(error, 'Check your connection and try again. Your saved details have not been replaced.'));
    } finally { button.disabled = false; }
  }
  $('cloudProfileForm').addEventListener('submit', event => save(event, 'student_profiles', profileFields, 'profileSave', 'profileStatus'));
  $('contactForm').addEventListener('submit', event => save(event, 'student_contacts', contactFields, 'contactSave', 'contactStatus'));
  $('photoInput').addEventListener('change', changePhoto);
  $('removePhoto').addEventListener('click', deletePhoto);
  $('requestVerification').addEventListener('click', requestVerification);
  await load();
  if (location.hash === '#profilePhoto' && !$('profilePhoto').hidden) {
    $('profilePhoto').scrollIntoView({ block: 'center' });
    $('profilePhoto').focus({ preventScroll: true });
  }
})();
