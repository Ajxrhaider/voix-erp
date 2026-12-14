/**
 * HR (UI test)
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import HR from './HR.jsx';

afterEach(() => cleanup());

function renderHr(roles, staff = [], overrides = {}) {
  const contextValue = {
    staff,
    authFetch: async () => ({ ok: true, json: async () => ({}) }),
    refreshSystemData: async () => {},
    hasRole: (allowedRoles = []) => roles.some((role) => [
      ...allowedRoles, 'Management', 'GM', 'Dev'
    ].includes(role)),
    ...overrides
  };
  render(
    <FeedbackProvider>
      <AppContext.Provider value={contextValue}>
        <HR />
      </AppContext.Provider>
    </FeedbackProvider>
  );
}

describe('HR role assignment safeguards', () => {
  it('limits HR role options to operational roles while management can assign privileged roles', () => {
    renderHr(['HR']);
    fireEvent.click(screen.getByRole('button', { name: /Add Staff/ }));
    expect(screen.queryByLabelText('GM')).toBeNull();
    expect(screen.queryByLabelText('Management')).toBeNull();
    expect(screen.queryByLabelText('Dev')).toBeNull();
    expect(screen.queryByLabelText('Admin')).toBeNull();
    expect(screen.getByLabelText('Fiber')).toBeTruthy();
    expect(screen.getByLabelText('Password').minLength).toBe(12);
    expect(screen.getByLabelText('Password').autocomplete).toBe('new-password');

    cleanup();
    renderHr(['Management']);
    fireEvent.click(screen.getByRole('button', { name: /Add Staff/ }));
    expect(screen.getByLabelText('GM')).toBeTruthy();
    expect(screen.getByLabelText('Management')).toBeTruthy();
    expect(screen.getByLabelText('Dev')).toBeTruthy();
    expect(screen.getByLabelText('Admin')).toBeTruthy();
  });

  it('clears unsaved staff details and role selections when the registration form is canceled', () => {
    renderHr(['HR']);
    fireEvent.click(screen.getByRole('button', { name: /Add Staff/ }));
    fireEvent.change(screen.getByPlaceholderText('Full Name'), { target: { value: 'Unsubmitted Person' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'temporary-secret-passphrase' } });
    fireEvent.click(screen.getByLabelText('Fiber'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: /Add Staff/ }));
    expect(screen.getByPlaceholderText('Full Name').value).toBe('');
    expect(screen.getByLabelText('Password').value).toBe('');
    expect(screen.getByLabelText('Fiber').checked).toBe(false);
  });

  it('does not offer HR an edit action on accounts with privileged roles', () => {
    renderHr(['HR'], [{
      id: 'EMP-UI-PRIVILEGED',
      fullname: 'Synthetic Privileged User',
      email: 'privileged@example.test',
      roles: ['Admin'],
      is_active: 1
    }]);

    expect(screen.queryByRole('button', { name: 'Edit Roles' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Reset password for Synthetic Privileged User/ })).toBeNull();
  });

  it('resets a non-privileged account password through the reset modal', async () => {
    const authFetch = vi.fn(async () => ({ ok: true, json: async () => ({ message: 'Password reset for Rita Target. Live sign-in sessions have been revoked.' }) }));
    const refreshSystemData = vi.fn();
    renderHr(['HR'], [{
      id: 'EMP-RESET-UI-001',
      fullname: 'Rita Target',
      email: 'rita@example.test',
      roles: ['Sales'],
      is_active: 1
    }], { authFetch, refreshSystemData });

    fireEvent.click(screen.getByRole('button', { name: 'Reset password for Rita Target' }));
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'Reset.password-456' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'Reset.password-456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith('/api/auth/staff/EMP-RESET-UI-001/password', expect.objectContaining({ method: 'POST' })));
    const body = JSON.parse(authFetch.mock.calls[0][1].body);
    expect(body).toEqual({ newPassword: 'Reset.password-456' });
  });

  it('refuses mismatched passwords and reports the error inline', async () => {
    const authFetch = vi.fn(async () => ({ ok: true, json: async () => ({ message: 'ok' }) }));
    renderHr(['HR'], [{ id: 'EMP-RESET-UI-002', fullname: 'Mismatch Target', email: 'mismatch@example.test', roles: ['Sales'], is_active: 1 }], { authFetch, refreshSystemData: vi.fn() });

    fireEvent.click(screen.getByRole('button', { name: 'Reset password for Mismatch Target' }));
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'Reset.password-456' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'Different.password-789' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('match');
    expect(authFetch).not.toHaveBeenCalled();
  });
});
