# Live chat log — 2026-12-10-voix-erp-improvements

**Archive slug:** `2026-12-10-voix-erp-improvements`
**Supabase archive id:** `61cff9d0-ae46-46d8-a26c-e3f6cef47c6d` (live rows seq 1–4)
**Notion memory page:** `42b1521c-33e7-8181-ae54-cc0b3ee84dac`
**Notion Live chats block:** `4321521c-33e7-8125-8973-ce08da999f21`
**Drive live log:** `1BDn3OtRnmTK003zzQ0npkdJU3nyoYQ4K`
**Dropbox live log:** `/Chat archives/_live/2026-12-10-voix-erp-improvements.md`

Working branches this chat: `arena/4be53ba9-voix-erp` (branched from `dfd3b7c`,
PR #99 merged as `41c9885`) then `arena/139e5be5-voix-erp` (branched from
`41c9885`, PR #100 merged as `0334c46`).

---

## Entry 1 — 2026-12-10

Delivered the NOC dispatch-queue CSV export and finance growth trends (service +
`GET /api/accounting/trends` + Growth Trends tab + integration/UI tests).
README and 2 changelog entries. `npm test` green (231 UI tests / 37 files),
build clean.

---

## Entry 2 — 2026-12-10

Verified the Growth Trends panel in Chromium at 1365×900 and 390×844.
README aging bullet extended to describe the trends endpoint semantics.

---

## Entry 3 — 2026-12-10

### Shipped
- **README:** NOC dispatch-queue CSV export documented in the Support workflow.
- **Growth Trends panel fixes** (from a real-browser review): values printed
  under each bar (tooltips are unreachable on touch), en-US month labels so
  September reads "Sep", year labels only when the window crosses a year, and
  six bars fit a 390 px screen without clipping the last one.
- **Aged receivables:** `AbortController` cleanup on tab change, header
  **Refresh**, in-place **Try again**, no stale report after a failure.
  New `Accounting.ui.test.jsx` case: error → retry → refresh.
- **Management page:** signed **Net Position** and **Open Deployments** added;
  KPIs and a new CSV summary export share one `figures` memo so the file can
  never disagree with the screen. New `Management.ui.test.jsx` (3 tests).
- **Fiber report export:** team lead resolved to a staff name (internal staff
  IDs kept out of the file), plus time arrived, route segment and a dated
  filename. New test captures the CSV body.
- **Grouping assistant:** a local model returning invalid JSON threw an
  uncaught `SyntaxError` → generic 500. Now the same handled error as other
  invalid responses (route answers 503 with retry guidance). New test asserts
  the error is not a `SyntaxError`.

### Audit results (closed as not bugs)
- `PATCH /api/tickets/:id/close` — client and server paths match in both
  `CustomerService.jsx` and `Tickets.jsx`.
- The "unmounted routers" suspicion (`workOrders`, `requisitions`,
  `installationTickets`, `surveyTickets`, `dailyReports`, `hr`,
  `pendingDeployments`) is closed: those features live inside `tickets.js`,
  `inventory.js` and `auth.js`, not as separate routers.
- All 16 nav routes clicked in Chromium at 1440×950: **no page errors, no API
  responses ≥ 400**. Mobile 390 px sweep of all 16 routes: **no horizontal
  overflow**. Module tabs clicked on every page: clean.

### Verification
- `npm test`: 237 UI tests / 38 files, 206 server tests, 6 xlsx security
  tests, browser smoke — all green. `npm run build` clean (Accounting 75.27 kB).
- Sandbox note: the bundled Open Sans has no U+20A6 (₦) glyph, so the naira sign
  renders as a space **in screenshots only**; `innerText` and
  `canvas.measureText` confirm the character is present.

### Git
- Commit `c360ac1`, **PR #99** opened, Vercel passed, **squash-merged** `41c9885`.

---

## Entry 4 — 2026-12-10 (latest)

**Prompt (verbatim):** "Continue"

### Shipped on `arena/139e5be5-voix-erp`
- **Overdue invoice tracking.** `GET /api/accounting/invoices` now returns
  `days_overdue`, computed against the business date via `getBusinessDateIso()`:
  `0` for void invoices and for issued invoices still within terms.
- **Invoice register export** (`InvoiceGenerator.jsx`): CSV of exactly the
  filtered rows — invoice, customer, invoice/due dates, subtotal, VAT, total,
  status, overdue flag, days overdue. Overdue is a derived property, not a stored
  status, so an invoice paid outside the ledger can still read overdue; the
  README says so in as many words.
- **Overdue filter + summary:** Overdue count card with past-due value, per-row
  "overdue Nd" chip, and an `overdue` option in the status filter.
- **Dashboard `NaN` fix:** summary/ledger amounts (`active_subscribers`,
  `pending_count`, `pipeline_value`, `gross_income_kobo`, `sale.amount`,
  `entry.gross_amount`) pass through `toFiniteAmount`, so a malformed value
  renders `0` instead of `NaN`.
- **Invoice Generator loading:** one `AbortController` shared by the customer and
  invoice requests, late responses ignored after unmount, in-place **Try again**.
- **Layout fix:** status and overdue chips no longer wrap mid-badge.

### Verification
- `npm test` green: **241 UI tests / 38 files**, server tests, 6 xlsx, browser
  smoke. `npm run build` clean.
- Browser smoke extended: the Overdue filter must show an empty state for a
  newly issued (future-due) invoice, then the register CSV downloads and contains
  the invoice number and the `Days overdue` column.
- Visual check in Chromium at 1440×980 and 390×844 with 4 seeded invoices
  (2 past due, 1 current, 1 void): no page errors, no horizontal overflow.
- Sandbox note: `node_modules` was empty at the start of this entry; reinstalled
  with `npm install --no-audit --no-fund --nodedir=/usr/local`.

### Git
- Commit `3940869`, **PR #100** opened, Vercel passed, **squash-merged** `0334c46`.

---

## Still open
- Nothing known-broken. The next pass should keep looking for missing exports,
  unreachable touch interactions, unhandled JSON from external services, and
  derived states (like overdue) that a reader could mistake for settled business
  facts.
