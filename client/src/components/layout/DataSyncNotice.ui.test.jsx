/**
 * Data Sync Notice (UI test)
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppContext } from '../../context/AppContext.jsx';
import DataSyncNotice from './DataSyncNotice.jsx';

afterEach(cleanup);

function renderNotice(dataSync) {
  const refreshSystemData = vi.fn().mockResolvedValue(undefined);
  render(
    <AppContext.Provider value={{ dataSync, refreshSystemData }}>
      <DataSyncNotice />
    </AppContext.Provider>
  );
  return refreshSystemData;
}

describe('ERP data refresh notice', () => {
  it('explains partial/stale data and offers a retry action', () => {
    const refreshSystemData = renderNotice({
      status: 'partial',
      failedRequests: 2,
      lastSyncedAt: Date.UTC(2026, 0, 1, 12, 30)
    });

    expect(screen.getByRole('alert').textContent).toContain('Some ERP data could not be refreshed.');
    expect(screen.getByRole('alert').textContent).toContain('2 data sources failed');
    expect(screen.getByRole('alert').textContent).toContain('Last full refresh:');
    fireEvent.click(screen.getByRole('button', { name: 'Retry data refresh' }));
    expect(refreshSystemData).toHaveBeenCalledOnce();
  });

  it('shows progress while refreshing and stays hidden for a healthy sync', () => {
    const { unmount } = render(
      <AppContext.Provider value={{ dataSync: { status: 'syncing' }, refreshSystemData: vi.fn() }}>
        <DataSyncNotice />
      </AppContext.Provider>
    );
    expect(screen.getByRole('status').textContent).toContain('Refreshing ERP data');

    unmount();
    renderNotice({ status: 'ready', failedRequests: 0, lastSyncedAt: Date.now() });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
