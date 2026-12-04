import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import Deployments from './Deployments.jsx';

let originalUrlMethod;

beforeEach(() => {
  originalUrlMethod = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalUrlMethod) Object.defineProperty(URL, 'createObjectURL', originalUrlMethod);
  else delete URL.createObjectURL;
});

const pendingDeployment = {
  id: 'DEP-UI-ACCESS-001',
  external_ref: 'EXT-UI-ACCESS-001',
  customer_name: 'Synthetic Deployment Customer',
  customer_type: 'Enterprise',
  location: 'Victoria Island, Lagos',
  plan: 'Dedicated 80Mbps',
  amount: 76543,
  payment_mode: 'Bank Transfer',
  date_of_payment: '2026-11-13',
  priority: 'P1',
  status: 'Awaiting Splicing'
};

function renderDeploymentsForRole(role) {
  const roles = [role];
  const hasRole = (allowedRoles = []) => roles.some((userRole) => allowedRoles.includes(userRole));
  const contextValue = {
    deployments: [pendingDeployment],
    authFetch: vi.fn(),
    refreshSystemData: vi.fn(),
    hasRole
  };
  render(
    <AppContext.Provider value={contextValue}>
      <Deployments />
    </AppContext.Provider>
  );
}

describe('deployment table field visibility', () => {
  it('shows provisioning details without payment data to NOC users', () => {
    renderDeploymentsForRole('NOC');

    expect(screen.getByRole('columnheader', { name: 'Service Plan' })).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Initial Payment' })).toBeNull();
    expect(screen.queryByText(/₦76,543/)).toBeNull();
  });

  it('keeps initial-payment details visible for Sales users', () => {
    renderDeploymentsForRole('Sales');

    expect(screen.getByRole('columnheader', { name: 'Initial Payment' })).toBeTruthy();
    expect(screen.getByText(/₦76,543/)).toBeTruthy();
  });

  it('keeps financial fields out of the operational CSV projection', async () => {
    const createObjectURL = vi.fn(() => 'blob:deployment-csv');
    const pendingTimeouts = [];
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL });
    vi.spyOn(window, 'setTimeout').mockImplementation((callback) => {
      pendingTimeouts.push(callback);
      return 0;
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderDeploymentsForRole('NOC');

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV (1 rows)' }));
    const exportedCsv = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error || new Error('Deployment CSV could not be read.'));
      reader.readAsText(createObjectURL.mock.calls[0][0]);
    });

    expect(exportedCsv).toContain('Synthetic Deployment Customer');
    expect(exportedCsv).not.toContain('Initial payment');
    expect(exportedCsv).not.toContain('76543');
    pendingTimeouts.forEach((callback) => callback());
  });
});
