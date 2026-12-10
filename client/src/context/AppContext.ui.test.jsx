/**
 * App Context (UI test)
 *
 * Client entry point and cross-cutting wiring.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React, { useContext } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppContext, AppProvider } from './AppContext.jsx';
import { SOCKET_ENDPOINT } from '../utils/api.js';
import { SESSION_ACTIVITY_STORAGE_KEY } from '../utils/sessionTimeout.js';

const socketHarness = vi.hoisted(() => ({ calls: [], sockets: [] }));
vi.mock('socket.io-client', () => ({
  io: vi.fn((...args) => {
    const listeners = new Map();
    const socket = {
      connected: false,
      on: vi.fn((eventName, handler) => {
        listeners.set(eventName, handler);
        return socket;
      }),
      off: vi.fn((eventName, handler) => {
        if (listeners.get(eventName) === handler) listeners.delete(eventName);
        return socket;
      }),
      connect: vi.fn(() => socket),
      disconnect: vi.fn(() => {
        socket.connected = false;
        return socket;
      }),
      trigger: (eventName, ...argsForEvent) => {
        if (eventName === 'connect') socket.connected = true;
        if (eventName === 'disconnect') socket.connected = false;
        listeners.get(eventName)?.(...argsForEvent);
      }
    };
    socketHarness.calls.push(args);
    socketHarness.sockets.push(socket);
    return socket;
  })
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  socketHarness.calls.length = 0;
  socketHarness.sockets.length = 0;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function ContextProbe() {
  const context = useContext(AppContext);
  return (
    <>
      <output data-testid="context-loading">{String(context.loading)}</output>
      <output data-testid="context-sync-status">{context.dataSync?.status || 'missing'}</output>
      <output data-testid="context-sync-failures">{context.dataSync?.failedRequests || 0}</output>
      <output data-testid="context-realtime-status">{context.realtimeStatus || 'missing'}</output>
      <button type="button" data-testid="refresh-context-data" onClick={() => context.refreshSystemData()}>Refresh</button>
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

  it('reports partial API data failures and recovers after a manual refresh', async () => {
    localStorage.setItem('token', 'test-session-token');
    localStorage.setItem('user', JSON.stringify({ id: 'EMP-UI-NOC', fullname: 'NOC Test', roles: ['NOC'] }));
    localStorage.setItem(SESSION_ACTIVITY_STORAGE_KEY, String(Date.now()));
    let ticketsUnavailable = true;
    const fetchMock = vi.fn(async (url) => {
      const path = new URL(url, window.location.origin).pathname;
      if (path === '/api/tickets' && ticketsUnavailable) {
        return { ok: false, status: 503, json: async () => ({ message: 'Temporarily unavailable.' }) };
      }
      return { ok: true, status: 200, json: async () => [] };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AppProvider><ContextProbe /></AppProvider>);
    await waitFor(() => expect(screen.getByTestId('context-loading').textContent).toBe('false'));
    expect(screen.getByTestId('context-sync-status').textContent).toBe('partial');
    expect(screen.getByTestId('context-sync-failures').textContent).toBe('1');

    ticketsUnavailable = false;
    fireEvent.click(screen.getByTestId('refresh-context-data'));
    await waitFor(() => expect(screen.getByTestId('context-sync-status').textContent).toBe('ready'));
    expect(screen.getByTestId('context-sync-failures').textContent).toBe('0');
    expect(requestedPaths(fetchMock).filter((path) => path === '/api/tickets')).toHaveLength(2);
  });

  it('releases a stalled response body and permits a later refresh', async () => {
    vi.useFakeTimers();
    localStorage.setItem('token', 'test-session-token');
    localStorage.setItem('user', JSON.stringify({ id: 'EMP-UI-NOC', roles: ['NOC'] }));
    localStorage.setItem(SESSION_ACTIVITY_STORAGE_KEY, String(Date.now()));
    let stalled = true;
    vi.stubGlobal('fetch', vi.fn(async (url) => ({
      ok: true, status: 200,
      json: () => stalled && new URL(url, window.location.origin).pathname === '/api/tickets'
        ? new Promise(() => {}) : Promise.resolve([])
    })));
    render(<AppProvider><ContextProbe /></AppProvider>);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByTestId('context-loading').textContent).toBe('false');
    expect(screen.getByTestId('context-sync-status').textContent).toBe('partial');
    expect(screen.getByTestId('context-sync-failures').textContent).toBe('1');
    stalled = false;
    await act(async () => { fireEvent.click(screen.getByTestId('refresh-context-data')); });
    expect(screen.getByTestId('context-sync-status').textContent).toBe('ready');
  });

  it('rejects malformed successful list responses and keeps the last good records', async () => {
    localStorage.setItem('token', 'test-session-token');
    localStorage.setItem('user', JSON.stringify({ id: 'EMP-UI-NOC', fullname: 'NOC Test', roles: ['NOC'] }));
    localStorage.setItem(SESSION_ACTIVITY_STORAGE_KEY, String(Date.now()));
    let ticketPayload = [{ id: 'TKT-VALID-SNAPSHOT' }];
    const fetchMock = vi.fn(async (url) => {
      const path = new URL(url, window.location.origin).pathname;
      return { ok: true, status: 200, json: async () => path === '/api/tickets' ? ticketPayload : [] };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AppProvider><ContextProbe /></AppProvider>);
    await waitFor(() => expect(screen.getByTestId('context-loading').textContent).toBe('false'));
    expect(JSON.parse(screen.getByTestId('context-record-counts').textContent).tickets).toBe(1);

    ticketPayload = { message: 'Unexpected successful response shape.' };
    fireEvent.click(screen.getByTestId('refresh-context-data'));
    await waitFor(() => expect(screen.getByTestId('context-sync-status').textContent).toBe('partial'));
    expect(screen.getByTestId('context-sync-failures').textContent).toBe('1');
    expect(JSON.parse(screen.getByTestId('context-record-counts').textContent).tickets).toBe(1);

    ticketPayload = [];
    fireEvent.click(screen.getByTestId('refresh-context-data'));
    await waitFor(() => expect(screen.getByTestId('context-sync-status').textContent).toBe('ready'));
    expect(JSON.parse(screen.getByTestId('context-record-counts').textContent).tickets).toBe(0);
  });

  it('rejects arrays containing non-record values instead of passing them to pages', async () => {
    localStorage.setItem('token', 'test-session-token');
    localStorage.setItem('user', JSON.stringify({ id: 'EMP-UI-NOC', fullname: 'NOC Test', roles: ['NOC'] }));
    localStorage.setItem(SESSION_ACTIVITY_STORAGE_KEY, String(Date.now()));
    let ticketPayload = [{ id: 'TKT-VALID-SNAPSHOT' }];
    const fetchMock = vi.fn(async (url) => {
      const path = new URL(url, window.location.origin).pathname;
      return { ok: true, status: 200, json: async () => path === '/api/tickets' ? ticketPayload : [] };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AppProvider><ContextProbe /></AppProvider>);
    await waitFor(() => expect(screen.getByTestId('context-loading').textContent).toBe('false'));
    expect(JSON.parse(screen.getByTestId('context-record-counts').textContent).tickets).toBe(1);

    ticketPayload = [{ id: 'TKT-BAD-ROW' }, null, 'not a ticket'];
    fireEvent.click(screen.getByTestId('refresh-context-data'));
    await waitFor(() => expect(screen.getByTestId('context-sync-status').textContent).toBe('partial'));
    expect(screen.getByTestId('context-sync-failures').textContent).toBe('1');
    expect(JSON.parse(screen.getByTestId('context-record-counts').textContent).tickets).toBe(1);
  });

  it('rejects array-shaped aggregate summary responses', async () => {
    localStorage.setItem('token', 'test-session-token');
    localStorage.setItem('user', JSON.stringify({ id: 'EMP-UI-ACCOUNTING', fullname: 'Accounting Test', roles: ['Accounting'] }));
    localStorage.setItem(SESSION_ACTIVITY_STORAGE_KEY, String(Date.now()));
    const fetchMock = vi.fn(async (url) => {
      const path = new URL(url, window.location.origin).pathname;
      const listRoutes = [
        '/api/tickets', '/api/tickets/work-orders/list', '/api/teams/daily', '/api/inventory',
        '/api/inventory/requisitions', '/api/auth/staff', '/api/crm/customers', '/api/accounting/ledger'
      ];
      const body = path === '/api/sales/summary' ? [] : listRoutes.includes(path) ? [] : {};
      return { ok: true, status: 200, json: async () => body };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AppProvider><ContextProbe /></AppProvider>);
    await waitFor(() => expect(screen.getByTestId('context-loading').textContent).toBe('false'));
    expect(screen.getByTestId('context-sync-status').textContent).toBe('partial');
    expect(screen.getByTestId('context-sync-failures').textContent).toBe('1');
  });

  it('authenticates live updates, reports reconnects, and replaces the socket when another tab changes sessions', async () => {
    const fetchMock = await renderForRoles(['NOC']);
    expect(socketHarness.calls[0]).toEqual([
      SOCKET_ENDPOINT,
      { withCredentials: true, auth: { token: 'test-session-token' } }
    ]);

    const firstSocket = socketHarness.sockets[0];
    const initialTicketRequests = requestedPaths(fetchMock).filter((path) => path === '/api/tickets').length;
    act(() => firstSocket.trigger('connect'));
    expect(screen.getByTestId('context-realtime-status').textContent).toBe('connected');
    act(() => firstSocket.trigger('erp-data-changed'));
    await waitFor(() => expect(
      requestedPaths(fetchMock).filter((path) => path === '/api/tickets')
    ).toHaveLength(initialTicketRequests + 1));
    act(() => firstSocket.trigger('disconnect'));
    expect(screen.getByTestId('context-realtime-status').textContent).toBe('reconnecting');

    const replacementToken = 'replacement-session-token';
    localStorage.setItem('token', replacementToken);
    localStorage.setItem('user', JSON.stringify({ id: 'EMP-UI-ACCESS', fullname: 'Access Test', roles: ['NOC'] }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'token', newValue: replacementToken }));

    await waitFor(() => expect(socketHarness.calls).toHaveLength(2));
    expect(firstSocket.disconnect).toHaveBeenCalled();
    expect(socketHarness.calls[1][1].auth.token).toBe(replacementToken);
  });

  it('ignores delayed logout and role events after another tab establishes a newer session', async () => {
    await renderForRoles(['Sales']);
    const replacementToken = 'newer-session';
    const replacementUser = JSON.stringify({ id: 'EMP-NEW', fullname: 'New User', roles: ['NOC'] });
    localStorage.setItem('token', replacementToken);
    localStorage.setItem('user', replacementUser);
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'token', newValue: replacementToken })));
    await waitFor(() => expect(socketHarness.calls.at(-1)[1].auth.token).toBe(replacementToken));
    const socket = socketHarness.sockets.at(-1);

    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'token', newValue: null }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'user', newValue: JSON.stringify({ id: 'EMP-OLD', roles: ['Sales'] }) }));
    });
    expect(localStorage.getItem('token')).toBe(replacementToken);
    expect(localStorage.getItem('user')).toBe(replacementUser);
    expect(socket.disconnect).not.toHaveBeenCalled();
    await waitFor(() => expect(JSON.parse(screen.getByTestId('context-record-counts').textContent).tickets).toBe(1));
    expect(JSON.parse(screen.getByTestId('context-record-counts').textContent).sales).toBe(0);
  });

  it('signs out when another tab clears storage', async () => {
    await renderForRoles(['NOC']);
    act(() => {
      localStorage.clear();
      window.dispatchEvent(new StorageEvent('storage', { key: null }));
    });
    await waitFor(() => expect(screen.getByTestId('context-realtime-status').textContent).toBe('disconnected'));
    expect(socketHarness.sockets[0].disconnect).toHaveBeenCalled();
  });

  it('clears local credentials when the server revokes a live session', async () => {
    await renderForRoles(['NOC']);
    act(() => socketHarness.sockets[0].trigger('session-revoked'));

    await waitFor(() => expect(localStorage.getItem('token')).toBeNull());
    expect(localStorage.getItem('user')).toBeNull();
    expect(screen.getByTestId('context-realtime-status').textContent).toBe('disconnected');
  });

  it('signs out locally when the server rejects an expired socket credential', async () => {
    await renderForRoles(['NOC']);
    act(() => socketHarness.sockets[0].trigger('connect_error', { data: { code: 'AUTH_REQUIRED' } }));

    await waitFor(() => expect(localStorage.getItem('token')).toBeNull());
    expect(localStorage.getItem('user')).toBeNull();
  });
});
