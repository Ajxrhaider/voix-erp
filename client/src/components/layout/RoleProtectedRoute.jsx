import React, { useContext } from 'react';
import { Navigate } from 'react-router-dom';
import { AppContext } from '../../context/AppContext';
import { hasModuleAccess } from '../../utils/moduleAccess.js';

export default function RoleProtectedRoute({ modulePath, children }) {
  const { user } = useContext(AppContext);
  if (!hasModuleAccess(user?.roles, modulePath)) return <Navigate to="/" replace />;
  return children;
}
