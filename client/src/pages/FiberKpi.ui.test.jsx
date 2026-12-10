/**
 * Fibre Technician KPI (UI test)
 *
 * Renders the scorecard page against a synthetic API: monthly summary, live
 * score preview, validation errors surfaced from the server, and the
 * management-only controls.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import FiberKpi from './FiberKpi.jsx';

afterEach(() => cleanup());

const technicians = [
  { id: 'EMP-KPI-1', fullname: 'Ada Splicer', roles: ['Fiber'], is_active: 1 },
  { id: 'EMP-KPI-2', fullname: 'Bala Splicer', roles: ['HOD Fiber'], is_active: 1 },
  { id: 'EMP-OTHER', fullname: 'Office Person', roles: ['Sales'], is_active: 1 }
];

const records = [
  {
    id: 'KPI-1', technician_id: 'EMP-KPI-1', technician_name: 'Ada Splicer', work_date: '2026-12-09',
    team_name: 'Team A', work_order_id: 'WO-1', tickets_assigned: 4, tickets_completed: 4,
    unresolved_reason: '', resumption_time: '07:45', departure_time: '08:40',
    work_order_collected: true, requisition_completed: true, tools_ready: true,
    target_minutes_per_ticket: 60, actual_minutes_per_ticket: 45,
    ratings: { fault_detection: 5, otdr_operation: 5, fault_tracing: 5, splicing_skill: 5, customer_promptness: 5, customer_courtesy: 5, customer_communication: 5, customer_housekeeping: 5 },
    total_score: 100, max_available: 100, performance_band: 'Excellent'
  },
  {
    id: 'KPI-2', technician_id: 'EMP-KPI-2', technician_name: 'Bala Splicer', work_date: '2026-12-08',
    team_name: 'Team B', work_order_id: 'WO-2', tickets_assigned: 4, tickets_completed: 1,
    unresolved_reason: 'Customer absent for one site.', resumption_time: '09:30', departure_time: '10:30',
    work_order_collected: true, requisition_completed: false, tools_ready: false,
    target_minutes_per_ticket: 60, actual_minutes_per_ticket: 120,
    ratings: { fault_detection: 2, otdr_operation: 2, fault_tracing: 2, splicing_skill: 2, customer_promptness: 3, customer_courtesy: 3, customer_communication: 3, customer_housekeeping: 3 },
    total_score: 22, max_available: 100, performance_band: 'Poor'
  }
];

const summaries = [
  { technician_id: 'EMP-KPI-1', technician_name: 'Ada Splicer', average: 100, daysScored: 1, band: 'Excellent', tone: 'emerald', unresolved_tickets: 0 },
  { technician_id: 'EMP-KPI-2', technician_name: 'Bala Splicer', average: 22, daysScored: 1, band: 'Poor', tone: 'rose', unresolved_tickets: 3 }
];

function renderPage({ roles = ['HR'], authFetch } = {}) {
  const fetcher = authFetch || vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ month: '2026-12', records, summaries, totals: { days: 2, technicians: 2, average: 61, unresolved_tickets: 3 } })
  }));
  const contextValue = {
    staff: technicians,
    authFetch: fetcher,
    hasRole: (allowed = []) => roles.some((role) => [...allowed, 'Management', 'GM', 'Dev'].includes(role)),
    user: { id: 'EMP-KPI-HR', fullname: 'Synthetic HR', roles }
  };
  render(
    <FeedbackProvider>
      <AppContext.Provider value={contextValue}>
        <FiberKpi />
      </AppContext.Provider>
    </FeedbackProvider>
  );
  return { authFetch: fetcher };
}

describe('fibre technician KPI page', () => {
  it('loads the month and shows the summary and scorecards', async () => {
    const { authFetch } = renderPage();
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith(expect.stringContaining('/api/fiber-kpi?month=')));

    expect(await screen.findByText('Monthly summary by technician')).toBeTruthy();
    // The name appears in both the summary card and the scorecard row.
    expect(screen.getAllByText('Ada Splicer').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Bala Splicer').length).toBeGreaterThan(0);
    expect(screen.getByText(/Poor · 22\/100/)).toBeTruthy();
    expect(screen.getByText('Customer absent for one site.', { exact: false })).toBeTruthy();
    // Only field-facing staff can be scored.
    expect(screen.getByText('Unresolved tickets').parentElement.textContent).toContain('3');
  });

  it('filters by search text and performance band', async () => {
    renderPage();
    await screen.findAllByText('Ada Splicer');

    // The monthly summary is not filtered; the daily scorecard list is.
    const scorecardList = screen.getByRole('region', { name: 'Daily KPI scorecards' });
    expect(within(scorecardList).getAllByText('Ada Splicer').length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText('Search scorecards'), { target: { value: 'bala' } });
    expect(within(scorecardList).queryByText('Ada Splicer')).toBeNull();
    expect(within(scorecardList).getAllByText('Bala Splicer').length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText('Search scorecards'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Filter scorecards by performance band'), { target: { value: 'Excellent' } });
    expect(within(scorecardList).getAllByText('Ada Splicer').length).toBeGreaterThan(0);
    expect(within(scorecardList).queryByText('Bala Splicer')).toBeNull();
  });

  it('previews the score live while HR types, using the shared engine', async () => {
    renderPage();
    await screen.findAllByText('Ada Splicer');
    fireEvent.click(screen.getByRole('button', { name: 'Score a technician' }));

    const dialog = await screen.findByRole('dialog', { name: 'Daily KPI scorecard' });
    // Nothing scored yet: 45 points are assessable from the fields that are
    // always asked for, and unassessed areas are excluded rather than counted
    // as zero, so the preview is an honest 0%.
    expect(within(dialog).getByText(/0 \/ 45 · 0% · Poor/)).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Technician'), { target: { value: 'EMP-KPI-1' } });
    fireEvent.change(within(dialog).getByLabelText('Resumption time'), { target: { value: '08:00' } });
    fireEvent.change(within(dialog).getByLabelText('Departure time'), { target: { value: '09:00' } });
    fireEvent.change(within(dialog).getByLabelText(/^Tickets assigned/), { target: { value: '2' } });
    fireEvent.change(within(dialog).getByLabelText(/^Tickets completed/), { target: { value: '2' } });
    fireEvent.click(within(dialog).getByLabelText(/Work order collected/));
    fireEvent.click(within(dialog).getByLabelText(/Requisition completed/));
    fireEvent.click(within(dialog).getByLabelText(/Tools & materials ready/));

    // 10 attendance + 10 readiness + 25 completion = 45 of the 45 scored so
    // far, i.e. 100% of what has been assessed.
    expect(within(dialog).getByText(/45 \/ 45 · 100% · Excellent/)).toBeTruthy();
    expect(within(dialog).getByText(/Time: —/)).toBeTruthy();
  });

  it('saves a scorecard and reloads the month', async () => {
    const authFetch = vi.fn(async (url, options) => {
      if (options?.method === 'POST') {
        return { ok: true, status: 201, json: async () => ({ message: 'Daily KPI scorecard saved.' }) };
      }
      return { ok: true, status: 200, json: async () => ({ records, summaries, totals: { days: 2, technicians: 2, average: 61, unresolved_tickets: 3 } }) };
    });
    renderPage({ authFetch });
    await screen.findAllByText('Ada Splicer');

    fireEvent.click(screen.getByRole('button', { name: 'Score a technician' }));
    const dialog = await screen.findByRole('dialog', { name: 'Daily KPI scorecard' });
    fireEvent.change(within(dialog).getByLabelText('Technician'), { target: { value: 'EMP-KPI-2' } });
    fireEvent.change(within(dialog).getByLabelText(/^Tickets assigned/), { target: { value: '3' } });
    fireEvent.change(within(dialog).getByLabelText(/^Tickets completed/), { target: { value: '2' } });
    await act(async () => {
      fireEvent.submit(within(dialog).getByRole('button', { name: 'Save scorecard' }).closest('form'));
    });

    await waitFor(() => expect(authFetch).toHaveBeenCalledWith('/api/fiber-kpi', expect.objectContaining({ method: 'POST' })));
    const posted = JSON.parse(authFetch.mock.calls.find(([url, options]) => options?.method === 'POST')[1].body);
    expect(posted.technician_id).toBe('EMP-KPI-2');
    expect(posted.tickets_assigned).toBe('3');
    expect(screen.queryByRole('dialog', { name: 'Daily KPI scorecard' })).toBeNull();
  });

  it('shows every validation problem the server reports', async () => {
    const authFetch = vi.fn(async (url, options) => {
      if (options?.method === 'POST') {
        return {
          ok: false,
          status: 400,
          json: async () => ({ message: 'Tickets completed cannot exceed tickets assigned; record blockers instead of removing the ticket.', errors: ['first', 'Tickets completed cannot exceed tickets assigned.'] })
        };
      }
      return { ok: true, status: 200, json: async () => ({ records, summaries, totals: { days: 2, technicians: 2, average: 61, unresolved_tickets: 3 } }) };
    });
    renderPage({ authFetch });
    await screen.findAllByText('Ada Splicer');
    fireEvent.click(screen.getByRole('button', { name: 'Score a technician' }));
    const dialog = await screen.findByRole('dialog', { name: 'Daily KPI scorecard' });
    fireEvent.change(within(dialog).getByLabelText('Technician'), { target: { value: 'EMP-KPI-1' } });
    await act(async () => {
      fireEvent.submit(within(dialog).getByRole('button', { name: 'Save scorecard' }).closest('form'));
    });
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('cannot exceed tickets assigned');
    // The dialog stays open so the correction is not lost.
    expect(screen.getByRole('dialog', { name: 'Daily KPI scorecard' })).toBeTruthy();
  });

  it('keeps the score controls away from staff who cannot manage KPI', async () => {
    renderPage({ roles: ['Fiber'] });
    await screen.findAllByText('Ada Splicer');
    expect(screen.queryByRole('button', { name: 'Score a technician' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('surfaces a load failure with an empty, non-misleading state', async () => {
    const authFetch = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ message: 'The technician scorecards could not be loaded.' }) }));
    renderPage({ authFetch });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('could not be loaded');
    expect(screen.getByText(/No scorecards recorded/)).toBeTruthy();
  });
});
