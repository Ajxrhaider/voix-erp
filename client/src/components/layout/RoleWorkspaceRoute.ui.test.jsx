/**
 * Role Workspace Route (UI test)
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React, { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppContext } from '../../context/AppContext.jsx';
import RoleWorkspaceRoute from './RoleWorkspaceRoute.jsx';

afterEach(() => cleanup());

function renderWorkspaceRoute({ roles, slug = 'human-resources' }) {
  const loadProtectedData = vi.fn();
  function ProtectedPage() {
    useEffect(() => { loadProtectedData('/api/workspace/roles/human-resources'); }, []);
    return <h1>Protected role guide loaded</h1>;
  }

  render(
    <AppContext.Provider value={{ user: { roles } }}>
      <MemoryRouter initialEntries={[`/roles/${slug}`]}>
        <Routes>
          <Route path="/" element={<h1>Dashboard</h1>} />
          <Route
            path="/roles/:slug"
            element={<RoleWorkspaceRoute><ProtectedPage /></RoleWorkspaceRoute>}
          />
        </Routes>
      </MemoryRouter>
    </AppContext.Provider>
  );
  return loadProtectedData;
}

describe('role workspace route access', () => {
  it('redirects a user without the requested role before protected page work runs', async () => {
    const loadProtectedData = renderWorkspaceRoute({ roles: ['Sales'] });

    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeTruthy();
    expect(screen.queryByText('Protected role guide loaded')).toBeNull();
    expect(loadProtectedData).not.toHaveBeenCalled();
  });

  it('allows the existing management override to review another role guide', async () => {
    const loadProtectedData = renderWorkspaceRoute({ roles: ['Management'] });

    expect(await screen.findByRole('heading', { name: 'Protected role guide loaded' })).toBeTruthy();
    expect(loadProtectedData).toHaveBeenCalledOnce();
  });
});
