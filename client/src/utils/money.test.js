/**
 * money (test)
 *
 * Unit tests for the shared money formatter. These pin the three behaviours that
 * motivated the module: null/legacy amounts never throw, the currency is always
 * the ISO code (fonts lack `₦`), and kobo/naira can never be confused.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatAmount, formatKoboAmount, formatMoney, toAmount } from './money.js';

test('toAmount survives legacy and pasted values', () => {
  assert.equal(toAmount(null), 0);
  assert.equal(toAmount(undefined), 0);
  assert.equal(toAmount(''), 0);
  assert.equal(toAmount('abc'), 0);
  assert.equal(toAmount(NaN), 0);
  assert.equal(toAmount('1,250.75'), 1250.75);
  assert.equal(toAmount(' NGN 12 '), 12);
  assert.equal(toAmount(42.5), 42.5);
});

test('formatMoney renders the ISO currency code, never the naira glyph', () => {
  assert.equal(formatMoney(23500), 'NGN 23,500.00');
  assert.equal(formatMoney(null), 'NGN 0.00');
  assert.equal(formatMoney('1,250.5'), 'NGN 1,250.50');
  assert.equal(formatMoney(-400), '-NGN 400.00');
  assert.equal(formatMoney(23500).includes('₦'), false);
});

test('formatMoney compact and symbol-less variants', () => {
  assert.equal(formatMoney(3_600_000, { compact: true }), 'NGN 3.6m');
  assert.equal(formatMoney(702_000, { compact: true }), 'NGN 702k');
  assert.equal(formatAmount(23500), '23,500.00');
  assert.equal(formatMoney(12.345, { minimumFractionDigits: 0, maximumFractionDigits: 0 }), 'NGN 12');
});

test('formatKoboAmount converts storage units exactly once', () => {
  assert.equal(formatKoboAmount(3_225_000), 'NGN 32,250.00');
  assert.equal(formatKoboAmount(undefined), 'NGN 0.00');
});

test('fraction digits are clamped instead of throwing a RangeError', () => {
  // Passing a maximum below the default minimum used to crash the accounting page.
  assert.equal(formatMoney(350000, { maximumFractionDigits: 0 }), 'NGN 350,000');
  assert.equal(formatMoney(350000.6, { minimumFractionDigits: 0, maximumFractionDigits: 0 }), 'NGN 350,001');
});
