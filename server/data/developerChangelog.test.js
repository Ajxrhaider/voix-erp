/**
 * developer Changelog (test)
 *
 * Server entry points and SQLite schema/migration definitions.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// Catch malformed or duplicate records before a deployment serves them.
test('the build changelog contains uniquely identified, safe, structured records', () => {
  const entries = JSON.parse(readFileSync(new URL('./developerChangelog.json', import.meta.url), 'utf8'));
  assert.ok(Array.isArray(entries) && entries.length > 0);
  const ids = new Set();
  const prs = new Set();
  for (const entry of entries) {
    assert.match(entry.id, /^[a-z0-9-]+$/);
    assert.ok(!ids.has(entry.id));
    ids.add(entry.id);
    assert.equal(typeof entry.title, 'string');
    assert.ok(entry.title.trim().length > 0 && entry.title.length <= 300);
    assert.ok(['Feature', 'Improvement', 'Fix', 'Upgrade', 'Pull request'].includes(entry.kind));
    assert.ok(entry.mergedAt === null || (typeof entry.mergedAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(entry.mergedAt) && !Number.isNaN(Date.parse(entry.mergedAt))));
    if (entry.summary !== undefined) assert.ok(typeof entry.summary === 'string' && entry.summary.length <= 1000);
    if (entry.pullRequest !== undefined) {
      assert.ok(Number.isSafeInteger(entry.pullRequest) && entry.pullRequest > 0 && !prs.has(entry.pullRequest));
      prs.add(entry.pullRequest);
    }
  }
});
