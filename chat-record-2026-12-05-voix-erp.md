# Voix ERP handover — 2026-12-05

## Task
Improve the client/server ERP and migrate workflows from the Google Drive ERP files; fix employee-list import, test changes, and merge pull requests.

## Finished
- PR #94: requisition workflow in-app notices; PR #95: Customer Care report ticket-count prefill; PR #97: role-restricted HR staff account importer. All merged.
- HR import supports CSV/XLS/XLSX preview, up to 50 rows, duplicate checks and atomic creation. Explicit usernames, passwords and roles are required. Imported accounts are active immediately; forced password change and invitations are not implemented.
- Latest full tests, browser smoke, build and npm audit passed on Node 22; Node 24 was not verified.

## Remaining
- Obtain the actual employee list and verify its columns and import behavior. Handle credential files securely.
- Review and implement remaining ERP Drive files, spreadsheet formulas and scripts; do not assume those have migrated.
- Broaden notifications, customer-service logs and report automation, and continue UI, mobile, security and workflow improvements. Comprehensive audit and comments in every code file remain incomplete.
- Agent Memory catch-up and verbatim archive logging were incomplete.

## Key files
- `client/src/components/StaffImport.jsx`, `client/src/pages/HR.jsx`, `server/routes/auth.js`: staff import.
- `server/routes/inventory.js`: requisitions and notices.
- `server/routes/tickets.js`, `client/src/pages/CustomerService.jsx`: customer-service reports.
- `server/utils/dataMigration.js`, `docs/feature-audit.md`, `README.md`: import behavior and documented limitations.

The workspace archive excludes Git metadata, caches, dependencies, virtual environments, build outputs and itself; it is a source snapshot, not a Git history or deployment backup.
