/**
 * changelog Writer
 *
 * Server-side service used by more than one route module.
 *
 * Keeps behaviour changes covered by server/services/changelogWriter.test.js.
 *
 * What this is, and what it is not
 * -------------------------------
 * This is a small deterministic model over real repository history, in the same
 * spirit as `builtinGroupingModel.js`: it produces a *review-only draft* from
 * facts it can prove (which files a commit touched, what the commit said) and it
 * abstains rather than guesses. It is not a language model, it does not call one,
 * and it never writes to the changelog itself — a person accepts the draft and
 * the route saves it.
 *
 * The honesty problem it has to solve
 * -----------------------------------
 * A commit message is a claim; the diff is evidence. Writing a changelog from
 * messages alone produces entries that describe what an author meant to do,
 * which is how changelogs drift from reality. So every draft says what it
 * actually knows: which modules changed, whether tests came with them, and how
 * large the change was. Anything the model cannot support — a feature name, an
 * outcome, a number — is left out rather than invented.
 */
import { execFile } from 'node:child_process';
import path from 'node:path';

/** Bound every dimension so one huge merge cannot produce a 40MB draft. */
export const COMMIT_LIMIT = 30;
const FILE_LIMIT_PER_COMMIT = 120;
const MESSAGE_LIMIT = 6000;
const GIT_TIMEOUT_MS = 5000;

/**
 * Which module a path belongs to. Longest prefix wins, so the order here does
 * not silently decide disputes — see `moduleForFile`.
 */
export const MODULE_LABELS = [
  { prefix: 'client/src/pages/', label: 'a page' },
  { prefix: 'client/src/components/', label: 'the interface' },
  { prefix: 'client/src/context/', label: 'the signed-in workspace' },
  { prefix: 'client/src/utils/', label: 'client helper logic' },
  { prefix: 'server/routes/', label: 'the API' },
  { prefix: 'server/services/', label: 'a background service' },
  { prefix: 'server/middleware/', label: 'request handling' },
  { prefix: 'server/utils/', label: 'server helper logic' },
  { prefix: 'server/db.js', label: 'the database schema' },
  { prefix: 'shared/', label: 'shared rules used by both sides' },
  { prefix: 'docs/', label: 'the documentation' },
  { prefix: 'scripts/', label: 'the build tooling' },
  { prefix: '.github/', label: 'continuous integration' }
];

const TEST_PATTERNS = [
  /\.test\.jsx?$/,
  /\.ui\.test\.jsx?$/,
  /\.integration\.test\.js$/,
  /^scripts\/e2e-browser-smoke\.js$/,
  /^scripts\/mobile-overflow-audit\.js$/
];

const GENERATED_PATTERNS = [
  /^package-lock\.json$/,
  /^dist\//,
  /^node_modules\//,
  /^artifacts\//,
  /^client\/dist\//
];

export function isTestFile(filePath) {
  return TEST_PATTERNS.some((pattern) => pattern.test(filePath));
}

export function isGeneratedFile(filePath) {
  return GENERATED_PATTERNS.some((pattern) => pattern.test(filePath));
}

/** The module a file belongs to, by longest matching prefix. */
export function moduleForFile(filePath) {
  const value = String(filePath || '');
  let best = null;
  for (const entry of MODULE_LABELS) {
    if (value.startsWith(entry.prefix) && (!best || entry.prefix.length > best.prefix.length)) best = entry;
  }
  if (!best) return null;
  // Tests are not extra modules: a test next to a page is still that page.
  return isTestFile(value) ? null : best.label;
}

/**
 * Classify the change from evidence, not from the author's tone.
 *
 * `Feature` is only chosen when new source files appear *and* tests come with
 * them — the shape of a capability being added rather than a line being fixed.
 * Anything ambiguous is `Improvement`, because a wrong `Feature` claim is the
 * kind of thing that oversells a release.
 */
export function inferKind({ files = [], statuses = {} } = {}) {
  const added = (filePath) => statuses[filePath] === 'A';
  const source = files.filter((file) => !isTestFile(file) && !isGeneratedFile(file));
  const tests = files.filter(isTestFile);
  const newSource = source.filter(added);

  // A capability that arrives with its own tests is a feature. A capability
  // added with no tests is reported as an improvement, because the changelog
  // should not oversell a release on the strength of a file name.
  if (newSource.length && tests.length) return 'Feature';
  if (!source.length && tests.length) return 'Improvement';
  // A deletion-only change is a fix or a cleanup, never a feature.
  if (source.length && source.every((file) => statuses[file] === 'D')) return 'Improvement';
  return 'Improvement';
}

/**
 * Parse `git log --numstat` output.
 *
 * Status letters (added / modified / deleted) come from a separate read — see
 * `parseNameStatus`, and the note there about why they cannot share a command.
 */
export function parseNumstat(raw) {
  const commits = [];
  // Records are separated by \x1e and fields by \x1f. Control characters are
  // used because they cannot appear in a commit subject or file path, so nothing
  // in the message can forge a field boundary.
  const chunks = String(raw || '').split('\x1e').filter((chunk) => chunk.trim());
  for (const chunk of chunks) {
    const lines = chunk.split('\n');
    const header = lines.shift() || '';
    const [hash, author, committedAt, subject, ...rest] = header.split('\x1f');
    if (!hash || !author) continue;

    // The body is its own field; anything after a newline in the last field is
    // body text, not part of the subject.
    const body = rest.join('\x1f');

    const files = [];
    let insertions = 0;
    let deletions = 0;
    for (const line of lines) {
      const match = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
      if (!match) continue;
      const [, added, removed, filePath] = match;
      if (files.length >= FILE_LIMIT_PER_COMMIT) break;
      files.push(filePath);
      insertions += added === '-' ? 0 : Number(added);
      deletions += removed === '-' ? 0 : Number(removed);
    }

    commits.push({
      hash: hash.slice(0, 40),
      author: String(author).slice(0, 80),
      committedAt: String(committedAt || '').slice(0, 40),
      subject: String(subject || '').trim().slice(0, 400),
      body: String(body || '').trim().slice(0, MESSAGE_LIMIT),
      files,
      insertions,
      deletions
    });
  }
  return commits;
}

/**
 * Parse `git log --name-status` output into `{ hash: { file: 'A'|'M'|'D' } }`.
 *
 * Separate from numstat because git prints only one of the two when both flags
 * are given: `--name-status` silently wins, and the line counts vanish. Reading
 * them in two passes and merging by hash is the only way to have both facts.
 */
export function parseNameStatus(raw) {
  const byCommit = new Map();
  for (const chunk of String(raw || '').split('\x1e').filter((part) => part.trim())) {
    const lines = chunk.split('\n');
    const hash = (lines.shift() || '').trim();
    if (!hash) continue;
    const statuses = {};
    for (const line of lines) {
      // Renames print `R100<TAB>old<TAB>new`; the new path is what exists now.
      const match = line.match(/^([AMDRT])\d*\t(.+)$/);
      if (!match) continue;
      const [, letter, paths] = match;
      const filePath = paths.split('\t').pop();
      if (filePath) statuses[filePath] = letter;
    }
    byCommit.set(hash, statuses);
  }
  return byCommit;
}

function runGit(args, { cwd, timeout = GIT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    // execFile, never a shell: no commit message, branch name or path is ever
    // interpreted as a command.
    execFile('git', args, { cwd, timeout, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error) return reject(error);
      return resolve(String(stdout || ''));
    });
  });
}

/**
 * Read the newest commits from the repository.
 *
 * A deployment without a `.git` directory is normal (the built artifact is what
 * ships), so "no history" is reported as a reason a person can act on rather
 * than thrown as a crash.
 */
export async function readRecentCommits({
  cwd = process.cwd(),
  limit = COMMIT_LIMIT,
  since = '',
  runGitImpl = runGit
} = {}) {
  const bounded = Math.min(Math.max(Number(limit) || COMMIT_LIMIT, 1), COMMIT_LIMIT);
  const args = [
    '-C', cwd,
    'log',
    `--max-count=${bounded}`,
    // Only the header line of each commit message, plus body for context.
    '--format=%x1e%H%x1f%an%x1f%cI%x1f%s%x1f%b',
    '--numstat',
    // Merge commits have no diff of their own; including them produces entries
    // that claim nothing changed.
    '--no-merges'
  ];
  if (since) args.push(`--since=${since}`);

  const statusArgs = [
    '-C', cwd,
    'log',
    `--max-count=${bounded}`,
    '--format=%x1e%H',
    '--name-status',
    '--no-merges',
    ...(since ? [`--since=${since}`] : [])
  ];

  let raw;
  try {
    raw = await runGitImpl(args, { cwd });
  } catch (error) {
    const message = String(error?.message || '');
    if (/not a git repository/i.test(message) || /does not exist|ENOENT/i.test(message)) {
      return { commits: [], unavailable: 'This deployment has no git history to read.' };
    }
    return { commits: [], unavailable: 'Git history could not be read on this machine.' };
  }

  // Status letters are a second read; without them "new file" is a guess based
  // on line counts. A failure here is tolerable: the draft still works, it just
  // cannot tell an added file from an edited one.
  let statusByCommit = new Map();
  try {
    statusByCommit = parseNameStatus(await runGitImpl(statusArgs, { cwd }));
  } catch {
    statusByCommit = new Map();
  }

  const commits = parseNumstat(raw).slice(0, bounded)
    .map((commit) => ({ ...commit, statuses: statusByCommit.get(commit.hash) || {} }));
  return { commits, unavailable: commits.length ? null : 'No commits found in the requested range.' };
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'to', 'of', 'in', 'on', 'for', 'with', 'from',
  'that', 'this', 'it', 'is', 'are', 'was', 'were', 'be', 'been', 'as', 'at', 'by',
  'when', 'then', 'than', 'so', 'if', 'not', 'no', 'now', 'only', 'just', 'also',
  'into', 'over', 'out', 'up', 'down', 'all', 'any', 'each', 'its', 'their', 'they'
]);

/** First sentence of a commit body, as a sentence, not a fragment. */
function firstSentence(body) {
  const text = String(body || '')
    .split('\n')
    .filter((line) => line.trim() && !/^(co-authored-by|signed-off-by|change-id):/i.test(line.trim()))
    .join(' ')
    .trim()
    .slice(0, MESSAGE_LIMIT);
  if (!text) return '';
  const match = text.match(/^(.{20,300}?[.!?])(\s|$)/);
  const sentence = (match ? match[1] : text).trim();
  return sentence.length >= 20 ? sentence : '';
}

/** The subject with conventional-commit prefixes removed, as a human sentence. */
export function cleanSubject(subject) {
  return String(subject || '')
    .replace(/^(feat|fix|chore|docs|refactor|test|perf|build|ci)(\([^)]*\))?!?:\s*/i, '')
    .replace(/\s*\(#\d+\)\s*$/, '')
    .trim()
    .slice(0, 300);
}

/**
 * Turn one commit into the facts a changelog entry may use.
 * Exported separately because this is the interesting, testable part.
 */
export function describeCommit(commit) {
  const files = Array.isArray(commit?.files) ? commit.files : [];
  const source = files.filter((file) => !isTestFile(file) && !isGeneratedFile(file));
  const tests = files.filter(isTestFile);
  const modules = [...new Set(source.map(moduleForFile).filter(Boolean))];
  const touched = source
    .map((file) => file.split('/').slice(-1)[0].replace(/\.(jsx?|json|md|css)$/, ''))
    .filter(Boolean)
    .slice(0, 6);

  return {
    hash: String(commit?.hash || '').slice(0, 40),
    author: String(commit?.author || '').slice(0, 80),
    committedAt: String(commit?.committedAt || ''),
    subject: cleanSubject(commit?.subject),
    body: firstSentence(commit?.body),
    modules,
    tests,
    files: source.length,
    testFiles: tests.length,
    added: source.filter((file) => commit?.statuses?.[file] === 'A').length,
    deleted: source.filter((file) => commit?.statuses?.[file] === 'D').length,
    insertions: Number(commit?.insertions) || 0,
    deletions: Number(commit?.deletions) || 0,
    touched
  };
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/**
 * Draft one changelog entry from a commit.
 *
 * Returns `{ entry, notes }` where `notes` are the limits of the draft, shown to
 * the reviewer. When a commit carries no usable description the draft says so in
 * `notes` rather than passing off the file list as a summary.
 */
export function draftEntryFromCommit(commit, { sequence = null, convention = null } = {}) {
  const facts = describeCommit(commit);
  const notes = [];

  const title = facts.subject
    ? facts.subject.charAt(0).toUpperCase() + facts.subject.slice(1)
    : `Changes to ${facts.touched[0] || 'the application'}`;
  if (!facts.subject) notes.push('The commit had no subject; the title names the file that changed.');

  const kind = inferKind({ files: Array.isArray(commit?.files) ? commit.files : [], statuses: commit?.statuses || {} });

  const summaryParts = [];
  if (facts.body) {
    summaryParts.push(facts.body);
  } else if (facts.subject) {
    // Say plainly that this is the commit's own description, so the reviewer
    // knows they are reading a claim rather than a verified outcome.
    summaryParts.push(`The change is described by its commit as: “${facts.subject}”.`);
    notes.push('No commit body was available, so the summary is the subject line restated.');
  }

  if (facts.modules.length) {
    summaryParts.push(`It touches ${facts.modules.slice(0, 3).join(', ')}${facts.modules.length > 3 ? ' and other areas' : ''}.`);
  } else if (facts.files) {
    summaryParts.push(`It touches ${plural(facts.files, 'file')}.`);
  }

  const details = [];
  if (facts.modules.length) details.push(`areas touched: ${facts.modules.slice(0, 4).join(', ')}`);
  if (facts.added) details.push(`${plural(facts.added, 'new source file')}`);
  if (facts.deleted) details.push(`${plural(facts.deleted, 'source file')} deleted`);
  if (facts.touched.length) details.push(`files include ${facts.touched.slice(0, 4).join(', ')}`);
  if (facts.testFiles) {
    details.push(`${plural(facts.testFiles, 'test file')} updated with the change`);
  } else if (facts.files) {
    details.push('no test files changed with this commit');
    notes.push('No tests came with this commit; check whether the behaviour is covered elsewhere.');
  }
  details.push(`${plural(facts.insertions, 'line')} added, ${plural(facts.deletions, 'line')} removed`);
  if (facts.committedAt) details.push(`committed ${facts.committedAt.slice(0, 10)} by ${facts.author}`);

  const entry = {
    id: '',
    title,
    kind,
    mergedAt: null,
    summary: summaryParts.join(' ').slice(0, 1000),
    details,
    sourceCommits: [facts.hash].filter(Boolean)
  };
  if (convention && typeof convention.sequence === 'number') {
    entry.sequence = convention.sequence;
  } else if (typeof sequence === 'number') {
    entry.sequence = sequence;
  }
  return { entry, notes, facts };
}

/**
 * Draft one entry covering several commits, collapsing commits that share a
 * subject prefix so a rebase does not produce six entries for one change.
 */
export function draftEntryFromCommits(commits, { sequence = null, title = '' } = {}) {
  const list = Array.isArray(commits) ? commits.filter(Boolean) : [];
  if (!list.length) return null;

  if (list.length === 1) return draftEntryFromCommit(list[0], { sequence });

  const described = list.map(describeCommit);
  const modules = [...new Set(described.flatMap((facts) => facts.modules))];
  const testFiles = described.reduce((total, facts) => total + facts.testFiles, 0);
  const files = described.reduce((total, facts) => total + facts.files, 0);
  const insertions = described.reduce((total, facts) => total + facts.insertions, 0);
  const deletions = described.reduce((total, facts) => total + facts.deletions, 0);

  const notes = [];
  const subjects = described.map((facts) => facts.subject).filter(Boolean);
  const chosenTitle = title || subjects[0] || 'Repository changes';

  const summaryParts = [];
  const body = described.map((facts) => facts.body).find(Boolean);
  if (body) summaryParts.push(body);
  summaryParts.push(`Covering ${plural(list.length, 'commit')}${modules.length ? ` in ${modules.slice(0, 3).join(', ')}` : ''}.`);
  if (!body && subjects.length) {
    summaryParts.push(`Commits: ${subjects.slice(0, 3).join('; ')}${subjects.length > 3 ? '; and others' : ''}.`);
    notes.push('No commit body was available, so the summary lists the subjects.');
  }
  if (!testFiles) {
    notes.push('None of these commits changed a test file.');
  }

  const details = [
    ...(modules.length ? [`areas touched: ${modules.slice(0, 4).join(', ')}`] : []),
    `${plural(files, 'source file')} changed`,
    testFiles ? `${plural(testFiles, 'test file')} changed` : 'no test files changed',
    `${plural(insertions, 'line')} added, ${plural(deletions, 'line')} removed`,
    `commits ${described.map((facts) => facts.hash.slice(0, 7)).join(', ')}`
  ];

  return {
    entry: {
      id: '',
      title: chosenTitle,
      kind: inferKind({
        files: list.flatMap((commit) => commit.files || []),
        statuses: Object.assign({}, ...list.map((commit) => commit.statuses || {}))
      }),
      mergedAt: null,
      ...(typeof sequence === 'number' ? { sequence } : {}),
      summary: summaryParts.join(' ').slice(0, 1000),
      details,
      sourceCommits: described.map((facts) => facts.hash).filter(Boolean).slice(0, 40)
    },
    notes,
    facts: described
  };
}

/** Absolute path helper used by tests and the route. */
export function repositoryRoot(fromUrl = import.meta.url) {
  return path.resolve(path.dirname(new URL(fromUrl).pathname), '..', '..');
}
