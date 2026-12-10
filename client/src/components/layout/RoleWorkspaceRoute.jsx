/**
 * Role Workspace Route
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { getRoleWorkspaceBySlug } from '../../../../shared/roleWorkspaces.js';
import RoleProtectedRoute from './RoleProtectedRoute.jsx';

export default function RoleWorkspaceRoute({ children }) {
  const { slug } = useParams();
  const workspace = getRoleWorkspaceBySlug(slug);
  if (!workspace) return <Navigate to="/" replace />;
  return <RoleProtectedRoute workspaceRole={workspace.role}>{children}</RoleProtectedRoute>;
}
