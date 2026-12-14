/**
 * Changelog entry rules
 *
 * The shape of `server/data/changelog/<id>.json` is enforced in two places that
 * must agree:
 *
 *   - `server/data/developerChangelog.test.js`, which fails the build when a
 *     committed entry is malformed;
 *   - the write path in `server/routes/developerChangelog.js`, which must refuse
 *     to save a drafted entry that the test would later reject.
 *
 * They are separate checks on purpose — the test is an independent guard, not a
 * caller of the code it is guarding — but they must encode the same rules. This
 * module is that shared rulebook. If a rule changes here and the test still
 * passes, the test has stopped doing its job.
 */

export const CHANGELOG_KINDS = ['Feature', 'Improvement', 'Fix', 'Upgrade', 'Pull request'];

/** Ids become file names, so they are the narrowest useful alphabet. */
export const CHANGELOG_ID_PATTERN = /^[a-z0-9-]+$/;

const ISO_SECONDS_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** A slug that is safe as a file name and readable in the changelog list. */
export function slugifyChangelogTitle(title) {
  const slug = String(title || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70)
    .replace(/-+$/g, '');
  return slug.length >= 3 ? slug : '';
}

/**
 * @returns {string[]} human-readable problems; empty means the entry is valid.
 *
 * `existingIds` / `existingPullRequests` are passed in rather than read from
 * disk so this stays a pure function and the route can ask about the state it
 * is about to write into.
 */
export function validateChangelogEntry(entry, { existingIds = [], existingPullRequests = [] } = {}) {
  const problems = [];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return ['The entry is not an object.'];
  }

  if (typeof entry.id !== 'string' || !CHANGELOG_ID_PATTERN.test(entry.id)) {
    problems.push('id must be lowercase letters, digits and dashes only.');
  } else if (existingIds.includes(entry.id)) {
    problems.push(`id ${entry.id} is already used by another entry.`);
  }

  if (typeof entry.title !== 'string' || !entry.title.trim()) {
    problems.push('title is required.');
  } else if (entry.title.length > 300) {
    problems.push('title must be 300 characters or fewer.');
  }

  if (!CHANGELOG_KINDS.includes(entry.kind)) {
    problems.push(`kind must be one of ${CHANGELOG_KINDS.join(', ')}.`);
  }

  if (entry.mergedAt !== undefined && entry.mergedAt !== null) {
    if (typeof entry.mergedAt !== 'string' || !ISO_SECONDS_UTC.test(entry.mergedAt)
      || Number.isNaN(Date.parse(entry.mergedAt))) {
      problems.push('mergedAt must be an ISO UTC timestamp such as 2026-12-14T09:13:33Z, or null.');
    }
  }

  if (entry.summary !== undefined) {
    if (typeof entry.summary !== 'string') problems.push('summary must be a string.');
    else if (entry.summary.length > 1000) problems.push('summary must be 1000 characters or fewer.');
  }

  if (entry.details !== undefined) {
    if (!Array.isArray(entry.details)) problems.push('details must be an array of strings.');
    else if (entry.details.some((line) => typeof line !== 'string' || line.length > 300)) {
      problems.push('each detail must be a string of 300 characters or fewer.');
    } else if (entry.details.length > 12) {
      problems.push('at most 12 details.');
    }
  }

  if (entry.pullRequest !== undefined) {
    if (!Number.isSafeInteger(entry.pullRequest) || entry.pullRequest <= 0) {
      problems.push('pullRequest must be a positive whole number.');
    } else if (existingPullRequests.includes(entry.pullRequest)) {
      problems.push(`pull request #${entry.pullRequest} is already recorded.`);
    }
  }

  // An entry must be positioned in the list. Without either field it sorts last
  // and looks like the oldest work in the repository.
  if (!entry.mergedAt && typeof entry.sequence !== 'number') {
    problems.push('an entry needs mergedAt, or a sequence while it waits to be merged.');
  }

  if (entry.sourceCommits !== undefined) {
    if (!Array.isArray(entry.sourceCommits) || entry.sourceCommits.some((hash) => typeof hash !== 'string')) {
      problems.push('sourceCommits must be an array of commit hashes.');
    } else if (entry.sourceCommits.length > 40) {
      problems.push('sourceCommits is limited to 40 commits.');
    }
  }

  return problems;
}
