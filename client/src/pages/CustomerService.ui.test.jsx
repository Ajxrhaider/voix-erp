import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import CustomerService from './CustomerService.jsx';

afterEach(() => cleanup());

function renderCustomerService(roles, tickets = [], reports = [], authFetchOverride = null) {
  const roleSet = roles;
  const authFetch = authFetchOverride || vi.fn(async (pathname) => ({
    ok: true,
    status: 200,
    json: async () => pathname === '/api/tickets/cc-reports' ? reports : []
  }));
  const contextValue = {
    tickets,
    customers: [],
    authFetch,
    refreshSystemData: vi.fn(),
    user: { id: 'EMP-UI-CS', fullname: 'Synthetic Support User', roles },
    hasRole: (allowedRoles = []) => roleSet.some((role) => [
      ...allowedRoles, 'Management', 'GM', 'Dev'
    ].includes(role))
  };

  render(
    <FeedbackProvider>
      <AppContext.Provider value={contextValue}>
        <CustomerService />
      </AppContext.Provider>
    </FeedbackProvider>
  );
  return { authFetch };
}

describe('Customer Care report archive access', () => {
  it('does not expose the report archive tab or fetch reports to NOC', () => {
    const { authFetch } = renderCustomerService(['NOC']);

    expect(screen.queryByRole('button', { name: 'Log Daily Activity' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Report Archives' })).toBeNull();
    expect(authFetch).not.toHaveBeenCalledWith('/api/tickets/cc-reports');
  });

  it('loads the report archive only for Customer Service viewers', async () => {
    const { authFetch } = renderCustomerService(['Customer Service']);

    expect(screen.getByRole('button', { name: 'Log Daily Activity' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Report Archives' }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith('/api/tickets/cc-reports'));
    expect(authFetch).toHaveBeenCalledTimes(1);
  });

  it('shows the archived report list and opens malformed legacy JSON with safe defaults', async () => {
    renderCustomerService(['Customer Service'], [], [{
      id: 'CC-UI-MALFORMED',
      report_date: '2026-11-13',
      fullname: 'Synthetic Support User',
      channels_json: '{broken',
      interaction_log: '{broken',
      ticketing_json: '{"new":{"value":3},"resolved":"not-a-number"}',
      financial_json: '{"received":[],"value":"not-a-number"}',
      social_json: '{"posts":{},"platforms":{"unexpected":"object"}}',
      summary_json: '{}'
    }]);

    fireEvent.click(screen.getByRole('button', { name: 'Report Archives' }));
    fireEvent.click(await screen.findByRole('button', {
      name: 'View report for Synthetic Support User on 2026-11-13'
    }));

    expect(screen.getByText('No individual interactions logged.')).toBeTruthy();
    expect(screen.getByText('New Tickets Raised:').parentElement.textContent).toContain('0');
    expect(screen.getByText('Total Payments Received:').parentElement.textContent).toContain('0');
  });

  it('opens the shared activity timeline from a customer query card', async () => {
    const ticket = {
      id: 'TKT-UI-CS-ACTIVITY',
      external_ref: 'EXT-UI-CS-ACTIVITY',
      query_type: 'Fiber connectivity',
      status: 'Open',
      customer_name: 'Synthetic Activity Customer',
      description: 'Synthetic network issue',
      location: 'Ikeja, Lagos',
      customer_ip: '10.0.0.2',
      priority: 'High',
      is_full_outage: 0,
      downtime_record_count: 0,
      downtime_credit_applied_count: 0
    };
    const authFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => [{
        id: '1',
        action: 'ticket_created',
        actor_label: 'Synthetic Support Agent',
        created_at: '2026-11-13 10:00:00',
        to_status: 'Open',
        priority: 'High'
      }]
    }));
    renderCustomerService(['Customer Service'], [ticket], [], authFetch);

    fireEvent.click(screen.getByRole('button', { name: 'View activity for EXT-UI-CS-ACTIVITY' }));
    expect(await screen.findByRole('dialog', { name: 'Ticket activity' })).toBeTruthy();
    expect(await screen.findByText('Ticket created')).toBeTruthy();
    expect(screen.getByText('Open · Priority: High')).toBeTruthy();
    expect(authFetch).toHaveBeenCalledWith('/api/tickets/TKT-UI-CS-ACTIVITY/activity', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('keeps ticket closure at Closed for Customer Service while management can resolve tickets', () => {
    const resolvedTicket = {
      id: 'TKT-UI-RESOLVED',
      external_ref: 'EXT-UI-RESOLVED',
      query_type: 'Connectivity',
      status: 'Resolved',
      customer_name: 'Synthetic Customer',
      description: 'Synthetic resolved issue',
      location: 'Ikeja, Lagos',
      customer_ip: '10.0.0.1',
      priority: 'Medium',
      is_full_outage: 0,
      downtime_record_count: 0,
      downtime_credit_applied_count: 0
    };
    renderCustomerService(['Customer Service'], [resolvedTicket]);
    fireEvent.click(screen.getByRole('button', { name: 'Close Query' }));
    const customerServiceStatus = screen.getByDisplayValue('Closed');
    expect(customerServiceStatus.disabled).toBe(true);
    expect(Array.from(customerServiceStatus.options).map((option) => option.value)).toEqual(['Closed']);

    cleanup();
    renderCustomerService(['Management'], [resolvedTicket]);
    fireEvent.click(screen.getByRole('button', { name: 'Close Query' }));
    const managementStatus = screen.getByDisplayValue('Closed');
    expect(managementStatus.disabled).toBe(false);
    expect(Array.from(managementStatus.options).map((option) => option.value)).toEqual(['Resolved', 'Closed']);
  });

  it('lets HOD NOC close resolved tickets without exposing Customer Care report archives', () => {
    const resolvedTicket = {
      id: 'TKT-UI-HOD-NOC-RESOLVED',
      external_ref: 'EXT-UI-HOD-NOC-RESOLVED',
      query_type: 'Connectivity',
      status: 'Resolved',
      customer_name: 'Synthetic Customer',
      description: 'Synthetic resolved issue',
      location: 'Ikeja, Lagos',
      customer_ip: '10.0.0.1',
      priority: 'Medium',
      is_full_outage: 0,
      downtime_record_count: 0,
      downtime_credit_applied_count: 0
    };
    renderCustomerService(['HOD NOC'], [resolvedTicket]);

    expect(screen.queryByRole('button', { name: 'Report Archives' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Log Daily Activity' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close Query' }));
    const status = screen.getByDisplayValue('Closed');
    expect(status.disabled).toBe(true);
    expect(Array.from(status.options).map((option) => option.value)).toEqual(['Closed']);
  });
});

describe('new query matching guidance', () => {
  it('labels the dialog and identity fields and explains ambiguous profile matches', () => {
    renderCustomerService(['Customer Service']);
    fireEvent.click(screen.getByRole('button', { name: /Log New Query/i }));
    expect(screen.getByRole('dialog', { name: 'Log Customer Query' })).toBeTruthy();
    expect(screen.getByLabelText('Customer Name (Optional)')).toBeTruthy();
    expect(screen.getByLabelText('Customer IP Number')).toBeTruthy();
    expect(screen.getByText(/If they are ambiguous or conflict/)).toBeTruthy();
  });
});
