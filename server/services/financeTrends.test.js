/**
 * finance Trends (test)
 *
 * Server-side service used by more than one route module.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMonthlyTrend, clampTrendMonthCount, shiftIsoMonth } from './financeTrends.js';

test('shiftIsoMonth moves across year boundaries and rejects invalid months', () => {
  assert.equal(shiftIsoMonth('2026-01', -1), '2025-12');
  assert.equal(shiftIsoMonth('2026-12', 1), '2027-01');
  assert.equal(shiftIsoMonth('2026-06', 0), '2026-06');
  assert.equal(shiftIsoMonth('2026-06', -18), '2024-12');
  assert.equal(shiftIsoMonth('2026-13', 0), null);
  assert.equal(shiftIsoMonth('2026-6', 0), null);
  assert.equal(shiftIsoMonth('', 0), null);
  assert.equal(shiftIsoMonth(null, 1), null);
  assert.equal(shiftIsoMonth('2026-06', -2400), null);
});

test('clampTrendMonthCount keeps the requested window inside 3–24 months', () => {
  assert.equal(clampTrendMonthCount(6), 6);
  assert.equal(clampTrendMonthCount('12'), 12);
  assert.equal(clampTrendMonthCount('1'), 3);
  assert.equal(clampTrendMonthCount(99), 24);
  assert.equal(clampTrendMonthCount(undefined), 6);
  assert.equal(clampTrendMonthCount('abc', 9), 9);
  assert.equal(clampTrendMonthCount(0, 4), 4);
});

test('buildMonthlyTrend returns every month in the window with rounded totals', () => {
  const rows = [
    { type: 'Income', entry_date: '2026-07-04', gross_amount: 1000.5 },
    { type: 'Income', entry_date: '2026-07-31', gross_amount: 499.5 },
    { type: 'Expense', entry_date: '2026-07-15', gross_amount: 250 },
    { type: 'Income', entry_date: '2026-09-01', gross_amount: 2000 },
    { type: 'Expense', entry_date: '2026-09-02', gross_amount: 3000 },
    // Outside the requested window.
    { type: 'Income', entry_date: '2026-05-10', gross_amount: 999999 },
    // Ignored malformed rows.
    { type: 'Transfer', entry_date: '2026-08-10', gross_amount: 100 },
    { type: 'Income', entry_date: 'not-a-date', gross_amount: 100 },
    { type: 'Income', entry_date: '2026-08-11', gross_amount: 'n/a' },
    null
  ];

  const trend = buildMonthlyTrend(rows, { endMonth: '2026-09', months: 4 });

  assert.equal(trend.from_month, '2026-06');
  assert.equal(trend.to_month, '2026-09');
  assert.deepEqual(trend.months.map((entry) => entry.month), ['2026-06', '2026-07', '2026-08', '2026-09']);
  assert.deepEqual(trend.months[1], {
    month: '2026-07',
    income_total: 1500,
    expense_total: 250,
    net_total: 1250,
    transaction_count: 3
  });
  assert.deepEqual(trend.months[2], {
    month: '2026-08',
    income_total: 0,
    expense_total: 0,
    net_total: 0,
    transaction_count: 0
  });
  assert.deepEqual(trend.totals, {
    income_total: 3500,
    expense_total: 3250,
    net_total: 250,
    // July has 3, September has 2; June and August have none.
    transaction_count: 5
  });
  assert.equal(trend.best_income_month, '2026-09');
});

test('buildMonthlyTrend reports no best month for an empty ledger', () => {
  const trend = buildMonthlyTrend([], { endMonth: '2026-03', months: 3 });
  assert.equal(trend.best_income_month, null);
  assert.deepEqual(trend.totals, { income_total: 0, expense_total: 0, net_total: 0, transaction_count: 0 });
  assert.equal(trend.months.length, 3);
});

test('buildMonthlyTrend rejects an invalid end month instead of guessing', () => {
  assert.throws(() => buildMonthlyTrend([], { endMonth: 'september', months: 6 }), /valid YYYY-MM month/);
});
