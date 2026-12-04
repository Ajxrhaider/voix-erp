import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppContext } from '../../context/AppContext.jsx';
import Header from './Header.jsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderHeader({ pathname = '/', notificationRows = [] } = {}) {
  const authFetch = vi.fn(async (route) => route === '/api/auth/notifications'
    ? { ok: true, json: async () => notificationRows }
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
