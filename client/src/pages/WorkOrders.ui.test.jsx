import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import WorkOrders from './WorkOrders.jsx';

afterEach(() => cleanup());

function renderWorkOrders(roles, assignedMaterials = '[]', overrides = {}) {
  const contextValue = {
    workOrders: [{
      id: 'WO-UI-001',
      ticket_id: 'TKT-UI-001',
      team_id: 'TEAM-UI-001',
      objective: 'Synthetic fiber repair',
      location: 'Ikeja, Lagos',
      assigned_materials: assignedMaterials,
      status: 'Assigned'
    }],
    inventory: [],
    teams: [],
    authFetch: async () => ({ ok: true, json: async () => ({}) }),
    refreshSystemData: async () => {},
    hasRole: (allowedRoles = []) => roles.some((role) => [
      ...allowedRoles, 'Management', 'GM', 'Dev'
    ].includes(role)),
    ...overrides
  };

  render(
    <FeedbackProvider>
      <AppContext.Provider value={contextValue}>
        <WorkOrders />
      </AppContext.Provider>
    </FeedbackProvider>
  );
}

describe('work-order completion controls', () => {
  it('lets Customer Service request materials without completing field work', () => {
    renderWorkOrders(['Customer Service']);

    expect(screen.getByRole('button', { name: /Request Materials/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Mark Fulfilled/ })).toBeNull();
  });

  it('shows completion controls to field operations roles', () => {
    renderWorkOrders(['Fiber']);

    expect(screen.getByRole('button', { name: /Mark Fulfilled/ })).toBeTruthy();
  });

  it('renders work orders with malformed legacy allocations without crashing', () => {
    renderWorkOrders(['Fiber'], '{broken');

    expect(screen.getByText('Synthetic fiber repair')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Mark Fulfilled/ })).toBeTruthy();
  });

  it('filters work orders without hiding completed records by default and exports the displayed rows', () => {
    const assigned = {
      id: 'WO-UI-001', ticket_id: 'TKT-UI-001', team_id: 'TEAM-UI-001', objective: 'Synthetic fiber repair',
      location: 'Ikeja, Lagos', assigned_materials: '[]', status: 'Assigned'
    };
    const fulfilled = {
      ...assigned, id: 'WO-UI-002', ticket_id: 'TKT-UI-002', objective: 'Completed synthetic repair', status: 'Fulfilled'
    };
    renderWorkOrders(['Fiber'], '[]', { workOrders: [assigned, fulfilled] });

    expect(screen.getByText('Showing 2 of 2 work orders')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export CSV (2 rows)' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filter work orders by status'), { target: { value: 'status:fulfilled' } });

    expect(screen.getByText('Showing 1 of 2 work orders')).toBeTruthy();
    expect(screen.getByText('Completed synthetic repair')).toBeTruthy();
    expect(screen.queryByText('Synthetic fiber repair')).toBeNull();
    expect(screen.getByRole('button', { name: 'Export CSV (1 rows)' })).toBeTruthy();
  });

  it('rejects unsafe inventory quantities in the requisition UI before posting', () => {
    const authFetch = vi.fn();
    renderWorkOrders(['Customer Service'], '[]', {
      inventory: [{ id: 'INV-UI-REQ-002', item_name: 'Synthetic drop cable', qty: 6 }],
      authFetch
    });

    fireEvent.click(screen.getByRole('button', { name: /Request Materials/ }));
    fireEvent.change(screen.getByLabelText('Add Materials to Request List'), { target: { value: 'INV-UI-REQ-002' } });
    fireEvent.change(screen.getByPlaceholderText('Qty'), { target: { value: '9007199254740992' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Request List' }));

    expect(screen.getByRole('alert').textContent).toMatch(/positive whole-number quantity/i);
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('rejects work orders whose combined issued quantity exceeds the safe integer limit', () => {
    const inventory = [{ id: 'INV-UI-UNSAFE-ISSUE-001', item_name: 'Synthetic drop cable', qty: 6 }];
    const assignedMaterials = JSON.stringify([
      { itemId: 'INV-UI-UNSAFE-ISSUE-001', itemName: 'Synthetic drop cable', qty: Number.MAX_SAFE_INTEGER },
      { itemId: 'INV-UI-UNSAFE-ISSUE-001', itemName: 'Synthetic drop cable', qty: 1 }
    ]);
    renderWorkOrders(['Fiber'], assignedMaterials, { inventory });

    fireEvent.click(screen.getByRole('button', { name: /Mark Fulfilled/ }));
    fireEvent.change(screen.getByLabelText('Record Leftover Materials'), { target: { value: 'INV-UI-UNSAFE-ISSUE-001' } });
    fireEvent.change(screen.getByLabelText('Leftover quantity'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log Leftover Material' }));

    expect(screen.getByRole('alert').textContent)
      .toContain('The issued material quantity exceeds the supported inventory limit.');
  });

  it('locks the requisition form while a materials request is pending', async () => {
    let resolveRequest;
    const authFetch = vi.fn(() => new Promise((resolve) => { resolveRequest = resolve; }));
    const refreshSystemData = vi.fn(async () => {});
    renderWorkOrders(['Customer Service'], '[]', {
      inventory: [{ id: 'INV-UI-REQ-001', item_name: 'Synthetic drop cable', qty: 6 }],
      authFetch,
      refreshSystemData
    });

    fireEvent.click(screen.getByRole('button', { name: /Request Materials/ }));
    expect(await screen.findByRole('dialog', { name: 'Requisition Materials for WO-UI-001' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Add Materials to Request List'), { target: { value: 'INV-UI-REQ-001' } });
    fireEvent.change(screen.getByPlaceholderText('Qty'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Request List' }));

    const form = screen.getByRole('button', { name: 'Submit Requisition' }).closest('form');
    fireEvent.submit(form);
    expect(await screen.findByRole('button', { name: 'Submitting…' })).toBeTruthy();
    expect(form.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('button', { name: 'Cancel' }).disabled).toBe(true);
    fireEvent.submit(form);

    expect(authFetch.mock.calls.filter(([route]) => route === '/api/inventory/requisitions')).toHaveLength(1);
    await act(async () => {
      resolveRequest({ ok: true, json: async () => ({ id: 'REQ-UI-001' }) });
    });

    expect(screen.queryByRole('dialog', { name: 'Requisition Materials for WO-UI-001' })).toBeNull();
    expect(refreshSystemData).toHaveBeenCalledTimes(1);
  });

  it('locks work-order completion and prevents duplicate stock-reconciliation calls', async () => {
    let resolveCompletion;
    const authFetch = vi.fn(() => new Promise((resolve) => { resolveCompletion = resolve; }));
    const refreshSystemData = vi.fn(async () => {});
    const issuedMaterials = JSON.stringify([
      { itemId: 'INV-UI-RETURN-001', itemName: 'Synthetic drop cable', qty: 2 }
    ]);
    renderWorkOrders(['Fiber'], issuedMaterials, { authFetch, refreshSystemData });

    fireEvent.click(screen.getByRole('button', { name: /Mark Fulfilled/ }));
    expect(await screen.findByRole('dialog', { name: 'Complete Work Order WO-UI-001' })).toBeTruthy();
    const form = screen.getByRole('button', { name: 'Mark WO Fulfilled' }).closest('form');
    fireEvent.submit(form);
    expect(await screen.findByRole('button', { name: 'Completing…' })).toBeTruthy();
    expect(form.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('button', { name: 'Cancel' }).disabled).toBe(true);
    fireEvent.submit(form);

    expect(authFetch.mock.calls.filter(([route]) => route === '/api/tickets/work-orders/WO-UI-001/complete')).toHaveLength(1);
    await act(async () => {
      resolveCompletion({ ok: true, json: async () => ({ message: 'Work order fulfilled.' }) });
    });

    expect(screen.queryByRole('dialog', { name: 'Complete Work Order WO-UI-001' })).toBeNull();
    expect(refreshSystemData).toHaveBeenCalledTimes(1);
  });
});
