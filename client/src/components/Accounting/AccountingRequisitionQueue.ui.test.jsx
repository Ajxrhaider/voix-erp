/**
 * Accounting requisition queue (UI test)
 *
 * The point of this panel is that accounting sees the request at all, can sign
 * it, and is told to reload when somebody else got there first. Those three are
 * what these tests pin.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FeedbackProvider } from '../feedback/FeedbackProvider.jsx';
import AccountingRequisitionQueue from './AccountingRequisitionQueue.jsx';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const CASH_REQUEST = {
  id: 'REQ-QUEUE-001',
  type: 'Cash',
  department: 'Fiber',
  purpose: 'Buy drop cable for Gwarinpa span 14',
  amount: 25000.5,
  approval_stage: 'Pending Accounting',
  work_order_id: 'WO-1001',
  created_at: '2026-12-01 08:00:00'
};

const FORWARDED_REQUEST = {
  id: 'REQ-QUEUE-002',
  type: 'Materials',
  department: 'NOC',
  purpose: 'Spare pigtails',
  materials_list: '[]',
  approval_stage: 'Pending HR',
  created_at: '2026-12-02 08:00:00'
};

function renderQueue(overrides = {}) {
  const authFetch = overrides.authFetch || vi.fn(async () => ({ ok: true, json: async () => [CASH_REQUEST, FORWARDED_REQUEST] }));
  render(
    <FeedbackProvider>
      <AccountingRequisitionQueue
        authFetch={authFetch}
        refreshSystemData={async () => {}}
        hasRole={(roles = []) => roles.includes('Accounting')}
        hasAssignedRole={(roles = []) => roles.includes('Accounting')}
        today="2026-12-05"
        {...overrides}
      />
    </FeedbackProvider>
  );
  return { authFetch };
}

describe('Accounting requisition queue', () => {
  it('puts a request raised elsewhere in front of accounting', async () => {
    renderQueue();
    expect(await screen.findByText('Buy drop cable for Gwarinpa span 14')).toBeTruthy();
    expect(screen.getByText('NGN 25,000.50')).toBeTruthy();
    expect(screen.getByText(/awaiting your signature/).textContent).toContain('1');
  });

  it('keeps forwarded requests out of the actionable list', async () => {
    renderQueue();
    await screen.findByText('Buy drop cable for Gwarinpa span 14');
    expect(screen.getByText(/Already approved by accounting \(1\)/)).toBeTruthy();
    // Only the accounting-stage request gets decision buttons.
    expect(screen.getAllByRole('button', { name: /^Approve/ })).toHaveLength(1);
  });

  it('echoes the stage the reviewer saw so a stale card cannot advance a step', async () => {
    const authFetch = vi.fn(async () => ({ ok: true, json: async () => [CASH_REQUEST] }));
    renderQueue({ authFetch });
    await screen.findByText('Buy drop cable for Gwarinpa span 14');
    fireEvent.click(screen.getByRole('button', { name: /^Approve/ }));

    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2)); // initial load + decision
    const [route, options] = authFetch.mock.calls[1];
    expect(route).toBe('/api/inventory/requisitions/REQ-QUEUE-001/approve');
    expect(options.method).toBe('PATCH');
    expect(JSON.parse(options.body)).toEqual({ expected_stage: 'Pending Accounting' });
  });

  it('tells the reviewer to re-read a request somebody else already decided', async () => {
    let call = 0;
    const authFetch = vi.fn(async () => {
      call += 1;
      if (call === 1) return { ok: true, json: async () => [CASH_REQUEST] };
      return {
        ok: false,
        status: 409,
        json: async () => ({ message: 'This requisition changed. Refresh it and review the current approval stage before acting.' })
      };
    });
    renderQueue({ authFetch });
    await screen.findByText('Buy drop cable for Gwarinpa span 14');
    fireEvent.click(screen.getByRole('button', { name: /^Approve/ }));
    expect(await screen.findByText(/Refresh it and review the current approval stage/)).toBeTruthy();
    // A 409 also reloads the list instead of leaving a card that will fail again.
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(3));
  });

  it('hides the decision buttons from roles that do not sign', async () => {
    renderQueue({ hasRole: () => true, hasAssignedRole: () => false });
    await screen.findByText('Buy drop cable for Gwarinpa span 14');
    expect(screen.queryByRole('button', { name: /^Approve/ })).toBeNull();
  });

  it('says so plainly when nothing is waiting', async () => {
    renderQueue({ authFetch: vi.fn(async () => ({ ok: true, json: async () => [] })) });
    expect(await screen.findByText(/Nothing is waiting on accounting/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Approve/ })).toBeNull();
  });

  it('surfaces a load failure with a retry path', async () => {
    renderQueue({
      authFetch: vi.fn(async () => ({ ok: false, json: async () => ({ message: 'The requisitions could not be loaded.' }) }))
    });
    expect((await screen.findByRole('alert')).textContent).toContain('The requisitions could not be loaded.');
    expect(screen.getByRole('button', { name: /Refresh/ })).toBeTruthy();
  });
});
