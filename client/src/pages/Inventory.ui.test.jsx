import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import Inventory from './Inventory.jsx';

afterEach(() => cleanup());

function renderInventory(roles, item, requisitions = []) {
  const contextValue = {
    inventory: [item],
    requisitions,
    authFetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    refreshSystemData: async () => {},
    hasRole: (allowedRoles = []) => roles.some((role) => [
      ...allowedRoles, 'Management', 'GM', 'Dev'
    ].includes(role))
  };

  render(
    <FeedbackProvider>
      <AppContext.Provider value={contextValue}>
        <Inventory />
      </AppContext.Provider>
    </FeedbackProvider>
  );
}

describe('inventory field projection rendering', () => {
  it('renders only stock fields when the caller receives the operational projection', () => {
    renderInventory(['Sales'], { id: 'INV-UI-001', item_name: 'Synthetic Drop Cable', qty: 12 });

    expect(screen.getByText('Synthetic Drop Cable')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.queryByText('Unit Cost')).toBeNull();
    expect(screen.queryByText('Category')).toBeNull();
    expect(screen.queryByText(/₦/)).toBeNull();
  });

  it('renders cost and stock-threshold fields for inventory/finance viewers', () => {
    renderInventory(['Accounting'], {
      id: 'INV-UI-001',
      item_name: 'Synthetic Drop Cable',
      category: 'Passive Fiber',
      qty: 12,
      unit_cost: 5400,
      min_alert_qty: 3
    });

    expect(screen.getByText('Unit Cost')).toBeTruthy();
    expect(screen.getByText('Passive Fiber')).toBeTruthy();
    expect(screen.getByText('₦5,400')).toBeTruthy();
    expect(screen.getByText('HEALTHY')).toBeTruthy();
  });

  it('keeps the pending-issuance card usable when legacy material JSON is malformed', () => {
    renderInventory(['Inventory'], { id: 'INV-UI-001', item_name: 'Synthetic Drop Cable', qty: 12 }, [{
      id: 'REQ-UI-MALFORMED',
      type: 'Materials',
      approval_stage: 'Pending Inventory',
      purpose: 'Malformed legacy allocation',
      materials_list: '{broken'
    }]);

    expect(screen.getByText('Pending Material Issuances')).toBeTruthy();
    expect(screen.getByText('Malformed legacy allocation')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Issue Materials' })).toBeTruthy();
  });
});
