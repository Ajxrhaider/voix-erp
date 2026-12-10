/**
 * Role Protected Route (UI test)
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React, { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppContext } from '../../context/AppContext.jsx';
import RoleProtectedRoute from './RoleProtectedRoute.jsx';

afterEach(() => cleanup());

function renderRoleRoute({ roles, modulePath = '/customers' }) {
  const fetchFeatureData = vi.fn();
  function FeaturePage() {
    useEffect(() => { fetchFeatureData('/api/private-module-data'); }, []);
    return <h1>Restricted feature loaded</h1>;
  }

  render(
    <AppContext.Provider value={{ user: { roles } }}>
      <MemoryRouter initialEntries={[modulePath]}>
        <Routes>
          <Route path="/" element={<h1>Dashboard</h1>} />
          <Route
            path={modulePath}
            element={(
              <RoleProtectedRoute modulePath={modulePath}>
                <FeaturePage />
              </RoleProtectedRoute>
            )}
          />
        </Routes>
      </MemoryRouter>
    </AppContext.Provider>
  );
  return fetchFeatureData;
}

describe('direct module route access', () => {
  it('redirects unauthorized users before a feature can fetch protected data', async () => {
    const fetchFeatureData = renderRoleRoute({ roles: ['Sales'] });

    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeTruthy();
    expect(screen.queryByText('Restricted feature loaded')).toBeNull();
    expect(fetchFeatureData).not.toHaveBeenCalled();
  });

  it('does not treat Admin as a master override for modules outside its allowlist', async () => {
    const fetchFeatureData = renderRoleRoute({ roles: ['Admin'], modulePath: '/cs' });

    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeTruthy();
    expect(fetchFeatureData).not.toHaveBeenCalled();
  });

  it('allows an authorized role to mount its module and load feature data', async () => {
    const fetchFeatureData = renderRoleRoute({ roles: ['Customer Service'] });

    expect(await screen.findByRole('heading', { name: 'Restricted feature loaded' })).toBeTruthy();
    await waitFor(() => expect(fetchFeatureData).toHaveBeenCalledWith('/api/private-module-data'));
  });

  it('keeps inventory available to Admin, consistent with the API projection', async () => {
    const fetchFeatureData = renderRoleRoute({ roles: ['Admin'], modulePath: '/inventory' });

    expect(await screen.findByRole('heading', { name: 'Restricted feature loaded' })).toBeTruthy();
    await waitFor(() => expect(fetchFeatureData).toHaveBeenCalledOnce());
  });

  it('allows signed-in staff to use the role-filtered notification history', async () => {
    const notificationHistoryFetch = renderRoleRoute({ roles: ['Sales'], modulePath: '/notifications' });

    expect(await screen.findByRole('heading', { name: 'Restricted feature loaded' })).toBeTruthy();
    await waitFor(() => expect(notificationHistoryFetch).toHaveBeenCalledOnce());
  });

  it('keeps work orders and requisitions aligned with their server-side role gates', async () => {
    const nocWorkOrdersFetch = renderRoleRoute({ roles: ['HOD NOC'], modulePath: '/work-orders' });

    expect(await screen.findByRole('heading', { name: 'Restricted feature loaded' })).toBeTruthy();
    await waitFor(() => expect(nocWorkOrdersFetch).toHaveBeenCalledOnce());

    cleanup();
    const hodNocCustomerServiceFetch = renderRoleRoute({ roles: ['HOD NOC'], modulePath: '/cs' });
    expect(await screen.findByRole('heading', { name: 'Restricted feature loaded' })).toBeTruthy();
    await waitFor(() => expect(hodNocCustomerServiceFetch).toHaveBeenCalledOnce());

    cleanup();
    const fiberNocFetch = renderRoleRoute({ roles: ['HOD Fiber'], modulePath: '/noc' });
    expect(await screen.findByRole('heading', { name: 'Restricted feature loaded' })).toBeTruthy();
    await waitFor(() => expect(fiberNocFetch).toHaveBeenCalledOnce());

    cleanup();
    const contractorRequisitionsFetch = renderRoleRoute({ roles: ['Contractor'], modulePath: '/requisitions' });
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeTruthy();
    expect(contractorRequisitionsFetch).not.toHaveBeenCalled();
  });
});
