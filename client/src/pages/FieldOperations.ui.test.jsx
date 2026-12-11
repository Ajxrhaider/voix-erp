/**
 * Field Operations (UI test)
 *
 * Renders the Forms A / B / D page against a synthetic API: the work-plan
 * composer validates like the server does, the Form B sheet is derived from an
 * existing work order, the daily return composer opens prefilled and the
 * material roll-up reflects the stored returns.
 *
 * Test-only file: renders in jsdom with synthetic data, never touching a real
 * database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import FieldOperations from './FieldOperations.jsx';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const staff = [
  { id: 'EMP-F-1', fullname: 'Godwin Splicer', roles: ['Fiber'], is_active: 1 },
  { id: 'EMP-F-2', fullname: 'Bashir Lead', roles: ['HOD Fiber'], is_active: 1 }
];

const workOrders = [{
  id: 'WO-FIELD-1',
  ticket_id: 'TKT-FIELD-1',
  team_id: 'TEAM-FIELD-1',
  objective: 'Restore Gilmor Kubwa',
  location: 'Kubwa, Abuja',
  status: 'Assigned',
  assigned_materials: JSON.stringify([{ itemId: 'INV-1', itemName: 'Patch cord', qty: 10 }]),
  leftover_materials: JSON.stringify([{ itemId: 'INV-1', qty: 4 }])
}];

const plans = [{
  id: 'FPA-001',
  plan_date: '2026-12-10',
  title: 'Daily work plan',
  prepared_by: 'Bashir Lead',
  notes: '',
  item_count: 1,
  items: [{ ticket_id: 'TKT-1', team: 'Godwin, Bashir', tools: 'OTDR', nature_of_job: 'Restoration', labour: '2 splicers' }]
}];

const activities = [{
  id: 'FDA-001',
  work_date: '2026-12-10',
  technician_id: 'EMP-F-1',
  technician_name: 'Godwin Splicer',
  department: 'Fiber',
  left_for_duties_at: '08:00',
  closed_at: '17:30',
  activities: ['TKT-1'],
  teammates: ['EMP-F-2'],
  materials: { fibre_cable_used: 120, connectors: 4 },
  task_completion: 'Restored.',
  task_pending: '',
  issues_challenges: 'Road closed',
  approved_by: '',
  approved_at: null
}];

const totals = {
  days: 1,
  technicians: 1,
  tickets: 1,
  materials: { fibre_cable_used: 120, connectors: 4 },
  openIssues: 1
};

function renderPage({ roles = ['HOD Fiber'], handler } = {}) {
  const authFetch = vi.fn(async (route) => {
    if (handler) {
      const custom = await handler(route);
      if (custom) return custom;
    }
    if (route.startsWith('/api/field-ops/work-plans')) {
      return { ok: true, json: async () => ({ month: '2026-12', plans, totals: { plans: 1, lines: 1, teams: 1 } }) };
    }
    if (route.startsWith('/api/field-ops/daily-activities')) {
      return { ok: true, json: async () => ({ month: '2026-12', activities, totals }) };
    }
    return { ok: true, json: async () => ({}) };
  });

  render(
    <FeedbackProvider>
      <AppContext.Provider value={{
        user: { id: 'EMP-F-2', fullname: 'Bashir Lead', roles },
        staff,
        workOrders,
        teams: [{ id: 'TEAM-FIELD-1', name: 'Team Alpha' }],
        authFetch,
        refreshSystemData: async () => {},
        hasRole: (allowed = []) => roles.some((role) => [...allowed, 'Management', 'GM', 'Dev'].includes(role))
      }}>
        <FieldOperations />
      </AppContext.Provider>
    </FeedbackProvider>
  );
  return { authFetch };
}

describe('Field Operations', () => {
  it('loads the saved work plans and expands the printable Form A table', async () => {
    renderPage();
    expect(await screen.findByText('Daily work plan')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View lines' }));
    const table = await screen.findByRole('table');
    expect(within(table).getByText('TKT-1')).toBeTruthy();
    expect(within(table).getByText('Godwin, Bashir')).toBeTruthy();
  });

  it('blocks a work plan that has no described job and explains why', async () => {
    const { authFetch } = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /Save work plan/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toMatch(/ticket ID/i);
    });
    // The only work-plan call so far is the initial load: an invalid form never
    // reaches the save endpoint.
    const saves = authFetch.mock.calls.filter(([, options]) => options?.method === 'POST');
    expect(saves.length).toBe(0);
  });

  it('derives the Form B sheet from the selected work order', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Form B · Work order' }));
    fireEvent.change(screen.getByLabelText('Select work order'), { target: { value: 'WO-FIELD-1' } });
    const sheet = await screen.findByRole('region', { name: 'Work order sheet' });
    expect(within(sheet).getByText('WO-FIELD-1')).toBeTruthy();
    expect(within(sheet).getByText('Team Alpha')).toBeTruthy();
    // Requested 10, returned 4, so 6 were consumed.
    expect(within(sheet).getAllByText('10').length).toBeGreaterThan(0);
    expect(within(sheet).getByText('6')).toBeTruthy();
  });

  it('opens the daily return prefilled for editing', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Form D · Daily activities' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Activity date').value).toBe('2026-12-10');
    expect(within(dialog).getByLabelText('Activities by ticket number').value).toBe('TKT-1');
    expect(within(dialog).getByLabelText('Fibre cable used').value).toBe('120');
  });

  it('rejects a daily return whose closing time precedes departure', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Form D · Daily activities' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Time closed'), { target: { value: '07:00' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Save daily return/i }));
    await waitFor(() => {
      expect(within(dialog).getByRole('alert').textContent).toMatch(/cannot be earlier/i);
    });
  });

  it('shows the month material roll-up from the API totals', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Form D · Daily activities' }));
    const materialSection = await screen.findByRole('region', { name: 'Material movement' });
    const materialDefs = within(materialSection).getAllByRole('definition');
    expect(materialDefs[0].textContent).toMatch(/120/);
    // "unavailable" fixtures leave the other counters at 0 rather than blank.
    expect(within(materialSection).getAllByText(/^0$/).length).toBeGreaterThan(0);
  });
});
