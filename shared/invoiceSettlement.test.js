/**
 * Invoice settlement rules (unit tests).
 *
 * These cover the arithmetic that three surfaces depend on. The cases are chosen
 * from real failure modes seen in this codebase: null amounts from imports,
 * decimals from spreadsheets, overpayment, and a void invoice carrying a payment.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGING_BUCKETS,
  SETTLEMENT_STATUS,
  agingBucketFor,
  invoiceOutstandingKobo,
  invoiceSettlementStatus,
  summarizeAging,
  toKobo,
  validateInvoicePayment
} from './invoiceSettlement.js';

test('toKobo survives the values that arrive from spreadsheets', () => {
  assert.equal(toKobo(32250), 32250);
  assert.equal(toKobo('32250'), 32250);
  assert.equal(toKobo(''), 0);
  assert.equal(toKobo(null), 0);
  assert.equal(toKobo(undefined), 0);
  assert.equal(toKobo('not a number'), 0);
  assert.equal(toKobo(-500), 0, 'a negative amount is a caller bug, not a credit');
  assert.equal(toKobo(32249.6), 32250, 'decimal kobo round, never truncate');
});

test('outstanding is the total minus what was received, floored at zero', () => {
  assert.equal(invoiceOutstandingKobo({ total_kobo: 32250 }), 32250);
  assert.equal(invoiceOutstandingKobo({ total_kobo: 32250, amount_paid_kobo: 10000 }), 22250);
  assert.equal(invoiceOutstandingKobo({ total_kobo: 32250, amount_paid_kobo: 32250 }), 0);
  assert.equal(invoiceOutstandingKobo({ total_kobo: 32250, amount_paid_kobo: 40000 }), 0,
    'overpayment must not produce a negative invoice balance');
  assert.equal(invoiceOutstandingKobo(null), 0);
});

test('settlement status is derived from the money, never stored', () => {
  assert.equal(invoiceSettlementStatus({ total_kobo: 5000 }), SETTLEMENT_STATUS.UNPAID);
  assert.equal(invoiceSettlementStatus({ total_kobo: 5000, amount_paid_kobo: 1 }), SETTLEMENT_STATUS.PART_PAID);
  assert.equal(invoiceSettlementStatus({ total_kobo: 5000, amount_paid_kobo: 4999 }), SETTLEMENT_STATUS.PART_PAID);
  assert.equal(invoiceSettlementStatus({ total_kobo: 5000, amount_paid_kobo: 5000 }), SETTLEMENT_STATUS.PAID);
  assert.equal(invoiceSettlementStatus({ total_kobo: 5000, amount_paid_kobo: 9000 }), SETTLEMENT_STATUS.PAID);
  assert.equal(invoiceSettlementStatus({ total_kobo: 0 }), SETTLEMENT_STATUS.PAID,
    'a zero invoice owes nothing, so it is settled rather than unpaid');
});

test('a void invoice cannot take another payment', () => {
  const result = validateInvoicePayment({ amountKobo: 100, invoice: { status: 'void', total_kobo: 5000 } });
  assert.equal(result.ok, false);
  assert.match(result.message, /voided/i);
});

test('payments are validated against the outstanding balance, not the total', () => {
  const invoice = { total_kobo: 32250, amount_paid_kobo: 20000 };
  assert.deepEqual(validateInvoicePayment({ amountKobo: 12250, invoice }), { ok: true, amountKobo: 12250 });
  const over = validateInvoicePayment({ amountKobo: 12251, invoice });
  assert.equal(over.ok, false);
  assert.match(over.message, /more than the outstanding balance/i);
  const cleared = validateInvoicePayment({ amountKobo: 100, invoice: { total_kobo: 500, amount_paid_kobo: 500 } });
  assert.equal(cleared.ok, false);
  assert.match(cleared.message, /fully paid/i);
});

test('payment amount must be a positive whole number of kobo', () => {
  for (const amount of [0, -1, 12.5, '0', null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    const result = validateInvoicePayment({ amountKobo: amount, invoice: { total_kobo: 10000 } });
    assert.equal(result.ok, false, `${String(amount)} must be rejected`);
  }
  assert.equal(validateInvoicePayment({ amountKobo: 1, invoice: { total_kobo: 10000 } }).ok, true);
});

test('aging bucket edges are inclusive and never overlap', () => {
  assert.equal(agingBucketFor(0), 'current');
  assert.equal(agingBucketFor(-5), 'current', 'a future due date is not overdue');
  assert.equal(agingBucketFor(1), '1_30');
  assert.equal(agingBucketFor(30), '1_30');
  assert.equal(agingBucketFor(31), '31_60');
  assert.equal(agingBucketFor(60), '31_60');
  assert.equal(agingBucketFor(61), '61_90');
  assert.equal(agingBucketFor(90), '61_90');
  assert.equal(agingBucketFor(91), '90_plus');
  assert.equal(agingBucketFor(null), 'current');
});

test('every aging bucket has a label and a stated range', () => {
  assert.equal(AGING_BUCKETS.length, 5);
  for (const bucket of AGING_BUCKETS) {
    assert.ok(bucket.key && bucket.label && bucket.range, `${bucket.key} must be described`);
  }
});

test('aging summary ages only the money that is still owed', () => {
  const summary = summarizeAging([
    { total_kobo: 100000, amount_paid_kobo: 0, days_overdue: 0 },
    { total_kobo: 50000, amount_paid_kobo: 50000, days_overdue: 45 },
    { total_kobo: 30000, amount_paid_kobo: 10000, days_overdue: 45 },
    { total_kobo: 20000, amount_paid_kobo: 0, days_overdue: 120 },
    { total_kobo: 99999, amount_paid_kobo: 99999, days_overdue: 400 }
  ]);
  assert.deepEqual(summary, {
    current: 100000,
    '1_30': 0,
    '31_60': 20000,
    '61_90': 0,
    '90_plus': 20000
  });
});

test('aging summary tolerates an empty or malformed list', () => {
  const empty = { current: 0, '1_30': 0, '31_60': 0, '61_90': 0, '90_plus': 0 };
  assert.deepEqual(summarizeAging([]), empty);
  assert.deepEqual(summarizeAging(null), empty);
  assert.deepEqual(summarizeAging([null, {}, { total_kobo: null }]), empty);
});
