# SubletCampus design system

SubletCampus asks students to trust it with two things: where they'll live and who they'll live with. The interface should feel calm and editorial, like a well-run student newspaper's housing guide. It shouldn't feel like a startup landing page. Every screen puts the facts first: price, place, campus, and what is and isn't verified.

## Direction

**Editorial + university lifestyle + property discovery.**

- A serif display face carries the voice. A plain sans handles every task.
- Navy does the work and coral marks the one thing to look at. Coral is never body text on white.
- Flat surfaces with hairline borders. Shadows only on things that float: dialogs, hovered cards, the sign-in card.
- Content is structured as lists and tables (campus index, fact lists, score weights) rather than rows of identical cards.
- No gradients, glass, glow or decorative shapes. Photography is the only imagery, and every illustrative photo says so.

## Files

| File | Scope |
|---|---|
| `campus.css` | Tokens, base elements, header, nav, buttons, forms, panels, badges, dialogs, housing cards, footer |
| `home.css` | Homepage sections |
| `auth.css` | Sign-in page |
| `housing-map.css` | Find housing: filters, saved list, results bar, 2GIS map panel |
| `roommates.css` | Roommate profile form, match cards, requests, match breakdown |
| `account.css` | My account layout, verification panel |
| `admin.css` | Team page (`admin.html`): stats, rows, action dialog, log |
| `icons.svg` | Lucide icon sprite (ISC licence in `vendor/lucide-LICENSE`) |

Each page loads `campus.css` plus its own file. No build step, framework or CSS library was added.

## Typography

| Role | Face | Size / weight |
|---|---|---|
| Display (homepage hero) | Newsreader | `--text-display` 40 to 68px, 400, italic for the second line |
| Page titles (h1) | Newsreader | `--text-3xl` 32 to 44px, 500 |
| Section titles (homepage, results, dialogs) | Newsreader | 28 to 44px, 500 |
| Panel headings (h2) | Manrope | 22px, 700 |
| Card titles (h3) | Manrope | 16px, 700 |
| Body | Manrope | 15px, 500, line-height 1.6 |
| Secondary text | Manrope | 13px, `--ink-muted` |
| Labels | Manrope | 13px, 700 (12px uppercase in filter bars and fact lists) |
| Form text | Manrope | 16px, which stops iOS from zooming on focus |
| Prices, scores, counts | Manrope 800 / Newsreader | `font-variant-numeric: tabular-nums` |
| Navigation | Manrope | 13px, 600 |

**Why these two.** Newsreader is built for reading on screens and has optical sizes, so it holds up from 22px to 68px. That gives the brand a voice the uppercase logo can't. Manrope has open shapes, clear numerals and a slightly geometric build that matches the logo's wordmark. Plus Jakarta Sans (the previous face) and DM Sans are close to Manrope but weaker at small sizes in dense forms. IBM Plex Sans read as too technical for a housing product.

## Colour

| Token | Value | Use |
|---|---|---|
| `--navy-800` | `#18395c` | Brand navy: primary buttons, headings, icons, active states |
| `--navy-900` / `--navy-950` | `#0f2540` / `#0c1e33` | Heading text, hover, dark panels |
| `--navy-50` to `--navy-200` | tints | Hover fills, meters, subtle chips |
| `--coral-500` | `#f26758` | Brand coral: accent buttons (navy text), map pin selection, nav underline, bars |
| `--coral-700` | `#b8402f` | Coral as text on light backgrounds (eyebrows, display italic) |
| `--coral-300` | `#f7a094` | Coral as text on navy |
| `--bg` | `#f8f9fb` | Page background (brand) |
| `--surface` | `#ffffff` | Cards, panels, header |
| `--line` / `--line-strong` | `#e2e6ec` / `#c6cfda` | Hairlines / input borders |
| `--ink` / `--ink-muted` / `--ink-subtle` | `#14253a` / `#556273` / `#6b7785` | Text tiers |
| `--success`, `--danger` | `#1f7a4d`, `#b42318` | Verified, live, errors, destructive actions |

Checked contrast ratios: navy on bg 11.2, ink-muted on white 6.2, ink-subtle on white 4.6, coral-700 on white 5.5, navy-950 on coral 5.1, coral-300 on navy 5.9. Coral `#f26758` on white is 3.1, so it is never used for small text.

## Spacing, shape, depth

- Spacing runs on a 4px base: `--space-1` (4) to `--space-20` (80).
- Radii: `--radius-sm` 6px for controls and badges, `--radius-md` 10px for rows, `--radius-lg` 14px for cards, panels and dialogs. Pills only for status chips and map pins.
- Shadows: `--shadow-sm` on floating controls, `--shadow-md` on hover and the sign-in card, `--shadow-lg` on dialogs.
- Control heights: `--control-sm` 36px, `--control-md` 44px (default, the touch-target minimum), `--control-lg` 52px.
- Page width 1200px. The housing page widens to 1480px when the map is open.

## Breakpoints

CSS custom properties can't be used in media queries, so these values are repeated by hand:

| Width | Change |
|---|---|
| ≤ 1100px | Housing filters wrap; map layout drops to one card column |
| ≤ 1024px | Listing grid 3 → 2 columns; roommate filters 4 → 2 |
| ≤ 960 / 900px | Homepage hero, sign-in and account stack to one column |
| ≤ 760px | Mobile: nav becomes a full-width second row, forms go single column, map sits above results |

## Motion

- `--duration-fast` 120ms for colour changes, `--duration` 180ms for dialogs and card hovers, one easing curve.
- Nothing animates on page load. Motion only answers input: hover, press (1px drop), dialog open, busy spinner.
- `prefers-reduced-motion` cuts every animation and transition to near zero.

## Components

- **Header** (`.site-header`): sticky, logo plus four links. The current page gets a coral underline. The account link is outlined, and `auth.js` turns it into Sign out on protected pages.
- **Buttons**: `.button` (navy primary), `.secondary`, `.button-accent` (coral, one per view at most), `.button-ghost`, `.text-button`. Sizes `.button-sm` and `.button-lg`. `aria-busy="true"` shows a spinner and `:disabled` dims.
- **Forms**: one input style for text, select (custom chevron) and textarea. `.hint` for help text, `.field-error` for errors, `aria-invalid` turns the border red.
- **Segmented control** (`.segmented`): sign-in tabs and roommate sections. Keeps the existing `aria-pressed` buttons.
- **Badges**: `.badge-sample` (amber, for sample listings everywhere), `.badge-verified` (green), default navy.
- **Listing card**: 4:3 photo with source badge and bookmark toggle, then price, title, campus and type, two-line description, location status, and footer actions. Photos that fail to load fall back to a labelled placeholder.
- **Property dialog**: photo, source badge, price, fact list, description, and a source-and-contact section that states the listing's provenance, then Save / Map / Close.
- **Match card**: profile photo, or the first letter of the display name on a plain navy circle when there is none, then the verified badge if earned, intro, fact list, collapsible habits, then score with a meter, breakdown link and actions. Block is styled as destructive.
- **Verified badge** (`.verified-badge`, drawn in `badge.js`): a coral (`--coral-500`) seal with eight rounded lobes, a thin navy (`--navy-900`) outline and a white check. Hand-drawn as two SVG paths, no icon font. It sits straight after a display name, sized to the text (about 1em, never under 15px): match cards, the profile preview, "Posted by" on listings, roommate request lists and the account page. It carries `role="img"`, an `aria-label` and a tooltip that both read "Verified by SubletCampus". Only the team can grant it, so it never appears in sample content.
- **Team notice** (`.team-notice`): coral-tinted strip above the page content with a short title, the team's reason and a Dismiss button. Used for warnings, hidden profiles, removed photos, changed listings and badge decisions.
- **Team page**: same header, tokens and segmented tabs as the student pages. Stats are large serif numbers in plain tiles; open reports and the badge queue get a coral edge when they need attention. Destructive buttons use `--danger` text, and the confirm button in the action dialog turns solid red for them. Placeholders for missing photos are plain shapes with text.
- **Empty states** (`.empty-state`): dashed outline, a heading and one sentence that says what to do next.

## Content rules

- Never invent property details, ratings, reviews or verification. Samples always carry the Sample badge and say they are illustrative.
- "University email verified" refers only to a confirmed university email. "Verified by SubletCampus" refers only to the badge, which a team member grants after checking the profile by hand.
- Contact details are described exactly as the backend shares them: university email only after a request is accepted.
- Short, direct copy. Sentence case for every heading and button.

## Accessibility

- Skip link on every page, `:focus-visible` rings on everything interactive, 44px default targets.
- Existing ARIA from the JavaScript is kept: live status regions, `aria-pressed` toggles, labelled dialogs, focus return after a dialog closes.
- Icons are decorative (`aria-hidden`) and always sit next to a text label, or the button has an `aria-label`.
- Forced-colours mode keeps borders on buttons, badges and cards.
