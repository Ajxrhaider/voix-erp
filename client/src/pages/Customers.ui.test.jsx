/**
 * Customers (UI test)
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
import Customers from './Customers.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const customer = {
  id: 'CUST-UI-PAYMENT',
  name: 'Synthetic Payment Customer',
  voix_no: 'VN-PAY-UI',
  status: 'Active',
  outstanding_balance: 500,
  amount_payable: 100,
  next_due_date: '2026-12-01'
};

function renderCustomers(authFetch, customerRows = [customer]) {
  const refreshSystemData = vi.fn(async () => {});
  const hasRole = vi.fn((roles) => roles.includes('Customer Service'));
  const rendered = render(
    <AppContext.Provider value={{
      customers: customerRows,
      authFetch: async (route, options) => {
        const response = options === undefined ? await authFetch(route) : await authFetch(route, options);
        return options?.consumeResponse ? options.consumeResponse(response) : response;
      },
      refreshSystemData,
      hasRole,
      user: { id: 'EMP-UI-CUSTOMERS', fullname: 'Synthetic Payment Clerk', roles: ['Customer Service'] }
    }}>
      <Customers />
    </AppContext.Provider>
  );
  return { refreshSystemData, container: rendered.container };
}

function createAuthFetch(paymentRequest) {
  return vi.fn((route) => {
    if (route === '/api/crm/customers/customer-groups') {
      return Promise.resolve({ ok: true, json: async () => [] });
    }
    if (route === '/api/crm/customers/payment-due') {
      return Promise.resolve({ ok: true, json: async () => ({ notice_days: 7 }) });
    }
    if (route.endsWith('/payments')) return paymentRequest();
    return Promise.resolve({ ok: true, json: async () => ({}) });
  });
}

describe('customer subscription payment form', () => {
  it('prevents duplicate manual customer posts and reports refresh failure after a saved profile', async () => {
    let resolveCreate;
    const refreshSystemData = vi.fn(async () => { throw new Error('Synthetic refresh failure'); });
    const authFetch = vi.fn((route) => {
      if (route === '/api/crm/customers/customer-groups') return Promise.resolve({ ok: true, json: async () => [] });
      if (route === '/api/crm/customers/payment-due') return Promise.resolve({ ok: true, json: async () => ({ notice_days: 7 }) });
      if (route === '/api/crm/customers') return new Promise((resolve) => { resolveCreate = resolve; });
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
    render(
      <AppContext.Provider value={{
        customers: [customer],
        authFetch,
        refreshSystemData,
        hasRole: (roles) => roles.includes('Customer Service'),
        user: { id: 'EMP-UI-CUSTOMER-CREATE', fullname: 'Synthetic Customer Clerk', roles: ['Customer Service'] }
      }}>
        <Customers />
      </AppContext.Provider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add customer' }));
    const dialog = screen.getByRole('dialog', { name: 'Create customer profile' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Customer name' }), { target: { value: 'Synthetic New Customer' } });
    const form = screen.getByRole('button', { name: 'Create profile' }).closest('form');
    fireEvent.submit(form);

    expect(await screen.findByRole('button', { name: 'Creating profile…' })).toBeTruthy();
    expect(dialog.getAttribute('aria-busy')).toBe('true');
    expect(form.querySelector('fieldset').disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Close customer form' }).disabled).toBe(true);
    fireEvent.submit(form);
    expect(authFetch.mock.calls.filter(([route]) => route === '/api/crm/customers')).toHaveLength(1);

    await act(async () => resolveCreate({ ok: true, json: async () => ({ id: 'CUST-UI-CREATED' }) }));
    expect(refreshSystemData).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Create customer profile' })).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Customer profile was created, but the customer list could not be refreshed');
  });

  it('keeps billing columns readable and filters due accounts without hiding inactive records by default', () => {
    const overdueCustomer = {
      ...customer,
      id: 'CUST-UI-OVERDUE',
      name: 'Synthetic Overdue Customer',
      status: 'Active',
      next_due_date: '2000-01-01'
    };
    const inactiveCustomer = {
      ...customer,
      id: 'CUST-UI-INACTIVE',
      name: 'Synthetic Inactive Customer',
      status: 'Suspended',
      next_due_date: '2000-01-01'
    };
    const futureCustomer = {
      ...customer,
      next_due_date: '2999-12-01',
      voix_no: 'VN-R-GRK-OLT04-260950-EXTRA-LONG'
    };
    const authFetch = createAuthFetch(async () => ({ ok: true, json: async () => ({}) }));
    const { container } = renderCustomers(authFetch, [futureCustomer, overdueCustomer, inactiveCustomer]);

    const table = container.querySelector('table');
    expect(screen.getByRole('region', { name: /Customer accounts table, scroll horizontally/ }).getAttribute('tabindex')).toBe('0');
    expect(screen.getByText(/Swipe across the customer table/)).toBeTruthy();
    expect(table.className).toContain('table-fixed');
    expect(table.querySelectorAll('colgroup col')).toHaveLength(8);
    expect(screen.getByRole('columnheader', { name: 'Subscription' }).className).toContain('whitespace-nowrap');
    expect(screen.getByRole('columnheader', { name: 'Next due' }).className).toContain('whitespace-nowrap');
    const longVoixNumber = screen.getByText(futureCustomer.voix_no);
    expect(longVoixNumber.className).toContain('truncate');
    expect(longVoixNumber.getAttribute('title')).toBe(futureCustomer.voix_no);
    expect(screen.getByText('Synthetic Inactive Customer')).toBeTruthy();

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter customer accounts' }), { target: { value: 'due' } });
    expect(screen.getByText('Synthetic Overdue Customer')).toBeTruthy();
    expect(screen.queryByText('Synthetic Inactive Customer')).toBeNull();
    expect(screen.queryByText('Synthetic Payment Customer')).toBeNull();
  });

  it('ignores a late profile response after switching to another customer', async () => {
    const firstCustomer = { ...customer, id: 'CUST-UI-FIRST', name: 'First synthetic customer', voix_no: 'VN-FIRST' };
    const secondCustomer = { ...customer, id: 'CUST-UI-SECOND', name: 'Second synthetic customer', voix_no: 'VN-SECOND' };
    let resolveFirstProfile;
    let resolveSecondProfile;
    const firstProfileRequest = new Promise((resolve) => { resolveFirstProfile = resolve; });
    const secondProfileRequest = new Promise((resolve) => { resolveSecondProfile = resolve; });
    const authFetch = vi.fn((route) => {
      if (route.includes(`${firstCustomer.id}/profile`)) return firstProfileRequest;
      if (route.includes(`${secondCustomer.id}/profile`)) return secondProfileRequest;
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
    renderCustomers(authFetch, [firstCustomer, secondCustomer]);

    const profileButtons = screen.getAllByRole('button', { name: /^View full profile for / });
    fireEvent.click(profileButtons[0]);
    fireEvent.click(screen.getAllByRole('button', { name: /^View full profile for / })[1]);

    const firstRequest = authFetch.mock.calls.find(([route]) => route.includes(`${firstCustomer.id}/profile`));
    expect(firstRequest[1].signal.aborted).toBe(true);
    await act(async () => resolveSecondProfile({
      ok: true,
      json: async () => ({ customer: secondCustomer, queries: [], payments: [], deployments: [] })
    }));
    expect(await screen.findByRole('dialog', { name: secondCustomer.name })).toBeTruthy();

    await act(async () => resolveFirstProfile({
      ok: true,
      json: async () => ({ customer: firstCustomer, queries: [], payments: [], deployments: [] })
    }));
    expect(screen.getByRole('dialog', { name: secondCustomer.name })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: firstCustomer.name })).toBeNull();
  });

  it('prevents duplicate payment posts while the ledger request is pending', async () => {
    let resolvePayment;
    const authFetch = createAuthFetch(() => new Promise((resolve) => { resolvePayment = resolve; }));
    const { refreshSystemData } = renderCustomers(authFetch);

    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(await screen.findByRole('dialog', { name: 'Record subscription payment' })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Type a customer name or Voix Number…'), { target: { value: customer.name } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '107.50' } });
    const form = screen.getByRole('button', { name: 'Post payment' }).closest('form');
    fireEvent.submit(form);

    expect(await screen.findByRole('button', { name: 'Posting payment…' })).toBeTruthy();
    expect(screen.getByPlaceholderText('0.00').closest('fieldset').disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Close payment dialog' }).disabled).toBe(true);
    fireEvent.submit(form);

    await waitFor(() => expect(authFetch.mock.calls.filter(([route]) => route.endsWith('/payments'))).toHaveLength(1));
    expect(authFetch).toHaveBeenCalledWith(`/api/crm/customers/${customer.id}/payments`, expect.objectContaining({ method: 'POST' }));

    await act(async () => {
      resolvePayment({
        ok: true,
        json: async () => ({ payment_id: 123, next_due_date: '2027-01-01' })
      });
    });

    expect(await screen.findByRole('status')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Payment recorded.');
    expect(refreshSystemData).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Record subscription payment' })).toBeNull();
  });

  it('rejects a fractional custom subscription duration before sending a payment request', async () => {
    const authFetch = createAuthFetch(async () => ({
      ok: true,
      json: async () => ({ payment_id: 123, next_due_date: '2027-01-01' })
    }));
    renderCustomers(authFetch);

    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(await screen.findByRole('dialog', { name: 'Record subscription payment' })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Type a customer name or Voix Number…'), { target: { value: customer.name } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '25.00' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Subscription duration' }), { target: { value: '-1' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Custom duration in months' }), { target: { value: '1.5' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Post payment' }).closest('form'));

    expect((await screen.findByRole('alert')).textContent)
      .toContain('Custom payment duration must be a whole number from 1 to 120 months.');
    expect(authFetch.mock.calls.filter(([route]) => route.endsWith('/payments'))).toHaveLength(0);
  });

  it('keeps the entered payment details available to correct when the server rejects them', async () => {
    const authFetch = createAuthFetch(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ message: 'Enter a valid payment date.' })
    }));
    renderCustomers(authFetch);

    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(await screen.findByRole('dialog', { name: 'Record subscription payment' })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Type a customer name or Voix Number…'), { target: { value: customer.name } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '25.00' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Post payment' }).closest('form'));

    expect((await screen.findByRole('alert')).textContent).toContain('Enter a valid payment date.');
    expect(screen.getByPlaceholderText('0.00').value).toBe('25.00');
    expect(screen.getByRole('button', { name: 'Post payment' }).disabled).toBe(false);
  });
});

function confirmLegacyImport() {
  fireEvent.click(screen.getByRole('checkbox', { name: /I understand existing records may be overwritten/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and import' }));
}

describe('archived customer import downloads', () => {
  it('keeps the original-upload URL active until the browser can start downloading it', async () => {
    const archiveId = 'ARCHIVE-UI-001';
    const objectUrl = 'blob:synthetic-archive';
    const createObjectURL = vi.fn(() => objectUrl);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
    const linkClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const nativeSetTimeout = window.setTimeout.bind(window);
    const delayedCallbacks = [];
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout').mockImplementation((callback, delay = 0, ...args) => {
      if (delay === 1_000) {
        delayedCallbacks.push(() => callback(...args));
        return delayedCallbacks.length;
      }
      return nativeSetTimeout(callback, delay, ...args);
    });
    const authFetch = vi.fn((route) => {
      if (route === '/api/crm/customers/customer-groups') {
        return Promise.resolve({ ok: true, json: async () => [] });
      }
      if (route === '/api/crm/customers/payment-due') {
        return Promise.resolve({ ok: true, json: async () => ({ notice_days: 7 }) });
      }
      if (route === '/api/crm/customers/import') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            totals: {},
            summaries: [{
              source: 'original.xlsx',
              type: 'Original file archived',
              archiveId,
              originalName: 'original.xlsx',
              fileBytes: 4,
              sheetsArchived: 1,
              sourceRowsPreserved: 1
            }]
          })
        });
      }
      if (route.endsWith(`/import-archives/${archiveId}/download`)) {
        return Promise.resolve({ ok: true, blob: async () => new Blob(['xlsx']) });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
    const { container } = renderCustomers(authFetch);

    fireEvent.change(container.querySelector('input[type="file"]'), {
      target: { files: [new File(['xlsx'], 'original.xlsx')] }
    });
    confirmLegacyImport();
    fireEvent.click(await screen.findByRole('button', { name: 'Download original' }));

    await waitFor(() => expect(linkClick).toHaveBeenCalledTimes(1));
    expect(authFetch).toHaveBeenCalledWith(`/api/crm/customers/import-archives/${archiveId}/download`);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 1_000);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    expect(delayedCallbacks.length).toBeGreaterThan(0);
    delayedCallbacks.at(-1)();
    expect(revokeObjectURL).toHaveBeenCalledWith(objectUrl);
  });
});

describe('legacy import feedback', () => {
  it('reports files needing review instead of an unconditional success', async () => {
    const authFetch = createAuthFetch(() => {});
    authFetch.mockImplementation((route) => {
      if (route === '/api/crm/customers/import') return Promise.resolve({ ok: true, json: async () => ({ totals: { customersCreated: 1 }, summaries: [{ source: 'synthetic.xlsx', type: 'Not recognized', message: 'No matching sheets' }] }) });
      if (route === '/api/crm/customers/customer-groups') return Promise.resolve({ ok: true, json: async () => [] });
      return Promise.resolve({ ok: true, json: async () => ({ notice_days: 7 }) });
    });
    const { container } = renderCustomers(authFetch);
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['test'], 'synthetic.xlsx')] } });
    confirmLegacyImport();
    expect(await screen.findByText(/Import finished with items needing review/)).toBeTruthy();
    expect(screen.getByText(/No matching sheets/)).toBeTruthy();
  });

  it('distinguishes a completed import from a failed refresh', async () => {
    const authFetch = vi.fn((route) => {
      if (route === '/api/crm/customers/import') return Promise.resolve({ ok: true, json: async () => ({ totals: {}, summaries: [] }) });
      if (route === '/api/crm/customers/customer-groups') return Promise.resolve({ ok: true, json: async () => [] });
      return Promise.resolve({ ok: true, json: async () => ({ notice_days: 7 }) });
    });
    const { container } = render(<AppContext.Provider value={{ customers: [], authFetch: async (route, options) => { const response = await authFetch(route, options); return options?.consumeResponse ? options.consumeResponse(response) : response; }, refreshSystemData: vi.fn().mockRejectedValue(new Error('offline')), hasRole: () => true, user: { roles: [] } }}><Customers /></AppContext.Provider>);
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['test'], 'synthetic.xlsx')] } });
    confirmLegacyImport();
    expect(await screen.findByText(/import finished, but the customer list could not be refreshed/i)).toBeTruthy();
  });
});

describe('unlinked legacy records', () => {
  it('flags unlinked imports for review and shows the count', async () => {
    const authFetch = vi.fn((route) => {
      if (route === '/api/crm/customers/import') return Promise.resolve({ ok: true, json: async () => ({ totals: {}, summaries: [{ source: 'queries.xlsx', type: 'Customer queries / tickets', queriesCreated: 2, queriesUpdated: 0, unlinkedCustomers: 1 }] }) });
      if (route === '/api/crm/customers/customer-groups') return Promise.resolve({ ok: true, json: async () => [] });
      return Promise.resolve({ ok: true, json: async () => ({ notice_days: 7 }) });
    });
    const { container } = renderCustomers(authFetch);
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['test'], 'queries.xlsx')] } });
    confirmLegacyImport();
    expect(await screen.findByText(/Import finished with items needing review/)).toBeTruthy();
    expect(screen.getByText(/1 records unlinked; review customer identities/)).toBeTruthy();
  });
});

describe('deployment payment review feedback', () => {
  it('warns when an imported deployment has ambiguous ledger matches', async () => {
    const authFetch = vi.fn((route) => {
      if (route === '/api/crm/customers/import') return Promise.resolve({ ok: true, json: async () => ({ totals: {}, summaries: [{ source: 'deployments.xlsx', type: 'Deployments', deploymentsCreated: 1, ambiguousPayments: 1 }] }) });
      if (route === '/api/crm/customers/customer-groups') return Promise.resolve({ ok: true, json: async () => [] });
      return Promise.resolve({ ok: true, json: async () => ({ notice_days: 7 }) });
    });
    const { container } = renderCustomers(authFetch);
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['test'], 'deployments.xlsx')] } });
    confirmLegacyImport();
    expect(await screen.findByText(/Import finished with items needing review/)).toBeTruthy();
    expect(screen.getByText(/1 deployment payments need ledger review/)).toBeTruthy();
  });
});

describe('invoice conflict feedback', () => {
  it('flags invoice conflicts rather than reporting unconditional success', async () => {
    const authFetch = vi.fn((route) => {
      if (route === '/api/crm/customers/import') return Promise.resolve({ ok: true, json: async () => ({ totals: {}, summaries: [{ source: 'income.xlsx', type: 'Income day book', ledgerEntriesImported: 0, invoiceConflicts: 1 }] }) });
      if (route === '/api/crm/customers/customer-groups') return Promise.resolve({ ok: true, json: async () => [] });
      return Promise.resolve({ ok: true, json: async () => ({ notice_days: 7 }) });
    });
    const { container } = renderCustomers(authFetch);
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['test'], 'income.xlsx')] } });
    confirmLegacyImport();
    expect(await screen.findByText(/Import finished with items needing review/)).toBeTruthy();
    expect(screen.getByText(/1 invoice conflicts skipped; review ledger entries/)).toBeTruthy();
  });
});

describe('import request reliability', () => {
  it('prevents concurrent submissions until the import response is consumed', async () => {
    let resolveBody;
    const authFetch = vi.fn((route) => {
      if (route === '/api/crm/customers/import') return Promise.resolve({ ok: true, json: () => new Promise((resolve) => { resolveBody = resolve; }) });
      if (route === '/api/crm/customers/customer-groups') return Promise.resolve({ ok: true, json: async () => [] });
      return Promise.resolve({ ok: true, json: async () => ({ notice_days: 7 }) });
    });
    const { container } = renderCustomers(authFetch);
    const input = container.querySelector('input[type="file"]');
    const file = new File(['test'], 'synthetic.xlsx');
    fireEvent.change(input, { target: { files: [file] } });
    confirmLegacyImport();
    expect((await screen.findAllByRole('button', { name: 'Importing…' }))[0].disabled).toBe(true);
    expect(input.disabled).toBe(true);
    fireEvent.change(input, { target: { files: [file] } });
    expect(authFetch.mock.calls.filter(([route]) => route === '/api/crm/customers/import')).toHaveLength(1);
    await act(async () => resolveBody({ totals: {}, summaries: [] }));
    expect(await screen.findByText(/Import complete/)).toBeTruthy();
  });

  it('reports an unknown outcome instead of success when the response is invalid', async () => {
    const authFetch = vi.fn((route) => {
      if (route === '/api/crm/customers/import') return Promise.resolve({ ok: true, json: async () => { throw new Error('truncated'); } });
      if (route === '/api/crm/customers/customer-groups') return Promise.resolve({ ok: true, json: async () => [] });
      return Promise.resolve({ ok: true, json: async () => ({ notice_days: 7 }) });
    });
    const { container } = renderCustomers(authFetch);
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['test'], 'synthetic.xlsx')] } });
    confirmLegacyImport();
    expect(await screen.findByText(/Import status is unknown/)).toBeTruthy();
    expect(screen.queryByText(/Import complete/)).toBeNull();
  });

  it('shows post-import warnings without saying the import failed', async () => {
    const authFetch = vi.fn((route) => {
      if (route === '/api/crm/customers/import') return Promise.resolve({ ok: true, json: async () => ({ totals: {}, summaries: [], warnings: ['The import finished, but payment reminders could not be synchronized.'] }) });
      if (route === '/api/crm/customers/customer-groups') return Promise.resolve({ ok: true, json: async () => [] });
      return Promise.resolve({ ok: true, json: async () => ({ notice_days: 7 }) });
    });
    const { container } = renderCustomers(authFetch);
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['test'], 'synthetic.xlsx')] } });
    confirmLegacyImport();
    expect(await screen.findByText(/Import finished with items needing review/)).toBeTruthy();
    expect(screen.getByText(/payment reminders could not be synchronized/)).toBeTruthy();
  });
});

describe('local grouping assistant', () => {
  it('shows suggestions for review and applies only the chosen customer', async () => {
    const authFetch = vi.fn((route) => {
      if (route.endsWith('/suggestions')) return Promise.resolve({ ok: true, json: async () => ({ examined: 1, suggestions: [{ customer_id: 'CUST-SYNTH', name: 'Synthetic Wonderland 4', voix_no: 'VN-SYNTH', network: 'Main 1', line: 'Wonderland OLT', estate: 'Wonderland', house: 'House 4' }] }) });
      if (route.endsWith('/apply-suggestion')) return Promise.resolve({ ok: true, json: async () => ({ group_id: 'GRP-SYNTH' }) });
      if (route === '/api/crm/customers/customer-groups') return Promise.resolve({ ok: true, json: async () => [] });
      return Promise.resolve({ ok: true, json: async () => ({ notice_days: 7 }) });
    });
    const { refreshSystemData } = renderCustomers(authFetch);
    fireEvent.click(screen.getByRole('button', { name: 'Location groups' }));
    expect(authFetch.mock.calls.some(([route]) => route.endsWith('/suggestions'))).toBe(false);
    expect(screen.getByRole('combobox', { name: 'Suggestion method' }).value).toBe('learned');
    fireEvent.click(screen.getByRole('button', { name: 'Generate suggestions' }));
    const house = await screen.findByRole('textbox', { name: 'house for Synthetic Wonderland 4' });
    const suggestionCall = authFetch.mock.calls.find(([route]) => route.endsWith('/suggestions'));
    expect(JSON.parse(suggestionCall[1].body).method).toBe('learned');
    expect(house.value).toBe('House 4');
    fireEvent.change(house, { target: { value: 'House 5' } });
    expect(authFetch.mock.calls.some(([route]) => route.endsWith('/apply-suggestion'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Apply this suggestion' }));
    await waitFor(() => expect(refreshSystemData).toHaveBeenCalledTimes(1));
    const call = authFetch.mock.calls.find(([route]) => route.endsWith('/apply-suggestion'));
    expect(JSON.parse(call[1].body).customer_id).toBe('CUST-SYNTH');
    expect(JSON.parse(call[1].body).house).toBe('House 5');
  });
});

describe('customer advanced filtering and sorting', () => {
  it('combines filters, sorts numerically, and resets the result', () => {
    const rows = [
      { ...customer, id: 'C-FILTER-1', name: 'Filter Alpha', customer_type: 'FTTH', service_plan: 'Home', status: 'Active', outstanding_balance: 10, next_due_date: '2026-12-11' },
      { ...customer, id: 'C-FILTER-2', name: 'Filter Beta', customer_type: 'FTTH', service_plan: 'Home', status: 'Active', outstanding_balance: 100, next_due_date: '2026-12-12' },
      { ...customer, id: 'C-FILTER-3', name: 'Filter Gamma', customer_type: 'Enterprise', service_plan: 'Business', status: 'Suspended', outstanding_balance: 30, next_due_date: '2026-12-13' }
    ];
    const { container } = renderCustomers(createAuthFetch(async () => ({})), rows);
    fireEvent.click(screen.getByText('More filters and sorting'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Customer type' }), { target: { value: 'FTTH' } });
    fireEvent.change(screen.getByLabelText('Minimum outstanding balance'), { target: { value: '10' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort customers by' }), { target: { value: 'outstanding_balance' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort direction' }), { target: { value: 'desc' } });
    const visibleNames = () => [...container.querySelector('tbody').querySelectorAll('tr')].map((row) => row.textContent);
    expect(visibleNames()).toHaveLength(2);
    expect(visibleNames()[0]).toContain('Filter Beta');
    expect(visibleNames()[1]).toContain('Filter Alpha');
    fireEvent.change(screen.getByLabelText('Next due on or before'), { target: { value: '2026-12-11' } });
    expect(visibleNames()).toHaveLength(1);
    expect(visibleNames()[0]).toContain('Filter Alpha');
    fireEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(visibleNames()).toHaveLength(3);
    expect(visibleNames()[0]).toContain('Filter Alpha');
  });
});

describe('customer location assignment', () => {
  it('prevents concurrent changes and distinguishes a saved assignment from refresh failure', async () => {
    let resolveAssignment;
    const refreshSystemData = vi.fn().mockRejectedValue(new Error('offline'));
    const calls = vi.fn((route) => {
      if (route === '/api/crm/customers/customer-groups') return Promise.resolve({ ok: true, json: async () => [{ id: 'GRP-1', name: 'Synthetic network', path: 'Synthetic network' }] });
      if (route.endsWith('/group')) return new Promise((resolve) => { resolveAssignment = resolve; });
      return Promise.resolve({ ok: true, json: async () => ({ notice_days: 7 }) });
    });
    const wrappedFetch = async (route, options) => {
      const response = await calls(route, options);
      return options?.consumeResponse ? options.consumeResponse(response) : response;
    };
    render(<AppContext.Provider value={{ customers: [customer], authFetch: wrappedFetch, refreshSystemData, hasRole: () => true, user: { roles: [] } }}><Customers /></AppContext.Provider>);
    const select = await screen.findByRole('combobox', { name: `Network location group for ${customer.name}` });
    await waitFor(() => expect([...select.options].some((option) => option.textContent === 'Synthetic network')).toBe(true));
    fireEvent.change(select, { target: { value: 'GRP-1' } });
    expect(select.disabled).toBe(true);
    fireEvent.change(select, { target: { value: 'GRP-1' } });
    expect(calls.mock.calls.filter(([route]) => route.endsWith('/group'))).toHaveLength(1);
    expect(JSON.parse(calls.mock.calls.find(([route]) => route.endsWith('/group'))[1].body).expected_group_id).toBeNull();
    await act(async () => resolveAssignment({ ok: true, json: async () => ({ group_id: 'GRP-1' }) }));
    expect(await screen.findByText(/location was saved, but the customer list could not be refreshed/i)).toBeTruthy();
    expect(select.disabled).toBe(false);
  });
});

describe('customer profile loading', () => {
  it('shows an actionable error inside the dialog rather than claiming history is empty, then retries', async () => {
    let attempts = 0;
    const authFetch = vi.fn(async (route) => {
      if (route.endsWith('/profile')) {
        attempts += 1;
        if (attempts === 1) return { ok: false, json: async () => ({ message: 'Synthetic server error' }) };
        return { ok: true, json: async () => ({ customer, queries: [], payments: [], deployments: [] }) };
      }
      if (route.endsWith('customer-groups')) return { ok: true, json: async () => [] };
      return { ok: true, json: async () => ({}) };
    });
    renderCustomers(authFetch);
    fireEvent.click(screen.getAllByRole('button', { name: /^View full profile for / })[0]);
    const dialog = await screen.findByRole('dialog', { name: customer.name });
    expect(await screen.findByText('Synthetic server error')).toBeTruthy();
    expect(dialog.textContent).toContain('history is unavailable, not necessarily empty');
    expect(dialog.textContent).not.toContain('No query or ticket history is linked');
    expect(authFetch.mock.calls.find(([route]) => route.endsWith('/profile'))[1].consumeResponse).toBeTypeOf('function');
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading profile' }));
    expect(await screen.findByText('No query or ticket history is linked to this customer yet.')).toBeTruthy();
    expect(attempts).toBe(2);
  });
});

describe('legacy import acknowledgement', () => {
  it('shows the selected files, requires acknowledgement and lets the user cancel without writing', () => {
    const authFetch = createAuthFetch(() => {});
    const { container } = renderCustomers(authFetch);
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['csv'], 'synthetic.csv')] } });
    const dialog = screen.getByRole('dialog', { name: 'Confirm legacy import' });
    expect(dialog.textContent).toContain('synthetic.csv');
    expect(dialog.textContent).toContain('conflict-by-conflict preview is not available');
    expect(screen.getByRole('button', { name: 'Confirm and import' }).disabled).toBe(true);
    expect(authFetch.mock.calls.filter(([route]) => route === '/api/crm/customers/import')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Confirm legacy import' })).toBeNull();
    expect(authFetch.mock.calls.filter(([route]) => route === '/api/crm/customers/import')).toHaveLength(0);
  });
});

describe('legacy CSV error report', () => {
  it('explains skipped CSV files and exposes the locations for review', async () => {
    const authFetch = vi.fn((route) => {
      if (route === '/api/crm/customers/import') return Promise.resolve({ ok: true, json: async () => ({
        totals: {}, warnings: [], summaries: [{ source: 'synthetic.csv', type: 'CSV error review', errorCells: 2,
          errorLocations: [{ sheet: 'Sheet1', cell: 'D2' }, { sheet: 'Sheet1', cell: 'D3' }],
          message: 'This CSV was archived but not imported because it contains spreadsheet error values.' }]
      }) });
      return Promise.resolve({ ok: true, json: async () => route.endsWith('customer-groups') ? [] : {} });
    });
    const { container } = renderCustomers(authFetch);
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['csv'], 'synthetic.csv')] } });
    expect(screen.getByRole('dialog', { name: 'Confirm legacy import' }).textContent).toContain('CSV files containing recognized spreadsheet error values');
    confirmLegacyImport();
    expect(await screen.findByText(/2 spreadsheet error cells · CSV not imported/)).toBeTruthy();
    expect(screen.getByText(/Sheet1!D2, Sheet1!D3/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('items needing review');
  });
});

describe('legacy import response safety', () => {
  it('includes acknowledgement in the multipart request and treats server errors as an unknown outcome', async () => {
    const authFetch = vi.fn((route) => {
      if (route === '/api/crm/customers/import') return Promise.resolve({ ok: false, status: 500, json: async () => ({ message: 'Synthetic server error' }) });
      return Promise.resolve({ ok: true, json: async () => route.endsWith('customer-groups') ? [] : {} });
    });
    const { container } = renderCustomers(authFetch);
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['csv'], 'synthetic.csv')] } });
    confirmLegacyImport();
    expect(await screen.findByText(/Import status is unknown/)).toBeTruthy();
    const options = authFetch.mock.calls.find(([route]) => route === '/api/crm/customers/import')[1];
    expect(options.body.get('acknowledge_overwrite')).toBe('true');
    expect(options.body.getAll('files')).toHaveLength(1);
  });

  it('focuses cancellation and closes on Escape before import', () => {
    const authFetch = createAuthFetch(() => {});
    const { container } = renderCustomers(authFetch);
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['csv'], 'synthetic.csv')] } });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Confirm legacy import' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Import legacy sheets' }));
    expect(authFetch.mock.calls.filter(([route]) => route === '/api/crm/customers/import')).toHaveLength(0);
  });
});

describe('customer payment outcomes', () => {
  const preparePayment = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    fireEvent.change(screen.getByPlaceholderText('Type a customer name or Voix Number…'), { target: { value: customer.name } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '100' } });
    return screen.getByRole('button', { name: 'Post payment' }).closest('form');
  };

  it('reports saved payment and notification warnings when refresh fails', async () => {
    const authFetch = createAuthFetch(async () => ({ ok: true, json: async () => ({ payment_id: 42, warnings: ['The payment was saved, but live updates could not be sent.'] }) }));
    render(<AppContext.Provider value={{ customers: [customer], authFetch: async (route, options) => { const response = await authFetch(route, options); return options?.consumeResponse ? options.consumeResponse(response) : response; }, refreshSystemData: vi.fn().mockRejectedValue(new Error('offline')), hasRole: () => true, user: { roles: [] } }}><Customers /></AppContext.Provider>);
    fireEvent.submit(preparePayment());
    expect(await screen.findByText(/payment was saved, but live updates/i)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('customer list could not be refreshed');
    expect(screen.queryByRole('dialog', { name: 'Record subscription payment' })).toBeNull();
  });

  it('blocks retries after an unknown response until the ledger is checked', async () => {
    const authFetch = createAuthFetch(async () => { throw new Error('offline'); });
    renderCustomers(authFetch);
    const form = preparePayment();
    fireEvent.submit(form);
    expect(await screen.findByText(/Payment status is unknown/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Post payment' }).disabled).toBe(true);
    fireEvent.submit(form);
    expect(authFetch.mock.calls.filter(([route]) => route.endsWith('/payments'))).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'I checked the ledger; allow retry' }));
    expect(screen.getByRole('button', { name: 'Post payment' }).disabled).toBe(false);
  });
});

describe('payment customer identity selection', () => {
  it('does not post to the first same-name customer and permits explicit selection by ID', async () => {
    const other = { ...customer, id: 'CUST-UI-OTHER', voix_no: 'VN-PAY-OTHER' };
    const authFetch = createAuthFetch(async () => ({ ok: true, json: async () => ({ payment_id: 10, next_due_date: '2027-01-01' }) }));
    renderCustomers(authFetch, [customer, other]);
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    const input = screen.getByPlaceholderText('Type a customer name or Voix Number…');
    fireEvent.change(input, { target: { value: customer.name } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '100' } });
    const form = screen.getByRole('button', { name: 'Post payment' }).closest('form');
    fireEvent.submit(form);
    expect(screen.getByRole('alert').textContent).toMatch(/unambiguous customer/);
    expect(authFetch.mock.calls.filter(([path]) => path.endsWith('/payments'))).toHaveLength(0);
    fireEvent.change(input, { target: { value: `${other.name} — ${other.voix_no} [${other.id}]` } });
    fireEvent.submit(form);
    await waitFor(() => expect(authFetch.mock.calls.filter(([path]) => path.endsWith('/payments'))).toHaveLength(1));
    const [path, options] = authFetch.mock.calls.find(([route]) => route.endsWith('/payments'));
    expect(path).toBe(`/api/crm/customers/${other.id}/payments`);
    expect(JSON.parse(options.body)).toMatchObject({ expected_customer_name: other.name, expected_voix_no: other.voix_no });
  });
});

it('payment form refuses a customer identity changed by a background refresh', () => {
  const authFetch = createAuthFetch(async () => ({ ok: true, json: async () => ({ payment_id: 10 }) }));
  const wrapped = async (route, options) => { const response = await authFetch(route, options); return options?.consumeResponse ? options.consumeResponse(response) : response; };
  const context = { authFetch: wrapped, refreshSystemData: vi.fn(), hasRole: () => true, user: { roles: [] } };
  const view = render(<AppContext.Provider value={{ ...context, customers: [customer] }}><Customers /></AppContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
  fireEvent.change(screen.getByPlaceholderText('Type a customer name or Voix Number…'), { target: { value: customer.name } });
  fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '100' } });
  view.rerender(<AppContext.Provider value={{ ...context, customers: [{ ...customer, name: 'Synthetic renamed account' }] }}><Customers /></AppContext.Provider>);
  fireEvent.submit(screen.getByRole('button', { name: 'Post payment' }).closest('form'));
  expect(screen.getByRole('alert').textContent).toContain('Customer details changed');
  expect(authFetch.mock.calls.filter(([route]) => route.endsWith('/payments'))).toHaveLength(0);
});
