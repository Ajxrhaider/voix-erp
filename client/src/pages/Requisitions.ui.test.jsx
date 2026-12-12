/**
 * Requisitions (UI test)
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import Requisitions from './Requisitions.jsx';

afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); });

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
    // The page gates approval buttons on the signed-in user's roles, parsed from
    // the same values the API returns, so the fixture needs them.
    user: { id: 'EMP-UI-REVIEWER', roles: JSON.stringify(roles) },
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
        <Requisitions />
      </AppContext.Provider>
    </FeedbackProvider>
  );
}

describe('requisition amount projection', () => {
  it('renders a restricted label instead of an undisclosed cash amount', () => {
    renderRequisitions(['Sales']);

    expect(screen.getByText('Amount restricted')).toBeTruthy();
    expect(screen.queryByText('NGN 123,456.75')).toBeNull();
  });

  it('shows the cash amount to an authorized approval role', () => {
    renderRequisitions(['Accounting'], 123456.75);

    expect(screen.getByText('NGN 123,456.75')).toBeTruthy();
    expect(screen.queryByText('Amount restricted')).toBeNull();
  });

  it('renders a materials requisition with a safe empty list when stored JSON is malformed', () => {
    renderRequisitions(['Sales'], undefined, '{broken', 'Materials');

    expect(screen.getByText('REQ-UI-001')).toBeTruthy();
    expect(screen.getByText('Synthetic cash request')).toBeTruthy();
  });

  it('warns requesters when a selected material is below its replenishment threshold', () => {
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', {
      inventory: [{ id: 'INV-LOW-UI', item_name: 'Synthetic Drop Cable', qty: 2, is_low_stock: 1 }]
    });

    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Requisition Type' }), { target: { value: 'Materials' } });
    const inventorySelect = screen.getByRole('combobox', { name: 'Select inventory item' });
    expect(inventorySelect.options[1].textContent).toContain('LOW STOCK');
    fireEvent.change(inventorySelect, { target: { value: 'INV-LOW-UI' } });

    expect(screen.getByText(/Low stock: only 2 currently available/)).toBeTruthy();
    expect(screen.getByText(/approval will recheck live stock/)).toBeTruthy();
  });

  // A stale browser list must show the server rejection without treating it as a lost response.
  it('explains inventory verification and shows a stale-item rejection for review', async () => {
    const authFetch = vi.fn(async () => ({ ok: false, status: 409, json: async () => ({ code: 'INVENTORY_ITEM_MISSING', message: 'An inventory item is no longer available. Refresh inventory and review the request before submitting.' }) }));
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', { inventory: [{ id: 'INV-UI-REMOVED', item_name: 'Synthetic Cable', qty: 4 }], authFetch });
    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Requisition Type' }), { target: { value: 'Materials' } });
    expect(screen.getByText(/Item names are verified against inventory/)).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Select inventory item' }), { target: { value: 'INV-UI-REMOVED' } });
    fireEvent.change(screen.getByPlaceholderText('Qty'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    fireEvent.submit(screen.getByRole('button', { name: 'Submit Request' }).closest('form'));
    expect(await screen.findByText(/inventory item is no longer available/i)).toBeTruthy();
    expect(screen.queryByText(/status is unknown/)).toBeNull();
  });

  it('locks both approval actions while saving and submits the stage the reviewer saw', async () => {
    let resolveAction;
    const authFetch = vi.fn(() => new Promise((resolve) => { resolveAction = resolve; }));
    const refreshSystemData = vi.fn(async () => {});
    renderRequisitions(['Accounting'], 1234, '[]', 'Cash', { authFetch, refreshSystemData });

    fireEvent.click(screen.getByRole('button', { name: 'Sign & Approve' }));
    const approvingButton = screen.getByRole('button', { name: 'Approving…' });
    const rejectingButton = screen.getByRole('button', { name: 'Reject' });
    expect(approvingButton.disabled).toBe(true);
    expect(rejectingButton.disabled).toBe(true);
    fireEvent.click(approvingButton);
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toEqual({ expected_stage: 'Pending Accounting' });

    resolveAction({ ok: true, status: 200, json: async () => ({ message: 'Saved' }) });
    await waitFor(() => expect(refreshSystemData).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign & Approve' }).disabled).toBe(false));
  });

  it.each(['approve', 'reject'])('shows committed %s and live-update warning', async (action) => {
    const authFetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ message: 'Saved', warnings: ['The decision was saved, but live updates could not be sent to other sessions.'] }) }));
    const refreshSystemData = vi.fn(async () => {});
    renderRequisitions(['Accounting'], 1234, '[]', 'Cash', { authFetch, refreshSystemData });
    fireEvent.click(screen.getByRole('button', { name: action === 'approve' ? 'Sign & Approve' : 'Reject' }));
    if (action === 'reject') {
      expect(await screen.findByText(/notification email will be attempted/i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Reject requisition' }));
    }
    expect(await screen.findByText(/decision was saved, but live updates/i)).toBeTruthy();
    expect(await screen.findByText(action === 'approve' ? 'Requisition approved.' : 'Requisition rejected.')).toBeTruthy();
    await waitFor(() => expect(refreshSystemData).toHaveBeenCalledTimes(1));
  });

  it.each(['approve', 'reject'])('blocks repeat %s after a lost decision response until review', async (action) => {
    const authFetch = vi.fn(async (route) => {
      if (route.endsWith('/status')) return { ok: true, status: 200, json: async () => ({ id: 'REQ-UI-001', approval_stage: 'Completed' }) };
      throw new Error('connection lost');
    });
    renderRequisitions(['Accounting'], 1234, '[]', 'Cash', { authFetch });
    fireEvent.click(screen.getByRole('button', { name: action === 'approve' ? 'Sign & Approve' : 'Reject' }));
    if (action === 'reject') fireEvent.click(await screen.findByRole('button', { name: 'Reject requisition' }));
    const warning = await screen.findByRole('region', { name: 'Uncertain decision for REQ-UI-001' });
    expect(warning.textContent).toMatch(/outcome.*unknown/i);
    expect(screen.getByRole('button', { name: 'Sign & Approve' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Reject' }).disabled).toBe(true);
    expect(typeof authFetch.mock.calls[0][1].consumeResponse).toBe('function');
    fireEvent.click(screen.getByRole('button', { name: 'Check decision status' }));
    expect(await screen.findByText(/Current stage: Completed/)).toBeTruthy();
    expect(screen.getByText(/may still be processing/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'I reviewed; dismiss warning' }));
    expect(screen.getByRole('button', { name: 'Sign & Approve' }).disabled).toBe(false);
  });

  it('keeps a malformed successful response uncertain and does not treat an unavailable check as proof of failure', async () => {
    const authFetch = vi.fn(async (route) => route.endsWith('/status')
      ? { ok: false, status: 404, json: async () => ({ message: 'Missing' }) }
      : { ok: true, status: 200, json: async () => ({}) });
    renderRequisitions(['Accounting'], 1234, '[]', 'Cash', { authFetch });
    fireEvent.click(screen.getByRole('button', { name: 'Sign & Approve' }));
    await screen.findByRole('region', { name: 'Uncertain decision for REQ-UI-001' });
    fireEvent.click(screen.getByRole('button', { name: 'Check decision status' }));
    expect(await screen.findByText(/Status unavailable/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign & Approve' }).disabled).toBe(true);
  });

  it('shows a definite decision rejection without blocking review actions', async () => {
    const authFetch = vi.fn(async () => ({ ok: false, status: 409, json: async () => ({ message: 'Stage changed. Refresh first.' }) }));
    renderRequisitions(['Accounting'], 1234, '[]', 'Cash', { authFetch });
    fireEvent.click(screen.getByRole('button', { name: 'Sign & Approve' }));
    expect(await screen.findByText('Stage changed. Refresh first.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Uncertain decision for REQ-UI-001' })).toBeNull();
  });

  it('previews a cash request and prevents duplicate submissions while saving', async () => {
    let resolveRequest;
    const authFetch = vi.fn(() => new Promise((resolve) => { resolveRequest = resolve; }));
    const refreshSystemData = vi.fn(async () => {});
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', { authFetch, refreshSystemData });

    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));
    fireEvent.change(screen.getByPlaceholderText('Detailed justification...'), { target: { value: 'Emergency line repair' } });
    fireEvent.change(screen.getByLabelText('Amount Requested'), { target: { value: '1234.50' } });
    expect(screen.getByText(/Cash request: NGN 1,234.50/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Submit Request' }));
    const submittingButton = screen.getByRole('button', { name: 'Submitting…' });
    expect(submittingButton.disabled).toBe(true);
    fireEvent.click(submittingButton);
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toMatchObject({
      type: 'Cash', purpose: 'Emergency line repair', amount: '1234.50'
    });

    resolveRequest({ ok: true, status: 201, json: async () => ({ id: 'REQ-UI-CASH' }) });
    await waitFor(() => expect(refreshSystemData).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Submit Requisition' })).toBeNull());
  });

  it.each([
    ['network interruption', async () => { throw new Error('offline'); }],
    ['server error', async () => ({ ok: false, status: 500, json: async () => ({ message: 'server error' }) })],
    ['malformed response', async () => ({ ok: true, status: 201, json: async () => ({}) })]
  ])('requires review before retry after %s', async (_label, request) => {
    const authFetch = vi.fn(request);
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', { authFetch });
    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));
    const dialog = screen.getByRole('dialog', { name: 'Submit Requisition' });
    fireEvent.change(screen.getByPlaceholderText('Detailed justification...'), { target: { value: 'Synthetic repair' } });
    fireEvent.change(screen.getByLabelText('Amount Requested'), { target: { value: '10.00' } });
    const form = screen.getByRole('button', { name: 'Submit Request' }).closest('form');
    fireEvent.submit(form);
    expect(await screen.findByText(/Requisition status is unknown/)).toBeTruthy();
    expect(dialog.querySelector('fieldset').disabled).toBe(true);
    fireEvent.submit(form);
    expect(authFetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'I checked the requisition list; close' }));
    expect(screen.queryByRole('dialog', { name: 'Submit Requisition' })).toBeNull();
  });

  it('restores a pending request for the same user after remount and can check it', async () => {
    const key = 'a0292ef9-98c2-4120-a245-86cbb1484801';
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(key);
    const authFetch = vi.fn(async (route) => {
      if (route.endsWith('/creation-status')) return { ok: true, status: 200, json: async () => ({ found: true, id: 'REQ-RESTORED', approval_stage: 'Completed' }) };
      throw new Error('offline');
    });
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', { authFetch, user: { id: 'EMP-RECOVERY' } });
    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));
    fireEvent.change(screen.getByLabelText('Amount Requested'), { target: { value: '10' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Submit Request' }).closest('form'));
    expect(await screen.findByText(/Requisition status is unknown/)).toBeTruthy();
    expect(sessionStorage.getItem('voix-requisition-pending:EMP-RECOVERY')).toBe(key);
    cleanup();
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', { authFetch, user: { id: 'EMP-RECOVERY' } });
    expect(screen.getByRole('heading', { name: 'Unresolved requisition submission' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New Request' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Check previous request status' }));
    expect(await screen.findByText(/Saved as REQ-RESTORED · Completed/)).toBeTruthy();
    expect(authFetch.mock.calls.at(-1)[1].headers['Idempotency-Key']).toBe(key);
    fireEvent.click(screen.getByRole('button', { name: 'I checked; dismiss recovery' }));
    expect(sessionStorage.getItem('voix-requisition-pending:EMP-RECOVERY')).toBeNull();
    expect(screen.getByRole('button', { name: 'New Request' }).disabled).toBe(false);
  });

  it('does not restore another user’s request key', () => {
    sessionStorage.setItem('voix-requisition-pending:EMP-OTHER', 'a0292ef9-98c2-4120-a245-86cbb1484801');
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', { user: { id: 'EMP-CURRENT' } });
    expect(screen.queryByRole('heading', { name: 'Unresolved requisition submission' })).toBeNull();
    expect(screen.getByRole('button', { name: 'New Request' }).disabled).toBe(false);
  });

  it.each(['REQUISITION_KEY_CONFLICT', undefined])('retains the key on conflict code %s and checks the original request', async (code) => {
    const key = 'a0292ef9-98c2-4120-a245-86cbb1484801';
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(key);
    const authFetch = vi.fn(async (route) => route.endsWith('/creation-status')
      ? { ok: true, status: 200, json: async () => ({ found: true, id: 'REQ-ORIGINAL', approval_stage: 'Completed' }) }
      : { ok: false, status: 409, json: async () => ({ code, message: 'Conflict' }) });
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', { authFetch, user: { id: 'EMP-CONFLICT' } });
    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));
    fireEvent.change(screen.getByLabelText('Amount Requested'), { target: { value: '10' } });
    const form = screen.getByRole('button', { name: 'Submit Request' }).closest('form');
    fireEvent.submit(form);
    expect(await screen.findByText(/Requisition status is unknown/)).toBeTruthy();
    expect(sessionStorage.getItem('voix-requisition-pending:EMP-CONFLICT')).toBe(key);
    fireEvent.submit(form);
    expect(authFetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Check request status' }));
    expect(await screen.findByText(/Saved as REQ-ORIGINAL/)).toBeTruthy();
    expect(authFetch.mock.calls[1][1].headers['Idempotency-Key']).toBe(key);
  });

  it('checks the same request key after a lost response, even if already completed', async () => {
    const key = 'a0292ef9-98c2-4120-a245-86cbb1484801';
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(key);
    const authFetch = vi.fn(async (route) => {
      if (route.endsWith('/creation-status')) return { ok: true, status: 200, json: async () => ({ found: true, id: 'REQ-SAVED-1', approval_stage: 'Completed' }) };
      throw new Error('connection lost');
    });
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', { authFetch });
    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));
    fireEvent.change(screen.getByLabelText('Amount Requested'), { target: { value: '10' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Submit Request' }).closest('form'));
    expect(await screen.findByText(/Requisition status is unknown/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check request status' }));
    expect(await screen.findByText(/Saved as REQ-SAVED-1 · Completed/)).toBeTruthy();
    expect(authFetch.mock.calls[0][1].headers['Idempotency-Key']).toBe(key);
    expect(authFetch.mock.calls[1][1].headers['Idempotency-Key']).toBe(key);
  });

  it('does not claim a missing status proves failure', async () => {
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('a0292ef9-98c2-4120-a245-86cbb1484801');
    const authFetch = vi.fn(async (route) => {
      if (route.endsWith('/creation-status')) return { ok: true, status: 200, json: async () => ({ found: false }) };
      throw new Error('offline');
    });
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', { authFetch });
    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));
    fireEvent.change(screen.getByLabelText('Amount Requested'), { target: { value: '10' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Submit Request' }).closest('form'));
    expect(await screen.findByText(/Requisition status is unknown/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check request status' }));
    expect(await screen.findByText(/may still be processing/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Submit Request' }).closest('fieldset').disabled).toBe(true);
  });

  it('uses a fresh key for each successfully submitted request', async () => {
    const uuid = vi.spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('a0292ef9-98c2-4120-a245-86cbb1484801')
      .mockReturnValueOnce('a0292ef9-98c2-4120-a245-86cbb1484802');
    const authFetch = vi.fn(async () => ({ ok: true, status: 201, json: async () => ({ id: 'REQ-NEW' }) }));
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', { authFetch });
    for (let i = 0; i < 2; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'New Request' }));
      fireEvent.change(screen.getByLabelText('Amount Requested'), { target: { value: '10' } });
      fireEvent.submit(screen.getByRole('button', { name: 'Submit Request' }).closest('form'));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Submit Requisition' })).toBeNull());
    }
    expect(uuid).toHaveBeenCalledTimes(2);
    expect(authFetch.mock.calls[0][1].headers['Idempotency-Key']).not.toBe(authFetch.mock.calls[1][1].headers['Idempotency-Key']);
  });

  it('allows correction after a definite rejection', async () => {
    const authFetch = vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ message: 'Invalid request.' }) }));
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', { authFetch });
    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));
    fireEvent.change(screen.getByLabelText('Amount Requested'), { target: { value: '10' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Submit Request' }).closest('form'));
    expect(await screen.findByText('Invalid request.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Submit Request' }).disabled).toBe(false);
  });

  it('shows committed warnings and refresh failure without suggesting resubmission', async () => {
    const authFetch = vi.fn(async () => ({ ok: true, status: 201, json: async () => ({ id: 'REQ-UI-WARNING', warnings: ['Live updates failed after saving.'] }) }));
    const refreshSystemData = vi.fn(async () => { throw new Error('offline'); });
    renderRequisitions(['Sales'], undefined, '[]', 'Cash', { authFetch, refreshSystemData });
    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));
    fireEvent.change(screen.getByLabelText('Amount Requested'), { target: { value: '10' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Submit Request' }).closest('form'));
    expect(await screen.findByText('Live updates failed after saving.')).toBeTruthy();
    expect(screen.getByText(/requisition was saved, but the list could not be refreshed/i)).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Submit Requisition' })).toBeNull();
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
