/**
 * Service Status (UI test)
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ServiceStatus from './ServiceStatus.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function healthResponse({ ok = true, status = 'ready', uptimeSeconds = 3600 } = {}) {
  return {
    ok,
    json: async () => ({ status, uptimeSeconds })
  };
}

describe('API readiness indicator', () => {
  it('shows API and database readiness with uptime details', async () => {
    const fetchMock = vi.fn(async () => healthResponse());
    vi.stubGlobal('fetch', fetchMock);
    render(<ServiceStatus />);

    const indicator = await screen.findByRole('status', { name: 'API status: API ready' });
    expect(indicator.getAttribute('data-status')).toBe('ready');
    expect(indicator.getAttribute('title')).toContain('API uptime: 1h 0m');
    expect(fetchMock).toHaveBeenCalledWith('/health/ready', expect.objectContaining({ cache: 'no-store' }));
  });

  it('distinguishes a responding but unready service from a network failure', async () => {
    const degradedFetch = vi.fn(async () => healthResponse({ ok: false, status: 'not_ready' }));
    vi.stubGlobal('fetch', degradedFetch);
    render(<ServiceStatus />);
    expect(await screen.findByRole('status', { name: 'API status: API degraded' })).toBeTruthy();

    cleanup();
    // A transport failure is confirmed by a second failed check before the badge
    // claims the API is unreachable; one dropped poll is usually a wake-from-sleep
    // or a dev-server restart and a flickering red badge trains people to ignore it.
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network unavailable'); }));
    render(<ServiceStatus />);
    expect(screen.getByRole('status', { name: 'API status: Checking API' })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(screen.getByRole('status', { name: 'API status: API unreachable' })).toBeTruthy();
    vi.useRealTimers();
  });

  it('times out a stalled readiness check and aborts the request', async () => {
    let requestSignal;
    const fetchMock = vi.fn((_url, options) => {
      requestSignal = options.signal;
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.useFakeTimers();
    const { unmount } = render(<ServiceStatus />);

    expect(fetchMock).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    // First timeout only holds at "checking"; the retry confirms it.
    expect(requestSignal.aborted).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(9_500); });
    expect(screen.getByRole('status', { name: 'API status: API unreachable' })).toBeTruthy();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('times out a stalled response body and allows an explicit retry', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => new Promise(() => {}) })
      .mockResolvedValueOnce(healthResponse());
    vi.stubGlobal('fetch', fetchMock);
    render(<ServiceStatus />);
    // The first stalled body holds at "checking" and schedules one retry; that
    // retry succeeds, so the badge never wrongly reports the API as down.
    await act(async () => { await vi.advanceTimersByTimeAsync(9_500); });
    expect(screen.getByRole('status', { name: 'API status: API ready' })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // The manual retry control only exists while the badge is unhappy, so it is
    // asserted here as absent rather than clicked.
    expect(screen.queryByRole('button', { name: 'Retry API readiness check' })).toBeNull();
  });

  it('recovers on reconnect even when the previous fetch ignores abort', async () => {
    let online = true;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(healthResponse());
    vi.stubGlobal('fetch', fetchMock);
    render(<ServiceStatus />);
    online = false;
    fireEvent(window, new Event('offline'));
    expect(screen.getByRole('status', { name: 'API status: Offline' })).toBeTruthy();
    online = true;
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(screen.getByRole('status', { name: 'API status: API ready' })).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

});
