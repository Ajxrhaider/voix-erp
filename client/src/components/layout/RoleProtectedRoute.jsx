import React, { useContext } from 'react';
import { Navigate } from 'react-router-dom';
import { AppContext } from '../../context/AppContext';
import { hasModuleAccess, hasRoleWorkspaceAccess } from '../../utils/moduleAccess.js';

export default function RoleProtectedRoute({ modulePath, workspaceRole, children }) {
  const { user } = useContext(AppContext);
  // This improves navigation UX; the API must independently enforce authorization.
  const allowed = workspaceRole
    ? hasRoleWorkspaceAccess(user?.roles, workspaceRole)
    : hasModuleAccess(user?.roles, modulePath);
  if (!allowed) return <Navigate to="/" replace />;
  return children;
}
