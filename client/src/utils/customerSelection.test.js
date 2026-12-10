/**
 * customer Selection (test)
 *
 * Framework-free client helper; unit tested where behaviour matters.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { customerSelectionLabel, resolveCustomerSelection } from './customerSelection.js';

test('customer payment selection avoids shared names and cross-field collisions', () => {
  const records = [
    { id: 'one', name: 'Shared name', voix_no: 'VN-ONE' },
    { id: 'two', name: 'Shared name', voix_no: 'VN-TWO' },
    { id: 'three', name: 'VN-ONE', voix_no: 'VN-THREE' }
  ];
  assert.equal(resolveCustomerSelection(records, 'Shared name'), null);
  assert.equal(resolveCustomerSelection(records, 'VN-ONE'), null);
  assert.equal(resolveCustomerSelection(records, 'VN-TWO'), records[1]);
  assert.equal(resolveCustomerSelection(records, customerSelectionLabel(records[0])), records[0]);
  assert.equal(resolveCustomerSelection(records, ''), null);
});
