# Payment-page notices

Notice content is stored in `app_payment_notices` in the existing persistent `linkdb.sqlite`. Installation creates an empty table. There is no bank-specific copy, default announcement, bank detection, or content seed in the application. A first announcement is created through the admin API/UI as ordinary data.

The **Payment notices** admin section supports creating, editing, duplicating, enabling/disabling and deleting records. New entries and duplicates made in the UI are saved disabled. Enabling is a separate switch. Editing an already enabled entry updates its published content after saving; the editor states this explicitly.

Each record contains:

- Title (120 characters), plain-text body (6,000 characters), optional symbol/emoji.
- Placement: top of payment page, above payment methods, or inside the bank-transfer requisites dialog.
- Sort order, accent color, optional tinted background, initial expanded/collapsed state.
- Customer UI language: any, Russian, English.
- Optional start/end instants. The editor uses device-local time, the API stores ISO timestamps with timezone, start is inclusive and end exclusive.
- Optional action label and URL. Only HTTPS or same-site absolute paths are accepted; external links use `noopener noreferrer`. No link is inserted automatically.

Bodies are React text nodes with preserved paragraphs, not HTML/Markdown. Empty and whitespace-only content, unsafe URLs, invalid colors/dates, reversed schedules and out-of-range sizes are rejected by the API. There is a limit of 100 records. An optimistic `version` prevents concurrent edits/deletes from overwriting newer records. A failed save leaves the editor text intact.

Endpoints (all under `/api`):

- `GET /payment-notices?locale=ru|en`: authenticated clients, only currently enabled/time-eligible notices for their language. `Cache-Control: no-store`.
- `GET/POST /admin/payment-notices`, `PUT /admin/payment-notices/:id`, `DELETE /admin/payment-notices/:id?version=N`: existing session + admin authorization.

The payment page loads notices independently of payment methods, refreshes on focus/visibility and every 45 seconds while visible, and cancels old requests when leaving. If notices cannot be loaded, payment methods remain available. Changes to content require no frontend rebuild or restart. Disabled, expired and future records are not exposed to clients.

Checks: `npm run test:payment-notices` in `api`; optional `npm run test:payment-notices-browser` in `web` with `PLAYWRIGHT_PACKAGE` (or installed Playwright) and Edge/Chromium. Browser checks use the real Fastify handlers and temporary SQLite, with fixture account/payment metadata; no live users, real bank details, payments, or messages are used. Optional screenshot review content is loaded from `NOTICES_REVIEW_JSON`, separate from application code.
