/**
 * Developer changelog (test)
 *
 * Guards the served records *and* the storage layout.
 *
 * Layout matters as much as content. The changelog used to be a single array
 * file, newest entry first, so every pull request rewrote line 1 of the same
 * file. Any local edit then conflicted on every subsequent pull — the reported
 * symptom was "the .json file is not allowing me to pull the latest version".
 * One file per entry removes the shared line entirely, and the last test here
 * fails if that layout is ever collapsed back into one array file.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { changelogEntries, readChangelogEntries } from './changelogIndex.js';

const DIRECTORY = new URL('./changelog/', import.meta.url);
const LEGACY_ARRAY_FILE = new URL('./developerChangelog.json', import.meta.url);

test('every entry is uniquely identified, safe, and structured', () => {
  const entries = changelogEntries;
  assert.ok(Array.isArray(entries) && entries.length > 0);
  const ids = new Set();
  const prs = new Set();
  for (const entry of entries) {
    assert.match(entry.id, /^[a-z0-9-]+$/);
    assert.ok(!ids.has(entry.id), `duplicate changelog id ${entry.id}`);
    ids.add(entry.id);
    assert.equal(typeof entry.title, 'string');
    assert.ok(entry.title.trim().length > 0 && entry.title.length <= 300);
    assert.ok(['Feature', 'Improvement', 'Fix', 'Upgrade', 'Pull request'].includes(entry.kind));
    assert.ok(
      entry.mergedAt === null
        || (typeof entry.mergedAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(entry.mergedAt) && !Number.isNaN(Date.parse(entry.mergedAt)))
    );
    if (entry.summary !== undefined) assert.ok(typeof entry.summary === 'string' && entry.summary.length <= 1000);
    if (entry.pullRequest !== undefined) {
      assert.ok(Number.isSafeInteger(entry.pullRequest) && entry.pullRequest > 0 && !prs.has(entry.pullRequest));
      prs.add(entry.pullRequest);
    }
  }
});

test('one file per entry, and the file name is the id', () => {
  const files = readdirSync(DIRECTORY).filter((name) => name.endsWith('.json'));
  assert.equal(files.length, changelogEntries.length, 'every file is served and every entry has a file');
  for (const fileName of files) {
    const entry = JSON.parse(readFileSync(new URL(fileName, DIRECTORY), 'utf8'));
    assert.equal(`${entry.id}.json`, fileName, `${fileName} does not match its id`);
  }
});

test('newest first, and ordering does not depend on directory read order', () => {
  const entries = changelogEntries;
  // Reading twice must produce the same order; a nondeterministic changelog is a
  // fresh bug report every reload.
  assert.deepEqual(readChangelogEntries().map((entry) => entry.id), entries.map((entry) => entry.id));

  const dated = entries.filter((entry) => entry.mergedAt);
  for (let index = 1; index < dated.length; index += 1) {
    assert.ok(dated[index - 1].mergedAt >= dated[index].mergedAt, `out of order at ${dated[index].id}`);
  }
  // Undated legacy entries carry a sequence; they must all have one so their
  // position is explicit rather than alphabetical.
  for (const entry of entries.filter((item) => !item.mergedAt)) {
    assert.equal(typeof entry.sequence, 'number', `${entry.id} has neither mergedAt nor sequence`);
  }
});

test('the single-array changelog file is gone, and stays gone', () => {
  // Its only purpose was to be one line that every PR rewrote. Reintroducing it
  // reintroduces the pull conflict, so this fails loudly rather than politely.
  assert.equal(existsSync(LEGACY_ARRAY_FILE), false, 'server/data/developerChangelog.json must not exist; entries live in server/data/changelog/<id>.json');
});
