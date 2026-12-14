/**
 * Role Protected Route
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useContext } from 'react';
import { Navigate } from 'react-router-dom';
import { AppContext } from '../../context/AppContext';
import { hasModuleAccess, hasRoleWorkspaceAccess } from '../../utils/moduleAccess.js';

export default function RoleProtectedRoute({ modulePath, workspaceRole, children }) {
  const { user, pageGrants } = useContext(AppContext);
  // This improves navigation UX; the API must independently enforce authorization.
  const allowed = workspaceRole
    ? hasRoleWorkspaceAccess(user?.roles, workspaceRole)
    : hasModuleAccess(user?.roles, modulePath, pageGrants, user?.id);
  if (!allowed) return <Navigate to="/" replace />;
  return children;
}
