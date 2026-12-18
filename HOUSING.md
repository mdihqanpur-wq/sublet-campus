# Student room listings

Students post rooms from Find housing (`discovery.html`). Everything runs through functions in `005_real_housing.sql`; the listing tables sit in the private schema and are never read directly.

## Posting

- A listing starts as a draft that only its owner sees.
- Publishing needs a title (5+ characters), a description (30+), an area, a university, rent above zero, an available-from date, at least one photo, a display name on the account and a confirmation that the student may let the room. Up to 6 photos and 20 listings per account.
- Each save carries the revision the student last loaded. If the listing changed in another tab, the save is refused instead of overwriting newer work.
- Photos go to the private `housing-photos` bucket under the owner's folder. Pages show them through short-lived signed links. A photo used by a listing cannot be deleted until it is removed from that listing.

## Status

| Status | Who sees it |
|---|---|
| `draft` | Owner only |
| `published` | Every signed-in student the owner has not blocked, until the available-until date passes |
| `paused` | Owner only. The team can also pause a listing |
| `taken` | Owner only |

Suspended, banned and blocked students' listings drop out of Find housing straight away.

## Contact

1. A student sends a request from the details popup. Neither email is shared.
2. The owner accepts or declines it under My listings.
3. After acceptance both students see each other's university email. Either side can disconnect, which hides the emails again.

## Extras from migration 006

- **Looking for a flatmate:** the owner ticks a box in the editor. The listing then shows a badge and links to the owner's roommate profile if it is published.
- **Report:** any signed-in student can report a listing once. Reports go to the team queue on `admin.html`.
- **Share link:** `discovery.html?room=<id>` opens that room's details for any signed-in student who can see it.
- **Recently viewed:** the last six rooms a student opened, kept in that browser.

## Promoted listings

Posting stays free. A poster can pay to keep a published room at the top of Explore for 7 to 30 days (migrations `008_promoted_listings.sql` and `009_promotion_plans_and_admin_edits.sql`, script `promote.js`).

Price: 1,500 ₸ for 7 days, plus 150 ₸ for each extra day (14 days 2,550 ₸, 30 days 4,950 ₸). The page and `sublet_private.promotion_price` use the same formula, so the amount the poster sees is the amount the admin checks.

1. The owner opens their published room and taps **Promote listing**, picks the length on the slider (or 7 days / 14 days / 1 month) and scans the payment QR in `images/payments/payment-qr.jpg`.
2. After the transfer they tap **I've paid**. That creates a pending request with the chosen days and amount; nothing is promoted yet.
3. An admin checks that the transfer has arrived and confirms it under **Payments** in `admin.html`. The list refreshes every 5 seconds.
4. The poster's page checks every 4 seconds, shows "Payment confirmed" and the room moves to the top with a **Promoted** badge until the end date.

A team member can't confirm a payment for their own listing. Rejections need a reason, which the poster sees. Confirmations and rejections go to the admin log.

To change where payments go, replace `images/payments/payment-qr.jpg`.
