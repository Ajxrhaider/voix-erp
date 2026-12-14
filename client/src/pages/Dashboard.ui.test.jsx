/**
 * Dashboard (UI test)
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppContext } from '../context/AppContext.jsx';
import Dashboard from './Dashboard.jsx';

afterEach(() => cleanup());

describe('executive dashboard aggregate values', () => {
  it('renders pipeline value and pending installs from aggregate summaries', () => {
    const roles = ['HR'];
    const contextValue = {
      user: { fullname: 'Synthetic HR Viewer', roles },
      customers: [],
      customerSummary: { active_subscribers: 11 },
      sales: [],
      salesSummary: { pipeline_value: 12345 },
      deployments: [],
      deploymentSummary: { pending_count: 42 },
      tickets: [],
      workOrders: [],
      ledger: [],
      revenueSummary: { gross_income_kobo: 0 },
      hasRole: (allowedRoles = []) => allowedRoles.some((role) => roles.includes(role))
    };

    render(
      <MemoryRouter>
        <AppContext.Provider value={contextValue}>
          <Dashboard />
        </AppContext.Provider>
      </MemoryRouter>
    );

    expect(screen.getByText('NGN 12,345')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Executive snapshot' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open Human Resources role overview/ }).getAttribute('href')).toBe('/roles/human-resources');
    expect(screen.getByText('People & Culture')).toBeTruthy();
    expect(screen.getByRole('link', { name: /HR Directory/ }).getAttribute('href')).toBe('/hr');
    expect(screen.getByRole('link', { name: /^Requisitions$/ }).getAttribute('href')).toBe('/requisitions');
    expect(screen.queryByRole('link', { name: /Sales Pipeline/ })).toBeNull();
  });

  it('renders malformed aggregate values as zero instead of NaN', () => {
    const roles = ['HR'];
    const contextValue = {
      user: { fullname: 'Synthetic HR Viewer', roles },
      customers: [],
      customerSummary: { active_subscribers: 'not-a-number' },
      sales: [],
      salesSummary: { pipeline_value: null },
      deployments: [],
      deploymentSummary: { pending_count: undefined },
      tickets: [],
      workOrders: [],
      // A ledger row with a missing amount must not poison the gross revenue sum.
      ledger: [],
      revenueSummary: { gross_income_kobo: 'n/a' },
      hasRole: (allowedRoles = []) => allowedRoles.some((role) => roles.includes(role))
    };

    render(
      <MemoryRouter>
        <AppContext.Provider value={contextValue}>
          <Dashboard />
        </AppContext.Provider>
      </MemoryRouter>
    );

    expect(screen.queryByText(/NaN/)).toBeNull();
    // Gross revenue and sales pipeline both fall back to zero.
    expect(screen.getAllByText('NGN 0').length).toBeGreaterThanOrEqual(2);
  });

  it('shows the pending-work strip only for pages the role can open', () => {
    // Customer Service can open /cs and /work-orders but not /deployments, so
    // the pending cards must skip the installation count for that role.
    const roles = ['Customer Service'];
    const contextValue = {
      user: { fullname: 'Synthetic CS Viewer', roles },
      customers: [],
      customerSummary: { active_subscribers: 0 },
      sales: [],
      salesSummary: { pipeline_value: 0 },
      deployments: [{ id: 'DEP-1', status: 'Pending' }],
      deploymentSummary: { pending_count: 1 },
      tickets: [
        { id: 'TKT-1', status: 'Open', created_at: '2026-01-01T00:00:00.000Z' },
        { id: 'TKT-2', status: 'Resolved', created_at: '2026-01-01T00:00:00.000Z' }
      ],
      workOrders: [{ id: 'WO-1', status: 'Assigned' }, { id: 'WO-2', status: 'Fulfilled' }],
      requisitions: [{ id: 'REQ-1', approval_stage: 'Pending GM' }],
      ledger: [],
      revenueSummary: { gross_income_kobo: 0 },
      hasRole: (allowedRoles = []) => allowedRoles.some((role) => roles.includes(role))
    };

    render(
      <MemoryRouter>
        <AppContext.Provider value={contextValue}>
          <Dashboard />
        </AppContext.Provider>
      </MemoryRouter>
    );

    expect(screen.getByRole('heading', { name: 'Pending work' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open service tickets/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Work orders in progress/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Installations pending/ })).toBeNull();
    // Three open items for this role: one ticket, one work order and one
    // requisition. Installations are excluded because /deployments is closed.
    expect(screen.getByRole('link', { name: /Requisitions awaiting action/ })).toBeTruthy();
    expect(screen.getByText('3 open items')).toBeTruthy();
  });

  it('sums only finite ledger amounts when no revenue summary is available', () => {
    const roles = ['Accounting'];
    const contextValue = {
      user: { fullname: 'Synthetic Finance Viewer', roles },
      customers: [],
      customerSummary: null,
      sales: [],
      salesSummary: null,
      deployments: [],
      deploymentSummary: null,
      tickets: [],
      workOrders: [],
      ledger: [
        { id: 1, type: 'Income', gross_amount: 2500 },
        { id: 2, type: 'Income', gross_amount: null },
        { id: 3, type: 'Income', gross_amount: 'broken' },
        { id: 4, type: 'Expense', gross_amount: 999 }
      ],
      revenueSummary: null,
      hasRole: (allowedRoles = []) => allowedRoles.some((role) => roles.includes(role))
    };

    render(
      <MemoryRouter>
        <AppContext.Provider value={contextValue}>
          <Dashboard />
        </AppContext.Provider>
      </MemoryRouter>
    );

    // Only the valid income row counts; expenses and junk are excluded.
    expect(screen.getByText('NGN 2,500')).toBeTruthy();
    expect(screen.queryByText(/NaN/)).toBeNull();
  });
});
