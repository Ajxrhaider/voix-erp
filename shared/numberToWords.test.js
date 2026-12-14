/**
 * Number to words (shared) — unit tests
 *
 * A requisition's words must match its figures exactly, so every case here is a
 * boundary: the zeros that a hand-written form gets wrong, the "and" placement,
 * and the kobo that are silently dropped when they are absent.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatKobo, integerToWords, koboToWords, parseNairaToKobo } from './numberToWords.js';

test('small integers read as people say them', () => {
  assert.equal(integerToWords(0), 'Zero');
  assert.equal(integerToWords(7), 'Seven');
  assert.equal(integerToWords(13), 'Thirteen');
  assert.equal(integerToWords(20), 'Twenty');
  assert.equal(integerToWords(21), 'Twenty-One');
  assert.equal(integerToWords(99), 'Ninety-Nine');
  assert.equal(integerToWords(100), 'One Hundred');
  assert.equal(integerToWords(115), 'One Hundred Fifteen');
  assert.equal(integerToWords(999), 'Nine Hundred Ninety-Nine');
});

test('thousands and millions group with commas between them', () => {
  assert.equal(integerToWords(1000), 'One Thousand');
  assert.equal(integerToWords(8000), 'Eight Thousand');
  assert.equal(integerToWords(21500), 'Twenty-One Thousand, Five Hundred');
  assert.equal(integerToWords(100000), 'One Hundred Thousand');
  assert.equal(integerToWords(1000000), 'One Million');
  assert.equal(integerToWords(1000100), 'One Million, One Hundred');
  assert.equal(integerToWords(100000000), 'One Hundred Million');
  assert.equal(integerToWords(1000000000), 'One Billion');
  assert.equal(integerToWords(1234567), 'One Million, Two Hundred Thirty-Four Thousand, Five Hundred Sixty-Seven');
});

test('naira amounts carry the currency, the kobo and "Only"', () => {
  assert.equal(koboToWords(0), 'Zero Naira Only');
  assert.equal(koboToWords(800000), 'Eight Thousand Naira Only');
  assert.equal(koboToWords(2150000), 'Twenty-One Thousand, Five Hundred Naira Only');
  assert.equal(koboToWords(1234567), 'Twelve Thousand, Three Hundred Forty-Five Naira, Sixty-Seven Kobo Only');
  assert.equal(koboToWords(50), 'Zero Naira, Fifty Kobo Only');
  // Other currencies use the same engine.
  assert.equal(koboToWords(250000, { currency: 'Dollars', subunit: 'Cents' }), 'Two Thousand, Five Hundred Dollars Only');
});

test('invalid amounts are rejected rather than mis-worded', () => {
  assert.throws(() => koboToWords(-1), /negative/);
  assert.throws(() => koboToWords(Number.NaN), /non-finite/);
  assert.throws(() => integerToWords(-5), /negative/);
});

test('typed money parses into kobo', () => {
  assert.equal(parseNairaToKobo('12,500.50'), 1250050);
  assert.equal(parseNairaToKobo('₦1 000'), 100000);
  assert.equal(parseNairaToKobo('NGN 0.99'), 99);
  assert.equal(parseNairaToKobo(250), 25000);
  assert.equal(parseNairaToKobo('0'), null);
  assert.equal(parseNairaToKobo('1.234'), null);
  assert.equal(parseNairaToKobo('1,2,3'), null);
  assert.equal(parseNairaToKobo('abc'), null);
  assert.equal(parseNairaToKobo(''), null);
});

test('kobo format back for printing', () => {
  assert.equal(formatKobo(1250050), '12,500.50');
  assert.equal(formatKobo(1250050, { withSymbol: true }), 'NGN 12,500.50');
  assert.equal(formatKobo(0), '0.00');
  assert.equal(formatKobo('nonsense'), '0.00');
});

test('the words and the figures agree for the awkward amounts', () => {
  // Every one of these is a real requisition value that a hand-written form
  // gets wrong: the zeros after a thousand, and the kobo on a round naira.
  for (const [kobo, expected] of [
    [500000, 'Five Thousand Naira Only'],
    [5000000, 'Fifty Thousand Naira Only'],
    [50000000, 'Five Hundred Thousand Naira Only'],
    [150000, 'One Thousand, Five Hundred Naira Only'],
    [105000, 'One Thousand, Fifty Naira Only'],
    [100050, 'One Thousand Naira, Fifty Kobo Only']
  ]) {
    assert.equal(koboToWords(kobo), expected);
  }
});
