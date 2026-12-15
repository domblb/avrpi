# Play Console: answers for AVRpi

What to enter in the Play Console forms, with the reason for each answer. The answers follow what the code does
(`public/journal.js`, `public/diag.js`, `site/api/links.js`, `site/api/report.js`) and the policy pages read on 2026-12-12.
If the app changes what it sends, change `site/privacy.html` and this file together.

Listing texts: `title.txt` (30 characters at most), `short-description.txt` (80), `full-description.txt` (4000).
A test checks the lengths.

## Developer account

A personal account. Read in the Play Console help on 2026-12-12 (answers 6112435, 13628312, 17594752, 14316361, 10841920):

- Sign-up: a Google account, the Developer Distribution Agreement, a one-time US$25 fee by card (no prepaid card; not refunded
  if the details turn out to be invalid), the choice "personal", then identity verification with an official identity document.
- Shown on Google Play for a personal account that is not a trader: the legal name, the country and the developer e-mail
  address. The contact e-mail and the contact phone number are not shown.
- Declared as a trader (asked at creation, can be changed later): a contact phone number and the address are shown as well.
- Developer e-mail: the project address, the one in `public/version.js`. It has to be verified.
- Developer name: can be changed at any time.
- Device verification: with the Play Console mobile app on a physical, non-rooted phone running Android 10 or later, by QR
  code. Needed before the app can be made available.
- Before production: a closed test with 12 testers opted in for 14 days in a row, then the application for production access.

## Store settings

| Field | Answer |
| --- | --- |
| App or game | App |
| Free or paid | Free |
| Category | Tools |
| Website | https://avrpi.vercel.app |
| Privacy policy | https://avrpi.vercel.app/privacy.html |
| E-mail (public) | the project address, the one in `public/version.js` |

## App content

**App access.** All functionality is available without special access: no login. Instructions for the reviewer:
"The app controls a Pioneer AV receiver on the local network. No receiver is needed to review it: on the first screen,
pick a simulated model under 'No receiver at hand?' and tap 'Start the demo'. Every screen then works on the simulated
receiver."

**Ads.** No, the app contains no ads.

**Content rating.** Category: utility. No violence, sexuality, language, controlled substances or gambling; users cannot
interact or exchange content with each other; the app does not share the user's location with others; no purchases.

**Target audience.** 18 and over. The app is not designed for children.

**News app, health features, financial features, government app.** No to each.

**Advertising ID.** No: the app contains no advertising or analytics library and reads no advertising identifier.

## Data safety

Does the app collect or share any of the required user data types? **Yes** (collect). Is all of it encrypted in transit?
**Yes** (HTTPS to avrpi.vercel.app). Can users request that their data is deleted? **Yes** (a request through GitHub quoting
the report code; totals are anonymous and expire after 400 days, reports after 180 days).

Nothing is **shared**: Vercel, Upstash and GitHub process the data on the developer's behalf (service providers), and a
report the user shares through another app is a user-initiated transfer.

| Data type | Collected | Why it is declared | Purpose | Required or optional |
| --- | --- | --- | --- | --- |
| Location: approximate location | Yes | The website derives the country from the connection and adds it to daily totals. Google asks for location inferred from an IP address to be declared here. | Analytics | Required |
| App activity: app interactions | Yes | Launches are counted per day (version, platform, hour, first launch flags). | Analytics | Required |
| App info and performance: diagnostics | Yes | Receiver model once a day; diagnostic reports and compatibility checks. | App functionality, Analytics | Required (the receiver model cannot be turned off; reports are optional) |
| App info and performance: crash logs | Yes | The app's error log is part of a diagnostic report. | App functionality | Optional (sent only when the user sends a report) |
| App activity: other user-generated content | Yes | The note the user types in a report. | App functionality | Optional |

Not collected: name, e-mail address, user IDs, device or other IDs (the receiver's MAC address is cut down to its
manufacturer prefix and IP addresses to their network part before a report is sent), contacts, photos, files, messages,
precise location, financial or health information, web browsing.

For each collected type: not processed ephemerally, not used for advertising, not shared.

## At the first release

- Play App Signing: choose "Export and upload a key from Java keystore" **before** uploading the first bundle, so that Google
  Play signs with the key of the GitHub APK and installed copies update in place. The choice is final.
- Bundle: `npm run play` in `mobile/`, or the artifact `avrpi-play-bundle` of the workflow "APK Android".

## Graphics

Ready in `graphics/`, made to the sizes and formats of the Play Console help page read on 2026-12-12 (answer 9866151):

| File | Size | Format | Rule |
| --- | --- | --- | --- |
| `icon-512.png` | 512 x 512 | 32-bit PNG | 1024 KB at most; full square, Google Play rounds the corners |
| `feature-graphic.png` | 1024 x 500 | 24-bit PNG, no alpha | required |
| `phone-1-home.png` to `phone-8-install.png` | 983 x 2130 | 24-bit PNG, no alpha | 2 to 8 screenshots, each side 320 to 3840 px, longest side at most 2.3 times the shortest |

The icon comes from the 1024 px master of the launcher icon. The feature graphic is the receiver front panel of the website,
without any other brand name, price or call to action. The screenshots are the website's own (`site/assets/screens`, demo
receiver, English), converted from WebP: when those change, convert them again. Tablet screenshots are optional and not made.
