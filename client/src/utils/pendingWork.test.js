/**
 * pendingWork (test)
 *
 * Pure aggregation for the dashboard "Pending work" section. Covers:
 *  - terminal statuses are excluded regardless of case;
 *  - malformed / missing lists never throw and count as zero;
 *  - module-access filtering hides a card a role cannot open;
 *  - the total adds only numeric counts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPendingWork, pendingDeployments, pendingRequisitions, pendingWorkOrders, pendingWorkTotal } from './pendingWork.js';

test('pending status helpers ignore terminal states regardless of case', () => {
  assert.equal(pendingWorkOrders([
    { id: 'WO-1', status: 'Assigned' },
    { id: 'WO-2', status: 'Fulfilled' },
    { id: 'WO-3', status: ' CLOSED ' },
    { id: 'WO-4', status: 'Completed' }
  ]).length, 1);

  assert.equal(pendingDeployments([
    { id: 'D-1', status: 'Pending' },
    { id: 'D-2', status: 'completed' },
    { id: 'D-3', status: 'Cancelled' }
  ]).length, 1);

  assert.equal(pendingRequisitions([
    { id: 'R-1', approval_stage: 'Pending HR' },
    { id: 'R-2', approval_stage: 'Completed' },
    { id: 'R-3', approval_stage: 'rejected' }
  ]).length, 1);
});

test('missing or malformed lists count as zero instead of throwing', () => {
  assert.deepEqual(pendingWorkOrders(null), []);
  assert.deepEqual(pendingDeployments('not-an-array'), []);
  assert.deepEqual(pendingRequisitions(undefined), []);
  const cards = buildPendingWork({});
  assert.equal(pendingWorkTotal(cards), 0);
});

test('buildPendingWork honours canOpen and reports the right counts', () => {
  const cards = buildPendingWork({
    tickets: [
      { id: 'T-1', status: 'Open' },
      { id: 'T-2', status: 'Converted to Work Order' },
      { id: 'T-3', status: 'Resolved' }
    ],
    workOrders: [{ id: 'WO-1', status: 'Assigned' }, { id: 'WO-2', status: 'Fulfilled' }],
    deployments: [{ id: 'D-1', status: 'Pending' }],
    requisitions: [{ id: 'R-1', approval_stage: 'Pending GM' }],
    canOpen: (href) => href !== '/deployments'
  });
  const byId = Object.fromEntries(cards.map((card) => [card.id, card]));
  assert.equal(byId['pending-deployments'], undefined);
  assert.equal(byId['open-tickets'].count, 1);
  assert.equal(byId['pending-work-orders'].count, 1);
  assert.equal(byId['pending-requisitions'].count, 1);
  assert.equal(pendingWorkTotal(cards), 3);
});

test('pendingWorkTotal tolerates missing or non-numeric counts', () => {
  assert.equal(pendingWorkTotal([{ count: 2 }, { count: 'bad' }, {}]), 2);
  assert.equal(pendingWorkTotal(null), 0);
});
