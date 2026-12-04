import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import Requisitions from './Requisitions.jsx';

afterEach(() => cleanup());

function renderRequisitions(roles, amount, materialsList = '[]', type = 'Cash', overrides = {}) {
  const contextValue = {
    requisitions: [{
      id: 'REQ-UI-001',
      type,
      requested_by: 'EMP-UI-REQUESTER',
      department: 'Operations',
      purpose: 'Synthetic cash request',
      ...(amount === undefined ? {} : { amount }),
      materials_list: materialsList,
      approval_stage: 'Pending Accounting',
      work_order_id: null
    }],
    inventory: [],
    workOrders: [],
    authFetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    refreshSystemData: async () => {},
    hasRole: (allowedRoles = []) => roles.some((role) => [
      ...allowedRoles, 'Management', 'GM', 'Dev'
    ].includes(role)),
    ...overrides
  };

  render(
    <FeedbackProvider>
      <AppContext.Provider value={contextValue}>
        <Requisitions />
      </AppContext.Provider>
    </FeedbackProvider>
  );
}

describe('requisition amount projection', () => {
  it('renders a restricted label instead of an undisclosed cash amount', () => {
    renderRequisitions(['Sales']);

    expect(screen.getByText('Amount restricted')).toBeTruthy();
    expect(screen.queryByText('₦123,456.75')).toBeNull();
  });

  it('shows the cash amount to an authorized approval role', () => {
    renderRequisitions(['Accounting'], 123456.75);

    expect(screen.getByText('₦123,456.75')).toBeTruthy();
    expect(screen.queryByText('Amount restricted')).toBeNull();
  });

  it('renders a materials requisition with a safe empty list when stored JSON is malformed', () => {
    renderRequisitions(['Sales'], undefined, '{broken', 'Materials');

    expect(screen.getByText('REQ-UI-001')).toBeTruthy();
    expect(screen.getByText('Synthetic cash request')).toBeTruthy();
  });

  it('filters pending requests by approval stage and keeps the export scoped to the filtered list', () => {
    const requests = [
      { id: 'REQ-UI-001', type: 'Cash', requested_by: 'EMP-UI-REQUESTER', department: 'Operations', purpose: 'Synthetic cash request', materials_list: '[]', approval_stage: 'Pending Accounting', work_order_id: null },
      { id: 'REQ-UI-002', type: 'Materials', requested_by: 'EMP-UI-FIBER', department: 'Fiber', purpose: 'Replenish synthetic drop cable', materials_list: '[{"itemName":"Drop cable","qty":2}]', approval_stage: 'Pending Inventory', work_order_id: 'WO-UI-002' }
    ];
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', { requisitions: requests });

    expect(screen.getByText('Showing 2 of 2 pending requests')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export CSV (2 rows)' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filter requisitions by approval stage'), { target: { value: 'stage:pending inventory' } });

    expect(screen.getByText('Showing 1 of 2 pending requests')).toBeTruthy();
    expect(screen.getByText('REQ-UI-002')).toBeTruthy();
    expect(screen.queryByText('REQ-UI-001')).toBeNull();
    expect(screen.getByRole('button', { name: 'Export CSV (1 rows)' })).toBeTruthy();
  });
});
