# SubletCampus Testing

Tested by me Abdulrahman Suleiman on 15–16 October 2026 using Chrome and the deployed website.

## 1. Homepage

**Result: PASS**

The homepage opened and the navigation links worked during my checks.

URL: https://sublet-campus-1.onrender.com/

## 2. Housing Listings

**Result: PASS**

The housing cards appeared with photos, prices, and details. The database record, "DEMO - Student Apartment", also appeared on the housing page at 150,000 KZT per month.

Its View Details button opened the demo information, including the price, address, housing type, and notice that owner contact details are unavailable.

## 3. Housing Filters

**Result: PASS**

I checked the university and room-category filters, including a combination without matching housing. The results changed as expected, and resetting the filters restored the listings.

## 4. Save and Remove Listings

**Result: PASS**

I checked saving, refreshing, and removing listings. Saved housing remained after refreshing, and removed entries stayed removed.

The saved section displayed both the KIMEP room at 140,000 KZT per month and the demo apartment at 150,000 KZT per month.

## 5. Student Profile

**Result: PASS**

I entered my details and preferences, saved the profile, and checked the preview. The preview displayed the information I entered. After refreshing, the saved profile loaded again.

The page correctly explains that the profile is stored only in the current browser.

## 6. Backend API

**Result: PASS**

URL: https://sublet-campus.onrender.com/api

The browser displayed a JSON response containing:

- message: "Welcome to the SubletCampus API"
- status: "success"

## 7. Housing API

**Result: PASS**

URL: https://sublet-campus.onrender.com/api/listings

The response contained status "success" and one approved record:

- Title: DEMO - Student Apartment
- Price: 150000
- Housing type: Apartment
- Status: approved

The same record appeared on the frontend.

## Small improvement noticed

The saved demo apartment appears under "Other" rather than its title. Showing the property title alongside the university would make saved entries easier to recognise.

## Current limitations

- Student profiles and saved housing remain in the current browser.
- The demo apartment is sample data, not a verified real property.
- Real email ownership verification and shared roommate matching are not implemented.
- API results above describe the JSON displayed in the browser. HTTP status codes were not separately recorded.
- Mobile layouts, other browsers, and security behaviour were outside this testing pass.

## Automated checks

These run without a live Supabase project. Database checks load the real migrations into PGlite (PostgreSQL in Node) with small stand-ins for Supabase Auth and Storage. Page checks load the real HTML and scripts in jsdom with a fake client.

| Command | Covers |
|---|---|
| `node --test frontend-checks.cjs map-checks.cjs auth-checks.cjs` | Page structure, map helpers, sign-in rules |
| `cd backend && node --test auth-checks.cjs admin-checks.cjs` | Housing API access; every admin route refuses students, checks the database before using the service key, and logs failures |
| `cd tests/roommates && npm ci && npm test` | Matching helpers, roommate database rules, the matches page |
| `cd tests/platform && npm ci && npm test` | Student listings, profile photos and reports, admin functions, the verified badge, the team page |

The platform database checks include: a student cannot edit or upload into another student's files; blocked students cannot see each other's photo; only the team reads reports; migrations 006 and 007 leave existing rows unchanged; every admin function refuses a normal student; suspended and banned students disappear from matches and listings; the badge cannot be set by a student and pauses after a photo or display name change; and the admin log cannot be changed or deleted, even by the table owner.

Not covered by these checks: the live Supabase project, real email delivery, Supabase Auth's own ban and delete calls, and the 2GIS map, which needs its own key and network access.
