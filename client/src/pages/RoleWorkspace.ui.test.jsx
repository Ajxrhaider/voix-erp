/**
 * Role Workspace (UI test)
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppContext } from '../context/AppContext.jsx';
import RoleWorkspace from './RoleWorkspace.jsx';
import { getRoleWorkspaceBySlug } from '../../../shared/roleWorkspaces.js';

afterEach(() => cleanup());

function renderWorkspace({ roles = ['Sales'], authFetch } = {}) {
  return render(
    <AppContext.Provider value={{
      user: { id: 'SYN-ROLE-USER', fullname: 'Synthetic Sales User', department: 'Synthetic Commercial', roles },
      authFetch
    }}>
      <MemoryRouter initialEntries={['/roles/sales']}>
        <Routes>
          <Route path="/roles/:slug" element={<RoleWorkspace />} />
        </Routes>
      </MemoryRouter>
    </AppContext.Provider>
  );
}

describe('role workspace page', () => {
  it('loads a role guide with role-scoped metrics and relevant module tools', async () => {
    const salesWorkspace = getRoleWorkspaceBySlug('sales');
    const authFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        workspace: {
          ...salesWorkspace,
          tools: salesWorkspace.tools.filter((tool) => ['/sales', '/deployments'].includes(tool.path))
        },
        actualDepartment: 'Synthetic Commercial',
        metrics: [{
          id: 'pipeline-value',
          label: 'Open pipeline value',
          description: 'Combined value of open opportunities.',
          value: 125000,
          format: 'currency',
          href: '/sales'
        }],
        generatedAt: '2026-11-13T10:30:00.000Z'
      })
    }));

    renderWorkspace({ authFetch });

    expect(await screen.findByRole('heading', { name: 'Sales', level: 1 })).toBeTruthy();
    expect(screen.getByText('Synthetic Commercial')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Role function' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Team function' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Department function' })).toBeTruthy();
    expect(screen.getByText('NGN 125,000')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Sales pipeline/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Deployments/ })).toBeTruthy();
    expect(screen.getByText(/Each module and API enforces its own permission checks/)).toBeTruthy();
    expect(authFetch).toHaveBeenCalledWith('/api/workspace/roles/sales', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('marks a failed live metric unavailable without suppressing the rest of the role guide', async () => {
    const salesWorkspace = getRoleWorkspaceBySlug('sales');
    const authFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        workspace: salesWorkspace,
        actualDepartment: 'Synthetic Commercial',
        metrics: [{
          id: 'pipeline-value',
          label: 'Open pipeline value',
          description: 'Combined value of open opportunities.',
          value: null,
          available: false,
          format: 'currency',
          href: '/sales'
        }],
        generatedAt: '2026-11-13T10:30:00.000Z'
      })
    }));

    renderWorkspace({ authFetch });

    expect(await screen.findByRole('heading', { name: 'Sales', level: 1 })).toBeTruthy();
    expect(screen.getByText('Unavailable')).toBeTruthy();
    expect(screen.queryByText('NGN 0')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Suggested workflow' })).toBeTruthy();
  });

  it('keeps the role guide available when its live metrics endpoint is temporarily unavailable', async () => {
    const authFetch = vi.fn(async () => { throw new Error('Temporary network failure'); });
    renderWorkspace({ authFetch });

    expect(await screen.findByRole('heading', { name: 'Sales', level: 1 })).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry overview' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Suggested workflow' })).toBeTruthy();
  });
});
