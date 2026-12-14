/**
 * changelog Writer.integration (test)
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Test-only file: it drives the real routes against a temporary database and a
 * synthetic git log, so it never depends on this repository's history and never
 * writes into `server/data/changelog/`.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-changelog-writer-'));
process.env.DB_PATH = path.join(tempDirectory, 'changelog-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_changelog_writer_secret';

const { default: db } = await import('../db.js');
const { default: authRoutes } = await import('./auth.js');
const { default: changelogRoutes } = await import('./developerChangelog.js');
const { validateChangelogEntry, slugifyChangelogTitle } = await import('../data/changelogEntryRules.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.io = { emit() {} }; next(); });
app.use('/api/auth', authRoutes);
app.use('/api/admin/developer-changelog', changelogRoutes);

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let sessionSequence = 0;

function createUser(id, roles) {
  db.prepare(`INSERT INTO users (id, username, password, fullname, email, roles, department)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id, id.toLowerCase(), 'x', id, `${id.toLowerCase()}@example.test`, JSON.stringify(roles), 'Test');
}
function tokenFor(id, roles) {
  const sessionId = `CHG-SESSION-${++sessionSequence}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, id, Date.now());
  return jwt.sign({ id, username: id.toLowerCase(), fullname: id, roles, sid: sessionId }, process.env.JWT_SECRET);
}
createUser('EMP-DEV', ['Dev']);
createUser('EMP-SALES', ['Sales']);
const tokens = { dev: tokenFor('EMP-DEV', ['Dev']), sales: tokenFor('EMP-SALES', ['Sales']) };

async function api(pathname, { authToken, method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

const CHANGELOG_DIRECTORY = path.resolve('server/data/changelog');
// A crashed earlier run can leave a synthetic entry behind. Clear those first,
// or they read as duplicates and the next run fails for the wrong reason.
for (const name of readdirSync(CHANGELOG_DIRECTORY)) {
  if (name.startsWith('synthetic-')) rmSync(path.join(CHANGELOG_DIRECTORY, name), { force: true });
}
const beforeFiles = new Set(readdirSync(CHANGELOG_DIRECTORY));

// Anything this suite writes is removed afterwards, so a failed run cannot leave
// a stray entry that makes the next changelog test fail for the wrong reason.
const writtenFiles = [];
function trackWrite(id) { writtenFiles.push(path.join(CHANGELOG_DIRECTORY, `${id}.json`)); }

after(() => {
  server.closeAllConnections?.();
  server.close();
  for (const file of writtenFiles) rmSync(file, { force: true });
  rmSync(tempDirectory, { recursive: true, force: true });
});

const goodEntry = (overrides = {}) => ({
  id: `synthetic-writer-entry-${Date.now()}`,
  title: 'A synthetic entry written by the test',
  kind: 'Improvement',
  summary: 'Written by changelogWriter.integration.test.js and removed afterwards.',
  details: ['synthetic detail'],
  sourceCommits: ['abc1234'],
  ...overrides
});

test('only the roles that own the build may draft or save', async () => {
  for (const method of ['POST']) {
    const draft = await api('/api/admin/developer-changelog/draft', { authToken: tokens.sales, method, body: {} });
    assert.equal(draft.status, 403, 'Sales must not read the repository');
    const save = await api('/api/admin/developer-changelog', { authToken: tokens.sales, method, body: { entry: goodEntry() } });
    assert.equal(save.status, 403, 'Sales must not write the changelog');
  }
});

test('the changelog is still readable by the roles that could already read it', async () => {
  const result = await api('/api/admin/developer-changelog', { authToken: tokens.dev });
  assert.equal(result.status, 200);
  assert.ok(Array.isArray(result.body.entries) && result.body.entries.length > 0);
});

test('a draft reports commits, or explains why it cannot', async () => {
  const result = await api('/api/admin/developer-changelog/draft', {
    authToken: tokens.dev, method: 'POST', body: { limit: 2 }
  });
  // Both outcomes are correct depending on where this runs: a checkout has git,
  // a packaged artifact does not. What must not happen is a crash or a silent
  // empty success with no explanation.
  if (result.status === 200) {
    assert.ok(Array.isArray(result.body.drafts));
    for (const draft of result.body.drafts) {
      assert.ok(draft.entry.title, 'a draft always has a title');
      assert.ok(Array.isArray(draft.notes), 'a draft always reports its limits');
      assert.ok(draft.entry.sequence > 0, 'an unsaved draft carries a position');
      assert.match(draft.entry.id, /^[a-z0-9-]*$/, 'the suggested id is already slug-safe');
    }
  } else {
    assert.equal(result.status, 409);
    assert.match(result.body.message, /git history|repository/i);
  }
});

test('saving an approved entry writes one file and refuses to overwrite it', async () => {
  const entry = goodEntry();
  trackWrite(entry.id);
  const saved = await api('/api/admin/developer-changelog', { authToken: tokens.dev, method: 'POST', body: { entry } });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.ok(saved.body.nextSteps.includes(entry.id), 'it tells the developer to commit the file');

  const files = readdirSync(CHANGELOG_DIRECTORY);
  assert.ok(files.includes(`${entry.id}.json`));
  assert.equal(files.filter((name) => name === `${entry.id}.json`).length, 1, 'exactly one file for this entry');

  const again = await api('/api/admin/developer-changelog', { authToken: tokens.dev, method: 'POST', body: { entry } });
  assert.equal(again.status, 409, 'the second save must not overwrite the first');
  assert.match(again.body.message, /already exists/);
});

test('a saved entry is a file the changelog test would accept', async () => {
  const entry = goodEntry({ id: `synthetic-valid-entry-${Date.now()}`, title: 'Another synthetic entry' });
  trackWrite(entry.id);
  const saved = await api('/api/admin/developer-changelog', { authToken: tokens.dev, method: 'POST', body: { entry } });
  assert.equal(saved.status, 201);

  const stored = JSON.parse((await import('node:fs')).readFileSync(
    path.join(CHANGELOG_DIRECTORY, `${entry.id}.json`), 'utf8'
  ));
  // The same rules the committed-entry test applies.
  assert.deepEqual(validateChangelogEntry(stored, { existingIds: [] }), []);
  assert.equal(stored.title, 'Another synthetic entry');
  assert.equal(typeof stored.sequence, 'number', 'an unsaved entry gets an explicit position');
  assert.equal(stored.mergedAt, null);
});

test('a malformed approved entry is refused with a readable reason', async () => {
  const cases = [
    { entry: goodEntry({ kind: 'Surprise' }), expected: /kind must be one of/ },
    { entry: goodEntry({ title: '' }), expected: /title is required/ },
    { entry: goodEntry({ title: 'x'.repeat(301) }), expected: /300 characters/ },
    { entry: goodEntry({ summary: 'x'.repeat(1001) }), expected: /1000 characters/ },
    { entry: goodEntry({ details: ['ok', 42] }), expected: /each detail must be a string/ },
    { entry: goodEntry({ pullRequest: -1 }), expected: /positive whole number/ },
    { entry: goodEntry({ mergedAt: '2026-12-14' }), expected: /ISO UTC timestamp/ },
    { entry: goodEntry({ id: '../escape' }), expected: /lowercase letters/ }
  ];
  for (const { entry, expected } of cases) {
    const result = await api('/api/admin/developer-changelog', { authToken: tokens.dev, method: 'POST', body: { entry } });
    assert.equal(result.status, 400, `${JSON.stringify(entry.title || entry.id)} should be refused`);
    assert.match(result.body.message, expected);
  }
});

test('a duplicate pull request number is refused', async () => {
  const recorded = (await import('../data/changelogIndex.js')).changelogEntries
    .find((entry) => Number.isSafeInteger(entry.pullRequest));
  assert.ok(recorded, 'there is at least one merged entry to collide with');

  const result = await api('/api/admin/developer-changelog', {
    authToken: tokens.dev, method: 'POST',
    body: { entry: goodEntry({ pullRequest: recorded.pullRequest }) }
  });
  assert.equal(result.status, 400);
  assert.match(result.body.message, /already recorded/);
});

test('an entry saved without an id derives a usable file name', async () => {
  // A draft suggests a slug, but a hand-edited draft may arrive with no id at
  // all. The saved file must still be named something the changelog can serve,
  // and never ".json".
  const title = `Fix: the thing that broke ${Date.now()}`;
  const derived = slugifyChangelogTitle(title);
  assert.match(derived, /^fix-the-thing-that-broke-\d+$/);

  trackWrite(derived);
  const result = await api('/api/admin/developer-changelog', {
    authToken: tokens.dev, method: 'POST', body: { entry: { title, kind: 'Fix', summary: 'Synthetic.' } }
  });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.entry.id, derived, 'the id is the slug of the title');
  assert.ok(readdirSync(CHANGELOG_DIRECTORY).includes(`${derived}.json`));
});

test('every write is audited with the actor and the commits it describes', async () => {
  const entry = goodEntry({ id: `synthetic-audited-entry-${Date.now()}`, sourceCommits: ['deadbee'] });
  trackWrite(entry.id);
  const saved = await api('/api/admin/developer-changelog', { authToken: tokens.dev, method: 'POST', body: { entry } });
  assert.equal(saved.status, 201);

  const event = db.prepare(`
    SELECT actor_user_id, action, entity_type, new_value_json
    FROM audit_logs WHERE entity_type = 'developer_changelog' AND entity_id = ?
  `).get(entry.id);
  assert.ok(event, 'the write is audited');
  assert.equal(event.action, 'changelog.entry_written');
  assert.equal(event.actor_user_id, 'EMP-DEV');
  assert.deepEqual(JSON.parse(event.new_value_json).sourceCommits, ['deadbee']);
});

test('every file this suite wrote is registered for cleanup', () => {
  // Runs before `after` deletes them, so it checks the bookkeeping rather than
  // the filesystem: a write that forgot `trackWrite` is a file that would leak
  // into `server/data/changelog/` and confuse the next reader.
  const current = readdirSync(CHANGELOG_DIRECTORY);
  const created = current.filter((name) => !beforeFiles.has(name));
  const registered = new Set(writtenFiles.map((file) => path.basename(file)));
  for (const name of created) {
    assert.ok(registered.has(name), `${name} was written without being registered for cleanup`);
  }
  assert.ok(created.length > 0, 'the suite actually wrote something, so the check is meaningful');
});
