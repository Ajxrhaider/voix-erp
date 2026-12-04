import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import Customers from './Customers.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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

function renderCustomers(authFetch) {
  const refreshSystemData = vi.fn(async () => {});
  const hasRole = vi.fn((roles) => roles.includes('Customer Service'));
  render(
    <AppContext.Provider value={{
      customers: [customer],
      authFetch,
      refreshSystemData,
      hasRole,
      user: { id: 'EMP-UI-CUSTOMERS', fullname: 'Synthetic Payment Clerk', roles: ['Customer Service'] }
    }}>
      <Customers />
    </AppContext.Provider>
  );
  return { refreshSystemData };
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
        json: async () => ({ next_due_date: '2027-01-01' })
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
      json: async () => ({ next_due_date: '2027-01-01' })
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
