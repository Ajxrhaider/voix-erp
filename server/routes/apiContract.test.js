/**
 * API contract (test)
 *
 * Guards the seam between the browser and the API: every `/api/...` path a
 * client file asks for must be a route that exists, mounted where the client
 * expects. A renamed or dropped route is invisible to the type system and to
 * every unit test that mocks `authFetch` — the button just does nothing.
 *
 * Static on purpose. The button audit presses buttons in a real browser, but it
 * needs Chromium and takes ten minutes, so it does not run in CI. This does, and
 * catches the commonest version of the bug: an endpoint moved or removed.
 *
 * The parsing is deliberately conservative: anything the test cannot resolve is
 * skipped rather than guessed at, so a false failure never blocks a build.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const serverSource = readFileSync(path.join(repositoryRoot, 'server/server.js'), 'utf8');

/**
 * Every `app.use('/api/x', xRoutes)` as a `[variable, prefix]` pair.
 *
 * A list, not a Map keyed by variable: `customerRoutes` is mounted twice
 * (`/api/crm` and `/api/crm/customers`), and a Map silently keeps only the last
 * one — which made a working path look like a missing route.
 */
function readMounts() {
  const mounts = [];
  for (const match of serverSource.matchAll(/app\.use\('(\/api[^']*)',\s*(\w+)\)/g)) {
    mounts.push([match[2], match[1]]);
  }
  return mounts;
}

/** Route paths declared in one router file: `router.get('/ledger', ...)`. */
function readRouterPaths(moduleVariable) {
  const fileName = moduleVariable.replace(/Routes$/, '') + '.js';
  const candidates = [
    path.join(repositoryRoot, 'server/routes', fileName),
    path.join(repositoryRoot, 'server/routes', moduleVariable.replace(/Routes$/, '') + '.js')
  ];
  // Route modules are imported by file name, not by variable name, so match the
  // import line in server.js to find the real file.
  const importMatch = serverSource.match(new RegExp(`import\\s+${moduleVariable}\\s+from\\s+'\\./routes/([^']+)'`));
  if (importMatch) candidates.unshift(path.join(repositoryRoot, 'server/routes', importMatch[1].replace(/^\.\//, '')));

  const found = candidates.find((candidate) => {
    try { return statSync(candidate).isFile(); } catch { return false; }
  });
  if (!found) return null;

  const source = readFileSync(found, 'utf8');
  const paths = new Set();
  // Express accepts one path or an array of aliases:
  //   router.post(['/import', '/bulk-import'], ...)
  for (const match of source.matchAll(/router\.(get|post|put|patch|delete)\(\s*(?:'([^']+)'|\[([^\]]+)\])/g)) {
    if (match[2]) { paths.add(match[2]); continue; }
    for (const alias of match[3].matchAll(/'([^']+)'/g)) paths.add(alias[1]);
  }
  return paths;
}

/** Every `/api/...` literal in the browser bundle. */
function readClientApiPaths() {
  const paths = new Set();
  const walk = (directory) => {
    for (const entry of readdirSync(directory)) {
      const full = path.join(directory, entry);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      if (!entry.endsWith('.jsx') || entry.includes('.test.')) continue;
      // Skip comments so an example URL in a comment is not read as a call.
      const source = readFileSync(full, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      // Quote-aware so a template literal keeps its whole expression:
      // `/api/receivables/${encodeURIComponent(id)}/statement.pdf` is one path,
      // not the fragment up to the first `(`.
      for (const match of source.matchAll(/['"`](\/api\/[^'"`\s]*)['"`]/g)) {
        // A query string is not part of the route shape.
        paths.add(match[1].split('?')[0]);
      }
    }
  };
  walk(path.join(repositoryRoot, 'client/src'));
  return paths;
}

const mounts = readMounts();
const clientPaths = [...readClientApiPaths()].sort();

test('the client calls more than a token number of API paths (so this test can fail)', () => {
  assert.ok(clientPaths.length >= 40, `expected many API paths, found ${clientPaths.length}`);
});

test('every API path the browser calls resolves to a mounted router and a declared route', () => {
  const segmentsOf = (value) => value.split('/').filter(Boolean);

  // A `:id` in a server route matches one client segment, and only when that
  // segment is a real parameter. Without this distinction `/api/crm/definately
  // -not-real` would "match" `router.get('/:id')` and a typo would pass.
  //
  // A client parameter may also stand in for a literal on the server: the
  // accounting queue calls `/requisitions/${id}/${action}`, where `action` is
  // only ever `approve` or `reject` — two routes that both exist. The reverse is
  // not allowed: a literal client word must still match a literal route word.
  const segmentMatches = (routeSegment, clientSegment) => {
    if (clientSegment === '__PARAM__') return true;
    return routeSegment.startsWith(':') ? false : routeSegment === clientSegment;
  };

  const routerCache = new Map();
  const unresolved = [];

  for (const clientPath of clientPaths) {
    // A template expression in the client path is a value, not a route name.
    // The scanner can also stop mid-expression (`${encodeURIComponent(`), so a
    // trailing unclosed `${` is normalised to the same marker.
    const normalized = clientPath
      .replace(/\$\{[^}]*\}/g, '__PARAM__')
      .replace(/\$\{.*$/, '__PARAM__');
    const clientSegments = segmentsOf(normalized);

    const candidates = mounts
      .filter(([, prefix]) => {
        const prefixSegments = segmentsOf(prefix);
        if (prefixSegments.length > clientSegments.length) return false;
        return prefixSegments.every((segment, index) => segment === clientSegments[index] || clientSegments[index] === '__PARAM__');
      })
      .sort((left, right) => right[1].length - left[1].length);

    if (!candidates.length) {
      unresolved.push(`${clientPath} (no router mounted at this prefix)`);
      continue;
    }

    let resolved = false;
    for (const [variable, prefix] of candidates) {
      if (!routerCache.has(variable)) routerCache.set(variable, readRouterPaths(variable));
      const declared = routerCache.get(variable);
      if (!declared || declared.size === 0) continue; // not a router, or nothing declared

      const tail = clientSegments.slice(segmentsOf(prefix).length);
      resolved = [...declared].some((routePath) => {
        const routeSegments = segmentsOf(routePath);
        // Segment counts must agree: a shorter route path used to match
        // everything because every() over an empty array is true.
        if (routeSegments.length !== tail.length) return false;
        return routeSegments.every((segment, index) => segmentMatches(segment, tail[index]));
      });
      if (resolved) break;
    }

    if (!resolved) unresolved.push(clientPath);
  }

  assert.deepEqual(unresolved, [], `these browser API paths have no matching server route:\n  ${unresolved.join('\n  ')}`);
});

test('a router declared in server.js is mounted somewhere', () => {
  // A router imported and never mounted is dead code that looks like an API.
  const imports = [...serverSource.matchAll(/import\s+(\w+Routes)\s+from\s+'\.\/routes\/([^']+)'/g)];
  assert.ok(imports.length > 0);
  const mountedVariables = new Set(mounts.map(([variable]) => variable));
  const unmounted = imports.map((match) => match[1]).filter((variable) => !mountedVariables.has(variable));
  assert.deepEqual(unmounted, [], `imported but never mounted: ${unmounted.join(', ')}`);
});
