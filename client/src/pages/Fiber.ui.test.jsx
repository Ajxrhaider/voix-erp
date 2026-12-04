import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import Fiber from './Fiber.jsx';

afterEach(() => cleanup());

function renderFiber(roles, teams = []) {
  const authFetch = vi.fn(async () => ({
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
    authFetch,
    refreshSystemData: vi.fn(),
    user: { id: 'EMP-UI-FIBER', roles },
    hasRole: (allowedRoles = []) => roles.some((role) => [
      ...allowedRoles, 'Management', 'GM', 'Dev'
    ].includes(role))
  };

  render(
    <AppContext.Provider value={contextValue}>
      <Fiber />
    </AppContext.Provider>
  );
  return { authFetch };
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
});
