VOIX ERP — SYNTHETIC TEST DATA PACK

All records in this pack are fabricated and intended only for a disposable development/test database.
They contain no NINs, no phone numbers, no credentials, and no live contact details. The .test email
domain and 192.0.2.x addresses are reserved for examples/documentation. Every amount, name, location,
plan, and business event is synthetic test data, not a real customer or transaction.

CONTENTS
  01_demo_customers.csv    3 synthetic customer profiles
  02_demo_income.csv       1 synthetic income ledger row
  03_demo_deployments.csv  2 synthetic deployment rows
  04_demo_queries.csv      2 synthetic support tickets
  05_demo_expenses.csv     2 synthetic expense rows
  06_demo_employees.csv    8 fake staff-directory examples (reference only; no passwords)
  07_demo_sales.csv        7 fake sales-pipeline examples (reference only)

IMPORT THE LEGACY BUSINESS DATA
  1. Extract this ZIP.
  2. In Voix ERP, open Customer Profiles -> Import legacy sheets.
  3. Select ONLY 01_demo_customers.csv through 05_demo_expenses.csv together. The legacy importer
     processes customer profiles before linked income, deployments, and tickets.
  4. Do NOT select 06_demo_employees.csv or 07_demo_sales.csv in the legacy importer: those are
     reference datasets and are intentionally not handled by the legacy import endpoint.
  5. Review the import report and verify the synthetic records only.

USE STAFF AND SALES REFERENCE DATA
  - 06_demo_employees.csv is a non-importable sample directory. It deliberately contains no password
    or phone-number column. Create any test accounts individually through HR with unique credentials
    in a disposable environment; the demo IDs and usernames are illustrative only.
  - 07_demo_sales.csv is a non-importable sample pipeline. Use the Sales form to enter sample leads
    manually. The Won and Lost stages are terminal in the app; marking a live deal Won creates a
    provisioning deployment. Do not recreate the reference Won rows in a database with real users.

WARNING
  Importing the first five CSVs creates or updates customer, accounting, deployment, and ticket records.
  Use only a disposable development database. Render's free-tier filesystem can be ephemeral; records
  may disappear after a restart or redeploy. Never import this pack into production or mix it with real
  customer data. Do not import both this CSV set and another copy of the same data unless you intend to
  test idempotent re-import behavior. No staff login credentials are provided or should be inferred.
