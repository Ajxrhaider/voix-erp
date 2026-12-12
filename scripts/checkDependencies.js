/**
 * Dependency preflight (developer script).
 *
 * Run automatically before `npm run dev`, `npm run client` and `npm run build`.
 *
 * Why this exists: `node_modules` is gitignored, so pulling a commit that bumps
 * Vite or Tailwind leaves an older tree on disk. The symptom is bizarre and
 * misleading — the dev server reports the *old* version ("VITE v6.4.6 ready")
 * and then fails on a package the new commit added:
 *
 *   Cannot find package '@tailwindcss/postcss' imported from client/postcss.config.js
 *
 * which reads like a bug in the project rather than "you did not run npm
 * install". This check compares what is installed against what `package.json`
 * declares and says exactly what to run.
 *
 * It only checks the packages whose mismatch produces a confusing failure:
 * build-time tooling (Vite, Tailwind, PostCSS) and the native SQLite binding,
 * whose ABI breakage is the other common stale-install symptom.
 *
 * Run as `node scripts/checkDependencies.js --install` (or `npm run check:deps --
 * --install`) and it repairs a stale tree instead of only describing it.
 *
 * Exit codes: 0 = fine, 1 = missing or mismatched (both block the command).
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Packages that break confusingly when the installed version is not the declared one. */
const CRITICAL = [
  'vite',
  'tailwindcss',
  '@tailwindcss/postcss',
  'autoprefixer',
  'postcss',
  'better-sqlite3'
];

function declaredRange(manifest, name) {
  return manifest.dependencies?.[name] || manifest.devDependencies?.[name] || null;
}

/**
 * Parse the leading version out of `^4.3.5`, `~1.2.3`, `>=8 <9` or a bare pin.
 * Returns `{ major, minor, patch }` or null when the range is not understood.
 */
export function parseVersion(text) {
  const match = String(text || '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function installedVersion(name) {
  const manifestPath = path.join(repositoryRoot, 'node_modules', ...name.split('/'), 'package.json');
  if (!existsSync(manifestPath)) return null;
  try {
    return JSON.parse(readFileSync(manifestPath, 'utf8')).version || null;
  } catch {
    return null;
  }
}

/**
 * Whether an installed version satisfies a caret/tilde/plain range.
 *
 * Deliberately simple rather than a full semver implementation: every dependency
 * in this project uses `^x.y.z`, and the only question worth answering is
 * "is the installed major (or major.minor) what package.json asks for?".
 */
export function satisfies(installed, range) {
  const want = parseVersion(range);
  const have = parseVersion(installed);
  if (!want || !have) return true; // Unknown syntax: do not block on it.
  if (String(range).startsWith('^')) {
    // For 1.x and above a caret floats the minor. For 0.x semver pins the minor,
    // because everything before 1.0 may break: ^0.3.5 is >=0.3.5 <0.4.0.
    if (want.major === 0) return have.major === 0 && have.minor === want.minor && have.patch >= want.patch;
    return have.major === want.major;
  }
  if (String(range).startsWith('~')) return have.major === want.major && have.minor === want.minor;
  return have.major === want.major && have.minor === want.minor && have.patch === want.patch;
}

/**
 * Run `npm install` in place. Used by `--install` and by the guarded
 * `postinstall` hook.
 *
 * `VOIX_DEPS_CHECKED` stops the recursion: `npm install` fires `postinstall`,
 * which would re-run this check, which would install again. One pass is enough —
 * if the install did not fix the tree, more installs will not either, and the
 * user gets the message instead of a loop.
 */
function runInstall() {
  if (process.env.VOIX_DEPS_CHECKED === '1') return false;
  console.log('  Installing dependencies…');
  const result = spawnSync('npm', ['install'], {
    cwd: repositoryRoot,
    stdio: 'inherit',
    env: { ...process.env, VOIX_DEPS_CHECKED: '1' }
  });
  return result.status === 0;
}

/**
 * Compare the installed tree against `package.json`.
 * Returns the two failure lists, so callers can act on them or merely report.
 */
export function audit(manifest) {
  const missing = [];
  const wrong = [];

  for (const name of CRITICAL) {
    const range = declaredRange(manifest, name);
    if (!range) continue;
    const installed = installedVersion(name);
    if (!installed) {
      missing.push({ name, range });
      continue;
    }
    if (!satisfies(installed, range)) wrong.push({ name, range, installed });
  }

  return { missing, wrong };
}

function main() {
  const manifest = JSON.parse(readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'));
  const { missing, wrong } = audit(manifest);

  if (missing.length === 0 && wrong.length === 0) return;

  const wantsInstall = process.argv.includes('--install');
  if (wantsInstall) {
    console.log('');
    console.log('  Dependencies are missing or out of date; repairing the install.');
    if (runInstall()) {
      const after = audit(manifest);
      if (after.missing.length === 0 && after.wrong.length === 0) {
        console.log('  Dependencies repaired.');
        return;
      }
    }
    console.log('  The automatic install did not resolve this; see below.');
  }

  const lines = ['', '  Dependency check failed.', ''];
  if (missing.length) {
    lines.push('  Not installed: ' + missing.map((entry) => `${entry.name} (${entry.range})`).join(', '));
  }
  if (wrong.length) {
    lines.push('  Wrong version installed:');
    for (const entry of wrong) {
      lines.push(`    ${entry.name}: installed ${entry.installed}, package.json wants ${entry.range}`);
    }
  }
  lines.push('');
  lines.push('  `node_modules` is not committed, so a fresh clone or a pull that');
  lines.push('  bumped a dependency needs an install. From the repository root:');
  lines.push('');
  lines.push('      npm install');
  lines.push('');
  lines.push('  Seeing "Missing script" from npm instead of this message? Your');
  lines.push('  checkout predates the script. Update it first:');
  lines.push('');
  lines.push('      git switch main && git pull');
  lines.push('');
  lines.push('  If that does not change the versions, remove the installed tree and');
  lines.push('  install again; keep `package-lock.json`, it is what pins the versions:');
  lines.push('');
  lines.push('      rm -rf node_modules && npm install');
  lines.push('');

  console.error(lines.join('\n'));
  process.exitCode = 1;
}

// Run only when executed directly, so the pure helpers below can be unit tested
// without inspecting this machine's `node_modules`.
const entryPoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === entryPoint) main();

export { CRITICAL };
