import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import Profile from './Profile.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderProfile(authFetch) {
  const contextValue = {
    user: { id: 'EMP-UI-PROFILE', fullname: 'Synthetic Profile User', email: 'profile@example.test', roles: ['HR'] },
    token: 'synthetic-profile-token',
    authFetch,
    login: vi.fn()
  };
  render(
    <FeedbackProvider>
      <AppContext.Provider value={contextValue}>
        <Profile />
      </AppContext.Provider>
    </FeedbackProvider>
  );
}

describe('account password updates', () => {
  it('uses password-manager hints and prevents duplicate requests while the update is pending', async () => {
    let resolveRequest;
    const authFetch = vi.fn(() => new Promise((resolve) => { resolveRequest = resolve; }));
    renderProfile(authFetch);

    const currentPassword = screen.getByLabelText('Current Password');
    const newPassword = screen.getByLabelText('New Password');
    expect(currentPassword.autocomplete).toBe('current-password');
    expect(newPassword.autocomplete).toBe('new-password');
    expect(newPassword.minLength).toBe(12);
    expect(screen.getByText(/limited to 72 UTF-8 bytes/i)).toBeTruthy();

    fireEvent.change(currentPassword, { target: { value: 'Old.password-123' } });
    fireEvent.change(newPassword, { target: { value: 'New.password-456' } });
    const form = screen.getByRole('button', { name: 'Secure Account' }).closest('form');
    fireEvent.submit(form);
    expect(await screen.findByRole('button', { name: 'Updating password…' })).toBeTruthy();
    fireEvent.submit(form);
    expect(authFetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveRequest({
        ok: true,
        json: async () => ({ message: 'Password updated. Other active sessions have been signed out.' })
      });
    });

    await waitFor(() => expect(screen.getByRole('status').textContent)
      .toContain('Password updated. Other active sessions have been signed out.'));
    expect(screen.getByLabelText('Current Password').value).toBe('');
    expect(screen.getByLabelText('New Password').value).toBe('');
    expect(authFetch).toHaveBeenCalledWith('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword: 'Old.password-123', newPassword: 'New.password-456' })
    });
  });

  it('shows validation feedback without clearing passwords when the server rejects the change', async () => {
    const authFetch = vi.fn(async () => ({
      ok: false,
      status: 403,
      json: async () => ({ message: 'Current password incorrect.' })
    }));
    renderProfile(authFetch);
    fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'Wrong.password-1' } });
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'New.password-456' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Secure Account' }).closest('form'));

    expect((await screen.findByRole('alert')).textContent).toContain('Current password incorrect.');
    expect(screen.getByLabelText('Current Password').value).toBe('Wrong.password-1');
    expect(screen.getByLabelText('New Password').value).toBe('New.password-456');
  });
});
