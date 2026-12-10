# Voix ERP improvements — 2026-12-10 (pass 2)

## Task
Broad improvement pass on the whole project (client + server, UI, tools, bugs, mobile
and desktop, dependency upgrades, workflow fixes, comments in every code file),
benchmarked against the Drive reference folder "ERP files", then a merged PR on
`arena/7fa9df7a-voix-erp`.

## Reference material used
Drive folder `ERP files` (`1jETg9FDBerCwJNWb3_SNUPjUCopiF8TY`, 19 files). Read this pass:
- **Changes For Voix ERP** (PDF) — the roadmap: staff IDs, requisitions approved by
  Accounting/HR/GM, sales → deployment → customer profile automation, queries from NOC
  and Customer Care, flexible daily teams, work orders with materials, inventory by
  Accounting only.
- **Daily Fiber Restoration** (PDF) — the report template. OTDR distance, route segment
  traced from that distance, closure identifier (manhole/pole/cabinet, not a
  neighbourhood), and exact manipulations; "vague entries like *fixed cable* will not be
  accepted".
- **Daily Customer Care Activity Report DAY 11 OF 9** (PDF) — channel counts, per-customer
  interaction log with VNQ/VND + profile/VNCL update flags and OPEN/CLOSED status,
  ticket counts, payments (methods + value), social engagement, highlights/actions.
- **ALL CUSTOMER ENTERPRISE DATA BASE** (CSV) — enterprise names, Voix numbers,
  monthly/quarterly/annual schedules, last payment / next due, outstanding balances.

## Shipped (squashed as `980ce65`, PR #101, merged)
1. **Fiber restoration quality gate** — `shared/otdrDistance.js` parses `1452`,
   `1,452m`, `1 452 metres`, `1.45km`; `POST /api/teams/fiber-report` stores metres
   (previously `Number("1.45km")` = NaN and `Number("1,452m")` = NaN, so a typed unit was
   rejected). The form shows live metre conversion, validates the closure identifier and
   rejects filler work notes before the request leaves the browser.
2. **Fiber archive scoring** — per-report Supervisor-ready / Needs review chips with the
   specific issues, KPI strip (filed, ready, needs review, distance surveyed), Needs
   review filter, and CSV columns for normalised distance + quality issues.
3. **Fiber audit trail** — every newly filed report writes a metadata-only
   `fiber_report_filed` event, including reports with no work order.
4. **Customer Care archive tools** — search (representative/date/highlight/action item),
   date range, KPI strip (interactions, open follow-ups, payments documented, tickets
   resolved), per-card facts, filtered CSV export.
5. **Query triage chips** — SLA at risk (past due or unreplied for two days), unassigned,
   full outage, each with live counts; open-query count in the status line.
6. **Dependencies** — React/React DOM 19.3 + matching types, better-sqlite3 13. Express 5,
   Tailwind 4 and Vite 8 deliberately deferred (each needs its own migration pass).
7. **Readability** — a doc header on all 204 previously undocumented `.js/.jsx/.mjs` files
   in `client/src`, `server`, `shared`, `scripts` (test files say they use synthetic data).
8. README stack + workflow notes; 5 developer-changelog entries.

## Verification
- `npm test`: 213 node tests + 6 xlsx security tests + **245 UI tests / 38 files** +
  Chromium browser smoke (which now files a `0.037km` report and asserts the archive
  shows it as 37 m and Supervisor-ready) — all green.
- `npm run build` clean. Vercel check passed on the PR.
- New tests: `server/routes/fiberRestoration.test.js` (7), Fiber UI (10, incl. the vague
  report rejection and km normalisation), Customer Care UI (16, incl. archive filters and
  triage chips), workflow integration (km storage, invalid distances, audit event).

## Remaining / next ideas
- Express 5, Tailwind 4 and Vite 8 migrations (breaking; need their own PR).
- `GET /api/accounting/audit-log` (legacy) still has no client surface —
  `AuditEventsPanel` uses `/audit-events`; consider retiring the legacy route.
- Reference roadmap items not yet built: customer-service payment of regular
  subscription from a ticket, teams expiring daily with roster movement history,
  requisition → inventory → fiber-lead hand-off receipt, per-role personalized dashboards.
- Per-line (not per-symbol) comments in the 204 header-only files: the module contract is
  documented, complex branches still rely on existing inline notes.
