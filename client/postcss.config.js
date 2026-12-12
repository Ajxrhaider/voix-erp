/**
 * PostCSS configuration (client).
 *
 * Hazard this file exists to explain: the dev server is started from `client/`
 * (`npm run client`), so Vite looks for a PostCSS config here first. The
 * packages themselves are installed one level up at the repository root, in
 * `devDependencies`.
 *
 * A missing build dependency used to surface here as a raw
 * `ERR_MODULE_NOT_FOUND` with a stack trace pointing at this file, which reads
 * like a bug in the project rather than a setup step that did not run. On a
 * fresh clone where `node_modules` is gitignored, that is exactly what happens.
 *
 * The plugin list therefore probes for the packages and, if any are missing,
 * throws one message that says what to do. It is a hard failure rather than a
 * silent `plugins: []`, because an empty plugin list compiles Tailwind away and
 * produces a page with no styles — far harder to diagnose than a stopped build.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const INSTALL_HINT = [
  'Missing build dependencies for the client.',
  '',
  'The PostCSS plugins (@tailwindcss/postcss, autoprefixer) are not installed.',
  'They live in this project\'s devDependencies, so an install that omits dev',
  'packages — or a clone where `node_modules` was never created — will not have',
  'them. From the repository root, run:',
  '',
  '    npm install',
  '',
  'If you are deploying, install devDependencies on the build step; the styles',
  'cannot be compiled without them.'
].join('\n');

function loadPlugin(packageName) {
  try {
    return require(packageName);
  } catch (error) {
    if (error?.code === 'MODULE_NOT_FOUND' || error?.code === 'ERR_MODULE_NOT_FOUND') {
      const hint = new Error(`${INSTALL_HINT}\n\n(while loading "${packageName}")`);
      hint.code = 'VOIX_MISSING_POSTCSS_PLUGIN';
      hint.cause = error;
      throw hint;
    }
    throw error;
  }
}

const tailwindcss = loadPlugin('@tailwindcss/postcss');
const autoprefixer = loadPlugin('autoprefixer');

export default {
  plugins: [
    // Tailwind 4 is a PostCSS plugin itself; there is no `tailwind.config.js`
    // content list any more — sources are detected automatically.
    (tailwindcss.default || tailwindcss)(),
    (autoprefixer.default || autoprefixer)()
  ]
};
