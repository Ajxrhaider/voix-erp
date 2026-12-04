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

    expect(screen.getByText('₦12,345')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Executive snapshot' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open Human Resources role overview/ }).getAttribute('href')).toBe('/roles/human-resources');
    expect(screen.getByText('People & Culture')).toBeTruthy();
    expect(screen.getByRole('link', { name: /HR Directory/ }).getAttribute('href')).toBe('/hr');
    expect(screen.getByRole('link', { name: /^Requisitions$/ }).getAttribute('href')).toBe('/requisitions');
    expect(screen.queryByRole('link', { name: /Sales Pipeline/ })).toBeNull();
  });
});
