/**
 * Deployments (UI test)
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

function renderDeploymentsForRole(role, { customers = [], authFetch = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'DEP-UI-CREATED' }) })), refreshSystemData = vi.fn(async () => {}) } = {}) {
  const roles = [role];
  const hasRole = (allowedRoles = []) => roles.some((userRole) => allowedRoles.includes(userRole));
  const contextValue = {
    deployments: [pendingDeployment],
    customers,
    authFetch,
    refreshSystemData,
    hasRole
  };
  render(
    <AppContext.Provider value={contextValue}>
      <Deployments />
    </AppContext.Provider>
  );
}

describe('deployment customer linking', () => {
  it('keeps deployment completion open and blocks another completion while saving', async () => {
    let resolveRequest;
    const authFetch = vi.fn(() => new Promise((resolve) => { resolveRequest = resolve; }));
    renderDeploymentsForRole('NOC', { authFetch });
    fireEvent.click(screen.getByRole('button', { name: 'Complete & activate' }));
    const submitButton = screen.getByRole('button', { name: 'Complete & activate profile' });
    fireEvent.submit(submitButton.closest('form'));

    expect(authFetch).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Cancel' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Complete & activate' }).disabled).toBe(true);
    resolveRequest({ ok: true, json: async () => ({ message: 'Deployment completed.' }) });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Complete & activate profile' })).toBeNull());
  });

  it('lets authorized deployment staff link a manual deployment to the exact existing profile', async () => {
    const customer = {
      id: 'CUST-UI-LINKED',
      voix_no: 'VN-UI-LINKED',
      name: 'Synthetic Linked Deployment Customer',
      customer_type: 'Enterprise',
      email: 'linked@example.test',
      phone: '+2348000000100'
    };
    const authFetch = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'DEP-UI-CREATED' }) }));
    const refreshSystemData = vi.fn(async () => {});
    renderDeploymentsForRole('NOC', { customers: [customer], authFetch, refreshSystemData });

    fireEvent.click(screen.getByRole('button', { name: 'Manual Deployment' }));
    fireEvent.change(screen.getByLabelText('Link existing customer profile'), { target: { value: customer.id } });
    expect(screen.getByLabelText('Customer Name').value).toBe(customer.name);
    expect(screen.getByLabelText('Email Address (optional)').value).toBe(customer.email);

    fireEvent.change(screen.getByLabelText('Exact Address / Location'), { target: { value: 'Ikeja, Lagos' } });
    fireEvent.change(screen.getByLabelText('Date of Payment'), { target: { value: '2026-11-13' } });
    fireEvent.change(screen.getByLabelText('Amount paid (NGN)'), { target: { value: '12000' } });
    fireEvent.change(screen.getByLabelText('Service Plan'), { target: { value: 'Enterprise 50Mbps' } });
    fireEvent.change(screen.getByLabelText('Sales made by'), { target: { value: 'Synthetic Operator' } });
    fireEvent.click(screen.getByRole('button', { name: 'Initialize Deployment' }));

    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));
    const requestBody = JSON.parse(authFetch.mock.calls[0][1].body);
    expect(requestBody.customer_id).toBe(customer.id);
    expect(requestBody.customer_name).toBe(customer.name);
    expect(refreshSystemData).toHaveBeenCalledTimes(1);
  });
});

describe('deployment table field visibility', () => {
  it('shows provisioning details without payment data to NOC users', () => {
    renderDeploymentsForRole('NOC');

    expect(screen.getByRole('columnheader', { name: 'Service Plan' })).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Initial Payment' })).toBeNull();
    expect(screen.queryByText(/NGN 76,543/)).toBeNull();
  });

  it('keeps initial-payment details visible for Sales users', () => {
    renderDeploymentsForRole('Sales');

    expect(screen.getByRole('columnheader', { name: 'Initial Payment' })).toBeTruthy();
    expect(screen.getByText(/NGN 76,543/)).toBeTruthy();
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
