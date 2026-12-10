/**
 * business Date (test)
 *
 * Server helper used by routes and services.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { getBusinessDateIso } from './businessDate.js';

test('business dates follow Lagos local midnight rather than UTC midnight', () => {
  assert.equal(getBusinessDateIso(new Date('2026-11-13T22:30:00.000Z')), '2026-11-13');
  assert.equal(getBusinessDateIso(new Date('2026-11-13T23:30:00.000Z')), '2026-11-14');
});

test('business date formatting rejects invalid date inputs', () => {
  assert.equal(getBusinessDateIso(new Date(Number.NaN)), '');
  assert.equal(getBusinessDateIso('2026-11-13'), '');
});
