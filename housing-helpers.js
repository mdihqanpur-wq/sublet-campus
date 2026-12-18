// Pure helpers for the housing page. No DOM in here, so the tests can
// require this file straight from Node.

(function (root) {
  'use strict';

  const ROOM_TYPES = ['Shared', 'Private room', 'Studio', 'Flat', 'Dormitory', 'Other'];
  const MAX_AMOUNT = 100000000;

  // Almaty bounding box. Same numbers as the check in 005_real_housing.sql.
  const ALMATY = { minLat: 43.0, maxLat: 43.5, minLng: 76.6, maxLng: 77.2 };

  function safeSource(value) {
    if (!value) return '';

    try {
      const url = new URL(value);
      if (url.protocol !== 'https:') return '';
      if (url.username || url.password) return '';
      return url.href;
    } catch (_) {
      return '';
    }
  }

  function todayIso() {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
  }

  function isWholeAmount(value) {
    return Number.isInteger(value) && value >= 0 && value <= MAX_AMOUNT;
  }

  function insideAlmaty(lat, lng) {
    return Number.isFinite(lat) && Number.isFinite(lng)
      && lat >= ALMATY.minLat && lat <= ALMATY.maxLat
      && lng >= ALMATY.minLng && lng <= ALMATY.maxLng;
  }

  // Returns an error message, or '' when the listing is fine.
  // Drafts only need sane values; publishing needs the full set.
  function validate(listing, publishing = false) {
    if (!ROOM_TYPES.includes(listing.housing_type)) {
      return 'Choose a room type.';
    }

    if (!isWholeAmount(listing.price) || !isWholeAmount(listing.deposit)) {
      return 'Enter whole KZT amounts between 0 and 100,000,000.';
    }

    if (listing.source_url && !safeSource(listing.source_url)) {
      return 'Enter a full HTTPS source link.';
    }

    const hasLat = listing.latitude !== null;
    const hasLng = listing.longitude !== null;
    if (hasLat !== hasLng) {
      return 'Enter both coordinates or leave both blank.';
    }
    if (hasLat && !insideAlmaty(listing.latitude, listing.longitude)) {
      return 'Choose coordinates within Almaty.';
    }

    if (listing.available_from && listing.available_until
      && listing.available_until < listing.available_from) {
      return 'The end date must follow the start date.';
    }

    if (!publishing) return '';

    if (listing.title.length < 5) return 'Add a title of at least 5 characters.';
    if (listing.description.length < 30) return 'Describe the room in at least 30 characters.';
    if (listing.area.length < 3 || listing.university.length < 2) {
      return 'Add the area and nearby university.';
    }
    if (listing.price <= 0 || !listing.available_from) {
      return 'Add monthly rent and an availability date.';
    }
    if (!listing.rights_confirmed) {
      return 'Confirm that you can offer this room and use its photos.';
    }
    if (listing.available_until && listing.available_until < todayIso()) {
      return 'The availability end date has passed.';
    }

    return '';
  }

  function matches(item, university, roomType, query) {
    if (university !== 'All' && item.university !== university) return false;
    if (roomType !== 'All' && item.category !== roomType) return false;

    const needle = query.trim().toLowerCase();
    if (!needle) return true;

    const haystack = [item.title, item.university, item.area, item.description, item.owner_name]
      .join(' ')
      .toLowerCase();
    return haystack.includes(needle);
  }

  // Turns a database row into the shape the map and cards expect.
  // The "housing:" prefix keeps these ids apart from the old listing ids
  // that may still sit in someone's saved list.
  function record(row) {
    return {
      ...row,
      id: `housing:${row.id}`,
      rawId: row.id,
      category: row.housing_type,
      source: 'student',
      details: row.area,
      price: Number(row.price),
    };
  }

  function daysSince(timestamp, now = Date.now()) {
    const then = new Date(timestamp).getTime();
    if (!Number.isFinite(then)) return null;
    return Math.max(0, Math.floor((now - then) / 86400000));
  }

  function postedLabel(timestamp, now = Date.now()) {
    const days = daysSince(timestamp, now);
    if (days === null) return '';
    if (days === 0) return 'Posted today';
    if (days === 1) return 'Posted yesterday';
    if (days < 30) return `Posted ${days} days ago`;
    return 'Posted over a month ago';
  }

  const api = {
    types: ROOM_TYPES,
    safeSource,
    validate,
    matches,
    record,
    postedLabel,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.HousingHelpers = api;
  }
})(typeof window === 'undefined' ? globalThis : window);
