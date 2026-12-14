/**
 * developer Changelog
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 *
 * Reading the changelog is a build artifact; *writing* it is different. The
 * routes below draft an entry from real git history and, on explicit approval,
 * save it as `server/data/changelog/<id>.json`. Two rules hold throughout:
 *
 *   1. A draft is never saved by the request that produced it. `POST /draft`
 *      returns text; `POST /` saves what a person approved, and it re-validates
 *      the approved text because the draft travelled through a browser.
 *   2. Nothing is overwritten. An existing file, an existing id or an already
 *      recorded pull request is refused, and git is the record that a change
 *      happened — this only describes it.
 */
import express from 'express';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { authenticateToken, requireRoles } from './auth.js';
import { changelogEntries as bundledEntries, readChangelogEntries } from '../data/changelogIndex.js';
import { slugifyChangelogTitle, validateChangelogEntry } from '../data/changelogEntryRules.js';
import {
  COMMIT_LIMIT,
  draftEntryFromCommits,
  readRecentCommits,
  repositoryRoot
} from '../services/changelogWriter.js';
import { writeAuditLog } from '../services/auditLog.js';
import { logServerError } from '../utils/safeLogger.js';

const router = express.Router();

// Drafting reads the repository and saving writes to it, so both are limited to
// the roles that own the build.
const CAN_MANAGE_CHANGELOG = ['Admin', 'Dev', 'Management', 'GM'];
const CHANGELOG_DIRECTORY = new URL('../data/changelog/', import.meta.url);

router.get('/', authenticateToken, requireRoles(CAN_MANAGE_CHANGELOG), (_req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  // Read from disk rather than serving the startup snapshot: an entry saved a
  // minute ago must appear without a redeploy, or the person who just wrote it
  // concludes it was lost.
  res.json({ entries: currentEntries() });
});

/**
 * Entries as they are on disk *now*.
 *
 * The exported `entries` is read once at startup, which is right for serving the
 * list and wrong for deciding whether a file already exists: after a save in the
 * same process it still reports the old set, so a duplicate check would miss the
 * file that was just written. Everything below that decides about writing reads
 * fresh.
 */
function currentEntries() {
  try {
    return readChangelogEntries();
  } catch {
    // One malformed file must not take the admin screen down with it.
    return bundledEntries;
  }
}

function existingIds() {
  return readdirSync(CHANGELOG_DIRECTORY)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.replace(/\.json$/, ''));
}

function existingPullRequests() {
  return currentEntries()
    .map((entry) => entry.pullRequest)
    .filter((value) => Number.isSafeInteger(value));
}

function nextSequence() {
  const list = currentEntries();
  const highest = list.reduce((max, entry) => (
    typeof entry.sequence === 'number' ? Math.max(max, entry.sequence) : max
  ), 0);
  // Also above anything already dated, so a new undated draft sorts with recent
  // work rather than behind history.
  return Math.max(highest + 1, list.length + 1);
}

/**
 * Draft entries from recent commits.
 *
 * Preview only. `commits` selects history when the client previews a narrower
 * selection than the default; otherwise the newest commits that do not already
 * appear in the changelog are used, which is what makes "draft what is new"
 * a single click instead of a copy-paste exercise.
 */
router.post('/draft', authenticateToken, requireRoles(CAN_MANAGE_CHANGELOG), async (req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const body = req.body || {};
  const limit = Math.min(Math.max(Number(body.limit) || 1, 1), COMMIT_LIMIT);
  const since = typeof body.since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.since) ? body.since : '';
  const skipRecorded = body.skipRecorded !== false;

  try {
    const history = await readRecentCommits({
      cwd: repositoryRoot(import.meta.url),
      // Read more than asked for: recorded commits are filtered out afterwards,
      // so asking for one draft should not return nothing just because the
      // newest two commits are already in the changelog.
      limit: COMMIT_LIMIT,
      since
    });

    if (history.unavailable) {
      return res.status(409).json({
        message: `${history.unavailable} Drafts can only be written where the repository is present.`,
        commits: []
      });
    }

    const recorded = new Set(currentEntries().flatMap((entry) => entry.sourceCommits || []));
    const candidates = (skipRecorded ? history.commits.filter((commit) => !recorded.has(commit.hash)) : history.commits)
      .slice(0, limit);

    if (!candidates.length) {
      return res.json({
        drafts: [],
        message: skipRecorded
          ? 'Every recent commit is already recorded in the changelog.'
          : 'No commits found in that range.'
      });
    }

    const sequence = nextSequence();
    const drafts = candidates.map((commit, index) => {
      // Commit bodies are not in the numstat pass, so a draft that needs the
      // author's own words re-reads just that commit.
      const result = draftEntryFromCommits([commit], { sequence: sequence + index });
      if (!result) return null;
      const id = slugifyChangelogTitle(result.entry.title);
      return {
        ...result,
        entry: { ...result.entry, id },
        suggestedId: id || `commit-${commit.hash.slice(0, 7)}`,
        alreadyRecorded: !skipRecorded && recorded.has(commit.hash)
      };
    }).filter(Boolean);

    return res.json({ drafts, recordedCount: recorded.size, sequence });
  } catch (error) {
    logServerError('changelog_draft_failed', error, req);
    return next(error);
  }
});

/** Save an approved draft. Never overwrites. */
router.post('/', authenticateToken, requireRoles(CAN_MANAGE_CHANGELOG), (req, res) => {
  const body = req.body || {};
  const submitted = body.entry;
  if (!submitted || typeof submitted !== 'object' || Array.isArray(submitted)) {
    return res.status(400).json({ message: 'An entry to save is required.' });
  }

  // Re-derive the id from the title when the browser sent none, so a draft that
  // was edited by hand still lands on a sensible file name.
  // Trim, never truncate. Cutting a 400-character title to 300 would save an
  // entry whose text ends mid-word while telling the author it was accepted;
  // validation below refuses it instead, with the limit in the message.
  const proposedId = typeof submitted.id === 'string' && submitted.id.trim()
    ? submitted.id.trim()
    : slugifyChangelogTitle(submitted.title);
  const trimmed = (value) => (typeof value === 'string' ? value.trim() : value);

  const entry = {
    id: proposedId,
    title: trimmed(submitted.title),
    kind: submitted.kind,
    // Passed through unchanged, bad values included, so validation can name the
    // problem instead of silently turning a typo into "no merge time yet".
    mergedAt: submitted.mergedAt === undefined ? null : submitted.mergedAt,
    summary: trimmed(submitted.summary),
    details: Array.isArray(submitted.details) ? submitted.details.map((line) => trimmed(line)) : undefined,
    // Same reason: an invalid number is forwarded so it is reported, not dropped.
    ...(submitted.pullRequest === undefined ? {} : { pullRequest: submitted.pullRequest }),
    // A saved draft has no merge time yet, so it needs an explicit position.
    ...(submitted.mergedAt ? {} : { sequence: nextSequence() }),
    ...(submitted.sourceCommits === undefined ? {} : { sourceCommits: submitted.sourceCommits })
  };

  // An id that is already taken is a conflict, not a malformed entry: the
  // browser should say "this exists, open it" rather than "fix your input".
  // Checked before validation so the message is the honest one.
  const takenIds = existingIds();
  if (proposedId && takenIds.includes(entry.id)) {
    return res.status(409).json({
      message: `An entry with id ${entry.id} already exists. Edit it in the repository instead of writing a second one.`
    });
  }

  const problems = validateChangelogEntry(entry, {
    existingIds: takenIds,
    existingPullRequests: existingPullRequests()
  });
  if (problems.length) {
    return res.status(400).json({ message: problems[0], problems });
  }

  const absoluteDirectory = path.resolve(repositoryRoot(import.meta.url), 'server', 'data', 'changelog');
  const filePath = path.join(absoluteDirectory, `${entry.id}.json`);

  // Belt and braces: the id pattern already forbids separators, but a saved file
  // must never be able to land outside the changelog directory.
  if (!filePath.startsWith(absoluteDirectory + path.sep)) {
    return res.status(400).json({ message: 'That id is not a valid file name.' });
  }
  if (existsSync(filePath)) {
    return res.status(409).json({ message: 'An entry with that id already exists. Edit it in the repository instead.' });
  }

  try {
    mkdirSync(absoluteDirectory, { recursive: true });
    writeFileSync(filePath, `${JSON.stringify(entry, null, 2)}\n`, { flag: 'wx' });
  } catch (error) {
    if (String(error?.code) === 'EEXIST') {
      return res.status(409).json({ message: 'An entry with that id already exists.' });
    }
    logServerError('changelog_write_failed', error, req);
    return res.status(500).json({ message: 'The entry could not be saved on disk.' });
  }

  writeAuditLog({
    actorUserId: req.user?.id || null,
    actorLabel: req.user?.fullname || req.user?.username || 'Developer',
    entityType: 'developer_changelog',
    entityId: entry.id,
    action: 'changelog.entry_written',
    newValue: { id: entry.id, kind: entry.kind, sourceCommits: entry.sourceCommits || [] }
  });

  req.io?.emit('erp-data-changed');
  return res.status(201).json({
    message: 'Entry saved. It appears in the changelog after the server reloads the file.',
    entry,
    // Said plainly because it is the one thing a saved file cannot do on its own.
    nextSteps: 'Commit server/data/changelog/' + entry.id + '.json with the change you are describing.'
  });
});

export default router;

/** Exposed for the test; the route module itself has no other reason to know. */
export const __testing = { nextSequence, CHANGELOG_DIRECTORY };
