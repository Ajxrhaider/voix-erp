import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import Requisitions from './Requisitions.jsx';

afterEach(() => cleanup());

function renderRequisitions(roles, amount) {
  const contextValue = {
    requisitions: [{
      id: 'REQ-UI-001',
      type: 'Cash',
      requested_by: 'EMP-UI-REQUESTER',
      department: 'Operations',
      purpose: 'Synthetic cash request',
      ...(amount === undefined ? {} : { amount }),
      materials_list: '[]',
      approval_stage: 'Pending Accounting',
      work_order_id: null
    }],
    inventory: [],
    workOrders: [],
    authFetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    refreshSystemData: async () => {},
    hasRole: (allowedRoles = []) => roles.some((role) => [
      ...allowedRoles, 'Management', 'GM', 'Dev'
    ].includes(role))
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
});
