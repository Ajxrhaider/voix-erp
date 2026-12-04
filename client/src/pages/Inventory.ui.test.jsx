import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import Inventory from './Inventory.jsx';

afterEach(() => cleanup());

function renderInventory(roles, item, requisitions = [], inventoryRows = [item], contextOverrides = {}) {
  const contextValue = {
    inventory: inventoryRows,
    requisitions,
    authFetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    refreshSystemData: async () => {},
    hasRole: (allowedRoles = []) => roles.some((role) => [
      ...allowedRoles, 'Management', 'GM', 'Dev'
    ].includes(role)),
    ...contextOverrides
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
  it('uses the safe API low-stock signal for operational users without exposing thresholds', () => {
    const lowStock = { id: 'INV-UI-LOW', item_name: 'Synthetic Low Stock Splitter', qty: 1, is_low_stock: 1 };
    const healthy = { id: 'INV-UI-HEALTHY', item_name: 'Synthetic Healthy Router', qty: 8, is_low_stock: 0 };
    renderInventory(['Sales'], lowStock, [], [lowStock, healthy]);

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter inventory by stock status' }), { target: { value: 'low' } });
    expect(screen.getByText(lowStock.item_name)).toBeTruthy();
    expect(screen.queryByText(healthy.item_name)).toBeNull();
    expect(screen.getByText('Showing 1 of 2 items')).toBeTruthy();
  });

  it('allows inventory staff to submit a reasoned physical stock count', async () => {
    const item = { id: 'INV-UI-COUNT', item_name: 'Synthetic Stocktake Cable', qty: 12, is_low_stock: 0 };
    const authFetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ message: 'Stock count reconciled.' }) }));
    const refreshSystemData = vi.fn(async () => {});
    renderInventory(['Inventory'], item, [], [item], { authFetch, refreshSystemData });

    fireEvent.click(screen.getByRole('button', { name: `Count stock: ${item.item_name}` }));
    fireEvent.change(screen.getByLabelText('Physically counted quantity'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Reason for adjustment'), { target: { value: 'Quarterly physical count' } });
    expect(screen.getByText(/Adjustment:/).textContent).toContain('-2');
    fireEvent.click(screen.getByRole('button', { name: 'Save stock count' }));

    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));
    expect(authFetch.mock.calls[0][0]).toBe('/api/inventory/INV-UI-COUNT/adjust');
    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toEqual({ counted_qty: '10', reason: 'Quarterly physical count', expected_qty: 12 });
    expect(refreshSystemData).toHaveBeenCalledTimes(1);
  });

  it('prevents duplicate material-issuance clicks while the request is in flight', async () => {
    const item = { id: 'INV-UI-ISSUE', item_name: 'Synthetic Issue Cable', qty: 8, is_low_stock: 0 };
    const requisition = {
      id: 'REQ-UI-ISSUE',
      type: 'Materials',
      approval_stage: 'Pending Inventory',
      purpose: 'Repair a synthetic field fault',
      materials_list: JSON.stringify([{ itemName: item.item_name, qty: 2 }])
    };
    let resolveIssue;
    const authFetch = vi.fn(() => new Promise((resolve) => { resolveIssue = resolve; }));
    const refreshSystemData = vi.fn(async () => {});
    renderInventory(['Inventory'], item, [requisition], [item], { authFetch, refreshSystemData });

    fireEvent.click(screen.getByRole('button', { name: 'Issue Materials' }));
    const issuingButton = screen.getByRole('button', { name: 'Issuing…' });
    expect(issuingButton.disabled).toBe(true);
    fireEvent.click(issuingButton);
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toEqual({ expected_stage: 'Pending Inventory' });

    resolveIssue({ ok: true, status: 200, json: async () => ({ message: 'Materials issued.' }) });
    await waitFor(() => expect(refreshSystemData).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Issue Materials' }).disabled).toBe(false));
  });

  it('renders only stock fields when the caller receives the operational projection', () => {
    renderInventory(['Sales'], { id: 'INV-UI-001', item_name: 'Synthetic Drop Cable', qty: 12 });

    expect(screen.getByText('Synthetic Drop Cable')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.queryByText('Unit Cost')).toBeNull();
    expect(screen.queryByText('Category')).toBeNull();
    expect(screen.queryByText(/₦/)).toBeNull();
  });

  it('previews the expense ledger total and constrains new-stock currency inputs', () => {
    const item = { id: 'INV-UI-PROCURE', item_name: 'Synthetic Procurement Item', qty: 4, is_low_stock: 0 };
    renderInventory(['Accounting'], item);
    fireEvent.click(screen.getByRole('button', { name: /Add Stock/ }));

    const quantityInput = screen.getByLabelText('Quantity');
    const unitCostInput = screen.getByLabelText('Cost/Unit (₦)');
    expect(quantityInput.min).toBe('1');
    expect(quantityInput.step).toBe('1');
    expect(unitCostInput.min).toBe('0.01');
    expect(unitCostInput.step).toBe('0.01');

    fireEvent.change(quantityInput, { target: { value: '3' } });
    fireEvent.change(unitCostInput, { target: { value: '12.34' } });
    expect(screen.getByText('Total expense to post: ₦37.02')).toBeTruthy();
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
