/**
 * NOC (UI test)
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
import NOC from './NOC.jsx';

afterEach(() => cleanup());

function ticketFixture({ id, reference, status, priority, location, queryType = 'Fiber link down' }) {
  return {
    id,
    external_ref: reference,
    title: `${queryType} near customer site`,
    query_type: queryType,
    category: 'Network',
    status,
    customer_name: `Synthetic ${reference} Customer`,
    description: `Synthetic ${queryType} test issue`,
    location,
    priority
  };
}

const tickets = [
  ticketFixture({ id: 'TKT-NOC-OPEN', reference: 'EXT-NOC-OPEN', status: 'Open', priority: 'Critical', location: 'Ikeja, Lagos' }),
  ticketFixture({ id: 'TKT-NOC-HOLD', reference: 'EXT-NOC-HOLD', status: 'On Hold', priority: 'High', location: 'Yaba, Lagos', queryType: 'PON loss' }),
  ticketFixture({ id: 'TKT-NOC-ESC', reference: 'EXT-NOC-ESC', status: 'Escalated', priority: 'Medium', location: 'Surulere, Lagos', queryType: 'LOS red light' }),
  ticketFixture({ id: 'TKT-NOC-CLOSED', reference: 'EXT-NOC-CLOSED', status: 'Closed', priority: 'Critical', location: 'Lekki, Lagos' }),
  { ...ticketFixture({ id: 'TKT-NOC-GENERAL', reference: 'EXT-NOC-GENERAL', status: 'Open', priority: 'Low', location: 'Ikeja, Lagos', queryType: 'Billing question' }), category: 'General inquiry' }
];

function renderNOC(roles = ['NOC'], overrides = {}) {
  const authFetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
  const refreshSystemData = vi.fn(async () => {});
  const contextValue = {
    tickets,
    teams: [{ id: 'TEAM-NOC-001', name: 'Synthetic Fiber Team' }],
    authFetch,
    refreshSystemData,
    user: { id: 'EMP-UI-NOC', fullname: 'Synthetic NOC Operator', roles },
    hasRole: (allowedRoles = []) => roles.some((role) => [
      ...allowedRoles, 'Management', 'GM', 'Dev'
    ].includes(role)),
    ...overrides
  };

  render(
    <FeedbackProvider>
      <AppContext.Provider value={contextValue}>
        <NOC />
      </AppContext.Provider>
    </FeedbackProvider>
  );

  return { authFetch: contextValue.authFetch, refreshSystemData };
}

describe('NOC dispatch queue', () => {
  it('filters dispatchable technical tickets by search, status, and priority', () => {
    renderNOC();

    expect(screen.getByText('Showing 3 of 3 dispatchable technical tickets')).toBeTruthy();
    expect(screen.getByText('EXT-NOC-OPEN')).toBeTruthy();
    expect(screen.getByText('EXT-NOC-HOLD')).toBeTruthy();
    expect(screen.getByText('EXT-NOC-ESC')).toBeTruthy();
    expect(screen.queryByText('EXT-NOC-CLOSED')).toBeNull();
    expect(screen.queryByText('EXT-NOC-GENERAL')).toBeNull();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search NOC dispatch queue' }), { target: { value: 'Surulere' } });
    expect(screen.getByText('EXT-NOC-ESC')).toBeTruthy();
    expect(screen.queryByText('EXT-NOC-OPEN')).toBeNull();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search NOC dispatch queue' }), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Filter NOC tickets by status'), { target: { value: 'on hold' } });
    expect(screen.getByText('EXT-NOC-HOLD')).toBeTruthy();
    expect(screen.queryByText('EXT-NOC-OPEN')).toBeNull();

    fireEvent.change(screen.getByLabelText('Filter NOC tickets by priority'), { target: { value: 'critical' } });
    expect(screen.getByText('No tickets match these filters. Clear the filters or try another search.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('Showing 3 of 3 dispatchable technical tickets')).toBeTruthy();
  });

  it('loads a privacy-projected ticket activity timeline', async () => {
    const activity = [
      { id: '1', action: 'ticket_created', actor_label: 'Synthetic Operator', created_at: '2026-11-13 10:00:00', to_status: 'Open' },
      { id: '2', action: 'ticket_escalated', actor_label: 'Synthetic NOC Lead', created_at: '2026-11-13 10:30:00', from_status: 'Open', to_status: 'Escalated', priority: 'High' },
      { id: '3', action: 'work_order_completed', actor_label: 'Synthetic Fiber Lead', created_at: '2026-11-13 11:00:00', from_status: 'Assigned', to_status: 'Fulfilled', work_order_id: 'WO-NOC-001' }
    ];
    const authFetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => activity }));
    renderNOC(['NOC'], { authFetch });

    const historyButton = screen.getByRole('button', { name: 'View activity for EXT-NOC-OPEN' });
    historyButton.focus();
    fireEvent.click(historyButton);
    expect(await screen.findByRole('dialog', { name: 'Ticket activity' })).toBeTruthy();
    expect(await screen.findByText('Ticket created')).toBeTruthy();
    expect(screen.getByText('Ticket escalated')).toBeTruthy();
    expect(screen.getByText('Work order completed')).toBeTruthy();
    expect(screen.getByText('Assigned → Fulfilled · Work order WO-NOC-001')).toBeTruthy();
    expect(screen.getByText('Open → Escalated · Priority: High')).toBeTruthy();
    expect(authFetch).toHaveBeenCalledWith('/api/tickets/TKT-NOC-OPEN/activity', expect.objectContaining({ signal: expect.any(AbortSignal) }));

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Ticket activity' })).toBeNull());
    expect(document.activeElement).toBe(historyButton);
  });

  it('exports the currently filtered dispatch queue as a CSV', async () => {
    // Capture the generated blob instead of starting a real browser download.
    const createObjectURL = vi.fn(() => 'blob:synthetic-noc');
    const revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    try {
      renderNOC();

      fireEvent.change(screen.getByRole('searchbox', { name: 'Search NOC dispatch queue' }), { target: { value: 'Surulere' } });
      const exportButton = screen.getByRole('button', { name: 'Export queue (1 rows)' });
      expect(exportButton.disabled).toBe(false);
      fireEvent.click(exportButton);

      expect(createObjectURL).toHaveBeenCalledTimes(1);
      const exportedBlob = createObjectURL.mock.calls[0][0];
      // jsdom's Blob does not implement text(); read it through FileReader.
      const csv = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error || new Error('CSV blob could not be read.'));
        reader.readAsText(exportedBlob);
      });
      // Only the filtered ticket is exported, with a neutralized formula guard
      // untouched because none of the synthetic values start with = + - @.
      expect(csv).toContain('EXT-NOC-ESC');
      expect(csv).not.toContain('EXT-NOC-OPEN');
      expect(csv).not.toContain('EXT-NOC-HOLD');
      expect(csv).toContain('"Awaiting escalation"');
      expect(csv).toContain('"No"');
      expect(await screen.findByText('CSV download started for 1 row.')).toBeTruthy();
      expect(clickSpy).toHaveBeenCalledTimes(1);
    } finally {
      clickSpy.mockRestore();
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });

  it('disables the dispatch-queue export when no ticket matches the filters', () => {
    renderNOC();
    fireEvent.change(screen.getByLabelText('Filter NOC tickets by priority'), { target: { value: 'low' } });
    fireEvent.change(screen.getByLabelText('Filter NOC tickets by status'), { target: { value: 'on hold' } });
    expect(screen.getByText('No tickets match these filters. Clear the filters or try another search.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export queue (0 rows)' }).disabled).toBe(true);
  });

  it('dispatches a ticket through a confirmed active-team form and refreshes data', async () => {
    const authFetch = vi.fn(async () => ({ ok: true, status: 201, json: async () => ({ id: 'WO-NOC-001' }) }));
    const { refreshSystemData } = renderNOC(['HOD NOC'], { authFetch });

    fireEvent.click(screen.getByRole('button', { name: 'Dispatch ticket EXT-NOC-OPEN' }));
    const dialog = screen.getByRole('dialog', { name: 'Dispatch work order' });
    expect(screen.getByLabelText('Work objective').value).toBe('Investigate Fiber link down');
    expect(screen.getByLabelText('Location details').value).toBe('Ikeja, Lagos');
    fireEvent.change(screen.getByLabelText('Active field team'), { target: { value: 'TEAM-NOC-001' } });
    fireEvent.change(screen.getByLabelText('Work objective'), { target: { value: 'Repair synthetic fiber link' } });
    fireEvent.submit(dialog.querySelector('form'));

    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));
    expect(authFetch).toHaveBeenCalledWith('/api/tickets/TKT-NOC-OPEN/convert-to-work-order', expect.objectContaining({ method: 'POST' }));
    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toMatchObject({
      team_id: 'TEAM-NOC-001',
      objective: 'Repair synthetic fiber link',
      location: 'Ikeja, Lagos',
      assigned_materials: []
    });
    await waitFor(() => expect(refreshSystemData).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Work order dispatched to the field team.')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Dispatch work order' })).toBeNull();
  });

  it('confirms escalation and restricts the control to escalation roles', async () => {
    const authFetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ message: 'Ticket escalated.' }) }));
    renderNOC(['NOC'], { authFetch });

    fireEvent.click(screen.getByRole('button', { name: 'Escalate ticket EXT-NOC-OPEN' }));
    expect(await screen.findByRole('alertdialog', { name: 'Escalate ticket?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Escalate ticket', exact: true }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith('/api/tickets/TKT-NOC-OPEN/escalate', { method: 'PATCH' }));
    expect(await screen.findByText('Ticket escalated to Management.')).toBeTruthy();

    cleanup();
    renderNOC(['HOD Fiber']);
    expect(screen.queryByRole('button', { name: 'Escalate ticket EXT-NOC-OPEN' })).toBeNull();
  });
});
