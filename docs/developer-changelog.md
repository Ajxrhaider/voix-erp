# Developer changelog maintenance

The IT Admin Center displays the entries in `server/data/changelog/` through the authenticated, no-store `/api/admin/developer-changelog` endpoint. Access follows the IT Admin role allowlist: Admin, Dev, Management and GM. Records are shipped with the server build, survive the test-data wipe, and do not query GitHub or git at runtime. The UI is read-only.

The initial history contains titles and merge timestamps for the 84 pull requests merged into `main` that were available when this feature was created, plus a record for the changelog feature itself. A pull-request title is an index, not an exhaustive list of every change inside it; follow the PR link for available details. Earlier work outside those PRs, unmerged work, private operational events, and later releases are not automatically discovered. Records do not prove which code is currently deployed. Do not use this as an audit log.

## For every change

In the same PR as a feature, fix, upgrade, or improvement, add **one file** `server/data/changelog/<id>.json` containing a single concise entry. Use a unique lowercase hyphenated `id`, `title`, `kind` (`Feature`, `Improvement`, `Fix`, or `Upgrade`), a short factual `summary`, and `mergedAt: null` until the merge date is known. If a verified PR number and UTC merge time become available, add `pullRequest` as a positive integer and set `mergedAt` to the ISO UTC timestamp; links are built only from the fixed repository URL. Do not invent PR numbers or merge dates. For PRs containing multiple changes, add separate entries where useful; record limitations and follow-up work, not just marketing summaries.

Review entries for customer data, credentials, private security findings and other sensitive information before committing. The route is role-restricted, but the records are part of the source repository. Run `node --test server/data/developerChangelog.test.js` and the relevant UI/API tests. The schema test catches malformed or duplicate records, but cannot ensure that every change has been documented; reviewers must check completeness. Deploy both the API and client to expose the new records.

## Dependency review note

The compatible updates bundled with the requisition-outcome change keep the existing major versions of React, Express, Vite, Tailwind, and SQLite bindings. Major-version migrations need a separate compatibility and deployment review. `nodemon` is on 3.1.14 and the `minimatch` advisory is closed by a root `overrides` entry (`minimatch: ^11.0.12`), so `npm audit` reports zero advisories. Keep rechecking as upstream versions and advisories change; an audit result is not proof of security.

## Layout audit

`npm run test:layout` (`scripts/mobile-overflow-audit.js`) starts a disposable API and Vite pair, signs in as the synthetic administrator and walks every routed module — 19 of them — at 390px and 1365px. It reports any element whose box leaves the viewport **and** has no scrolling ancestor, i.e. content a user genuinely cannot reach. The navigation drawer, `.sr-only` text and elements inside an `overflow-x: auto|scroll` container are excluded on purpose: a wide data table on a phone is expected to scroll.

Run it before merging any change that touches layout, table columns, tab strips or the module hero. It is not part of `npm test` (it needs a browser and takes about a minute); `npm run test:all` runs both. `MOBILE_AUDIT_SHOT_DIR=/tmp/audit` saves a screenshot of each route at each viewport, which is the quickest way to review a layout change visually.

## Legacy import classification

`server/utils/dataMigration.js` decides what an uploaded spreadsheet is by looking at its headers (`detectKind`). Two rules matter and are easy to get wrong:

- **A staff roster always wins**, and "a roster" is broader than one header shape. Detection accepts `Personnel No`/`Payroll ID` as an identifier, and split names (`Surname` + `First Name`, `Last Name` + `First`, `Other Names`) as a name. A roster that also carries a `Customer Name` column — a technician list with the accounts each person covers — is imported as staff, because importing staff as subscribers is the expensive mistake. The earlier rule only looked for a single `Full Name` column and only vetoed on missing customer columns, which sent every split-name export to "Not recognized". See the notes on the old guard below. The guard used to fire only when the file had *no* customer column, so a roster listing each technician's assigned accounts fell through to the customer importer and created fake subscribers from staff rows. Importing staff as customers is the expensive mistake, so any explicit staff column (`employee id`, `staff id`, `department`, …) now wins over customer columns and the file is imported as `staff` — as accounts, not subscribers. See "Staff roster import" below.
- **`stage` means sales.** Sales pipeline exports used to match nothing and were reported as "Not recognized". They are now recognised (`kind: 'sales'`) and imported into `sales_pipeline`, matched on the normalised company name so re-importing an export updates leads instead of duplicating them. An unknown stage falls back to `Lead` rather than violating the column's CHECK constraint and aborting the file. A lead never creates a deployment — that stays a deliberate act in the Sales screen.

`importOrder` runs `sales` first, because a lead is the earliest record of a prospective customer.

"Not recognized" now reports the columns it actually saw (`observedHeaders`) and lists the recognised record types, so an unmapped file is something an operator can act on rather than a dead end. When adding a new import kind, add it to `detectKind`, the row filter in `buildSheetRows`, the dispatch in `importLegacyFiles`, `importOrder`, and the footer text in `client/src/pages/Customers.jsx`.

## Staff roster import

`server/services/staffImport.js` turns a roster into real accounts. It replaced an outcome of `staff_unsupported`, which archived the file, created nothing, and advised "use the HR staff importer" — a screen with no upload on it.

The rules, all of them deliberate:

- **Passwords are generated, never imported.** A password column in an e-mail attachment is a credential leak, and HR exports rarely have one. Each new account gets 12 characters from an alphabet without look-alikes (`A-HJ-NP-Z2-9`), returned exactly once in the import response. They are never written to the archive, the audit log or a notification. `hashImportedPassword` fails if `bcryptjs` is missing (it imports `bcryptjs`, not `bcrypt`).
- **Identity needs agreeing evidence.** `byEmail` wins; otherwise username *and* full name must both match; otherwise a full-name match identifies the person. A username that matches someone with a *different* name is a clash, reported per row. The first draft matched on username alone, which let an HR typo rewrite a colleague's name, e-mail and roles — silent corruption that looks like a successful import.
- **Re-importing updates, never duplicates.** Department, e-mail and roles are refreshed; the password is kept; an account is never reactivated by a stale sheet, because deactivating someone is a deliberate act.
- **A file cannot confer privilege.** `mapRoles` strips `GM`, `Management`, `Dev` and `Admin` from imported role text and reports who was demoted, so an administrator grants them deliberately. Two bugs shipped in the first draft and are now pinned by tests: `department: 'General'` (the default for every roster without a department column) mapped to **GM**, and `'HOD Fiber'` split into `hod` + `fiber`, matched the `hod` prefix placeholder and lost the role.
- **Refused rows are named.** Every skip comes back with its spreadsheet row number and a reason, so the report is actionable instead of a count.
- **All-or-nothing writes.** Validation and bcrypt hashing happen before a single synchronous transaction; the transaction re-checks for conflicts under an immediate lock, so two concurrent imports cannot both create the same person.

`importStaff` runs after every other import kind, and `importLegacyFiles` is now `async` — it awaits the staff pass because bcrypt is asynchronous. Any new caller must `await` it.

## Invoice-linked CRM payments

Recording a payment from the CRM and recording one from Accounting used to be
two independent writes. A clerk taking a bank transfer had to do both, and
whichever half they missed produced a lie: paid in CRM and still 90+ days
overdue on the aged report, or settled in Accounting while the dashboard chased
the customer.

The CRM payment form now offers **Settle an invoice (optional)** and the server
settles it in the same transaction as the ledger row
(`server/services/invoiceApplication.js`).

Rules, all deliberate:

- **No automatic allocation.** With no invoice selected nothing is applied.
  Spreading a payment across the oldest invoices would decide something on the
  customer's behalf that only a clerk should decide.
- **Overpayment is refused, not clipped.** Paying more than the invoice owes
  usually means the wrong invoice was picked; refusing lets the clerk correct it,
  clipping loses the difference silently.
- **The invoice must belong to the customer**, or a pasted number moves another
  account's balance.
- **The whole payment rolls back** if the invoice refuses it, so there is never a
  ledger row that settles nothing.
- **Status is computed** by `invoiceSettlementStatus`, never assigned.
- `invoice_payments.ledger_entry_id` ties the two records, added by
  `addColumn` so existing databases migrate in place.

`GET /api/crm/customers/:id/open-invoices` feeds the selector. It returns an empty
list rather than a 404 when nothing is open, because "nothing to pay" is normal.

`authFetch` in this client resolves to a raw `Response`; screens that destructure
`{ response, body }` are using a different wrapper. Reading `.body` off a
`Response` yields a stream, which silently produced an empty invoice list — worth
checking when adding a new fetch in this file.

## Recognising a roster

`detectKind` decides whether a sheet is staff. Three rules, in order:

1. a staff identifier **and** a name (single column or split) → staff;
2. a roster marker, a name, and no explicit customer column → staff;
3. split names **and** a staff identifier → staff, even with customer columns;
4. a name **and** a staff-only column (department, grade, section, designation,
   personnel/payroll) → staff, even with customer columns.

Rule 4 is the shape that was reported broken: `Full Name / Department / Role /
Customer Name`. Importing that as customers would create a subscriber for every
employee.

`buildStaffCandidates` then assembles the name from `First + Middle + Surname`
when there is no single name column, because refusing those rows with "missing a
full name" refuses an entire payroll export. A sheet that has *both* a full-name
column and parts keeps the declared full name.

When adding a new import kind, add its aliases in the **normalised** form
(`normalizeHeader`: lowercase, punctuation and `/` collapsed to spaces) to all
four places: `detectKind`, the row filter in `buildSheetRows`, the extraction in
the matching `import*` function, and the footer text in
`client/src/pages/Customers.jsx`.

## Button audit

`npm run test:buttons` (`scripts/button-audit.js`) presses every enabled button
on every routed page and reports any that produce a server error, a JavaScript
exception, or a request to an endpoint that does not exist.

Why "every button" needs a script rather than care: the e2e smoke test walks the
paths somebody wrote down. A button that was never in a test is exactly the one
that silently rots — wired to an endpoint that was renamed, or to nothing at all.

How it stays honest:

- **It seeds a record of each kind first.** An empty database has no rows, so no
  edit/delete/assign buttons exist to press, and the audit reports a clean run by
  having tested nothing. One inventory item, sales lead, customer, ticket,
  deployment and staff account are created through the API before the sweep.
- **It presses revealed buttons too.** Tabs and dialogs are only reachable after
  a click, so after pressing a button that changes what is on screen, the audit
  re-enters that state and presses what appeared.
- **`400`/`422` are not failures.** Pressing Save on an empty form must be refused
  by the API; that is correct. `404` and `405` are failures — the button is wired
  to something that is not there — as is anything `5xx` and any `pageerror`.
- **Destructive and session-ending buttons are skipped by name** and covered by
  the smoke test instead, where the expected outcome is known.

The static half of the check runs in CI: `server/routes/apiContract.test.js`
reads every `/api/...` literal out of the client bundle and requires each one to
resolve to a router mounted in `server/server.js` and a route declared in that
router. A literal client segment may not be satisfied by a server `:param` —
otherwise a typo would match `router.get('/:id')` and pass. A client template
placeholder such as `${action}` may stand in for a literal, because a handful of
calls pick between two real endpoints at runtime.

## Drafting an entry from commits

IT Admin → Developer changelog → **Draft entry** reads recent commits and
proposes an entry. `server/services/changelogWriter.js` is a small deterministic
model over repository history, in the same spirit as `builtinGroupingModel.js`:
no language model, no network call, and it abstains instead of guessing.

The rule it exists to enforce: **a commit message is a claim, the diff is
evidence.** A changelog built from messages alone describes what an author meant
to do. So the draft reports what it can prove — which modules changed, whether
tests came with the change, how large it was — and says plainly what it could not
confirm. When a commit has no body, the draft says the summary is the subject
restated. When no test file changed, it says so rather than implying coverage.

Two implementation notes that cost real time to find:

- **`--numstat` and `--name-status` cannot share one `git log`.** Git prints only
  one of the two; `--name-status` silently wins and the line counts vanish. They
  are read in two passes and merged by hash.
- **Status letters are what make "new file" a fact.** Line counts cannot
  distinguish a new ten-line file from an edited ten-line file, so `A`/`M`/`D`
  comes from the `--name-status` pass and `Feature` is only inferred when new
  source files arrive *with* tests.

The routing rules:

- `POST /draft` returns text and writes nothing.
- `POST /` saves an entry a person approved, re-validating it because it
  travelled through a browser. It **never overwrites**: a taken id is a `409`,
  and an already-recorded pull request is refused.
- Validation lives in `server/data/changelogEntryRules.js`, shared by the route
  and the committed-entry test so a saved file cannot be one the build rejects.
- Over-long text is **refused, not truncated.** Cutting a 400-character title to
  300 would save an entry ending mid-word while telling the author it was fine.

A saved file appears in the changelog immediately, because the list is read from
disk rather than from the startup snapshot. Committing it is still the
developer's job — the route says so in `nextSteps`, since a file the server wrote
is not a file in the repository.

## Page access

Pages used to be reachable only through `MODULE_ACCESS_ROLES` — a role-to-page
map in `shared/moduleAccess.js`. That map is the *default audience*, and it stays
in code: it is what each seeded role means. `page_access_grants` adds one page to
one role, or to one person, on top of it.

Four rules keep this from becoming a permission system nobody can reason about:

1. **Grants only add.** A share can open a page the role map would have refused.
   There is no revoke, because a revoke needs a rule for "what if the desk that
   owns the page loses it" and the honest answer is "another administrator, who
   may be the one locked out". "Remove" therefore means *return to default*,
   which is always reachable.
2. **A share buys reads, not writes.** `hasGrantedPageAccess` is what the API
   asks. It ignores the default map and the management override, so a shared
   Accounting tab loads the ledger and cannot post to it: every write keeps its
   own `requireRoles` list.
3. **The default map still applies to routes that are narrower than the page.**
   `/api/tickets` refuses Admin and Sales although both can open `/cs` — the
   ticket list is not theirs to enumerate. An earlier version of this feature
   admitted anybody who could open the page, which quietly overruled every such
   decision and was caught by `readAccess.integration.test.js`.
4. **Everybody's pages are not shareable.** Dashboard, notifications and My
   account are open to all, so a checkbox for them would be a lie.

`server/middleware/pageAccessGuard.js` maps an API path to the page it backs
(`PAGE_API_PREFIXES`). Adding a page means adding its prefix there; a prefix that
is missing simply cannot be reached through a share, which is the safe default.
`/api/auth` and `/api/admin` are deliberately absent — staff records and access
control are not shareable pages.

Grants are read from the database on the request that needs them and cached per
payload on the client, so a sidebar that asks about every nav item on every
render does not turn into a query storm.

## Local setup

`node_modules` is gitignored, so pulling a commit that bumps Vite or Tailwind leaves an older tree on disk. The symptom is misleading — the dev server reports the *old* version and then fails on a package the new commit added (`Cannot find package '@tailwindcss/postcss' imported from client/postcss.config.js`), which reads like a project bug rather than a missing install.

`scripts/checkDependencies.js` runs before `npm run dev`, `npm run client` and `npm run build`, compares the installed versions of the build toolchain against `package.json`, and exits with the exact command to run. `postcss.config.js` (both copies) additionally names the missing package and the fix instead of throwing a bare `ERR_MODULE_NOT_FOUND`.

## Documented commands are checked

A `README` line can be added in the same commit as the npm script it tells you to run, so `main` and the docs agree — but a checkout that predates that commit answers with:

```
npm error Missing script: "check:deps"
```

That happened, and it reads like a broken project when the real answer is "pull". Two guards now exist:

- `npm run check:scripts` (`scripts/checkDocumentedScripts.js`) parses every `npm run …` in `README.md` and the docs, and every `node <path>` target inside `package.json`, then fails if any of them is missing. It runs first in `npm test` and in CI, so a documented-but-absent command cannot reach `main`.
- CI (`.github/workflows/ci.yml`) runs it, plus `check:deps`, `node --test`, the spreadsheet-security tests, the client tests and a production build on every pull request. The browser suite stays out of CI because it needs a Chromium download.

When adding a script, add it to `package.json` in the same commit as the documentation that mentions it; the check enforces the rest.

## Dependency preflight

`node_modules` is not committed, so a pull that bumps Vite or Tailwind needs an install. Skipping it fails with a message that accuses the project source:

```
Cannot find package '@tailwindcss/postcss' imported from client/postcss.config.js
```

`scripts/checkDependencies.js` runs before `dev`, `client` and `build`, compares the installed version of each build tool against `package.json`, and prints the exact command. `npm run check:deps:fix` installs and re-verifies in one step. Its version logic is unit-tested (`scripts/checkDependencies.test.js`), including the case that started this: an install one major version behind.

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

## Why one file per entry

The changelog used to be a single `server/data/developerChangelog.json` holding an array, newest first. Every PR added its entry at the top of that array, so **every PR rewrote line 1 of the same file**. Two things went wrong with that:

1. **`git pull` failed for anyone with a local edit.** A leftover change from a previous merge, or an editor that reformats JSON on save, conflicts with the current line 1 on every single pull — permanently, until the file is reset. This was reported as "the .json file I have here locally is not allowing me to pull the latest version of the repo".
2. **Unrelated PRs conflicted with each other** even when they had nothing in common, which cost a manual resolution on almost every merge.

`server/data/changelog/<id>.json` removes the shared line entirely. Two PRs add two different files and git merges additions cleanly. `server/data/changelogIndex.js` reads the directory at startup.

Ordering is explicit rather than incidental:

- entries with a `mergedAt` sort by that timestamp, newest first;
- the 48 entries that predate `mergedAt` carry a `sequence` number, highest first, because inventing timestamps for history would be dishonest;
- `server/data/developerChangelog.test.js` fails if the single-array file ever comes back.

If your working copy already has an edit to the old file, it is safe to throw it away — the content is now the per-entry files:

```bash
git checkout -- server/data/developerChangelog.json
git pull
```

Because the old path is deleted, git reports the removal as a clean delete rather than a conflict, so the pull proceeds.
