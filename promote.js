// Promoted listings: a poster pays to keep a published room at the top of
// Explore for 7 to 30 days. They pick the length on a slider, pay with the
// team's QR, tap "I've paid", and an admin confirms the transfer from the
// Payments tab. See 008_promoted_listings.sql and 009.

(function () {
  'use strict';

  // Same formula as sublet_private.promotion_price in 009.
  const MIN_DAYS = 7;
  const MAX_DAYS = 30;
  const BASE_PRICE = 1500;
  const PER_EXTRA_DAY = 150;
  const QUICK_PICKS = [7, 14, 30];

  // Swap this file to change where payments go.
  const QR_IMAGE = 'images/payments/payment-qr.jpg';

  function priceFor(days) {
    return BASE_PRICE + (days - MIN_DAYS) * PER_EXTRA_DAY;
  }

  function money(value) {
    return `${value.toLocaleString('en-US')} ₸`;
  }
  const CHECK_EVERY_MS = 4000;
  const STOP_CHECKING_AFTER_MS = 15 * 60 * 1000;

  function create({ client, ui, onConfirmed }) {
    const { node, icon, openDialog } = ui;

    let active = new Map();   // listing id -> ends_at
    let mine = new Map();     // listing id -> { status, ends_at, reject_reason }
    let available = true;
    let watchTimer = null;
    let openPaymentDialog = null;

    async function load() {
      const { data, error } = await client.rpc('promoted_listings');
      if (error) {
        // Without migration 008 the page simply has no promotions.
        available = false;
        active = new Map();
        mine = new Map();
        return;
      }
      available = true;
      active = new Map((data?.active || []).map(row => [row.listing_id, row.ends_at]));
      mine = new Map((data?.mine || []).map(row => [row.listing_id, row]));
    }

    function isPromoted(item) {
      return item.source === 'student' && active.has(item.rawId);
    }

    function stateOf(item) {
      const row = mine.get(item.rawId);
      if (!row) return 'none';
      if (row.status === 'active' && row.ends_at && new Date(row.ends_at) > new Date()) return 'active';
      if (row.status === 'pending') return 'pending';
      if (row.status === 'rejected') return 'rejected';
      return 'none';
    }

    function endDate(item) {
      const ends = mine.get(item.rawId)?.ends_at || active.get(item.rawId);
      if (!ends) return '';
      return new Date(ends).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    }

    function badge() {
      const element = node('span', undefined, 'badge badge-promoted');
      element.append(icon('star', 'icon icon-sm'), document.createTextNode('Promoted'));
      return element;
    }

    // Promoted rooms first, newest promotion first; everything else keeps its order.
    function sortPromotedFirst(items) {
      const order = [...active.keys()];
      return [...items].sort((a, b) => {
        const rankA = isPromoted(a) ? order.indexOf(a.rawId) : Infinity;
        const rankB = isPromoted(b) ? order.indexOf(b.rawId) : Infinity;
        return rankA - rankB;
      });
    }

    // ---------- toast ----------

    function toast(title, text) {
      const box = node('div', undefined, 'promo-toast');
      box.setAttribute('role', 'status');
      const mark = node('span', undefined, 'promo-toast__icon');
      mark.append(icon('circle-check'));
      const words = node('div');
      words.append(node('strong', title), node('p', text));
      box.append(mark, words);
      document.body.append(box);
      requestAnimationFrame(() => box.classList.add('is-visible'));
      setTimeout(() => {
        box.classList.remove('is-visible');
        setTimeout(() => box.remove(), 400);
      }, 6000);
    }

    // ---------- waiting for the admin ----------

    function watch(item) {
      clearInterval(watchTimer);
      const startedAt = Date.now();
      watchTimer = setInterval(async () => {
        if (Date.now() - startedAt > STOP_CHECKING_AFTER_MS) {
          clearInterval(watchTimer);
          return;
        }
        await load();
        const state = stateOf(item);
        // Close the payment and details windows so the result is visible on the page.
        if (state === 'active' || state === 'rejected') {
          document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
        }
        if (state === 'active') {
          clearInterval(watchTimer);
          toast('Payment confirmed', `"${item.title}" is now promoted until ${endDate(item)}.`);
          if (onConfirmed) onConfirmed(item);
        } else if (state === 'rejected') {
          clearInterval(watchTimer);
          toast('Payment not confirmed', mine.get(item.rawId)?.reject_reason || 'Contact the SubletCampus team.');
          if (onConfirmed) onConfirmed(item);
        }
      }, CHECK_EVERY_MS);
    }

    // ---------- the payment dialog ----------

    function open(item) {
      let days = MIN_DAYS;

      const dialog = node('dialog', undefined, 'campus-dialog promo-dialog');
      dialog.setAttribute('aria-labelledby', 'promo-title');

      const heading = node('h2', 'Promote your listing');
      heading.id = 'promo-title';
      const lead = node('p', `Keep "${item.title}" at the top of Find housing with a Promoted badge.`, 'muted');

      // --- length and price ---
      const price = node('p', undefined, 'promo-price');
      const priceValue = node('span');
      const priceDays = node('small');
      price.append(priceValue, priceDays);

      const perDay = node('p', undefined, 'promo-per-day');

      const slider = node('input', undefined, 'promo-slider');
      slider.type = 'range';
      slider.min = String(MIN_DAYS);
      slider.max = String(MAX_DAYS);
      slider.step = '1';
      slider.value = String(days);
      slider.setAttribute('aria-label', 'Number of days');

      const picks = node('div', undefined, 'promo-picks');
      const pickButtons = QUICK_PICKS.map(value => {
        const pick = node('button', value === 30 ? '1 month' : `${value} days`, 'promo-pick');
        pick.type = 'button';
        pick.addEventListener('click', () => setDays(value));
        picks.append(pick);
        return { value, pick };
      });

      const amountStep = node('li');
      const steps = node('ol', undefined, 'promo-steps');
      steps.append(
        node('li', 'Open your banking app and scan the QR code.'),
        amountStep,
        node('li', 'Come back here and tap "I\'ve paid".')
      );

      function setDays(value) {
        days = Math.min(MAX_DAYS, Math.max(MIN_DAYS, Number(value)));
        slider.value = String(days);
        const amount = priceFor(days);
        priceValue.textContent = money(amount);
        priceDays.textContent = ` / ${days} days`;
        perDay.textContent = `About ${Math.round(amount / days)} ₸ a day`;
        amountStep.textContent = `Send exactly ${money(amount)} and write "SubletCampus" in the message.`;
        slider.style.setProperty('--fill', `${((days - MIN_DAYS) / (MAX_DAYS - MIN_DAYS)) * 100}%`);
        for (const { value, pick } of pickButtons) pick.setAttribute('aria-pressed', String(value === days));
      }
      slider.addEventListener('input', () => setDays(slider.value));

      // --- QR ---
      const qr = node('figure', undefined, 'promo-qr');
      const image = node('img');
      image.src = QR_IMAGE;
      image.alt = 'QR code for paying SubletCampus';
      image.width = 200;
      image.height = 200;
      image.addEventListener('error', () => {
        image.replaceWith(node('p', 'The payment QR is not set up yet. Contact the SubletCampus team.', 'promo-missing'));
      }, { once: true });
      qr.append(image, node('figcaption', 'Scan to pay.'));

      const status = node('p', undefined, 'promo-status');
      status.setAttribute('role', 'status');

      // --- actions ---
      const actions = node('div', undefined, 'dialog-actions');
      const cancel = node('button', 'Not now', 'button secondary');
      cancel.type = 'button';
      cancel.addEventListener('click', () => dialog.close());

      const paid = node('button', undefined, 'button');
      paid.type = 'button';
      paid.append(icon('circle-check'), document.createTextNode("I've paid"));
      paid.addEventListener('click', async () => {
        paid.disabled = true;
        slider.disabled = true;
        status.textContent = 'Sending…';
        const { data, error } = await client.rpc('request_promotion_plan', { p_listing: item.rawId, p_days: days });
        if (error) {
          status.textContent = error.code === 'P0001' ? error.message : 'Could not send. Check your connection and try again.';
          paid.disabled = false;
          slider.disabled = false;
          return;
        }
        await load();
        if (data?.status === 'active') {
          status.textContent = `This listing is already promoted until ${endDate(item)}.`;
          return;
        }
        status.textContent = `Thanks! We're checking your ${money(data?.amount || priceFor(days))} transfer. This usually takes a minute, and you can close this window.`;
        paid.replaceChildren(icon('clock'), document.createTextNode('Waiting for confirmation'));
        cancel.textContent = 'Close';
        watch(item);
        if (onConfirmed) onConfirmed(item);
      });

      actions.append(cancel, paid);
      setDays(days);
      dialog.append(heading, lead, price, perDay, slider, picks, qr, steps, status, actions);
      openPaymentDialog = dialog;
      dialog.addEventListener('close', () => { openPaymentDialog = null; }, { once: true });
      return openDialog(dialog, slider);
    }

    // The button shown to the owner, in the details dialog and in My listings.
    function ownerButton(item, small = false) {
      if (!available || item.status !== 'published') return null;
      const state = stateOf(item);
      const size = small ? ' button-sm' : '';

      if (state === 'active') {
        const label = node('span', undefined, `badge badge-promoted promo-state`);
        label.append(icon('star', 'icon icon-sm'), document.createTextNode(`Promoted until ${endDate(item)}`));
        return label;
      }
      if (state === 'pending') {
        const label = node('span', undefined, 'badge promo-state promo-state--waiting');
        label.append(icon('clock', 'icon icon-sm'), document.createTextNode('Payment being checked'));
        if (!watchTimer) watch(item);
        return label;
      }

      const promote = node('button', undefined, `button button-accent${size}`);
      promote.type = 'button';
      promote.append(icon('star'), document.createTextNode(state === 'rejected' ? 'Try promoting again' : 'Promote listing'));
      promote.addEventListener('click', () => open(item));
      return promote;
    }

    return { load, isPromoted, sortPromotedFirst, badge, ownerButton, open, toast };
  }

  window.SubletPromote = { create };
})();
