import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addMonthsClamped, getLocalIsoDate } from './billingDates.js';

test('subscription dates clamp month-end billing cycles and leap days', () => {
  assert.equal(addMonthsClamped('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonthsClamped('2024-01-31', 1), '2024-02-29');
  assert.equal(addMonthsClamped('2024-02-29', 12), '2025-02-28');
  assert.equal(addMonthsClamped('2026-12-31', 2), '2027-02-28');
});

test('subscription date calculation validates dates and matches the API maximum duration', () => {
  assert.equal(addMonthsClamped('2026-02-30', 1), '');
  assert.equal(addMonthsClamped('not-a-date', 1), '');
  assert.equal(addMonthsClamped('2026-01-31', 0), '');
  assert.equal(addMonthsClamped('2026-01-31', 1.5), '');
  assert.equal(addMonthsClamped('2026-01-31', 121), '2036-01-31');
});

test('local business dates use calendar fields rather than UTC date rollover', () => {
  const justAfterLocalMidnight = new Date(2026, 0, 2, 0, 30, 0);
  assert.equal(getLocalIsoDate(justAfterLocalMidnight), '2026-01-02');
  assert.equal(getLocalIsoDate(new Date('invalid')), '');
});
