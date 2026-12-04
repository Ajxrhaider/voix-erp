import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import WorkOrders from './WorkOrders.jsx';

afterEach(() => cleanup());

function renderWorkOrders(roles, assignedMaterials = '[]') {
  const contextValue = {
    workOrders: [{
      id: 'WO-UI-001',
      ticket_id: 'TKT-UI-001',
      team_id: 'TEAM-UI-001',
      objective: 'Synthetic fiber repair',
      location: 'Ikeja, Lagos',
      assigned_materials: assignedMaterials,
      status: 'Assigned'
    }],
    inventory: [],
    teams: [],
    authFetch: async () => ({ ok: true, json: async () => ({}) }),
    refreshSystemData: async () => {},
    hasRole: (allowedRoles = []) => roles.some((role) => [
      ...allowedRoles, 'Management', 'GM', 'Dev'
    ].includes(role))
  };

  render(
    <FeedbackProvider>
      <AppContext.Provider value={contextValue}>
        <WorkOrders />
      </AppContext.Provider>
    </FeedbackProvider>
  );
}

describe('work-order completion controls', () => {
  it('lets Customer Service request materials without completing field work', () => {
    renderWorkOrders(['Customer Service']);

    expect(screen.getByRole('button', { name: /Request Materials/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Mark Fulfilled/ })).toBeNull();
  });

  it('shows completion controls to field operations roles', () => {
    renderWorkOrders(['Fiber']);

    expect(screen.getByRole('button', { name: /Mark Fulfilled/ })).toBeTruthy();
  });

  it('renders work orders with malformed legacy allocations without crashing', () => {
    renderWorkOrders(['Fiber'], '{broken');

    expect(screen.getByText('Synthetic fiber repair')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Mark Fulfilled/ })).toBeTruthy();
  });
});
