import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import Accounting from './Accounting.jsx';

afterEach(() => cleanup());

function renderAccounting(roles, authFetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }))) {
  const contextValue = {
    ledger: [],
    authFetch,
    refreshSystemData: vi.fn(async () => {}),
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
  return { authFetch };
}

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
