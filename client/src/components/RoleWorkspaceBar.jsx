/**
 * Role Workspace Bar
 *
 * Shared UI building block reused across modules.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useContext } from 'react';
import { ArrowUpRight, BriefcaseBusiness, Building2, CircleUserRound, Layers3 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AppContext } from '../context/AppContext.jsx';
import { ROLE_WORKSPACES_BY_ROLE } from '../../../shared/roleWorkspaces.js';
import { normalizeRoles } from '../utils/moduleAccess.js';

function RoleSummary({ icon: Icon, label, children }) {
  return (
    <div className="min-w-0 rounded-xl border border-white/60 bg-white/75 p-3">
      <p className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.12em] text-slate-500">
        <Icon aria-hidden="true" className="h-3.5 w-3.5" />
        {label}
      </p>
      <p className="mt-1.5 text-xs leading-relaxed text-slate-700">{children}</p>
    </div>
  );
}

export default function RoleWorkspaceBar() {
  const { user } = useContext(AppContext);
  const roles = normalizeRoles(user?.roles);
  const workspaces = roles.map((role) => ROLE_WORKSPACES_BY_ROLE[role]).filter(Boolean);

  if (roles.length === 0) return null;

  return (
    <section aria-labelledby="role-workspaces-title" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2 px-1">
        <div>
          <h2 id="role-workspaces-title" className="text-base font-extrabold tracking-tight text-slate-950">Your role workspaces</h2>
          <p className="mt-0.5 text-xs text-slate-500">A quick view of your role, team, and department functions</p>
        </div>
        <span className="rounded-full border border-voix-100 bg-voix-50 px-2.5 py-1 text-[10px] font-bold text-voix-800">
          {workspaces.length} overview{workspaces.length === 1 ? '' : 's'}
        </span>
      </div>

      {workspaces.length > 0 ? (
        <div className="grid gap-3 xl:grid-cols-2">
          {workspaces.map((workspace) => (
            <Link
              key={workspace.role}
              to={`/roles/${workspace.slug}`}
              aria-label={`Open ${workspace.title} role overview`}
              className="group block rounded-2xl border border-slate-200 bg-gradient-to-br from-white via-white to-voix-50/60 p-4 shadow-sm transition hover:-translate-y-0.5 hover:border-voix-200 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-voix-500 sm:p-5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-950 text-white shadow-sm">
                    <BriefcaseBusiness aria-hidden="true" className="h-[18px] w-[18px]" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[10px] font-bold uppercase tracking-[0.14em] text-voix-700">Role overview</span>
                    <span className="mt-0.5 block truncate text-base font-extrabold tracking-tight text-slate-950">{workspace.title}</span>
                  </span>
                </div>
                <span className="flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-xs font-bold text-voix-700 shadow-sm ring-1 ring-slate-200/80 transition group-hover:bg-voix-600 group-hover:text-white group-hover:ring-voix-600">
                  Open overview <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" />
                </span>
              </div>

              <div className="mt-4 grid gap-2 sm:grid-cols-3">
                <RoleSummary icon={CircleUserRound} label="Role function">{workspace.roleFunction}</RoleSummary>
                <RoleSummary icon={Layers3} label="Team function">{workspace.teamFunction}</RoleSummary>
                <RoleSummary icon={Building2} label="Department function">{workspace.departmentFunction}</RoleSummary>
              </div>
            </Link>
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-4 text-sm text-slate-600">
          Your assigned role is not in the workspace guide yet. Contact an administrator to confirm the role assignment.
        </div>
      )}
    </section>
  );
}
