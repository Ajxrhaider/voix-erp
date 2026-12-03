VOIX ERP — SYNTHETIC IMPORT TEST PACK

All records in this pack are fabricated and intended only for a disposable development/test database.
They contain no NINs, real phone numbers, or real email addresses. The .test email domain and 192.0.2.x
addresses are reserved for examples/documentation. Every amount is test data, not a real transaction.

CONTENTS
  01_demo_customers.csv    3 synthetic customer profiles
  02_demo_income.csv       1 synthetic income ledger row
  03_demo_deployments.csv  2 synthetic deployment rows (one has an installation payment)
  04_demo_queries.csv      2 synthetic support tickets
  05_demo_expenses.csv     2 synthetic expense rows

HOW TO IMPORT
  1. Extract this ZIP.
  2. In Voix ERP, open Customer Profiles -> Import legacy sheets.
  3. Select all five CSV files together. The importer processes customers before linked income,
     deployments, and tickets.
  4. Review the import report and verify the synthetic records only.

WARNING
  Importing creates/updates customer, accounting, deployment, and ticket records. Use only a disposable
  development database. Render's free-tier filesystem can be ephemeral; records may disappear after
  a restart or redeploy. Do not import this pack into production or mix it with real customer data.
  Do not import both this CSV set and any other copy of the same data unless you intend to test re-imports.
