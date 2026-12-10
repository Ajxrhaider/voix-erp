/**
 * customer Filters (test)
 *
 * Framework-free client helper; unit tested where behaviour matters.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_CUSTOMER_FILTERS, filterAndSortCustomers } from './customerFilters.js';

const rows = [
  { id: 'a', name: 'Alpha', status: 'Active', customer_type: 'FTTH', service_plan: 'Home', payment_schedule: 'Monthly', group_id: 'house', next_due_date: '2026-12-10', outstanding_balance: 10 },
  { id: 'b', name: 'Beta', status: 'Active', customer_type: 'FTTH', service_plan: 'Home', payment_schedule: 'Monthly', group_id: 'estate', next_due_date: '2026-12-20', outstanding_balance: 100 },
  { id: 'c', name: 'Gamma', status: 'Suspended', group_id: null, next_due_date: '', outstanding_balance: null }
];
const groups = [{ id: 'estate', parent_id: 'line' }, { id: 'house', parent_id: 'estate' }];

test('filters combine descendants, date, amount and account criteria without mutating input', () => {
  const result = filterAndSortCustomers(rows, { ...EMPTY_CUSTOMER_FILTERS, status: 'Active', group: 'line', dueFrom: '2026-12-01', dueTo: '2026-12-31', minBalance: '10', maxBalance: '50' }, groups);
  assert.deepEqual(result.map((row) => row.id), ['a']);
  assert.deepEqual(rows.map((row) => row.id), ['a', 'b', 'c']);
  assert.deepEqual(filterAndSortCustomers(rows, { ...EMPTY_CUSTOMER_FILTERS, group: '__unassigned__' }, groups).map((row) => row.id), ['c']);
});

test('sorts numerically and keeps missing values last in both directions', () => {
  for (const [direction, expected] of [['asc', ['a', 'b', 'c']], ['desc', ['b', 'a', 'c']]]) {
    assert.deepEqual(filterAndSortCustomers(rows, { ...EMPTY_CUSTOMER_FILTERS, sort: 'outstanding_balance', direction }).map((row) => row.id), expected);
  }
});
