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
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import HR from './HR.jsx';

afterEach(() => cleanup());

function renderHr(roles, staff = []) {
  const contextValue = {
    staff,
    authFetch: async () => ({ ok: true, json: async () => ({}) }),
    refreshSystemData: async () => {},
    hasRole: (allowedRoles = []) => roles.some((role) => [
      ...allowedRoles, 'Management', 'GM', 'Dev'
    ].includes(role))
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
  });
});
