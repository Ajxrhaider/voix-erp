# Voix ERP

Voix ERP brings customer accounts, subscriptions, service queries, deployments, and accounting records into one application.

## Stack

- **Frontend:** React, Vite, Tailwind CSS, Lucide React
- **Backend:** Node.js, Express, Socket.IO, SQLite (`better-sqlite3`)
- **Authentication:** JWT and bcrypt

## Local development

```bash
npm ci
cp .env.example .env
npm run dev
```

The client runs on `http://localhost:5173`; Vite proxies `/api`, `/health`, and Socket.IO to the local API on port `5000`. The Vite build is produced in the repository `dist/` folder:

```bash
npm run build
npm run preview
npm test
```

`npm test` runs server/utility, spreadsheet-security, jsdom UI, and Chromium browser regression tests. The browser suite is also available as `npm run test:e2e`; it starts a local API/client against a disposable temporary SQLite database and exercises synthetic CRM, legacy CSV import/archive download/re-import and Network → Line location-group assignment, invoice/payment/receipt, Customer Service query resolution and a group-scoped full-outage review with audited due-date credit, verified in CRM outage history, NOC dispatch, Work Orders, Inventory/Requisitions, Fiber reporting, Sales-to-provisioning, and HR staff/role-management flows. It checks that re-import merges instead of duplicating the customer, the imported customer is assigned to the synthetic hierarchy, and the archived CSV downloads unchanged. Email reminders, NIMC/eNVS and other live integrations remain disabled, and the test does not touch the configured or production database.

The bundled Chromium binary targets Linux. On macOS or Windows, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to a local Chromium/Chrome executable to run the browser suite; otherwise the browser test reports a skip.

In local development, the first empty database is seeded with `admin` / `admin123`. Change that password immediately. Production startup requires a private `JWT_SECRET` and, when the database is empty, an `INITIAL_ADMIN_PASSWORD` so the published default credentials are never used.

Authenticated sessions expire after **10 minutes without user activity**. Activity is shared across open tabs; when the session expires, the app signs the user out and requires a fresh login. The API also checks and revokes idle sessions so a stale browser token cannot keep using protected endpoints. Existing users will need to sign in once after this session change is deployed because older tokens do not include the new server-side session record.

## UI feedback and API diagnostics

The client uses non-blocking, screen-reader-announced toasts for action results and an accessible confirmation dialog for important/destructive actions. Its responsive shell now has an icon-led, role-scoped sidebar, contextual page titles, a keyboard-dismissable notification panel, and a quick-access dashboard. Module headers and KPI cards use a shared surface system, while route, card, and popover transitions are brief and automatically suppressed for people who prefer reduced motion. Focus states, skip navigation, and current-page semantics improve keyboard use. An application-level error boundary provides a safe recovery screen if a route or lazy-loaded module fails to render. The signed-in header polls API/database readiness and indicates when the service is degraded or unreachable, with a manual retry and bounded response/body timeouts. Role-scoped data refresh failures are surfaced with a retry action rather than silently appearing as an empty, healthy dashboard. Billing and operational date inputs use local calendar dates and month-end-clamped due-date previews that match the API’s 120-month maximum. The Sales pipeline includes searchable/stage-filtered deals, summary KPIs, bounded lead fields, and a single-submit form. Sign-in prevents duplicate submissions, provides a retry countdown when throttled, and shows request references for support.

The API disables Express fingerprinting and applies anti-sniffing, framing, referrer, and browser-permission headers; HSTS is emitted only for secure production requests. Feed-oriented SQLite indexes speed up ordered tickets, work orders, sales, deployments, ledger, and unread-notification reads. The backend limits sign-in attempts to 50 per IP and 10 per IP/account pair within 15 minutes; the in-memory limiter is per API instance, so multi-instance deployments should use a shared store. When its bounded bucket store is full, requests requiring new buckets are temporarily rejected rather than evicting active lockouts; this can reduce availability under heavy churn. Every backend response includes an `X-Request-ID`; unhandled errors and unknown-route 404 responses also include `requestId` in their JSON body. Server errors use structured logs with request IDs and error classes rather than raw exception messages; offline email logs omit recipient addresses and message content. The legacy seed entry point delegates account initialization to `db.js`; it does not add a second admin or print passwords. Unknown routes return a consistent JSON 404. `GET /health` reports liveness and process uptime; `GET /health/ready` reads the SQLite schema and verifies seven core tables exist for deployment readiness. This is a lightweight check, not a database integrity, writeability, migration-completeness, or external-provider test. Both endpoints are non-cacheable and readiness failures do not expose database paths or driver errors.

## Deployment settings

### Vercel frontend

- Project root: repository root
- Build command: `npm run build`
- Output directory: `dist`
- `VITE_API_URL`: `https://voix-erp.onrender.com` (or the URL of the API service)

`vercel.json` includes the SPA fallback so refreshing a customer or module route serves the app. The production frontend defaults to the Render URL if `VITE_API_URL` is omitted; it never falls back to browser `localhost`.

### Render API

- Build command: `npm ci`
- Start command: `npm start`
- Set `NODE_ENV=production`, `JWT_SECRET` to a unique secret, `FRONTEND_URL` to the Vercel origin, and `PAYMENT_DUE_NOTICE_DAYS` to the desired reminder window (defaults to 7 days).
- `TRUST_PROXY_HOPS` controls how many reverse proxies Express trusts for client IPs; it defaults to 1 in production and 0 otherwise. Set it to match the actual API network path so login throttling uses the client address without trusting spoofed forwarding headers.
- Set `INITIAL_ADMIN_PASSWORD` before the first start if the database is empty; then change it through the account controls.
- `DB_PATH` can point SQLite at a mounted persistent disk, for example `/var/data/voix_erp_production.db`.

**Persistence warning:** SQLite is a local file. Render free web services use ephemeral storage, so data can be lost on a restart or redeploy. Treat the free-tier setup as a test system only; before storing production customer/payment data, move SQLite onto a persistent disk on a plan that supports it or migrate the backend to a managed persistent database. Configure the encrypted daily backup below on a persistent backup volume and copy it off-host; backups on the same ephemeral disk do not protect production data. Do not commit customer spreadsheets or database files to Git.

### Development/test data reset

The IT Admin Center includes a destructive test-data reset. It is disabled unless `ENABLE_TEST_DATA_RESET=true` and `APP_ENV` is `development`, `test`, `testing`, or `staging`. The active action clears application records, imported-source archives, audit history, and active sessions while preserving all user accounts and roles. It requires an authorized Admin/Dev/Management/GM session, the current password, and the exact confirmation phrase shown in the UI. Existing encrypted backup files are not deleted. The separate “full reset + fresh admin” action is intentionally disabled until explicitly requested.

For a remote test deployment, set both variables on the **backend service connected to the disposable test database** (for example, the Render web service), then redeploy/restart the API; setting them only on a Vercel frontend does not enable the reset. Use `APP_ENV=testing` (or `staging`) and `ENABLE_TEST_DATA_RESET=true` during the test phase, then remove the flag or set it to `false` when testing ends. Never enable it on a database containing production data.

## Customer records and payment reminders

Customer profiles contain contact and network details, account status, service plan, billing schedule, amount payable/paid, bank received, last/next payment dates, outstanding balance, deployments, linked query/ticket history, and payment/accounting history. The full profile list, profile timeline, payment-due list, and archived import files are limited to CRM, Finance, and management roles; NOC receives only a minimal account lookup for service triage, while Sales and HR receive aggregate subscriber counts. Recording a subscription payment writes the ledger entry and updates the customer account in one database transaction.

The notification bell shows in-app payment alerts. Active accounts due within the configured notice window, due today, or overdue are sent to Customer Service, Accounting, and management users. The in-app reminder check runs at API startup and every six hours, and is also refreshed when the notification feed or history is opened so sleeping free instances catch up. Every signed-in role can open the Notification Center to search, filter, page through, mark read, and export its own projected notification history; bulk mark-read honors the active search and role visibility, while payment notices remain hidden from roles that are not authorized to view or update them.

Customer email reminders are a separate, consent-gated channel. A Customer Service, Accounting, Admin or management user can record or withdraw email consent in the customer profile; consent source and changes are audited. When `CUSTOMER_PAYMENT_EMAIL_REMINDERS_ENABLED=true` and SMTP is configured, active customers with matching, valid consent receive one reminder 7, 3 and 1 day before the due date. The persistent outbox deduplicates each customer/date/offset, cancels reminders when consent, account status, email or due date changes, and retries failed SMTP delivery up to five times. Email reminders are disabled by default; record explicit customer consent before enabling delivery. The scheduler runs at API startup and every five minutes while the Render service is awake, so free-tier sleep can delay or miss an exact-day reminder. Messages do not include payment links, SMS or WhatsApp; those channels remain off until providers and approved payment URLs are selected.

## Invoices, payments, receipts, NIN and financial audit

- **Standalone invoices:** Finance, Admin and management roles can issue and download customer invoices from **Accounting → Invoice Generator**. Invoices have annual sequential numbers (`INV-YYYY-######`), itemized descriptions and quantities, NGN/kobo-safe totals, 7.5% VAT or a recorded exemption reason, due dates, and a branded PDF. Issuing or voiding an invoice does not post a payment, change a customer balance, or create/reverse a receipt; the independent ledger and payment-receipt workflows remain unchanged. Issued invoices are retained and can only be voided with an audited reason. Configure `COMPANY_NAME`, `COMPANY_ADDRESS`, `COMPANY_EMAIL` and `COMPANY_TAX_ID` for invoice branding.
- **Receipts:** An authorized staff member can download a branded PDF for each income ledger row from a customer's payment history. Receipt numbers are stable (`RCPT-YYYY-########`), and the document shows payment method/reference, service coverage, gross amount, net, VAT and company details. Set `COMPANY_NAME`, `COMPANY_ADDRESS`, `COMPANY_EMAIL` and `COMPANY_TAX_ID` for production branding. When SMTP is configured, settled webhook payments with a customer email receive the PDF as an attachment. Failed email attempts remain in a retryable queue, are retried every five minutes, and cause a safe 503 response so the signed provider may also retry; without SMTP the receipt remains available for download and `receipt_dispatched` is `false`.
- **NIN capture and NIMC eNVS adapter:** Authorized CRM staff can record consent and store an 11-digit NIN encrypted using AES-256-GCM. Set `NIN_ENCRYPTION_KEY` to a randomly generated 32-byte base64 key (for example, `openssl rand -base64 32`) before collecting NINs. Keep the key in the backend secret store and a separate secure recovery process: losing it makes stored NIN values unrecoverable. The CRM displays only the last four digits and never returns the ciphertext or full NIN. A backend-only eNVS client now follows the attached API document's `createToken` → `searchByNIN` flow, but it is **disabled by default**. Live calls require NIMC's written authorization and VPN, the current WSDL and service endpoint, organization credentials, exact host allowlist (`NIMC_ENVS_ALLOWED_HOSTS`), and explicit backend flags (`NIMC_ENVS_ENABLED=true` and `NIMC_ENVS_AUTHORIZED=true`). Store credentials only in the VPN-connected API's secret store, never in Vercel or browser code. HTTPS is required unless NIMC explicitly confirms a private VPN-only HTTP endpoint and `NIMC_ENVS_ALLOW_HTTP_OVER_VPN=true` is set. A record is marked `verified` only when eNVS returns the exact same NIN; mismatches/inconclusive responses are not treated as verified, and demographic response data is not retained. The supplied API PDF does not include the current endpoint/WSDL URL or a response sample, so live behavior still needs NIMC's technical confirmation and an authorized test account.
- **Payment webhook foundation:** `POST /api/webhooks/payments/:provider` accepts a normalized settled-payment JSON event signed as a hex HMAC-SHA256 in `x-voix-signature`, computed over the exact raw request body with `PAYMENT_WEBHOOK_SECRET` (at least 32 characters). Required fields are `event_id`, `reference`, `type: "payment.succeeded"`, `customer_id`, positive integer `amount_minor` (kobo), `currency: "NGN"`, and ISO `paid_at`; `duration_months` is optional and defaults to one. Optional `payment_channel` and `vat_exempt` are also supported. The webhook is idempotent by provider event ID and transaction reference, splits non-exempt gross transfers into net plus 7.5% VAT, posts one ledger income row, deducts both balance fields, extends the due date, reactivates only fully paid accounts, emits internal notifications, and attempts receipt email. It does **not** directly connect to any named bank/payment gateway or RADIUS/RouterOS system. A provider adapter must first validate that provider's own signature and translate its event to this normalized contract; configure and test it before live funds rely on it. `access_reconnection` remains `not_configured` until a network-access provider is selected and implemented.
- **Aging, revenue summary and change history:** Finance roles can load `GET /api/accounting/receivables/aging` for current, 1–30, 31–60, 61–90 and 90+ day balances; the Accounting module has an aged-receivables view. The full company ledger at `GET /api/accounting/ledger` is restricted to Accounting, Admin and management roles, while Sales and HR can access only aggregate gross revenue through `GET /api/accounting/summary`; operational users cannot read every customer's financial transactions. `GET /api/accounting/audit-log` provides financial/customer-identity events. Ledger and customer financial changes are recorded by SQLite triggers; audit rows reject application-level update/delete operations. This protects against ordinary app edits, but is not cryptographic tamper evidence against someone with direct database-file access; production backups and host access controls remain essential.
- **Encrypted daily backups:** Set `BACKUP_DIR` to a persistent backup volume and `BACKUP_ENCRYPTION_KEY` to a random 32-byte base64 or 64-character hex key that is distinct from `NIN_ENCRYPTION_KEY`. The API creates one AES-256-GCM authenticated SQLite snapshot on startup and every 24 hours, then prunes files older than `BACKUP_RETENTION_DAYS` (default 30, bounded 1–3650). Backups use restrictive local file permissions. Store the key separately from the backup files and arrange an off-host copy; this feature does not upload backups to a cloud provider. To decrypt and validate a backup, set the same key and run `npm run backup:decrypt -- <backup.db.enc> <restored.db>`. The restore tool refuses to overwrite an existing output file.

Do not put real NINs, webhook signatures, database files or encryption keys in source control, test fixtures, or chat. Obtain informed customer consent and complete privacy/security review before collecting production identity information.

## Follow-on integrations and roadmap

The reusable workflow foundations above do not imply that provider-dependent features are live. The NIMC eNVS client is present but remains disabled until authorized VPN access, current service details, and credentials are supplied; its response handling must be validated against the current authorized provider contract before live verification. Consent-gated 7/3/1-day email reminders are implemented but disabled until SMTP and the backend feature flag are configured. WhatsApp/SMS reminders and payment links still require provider selection and approved credentials/URLs; other integrations still require provider selection and configuration for live bank/payment-gateway reconciliation, RADIUS or MikroTik suspension/reconnection and NAS/OLT telemetry, and UptimeRobot/LibreNMS/SNMP outage ingestion and bulk customer broadcasts. The standalone invoice generator is implemented separately from payment and receipt processing. Recurring invoices/proration and quote-to-invoice flow remain future work, as do SLA/churn dashboards, serialized CPE issue tracking, digital agreements/signatures, GIS fiber routes, and OTDR cut-distance tools. These later modules are not represented as implemented by this release.

See [the feature audit](docs/feature-audit.md) for the current module status, integration blockers, hosting risks, test coverage and security findings.

## Importing the legacy sheets

The repository includes a [synthetic test-data pack](artifacts/Voix_ERP_Synthetic_Import_Pack.zip) plus its source CSVs under `artifacts/synthetic-import-pack/`. All records are fabricated. Only `01_demo_customers.csv` through `05_demo_expenses.csv` are supported by the legacy importer; the employee and sales files are reference-only demo datasets with no passwords and must be entered through the HR/Sales screens in a disposable environment. Read the pack's `README.txt` before use. In **Customer Profiles**, choose **Import legacy sheets** and select one or more exports. Supported files are `.csv`, `.xlsx`, `.xls`, and the HTML income day-book export. Spreadsheet parsing resolves `xlsx` to the API-compatible `@keep-lts/xlsx@0.18.6` fork, which backports fixes for the SheetJS prototype-pollution and ReDoS advisories; it is an unofficial third-party fork, so review its provenance and updates as part of dependency maintenance. The header-based importer recognizes:

- Customer/client profiles and enterprise account lists, including legacy `Name` / `VoixNumber` and `ClientName` / `Plan` layouts and monthly payment columns
- Query sheets with VNQ/ticket references and date fields, as well as older `Issue` / `Status` lists; rows are imported as tickets
- Deployment sheets with VND references and older `Customer` / `Location` / `Status` layouts
- Day-book expenses using `Particulars`, `Date`, and `Amount` or `Total Amount`
- Income day books in spreadsheet form and the embedded HTML export

Customer rows are merged by Voix Number/customer ID (or by name when an ID is absent), and payments, queries, and deployments are linked to profiles where a reliable match exists. Original VNQ and VND references are retained. When a legacy row has no reference or voucher, the importer generates a repeatable reference from its source file name, sheet, and row. Re-uploading the same source updates matching records rather than duplicating them. Monthly payment columns are stored as month-level ledger totals because those sheets do not provide exact payment dates or references. Queries without a customer match are kept as unlinked tickets. Blank templates and PDFs are not imported as data; use the in-app Customer Care and Fiber reporting forms for new reports.

The four named Google workbooks (VOIX NETWORKS QUERY, VOIX NETWORKS DEPLOYMENT, VOIX Customer Profile Sheet, and VOIX NETWORKS CLIENT LIST) are not connected directly to the app. Download each workbook as an Excel file and upload it to import a snapshot; changes are not synchronized automatically. A metadata/header review found duplicate placeholder headers in the client list, so the importer maps the first occurrence while retaining all original cells in the archive. Customer records with distinct non-empty identifiers are not merged just because their names match. Actual workbook data has not been validated end-to-end; derived or historical tabs can also be imported, so inspect the report and review results carefully. Review the per-file import report and test with a **non-production database copy** before a live batch. Import only original, trusted files and keep source spreadsheets private: they contain personal and payment information. Download a database backup before the first import and after each migration batch.

## Core workflows

- **CRM:** Sales captures the FTTH or Enterprise customer type and contact details → Closing/Won creates a deployment → provisioning completion creates/updates the customer profile. Completing a deployment records its initial payment as an installation-income entry on that customer's payment history and accounting ledger, and updates the profile's latest-payment summary. Completion is safe to retry without duplicating the payment.
- **Support:** Customer Service or NOC logs a query → Fiber work order → resolution and closure.
- **Financials:** Customer payment → linked customer history and accounting ledger; requisitions and operating expenses flow through accounting.
- **Field operations:** Deployment/work order → team assignment → materials → fulfillment and inventory reconciliation. Materials requests show a role-safe low-stock warning, while issuance rechecks current stock before committing.
