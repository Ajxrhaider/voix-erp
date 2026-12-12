/**
 * Inventory (UI test)
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    hasRole: (allowedRoles = []) => roles.some((role) => allowedRoles.includes(role))
      || roles.some((role) => ['Management', 'GM', 'Dev'].includes(role)),
    // Issuance is gated on exact roles: supervisors cannot sign for inventory.
    hasAssignedRole: (allowedRoles = []) => roles.some((role) => allowedRoles.includes(role)),
    ...contextOverrides
  };

  const fetchResponse = contextValue.authFetch;
  contextValue.authFetch = async (route, options) => {
    const response = await fetchResponse(route, options);
    return options?.consumeResponse ? options.consumeResponse(response) : response;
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
    const authFetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: item.id, counted_qty: 10, changed: true, message: 'Stock count reconciled.' }) }));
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

  it('prevents duplicate counts and reports committed warnings and refresh failures', async () => {
    const item = { id: 'INV-COUNT-PENDING', item_name: 'Synthetic Count', qty: 12 };
    let resolveCount;
    const authFetch = vi.fn(() => new Promise((resolve) => { resolveCount = resolve; }));
    const refreshSystemData = vi.fn(async () => { throw new Error('offline'); });
    renderInventory(['Inventory'], item, [], [item], { authFetch, refreshSystemData });
    fireEvent.click(screen.getByRole('button', { name: `Count stock: ${item.item_name}` }));
    fireEvent.change(screen.getByLabelText('Physically counted quantity'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Reason for adjustment'), { target: { value: 'Physical count' } });
    const form = screen.getByRole('button', { name: 'Save stock count' }).closest('form');
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: 'Reconcile stock count' }).getAttribute('aria-busy')).toBe('true');
    expect(screen.getByLabelText('Physically counted quantity').closest('fieldset').disabled).toBe(true);
    await act(async () => resolveCount({ ok: true, status: 200, json: async () => ({ id: item.id, changed: true, counted_qty: 10, warnings: ['Live updates failed.'] }) }));
    expect(screen.queryByRole('dialog', { name: 'Reconcile stock count' })).toBeNull();
    expect(screen.getByText('Live updates failed.')).toBeTruthy();
    expect(screen.getByText(/stock count was saved, but inventory could not be refreshed/i)).toBeTruthy();
  });

  it('shows a definite stale-count rejection without claiming a save', async () => {
    const item = { id: 'INV-COUNT-STALE', item_name: 'Synthetic Stale Count', qty: 12 };
    const authFetch = vi.fn(async () => ({ ok: false, status: 409, json: async () => ({ message: 'Stock changed. Refresh and recount.' }) }));
    renderInventory(['Inventory'], item, [], [item], { authFetch });
    fireEvent.click(screen.getByRole('button', { name: `Count stock: ${item.item_name}` }));
    fireEvent.change(screen.getByLabelText('Reason for adjustment'), { target: { value: 'Physical count' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Save stock count' }).closest('form'));
    expect(await screen.findByText('Stock changed. Refresh and recount.')).toBeTruthy();
    expect(screen.queryByText(/status is unknown/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel' }).disabled).toBe(false);
  });

  it('locks a count with an unknown outcome until the operator acknowledges review', async () => {
    const item = { id: 'INV-COUNT-UNKNOWN', item_name: 'Synthetic Uncertain Count', qty: 12 };
    const authFetch = vi.fn(async () => { throw new Error('offline'); });
    renderInventory(['Inventory'], item, [], [item], { authFetch });
    fireEvent.click(screen.getByRole('button', { name: `Count stock: ${item.item_name}` }));
    fireEvent.change(screen.getByLabelText('Reason for adjustment'), { target: { value: 'Physical count' } });
    const form = screen.getByRole('button', { name: 'Save stock count' }).closest('form');
    fireEvent.submit(form);
    expect(await screen.findByText(/Stock count status is unknown/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save stock count' }).disabled).toBe(true);
    fireEvent.submit(form);
    expect(authFetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /I checked stock and audit history/ }));
    expect(screen.queryByRole('dialog', { name: 'Reconcile stock count' })).toBeNull();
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
    expect(screen.queryByText(/NGN /)).toBeNull();
  });

  it('does not show the procurement action to stock controllers who cannot post expenses', () => {
    const item = { id: 'INV-UI-PERMISSION', item_name: 'Synthetic Permission Stock', qty: 4, is_low_stock: 0 };
    renderInventory(['Inventory'], item);

    expect(screen.queryByRole('button', { name: /Add Stock/ })).toBeNull();
    expect(screen.getByRole('button', { name: `Count stock: ${item.item_name}` })).toBeTruthy();
  });

  it('previews the expense ledger total and constrains new-stock currency inputs', () => {
    const item = { id: 'INV-UI-PROCURE', item_name: 'Synthetic Procurement Item', qty: 4, is_low_stock: 0 };
    renderInventory(['Accounting'], item);
    fireEvent.click(screen.getByRole('button', { name: /Add Stock/ }));

    const quantityInput = screen.getByLabelText('Quantity');
    const unitCostInput = screen.getByLabelText('Cost per unit (NGN)');
    expect(quantityInput.min).toBe('1');
    expect(quantityInput.step).toBe('1');
    expect(unitCostInput.min).toBe('0.01');
    expect(unitCostInput.step).toBe('0.01');

    fireEvent.change(quantityInput, { target: { value: '3' } });
    fireEvent.change(unitCostInput, { target: { value: '12.34' } });
    expect(screen.getByText('Total expense to post: NGN 37.02')).toBeTruthy();
  });

  it('prevents duplicate procurement posts and distinguishes a saved item from refresh failures', async () => {
    const item = { id: 'INV-UI-PROCURE-PENDING', item_name: 'Synthetic Pending Procurement', qty: 4, is_low_stock: 0 };
    let resolveCreate;
    const authFetch = vi.fn(() => new Promise((resolve) => { resolveCreate = resolve; }));
    const refreshSystemData = vi.fn(async () => { throw new Error('Synthetic refresh failure'); });
    renderInventory(['Accounting'], item, [], [item], { authFetch, refreshSystemData });

    fireEvent.click(screen.getByRole('button', { name: /Add Stock/ }));
    const dialog = screen.getByRole('dialog', { name: 'Procure New Stock' });
    fireEvent.change(screen.getByLabelText('Item Name'), { target: { value: 'Synthetic Pending Procurement' } });
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Cost per unit (NGN)'), { target: { value: '10.99' } });
    const form = screen.getByRole('button', { name: 'Add & Post Expense' }).closest('form');
    fireEvent.submit(form);

    expect(await screen.findByRole('button', { name: 'Adding stock…' })).toBeTruthy();
    expect(dialog.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('button', { name: 'Cancel' }).disabled).toBe(true);
    fireEvent.submit(form);
    expect(authFetch).toHaveBeenCalledTimes(1);

    await act(async () => resolveCreate({ ok: true, status: 201, json: async () => ({ id: 'INV-UI-PROCURE-PENDING' }) }));
    expect(refreshSystemData).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Procure New Stock' })).toBeNull();
    expect(screen.getByText(/Stock and expense were saved, but inventory could not be refreshed/)).toBeTruthy();
  });

  it.each([
    ['network failure', async () => { throw new Error('offline'); }],
    ['server error', async () => ({ ok: false, status: 500, json: async () => ({ message: 'server error' }) })],
    ['malformed success', async () => ({ ok: true, status: 201, json: async () => ({}) })]
  ])('blocks another procurement after %s until the operator reviews the result', async (_label, request) => {
    const item = { id: 'INV-UI-UNKNOWN', item_name: 'Existing stock', qty: 1 };
    const authFetch = vi.fn(request);
    renderInventory(['Accounting'], item, [], [item], { authFetch });
    fireEvent.click(screen.getByRole('button', { name: /Add Stock/ }));
    fireEvent.change(screen.getByLabelText('Item Name'), { target: { value: 'Synthetic Uncertain Stock' } });
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Cost per unit (NGN)'), { target: { value: '10.99' } });
    const form = screen.getByRole('button', { name: 'Add & Post Expense' }).closest('form');
    fireEvent.submit(form);
    expect(await screen.findByText(/Procurement status is unknown/)).toBeTruthy();
    expect(screen.getByLabelText('Item Name').value).toBe('Synthetic Uncertain Stock');
    expect(screen.getByRole('button', { name: 'Add & Post Expense' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Cancel' }).disabled).toBe(true);
    fireEvent.submit(form);
    expect(authFetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /I checked inventory and the expense ledger/ }));
    expect(screen.queryByRole('dialog', { name: 'Procure New Stock' })).toBeNull();
  });

  it('shows a definite validation rejection and allows correction', async () => {
    const item = { id: 'INV-UI-REJECT', item_name: 'Existing', qty: 1 };
    const authFetch = vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ message: 'Invalid quantity.' }) }));
    renderInventory(['Accounting'], item, [], [item], { authFetch });
    fireEvent.click(screen.getByRole('button', { name: /Add Stock/ }));
    fireEvent.submit(screen.getByRole('button', { name: 'Add & Post Expense' }).closest('form'));
    expect(await screen.findByText('Invalid quantity.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add & Post Expense' }).disabled).toBe(false);
  });

  it('surfaces live-update warnings after a successful procurement', async () => {
    const item = { id: 'INV-UI-WARNING', item_name: 'Existing', qty: 1 };
    const authFetch = vi.fn(async () => ({ ok: true, status: 201, json: async () => ({ id: 'INV-NEW', warnings: ['Live updates failed after saving.'] }) }));
    renderInventory(['Accounting'], item, [], [item], { authFetch });
    fireEvent.click(screen.getByRole('button', { name: /Add Stock/ }));
    fireEvent.submit(screen.getByRole('button', { name: 'Add & Post Expense' }).closest('form'));
    expect(await screen.findByText('Live updates failed after saving.')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Procure New Stock' })).toBeNull();
  });

  it('resets a cancelled procurement draft before the next stock item', () => {
    const item = { id: 'INV-UI-PROCURE-RESET', item_name: 'Synthetic Procurement Draft', qty: 4, is_low_stock: 0 };
    renderInventory(['Accounting'], item);
    fireEvent.click(screen.getByRole('button', { name: /Add Stock/ }));
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Cost per unit (NGN)'), { target: { value: '3.20' } });
    expect(screen.getByText('Total expense to post: NGN 12.80')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: /Add Stock/ }));
    expect(screen.getByLabelText('Quantity').value).toBe('');
    expect(screen.getByLabelText('Cost per unit (NGN)').value).toBe('');
    expect(screen.getByText(/Enter a supported whole quantity and unit cost/)).toBeTruthy();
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
    expect(screen.getByText('NGN 5,400.00')).toBeTruthy();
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
