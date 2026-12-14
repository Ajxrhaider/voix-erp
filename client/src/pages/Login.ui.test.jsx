/**
 * Login (UI test)
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import Login from './Login.jsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  sessionStorage.clear();
});

function renderLogin(login = vi.fn()) {
  render(
    <AppContext.Provider value={{ login }}>
      <Login />
    </AppContext.Provider>
  );
  return login;
}

function fillCredentials() {
  fireEvent.change(screen.getByRole('textbox', { name: 'Username' }), { target: { value: 'staff-user' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic-password' } });
}

describe('sign-in flow', () => {
  it('prevents duplicate submissions while pending and stores a successful session', async () => {
    let resolveLogin;
    const fetchMock = vi.fn(() => new Promise((resolve) => { resolveLogin = resolve; }));
    vi.stubGlobal('fetch', fetchMock);
    const login = renderLogin();
    fillCredentials();

    const form = screen.getByRole('button', { name: 'Sign In' }).closest('form');
    fireEvent.submit(form);
    expect(await screen.findByRole('button', { name: 'Signing in…' })).toBeTruthy();
    fireEvent.submit(form);
    expect(fetchMock).toHaveBeenCalledOnce();

    await act(async () => {
      resolveLogin({
        ok: true,
        status: 200,
        json: async () => ({ token: 'synthetic-session-token', user: { id: 'EMP-UI-LOGIN' } })
      });
    });
    await waitFor(() => expect(login).toHaveBeenCalledWith(
      'synthetic-session-token',
      { id: 'EMP-UI-LOGIN' }
    ));
  });

  it('shows a retry countdown and request reference after the server rate-limits sign-in', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 429,
      headers: { get: (name) => name.toLowerCase() === 'retry-after' ? '25' : null },
      json: async () => ({
        message: 'Too many sign-in attempts. Try again shortly.',
        retryAfterSeconds: 25,
        requestId: 'request-test-123'
      })
    })));
    renderLogin();
    fillCredentials();
    fireEvent.submit(screen.getByRole('button', { name: 'Sign In' }).closest('form'));

    expect((await screen.findByRole('alert')).textContent).toContain('Reference: request-test-123');
    const retryButton = screen.getByRole('button', { name: 'Try again in 25s' });
    expect(retryButton.disabled).toBe(true);
    expect(screen.getByLabelText('Username').disabled).toBe(true);
  });

  it('gives a connection-specific message when the API cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    renderLogin();
    fillCredentials();
    fireEvent.submit(screen.getByRole('button', { name: 'Sign In' }).closest('form'));

    expect((await screen.findByRole('alert')).textContent)
      .toContain('Unable to reach the Voix ERP API.');
  });

  it('reports a stalled API request as a timeout instead of leaving sign-in pending', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    })));
    renderLogin();
    fillCredentials();
    fireEvent.submit(screen.getByRole('button', { name: 'Sign In' }).closest('form'));

    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(screen.getByRole('alert').textContent).toContain('API request timed out.');
    expect(screen.getByRole('button', { name: 'Sign In' }).disabled).toBe(false);
  });

  it('shows the test-data reset notice carried across the forced sign-out once', () => {
    sessionStorage.setItem('voix_reset_notice', 'Test data was cleared. Sign in again with an existing account.');
    renderLogin();
    expect(screen.getByRole('status').textContent).toContain('Test data was cleared.');
    // Consumed on render: a later manual sign-out must not repeat it.
    expect(sessionStorage.getItem('voix_reset_notice')).toBeNull();
  });

  it('recovers when the API sends headers but stalls while sending the body', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200, json: () => new Promise(() => {})
    })));
    renderLogin();
    fillCredentials();
    fireEvent.submit(screen.getByRole('button', { name: 'Sign In' }).closest('form'));
    await act(async () => { await Promise.resolve(); vi.advanceTimersByTime(30_000); });
    expect(screen.getByRole('alert').textContent).toContain('API request timed out.');
    expect(screen.getByRole('button', { name: 'Sign In' }).disabled).toBe(false);
  });

});
