import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

function renderTickets(roles, tickets) {
  const contextValue = {
    tickets,
    teams: [],
    authFetch: vi.fn(),
    refreshSystemData: vi.fn(),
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
}

describe('ticket closure controls', () => {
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
