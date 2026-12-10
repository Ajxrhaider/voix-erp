import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { getBusinessIsoDate } from '../utils/billingDates.js';
import Fiber from './Fiber.jsx';

afterEach(() => cleanup());

function renderFiber(roles, teams = [], overrides = {}) {
  const defaultAuthFetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => [{
      id: 'FIBER-UI-001',
      work_order_id: 'WO-UI-001',
      report_date: '2026-11-13',
      splicer_name: 'Synthetic Splicer',
      vehicle_route: 'Ikeja to Oregun',
      failure_point_desc: 'Damaged fiber joint',
      closure_location_gps: '6.6018, 3.3515',
      otdr_distance_meters: 250,
      manipulations_made: 'Re-spliced and sealed the joint.'
    }]
  }));
  const contextValue = {
    teams,
    staff: [],
    workOrders: [],
    inventory: [],
    authFetch: defaultAuthFetch,
    refreshSystemData: vi.fn(),
    user: { id: 'EMP-UI-FIBER', roles },
    hasRole: (allowedRoles = []) => roles.some((role) => [
      ...allowedRoles, 'Management', 'GM', 'Dev'
    ].includes(role)),
    ...overrides
  };

  render(
    <AppContext.Provider value={contextValue}>
      <Fiber />
    </AppContext.Provider>
  );
  return { authFetch: contextValue.authFetch };
}

describe('Fiber restoration report access', () => {
  it('hides the report archive and does not fetch it for unrelated roles', () => {
    const { authFetch } = renderFiber(['Sales']);

    expect(screen.queryByRole('button', { name: 'Fiber Reports' })).toBeNull();
    expect(authFetch).not.toHaveBeenCalledWith('/api/teams/fiber-reports');
  });

  it('loads and displays report fields for Fiber operations viewers', async () => {
    const { authFetch } = renderFiber(['Fiber']);

    fireEvent.click(screen.getByRole('button', { name: 'Fiber Reports' }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith('/api/teams/fiber-reports'));
    expect(screen.getByText('WO-UI-001')).toBeTruthy();
    expect(screen.getByText('Damaged fiber joint')).toBeTruthy();
    expect(screen.getByText('Re-spliced and sealed the joint.')).toBeTruthy();
  });

  it('searches the fiber report archive and exports only matching records', async () => {
    const reports = [{
      id: 'FIBER-UI-001', work_order_id: 'WO-UI-001', report_date: '2026-11-13',
      ticket_no: 'TKT-UI-001', splicer_name: 'Synthetic Splicer', vehicle_route: 'Ikeja to Oregun',
      failure_point_desc: 'Damaged fiber joint', closure_location_gps: 'Synthetic Manhole 12',
      otdr_distance_meters: 250, manipulations_made: 'Re-spliced and sealed the joint.'
    }, {
      id: 'FIBER-UI-002', work_order_id: 'WO-UI-002', report_date: '2026-11-12',
      ticket_no: 'TKT-UI-002', splicer_name: 'Another Splicer', vehicle_route: 'Yaba to Surulere',
      failure_point_desc: 'Connector loss', closure_location_gps: 'Synthetic Cabinet 4',
      otdr_distance_meters: 120, manipulations_made: 'Replaced connector.'
    }];
    const authFetch = vi.fn(async () => ({ ok: true, json: async () => reports }));
    renderFiber(['Fiber'], [], { authFetch });

    fireEvent.click(screen.getByRole('button', { name: 'Fiber Reports' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Showing 2 of 2 reports'));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search fiber reports' }), {
      target: { value: 'Oregun' }
    });

    expect(screen.getByText('Damaged fiber joint')).toBeTruthy();
    expect(screen.queryByText('Connector loss')).toBeNull();
    expect(screen.getByRole('button', { name: 'Export reports (1 rows)' }).disabled).toBe(false);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search fiber reports' }), {
      target: { value: 'no matching report' }
    });
    expect(screen.getByRole('button', { name: 'Export reports (0 rows)' }).disabled).toBe(true);
    expect(screen.getByText('No reports match this search.')).toBeTruthy();
  });

  it('exports the team lead name and arrival time for each report', async () => {
    const reports = [{
      id: 'FIBER-UI-010', work_order_id: 'WO-UI-010', report_date: '2026-11-20', time_arrived: '09:15',
      ticket_no: 'TKT-UI-010', team_lead: 'EMP-UI-LEAD', splicer_name: 'Synthetic Splicer',
      vehicle_route: 'Ikeja to Oregun', route_segment: 'OLT-1 to FAT-9',
      failure_point_desc: 'Cut drop cable', closure_location_gps: 'Synthetic Manhole 7',
      otdr_distance_meters: 315, manipulations_made: 'Replaced 40m of drop cable.'
    }];
    const authFetch = vi.fn(async () => ({ ok: true, json: async () => reports }));
    renderFiber(['HOD Fiber'], [], {
      authFetch,
      staff: [{ id: 'EMP-UI-LEAD', fullname: 'Synthetic Team Lead' }]
    });

    fireEvent.click(screen.getByRole('button', { name: 'Fiber Reports' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Export reports (1 rows)' }).disabled).toBe(false));

    // Capture the CSV body by wrapping Blob, then let the download click be a no-op.
    const realCreateObjectUrl = URL.createObjectURL;
    URL.createObjectURL = () => 'blob:synthetic-export';
    const realBlob = globalThis.Blob;
    let captured = '';
    globalThis.Blob = class extends realBlob {
      constructor(parts, options) {
        super(parts, options);
        captured = parts.join('');
      }
    };
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Export reports (1 rows)' }));
    } finally {
      clickSpy.mockRestore();
      globalThis.Blob = realBlob;
      URL.createObjectURL = realCreateObjectUrl;
    }

    expect(captured).toContain('Team lead');
    expect(captured).toContain('Synthetic Team Lead');
    expect(captured).toContain('09:15');
    expect(captured).toContain('OLT-1 to FAT-9');
    // The internal staff id must not leak into the exported file.
    expect(captured).not.toContain('EMP-UI-LEAD');
  });

  it('renders a field team with malformed roster JSON without crashing', () => {
    renderFiber(['Fiber'], [{
      id: 'TEAM-UI-MALFORMED',
      name: 'Synthetic Fiber Team',
      leader_id: 'EMP-UI-LEAD',
      member_ids: '{broken',
      assigned_vehicle: 'Synthetic Van'
    }]);

    expect(screen.getByText('Synthetic Fiber Team')).toBeTruthy();
    expect(screen.getByText(/EMP-UI-LEAD \(Lead\)/)).toBeTruthy();
  });

  it('rejects unsafe leftover quantities before submitting a fiber report', () => {
    const authFetch = vi.fn();
    renderFiber(['HOD Fiber'], [], {
      workOrders: [{
        id: 'WO-UI-RETURN-001',
        ticket_id: 'TKT-UI-RETURN-001',
        objective: 'Synthetic cable repair',
        status: 'Assigned',
        assigned_materials: JSON.stringify([{
          itemId: 'INV-UI-FIBER-RETURN-001', itemName: 'Synthetic drop cable', qty: Number.MAX_SAFE_INTEGER
        }])
      }],
      inventory: [{ id: 'INV-UI-FIBER-RETURN-001', item_name: 'Synthetic drop cable', qty: 3 }],
      authFetch
    });

    fireEvent.click(screen.getByRole('button', { name: 'Submit Report' }));
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'WO-UI-RETURN-001' } });
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'INV-UI-FIBER-RETURN-001' } });
    fireEvent.change(screen.getByLabelText('Leftover quantity'), { target: { value: '9007199254740992' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add leftover' }));

    expect(screen.getByRole('alert').textContent)
      .toContain('Select an issued inventory item and enter a positive whole-number quantity.');
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('rejects a fiber leftover when the linked issued total is unsafe', () => {
    const inventoryId = 'INV-UI-FIBER-OVERFLOW-001';
    const authFetch = vi.fn();
    renderFiber(['HOD Fiber'], [], {
      workOrders: [{
        id: 'WO-UI-FIBER-OVERFLOW-001',
        ticket_id: 'TKT-UI-FIBER-OVERFLOW-001',
        objective: 'Synthetic cable repair',
        status: 'Assigned',
        assigned_materials: JSON.stringify([
          { itemId: inventoryId, itemName: 'Synthetic drop cable', qty: Number.MAX_SAFE_INTEGER },
          { itemId: inventoryId, itemName: 'Synthetic drop cable', qty: 1 }
        ])
      }],
      inventory: [{ id: inventoryId, item_name: 'Synthetic drop cable', qty: 3 }],
      authFetch
    });

    fireEvent.click(screen.getByRole('button', { name: 'Submit Report' }));
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'WO-UI-FIBER-OVERFLOW-001' } });
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: inventoryId } });
    fireEvent.change(screen.getByLabelText('Leftover quantity'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add leftover' }));

    expect(screen.getByRole('alert').textContent)
      .toContain('The issued or leftover quantity exceeds the supported inventory limit.');
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('locks the fiber report dialog and prevents duplicate submissions while saving', async () => {
    let resolveReport;
    const authFetch = vi.fn(() => new Promise((resolve) => { resolveReport = resolve; }));
    renderFiber(['HOD Fiber'], [], { authFetch });

    fireEvent.click(screen.getByRole('button', { name: 'Submit Report' }));
    expect(await screen.findByRole('dialog', { name: 'Daily Fiber Restoration & Splicing Report' })).toBeTruthy();
    expect(document.querySelector('input[type="date"]').value).toBe(getBusinessIsoDate());
    const form = screen.getByRole('button', { name: 'Submit Official Document' }).closest('form');
    fireEvent.submit(form);

    expect(await screen.findByRole('button', { name: 'Submitting report…' })).toBeTruthy();
    expect(form.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('button', { name: 'Cancel' }).disabled).toBe(true);
    fireEvent.submit(form);
    expect(authFetch.mock.calls.filter(([route]) => route === '/api/teams/fiber-report')).toHaveLength(1);

    await act(async () => {
      resolveReport({ ok: true, json: async () => ({ message: 'Fiber report saved.' }) });
    });

    expect(screen.queryByRole('dialog', { name: 'Daily Fiber Restoration & Splicing Report' })).toBeNull();
  });
});
