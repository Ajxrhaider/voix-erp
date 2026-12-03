import React, { useContext } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { AppContext, AppProvider } from './AppContext.jsx';
import { SESSION_ACTIVITY_STORAGE_KEY } from '../utils/sessionTimeout.js';

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => ({ on: vi.fn(), disconnect: vi.fn() }))
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function ContextProbe() {
  const context = useContext(AppContext);
  return (
    <>
      <output data-testid="context-loading">{String(context.loading)}</output>
      <output data-testid="context-record-counts">{JSON.stringify({
        sales: context.sales.length,
        deployments: context.deployments.length,
        tickets: context.tickets.length,
        workOrders: context.workOrders.length,
        teams: context.teams.length,
        inventory: context.inventory.length,
        requisitions: context.requisitions.length
      })}</output>
    </>
  );
}

async function renderForRoles(roles) {
  localStorage.setItem('token', 'test-session-token');
  localStorage.setItem('user', JSON.stringify({ id: 'EMP-UI-ACCESS', fullname: 'Access Test', roles }));
  localStorage.setItem(SESSION_ACTIVITY_STORAGE_KEY, String(Date.now()));

  const fetchMock = vi.fn(async (url) => {
    const path = new URL(url, window.location.origin).pathname;
    const body = path === '/api/sales/summary'
      ? { pipeline_value: 1000 }
      : path === '/api/deployments/summary'
        ? { pending_count: 2 }
        : path === '/api/sales/pipeline'
          ? [{ id: 'SALE-CONTEXT-001' }]
          : path === '/api/deployments'
            ? [{ id: 'DEP-CONTEXT-001' }]
            : path === '/api/tickets'
              ? [{ id: 'TKT-CONTEXT-001' }]
              : path === '/api/tickets/work-orders/list'
                ? [{ id: 'WO-CONTEXT-001' }]
                : path === '/api/teams/daily'
                  ? [{ id: 'TEAM-CONTEXT-001' }]
                  : path === '/api/inventory'
                    ? [{ id: 'INV-CONTEXT-001' }]
                    : path === '/api/inventory/requisitions'
                      ? [{ id: 'REQ-CONTEXT-001' }]
                      : [];
    return { ok: true, status: 200, json: async () => body };
  });
  vi.stubGlobal('fetch', fetchMock);

  render(<AppProvider><ContextProbe /></AppProvider>);
  await waitFor(() => expect(screen.getByTestId('context-loading').textContent).toBe('false'));
  return fetchMock;
}

function requestedPaths(fetchMock) {
  return fetchMock.mock.calls.map(([url]) => new URL(url, window.location.origin).pathname);
}

describe('role-scoped ERP context loading', () => {
  it('loads only deployment records for NOC and Fiber users', async () => {
    for (const role of ['NOC', 'Fiber']) {
      const fetchMock = await renderForRoles([role]);
      const paths = requestedPaths(fetchMock);

      expect(paths).toContain('/api/deployments');
      expect(paths).not.toContain('/api/sales/pipeline');
      expect(paths).not.toContain('/api/deployments/summary');
      expect(paths).not.toContain('/api/sales/summary');
      cleanup();
    }
  });

  it('loads aggregate summaries rather than sales or deployment records for accounting and HR', async () => {
    const fetchMock = await renderForRoles(['Accounting']);
    const paths = requestedPaths(fetchMock);

    expect(paths).toContain('/api/sales/summary');
    expect(paths).toContain('/api/deployments/summary');
    expect(paths).not.toContain('/api/sales/pipeline');
    expect(paths).not.toContain('/api/deployments');
  });

  it('does not fetch sales or deployment data for unrelated roles', async () => {
    const fetchMock = await renderForRoles(['Customer Service']);
    const paths = requestedPaths(fetchMock);

    expect(paths).not.toContain('/api/sales/pipeline');
    expect(paths).not.toContain('/api/deployments');
    expect(paths).not.toContain('/api/sales/summary');
    expect(paths).not.toContain('/api/deployments/summary');
  });

  it('fetches ticket, team, and work-order data only for their operational viewers', async () => {
    const salesFetch = await renderForRoles(['Sales']);
    const salesPaths = requestedPaths(salesFetch);
    expect(salesPaths).not.toContain('/api/tickets');
    expect(salesPaths).not.toContain('/api/tickets/work-orders/list');
    expect(salesPaths).not.toContain('/api/teams/daily');
    expect(salesPaths).toContain('/api/inventory');
    expect(salesPaths).toContain('/api/inventory/requisitions');
    cleanup();

    const nocFetch = await renderForRoles(['NOC']);
    const nocPaths = requestedPaths(nocFetch);
    expect(nocPaths).toContain('/api/tickets');
    expect(nocPaths).toContain('/api/tickets/work-orders/list');
    expect(nocPaths).toContain('/api/teams/daily');
    expect(nocPaths).toContain('/api/inventory');
    expect(nocPaths).toContain('/api/inventory/requisitions');
  });

  it('clears role-scoped records when stored roles change', async () => {
    const fetchMock = await renderForRoles(['Sales']);
    await waitFor(() => expect(JSON.parse(screen.getByTestId('context-record-counts').textContent)).toEqual({
      sales: 1, deployments: 1, tickets: 0, workOrders: 0, teams: 0, inventory: 1, requisitions: 1
    }));

    const updatedUser = JSON.stringify({ id: 'EMP-UI-ACCESS', fullname: 'Access Test', roles: ['Customer Service'] });
    localStorage.setItem('user', updatedUser);
    window.dispatchEvent(new StorageEvent('storage', { key: 'user', newValue: updatedUser }));

    await waitFor(() => expect(JSON.parse(screen.getByTestId('context-record-counts').textContent)).toEqual({
      sales: 0, deployments: 0, tickets: 1, workOrders: 1, teams: 0, inventory: 1, requisitions: 1
    }));
    expect(requestedPaths(fetchMock).filter((path) => path === '/api/sales/pipeline')).toHaveLength(1);
    expect(requestedPaths(fetchMock).filter((path) => path === '/api/deployments')).toHaveLength(1);
  });
});
