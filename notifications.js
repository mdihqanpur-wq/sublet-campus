// Unread counts in the header: roommate requests on "Roommates" and
// room enquiries on "Find housing". A request counts as unread until the
// student opens the list it sits in. Seen ids are kept in this browser.
(function () {
    'use strict';

    const refreshEvery = 60 * 1000;
    const kinds = {
        requests: { rpc: 'my_roommate_requests', link: 'match.html', label: count => `${count} unread roommate ${count === 1 ? 'request' : 'requests'}`, incoming: item => item.direction === 'incoming' },
        enquiries: { rpc: 'my_housing_requests', link: 'discovery.html', label: count => `${count} unread room ${count === 1 ? 'enquiry' : 'enquiries'}`, incoming: item => item.incoming === true }
    };
    const pending = { requests: [], enquiries: [] };
    let userId = null;
    let timer = null;

    function storageKey(kind) {
        return `subletcampus.seen.${kind}.${userId}`;
    }

    function readSeen(kind) {
        try {
            const stored = JSON.parse(localStorage.getItem(storageKey(kind)) || '[]');
            return new Set(Array.isArray(stored) ? stored.map(String) : []);
        } catch (_) {
            return new Set();
        }
    }

    function writeSeen(kind, ids) {
        try {
            localStorage.setItem(storageKey(kind), JSON.stringify([...ids].slice(-200)));
        } catch (_) {
            // Storage off: counts reset on each visit.
        }
    }

    function bubbleFor(kind) {
        const link = document.querySelector(`.site-nav a[href="${kinds[kind].link}"]`);
        if (!link) return null;
        let bubble = link.querySelector('.nav-count');
        if (!bubble) {
            bubble = document.createElement('span');
            bubble.className = 'nav-count';
            bubble.hidden = true;
            link.append(bubble);
        }
        return bubble;
    }

    function render(kind) {
        const bubble = bubbleFor(kind);
        if (!bubble) return;
        const seen = readSeen(kind);
        const unread = pending[kind].filter(id => !seen.has(id)).length;
        bubble.hidden = unread === 0;
        bubble.textContent = unread > 9 ? '9+' : String(unread);
        if (unread) bubble.setAttribute('aria-label', kinds[kind].label(unread));
        else bubble.removeAttribute('aria-label');
    }

    async function refresh() {
        const client = window.SubletAuth?.client;
        if (!client || !userId) return;
        await Promise.all(Object.entries(kinds).map(async ([kind, config]) => {
            try {
                const { data, error } = await client.rpc(config.rpc);
                if (error || !Array.isArray(data)) return;
                pending[kind] = pendingIds(kind, data);
                render(kind);
            } catch (_) {
                // A failed refresh keeps the last counts.
            }
        }));
    }

    function pendingIds(kind, items) {
        return items.filter(item => item.status === 'pending' && kinds[kind].incoming(item)).map(item => String(item.id));
    }

    // Called by a page when the student opens the list for this kind.
    // Passing the list the page just loaded avoids a second request.
    async function markSeen(kind, items) {
        await window.SubletNotices.ready;
        if (!kinds[kind] || !userId) return;
        if (Array.isArray(items)) pending[kind] = pendingIds(kind, items);
        const seen = readSeen(kind);
        for (const id of pending[kind]) seen.add(id);
        writeSeen(kind, seen);
        render(kind);
    }

    // Messages from the team (a warning, a hidden profile, a removed photo).
    // Shown at the top of the page until the student dismisses them.
    const noticeTitles = {
        warning: 'A message from the SubletCampus team',
        profile_hidden: 'Your roommate profile was hidden',
        photo_removed: 'Your photo was removed',
        listing_changed: 'One of your listings was changed',
        verification: 'About your verified badge'
    };

    function noticeElement(client, notice) {
        const box = document.createElement('section');
        box.className = 'team-notice';
        box.setAttribute('role', 'status');
        const text = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent = noticeTitles[notice.kind] || noticeTitles.warning;
        const body = document.createElement('p');
        body.textContent = notice.message;
        text.append(title, body);
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'button secondary button-sm';
        close.textContent = 'Dismiss';
        close.addEventListener('click', async () => {
            close.disabled = true;
            try {
                const { error } = await client.rpc('dismiss_notice', { p_notice: notice.id });
                if (error) throw error;
                box.remove();
            } catch (_) {
                close.disabled = false;
            }
        });
        box.append(text, close);
        return box;
    }

    async function showTeamNotices() {
        const client = window.SubletAuth?.client;
        const main = document.querySelector('main');
        if (!client || !main) return;
        try {
            const { data, error } = await client.rpc('my_notices');
            if (error || !Array.isArray(data) || !data.length) return;
            const holder = document.createElement('div');
            holder.className = 'team-notices';
            holder.append(...data.map(notice => noticeElement(client, notice)));
            main.prepend(holder);
        } catch (_) {
            // Before migration 007 there are no notices to show.
        }
    }

    function schedule() {
        clearInterval(timer);
        timer = setInterval(() => {
            if (document.visibilityState === 'visible') refresh();
        }, refreshEvery);
    }

    async function start() {
        try {
            const account = await window.SubletAuth?.ready;
            if (!account?.user_id) return;
            userId = account.user_id;
        } catch (_) {
            return;
        }
        await Promise.all([refresh(), showTeamNotices()]);
        schedule();
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') refresh();
        });
    }

    window.SubletNotices = { refresh, markSeen, ready: start() };
})();
