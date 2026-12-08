# Developer changelog maintenance

The IT Admin Center displays `server/data/developerChangelog.json` through the authenticated, no-store `/api/admin/developer-changelog` endpoint. Access follows the IT Admin role allowlist: Admin, Dev, Management and GM. Records are shipped with the server build, survive the test-data wipe, and do not query GitHub or git at runtime. The UI is read-only.

The initial history contains titles and merge timestamps for the 84 pull requests merged into `main` that were available when this feature was created, plus a record for the changelog feature itself. A pull-request title is an index, not an exhaustive list of every change inside it; follow the PR link for available details. Earlier work outside those PRs, unmerged work, private operational events, and later releases are not automatically discovered. Records do not prove which code is currently deployed. Do not use this as an audit log.

## For every change

In the same PR as a feature, fix, upgrade, or improvement, add a concise entry to the top of `server/data/developerChangelog.json`. Use a unique lowercase hyphenated `id`, `title`, `kind` (`Feature`, `Improvement`, `Fix`, or `Upgrade`), a short factual `summary`, and `mergedAt: null` until the merge date is known. If a verified PR number and UTC merge time become available, add `pullRequest` as a positive integer and set `mergedAt` to the ISO UTC timestamp; links are built only from the fixed repository URL. Do not invent PR numbers or merge dates. For PRs containing multiple changes, add separate entries where useful; record limitations and follow-up work, not just marketing summaries.

Review entries for customer data, credentials, private security findings and other sensitive information before committing. The route is role-restricted, but the records are part of the source repository. Run `node --test server/data/developerChangelog.test.js` and the relevant UI/API tests. The schema test catches malformed or duplicate records, but cannot ensure that every change has been documented; reviewers must check completeness. Deploy both the API and client to expose the new records.

## Dependency review note

The compatible updates bundled with the requisition-outcome change keep the existing major versions of React, Express, Vite, Tailwind, and SQLite bindings. Major-version migrations need a separate compatibility and deployment review. `nodemon` remains pinned to 3.1.11: the registry audit at review time reported moderate `minimatch` advisories for the newer 3.1.14 dependency tree. Recheck this decision as upstream versions and advisories change; an audit result is not proof of security.
