/**
 * safe Json (test)
 *
 * Code imported by both the browser bundle and the API, so behaviour cannot drift.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  parseJson,
  parseJsonArray,
  parseJsonObject,
  parseJsonObjectArray,
  parseJsonStringArray,
  tryParseJson
} from './safeJson.js';

test('safe JSON helpers parse matching shapes and preserve typed fallbacks for malformed values', () => {
  assert.deepEqual(tryParseJson('[1,2]'), { ok: true, value: [1, 2] });
  assert.equal(tryParseJson('{broken').ok, false);
  assert.equal(parseJson('{"enabled":true}', null).enabled, true);
  assert.deepEqual(parseJson('[1]', null), [1]);
  assert.equal(parseJson('{broken', 'fallback'), 'fallback');
  assert.deepEqual(parseJsonArray('[{"itemId":"INV-001"}]'), [{ itemId: 'INV-001' }]);
  assert.deepEqual(parseJsonArray('{"itemId":"INV-001"}'), []);
  assert.deepEqual(parseJsonArray('{broken'), []);
  assert.deepEqual(parseJsonArray([{ itemId: 'INV-002' }]), [{ itemId: 'INV-002' }]);
  assert.deepEqual(parseJsonObject('{"status":"ready"}'), { status: 'ready' });
  assert.deepEqual(parseJsonObject('[1,2]'), {});
  assert.deepEqual(parseJsonObject('{broken'), {});
  assert.deepEqual(parseJsonObject({ status: 'ready' }), { status: 'ready' });
  assert.deepEqual(parseJsonObjectArray('[{"itemId":"INV-001"},null,"invalid"]'), [{ itemId: 'INV-001' }]);
  assert.deepEqual(parseJsonObjectArray('{broken'), []);
  assert.deepEqual(parseJsonStringArray('["EMP-001",null,4]'), ['EMP-001']);
  assert.deepEqual(parseJsonStringArray('{broken'), []);
});
