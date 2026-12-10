/**
 * Work Orders (UI test)
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import WorkOrders from './WorkOrders.jsx';

afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); });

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

  const fetchResponse = contextValue.authFetch;
  contextValue.authFetch = async (route, options) => {
    const response = await fetchResponse(route, options);
    return options?.consumeResponse ? options.consumeResponse(response) : response;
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

  it('shows the same-tab recovery panel on the work-order page', async () => {
    const key = 'a0292ef9-98c2-4120-a245-86cbb1484801';
    sessionStorage.setItem('voix-requisition-pending:EMP-RECOVERY', key);
    const authFetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ found: false }) }));
    renderWorkOrders(['Customer Service'], '[]', { authFetch, user: { id: 'EMP-RECOVERY' } });
    expect(screen.getByRole('button', { name: /Request Materials/ }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Check previous request status' }));
    expect(await screen.findByText(/may still be processing/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'I checked; dismiss recovery' }));
    expect(screen.getByRole('button', { name: /Request Materials/ }).disabled).toBe(false);
  });

  // Work-order requests use the same authoritative inventory validation as the main form.
  it('explains inventory verification and shows a removed-item rejection', async () => {
    const authFetch = vi.fn(async () => ({ ok: false, status: 409, json: async () => ({ code: 'INVENTORY_ITEM_MISSING', message: 'An inventory item is no longer available. Refresh inventory and review the request before submitting.' }) }));
    renderWorkOrders(['Customer Service'], '[]', { inventory: [{ id: 'INV-REMOVED', item_name: 'Synthetic Cable', qty: 4 }], authFetch });
    fireEvent.click(screen.getByRole('button', { name: /Request Materials/ }));
    expect(screen.getByText(/Item names are verified against inventory/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Add Materials to Request List'), { target: { value: 'INV-REMOVED' } });
    fireEvent.change(screen.getByLabelText('Quantity to request'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Request List' }));
    fireEvent.submit(screen.getByRole('button', { name: 'Submit Requisition' }).closest('form'));
    expect(await screen.findByText(/inventory item is no longer available/i)).toBeTruthy();
    expect(screen.queryByText(/status is unknown/)).toBeNull();
  });

  it.each(['REQUISITION_KEY_CONFLICT', undefined])('retains work-order request key on conflict code %s', async (code) => {
    const key = 'a0292ef9-98c2-4120-a245-86cbb1484801';
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(key);
    const authFetch = vi.fn(async (route) => route.endsWith('/creation-status')
      ? { ok: true, status: 200, json: async () => ({ found: true, id: 'REQ-ORIGINAL', approval_stage: 'Completed' }) }
      : { ok: false, status: 409, json: async () => ({ code, message: 'Conflict' }) });
    renderWorkOrders(['Customer Service'], '[]', { inventory: [{ id: 'INV-UI-REQ', item_name: 'Synthetic cable', qty: 6 }], authFetch, user: { id: 'EMP-CONFLICT' } });
    fireEvent.click(screen.getByRole('button', { name: /Request Materials/ }));
    fireEvent.change(screen.getByLabelText('Add Materials to Request List'), { target: { value: 'INV-UI-REQ' } });
    fireEvent.change(screen.getByLabelText('Quantity to request'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Request List' }));
    const form = screen.getByRole('button', { name: 'Submit Requisition' }).closest('form');
    fireEvent.submit(form);
    expect(await screen.findByText(/Materials request status is unknown/)).toBeTruthy();
    expect(sessionStorage.getItem('voix-requisition-pending:EMP-CONFLICT')).toBe(key);
    fireEvent.submit(form);
    expect(authFetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Check request status' }));
    expect(await screen.findByText(/Saved as REQ-ORIGINAL/)).toBeTruthy();
    expect(authFetch.mock.calls[1][1].headers['Idempotency-Key']).toBe(key);
  });

  it('checks a lost materials request without sending another POST', async () => {
    const key = 'a0292ef9-98c2-4120-a245-86cbb1484801';
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(key);
    const authFetch = vi.fn(async (route) => {
      if (route.endsWith('/creation-status')) return { ok: true, status: 200, json: async () => ({ found: true, id: 'REQ-REPAIRS', approval_stage: 'Completed' }) };
      throw new Error('offline');
    });
    renderWorkOrders(['Customer Service'], '[]', { inventory: [{ id: 'INV-UI-REQ', item_name: 'Synthetic cable', qty: 6 }], authFetch });
    fireEvent.click(screen.getByRole('button', { name: /Request Materials/ }));
    fireEvent.change(screen.getByLabelText('Add Materials to Request List'), { target: { value: 'INV-UI-REQ' } });
    fireEvent.change(screen.getByLabelText('Quantity to request'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Request List' }));
    const form = screen.getByRole('button', { name: 'Submit Requisition' }).closest('form');
    fireEvent.submit(form);
    expect(await screen.findByText(/Materials request status is unknown/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Submit Requisition' }).disabled).toBe(true);
    fireEvent.submit(form);
    expect(authFetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Check request status' }));
    expect(await screen.findByText(/Saved as REQ-REPAIRS · Completed/)).toBeTruthy();
    expect(authFetch.mock.calls[0][1].headers['Idempotency-Key']).toBe(key);
    expect(authFetch.mock.calls[1][1].headers['Idempotency-Key']).toBe(key);
    fireEvent.click(screen.getByRole('button', { name: 'I checked the requisition list; close' }));
    expect(screen.queryByRole('dialog', { name: 'Requisition Materials for WO-UI-001' })).toBeNull();
  });

  it('keeps an absent request status uncertain and supports older servers', async () => {
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('a0292ef9-98c2-4120-a245-86cbb1484801');
    let calls = 0;
    const authFetch = vi.fn(async (route) => {
      if (route.endsWith('/creation-status')) {
        calls += 1;
        return calls === 1 ? { ok: true, json: async () => ({ found: false }) } : { ok: false, status: 404, json: async () => ({}) };
      }
      throw new Error('offline');
    });
    renderWorkOrders(['Customer Service'], '[]', { inventory: [{ id: 'INV-UI-REQ', item_name: 'Synthetic cable', qty: 6 }], authFetch });
    fireEvent.click(screen.getByRole('button', { name: /Request Materials/ }));
    fireEvent.change(screen.getByLabelText('Add Materials to Request List'), { target: { value: 'INV-UI-REQ' } });
    fireEvent.change(screen.getByLabelText('Quantity to request'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Request List' }));
    fireEvent.submit(screen.getByRole('button', { name: 'Submit Requisition' }).closest('form'));
    expect(await screen.findByText(/Materials request status is unknown/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check request status' }));
    expect(await screen.findByText(/may still be processing/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check request status' }));
    expect(await screen.findByText(/Status check unavailable/)).toBeTruthy();
  });

  it('shows saved warnings and refresh failures without claiming submission failed', async () => {
    const authFetch = vi.fn(async () => ({ ok: true, status: 201, json: async () => ({ id: 'REQ-TEST', warnings: ['Saved but live updates failed.'] }) }));
    const refreshSystemData = vi.fn(async () => { throw new Error('offline'); });
    renderWorkOrders(['Customer Service'], '[]', { inventory: [{ id: 'INV-UI-REQ', item_name: 'Synthetic cable', qty: 6 }], authFetch, refreshSystemData });
    fireEvent.click(screen.getByRole('button', { name: /Request Materials/ }));
    fireEvent.change(screen.getByLabelText('Add Materials to Request List'), { target: { value: 'INV-UI-REQ' } });
    fireEvent.change(screen.getByLabelText('Quantity to request'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Request List' }));
    fireEvent.submit(screen.getByRole('button', { name: 'Submit Requisition' }).closest('form'));
    expect(await screen.findByText('Saved but live updates failed.')).toBeTruthy();
    expect(screen.getByText(/request was saved, but the work-order list could not be refreshed/i)).toBeTruthy();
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
