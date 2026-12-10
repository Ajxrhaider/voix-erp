/**
 * Notifications (UI test)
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
import Notifications from './Notifications.jsx';

afterEach(cleanup);

function pageResponse(entries, { hasMore = false, nextCursor = null, ok = true, message = '' } = {}) {
  return {
    ok,
    json: async () => ok ? ({ entries, has_more: hasMore, next_cursor: nextCursor }) : ({ message })
  };
}

function renderNotifications({ authFetch } = {}) {
  const fetchNotifications = authFetch || vi.fn(async (route) => route.startsWith('/api/auth/notifications/history')
    ? pageResponse([{
      id: 10,
      title: 'Fiber alarm',
      message: 'A synthetic link alert needs review.',
      type: 'System',
      is_read: 0,
      created_at: '2026-11-12 10:00:00'
    }])
    : { ok: true, json: async () => ({ message: 'Updated.' }) });

  render(
    <AppContext.Provider value={{ authFetch: fetchNotifications }}>
      <Notifications />
    </AppContext.Provider>
  );
  return fetchNotifications;
}

describe('notification center', () => {
  it('loads role-scoped notification history and exposes a CSV export of loaded rows', async () => {
    const authFetch = renderNotifications();

    expect(await screen.findByText('Fiber alarm')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unread' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export loaded notifications (1 rows)' })).toBeTruthy();
    expect(authFetch.mock.calls.some(([route]) => route === '/api/auth/notifications/history?view=all&limit=30')).toBe(true);
  });

  it('searches notification titles and messages through the history API', async () => {
    const authFetch = vi.fn(async (route) => {
      if (!route.startsWith('/api/auth/notifications/history')) return { ok: true, json: async () => ({}) };
      const params = new URL(`https://voix.test${route}`).searchParams;
      return pageResponse(params.get('q')
        ? [{ id: 12, title: 'Router outage notice', message: 'Search matched this alert.', type: 'System', is_read: 1, created_at: '2026-11-12 11:00:00' }]
        : [{ id: 11, title: 'Fiber alarm', message: 'Synthetic alert.', type: 'System', is_read: 0, created_at: '2026-11-12 10:00:00' }]);
    });
    renderNotifications({ authFetch });

    expect(await screen.findByText('Fiber alarm')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search notifications' }), { target: { value: 'router' } });

    expect(await screen.findByText('Router outage notice')).toBeTruthy();
    await waitFor(() => expect(authFetch.mock.calls.some(([route]) => route.includes('q=router'))).toBe(true));
    expect(screen.queryByText('Fiber alarm')).toBeNull();
  });

  it('appends the next stable cursor page without duplicating the loaded history', async () => {
    const authFetch = vi.fn(async (route) => {
      const params = new URL(`https://voix.test${route}`).searchParams;
      return params.has('cursor')
        ? pageResponse([{ id: 9, title: 'Older alert', message: 'Second page.', type: 'System', is_read: 1, created_at: '2026-11-10 10:00:00' }])
        : pageResponse([{ id: 10, title: 'Newest alert', message: 'First page.', type: 'System', is_read: 0, created_at: '2026-11-12 10:00:00' }], { hasMore: true, nextCursor: 10 });
    });
    renderNotifications({ authFetch });

    expect(await screen.findByText('Newest alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));

    expect(await screen.findByText('Older alert')).toBeTruthy();
    expect(screen.getByText('Newest alert')).toBeTruthy();
    expect(authFetch.mock.calls.some(([route]) => route.includes('cursor=10'))).toBe(true);
  });

  it('marks an unread entry read and keeps older unread pages reachable', async () => {
    const authFetch = vi.fn(async (route) => route.startsWith('/api/auth/notifications/history')
      ? route.includes('cursor=20')
        ? pageResponse([{ id: 19, title: 'Older unread alert', message: 'This alert was on the next page.', type: 'System', is_read: 0, created_at: '2026-11-10 10:00:00' }])
        : pageResponse([{ id: 21, title: 'One unread alert', message: 'This alert is actionable.', type: 'System', is_read: 0, created_at: '2026-11-12 10:00:00' }], { hasMore: true, nextCursor: 20 })
      : { ok: true, json: async () => ({ message: 'Updated.' }) });
    renderNotifications({ authFetch });

    expect(await screen.findByText('One unread alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Unread' }));
    expect(await screen.findByRole('button', { name: 'Mark One unread alert as read' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mark One unread alert as read' }));

    expect(await screen.findByText('No notifications found')).toBeTruthy();
    expect(authFetch).toHaveBeenCalledWith('/api/auth/notifications/21/read', { method: 'PATCH' });
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Older unread alert')).toBeTruthy();
  });

  it('marks only matching unread notifications as read when a search is active', async () => {
    const authFetch = vi.fn(async (route) => {
      if (route.startsWith('/api/auth/notifications/history')) {
        return pageResponse([{
          id: 41,
          title: 'Router outage notice',
          message: 'The router needs a check.',
          type: 'System',
          is_read: 0,
          created_at: '2026-11-12 12:00:00'
        }]);
      }
      return { ok: true, json: async () => ({ updated_count: 1 }) };
    });
    renderNotifications({ authFetch });

    expect(await screen.findByText('Router outage notice')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Unread' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search notifications' }), { target: { value: 'router' } });
    expect(await screen.findByRole('button', { name: 'Mark matching unread as read' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mark matching unread as read' }));

    await waitFor(() => expect(authFetch).toHaveBeenCalledWith('/api/auth/notifications/read-all?q=router', { method: 'PATCH' }));
    expect(await screen.findByText('No notifications found')).toBeTruthy();
  });

  it('offers retry after history errors and recovers without leaving the page', async () => {
    let historyCalls = 0;
    const authFetch = vi.fn(async (route) => {
      if (!route.startsWith('/api/auth/notifications/history')) return { ok: true, json: async () => ({}) };
      historyCalls += 1;
      return historyCalls === 1
        ? pageResponse([], { ok: false, message: 'Synthetic history outage.' })
        : pageResponse([{ id: 31, title: 'Recovered history alert', message: 'The feed is available again.', type: 'System', is_read: 1, created_at: '2026-11-12 10:00:00' }]);
    });
    renderNotifications({ authFetch });

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'No notifications found' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Recovered history alert')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not mark all using a stale query while search is debouncing', async () => {
    const authFetch = renderNotifications();
    await screen.findByText('Fiber alarm');
    fireEvent.click(screen.getByRole('button', { name: 'Unread' }));
    await screen.findByRole('button', { name: 'Mark all unread as read' });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search notifications' }), { target: { value: 'router' } });
    const markAll = screen.getByRole('button', { name: 'Mark all unread as read' });
    expect(markAll.disabled).toBe(true);
    fireEvent.click(markAll);
    expect(authFetch.mock.calls.some(([route]) => route.includes('/read-all'))).toBe(false);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mark matching unread as read' }).disabled).toBe(false));
  });

  it('reloads the current tab when a pending mark-all finishes after navigation', async () => {
    let finishMutation;
    let readCalls = 0;
    const entry = { id: 7, title: 'Synthetic alert', message: 'Example', type: 'System', is_read: 0, created_at: '2026-11-12 10:00:00' };
    const authFetch = vi.fn((route) => {
      if (route.includes('/read-all')) return new Promise((resolve) => { finishMutation = resolve; });
      if (route.includes('view=read')) {
        readCalls += 1;
        return Promise.resolve(pageResponse(readCalls > 1 ? [{ ...entry, is_read: 1 }] : []));
      }
      return Promise.resolve(pageResponse([entry]));
    });
    renderNotifications({ authFetch });
    await screen.findByText('Synthetic alert');
    fireEvent.click(screen.getByRole('button', { name: 'Unread' }));
    const markAll = await screen.findByRole('button', { name: 'Mark all unread as read' });
    await waitFor(() => expect(markAll.disabled).toBe(false));
    fireEvent.click(markAll);
    fireEvent.click(screen.getByRole('button', { name: 'Read' }));
    await waitFor(() => expect(readCalls).toBe(1));
    finishMutation({ ok: true, json: async () => ({ updated_count: 1 }) });
    await waitFor(() => expect(readCalls).toBe(2));
    expect(await screen.findByText('Synthetic alert')).toBeTruthy();
  });

});
