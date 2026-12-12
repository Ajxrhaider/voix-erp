/**
 * Customer Service (UI test)
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import CustomerService from './CustomerService.jsx';

afterEach(() => cleanup());

function renderCustomerService(roles, tickets = [], reports = [], authFetchOverride = null, refreshOverride = null, customerRows = []) {
  const roleSet = roles;
  const authFetch = authFetchOverride || vi.fn(async (pathname) => ({
    ok: true,
    status: 200,
    json: async () => pathname === '/api/tickets/cc-reports' ? reports : []
  }));
  const contextValue = {
    tickets,
    customers: customerRows,
    authFetch: async (route, options) => {
      const response = options === undefined ? await authFetch(route) : await authFetch(route, options);
      return options?.consumeResponse ? options.consumeResponse(response) : response;
    },
    refreshSystemData: refreshOverride || vi.fn(),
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

  it('confirms and fills only the personal ticket counts in a report draft', async () => {
    const fetcher = vi.fn(async (path) => ({ ok: true, json: async () => {
      const date = new URL(path, 'http://test').searchParams.get('date');
      return { date, ticketing: { new: 3, resolved: 2, escalated: 1 } };
    } }));
    renderCustomerService(['Customer Service'], [], [], fetcher);
    fireEvent.click(screen.getByRole('button', { name: 'Log Daily Activity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Load my ticket counts' }));
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Replace counts' }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByDisplayValue('3')).toBeTruthy());
    expect(screen.getByText(/Calls, payments, social activity and notes still need manual entry/)).toBeTruthy();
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

  it('filters the report archive by representative, focus area and date range', async () => {
    renderCustomerService(['Customer Service'], [], [
      {
        id: 'CC-UI-FILTER-1',
        report_date: '2026-11-13',
        fullname: 'Ada Okafor',
        interaction_log: JSON.stringify([{ status: 'OPEN' }, { status: 'CLOSED' }]),
        ticketing_json: '{"resolved":4}',
        financial_json: '{"received":2,"value":75000}',
        summary_json: '{"highlights":"Unstable internet in Wuse","action_items":"Close LOS cases"}'
      },
      {
        id: 'CC-UI-FILTER-2',
        report_date: '2026-11-09',
        fullname: 'John Bello',
        interaction_log: JSON.stringify([{ status: 'OPEN' }]),
        ticketing_json: '{"resolved":1}',
        financial_json: '{"received":0,"value":0}',
        summary_json: '{"highlights":"Quiet shift"}'
      }
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Report Archives' }));
    await screen.findByRole('button', { name: 'View report for Ada Okafor on 2026-11-13' });
    // KPI strip totals every visible report: 3 interactions, 2 open, 2 payments.
    expect(screen.getByText('Logged interactions').parentElement.textContent).toContain('3');
    expect(screen.getByText('Open follow-ups').parentElement.textContent).toContain('2');
    expect(screen.getByText('Payments documented').parentElement.textContent).toContain('2');

    fireEvent.change(screen.getByLabelText('Search archived reports'), { target: { value: 'wuse' } });
    expect(screen.getByRole('button', { name: 'View report for Ada Okafor on 2026-11-13' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'View report for John Bello on 2026-11-09' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    fireEvent.change(screen.getByLabelText('Archived reports from date'), { target: { value: '2026-11-10' } });
    expect(screen.queryByRole('button', { name: 'View report for John Bello on 2026-11-09' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Archived reports to date'), { target: { value: '2026-11-09' } });
    expect(screen.getByText('No archived report matches this search and date range.')).toBeTruthy();
  });

  it('prints the SLA clock on each query card so the due time is visible in the board', () => {
    const breached = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
    const fresh = new Date().toISOString().slice(0, 10);
    renderCustomerService(['Customer Service'], [
      { id: 'TKT-CARD-OLD', external_ref: 'VNQ-11', customer_name: 'Card Old Customer', title: 'Fibre down', status: 'Open', description: 'No service', priority: 'Critical', date_received: breached, is_full_outage: 0, downtime_record_count: 0, downtime_credit_applied_count: 0 },
      { id: 'TKT-CARD-NEW', external_ref: 'VNQ-12', customer_name: 'Card New Customer', title: 'Question', status: 'Open', description: 'Billing question', priority: 'Low', date_received: fresh, is_full_outage: 0, downtime_record_count: 0, downtime_credit_applied_count: 0 }
    ], []);

    // The old critical ticket advertises the breach; the fresh low one shows time left.
    expect(screen.getByText(/SLA breached/)).toBeTruthy();
    expect(screen.getByText(/SLA on track/)).toBeTruthy();
    expect(screen.getAllByText(/left$/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/\(Critical · 4 hours\)/).length).toBeGreaterThan(0);
  });

  it('triages queries with quick filters for SLA risk, unassigned work and outages', () => {
    const stale = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10);
    const tickets = [
      { id: 'TKT-QUICK-OLD', external_ref: 'VNQ-1', customer_name: 'Stale Customer', title: 'Internet down', status: 'Open', description: 'No service', date_received: stale, is_full_outage: 0, downtime_record_count: 0, downtime_credit_applied_count: 0 },
      { id: 'TKT-QUICK-NEW', external_ref: 'VNQ-2', customer_name: 'Assigned Customer', title: 'Slow link', status: 'Open', description: 'Slow link', assigned_to: 'Field Team A', date_received: '2999-01-01', is_full_outage: 1, downtime_record_count: 0, downtime_credit_applied_count: 0 }
    ];
    renderCustomerService(['Customer Service'], tickets, []);

    const board = screen.getByRole('group', { name: 'Quick query filters' });
    expect(within(board).getByRole('button', { name: /SLA at risk \(1\)/ })).toBeTruthy();
    expect(within(board).getByRole('button', { name: /Unassigned \(1\)/ })).toBeTruthy();

    fireEvent.click(within(board).getByRole('button', { name: /SLA at risk/ }));
    expect(screen.getByText('Stale Customer')).toBeTruthy();
    expect(screen.queryByText('Assigned Customer')).toBeNull();

    fireEvent.click(within(board).getByRole('button', { name: /Full outage/ }));
    expect(screen.getByText('Assigned Customer')).toBeTruthy();
    expect(screen.queryByText('Stale Customer')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Clear filters/ }));
    expect(screen.getByText('Stale Customer')).toBeTruthy();
    expect(screen.getByText('Assigned Customer')).toBeTruthy();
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

describe('new query save safety', () => {
  function openForm() {
    fireEvent.click(screen.getByRole('button', { name: /Log New Query/i }));
    return screen.getByRole('dialog', { name: 'Log Customer Query' });
  }

  it('blocks concurrent submissions and reports a saved query even when refresh fails', async () => {
    let resolveSave;
    const authFetch = vi.fn((path) => path === '/api/tickets'
      ? new Promise((resolve) => { resolveSave = resolve; })
      : Promise.resolve({ ok: true, json: async () => [] }));
    renderCustomerService(['Customer Service'], [], [], authFetch, vi.fn().mockRejectedValue(new Error('offline')));
    const dialog = openForm();
    const form = dialog.querySelector('form');
    fireEvent.submit(form);
    expect(dialog.getAttribute('aria-busy')).toBe('true');
    expect(within(dialog).getByRole('button', { name: 'Saving…' }).disabled).toBe(true);
    expect(form.querySelector('fieldset').disabled).toBe(true);
    fireEvent.submit(form);
    expect(authFetch.mock.calls.filter(([path]) => path === '/api/tickets')).toHaveLength(1);
    await act(async () => resolveSave({ ok: true, status: 201, json: async () => ({ id: 'TKT-SYNTHETIC', warnings: ['No reporting customer profile was linked.'] }) }));
    expect(screen.queryByRole('dialog', { name: 'Log Customer Query' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('No reporting customer profile was linked.');
    expect(screen.getByRole('alert').textContent).toContain('query was saved, but the list could not be refreshed');
  });

  it('does not silently retry an uncertain save and allows an explicit retry only after checking', async () => {
    const authFetch = vi.fn(async (path) => {
      if (path === '/api/tickets') throw new Error('offline');
      return { ok: true, json: async () => [] };
    });
    renderCustomerService(['Customer Service'], [], [], authFetch);
    const dialog = openForm();
    fireEvent.submit(dialog.querySelector('form'));
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain('Save status is unknown'));
    expect(within(dialog).getByRole('button', { name: 'Log Query' }).disabled).toBe(true);
    fireEvent.submit(dialog.querySelector('form'));
    expect(authFetch.mock.calls.filter(([path]) => path === '/api/tickets')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'I checked the list; allow retry' }));
    expect(within(dialog).getByRole('button', { name: 'Log Query' }).disabled).toBe(false);
  });

  it('preserves the form and exposes a definite validation rejection', async () => {
    const authFetch = vi.fn(async (path) => path === '/api/tickets'
      ? { ok: false, status: 400, json: async () => ({ message: 'Synthetic validation rejection' }) }
      : { ok: true, json: async () => [] });
    renderCustomerService(['Customer Service'], [], [], authFetch);
    const dialog = openForm();
    fireEvent.change(within(dialog).getByLabelText('Customer Name (Optional)'), { target: { value: 'Synthetic name' } });
    fireEvent.submit(dialog.querySelector('form'));
    expect(await within(dialog).findByText('Synthetic validation rejection')).toBeTruthy();
    expect(within(dialog).getByLabelText('Customer Name (Optional)').value).toBe('Synthetic name');
    expect(within(dialog).getByRole('button', { name: 'Log Query' }).disabled).toBe(false);
  });
});

describe('customer service payment safety', () => {
  it('prevents concurrent payment posts and reports saved-but-refresh-failed', async () => {
    let finishPayment;
    const customer = { id: 'C-SYNTHETIC-PAY', name: 'Synthetic payment customer', voix_no: 'VN-SYNTHETIC-PAY', customer_type: 'FTTH' };
    const authFetch = vi.fn((path) => path.endsWith('/payments')
      ? new Promise((resolve) => { finishPayment = resolve; })
      : Promise.resolve({ ok: true, json: async () => [] }));
    renderCustomerService(['Customer Service'], [], [], authFetch, vi.fn().mockRejectedValue(new Error('offline')), [customer]);
    fireEvent.click(screen.getByRole('button', { name: 'Record Subscription Payment' }));
    fireEvent.change(screen.getByPlaceholderText('Type customer name or Voix No...'), { target: { value: customer.name } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '100' } });
    const form = screen.getByRole('button', { name: 'Post Payment' }).closest('form');
    fireEvent.submit(form);
    expect(form.getAttribute('aria-busy')).toBe('true');
    fireEvent.submit(form);
    expect(authFetch.mock.calls.filter(([path]) => path.endsWith('/payments'))).toHaveLength(1);
    await act(async () => finishPayment({ ok: true, status: 201, json: async () => ({ payment_id: 42, warnings: [] }) }));
    expect(await screen.findByText(/payment was saved, but the list could not be refreshed/i)).toBeTruthy();
  });
});

describe('customer service uncertain payment outcome', () => {
  it('does not let the user repost until they acknowledge checking the ledger', async () => {
    const customer = { id: 'C-SYNTHETIC-UNCERTAIN', name: 'Synthetic uncertain customer', voix_no: 'VN-UNCERTAIN' };
    const authFetch = vi.fn(async (path) => {
      if (path.endsWith('/payments')) throw new Error('offline');
      return { ok: true, json: async () => [] };
    });
    renderCustomerService(['Customer Service'], [], [], authFetch, null, [customer]);
    fireEvent.click(screen.getByRole('button', { name: 'Record Subscription Payment' }));
    const dialog = screen.getByRole('dialog', { name: 'Record Subscription Payment' });
    fireEvent.change(within(dialog).getByPlaceholderText('Type customer name or Voix No...'), { target: { value: customer.name } });
    fireEvent.change(within(dialog).getByPlaceholderText('0.00'), { target: { value: '100' } });
    const form = within(dialog).getByRole('button', { name: 'Post Payment' }).closest('form');
    fireEvent.submit(form);
    expect(await within(dialog).findByText(/Payment status is unknown/)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Post Payment' }).disabled).toBe(true);
    fireEvent.submit(form);
    expect(authFetch.mock.calls.filter(([path]) => path.endsWith('/payments'))).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'I checked the ledger; allow retry' }));
    expect(within(dialog).getByRole('button', { name: 'Post Payment' }).disabled).toBe(false);
  });
});

describe('customer service duplicate-name payment selection', () => {
  it('requires an unambiguous selection instead of posting to the first matching name', async () => {
    const customers = [{ id: 'SYN-A', name: 'Synthetic Shared', voix_no: 'VN-SYN-A' }, { id: 'SYN-B', name: 'Synthetic Shared', voix_no: 'VN-SYN-B' }];
    const authFetch = vi.fn(async (path) => path.endsWith('/payments')
      ? { ok: true, status: 201, json: async () => ({ payment_id: 123, warnings: [] }) }
      : { ok: true, json: async () => [] });
    renderCustomerService(['Customer Service'], [], [], authFetch, null, customers);
    fireEvent.click(screen.getByRole('button', { name: 'Record Subscription Payment' }));
    const dialog = screen.getByRole('dialog', { name: 'Record Subscription Payment' });
    const input = within(dialog).getByPlaceholderText('Type customer name or Voix No...');
    fireEvent.change(input, { target: { value: 'Synthetic Shared' } });
    fireEvent.change(within(dialog).getByPlaceholderText('0.00'), { target: { value: '100' } });
    const form = within(dialog).getByRole('button', { name: 'Post Payment' }).closest('form');
    fireEvent.submit(form);
    expect(authFetch.mock.calls.filter(([path]) => path.endsWith('/payments'))).toHaveLength(0);
    fireEvent.change(input, { target: { value: 'Synthetic Shared — VN-SYN-B [SYN-B]' } });
    fireEvent.submit(form);
    await waitFor(() => expect(authFetch.mock.calls.filter(([path]) => path.endsWith('/payments'))).toHaveLength(1));
    const [path, options] = authFetch.mock.calls.find(([route]) => route.endsWith('/payments'));
    expect(path).toBe('/api/crm/customers/SYN-B/payments');
    expect(JSON.parse(options.body)).toMatchObject({ expected_customer_name: 'Synthetic Shared', expected_voix_no: 'VN-SYN-B' });
  });
});
