# Developer changelog maintenance

The IT Admin Center displays `server/data/developerChangelog.json` through the authenticated, no-store `/api/admin/developer-changelog` endpoint. Access follows the IT Admin role allowlist: Admin, Dev, Management and GM. Records are shipped with the server build, survive the test-data wipe, and do not query GitHub or git at runtime. The UI is read-only.

The initial history contains titles and merge timestamps for the 84 pull requests merged into `main` that were available when this feature was created, plus a record for the changelog feature itself. A pull-request title is an index, not an exhaustive list of every change inside it; follow the PR link for available details. Earlier work outside those PRs, unmerged work, private operational events, and later releases are not automatically discovered. Records do not prove which code is currently deployed. Do not use this as an audit log.

## For every change

In the same PR as a feature, fix, upgrade, or improvement, add a concise entry to the top of `server/data/developerChangelog.json`. Use a unique lowercase hyphenated `id`, `title`, `kind` (`Feature`, `Improvement`, `Fix`, or `Upgrade`), a short factual `summary`, and `mergedAt: null` until the merge date is known. If a verified PR number and UTC merge time become available, add `pullRequest` as a positive integer and set `mergedAt` to the ISO UTC timestamp; links are built only from the fixed repository URL. Do not invent PR numbers or merge dates. For PRs containing multiple changes, add separate entries where useful; record limitations and follow-up work, not just marketing summaries.

Review entries for customer data, credentials, private security findings and other sensitive information before committing. The route is role-restricted, but the records are part of the source repository. Run `node --test server/data/developerChangelog.test.js` and the relevant UI/API tests. The schema test catches malformed or duplicate records, but cannot ensure that every change has been documented; reviewers must check completeness. Deploy both the API and client to expose the new records.

## Dependency review note

The compatible updates bundled with the requisition-outcome change keep the existing major versions of React, Express, Vite, Tailwind, and SQLite bindings. Major-version migrations need a separate compatibility and deployment review. `nodemon` is on 3.1.14 and the `minimatch` advisory is closed by a root `overrides` entry (`minimatch: ^11.0.12`), so `npm audit` reports zero advisories. Keep rechecking as upstream versions and advisories change; an audit result is not proof of security.

## Layout audit

`npm run test:layout` (`scripts/mobile-overflow-audit.js`) starts a disposable API and Vite pair, signs in as the synthetic administrator and walks every routed module — 19 of them — at 390px and 1365px. It reports any element whose box leaves the viewport **and** has no scrolling ancestor, i.e. content a user genuinely cannot reach. The navigation drawer, `.sr-only` text and elements inside an `overflow-x: auto|scroll` container are excluded on purpose: a wide data table on a phone is expected to scroll.

Run it before merging any change that touches layout, table columns, tab strips or the module hero. It is not part of `npm test` (it needs a browser and takes about a minute); `npm run test:all` runs both. `MOBILE_AUDIT_SHOT_DIR=/tmp/audit` saves a screenshot of each route at each viewport, which is the quickest way to review a layout change visually.

## Invoice settlement

An invoice used to be issuable and voidable but never payable — there was no way to record money received against one. That is now the `invoice_payments` table plus `GET/POST /api/accounting/invoices/:id/payments` and `DELETE .../payments/:paymentId`.

Rules that matter when changing this area:

- **Settlement state is derived, never stored.** `shared/invoiceSettlement.js` computes `unpaid` / `part_paid` / `paid` from `total_kobo` and `amount_paid_kobo`. A stored status drifts the moment a payment is reversed.
- **`invoices.amount_paid_kobo` is a cache** of `sum(invoice_payments.amount_kobo)`. It exists so the register and aging stay single-query. Every write recomputes it from the rows rather than incrementing it, and a test asserts the two agree.
- **Overpayment is refused, not trimmed.** An operator who is told "recorded" must be able to trust the figure.
- **A payment reduces the customer's account balance** (`syncCustomerBalance`), floored at zero; a reversal puts it back. Without this a paid customer keeps being chased.
- **Aging ages only the outstanding money**, and is built from issued invoices rather than the CRM balance, so a partly paid invoice ages only what is actually late. Accounts that owe money with no issued invoice still appear, flagged `source: 'account_balance'`.
- **Amounts cross the API as kobo** (`amount_unit: 'kobo'` on the aging report) so no figure is rounded twice.
- Every payment and reversal writes an audit event (`INVOICE_PAYMENT_RECORDED`, `INVOICE_PAYMENT_REVERSED`) including the balance before and after.

## Access log

`server/middleware/requestContext.js` writes one JSON line per finished request: `event`, `requestId`, `method`, `route`, `status`, `durationMs`, and the authenticated `userId` and `role`. It deliberately omits the query string, the request body, headers, IP addresses and the concrete URL — `redactPathToPattern` rewrites identifiers (`INV-2026-000123`, UUIDs, numeric ids) to `:id` first. Do not add query strings or bodies to it: search terms and login attempts are personal data, and a log that keeps them is a liability. `server/middleware/requestContext.test.js` asserts the redaction.

## Money formatting

Render every amount through `client/src/utils/money.js` (`formatMoney`, `formatKoboAmount`, `formatAmount`). Do not concatenate `₦` or call `toLocaleString` directly on an API value:

- API amounts can be `null` on legacy/imported rows, and `.toLocaleString()` on `null` reads as `0` while on `undefined` it throws inside render;
- `Intl` throws a `RangeError` when a caller passes `maximumFractionDigits: 0` and leaves the default two-digit minimum — the helper clamps it;
- the naira glyph is absent from several installed fonts, so the ISO code `NGN` is used everywhere, including PDFs;
- PDF documents format money through `server/services/invoicePdf.js` (`formatNairaFromKobo`), which the statement and receipt documents also use, so paper and screen agree.
