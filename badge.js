// The verified badge: a small coral seal with a white check and a thin navy edge.
// Drawn by hand as one SVG path (eight rounded lobes) and one check stroke.
(function () {
    'use strict';

    const label = 'Verified by SubletCampus';
    const svgNs = 'http://www.w3.org/2000/svg';
    const sealPath = 'M12 2.5 A4 4 0 0 1 18.72 5.28 A4 4 0 0 1 21.5 12 A4 4 0 0 1 18.72 18.72 '
        + 'A4 4 0 0 1 12 21.5 A4 4 0 0 1 5.28 18.72 A4 4 0 0 1 2.5 12 A4 4 0 0 1 5.28 5.28 A4 4 0 0 1 12 2.5 Z';
    const checkPath = 'M7.8 12.4 L10.7 15.2 L16.3 9.3';

    function element() {
        const holder = document.createElement('span');
        holder.className = 'verified-badge';
        holder.setAttribute('role', 'img');
        holder.setAttribute('aria-label', label);
        holder.title = label;
        const svg = document.createElementNS(svgNs, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        const seal = document.createElementNS(svgNs, 'path');
        seal.setAttribute('d', sealPath);
        seal.setAttribute('class', 'verified-badge__seal');
        const check = document.createElementNS(svgNs, 'path');
        check.setAttribute('d', checkPath);
        check.setAttribute('class', 'verified-badge__check');
        svg.append(seal, check);
        holder.append(svg);
        return holder;
    }

    // Asks which of these students carry the badge. Returns a Set of user ids.
    // Before migration 007 runs, or on any error, the set is empty.
    async function lookup(client, ids) {
        const unique = [...new Set(ids.filter(Boolean))].slice(0, 200);
        if (!unique.length) return new Set();
        try {
            const { data, error } = await client.rpc('verified_students', { p_ids: unique });
            return error || !Array.isArray(data) ? new Set() : new Set(data);
        } catch (_) {
            return new Set();
        }
    }

    window.SubletBadge = { element, lookup, label };
})();
