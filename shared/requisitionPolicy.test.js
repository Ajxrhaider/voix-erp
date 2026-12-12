/**
 * Requisition approval policy (tests)
 *
 * These pin the rule the user asked for: accounting opens every requisition,
 * and only the desk that owns a stage can sign it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CASH_REQUISITION_STAGES,
  MATERIALS_REQUISITION_STAGES,
  REQUISITION_STAGE_ROLE,
  canApproveRequisitionStage,
  nextRequisitionStage,
  requisitionProgress,
  describeRequisitionAction
} from './requisitionPolicy.js';

test('only accounting can approve the accounting stage', () => {
  assert.equal(canApproveRequisitionStage(['Accounting'], 'Pending Accounting'), true);
  for (const roles of [['Management'], ['GM'], ['Dev'], ['Admin'], ['HR'], ['Sales']]) {
    assert.equal(canApproveRequisitionStage(roles, 'Pending Accounting'), false,
      `${roles.join(',')} must not open a requisition`);
  }
});

test('management and Dev cannot reach past their own stage', () => {
  // A GM signing the HR step would be two signatures from one desk.
  assert.equal(canApproveRequisitionStage(['GM'], 'Pending HR'), false);
  assert.equal(canApproveRequisitionStage(['Dev'], 'Pending GM'), false);
  assert.equal(canApproveRequisitionStage(['Management'], 'Pending GM'), false);
  assert.equal(canApproveRequisitionStage(['GM'], 'Pending GM'), true);
});

test('inventory issues materials but cannot approve money stages', () => {
  assert.equal(canApproveRequisitionStage(['Inventory'], 'Pending Inventory'), true);
  assert.equal(canApproveRequisitionStage(['Inventory'], 'Pending Accounting'), false);
});

test('a finished or rejected requisition has no approver', () => {
  assert.equal(canApproveRequisitionStage(['Accounting'], 'Completed'), false);
  assert.equal(canApproveRequisitionStage(['Accounting'], 'Rejected'), false);
  assert.equal(canApproveRequisitionStage(['Accounting'], 'Invented Stage'), false);
});

test('a missing or malformed role list approves nothing', () => {
  assert.equal(canApproveRequisitionStage(null, 'Pending Accounting'), false);
  assert.equal(canApproveRequisitionStage(undefined, 'Pending Accounting'), false);
  assert.equal(canApproveRequisitionStage('Accounting', 'Pending Accounting'), false);
});

test('cash finishes at GM, materials finish at Inventory', () => {
  assert.equal(nextRequisitionStage('Pending Accounting', 'Cash'), 'Pending HR');
  assert.equal(nextRequisitionStage('Pending HR', 'Cash'), 'Pending GM');
  assert.equal(nextRequisitionStage('Pending GM', 'Cash'), 'Completed');
  assert.equal(nextRequisitionStage('Pending GM', 'Materials'), 'Pending Inventory');
  assert.equal(nextRequisitionStage('Pending Inventory', 'Materials'), 'Completed');
  assert.equal(nextRequisitionStage('Completed', 'Materials'), null);
});

test('an unknown stage or type does not advance', () => {
  assert.equal(nextRequisitionStage('Pending Moon', 'Cash'), null);
  assert.equal(nextRequisitionStage('Pending GM', 'Something else'), 'Completed');
  assert.equal(nextRequisitionStage(undefined, 'Cash'), null);
});

test('progress reports a usable index and terminal state', () => {
  const cash = requisitionProgress('Pending HR', 'Cash');
  assert.deepEqual(cash.stages, [...CASH_REQUISITION_STAGES]);
  assert.equal(cash.currentIndex, 1);
  assert.equal(cash.isTerminal, false);
  assert.equal(requisitionProgress('Completed', 'Materials').isTerminal, true);
  assert.equal(requisitionProgress('Rejected', 'Cash').isTerminal, true);
  assert.equal(requisitionProgress('Nonsense', 'Cash').currentIndex, -1);
});

test('every stage names the desk that owns it', () => {
  for (const stage of Object.keys(REQUISITION_STAGE_ROLE)) {
    assert.match(describeRequisitionAction(stage, 'Cash'), /Awaiting|Paid/);
  }
  assert.equal(describeRequisitionAction('Pending Inventory', 'Materials'), 'Awaiting Inventory to issue the materials');
  assert.equal(describeRequisitionAction('Rejected', 'Cash'), 'Rejected — no further action');
  assert.equal(describeRequisitionAction('Completed', 'Materials'), 'Issued to the work order');
  assert.equal(describeRequisitionAction('Completed', 'Cash'), 'Paid and posted to the ledger');
  assert.equal(describeRequisitionAction('Pending Moon', 'Cash'), 'Unknown stage');
});

test('both stage lists start at accounting', () => {
  assert.equal(CASH_REQUISITION_STAGES[0], 'Pending Accounting');
  assert.equal(MATERIALS_REQUISITION_STAGES[0], 'Pending Accounting');
});
