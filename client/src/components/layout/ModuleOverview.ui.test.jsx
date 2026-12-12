/**
 * Module Overview (UI test)
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppContext } from '../../context/AppContext.jsx';
import ModuleOverview from './ModuleOverview.jsx';

afterEach(() => cleanup());

function renderOverview({ pathname = '/sales', roles = ['Sales'], ...overrides } = {}) {
  const contextValue = {
    user: { roles },
    sales: [{ stage: 'Lead', amount: 12000 }, { stage: 'Lost', amount: 6000 }],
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
    staff: [],
    ...overrides
  };
  render(
    <MemoryRouter initialEntries={[pathname]}>
      <AppContext.Provider value={contextValue}>
        <ModuleOverview pathname={pathname} />
      </AppContext.Provider>
    </MemoryRouter>
  );
}

describe('module page guide', () => {
  it('explains the module, shows role-scoped signals, and links only authorized related tools', () => {
    renderOverview();

    expect(screen.getByRole('heading', { name: 'What this workspace is for' })).toBeTruthy();
    expect(screen.getByText(/Qualify and progress opportunities/)).toBeTruthy();
    expect(screen.getByText('Open opportunities')).toBeTruthy();
    expect(screen.getByText('1')).toBeTruthy();
    expect(screen.getByText('NGN 12,000')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Deployments/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Requisitions/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Accounting/ })).toBeNull();
  });

  it('includes personal account tools in the HR workspace guide', () => {
    renderOverview({ pathname: '/hr', roles: ['HR'] });

    expect(screen.getByRole('link', { name: /My account/ }).getAttribute('href')).toBe('/profile');
    expect(screen.getByRole('link', { name: /Requisitions/ })).toBeTruthy();
  });

  it('counts low stock from the safe server signal when alert thresholds are hidden', () => {
    renderOverview({
      pathname: '/inventory',
      roles: ['Sales'],
      inventory: [
        { id: 'INV-LOW-SIGNAL', item_name: 'Synthetic Low Stock Item', qty: 1, is_low_stock: 1 },
        { id: 'INV-HEALTHY-SIGNAL', item_name: 'Synthetic Healthy Item', qty: 20, is_low_stock: 0 }
      ]
    });

    expect(screen.getByText('Tracked items')).toBeTruthy();
    expect(screen.getByText('Low-stock alerts')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('1')).toBeTruthy();
  });

  it('lets users collapse and reopen the overview without affecting the page', () => {
    renderOverview({ pathname: '/noc', roles: ['NOC'] });

    fireEvent.click(screen.getByRole('button', { name: 'Hide overview' }));
    expect(screen.queryByText(/Confirm impact and priority/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show overview' }));
    expect(screen.getByText(/Confirm impact and priority/)).toBeTruthy();
  });
});
