/**
 * Test-data reset gate (test)
 *
 * The reset is a destructive maintenance action, so its availability rule is
 * worth pinning on its own: the button in the IT Admin Center is greyed out
 * whenever this returns false, and it used to be false on the hosted API
 * because that runs with NODE_ENV=production and never set the opt-in flags.
 *
 * These cases are about *availability only*. The wipe's own guards — role
 * re-read from the database, current password, typed phrase, session revocation
 * — are covered end to end in routes/testDataReset.integration.test.js.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTestDataResetEnabled } from './testDataReset.js';

test('the reset is enabled by default so the admin button is usable', () => {
  assert.equal(isTestDataResetEnabled({}), true);
});

test('NODE_ENV=production alone does not disable the reset', () => {
  // This is the hosted API's default: Render sets NODE_ENV=production unless
  // told otherwise. Treating that as "production data" is what broke the button.
  assert.equal(isTestDataResetEnabled({ NODE_ENV: 'production' }), true);
  assert.equal(isTestDataResetEnabled({ NODE_ENV: 'production', APP_ENV: 'testing' }), true);
  assert.equal(isTestDataResetEnabled({ NODE_ENV: 'production', APP_ENV: 'staging' }), true);
});

test('an explicit APP_ENV=production disables the reset', () => {
  assert.equal(isTestDataResetEnabled({ APP_ENV: 'production' }), false);
  assert.equal(isTestDataResetEnabled({ APP_ENV: ' Production ' }), false);
  // The inner flag cannot override an explicit production label.
  assert.equal(isTestDataResetEnabled({ APP_ENV: 'production', ENABLE_TEST_DATA_RESET: 'true' }), false);
});

test('ENABLE_TEST_DATA_RESET=false (or 0/off/no) is the kill switch', () => {
  for (const value of ['false', 'FALSE', '0', 'off', 'no', ' false ']) {
    assert.equal(isTestDataResetEnabled({ ENABLE_TEST_DATA_RESET: value }), false, `value ${JSON.stringify(value)}`);
  }
});

test('truthy flag values and unrecognised values leave it on', () => {
  for (const value of ['true', '1', 'on', 'yes', '', 'maybe']) {
    assert.equal(isTestDataResetEnabled({ ENABLE_TEST_DATA_RESET: value }), true, `value ${JSON.stringify(value)}`);
  }
});
