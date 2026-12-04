import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import Accounting from './Accounting.jsx';

afterEach(() => cleanup());

function renderAccounting(
  roles,
  authFetch = vi.fn(async () => ({ ok: true, json: async () => ({}) })),
  refreshSystemData = vi.fn(async () => {})
) {
  const contextValue = {
    ledger: [],
    authFetch,
    refreshSystemData,
    user: { fullname: 'Synthetic Finance Operator' },
    hasRole: (allowedRoles = []) => roles.some((role) => allowedRoles.includes(role) || ['Management', 'GM', 'Dev'].includes(role))
  };
  render(
    <FeedbackProvider>
      <AppContext.Provider value={contextValue}>
        <Accounting />
      </AppContext.Provider>
    </FeedbackProvider>
  );
  return { authFetch, refreshSystemData };
}

describe('accounting income entry submission', () => {
  it('locks the form during a request and ignores duplicate submit events', async () => {
    let resolveRequest;
    const authFetch = vi.fn(() => new Promise((resolve) => { resolveRequest = resolve; }));
    renderAccounting(['Accounting'], authFetch);

    fireEvent.click(screen.getByRole('button', { name: /Post Income Entry/ }));
    fireEvent.change(screen.getByPlaceholderText('e.g. Zenith Tech Park'), { target: { value: 'Synthetic Income Customer' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. 50Mbps Dedicated Fiber Internet'), { target: { value: 'Synthetic monthly service' } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '107.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post Income & VAT' }));

    const savingButton = await screen.findByRole('button', { name: 'Saving…' });
    fireEvent.submit(savingButton.closest('form'));
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(savingButton.disabled).toBe(true);

    resolveRequest({ ok: true, json: async () => ({ id: 901 }) });
    expect(await screen.findByText('Income entry saved to the ledger.')).toBeTruthy();
  });

  it('reports a refresh problem without implying the saved income entry failed', async () => {
    const authFetch = vi.fn(async () => ({ ok: true, json: async () => ({ id: 902 }) }));
    const refreshSystemData = vi.fn(async () => { throw new Error('Temporary data refresh failure.'); });
    renderAccounting(['Accounting'], authFetch, refreshSystemData);

    fireEvent.click(screen.getByRole('button', { name: /Post Income Entry/ }));
    fireEvent.change(screen.getByPlaceholderText('e.g. Zenith Tech Park'), { target: { value: 'Synthetic Income Customer' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. 50Mbps Dedicated Fiber Internet'), { target: { value: 'Synthetic monthly service' } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '107.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post Income & VAT' }));

    expect(await screen.findByText(/Income entry was saved, but the ledger could not be refreshed/)).toBeTruthy();
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(refreshSystemData).toHaveBeenCalledTimes(1);
  });
});

describe('accounting audit trail access', () => {
  it('shows the audit trail only to financial report viewers and loads it on demand', async () => {
    const authFetch = vi.fn(async (route) => {
      if (route.startsWith('/api/accounting/audit-events')) {
        return { ok: true, json: async () => ({ entries: [{
          id: 901,
          actor_label: 'Synthetic Finance Operator',
          entity_type: 'invoice',
          entity_id: 'INV-UI-AUDIT-001',
          action: 'INVOICE_ISSUED',
          created_at: '2026-05-01 10:00:00'
        }], has_more: false, next_cursor: null }) };
      }
      return { ok: true, json: async () => ({}) };
    });
    renderAccounting(['Accounting'], authFetch);

    fireEvent.click(screen.getByRole('button', { name: /Audit Trail/ }));
    expect(await screen.findByText('INV-UI-AUDIT-001')).toBeTruthy();
    expect(authFetch).toHaveBeenCalledWith('/api/accounting/audit-events?limit=50', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('does not expose the audit trail tab to administrators without financial-report access', () => {
    const { authFetch } = renderAccounting(['Admin']);

    expect(screen.queryByRole('button', { name: /Audit Trail/ })).toBeNull();
    expect(authFetch).not.toHaveBeenCalled();
  });
});
