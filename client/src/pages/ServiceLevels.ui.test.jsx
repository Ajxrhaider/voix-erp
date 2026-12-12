/**
 * Service Levels page (UI test)
 *
 * Renders the SLA report against a synthetic API response: the KPI counters,
 * the breach ordering, the state filter, the search box and the "nothing to
 * show" states. The clock arithmetic itself is covered by `shared/sla.test.js`,
 * so this file stays about what an operator actually sees.
 *
 * Test-only file: it renders the component in jsdom with synthetic data, so it
 * must never depend on a real database or network.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppContext } from '../context/AppContext.jsx';
import ServiceLevels from './ServiceLevels.jsx';

afterEach(() => cleanup());

const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

const tickets = [
  {
    id: 'TKT-SLA-BREACH', customer_name: 'Amina Stores', title: 'Fibre cut on Gwarinpa link',
    category: 'Fiber cut', priority: 'Critical', status: 'Open', date_received: daysAgo(6),
    assigned_to: 'NOC Officer'
  },
  {
    id: 'TKT-SLA-RISK', customer_name: 'Bello Clinic', title: 'Intermittent red light',
    category: 'LOS red light', priority: 'Critical', status: 'Open', date_received: daysAgo(0),
    assigned_to: ''
  },
  {
    id: 'TKT-SLA-MET', customer_name: 'Chika Homes', title: 'Slow browsing',
    category: 'General inquiry', priority: 'Medium', status: 'Closed', date_received: daysAgo(2),
    resolution_datetime: `${daysAgo(2)} 10:00:00`, assigned_to: 'Service Desk'
  }
];

const reportBody = {
  generated_at: new Date().toISOString(),
  window_days: 90,
  include_closed: true,
  policy: [
    { priority: 'Critical', responseMinutes: 30, resolutionMinutes: 240, label: '4 hours' },
    { priority: 'High', responseMinutes: 60, resolutionMinutes: 480, label: '8 hours' },
    { priority: 'Medium', responseMinutes: 120, resolutionMinutes: 1440, label: '24 hours' },
    { priority: 'Low', responseMinutes: 240, resolutionMinutes: 2880, label: '2 days' }
  ],
  summary: {},
  by_priority: [
    { priority: 'Critical', responseMinutes: 30, resolutionMinutes: 240, label: '4 hours', total: 2, breached: 1, at_risk: 0, met: 0 },
    { priority: 'High', responseMinutes: 60, resolutionMinutes: 480, label: '8 hours', total: 0, breached: 0, at_risk: 0, met: 0 },
    { priority: 'Medium', responseMinutes: 120, resolutionMinutes: 1440, label: '24 hours', total: 1, breached: 0, at_risk: 0, met: 1 },
    { priority: 'Low', responseMinutes: 240, resolutionMinutes: 2880, label: '2 days', total: 0, breached: 0, at_risk: 0, met: 0 }
  ],
  tickets
};

function renderPage({ authFetch } = {}) {
  const fetcher = authFetch || vi.fn(async () => ({ ok: true, status: 200, json: async () => reportBody }));
  render(
    <MemoryRouter>
      <AppContext.Provider value={{ authFetch: fetcher, hasRole: () => true }}>
        <ServiceLevels />
      </AppContext.Provider>
    </MemoryRouter>
  );
  return { fetcher };
}

describe('Service Levels page', () => {
  it('asks the API for the selected window and shows the commitment table', async () => {
    const { fetcher } = renderPage();
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith('/api/sla/summary?days=90&includeClosed=true'));

    // The four policy rows are always present, even when a priority has no tickets.
    for (const priority of ['Critical', 'High', 'Medium', 'Low']) {
      expect(screen.getAllByText(priority).length).toBeGreaterThan(0);
    }
    // Response and resolution targets, printed as people say them.
    expect(screen.getAllByText(/30m/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/4 hours/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/2 days/).length).toBeGreaterThan(0);
  });

  it('shows breaches first and counts them in the KPI strip', async () => {
    renderPage();
    const table = await screen.findByRole('table', { name: /Tickets by urgency/i }).catch(() => screen.getAllByRole('table')[1]);
    const rows = within(table).getAllByRole('row').slice(1);
    // The six-day-old critical ticket must sort above the fresh one.
    expect(within(rows[0]).getByText('TKT-SLA-BREACH')).toBeTruthy();
    expect(screen.getByText('Breached now')).toBeTruthy();
    expect(screen.getByText('75% used', { exact: false })).toBeTruthy();
  });

  it('filters by state and searches by customer', async () => {
    renderPage();
    // Both the desktop table and the mobile card list render the row, so every
    // assertion uses the *AllByText* variants.
    expect((await screen.findAllByText('TKT-SLA-BREACH')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Closed in time' }));
    await waitFor(() => expect(screen.queryAllByText('TKT-SLA-BREACH')).toHaveLength(0));
    expect(screen.getAllByText(/TKT-SLA-MET/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'All tickets' }));
    fireEvent.change(screen.getByLabelText(/Search tickets by reference/i), { target: { value: 'Bello' } });
    await waitFor(() => expect(screen.queryAllByText('TKT-SLA-BREACH')).toHaveLength(0));
    expect(screen.getAllByText(/TKT-SLA-RISK/).length).toBeGreaterThan(0);
  });

  it('refetches when the window changes', async () => {
    const { fetcher } = renderPage();
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole('combobox', { name: /Window/i }), { target: { value: '30' } });
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith('/api/sla/summary?days=30&includeClosed=true'));
  });

  it('surfaces an API failure with a retry', async () => {
    const failing = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ message: 'The service-level report could not be built.' }) }));
    renderPage({ authFetch: failing });
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('could not be built'));
    expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy();
  });

  it('explains an empty window instead of showing a blank table', async () => {
    const empty = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ...reportBody, tickets: [] }) }));
    renderPage({ authFetch: empty });
    expect(await screen.findByText(/No tickets were opened in this window/i)).toBeTruthy();
  });
});
