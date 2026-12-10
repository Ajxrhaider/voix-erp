/**
 * downtime (test)
 *
 * Framework-free client helper; unit tested where behaviour matters.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  formatDowntimeDate,
  formatDowntimeDateTime,
  formatDowntimeDuration,
  getElapsedDowntimeSeconds,
  localDateTimeToIso,
  toLocalDateTimeValue
} from './downtime.js';

test('elapsed outage duration counts only complete, positive intervals', () => {
  assert.equal(getElapsedDowntimeSeconds('2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'), 86400);
  assert.equal(getElapsedDowntimeSeconds('2026-01-01T00:00:00.000Z', '2026-01-01T23:59:59.000Z'), 86399);
  assert.equal(getElapsedDowntimeSeconds('2026-01-02T00:00:00.000Z', '2026-01-01T00:00:00.000Z'), null);
  assert.equal(getElapsedDowntimeSeconds('', '2026-01-02T00:00:00.000Z'), null);
});

test('downtime and calendar formatters handle null, invalid and multi-day values', () => {
  assert.equal(formatDowntimeDuration(null), '—');
  assert.equal(formatDowntimeDuration(0), '0m');
  assert.equal(formatDowntimeDuration(176460), '2d 1h 1m');
  assert.equal(formatDowntimeDate(null), '—');
  assert.notEqual(formatDowntimeDate('2026-01-02'), '—');
  assert.equal(formatDowntimeDate('2026-02-30'), '2026-02-30');
  assert.equal(formatDowntimeDateTime('not-a-date'), 'not-a-date');
});

test('local datetime form conversion round-trips an instant', () => {
  const instant = '2026-11-13T12:34:00.000Z';
  const localValue = toLocalDateTimeValue(instant);
  assert.match(localValue, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  assert.equal(localDateTimeToIso(localValue), instant);
  assert.equal(localDateTimeToIso('not-a-date'), null);
});
