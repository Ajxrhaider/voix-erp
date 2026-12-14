/**
 * Page Access Manager
 *
 * Shared UI building block reused across modules.
 *
 * Keeps behaviour changes covered by PageAccessManager.ui.test.jsx; the README
 * describes how the client, server and shared modules fit together.
 *
 * Two ways to share a page:
 *   - with a role, for a desk that should always have it;
 *   - with a person, for the one person who covers that desk on Fridays.
 *
 * Grants are additive, so this panel only ever shows a checkbox going from off
 * to on. "Remove" returns a page to the audience its role already gives it, and
 * that is stated in the UI because "revoke" would be misleading — nothing is
 * taken away that the person's role provides.
 */
import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { LoaderCircle, RotateCcw, ShieldCheck, UserRound } from 'lucide-react';
import { AppContext } from '../../context/AppContext';
import { MODULE_ACCESS_ROLES, hasModuleAccess } from '../../utils/moduleAccess.js';

const labelFor = (path) => path.replace('/', '').replace(/-/g, ' ');

export default function PageAccessManager() {
  const { authFetch, staff, pageGrants, user } = useContext(AppContext);
  const [grants, setGrants] = useState([]);
  const [roles, setRoles] = useState([]);
  // The pages the API says are shareable. Taken from the server rather than the
  // client's role map so the panel cannot offer a page that would open with no
  // data behind it.
  const [pages, setPages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [mode, setMode] = useState('role');
  const [roleChoice, setRoleChoice] = useState('');
  const [personChoice, setPersonChoice] = useState('');

  const people = useMemo(
    () => (Array.isArray(staff) ? staff.filter((person) => person.is_active !== 0) : []),
    [staff]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await authFetch('/api/admin/page-access');
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Page access could not be loaded.');
      setGrants(Array.isArray(data.grants) ? data.grants : []);
      setRoles(Array.isArray(data.roles) ? data.roles : []);
      setPages(Array.isArray(data.pages) ? data.pages : []);
    } catch (loadError) {
      setError(loadError.message || 'Page access could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [authFetch]);

  useEffect(() => { void load(); }, [load]);

  // Derive the current selection instead of waiting for an effect to set it.
  // Choosing inside an effect leaves one render with a blank matrix, which
  // reads as "there is nothing here" for a moment every time the panel loads.
  const activeRole = roleChoice || roles[0] || '';
  const activePerson = personChoice || people[0]?.id || '';

  const grantFor = (subjectType, subject, page) => grants.find((grant) => (
    grant.subjectType === subjectType && grant.subject === subject && grant.page === page
  ));

  const toggle = async (subjectType, subject, page) => {
    const existing = grantFor(subjectType, subject, page);
    const key = `${subjectType}:${subject}:${page}`;
    setBusyKey(key);
    setError('');
    try {
      const response = existing
        ? await authFetch(`/api/admin/page-access/${encodeURIComponent(existing.id)}`, { method: 'DELETE' })
        : await authFetch('/api/admin/page-access', {
          method: 'POST',
          body: JSON.stringify({ subjectType, subject, page })
        });
      const data = await response.json().catch(() => ({}));
      if (!response.ok && response.status !== 409) {
        throw new Error(data.message || 'That change could not be saved.');
      }
      await load();
    } catch (saveError) {
      setError(saveError.message || 'That change could not be saved.');
    } finally {
      setBusyKey('');
    }
  };

  const activeRoles = roles.length ? roles : [];
  const roleMatrix = activeRoles;
  const grantedCount = grants.length;

  return (
    <section className="mt-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6" aria-labelledby="page-access-title">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="rounded-lg bg-voix-50 p-2 text-voix-700"><ShieldCheck className="h-5 w-5" /></div>
          <div>
            <h3 id="page-access-title" className="text-lg font-bold text-slate-950">Page access</h3>
            <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-700">
              Open a page to a role, or to one person, without changing their role.
              Shared pages are read-and-use: the page loads and works, but approvals and money
              stages still require the role that owns them.
            </p>
          </div>
        </div>
        <span className="shrink-0 self-start rounded-full border border-voix-100 bg-voix-50 px-2.5 py-1 text-[11px] font-bold text-voix-800">
          {grantedCount} extra {grantedCount === 1 ? 'share' : 'shares'}
        </span>
      </div>

      {error && (
        <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{error}</p>
      )}

      <div className="mt-4 flex gap-1 rounded-xl bg-slate-100 p-1" role="tablist" aria-label="Share a page with">
        {[
          { id: 'role', label: 'By role', icon: ShieldCheck },
          { id: 'user', label: 'By person', icon: UserRound }
        ].map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={mode === id}
            onClick={() => setMode(id)}
            className={`inline-flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-bold transition ${
              mode === id ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Icon aria-hidden="true" className="h-4 w-4" />
            {label}
          </button>
        ))}
      </div>

      {mode === 'role' && (
        <div className="mt-4 space-y-3">
          <label className="block text-sm font-semibold text-slate-800">
            Role
            <select
              value={activeRole}
              onChange={(event) => setRoleChoice(event.target.value)}
              className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-950 focus:border-voix-500 focus:outline-none focus:ring-2 focus:ring-voix-200 sm:max-w-xs"
            >
              {roleMatrix.length === 0 && <option value="">No active roles yet</option>}
              {roleMatrix.map((role) => <option key={role} value={role}>{role}</option>)}
            </select>
          </label>

          {activeRole && pages.length === 0 && !loading && (
            <p className="text-sm text-slate-600">No page has shareable data yet.</p>
          )}

          {activeRole && (
            <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {pages.map((path) => {
                const isDefault = (MODULE_ACCESS_ROLES[path] || []).includes(activeRole);
                const grant = grantFor('role', activeRole, path);
                const key = `role:${activeRole}:${path}`;
                return (
                  <li key={path}>
                    <label className={`flex min-h-11 items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${
                      isDefault ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-white'
                    }`}>
                      <span className="min-w-0">
                        <span className="block truncate font-semibold capitalize text-slate-900">{labelFor(path)}</span>
                        <span className="block text-[11px] font-medium text-slate-500">
                          {isDefault ? 'Default for this role' : grant ? 'Shared' : 'Not shared'}
                        </span>
                      </span>
                      {isDefault ? (
                        <span className="shrink-0 rounded-md bg-emerald-600 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-white">Always</span>
                      ) : (
                        <input
                          type="checkbox"
                          checked={Boolean(grant)}
                          disabled={busyKey === key}
                          onChange={() => toggle('role', activeRole, path)}
                          aria-label={`Share ${labelFor(path)} with the ${activeRole} role`}
                          className="h-4 w-4 shrink-0 rounded border-slate-400 text-voix-600 focus:ring-voix-400"
                        />
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {mode === 'user' && (
        <div className="mt-4 space-y-3">
          <label className="block text-sm font-semibold text-slate-800">
            Person
            <select
              value={activePerson}
              onChange={(event) => setPersonChoice(event.target.value)}
              className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-950 focus:border-voix-500 focus:outline-none focus:ring-2 focus:ring-voix-200 sm:max-w-md"
            >
              {people.length === 0 && <option value="">No active staff yet</option>}
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.fullname || person.username}
                  {person.roles?.length ? ` — ${person.roles.join(', ')}` : ''}
                </option>
              ))}
            </select>
          </label>

          {activePerson && (
            <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {pages.map((path) => {
                const selectedPerson = people.find((person) => person.id === activePerson);
                const coveredByRole = hasModuleAccess(selectedPerson?.roles, path, pageGrants, activePerson);
                const grant = grantFor('user', activePerson, path);
                const key = `user:${activePerson}:${path}`;
                return (
                  <li key={path}>
                    <label className={`flex min-h-11 items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${
                      coveredByRole ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-white'
                    }`}>
                      <span className="min-w-0">
                        <span className="block truncate font-semibold capitalize text-slate-900">{labelFor(path)}</span>
                        <span className="block text-[11px] font-medium text-slate-500">
                          {coveredByRole ? 'Already through their role' : grant ? 'Shared directly' : 'Not shared'}
                        </span>
                      </span>
                      {coveredByRole ? (
                        <span className="shrink-0 rounded-md bg-white px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-emerald-700 ring-1 ring-emerald-200">Role</span>
                      ) : (
                        <span className="flex shrink-0 items-center gap-1">
                          <input
                            type="checkbox"
                            checked={Boolean(grant)}
                            disabled={busyKey === key}
                            onChange={() => toggle('user', activePerson, path)}
                            aria-label={`Share ${labelFor(path)} with ${selectedPerson?.fullname || activePerson}`}
                            className="h-4 w-4 rounded border-slate-400 text-voix-600 focus:ring-voix-400"
                          />
                        </span>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <div className="mt-5 border-t border-slate-200 pt-4">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-bold text-slate-900">Shared with</h4>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {loading ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
            Refresh
          </button>
        </div>
        {loading ? (
          <p className="mt-2 text-sm text-slate-600">Loading shares…</p>
        ) : grants.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">
            No pages are shared yet. Everybody sees the pages their role already covers.
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100">
            {grants.map((grant) => {
              const person = grant.subjectType === 'user' ? people.find((entry) => entry.id === grant.subject) : null;
              const subjectLabel = grant.subjectType === 'role'
                ? `${grant.subject} role`
                : person?.fullname || grant.subject;
              return (
                <li key={grant.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="min-w-0 text-sm text-slate-800">
                    <span className="font-semibold capitalize">{labelFor(grant.page)}</span>
                    <span className="text-slate-500"> → {subjectLabel}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => toggle(grant.subjectType, grant.subject, grant.page)}
                    disabled={busyKey === `${grant.subjectType}:${grant.subject}:${grant.page}`}
                    className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-60"
                  >
                    Return to default
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <p className="mt-3 text-xs leading-relaxed text-slate-500">
          Removing a share returns the page to its default audience. It cannot take away a page
          somebody's role already gives them, so a desk can never be locked out of its own workspace
          by this screen — {user?.fullname || 'an administrator'} included.
        </p>
      </div>
    </section>
  );
}
