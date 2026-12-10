/**
 * Main Layout (UI test)
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppContext } from '../../context/AppContext.jsx';
import MainLayout from './MainLayout.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function RoutePage({ title, nextPath, nextLabel }) {
  return (
    <section>
      <h1>{title}</h1>
      <Link to={nextPath}>{nextLabel}</Link>
    </section>
  );
}

function renderMainLayout() {
  const authFetch = vi.fn(async (route) => route === '/api/auth/notifications'
    ? { ok: true, json: async () => [] }
    : { ok: true, json: async () => ({}) });
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => ({ status: 'ready', uptimeSeconds: 90 })
  })));

  render(
    <MemoryRouter initialEntries={['/sales']}>
      <AppContext.Provider value={{
        user: {
          id: 'EMP-MAIN-LAYOUT-UI',
          username: 'layout.user',
          fullname: 'Synthetic Layout User',
          roles: ['Management']
        },
        authFetch,
        logout: vi.fn(),
        realtimeStatus: 'connected',
        dataSync: { status: 'ready', failedRequests: 0, lastSyncedAt: Date.now() },
        refreshSystemData: vi.fn(),
        sales: [],
        salesSummary: null,
        deployments: [],
        deploymentSummary: null,
        customers: [],
        customerSummary: null,
        tickets: [],
        teams: [],
        workOrders: [],
        inventory: [],
        ledger: [],
        revenueSummary: null,
        requisitions: [],
        staff: []
      }}>
        <Routes>
          <Route path="/" element={<MainLayout />}>
            <Route path="sales" element={<RoutePage title="Sales module" nextPath="/deployments" nextLabel="Open deployments" />} />
            <Route path="deployments" element={<RoutePage title="Deployments module" nextPath="/customers" nextLabel="Open customers" />} />
            <Route path="customers" element={<RoutePage title="Customers module" nextPath="/sales" nextLabel="Return to sales" />} />
          </Route>
        </Routes>
      </AppContext.Provider>
    </MemoryRouter>
  );
}

describe('main layout page transitions', () => {
  it('replaces the page guide instead of retaining guides from previously visited routes', async () => {
    renderMainLayout();

    expect(screen.getByRole('heading', { name: 'Sales module' })).toBeTruthy();
    expect(screen.getAllByRole('heading', { name: 'What this workspace is for' })).toHaveLength(1);
    expect(screen.getByText(/Qualify and progress opportunities/)).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: 'Open deployments' }));
    expect(await screen.findByRole('heading', { name: 'Deployments module' })).toBeTruthy();
    expect(screen.getAllByRole('heading', { name: 'What this workspace is for' })).toHaveLength(1);
    expect(screen.getByText(/Coordinate new installations/)).toBeTruthy();
    expect(screen.queryByText(/Qualify and progress opportunities/)).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: 'Open customers' }));
    expect(await screen.findByRole('heading', { name: 'Customers module' })).toBeTruthy();
    expect(screen.getAllByRole('heading', { name: 'What this workspace is for' })).toHaveLength(1);
    expect(screen.getByText(/Maintain authorized customer account/)).toBeTruthy();
    expect(screen.queryByText(/Coordinate new installations/)).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: 'Return to sales' }));
    expect(await screen.findByRole('heading', { name: 'Sales module' })).toBeTruthy();
    expect(screen.getAllByRole('heading', { name: 'What this workspace is for' })).toHaveLength(1);
    expect(screen.getByText(/Qualify and progress opportunities/)).toBeTruthy();
    expect(screen.queryByText(/Maintain authorized customer account/)).toBeNull();
  });
});
