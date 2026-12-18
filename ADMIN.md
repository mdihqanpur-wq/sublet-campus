# Team moderation

`admin.html` is the team page. It is not linked from the site, carries `noindex`, and sends anyone who is not an admin back to the homepage. Hiding the page is not the protection: every action is checked again on the server.

## Who is an admin

Admins are rows in `sublet_private.admins`, added and removed with SQL in the Supabase SQL editor. No admin ID is stored in the code. `is_admin()` also requires a confirmed email and no active ban, so a suspended admin loses access at once. Adding or removing an admin writes its own log entry. Admin accounts cannot be suspended, banned or deleted from the team page.

## How actions run

| Action | Path |
|---|---|
| Overview, user search, user record, listings, reports, badge queue, log | Database functions `admin_*`, each calling `require_admin()` first |
| Hide profile, grant or revoke badge, approve or reject a badge, unpublish or mark a listing taken, resolve a report | Database functions, called with the admin's own sign-in |
| Suspend, ban, unban, sign out everywhere, send a sign-in code, delete, remove a photo | Express routes under `/api/admin` in `backend/admin.js` |

Each Express route checks the admin's token with Supabase, asks the database whether that user is an admin, then calls `admin_prepare_account_action`, which checks again, validates the reason and target, and writes the log entry. Only after that does the route use `SUPABASE_SERVICE_ROLE_KEY`. If Supabase refuses the change, a `failed_` entry is added to the log.

Suspension and bans use Supabase Auth's `banned_until`. Every existing visibility rule already checks it, so a suspended or banned student disappears from matches, listings and photos and cannot call student functions until the date passes. Sign-out everywhere removes the student's refresh tokens; an access token already issued stays valid until it expires, at most one hour.

## Reasons, notices and the log

- Every action needs a typed reason of at least three characters. Approving a badge is the only exception.
- Destructive actions open a confirmation dialog. Deleting an account needs a second dialog where the admin types the student's email.
- Hiding a profile, removing a photo, changing a listing, a warning and a badge rejection each send the student a notice with the reason. Notices show at the top of the student's pages until dismissed.
- `sublet_private.admin_log` is append-only. Triggers refuse every update, delete and truncate, including from the table owner.

## Verified badge

A student can request the badge from My account once all of these are true:

- university email verified
- first name, last name and display name saved
- a profile photo
- a published roommate profile

The request joins the queue on the team page with the student's photo, profile, university and account age. An admin approves it, or rejects it with a reason the student sees; the student can then fix the problem and apply again. Changing the profile photo or display name pauses the badge and puts the student back in the queue. Only admin functions can set the badge; students have no write access to `verifications`.

The badge is drawn in `badge.js` and described in `DESIGN.md`.

## Listings and posters

In **Listings**, every listing has **Edit** (all text fields, room type, prices, dates and status), **Edit poster** (display name, major, year and intro) and **Delete**. Each change needs a reason, sends the student a notice and is logged. A published listing still has to be complete, so to clear a required field set the status to draft or paused first. Deleting a listing also removes its enquiries and promotions.

## Payments

Promotion requests land in **Payments** with the amount and number of days. Confirm only once the transfer has arrived.
