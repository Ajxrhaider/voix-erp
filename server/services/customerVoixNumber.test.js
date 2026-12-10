/**
 * customer Voix Number (test)
 *
 * Server-side service used by more than one route module.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateUniqueCustomerVoixNumber } from './customerVoixNumber.js';

function createFakeDatabase(existingNumbers) {
  const lookups = [];
  return {
    lookups,
    prepare(sql) {
      assert.equal(sql, 'SELECT 1 FROM customers WHERE voix_no = ? LIMIT 1');
      return {
        get(candidate) {
          lookups.push(candidate);
          return existingNumbers.has(candidate) ? { 1: 1 } : undefined;
        }
      };
    }
  };
}

test('unique Voix number allocation retries candidates already in use', () => {
  const database = createFakeDatabase(new Set(['VX-123456', 'VX-234567']));
  const candidates = [123456, 234567, 345678];

  const voixNumber = generateUniqueCustomerVoixNumber(database, () => candidates.shift());

  assert.equal(voixNumber, 'VX-345678');
  assert.deepEqual(database.lookups, ['VX-123456', 'VX-234567', 'VX-345678']);
});

test('unique Voix number allocation fails safely when the random source never yields a free number', () => {
  const database = createFakeDatabase(new Set(['VX-123456']));

  assert.throws(
    () => generateUniqueCustomerVoixNumber(database, () => 123456),
    { code: 'CUSTOMER_VOIX_NUMBER_EXHAUSTED' }
  );
  assert.equal(database.lookups.length, 32);
});

test('unique Voix number allocation rejects out-of-range generated values', () => {
  const database = createFakeDatabase(new Set());

  assert.throws(() => generateUniqueCustomerVoixNumber(database, () => 99_999), RangeError);
  assert.deepEqual(database.lookups, []);
});
