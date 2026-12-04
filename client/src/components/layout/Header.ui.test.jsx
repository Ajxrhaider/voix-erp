import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { AppContext } from '../../context/AppContext.jsx';
import Header from './Header.jsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function CurrentPath() {
  const location = useLocation();
  return <output data-testid="current-path">{location.pathname}</output>;
}

function renderHeader({ pathname = '/', notificationRows = [], notificationsOk = true, searchResults = [], searchOk = true } = {}) {
  const authFetch = vi.fn(async (route) => route === '/api/auth/notifications'
    ? { ok: notificationsOk, json: async () => notificationRows }
    : route.startsWith('/api/search?')
      ? { ok: searchOk, json: async () => searchOk ? ({ results: searchResults }) : ({ message: 'Synthetic search error.' }) }
      : { ok: true, json: async () => ({}) });
  const logout = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => ({ status: 'ready', uptimeSeconds: 90 })
  })));

  render(
    <MemoryRouter initialEntries={[pathname]}>
      <AppContext.Provider value={{
        user: { id: 'EMP-HEADER-UI', username: 'header.user', fullname: 'Synthetic Header User', roles: ['Sales'] },
        authFetch,
        logout
      }}>
        <Header setIsMobileMenuOpen={vi.fn()} />
        <CurrentPath />
      </AppContext.Provider>
    </MemoryRouter>
  );
  return { authFetch, logout };
}

describe('application header', () => {
  it('shows the current module title and accessible account actions', () => {
    renderHeader({ pathname: '/sales' });
    expect(screen.getByText('Sales Pipeline')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'My account' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });

  it('labels a role-specific overview in the application header', () => {
    renderHeader({ pathname: '/roles/sales' });
    expect(screen.getByText('Sales overview')).toBeTruthy();
  });

  it('surfaces failed notification reads instead of silently retaining a healthy state', async () => {
    renderHeader({ notificationsOk: false });
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    const notificationError = await screen.findByText('Notifications are temporarily unavailable.');
    expect(notificationError.getAttribute('role')).toBe('status');
  });

  it('offers only role-accessible page commands and opens them without querying records', async () => {
    const { authFetch } = renderHeader();
    fireEvent.click(screen.getByRole('button', { name: 'Search pages and records' }));
    const searchInput = screen.getByRole('combobox', { name: 'Search pages and records' });
    fireEvent.change(searchInput, { target: { value: 's' } });

    const salesPage = await screen.findByRole('option', { name: /Sales Pipeline/ });
    expect(screen.queryByRole('option', { name: /Accounting/ })).toBeNull();
    expect(authFetch.mock.calls.some(([route]) => route.startsWith('/api/search?'))).toBe(false);

    fireEvent.click(salesPage);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search pages and records' })).toBeNull());
    expect(screen.getByTestId('current-path').textContent).toBe('/sales');
  });

  it('opens the command palette with Ctrl-K, searches records, and navigates by keyboard', async () => {
    const { authFetch } = renderHeader({ searchResults: [{
      id: 'WO-UI-SEARCH-001',
      type: 'Work order',
      title: 'Synthetic Work Order',
      subtitle: 'Repair fiber · Ikeja · Assigned',
      path: '/work-orders'
    }] });

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const dialog = await screen.findByRole('dialog', { name: 'Search pages and records' });
    const searchInput = screen.getByRole('combobox', { name: 'Search pages and records' });
    expect(document.activeElement).toBe(searchInput);
    expect(dialog).toBeTruthy();

    fireEvent.change(searchInput, { target: { value: 'synthetic' } });
    expect(await screen.findByText('Synthetic Work Order')).toBeTruthy();
    await waitFor(() => expect(authFetch.mock.calls.some(([route]) => route === '/api/search?q=synthetic')).toBe(true));

    fireEvent.keyDown(searchInput, { key: 'ArrowDown' });
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search pages and records' })).toBeNull());
    expect(screen.getByTestId('current-path').textContent).toBe('/work-orders');
  });

  it('announces backend search failures and keeps the command palette usable', async () => {
    const { authFetch } = renderHeader({ searchOk: false });
    fireEvent.click(screen.getByRole('button', { name: 'Search pages and records' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Search pages and records' }), { target: { value: 'missing' } });

    const error = await screen.findByRole('alert');
    expect(error.textContent).toContain('Synthetic search error.');
    expect(authFetch.mock.calls.some(([route]) => route === '/api/search?q=missing')).toBe(true);
    expect(screen.getByRole('dialog', { name: 'Search pages and records' })).toBeTruthy();
  });

  it('opens the notification dialog, marks an item read, and closes with Escape', async () => {
    const notificationRows = [{
      id: 12,
      title: 'Payment due soon',
      message: 'A subscriber payment is approaching its due date.',
      type: 'Payment Due',
      created_at: '2026-11-13 09:30:00'
    }];
    const { authFetch } = renderHeader({ notificationRows });

    const trigger = await screen.findByRole('button', { name: 'Notifications, 1 unread' });
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Notifications' })).toBeTruthy();
    expect(screen.getByText('Payment due soon')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Payment due soon/ }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith('/api/auth/notifications/12/read', { method: 'PATCH' }));
    await waitFor(() => expect(screen.queryByText('Payment due soon')).toBeNull());

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.getByRole('dialog', { hidden: true }).hasAttribute('hidden')).toBe(true));
    expect(document.activeElement).toBe(trigger);
  });
});
