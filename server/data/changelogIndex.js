/**
 * Developer changelog store.
 *
 * Why one file per entry instead of one array file:
 *
 * The changelog used to live in a single `server/data/developerChangelog.json`
 * holding an array, newest first. Every pull request added its entry at the top
 * of that array, which means **every PR rewrote line 1 of the same file**. Two
 * consequences, both of which bit us in practice:
 *
 *   1. Any local edit to that file — a leftover from a previous merge, an editor
 *      that reformats on save, a hand-fix during a conflict — made `git pull`
 *      fail on the same first 30 lines, on every subsequent pull, forever. The
 *      reported symptom was "the .json file is not allowing me to pull".
 *   2. Every pair of concurrent PRs conflicted in that file even when they had
 *      nothing to do with each other.
 *
 * One entry per file under `server/data/changelog/` makes a conflict impossible
 * by construction: two PRs add two different files, and git merges additions.
 *
 * Ordering is explicit. New entries carry an ISO `mergedAt`; a few early entries
 * predate that and carry a monotonically increasing `sequence` instead, because
 * renumbering history to invent timestamps would be dishonest.
 */
import { readdirSync, readFileSync } from 'node:fs';

const DIRECTORY_URL = new URL('./changelog/', import.meta.url);

const KIND_ORDER = ['Feature', 'Improvement', 'Fix', 'Upgrade', 'Pull request'];

function parseEntry(text, fileName) {
  try {
    return JSON.parse(text);
  } catch (error) {
    // A malformed entry must not take the whole admin screen down; name the
    // file so the fix is obvious.
    throw new Error(`Changelog entry ${fileName} is not valid JSON: ${error.message}`);
  }
}

/**
 * Sort key, as `[group, value]` compared descending.
 *
 * `group` 1 = has a merge time, `group` 0 = predates merge times. Merged entries
 * always sort above undated ones, because the undated ones are the oldest work in
 * the repository. Within the undated group `sequence` decides, so the 48 entries
 * that predate timestamps keep the order they were published in.
 *
 * A brand-new entry is written with `mergedAt: null` and the highest sequence, so
 * it leads the undated group until its merge time is recorded; then it moves to
 * the top of the dated group. Either way the position is explicit, never a
 * side-effect of how the filesystem lists files.
 */
function sortKey(entry) {
  if (entry.mergedAt) return `1:${entry.mergedAt}`;
  if (typeof entry.sequence === 'number') return `0:${String(entry.sequence).padStart(6, '0')}`;
  return '0:'; // No metadata at all: last, rather than crashing.
}

/** Read every entry from disk. Cheap: 137 small files, read once at startup. */
export function readChangelogEntries() {
  const files = readdirSync(DIRECTORY_URL).filter((name) => name.endsWith('.json'));
  const entries = files.map((fileName) => parseEntry(readFileSync(new URL(fileName, DIRECTORY_URL), 'utf8'), fileName));
  return entries.sort((a, b) => {
    const left = sortKey(a);
    const right = sortKey(b);
    if (left === right) return String(a.id).localeCompare(String(b.id));
    return left < right ? 1 : -1;
  });
}

/** Convenience for callers that only need the list once. */
export const changelogEntries = readChangelogEntries();

export { KIND_ORDER };
