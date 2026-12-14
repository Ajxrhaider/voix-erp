/**
 * changelog Writer (test)
 *
 * Server-side service used by more than one route module.
 *
 * Test-only file: it feeds the parser synthetic git output, so it must never
 * depend on this repository's own history — a test that passes or fails
 * depending on when it runs is not a test.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cleanSubject,
  describeCommit,
  draftEntryFromCommit,
  draftEntryFromCommits,
  inferKind,
  isGeneratedFile,
  isTestFile,
  moduleForFile,
  parseNameStatus,
  parseNumstat,
  readRecentCommits
} from './changelogWriter.js';

const HEADER = '\x1e';
const FIELD = '\x1f';

const commit = ({ hash = 'abc1234def', author = 'A Dev', at = '2026-12-14T09:13:33+01:00',
  subject = 'Fix the thing', body = '', files = {}, added = [], modified = {} } = {}) => ({
  hash,
  author,
  committedAt: at,
  subject,
  body,
  files: [...added, ...Object.keys(modified)],
  statuses: Object.fromEntries([
    ...added.map((file) => [file, 'A']),
    ...(Object.keys(modified).length ? Object.keys(modified).map((file) => [file, 'M']) : [])
  ]),
  insertions: Object.values(modified).reduce((total, count) => total + count, 0) + added.length * 20,
  deletions: 0
});

test('a numstat record splits into header, files and line counts', () => {
  const raw = [
    `${HEADER}aaa111${FIELD}Ada${FIELD}2026-12-14T09:13:33+01:00${FIELD}Add grouping${FIELD}Because grouping was manual.`,
    '12\t3\tserver/services/grouping.js',
    '-\t-\tartifacts/pack.zip',
    '',
    `${HEADER}bbb222${FIELD}Bayo${FIELD}2026-12-13T08:00:00+01:00${FIELD}Fix totals${FIELD}`,
    '4\t0\tclient/src/pages/Accounting.jsx'
  ].join('\n');

  const [first, second] = parseNumstat(raw);
  assert.equal(first.hash, 'aaa111');
  assert.equal(first.subject, 'Add grouping');
  assert.equal(first.body, 'Because grouping was manual.');
  assert.deepEqual(first.files, ['server/services/grouping.js', 'artifacts/pack.zip']);
  // A binary file reports `-` and must not become NaN in a line total.
  assert.equal(first.insertions, 12);
  assert.equal(first.deletions, 3);
  assert.deepEqual(Number.isFinite(second.insertions), true);
});

test('a commit body never leaks into the subject', () => {
  // This is the bug the first version shipped: `%b` after `%s` with a multi-line
  // body pushed the body into the subject field.
  const raw = `${HEADER}ccc333${FIELD}Ada${FIELD}2026-12-14T09:13:33+01:00${FIELD}Record metadata${FIELD}Co-authored-by: someone\nSecond body line`;
  const [parsed] = parseNumstat(raw);
  assert.equal(parsed.subject, 'Record metadata');
  assert.match(parsed.body, /Co-authored-by/);
});

test('name status letters are read per commit, renames resolve to the new path', () => {
  const raw = [
    `${HEADER}aaa111`,
    'A\tclient/src/pages/New.jsx',
    'M\tserver/db.js',
    'R100\told/path.js\tnew/path.js',
    `${HEADER}bbb222`,
    'D\tserver/legacy.js'
  ].join('\n');
  const byCommit = parseNameStatus(raw);
  assert.equal(byCommit.get('aaa111')['client/src/pages/New.jsx'], 'A');
  assert.equal(byCommit.get('aaa111')['server/db.js'], 'M');
  assert.equal(byCommit.get('aaa111')['new/path.js'], 'R');
  assert.equal(byCommit.get('bbb222')['server/legacy.js'], 'D');
});

test('modules are named from paths, and a test file is not its own module', () => {
  assert.equal(moduleForFile('server/routes/accounting.js'), 'the API');
  assert.equal(moduleForFile('client/src/pages/Accounting.jsx'), 'a page');
  assert.equal(moduleForFile('shared/moduleAccess.js'), 'shared rules used by both sides');
  assert.equal(moduleForFile('server/db.js'), 'the database schema');
  assert.equal(moduleForFile('server/routes/accounting.test.js'), null);
  assert.equal(moduleForFile('README.md'), null);
});

test('tests and generated files are recognised so they never inflate a change', () => {
  assert.equal(isTestFile('server/utils/dataMigration.test.js'), true);
  assert.equal(isTestFile('client/src/pages/Accounting.ui.test.jsx'), true);
  assert.equal(isTestFile('scripts/e2e-browser-smoke.js'), true);
  assert.equal(isTestFile('server/routes/accounting.js'), false);
  assert.equal(isGeneratedFile('package-lock.json'), true);
  assert.equal(isGeneratedFile('artifacts/pack.zip'), true);
  assert.equal(isGeneratedFile('client/src/App.jsx'), false);
});

test('kind is inferred from evidence, and a page with tests is the only feature claim', () => {
  assert.equal(inferKind({ files: ['client/src/pages/Nine.jsx', 'client/src/pages/Nine.ui.test.jsx'], statuses: { 'client/src/pages/Nine.jsx': 'A' } }), 'Feature');
  // Added page, no tests: not sold as a feature.
  assert.equal(inferKind({ files: ['client/src/pages/Nine.jsx'], statuses: { 'client/src/pages/Nine.jsx': 'A' } }), 'Improvement');
  assert.equal(inferKind({ files: ['server/db.js'], statuses: { 'server/db.js': 'M' } }), 'Improvement');
  assert.equal(inferKind({ files: ['server/legacy.js'], statuses: { 'server/legacy.js': 'D' } }), 'Improvement');
});

test('a conventional-commit prefix and PR suffix are stripped from the subject', () => {
  assert.equal(cleanSubject('feat(api): Add page grants (#126)'), 'Add page grants');
  assert.equal(cleanSubject('fix!: Correct the totals (#9)'), 'Correct the totals');
  assert.equal(cleanSubject('Plain subject'), 'Plain subject');
});

test('a commit with no body is described as restating its subject, and says so', () => {
  const result = draftEntryFromCommit(commit({
    subject: 'Correct the ledger total',
    modified: { 'server/routes/accounting.js': 20 }
  }), { sequence: 143 });

  assert.equal(result.entry.title, 'Correct the ledger total');
  assert.match(result.entry.summary, /described by its commit as/);
  assert.ok(result.notes.some((note) => /No commit body/.test(note)), 'the draft admits it had no body');
  assert.deepEqual(result.entry.sourceCommits, ['abc1234def']);
  assert.equal(result.entry.sequence, 143);
  // It describes what it can prove.
  assert.ok(result.entry.details.includes('20 lines added, 0 lines removed'));
});

test('a commit with no tests says so instead of implying coverage', () => {
  const result = draftEntryFromCommit(commit({ modified: { 'server/services/thing.js': 30 } }));
  assert.ok(result.notes.some((note) => /No tests came with this commit/.test(note)));
  assert.ok(result.entry.details.includes('no test files changed with this commit'));
});

test('a body sentence becomes the summary when there is one', () => {
  const result = draftEntryFromCommit(commit({
    subject: 'Add page grants',
    body: 'Pages were reachable only by role, and widening that meant handing over the whole role.\n\nA longer second paragraph that should not be used.',
    added: ['client/src/pages/Grants.jsx'],
    modified: { 'shared/moduleAccess.js': 40, 'shared/moduleAccess.test.js': 12, 'client/src/pages/Grants.ui.test.jsx': 8 }
  }));
  assert.match(result.entry.summary, /widen.*whole role/);
  assert.ok(!/second paragraph/.test(result.entry.summary), 'only the first sentence is used');
  assert.equal(result.entry.kind, 'Feature');
});

test('several commits collapse into one entry with every hash recorded', () => {
  const result = draftEntryFromCommits([
    commit({ hash: 'aaa', subject: 'Part one', modified: { 'server/db.js': 5 } }),
    commit({ hash: 'bbb', subject: 'Part two', modified: { 'server/routes/auth.js': 7 } })
  ], { sequence: 144, title: 'One change in two commits' });

  assert.equal(result.entry.title, 'One change in two commits');
  assert.deepEqual(result.entry.sourceCommits, ['aaa', 'bbb']);
  assert.ok(result.entry.details.some((line) => /commits aaa, bbb/.test(line)));
  assert.equal(result.entry.sequence, 144);
});

test('an empty selection drafts nothing rather than an empty entry', () => {
  assert.equal(draftEntryFromCommits([]), null);
  assert.equal(draftEntryFromCommits(null), null);
});

test('describeCommit reports counts a reviewer can check', () => {
  const facts = describeCommit(commit({
    added: ['client/src/pages/Extra.jsx'],
    modified: { 'client/src/pages/Extra.ui.test.jsx': 10, 'package-lock.json': 500 }
  }));
  assert.equal(facts.files, 1, 'the lockfile and the test are not source files');
  assert.equal(facts.testFiles, 1);
  assert.equal(facts.added, 1);
  assert.deepEqual(facts.modules, ['a page']);
});

test('a deployment without git reports a reason instead of throwing', async () => {
  const notARepo = async () => { throw new Error('fatal: not a git repository (or any of the parent directories)'); };
  const result = await readRecentCommits({ runGitImpl: notARepo });
  assert.deepEqual(result.commits, []);
  assert.match(result.unavailable, /no git history/);

  const missing = async () => { throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }); };
  assert.match((await readRecentCommits({ runGitImpl: missing })).unavailable, /no git history/);

  const broken = async () => { throw new Error('fatal: bad object'); };
  assert.match((await readRecentCommits({ runGitImpl: broken })).unavailable, /could not be read/);
});

test('the commit limit is bounded so one request cannot read unlimited history', async () => {
  const calls = [];
  const spy = async (args) => { calls.push(args); return ''; };
  const result = await readRecentCommits({ runGitImpl: spy, limit: 5000 });
  assert.deepEqual(result.commits, []);
  assert.ok(calls.every((args) => args.some((arg) => /^--max-count=30$/.test(arg))), 'clamped to COMMIT_LIMIT');
});

test('git is never invoked through a shell', async () => {
  // A commit message or branch name must not be able to reach a shell. The
  // service uses execFile with an argument array; this asserts the arguments are
  // passed as separate values rather than one interpolated string.
  const calls = [];
  const spy = async (args) => { calls.push(args); return ''; };
  await readRecentCommits({ runGitImpl: spy, since: '2026-01-01' });
  assert.ok(Array.isArray(calls[0]));
  assert.ok(calls[0].includes('--since=2026-01-01'));
  assert.ok(calls[0].includes('--no-merges'), 'a merge commit has no diff and would draft nothing');
});
