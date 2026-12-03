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

The client runs on `http://localhost:5173`; Vite proxies `/api` and Socket.IO to the local API on port `5000`. The Vite build is produced in the repository `dist/` folder:

```bash
npm run build
npm run preview
npm test
```

The importer and end-to-end workflow tests use temporary SQLite databases and do not touch the configured or production database.

In local development, the first empty database is seeded with `admin` / `admin123`. Change that password immediately. Production startup requires a private `JWT_SECRET` and, when the database is empty, an `INITIAL_ADMIN_PASSWORD` so the published default credentials are never used.

Authenticated sessions expire after **10 minutes without user activity**. Activity is shared across open tabs; when the session expires, the app signs the user out and requires a fresh login. The API also checks and revokes idle sessions so a stale browser token cannot keep using protected endpoints. Existing users will need to sign in once after this session change is deployed because older tokens do not include the new server-side session record.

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
- Set `INITIAL_ADMIN_PASSWORD` before the first start if the database is empty; then change it through the account controls.
- `DB_PATH` can point SQLite at a mounted persistent disk, for example `/var/data/voix_erp_production.db`.

**Persistence warning:** SQLite is a local file. Render free web services use ephemeral storage, so data can be lost on a restart or redeploy. Treat the free-tier setup as a test system only; before storing production customer/payment data, move SQLite onto a persistent disk on a plan that supports it or migrate the backend to a managed persistent database. Configure the encrypted daily backup below on a persistent backup volume and copy it off-host; backups on the same ephemeral disk do not protect production data. Do not commit customer spreadsheets or database files to Git.

### Development/test data reset

The IT Admin Center includes a destructive test-data reset. It is disabled unless `ENABLE_TEST_DATA_RESET=true` and `APP_ENV` is `development`, `test`, `testing`, or `staging`. The active action clears application records, imported-source archives, audit history, and active sessions while preserving all user accounts and roles. It requires an authorized Admin/Dev/Management/GM session, the current password, and the exact confirmation phrase shown in the UI. Existing encrypted backup files are not deleted. The separate “full reset + fresh admin” action is intentionally disabled until explicitly requested.

For a remote test deployment, set both variables on the **backend service connected to the disposable test database** (for example, the Render web service), then redeploy/restart the API; setting them only on a Vercel frontend does not enable the reset. Use `APP_ENV=testing` (or `staging`) and `ENABLE_TEST_DATA_RESET=true` during the test phase, then remove the flag or set it to `false` when testing ends. Never enable it on a database containing production data.

## Customer records and payment reminders

Customer profiles contain contact and network details, account status, service plan, billing schedule, amount payable/paid, bank received, last/next payment dates, outstanding balance, deployments, linked query/ticket history, and payment/accounting history. Recording a subscription payment writes the ledger entry and updates the customer account in one database transaction.

The notification bell shows in-app payment alerts. Active accounts due within the configured notice window, due today, or overdue are sent to Customer Service, Accounting, and management users. The reminder check runs at API startup and every six hours, and is also refreshed when a user opens notifications so sleeping free instances catch up.

## Payments, receipts, NIN and financial audit

- **Receipts:** An authorized staff member can download a branded PDF for each income ledger row from a customer's payment history. Receipt numbers are stable (`RCPT-YYYY-########`), and the document shows payment method/reference, service coverage, gross amount, net, VAT and company details. Set `COMPANY_NAME`, `COMPANY_ADDRESS`, `COMPANY_EMAIL` and `COMPANY_TAX_ID` for production branding. When SMTP is configured, settled webhook payments with a customer email receive the PDF as an attachment. Failed email attempts remain in a retryable queue, are retried every five minutes, and cause a safe 503 response so the signed provider may also retry; without SMTP the receipt remains available for download and `receipt_dispatched` is `false`.
- **NIN/KYC capture:** Authorized CRM staff can record consent and store an 11-digit NIN encrypted using AES-256-GCM. Set `NIN_ENCRYPTION_KEY` to a randomly generated 32-byte base64 key (for example, `openssl rand -base64 32`) before collecting NINs. Keep the key in the deployment secret store and in a separate secure recovery process: losing it makes stored NIN values unrecoverable. The CRM displays only the last four digits and never returns the ciphertext or full NIN. This is **secure capture, not NIN verification**. No licensed verification provider or authorization has been selected, so records stay `unverified` and no external NIMC call is made.
- **Payment webhook foundation:** `POST /api/webhooks/payments/:provider` accepts a normalized settled-payment JSON event signed as a hex HMAC-SHA256 in `x-voix-signature`, computed over the exact raw request body with `PAYMENT_WEBHOOK_SECRET` (at least 32 characters). Required fields are `event_id`, `reference`, `type: "payment.succeeded"`, `customer_id`, positive integer `amount_minor` (kobo), `currency: "NGN"`, and ISO `paid_at`; `duration_months` is optional and defaults to one. Optional `payment_channel` and `vat_exempt` are also supported. The webhook is idempotent by provider event ID and transaction reference, splits non-exempt gross transfers into net plus 7.5% VAT, posts one ledger income row, deducts both balance fields, extends the due date, reactivates only fully paid accounts, emits internal notifications, and attempts receipt email. It does **not** directly connect to any named bank/payment gateway or RADIUS/RouterOS system. A provider adapter must first validate that provider's own signature and translate its event to this normalized contract; configure and test it before live funds rely on it. `access_reconnection` remains `not_configured` until a network-access provider is selected and implemented.
- **Aging and change history:** Finance roles can load `GET /api/accounting/receivables/aging` for current, 1–30, 31–60, 61–90 and 90+ day balances; the Accounting module has an aged-receivables view. `GET /api/accounting/audit-log` provides financial/customer-identity events. Ledger and customer financial changes are recorded by SQLite triggers; audit rows reject application-level update/delete operations. This protects against ordinary app edits, but is not cryptographic tamper evidence against someone with direct database-file access; production backups and host access controls remain essential.
- **Encrypted daily backups:** Set `BACKUP_DIR` to a persistent backup volume and `BACKUP_ENCRYPTION_KEY` to a random 32-byte base64 or 64-character hex key that is distinct from `NIN_ENCRYPTION_KEY`. The API creates one AES-256-GCM authenticated SQLite snapshot on startup and every 24 hours, then prunes files older than `BACKUP_RETENTION_DAYS` (default 30, bounded 1–3650). Backups use restrictive local file permissions. Store the key separately from the backup files and arrange an off-host copy; this feature does not upload backups to a cloud provider. To decrypt and validate a backup, set the same key and run `npm run backup:decrypt -- <backup.db.enc> <restored.db>`. The restore tool refuses to overwrite an existing output file.

Do not put real NINs, webhook signatures, database files or encryption keys in source control, test fixtures, or chat. Obtain informed customer consent and complete privacy/security review before collecting production identity information.

## Follow-on integrations and roadmap

The reusable workflow foundations above do not imply that these provider-dependent features are live. Choose and configure authorized providers before enabling: scheduled 7/3/1-day WhatsApp/SMS/email expiry reminders and payment links; live bank/payment-gateway reconciliation; RADIUS or MikroTik suspension/reconnection and NAS/OLT telemetry; UptimeRobot/LibreNMS/SNMP outage ingestion and bulk customer broadcasts; and licensed NIN verification. Additional provider-independent product work can extend billing with recurring invoices/proration and quote-to-invoice flow, add SLA/churn dashboards, serialized CPE issue tracking, digital agreements/signatures, GIS fiber routes and OTDR cut-distance tools. Those modules are not represented as implemented by this release.

## Importing the legacy sheets

In **Customer Profiles**, choose **Import legacy sheets** and select one or more exports. Supported files are `.csv`, `.xlsx`, `.xls`, and the HTML income day-book export. The header-based importer recognizes:

- Customer/client profiles and enterprise account lists, including legacy `Name` / `VoixNumber` and `ClientName` / `Plan` layouts and monthly payment columns
- Query sheets with VNQ/ticket references and date fields, as well as older `Issue` / `Status` lists; rows are imported as tickets
- Deployment sheets with VND references and older `Customer` / `Location` / `Status` layouts
- Day-book expenses using `Particulars`, `Date`, and `Amount` or `Total Amount`
- Income day books in spreadsheet form and the embedded HTML export

Customer rows are merged by Voix Number/customer ID (or by name when an ID is absent), and payments, queries, and deployments are linked to profiles where a reliable match exists. Original VNQ and VND references are retained. When a legacy row has no reference or voucher, the importer generates a repeatable reference from its source file name, sheet, and row. Re-uploading the same source updates matching records rather than duplicating them. Monthly payment columns are stored as month-level ledger totals because those sheets do not provide exact payment dates or references. Queries without a customer match are kept as unlinked tickets. Blank templates and PDFs are not imported as data; use the in-app Customer Care and Fiber reporting forms for new reports.

No legacy source workbook is included in this repository, so the importer has not been validated against a supplied archive. Review the per-file import report and test with a **non-production database copy** before a live batch. Import only original, trusted files and keep source spreadsheets private: they contain personal and payment information. Download a database backup before the first import and after each migration batch.

## Core workflows

- **CRM:** Sales captures the FTTH or Enterprise customer type and contact details → Closing/Won creates a deployment → provisioning completion creates/updates the customer profile. Completing a deployment records its initial payment as an installation-income entry on that customer's payment history and accounting ledger, and updates the profile's latest-payment summary. Completion is safe to retry without duplicating the payment.
- **Support:** Customer Service or NOC logs a query → Fiber work order → resolution and closure.
- **Financials:** Customer payment → linked customer history and accounting ledger; requisitions and operating expenses flow through accounting.
- **Field operations:** Deployment/work order → team assignment → materials → fulfillment and inventory reconciliation.
