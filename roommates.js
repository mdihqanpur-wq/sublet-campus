(async function () {
    'use strict';

    const auth = window.SubletAuth;
    const helpers = window.RoommateHelpers;
    const account = await auth.requireStudent();
    if (!account) return;

    const client = auth.client;
    const byId = id => document.getElementById(id);
    const extras = window.SubletProfile.create({ client, account });
    let interests = [];
    const pageSize = 20;
    // 006 adds a richer version of find_roommates; until it runs, use the original.
    let matchRpc = 'find_roommates';
    let savedProfile = null;
    let savedPreferences = null;
    let profileVersion = null;
    let published = false;
    let profileReady = false;
    let dirty = false;
    let currentOffset = 0;
    let hasNextPage = false;
    let searchGeneration = 0;
    let requestsGeneration = 0;
    let saving = false;
    let dialogOpen = false;

    const knownMessages = new Set([
        'Your profile changed in another tab. Reload it before saving.',
        'Complete your introduction, year, budget, dates and lifestyle before publishing.',
        'Complete your profile before publishing.',
        'Choose a year from 1 to 4.',
        'Publish your roommate profile to browse matches.',
        'This profile is not available for a request.',
        'Both profiles must be visible to accept this request.',
        'This request has changed. Refresh your requests.',
        'This request is not available.',
        'You have reached today’s request limit. Try again tomorrow.',
        'Publish your roommate profile to see other profiles.',
        'This profile is not available.',
        'Upload the photo before saving it.',
        'Unknown profile field.',
        'Choose up to 5.',
        'Choose up to 6.',
        'Keep each label under 30 characters.'
    ]);

    function element(tag, text, className) {
        const node = document.createElement(tag);
        if (text !== undefined) node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    function button(label, action, className = 'button secondary') {
        const node = element('button', label, className);
        node.type = 'button';
        node.addEventListener('click', action);
        return node;
    }

    function readableError(error, fallback) {
        if (knownMessages.has(error?.message)) return error.message;
        if (error?.code === '42501') return 'Your account or this profile is no longer available. Refresh the page to check.';
        if (error?.code === '23514' || error?.code === '22P02' || error?.code === '22007') {
            return 'Check the values in your profile and try saving again.';
        }
        return fallback;
    }

    async function call(name, parameters = {}) {
        const result = await client.rpc(name, parameters);
        if (result.error) throw result.error;
        return result.data;
    }

    function openDialog(title, content, actionLabel = 'Close', confirm = false) {
        if (dialogOpen) return Promise.resolve(false);
        dialogOpen = true;
        return new Promise(resolve => {
            const previousFocus = document.activeElement;
            const dialog = element('dialog', undefined, 'campus-dialog roommate-dialog');
            const heading = element('h2', title);
            heading.id = 'roommateDialogTitle';
            dialog.setAttribute('aria-labelledby', heading.id);
            dialog.append(heading, content);
            const actions = element('div', undefined, 'dialog-actions');
            if (confirm) actions.append(button('Cancel', () => dialog.close('cancel')));
            const proceed = button(actionLabel, () => dialog.close('proceed'), 'button');
            actions.append(proceed);
            dialog.append(actions);
            dialog.addEventListener('close', () => {
                const accepted = dialog.returnValue === 'proceed';
                dialog.remove();
                dialogOpen = false;
                if (previousFocus?.isConnected) previousFocus.focus();
                resolve(accepted);
            }, { once: true });
            document.body.append(dialog);
            dialog.showModal();
            proceed.focus();
        });
    }

    function confirmAction(title, text, label) {
        return openDialog(title, element('p', text), label, true);
    }

    function readForm() {
        const raw = {};
        for (const key of [...helpers.profileFields, ...helpers.preferenceFields]) {
            raw[key] = byId(key).value;
        }
        return helpers.readValues(raw);
    }

    function fillForm(profile, preferences) {
        for (const key of helpers.profileFields) byId(key).value = profile[key] ?? '';
        for (const key of helpers.preferenceFields) byId(key).value = preferences[key] ?? '';
        byId('publishProfile').checked = !!profile.matching_enabled;
    }

    // ---------- optional details (migration 006) ----------

    function renderInterests() {
        const list = byId('interestList');
        list.replaceChildren();
        for (const interest of interests) {
            const chip = element('li', undefined, 'habit-chip');
            chip.append(document.createTextNode(interest));
            const remove = element('button', undefined, 'chip-remove');
            remove.type = 'button';
            remove.setAttribute('aria-label', 'Remove ' + interest);
            remove.append(icon('x'));
            remove.addEventListener('click', () => {
                interests = interests.filter(item => item !== interest);
                markDirty();
                renderInterests();
                byId('interests').focus();
            });
            chip.append(remove);
            list.append(chip);
        }
        byId('interests').disabled = interests.length >= 5;
        byId('interests').placeholder = interests.length >= 5 ? 'You have added 5 interests' : 'Type an interest and press Enter';
    }

    function addInterest() {
        const added = window.SubletProfile.parseList(byId('interests').value, 5);
        for (const label of added) {
            if (interests.length < 5 && !interests.some(item => item.toLowerCase() === label.toLowerCase())) interests.push(label);
        }
        byId('interests').value = '';
        renderInterests();
    }

    function readDetails() {
        if (byId('interests').value.trim()) addInterest();
        return {
            languages: window.SubletProfile.parseList(byId('languages').value, 6),
            nationality: byId('nationality').value.trim(),
            interests: [...interests],
            study_habit: byId('study_habit').value,
            cooking: byId('cooking').value,
            looking_for: byId('looking_for').value.trim()
        };
    }

    function fillDetails(details) {
        byId('languages').value = (details.languages || []).join(', ');
        byId('nationality').value = details.nationality || '';
        interests = [...(details.interests || [])];
        byId('study_habit').value = details.study_habit || '';
        byId('cooking').value = details.cooking || '';
        byId('looking_for').value = details.looking_for || '';
        renderInterests();
        showPhoto();
    }

    function showPhoto() {
        const path = extras.state.details?.photo_path;
        const name = byId('display_name').value || savedProfile?.display_name;
        const fresh = extras.avatar(name, path, 'roommate-avatar roommate-avatar--lg');
        fresh.id = 'photoPreview';
        byId('photoPreview').replaceWith(fresh);
        byId('photoButtonLabel').textContent = path ? 'Replace photo' : 'Add a photo';
        byId('removePhoto').hidden = !path;
    }

    async function changePhoto() {
        const file = byId('photoInput').files[0];
        byId('photoInput').value = '';
        if (!file) return;
        byId('photoStatus').textContent = 'Uploading your photo…';
        try {
            await extras.uploadPhoto(file);
            byId('photoStatus').textContent = 'Photo saved.';
            showPhoto();
            updateCompletion();
        } catch (error) {
            byId('photoStatus').textContent = error instanceof Error && !error.code ? error.message : readableError(error, 'The photo could not be uploaded. Try again.');
        }
    }

    async function deletePhoto() {
        const accepted = await confirmAction('Remove your photo?', 'Students will see the first letter of your display name instead. You can add a photo again at any time.', 'Remove photo');
        if (!accepted) return;
        byId('photoStatus').textContent = 'Removing your photo…';
        try {
            await extras.removePhoto();
            byId('photoStatus').textContent = 'Photo removed.';
            showPhoto();
            updateCompletion();
        } catch (error) {
            byId('photoStatus').textContent = readableError(error, 'The photo could not be removed. Try again.');
        }
    }

    async function loadExtras() {
        try {
            await extras.load();
        } catch (_) {
            extras.state.available = false;
        }
        byId('extraSection').hidden = !extras.state.available;
        if (!extras.state.available) return;
        matchRpc = 'find_roommate_cards';
        fillDetails(extras.state.details || {});
    }

    function markDirty() {
        dirty = true;
        byId('pageStatus').textContent = 'You have unsaved changes.';
        updateVisibility();
    }

    function updateVisibility() {
        const state = byId('visibilityState');
        state.textContent = published ? profileReady ? 'Discovery is on' : 'Profile needs details' : 'Private profile';
        state.classList.toggle('is-live', published && profileReady);
        byId('pauseDiscovery').hidden = !published;
        byId('searchMatches').disabled = !published || !profileReady;
        byId('browseNotice').hidden = published && profileReady && !dirty;
        byId('browseNotice').textContent = !published
            ? 'Complete your profile and save with discovery switched on to find matches.'
            : !profileReady ? 'Your shared details need updating. Complete your profile and save it to find matches.'
            : 'You have unsaved edits. Matches use your last saved profile.';
    }

    async function loadProfile() {
        byId('profileFields').disabled = true;
        byId('retryProfile').hidden = true;
        byId('pageStatus').textContent = 'Loading your saved details…';
        try {
            const [profileResult, preferenceResult] = await Promise.all([
                client.from('student_profiles').select('display_name,major,year_of_study,bio,matching_enabled,updated_at').eq('user_id', account.user_id).single(),
                client.from('student_preferences').select(helpers.preferenceFields.join(',')).eq('user_id', account.user_id).single()
            ]);
            if (profileResult.error || preferenceResult.error) throw profileResult.error || preferenceResult.error;
            savedProfile = profileResult.data;
            savedPreferences = preferenceResult.data;
            profileVersion = savedProfile.updated_at;
            published = !!savedProfile.matching_enabled;
            profileReady = helpers.validate({ profile: savedProfile, preferences: savedPreferences }, true).length === 0;
            dirty = false;
            fillForm(savedProfile, savedPreferences);
            await loadExtras();
            updateCompletion();
            byId('profileFields').disabled = false;
            byId('pageStatus').textContent = published && profileReady ? 'Your profile is saved and visible to participating students.' : 'Your details are loaded. Review them before publishing.';
            updateVisibility();
        } catch (error) {
            byId('pageStatus').textContent = readableError(error, 'Your profile could not be loaded. Try again before making changes.');
            byId('retryProfile').hidden = false;
            byId('visibilityState').textContent = 'Profile unavailable';
        }
    }

    function showSection(section) {
        for (const name of ['profile', 'browse', 'requests']) {
            byId(name + 'Panel').hidden = name !== section;
            byId(name + 'Tab').setAttribute('aria-pressed', String(name === section));
        }
        if (section === 'browse') searchMatches(0);
        if (section === 'requests') refreshRequests();
    }

    // ---------- match cards ----------

    function scoreRing(score, size = 'md') {
        const value = Math.max(0, Math.min(100, Number(score) || 0));
        const band = helpers.scoreBand(value);
        const wrap = element('div', undefined, `score-ring score-ring--${band.key} score-ring--${size}`);
        wrap.setAttribute('role', 'img');
        wrap.setAttribute('aria-label', `${value}% preference match, ${band.label.toLowerCase()}`);
        const svgNs = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNs, 'svg');
        svg.setAttribute('viewBox', '0 0 64 64');
        svg.setAttribute('aria-hidden', 'true');
        const track = document.createElementNS(svgNs, 'circle');
        const arc = document.createElementNS(svgNs, 'circle');
        for (const circle of [track, arc]) {
            circle.setAttribute('cx', '32');
            circle.setAttribute('cy', '32');
            circle.setAttribute('r', '27');
        }
        track.setAttribute('class', 'score-ring__track');
        arc.setAttribute('class', 'score-ring__arc');
        const length = 2 * Math.PI * 27;
        arc.setAttribute('stroke-dasharray', `${(length * value) / 100} ${length}`);
        svg.append(track, arc);
        const number = element('span', undefined, 'score-ring__value');
        number.append(document.createTextNode(String(value)), element('small', '%'));
        wrap.append(svg, number);
        return wrap;
    }

    function factorBar(factor) {
        const row = element('div', undefined, 'factor-row');
        const head = element('div', undefined, 'factor-row__head');
        head.append(element('span', factor.label, 'factor-row__label'), element('span', `${factor.weight}% of score`, 'factor-row__weight'));
        const bar = element('div', undefined, 'factor-bar');
        bar.setAttribute('aria-hidden', 'true');
        const fill = element('span', undefined, factor.score === null ? 'factor-bar__fill is-empty' : `factor-bar__fill factor-bar__fill--${helpers.scoreBand(factor.score).key}`);
        fill.style.setProperty('--value', String(factor.score ?? 0));
        bar.append(fill);
        const value = element('span', factor.score === null ? 'Not compared' : `${factor.score}%`, 'factor-row__value');
        row.append(head, bar, value, element('p', factor.explanation, 'factor-row__note'));
        return row;
    }

    function showComparison(card) {
        const content = element('div', undefined, 'why-match');
        const top = element('div', undefined, 'why-match__top');
        const intro = element('div');
        intro.append(element('p', helpers.scoreBand(card.comparison.score).label, 'why-match__band'),
            element('p', `Compared ${card.comparison.coverage}% of the weighted factors. Answers either of you left out are skipped, so they don’t lower the score.`, 'roommate-caption'));
        top.append(scoreRing(card.comparison.score, 'lg'), intro);
        const list = element('div', undefined, 'factor-list');
        list.setAttribute('role', 'list');
        list.setAttribute('aria-label', 'Preference comparison with ' + card.display_name);
        for (const factor of card.comparison.factors) {
            const row = factorBar(factor);
            row.setAttribute('role', 'listitem');
            list.append(row);
        }
        content.append(top, list,
            element('p', 'This score compares stated preferences. It does not verify someone’s identity, character or suitability as a roommate.', 'roommate-caption'));
        openDialog('Why this match?', content);
    }

    function addFact(container, label, value) {
        const group = element('div');
        group.append(element('dt', label), element('dd', value));
        container.append(group);
    }

    function budgetLabel(card) {
        return card.budget_min !== null && card.budget_max !== null && card.budget_min !== undefined
            ? helpers.money(card.budget_min) + ' to ' + helpers.money(card.budget_max) : 'Not added';
    }

    function starButton(card) {
        const starred = shortlist.has(card.user_id);
        const star = element('button', undefined, 'star-button');
        star.type = 'button';
        star.setAttribute('aria-pressed', String(starred));
        star.setAttribute('aria-label', `${starred ? 'Remove' : 'Add'} ${card.display_name} ${starred ? 'from' : 'to'} your shortlist`);
        star.title = starred ? 'Shortlisted' : 'Add to shortlist';
        star.append(icon('star'));
        star.addEventListener('click', () => toggleShortlist(card));
        return star;
    }

    function icon(name) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'icon');
        svg.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', `icons.svg#${name}`);
        svg.append(use);
        return svg;
    }

    function avatarFor(card) {
        return extras.avatar(card.display_name, card.photo_path);
    }

    // Languages, nationality, study and cooking on one line, interests as chips,
    // and what they look for in a roommate. Shown the same way on cards and in the preview.
    function detailBlock(card) {
        const block = element('div', undefined, 'roommate-details');
        const facts = [];
        if (card.languages?.length) facts.push('Speaks ' + card.languages.join(', '));
        if (card.nationality) facts.push(card.nationality);
        if (window.SubletProfile.studyHabits[card.study_habit]) facts.push(window.SubletProfile.studyHabits[card.study_habit]);
        if (window.SubletProfile.cookingLabels[card.cooking]) facts.push(window.SubletProfile.cookingLabels[card.cooking]);
        if (facts.length) block.append(element('p', facts.join(' · '), 'roommate-details__facts'));
        if (card.interests?.length) {
            const list = element('ul', undefined, 'habit-chips habit-chips--plain');
            list.setAttribute('aria-label', 'Interests');
            for (const interest of card.interests) list.append(element('li', interest, 'habit-chip'));
            block.append(list);
        }
        if (card.looking_for) {
            const looking = element('p', undefined, 'roommate-looking');
            looking.append(element('strong', 'Looking for: '), document.createTextNode(card.looking_for));
            block.append(looking);
        }
        return block.childElementCount ? block : null;
    }

    // Ids of students with the verified badge, filled from verified_students after each load.
    const verifiedIds = new Set();

    async function loadBadges(ids) {
        if (!window.SubletBadge) return;
        const found = await window.SubletBadge.lookup(client, ids);
        for (const id of found) verifiedIds.add(id);
    }

    function nameWithBadge(tag, text, userId, className) {
        const name = element(tag, undefined, className);
        name.append(document.createTextNode(text));
        if (window.SubletBadge && verifiedIds.has(userId)) name.append(' ', window.SubletBadge.element());
        return name;
    }

    function identityBlock(card, preview) {
        const identity = element('div', undefined, 'roommate-identity');
        const name = nameWithBadge('h3', card.display_name || (preview ? 'Your display name' : 'Student'),
            preview ? account.user_id : card.user_id, 'roommate-name');
        identity.append(name, element('p', `${card.university} · Year ${card.year_of_study || 'not added'}${card.major ? ' · ' + card.major : ''}`, 'muted'));
        return identity;
    }

    function createCard(card, preview = false, feature = false) {
        const article = element('article', undefined, feature ? 'roommate-card roommate-card--feature' : 'roommate-card');
        const top = element('div', undefined, 'roommate-card-top');
        top.append(avatarFor(card), identityBlock(card, preview));
        if (!preview) top.append(starButton(card));
        article.append(top);

        if (!preview) {
            const scoreRow = element('div', undefined, 'roommate-score-row');
            const band = helpers.scoreBand(card.comparison.score);
            const scoreText = element('div', undefined, 'roommate-score-text');
            scoreText.append(element('strong', band.label, `band band--${band.key}`),
                element('span', `Compared ${card.comparison.coverage}% of weighted factors`, 'roommate-caption'));
            scoreRow.append(scoreRing(card.comparison.score, feature ? 'lg' : 'md'), scoreText);
            article.append(scoreRow);

            const habits = helpers.sharedHabits(card);
            if (habits.length) {
                const chips = element('ul', undefined, 'habit-chips');
                chips.setAttribute('aria-label', 'Habits you share');
                for (const habit of habits) {
                    const chip = element('li', undefined, 'habit-chip');
                    chip.append(icon('check'), document.createTextNode(habit));
                    chips.append(chip);
                }
                article.append(chips);
            }
            const difference = helpers.biggestDifference(card, savedPreferences);
            const note = element('p', undefined, difference ? 'match-difference' : 'match-difference is-none');
            note.append(icon(difference ? 'info' : 'circle-check'), document.createTextNode(difference || 'No clear differences in what you both shared.'));
            article.append(note);
        } else {
            article.append(element('p', 'Each student sees their match score with you here, plus the habits you share.', 'preview-note'));
        }

        if (card.bio) article.append(element('p', card.bio, feature ? 'roommate-bio roommate-bio--clamp' : 'roommate-bio'));
        else if (preview) article.append(element('p', 'Your introduction will appear here.', 'roommate-bio'));
        const details = detailBlock(card);
        if (details) article.append(details);

        const facts = element('dl', undefined, 'roommate-facts');
        addFact(facts, 'Budget', budgetLabel(card));
        addFact(facts, 'Move-in', helpers.dateLabel(card.move_in_date));
        addFact(facts, 'Area', card.preferred_area || 'Any area');
        if (!feature) addFact(facts, 'Stay', card.stay_months ? card.stay_months + ' months' : 'Not added');
        article.append(facts);

        if (preview) {
            const lifestyle = element('ul', undefined, 'habit-chips habit-chips--plain');
            for (const key of Object.keys(helpers.habitLabels)) {
                const label = helpers.habitLabels[key][card[key]];
                if (label) lifestyle.append(element('li', label, 'habit-chip'));
            }
            article.append(element('p', 'Habits students compare with theirs:', 'roommate-caption'), lifestyle,
                element('p', 'This preview does not publish your profile.', 'roommate-caption'));
            return article;
        }

        const actions = element('div', undefined, 'roommate-actions');
        if (!card.request_status) {
            actions.append(button('Request connection', event => sendRequest(card, event.currentTarget), 'button'));
        } else {
            const label = card.request_status === 'pending'
                ? card.request_direction === 'incoming' ? 'Incoming request' : 'Request sent'
                : card.request_status === 'accepted' ? 'Connected' : 'Request closed';
            actions.append(element('span', label, 'badge'));
            actions.append(button('View requests', () => showSection('requests')));
        }
        actions.append(button('Why this match?', () => showComparison(card), 'button secondary'));
        const more = element('span', undefined, 'roommate-more');
        more.append(button('Block', event => blockStudent(card.user_id, card.display_name, event.currentTarget), 'text-button roommate-block'));
        if (extras.state.available) {
            more.append(button('Report', () => window.SubletReport.open({ client, type: 'profile', id: card.user_id, name: card.display_name }), 'text-button roommate-report'));
        }
        actions.append(more);
        article.append(actions);
        return article;
    }

    // ---------- shortlist (browser only) ----------

    const shortlistKey = 'roommateShortlist:' + account.user_id;
    let shortlist = new Map();
    let showingShortlist = false;
    try {
        const stored = JSON.parse(localStorage.getItem(shortlistKey) || '[]');
        if (!Array.isArray(stored)) throw new Error('Invalid shortlist');
        for (const entry of stored) {
            if (entry && typeof entry.user_id === 'string') shortlist.set(entry.user_id, { user_id: entry.user_id, display_name: String(entry.display_name || 'Student') });
        }
    } catch (_) {
        shortlist = new Map();
    }

    function writeShortlist() {
        try {
            localStorage.setItem(shortlistKey, JSON.stringify([...shortlist.values()]));
        } catch (_) {
            auth.message('Shortlist unavailable', 'Browser storage is full or disabled, so the shortlist could not be saved.');
        }
    }

    function toggleShortlist(card) {
        if (shortlist.has(card.user_id)) shortlist.delete(card.user_id);
        else shortlist.set(card.user_id, { user_id: card.user_id, display_name: card.display_name });
        writeShortlist();
        const focusId = card.user_id;
        renderMatches();
        const again = [...byId('matchResults').querySelectorAll('.star-button')]
            .find(star => star.closest('.roommate-card')?.dataset.userId === focusId);
        if (again) again.focus();
    }

    // ---------- results ----------

    let lastCards = [];

    function skeletons(count) {
        return Array.from({ length: count }, () => {
            const card = element('div', undefined, 'roommate-card skeleton-card');
            card.setAttribute('aria-hidden', 'true');
            for (const width of [60, 40, 90, 75, 50]) {
                const line = element('span', undefined, 'skeleton-line');
                line.style.width = width + '%';
                card.append(line);
            }
            return card;
        });
    }

    function emptyState(title, text, actionLabel, action) {
        const box = byId('matchEmpty');
        box.replaceChildren(element('h3', title), element('p', text));
        if (actionLabel) box.append(button(actionLabel, action, 'button'));
        box.hidden = false;
    }

    function renderMatches() {
        const sort = byId('sortMatches').value;
        let cards = helpers.sortMatches(lastCards, sort, savedPreferences);
        byId('shortlistCount').textContent = shortlist.size ? String(shortlist.size) : '';
        byId('matchEmpty').hidden = true;
        if (showingShortlist) cards = cards.filter(card => shortlist.has(card.user_id));

        const container = byId('matchResults');
        container.replaceChildren();
        const tag = (node, card) => { node.dataset.userId = card.user_id; return node; };

        if (!showingShortlist && sort === 'best' && cards.length) {
            const best = cards.slice(0, 3);
            const section = element('section', undefined, 'best-matches');
            section.setAttribute('aria-label', 'Best matches');
            section.append(element('h3', currentOffset === 0 ? 'Best matches' : 'Top of this page', 'match-section-title'));
            const row = element('div', undefined, 'best-matches__row');
            row.append(...best.map(card => tag(createCard(card, false, true), card)));
            section.append(row);
            container.append(section);
            cards = cards.slice(3);
            if (cards.length) container.append(element('h3', 'More matches', 'match-section-title'));
        }
        const grid = element('div', undefined, 'roommate-grid');
        grid.append(...cards.map(card => tag(createCard(card), card)));
        container.append(grid);

        if (showingShortlist) {
            const missing = [...shortlist.values()].filter(entry => !lastCards.some(card => card.user_id === entry.user_id));
            if (missing.length) {
                const note = element('div', undefined, 'shortlist-missing');
                note.append(element('p', 'Not in the current results. Reset your filters or check the next page to see them again:', 'roommate-caption'));
                for (const entry of missing) {
                    const row = element('div', undefined, 'saved-row');
                    row.append(element('span', entry.display_name), button('Remove', () => {
                        shortlist.delete(entry.user_id);
                        writeShortlist();
                        renderMatches();
                    }, 'button secondary button-sm'));
                    note.append(row);
                }
                container.append(note);
            }
            if (!shortlist.size) emptyState('Your shortlist is empty', 'Tap the star on a match to keep them here while you decide.', 'Show all matches', () => setShortlistView(false));
        }
    }

    function setShortlistView(on) {
        showingShortlist = on;
        byId('allMatchesView').setAttribute('aria-pressed', String(!on));
        byId('shortlistView').setAttribute('aria-pressed', String(on));
        renderMatches();
    }

    function showEmptyMatches() {
        if (byId('overlapFilter').checked) {
            emptyState('No matches with an overlapping budget', 'Widen your budget filter to include students whose range doesn’t overlap yours.', 'Widen your budget filter', () => {
                byId('overlapFilter').checked = false;
                searchMatches(0);
            });
        } else if (byId('universityFilter').value || byId('housingFilter').value || byId('areaFilter').value.trim() || byId('scoreFilter').value !== '0') {
            emptyState('No matches for these filters', 'Clear the university, area, housing type or minimum match filters to see more students.', 'Reset filters', () => {
                byId('filterForm').reset();
                searchMatches(0);
            });
        } else {
            emptyState('No other published profiles yet', 'Matches appear as soon as another student publishes a profile. Share SubletCampus with friends who are looking too.');
        }
    }

    async function searchMatches(offset) {
        const generation = ++searchGeneration;
        currentOffset = offset;
        byId('matchResults').replaceChildren();
        byId('matchEmpty').hidden = true;
        byId('previousMatches').disabled = true;
        byId('nextMatches').disabled = true;
        byId('pageNumber').textContent = '';
        updateVisibility();
        if (!published || !profileReady) {
            byId('matchStatus').textContent = 'Your profile needs to be published before you can find matches.';
            emptyState('Publish your profile so others can find you', 'Matches only show between students who have both turned on discovery. Finish your profile and switch discovery on.', 'Go to my profile', () => showSection('profile'));
            return;
        }
        byId('searchMatches').disabled = true;
        byId('matchStatus').textContent = 'Finding students with similar housing plans…';
        const grid = element('div', undefined, 'roommate-grid');
        grid.append(...skeletons(4));
        byId('matchResults').append(grid);
        byId('matchResults').setAttribute('aria-busy', 'true');
        try {
            const cards = await call(matchRpc, {
                p_university: byId('universityFilter').value || null,
                p_area: byId('areaFilter').value.trim() || null,
                p_housing_type: byId('housingFilter').value || null,
                p_min_score: Number(byId('scoreFilter').value),
                p_overlap_only: byId('overlapFilter').checked,
                p_limit: pageSize + 1,
                p_offset: offset
            });
            if (generation !== searchGeneration) return;
            if (!Array.isArray(cards)) throw new Error('Invalid matches');
            hasNextPage = cards.length > pageSize;
            lastCards = cards.slice(0, pageSize);
            await loadBadges(lastCards.map(card => card.user_id));
            if (generation !== searchGeneration) return;
            renderMatches();
            if (!lastCards.length && !showingShortlist) showEmptyMatches();
            const total = offset + lastCards.length;
            byId('summaryMatchCount').textContent = lastCards.length ? `${total}${hasNextPage ? '+' : ''}` : offset ? `${offset}` : '0';
            byId('matchStatus').textContent = lastCards.length ? `${lastCards.length} ${lastCards.length === 1 ? 'student' : 'students'} on this page.` : 'No published profiles match these filters.';
            byId('pageNumber').textContent = lastCards.length || offset ? `Page ${Math.floor(offset / pageSize) + 1}` : '';
            byId('previousMatches').disabled = offset === 0;
            byId('nextMatches').disabled = !hasNextPage;
        } catch (error) {
            if (generation === searchGeneration) {
                byId('matchResults').replaceChildren();
                byId('matchStatus').textContent = readableError(error, 'Matches could not be loaded. Try again shortly.');
            }
        } finally {
            if (generation === searchGeneration) {
                byId('searchMatches').disabled = !published || !profileReady;
                byId('matchResults').removeAttribute('aria-busy');
            }
        }
    }

    function shortlistViewCount() {
        byId('shortlistCount').textContent = shortlist.size ? String(shortlist.size) : '';
    }

    // Part of the summary strip: the request count shows before the tab is opened.
    async function loadRequestCount() {
        try {
            const requests = await call('my_roommate_requests');
            if (Array.isArray(requests)) showRequestCount(requests);
        } catch (_) {
            byId('summaryRequestCount').textContent = '–';
        }
    }

    function extraCompletionChecks() {
        return extras.extraChecks(false);
    }

    // Lists what is missing, each item linking to the field that fixes it.
    function renderCompletionList(result) {
        const box = byId('completionList');
        box.hidden = result.missing.length === 0;
        byId('completionHeading').textContent = `Your profile is ${result.percent}% complete.`;
        const list = byId('completionMissing');
        list.replaceChildren();
        const hrefs = new Map(extraCompletionChecks().map(check => [check.key, check.href]));
        for (const item of result.missing) {
            const link = element('a', item.label);
            link.href = hrefs.get(item.key) || '#' + item.key;
            link.addEventListener('click', event => {
                const target = link.getAttribute('href');
                if (!target.startsWith('#')) return;
                event.preventDefault();
                focusField(target.slice(1));
            });
            const entry = element('li');
            entry.append(link);
            list.append(entry);
        }
    }

    function focusField(id) {
        showSection('profile');
        const field = byId(id);
        if (!field) return;
        field.scrollIntoView({ block: 'center' });
        field.focus({ preventScroll: true });
    }

    // ---------- filter sheet on small screens ----------

    function setFilterSheet(open) {
        byId('filterSheet').classList.toggle('is-open', open);
        byId('filterScrim').hidden = !open;
        byId('openFilters').setAttribute('aria-expanded', String(open));
        document.body.classList.toggle('sheet-open', open);
        if (open) byId('universityFilter').focus();
        else if (document.activeElement && byId('filterSheet').contains(document.activeElement)) byId('openFilters').focus();
    }

    // ---------- summary strip ----------

    function updateCompletion() {
        const values = { ...(savedProfile || {}), ...(savedPreferences || {}) };
        const result = helpers.completion(values, extraCompletionChecks());
        byId('summaryProfile').dataset.first = result.missing[0] ? (extraCompletionChecks().find(check => check.key === result.missing[0].key)?.href || '#' + result.missing[0].key) : '';
        byId('summaryCompletion').textContent = String(result.percent);
        byId('summaryCompletionBar').style.width = result.percent + '%';
        byId('summaryProfile').setAttribute('aria-label', `Profile ${result.percent}% complete. ${result.missing.length ? 'Missing: ' + result.missing.map(item => item.label).join(', ') + '.' : 'Nothing missing.'}`);
        renderCompletionList(result);
        return result;
    }

    function showRequestCount(requests) {
        const count = requests.filter(request => request.direction === 'incoming' && request.status === 'pending').length;
        byId('summaryRequestCount').textContent = String(count);
        byId('requestsTabCount').textContent = count ? String(count) : '';
    }

    async function sendRequest(card, trigger) {
        const accepted = await confirmAction('Connect with ' + card.display_name + '?',
            'If this student accepts, both of you will be able to see each other’s university email address. Your phone number and alternative email stay private.', 'Send request');
        if (!accepted) return;
        trigger.disabled = true;
        try {
            await call('send_roommate_request', { p_recipient: card.user_id });
            await searchMatches(currentOffset);
            byId('matchStatus').textContent = 'Your request is saved. Open Requests to check its status.';
        } catch (error) {
            await auth.message('Could not send request', readableError(error, 'The request could not be sent. Refresh the matches and try again.'));
        } finally {
            if (trigger.isConnected) trigger.disabled = false;
        }
    }

    async function requestAction(request, action, trigger) {
        if (action === 'accept') {
            const accepted = await confirmAction('Accept this connection?',
                'Accepting lets both of you see each other’s university email address. You can disconnect or block the student later.', 'Accept and share email');
            if (!accepted) return;
        } else if (action === 'disconnect') {
            const accepted = await confirmAction('End this connection?',
                'University email addresses will no longer be shown through this connection. Either person may already have copied an address.', 'Disconnect');
            if (!accepted) return;
        }
        trigger.disabled = true;
        try {
            await call('respond_roommate_request', { p_request_id: request.id, p_action: action });
            await refreshRequests();
        } catch (error) {
            await auth.message('Could not update request', readableError(error, 'The request could not be updated. Refresh and try again.'));
        } finally {
            if (trigger.isConnected) trigger.disabled = false;
        }
    }

    function createRequest(request) {
        const article = element('article', undefined, 'roommate-request');
        article.append(element('span', `${request.direction === 'incoming' ? 'Received' : 'Sent'} · ${request.status}`, 'badge'));
        article.append(nameWithBadge('h3', request.display_name, request.other_user_id));
        if (request.university) article.append(element('p', request.university, 'muted'));
        if (request.contact_email) {
            article.append(element('p', 'University email shared by mutual agreement:'));
            const email = element('a', request.contact_email);
            email.href = 'mailto:' + request.contact_email;
            article.append(email);
        } else if (request.status === 'accepted') {
            article.append(element('p', 'Contact access is unavailable while a profile is paused or an account is inactive.', 'muted'));
        }
        const actions = element('div', undefined, 'roommate-actions');
        if (request.status === 'pending') {
            if (request.direction === 'incoming') {
                if (request.available) actions.append(button('Accept and share email', event => requestAction(request, 'accept', event.currentTarget), 'button'));
                actions.append(button('Decline', event => requestAction(request, 'decline', event.currentTarget)));
            } else {
                actions.append(button('Cancel request', event => requestAction(request, 'cancel', event.currentTarget)));
            }
        } else if (request.status === 'accepted') {
            actions.append(button('Disconnect', event => requestAction(request, 'disconnect', event.currentTarget)));
        } else {
            article.append(element('p', 'This request is closed. Repeated requests to the same student are not sent.', 'roommate-caption'));
        }
        actions.append(button('Block', event => blockStudent(request.other_user_id, request.display_name, event.currentTarget), 'button secondary roommate-danger'));
        article.append(actions);
        return article;
    }

    async function refreshRequests() {
        const generation = ++requestsGeneration;
        byId('refreshRequests').disabled = true;
        byId('requestStatus').textContent = 'Loading requests…';
        byId('requestList').replaceChildren();
        byId('blockedList').replaceChildren();
        try {
            const [requests, blocks] = await Promise.all([call('my_roommate_requests'), call('my_roommate_blocks')]);
            if (generation !== requestsGeneration) return;
            if (!Array.isArray(requests) || !Array.isArray(blocks)) throw new Error('Invalid requests');
            showRequestCount(requests);
            await loadBadges(requests.map(request => request.other_user_id));
            if (generation !== requestsGeneration) return;
            if (!byId('requestsPanel').hidden) window.SubletNotices?.markSeen('requests', requests);
            byId('requestList').replaceChildren(...requests.map(createRequest));
            byId('requestStatus').textContent = requests.length ? `${requests.length} recent ${requests.length === 1 ? 'request' : 'requests'}.` : 'No connection requests yet.';
            for (const blocked of blocks) {
                const row = element('div', undefined, 'saved-row');
                row.append(element('span', blocked.display_name));
                row.append(button('Unblock', event => unblockStudent(blocked.user_id, event.currentTarget)));
                byId('blockedList').append(row);
            }
            if (!blocks.length) byId('blockedList').append(element('p', 'No blocked students.', 'muted'));
        } catch (error) {
            if (generation === requestsGeneration) byId('requestStatus').textContent = readableError(error, 'Requests could not be loaded. Try again shortly.');
        } finally {
            if (generation === requestsGeneration) byId('refreshRequests').disabled = false;
        }
    }

    async function blockStudent(userId, name, trigger) {
        const accepted = await confirmAction('Block ' + name + '?',
            'You won’t appear in each other’s matches. Existing requests and connections will close, and shared email addresses will no longer be shown here.', 'Block student');
        if (!accepted) return;
        trigger.disabled = true;
        try {
            await call('set_roommate_block', { p_other: userId, p_blocked: true });
            if (!byId('browsePanel').hidden) await searchMatches(currentOffset);
            if (!byId('requestsPanel').hidden) await refreshRequests();
        } catch (error) {
            await auth.message('Could not block student', readableError(error, 'The block could not be saved. Try again.'));
        } finally {
            if (trigger.isConnected) trigger.disabled = false;
        }
    }

    async function unblockStudent(userId, trigger) {
        trigger.disabled = true;
        try {
            await call('set_roommate_block', { p_other: userId, p_blocked: false });
            await refreshRequests();
        } catch (error) {
            await auth.message('Could not unblock student', readableError(error, 'Please try again shortly.'));
        } finally {
            if (trigger.isConnected) trigger.disabled = false;
        }
    }

    async function saveProfile(event) {
        event.preventDefault();
        if (saving || byId('profileFields').disabled) return;
        const values = readForm();
        const publish = byId('publishProfile').checked;
        const errors = helpers.validate(values, publish);
        byId('formErrors').textContent = errors.join(' ');
        if (errors.length) {
            await auth.message('Check your profile', errors.join('\n'));
            return;
        }
        saving = true;
        byId('profileFields').disabled = true;
        try {
            const result = await call('save_roommate_profile', {
                p_profile: values.profile,
                p_preferences: values.preferences,
                p_publish: publish,
                p_expected_updated_at: profileVersion
            });
            profileVersion = result.updated_at;
            if (extras.state.available) await extras.save(readDetails());
            savedProfile = { ...values.profile, matching_enabled: result.matching_enabled, updated_at: result.updated_at };
            savedPreferences = values.preferences;
            published = result.matching_enabled;
            profileReady = helpers.validate(values, true).length === 0;
            dirty = false;
            updateCompletion();
            searchGeneration += 1;
            byId('matchResults').replaceChildren();
            byId('pageStatus').textContent = published ? 'Your roommate profile is saved and discovery is on.' : 'Your private draft is saved. Other students cannot discover it.';
            updateVisibility();
            await auth.message('Profile saved', published ? 'Your profile is now visible to other participating students.' : 'Your draft is saved to your account and stays private.');
        } catch (error) {
            const message = readableError(error, 'Your changes could not be saved. Your edits are still in the form.');
            byId('formErrors').textContent = message;
            if (error?.code === '40001') byId('retryProfile').hidden = false;
            await auth.message('Could not save profile', message);
        } finally {
            saving = false;
            byId('profileFields').disabled = false;
        }
    }

    async function pauseDiscovery() {
        if (saving || !published) return;
        const accepted = await confirmAction('Pause roommate discovery?',
            'Your saved profile will stay in your account. Other students won’t find it or retrieve your university email through this feature while discovery is paused.', 'Pause discovery');
        if (!accepted) return;
        saving = true;
        byId('profileFields').disabled = true;
        try {
            await call('set_roommate_visibility', { p_visible: false });
            published = false;
            byId('publishProfile').checked = false;
            searchGeneration += 1;
            byId('matchResults').replaceChildren();
            updateVisibility();
            const result = await client.from('student_profiles').select('updated_at').eq('user_id', account.user_id).single();
            profileVersion = result.error ? null : result.data.updated_at;
            byId('pageStatus').textContent = 'Discovery is paused. Your profile is private.';
        } catch (error) {
            await auth.message('Could not pause discovery', readableError(error, 'Please check your connection and try again.'));
        } finally {
            saving = false;
            byId('profileFields').disabled = false;
        }
    }

    for (const [key, labels] of Object.entries(helpers.choices)) {
        const select = byId(key);
        if (key !== 'housing_type') select.append(new Option('Choose an answer', ''));
        for (const [value, label] of Object.entries(labels)) select.append(new Option(label, value));
    }
    for (const [value, label] of Object.entries(helpers.choices.housing_type)) {
        byId('housingFilter').append(new Option(label, value));
    }
    byId('profileUniversity').textContent = account.university;
    byId('roommateForm').addEventListener('submit', saveProfile);
    byId('roommateForm').addEventListener('input', event => {
        if (event.target.id === 'photoInput') return;
        markDirty();
    });
    for (const [value, label] of Object.entries(window.SubletProfile.studyHabits)) byId('study_habit').append(new Option(label, value));
    for (const [value, label] of Object.entries(window.SubletProfile.cookingLabels)) byId('cooking').append(new Option(label, value));
    byId('interests').addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ',') {
            event.preventDefault();
            addInterest();
        } else if (event.key === 'Backspace' && !byId('interests').value && interests.length) {
            interests.pop();
            renderInterests();
        }
    });
    byId('photoInput').addEventListener('change', changePhoto);
    byId('removePhoto').addEventListener('click', deletePhoto);
    byId('previewProfile').addEventListener('click', () => {
        const values = readForm();
        const details = extras.state.available ? { ...readDetails(), photo_path: extras.state.details?.photo_path } : {};
        const card = { ...values.profile, ...values.preferences, ...details, university: account.university };
        byId('profilePreview').replaceChildren(createCard(card, true));
        byId('profilePreview').hidden = false;
        byId('profilePreview').scrollIntoView({ block: 'nearest', behavior: 'auto' });
    });
    byId('pauseDiscovery').addEventListener('click', pauseDiscovery);
    for (const name of ['profile', 'browse', 'requests']) byId(name + 'Tab').addEventListener('click', () => showSection(name));
    byId('filterForm').addEventListener('submit', event => { event.preventDefault(); setFilterSheet(false); searchMatches(0); });
    byId('sortMatches').addEventListener('change', renderMatches);
    byId('allMatchesView').addEventListener('click', () => setShortlistView(false));
    byId('shortlistView').addEventListener('click', () => setShortlistView(true));
    byId('openFilters').addEventListener('click', () => setFilterSheet(true));
    byId('closeFilters').addEventListener('click', () => setFilterSheet(false));
    byId('filterScrim').addEventListener('click', () => setFilterSheet(false));
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && byId('filterSheet').classList.contains('is-open')) setFilterSheet(false);
    });
    byId('summaryMatches').addEventListener('click', () => showSection('browse'));
    byId('summaryRequests').addEventListener('click', () => showSection('requests'));
    byId('summaryProfile').addEventListener('click', () => {
        const target = byId('summaryProfile').dataset.first;
        if (target && !target.startsWith('#')) {
            location.href = target;
            return;
        }
        if (target) focusField(target.slice(1));
        else showSection('profile');
    });
    shortlistViewCount();
    byId('resetFilters').addEventListener('click', () => { byId('filterForm').reset(); searchMatches(0); });
    byId('previousMatches').addEventListener('click', () => searchMatches(Math.max(0, currentOffset - pageSize)));
    byId('nextMatches').addEventListener('click', () => { if (hasNextPage) searchMatches(currentOffset + pageSize); });
    byId('refreshRequests').addEventListener('click', refreshRequests);
    byId('retryProfile').addEventListener('click', async () => {
        if (dirty && !(await confirmAction('Reload your saved profile?', 'Your unsaved edits will be replaced by the saved version.', 'Reload profile'))) return;
        await loadProfile();
    });

    let browserDraft = null;
    try {
        const stored = localStorage.getItem('subletCampusMyProfile:' + account.user_id);
        if (stored) {
            browserDraft = helpers.legacyDraft(JSON.parse(stored));
            byId('legacyNotice').hidden = false;
        }
    } catch (_) {
        byId('pageStatus').textContent = 'An old browser draft could not be read. Your account profile can still be used.';
    }
    byId('importLegacy').addEventListener('click', async () => {
        if (!browserDraft || byId('profileFields').disabled) return;
        const accepted = await confirmAction('Load your browser draft?', 'This replaces the fields on screen, but does not save or publish them. Review dates and any unanswered preferences before saving.', 'Load draft');
        if (!accepted) return;
        for (const [key, value] of Object.entries(browserDraft)) byId(key).value = value;
        byId('publishProfile').checked = false;
        dirty = true;
        byId('pageStatus').textContent = 'Browser draft loaded. Review every field before saving. The old browser copy has not been deleted.';
        updateVisibility();
    });

    // Opens one profile from a link such as match.html?profile=<id> (the flatmate link on listings).
    async function openLinkedProfile(userId) {
        try {
            const card = await call('roommate_profile_card', { p_user: userId });
            await loadBadges([card.user_id]);
            const holder = element('section', undefined, 'linked-profile');
            holder.setAttribute('aria-labelledby', 'linkedProfileTitle');
            const title = element('h2', 'From a room listing', 'match-section-title');
            title.id = 'linkedProfileTitle';
            holder.append(title, createCard(card, false, true));
            byId('browsePanel').prepend(holder);
            showSection('browse');
            holder.scrollIntoView({ block: 'start' });
        } catch (error) {
            await auth.message('Profile not available', readableError(error, 'This profile is not available right now.'));
        }
    }

    await loadBadges([account.user_id]);
    await loadProfile();
    loadRequestCount();
    const linkedProfile = new URLSearchParams(location.search).get('profile');
    if (linkedProfile && extras.state.available) openLinkedProfile(linkedProfile);
    if (location.hash.length > 1 && byId(location.hash.slice(1))) focusField(location.hash.slice(1));
})();
