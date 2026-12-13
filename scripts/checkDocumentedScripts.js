/**
 * Documentation/script consistency check (developer script, run by `npm test`
 * and by CI).
 *
 * Why this exists: a `README` instruction can be written in the same commit that
 * adds an npm script, so `main` and the docs agree — but anyone whose checkout
 * predates that commit gets:
 *
 *     npm error Missing script: "check:deps"
 *
 * which reads like a broken project rather than a stale checkout. That exact
 * message reached a user. The root cause is that nothing verified the two stay
 * in step, and nothing told the reader that a missing script means "pull".
 *
 * This check does two things:
 *   1. Every `npm run <script>` the docs and contributing guide tell a developer
 *      to run must exist in `package.json`.
 *   2. Every script in `package.json` must point at a file that exists, so a
 *      rename or a bad merge cannot silently break a documented workflow.
 *
 * Exit codes: 0 = consistent, 1 = a documented command or script target is missing.
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Files whose instructions a developer is expected to follow literally. */
const DOCUMENTED_FILES = ['README.md', 'docs/developer-changelog.md', 'docs/contributing.md'];

/**
 * Scripts that are intentionally documented but may be missing from a *newer*
 * checkout — none right now. Kept as an explicit list so removing one is a
 * deliberate edit rather than an accident.
 */
const ALLOWED_DOCUMENTED_MISSING = new Set();

/** `npm run x` and `npm run x -- --flag` inside backticks or plain prose. */
const DOCUMENTED_COMMAND = /npm run (?!run\b)([a-z][\w:-]*)/gi;

const manifest = JSON.parse(readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'));
const scripts = manifest.scripts || {};

const documentedMissing = [];

for (const relativePath of DOCUMENTED_FILES) {
  const fullPath = path.join(repositoryRoot, relativePath);
  if (!existsSync(fullPath)) continue;
  const text = readFileSync(fullPath, 'utf8');
  for (const match of text.matchAll(DOCUMENTED_COMMAND)) {
    const name = match[1];
    // `npm run` with no argument, or a placeholder like `npm run <script>`.
    if (!name || name === 'script' || name.startsWith('<')) continue;
    if (ALLOWED_DOCUMENTED_MISSING.has(name)) continue;
    if (!(name in scripts) && !documentedMissing.includes(`${relativePath}: npm run ${name}`)) {
      documentedMissing.push(`${relativePath}: npm run ${name}`);
    }
  }
}

/**
 * Find `node <path>` targets inside a script body, ignoring flags and the
 * `&&`-chained second half of a command. Only literal `.js`/`.mjs`/`.cjs`
 * paths are checked; everything else (binaries, package entry points) is
 * resolved by npm at run time.
 *
 * Paths inside `node_modules` are skipped: a dependency's own test file only
 * exists after an install, so checking it reports a missing script on a clean
 * checkout — a false alarm that would train people to ignore this check. A
 * workspace path that really is missing (a renamed script) is still caught.
 */
function missingTargets(scriptBody) {
  const missing = [];
  const segments = String(scriptBody).split(/&&|\|\||;/);
  for (const segment of segments) {
    for (const match of segment.matchAll(/\bnode\s+(?:--[\w-]+\s+)*([\w./-]+\.(?:js|mjs|cjs))/g)) {
      const target = match[1];
      if (target.startsWith('-')) continue;
      if (target.startsWith('node_modules/')) continue;
      if (!existsSync(path.join(repositoryRoot, target))) missing.push(target);
    }
  }
  return missing;
}

const brokenScripts = [];
for (const [name, body] of Object.entries(scripts)) {
  const missing = missingTargets(body);
  if (missing.length) brokenScripts.push(`npm run ${name}: ${missing.join(', ')} not found`);
}

if (documentedMissing.length === 0 && brokenScripts.length === 0) {
  console.log(`Documented commands check passed: ${Object.keys(scripts).length} scripts, ${DOCUMENTED_FILES.length} documents.`);
  process.exitCode = 0;
} else {
  const lines = ['', '  Documented command check failed.', ''];
  if (documentedMissing.length) {
    lines.push('  These commands are documented but do not exist in package.json:');
    for (const entry of documentedMissing) lines.push(`    ${entry}`);
    lines.push('');
    lines.push('  Either add the script or fix the documentation.');
  }
  if (brokenScripts.length) {
    lines.push('  These scripts point at files that do not exist:');
    for (const entry of brokenScripts) lines.push(`    ${entry}`);
  }
  lines.push('');
  console.error(lines.join('\n'));
  process.exitCode = 1;
}
