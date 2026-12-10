/**
 * Tickets (UI test)
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import Tickets from './Tickets.jsx';

afterEach(() => cleanup());

function ticketFixture(status) {
  return {
    id: `TKT-UI-${status.toUpperCase()}`,
    external_ref: `EXT-UI-${status.toUpperCase()}`,
    query_type: 'Connectivity',
    status,
    customer_name: 'Synthetic Customer',
    description: 'Synthetic service issue',
    location: 'Ikeja, Lagos',
    customer_ip: '10.0.0.1',
    priority: 'Medium',
    is_full_outage: 0,
    downtime_record_count: 0,
    downtime_credit_applied_count: 0
  };
}

function renderTickets(roles, tickets, { authFetch = vi.fn(), refreshSystemData = vi.fn() } = {}) {
  const contextValue = {
    tickets,
    teams: [],
    authFetch,
    refreshSystemData,
    user: { id: 'EMP-UI-TICKETS', fullname: 'Synthetic Ticket Operator', roles },
    hasRole: (allowedRoles = []) => roles.some((role) => [
      ...allowedRoles, 'Management', 'GM', 'Dev'
    ].includes(role))
  };

  render(
    <FeedbackProvider>
      <AppContext.Provider value={contextValue}>
        <Tickets />
      </AppContext.Provider>
    </FeedbackProvider>
  );
  return { authFetch, refreshSystemData };
}

describe('ticket inbox and closure controls', () => {
  it('keeps ticket closure visible and blocks changing records while a save is pending', async () => {
    let resolveRequest;
    const authFetch = vi.fn(() => new Promise((resolve) => { resolveRequest = resolve; }));
    renderTickets(['Management'], [ticketFixture('Open')], { authFetch });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    fireEvent.submit(screen.getByRole('button', { name: 'Save Ticket Status' }).closest('form'));

    expect(authFetch).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Cancel' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Close' }).disabled).toBe(true);
    resolveRequest({ ok: true, json: async () => ({}) });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save Ticket Status' })).toBeNull());
  });

  it('searches tickets and filters by status with a clear empty state', () => {
    const openTicket = { ...ticketFixture('Open'), id: 'TKT-UI-SEARCH-OPEN', external_ref: 'VNQ-SEARCH-001', query_type: 'Fiber connectivity failure' };
    const resolvedTicket = { ...ticketFixture('Resolved'), id: 'TKT-UI-SEARCH-RESOLVED', external_ref: 'VNQ-SEARCH-002', query_type: 'Power restored' };
    renderTickets(['NOC'], [openTicket, resolvedTicket]);

    const exportButton = screen.getByRole('button', { name: 'Export tickets (2 rows)' });
    expect(exportButton.disabled).toBe(false);

    const search = screen.getByRole('searchbox', { name: 'Search tickets' });
    fireEvent.change(search, { target: { value: 'ikeja' } });
    expect(screen.getByText(openTicket.external_ref)).toBeTruthy();
    expect(screen.getByText(resolvedTicket.external_ref)).toBeTruthy();

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter tickets by status' }), { target: { value: 'resolved' } });
    expect(screen.queryByText(openTicket.external_ref)).toBeNull();
    expect(screen.getByText(resolvedTicket.external_ref)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export tickets (1 rows)' }).disabled).toBe(false);

    fireEvent.change(search, { target: { value: 'no matching ticket' } });
    expect(screen.getByText('No tickets match these filters.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export tickets (0 rows)' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Clear ticket search' }));
    expect(screen.getByText(resolvedTicket.external_ref)).toBeTruthy();
  });

  it('prepopulates previously recorded resolution details when reopening a resolved ticket', () => {
    const resolvedTicket = {
      ...ticketFixture('Resolved'),
      mttr: '3 hours',
      resolution_by: 'Synthetic Fiber Technician',
      customer_feedback: 'Service is working again.',
      closure_notes: 'Replaced damaged drop cable.'
    };
    renderTickets(['NOC'], [resolvedTicket]);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(screen.getByLabelText('Mean Time to Resolve (MTTR)').value).toBe('3 hours');
    expect(screen.getByLabelText('Resolved By (Tech Name)').value).toBe('Synthetic Fiber Technician');
    expect(screen.getByLabelText('Customer Feedback').value).toBe('Service is working again.');
    expect(screen.getByLabelText('Official Closure Notes').value).toBe('Replaced damaged drop cable.');
  });

  it('does not offer NOC a way to resolve an open ticket, and only allows closing a resolved one', () => {
    renderTickets(['NOC'], [ticketFixture('Open')]);
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();

    cleanup();
    renderTickets(['NOC'], [ticketFixture('Resolved')]);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const status = screen.getByDisplayValue('Closed');
    expect(status.disabled).toBe(true);
    expect(Array.from(status.options).map((option) => option.value)).toEqual(['Closed']);
  });

  it('lets management resolve an open ticket and choose either supported status', () => {
    renderTickets(['Management'], [ticketFixture('Open')]);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const status = screen.getByDisplayValue('Resolved');
    expect(status.disabled).toBe(false);
    expect(Array.from(status.options).map((option) => option.value)).toEqual(['Resolved', 'Closed']);
  });
});
