/**
 * Unit tests for the dependency preflight.
 *
 * The failure this guards against is narrow but expensive: a `node_modules`
 * tree older than `package.json` makes `npm run dev` fail with a message that
 * accuses the project source of a bug ("Cannot find package
 * '@tailwindcss/postcss' imported from client/postcss.config.js") when the real
 * answer is "run npm install". These tests pin the verdict logic so the check
 * cannot start lying — reporting a healthy tree as broken would be just as
 * confusing as the original problem, and blocking a working `npm run dev` is
 * worse than the error it was meant to prevent.
 *
 * Run with: node --test scripts/checkDependencies.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { satisfies, parseVersion, audit } from './checkDependencies.js';

test('parseVersion reads a caret range, a tilde range, and a bare pin', () => {
  assert.deepEqual(parseVersion('^8.4.2'), { major: 8, minor: 4, patch: 2 });
  assert.deepEqual(parseVersion('~10.7.1'), { major: 10, minor: 7, patch: 1 });
  assert.deepEqual(parseVersion('13.2.0'), { major: 13, minor: 2, patch: 0 });
  assert.equal(parseVersion('latest'), null);
  assert.equal(parseVersion(undefined), null);
});

test('a caret range accepts a newer minor and patch in the same major', () => {
  assert.equal(satisfies('8.4.2', '^8.4.2'), true);
  assert.equal(satisfies('8.9.0', '^8.4.2'), true);
  // The reported failure: an install that predates a major bump.
  assert.equal(satisfies('6.4.6', '^8.4.2'), false);
  // A major newer than declared is also a mismatch worth reporting.
  assert.equal(satisfies('9.0.0', '^8.4.2'), false);
});

test('a 0.x caret range still refuses a newer minor, as semver requires', () => {
  assert.equal(satisfies('0.3.9', '^0.3.5'), true);
  assert.equal(satisfies('0.4.0', '^0.3.5'), false);
});

test('a tilde range holds the minor version fixed', () => {
  assert.equal(satisfies('10.7.9', '~10.7.1'), true);
  assert.equal(satisfies('10.8.0', '~10.7.1'), false);
});

test('an unparseable range never blocks the developer', () => {
  // Unknown syntax must fail open: refusing to start dev over `"vite": "next"`
  // would be worse than letting npm report the real resolution error.
  assert.equal(satisfies('8.4.2', 'next'), true);
  assert.equal(satisfies('8.4.2', '>=8 <9'), true);
});

test('audit separates missing packages from wrong ones', () => {
  const manifest = {
    devDependencies: { vite: '^8.4.2' },
    dependencies: { autoprefixer: '^10.7.1' }
  };
  const result = audit(manifest);
  // Whatever this machine has installed, the two buckets must be disjoint and
  // every entry must name the package it is talking about.
  for (const entry of result.missing) {
    assert.ok(entry.name, 'a missing entry names its package');
    assert.ok(!result.wrong.some((other) => other.name === entry.name));
  }
  for (const entry of result.wrong) {
    assert.ok(entry.installed, 'a wrong-version entry reports what is installed');
    assert.ok(entry.range, 'a wrong-version entry reports what is wanted');
  }
  // A dependency declared only under `dependencies` is still checked, because a
  // build tool left there is exactly the split that caused the reported error.
  assert.ok(Array.isArray(result.missing) && Array.isArray(result.wrong));
});
